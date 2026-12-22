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
    await page.waitForFunction(()=>document.querySelector('progress').value>0.05 || !document.querySelector('#error').hidden);
    assert.deepEqual(errors,[]);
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

    const scales=()=>page.locator('.axis input[type=number]').evaluateAll(fields=>fields.map(el=>el.valueAsNumber));
    const scaleValue=async (axis,value)=>{
        const id='#scale'+axis+'Value';
        await page.fill(id,String(value));
        await page.press(id,'Enter');
    };
    assert.equal(await page.getAttribute('#lockScale','aria-pressed'),'false');
    await page.click('#lockScale');
    await scaleValue('X',528);
    assert.deepEqual(await scales(),[528,1.6,144]);
    await page.fill('#scaleY','1');
    assert.deepEqual(await scales(),[3300,10,900]);
    await scaleValue('Z',1);
    assert.deepEqual(await scales(),[330,1,90]);
    await page.fill('#scaleY','7');
    const [sx,sy,sz]=await scales();
    assert.ok(sx===1e7 && Math.abs(sx/sy-330)<1e-8 && Math.abs(sz/sy-90)<1e-8);
    await scaleValue('Y',2.375);
    await page.click('#equalScale');
    assert.deepEqual(await scales(),[783.75,783.75,783.75]);
    await scaleValue('Z',4);
    assert.deepEqual(await scales(),[4,4,4]);
    await page.click('#resetScale');
    await scaleValue('Z',180);
    assert.deepEqual(await scales(),[660,2,180]);
    await page.click('#lockScale');
    await page.click('#equalScale');
    assert.deepEqual(await scales(),[660,660,660]);
    await scaleValue('Z',750);
    await page.click('#equalScale');
    assert.deepEqual(await scales(),[750,750,750]);
    await scaleValue('Y',800);
    await page.click('#equalScale');
    assert.deepEqual(await scales(),[800,800,800]);
    await scaleValue('X',11);
    assert.deepEqual(await scales(),[11,800,800]);
    await page.click('#resetScale');
    assert.deepEqual(await scales(),[330,1,90]);
    assert.equal(await page.textContent('#total'),total);
    assert.ok((await page.locator('#plots').screenshot()).equals(plots));

    // Only in orthographic mode should the source-to-slit separation
    // follow cos(azimuth) alone.
    const canvas=await page.locator('#world').boundingBox();
    const span=()=>page.locator('#labels .label').evaluateAll(labels=>
        parseFloat(labels[1].style.left)-parseFloat(labels[0].style.left));
    const frame=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>resolve())));
    await frame();
    assert.equal(await page.inputValue('#projection'),'perspective');
    const perspectiveSpan=await span();
    await page.selectOption('#projection','orthographic');
    await frame();
    const initialSpan=await span();
    assert.ok(Math.abs(initialSpan-perspectiveSpan)>1);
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
    assert.equal(await page.inputValue('#projection'),'orthographic');
    assert.ok(Math.abs(await span()-initialSpan)<.1);
    await page.selectOption('#projection','perspective');
    await frame();
    assert.ok(Math.abs(await span()-perspectiveSpan)<.1);
    assert.equal(await page.textContent('#total'),total);
    assert.deepEqual(await page.locator('#plots').screenshot(),plots);

    // Select the mirror by its label, then select it again on the actual
    // backing plate. Centering clears pan without resetting the rotation.
    const openView=async()=>{
        await page.click('#viewMenu');
        await page.waitForSelector('#navigation:popover-open');
    };
    const orient=async mode=>{
        await page.click('[data-frame="'+mode+'"]');
        await frame();
    };
    const preset=async name=>{
        await openView();
        await page.click('[data-preset="'+name+'"]');
        await frame();
    };
    const mirrorLabel=page.locator('#labels .label').nth(2);
    const label=await mirrorLabel.boundingBox();
    await page.mouse.click(label.x+label.width/2,label.y+label.height/2,{button:'right'});
    assert.equal(await page.inputValue('#viewTarget'),'Toroidal mirror');
    await orient('local');
    await preset('side');
    await page.mouse.click(x,y+7,{button:'right'});
    assert.equal(await page.inputValue('#viewTarget'),'Toroidal mirror');
    await orient('beamLocal');
    await page.mouse.move(x,y);
    await page.mouse.down({button:'middle'});
    await page.mouse.move(x+62,y+5);
    await page.mouse.up({button:'middle'});
    await openView();
    await page.selectOption('#viewTarget','Screen');
    assert.ok(await page.isDisabled('[data-frame=beamGlobal]'));
    await orient('center');
    const centerX=()=>page.locator('#labels .label').nth(3).evaluate(el=>parseFloat(el.style.left));
    assert.ok(Math.abs(await centerX()-canvas.width/2)<.1);
    await openView();
    assert.ok((await page.textContent('#viewFrame')).includes('Y local at Toroidal mirror'));
    assert.equal(await page.inputValue('#azimuth'),'0');
    await orient('global');
    await preset('front');
    await openView();
    assert.equal(await page.inputValue('#azimuth'),'89.99');
    await page.fill('#elevation','-15.25');
    await page.press('#elevation','Enter');
    await page.keyboard.press('Escape');
    await openView();
    assert.equal(await page.inputValue('#elevation'),'-15.25');
    await page.keyboard.press('Escape');
    await page.click('#fit');
    await frame();
    assert.ok(Math.abs(await span()-perspectiveSpan)<.1);
    assert.equal(await page.textContent('#total'),total);
    assert.ok((await page.locator('#plots').screenshot()).equals(plots));

    assert.equal(await page.inputValue('#colorAxis'),'xp');
    assert.equal(await page.getAttribute('[data-palette=xrt]','aria-pressed'),'true');
    const histogram=await page.locator('#histogram').boundingBox();
    await page.mouse.move(histogram.x+histogram.width*.5,histogram.y+20);
    await page.mouse.down();
    await page.mouse.move(histogram.x+histogram.width*.69,histogram.y+20,{steps:4});
    await page.mouse.up();
    await page.waitForFunction(()=>document.querySelector('#population').textContent.includes('%') &&
        document.querySelector('#status').textContent==='Paused');
    const fraction=parseFloat(await page.textContent('#population'));
    assert.ok(fraction>35 && fraction<41);
    const selectedPlots=await page.locator('#plots').screenshot();
    assert.notDeepEqual(selectedPlots,plots);

    // A theme change may redraw the scene, but only the plot background
    // control may change the actual histogram pixels.
    // Exclude the rounded corners where the page background shows through.
    const plotPixels=async selector=>{
        const {x,y,width,height}=await page.locator(selector).first().boundingBox();
        return page.screenshot({clip:{x:x+6,y:y+6,width:width-12,height:height-12}});
    };
    const footprint=()=>plotPixels('.plot canvas');
    const axisPlot=()=>plotPixels('#histogram');
    const paper='#histogramBackground';
    const theme=()=>page.getAttribute('html','data-theme');
    assert.equal(await theme(),'dark');
    assert.equal(await page.inputValue(paper),'dark');
    const darkMap=await footprint();
    const darkAxis=await axisPlot();
    const darkScene=await page.locator('#world').screenshot();
    const selection=await page.inputValue('#colorMax');
    await page.click('#theme');
    assert.equal(await theme(),'light');
    const lightScene=await page.locator('#world').screenshot();
    assert.ok(!lightScene.equals(darkScene));
    assert.ok((await footprint()).equals(darkMap));
    assert.ok((await axisPlot()).equals(darkAxis));
    await page.selectOption(paper,'white');
    const whiteMap=await footprint();
    assert.ok(!whiteMap.equals(darkMap));
    assert.ok(!(await axisPlot()).equals(darkAxis));
    assert.ok((await page.locator('#world').screenshot()).equals(lightScene));
    await page.click('#theme');
    assert.ok((await footprint()).equals(whiteMap));
    assert.ok((await page.locator('#world').screenshot()).equals(darkScene));
    await page.selectOption(paper,'dark');
    assert.ok((await page.locator('#plots').screenshot()).equals(selectedPlots));
    assert.ok((await axisPlot()).equals(darkAxis));
    assert.equal(await page.inputValue('#colorMax'),selection);
    assert.equal(await page.textContent('#total'),total);
    assert.equal(await page.textContent('#status'),'Paused');

    await page.click('[data-palette=intensity]');
    await page.waitForFunction(()=>document.querySelector('.key').textContent.includes('Peak'));
    assert.notDeepEqual(await page.locator('#plots').screenshot(),selectedPlots);
    const intensityMap=await footprint();
    await page.selectOption(paper,'white');
    assert.ok(!(await footprint()).equals(intensityMap));
    await page.selectOption(paper,'dark');
    assert.equal(await page.textContent('#total'),total);
    await page.click('#allColors');
    await page.waitForFunction(()=>document.querySelector('#population').textContent.startsWith('All') &&
        document.querySelector('#status').textContent==='Paused');
    await page.click('[data-palette=xrt]');
    await page.selectOption('#colorAxis','energy');
    await page.waitForFunction(()=>document.querySelector('#bounds').textContent.includes('9000 eV'));
    assert.ok(await page.isVisible('#energies'));
    await page.fill('#energies','8995, 9000, 9005');
    await page.fill('#energyParam','1, 2, 3');
    await page.click('#spectrum button');
    await page.waitForFunction(()=>document.querySelector('#bounds').textContent.includes('8994.6'));
    await page.fill('#colorMin','9002');
    await page.press('#colorMin','Enter');
    await page.waitForFunction(()=>document.querySelector('#population').textContent.includes('%'));
    assert.ok(Math.abs(parseFloat(await page.textContent('#population'))-50)<2);
    await page.fill('#distance','4.2');
    await page.press('#distance','Enter');
    await page.waitForFunction(()=>document.querySelector('#scale').textContent.includes('4.2 m'));
    assert.equal(await page.inputValue('#colorMin'),'9002');
    assert.ok(Math.abs(parseFloat(await page.textContent('#population'))-50)<2);
    await page.selectOption('#colorAxis','xp');
    await page.waitForFunction(()=>document.querySelector('#bounds').textContent.includes('mrad'));

    await page.evaluate(async()=>{
        const {camera,centerView,home,orbit}=await import('./scene.js');
        const scene={labels:[null,null,null,[0,9500,1890]]};
        const factors=[1.5,1,3];
        const rolled={...scene,elevation:-.53};
        // A rolled mirror reverses X and Z. Beam alignment must be computed
        // before the anisotropic scale, even when the downstream point moves.
        const t=.003,s=Math.sin(t),c=Math.cos(t);
        const mirror={center:[0,6000,0],beam:[0,3500,-3500*Math.tan(2*t)],
            axes:[[-1,0,0],[0,c,-s],[0,-s,-c]]};
        const downstream=[0,9500,90*mirror.beam[2]];
        const line={scale:[330,1,90],labels:[[0,0,0],null,mirror.center,downstream],
            targets:{mirror,screen:{center:downstream}}};
        const side=home(line,factors,false);
        side.az=side.el=0;
        for(const mode of ['local','beamLocal','beamGlobal']) {
            centerView(side,'mirror',mode);
            const cam=camera(line,side,1200,600,false,factors);
            const [x,y]=cam.project(mirror.center);
            if(Math.abs(x-600)+Math.abs(y-300)>1e-7) throw Error('Lost mirror center');
            const point=mode==='local'?[0,6000+100*c,-90*100*s]:downstream;
            if(Math.abs(cam.project(point)[1]-300)>1e-7 ||
                Math.sign(cam.axes[0][0])!==(mode==='beamGlobal'?1:-1))
                throw Error('Incorrect physical frame '+mode);
        }
        centerView(side,'screen');
        downstream[1]+=100;
        downstream[2]=90*(downstream[1]-6000)*mirror.beam[2]/3500;
        const aligned=camera(line,side,1200,600,false,factors);
        if(Math.abs(aligned.project(downstream)[0]-600)>1e-7 ||
            Math.abs(aligned.project(mirror.center)[1]-300)>1e-7)
            throw Error('Center or orientation failed to follow the screen');
        if(home(rolled,factors,false).height!==home({...scene,elevation:.53},factors,false).height)
            throw Error('Rolled mirror has different camera magnification');
        for(const inspect of [false,true]) {
            const view=home(scene,factors,inspect);
            const gains=inspect?[1,1,1]:factors;
            view.zoom=1.6;
            const pixels=(row,n)=>Math.hypot(...gains.map((g,i)=>row[i]*n/(2*g)));
            const project=()=>camera(scene,view,1200,600,inspect,factors);
            const baseline=pixels(project().right,1200);
            const pivot=inspect?[0,4000,0]:[0,4750,945];
            const ortho=camera(scene,view,1200,600,inspect,factors,false);
            const cam=project();
            const {az,el}=view;
            const across=[-Math.sin(az),Math.cos(az),0];
            const eye=[Math.cos(az)*Math.cos(el),Math.sin(az)*Math.cos(el),Math.sin(el)];
            const point=offset=>pivot.map((v,i)=>v+(200*across[i]+offset*eye[i])/gains[i]);
            const size=(camera,z)=>camera.project(point(z))[0]-600;
            if(!(size(cam,100)>size(cam,0) && size(cam,0)>size(cam,-100)) ||
                Math.abs(size(ortho,100)-size(ortho,-100))>1e-8 ||
                Math.abs(size(cam,0)-size(ortho,0))>1e-8)
                throw Error('Unexpected perspective or pivot magnification');
            view.dx=31;
            view.dy=-14;
            for(const z of [-100,100]) {
                const [x,y]=cam.project(point(z)), [u,v]=project().project(point(z));
                if(Math.abs(u-x-31)>1e-8 || Math.abs(v-y+14)>1e-8)
                    throw Error('Perspective pan depends on depth');
            }
            view.dx=view.dy=0;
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
    await openView();
    await page.selectOption('#viewTarget','Mirror');
    assert.ok(await page.isDisabled('[data-frame=local]'));
    await orient('center');
    await preset('top');
    await page.selectOption('#projection','orthographic');
    await frame();
    assert.equal(await page.textContent('#total'),'16,384 rays');
    await page.selectOption('#projection','perspective');
    await page.click('#inspect');
    await page.click('[data-mode=fixed]');
    await page.fill('#blur','2.3');
    await page.press('#blur','Enter');
    await page.waitForFunction(()=>document.querySelector('#sigma').textContent.includes('2.30'));
    assert.equal(await page.textContent('#total'),'16,384 rays');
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
        async function screenMap(maps,channel=3) {
            const [width,height]=maps.slice(14,16);
            const copy=device.createBuffer({size:width*height*16,
                usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
            const cmd=device.createCommandEncoder();
            cmd.copyTextureToBuffer({texture:sim.texture,origin:[0,3*512,0]},
                {buffer:copy,bytesPerRow:16*width},[width,height]);
            device.queue.submit([cmd.finish()]);
            await copy.mapAsync(GPUMapMode.READ);
            const values=new Float32Array(copy.getMappedRange().slice(0));
            copy.destroy();
            return values.filter((v,i)=>i%4===channel);
        }
        const rows=[];
        const sum=a=>a.reduce((s,v)=>s+v,0);
        const check=(ok,why)=>{if(!ok)throw Error(why);};
        // Exercise the actual scene shader with a known material. The green
        // channel is identical in the material and the beam, so a dark halo
        // from compositing against plot paper would change it.
        const code=await (await fetch('./view.wgsl')).text();
        const module=device.createShaderModule({code:code+`
            @group(0) @binding(11) var<storage,read_write> samples: array<vec4f>;
            @compute @workgroup_size(1) fn testFootprint() {
                let base=vec4f(.75,.5,.25,1);
                let dim=vec4f(.25,.5,.75,.25);
                samples[0]=footprint(vec4f(0),base);
                samples[1]=footprint(dim,base);
                samples[2]=footprint(dim,vec4f(base.rgb,.2));
                samples[3]=footprint(vec4f(dim.rgb,1),base);
            }`});
        const pipe=await device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'testFootprint'}});
        const pixels=device.createBuffer({size:64,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});
        const cmd=device.createCommandEncoder();
        const pass=cmd.beginComputePass();
        pass.setPipeline(pipe);
        pass.setBindGroup(0,device.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:[
            {binding:6,resource:{buffer:sim.style}},{binding:11,resource:{buffer:pixels}}]}));
        pass.dispatchWorkgroups(1);
        pass.end();
        device.queue.submit([cmd.finish()]);
        const expected=[.75,.5,.25,1, .625,.5,.375,1, .4375,.5,.5625,.4, .25,.5,.75,1];
        check((await read(pixels)).every((v,i)=>Math.abs(v-expected[i])<1e-6),'Footprint alpha blending');
        pixels.destroy();
        async function recolor(axis,selection) {
            sim.recolor(axis,selection);
            while(sim.remaining)await sim.advance(2*batch);
            return sim.resolve('raw');
        }
        for(const config of scenes) {
            const maps=await sim.reset(config);
            const a=await sim.resolve('adaptive');
            const initial=await read(sim.paths);
            await sim.advance(batch*3);
            const b=await sim.resolve('adaptive');
            const smoothed=await screenMap(maps);
            const raw=await sim.resolve('raw');
            const exact=await screenMap(maps);
            check(sum(raw.histogram)===raw.rays && raw.selected===raw.rays,'Missing angular samples');
            const pilotColors=await read(sim.rayColors);
            for(let i=0;i<1024;i++) {
                const t=Math.min(1,Math.max(0,.5+initial[12*i+10]*1000/(6*config.divergence)));
                for(let j=0;j<3;j++) {
                    const k=([5,3,1][j]+5.1*t)%6;
                    const expected=1-.85*Math.max(0,Math.min(k,4-k,1));
                    check(Math.abs(pilotColors[i*4+j]-expected)<1e-5,'Bad xrt hue');
                }
            }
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
            const full=await read(sim.counts);
            const positive=await recolor('xp',[0,sim.limits[1]]);
            check(positive.selected===sum(raw.histogram.slice(128)) &&
                positive.histogram.every((n,i)=>n===raw.histogram[i]),'Selection biased the 1D histogram');
            check(positive.accepted.every((n,k)=>n===0 && !raw.accepted[k] ||
                n>0 && n<raw.accepted[k]),'Range did not reach all maps');
            const selectedColors=await read(sim.rayColors);
            for(let i=0;i<1024;i++) check(selectedColors[4*i+3]===Number(initial[12*i+10]>=0),
                'Selected display paths disagree with histogram');
            // Pilot bounds can exclude later outliers in a footprint. The
            // axis histogram includes those rays in its outermost bins.
            let reflected;
            for(const key of ['zp','x','z','mx','my','sx','sz']) {
                const result=await recolor(key);
                if(key==='mx') {
                    reflected=result.selected;
                    check(reflected>=raw.accepted[2] && reflected>=raw.accepted[3] &&
                        result.accepted[0]>=reflected-(raw.rays-raw.accepted[0]) &&
                        result.accepted[0]<=reflected,'Invalid reflected population');
                }
                check(result.selected===sum(result.histogram) &&
                    result.selected===(reflected??result.rays),
                    'Wrong population for '+key);
                check(result.accepted[3]===raw.accepted[3],'Screen count changed for '+key);
            }
            const energy=await recolor('energy');
            if(config.distE==='lines') {
                check(energy.histogram[128]===raw.rays,'Monochromatic source was broadened');
                const red=await screenMap(maps,0);
                check(red.every((r,i)=>Math.abs(r-exact[i]*38/255)<1e-4),'RGB sum mismatch');
            } else {
                check(energy.histogram.every(n=>n>100 && n<400),'Flat band not sampled uniformly');
            }
            const intensity=await sim.resolve('raw',0,true);
            check(intensity.rays===raw.rays && intensity.accepted.every((n,i)=>n===raw.accepted[i]),
                'Recoloring restarted intensity');
            check((await read(sim.counts)).every((n,i)=>n===full[i]),'Replay modified original counts');
            const after=await read(sim.paths);
            if(!initial.every((v,i)=>v===after[i])) throw Error('Display rays changed');
            if(a.accepted[0]!==batch || b.accepted[0]<3.9*batch || b.accepted[3]<=a.accepted[3] ||
               !b.accepted.every((n,k)=>n===raw.accepted[k]) || b.sigmas[3]>=a.sigmas[3] ||
               !(raw.peaks[3]>=b.peaks[3]) || !(b.peaks[4]>0 && b.peaks[5]>0))
                throw Error('Unexpected histogram statistics for '+config.name);
            rows.push([config.name,Array.from(maps),Array.from(initial.slice(0,12*256))]);
        }
        const lines={...scenes[0],energies:[9000,9000.0001,9000.0002],energyWeights:[1,2,1]};
        await sim.reset(lines,'energy');
        const discrete=await sim.resolve('raw');
        const spikes=discrete.histogram.filter(n=>n>0);
        check(spikes.length===3 && Math.abs(spikes[1]/batch-.5)<.02,'Weighted lines lost precision');
        const single=await recolor('energy',[9000.0001,9000.0001]);
        check(single.selected===spikes[1],'Narrow line selection failed');
        await sim.reset({...scenes[0],distE:'normal',energies:[9000,2]},'energy');
        const gaussian=await recolor('energy',[8998,9002]);
        check(Math.abs(gaussian.selected/batch-.6827)<.02,'Incorrect Gaussian energy spread');
        device.destroy();
        return rows;
    });
    // Static mounts must be inspectable from every side, independent of the
    // previous beamline's caustic view, anisotropic scale and pause state.
    await page.click('#inspect');
    await page.waitForSelector('#sectionLabels .label');
    const names=await page.evaluate(async()=>{
        const {assembly,camera,centerView,home}=await import('./scene.js');
        const {stride}=await import('./optics.js');
        const {models,materials}=await (await fetch('./assemblies.json')).json();
        const ids=Object.fromEntries(Object.keys(materials).map((name,i)=>[name,i+1]));
        for(const model of models) {
            const scene=assembly(model,ids),{data,solidCount}=scene;
            const view=home(scene,[1,1,1],false);
            for(const [name,item] of Object.entries(scene.targets)) {
                centerView(view,name,item.axes?'local':'center');
                const cam=camera(scene,view,920,680,false,[1,1,1]);
                const [x,y]=cam.project(item.center);
                if(Math.abs(x-460)+Math.abs(y-340)>1e-6) throw Error('Off-center '+name);
            }
            if(!data.every(Number.isFinite) || solidCount%3 || !solidCount)
                throw Error('Invalid assembly mesh '+model.name);
            for(let i=0;i<data.length;i+=stride) {
                if(Math.abs(Math.hypot(data[i+10],data[i+11],data[i+12])-1)>1e-5 ||
                    data[i+13]<1 || data[i+13]>Object.keys(ids).length)
                    throw Error('Invalid surface normal or material '+model.name);
            }
        }
        return models.map(m=>[m.name,m.stages]);
    });
    for(const [name,stages] of names) {
        await page.selectOption('#scene',name);
        await page.waitForFunction(n=>document.querySelector('#total').textContent===n+' stages',stages);
        assert.equal(await page.textContent('#status'),'Static model');
        assert.equal(await page.inputValue('#projection'),'perspective');
        assert.ok(!await page.isVisible('#footprints') && !await page.isVisible('#inspect'));
        await page.mouse.move(400,360);
        await frame();
        const original=await page.locator('#world').screenshot();
        await page.selectOption('#projection','orthographic');
        await frame();
        assert.ok(!(await page.locator('#world').screenshot()).equals(original));
        await page.selectOption('#projection','perspective');
        await page.mouse.move(400,360);
        await page.mouse.down();
        await page.mouse.move(525,320);
        await page.mouse.up();
        await frame();
        assert.ok(!(await page.locator('#world').screenshot()).equals(original),name+' did not rotate');
        await page.click('#fit');
        await page.mouse.move(400,360);
        await frame();
        assert.ok((await page.locator('#world').screenshot()).equals(original),name+' did not reset');
    }
    await page.selectOption('#scene','glow_toroid.xml');
    await page.waitForFunction(()=>document.querySelector('#status').textContent==='Refining');
    assert.ok(await page.isVisible('#footprints') && await page.isVisible('#scales'));
    await page.selectOption(paper,'white');
    await page.click('#theme');
    await page.reload();
    await page.waitForFunction(()=>document.querySelector('progress').value>0);
    assert.equal(await theme(),'light');
    assert.equal(await page.inputValue(paper),'white');
    assert.deepEqual(errors,[]);
    return samples;
}

(async()=>{
    const browser=await chromium.launch({channel:'chrome',headless:true});
    try { console.log(JSON.stringify(await run(browser))); }
    finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
