// Run against an exported WebGlow site with the same browser as glow_web_probe.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');

async function run(browser,site) {
    const page=await browser.newPage({viewport:{width:1480,height:940}});
    const base='http://localhost/xrt/glow/',errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('console',m=>{if(m.type()==='error') errors.push(m.text());});
    await page.route('**/*',route=>{
        const url=route.request().url().split('?')[0];
        if(!url.startsWith(base)) return route.abort();
        return route.fulfill({path:path.join(site,url.slice(base.length)||'index.html')});
    });
    await page.goto(base+'#glow_toroid');
    if(!await page.evaluate(async()=>!!(await navigator.gpu?.requestAdapter()))) return 'no WebGPU';
    const waitForRays=name=>page.waitForFunction(n=>window.webGlow?.beamline().scene===n &&
        document.querySelector('progress').value>0,name);
    const $=id=>page.locator('#'+id);
    const mode=$('waveMode'),strip=$('waveStrip');
    async function result() {
        await page.waitForFunction(()=>!document.querySelector('#waveStatus').textContent.endsWith('…'),
            undefined,{timeout:90000});
        const status=await $('waveStatus').textContent();
        assert.match(status,/√.* s$/);
        assert.equal(await page.locator('#wavePlots article:not([hidden])').count(),
            await page.locator('#plots article:not([hidden])').count());
        assert.equal(await page.locator('#wavePlots article:not([hidden]) [data-message]').count(),0);
        assert.match(await page.locator('#wavePlots .detector .meta').innerText(),/(Grid|Path) Δ [\d.]+%/);
        assert.ok(await $('waveSummary').isVisible());
        assert.match(await $('waveSummary').innerText(),/Converged|Grid limit reached|Uncertain/);
        assert.deepEqual(errors,[]);
        return status;
    }
    await waitForRays('glow_toroid.xml');
    // Uniform illumination across a tiny aperture between all the pilot
    // vertices. The clipped ray cells and integrated wave must agree.
    const checks=await page.evaluate(async()=>{
        const {grid,unit,reflected,mirrorGap,limits,slitOrders,sub,add,reflect}=await import('./waveGeometry.js');
        const {compare}=await import('./waveComparison.js');
        const axes=[[1,0,0],[0,1,0],[0,0,1]];
        const plane={origin:[0,0,0],axis:axes[1],rx:Infinity,rz:Infinity};
        function uniform(g) {
            g.field=new Float32Array(2*g.samples.length);
            for(let i=0;i<g.samples.length;i++) g.field[2*i]=1;
            return g;
        }
        const from=uniform(grid({kind:'slit',axes,center:[0,1,0]},[-5,5,-5,5],49,49,plane));
        const to=uniform(grid({kind:'slit',axes,center:[.05,2,.05]},[-.001,.001,-.001,.001],49,49,plane));
        const {delta,power}=compare(from,to);
        const m1={kind:'mirror',axes,center:[0,0,0]};
        const m2={kind:'mirror',axes:[[-1,0,0],axes[1],[0,0,-1]],center:[0,10,.1]};
        const input={...plane,axis:unit([0,1,-.01])};
        const a=uniform(grid(m1,[-1,1,-4,4],49,49,input));
        a.samples.forEach(({pos},i)=>{a.field[2*i+1]=pos[0];});
        const exit=reflected(input,m1);
        const receiver=ref=>grid(m2,[-2,2,-4,4],49,49,ref);
        const b=receiver(exit);
        const transported=mirrorGap(a,b,1e-7);
        const focus=receiver({...exit,rx:-5});
        const originally=focus.samples.map(s=>s.path);
        const crosses=mirrorGap(a,focus,1e-7);
        // Construct a known off-axis ray through two toroids. Place the
        // second vertex on this ray, then recover its path by shooting.
        const s=Math.sin(.05),c=Math.cos(.05),r=80,R=20000;
        const first={...m1,center:[0,100,0],r,R,axes:[axes[0],[0,c,s],[0,-s,c]]};
        const x=1.2,h=r-Math.sqrt(r*r-x*x);
        const hit=add([x,100,0],first.axes[2],h);
        const d=reflect(unit(hit),unit(add(first.axes[2],axes[0],-x/(r-h))));
        const second={...m2,center:add(hit,d,47),r,R,axes:[[-1,0,0],[0,c,s],[0,s,-c]]};
        const out=reflect(d,second.axes[2]);
        const pupil={kind:'slit',axes,center:add(second.center,out,35),bounds:[-5,5,-2,2]};
        const ref=reflected(reflected({origin:[0,0,0]},first),second);
        const sample=grid(pupil,[-.1,.1,-.1,.1],3,3,ref).samples[4];
        const window=()=>limits(pupil,1,null,from,1e-7);
        const empty=window();
        pupil.pilotBounds=[-4,4,-.5,.5];
        const cropped=window();
        pupil.bounds=[null,4.1,-.52,null];
        const open=window();
        const orders=slitOrders(pupil,{...pupil,center:add(pupil.center,axes[1],17)},
            [-19,19,-2,2],2*Math.PI*9000/.001239841984332);
        const round=grid({kind:'slit',axes,center:[0,2,0],bounds:[-1,1,-1,1],round:true},
            [-1,1,-1,1],3,3,plane);
        pupil.bounds=[-.001,.001,-.001,.001];
        pupil.pilotBounds=[-.0005,.0005,-.0005,.0005];
        return {delta,power,transported,phase:b.samples[b.mid].path,empty,cropped,open,narrow:window(),
            blocked:round.samples.filter(s=>s.blocked).length,orders,
            residual:sample.path+ref.length-Math.hypot(...hit)-47-35,
            direction:Math.hypot(...sub(sample.direction,out)),
            flipped:b.field[2*(b.mid+6)+1],clipped:b.field[2*(b.mid+18)],
            crosses,unchanged:focus.samples.every((s,i)=>s.path===originally[i]),
            lowEnergy:mirrorGap(a,receiver(exit),.001)};
    });
    assert.ok(checks.delta<1e-8 && Math.abs(checks.power)<1e-8);
    assert.ok(checks.transported && !checks.crosses && checks.unchanged && !checks.lowEnergy);
    assert.ok(Math.abs(checks.phase-Math.hypot(10,.1))<1e-9);
    assert.equal(checks.flipped,-.5);
    assert.equal(checks.clipped,0);
    assert.ok(Math.abs(checks.residual)<1e-9 && checks.direction<1e-9,JSON.stringify(checks));
    assert.deepEqual(checks.empty,[-5,5,-2,2]);
    assert.deepEqual(checks.cropped,[-4.48,4.48,-.56,.56]);
    assert.deepEqual(checks.open,[-4.48,4.1,-.52,.56]);
    assert.equal(checks.blocked,4);
    assert.deepEqual(checks.orders,[768,96]);
    assert.deepEqual(checks.narrow,[-.001,.001,-.001,.001]);
    // An off-center Gaussian narrower than a detector pixel. The second
    // path has exactly twice the power with identical normalized shape.
    const focus=await page.evaluate(async()=>{
        const {pixels,sampleFocus}=await import('./waveFocus.js');
        const {pupilOverlap}=await import('./waveComparison.js');
        const seen=new Set();
        const run=await sampleFocus(async points=>{
            const f=new Float64Array(points.length/2);
            for(let i=0;i<points.length;i+=2) {
                const x=points[i],key=x+65536*points[i+1];
                if(seen.has(key)) throw Error('Repeated detector point');
                seen.add(key);
                f[i/2]=Math.exp(-.5*((x-.002)/.0012)**2);
            }
            return [f,f.map(v=>2*v)];
        },()=>true,()=>{},{tolerance:.005,budget:262144});
        const last=run.history.at(-1);
        const pupil={node:{kind:'slit'},nx:3,ny:3,
            samples:Array.from({length:9},(_,i)=>({pos:[i%3,0,Math.floor(i/3)],path:0})),
            field:Array.from({length:18},(_,i)=>1-i%2)};
        const other={...pupil,field:pupil.field.map((v,i)=>2*(i%2))};
        const same=pupilOverlap(pupil,other,Math.PI);
        other.samples=pupil.samples.map(s=>({...s,path:s.pos[0]%2}));
        return {same,orthogonal:pupilOverlap(pupil,other,Math.PI),last,converged:run.converged,
            ratio:last.low.power/(pixels**2*.0012*Math.sqrt(2*Math.PI))};
    });
    assert.ok(focus.converged && Math.abs(focus.ratio-1)<.002);
    assert.ok(focus.last.x>focus.last.z && focus.last.samples>257**2);
    assert.ok(focus.same===1 && focus.orthogonal<1e-12);
    assert.deepEqual(focus.last.propagation,{delta:0,powerChange:1});
    // Change only phase in the second polarization, and then only gain.
    // No intensity-only check could distinguish the first two fields.
    const metrics=await page.evaluate(async()=>{
        const {fieldChange,assessPath,restrict,isolate}=await import('./waveConvergence.js');
        const src={node:{kind:'slit'},nx:5,ny:5,dx:1,dy:1,center:[0,0],span:[4,4],
            samples:Array.from({length:25},(_,i)=>i),logPower:0,
            field:new Float32Array(50).map((v,i)=>1-i%2)};
        src.pi=src.field.slice();
        const phase=fieldChange(src,{...src,pi:src.pi.map(v=>-v)},1);
        const low=restrict(src,2,2);
        const calls=[];
        const c=await isolate({...low,logPower:-Math.log(2)},src,src,1,async g=>{
            calls.push([g.nx,g.ny,g.mid,g.samples[g.mid]]);
            return {...low,logPower:g.nx===5?Math.log(1.1):0};
        },()=>true);
        const stable={...c,x:c.y,path:c.local,inherited:c.local};
        const flags=assessPath([{...stable,x:phase},{...stable,previousIndex:0},
            {...stable,inherited:c.inherited},{...stable,previousIndex:2,transport:true},
            {...stable,previousIndex:undefined}],.02);
        return {phase,c,calls,flags,center:low.samples[low.mid],pitch:[low.dx,low.dy],
            pi:low.pi.length,dark:fieldChange(low,{...low,logPower:-Infinity},1)};
    });
    assert.equal(metrics.phase.overlap,0);
    assert.equal(metrics.phase.delta,0);
    assert.equal(metrics.c.inherited.power,1);
    assert.equal(metrics.c.local.power,0);
    assert.ok(Math.abs(metrics.c.x.power-.1)<1e-12 && metrics.c.y.power===0);
    assert.deepEqual(metrics.calls,[[3,3,4,12],[5,3,7,12],[3,5,7,12]]);
    assert.deepEqual(metrics.pitch,[2,2]);
    assert.equal(metrics.pi,18);
    assert.equal(metrics.dark,undefined);
    assert.equal(metrics.flags.first,0);
    assert.deepEqual(metrics.flags.states.map(v=>v.reason),['local','upstream','inherited','transport','']);
    const revision=await page.evaluate(()=>window.webGlow.beamline().revision);
    assert.ok(!await mode.isChecked() && !await strip.isVisible());
    await mode.check();
    const t=await result();
    assert.match(t,/^9000 eV/);
    assert.ok(!await $('wavePropagation').isVisible());
    assert.match(await page.locator('#wavePlots article').first().innerText(),/mrad/);
    const height=async el=>(await el.boundingBox()).height;
    const initial=await height($('world'));
    const unchanged=await page.locator('#wavePlots .detector canvas').evaluate(c=>c.toDataURL());
    await $('foldWaves').click();
    assert.ok(!await $('wavePlots').isVisible() && await height($('world'))>initial);
    await $('foldRays').click();
    assert.ok(!await $('plots').isVisible());
    await $('foldWaves').click();
    await $('foldScene').click();
    assert.ok(!await $('world').isVisible() && await height(strip)>initial);
    await $('foldRays').click();
    assert.ok(await $('plots').isVisible() && await $('wavePlots').isVisible());
    await $('foldScene').click();
    assert.equal(await $('waveStatus').textContent(),t);
    assert.equal(await page.locator('#wavePlots .detector canvas').evaluate(c=>c.toDataURL()),unchanged);
    await $('waveEnergy').fill('31000');
    assert.match(await $('waveStatus').textContent(),/30,000/);
    await $('waveEnergy').fill('8000');
    await $('waveEnergy').fill('8500');
    assert.match(await result(),/^8500 eV/);
    assert.notEqual(await page.locator('#wavePlots .detector canvas').evaluate(c=>c.toDataURL()),unchanged);
    await mode.uncheck();
    assert.ok(!await strip.isVisible());
    assert.equal(await page.evaluate(()=>window.webGlow.beamline().revision),revision);
    const enabled=new Set(['glow_toroid.xml','1crystal.xml','1crystal_sc.xml','1crystal_tst.xml',
        'BioXAS_Main.xml','SoftiMAX_CXI.xml','testAlignment.xml','CLAESS.xml','FlexPES.xml',
        'Balder.xml','BalderDMM.xml','SoftiMAX_STXM.xml','P02_PD.xml']);
    const catalog=JSON.parse(fs.readFileSync(path.join(site,'templates','catalog.json'),'utf8'));
    const report={'glow_toroid.xml':t};
    for(const name of catalog.templates) {
        if(name==='glow_toroid.xml') continue;
        await page.selectOption('#scene',name);
        if(['layout','paths'].includes(catalog.compatibility[name])) {
            await page.waitForFunction(n=>window.webGlow?.beamline().scene===n &&
                window.webGlow.beamline().layoutOnly,name);
            if(catalog.compatibility[name]==='paths') {
                assert.ok(await mode.isDisabled());
                const reasons={'SoftiMAX_STXM.xml':/Fresnel zone plate/,
                    'P02_PD.xml':/Powder diffraction at PowderSample/,'BalderDMM.xml':/multilayer/};
                assert.match(await $('waveReason').textContent(),reasons[name]);
                await page.selectOption('#sourcePath','1');
                await waitForRays(name);
            }
        } else await waitForRays(name);
        assert.equal(await mode.isEnabled(),enabled.has(name),name);
        if(!enabled.has(name)) {
            assert.ok(await $('waveReason').isVisible() && !await strip.isVisible(),name);
            report[name]=await $('waveReason').textContent();
            if(!/figure errors/.test(report[name])) continue;
            await $('figureMode').uncheck();
            await waitForRays(name);
            assert.ok(await mode.isEnabled(),name);
        }
        await mode.check();
        if(name==='CLAESS.xml') {
            await $('adaptiveFocus').check();
            assert.equal(await $('focusStart').textContent(),'After VFM');
            await page.selectOption('#focusGrid','97');
        }
        report[name]=await result();
        if(name==='P02_PD.xml') {
            assert.match(report[name],/^60000 eV · σ \+ π/);
            assert.equal(await $('laueModel').inputValue(),'exit');
            assert.ok(await $('laueModel').isVisible());
            const cards=page.locator('#wavePlots article');
            assert.equal(await cards.count(),7);
            assert.match(await cards.nth(1).innerText(),/120 µm/);
            for(const k of [3,4]) {
                const title=await cards.nth(k).getAttribute('title');
                assert.match(title,/Laue reflected/);
                assert.match(title,/Takagi–Taupin · back face at 200 µm/);
            }
            assert.match(await cards.last().innerText(),/Slit EH/);
            assert.match(await cards.nth(4).getAttribute('title'),/Inherited .*overlap².*\nEmitter X .*\nEmitter Y /);
            await $('waveSummary').click();
            assert.equal(await page.locator('#waveDetails tbody tr').count(),6);
            await page.locator('#waveDetails button').click();
            await $('waveTolerance').selectOption('0.1');
            assert.match(await $('waveSummary').textContent(),/Grid limit reached/);
            assert.equal(await $('waveStatus').textContent(),report[name]);
            await $('waveTolerance').selectOption('2');
            assert.match(await cards.last().innerText(),/Grid Δ [\d.]+%/);
            const revision=await page.evaluate(()=>window.webGlow.beamline().revision);
            await page.selectOption('#laueModel','surface');
            await result();
            assert.match(await cards.nth(4).getAttribute('title'),/Single-surface response/);
            await page.selectOption('#laueModel','pointwise');
            await result();
            for(const k of [3,4])
                assert.match(await cards.nth(k).getAttribute('title'),/Pointwise reflectivity/);
            assert.match(await cards.last().innerText(),/Grid Δ [\d.]+%/);
            assert.equal(await page.evaluate(()=>window.webGlow.beamline().revision),revision);
        }
        if(name==='FlexPES.xml') {
            assert.match(report[name],/^80 eV/);
            const pg=page.locator('#wavePlots article').nth(3);
            assert.match(await pg.getAttribute('title'),/Constant order efficiency.*48\.7%, 48\.7%/);
        }
        if(name==='SoftiMAX_STXM.xml') {
            assert.match(report[name],/^280 eV/);
            assert.equal(await page.locator('#wavePlots article').count(),8);
        }
        if(name==='BalderDMM.xml') assert.equal(await page.locator('#wavePlots article').count(),7);
        if(name==='CLAESS.xml') {
            assert.match(report[name],/^9000 eV/);
            assert.equal(await page.locator('#wavePlots article').count(),20);
            const image=page.locator('#wavePlots .detector');
            assert.match(await image.innerText(),/Pixel Δ [\d.]+%/);
            assert.match(await image.innerText(),/Path Δ [\d.]+%/);
            assert.match(await image.getAttribute('title'),/same complex field at VFM/);
            assert.match(await image.getAttribute('title'),/Squared field overlap at slitEH/);
            assert.equal(await image.locator('canvas').evaluate(c=>c.width),128);
            assert.match(await page.locator('#wavePlots article').nth(15).getAttribute('title'),/× 97 · 9000 eV/);
        }
        if(name==='SoftiMAX_CXI.xml') {
            assert.match(report[name],/^280 eV · σ \+ π/);
            const images=page.locator('#wavePlots article');
            assert.equal(await images.count(),10);
            assert.match(await images.nth(4).getAttribute('title'),/xrtReflectivity.*38\.7%, 38\.0%/);
            const target=images.nth(9);
            const title=await target.getAttribute('title');
            const fwhm=[...title.matchAll(/([\d.]+) µm/g)].map(m=>Number(m[1]));
            assert.equal(fwhm.length,2,title);
            assert.ok(Math.abs(fwhm[0]-9.6)<.6 && Math.abs(fwhm[1]-5.8)<.5,title);
            assert.ok(parseFloat((await target.locator('.meta span').last().innerText())
                .replace('Grid Δ ',''))<3,title);
            assert.doesNotMatch(title,/Sensitive to the grid/);
        }
        await mode.uncheck();
    }
    // No exit ray is required for the sample window. Check its width against
    // the narrow square aperture Fraunhofer law at 8 keV, 300 mm downstream.
    const widths={};
    for(const a of [1,2,5]) {
        await page.evaluate(size=>{location.hash='BioXAS_Main?jj='+size+'&waves=1&waveEnergy=8000';},a);
        await page.waitForFunction(size=>document.querySelector('#jjWidth')?.valueAsNumber===size &&
            document.querySelector('#waveMode').checked,a);
        await waitForRays('BioXAS_Main.xml');
        await result();
        const card=page.locator('#wavePlots .detector');
        const title=await card.getAttribute('title');
        const measured=[...title.matchAll(/([\d.]+) µm/g)].map(m=>Number(m[1]));
        const expected=.88589*.001239841984332/8000*300*1e6/a;
        assert.equal(measured.length,2,title);
        for(const w of measured) assert.ok(Math.abs(w/expected-1)<.12,title);
        widths[a]=measured;
        if(a===2) {
            await card.locator('.plot').click();
            assert.match(await $('plotInfo').textContent(),/Wave footprint · 8000 eV/);
            assert.ok(await $('plotColorAxis').isHidden());
            assert.ok(await $('plotAccumulate').isHidden());
            assert.ok(await $('plotProfiles').isChecked());
            const width=await $('plotPaper').evaluate(el=>el.clientWidth);
            await $('plotProfiles').uncheck();
            assert.ok(await $('plotPaper').evaluate(el=>el.clientWidth)>width);
            await $('plotProfiles').check();
            await $('plotLeft').click();
            assert.match(await $('plotTicks').getAttribute('aria-label'),/^Z .* × X /);
            await $('plotScale').selectOption('linear');
            const image=card.locator('.plot canvas');
            assert.ok(await image.evaluate(el=>{
                const b=el.getBoundingClientRect(),p=el.parentElement.getBoundingClientRect();
                return b.left<=p.left+1 && b.top<=p.top+1 && b.right>=p.right-1 && b.bottom>=p.bottom-1;
            }),'Rotated wave must fill the labeled frame');
            await $('plotClose').click();
            assert.equal(await image.evaluate(el=>el.style.transform),'');
            const cards=page.locator('#wavePlots article');
            const gridChange=async i=>parseFloat((await cards.nth(i).locator('.meta span').last()
                .innerText()).replace('Grid Δ ',''));
            for(const i of [5,6,10,11,12]) assert.ok(await gridChange(i)<10,'Grid at '+i);
            assert.match(await cards.nth(10).getAttribute('title'),/Padded ray footprint/);
            assert.equal(await $('wavePropagation').inputValue(),'all');
            for(let i=2;i<=14;i++) assert.match(await cards.nth(i).getAttribute('title'),/^Kirchhoff/);
            assert.match(title,/From JJ slits/);
            assert.match(title,/Emitter Z /);
            assert.match(await card.locator('.waveCheck').textContent(),/Uncertain · inherited/);
            const local=await card.locator('.plotTitle span').textContent();
            assert.ok(parseFloat(local.replace('Ray Δ ',''))>25,local);
            assert.equal(local.includes('?'),title.includes('Inconclusive'));
            const aligned=await page.evaluate(()=>window.webGlow.beamline().revision);
            assert.ok(await $('wavePropagation').isVisible());
            await $('wavePropagation').selectOption('auto');
            await result();
            assert.match(await cards.nth(7).getAttribute('title'),/^DCM transport/);
            assert.match(await cards.nth(7).locator('.waveCheck').textContent(),/Uncertain · transport/);
            assert.match(await cards.nth(12).getAttribute('title'),/^Eikonal mirror pair/);
            await $('wavePropagation').selectOption('7');
            await result();
            assert.match(await cards.nth(7).getAttribute('title'),/^Kirchhoff/);
            assert.match(await cards.nth(12).getAttribute('title'),/^Eikonal mirror pair/);
            await $('wavePropagation').selectOption('all');
            await result();
            assert.match(await cards.nth(12).getAttribute('title'),/^Kirchhoff/);
            for(const i of [7,11,12,14]) assert.ok(await gridChange(i)<10,'Full Kirchhoff at '+i);
            await $('fineWaves').check();
            await result();
            assert.match(await card.getAttribute('title'),/Integrated intensity change on refinement = -?[\d.]+%/);
            assert.match(await cards.nth(7).getAttribute('title'),/193 × 193/);
            assert.ok(await gridChange(11)<7 && await gridChange(12)<7 && await gridChange(14)<2);
            assert.equal(await page.evaluate(()=>window.webGlow.beamline().revision),aligned);
        }
        assert.match(await page.locator('#wavePlots article').nth(-2).innerText(),new RegExp(a+' µm × '+a+' µm'));
        assert.ok(await page.evaluate(()=>document.querySelector('#plots').scrollLeft>0 &&
            Math.abs(document.querySelector('#plots').scrollLeft-document.querySelector('#wavePlots').scrollLeft)<2));
    }
    await page.evaluate(()=>{location.hash='BioXAS_Main?jj=2&waves=1&mirrorGap=kirchhoff';});
    await page.waitForFunction(()=>document.querySelector('#jjWidth')?.valueAsNumber===2);
    await waitForRays('BioXAS_Main.xml');
    await result();
    assert.match(await page.locator('#wavePlots article').nth(12).getAttribute('title'),/^Kirchhoff/);
    assert.match(await page.locator('#wavePlots article').nth(7).getAttribute('title'),/^DCM transport/);
    // Block the pilot upstream of an automatic position. Keeping a nominal
    // pose for drawing must not allow the wave job to use that pose.
    await page.evaluate(()=>window.webGlow.command({command:'modify',object_type:'oe',
        uuid:'FEMask',kwargs:{'blades.left':11.9}}));
    assert.ok(await mode.isDisabled() && !await strip.isVisible());
    assert.match(await $('waveReason').textContent(),/Alignment unresolved/);
    assert.deepEqual(errors,[]);
    return {report,widths};
}

(async()=>{
    const browser=await chromium.launch({channel:'chrome',headless:true});
    try {console.log(JSON.stringify(await run(browser,process.argv[2])));}
    finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
