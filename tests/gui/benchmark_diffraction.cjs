// Compare browser-visible output and raw solver status before any retries.
// See benchmark_diffraction.py. Serve a local calculator build first.
const {chromium} = require('playwright');
const fs = require('node:fs');

async function run({cases, adaptive, predict, timing}) {
    const root = document.querySelector('script[type=module]').src;
    const {openGPU} = await import(new URL('gpu.js',root));
    const {prepare} = await import(new URL('materials.js',root));
    const {checkGrating} = await import(new URL('gratingCheck.js',root));
    const cat = await (await fetch(new URL('data/catalog.json',root))).json();
    const gpu = await openGPU();
    const scans = {}, plans = new Map();
    async function timed(cfg,plan) {
        const start = performance.now();
        const {batch,x} = await prepare(cat,cfg);
        let batches = 0;
        for (let i=0; i<x.length;) {
            const job = plan.apply(batch(i,Math.min(plan.size,x.length-i)));
            await gpu.dispatch(job,i,x.length);
            await gpu.done();
            i += job.count;
            batches++;
        }
        const fields = await gpu.readFields(0,x.length);
        const ms = performance.now()-start;
        if (!fields.every(Number.isFinite)) throw Error('Missing sample in timing run');
        return {ms,batches};
    }
    for (const [name,cfg] of Object.entries(cases)) {
        try {
            if (timing && !/^(laminar|etched|coated|checkerboard)-\d+-(energy|angle)-[01]-0$/.test(name)
                       && !/^(laminar|etched)-1200-high-(energy|angle)-0-0$/.test(name)) continue;
            let key = cfg.optic;
            if (key==='mlGrating' && cfg.geometry==='transmitted') key='mlTransmission';
            if (key==='zonePlate' && (cfg.axis==='angle' || cfg.fixed!==90)) key='zoneTilt';
            if (!cfg.crystal && !plans.has(key))
                plans.set(key,await checkGrating(gpu,cat,key));
            const plan = plans.get(key);
            if (timing) {
                const pair = [{...cfg,adaptive:false},{...cfg,adaptive:true}];
                const trials = [[],[]];
                // Warm both paths, alternate their order and include the
                // same queue waits and final readback as the scan worker.
                for (let i=0;i<=timing;i++) {
                    for (const j of [i%2,1-i%2]) trials[j].push(await timed(pair[j],plan));
                }
                scans[name] = trials;
                continue;
            }
            const {batch,x} = await prepare(cat,{...cfg,adaptive,predict});
            const flags = [], sizes = [];
            for (let i=0; i<x.length;) {
                const input = batch(i,Math.min(plan?.size ?? x.length,x.length-i));
                const job = plan ? plan.apply(input) : input;
                await gpu.dispatch(job,i,x.length);
                const raw = await gpu.readRaw(job);
                const codes = plan ? raw : new Uint32Array(raw.buffer);
                for (let j=0; j<job.count; j++) {
                    const offset = 2*(j*job.layout.stride+job.layout.flag);
                    if (codes[offset]) flags.push([i+j,codes[offset]]);
                    if (cfg.zone || ((adaptive || predict) && !cfg.crystal)) sizes.push(job.constants.n);
                }
                i += job.count;
            }
            const fields = Array.from(await gpu.readFields(0,x.length));
            scans[name] = {fields,flags,sizes};
        } catch (e) { throw Error(name+' '+e.message); }
    }
    return {adapter:gpu.adapterName,cases,scans,adaptive,predict};
}

async function main() {
    const adaptive = process.argv.includes('--adaptive');
    const predict = process.argv.includes('--predict');
    const timing = process.argv.includes('--timings') ? 5 : 0;
    if (predict && (adaptive || timing)) throw Error('Use --predict separately');
    for (const arg of process.argv.slice(3)) {
        if (arg.startsWith('--') && !['--predict','--adaptive','--timings'].includes(arg))
            throw Error('Unknown option '+arg);
    }
    const root = (process.argv.slice(3).find(a=>!a.startsWith('--')) ?? 'build/diffraction-check')+'/';
    const cases = JSON.parse(fs.readFileSync(root+'cases.json','utf8'));
    const browser = await chromium.launch({channel:'chrome',headless:true});
    try {
        const page = await browser.newPage();
        await page.goto(process.argv[2]);
        await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('points'));
        const results = await page.evaluate(run,{cases,adaptive,predict,timing});
        console.log(results.adapter,Object.keys(results.scans).length,'scans');
        if (timing) {
            for (const [name,pair] of Object.entries(results.scans)) {
                const ms = pair.map(t=>t.slice(1).map(r=>r.ms).sort((a,b)=>a-b)[timing>>1]);
                console.log(name,...ms.map(x=>x.toFixed(1)),(ms[1]/ms[0]).toFixed(2)+'x');
            }
            fs.writeFileSync(root+'timings.json',JSON.stringify(results));
            return;
        }
        for (const [name,{fields,flags}] of Object.entries(results.scans)) {
            let missing = 0;
            for (let i=0; i<fields.length; i+=4)
                if (!fields.slice(i,i+4).every(Number.isFinite)) missing++;
            if (flags.length || missing) console.log(name,flags.length,'flagged',missing,'missing');
        }
        const file = predict ? 'predict' : adaptive ? 'adaptive' : 'chrome';
        fs.writeFileSync(root+file+'.json',JSON.stringify(results));
    } finally { await browser.close(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
