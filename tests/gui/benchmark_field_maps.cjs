// Optional browser check. Serve the local calculator, install Playwright
// separately and run node tests/gui/benchmark_field_maps.cjs <calculator URL>.
const {chromium} = require('playwright');

async function benchmark() {
    const root = document.querySelector('script[type=module]').src;
    const {fieldMap} = await import(new URL('field.js',root));
    const catalog = await (await fetch(new URL('data/catalog.json',root))).json();
    const grating = {axis:'angle',fixed:1000,order:-1,density:1200,
        table:'Chantler total',substrate:{name:'Au',density:19.32}};
    const substrate = {name:'Si',density:2.33};
    const ml = {...grating,optic:'mlGrating',aspect:.5,substrate,pairs:40,
        top:{name:'C',density:1.7,width:3},bottom:{name:'W',density:19.3,width:2}};
    const zone = {optic:'zonePlate',axis:'angle',fixed:1000,order:1,zone:grating.substrate,
        table:grating.table,period:60,height:100,aspect:.5};
    const profiles = [
        {...grating,optic:'blazed',blaze:1.5,antiblaze:6},
        {...grating,optic:'laminar',aspect:.5,depth:15},
        {...ml,preset:'etched',geometry:'reflected'},
        {...ml,preset:'coated',geometry:'transmitted',base:13,depth:7.5},
        {...ml,preset:'checkerboard',geometry:'reflected',bottom:{...ml.bottom,width:3}},
        {...zone,geometry:'reflected',substrate},
        {...zone,geometry:'transmitted',base:0},
        {...zone,geometry:'transmitted',substrate,base:100},
    ];
    const median = values => values.sort((a,b)=>a-b)[Math.floor(values.length/2)];
    const result = [];
    for (const cfg of profiles) for (const tm of [false,true]) {
        const name = [cfg.preset ?? cfg.optic,cfg.geometry,cfg.base].filter(v=>v!=null).join(' ');
        const period = cfg.period ?? 1e6/cfg.density;
        const cutoff = Math.acos(1-catalog.ch/(10*period*cfg.fixed))*180/Math.PI;
        const probe = cfg.zone ? 90 : 2;
        const times = {cpu:[],gpu:[],resident:[]}, maxima = {gpu:{},resident:{}};
        async function compare(angle,kind,changes={},timed=false,profile=cfg) {
            const options = {samples:384,orders:8,periods:1,tm,kind,...changes};
            const fields = {};
            // Alternate which solver runs first.
            const order = Object.keys(times);
            for (const backend of times.cpu.length%2 ? order.reverse() : order) {
                const start = performance.now();
                const map = await fieldMap(catalog,profile,angle,{...options,backend});
                if (timed) times[backend].push(performance.now()-start);
                if (backend==='gpu' && map.backend!=='WebGPU + FP64') throw Error('Missing WebGPU result');
                if (backend==='resident' && map.backend!=='WebGPU FP32') throw Error('Missing FP32 result');
                fields[backend] = map.values;
            }
            for (const backend of ['gpu','resident']) {
                let error = 0, squared = 0;
                for (let i=0; i<fields.cpu.length; ++i) {
                    const d = fields.cpu[i]-fields[backend][i];
                    const diff = kind==='Phase' ? Math.atan2(Math.sin(d),Math.cos(d)) : d;
                    error = Math.max(error,Math.abs(diff));
                    squared += diff*diff;
                }
                // Phase can jump at field zeros. Report its maximum too, but
                // check the wrapped RMS over the map for this quantity.
                const rms = Math.sqrt(squared/fields.cpu.length);
                const tolerance = backend==='resident' ? .001 : cfg.zone ? .0002 : 5e-5;
                const accurate = kind==='Phase' ? rms<.001 && (cfg.optic!=='blazed' || error<.005) :
                    error<tolerance;
                if (!accurate)
                    throw Error([name,backend,kind,tm,angle,options.orders,error,rms].join(' '));
                if (kind==='Phase') maxima[backend].phaseRms = rms;
                maxima[backend][kind] = Math.max(maxima[backend][kind] ?? 0,error);
            }
            return fields;
        }
        for (const kind of ['Amplitude','Intensity','Normal flux','Absorption','Phase'])
            await compare(probe,kind);
        for (const angle of [cutoff-1e-5,cutoff,cutoff+1e-5])
            await compare(angle,'Intensity');
        // Moving the window changes the basis without changing its size.
        // Check material assignment when the selection crosses a cell seam.
        for (const xRange of [[.35,.63],[.86,1.14]]) {
            const limits = cfg.preset ? [9,15] : [2,8];
            await compare(probe,'Absorption',{limits,xRange,periods:2});
            await compare(probe,'Intensity',{limits,xRange,periods:2});
        }
        // Check changing grid sizes, including a matrix larger than the
        // default workgroup storage budget and reusing a larger read buffer.
        if (cfg.optic==='blazed') {
            await compare(1.42166667,'Intensity');
            await compare(2,'Intensity',{orders:9,samples:128});
            await compare(2,'Intensity',{samples:64});
            await compare(2,'Absorption',{limits:[-3,9],samples:257});
            await compare(2,'Intensity',{limits:[-12,-1]});
            await compare(2,'Intensity',{limits:[20,50]});
        } else if (cfg.optic==='laminar') {
            await compare(2,'Intensity',{},false,{...cfg,aspect:1});
            await compare(2,'Absorption',{},false,{...cfg,aspect:.37});
        } else if (cfg.preset) {
            const transmit = cfg.geometry==='reflected';
            await compare(7.2,'Intensity',{},false,{...cfg,aspect:.37,
                geometry:transmit?'transmitted':'reflected',base:transmit?0:null});
        } else if (cfg.base===0) {
            await compare(90,'Intensity',{},false,{...cfg,height:0});
            await compare(.6,'Intensity',{},false,{...cfg,axis:'radius',period:null,outerWidth:30});
        }
        for (let i=0; i<11; ++i) {
            if (cfg.zone) await compare(90,'Amplitude',{},true,{...cfg,fixed:950+10*i});
            else await compare(1.4+.1*i,'Amplitude',{},true);
        }

        // Use odd refinement ratios so coarse and fine pixel centres coincide.
        // Compare the change caused by refinement with the change in FP64.
        const refinement = [];
        async function refine(axis,levels) {
            let prev, previousDelta = Infinity;
            for (const level of levels) {
                const next = await compare(cutoff,'Intensity',{[axis]:level});
                if (prev) {
                    const delta = {};
                    for (const backend of ['cpu','resident']) {
                        const a = prev[backend], b = next[backend], stride = b.length/a.length;
                        let sum = 0, norm = 0;
                        for (let i=0; i<a.length; i++) {
                            const j = 256*(Math.floor(i/256)*stride+(stride-1)/2)+i%256;
                            sum += (b[j]-a[i])**2;
                            norm += b[j]**2;
                        }
                        delta[backend] = Math.sqrt(sum/norm);
                    }
                    if (!(Math.abs(delta.resident-delta.cpu)<.001)) throw Error('Refinement differs from FP64');
                    // Binary stacks have exact interfaces at every depth grid.
                    // Fourier truncation errors need not decrease monotonically.
                    if (cfg.optic==='blazed' && !(delta.resident<previousDelta))
                        throw Error('Field did not converge on '+axis+' refinement');
                    previousDelta = delta.resident;
                    refinement.push({axis,level,...delta});
                }
                prev = next;
            }
        }
        await refine('samples',[128,384,1152]);
        await refine('orders',[4,8,12,16]);
        result.push({name,polarization:tm?'p':'s',cpuMs:median(times.cpu),hybridMs:median(times.gpu),
                     residentMs:median(times.resident),maxima,refinement});
    }
    return result;
}

async function main() {
    const browser = await chromium.launch({channel:'chrome',headless:true});
    try {
        const page = await browser.newPage();
        await page.goto(process.argv[2] ?? 'http://127.0.0.1:8765/reflectivity/');
        await page.waitForFunction(() => document.getElementById('status').textContent.includes('points'),
                                   null,{timeout:15000});
        console.log(JSON.stringify(await page.evaluate(benchmark),null,2));
    } finally {
        await browser.close();
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
