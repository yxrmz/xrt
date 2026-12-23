// Optional quantitative check. Read back launch coordinates and sample counts in the test
// browser only. Production keeps source tables and ray batches on the GPU.
const {chromium}=require('playwright');
const fs=require('node:fs');
const path=require('node:path');

async function measure(browser,folder) {
    const page=await browser.newPage();
    const url='http://localhost/glow/';
    await page.route('**/*',r=>{
        const file=r.request().url().slice(url.length);
        return file ? r.fulfill({path:path.join(folder,file)}) :
            r.fulfill({body:'<!doctype html><title>Source check</title>',contentType:'text/html'});
    });
    await page.goto(url);
    await page.exposeFunction('writeChunk',value=>process.stdout.write(Buffer.from(value,'base64')));
    await page.evaluate(async()=>{
        const {simulation,bindings,batch,shader}=await import('./simulation.js');
        const device=await (await navigator.gpu.requestAdapter()).requestDevice();
        const sim=await simulation(device);
        const radiation=await (await fetch('./radiation.wgsl')).text();
        const module=await shader(device,'trace.wgsl',radiation+`
            @group(0) @binding(13) var<storage,read_write> samples:array<vec4f>;
            @compute @workgroup_size(128)
            fn sourceProbe(@builtin(global_invocation_id) id:vec3u) {
                let h=synchrotron(id.x);
                let eta=exp2(-16.+22.*f32(id.x)/262144.);
                samples[2u*id.x]=vec4f(h.points[0].xyz,h.angles.w);
                samples[2u*id.x+1u]=vec4f(h.angles.xy,besselK(eta));
            }`);
        const pipe=await device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'sourceProbe'}});
        const n=16*batch,size=32*n,mapBytes=65536*4;
        const out=device.createBuffer({size,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});
        const read=device.createBuffer({size:size+mapBytes,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
        const group=bindings(device,pipe,[sim.model,...Array(9),sim.magnet,sim.bessel,sim.cdf,out]);
        const {readQook}=await import('./qook.js');
        for(const name of ['BioXAS_Main.xml','toroid_focus.xml']) {
            const scene=await readQook(await (await fetch('./templates/'+name)).text(),name);
            const maps=await sim.reset(scene);
            const k=sim.line.screen;
            await sim.advance(n-batch);
            const stats=await sim.resolve('raw');
            const cmd=device.createCommandEncoder();
            const pass=cmd.beginComputePass();
            pass.setPipeline(pipe);
            pass.setBindGroup(0,group);
            pass.dispatchWorkgroups(n/128);
            pass.end();
            cmd.copyBufferToBuffer(out,0,read,0,size);
            cmd.copyBufferToBuffer(sim.counts,k*mapBytes,read,size,mapBytes);
            device.queue.submit([cmd.finish()]);
            await read.mapAsync(GPUMapMode.READ);
            const bytes=new Uint8Array(read.getMappedRange());
            for(let i=0;i<bytes.length;i+=49152)
                await window.writeChunk(btoa(String.fromCharCode(...bytes.subarray(i,i+49152))));
            read.unmap();
            const tail=new ArrayBuffer((16+4+32)*4);
            new Uint32Array(tail,0,16).set(stats.accepted.slice(0,sim.line.count));
            new Float32Array(tail,64,4).set(maps.subarray(4*k,4*k+4));
            const quality=stats.quality.slice(0,sim.line.count);
            new Float32Array(tail,80,16).set(quality.map(m=>m.power));
            new Float32Array(tail,144,16).set(quality.map(m=>m.effective));
            await window.writeChunk(btoa(String.fromCharCode(...new Uint8Array(tail))));
        }
        device.destroy();
    });
}

(async()=>{
    const browser=await chromium.launch({channel:'chrome',headless:true});
    try {await measure(browser,process.argv[2]);}
    finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
