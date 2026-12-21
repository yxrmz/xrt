// Optional Chrome/WebGPU test. See benchmark_blazed.py for the reference run.
// Serve a local build and run node tests/gui/benchmark_blazed.cjs <calculator URL>.
const {chromium} = require('playwright');
const fs = require('node:fs');

async function benchmark() {
    const root = document.querySelector('script[type=module]').src;
    const {openGPU} = await import(new URL('gpu.js',root));
    const {prepare} = await import(new URL('materials.js',root));
    const {checkConfig,checkGrating} = await import(new URL('gratingCheck.js',root));
    const {chart} = await import(new URL('plot.js',root));
    const cat = await (await fetch(new URL('data/catalog.json',root))).json();
    const gpu = await openGPU();
    const base = {...checkConfig('blazed'), points:301, start:.5, stop:5};
    const scans = {
        400:{...base,density:400}, 600:{...base,density:600},
        Ni:{...base,density:400,substrate:{name:'Nickel',density:8.902},
            axis:'energy',fixed:3,start:500,stop:1200}
    };
    const cases = [];
    for (const n of [0,12,16,25]) {
        const plan = await checkGrating(gpu,cat,'blazed'+(n || ''));
        for (const [name,scan] of Object.entries(scans)) {
            const cfg = {...scan,blazeTruncation:n || undefined};
            cases.push({name,n,cfg,plan,times:[]});
        }
    }
    async function run(test,check) {
        const {cfg,plan} = test;
        const start = performance.now();
        const {batch,x} = await prepare(cat,cfg);
        const failed = [];
        for (let i=0; i<x.length; i+=plan.size) {
            const job = plan.apply(batch(i,Math.min(plan.size,x.length-i)));
            await gpu.dispatch(job,i,x.length);
            await gpu.done();
            if (check) {
                const raw = await gpu.readRaw(job);
                for (let j=0; j<job.count; j++) {
                    if (raw[8*j+4]) failed.push(i+j);
                }
            }
        }
        const fields = await gpu.readFields(0,x.length);
        if (!check) {
            test.times.push(performance.now()-start);
            if (!fields.every((v,i) => Object.is(v,test.fields[i])))
                throw Error('Non-repeatable WebGPU result for '+test.name+' / '+test.n);
            return;
        }
        test.fields = [...fields];
        test.x = x;
        test.failed = failed;
        for (let i=0; i<x.length; i++) {
            const sample = fields.subarray(4*i,4*i+4);
            if (failed.includes(i) ? !sample.every(Number.isNaN) : !sample.every(Number.isFinite))
                throw Error('Solver flag and collected amplitude disagree at '+x[i]);
        }
        if (test.n && failed.length) throw Error('Symmetric scan failed at '+failed.map(i=>x[i]));
    }
    for (const test of cases) await run(test,true);
    for (let k=0; k<9; k++) {
        for (const test of cases) await run(test,false);
        cases.reverse();
    }

    // Exercise the actual chart separately. A valid point must reach the
    // canvas once, and a rejected sample must break the path.
    const ui = id => document.getElementById(id);
    const ctx = ui('plot').getContext('2d');
    const draw = chart(ui,()=>{});
    let path, curves;
    for (const method of ['beginPath','moveTo','lineTo','stroke']) {
        const original = ctx[method].bind(ctx);
        ctx[method] = (...args) => {
            if (method==='beginPath') path = [];
            if (method==='moveTo' || method==='lineTo') path.push([method,...args]);
            if (method==='stroke' && path.length>2) curves.push(path);
            return original(...args);
        };
    }
    ui('s').checked = true;
    ui('p').checked = ui('mean').checked = false;
    for (const {x,cfg,fields,failed} of cases) for (const log of [true,false]) {
        curves = [];
        ui('log').checked = log;
        draw({x,fields:Float64Array.from(fields)},cfg);
        const expected = [];
        for (let i=0; i<x.length; i++)
            if (!failed.includes(i)) expected.push(!i || failed.includes(i-1) ? 'moveTo' : 'lineTo');
        if (curves.length!==1 || curves[0].length!==expected.length ||
            curves[0].some(([method,h,v],i)=>method!==expected[i] || !Number.isFinite(h+v)))
            throw Error('Plot did not preserve finite samples and gaps');
    }
    return {adapter:gpu.adapterName,cases:cases.map(({name,n,fields,failed,times})=>
        ({name,n,fields,failed,times}))};
}

async function main() {
    const browser = await chromium.launch({channel:'chrome',headless:true});
    try {
        const page = await browser.newPage();
        await page.goto(process.argv[2]);
        await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('points'));
        const result = await page.evaluate(benchmark);
        const output = 'build/blaze-symmetric';
        fs.mkdirSync(output,{recursive:true});
        fs.writeFileSync(output+'/chrome.json',JSON.stringify(result));
        console.log(result.adapter);
        for (const row of result.cases)
            console.log(row.name,row.n || '8+4+4',row.failed.length,'failed',
                        row.times.sort((a,b)=>a-b)[4].toFixed(1),'ms');
    } finally {
        await browser.close();
    }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
