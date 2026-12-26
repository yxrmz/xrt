import {prepare,sectionCorners,N,STEPS} from './model.js';
import {fieldSolver} from './volumeGPU.js';
import {renderer,section} from './renderer.js';
import {homeView,scene} from './scene.js';
import {orientation} from './orientation.js';
import {beamSlices} from './profile.js';
import {exitFrame,exitDirections,directionColors} from './outgoing.js';
import {observationScreen} from './screenPlot.js';

export const defaultPalette='turbo';

// The coherent volume is an opt-in preview in both hosts. Without this
// link the ordinary TT section has no control that can enable it.
export const beam3d=new URLSearchParams(globalThis.location?.search).get('beam')==='3d';

export function transverseWidth(group,notify) {
    const c=slider(group,'sigmaT','Transverse σ (µm)',0,50,.05,5,notify);
    c.number.title=c.range.title='RMS intensity width across the diffraction plane. Set both widths above zero for a 3D coherent beam. Zero selects a 2D section.';
    return c;
}

export function sourceDistance(group,notify) {
    const c=slider(group,'sourceDistance','Source (m)',0,100,.01,0,notify);
    c.number.title=c.range.title='Distance to a coherent point source along the incident beam. Zero gives a flat wavefront.';
    return c;
}

export function slider(group,key,name,min,max,step,initial,notify,{logarithmic,samples,signedScale,digits}={}) {
    const wrap=document.createElement('div');
    wrap.className='control';
    wrap.innerHTML='<div class="row"><label for="'+key+'">'+name+'</label>'+
        '<input type="number" aria-label="'+name+'" id="'+key+'"></div>'+
        '<input type="range" aria-label="'+name+' slider">';
    group.appendChild(wrap);
    const [number,range]=wrap.querySelectorAll('input');
    Object.assign(number,{min,max,step});
    Object.assign(range,signedScale ? {min:-1000,max:1000,step:1} :
        logarithmic ? {min:0,max:1000,step:1} :
        samples ? {min:0,max:samples.length-1,step:1} : {min,max,step});
    let value;
    function update(val,typing=false) {
        if(signedScale) {
            // Signed inverse radii span both sides of zero. Give gentle
            // bends room near the centre without cutting off tight bends.
            const span=Number(number.max);
            value=Math.max(-span,Math.min(span,val));
            range.value=1000*Math.asinh(value/signedScale)/Math.asinh(span/signedScale);
            range.setAttribute('aria-valuetext',value+' m⁻¹');
        } else if(logarithmic) {
            value=Math.min(max,Math.max(min,Math.round(val)));
            range.value=1000*Math.log(value/min)/Math.log(max/min);
            range.setAttribute('aria-valuetext',value+(key==='rayGain'?' times':' µm'));
        } else if(samples) {
            // The keyboard moves one exact scan sample at a time. Only the
            // number displayed in the editor is rounded for readability.
            range.value=Math.round((val-min)*(samples.length-1)/(max-min));
            value=samples[range.valueAsNumber];
            range.setAttribute('aria-valuetext',+value.toPrecision(10));
        } else {
            range.value=val;
            value=range.valueAsNumber;
        }
        if(!typing)number.value=samples ? +value.toPrecision(9) : value;
    }
    update(initial);
    range.oninput=()=>{
        const pos=range.valueAsNumber;
        if(signedScale) {
            const extent=Math.asinh(Number(number.max)/signedScale);
            update(+(signedScale*Math.sinh(extent*pos/1000)).toPrecision(3));
        } else if(digits!=null)update(+pos.toFixed(digits));
        else update(logarithmic ? min*(max/min)**(pos/1000) :
            samples ? samples[pos] : step==='any' ? +pos.toPrecision(8) : pos);
        notify(false);
    };
    range.onchange=()=>notify(true);
    number.oninput=()=>{
        if(number.validity.valid && number.value!=='') {
            update(number.valueAsNumber,true);
            notify(false);
        }
    };
    number.onchange=()=>{update(number.value==='' ? value : number.valueAsNumber);notify(true);};
    return {number,range,initial,update,get value(){return value;}};
}

export function surfaceAzimuth(group,notify) {
    const c=slider(group,'surfaceAzimuth','Surface azimuth (°)',-180,180,'any',0,notify,{digits:2});
    c.range.title=c.number.title='Rotate the crystal planes and beam around +Z. With zero skew, 0° follows Y and 90° follows X. The bending axes stay fixed.';
    return c;
}

export function beamSkew(group,notify) {
    const c=slider(group,'azimuth','Beam skew (°)',-180,180,'any',0,notify,{digits:2});
    c.range.title=c.number.title='Rotate only the beam around the lattice normal H at fixed angle to the planes. Zero gives coplanar diffraction.';
    c.setLimits=(laue,alpha,theta)=>{
        // In Laue both characteristics must enter the plate. Keep a
        // selected angle visible if a probe change crosses the limit.
        const cosLimit=Math.abs(Math.tan(theta)*Math.tan(alpha*Math.PI/180));
        const limit=Math.acos(Math.min(1,cosLimit))*180/Math.PI;
        const span=laue ? Math.max(.01,Math.abs(c.value),Math.floor(100*limit-1)/100) : 180;
        for(const el of [c.range,c.number]) {
            el.min=-span;
            el.max=span;
        }
    };
    return c;
}

// Both hosts keep the same camera, TT solver, canvases and exit profile.
// The calculator mounts this workspace in a shadow root inside its scan form.
export async function createViewer(root,catalog,palettes,{current,onResult,onError}) {
    const $=id=>root.getElementById(id);
    const view={...homeView};
    const volume=$('volume');
    const units=['planes','normals','dots','amplify','trueScale','log','showRays','showScreen'];
    let model,result,failed=false,paused=false;
    let quantity='intensity',powerPalette=defaultPalette,phasePalette='twilight',powerLog=true;
    function error(message,fatal=false) {
        failed ||= fatal;
        root.querySelector('.workspace').classList.toggle('stale',Boolean(message));
        $('notice').hidden=!message;
        $('notice').textContent=message;
        if(message)onError(message,fatal);
    }

    function ticks(id,lo,hi,vertical=false) {
        const axis=$(id);
        axis.replaceChildren();
        for(let i=0;i<=4;i++){
            const el=document.createElement('span');
            el.style[vertical?'top':'left']=25*i+'%';
            const x=lo+(hi-lo)*i/4;
            el.textContent=Number(x.toFixed(Math.abs(hi-lo)<40?1:0));
            axis.appendChild(el);
        }
    }

    function guide(axes) {
        // Keep labels distinct when viewing nearly along an axis or between two.
        const placed=[];
        for (const [name,[u,v]] of Object.entries(axes)) {
            const group=$('axis'+name);
            const length=Math.hypot(u,v);
            const angle=Math.atan2(v,u);
            let x,y;
            for(const shift of [0,.32,-.32,.65,-.65,1,-1,1.6,-1.6,Math.PI]) {
                const r=Math.max(15,39*length);
                x=r*Math.cos(angle+shift);
                y=r*Math.sin(angle+shift);
                if(placed.every(([a,b])=>Math.hypot(a-x,b-y)>=19)) break;
            }
            placed.push([x,y]);
            const line=group.querySelector('line');
            line.setAttribute('x2',39*u);
            line.setAttribute('y2',39*v);
            for(const node of group.querySelectorAll('circle,text')) {
                node.setAttribute('transform','translate('+x+' '+y+')');
            }
        }
    }

    let paint=false;
    function redraw() {
        if(paint||failed||paused||!model)return;
        paint=true;
        requestAnimationFrame(()=>{
            paint=false;
            if(paused || !volume.clientWidth)return;
            try {
                for(const id of units)view[id]=$(id).checked;
                view.bend=view.amplify;
                view.perspective=$('projection').value==='perspective';
                view.gain=gain.value;
                view.distance=distance.value;
                view.bundle=view.showRays?model.bundle:null;
                view.exitMap=view.bundle?.colors?.pixels;
                view.screen=view.showScreen && model.grid3d ? observe(model,view.distance):null;
                if(view.screen)view.distance=view.screen.metres;
                $('dots').disabled=!view.planes;
                $('planesLabel').hidden=!view.planes;
                const palette=palettes[$('palette').value];
                const {data,amp,zScale,axes,clipped}=scene(volume,model,view);
                draw3d(data,palette,quantity,view.exitMap,view.screen?.pixels);
                $('clipped').hidden=!clipped;
                $('clipped').textContent=model.sizeY>=100000 || model.sizeX>=100000 ?
                    'Section clipped · At size limit' : 'Section clipped · Try Fit field';
                guide(axes);
                if(!view.showScreen || !model.grid3d)drawMap(section(view.log),palette,quantity);
                $('exitLegend').hidden=!(view.exitMap && model.sliceZ===view.bundle.depth);
                if(model.grid3d) {
                    const mapped=Boolean(view.exitMap && model.sliceZ===view.bundle.depth);
                    model.inspectDirections=mapped;
                    $('exitKind').textContent=mapped?' · '+$('rayColor').selectedOptions[0].text:'';
                    $('plane').classList.toggle('direction',mapped);
                    $('plane').setAttribute('aria-label',mapped?'Exit directions in microradians':
                        'TT '+quantity+' across the selected depth');
                    if(!view.showScreen)drawPlane(section(view.log,true,mapped),palette,quantity);
                }
                $('scale').textContent='Bend ×'+Math.round(amp)+' · Depth ×'+Number(zScale.toPrecision(3));
                $('bar').style.background='linear-gradient(to right,'+
                    Array.from({length:33},(_,j)=>{
                        const k=4*Math.round(j*255/32);
                        return 'rgb('+palette.slice(k,k+3).join(',')+')';
                    }).join(',')+')';
                const ticks=quantity==='phase'?['−π','−π/2','0','π/2','π']:
                    view.log?['10⁻⁴','10⁻³','10⁻²','10⁻¹','1']:
                    quantity==='amplitude'?['0','0.25','0.5','0.75','1']:['0','0.063','0.25','0.56','1'];
                $('ticks').replaceChildren(...ticks
                    .map(value=>Object.assign(document.createElement('span'),{textContent:value})));
                orientation(model,catalog.crystals[model.crystal],$);
            } catch(e) {error(e.message);}
        });
    }

    // A quantity change is a display operation. Only switching beams
    // requires another solve, since we keep one complex volume at a time.
    function display() {
        const next=$('component').value.split('-')[1] || 'intensity';
        const phase=next==='phase', amplitude=next==='amplitude';
        if(phase && quantity!=='phase') {
            powerPalette=$('palette').value;
            powerLog=$('log').checked;
            $('palette').value=phasePalette;
            $('log').checked=false;
        } else if(!phase && quantity==='phase') {
            phasePalette=$('palette').value;
            $('palette').value=powerPalette;
            $('log').checked=powerLog;
        }
        quantity=next;
        $('log').disabled=phase;
        $('fieldTitle').textContent=$('screenDisplay').hidden?'TT '+quantity:'Observation screen';
        $('map').setAttribute('aria-label','TT '+quantity+' in the diffraction plane');
        $('plane').setAttribute('aria-label','TT '+quantity+' across the selected depth');
        const max=amplitude?Math.sqrt(result.peak):result.peak;
        const unit=model.sigma?' × incident':amplitude?' µm⁻¹':' µm⁻²';
        $('peak').textContent=phase?'TT phase (rad)':'TT peak '+max.toPrecision(4)+unit;
        $('peak').title=phase?'Phase of the TT envelope. Hidden below 10⁻⁸ of peak intensity.':
            (model.sigma?'Unit peak incident beam. ':'Unit-area impulse. ')+'Colors are relative to the map maximum.';
        showSlices(model,result,quantity);
        redraw();
    }

    let dirty=false,busy=false;
    async function refresh() {
        if(failed||paused)return;
        dirty=true;
        if(busy)return;
        busy=true;
        while (dirty&&!failed&&!paused) {
            dirty=false;
            try {
                const start=performance.now();
                const m=await prepare(catalog,current());
                if(dirty||paused)continue;
                const solved=await solver.solve(m);
                if(failed||paused)break;
                model=m;
                result=solved;
                const ms=performance.now()-start;
                error('');
                onResult(m,ms);
                $('braggAngle').textContent=(m.thetaB*180/Math.PI).toFixed(4)+'°';
                const cell=catalog.crystals[m.crystal];
                const flat=!cell.compliance && cell.nu==null;
                const indices=m.cut.hkl;
                const code=indices.join(indices.every(n=>n>=0 && n<10)?'':' ').replaceAll('-','−');
                $('planesLabel').textContent=m.crystal+' ('+code+') planes';
                $('elastic').textContent=m.crystal+' · '+(flat?'Flat only':cell.compliance?'Anisotropic tensor':'Isotropic');
                $('shift').textContent=m.offset.toFixed(1)+' µrad';
                const grid=m.grid3d;
                $('grid').textContent=grid ?
                    (m.laue || grid.spectralR ? '3D · Fresnel' : '3D · TT only')+
                    ' · '+grid.nx+' × '+grid.ny+' × '+(grid.nz+1) :
                    (m.sigma?'Gaussian':m.fan?'Point source · 64 probes':'Point source')+
                    ' · '+N+' × '+(STEPS+1);
                $('sectionLabel').textContent=m.azimuth || m.surfaceAzimuth ?
                    'Along section Δs (µm)' : 'ΔY from entry (µm)';
                ticks('xaxis',m.along*m.left,m.along*m.right);
                ticks('zaxis',0,m.thickness,true);
                display();
                updateBundle();
                if(m.extinct && !m.forward) {
                    $('notice').hidden=false;
                    $('notice').textContent='Extinct reflection. The structure factor vanishes for this crystal and hkl.';
                } else if(m.undersampled) {
                    $('notice').hidden=false;
                    $('notice').textContent='Limited Fourier resolution. The field may be distorted. Try less thickness, weaker bending or different beam widths.';
                }
            } catch(e) {error(e.message);}
        }
        busy=false;
    }

    function home() {Object.assign(view,homeView);redraw();}
    const pointers=new Map();
    const separation=()=>{const [a,b]=pointers.values();return Math.hypot(a[0]-b[0],a[1]-b[1]);};
    function zoom(f) {view.zoom=Math.min(4,Math.max(.6,view.zoom*f));redraw();}
    volume.onpointerdown=e=>{
        volume.setPointerCapture(e.pointerId);
        pointers.set(e.pointerId,[e.clientX,e.clientY]);
    };
    volume.onlostpointercapture=e=>pointers.delete(e.pointerId);
    volume.onpointermove=e=>{
        const last=pointers.get(e.pointerId);
        if (!last)return;
        const gap=pointers.size===2?separation():0;
        pointers.set(e.pointerId,[e.clientX,e.clientY]);
        if(gap)zoom(separation()/gap);
        else {
            // Match Glow's 240 degrees per viewport height on both axes.
            const step=(240*Math.PI/180)/volume.clientHeight;
            const az=view.az-(e.clientX-last[0])*step;
            view.az=az-2*Math.PI*Math.floor((az+Math.PI)/(2*Math.PI));
            view.el=Math.max(-Math.PI/2,Math.min(Math.PI/2,view.el+(e.clientY-last[1])*step));
            redraw();
        }
    };
    volume.addEventListener('wheel',e=>{e.preventDefault();zoom(Math.exp(-e.deltaY*.001));},{passive:false});
    volume.ondblclick=home;

    if(!navigator.gpu)throw Error('WebGPU requires a supported browser on localhost or HTTPS.');
    const adapter=await navigator.gpu.requestAdapter();
    if(!adapter)throw Error('No WebGPU adapter found. Check hardware acceleration in your browser.');
    const device=await adapter.requestDevice();
    device.addEventListener('uncapturederror',e=>error(e.error.message,true));
    device.lost.then(info=>error('GPU device lost. Reload the page. '+info.message,true));
    const solver=await fieldSolver(device);
    for(const name of Object.keys(palettes))$('palette').add(new Option(name,name));
    $('palette').value=defaultPalette;
    const [draw3d,drawMap,drawPlane]=await renderer(device,solver,[volume,$('map'),$('plane')]);
    const showSlices=beamSlices($,solver,redraw);
    const observe=observationScreen($,device,solver.roots,palettes,redraw);
    const gain=slider($('rayControls'),'rayGain','Angular magnification (×)',1,100000,1,10000,redraw,{logarithmic:true});
    const distance=slider($('rayControls'),'rayDistance','Propagation distance (m)',0,25,.01,1,redraw);
    gain.number.title=gain.range.title='Compress the axial distance by this factor, keeping transverse displacements in scale.';
    distance.number.title=distance.range.title='Physical propagation distance along the nominal exit direction.';

    // Read just the complex exit face, once per field, only on request.
    // Slider drags, orbiting and recoloring reuse the computed slopes.
    async function updateBundle() {
        const m=model;
        const rays=Boolean(m?.grid3d && $('showRays').checked);
        const screen=Boolean(m?.grid3d && $('showScreen').checked);
        $('rayToggle').hidden=$('screenToggle').hidden=!m?.grid3d;
        $('rayPanel').hidden=!rays && !screen;
        $('rayHeading').hidden=!rays;
        $('screenDisplay').hidden=!screen;
        $('fieldTitle').textContent=screen?'Observation screen':'TT '+quantity;
        root.querySelector('.slice').classList.toggle('observing',screen);
        $('exitValue').textContent='';
        redraw();
        if(!rays && !screen)return;
        try {
            if(!m.exit) {
                $('rayCount').textContent='Reading exit…';
                $('rayLegend').hidden=true;
                $('rayNote').textContent='';
                if(m.readingExit)return;
                m.readingExit=true;
                const data=await solver.readPlane(m.laue || m.forward ? m.grid3d.nz:0,m);
                m.readingExit=false;
                if(!data || m!==model)return;
                m.exit=data;
                m.frame=exitFrame(m);
                return updateBundle();
            }
            if(rays)m.bundle ??= exitDirections(m,m.exit);
            const b=m.bundle,kind=$('rayColor').value;
            if(rays) {
                b.colors=kind==='field' || !b.values?null:directionColors(b,kind);
                $('rayCount').textContent=b.rays.length+' rays';
            }
            $('rayLegend').hidden=!rays || !b.colors;
            if(rays && b.colors) {
                const max=+b.colors.max.toPrecision(3);
                const vector=kind==='vector';
                $('rayLegend').classList.toggle('vector',vector);
                $('rayLow').textContent=vector?'S → · M ↑':'−'+max+' µrad';
                $('rayHigh').textContent=vector?'0 – '+max+' µrad':'+'+max+' µrad';
                $('rayLegend').title='Color saturates at the 99th percentile in the bright part of the exit field.';
                const key=$('exitLegend');
                key.classList.toggle('vector',vector);
                key.replaceChildren(...Array.from($('rayLegend').children,child=>{
                    const copy=child.cloneNode(true);
                    copy.removeAttribute('id');
                    return copy;
                }));
                key.title=$('rayLegend').title;
            }
            $('rayNote').classList.toggle('warn',rays && Boolean(b.warning));
            $('rayNote').textContent=rays && b.warning ? b.warning :
                screen?'Fresnel propagation · Magnification changes only the 3D view.':
                'Phase gradients · Magnification shortens the displayed path along the beam.';
            redraw();
        } catch(e) {
            m.readingExit=false;
            if(m===model)$('rayNote').textContent=e.message;
        }
    }
    $('component').onchange=()=>{
        if(model && !busy && model.forward===$('component').value.startsWith('0'))display();
        else refresh();
    };
    $('projection').onchange=redraw;
    for(const id of [...units,'palette'])$(id).onchange=redraw;
    $('showScreen').onchange=updateBundle;
    $('fullSpot').onchange=$('spotLog').onchange=redraw;
    $('showRays').onchange=$('rayColor').onchange=()=>{
        if($('showRays').checked && model?.grid3d)$('toExit').click();
        updateBundle();
    };
    $('home').onclick=home;
    $('dots').parentElement.title='Representative points on each plane. The face-on diagram shows one occupied atomic layer.';
    const observer=new ResizeObserver(redraw);
    observer.observe(volume);
    observer.observe($('map'));
    observer.observe($('spot'));
    return {refresh,redraw,home,units,
        get camera() {return [view.az,view.el,view.zoom];},
        restoreView(orbit) {
            if(orbit)[view.az,view.el,view.zoom]=orbit;
            if($('component').value.endsWith('-phase')) {
                phasePalette=$('palette').value;
                $('palette').value=defaultPalette;
                $('log').checked=true;
            }
            gain.update($('rayGain').valueAsNumber);
            distance.update($('rayDistance').valueAsNumber);
        },
        sagittalView() {
            Object.assign(view,{az:1.04,el:-.26,zoom:1});
            gain.update(16000);
            distance.update(5.23);
        },
        pause(value) {paused=value;},
        fit() {
            if(!model)return;
            const corners=model.grid3d ?
                [...sectionCorners(model,-model.rExtent),...sectionCorners(model,model.rExtent)] :
                sectionCorners(model);
            const span=i=>2.2*Math.max(...corners.map(p=>Math.abs(p[i])));
            const length=Math.ceil(span(0));
            return {sizeY:length,sizeX:Math.ceil(Math.max(.6*length,span(1)))};
        }
    };
}
