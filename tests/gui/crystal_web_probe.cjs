// Serve only the static export under a Pages-style prefix, without opening
// a port. This also catches root-relative imports and network dependencies.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

async function test(browser) {
    const page = await browser.newPage();
    const root = 'http://localhost/xrt/crystal/';
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type()==='error') errors.push(m.text()); });
    await page.route('**/*', route => {
        const url = route.request().url();
        if (!url.startsWith(root)) {
            errors.push(url);
            return route.abort();
        }
        const asset=url.slice(root.length).split('?')[0]||'index.html';
        return route.fulfill({path:path.join(process.argv[2],asset)});
    });
    await page.goto(root);
    if (!await page.evaluate(async()=>!!(await navigator.gpu?.requestAdapter())))
        return console.log('no WebGPU');
    await page.waitForFunction(()=>document.querySelector('#grid').textContent ||
        !document.querySelector('#notice').hidden);
    assert.equal(await page.locator('#notice').innerText(),'');
    assert.equal(await page.locator('#sigmaT').count(),0);
    assert.equal(await page.locator('#sourceDistance').count(),0);
    assert.ok(!await page.locator('#showRays').isVisible());
    assert.equal(await page.locator('#palette').inputValue(),'turbo');
    for(const [id,value] of Object.entries({sizeX:'500',sizeY:'1000',thickness:'100',
            projection:'perspective',crystal:'Si',hkl:'111'}))
        assert.equal(await page.locator('#'+id).inputValue(),value);
    assert.equal(await page.locator('#faceLabel').innerText(),'Rear face');
    assert.ok((await page.locator('#curve').getAttribute('d')).length>1000);
    const component=page.locator('#component');
    const original=await page.locator('#curve').getAttribute('d');
    await component.selectOption('h-phase');
    assert.equal(await page.locator('#fieldTitle').innerText(),'TT phase');
    assert.equal(await page.locator('#palette').inputValue(),'twilight');
    assert.ok(await page.locator('#log').isDisabled());
    assert.equal(await page.locator('#area').getAttribute('d'),'');
    const phase=await page.locator('#curve').getAttribute('d');
    assert.ok(phase.length>100 && phase!==original && !phase.includes('NaN'));
    await component.selectOption('h-amplitude');
    assert.equal(await page.locator('#palette').inputValue(),'turbo');
    assert.ok(await page.locator('#log').isChecked());
    assert.notEqual(await page.locator('#curve').getAttribute('d'),original);
    await component.selectOption('h');
    assert.equal(await page.locator('#curve').getAttribute('d'),original);
    const plot=await page.locator('#map').boundingBox();
    const profile=await page.locator('#profile').boundingBox();
    assert.equal(profile.width,plot.width);
    assert.equal(profile.x,plot.x);
    // The extra beam control can place the curve below a short viewport.
    await page.locator('#profile').hover({position:{x:profile.width*.5,y:35}});
    assert.match(await page.locator('#faceLabel').innerText(),/ΔY/);
    await page.mouse.move(5,5);
    assert.equal(await page.locator('#faceLabel').innerText(),'Rear face');
    const azimuth=page.getByRole('spinbutton',{name:'Beam skew (°)'});
    const surface=page.getByRole('spinbutton',{name:'Surface azimuth (°)'});
    assert.equal(await surface.inputValue(),'0');
    await surface.fill('45');
    await page.waitForFunction(()=>document.querySelector('#cutLabel').textContent.includes('45°'));
    await page.locator('#profile').hover();
    assert.match(await page.locator('#faceLabel').innerText(),/ΔX .*ΔY/);
    await page.mouse.move(5,5);
    assert.equal(await azimuth.inputValue(),'0');
    assert.ok(+await azimuth.getAttribute('max')<90);
    await azimuth.fill('40');
    assert.equal(await surface.inputValue(),'45');
    await page.waitForFunction(()=>document.querySelector('#sectionLabel').textContent.includes('Δs'));
    await page.locator('#sizeX').fill('60');
    await page.waitForFunction(()=>!document.querySelector('#clipped').hidden);
    await page.locator('#fit').click();
    await page.waitForFunction(()=>document.querySelector('#clipped').hidden);
    await page.locator('#reset').click();
    await page.waitForFunction(()=>document.querySelector('#sectionLabel').textContent.includes('ΔY'));
    assert.equal(await azimuth.inputValue(),'0');
    assert.equal(await surface.inputValue(),'0');
    for(const [id,max] of [['energy',50000],['thickness',5000],['rock',1000]])
        assert.equal(Number(await page.locator('#'+id).getAttribute('max')),max);
    await page.locator('#sizeX').fill('400');
    await page.locator('#sizeY').fill('600');
    await page.waitForFunction(()=>document.querySelector('#entry').max==='300');
    await page.locator('#entryX').fill('120');
    await page.locator('#entry').fill('42');
    await page.locator('#sizeX').fill('80');
    await page.waitForFunction(()=>document.querySelector('#entryX').value==='40');
    await page.locator('#sizeY').fill('20');
    await page.waitForFunction(()=>!document.querySelector('#clipped').hidden);
    await page.locator('#fit').click();
    await page.waitForFunction(()=>document.querySelector('#clipped').hidden);
    assert.equal(await page.locator('#entryX').inputValue(),'40');
    await page.locator('#reset').click();
    await page.locator('#projection').selectOption('orthographic');
    await page.locator('#crystal').selectOption('Ge');
    assert.equal(await page.locator('#hkl').getAttribute('list'),null);
    await page.locator('#hkl').fill('220');
    await page.locator('#hkl').press('Enter');
    await page.waitForFunction(()=>document.querySelector('#planesLabel').textContent==='Ge (220) planes');
    assert.match(await page.locator('#modulus').innerText(),/GPa/);
    await page.locator('#hkl').fill('1 −1 1');
    await page.waitForFunction(()=>document.querySelector('#planesLabel').textContent.includes('1 −1 1'));
    await page.locator('#crystal').selectOption('NaCl');
    await page.waitForFunction(()=>document.querySelector('#elastic').textContent.includes('Flat only'));
    assert.ok(await page.locator('#km').isDisabled());
    assert.equal(await page.locator('#ks').inputValue(),'0');
    assert.equal(await page.locator('#modulus').innerText(),'Unavailable');
    await page.locator('#crystal').selectOption('Si');
    await page.waitForFunction(()=>!document.querySelector('#km').disabled);
    assert.equal(await page.locator('#ks').inputValue(),'-0.5');
    for(const [hkl,msg] of [['000','Miller'],['999','energy above'],['200','Extinct']]) {
        await page.locator('#hkl').fill(hkl);
        await page.waitForFunction(text=>document.querySelector('#notice').textContent.includes(text),msg);
    }
    await page.locator('#reset').click();
    await page.waitForFunction(()=>document.querySelector('#notice').hidden &&
        document.querySelector('#planesLabel').textContent==='Si (111) planes');
    assert.equal(await page.locator('#projection').inputValue(),'perspective');
    const axis = (name,coordinate)=>page.locator('#axis'+name+' line').getAttribute(coordinate).then(Number);
    await page.waitForFunction(()=>document.querySelector('#axisZ line').hasAttribute('y2'));
    assert.ok(await axis('Z','y2')<0 && await axis('Y','x2')<0);
    const x0=await axis('X','x2');
    const box=await page.locator('#volume').boundingBox();
    const x=box.x+box.width/2, y=box.y+box.height/2;
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(x+45,y);
    await page.mouse.up();
    await page.waitForFunction(start=>Number(document.querySelector('#axisX line').getAttribute('x2'))<start-5, x0);
    const height=await page.locator('#volume').evaluate(el=>el.clientHeight);
    assert.ok(Math.abs(await axis('X','x2')-39*Math.sin(.59-45*240*Math.PI/180/height))<.01);
    await page.locator('#home').click();
    await page.locator('#palette').selectOption('inferno');
    await page.locator('#bragg').click();
    await page.waitForFunction(()=>Number(document.querySelector('#axisY line').getAttribute('x2'))>0);
    assert.equal(await page.locator('#faceLabel').innerText(),'Entrance face');
    assert.equal(await page.locator('#thickness').inputValue(),'100');
    assert.equal(await page.locator('#notice').innerText(),'');
    await page.locator('#component').selectOption('0');
    await page.waitForFunction(()=>document.querySelector('#faceLabel').textContent==='Rear face');
    await page.locator('#thickness').fill('2000');
    await page.waitForFunction(()=>document.querySelector('#zaxis').lastChild.textContent==='2000');
    assert.match(await page.locator('#notice').innerText(),/Limited Fourier resolution/);
    await page.locator('#thickness').fill('14');
    await page.waitForFunction(()=>document.querySelector('#notice').hidden);
    await page.locator('#sigma').fill('3');
    await page.locator('#alpha').fill('-3');
    await page.locator('#normals').check();
    await page.waitForFunction(()=>document.querySelector('#grid').textContent.includes('Gaussian'));
    await page.locator('#reset').click();
    await page.waitForFunction(()=>document.querySelector('#grid').textContent.includes('Point'));
    assert.equal(await page.locator('#laue').getAttribute('aria-pressed'),'true');
    assert.equal(await page.locator('#palette').inputValue(),'turbo');
    const results = await page.evaluate(async()=>{
        const {fieldSolver} = await import('./volumeGPU.js');
        const {prepare,N,STEPS} = await import('./model.js');
        const {scene} = await import('./scene.js');
        const {section} = await import('./renderer.js');
        const {profileData} = await import('./profile.js');
        const {exitDirections,rayOffset,directionColors} = await import('./outgoing.js');
        const {createScreen}=await import('./screen.js');
        const catalog = await (await fetch('./data/catalog.json')).json();
        const device = await (await navigator.gpu.requestAdapter()).requestDevice();
        const solver = await fieldSolver(device);
        const propagate=await createScreen(device,solver.roots);
        // An inclined Gaussian checks the phase sign and the off-diagonal
        // term in the tilted detector metric against free-space diffraction.
        {
            const nx=512,ny=128,dx=.6,dr=.75,k=126693;
            const ex=Math.cos(.4),ey=Math.sin(.4);
            const m={grid3d:{nx,ny,dx,dr},ex,ey,k};
            const frame={sag:[0,1,0],mer:[.8,0,.6]};
            const field=new Float32Array(nx*ny*2);
            for(let j=0;j<ny;j++)for(let i=0;i<nx;i++) {
                const x=dx*(i-nx/2),y=dr*(j-ny/2);
                const s=x*ey+y*ex,u=.8*(x*ex-y*ey);
                const f=Math.exp(-.25*((s/4)**2+(u/7)**2));
                const phi=k*1e-6*(2*s-3*u);
                const q=2*(j*nx+i);
                field[q]=f*Math.cos(phi);field[q+1]=f*Math.sin(phi);
            }
            for(const L of [0,.5,5,25]) {
                const r=await propagate(m,frame,field,L);
                const width=s=>Math.hypot(s,L*1e6/(2*k*s));
                if(Math.abs(r.s-2*L)>.002 || Math.abs(r.m+3*L)>.002 ||
                        Math.abs(r.sigmaS-width(4))>.002 || Math.abs(r.sigmaM-width(7))>.002 ||
                        Math.abs(r.flux/(2*Math.PI*4*7)-1)>1e-5)
                    throw Error('Incorrect Gaussian propagation at '+L+' m');
            }
        }
        const copy = device.createBuffer({size:solver.image.size,
            usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
        const rows=[];
        const view={az:.59,el:.36,zoom:1,bend:true,perspective:true};
        const initial={laue:true,sigma:0,forward:false,energy:10000,thickness:100,
            entry:30,entryX:12,km:.33,ks:-.5,rock:0,rotation:0,sizeX:60,sizeY:100};
        const thick={...initial,energy:50000,thickness:5000,alpha:44,km:.1,ks:0,entry:0,entryX:0};
        // A collimated input gives a sagittal angular slope
        // 2 sin(thetaB) sin(alpha)/Rs, measured here from the complex field.
        for(const [ks,alpha] of [[-2,35.3],[2,35.3],[-1,35.3],[0,35.3],[-2,0]]) {
            const m=await prepare(catalog,{...initial,energy:25000,entry:0,entryX:0,
                thickness:500,km:0,ks,alpha,sigma:3,sigmaT:10,sizeX:140,sizeY:1100});
            await solver.solve(m);
            const {nx,ny,dr,nz}=m.grid3d;
            const exit=await solver.readPlane(nz);
            const b=exitDirections(m,exit);
            if(!b.rays.length || b.depth!==500)throw Error('Missing Laue exit rays');
            let xx=0,xy=0;
            for(let p=0;p<b.power.length;p++) {
                const x=(Math.floor(p/nx)-ny/2)*dr, w=b.power[p], angle=b.values[2*p];
                if(!(w>.01*b.peak) || !Number.isFinite(angle))continue;
                xx+=x*x*w;
                xy+=x*angle*w;
            }
            const expected=2*Math.sin(m.thetaB)*Math.sin(alpha*Math.PI/180)*ks;
            if(!(xx>0 && Math.abs(xy/xx-expected)<1e-4))
                throw Error('Unexpected Si111 sagittal slope '+xy/xx+' vs '+expected);
            if(ks===-2 && alpha) {
                const {pixels}=directionColors(b,'sagittal');
                let left=false,right=false;
                for(const ray of b.rays) {
                    const x=ray.origin[1];
                    if(Math.abs(x)<10)continue;
                    const j=4*ray.p;
                    if(x<0 && pixels[j]>pixels[j+2])left=true;
                    if(x>0 && pixels[j+2]>pixels[j])right=true;
                    for(const gain of [1,16000]) {
                        const delta=rayOffset(b.chief,ray.slope,-1/expected,gain);
                        if(Math.abs(x+delta[1])>.08)throw Error('Angular gain moved the sagittal focus');
                    }
                }
                if(!left || !right)throw Error('Missing opposite exit directions');
                // Independent, unscaled NumPy FFT reference on the full face.
                const start=await propagate(m,b,exit,0);
                const waist=await propagate(m,b,exit,5.23);
                const crossing=await propagate(m,b,exit,5.47);
                if(Math.abs(start.sigmaS-10)>.01 || Math.abs(waist.sigmaS-2.1103)>.01 ||
                        Math.abs(waist.sigmaM-8.2163)>.01 || Math.abs(crossing.sigmaS-2.159)>.01 ||
                        Math.abs(waist.flux/start.flux-1)>1e-5)throw Error('Incorrect Si111 spot');
            }
        }
        for (const change of [{forward:true},{sigma:3},{km:.2}]) {
            const m=await prepare(catalog,{...thick,...change});
            if (m.fan || (change.km && !m.undersampled))
                throw Error('Unsupported point response must keep the FFT and resolution check');
        }
        const dot=async cfg=>scene(document.querySelector('#volume'),await prepare(catalog,cfg),view).dot;
        const point=await dot({...initial,alpha:8});
        view.perspective=false;
        const ortho=await dot({...initial,alpha:8});
        if(Math.hypot(point[0]-ortho[0],point[1]-ortho[1])<.1)
            throw Error('Camera projection did not change');
        view.perspective=true;
        for (const alpha of [-40,0,30]) {
            const changed=await dot({...initial,alpha});
            if(Math.hypot(point[0]-changed[0],point[1]-changed[1])>1e-7)
                throw Error('Asymmetry moved the entry point');
        }
        const shifted=await dot({...initial,alpha:8,entryX:0});
        if(Math.hypot(point[0]-shifted[0],point[1]-shifted[1])<1)
            throw Error('Entry X did not translate the section');
        // The perspective divisor used to leak into u for lattice vertices
        // and arrow tips. Only the TT section may sample the field buffer.
        const bragg=await prepare(catalog,{...initial,laue:false,energy:10447,
            thickness:103,entry:-166,entryX:0,alpha:0,rock:25,sizeX:500,sizeY:1000});
        const canvas=document.querySelector('#volume');
        for(const perspective of [false,true]) {
            // Recover the magnification from the off-centre entry marker.
            // Undo perspective depth and ordinary horizontal foreshortening.
            function magnification(az,el,zoom=1) {
                const {dot:[x,,w]}=scene(canvas,bragg,{...view,az,el,zoom,perspective});
                return (x-canvas.clientWidth/2)*w/(bragg.meridian*Math.cos(az));
            }
            const base=magnification(view.az,view.el);
            for(const [az,el] of [[0,0],[.9,.72],[-1.1,-Math.PI/2],[2.23,Math.PI/2]]) {
                if(!(Math.abs(magnification(az,el,1.4)/base-1.4)<1e-9))
                    throw Error('Orbit changed crystal magnification');
            }
            const textured=planes=>{
                const {data}=scene(canvas,bragg,{...view,az:-.35,planes,normals:true,perspective});
                const uv=[];
                for(let i=0;i<data.length;i+=9) {
                    const w=data[i+2],u=data[i+3],v=data[i+4];
                    if(!(w>0) || (!perspective && w!==1))throw Error('Invalid camera depth');
                    if(u===-1 && v===-1)continue;
                    if(!(u>=0 && u<=1 && v>=0 && v<=1))throw Error('Invalid field UV');
                    uv.push(w,u,v);
                }
                return uv;
            };
            const field=textured(false),withPlanes=textured(true);
            if(!field.length || field.length!==withPlanes.length ||
                !field.every((v,i)=>v===withPlanes[i]))throw Error('Lattice acquired field UVs');
        }
        const map=section(true);
        for(let i=0;i<map.length;i+=9) {
            if(map[i+2]!==1 || map[i]!==2*map[i+3]-1 || map[i+1]!==1-2*map[i+4])
                throw Error('2D field UVs misaligned');
        }
        for (const [laue,sigma,forward,rotation,km,ks,alpha,thickness,entry=0,pi=false,
            entryX=0,energy=10000,rock=laue?0:25,crystal='Si',hkl='111',azimuth=0,surfaceAzimuth=0] of [
            [true,0,false,0,.1,-.1,2,500,0,false,0,25000,0,'Si','111',0,45],
            [true,3,false,23,.4,-.6,17,120,8,true,11,12000,4,'Si','111',18,-37],
            [true,1,true,0,0,.3,2,110,10,false,-14,25000,0,'Si','111',0,90],
            [false,2,false,30,1,-.6,2,15,8,true,-10,10000,22,'Si','111',-40,71],
            [false,1,true,0,1,-.45,0,18,0,false,0,10000,20,'Si','111',10,-45],
            [true,0,false,0,0,0,2,500,0,false,0,25000,0,'Si','111',1],
            [true,0,false,0,.1,0,2,500,0,false,0,25000,0,'Si','111',-25],
            [true,3,false,31,.3,-.6,20,125,13,true,-28,12500,6,'Si','111',40],
            [true,2,true,15,-.15,.7,8,85,0,false,0,10000,15,'Ge','220',-30],
            [false,2,false,30,1,-.6,2,15,8,true,-10,10000,22,'Si','111',-120],
            [false,1,true,0,1,-.45,0,18,0,false,0,10000,20,'Si','111',90],
            [true,0,false,0,.1,0,44,5000,0,false,0,50000,0,'Si','111',8],
            [true,0,false,0,.333,-.125,8,100],
            [true,3,false,32,1,-.45,5,100],
            [false,3,false,20,1,-.5,2,16],
            [false,3,true,20,1,-.5,2,16],
            [false,0,false,0,0,0,0,14],
            [false,0,false,0,.33,-.5,0,100],
            [false,0,false,0,.33,-.5,0,103,-166,false,0,10447,25],
            [true,2,true,29,1.5,-1,-23,120],
            [true,4,false,70,-.5,2,35,80,-12,true],
            [false,1,false,132,-1,0,-3,20,6,true],
            [true,0,false,0,20,-20,8,100],
            [true,1,false,30,-20,20,-5,100],
            [false,1,false,5,20,-20,0,14],
            [false,0,false,73,-20,20,2,14],
            [true,3,false,52,1,-12,-30,90,4,false,500],
            [false,2,false,10,.2,8,1,12,10,false,800],
            [true,0,false,0,.33,-.5,8,2000,0,false,0,50000,1000],
            [true,0,false,0,.33,-.5,8,2000],
            [true,0,false,0,.1,0,44,5000,0,false,0,50000,0],
            [true,0,false,0,.1,0,44,5000,0,true,0,50000,471.1],
            [true,0,false,0,-.1,0,44,5000,0,false,0,50000,0],
            [true,3,true,0,0,0,0,2000,0,false,0,50000,-1000],
            [false,0,false,0,.33,-.5,0,30,0,false,0,50000,1000],
            [true,2,false,28,.12,-.2,3,60,4,false,0,12000,7,'Ge','220'],
            [false,2,false,44,.2,-.3,1,18,0,false,0,12000,20,'Diamond','1 -1 1'],
            [true,2,false,14,1,-.5,3,80,0,true,0,14000,3,'GaAs','311'],
            [true,3,false,31,.2,-.25,6,65,0,false,0,12000,1,'AlphaQuartz','101'],
            [false,3,true,0,0,0,2,14,0,false,0,10000,5,'NaCl','200']
        ]) {
            const cfg = {laue,sigma,forward,energy,thickness,rock,crystal,hkl,
                pi,km,ks,entry,entryX,rotation,alpha,azimuth,surfaceAzimuth};
            const model=await prepare(catalog,cfg);
            if(thickness===5000 && !model.fan)
                throw Error('Unexpected point-response solver at '+thickness+' µm');
            const {exit,envelope}=await solver.solve(model);
            const cmd=device.createCommandEncoder();
            cmd.copyBufferToBuffer(solver.image,0,copy,0,copy.size);
            device.queue.submit([cmd.finish()]);
            await copy.mapAsync(GPUMapMode.READ);
            const raw=new Float32Array(copy.getMappedRange());
            const samples=[];
            for(let i=0;i<=STEPS;i+=STEPS/16)
                samples.push(Array.from(raw.subarray(2*i*N,2*(i+1)*N)));
            const surface=samples[laue||forward ? 16 : 0];
            if(!envelope.every((v,i)=>v===surface[i]))
                throw Error('Complex exit profile does not match the selected surface');
            const face=Float32Array.from({length:N},(_,i)=>surface[2*i]**2+surface[2*i+1]**2);
            const profile=profileData(model,exit);
            if(model.fan) {
                for (const i of [0,1,16,90,510,1023]) {
                    const span=(model.vh-model.v0)*thickness/2;
                    const offset=span*(i/1023)**2;
                    if (Math.abs(profile.at(model.v0*thickness+offset)-exit[i])>1e-6*profile.peak ||
                        Math.abs(profile.at(model.vh*thickness-offset)-exit[N-1-i])>1e-6*profile.peak)
                        throw Error('Incorrect fan coordinate in the exit curve');
                }
            }
            if(!exit.every((v,i)=>v===face[i]) || !(profile.peak>0) || profile.path.includes('NaN'))
                throw Error('Exit profile does not match the selected surface');
            const mid=laue ? (model.v0+model.vh)*thickness/2 : model.center;
            if(Math.abs(profile.at(mid)-face[N/2])>1e-8*profile.peak)
                throw Error('Exit profile shifted horizontally');
            if(laue && !sigma && (profile.at(model.left)!==0 || profile.at(model.right)!==0))
                throw Error('Displayed point-source signal outside the fan');
            rows.push([{...cfg,indices:model.cut.hkl},model,samples]);
            copy.unmap();
        }
        device.destroy();
        return rows;
    });
    await page.goto(root+'?preset=sagittal');
    await page.locator('#profile').waitFor();
    assert.equal(await page.locator('#sigmaT').count(),0);
    await page.goto(root+'?beam=3d&preset=sagittal');
    await page.waitForFunction(()=>document.getElementById('rayCount').textContent.includes(' rays'));
    assert.equal(await page.locator('#sigmaT').inputValue(),'10');
    assert.ok(await page.locator('#showRays').isChecked());
    await page.waitForFunction(()=>document.getElementById('sigmaS').textContent.includes('µm'));
    assert.ok(await page.locator('#spot').isVisible());
    assert.ok(Math.abs(parseFloat(await page.locator('#sigmaS').innerText())-2.11)<.02);
    const distance=page.locator('#sourceDistance');
    assert.equal(await distance.inputValue(),'0');
    await distance.fill('10');
    await page.waitForFunction(()=>parseFloat(document.getElementById('sigmaS').textContent)>5);
    await distance.fill('0');
    await page.waitForFunction(()=>Math.abs(parseFloat(document.getElementById('sigmaS').textContent)-2.11)<.02);
    const peak=await page.locator('#spotPeak').innerText();
    await page.locator('#rayGain').fill('500');
    await page.locator('#fullSpot').check();
    await page.locator('#spotLog').check();
    assert.equal(await page.locator('#spotPeak').innerText(),peak);
    await page.locator('#rayDistance').fill('9');
    await page.locator('#rayDistance').fill('2');
    await page.locator('#rayDistance').fill('0');
    await page.waitForFunction(()=>document.getElementById('screenPosition').textContent.startsWith('0.00'));
    assert.ok(Math.abs(parseFloat(await page.locator('#sigmaS').innerText())-10)<.02);
    await page.locator('#showScreen').uncheck();
    assert.ok(await page.locator('#plane').isVisible());
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify(results));
}

(async()=>{
    const browser=await chromium.launch({channel:'chrome',headless:true});
    try { await test(browser); }
    finally { await browser.close(); }
})().catch(e=>{ console.error(e); process.exitCode=1; });
