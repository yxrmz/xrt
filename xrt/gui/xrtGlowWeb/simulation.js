import {axes,domain,spectrum} from './color.js';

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

function mapLimits(maxima, model) {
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
    const model=buffer(64), maps=buffer(96), color=buffer(32), kernels=buffer(384);
    const style=buffer(8);
    const paths=buffer(batch*48,STORAGE|COPY_SRC); // Hit has 16-byte alignment.
    const rayColors=buffer(1024*16,STORAGE|COPY_SRC);
    const extent=buffer(32,STORAGE|COPY_SRC|COPY_DST);
    const stats=buffer(48,STORAGE|COPY_SRC|COPY_DST);
    const histogram=buffer(257*4,STORAGE|COPY_SRC|COPY_DST);
    const read=buffer(stats.size+histogram.size,MAP_READ|COPY_DST);
    const counts=buffer(6*4*65536,STORAGE|COPY_DST|COPY_SRC);
    const bins=buffer(4*counts.size,STORAGE|COPY_DST);
    const tmp=buffer(bins.size,STORAGE);
    const texture=device.createTexture({size:[512,3072],format:'rgba32float',
        usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_SRC});
    const [trace,filter] = await Promise.all(['trace.wgsl','filter.wgsl'].map(n=>shader(device,n)));
    let energyTable;
    async function command(module,entryPoint,resources) {
        const pipe=await device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint}});
        let group,table;
        return (cmd,x,y=1)=>{
            if(!group || (module===trace && table!==energyTable)) {
                table=energyTable;
                group=bindings(device,pipe,resources());
            }
            const pass=cmd.beginComputePass();
            pass.setPipeline(pipe);
            pass.setBindGroup(0,group);
            pass.dispatchWorkgroups(x,y);
            pass.end();
        };
    }
    const [pilot,binPilot,refine,blurX,blurY]=await Promise.all([
        command(trace,'pilot',()=>[model,paths,extent]),
        command(trace,'binPilot',()=>[model,paths,null,counts,maps,color,bins,histogram,energyTable,rayColors]),
        command(trace,'refine',()=>[model,null,null,counts,maps,color,bins,histogram,energyTable]),
        command(filter,'horizontal',()=>[maps,kernels,counts,tmp,null,null,bins,style]),
        command(filter,'vertical',()=>[maps,kernels,counts,tmp,texture.createView(),stats,bins,style])
    ]);
    async function submit(cmd,buffer) {
        cmd.copyBufferToBuffer(buffer,0,read,0,buffer.size);
        if(buffer===stats) cmd.copyBufferToBuffer(histogram,0,read,stats.size,histogram.size);
        device.queue.submit([cmd.finish()]);
        await read.mapAsync(GPUMapMode.READ);
        const data = read.getMappedRange().slice(0);
        read.unmap();
        return data;
    }
    let rays=0, colored=0, accepted=new Uint32Array(6), last=0;
    let config,ranges,limits,selection;
    const words=new Uint32Array(8), floats=new Float32Array(words.buffer);
    async function reset(p,axis='xp',band=null) {
        config={...p};
        const parameters=optics(config);
        const {data}=spectrum(config);
        if(energyTable?.size!==data.byteLength) {
            energyTable?.destroy();
            energyTable=buffer(data.byteLength,STORAGE|COPY_DST);
        }
        device.queue.writeBuffer(energyTable,0,data);
        device.queue.writeBuffer(model,0,parameters);
        const cmd=device.createCommandEncoder();
        cmd.clearBuffer(counts);
        cmd.clearBuffer(extent);
        pilot(cmd,batch/128);
        ranges=mapLimits(new Float32Array(await submit(cmd,extent)),parameters);
        device.queue.writeBuffer(maps,0,ranges);
        rays=batch;
        recolor(axis,band,false);
        return ranges;
    }
    // Reuse the pilot for immediate feedback, then replay only the missing
    // color statistics. Never add a replayed ray to the full intensity.
    function recolor(axis,band=null,replay=true) {
        limits=domain(config,ranges,axis);
        // Keep absolute physical bounds across optics edits when they still fit.
        selection=band && band[0]>=limits[0] && band[1]<=limits[1] ? band : null;
        const origin=axis==='energy'?config.energies[0]:0;
        floats.set(limits.map(v=>v-origin));
        floats[2]=!selection || selection[0]<=limits[0] ? -3e38 : selection[0]-origin;
        floats[3]=!selection || selection[1]>=limits[1] ? 3e38 : selection[1]-origin;
        words.set([axes.findIndex(([key])=>key===axis),0,Number(replay)],4);
        device.queue.writeBuffer(color,0,words);
        const next=device.createCommandEncoder();
        next.clearBuffer(bins);
        next.clearBuffer(histogram);
        binPilot(next,batch/128);
        device.queue.submit([next.finish()]);
        colored=batch;
        last=0;
    }
    async function advance(n) {
        const replay=colored<rays;
        if(replay) n=Math.min(n,rays-colored);
        words.set([colored,Number(replay)],5);
        device.queue.writeBuffer(color,0,words);
        const cmd=device.createCommandEncoder();
        refine(cmd,n/128);
        device.queue.submit([cmd.finish()]);
        colored+=n;
        if(!replay) rays+=n;
        await device.queue.onSubmittedWorkDone();
    }
    async function resolve(mode,sigma,intensity=false) {
        const all=intensity && !selection;
        const samples=all ? rays : colored;
        device.queue.writeBuffer(style,0,new Uint32Array([intensity,all]));
        const sigmas=Array.from(accepted,count=>{
            if (mode==='raw') return 0;
            if (mode==='fixed') return sigma;
            const estimate = last ? samples*count/last : batch;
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
        accepted=new Uint32Array(data,24,6);
        last=samples;
        return {rays,colored,samples,accepted,sigmas,peaks:new Float32Array(data,0,6),
            histogram:new Uint32Array(data,48,256),selected:new Uint32Array(data,48+1024,1)[0]};
    }
    return {reset,recolor,advance,resolve,paths,counts,texture,stats,maps,model,style,rayColors,
        get rays(){return rays;},get remaining(){return rays-colored;},
        get limits(){return limits;},get selection(){return selection;}};
}
