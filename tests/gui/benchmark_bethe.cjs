// Compare the same rays in the web calculator. See benchmark_bethe.py.
const fs = require('node:fs');
const {chromium} = require('playwright');

async function measure({cases,timing}) {
    const root = document.querySelector('script[type=module]').src;
    const {openGPU} = await import(new URL('gpu.js',root));
    const {prepare} = await import(new URL('materials.js',root));
    const {checkGrating} = await import(new URL('gratingCheck.js',root));
    const catalog = await (await fetch(new URL('data/catalog.json',root))).json();
    // The shipped tables use ±7. Force fresh Fourier tables for the
    // fixed ±8 control without changing the calculator's configuration.
    const eight = {...catalog,gratings:{...catalog.gratings,stack:8,aspects:[]}};
    const gpu = await openGPU();
    const plans = new Map(), scans = {}, warmed = new Set();

    async function run(config, name) {
        const key = config.optic==='mlGrating' && config.geometry==='transmitted' ?
            'mlTransmission' : config.optic;
        if (!plans.has(key)) plans.set(key,await checkGrating(gpu,catalog,key));
        const plan = plans.get(key);
        const start = performance.now();
        const {batch,x} = await prepare(name==='eight' ? eight : catalog,config);
        const sizes = [];
        let batches = 0, cold = false;
        for (let i=0; i<x.length;) {
            const job = plan.apply(batch(i,Math.min(x.length-i,plan.size)));
            const pipeline = JSON.stringify([job.kernel,job.constants,job.layout]);
            if (!warmed.has(pipeline)) cold = true;
            await gpu.dispatch(job,i,x.length);
            warmed.add(pipeline);
            await gpu.done();
            for (let j=0;j<job.count;j++) sizes.push(job.constants.n);
            i += job.count;
            batches++;
        }
        const fields = await gpu.readFields(0,x.length);
        const ms = performance.now()-start;
        return {sizes,fields:[...fields],batches,ms,cold};
    }

    let index = 0;
    for (const [key,cfg] of Object.entries(cases)) {
        const timedScan = /^scan:(laminar|etched|coated|checkerboard)-\d+-(energy|angle)-[01]-0$/.test(key)
            || key.startsWith('blaze:');
        const methods = {original:cfg, predicted:{...cfg,predict:true}};
        if (cfg.optic==='mlGrating') {
            methods.eight = cfg;
            methods.adaptive = {...cfg,adaptive:true};
        }
        const rows = scans[key] = {};
        const order = Object.keys(methods);
        try {
            // Rotate the paths. Time single configurations separately
            // from 301-point batches. Exclude compilation from warm timings.
            const repeats = timing && timedScan ? 5 : 0;
            for (let i=0;i<=repeats;i++) {
                const offset = (index+i)%order.length;
                const sequence = order.slice(offset).concat(order.slice(0,offset));
                for (const name of sequence) {
                    const result = await run(methods[name],name);
                    if (i===0) {
                        rows[name] = {...result,times:[]};
                        if (timing && cfg.points===1) {
                            const warm = result.cold ? await run(methods[name],name) : result;
                            rows[name].times.push(warm.ms);
                        }
                    } else {
                        if (!result.fields.every((v,j)=>Object.is(v,rows[name].fields[j])))
                            throw Error('Non-repeatable '+name);
                        rows[name].times.push(result.ms);
                    }
                }
            }
        } catch(e) {throw Error(key+' '+e.message);}
        if (++index%250===0 || index===259) console.log(index+' complete');
    }
    return {adapter:gpu.adapterName,cases,scans};
}

async function main() {
    const dir = 'build/diffraction-check/bethe/'+(process.argv.includes('--stack') ? 'stack/' : '')+
        (process.argv.includes('--heldout') ? 'heldout/' :
        process.argv.includes('--fresh') ? 'fresh/' :
        process.argv.includes('--validation') ? 'validation/' : '');
    const cases = JSON.parse(fs.readFileSync(dir+'predict-cases.json','utf8'));
    const timing = process.argv.includes('--timings');
    const filter = process.argv.find(a=>a.startsWith('--select='));
    if (filter) {
        const pattern = new RegExp(filter.slice(9));
        for (const key of Object.keys(cases)) if (!pattern.test(key)) delete cases[key];
    }
    const browser = await chromium.launch({channel:'chrome',headless:true});
    try {
        const page = await browser.newPage();
        page.on('console',msg=>{if (msg.type()==='log') console.log(msg.text());});
        await page.goto(process.argv[2]);
        await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('points'));
        const result = await page.evaluate(measure,{cases,timing});
        console.log(result.adapter,Object.keys(result.scans).length,'cases');
        const file = filter ? 'predict-subset' : 'predict';
        fs.writeFileSync(dir+file+'.json',JSON.stringify(result));
    } finally {await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
