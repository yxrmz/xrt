import {shader,bind} from './volumeGPU.js';

// Expand both surface phases about the moving window centre in FP64.
// In an asymmetric 5 mm plate the common term can exceed 50000 radians,
// while the variation across one pixel still matters at the milliradian level.
function phaseTable(m) {
    const {nz,phase,detuning}=m.grid3d;
    const [xx,yy,xz,yz,zz]=phase;
    const {ex,ey,chirp,gradient}=m;
    const table=new Float32Array(8*(nz+1)), dz=m.thickness/nz;
    for(let j=0;j<=nz;j++) {
        const z=j*dz, s=m.center+m.drift*z;
        const x=ex*s-ey*m.skew*z, y=ey*s+ex*m.skew*z;
        const phi=.5*(xx*x*x+yy*y*y+zz*z*z)+z*(xz*x+yz*y);
        const fx=xx*x+xz*z, fy=yy*y+yz*z;
        const df=chirp*(s-m.v0*z), f=.5*(s-m.v0*z)*df;
        table.set([f%(2*Math.PI),(f-phi)%(2*Math.PI),df,df-ex*fx-ey*fy,
            ey*fx-ex*fy,detuning-gradient*(z+.5*dz),0,0],8*j);
    }
    return table;
}

// Retain the complex field on the device. A drag extracts two slices,
// without repeating propagation or downloading the volume.
export async function beamSolver(device,shared,{nx,ny,nz}) {
    const laue=ny===128;
    const module=await shader(device,'field.wgsl','beam3d.wgsl');
    const names=laue ? ['launchBeam','transverse','laueLayer'] :
        ['braggTile','braggRows','braggColumns'];
    const pipes={};
    await Promise.all([...names,'findPeak','slices'].map(async entryPoint=>{
        pipes[entryPoint]=await device.createComputePipelineAsync({layout:'auto',
            compute:{module,entryPoint,constants:{NX:nx,NY:ny,NZ:nz}}});
    }));
    const {STORAGE,UNIFORM,COPY_SRC,COPY_DST,MAP_READ}=GPUBufferUsage;
    const owned=[];
    function buffer(size,usage) {
        const result=device.createBuffer({size,usage});
        owned.push(result);
        return result;
    }
    const plane=nx*ny, tile=8;
    const bytes=8*plane*(nz+1);
    if(bytes>device.limits.maxStorageBufferBindingSize || bytes>device.limits.maxBufferSize)
        throw Error('Not enough WebGPU buffer space for the coherent beam.');
    const volume=buffer(bytes,STORAGE|COPY_SRC);
    const scratch=8*(laue ? plane : nx*tile*(nz+1));
    const u=buffer(scratch,STORAGE),v=buffer(scratch,STORAGE);
    const params=buffer(96,UNIFORM|COPY_DST), beam=buffer(80,UNIFORM|COPY_DST);
    const phases=buffer((nz+1)*32,STORAGE|COPY_DST);
    const selected=buffer(16,UNIFORM|COPY_DST), peakCopy=buffer(4,MAP_READ|COPY_DST);
    const {image,peak,roots}=shared;
    // Layer uniforms are immutable during a command submission. Reuse the
    // bind groups across probe changes and all transverse half steps.
    const stages=[];
    function stage(index,end=0) {
        const key=2*index+end;
        if(!stages[key]) {
            stages[key]=buffer(16,UNIFORM|COPY_DST);
            device.queue.writeBuffer(stages[key],0,new Uint32Array([index,end,0,0]));
        }
        return stages[key];
    }
    const commands=[];
    function add(name,x,y,buffers) {
        commands.push([pipes[name],bind(device,pipes[name],buffers),x,y]);
    }
    const common=[params,u,v,null,null,roots,beam,volume];
    if(laue) {
        add('launchBeam',nx/128,ny,[params,u,v,null,null,null,beam,volume]);
        for(let j=0;j<nz;j++) {
            add('transverse',nx,1,[...common,stage(j)]);
            add('laueLayer',ny,1,[params,u,v,null,null,roots,beam,null,stage(j),phases]);
            add('transverse',nx,1,[...common,stage(j,1)]);
        }
    } else {
        for(let j=0;j<ny;j+=tile) {
            add('braggTile',nx/64,tile,[params,u,v,null,null,null,beam,null,stage(j),phases]);
            add('braggRows',tile,nz+1,[params,u,null,null,null,roots,beam,volume,stage(j),phases]);
        }
        add('braggColumns',nx,nz+1,[null,null,null,null,null,roots,null,volume]);
    }
    add('findPeak',nx/128,ny,[null,null,null,null,peak,null,null,volume]);
    const slices=bind(device,pipes.slices,[null,null,null,image,null,null,null,volume,selected]);
    let model;
    async function solve(m) {
        model=m;
        const {phase,dr,a0,ah,spectralR}=m.grid3d;
        device.queue.writeBuffer(params,0,m.params);
        device.queue.writeBuffer(phases,0,phaseTable(m));
        device.queue.writeBuffer(beam,0,new Float32Array([
            m.ex,m.ey,m.skew,m.chirp,...phase,m.crossGradient,m.sigma,m.sigmaT,dr,a0,ah,+spectralR,
            ...m.grid3d.inputPhase,0
        ]));
        const cmd=device.createCommandEncoder();
        cmd.clearBuffer(peak);
        const pass=cmd.beginComputePass();
        for(const [pipeline,group,x,y] of commands) {
            if(pipeline===pipes.braggColumns && !spectralR)continue;
            pass.setPipeline(pipeline);
            pass.setBindGroup(0,group);
            pass.dispatchWorkgroups(x,y);
        }
        pass.end();
        cmd.copyBufferToBuffer(peak,0,peakCopy,0,4);
        device.queue.submit([cmd.finish()]);
        await peakCopy.mapAsync(GPUMapMode.READ);
        const high=new Float32Array(peakCopy.getMappedRange())[0];
        peakCopy.unmap();
        if(!Number.isFinite(high))throw Error('Nonfinite field. Reduce thickness or curvature.');
        return {peak:high};
    }
    function slice(z,r) {
        const display=model.params.slice();
        display[12]=z*model.thickness/nz;
        display[13]=nz;
        device.queue.writeBuffer(shared.params,0,display);
        device.queue.writeBuffer(selected,0,new Uint32Array([z,r,0,0]));
        const cmd=device.createCommandEncoder(),pass=cmd.beginComputePass();
        pass.setPipeline(pipes.slices);
        pass.setBindGroup(0,slices);
        pass.dispatchWorkgroups(nx/128,nz+1);
        pass.end();
        device.queue.submit([cmd.finish()]);
    }
    // Explicit complex readback for validation and inspection. Navigation
    // itself only needs the two complex sections.
    async function readPlane(z) {
        if(!Number.isInteger(z) || z<0 || z>nz)throw RangeError('Invalid depth index.');
        const copy=device.createBuffer({size:8*plane,usage:MAP_READ|COPY_DST});
        try {
            const cmd=device.createCommandEncoder();
            cmd.copyBufferToBuffer(volume,8*plane*z,copy,0,8*plane);
            device.queue.submit([cmd.finish()]);
            await copy.mapAsync(GPUMapMode.READ);
            return new Float32Array(copy.getMappedRange()).slice();
        } finally {copy.destroy();}
    }
    return {nx,solve,slice,readPlane,destroy:()=>owned.forEach(b=>b.destroy())};
}
