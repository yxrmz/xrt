// Free propagation of the complex exit envelope. Distances inside the
// calculation are in micrometres. k includes 2π. No ray weights or slopes
// enter the diffraction integral.
import {bind,shader} from './volumeGPU.js';

function screenGrid(m,frame,metres) {
    const {nx,ny,dx,dr}=m.grid3d;
    const {sag,mer}=frame;
    // Project the tangent face onto the plane normal to the carrier.
    // A maps sample offsets to (sagittal, meridional) coordinates. With
    // skew the projected lattice need not be rectangular.
    const along=v=>dx*(v[0]*m.ex+v[1]*m.ey);
    const across=v=>dr*(v[1]*m.ex-v[0]*m.ey);
    const a=along(sag), b=across(sag), c=along(mer), d=across(mer);
    const det=a*d-b*c;
    if(!det)throw Error('The beam grazes the exit surface.');
    const xx=a*a+c*c, xy=a*b+c*d, yy=b*b+d*d;
    const width=2*nx,height=4*ny;
    const u=2*Math.PI/width, v=2*Math.PI/height;
    const t=metres*1e6/m.k;
    // Scaled Fresnel transform. As the angular spectrum transfer function
    // nears Nyquist, expand the detector pitch instead of wrapping the beam.
    // G=AᵀA, P=G+tK, B=A⁻ᵀP. Completing the square leaves an input chirp
    // -xᵀKx/2 and a Fourier multiplier -t qᵀP⁻¹q/2. The output chirp has
    // unit modulus and is omitted for intensity. K=0 gives ordinary Fresnel.
    const kx=t?Math.max(0,u-det*det/(yy*t)):0;
    const ky=t?Math.max(0,v-det*det/(xx*t)):0;
    const p=xx+t*kx, r=yy+t*ky;
    const area=det*det+t*(xx*ky+r*kx);
    const params=new ArrayBuffer(48);
    new Uint32Array(params,0,4).set([nx,ny,width,height]);
    new Float32Array(params,16).set([kx,ky,Math.abs(det)/Math.sqrt(area)/(width*height),0,
        -.5*t*r*u*u/area,t*xy*u*v/area,-.5*t*p*v*v/area]);
    return {width,height,metres,params,
        a:a+d*t*kx/det,b:b-c*t*ky/det,c:c-b*t*kx/det,d:d+a*t*ky/det,det:area/det};
}

function measure(grid,intensity) {
    const {width:w,height:h,a,b,c,d,det}=grid;
    let total=0,edge=0,peak=0,s=0,m=0,ss=0,mm=0;
    for(let j=0;j<h;j++)for(let i=0;i<w;i++) {
        const f=intensity[j*w+i],x=i-w/2,y=j-h/2;
        const u=a*x+b*y,v=c*x+d*y;
        peak=Math.max(peak,f);
        total+=f;
        s+=u*f;m+=v*f;
        ss+=u*u*f;mm+=v*v*f;
        if(Math.abs(x)>.45*w || Math.abs(y)>.45*h)edge+=f;
    }
    if(!(total>0 && Number.isFinite(total)))throw Error('No resolved signal on the screen.');
    s/=total;m/=total;
    const sigmaS=Math.sqrt(Math.max(0,ss/total-s*s));
    const sigmaM=Math.sqrt(Math.max(0,mm/total-m*m));
    // Bounds include secondary lobes even if they are far from the waist.
    let left=Infinity,right=-Infinity,low=Infinity,high=-Infinity;
    for(let j=0;j<h;j++)for(let i=0;i<w;i++) {
        if(intensity[j*w+i]<peak*1e-5)continue;
        const x=i-w/2,y=j-h/2,u=a*x+b*y,v=c*x+d*y;
        left=Math.min(left,u);right=Math.max(right,u);
        low=Math.min(low,v);high=Math.max(high,v);
    }
    const ds=Math.hypot(a,b),dm=Math.hypot(c,d);
    const bounds=[left-3*ds,right+3*ds,low-3*dm,high+3*dm];
    const warning=edge>1e-4?'Field reaches screen boundary':
        sigmaS<1.5*ds || sigmaM<1.5*dm?'Spot near sampling limit':'';
    return {...grid,intensity,peak,s,m,sigmaS,sigmaM,bounds,flux:total*Math.abs(det),warning};
}

export async function createScreen(device,roots) {
    const module=await shader(device,'field.wgsl','screen.wgsl');
    const {STORAGE,COPY_SRC,COPY_DST,UNIFORM,MAP_READ}=GPUBufferUsage;
    const buffer=(size,usage)=>device.createBuffer({size,usage});
    // The Laue and Bragg grids have equal numbers of samples per face.
    const count=65536;
    const face=buffer(count*8,STORAGE|COPY_DST);
    const work=buffer(count*8*8,STORAGE);
    const detector=buffer(count*8*4,STORAGE|COPY_SRC);
    const readback=buffer(detector.size,MAP_READ|COPY_DST);
    const params=buffer(48,UNIFORM|COPY_DST);
    const stages=await Promise.all(['exitRows','freeSpace','screenRows'].map(async entryPoint=>{
        const pipeline=await device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint}});
        const group=bind(device,pipeline,[null,null,null,null,null,roots,params,
            entryPoint==='exitRows'?face:null,work,entryPoint==='screenRows'?detector:null]);
        return {pipeline,group};
    }));
    let uploaded;
    // The viewer serialises distance updates and reuses the uploaded exit.
    return async function propagate(m,frame,field,metres) {
        const grid=screenGrid(m,frame,metres);
        if(uploaded!==field) {
            device.queue.writeBuffer(face,0,field);
            uploaded=field;
        }
        device.queue.writeBuffer(params,0,grid.params);
        const cmd=device.createCommandEncoder();
        const pass=cmd.beginComputePass();
        const groups=[m.grid3d.ny,grid.width,grid.height];
        stages.forEach(({pipeline,group},i)=>{
            pass.setPipeline(pipeline);
            pass.setBindGroup(0,group);
            pass.dispatchWorkgroups(groups[i]);
        });
        pass.end();
        cmd.copyBufferToBuffer(detector,0,readback,0,detector.size);
        device.queue.submit([cmd.finish()]);
        await readback.mapAsync(GPUMapMode.READ);
        const intensity=new Float32Array(readback.getMappedRange()).slice();
        readback.unmap();
        return measure(grid,intensity);
    };
}
