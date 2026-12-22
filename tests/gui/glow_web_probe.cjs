// Browser regression test for a static export under a Pages-style prefix.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

async function run(browser) {
    const page = await browser.newPage();
    const url = 'http://localhost/xrt/glow/';
    const errors = [];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('console',msg=>{ if(msg.type()==='error') errors.push(msg.text()); });
    await page.route('**/*',route=>{
        const request=route.request().url();
        if(!request.startsWith(url)) {
            errors.push(request);
            return route.abort();
        }
        return route.fulfill({path:path.join(process.argv[2],request.slice(url.length)||'index.html')});
    });
    await page.goto(url);
    if(!await page.evaluate(async()=>!!(await navigator.gpu?.requestAdapter()))) return 'no WebGPU';
    await page.waitForFunction(()=>document.querySelector('progress').value>0 || !document.querySelector('#error').hidden);
    assert.deepEqual(errors,[]);
    // Advance beyond the pilot so an accidental restart can't look like a pause.
    await page.waitForFunction(()=>document.querySelector('progress').value>0.05);
    const before=await page.locator('progress').evaluate(el=>el.value);
    await page.fill('#scaleX','3');
    assert.equal(await page.inputValue('#scaleXValue'),'1000');
    await page.waitForFunction(p=>document.querySelector('progress').value>p,before);
    await page.click('#toggle');
    await page.waitForFunction(()=>document.querySelector('#status').textContent==='Paused');
    const total=await page.textContent('#total');
    const plots=await page.locator('#plots').screenshot();
    const world=await page.locator('#world').screenshot();
    await page.fill('#scaleYValue','2.375');
    await page.press('#scaleYValue','Enter');
    await page.fill('#scaleZ','2');
    assert.equal(await page.inputValue('#scaleZValue'),'100');
    assert.equal(await page.inputValue('#scaleYValue'),'2.375');
    assert.ok(Math.abs(+await page.inputValue('#scaleY')-Math.log10(2.375))<.0051);
    assert.equal(await page.inputValue('#scaleXValue'),'1000');
    assert.notDeepEqual(await page.locator('#world').screenshot(),world);
    assert.deepEqual(await page.locator('#plots').screenshot(),plots);
    await page.click('#resetScale');
    assert.equal(await page.inputValue('#scaleXValue'),'330');
    assert.equal(await page.inputValue('#scaleYValue'),'1');
    assert.equal(await page.inputValue('#scaleZValue'),'90');
    assert.equal(await page.textContent('#total'),total);

    // Horizontal separation of two points on the Y axis must follow just
    // cos(azimuth), with no automatic change to the magnification.
    const canvas=await page.locator('#world').boundingBox();
    const span=()=>page.locator('#labels .label').evaluateAll(labels=>
        parseFloat(labels[1].style.left)-parseFloat(labels[0].style.left));
    const frame=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>resolve())));
    await frame();
    const initialSpan=await span();
    const dx=Math.round(canvas.height/8);
    const x=Math.floor(canvas.x+canvas.width/2), y=Math.floor(canvas.y+canvas.height/2);
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(x+dx,y,{steps:5});
    await page.mouse.up();
    await frame();
    const angle=-.61-dx*240*Math.PI/180/canvas.height;
    assert.ok(Math.abs(await span()-initialSpan*Math.cos(angle)/Math.cos(-.61))<.1);
    await page.click('#fit');
    await frame();
    assert.ok(Math.abs(await span()-initialSpan)<.1);
    assert.equal(await page.textContent('#total'),total);
    assert.deepEqual(await page.locator('#plots').screenshot(),plots);

    await page.evaluate(async()=>{
        const {camera,home,orbit}=await import('./scene.js');
        const scene={labels:[null,null,null,[0,9500,1890]]};
        const factors=[1.5,1,3];
        for(const inspect of [false,true]) {
            const view=home(scene,factors,inspect);
            const gains=inspect?[1,1,1]:factors;
            view.zoom=1.6;
            const pixels=(row,n)=>Math.hypot(...gains.map((g,i)=>row[i]*n/(2*g)));
            const project=()=>camera(scene,view,1200,600,inspect,factors);
            const baseline=pixels(project().right,1200);
            for(const sign of [1,-1]) {
                orbit(view,975,sign*600,600);
                const {right,up}=project();
                if(Math.abs(view.az)>Math.PI || view.el!==sign*Math.PI/2 ||
                   !(Math.abs(pixels(right,1200)-baseline)<1e-9) ||
                   !(Math.abs(pixels(up,600)-baseline)<1e-9))
                    throw Error('Orbit changed magnification or failed to reach the pole');
            }
        }
    });
    await page.click('[data-mode=raw]');
    await page.waitForFunction(()=>document.querySelector('#sigma').textContent==='Unfiltered counts');
    await page.check('#caustic');
    await page.uncheck('#rays');
    await page.click('#inspect');
    await page.waitForSelector('#sectionLabels .label');
    await page.click('#inspect');
    await page.click('[data-mode=fixed]');
    await page.fill('#blur','2.3');
    await page.press('#blur','Enter');
    await page.waitForFunction(()=>document.querySelector('#sigma').textContent.includes('2.30'));
    assert.equal(await page.textContent('#total'),total);
    await page.fill('#width','0.25');
    await page.press('#width','Enter');
    await page.waitForFunction(()=>parseFloat(document.querySelector('#transmission').textContent)<25);
    assert.equal(await page.textContent('#total'),'16,384 rays');
    await page.selectOption('#scene','toroid_focus_lips.xml');
    await page.waitForFunction(()=>document.querySelectorAll('article:not([hidden])').length===3);
    assert.ok(await page.isVisible('#preview'));
    assert.equal(await page.inputValue('#scaleXValue'),'165');
    assert.equal(await page.inputValue('#scaleZValue'),'3');
    await page.click('#toggle');

    const samples=await page.evaluate(async()=>{
        const {simulation,batch}=await import('./simulation.js');
        const scenes=await (await fetch('./scenes.json')).json();
        const device=await (await navigator.gpu.requestAdapter()).requestDevice();
        const sim=await simulation(device);
        async function read(buf) {
            const data=device.createBuffer({size:buf.size,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
            const cmd=device.createCommandEncoder();
            cmd.copyBufferToBuffer(buf,0,data,0,buf.size);
            device.queue.submit([cmd.finish()]);
            await data.mapAsync(GPUMapMode.READ);
            const values=new Float32Array(data.getMappedRange().slice(0));
            data.destroy();
            return values;
        }
        async function screenMap(maps) {
            const [width,height]=maps.slice(14,16);
            const copy=device.createBuffer({size:width*height*4,
                usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
            const cmd=device.createCommandEncoder();
            cmd.copyTextureToBuffer({texture:sim.texture,origin:[0,3*512,0]},
                {buffer:copy,bytesPerRow:4*width},[width,height]);
            device.queue.submit([cmd.finish()]);
            await copy.mapAsync(GPUMapMode.READ);
            const values=new Float32Array(copy.getMappedRange().slice(0));
            copy.destroy();
            return values;
        }
        const rows=[];
        for(const config of scenes) {
            const maps=await sim.reset(config);
            const a=await sim.resolve('adaptive');
            const initial=await read(sim.paths);
            await sim.advance(batch*3);
            const b=await sim.resolve('adaptive');
            const smoothed=await screenMap(maps);
            const raw=await sim.resolve('raw');
            const exact=await screenMap(maps);
            if(exact.reduce((s,n)=>s+n,0)!==raw.accepted[3]) throw Error('Raw image count mismatch');
            // Compare a cross-section through the centre with an independent
            // 2D convolution, including the zero extension at the edges.
            const sigma=b.sigmas[3],radius=Math.ceil(3*sigma);
            const [w,h]=maps.slice(14,16);
            for(let x=0;x<w;x+=7) {
                let sum=0,norm=0;
                for(let i=-radius;i<=radius;i++) for(let j=-radius;j<=radius;j++) {
                    const weight=Math.exp(-(i*i+j*j)/(2*sigma*sigma));
                    norm+=weight;
                    if(x+i>=0 && x+i<w) sum+=weight*exact[(h/2+j)*w+x+i];
                }
                if(Math.abs(sum/norm-smoothed[w*h/2+x])>1e-5) throw Error('Gaussian mismatch');
            }
            const after=await read(sim.paths);
            if(!initial.every((v,i)=>v===after[i])) throw Error('Display rays changed');
            if(a.accepted[0]!==batch || b.accepted[0]<3.9*batch || b.accepted[3]<=a.accepted[3] ||
               !b.accepted.every((n,k)=>n===raw.accepted[k]) || b.sigmas[3]>=a.sigmas[3] ||
               !(raw.peaks[3]>=b.peaks[3]) || !(b.peaks[4]>0 && b.peaks[5]>0))
                throw Error('Unexpected histogram statistics for '+config.name);
            rows.push([config.name,Array.from(maps),Array.from(initial.slice(0,12*256))]);
        }
        device.destroy();
        return rows;
    });
    assert.deepEqual(errors,[]);
    return samples;
}

(async()=>{
    const browser=await chromium.launch({channel:'chrome',headless:true});
    try { console.log(JSON.stringify(await run(browser))); }
    finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
