import {prepare,sectionCorners,N,STEPS} from './model.js';
import {fieldSolver} from './volumeGPU.js';
import {renderer,section} from './renderer.js';
import {homeView,scene} from './scene.js';
import {orientation} from './orientation.js';
import {exitProfile} from './profile.js';

export const defaultPalette='turbo';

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
            range.setAttribute('aria-valuetext',value+' µm');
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
    const units=['planes','normals','dots','amplify','trueScale','log'];
    let model,failed=false,paused=false;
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
                $('dots').disabled=!view.planes;
                const palette=palettes[$('palette').value];
                const {data,amp,zScale,axes,clipped}=scene(volume,model,view);
                draw3d(data,palette);
                $('clipped').hidden=!clipped;
                $('clipped').textContent=model.sizeY>=100000 || model.sizeX>=100000 ?
                    'Section clipped · At size limit' : 'Section clipped · Try Fit field';
                guide(axes);
                drawMap(section(view.log),palette);
                $('scale').textContent='Bend ×'+Math.round(amp)+' · Depth ×'+Number(zScale.toPrecision(3));
                $('bar').style.background='linear-gradient(to right,'+
                    Array.from({length:33},(_,j)=>{
                        const k=4*Math.round(j*255/32);
                        return 'rgb('+palette.slice(k,k+3).join(',')+')';
                    }).join(',')+')';
                $('ticks').replaceChildren(...(view.log?['10⁻⁴','10⁻³','10⁻²','10⁻¹','1']:['0','0.063','0.25','0.56','1'])
                    .map(value=>Object.assign(document.createElement('span'),{textContent:value})));
                orientation(model,catalog.crystals[model.crystal],$);
            } catch(e) {error(e.message);}
        });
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
                const {peak,exit}=await solver.solve(m);
                if(failed||paused)break;
                model=m;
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
                $('peak').textContent='Map peak '+peak.toPrecision(4)+(m.sigma?' × incident':' µm⁻²');
                $('peak').title=m.sigma?'Unit peak incident intensity. Colors are relative to the map maximum.':
                    'Unit-area impulse. Colors are relative to the map maximum.';
                $('grid').textContent=(m.sigma?'Gaussian':m.fan?'Point source · 64 probes':'Point source')+
                    ' · '+N+' × '+(STEPS+1);
                $('sectionLabel').textContent=m.azimuth || m.surfaceAzimuth ?
                    'Along section Δs (µm)' : 'ΔY from entry (µm)';
                ticks('xaxis',m.along*m.left,m.along*m.right);
                ticks('zaxis',0,m.thickness,true);
                exitProfile(m,exit,$);
                if(m.extinct && !m.forward) {
                    $('notice').hidden=false;
                    $('notice').textContent='Extinct reflection. The structure factor vanishes for this crystal and hkl.';
                } else if(m.undersampled) {
                    $('notice').hidden=false;
                    $('notice').textContent='Limited Fourier resolution. The field and exit curve may be distorted. Try less thickness, weaker bending or a different σ.';
                }
                redraw();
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
    const [draw3d,drawMap]=await renderer(device,solver,[volume,$('map')]);
    $('component').onchange=refresh;
    $('projection').onchange=redraw;
    for(const id of [...units,'palette'])$(id).onchange=redraw;
    $('home').onclick=home;
    $('dots').parentElement.title='Representative points on each plane. The face-on diagram shows one occupied atomic layer.';
    const observer=new ResizeObserver(redraw);
    observer.observe(volume);
    observer.observe($('map'));
    return {refresh,redraw,home,units,
        pause(value) {paused=value;},
        fit() {
            if(!model)return;
            const corners=sectionCorners(model);
            const span=i=>2.2*Math.max(...corners.map(p=>Math.abs(p[i])));
            const length=Math.ceil(span(0));
            return {sizeY:length,sizeX:Math.ceil(Math.max(.6*length,span(1)))};
        }
    };
}
