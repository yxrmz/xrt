// One queue owns both propagation and drawing. The pilot and all later
// batches sample disjoint ranges of the same reproducible ray sequence.
export const batch = 16384;
export const target = 4*1024*1024;

export function optics(p) {
    const angle = p.pitch/1000;
    return new Float32Array([
        p.size/1000, p.size*p.zRatio/1000, p.divergence/1000, p.divergence*p.dzRatio/1000,
        p.width/2, p.height/2, p.slitY, p.mirrorY,
        Math.sin(angle), Math.cos(angle), p.sagittal, p.meridional*1000,
        p.distance*1000, p.distance*1000*Math.tan(2*angle)*p.flip, p.halfX, p.halfY
    ]);
}

function limits(maxima, model) {
    const maps = new Float32Array(24);
    for (let k=0;k<4;k++) {
        let x = Math.max(maxima[2*k]*1.12,0.001);
        let y = Math.max(maxima[2*k+1]*1.12,0.001);
        if (k===1 && model[6]) { x = model[4]*1.1; y = model[5]*1.1; }
        // For the mirror, compare the length projected across the incident
        // beam to the sagittal width. Keep at least 128 bins on either axis.
        const aspect = x*(k===2 ? model[8] : 1)/y;
        const nx = aspect>2 ? 512 : aspect<0.5 ? 128 : 256;
        maps.set([x,y,nx,65536/nx],4*k);
    }
    maps.set([1,Math.max(maps[9],maps[12])*1.15,512,128,
              1,Math.max(maps[8]*model[8],maps[13])*1.15,512,128],16);
    return maps;
}

function kernel(sigma) {
    const w = new Float32Array(16);
    const radius = Math.ceil(3*sigma);
    w[0] = 1;
    let total = 1;
    for (let i=1;i<=radius;i++) {
        w[i] = Math.exp(-0.5*(i/sigma)**2);
        total += 2*w[i];
    }
    for (let i=0;i<=radius;i++) w[i] /= total;
    w[15] = radius;
    return w;
}

export async function shader(device, name) {
    const file = await fetch(new URL(name,import.meta.url));
    if (!file.ok) throw Error('Could not load '+name);
    const module = device.createShaderModule({code:await file.text(),label:name});
    const report = await module.getCompilationInfo();
    const errors = report.messages.filter(m=>m.type==='error');
    if (errors.length) throw Error(errors.map(m=>name+' '+m.lineNum+' '+m.message).join('\n'));
    return module;
}

export function bindings(device,pipe,resources) {
    return device.createBindGroup({layout:pipe.getBindGroupLayout(0),
        entries:resources.flatMap((r,binding)=>r ? [{binding,
            resource:r instanceof GPUBuffer ? {buffer:r} : r}] : [])});
}

export async function simulation(device) {
    const {UNIFORM,STORAGE,COPY_DST,COPY_SRC,MAP_READ} = GPUBufferUsage;
    const buffer = (size,usage=UNIFORM|COPY_DST)=>device.createBuffer({size,usage});
    const model=buffer(64), maps=buffer(96), first=buffer(4), kernels=buffer(384);
    const paths=buffer(batch*48,STORAGE|COPY_SRC); // Hit has 16-byte alignment.
    const extent=buffer(32,STORAGE|COPY_SRC|COPY_DST);
    const stats=buffer(48,STORAGE|COPY_SRC|COPY_DST);
    const read=buffer(48,MAP_READ|COPY_DST);
    const counts=buffer(6*4*65536,STORAGE|COPY_DST|COPY_SRC);
    const tmp=buffer(counts.size,STORAGE);
    const texture=device.createTexture({size:[512,3072],format:'r32float',
        usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_SRC});
    const [trace,filter] = await Promise.all(['trace.wgsl','filter.wgsl'].map(n=>shader(device,n)));
    async function command(module,entryPoint,resources) {
        const pipe=await device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint}});
        const group=bindings(device,pipe,resources);
        return (cmd,x,y=1)=>{
            const pass=cmd.beginComputePass();
            pass.setPipeline(pipe);
            pass.setBindGroup(0,group);
            pass.dispatchWorkgroups(x,y);
            pass.end();
        };
    }
    const [pilot,binPilot,refine,blurX,blurY]=await Promise.all([
        command(trace,'pilot',[model,paths,extent]),
        command(trace,'binPilot',[model,paths,null,counts,maps]),
        command(trace,'refine',[model,null,null,counts,maps,first]),
        command(filter,'horizontal',[maps,kernels,counts,tmp]),
        command(filter,'vertical',[maps,kernels,counts,tmp,texture.createView(),stats])
    ]);
    async function submit(cmd,buffer) {
        cmd.copyBufferToBuffer(buffer,0,read,0,buffer.size);
        device.queue.submit([cmd.finish()]);
        await read.mapAsync(GPUMapMode.READ);
        const data = read.getMappedRange().slice(0);
        read.unmap();
        return data;
    }
    let rays=0, accepted=new Uint32Array(6), last=0;
    async function reset(config) {
        const parameters=optics(config);
        device.queue.writeBuffer(model,0,parameters);
        const cmd=device.createCommandEncoder();
        cmd.clearBuffer(counts);
        cmd.clearBuffer(extent);
        pilot(cmd,batch/128);
        const ranges=limits(new Float32Array(await submit(cmd,extent)),parameters);
        device.queue.writeBuffer(maps,0,ranges);
        const next=device.createCommandEncoder();
        binPilot(next,batch/128);
        device.queue.submit([next.finish()]);
        rays=batch;
        last=0;
        return ranges;
    }
    async function advance(n) {
        device.queue.writeBuffer(first,0,new Uint32Array([rays]));
        const cmd=device.createCommandEncoder();
        refine(cmd,n/128);
        device.queue.submit([cmd.finish()]);
        rays+=n;
        await device.queue.onSubmittedWorkDone();
    }
    async function resolve(mode,sigma) {
        const sigmas=Array.from(accepted,count=>{
            if (mode==='raw') return 0;
            if (mode==='fixed') return sigma;
            const estimate = last ? rays*count/last : batch;
            return Math.min(4,0.45+1.6*(65536/Math.max(1,estimate))**0.4);
        });
        const weights=new Float32Array(96);
        sigmas.forEach((s,k)=>weights.set(kernel(s),k*16));
        device.queue.writeBuffer(kernels,0,weights);
        const cmd=device.createCommandEncoder();
        cmd.clearBuffer(stats);
        blurX(cmd,512,6);
        blurY(cmd,512,6);
        const data=await submit(cmd,stats);
        accepted=new Uint32Array(data,24);
        last=rays;
        return {rays,accepted,sigmas,peaks:new Float32Array(data,0,6)};
    }
    return {reset,advance,resolve,paths,counts,texture,stats,maps,model,get rays(){return rays;}};
}
