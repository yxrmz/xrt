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
        const request=route.request().url().split('?')[0];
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
    // Left-click opens the element, right-click keeps Glow's orientation menu.
    await page.mouse.click(label.x+label.width/2,label.y+label.height/2);
    const mirrorRow=page.locator('[data-element="mirror"]');
    assert.ok(await mirrorRow.locator('[data-path="pitch"]').isVisible());
    assert.equal(await mirrorRow.locator('[data-path="pitch"]').inputValue(),'3');
    // Compare the optical scene above the scale sliders. Chrome can
    // rasterize the slider thumbs differently after compositing the axes.
    const sceneShot=()=>page.screenshot({clip:{...canvas,height:canvas.height-60}});
    const complete=await sceneShot();
    for(const layer of ['rays','footprint','surface','label','axes']) {
        const box=mirrorRow.locator('[data-layer="'+layer+'"]');
        await box.click();
        await frame();
        if(layer==='axes') assert.ok(await page.isVisible('#localAxes'));
        else if(layer==='label') assert.ok(await mirrorLabel.isHidden());
        else assert.ok(!(await sceneShot()).equals(complete),layer+' toggle');
        await box.click();
        await frame();
    }
    assert.ok((await sceneShot()).equals(complete));
    assert.equal(await page.textContent('#total'),total);
    assert.deepEqual(await page.locator('#plots').screenshot(),plots);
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
    // Pan the screen out of sight, then recover the same view from its collapsed row.
    const centeredSpan=await span();
    await page.mouse.move(canvas.x+canvas.width*.15,y);
    await page.mouse.down({button:'middle'});
    await page.mouse.move(canvas.x+canvas.width*.85,y);
    await page.mouse.up({button:'middle'});
    await frame();
    assert.ok(await centerX()>canvas.width);
    await page.click('[data-center="screen"]');
    await frame();
    assert.ok(Math.abs(await centerX()-canvas.width/2)<.1);
    assert.ok(Math.abs(await span()-centeredSpan)<.1);
    assert.ok(!await page.locator('[data-element="screen"]').evaluate(el=>el.open));
    assert.ok(await mirrorRow.evaluate(el=>el.open));
    await openView();
    assert.equal(await page.inputValue('#viewTarget'),'Screen');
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

    assert.equal(await page.inputValue('#colorAxis'),'energy');
    await page.selectOption('#colorAxis','xp');
    await page.waitForFunction(()=>document.querySelector('#bounds').textContent.includes('mrad'));
    assert.equal(await page.textContent('#total'),total);
    assert.equal(await page.getAttribute('[data-palette=xrt]','aria-pressed'),'true');
    await page.locator('#histogram').scrollIntoViewIfNeeded();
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
    await page.click('[data-center="mirror"]');
    assert.equal(await page.getAttribute('#inspect','aria-pressed'),'false');
    await openView();
    assert.equal(await page.inputValue('#viewTarget'),'Toroidal mirror');
    await page.keyboard.press('Escape');
    await page.click('[data-mode=fixed]');
    await page.fill('#blur','2.3');
    await page.press('#blur','Enter');
    await page.waitForFunction(()=>document.querySelector('#sigma').textContent.includes('2.30'));
    assert.equal(await page.textContent('#total'),'16,384 rays');
    await page.fill('#width','0.25');
    await page.press('#width','Enter');
    await page.waitForFunction(()=>parseFloat(document.querySelector('#transmission').textContent)<25);
    assert.equal(await page.textContent('#total'),'16,384 rays');
    const slitRow=page.locator('[data-element="slit"]');
    await slitRow.locator('summary').click();
    const blade=slitRow.locator('[data-path="blades.left"]');
    assert.equal(await blade.inputValue(),'-0.125');
    await blade.fill('-0.375');
    await blade.press('Enter');
    assert.equal(await page.inputValue('#width'),'0.5');
    assert.equal(await slitRow.locator('[data-path="blades.right"]').inputValue(),'0.125');
    await slitRow.locator('.scanOpen').click();
    const scanFields=page.locator('#scanTracks input');
    for(const [i,v] of ['-0.5','0.05'].entries()) await scanFields.nth(i).fill(v);
    await page.fill('#scanPoints','4');
    await page.click('#scanRun');
    await page.waitForSelector('#scanMonitors svg circle:nth-of-type(4)',{state:'visible'});
    assert.equal(await page.textContent('#total'),'262,144 rays');
    const curve=await page.locator('#scanMonitors circle').evaluateAll(nodes=>nodes.map(n=>+n.getAttribute('cy')));
    assert.ok(curve[0]<curve[3]);
    assert.equal(await blade.inputValue(),'0.05');
    await page.click('#reset');
    assert.equal(await page.inputValue('#width'),'1.5');
    assert.equal(await blade.inputValue(),'-0.75');
    assert.equal(await page.locator('#scanMonitors circle').count(),0);
    assert.ok(await page.isHidden('#scanPanel'));
    await page.selectOption('#scene','toroid_focus_lips.xml');
    await page.waitForFunction(()=>document.querySelectorAll('article:not([hidden])').length===3);
    assert.ok(await page.isChecked('#figureMode'));
    const seedField=page.locator('[data-path="figureError.baseFE.baseFE.seed"]');
    const originalSeed='130611874515324953496543486510706783452';
    assert.equal(await seedField.inputValue(),originalSeed);
    assert.equal(await page.inputValue('[data-path="figureError.baseFE.bumpHeight"]'),'100');
    await page.locator('details[data-element]').nth(1).locator('summary').click();
    const editedSeed=String(BigInt(originalSeed)+1n);
    await seedField.fill(editedSeed);
    await seedField.press('Enter');
    const currentSeed=()=>page.evaluate(()=>window.webGlow.beamline().elements[1]
        .properties['figureError.baseFE.baseFE.seed'].value);
    assert.equal(await currentSeed(),editedSeed);
    await page.uncheck('#figureMode');
    await page.click('#reset');
    assert.ok(await page.isChecked('#figureMode'));
    assert.equal(await currentSeed(),originalSeed);
    assert.equal(await seedField.inputValue(),originalSeed);
    assert.ok(await page.isVisible('#preview'));
    assert.equal(await page.inputValue('#scaleXValue'),'165');
    assert.equal(await page.inputValue('#scaleZValue'),'3');
    await page.click('#toggle');

    const samples=await page.evaluate(async()=>{
        const {simulation,batch,shader,target,bindings}=await import('./simulation.js');
        const {pathFloats,maxElements}=await import('./propagation.js');
        const {readQook}=await import('./qook.js');
        const {scanURL,compatibility}=await import('./library.js');
        const check=(ok,why)=>{if(!ok)throw Error(why);};
        const {spectrumStats}=await import('./plotProfiles.js');
        const shape=spectrumStats([0,1,4,2,0],[7997.5,8002.5]);
        check(Math.abs(shape.center-(8000+1/7))<1e-10 && Math.abs(shape.rms-Math.sqrt(20)/7)<1e-10 &&
            Math.abs(shape.fwhm-5/3)<1e-10,'Weighted color histogram statistics');
        check(!spectrumStats([0,0],[0,1]) && spectrumStats([3,1,0],[0,1]).fwhm===null,
            'Empty or clipped color histogram');
        const catalog=await scanURL('./templates/catalog.json');
        const projects=await Promise.all(catalog.files.map(async item=>readQook(await item.read(),item.path)));
        const scenes=['glow_toroid.xml','toroid_focus.xml','toroid_focus_lips.xml','BioXAS_Main.xml']
            .map(name=>projects.find(s=>s.name===name));
        for(const [i,project] of projects.entries()) {
            const actual=compatibility(project);
            if(catalog.files[i].hint!==actual)
                throw Error('Update compatibility.json for '+project.name+' to '+actual);
            if(!project.xml.length) throw Error('Empty '+project.name);
            if(project.layout && project.layout.length!==project.xml.length) throw Error('Incomplete layout');
            if(project.name==='P02_PD.xml') {
                const at=name=>project.layout.find(n=>n.name===name);
                check(project.layout.length===12 && project.reason.includes('Powder diffraction'),
                    'P02 full layout must stop at the powder sample');
                check(Math.abs(at('LP2').center[0]-529.19832)<.001 &&
                    Math.abs(at('PowderSample').center[0]-529.19832)<.001,
                    'P02 horizontal Laue offset');
                check(project.sourcePaths[0].steps.at(-1).name==='Slit_EH','P02 illumination at the slit');
            }
        }
        const device=await (await navigator.gpu.requestAdapter()).requestDevice();
        const sim=await simulation(device);
        // A plane wave on two parallel, tilted faces, close to the BioXAS
        // DCM geometry. Test well inside the reflected aperture but far off
        // axis, where a single whole-row estimate misses the stationary point.
        const {waveGPU}=await import('./waveGPU.js');
        const gpu=await waveGPU(device,sim,()=>true);
        async function flatGap(nx) {
            const ny=193,s=.4036,c=Math.sqrt(1-s*s),k=2*Math.PI*8000/.001239841984332;
            const dx=12/(nx-1),dy=4.6/(ny-1);
            const points=new Float32Array(12*nx*ny);
            for(let j=0;j<ny;j++) for(let i=0;i<nx;i++) {
                const x=-6+i*dx,y=-2.3+j*dy;
                points.set([x,y*c,y*s,0,0,s,-c,s,1,0],12*(j*nx+i));
            }
            const receivers=[];
            for(let j=-10;j<=10;j++) for(let i=0;i<=12;i++) {
                const x=4.1+i*.1,y=j*.15;
                receivers.push(x,16.11+y*c,y*s,0);
            }
            const field=await gpu.integrate(points,new Float32Array(receivers),nx,ny,k);
            for(let i=0;i<field.length;i+=2) {
                const a=k*dx*dy/(4*Math.PI)*Math.hypot(field[i],field[i+1]);
                if(!(Math.abs(a-1)<.02)) throw Error('Short gap amplitude at '+nx+' × '+ny+' = '+a);
            }
        }
        await flatGap(193);
        await flatGap(385);
        const crystalProjects=projects.filter(p=>p.name.startsWith('1crystal'));
        for(const p of crystalProjects) {
            if(!p.singleCrystal || p.energies.join()!=='9990,10010') throw Error('Single crystal XML');
            await sim.reset(p);
            const r=await sim.resolve('raw');
            if(!(r.quality[2].power>0 && r.quality[2].power<r.accepted[2])) throw Error('Single crystal diffraction');
        }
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
        async function screenMap(maps,channel=3,k=sim.line.screen) {
            const [width,height]=maps.slice(4*k+2,4*k+4);
            const copy=device.createBuffer({size:width*height*16,
                usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
            const cmd=device.createCommandEncoder();
            cmd.copyTextureToBuffer({texture:sim.texture,origin:[0,k*128,0]},
                {buffer:copy,bytesPerRow:16*512},[512,128]);
            device.queue.submit([cmd.finish()]);
            await copy.mapAsync(GPUMapMode.READ);
            const values=new Float32Array(copy.getMappedRange().slice(0));
            copy.destroy();
            return values.filter((v,i)=>i%4===channel);
        }
        const rows=[];
        const sum=a=>a.reduce((s,v)=>s+v,0);
        const powder=projects.find(p=>p.name==='P02_PD.xml').sourcePaths[0];
        // A horizontal on-axis polarization is pi in the horizontal
        // diffraction plane. Keep the Si(111) setting fixed while
        // probing Si(333). Desktop CrystalFromCell references.
        for(const [energy,power] of [[60000,.91398667],[180000,.61265117]]) {
            await sim.reset({...powder,magnet:null,widths:[0,0,0,0],distE:'lines',
                energies:[energy],alignmentRays:batch});
            const {nodes,screen}=sim.line;
            const hits=await read(sim.paths),start=4+4*maxElements;
            check(screen===6 && nodes[3].laue===3 && nodes[4].laue===3 &&
                Math.abs(nodes[3].pitch-Math.PI/2-.03302678)<1e-7 &&
                Math.abs(nodes[4].center[0]-529.19835)<.001 &&
                Math.abs(nodes[screen].center[0]-529.19835)<.001,'Laue double deflection');
            check(Math.abs(hits[start+3]-power)<.0001 &&
                Math.abs(hits[start+screen]-power**2)<.0002,'Laue power at '+energy);
            if(energy===60000) {
                const theta=.033026780255381666;
                const sine=Math.fround(nodes[3].braggEnergy/energy);
                const data=new Float32Array([-1,0,1].flatMap(x=>{
                    const a=theta+x*1e-6;
                    return [0,0,Math.cos(a),sine-Math.sin(a)];
                }));
                const field=await gpu.factors(data,3,0,false);
                const expected=[-.897282,.003754,-.898151,.003774,
                    .401649,-.870528,.400503,-.868092,.578328,.686051,.578899,.686705];
                check(field.every((v,i)=>Math.abs(v-expected[i])<.00002),'Laue complex rocking curve');
                // FP64 two-beam TT, 200 µm symmetric Si(111), +1.25 µrad.
                // An incident Gaussian narrow across the diffraction plane
                // resolves the transverse phase acquired inside the plate.
                const {laueResponse}=await import('./laue.js');
                // Each local direction must select its own complex σ,π
                // coefficient, including off-axis points on the same grid.
                const points={node:{...nodes[3],laueModel:'pointwise'},mid:1,
                    samples:[-1,0,1].map(x=>{
                        const a=theta+x*1e-6,[,y,z]=nodes[3].axes;
                        return {direction:y.map((v,j)=>-v*Math.sin(a)-z[j]*Math.cos(a))};
                    })};
                const local=await laueResponse(gpu,sim.line,points,3,energy,()=>true);
                check(local.length===expected.length &&
                    local.every((v,i)=>Math.abs(v-expected[i])<.00002) &&
                    Math.abs(points.efficiency[1]-power)<.00002,'Pointwise Laue amplitudes');
                const nx=63,ny=255,mid=(nx*ny-1)/2,dx=.000032,dy=.0002;
                const angle=theta+1.25e-6,v=-Math.sin(angle),samples=[];
                const beam=new Float32Array(2*nx*ny);
                for(let j=0;j<ny;j++) for(let i=0;i<nx;i++) {
                    const x=(i-31)*dx,y=(j-127)*dy;
                    samples.push({pos:[x,y,0],direction:[0,v,-Math.cos(angle)],path:y*v});
                    beam[2*(j*nx+i)]=Math.exp(-.25*((x/.0001)**2+(y/.0017)**2));
                }
                const node={...nodes[3],axes:[[1,0,0],[0,1,0],[0,0,1]],exitDepth:nodes[3].thickness};
                const g={node,nx,ny,mid,dx,dy,samples,field:beam,pi:beam.slice()};
                await laueResponse(gpu,sim.line,g,3,energy,()=>true);
                for(const [i,re,im,rp,ip] of [[mid,-.48223438,.10504253,-.48347941,.10532590],
                    [137*nx+34,-.36745514,-.14616719,-.36815032,-.14531925],
                    [112*nx+37,-.10862019,.15250599,-.10907067,.15205671]]) {
                    check(Math.hypot(g.field[2*i]-re,g.field[2*i+1]-im,
                        g.pi[2*i]-rp,g.pi[2*i+1]-ip)<.00002,'Complex Laue exit field');
                }
            }
        }
        async function fourCrystals() {
            const p=projects.find(p=>p.name==='4crystals.xml');
            check(p.steps.length===8 && p.steps[2].alpha===.25 && p.steps[3].alpha===-.25,
                'Missing asymmetric crystal pair');
            // One on-axis sigma ray at alignE. The references are from
            // desktop BeamLine.auto_align and OE.reflect, including the
            // signed refraction correction and the quartz backreflection.
            const mono={...p,magnet:null,widths:[0,0,0,0],distE:'lines',energies:[2840],
                alignmentRays:batch};
            await sim.reset(mono);
            const {nodes}=sim.line;
            const first=(await read(sim.paths)).slice(0,pathFloats);
            const powers=first.slice(4+4*maxElements,4+4*maxElements+8);
            const reference=[1,1,.57605425,.33182118,.33182118,.15075892,.06849548,.06849548];
            for(const [k,n] of nodes.entries()) {
                const z=k<3?0:k<6?3336.571857:3269.791300;
                check(Math.abs(n.center[2]-z)<.05,n.name+' center '+n.center[2]);
                check(Math.abs(powers[k]-reference[k])<.004*reference[k],n.name+' flux '+powers[k]);
            }
            check(first[4+5*4+3]>0 && first[4+6*4+3]>0 && nodes[6].center[1]<nodes[5].center[1],
                'Missing backward quartz segment');
            await sim.reset({...mono,materials:false});
            const ideal=(await read(sim.paths)).slice(0,pathFloats);
            check(ideal[4+4*maxElements+7]===1 && first.slice(4,36).every((v,i)=>v===ideal[i+4]),
                'Material toggle moved the diffraction path');
        }
        await fourCrystals();
        // A finite asymmetric wafer from the calculator catalog, with no
        // pre-exported WebGlow response. Return the GPU launches to NumPy.
        async function germanium() {
            const xml=await catalog.files.find(f=>f.path==='1crystal.xml').read();
            const p=await readQook(xml.replace('materials.CrystalSi','materials.crystals.Ge')
                .replace('<t type="param">None','<t type="param">0.002')
                .replace('<alpha type="param">None','<alpha type="param">0.09'),'Ge.xml');
            check(p.steps?.[1].optical.type==='Ge',p.reason||'Missing Ge preset');
            await sim.reset({...p,magnet:null,widths:[0,0,0,0],energies:[9998,10002]});
            const rays=await read(sim.paths);
            return Array.from({length:1024},(_,i)=>{
                const j=i*pathFloats;
                return [9998+rays[j+3],rays[j+4+4*maxElements+1]];
            });
        }
        const ge=await germanium();
        async function compareUndulators() {
            const {packMagnet}=await import('./propagation.js');
            const project=projects.find(p=>p.name==='canted_undulators.xml');
            const paths=project.sourcePaths;
            check(!project.layout && paths?.length===3,'Expected three canted sources');
            await sim.reset(project);
            const {nodes,outputs}=sim.line;
            check(sim.streams.length===3 && outputs.join()==='2,4,6' &&
                sim.line.reference===5 && sim.line.start.join()==='10,500,0','Combined canted graph');
            check(nodes[4].center[0]<-77 && nodes[6].center[0]>53,'Canted detectors in common frame');
            const pilots=[];
            for(const s of sim.streams) {
                const pilot=await read(s.paths),src=s.emitter.index;
                for(let i=0;i<batch;i++) {
                    const j=i*pathFloats+4;
                    check(pilot[j+4*src+3]===1,'Missing emission point');
                    for(const [k,n] of nodes.entries()) {
                        const parent=pilot[j+4*k+3];
                        if(n.sourceIndex!==src) check(parent===0,'Ray crossed into another source path');
                        else if(k!==src && parent) check(Math.abs(parent)===n.inputs[0]+1,'Wrong segment parent');
                    }
                }
                pilots.push(pilot.slice(0,128*pathFloats));
            }
            await sim.advance(batch);
            const combined=await sim.resolve('raw');
            check(combined.accepted.slice(0,7).every(n=>n>0) &&
                combined.accepted[2]<combined.rays && combined.accepted[4]>.99*combined.rays &&
                combined.accepted[6]>.99*combined.rays && sum(combined.histogram)===3*combined.rays,
                'Missing or double-counted canted rays');
            const angles=await recolor('xp');
            check(sim.limits[0]<-43.6 && sim.limits[1]>43.6 && angles.selected===3*combined.rays,
                'Combined source angle limits');
            const right=await recolor('xp',[43,sim.limits[1]]);
            check(!right.accepted.slice(0,5).some(Boolean) && right.accepted[6]===combined.accepted[6],
                'Selection did not isolate the positive-angle source');
            await sim.reset({...project,detector:2});
            const bm=await sim.resolve('raw');
            check(sim.line.reference===1 && bm.accepted[7]>0 && bm.accepted[8]>0,
                'Bending magnet aperture caustic');
            for(const [j,s] of sim.streams.entries()) {
                const rays=await read(s.paths);
                check(pilots[j].every((v,i)=>i%pathFloats===2 || v===rays[i]),'Detector changed a canted ray');
            }
            const result=[];
            for(const p of paths.slice(1)) {
                await sim.reset(p,'xp');
                const {yaw}=p.magnet.undulator;
                const center=-1000*Math.tan(yaw);
                check(sim.limits[0]<center && sim.limits[1]>center,'Canted X′ color range');
                const [cx,cy]=sim.line.nodes[sim.line.screen].center;
                const rays=await read(sim.paths);
                const together=pilots[p.stream],end=outputs[p.stream],src=nodes[end].sourceIndex;
                check(sim.streams.length===1 && Math.abs(cx+10-nodes[end].center[0])<.0001,
                    'Isolated detector alignment differs from combined view');
                for(let j=0;j<together.length;j+=pathFloats)
                    check(rays[j]===together[j] && rays[j+3]===together[j+3] &&
                        rays[j+4]===together[j+4+4*src] && Math.abs(rays[j+8]-together[j+4+4*end])<.0001,
                        'Isolated and combined undulator launches or hits disagree');
                let meanX=0;
                for(let i=0;i<batch;i++) {
                    const j=i*pathFloats;
                    const x=rays[j+4];
                    meanX+=x*Math.cos(yaw)+(cy-x*Math.sin(yaw))*rays[j];
                    check(Math.abs(rays[j]+Math.tan(yaw))<.0002 && rays[j+3]>=0 &&
                        rays[j+3]<100 && rays[j+11]>0,'Invalid canted launch');
                }
                // The elliptical source can be asymmetric about its axis.
                check(Math.abs(cx-meanX/batch)<.0001,'Canted screen alignment');
                const cdf=await read(sim.cdf),magnet=packMagnet(p);
                const [lo,width,,,theta,psi,nx,nz,ne]=magnet;
                const cells=ne*nz*nx,pol=cells+ne*nz;
                check(cdf[pol-1]===1,'Undulator CDF normalization');
                const samples=[];
                for(const e of [3,17,28]) for(const z of [10,39]) {
                    const row=e*nz+z;
                    const marginal=cdf[cells+row]-cdf[cells+row-1];
                    for(const x of [7,29,54]) {
                        const i=row*nx+x;
                        samples.push([lo+width*(e+.5)/ne,theta*((2*x+1)/nx-1),psi*((2*z+1)/nz-1),
                            marginal*(cdf[i]-cdf[i-1]),cdf[pol+i],cdf[pol+cells+i],cdf[pol+2*cells+i]]);
                    }
                }
                result.push(samples);
                if(p.Kx) {
                    await sim.reset({...p,phaseDeg:-p.phaseDeg});
                    const changed=await read(sim.cdf);
                    check(changed[pol+2*cells]*cdf[pol+2*cells]<0,'Phase edit kept stale polarization');
                }
            }
            const planar=paths[2];
            const near={...planar,energies:[9050,9050],terminationPeriods:2,
                magnet:{...planar.magnet,undulator:{...planar.magnet.undulator,R0:1000}}};
            await sim.reset(near);
            const cdf=await read(sim.cdf);
            check(cdf[64*65-1]===1 && cdf.every(Number.isFinite),'Terminated near-field distribution');
            return result;
        }
        const undulators=await compareUndulators();
        // Two interleaved geometric sources with disjoint photon energies.
        const pair=await readQook(`<Project><line><_object>BeamLine</_object>
            <a><_object>GeometricSource</_object><properties><center>[0,0,0]</center>
            <energies>[8000]</energies></properties><shine><_object>shine</_object>
            <output><beamGlobal>A</beamGlobal></output></shine></a>
            <b><_object>GeometricSource</_object><properties><center>[1,50,0]</center>
            <energies>[9000]</energies></properties><shine><_object>shine</_object>
            <output><beamGlobal>B</beamGlobal></output></shine></b>
            <one><_object>Screen</_object><properties><center>[0,300,0]</center></properties>
            <expose><_object>expose</_object><parameters><beam>A</beam></parameters></expose></one>
            <two><_object>Screen</_object><properties><center>[1,300,0]</center></properties>
            <expose><_object>expose</_object><parameters><beam>B</beam></parameters></expose></two>
            </line></Project>`,'pair.xml');
        check(pair.sourcePaths?.[0].xml[1].id==='one' && pair.steps[3].inputs[0]===1,'Named source routing');
        await sim.reset(pair);
        const pairStats=await sim.resolve('raw');
        check(pairStats.histogram[0]===batch && pairStats.histogram[255]===batch,'Shared physical energy axis');
        const lineProfile=await sim.inspect(1,'energy',true);
        const mono=spectrumStats(lineProfile.spectrum,lineProfile.limits,lineProfile.lineEnergy);
        check(mono.center===9000 && mono.rms===0 && mono.fwhm===null,'Monochromatic line statistics');
        const highEnergy=await recolor('energy',[8999,9001]);
        check(highEnergy.accepted.slice(0,4).join()===[0,batch,0,batch].join(),'Cross-source energy filtering');
        // Exercise the actual scene shader with a known material. The green
        // channel is identical in the material and the beam, so a dark halo
        // from compositing against plot paper would change it.
        const module=await shader(device,'view.wgsl',`
            @group(0) @binding(11) var<storage,read_write> samples: array<vec4f>;
            @compute @workgroup_size(1) fn testFootprint() {
                let base=vec4f(.75,.5,.25,1);
                let dim=vec4f(.25,.5,.75,.25);
                samples[0]=footprint(vec4f(0),base);
                samples[1]=footprint(dim,base);
                samples[2]=footprint(dim,vec4f(base.rgb,.2));
                samples[3]=footprint(vec4f(dim.rgb,1),base);
            }`);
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
            if(!selection) check(!sim.remaining,'Full axis replayed rays for '+axis);
            while(sim.remaining)await sim.advance(2*batch);
            return sim.resolve('raw');
        }
        for(const config of scenes.filter(s=>!s.steps)) {
            const maps=await sim.reset(config,'xp');
            const a=await sim.resolve('adaptive');
            const initial=await read(sim.paths);
            await sim.advance(batch*3);
            const b=await sim.resolve('adaptive');
            const smoothed=await screenMap(maps);
            const raw=await sim.resolve('raw');
            const exact=await screenMap(maps);
            check(sum(raw.histogram)===raw.rays && raw.selected===raw.rays,'Missing angular samples');
            // Source outliers can land outside just one image bound.
            // Each marginal must include every hit on its own axis.
            const src=await sim.inspect(0,'xp',true);
            const weights=bins=>bins.filter((_,i)=>i%4===3);
            check(src.spectrum.every((v,i)=>v===raw.histogram[i]) && src.hits===raw.accepted[0] &&
                src.profiles.every((row,i)=>row.length===4*maps[i+2] &&
                    sum(weights(row))>=src.hits && sum(weights(row))<=raw.rays),'Independent source profiles');
            const image=await sim.inspect(3,'energy',true);
            const [columns,rowTotals]=image.profiles.map(weights);
            exact.forEach((v,i)=>{columns[i%columns.length]-=v;rowTotals[Math.floor(i/columns.length)]-=v;});
            check(columns.every(n=>n>=0) && rowTotals.every(n=>n>=0) &&
                image.hits===raw.accepted[3] && sum(image.spectrum)>=image.hits,'Screen profile orientation');
            check((await screenMap(maps)).every((v,i)=>v===exact[i]),'Local color changed the scene atlas');
            const pilotColors=await read(sim.rayColors);
            for(let i=0;i<1024;i++) {
                const t=Math.min(1,Math.max(0,.5+initial[pathFloats*i]*1000/(2*sim.limits[1])));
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
            const filtered=await sim.inspect(0,'',true);
            check(sum(filtered.spectrum)===positive.selected &&
                (await sim.inspect(0,'energy',true)).hits===src.hits,
                'Follow scene and full color axes must keep separate populations');
            check(positive.selected===sum(raw.histogram.slice(128)) &&
                positive.histogram.every((n,i)=>n===raw.histogram[i]),'Selection biased the 1D histogram');
            check(positive.accepted.every((n,k)=>n===0 && !raw.accepted[k] ||
                n>0 && n<raw.accepted[k]),'Range did not reach all maps');
            const selectedColors=await read(sim.rayColors);
            for(let i=0;i<1024;i++) check(selectedColors[4*i+3]===Number(initial[pathFloats*i]>=0),
                'Selected display paths disagree with histogram');
            // Pilot bounds can exclude later outliers in a footprint. The
            // axis histogram includes those rays in its outermost bins.
            let reflected;
            for(const key of ['zp','x','z','mx','my','xzprime','sx','sz']) {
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
            rows.push([config.name,Array.from(maps.slice(0,24)),pathFloats,Array.from(initial.slice(0,pathFloats*256))]);
            if(config.name==='toroid_focus.xml') {
                const xml=await catalog.files.find(f=>f.path===config.name).read();
                const seed=config.figures[0].seed;
                const altered=await readQook(xml.replace(seed,String(BigInt(seed)+1n)),'other.xml');
                await sim.reset(altered);
                const other=await read(sim.paths);
                await sim.reset({...config,applyFigures:false});
                const ideal=await read(sim.paths);
                check(initial.some((v,i)=>i%pathFloats===18 && Math.abs(v-ideal[i])>.001),
                    'No figure error at screen');
                check(initial.some((v,i)=>i%pathFloats===18 && v!==other[i]),'Low seed bit ignored');
                check(initial.every((v,i)=>i%pathFloats>=8 || v===ideal[i]),'Changed launch with ideal surface');
                await sim.reset(await readQook(xml,'renamed.xml'));
                check((await read(sim.paths)).every((v,i)=>v===initial[i]),'Reload changed seeded surface');
                const cycle=await readQook(xml.replace('gaussianBump01</baseFE>','waviness01</baseFE>'),'cycle.xml');
                check(compatibility(cycle)==='idealized','Circular figure error chain');
            }
        }
        const roughBio=projects.find(p=>p.name==='BioXAS_Main_figerr.xml');
        check(roughBio.figures[0].seed==='309050513322318869414767123371457748157','Lost BioXAS seed bits');
        await sim.reset(roughBio);
        check(sim.line.nodes.some(n=>n.figureAddress) && (await read(sim.paths)).every(Number.isFinite),
            'BioXAS roughness was not applied');
        const bio=scenes.find(s=>s.name==='BioXAS_Main.xml');
        const ranges=await sim.reset(bio);
        check(sim.limits[0]===7998 && sim.limits[1]===8002,'Default color axis is not energy');
        // Compare identical inputs against desktop xrt, independent of the
        // Monte Carlo emission and alignment. Scan both mirror critical edges
        // and the narrow energy passband of the symmetric crystal.
        async function scanOptics(balder=false) {
            const radiation=await (await fetch('./radiation.wgsl')).text();
            const module=await shader(device,'trace.wgsl',radiation+`
                @group(0) @binding(13) var<storage,read_write> scan:array<vec4f>;
                @compute @workgroup_size(128)
                fn checkOptics(@builtin(global_invocation_id) id:vec3u) {
                    let e=${balder?'9999.':'7998.'}+f32(id.x)/32.;
                    let s=.00005*f32(id.x+1u);
                    let sine=array<f32,4>(${balder?'s,sin(.19910055),sin(.19910055),s':'1.,2.*s,sin(.41544722),s'});
                    let step=array<u32,4>(${balder?'5,7,8,12':'2,4,6,11'});
                    for(var j=0u;j<4u;j++) {
                        let f=amplitudes(model.nodes[step[j]],e-model.start.w,sine[j]);
                        scan[128u*j+id.x]=vec4f(e,sine[j],dot(f.xy,f.xy),dot(f.zw,f.zw));
                    }
                }`);
            const pipe=await device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'checkOptics'}});
            const out=device.createBuffer({size:4*128*16,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});
            const cmd=device.createCommandEncoder();
            const pass=cmd.beginComputePass();
            pass.setPipeline(pipe);
            pass.setBindGroup(0,bindings(device,pipe,[sim.model,...Array(12),out,null,sim.optical]));
            pass.dispatchWorkgroups(1);
            pass.end();
            device.queue.submit([cmd.finish()]);
            const data=Array.from(await read(out));
            out.destroy();
            return data;
        }
        const coefficients=await scanOptics();
        const source=await read(sim.paths);
        const front=await sim.resolve('raw');
        const close=(x,y,tolerance)=>Math.abs(x-y)<tolerance;
        const footprint=await sim.inspect(sim.line.screen,'energy',true);
        const flux=front.quality[sim.line.screen].visiblePower;
        check(footprint.profiles.every(row=>close(sum(row.filter((_,i)=>i%4===3)),flux,flux*1e-4)) &&
            close(sum(footprint.spectrum),flux,flux*1e-4),'BioXAS intensity-weighted histograms');
        check(front.accepted[0]===batch && close(front.accepted[1]/batch,.675,.02) &&
            close(front.accepted[2]/batch,.25,.015) && close(front.accepted[3]/batch,.13,.015) &&
            close(front.accepted[6]/batch,.123,.015),'BioXAS front end transmission');
        for(const [k,sigma] of [[0,.000605],[1,.000129],[3,1.155],[4,.406],[5,475],[6,.0107]]) {
            const a=source.filter((_,i)=>i%pathFloats===k);
            const mean=sum(a)/batch;
            const rms=Math.sqrt(sum(a.map(x=>(x-mean)**2))/batch);
            check(close(rms/sigma,1,.05),'Wiggler RMS '+k+' = '+rms);
        }
        const {nodes,screen}=sim.line;
        check(screen===14 && nodes[screen].name==='Sample','Incomplete beamline');
        const c1=nodes[6],c2=nodes[7];
        const gap=c1.axes[2].reduce((sum,v,j)=>sum+v*(c2.center[j]-c1.center[j]),0);
        check(close(gap,6.5023,1e-6) && close(Math.asin(c1.axes[1][2]),.420685,.00001),
            'Wrong Bragg alignment or channel offset');
        for(const [i,z] of [[6,56.167],[8,71.733],[9,76.446],[12,77.61],[14,77.636]])
            check(close(nodes[i].center[2],z,.05),'Incorrect automatic height at '+nodes[i].name);
        for(let k=6;k<=screen+2;k++) {
            const hits=front.accepted[k];
            check(hits>0 && close(sum(await screenMap(ranges,3,k)),front.quality[k].power,.02),
                'Wrong weighted map at '+k);
        }
        check(close(front.accepted[screen]/batch,.118,.012),'Sample transmission');
        const power=front.quality.map(m=>m.power);
        check(close(power[2]/front.accepted[2],.92598,.0001),'Diamond absorption');
        check(close(power[4]/power[3],.9315,.001),'Rh coating');
        check(close(power[6]/power[5],.143,.03) && close(power[7]/power[5],.105,.02),
            'Si(220) two-bounce reflectivity');
        check(power[12]<power[11] && power[11]<power[10],'Carbon reflectivity');
        check(front.quality[screen].effective<.2*front.accepted[screen] &&
            close(sum(front.transmitted),power[screen],.01),'Sample effective count or spectrum');
        const sampleX=[],sampleZ=[];
        for(let i=0;i<batch;i++) {
            const offset=k=>pathFloats*i+4*(k+1);
            if(source[offset(screen)+3]===0) continue;
            for(let k=6;k<=screen;k++)
                check(source[offset(k)+3]===k,'Broken path to '+nodes[k].name);
            sampleX.push(source[offset(screen)]);
            sampleZ.push(source[offset(screen)+2]);
        }
        const rms=a=>Math.sqrt(sum(a.map(x=>x*x))/a.length-(sum(a)/a.length)**2);
        check(close(rms(sampleX),1.134,.05) && close(rms(sampleZ),.138,.008),'Sample size');
        await sim.advance(batch);
        const band=await recolor('energy',[7998,8000]);
        check(close(band.selected/band.samples,.5,.02),'Wiggler energy selection');
        check((await read(sim.paths)).every((v,i)=>v===source[i]),'Wiggler replay changed pilot');
        check(band.quality[screen].visiblePower>0 &&
            band.quality[screen].visiblePower<band.quality[screen].power &&
            close(sum(band.transmitted),band.quality[screen].power,.01),'Weighted band replay');
        await sim.reset({...bio,materials:false});
        const ideal=await sim.resolve('raw');
        check(ideal.accepted[screen]===front.accepted[screen] &&
            ideal.quality[screen].power===ideal.accepted[screen] && !sum(ideal.transmitted),
            'Material switch changed the beam path or retained old weights');
        await sim.reset({...bio,strength:20});
        const weaker=await read(sim.paths);
        check(weaker.some((v,i)=>i%pathFloats===1 && v!==source[i]),'Stale K distribution');
        await sim.reset(bio);
        check((await read(sim.paths)).every((v,i)=>v===source[i]),'Non-reproducible wiggler');
        // A pencil beam clears the first blank, then reflects from
        // the second one. Hitting an unpolished margin, the back, or
        // missing sideways must not be classified as going over.
        const flat={kind:'mirror',pitch:.01,bounds:[-2,2,-5,5],overBounds:[-2,2,-10,10],thickness:1};
        for(const [x,z,clear] of [[0,-.2,true],[0,-.08,false],[0,.2,false],[3,-.2,false]]) {
            await sim.reset({widths:[0,0,0,0],distE:'lines',energies:[8000],steps:[
                {name:'Source',kind:'source',center:[0,0,0]},
                {...flat,name:'First',center:[x,100,z],inputs:[0]},
                {...flat,name:'Second',center:[0,200,0],inputs:[1]},
                {name:'Screen',kind:'screen',center:[0,300,0],inputs:[2]}
            ]});
            const {accepted}=await sim.resolve('raw'),ray=await read(sim.paths);
            const mask=new Uint32Array(ray.buffer)[4+6*maxElements];
            check(!accepted.slice(1).some(Boolean) && mask===(clear?14:0),
                'A display-only path entered the maps');
            if(clear) check(ray[19]===-3 && ray[18]>1.9,'Missing second reflection after bypass');
            else if(z>0) check(ray[11]===-1 && close(ray[9],-10,.001) && !ray[15],
                'Lost ray did not stop at the front of the mirror');
            else check(!ray[11],'False mirror endpoint');
        }
        // At a shared detector a display-only branch must never hide
        // a reflected ray from the other input, even in the pilot.
        await sim.reset({widths:[0,0,0,0],distE:'lines',energies:[8000],steps:[
            {name:'Source',kind:'source',center:[0,0,0]},
            {...flat,name:'Bypass',center:[0,100,-.2],inputs:[0]},
            {...flat,name:'Reflector',center:[0,200,0],inputs:[0]},
            {name:'Screen',kind:'screen',center:[0,300,0],inputs:[1,2]}
        ]});
        const shared=await sim.resolve('raw'),sharedRay=await read(sim.paths);
        check(shared.accepted[3]===batch && sharedRay[11]===-1 && sharedRay[19]===3,
            'Bypass hid the reflected beam at a shared detector');
        // With the XML opening, a pitch scan takes the once-reflected
        // bundle from the top JJ blade into the opening. Rays over both
        // mirrors keep travelling below the useful beam.
        for(const pitch of [2.3,2.1]) {
            const steps=bio.steps.map(n=>n.name==='DBHR1'?{...n,pitch:pitch*.001}:n);
            const displayRanges=await sim.reset({...bio,steps},'energy');
            const result=await sim.resolve('raw'),paths=await read(sim.paths);
            const bits=new Uint32Array(paths.buffer,paths.byteOffset,paths.length);
            const high=[],low=[];
            let passed=0,reflected=0;
            for(let j=0;j<paths.length;j+=pathFloats) {
                const mask=bits[j+4+6*maxElements];
                const point=k=>j+4*(k+1);
                if(!(mask & (1<<12))) {
                    if(paths[point(12)+3]>0) reflected++;
                    continue;
                }
                const both=mask & (1<<11);
                for(let k=both?11:12;k<=12;k++) {
                    const power=j+4+4*maxElements+k;
                    check(paths[power]===paths[power-1] &&
                        paths[power+maxElements]===paths[power+maxElements-1],
                        'Over ray changed weight or divergence');
                }
                const z=paths[point(13)+2],pass=!!(mask & (1<<13));
                (both?low:high).push(z);
                check(paths[point(13)+3]===-13 && pass===(Math.abs(z)<=.2) &&
                    paths[point(14)+3]===(pass?-14:0),'JJ blade did not stop or transmit an over ray');
                if(pass) passed++;
            }
            const median=a=>a.sort((x,y)=>x-y)[a.length>>1];
            check(low.length>0 && high.length>100 && close(median(low),pitch===2.3?-1.083:-1.143,.12) &&
                close(median(high),pitch===2.3?0.458:0.257,.05),'DBHR bypass heights vs desktop');
            check(result.accepted[12]===reflected && result.accepted[13]===reflected &&
                result.accepted[14]===reflected && (pitch===2.3?!passed:passed>0),
                'Over ray counted in a mirror, blade or sample map');
            const mirror=await recolor('mx');
            check(mirror.selected===reflected && (await recolor('sz')).selected===reflected,
                'Over ray acquired a mirror or screen color coordinate');
            // Compare all map sizes, counts and poses to a trace that stops
            // at every missed mirror, including after the retained pilot.
            await recolor('energy');
            await sim.advance(batch);
            const counts=(await sim.resolve('raw')).accepted;
            const poses=sim.line.nodes.map(n=>n.center);
            const baseline=await sim.reset({...bio,steps:steps.map(n=>({...n,overBounds:null}))},'energy');
            await sim.advance(batch);
            check((await sim.resolve('raw')).accepted.every((v,i)=>v===counts[i]) &&
                baseline.every((v,i)=>Math.abs(v-displayRanges[i])<1e-5) &&
                sim.line.nodes.every((n,i)=>n.center.every((v,j)=>Math.abs(v-poses[i][j])<1e-5)),
                'Display-only paths changed the survey or accumulated counts');
        }
        // The narrow aperture may have zero hits in the retained pilot.
        // Extra range probes must never enter intensity or display statistics.
        const tight=await sim.reset({...bio,materials:false,jj:[5,5]});
        const firstPass=await sim.resolve('adaptive');
        const jj=screen-1;
        check(firstPass.accepted[0]===batch && firstPass.accepted[jj]===firstPass.accepted[screen] &&
            firstPass.accepted[jj]<3 && tight[screen*4]>.001,'Sparse aperture range survey');
        const retained=await read(sim.paths);
        let frozen=firstPass;
        for(let i=0;i<12 && !frozen.quality[0].stop;i++) {
            await sim.advance(4*batch);
            frozen=await sim.resolve('adaptive');
        }
        const cutoff=frozen.quality[0].stop;
        check(cutoff && cutoff===frozen.rays && frozen.quality[0].stable>=2 &&
            !frozen.quality[jj].stop && !frozen.quality[screen].stop,'Premature or missing freeze');
        const sourcePixels=await screenMap(tight,3,0);
        const sourceCounts=(await read(sim.counts)).slice(0,65536);
        for(let i=0;i<16;i++) {
            await sim.advance(16*batch);
            await sim.resolve('adaptive');
        }
        const later=await sim.resolve('adaptive');
        check(sum((await sim.inspect(0,'energy',true)).spectrum)===cutoff,'Frozen spectrum drift');
        check(later.changed.length===0 && later.launches[0]===cutoff &&
            later.accepted[0]===frozen.accepted[0] && later.peaks[0]===frozen.peaks[0] &&
            later.sigmas[0]===frozen.sigmas[0] && later.launches[screen]===sim.rays &&
            later.accepted[jj]>firstPass.accepted[jj] && later.accepted[screen]>0 &&
            later.quality.slice(0,jj).every(m=>m.stop) && !sim.done,'Independent map refinement');
        check((await screenMap(tight,3,0)).every((v,i)=>v===sourcePixels[i]) &&
            (await read(sim.counts)).slice(0,65536).every((v,i)=>v===sourceCounts[i]),
            'Frozen texture or original counts changed');
        check((await read(sim.paths)).every((v,i)=>v===retained[i]),'Refinement changed display rays');
        const frozenRed=await screenMap(tight,0,0);
        sim.recolor('sx');
        check(!sim.remaining,'Screen reference required propagation');
        const rare=await sim.resolve('adaptive');
        check(rare.accepted[0]<later.accepted[0] && rare.sigmas[0]===4,
            'Adaptive width used a stale axis population');
        sim.recolor('energy');
        const restored=await sim.resolve('adaptive');
        check(restored.sigmas[0]===frozen.sigmas[0] &&
            (await screenMap(tight,0,0)).every((v,i)=>v===frozenRed[i]),
            'Round trip changed frozen pixels');
        sim.recolor('xp');
        check(!sim.remaining,'Switching a frozen map required propagation');
        const cached=await sim.resolve('raw');
        check(cached.accepted.every((v,i)=>v===later.accepted[i]),'Cached angular counts');
        // A selected interval still needs replay. Dispatches cross the frozen prefix.
        sim.recolor('energy',[7998,8000]);
        check(sim.remaining>0,'Band skipped the ray filter');
        while(sim.remaining) await sim.advance(16*batch);
        const bandResult=await sim.resolve('raw');
        check(close(bandResult.accepted[0]/cutoff,.5,.01) &&
            close(bandResult.selected/sim.rays,.5,.01),'Band ignored frozen map cutoff');
        sim.recolor('energy');
        check(!sim.remaining,'Clearing selection retraced the beamline');
        const replay=await sim.resolve('raw');
        check(sum(replay.histogram)===sim.rays && replay.accepted.every((n,i)=>n===later.accepted[i]) &&
            replay.quality[0].stop===cutoff,'Recoloring exceeded the map cutoff');
        const unfiltered=await sim.resolve('raw',0,true);
        check(unfiltered.accepted.every((v,i)=>v===replay.accepted[i]),'Frozen intensity changed');
        // Reaching a launch limit alone cannot certify a sparse map.
        for(let i=0;i<16 && !sim.done;i++) {
            await sim.advance(64*batch);
            await sim.resolve('adaptive');
        }
        check(!sim.converged && sim.canExtend && sim.rays===target,'Sparse run marked converged');
        sim.extend();
        await sim.advance(4*batch);
        const extra=await sim.resolve('adaptive');
        check(extra.rays===target+4*batch && extra.launches[screen]===extra.rays &&
            extra.launches[0]===cutoff && extra.accepted[0]===frozen.accepted[0],
            'Extending a sparse run restarted frozen maps');

        // The source stopped well before the screen. Backfill only its next
        // interval. Releasing halfway must preserve a replayable prefix.
        sim.keep(0);
        await sim.advance(batch);
        const resumed=await sim.resolve('adaptive');
        check(resumed.rays===extra.rays && resumed.launches[0]===cutoff+batch,'Catch-up launch count');
        // The source spectrum includes outliers beyond either image limit.
        const added=resumed.accepted[0]-extra.accepted[0];
        check(added>0 && added<=batch && sum((await sim.inspect(0,'energy',true)).spectrum)===cutoff+batch,
            'Catch-up did not append a complete source batch ('+added+' in the image)');
        check(resumed.accepted.slice(1).every((n,i)=>n===extra.accepted[i+1]) &&
            sum(resumed.histogram)===sum(extra.histogram),'Catch-up changed other maps or the global histogram');
        sim.keep(-1);
        check(resumed.quality[0].stop===cutoff+batch,'Interrupted catch-up lost its cutoff');
        const resumedPixels=await screenMap(tight,3,0);
        await sim.reset({...bio,materials:false,jj:[5,5]});
        await sim.advance(cutoff);
        const uninterrupted=await sim.resolve('adaptive');
        check(uninterrupted.accepted[0]===resumed.accepted[0] &&
            (await screenMap(tight,3,0)).every((v,i)=>v===resumedPixels[i]),
            'Catch-up differs from an uninterrupted prefix');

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
        // Reference geometric acceptance and spot widths from desktop raycing.
        // Compare RMS about the centroid because the viewer uses pilot auto-Z.
        const reference={
            '06_kb_platform.xml':[1,.0112,.0335],
            '07_round_tripod.xml':[.348,1.067,.276],
            'dcm_stages.xml':[.109,.62,.574],
            'tripod_mirror.xml':[.413],
            'bioxas-main-kinematics.xml':[.114]
        };
        const {models}=await (await fetch('./assemblies.json')).json();
        for(const m of models) {
            const maps=await sim.reset(m);
            const {count,screen}=sim.line;
            const paths=await read(sim.paths);
            const pilot=await sim.resolve('raw');
            const hits=[];
            for(let i=0;i<batch;i++) {
                const offset=i*pathFloats+4*(screen+1);
                if(paths[offset+3]>0) hits.push(offset);
            }
            const [rate,x,z]=reference[m.name];
            check(paths.every(Number.isFinite) && maps.every(Number.isFinite),m.name+' invalid coordinates');
            check(pilot.accepted[0]===batch && hits.length===pilot.accepted[screen] &&
                Math.abs(hits.length/batch-rate)<.02,m.name+' transmission');
            for(const [axis,sigma] of [[0,x],[2,z]]) if(sigma) {
                const mean=sum(hits.map(i=>paths[i+axis]))/hits.length;
                const rms=Math.sqrt(sum(hits.map(i=>(paths[i+axis]-mean)**2))/hits.length);
                check(Math.abs(rms/sigma-1)<.10,m.name+' axis '+axis+' RMS '+rms);
            }
            check(close(sum(await screenMap(maps)),pilot.quality[screen].power,.02),m.name+' detector texture');
            check(pilot.peaks[count]>0 && pilot.peaks[count+1]>0,m.name+' empty section');
            await sim.advance(batch);
            const refined=await sim.resolve('adaptive');
            check(refined.accepted[screen]>pilot.accepted[screen],m.name+' did not refine');
            const detected=await recolor('sx');
            check(detected.accepted[screen]===refined.accepted[screen] &&
                detected.selected>=detected.accepted[screen],m.name+' detector replay');
            check((await read(sim.paths)).every((v,i)=>v===paths[i]),m.name+' changed pilot paths');
        }
        // A plate that misses on both faces passes the original beam on to
        // the next plate. Check the combined transmission at the exit screen.
        {
            const {kinematics}=await import('./kinematics.js');
            const {rows}=await (await import('./qook.js')).opticsData();
            const model=models.find(m=>m.name==='bioxas-main-kinematics.xml');
            const rig=kinematics(model,rows);
            async function insert(...names) {
                for(const stage of rig.stages) if(names.includes(stage.name)) stage.position=0;
                rig.update();
                await sim.reset(model);
                return sim.resolve('raw');
            }
            const base=await insert(),exit=sim.line.screen;
            const ratio=p=>p.quality[exit].power/base.quality[exit].power;
            check(!base.accepted[2] && base.accepted[3]>0 && base.accepted[exit]>0 &&
                !base.accepted.slice(21,25).some(Boolean),'BioXAS default filter positions');
            const index=name=>model.steps.findIndex(s=>s.name===name);
            const sample=index('SampleScreen');
            for(const name of ['PreDBHRScreen','EndstationExitScreen']) {
                const stage=rig.stages.find(s=>s.name===name+'_X');
                const sensor=index(name);
                stage.position=50;
                const out=await insert();
                check(base.accepted[sensor]>0 && !out.accepted[sensor] &&
                    out.accepted[sample]===base.accepted[sample],name+' withdrawn');
                stage.position=5.3;
                const partial=await insert();
                check(partial.accepted[sensor]>0 && partial.accepted[sensor]<base.accepted[sensor],
                    name+' partial image');
                check(sensor<sample ? partial.accepted[sample]<base.accepted[sample] :
                    partial.accepted[sample]===base.accepted[sample],name+' frame interception');
                stage.position=0;
            }
            // A raised mask clears the full beam. Partway down, its lower
            // rim covers the beam. At zero, only the opening transmits.
            const thin=rig.stages.find(s=>s.name==='Diamond50um_Z');
            thin.position=thin.max;
            const clear=await insert();
            thin.position=7;
            const rim=await insert();
            check(clear.accepted[4]>1.5*base.accepted[4] && !clear.accepted[3] &&
                !rim.accepted[4] && !rim.accepted[exit],'Diamond holder travel');
            const both=await insert('Diamond700um_Z','Diamond50um_Z');
            check(both.accepted[2]>0 && both.accepted[3]>0 && Math.abs(ratio(both)-.341)<.005,
                'Serial diamond filters');
            const stack=await insert('Al250um_Z','Al500um_Z');
            check(stack.accepted[21]>0 && stack.accepted[22]>0 && !stack.accepted[23] &&
                !stack.accepted[24] && Math.abs(ratio(stack)/ratio(both)/.00004728-1)<.02,
                'Aluminum attenuation or bypass');

            // Read the plate property from a regular Qook XML as well. A pencil
            // beam crosses x=1.00 at entry and x=1.10 at the second face.
            const raw=await catalog.files.find(f=>f.path==='BioXAS_Main.xml').read();
            const optional=await readQook(raw.replace('<t type="param">0.05</t>',
                '<overEdge type="param">all</overEdge>$&'),'optional.xml');
            const plate=optional.steps.find(s=>s.thickness && s.kind==='slit');
            check(plate.overEdge==='all','Qook plate overEdge');
            // A coplanar sensor observes the aperture output, and the next
            // element still sees that same beam when the sensor moves away.
            const toroidXML=await catalog.files.find(f=>f.path==='glow_toroid.xml').read();
            const frame=toroidXML.replace('<renderSize type="param">',
                '<outerLimits type="param">{"left":-4,"right":4,"bottom":-3,"top":3}</outerLimits>$&')
                .replace('</slit>',`</slit>
                    <monitor><properties><center>[0,2500,0]</center>
                    <limPhysX>[-1,1]</limPhysX><limPhysY>[-2,2]</limPhysY></properties>
                    <_object>xrt.backends.raycing.detectors.DetectorScreen</_object>
                    <expose><parameters><beam>sourceBeam</beam><withHistogram>True</withHistogram>
                    </parameters><_object>DetectorScreen.expose</_object></expose></monitor>`);
            const sampleXML=await readQook(frame,'frame.xml');
            check(sampleXML.steps[1].outer.join()==='-4,4,-3,3' && sampleXML.steps[2].bounds.join()==='-1,1,-2,2'
                && sampleXML.steps[2].inputs[0]===1 && sampleXML.steps[3].inputs[0]===1,'Qook framed detector');
            const pencil={angleX:10,widths:[0,0,0,0],distE:'flat',energies:[8000,8000],
                steps:[{name:'point',kind:'source',center:[0,0,0]},
                    {name:'plate',kind:'slit',center:[0,100,0],inputs:[0],thickness:10,overEdge:'all'},
                    {name:'screen',kind:'screen',center:[0,200,0],inputs:[1]}]};
            for(const [l,r,front,exit] of [[0,2,batch,batch],[0,1.05,0,0],[1.05,2,0,0],[2,3,0,batch]]) {
                pencil.steps[1].bounds=[l,r,-1,1];
                await sim.reset(pencil);
                const {accepted}=await sim.resolve('raw');
                check(accepted[1]===front && accepted[2]===exit,'Plate edge '+l+' to '+r);
            }
            for(const [edge,hits] of [['xMin',batch],['xMax',0],['none',0]]) {
                pencil.steps[1].overEdge=edge;
                await sim.reset(pencil);
                check((await sim.resolve('raw')).accepted[2]===hits,'Plate overEdge '+edge);
            }
            pencil.steps[1].overEdge='all';
            // Aim just beside the plate, at the frame, then raise the stage
            // past the beam. Check both the pilot and accumulated rays.
            const al=model.steps.find(s=>s.name==='AlFilter250um');
            Object.assign(pencil.steps[1],{bounds:al.bounds,outer:al.outer});
            pencil.angleX=0;
            for(const [x,z,hits] of [[6,0,0],[-6,0,0],[6,20,1],[18,0,1],[0,0,1]]) {
                pencil.steps[1].center=[x,100,z];
                await sim.reset(pencil);
                const pilot=await sim.resolve('raw');
                await sim.advance(batch);
                const next=await sim.resolve('raw');
                check(pilot.accepted[2]===hits*batch && next.accepted[2]===hits*2*batch &&
                    pilot.accepted[1]===(x===0?batch:0),'Filter holder at '+x+','+z);
            }
        }
        const twin=models.find(m=>m.name==='tripod_mirror.xml');
        twin.widths[2]=.004;
        await sim.reset({...twin,angleX:4});
        const sensor=await sim.resolve('raw');
        // Both branches reach the detector plane, but the second spot is
        // outside the XML sensor. Widen just the test sensor to count both.
        const [left,right]=twin.steps[7].bounds;
        twin.steps[7].bounds=[-120,120,-20,20];
        await sim.reset({...twin,angleX:4});
        const {accepted}=await sim.resolve('raw');
        check(accepted[4]>1000 && accepted[6]>1000 && accepted[7]===accepted[4]+accepted[6],
            'Two disjoint inputs must both reach the screen exactly once');
        const joined=await read(sim.paths);
        let onSensor=0;
        for(let i=0;i<batch;i++) {
            const x=joined[pathFloats*i+4*8];
            if(joined[pathFloats*i+4*8+3]>0 && x>=left && x<=right) onSensor++;
            const w=k=>joined[pathFloats*i+4*(k+1)+3];
            check(w(7)===(w(6)>0?7:w(4)>0?5:0),'Invalid detector ray segment');
        }
        check(onSensor>0 && onSensor<accepted[7] && sensor.accepted[7]===onSensor,
            'The detector counts only hits inside its physical X limits');
        const lensRays=[];
        const prescription=await catalog.files.find(f=>f.path==='lens1.xml').read();
        for(const kind of ['lens1.xml','lens3.xml','ParaboloidFlatLens',
                           'DoubleParabolicCylinderLens','ParabolicCylinderFlatLens']) {
            const p=projects.find(s=>s.name===kind)||
                await readQook(prescription.replaceAll('DoubleParaboloidLens',kind),kind);
            check(!p.layout,kind+' fell back to layout');
            const lensMaps=await sim.reset(p,'mx');
            const {screen,nodes}=sim.line;
            const r=await sim.resolve('raw');
            check(screen===(kind==='lens3.xml'?7:3) && r.accepted[screen]>16000,kind+' exit footprints');
            check(nodes[1].lens.count===(kind==='lens3.xml'?1:kind.includes('Flat')?24:12),kind+' lens count');
            const rays=await read(sim.paths);
            const divergence=4+5*maxElements;
            if(kind.endsWith('.xml')) {
                const axial=await recolor('xzprime');
                const [lo,hi]=sim.limits;
                check(lo===0 && hi>0 && hi<1 && axial.histogram.filter(n=>n).length>100,
                    'CRL divergence collapsed to the parallel source');
                const threshold=hi/4;
                const band=await recolor('xzprime',[threshold,hi]);
                const colors=await read(sim.rayColors);
                let selected=0;
                for(let i=0;i<batch;i++) {
                    const j=i*pathFloats;
                    for(let k=0;k<=screen;k++) {
                        if(rays[j+4*(k+1)+3]<=0) continue;
                        const visible=rays[j+divergence+k]>=threshold;
                        check(colors[4*(k*batch+i)+3]===Number(visible),'Wrong divergence segment');
                        if(k===screen && visible) selected++;
                    }
                }
                check(selected>0 && selected<batch && selected===band.selected &&
                    band.accepted[0]===0 && band.accepted[screen]>0,'CRL angular selection');
                const restored=await recolor('xzprime');
                check(restored.accepted.every((n,k)=>n===axial.accepted[k]) && sim.rays===batch &&
                    sum(await screenMap(lensMaps,1))>0,'CRL divergence replay');
                if(kind==='lens3.xml') {
                    await sim.reset({...p,materials:false});
                    const straight=await sim.resolve('raw');
                    check(sim.limits[0]===0 && sim.limits[1]>0 && straight.histogram[0]===straight.selected &&
                        straight.selected>0,'Parallel CRL rays need a finite color domain');
                }
            }
            const samples=[];
            for(let i=0;i<128;i++) {
                const j=i*pathFloats,end=j+4+4*screen;
                check(rays[end+3]===screen && rays[end-1]===screen-1,kind+' ray links');
                samples.push([rays[j+4],rays[j+6],rays[end],rays[end+2],rays[j+4+4*maxElements+screen],
                    ...rays.slice(j+divergence,j+divergence+screen+1)]);
            }
            lensRays.push([kind,samples]);
        }
        const oversized=await readQook(prescription.replace('(2000, 9000)','1000000'),'too-many.xml');
        check(oversized.layout && oversized.reason.includes('64 lenslets'),'Unbounded lens stack');
        const autoFocus=await readQook(prescription.replace('(2000, 9000)','12')
            .replace('0.1</focus>','(2000, 9000)</focus>'),'focus.xml');
        check(Math.abs(autoFocus.steps[1].lens.focus-.1011003)<1e-6,'Automatic lens focus');
        // Broaden the input to illuminate both the plane rim and the aperture edge.
        const wide=await readQook(prescription.replace('rect</shape>','round</shape>'),'round.xml');
        wide.widths=[.35,.35,0,0];
        await sim.reset(wide);
        const wideRays=await read(sim.paths);
        let rim=0,blocked=0;
        for(let j=0;j<wideRays.length;j+=pathFloats) {
            const radius=Math.hypot(wideRays[j+4],wideRays[j+6]);
            if(radius>.651) {
                check(!wideRays[j+19],'Ray outside circular aperture');
                blocked++;
            } else if(radius>.45 && radius<.649) {
                check(wideRays[j+19]>0 && Math.abs(wideRays[j+16]-wideRays[j+4])<1e-6 &&
                    Math.abs(wideRays[j+4+4*maxElements+3]-.1473138)<1e-5,'Flat lens rim');
                rim++;
            }
        }
        check(rim>1000 && blocked>1000,'Insufficient edge samples');
        await sim.reset({...autoFocus,materials:false});
        const clear=await read(sim.paths);
        check(clear[19]>0 && Math.abs(clear[16]-clear[4])<1e-6 &&
            clear[4+4*maxElements+3]===1,'Geometric lens mode');
        const masks=projects.find(s=>s.name==='mask_tests.xml');
        await sim.reset(masks,'my');
        const hit=await sim.resolve('raw');
        check(sim.line.reference===2 && hit.accepted[3]>0 &&
            hit.accepted[4]>0 && hit.accepted[5]>0,'Grid detector and sections');
        const gridRays=[],paths=await read(sim.paths);
        for(let j=0;j<paths.length;j+=pathFloats) {
            gridRays.push([paths[j+4],paths[j+6],paths[j],paths[j+1],
                paths[j+11],paths[j+15],paths[j+19]]);
        }
        const xml=await catalog.files.find(f=>f.path==='mask_tests.xml').read();
        const oneColumn=await readQook(xml.replace(/<gridAperture01 type="value">[\s\S]*?<\/gridAperture01>/,'')
            .replace('<nx type="param">1</nx>','<nx>0</nx>')
            .replace('<pz type="param">1.0</pz>','<pz>1.5</pz>'),'stop.xml');
        await sim.reset(oneColumn);
        const inverse=await read(sim.paths);
        let blockedStops=0;
        for(let j=0;j<inverse.length;j+=pathFloats) {
            const x=inverse[j+8],z=inverse[j+10];
            const blocked=Math.abs(x)<=.25 && [-1.5,0,1.5].some(c=>Math.abs(z-c)<=.25);
            check(inverse[j+11]===(blocked?-1:1) && inverse[j+15]===(blocked?0:2),
                'Finite beam stop with a single column');
            if(blocked) blockedStops++;
        }
        check(blockedStops>0,'Beam stop did not intercept any rays');
        const blades=await readQook(xml.replaceAll('GridAperture','RectangularAperture')
            .replaceAll('GridBeamStop','RectangularAperture')
            .replace('<nx type="param">1</nx>',"<blades>{'bottom':0.4,'left':None}</blades>")
            .replace('<nx type="param">1</nx>',"<kind>['top','right']</kind><opening>[2.5,0.4]</opening>"),
            'blades.xml');
        check(blades.steps[1].bounds.join()===',,0.4,' && blades.steps[2].bounds.join()===',0.4,,2.5',
            'Partial blades and legacy opening order');
        const bladeMaps=await sim.reset(blades,'my');
        check(bladeMaps.every(Number.isFinite),'Partial aperture histogram ranges');
        const cropped=await read(sim.paths);
        let outside=0;
        for(let j=0;j<cropped.length;j+=pathFloats) {
            const first=cropped[j+10]>=.4;
            const passed=first && cropped[j+12]<=.4 && cropped[j+14]<=2.5;
            check(cropped[j+11]===(first?1:-1) && cropped[j+15]===(first?(passed?2:-2):0) &&
                cropped[j+19]===(passed?3:0),'One-sided blade clipping');
            if(passed && cropped[j+12]<-10) outside++;
        }
        check(outside>0,'Missing blade clipped rays outside the drawn aperture');
        const direct=await readQook(xml.replace(/<gridAperture01 type="value">[\s\S]*?<\/gridBeamStop01>/,''),
            'direct.xml');
        await sim.reset(direct);
        const free=await sim.resolve('raw');
        check(sim.line.reference===0 && sim.line.screen===1 && free.accepted.slice(1,4).every(v=>v>0),
            'Source-to-screen propagation and sections');
        const balder=projects.find(s=>s.name==='Balder.xml');
        const limitsB=await sim.reset(balder);
        const rawB=await sim.resolve('raw');
        const b=sim.line.nodes;
        check(b.length===18 && b[9].bounds.join()===',,22,','Balder beam stop blade');
        check(b[5].physical[2]===-680 && b[5].bounds[2]===-670,'VCM physical and optical lengths');
        check(b[7].optical.tK===102.15 && b[8].optical.tK===133.15 &&
            close(Math.asin(b[7].axes[1][2]),.20350055,1e-9),'Fixed Balder DCM');
        check(rawB.accepted.length===20 && rawB.accepted.every(h=>h>0) &&
            close(rawB.quality[17].power/batch,.233,.015),'Balder sample and caustics');
        const balderCoefficients=await scanOptics(true);
        const raysB=await read(sim.paths),balderRays=[];
        for(let i=0;i<batch && balderRays.length<512;i++) {
            const j=pathFloats*i,pos=k=>j+4*(k+1);
            if(!raysB[pos(17)+3]) continue;
            balderRays.push([raysB[j],raysB[j+1],balder.energies[0]+raysB[j+3],
                ...[0,5,7,8,12,17].flatMap(k=>Array.from(raysB.subarray(pos(k),pos(k)+3)))]);
        }
        for(const axis of ['sx','sz']) {
            sim.recolor(axis);
            await sim.resolve('raw');
            check(sum(await screenMap(limitsB,0))>0 && sim.rays===batch,'Missing Balder '+axis+' RGB');
        }
        async function compareAlignment() {
            // Start after a populated statistics buffer to exercise scene switches.
            // Export the BM polarization before trace() replaces it with ray powers.
            const alignment=projects.find(p=>p.name==='testAlignment.xml');
            check(alignment.alignmentRays===200000,'Lost the XML alignment sample count');
            // Match the alignment population to the retained paths for replay.
            await sim.reset({...alignment,alignmentRays:batch});
            const aligned=await sim.resolve('raw'),alignedRays=await read(sim.paths);
            check(sim.line.screen===7 && aligned.accepted.every(n=>n>0) &&
                aligned.quality[7].power>0,'Off-plane beam path');
            const emission=await shader(device,'trace.wgsl',await (await fetch('./radiation.wgsl')).text()+`
                @group(0) @binding(13) var<storage,read_write> sourceJ:array<vec2f>;
                @compute @workgroup_size(128)
                fn launched(@builtin(global_invocation_id) id:vec3u) {
                    let p=synchrotron(id.x);
                    sourceJ[id.x]=vec2f(p.power[0],p.power[1]);
                }`);
            const pipeline=await device.createComputePipelineAsync({layout:'auto',
                compute:{module:emission,entryPoint:'launched'}});
            const pol=device.createBuffer({size:8*batch,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});
            const encoder=device.createCommandEncoder(),pass=encoder.beginComputePass();
            pass.setPipeline(pipeline);
            pass.setBindGroup(0,bindings(device,pipeline,[sim.model,...Array(9),sim.magnet,null,sim.cdf,pol]));
            pass.dispatchWorkgroups(batch/128);
            pass.end();
            device.queue.submit([encoder.finish()]);
            const js=await read(pol),launches=[];
            pol.destroy();
            for(let i=0;i<batch;i++) {
                const j=pathFloats*i,end=j+4*(1+sim.line.screen),power=j+4+4*maxElements;
                launches.push([alignedRays[j],alignedRays[j+1],alignment.energies[0]+alignedRays[j+3],
                    ...alignedRays.slice(j+4,j+7),js[2*i],js[2*i+1],alignedRays[end],alignedRays[end+2],
                    ...alignedRays.slice(power+1,power+8)]);
            }
            const poses=sim.line.nodes.map(({center,pitch,axes})=>[center,pitch,axes]);
            return {poses,launches};
        }
        const alignmentData=await compareAlignment();
        async function compareGratings() {
            const p=projects.find(p=>p.name==='testGrating.xml');
            check(p.steps.slice(1).map(n=>n.inputs[0]).join()==='0,1,0,3','Named grating beams');
            const maps=await sim.reset(p);
            const first=await read(sim.paths),rays=[];
            check(sim.line.reference===3 && sim.line.screen===4,'Default grating detector');
            for(let j=0;j<first.length;j+=pathFloats) {
                const w=k=>first[j+4*(k+1)+3],power=j+4+maxElements*4;
                check(w(1)===1 && w(2)===2 && (w(3)===1?w(4)===4:!w(4)),'Wrong grating ray parent');
                check(first[j+2]===(w(3)?3:0),'Leaked reference across arms');
                rays.push([first[j],first[j+1],p.energies[0]+first[j+3],first[j+4],first[j+6],
                    ...[2,4].flatMap(k=>[w(k),first[j+4*(k+1)],first[j+4*(k+1)+2],first[power+k]])]);
            }
            // Replay a selected band, including rays beyond the retained pilot.
            const selected=async()=>{
                sim.recolor('energy',[1000,3000]);
                await sim.advance(batch);
                await sim.resolve('raw');
                return screenMap(maps);
            };
            const a=await selected(),b=await selected();
            check(sum(a)>0 && a.every((v,i)=>Math.abs(v-b[i])<1e-5),'Grating replay changed orders');
            await sim.reset({...p,detector:2});
            const other=await read(sim.paths);
            const z=sim.line.nodes[2].center[2];
            check(sim.line.reference===1 && sim.line.screen===2 && first.every((v,i)=>
                i%pathFloats===2?other[i]===1:other[i]===v),'Detector changed the optical paths');
            const xml=await (await fetch('./templates/testGrating.xml')).text();
            const doc=new DOMParser().parseFromString(xml,'application/xml');
            // Interleave the two paths so neither detector is adjacent to its parent.
            doc.querySelector('LGScreen').before(doc.querySelector('SphericalGrating'));
            doc.querySelector('LaminarGrating order').textContent='[-2,0,1]';
            doc.querySelector('LaminarGrating gratingDensity').textContent="['x', 300, 1, .01]";
            doc.querySelector('SphericalGrating order').textContent='0';
            const variant=await readQook(new XMLSerializer().serializeToString(doc),'interleaved');
            check(variant.steps.slice(1).map(n=>n.inputs[0]).join()==='0,0,1,2' &&
                variant.steps[1].grating.orders.join()==='-2,0,1' &&
                variant.steps[1].grating.coefficients.join()==='300,6' &&
                variant.steps[2].grating.orders.join()==='0','Interleaved grating paths');
            await sim.reset(variant);
            const interleaved=await read(sim.paths);
            check(sim.line.reference===2 && interleaved[19]===2 &&
                interleaved.some((v,i)=>i%pathFloats===23 && v===3),'Interleaved screen links');
            for(const bad of [xml.replace('np.linspace(-2, 2, 5)','np.linspace(-2,2,1e9)'),
                xml.replace('>GSourceBeamGlobal</beam>','>missing</beam>')])
                check((await readQook(bad,'bad')).layout,'Invalid grating accepted');
            return {z,rays};
        }
        const gratings=await compareGratings();
        const softi=projects.find(p=>p.name==='SoftiMAX_CXI.xml');
        check(softi.energies.join()==='280,280','Missing fixedEnergy for SoftiMAX');
        // Check signed lobes and both quadratures before normalization can
        // hide a lost phase or a grating amplitude applied as intensity.
        const field=await gpu.undulator(softi,280,new Float64Array([0,0,3e-5,3e-5,8e-5,8e-5]));
        check(field[1]>0 && Math.abs(field[5]/field[1]-.2927)<.002 &&
            Math.abs(field[9]/field[1]+.0472)<.002 && field[7]<0 && field[11]>0,
            'Signed zero-spread undulator field');
        const angle=(2*softi.steps[3].pitch+softi.steps[4].pitch)*180/Math.PI;
        const blaze=await gpu.blaze(softi.steps[4].grating,280,[angle]);
        // FP64 grating_reduced._solve_reduced, symmetric orders −25…25.
        check([-.61490779,.09392949,-.61080860,.08380201].every((v,j)=>Math.abs(blaze[j]-v)<2e-4),
            'Complex grating order or normalization mismatch');
        await sim.reset(softi);
        const cxi=await read(sim.paths),softiRays=[];
        const states=new Uint32Array(cxi.buffer);
        for(let i=0;i<2048;i++) {
            const j=i*pathFloats,screen=j+4*(sim.line.screen+1),power=j+4+4*maxElements;
            check(cxi[j+3]===0,'SoftiMAX energy offset');
            if(cxi[j+4*5+3]>0)
                check(Math.abs(cxi[power+4]-.4*cxi[power+3])<1e-6,'SoftiMAX grating efficiency');
            const over=states[j+4+6*maxElements] & (1<<sim.line.screen);
            check(!over || cxi[screen+3]<0,'M5 bypass reached the analytical screen');
            softiRays.push([cxi[j],cxi[j+1],cxi[j+4],cxi[j+6],over?3:cxi[screen+3]>0?1:0,
                cxi[screen],cxi[screen+2],cxi[power+sim.line.screen]]);
        }
        device.destroy();
        return {rows,coefficients,ge,lensRays,gridRays,balderRays,balderCoefficients,...alignmentData,gratings,undulators,softiRays,
            scenes:scenes.map(({xml,coefficients,...config})=>config)};
    });
    // Mounted beamlines must be inspectable from every side, independent of the
    // previous beamline's caustic view, anisotropic scale and pause state.
    await page.click('#inspect');
    await page.waitForSelector('#sectionLabels .label');
    const names=await page.evaluate(async()=>{
        const {assembly,camera,centerView,home}=await import('./scene.js');
        const {kinematics,angles}=await import('./kinematics.js');
        const {rows}=await (await import('./qook.js')).opticsData();
        // Set the named positions on the desktop XML
        // BeamLine, then read the optic's center and pitch, roll, yaw.
        const moves={
            '06_kb_platform.xml':[{Base_upstream:14,HFM_downstream:.15},'HFM',
                [.07491337519,2199.79678016,3.652499797,.01153794952,Math.PI/2,-.004499998875]],
            '07_round_tripod.xml':[{Upstream__X:2.5,Downstream:-1},'Round_flat_mirror',
                [.7169096114,1000.84328391,.44065749794,-.08340504129,.07946507685,-.00663611258]],
            'dcm_stages.xml':[{Bragg_disk:10000,X2_longitudinal:12,X2_cradle:5,Base_height:3.2},'X2',
                [-.00009183013,10041.75777828,16.724126932,-.11178317762,-3.14158905291,-.00000072633]],
            'bioxas-main-kinematics.xml':[{Al250um_Z:0},'AlFilter250um',
                [0,30239.875,77.52353688157,0,0,0]],
            'tripod_mirror.xml':[{Xstage1:-15,Xstage2:10,Upstream_right:-2},'Toroid33',
                [26.89265371386,9998.48191973,1083.51547776,.00499584839,-.00979997354,-.04168997467]]
        };
        const {stride}=await import('./optics.js');
        const {compileLine,maxMaps}=await import('./propagation.js');
        const {models,materials}=await (await fetch('./assemblies.json')).json();
        const ids=Object.fromEntries(Object.keys(materials).map((name,i)=>[name,i+1]));
        for(const model of models) {
            const rig=kinematics(model,rows);
            const line=compileLine(model);
            const scene=assembly(model,ids,line,new Float32Array(8*maxMaps).fill(1));
            const {data,solidCount,hardwareCount}=scene;
            const view=home(scene,[1,1,1],false);
            for(const [name,item] of Object.entries(scene.targets)) {
                if(item.beam && !(Math.hypot(...item.beam)>0)) throw Error('Invalid outgoing axis '+name);
                centerView(view,name,item.axes?'local':'center');
                const cam=camera(scene,view,920,680,false,[1,1,1]);
                const [x,y]=cam.project(item.center);
                if(Math.abs(x-460)+Math.abs(y-340)>1e-6) throw Error('Off-center '+name);
            }
            if(!data.every(Number.isFinite) || solidCount%3 || !solidCount)
                throw Error('Invalid assembly mesh '+model.name);
            for(const [k,n] of line.nodes.entries()) if(n.kind==='mirror'||n.kind==='screen')
                if(!data.some((v,i)=>i%stride===9 && v===k)) throw Error('Missing footprint '+n.name);
            for(let i=0;i<hardwareCount*stride;i+=stride) {
                if(Math.abs(Math.hypot(data[i+10],data[i+11],data[i+12])-1)>1e-5 ||
                    data[i+13]<1 || data[i+13]>Object.keys(ids).length)
                    throw Error('Invalid surface normal or material '+model.name);
            }
            if(model.name==='bioxas-main-kinematics.xml') {
                // Compare the actual triangles in mm, independently of camera fit.
                const source=scene.parts.findIndex(p=>p.index===0);
                const half=[0,0,0];
                let gap=Infinity;
                for(let i=scene.parts[source].start;i<scene.parts[source+1].start;i++) {
                    for(let j=0;j<3;j++) {
                        const d=Math.abs(data[stride*i+j]-scene.labels[0][j])/scene.scale[j];
                        half[j]=Math.max(half[j],d);
                        if(j===2) gap=Math.min(gap,2*d);
                    }
                }
                if(Math.abs(gap-10)>.01 || [20,815.625,15].some((d,j)=>Math.abs(d-half[j])>.01))
                    throw Error('Incorrect wiggler pole dimensions or gap');
                for(const name of ['BeWindowFlange','DiamondWindowCF40']) {
                    const k=scene.parts.findIndex(p=>p.name===name);
                    // A triangle belongs entirely to a flat face or a cylindrical wall.
                    for(let i=scene.parts[k].start;i<scene.parts[k+1].start;i+=3) {
                        const y=j=>data[stride*(i+j)+11];
                        if(y(0)!==y(1) || y(0)!==y(2)) throw Error('Mixed flange surfaces '+name);
                    }
                }
            }
            const [positions,optic,expected]=moves[model.name];
            for(const s of rig.stages) if(s.name in positions) s.position=positions[s.name];
            rig.update();
            const target=model.targets[optic],node=compileLine(model).nodes.find(n=>n.name===optic);
            const values=[...node.center.map((v,i)=>v+line.source[i]),...angles(target)];
            if(!values.every((v,i)=>Math.abs(v-expected[i])<1e-7))
                throw Error('Mounted pose mismatch '+optic+' '+values);
            const moved=assembly(model,ids,compileLine(model),new Float32Array(8*maxMaps).fill(1));
            if(!moved.data.every(Number.isFinite)||moved.parts.some(p=>p.index<0))
                throw Error('Invalid moved hardware '+model.name);
        }
        return models.map(m=>[m.name,m.steps.length]);
    });
    // Exclude the native scale sliders. Their focus effects can animate
    // across frames after the inspector has just hidden and restored them.
    async function scenePixels() {
        const clip=await page.locator('#world').boundingBox();
        clip.height-=55;
        return page.screenshot({clip});
    }
    for(const [name,count] of names) {
        await page.selectOption('#scene',name);
        await page.waitForFunction(n=>document.querySelectorAll('article:not([hidden])').length===n &&
            document.querySelector('#status').textContent==='Refining',count);
        await page.click('#toggle');
        await page.waitForFunction(()=>document.querySelector('#status').textContent==='Paused');
        assert.equal(await page.inputValue('#projection'),'perspective');
        assert.ok(await page.isVisible('#footprints') && await page.isVisible('#inspect'));
        if(name==='tripod_mirror.xml') {
            const detector=page.locator('.detector .plot');
            const position=await detector.boundingBox();
            await page.click('#nextPlot');
            await page.waitForFunction(()=>{
                const bar=document.querySelector('#plots');
                return Math.abs(bar.scrollLeft-parseFloat(bar.style.getPropertyValue('--step')))<=.5;
            });
            assert.equal((await detector.boundingBox()).x,position.x);
            // Click at the pinned location. Locator.click scrolls even a
            // fully visible sticky element to its unpinned layout position.
            await page.mouse.click(position.x+position.width/2,position.y+position.height/2);
            assert.ok((await detector.boundingBox()).width>2*position.width);
            const plot=page.locator('#plotViewer');
            assert.ok(await plot.isVisible());
            const axis=direction=>plot.getByLabel(direction+' coordinate');
            const limits=()=>plot.locator('input[type=number]').evaluateAll(list=>list.map(n=>n.valueAsNumber));
            const before=await limits(),result=await page.evaluate(()=>webGlow.results());
            assert.match(await plot.locator('#plotTicks').getAttribute('aria-label'),/^X .* × Z /);
            const sceneColor=await page.inputValue('#colorAxis');
            const area=await detector.boundingBox();
            assert.ok(await page.isChecked('#plotProfiles'));
            await page.uncheck('#plotProfiles');
            await page.waitForFunction(w=>document.querySelector('#plotPaper').clientWidth>w+10,area.width);
            await page.check('#plotProfiles');
            await page.selectOption('#plotColorAxis','xp');
            await page.waitForFunction(()=>document.querySelector('#plotKey').getAttribute('aria-label').startsWith('Source X′'));
            assert.match(await page.getAttribute('#plotKey','aria-label'),/Center .* · FWHM .* · RMS /);
            assert.equal(await page.inputValue('#colorAxis'),sceneColor);
            await page.click('#plotRight');
            assert.deepEqual(await limits(),[...before.slice(2),...before.slice(0,2)]);
            assert.equal(await axis('Horizontal').inputValue(),'1');
            assert.ok(await plot.getByLabel('Reverse vertical axis').isChecked());
            await page.click('#plotLeft');
            assert.deepEqual(await limits(),before);
            const unit=plot.getByLabel('Horizontal unit');
            const ratio=(await unit.inputValue())==='mm'?1000:.001;
            await unit.selectOption(ratio===1000?'µm':'mm');
            assert.ok(Math.abs((await limits())[0]-ratio*before[0])<1e-6*Math.max(1,Math.abs(ratio*before[0])));
            await axis('Vertical').selectOption('0');
            assert.equal(await axis('Horizontal').inputValue(),'1');
            await page.click('#plotReset');
            assert.equal(await page.inputValue('#plotColorAxis'),'');
            const low=plot.getByLabel('Horizontal minimum');
            await low.fill(String((before[0]+before[1])/2));
            await low.press('Enter');
            assert.ok((await limits())[0]>before[0]);
            await page.click('#plotFit');
            assert.deepEqual(await limits(),before);
            await page.selectOption('#plotScale','log');
            await page.uncheck('#plotGrid');
            await detector.hover();
            assert.match(await page.textContent('#plotReadout'),/X .* · .*Z /);
            assert.deepEqual(await page.evaluate(()=>webGlow.results()),result);
            await page.click('#plotAccumulate');
            await page.waitForFunction(n=>webGlow.results().screen.rays>n,result.screen.rays);
            assert.equal(await page.getAttribute('#plotAccumulate','aria-pressed'),'true');
            await page.click('#plotAccumulate');
            await page.waitForFunction(()=>document.querySelector('#plotAccumulate').getAttribute('aria-pressed')==='false');
            assert.equal(await page.evaluate(()=>webGlow.results().revision),result.revision);
            assert.ok(await page.evaluate(()=>webGlow.beamline().paused));
            await page.keyboard.press('Escape');
            assert.ok(await plot.isHidden());
            assert.equal((await detector.boundingBox()).width,position.width);
            await page.click('#prevPlot');
            await page.waitForFunction(()=>document.querySelector('#plots').scrollLeft<1);
        }
        const total=await page.textContent('#total');
        await page.click('#hardware');
        await page.click('#inspect');
        await page.waitForSelector('#sectionLabels .label');
        await page.click('#inspect');
        assert.equal(await page.textContent('#total'),total);
        await page.mouse.move(400,360);
        await frame();
        const original=await scenePixels();
        await page.selectOption('#projection','orthographic');
        await frame();
        assert.ok(!(await scenePixels()).equals(original));
        await page.selectOption('#projection','perspective');
        await page.mouse.move(400,360);
        await page.mouse.down();
        await page.mouse.move(525,320);
        await page.mouse.up();
        await frame();
        assert.ok(!(await scenePixels()).equals(original),name+' did not rotate');
        await page.click('#fit');
        await page.mouse.move(400,360);
        await frame();
        assert.ok((await scenePixels()).equals(original),name+' did not reset');
        if(name==='bioxas-main-kinematics.xml') {
            await page.goto(url+'#bioxas-main-kinematics?stage.Al250um_Z.position=0&jj=100&detector=SampleScreen&center=BeWindowFlange&zoom=128');
            await page.waitForFunction(()=>webGlow.results()?.screen.name==='SampleScreen' &&
                webGlow.results().maps.find(m=>m.name==='AlFilter250um')?.hits>0);
            assert.equal(await page.inputValue('#jjWidth'),'100');
            assert.equal(await page.inputValue('#jjHeight'),'100');
            assert.equal(await page.locator('#stages [data-stage]').count(),57);
            assert.equal(await page.inputValue('#energies'),'7998');
        } else if(name==='07_round_tripod.xml') {
            await page.click('#openScan');
            assert.equal(await page.locator('#scanTracks select').count(),2);
            const travel=page.locator('#scanTracks input');
            const revision=await page.evaluate(()=>webGlow.beamline().revision);
            const upstream=page.locator('[data-stage="Upstream__X"]');
            await upstream.locator('summary').click();
            await upstream.locator('select').selectOption('um');
            assert.deepEqual(await travel.evaluateAll(inputs=>inputs.map(el=>el.valueAsNumber)),[-50,50,-.05,.05]);
            await travel.nth(3).fill('6');
            await page.click('#scanRun');
            assert.match(await page.textContent('#scanStatus'),/between/);
            assert.equal(await page.evaluate(()=>webGlow.beamline().revision),revision);
            await travel.nth(3).fill('0.05');
            await page.fill('#scanPoints','3');
            await page.selectOption('#scanMode','preview');
            await page.click('#scanRun');
            await page.waitForSelector('#scanMonitors circle[data-point="2"]');
            assert.equal(await page.evaluate(()=>webGlow.beamline().revision),revision+3);
            const heights=await page.locator('#scanMonitors title').evaluateAll(dots=>
                dots.map(dot=>Number(dot.textContent.split(' · ')[1])));
            assert.ok(heights[0]>heights[1] && heights[1]>heights[2]);
            await upstream.locator('select').selectOption('nm');
            assert.equal(await travel.first().inputValue(),'-50000');
            assert.equal(await page.evaluate(()=>webGlow.beamline().revision),revision+3);
            await page.click('#scanMonitors circle[data-point="1"]');
            const jacks=()=>page.evaluate(()=>webGlow.beamline().stages
                .filter(s=>s.name.startsWith('Upstream')).map(s=>s.properties.position.value));
            assert.deepEqual(await jacks(),[0,0]);
            await page.click('#scanRestore');
            await page.click('#scanClose');
            await page.waitForFunction(()=>webGlow.results());
            const restoredTotal=await page.textContent('#total');
            const stage=page.locator('[data-stage="Downstream"]');
            assert.equal(await page.locator('#stages [data-stage]').count(),5);
            assert.equal(await page.locator('#stages [data-layer=motion]').count(),3);
            await stage.locator('summary').click();
            await stage.locator('[data-layer=motion]').check();
            await stage.locator('[data-layer=axes]').check();
            await stage.locator('[data-layer=label]').check();
            await stage.locator('[data-layer=surface]').uncheck();
            await frame();
            assert.ok(!(await scenePixels()).equals(original));
            assert.equal(await page.textContent('#total'),restoredTotal);
            const move=position=>page.evaluate(position=>webGlow.command({command:'modify',
                object_type:'stage',uuid:'Downstream',kwargs:{position}}),position);
            await assert.rejects(move(6),/between/);
            const state=()=>page.evaluate(()=>webGlow.beamline());
            const before=await state();
            await stage.locator('select').selectOption('um');
            assert.equal(await stage.locator('[data-path=position]').inputValue(),'500');
            assert.equal(await stage.locator('input[type=range]').getAttribute('max'),'5000');
            assert.equal((await state()).revision,before.revision);
            assert.deepEqual((await state()).elements,before.elements);
            await stage.locator('[data-path=position]').fill('-1000');
            await stage.locator('[data-path=position]').press('Enter');
            await page.waitForFunction(rev=>webGlow.results()?.revision>rev,before.revision);
            const after=await state();
            assert.equal(after.stages.find(s=>s.name==='Downstream').properties.position.value,-1);
            assert.equal(after.elements[1].mount,'Round_tripod');
            assert.equal(after.elements[1].properties.pitch.writable,false);
            assert.notEqual(after.elements[1].properties.pitch.value,before.elements[1].properties.pitch.value);
            await move(.5);
            assert.equal(await stage.locator('[data-path=position]').inputValue(),'500');
            assert.deepEqual((await state()).elements,before.elements);
        } else if(name==='dcm_stages.xml') {
            const disk=page.locator('[data-stage="Bragg_disk"]');
            await disk.locator('summary').click();
            const units=disk.locator('select'),input=disk.locator('[data-path=position]');
            const revision=await page.evaluate(()=>webGlow.beamline().revision);
            await units.selectOption('keV');
            assert.equal(await input.inputValue(),'11.5');
            await units.selectOption('deg');
            assert.ok(Math.abs(+await input.inputValue()-9.900976066)<1e-7);
            assert.deepEqual(await input.evaluate(el=>[+el.min,+el.max]),[5,35]);
            assert.equal(await page.evaluate(()=>webGlow.beamline().revision),revision);
            await input.fill('35');
            await input.press('Enter');
            await page.waitForFunction(rev=>webGlow.results()?.revision>rev,revision);
            await units.selectOption('eV');
            assert.ok(Math.abs(+await input.inputValue()-3447.4564049)<1e-6);
        } else if(name==='tripod_mirror.xml') {
            // Both carriages move by -70 mm. This brings the second
            // toroid onto the source axis and moves the first out of it.
            const hits=()=>page.evaluate(()=>webGlow.results().maps
                .filter(m=>m.name.startsWith('Toroid')).map(m=>m.hits));
            const [left,right]=await hits();
            assert.ok(left>0 && !right);
            await page.goto(url+'#tripod_mirror?stage.Xstage1.position=-30&stage.Xstage2.position=-30');
            await page.waitForFunction(()=>webGlow.results() && webGlow.beamline().stages
                .find(s=>s.name==='Xstage2')?.properties.position.value===-30);
            const [first,second]=await hits();
            assert.ok(!first && second>0);
        }
        if(new URL(page.url()).hash) {
            await page.evaluate(()=>{location.hash='';});
            await page.waitForFunction(()=>window.webGlow?.beamline().scene==='glow_toroid.xml' && webGlow.results());
            assert.ok(!await page.isVisible('#kinematics'));
        }
    }
    await page.selectOption('#colorAxis','energy');
    await page.selectOption('#scene','BioXAS_Main.xml');
    await page.waitForFunction(()=>document.querySelector('.detector strong')?.textContent==='Sample' &&
        document.querySelector('#status').textContent==='Refining');
    await page.click('#toggle');
    await page.waitForFunction(()=>document.querySelector('#status').textContent==='Paused');
    const countAtSample=await page.textContent('#total');
    assert.ok(await page.isChecked('#over'));
    assert.ok(await page.isChecked('#lost'));
    await page.uncheck('#over');
    await page.uncheck('#lost');
    assert.equal(await page.textContent('#total'),countAtSample);
    await page.check('#over');
    await page.check('#lost');
    assert.equal(await page.locator('article:not([hidden])').count(),15);
    assert.equal(await page.textContent('#hardware'),'View DCM');
    await page.click('#hardware');
    assert.equal(await page.inputValue('#scaleXValue'),await page.inputValue('#scaleYValue'));
    assert.equal(await page.inputValue('#scaleYValue'),await page.inputValue('#scaleZValue'));
    assert.ok(await page.locator('#plots').evaluate(bar=>bar.scrollLeft>0));
    await page.waitForFunction(()=>{
        const [first,second]=Array.from(document.querySelectorAll('#labels .label'))
            .slice(6,8).map(el=>el.getBoundingClientRect());
        return first.left>0 && second.left>first.right && second.bottom<first.top;
    });
    await page.click('#hardware');
    assert.equal(await page.inputValue('#scaleYValue'),'1');
    await page.click('[data-center="SSRL_DCM"]');
    await openView();
    assert.equal(await page.inputValue('#viewTarget'),'DCM 1');
    await page.keyboard.press('Escape');
    assert.equal(await page.textContent('#total'),countAtSample);
    assert.ok(await page.isChecked('#materialMode') && await page.isVisible('#spectrumKey'));
    assert.match(await page.textContent('#transmission'),/screen flux/);
    const mono=page.locator('[data-element="SSRL_DCM"]');
    await mono.locator('summary').click();
    assert.equal(await mono.locator('[data-layer="rays"]').count(),2);
    const energySetpoint=mono.locator('[data-path="bragg.energy"]');
    const braggReadback=mono.locator('[data-path="bragg"]');
    const initialAngle=Number(await braggReadback.textContent());
    await energySetpoint.fill('8001');
    await energySetpoint.press('Enter');
    await page.waitForFunction(()=>document.querySelector('#status').textContent==='Paused');
    assert.ok(+await braggReadback.textContent()<initialAngle);
    assert.match(await page.textContent('#channel'),/8001 eV/);
    await energySetpoint.fill('8000');
    await energySetpoint.press('Enter');
    await page.waitForFunction(()=>document.querySelector('#status').textContent==='Paused');
    await page.uncheck('#materialMode');
    await page.waitForFunction(()=>document.querySelector('#transmission').textContent.includes('screen map'));
    assert.ok(!await page.isVisible('#spectrumKey'));
    await page.selectOption('#jjPreset','20');
    await page.waitForFunction(()=>document.querySelector('article:nth-child(14) .meta span')
        .textContent.includes('22 µm') && document.querySelector('#total').textContent==='16,384 rays');
    assert.equal(await page.inputValue('#jjHeight'),'20');
    await page.click('#toggle');
    await page.waitForFunction(()=>document.querySelector('article:first-child').dataset.frozen==='true');
    assert.equal(await page.getAttribute('.detector','data-frozen'),'false');
    await page.selectOption('#jjPreset','');
    assert.equal(await page.inputValue('#jjWidth'),'10000');
    assert.equal(await page.inputValue('#jjHeight'),'400');
    await page.selectOption('#scene','glow_toroid.xml');
    await page.waitForFunction(()=>document.querySelector('#status').textContent==='Refining');
    assert.ok(await page.isVisible('#footprints') && await page.isVisible('#scales'));
    await page.selectOption(paper,'white');
    await page.click('#theme');
    await page.reload();
    await page.waitForFunction(()=>document.querySelector('progress').value>0);
    assert.equal(await theme(),'light');
    assert.equal(await page.inputValue(paper),'white');
    // Exercise URL loading through the same controls as an end user. Keep
    // the fixture independent of network access and of GitHub rate limits.
    const source=require('node:fs').readFileSync(path.join(process.argv[2],'templates','glow_toroid.xml'),'utf8');
    const headers={'access-control-allow-origin':'*'};
    const base='https://templates.invalid/instrument/';
    const api='https://api.github.com/repos/user/templates/git/trees/stable?recursive=1';
    const raw='https://raw.githubusercontent.com/user/templates/stable/optics/';
    const requests=[];
    await page.route(/https:\/\/(templates\.invalid|api\.github\.com|raw\.githubusercontent\.com)\//,route=>{
        const u=route.request().url();
        requests.push(u);
        if(u===api) return route.fulfill({headers,json:{tree:[
            {type:'blob',path:'optics/other.xml'},{type:'blob',path:'optics/sub/more.xml'},
            {type:'blob',path:'optics/readme.md'},{type:'blob',path:'outside.xml'}]}});
        if(u===base+'catalog.json') return route.fulfill({headers,json:{
            name:'Test library',templates:['a/beam.xml',{path:'b/beam.xml'},'bad.xml'],
            compatibility:{'b/beam.xml':'layout'}}});
        const body=u.endsWith('bad.xml')?'<Project/>':source.replace('[0, 6000, 0]','[0, 6250, 0]');
        return route.fulfill({headers,body,contentType:'application/xml'});
    });
    const loadURL=async value=>{
        if(!await page.isVisible('#library')) await page.click('#libraries');
        await page.fill('#libraryURL',value);
        await page.click('#scanLibrary button');
        await page.waitForFunction(()=>!document.querySelector('#libraries').hasAttribute('aria-busy'));
    };
    const choices=()=>page.locator('#scene optgroup:first-child option').allTextContents();
    const compatibilityOf=name=>page.getAttribute('#scene option[value="'+name+'"]','data-compatibility');
    const builtins=await choices();
    assert.ok(builtins.includes('lens1.xml') && builtins.includes('BioXAS_Main_figerr.xml'));
    assert.equal(await compatibilityOf('BioXAS_Main.xml'),'trace');
    assert.equal(await compatibilityOf('BioXAS_Main_figerr.xml'),'trace');
    assert.equal(await compatibilityOf('Balder.xml'),'trace');
    assert.equal(await compatibilityOf('tripod_mirror.xml'),'mounted');
    assert.equal(await compatibilityOf('bioxas-main-kinematics.xml'),'mounted');
    assert.match(await page.getAttribute('#scene option[value="4crystals.xml"]','aria-label'),/Ray tracing/);
    assert.equal(await page.getAttribute('#scene','data-compatibility'),'trace');
    for(const name of ['lens1.xml','lens3.xml']) {
        assert.equal(await compatibilityOf(name),'trace');
        await page.selectOption('#scene',name);
        await page.waitForFunction(n=>window.webGlow.beamline().scene===n &&
            document.querySelector('#hardware').textContent==='Lens section' &&
            document.querySelector('#status').textContent==='Converged',name);
        const single=name==='lens1.xml';
        assert.equal(await page.locator('#elements details').count(),single?3:5);
        assert.equal(await page.locator('article:not([hidden])').count(),single?4:8);
        const original=await scales(),total=await page.textContent('#total');
        assert.equal(await page.inputValue('#colorAxis'),'xzprime');
        await page.waitForFunction(()=>document.querySelector('#population').textContent.includes('segment') &&
            Number(document.querySelector('#colorMax').value)>0);
        await page.click('#hardware');
        const [a,b,c]=await scales();
        assert.ok(a===b && b===c);
        await page.click('#hardware');
        assert.deepEqual(await scales(),original);
        assert.equal(await page.textContent('#total'),total);
        if(single) await page.selectOption('#colorAxis','xp');
    }
    assert.equal(await compatibilityOf('mask_tests.xml'),'trace');
    await page.selectOption('#scene','mask_tests.xml');
    await page.waitForFunction(()=>window.webGlow.beamline().scene==='mask_tests.xml' &&
        document.querySelector('#status').textContent==='Refining');
    assert.equal(await page.locator('article:not([hidden])').count(),4);
    assert.equal(await page.inputValue('#colorAxis'),'energy');
    assert.match(await page.textContent('#colorAxis option[value=my]'),/Aperture Z/);
    const grid=page.locator('[data-element="gridAperture01"]');
    await grid.locator('summary').click();
    assert.equal(await grid.locator('[data-path=dx]').inputValue(),'0.5');
    assert.equal(await grid.locator('[data-path=nx]').getAttribute('step'),'1');
    await grid.locator('[data-path=nx]').fill('0');
    await grid.locator('[data-path=nx]').press('Enter');
    await page.waitForFunction(()=>document.querySelector('#status').textContent==='Refining');
    assert.equal(await grid.locator('[data-path=nx]').inputValue(),'0');
    const modifyGrid=kwargs=>page.evaluate(kwargs=>window.webGlow.command({
        command:'modify',object_type:'oe',uuid:'gridAperture01',kwargs}),kwargs);
    await assert.rejects(modifyGrid({nx:1.5}),/integer/);
    await assert.rejects(modifyGrid({dx:.9,px:.8}),/between/);
    await modifyGrid({dx:1.5,px:1.5,dz:1});
    assert.equal(await grid.locator('[data-path=dx]').inputValue(),'1.5');
    assert.equal(await grid.locator('[data-path=px]').inputValue(),'1.5');
    await page.selectOption('#scene','Balder.xml');
    await page.waitForFunction(()=>document.querySelector('.detector strong')?.textContent==='FSM Sample' &&
        document.querySelector('#status').textContent==='Converged');
    assert.equal(await page.getAttribute('#scene','data-compatibility'),'trace');
    assert.equal(await page.locator('article:not([hidden])').count(),18);
    assert.equal(await page.locator('#elements details').count(),17);
    assert.equal(await page.locator('#elements [data-center]').count(),17);
    const vcm=page.locator('[data-element="VCM"]');
    await vcm.locator('summary').click();
    assert.equal(await vcm.locator('[data-path="R"]').inputValue(),'22990.928');
    assert.equal(await vcm.locator('[data-path="r"]').count(),0);
    const fixedAngle=page.locator('[data-element="DCM"] [data-path="bragg"]');
    assert.equal(await fixedAngle.inputValue(),'203.50055');
    assert.equal(await page.locator('[data-element="BSBlock"] [data-path^="blades."]').count(),1);
    await page.selectOption('#scene','testAlignment.xml');
    await page.waitForFunction(()=>window.webGlow.beamline().scene==='testAlignment.xml' &&
        window.webGlow.results()?.screen?.flux>0 && window.webGlow.results().rays>16384);
    assert.equal(await page.getAttribute('#scene','data-compatibility'),'trace');
    assert.equal(await page.locator('article:not([hidden])').count(),8);
    const alignedCrystal=()=>page.evaluate(()=>window.webGlow.beamline().elements[2].properties);
    const originalPose=await alignedCrystal();
    assert.ok(!originalPose['center.x'].writable && !originalPose['center.z'].writable &&
        !originalPose.pitch.writable && Math.abs(originalPose.pitch.value-.485)<.001);
    await page.evaluate(()=>window.webGlow.command({command:'modify',object_type:'oe',uuid:'OE01',
        kwargs:{yaw:-.18,roll:-.03}}));
    const moved=await alignedCrystal();
    assert.ok(Math.abs(moved['center.x'].value-originalPose['center.x'].value)>.001);
    assert.ok(Math.abs(moved.pitch.value-originalPose.pitch.value)>1e-6);
    await page.selectOption('#scene','testGrating.xml');
    await page.waitForFunction(()=>window.webGlow.results()?.screen?.name==='SGScreen');
    assert.equal(await page.locator('#detector option').count(),2);
    assert.equal(await page.locator('article:not([hidden])').count(),5);
    assert.equal(await page.locator('#elements [data-element="GSource"] .segment').count(),2);
    await page.selectOption('#detector','2');
    await page.waitForFunction(()=>window.webGlow.results()?.screen?.name==='LGScreen');
    assert.equal(await page.textContent('article.detector strong'),'LGScreen');
    assert.match(await page.textContent('#colorAxis option[value="my"]'),/Grating Y/);
    await page.selectOption('#scene','4crystals.xml');
    await page.waitForFunction(()=>window.webGlow.results()?.screen?.name==='Screen3' &&
        window.webGlow.results().screen.flux>0);
    assert.match(await page.textContent('#preview'),/Si\(111\).*alphaQuartz\(102\)/);
    assert.equal(await page.getAttribute('#scene','data-compatibility'),'trace');
    assert.equal(await page.locator('#elements [data-center]').count(),8);
    await page.locator('#elements [data-center]').last().click();
    await openView();
    assert.equal(await page.inputValue('#viewTarget'),await page.locator('#elements summary span').last().textContent());
    await page.keyboard.press('Escape');
    assert.ok(await page.isVisible('#footprints'));
    assert.ok(Math.abs(+await page.inputValue('#strength')-2.2061476)<1e-6);
    await page.selectOption('#scene','canted_undulators.xml');
    await page.waitForFunction(()=>document.querySelector('#sourcePath').options.length===4 &&
        window.webGlow.results()?.maps?.length===7);
    assert.equal(await page.getAttribute('#scene','data-compatibility'),'trace');
    assert.equal(await page.textContent('#sourcePath option:checked'),'All sources');
    assert.equal(await page.locator('#detector option').count(),3);
    assert.equal(await page.locator('article:not([hidden])').count(),7);
    assert.equal(await page.inputValue('#phaseDeg-3'),'45');
    assert.equal(await page.inputValue('#Kx-5'),'0');
    await page.selectOption('#detector','4');
    await page.waitForFunction(()=>window.webGlow.results()?.screen?.name==='screen02');
    assert.equal(await page.textContent('article.detector strong'),'screen02');
    const centers=()=>page.evaluate(()=>window.webGlow.beamline().elements.map(e=>e.properties['center.x'].value));
    const beforeYaw=await centers();
    await page.evaluate(()=>window.webGlow.command({command:'modify',object_type:'oe',
        uuid:'undulator02',kwargs:{yaw:.04}}));
    const afterYaw=await centers();
    assert.ok(afterYaw[4]>beforeYaw[4]+7 && afterYaw[6]===beforeYaw[6]);
    // Capture Share without touching the system clipboard.
    await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{
        writeText:async text=>{window.copied=text;}
    },configurable:true}) && true);
    const copyLink=async()=>{
        await page.click('#share');
        return page.evaluate(()=>window.copied);
    };
    await page.selectOption('#colorAxis','xp');
    await page.selectOption('#projection','orthographic');
    const combinedLink=await copyLink();
    assert.ok(combinedLink.startsWith(url+'#canted_undulators.xml?'));
    const settings=new URLSearchParams(combinedLink.split('?')[1]);
    assert.equal(settings.get('detector'),'screen02');
    assert.equal(settings.get('axis'),'xp');
    assert.equal(settings.get('oe.undulator02.yaw'),'0.04');
    await page.selectOption('#sourcePath','2');
    await page.waitForFunction(()=>window.webGlow.results()?.screen?.name==='screen02' &&
        window.webGlow.results()?.maps?.length===2);
    assert.equal(await page.inputValue('#phaseDeg'),'45');
    assert.equal(new URLSearchParams((await copyLink()).split('?')[1]).get('source'),'undulator02');
    await page.selectOption('#sourcePath','3');
    await page.waitForFunction(()=>window.webGlow.results()?.screen?.name==='screen01');
    assert.equal(await page.inputValue('#Kx'),'0');
    await page.selectOption('#projection','perspective');
    await page.goto(combinedLink);
    await page.waitForFunction(()=>window.webGlow.results()?.maps.length===7);
    assert.deepEqual(await centers(),afterYaw);
    assert.equal(await page.inputValue('#projection'),'orthographic');
    assert.equal(await page.inputValue('#colorAxis'),'xp');
    assert.equal(await page.inputValue('#detector'),'4');
    await loadURL(base+'new.xml');
    assert.equal(await page.inputValue('#scene'),'new.xml');
    assert.equal(await page.inputValue('#distance'),'3.25');
    await loadURL(base+'catalog.json');
    assert.deepEqual(await choices(),['a/beam.xml','b/beam.xml','bad.xml']);
    assert.equal(await compatibilityOf('bad.xml'),'unknown');
    assert.equal(await compatibilityOf('b/beam.xml'),'layout');
    assert.ok(requests.includes(base+'a/beam.xml') && !requests.includes(base+'b/beam.xml'));
    await page.selectOption('#scene','b/beam.xml');
    await page.waitForFunction(()=>!document.querySelector('#libraries').hasAttribute('aria-busy'));
    assert.ok(requests.includes(base+'b/beam.xml'));
    assert.equal(await compatibilityOf('b/beam.xml'),'trace');
    const externalLink=await copyLink();
    assert.ok(externalLink.startsWith(url+'#b/beam.xml?'));
    assert.equal(new URLSearchParams(externalLink.split('?')[1]).get('catalog'),base+'catalog.json');
    await page.goto(url+'#bioxas_main?jj=20&axis=xp&scale=7,2,5&azimuth=20&labels=0&over=0&lost=0');
    await page.waitForFunction(()=>window.webGlow.beamline().scene==='BioXAS_Main.xml' && window.webGlow.results());
    assert.equal(await page.inputValue('#jjWidth'),'20');
    assert.equal(await page.inputValue('#scaleXValue'),'7');
    assert.equal(await page.isChecked('#over'),false);
    assert.equal(await page.isChecked('#lost'),false);
    assert.match(await copyLink(),/lost=0/);
    assert.match(await copyLink(),/over=0/);
    assert.equal(await page.isChecked('#names'),false);
    assert.equal(await page.evaluate(()=>localStorage.getItem('xrtGlow.library')),base+'catalog.json');
    assert.match(await copyLink(),/jj=20/);
    await page.click('#openScan');
    assert.equal(await page.locator('#scanTracks input').first().inputValue(),'7998');
    await page.fill('#scanPoints','2');
    await page.selectOption('#scanMode','adaptive');
    await page.selectOption('#scanRays','65536');
    await page.click('#scanRun');
    await page.waitForSelector('#scanMonitors circle[data-point="1"]');
    assert.equal(await page.locator('#scanMonitors .limited').count(),2);
    await page.click('#scanRestore');
    await page.waitForFunction(()=>webGlow.results());
    assert.equal(await page.evaluate(()=>webGlow.beamline().elements.find(e=>e.uuid==='SSRL_DCM')
        .properties['bragg.energy'].value),8000);
    await page.goto(externalLink);
    await page.waitForFunction(()=>window.webGlow.beamline().scene==='b/beam.xml' && window.webGlow.results());
    assert.equal(await page.isChecked('#names'),true);
    await page.selectOption('#scene','bad.xml');
    await page.waitForSelector('#library:popover-open');
    assert.equal(await compatibilityOf('bad.xml'),'error');
    assert.equal(await page.inputValue('#scene'),'b/beam.xml');
    assert.equal(await page.getAttribute('#scene','data-compatibility'),'trace');
    await loadURL('https://github.com/user/templates/tree/stable/optics');
    assert.deepEqual(await choices(),['other.xml','sub/more.xml']);
    assert.equal(await compatibilityOf('other.xml'),'trace');
    assert.equal(await compatibilityOf('sub/more.xml'),'unknown');
    assert.ok(requests.includes(raw+'other.xml'));
    await loadURL(base+'bad.xml');
    assert.match(await page.locator('#libraryMessage').innerText(),/Qook/);
    assert.equal(await page.inputValue('#scene'),'other.xml');
    await page.click('#examples');
    await page.waitForFunction(()=>document.querySelector('#scene').value==='glow_toroid.xml');
    assert.deepEqual(await choices(),builtins);
    await page.goto(url+'?xml='+encodeURIComponent(base+'new.xml'));
    await page.waitForFunction(()=>document.querySelector('#distance')?.value==='3.25');
    assert.equal(await page.inputValue('#scene'),'new.xml');
    await page.goto(url+'?catalog='+encodeURIComponent(base+'catalog.json')+'&template=b/beam');
    await page.waitForFunction(()=>document.querySelector('#scene').value==='b/beam.xml');
    await page.goto(page.url()+'#beam');
    await page.waitForSelector('#library:popover-open');
    assert.match(await page.textContent('#libraryMessage'),/Several templates/);
    assert.equal(await page.inputValue('#scene'),'b/beam.xml');
    await page.goto(url);
    await page.waitForFunction(()=>document.querySelector('#scene').value==='glow_toroid.xml');
    assert.deepEqual(await choices(),builtins);
    // Static exports run the very same commands without a local API. The
    // route guard above rejects any request leaving the Pages subdirectory.
    assert.equal(await page.locator('#connection').count(),0);
    const remote=await page.evaluate(async()=>{
        const {command,beamline}=window.webGlow;
        await command({command:'modify',object_type:'oe',uuid:'mirror',kwargs:{pitch:.0032}});
        document.querySelector('#mode [data-mode="raw"]').click();
        const result=await command({command:'run_once',kwargs:{rays:32768,histogram:true}});
        // Independently check the GPU's unblurred bin-center moments.
        const {width,height,x_mm,z_mm,intensity}=result.histogram;
        for(const [j,[lo,hi]] of [x_mm,z_mm].entries()) {
            let total=0,sum=0,sum2=0;
            intensity.forEach((v,i)=>{
                const x=lo+(hi-lo)*((j?Math.floor(i/width):i%width)+.5)/(j?height:width);
                total+=v;
                sum+=v*x;
                sum2+=v*x*x;
            });
            const mean=sum/total,rms=Math.sqrt(sum2/total-mean*mean);
            if(!(total>0 && Math.abs(mean-result.screen.center[j])<1e-5 &&
                Math.abs(rms-result.screen.rms[j])<1e-5)) throw Error('Incorrect screen moments');
        }
        return [beamline().paused,result.rays,document.querySelector('#pitch').value];
    });
    assert.deepEqual(remote,[true,32768,'3.2']);
    await page.evaluate(()=>{Object.defineProperty(navigator,'clipboard',{value:undefined});});
    await page.click('#share');
    await page.waitForSelector('#shareDialog[open]');
    const fallback=await page.inputValue('#shareUrl');
    assert.match(fallback,/^http:\/\/localhost\/xrt\/glow\/#glow_toroid.xml\?.*oe.mirror.pitch=0.0032/);
    await page.click('#shareDialog button');
    await page.goto(url+'#glow_toroid?oe.mirror.pitch=bad');
    await page.waitForSelector('#library:popover-open');
    assert.match(await page.textContent('#libraryMessage'),/Invalid value/);
    await page.goto(fallback+'&scene.mirror.axes=1&axis=xp&range=-0.01,0.01&smooth=fixed&blur=2.5');
    await page.waitForFunction(()=>document.querySelector('#pitch').value==='3.2' && window.webGlow.results());
    assert.equal(await page.inputValue('#colorMin'),'-0.01');
    assert.equal(await page.inputValue('#blur'),'2.5');
    assert.equal(await page.isChecked('[data-element="mirror"] [data-layer="axes"]'),true);
    // Exercise a documentation page's same-origin iframe without changing
    // the manuals. The frame has its own independent GPU state.
    const framed=await page.evaluate(async()=>{
        const frame=document.createElement('iframe');
        frame.src='./index.html#BioXAS_Main.xml';
        const loaded=new Promise(resolve=>{frame.onload=resolve;});
        document.body.append(frame);
        await loaded;
        const viewer=await frame.contentWindow.webGlowReady;
        const changed=await viewer.command({command:'modify',object_type:'oe',
            uuid:'SSRL_DCM',kwargs:{'bragg.energy':8001}});
        const names=[viewer.beamline().scene,changed.screen.name,window.webGlow.beamline().scene];
        frame.remove();
        return names;
    });
    assert.deepEqual(framed,['BioXAS_Main.xml','Sample','glow_toroid.xml']);
    assert.deepEqual(errors,[]);
    return samples;
}

(async()=>{
    const browser=await chromium.launch({channel:'chrome',headless:true});
    try { console.log(JSON.stringify(await run(browser))); }
    finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
