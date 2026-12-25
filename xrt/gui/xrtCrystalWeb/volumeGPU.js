import {N, STEPS} from './model.js';
import {readAsset} from './materials.js';

const sources=new Map();
async function sourceText(name) {
    if(!sources.has(name))sources.set(name,await (await readAsset(name)).text());
    return sources.get(name);
}

export async function shader(device, ...files) {
    const file = files.join(' + ');
    const source = await Promise.all(files.map(sourceText));
    const module = device.createShaderModule({label:file, code:source.join('\n')});
    const report = await module.getCompilationInfo();
    const errors = report.messages.filter(m=>m.type==='error');
    if (errors.length) throw Error(errors.map(m=>file+':'+m.lineNum+' '+m.message).join(' '));
    return module;
}

export function bind(device, pipeline, buffers) {
    return device.createBindGroup({layout:pipeline.getBindGroupLayout(0),
        entries:buffers.flatMap((buffer,binding)=>buffer ? [{binding,resource:{buffer}}] : [])});
}

// Phase of the physical TT envelope in a section, expanded about the
// moving FFT centre. Reduce the constant in double precision. For a point
// source the integration variable was shifted by qShift to centre the band.
function sectionPhases(m) {
    const {v0,vh,gradient:g,chirp,phiSS,forward,qShift,params}=m;
    const data=new Float32Array(4*(STEPS+1));
    const normPhase=m.sigma ? -.5*Math.atan2(params[13],params[12]) : 0;
    const period=2*Math.PI;
    for(let j=0;j<=STEPS;j++) {
        const z=m.thickness*j/STEPS;
        if(m.fan) {
            // Phase at either edge and the linear and quadratic coefficients
            // in eta. The kernel's common chirp cancels the transport chirp.
            const Q=-.5*(g-(vh-v0)**2*(chirp-phiSS))*z*z;
            const L=-m.dReal*z, base=m.gReal*z+Math.atan2(-params[6],params[7]);
            data.set([(base+Q)%period,(base+L)%period,L,Q],4*j);
        } else {
            // f = chirp*(s-v0*z)^2/2. For Dh, f-Phi can also be
            // written (chirp-Phi_ss)*(s-vh*z)^2/2 - g*z^2/2.
            const s=m.center+m.drift*z;
            const u=s-(forward?v0:vh)*z;
            const a=forward?chirp:chirp-phiSS;
            const base=.5*a*u*u-(forward?0:.5*g*z*z)+qShift*(s-v0*z)+normPhase;
            data.set([base%period,a*u+qShift,.5*a,0],4*j);
        }
    }
    return data;
}

// Load only when a point-source sweep exceeds the FFT bandwidth. The
// reference slab and both projection factors are shared across all edits.
async function fanSolver(device, coefficients, image, peak, phases) {
    const [module, basis] = await Promise.all([
        shader(device,'pytte_reduced.wgsl','fan.wgsl'),
        readAsset('data/fan.json').then(r=>r.json())
    ]);
    const [fit, draw] = await Promise.all(['fitFan','fanImage'].map(entryPoint=>
        device.createComputePipelineAsync({layout:'auto',
            compute:{module,entryPoint,constants:{laue:true}}})));
    function fixed(values) {
        const buffer=device.createBuffer({size:4*values.length,
            usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
        device.queue.writeBuffer(buffer,0,new Float32Array(values));
        return buffer;
    }
    const reference = fixed([2*Math.sqrt(basis.limit), ...coefficients]);
    const table = fixed(basis.table);
    const input = device.createBuffer({size:32,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
    const envelopes = device.createBuffer({size:32*16,usage:GPUBufferUsage.STORAGE});
    const probes = bind(device,fit,[null,reference,null,input,table,envelopes,null,peak]);
    const pixels = bind(device,draw,[null,null,null,input,null,envelopes,image,peak,phases]);
    const logRange = Math.log1p(basis.limit/basis.scale);
    return (pass,{coupling,sweep,scale,attenuation,imbalance},gradient)=>{
        const args = new Float32Array([...coupling,Math.sign(gradient)*sweep,scale,attenuation,imbalance,
            basis.scale,logRange]);
        device.queue.writeBuffer(input,0,args);
        pass.setPipeline(fit);
        pass.setBindGroup(0,probes);
        pass.dispatchWorkgroups(1);
        pass.setPipeline(draw);
        pass.setBindGroup(0,pixels);
        pass.dispatchWorkgroups(N/128,STEPS+1);
    };
}

export async function fieldSolver(device) {
    const module = await shader(device,'field.wgsl');
    const [propagate, transform] = await Promise.all(['propagate','transform'].map(entryPoint=>
        device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint}})));
    const {STORAGE, UNIFORM, COPY_SRC, COPY_DST} = GPUBufferUsage;
    const buffer = (size,usage)=>device.createBuffer({size,usage});
    const params = buffer(96,UNIFORM|COPY_DST);
    const count = N*(STEPS+1);
    const modes = buffer(8*count,STORAGE);
    const factors = buffer(8*N*STEPS,STORAGE);
    const image = buffer(8*count,STORAGE|COPY_SRC);
    const phases = buffer(16*(STEPS+1),STORAGE|COPY_DST);
    const peak = buffer(4,STORAGE|COPY_SRC|COPY_DST);
    const readback = buffer(4*(2*N+1),GPUBufferUsage.MAP_READ|COPY_DST);
    const roots = buffer(4*N,STORAGE|COPY_DST);
    const table = new Float32Array(N);
    for (let i=0; i<N; i+=2) {
        table[i] = Math.cos(Math.PI*i/N);
        table[i+1] = Math.sin(Math.PI*i/N);
    }
    device.queue.writeBuffer(roots,0,table);
    const forward = bind(device,propagate,[params,modes,factors]);
    const fft = bind(device,transform,[params,modes,null,image,peak,roots,,,,,phases]);
    let fan, beam, completed;
    async function solve(model) {
        completed=null;
        if (model.grid3d) {
            const {beamSolver}=await import('./beam3d.js');
            const grid=model.grid3d;
            if (beam && beam.nx!==grid.nx) {
                beam.destroy();
                beam=null;
            }
            beam ??= await beamSolver(device,{params,image,peak,roots},grid);
            const result=await beam.solve(model);
            completed=model;
            return result;
        }
        if(beam) {
            beam.destroy();
            beam=null;
        }
        if (model.fan && !fan) fan = await fanSolver(device,model.fan.coefficients,image,peak,phases);
        device.queue.writeBuffer(phases,0,sectionPhases(model));
        device.queue.writeBuffer(params,0,model.params);
        const cmd = device.createCommandEncoder();
        cmd.clearBuffer(peak);
        const pass = cmd.beginComputePass();
        if (model.fan) {
            fan(pass,model.fan,model.gradient);
        } else {
            pass.setPipeline(propagate);
            pass.setBindGroup(0,forward);
            pass.dispatchWorkgroups(N/64);
            pass.setPipeline(transform);
            pass.setBindGroup(0,fft);
            pass.dispatchWorkgroups(STEPS+1);
        }
        pass.end();
        cmd.copyBufferToBuffer(peak,0,readback,0,4);
        // Only the selected exit row and the scalar legend leave the GPU.
        const row = model.laue || model.forward ? STEPS : 0;
        cmd.copyBufferToBuffer(image,8*row*N,readback,4,8*N);
        device.queue.submit([cmd.finish()]);
        await readback.mapAsync(GPUMapMode.READ);
        const values = new Float32Array(readback.getMappedRange());
        const value = values[0], envelope = values.slice(1);
        readback.unmap();
        if (!Number.isFinite(value) || !envelope.every(Number.isFinite))
            throw Error('Unresolved field. Reduce the thickness or curvature.');
        const exit=Float32Array.from({length:N},(_,i)=>envelope[2*i]**2+envelope[2*i+1]**2);
        return {peak:value,exit,envelope};
    }
    return {image,peak,params,roots,solve,
        slice:(z,r,m=completed)=>{if(completed && m===completed)beam.slice(z,r);},
        readPlane:(z,m=completed)=>completed && m===completed ? beam.readPlane(z) : null};
}
