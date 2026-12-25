// Local Chrome/WebGPU timing and complex field capture. The host process
// supplies the physical cases, so the reference and GPU see identical inputs.
const {chromium}=require('playwright');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
async function probe(browser,settings) {
    const page=await browser.newPage(), root='http://localhost/crystal/';
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
    await page.route('**/*',route=>{
        const url=route.request().url();
        if(url===root)return route.fulfill({contentType:'text/html',body:'<html></html>'});
        if(!url.startsWith(root))return route.abort();
        return route.fulfill({path:path.join(process.argv[2],url.slice(root.length))});
    });
    await page.goto(root);
    const results=await page.evaluate(async({cases,repeats})=>{
        const {prepare}=await import('./model.js');
        const {fieldSolver}=await import('./volumeGPU.js');
        const catalog=await(await fetch('data/catalog.json')).json();
        const adapter=await navigator.gpu?.requestAdapter();
        if(!adapter)return null;
        const device=await adapter.requestDevice();
        const errors=[];
        device.addEventListener('uncapturederror',e=>errors.push(e.error.message));
        const solver=await fieldSolver(device);
        const rows=[];
        const clock=()=>performance.now();
        const encode=a=>{
            const bytes=new Uint8Array(a.buffer);
            let s='';
            for(let j=0;j<bytes.length;j+=8192)s+=String.fromCharCode(...bytes.subarray(j,j+8192));
            return btoa(s);
        };
        for(const cfg of cases) {
            const times=[],base=[],slices=[];
            let model,peak,cold;
            for(const three of [false,true]) {
                for(let i=0;i<=repeats;i++) {
                    const start=clock();
                    model=await prepare(catalog,{...cfg,sigmaT:three?cfg.sigmaT:0,
                        rock:cfg.rock+(i===repeats ? 0 : i*.05)});
                    ({peak}=await solver.solve(model));
                    if(three) {
                        const {ny,nz}=model.grid3d;
                        solver.slice(model.laue || model.forward ? nz : 0,ny/2);
                        await device.queue.onSubmittedWorkDone();
                    }
                    const ms=clock()-start;
                    if(i)(three?times:base).push(ms);
                    else if(three)cold=ms;
                }
            }
            const {ny,nz}=model.grid3d;
            if(repeats)for(let j=0;j<5;j++) {
                const t=clock();
                for(let i=0;i<16;i++)solver.slice(i*8,1+i*2);
                await device.queue.onSubmittedWorkDone();
                slices.push((clock()-t)/16);
            }
            const planes=[];
            for(const z of [0,nz/2,nz]) {
                const values=await solver.readPlane(z);
                if(!values.every(Number.isFinite))throw Error('Nonfinite complex amplitude');
                planes.push(encode(values));
            }
            rows.push({model,planes,times,base,slices,peak,cold});
        }
        if(errors.length)throw Error(errors.join('; '));
        device.destroy();
        return {gpu:adapter.info.vendor+' '+adapter.info.architecture,rows};
    },settings);
    assert.deepEqual(errors,[]);
    return results;
}
(async()=>{
    const settings=JSON.parse(fs.readFileSync(0,'utf8'));
    const browser=await chromium.launch({channel:'chrome',headless:true});
    try {
        const out=await probe(browser,settings);
        if(out)out.browser=browser.version();
        console.log(JSON.stringify(out));
    } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
