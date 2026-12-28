import {bindings,shader} from './simulation.js';
import {undulatorFields} from './undulator.js';

const reflectometers=new WeakMap();
// xrtReflectivity uses positive groove density. The signed Fourier order
// is set by the direction of the local groove vector in the Qook model.
export async function blazeFields(device,g,E,angles) {
    if(!reflectometers.has(device)) reflectometers.set(device,Promise.all([
        import('./reflectivity/diffraction.js'),import('./reflectivity/gpu.js'),
        fetch(new URL('./reflectivity/blaze.json',import.meta.url)).then(r=>r.json())
    ]).then(([{diffraction},{createGPU},catalog])=>({diffraction,gpu:createGPU(device),catalog})));
    const {diffraction,gpu,catalog}=await reflectometers.get(device);
    const [rho]=g.coefficients;
    const job=await diffraction(catalog,{...g.profile,density:Math.abs(rho),
        order:Math.sign(rho)*g.orders[0],blazeTruncation:25},[E],angles);
    const fields=await gpu.probe(job(0,angles.length));
    if(!fields.every(Number.isFinite)) throw Error('Blazed grating solver did not converge.');
    return fields;
}

// Compile only on first opt-in. Keep the queue available for drawing and
// cancellation between batches, and release staging buffers on every exit.
const programs=new WeakMap();
export async function waveGPU(device,sim,live) {
    const {COPY_DST,COPY_SRC,STORAGE,MAP_READ,UNIFORM}=GPUBufferUsage;
    const pipeline=(module,entryPoint)=>device.createComputePipelineAsync({
        layout:'auto',compute:{module,entryPoint}});
    if(!programs.has(device)) programs.set(device,Promise.all([
        pipeline(sim.trace,'waveFactors'),
        shader(device,'kirchhoff.wgsl').then(module=>pipeline(module,'surface'))
    ]));
    const [response,surface]=await programs.get(device);
    async function run(pipe,input,size,groups,batch,params) {
        const buffers=[];
        function buffer(size,usage) {
            const b=device.createBuffer({size,usage});
            buffers.push(b);
            return b;
        }
        function upload(data,usage=STORAGE) {
            const b=buffer(data.byteLength,usage|COPY_DST);
            device.queue.writeBuffer(b,0,data);
            return b;
        }
        try {
            if(!live()) return;
            const info=upload(params,UNIFORM);
            const output=buffer(size,STORAGE|COPY_SRC|COPY_DST);
            const read=buffer(size,MAP_READ|COPY_DST);
            let resources;
            if(pipe===response) {
                const {model,magnet}=sim.streams[0];
                device.queue.writeBuffer(output,0,input);
                resources=[model,...Array(9),magnet,sim.bessel,...Array(3),sim.optical,null,info,output];
            } else resources=[upload(input[0]),upload(input[1]),output,info];
            const group=bindings(device,pipe,resources);
            for(let start=0;start<groups;start+=batch) {
                if(start) {
                    if(!live()) return;
                    device.queue.writeBuffer(info,12,new Float32Array([start]));
                }
                const encoder=device.createCommandEncoder(),pass=encoder.beginComputePass();
                pass.setPipeline(pipe);
                pass.setBindGroup(0,group);
                pass.dispatchWorkgroups(Math.min(groups-start,batch));
                pass.end();
                const last=start+batch>=groups;
                if(last) encoder.copyBufferToBuffer(output,0,read,0,size);
                device.queue.submit([encoder.finish()]);
                if(!last) await device.queue.onSubmittedWorkDone();
            }
            await read.mapAsync(GPUMapMode.READ);
            return new Float32Array(read.getMappedRange().slice(0));
        } finally {
            for(const b of buffers) b.destroy();
        }
    }
    return {
        undulator:(p,E,angles)=>undulatorFields(device,p,E,angles),
        blaze:(g,E,angles)=>blazeFields(device,g,E,angles),
        factors(data,index,energy,magnet,laueExit=false) {
            const groups=Math.ceil(data.length/256);
            return run(response,data,data.byteLength,groups,groups,
                new Float32Array([index,energy,Number(magnet),Number(laueExit)]));
        },
        integrate(points,receivers,nx,ny,k) {
            const groups=receivers.length/4;
            return run(surface,[points,receivers],8*groups,groups,Math.floor(8e6/(nx*ny)),
                new Float32Array([nx,ny,k,0]));
        }
    };
}
