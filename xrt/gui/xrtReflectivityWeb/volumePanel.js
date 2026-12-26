// The scan owns the crystal and the incidence. The viewer owns the beam
// skew, surface azimuth, footprint, entry point, camera and output component.
import {beam3d,beamSkew,createViewer,slider,sourceDistance,surfaceAzimuth,transverseWidth} from './viewer.js';
import {readAsset} from './materials.js';
import {names,colors} from './palette.js';
import {fieldPoint} from './field.js';
import {reflection} from './crystal.js';
import {crystal,crystalIncidence} from './diffraction.js';
import {grazing,rocking,scanAngle} from './angleUnits.js';

const axes = {
    get angle() { return `Rocking (${rocking.label})`; },
    get grazing() { return `Grazing angle (${grazing.label})`; },
    map:'Energy (eV)', energy:'Energy (eV)', energyOffset:'ΔE (eV)', wavelength:'Wavelength (nm)'
};

// Cover every scan convention, including fixed incidence for ΔE. The
// viewer adds the local rotation at the entry point exactly once.
export function volumePoint(catalog,cfg,x,angle) {
    const {energy,degrees} = fieldPoint(catalog,cfg,x,angle);
    const {d} = reflection(catalog.crystals[cfg.crystal],cfg.hkl);
    const cutoff = catalog.ch/(2*d), thetaB = Math.asin(cutoff/energy);
    const theta = crystalIncidence(cfg,cutoff)(thetaB,degrees);
    const rock = cfg.axis==='angle' || cfg.axis==='map' ? degrees : (theta-thetaB)*1e6;
    return {crystal:cfg.crystal,hkl:cfg.hkl,table:cfg.table,laue:cfg.geometry.startsWith('Laue'),
        energy,theta,rock,alpha:cfg.asymmetry,rotation:cfg.rotation ?? 0,thickness:1000*cfg.thickness,
        km:cfg.rm ? 1/cfg.rm : 0,ks:cfg.rs ? 1/cfg.rs : 0};
}

// The asymmetry slider must keep both characteristics on the correct
// faces over the entire scan, including the part outside a map zoom.
export function cutLimits(catalog,cfg) {
    const laue=cfg.geometry.startsWith('Laue');
    let lo,hi;
    if(cfg.axis==='grazing' || (!cfg.autoAngle && ['energy','wavelength'].includes(cfg.axis))) {
        // Fixed grazing g gives θ = g − α (Bragg) or 90° − g − α (Laue).
        const a=cfg.axis==='grazing' ? cfg.start : cfg.fixed;
        const b=cfg.axis==='grazing' ? cfg.stop : cfg.fixed;
        [lo,hi]=laue ? [-a/2,90-b] : [b-90,a/2];
    } else {
        const cutoff=catalog.ch/(2*reflection(catalog.crystals[cfg.crystal],cfg.hkl).d);
        const incidence=crystalIncidence(cfg,cutoff);
        // In Bragg the tight corner is high energy and low angle.
        // In Laue it is low energy and high angle.
        const ends=[fieldPoint(catalog,cfg,cfg.start,cfg.angleStart),
            fieldPoint(catalog,cfg,cfg.stop,cfg.angleStop)];
        hi=90;
        for(const {energy} of ends)for(const {degrees} of ends) {
            const theta=incidence(Math.asin(cutoff/energy),degrees)*180/Math.PI;
            hi=Math.min(hi,laue ? 90-theta : theta);
        }
        lo=-hi;
    }
    // Leave a small margin at grazing incidence. Always keep the exact
    // current value accessible when a user entered it near a limit.
    return [Math.min(cfg.asymmetry,(Math.floor(10*lo)+1)/10),
            Math.max(cfg.asymmetry,(Math.ceil(10*hi)-1)/10)];
}

function adjusted(cfg,values) {
    const next={...cfg,...values};
    if(cfg.autoAngle && values.asymmetry!=null && values.fixed==null)
        next.fixed+=(values.asymmetry-cfg.asymmetry)*(cfg.geometry.startsWith('Laue') ? -1 : 1);
    return next;
}

async function workspace(root) {
    const [markup,base,layout] = await Promise.all(['viewer.html','volume.css','volumePanel.css']
        .map(async file=>(await readAsset(file)).text()));
    root.innerHTML = `
      <div class="toolbar">
        <div class="info"><strong id="sample"></strong><span id="location"></span></div>
        <span id="timing" role="status">Starting WebGPU…</span>
        <button id="settings" aria-expanded="false" aria-controls="sizes">Settings</button>
        <button id="expand" aria-haspopup="dialog">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
            <path d="M6 2H2V6M10 2H14V6M2 10V14H6M10 14H14V10"/>
          </svg>Expand
        </button>
        <button id="toggle" aria-controls="controls" aria-expanded="true">Controls</button>
        <button id="back">Back to calculator</button>
      </div>
      <div id="invalid" role="alert" hidden>
        <span></span> <button id="discard">Discard scan edits and return</button>
      </div>
      <div class="layout">
        <aside id="controls" class="panel">
          <div class="expanded">
            <div class="row"><h3>Scan point</h3>
              <select id="pol" aria-label="Volume polarization"><option value="s">σ · s</option><option value="p">π · p</option></select>
              <label><input type="checkbox" id="live">Live</label>
            </div>
            <div id="position"></div>
            <div class="group"><h3>Incident beam</h3></div>
          </div>
          <div id="beam"></div>
          <div id="sizes">
            <div class="row group"><h3>Crystal size</h3><button class="quiet" id="fit">Fit field</button></div>
            <div id="size"></div>
          </div>
          <div class="expanded" id="cut"></div>
          <div id="shape">
            <div id="angleControl"></div>
            <div id="bend"></div>
          </div>
          <div class="muted" id="radii"></div>
          <div id="shapeNote" role="status" hidden></div>
          <div class="expanded">
            <p class="muted">Returning to the calculator keeps the probe and updates the scan with your changes.</p>
            <button id="restore" class="quiet">Reset scan controls</button>
          </div>
        </aside>
        ${markup}
      </div>
      <p class="hint">Drag to orbit · Scroll or pinch to zoom</p>`;
    // Moving a host into a dialog can cause link elements to reload.
    // Keep styles attached so the canvas never jumps to its backing size.
    const style=document.createElement('style');
    style.textContent=base+'\n'+layout;
    root.append(style);
}

export async function mountVolume(ui,options) {
    const host=ui('volumeHost'),dialog=ui('volumeDialog');
    const root=host.attachShadow({mode:'open'}), $=id=>root.getElementById(id);
    const {catalog}=options;
    host.hidden=true;
    await workspace(root);
    const palettes=Object.fromEntries(names.map(colormap=>[colormap,colors({colormap})]));
    let state,edit;
    const controls={};
    const live=()=>ui('fieldLive').checked;
    const change=commit=>{
        $('invalid').hidden=true;
        for(const [coord,size] of [['entryX','sizeX'],['entry','sizeY']]) {
            const limit=controls[size].value/2, c=controls[coord];
            for(const el of [c.number,c.range]) {el.min=-limit;el.max=limit;}
            if(Math.abs(c.value)>limit)c.update(Math.sign(c.value)*limit);
        }
        if(commit || live())viewer.refresh();
    };
    function add(group,key,label,min,max,step,initial,log=false) {
        controls[key]=slider($(group),key,label,min,max,step,initial,change,{logarithmic:log});
    }
    controls.azimuth=beamSkew($('beam'),change);
    add('beam','sigma','Beam σ (µm)',0,15,.1,3);
    if(beam3d) {
        controls.sigmaT=transverseWidth($('beam'),change);
        controls.sourceDistance=sourceDistance($('beam'),change);
    }
    add('beam','entryX','Entry X (µm)',-250,250,.5,0);
    add('beam','entry','Entry Y (µm)',-500,500,.5,0);
    add('size','sizeX','Width X (µm)',10,100000,1,beam3d ? 80 : 500,true);
    add('size','sizeY','Length Y (µm)',10,100000,1,beam3d ? 110 : 1000,true);
    $('sigma').title='RMS intensity width on the entrance surface. Zero gives a point source.';
    if(beam3d) {
        for(const [entry,size] of [['entryX','sizeX'],['entry','sizeY']]) {
            const limit=controls[size].value/2;
            for(const el of [controls[entry].number,controls[entry].range]) {el.min=-limit;el.max=limit;}
        }
    }
    // Use the same controls inside and outside the dialog. Their DOM
    // nodes must survive a scan result arriving in the middle of a drag.
    const shape={};
    let dragging=false;
    function shapeSlider(key,label,min,max) {
        const group=key==='asymmetry'?'angleControl':'bend';
        const scale=key==='asymmetry' ? {digits:2} : {signedScale:.1};
        shape[key]=slider($(group),key,label,min,max,'any',0,shapeChanged,scale);
    }
    controls.surfaceAzimuth=surfaceAzimuth($('angleControl'),change);
    shapeSlider('asymmetry','Asymmetry (°)',-90,90);
    shapeSlider('rm','Meridional (m⁻¹)',-20,20);
    shapeSlider('rs','Sagittal (m⁻¹)',-20,20);
    for(const key of ['rm','rs']) {
        const c=shape[key];
        c.number.title=c.range.title='Signed curvature 1/R. Zero is flat in this direction.';
    }
    function syncShape() {
        const {cfg,bounds}=state;
        const bent=cfg.optic==='bent';
        $('bend').hidden=$('radii').hidden=!bent;
        host.toggleAttribute('bent',bent);
        const [lo,hi]=cutLimits(catalog,{...cfg,...bounds});
        for(const [key,c] of Object.entries(shape)) {
            const angle=key==='asymmetry';
            const v=angle ? cfg.asymmetry : cfg[key] ? 1/cfg[key] : 0;
            const span=Math.max(20,Math.abs(v));
            c.number.min=angle ? lo : -span;
            c.number.max=angle ? hi : span;
            if(angle)Object.assign(c.range,{min:lo,max:hi});
            c.update(v);
        }
    }
    function shapeValues() {
        const {cfg}=state,values={};
        if(shape.asymmetry.value!==cfg.asymmetry)values.asymmetry=shape.asymmetry.value;
        if(cfg.optic==='bent')for(const key of ['rm','rs']) {
            const k=shape[key].value;
            if(k!==(cfg[key] ? 1/cfg[key] : 0))values[key]=k ? 1/k : null;
        }
        return values;
    }
    function shapeChanged(commit) {
        $('shapeNote').hidden=true;
        if(edit)return change(commit);
        dragging=!commit;
        if(!commit && !live())return;
        const {cfg,x,angle,y}=state;
        const values=shapeValues();
        const flat=cfg.optic==='bent' && !shape.rm.value && !shape.rs.value;
        if(flat && commit) {
            syncShape();
            $('shapeNote').textContent='Keep one curvature nonzero for a bent crystal. Choose Flat crystal for zero curvature in both directions.';
            $('shapeNote').hidden=false;
        }
        viewer.refresh();
        if(flat)return;
        // Keep field updates independent of the cost of a full map. During
        // a live 1D drag only submit another curve once the previous one is ready.
        if(!commit && (y || options.scanning || root.activeElement?.type==='number'))return;
        if(!Object.keys(values).length)return;
        const selection=y ? {energy:x,angle} : {index:ui('probe').valueAsNumber};
        // Compare the next edit to the submitted geometry even when a
        // fast reversal arrives before the worker has returned its curve.
        state.cfg=adjusted(cfg,values);
        options.apply(values,{...selection,inline:true});
    }
    function current() {
        const {cfg,x,angle}=edit ? edit() : {...state,cfg:adjusted(state.cfg,shapeValues())};
        const point=volumePoint(catalog,cfg,x,angle);
        controls.azimuth.setLimits(point.laue,point.alpha,point.theta);
        if(controls.sourceDistance)controls.sourceDistance.number.closest('.control').hidden=
            !point.laue || !controls.sigmaT.value || !controls.sigma.value;
        const values=Object.fromEntries(Object.entries(controls).map(([key,c])=>[key,c.value]));
        return {...point,...values,
            pi:ui('fieldPol').value==='p',forward:$('component').value.startsWith('0')};
    }
    let lastPoint;
    function showLocation(m) {
        $('location').textContent=+m.energy.toPrecision(9)+' eV · Δθ '+
            (+rocking.display(m.rock).toPrecision(8))+rocking.suffix+
            (m.azimuth ? ' · Beam skew '+m.azimuth+'°' : '')+
            (m.surfaceAzimuth ? ' · Surface azimuth '+m.surfaceAzimuth+'°' : '');
    }
    function onResult(m,ms) {
        lastPoint=m;
        showLocation(m);
        $('sample').textContent=m.crystal+' ('+m.hkl+') · '+(m.laue?'Laue':'Bragg');
        $('timing').textContent=(m.km || m.ks ? 'WebGPU · SGE · ' : 'WebGPU · ')+ms.toFixed(1)+' ms';
        const radius=k=>k ? +(1/k).toPrecision(5)+' m' : 'flat';
        $('radii').textContent='Rₘ '+radius(m.km)+' · Rₛ '+radius(m.ks);
    }
    function onError(message) {
        lastPoint=null;
        $('timing').textContent='Check settings';
        $('location').textContent=message;
    }
    const viewer=await createViewer(root,catalog,palettes,{current,onResult,onError});
    $('fit').onclick=()=>{
        const sizes=viewer.fit();
        if(!sizes)return;
        for(const [key,value] of Object.entries(sizes))controls[key].update(value);
        change(true);
    };
    $('settings').onclick=()=>{
        $('settings').setAttribute('aria-expanded',host.toggleAttribute('settings'));
    };
    $('pol').onchange=()=>{ui('fieldPol').value=$('pol').value;viewer.refresh();};
    $('live').onchange=()=>{ui('fieldLive').checked=$('live').checked;};
    $('expand').onclick=()=>{
        $('pol').value=ui('fieldPol').value;
        $('live').checked=live();
        syncShape();
        edit=editScan($,state,change,shapeValues);
        ui('volumePanel').style.minHeight=host.offsetHeight+'px';
        host.setAttribute('expanded','');
        dialog.append(host);
        dialog.showModal();
        dialog.scrollTop=0;
        $('back').focus();
        viewer.redraw();
    };
    $('toggle').onclick=()=>{
        $('toggle').setAttribute('aria-expanded',!host.toggleAttribute('collapsed'));
        dialog.scrollTop=0;
    };
    $('restore').onclick=()=>{
        syncShape();
        edit=editScan($,state,change,shapeValues);
        change(true);
    };
    // Validate both ends of the scan as well as the previewed point.
    // A valid Bragg cut at the marker can fail at the high-energy end.
    async function finish() {
        if($('back').disabled)return;
        $('back').disabled=true;
        try {
            const changes=edit();
            if(Object.keys(changes.values).length)
                await checkScan(catalog,{...changes.cfg,...state.bounds});
            dialog.close();
        } catch(e) {
            $('invalid').querySelector('span').textContent=e.message;
            $('invalid').hidden=false;
            dialog.scrollTop=0;
        } finally {
            $('back').disabled=false;
        }
    }
    $('back').onclick=finish;
    $('discard').onclick=()=>{
        syncShape();
        edit=editScan($,state,change,shapeValues);
        $('invalid').hidden=true;
        dialog.close();
    };
    dialog.oncancel=e=>{
        e.preventDefault();
        if($('invalid').hidden)finish();
        else $('discard').click();
    };
    dialog.onclose=()=>{
        const {values,selection}=edit();
        edit=null;
        syncShape();
        host.removeAttribute('expanded');
        host.removeAttribute('collapsed');
        $('toggle').setAttribute('aria-expanded','true');
        ui('volumePanel').append(host);
        ui('volumePanel').style.minHeight='';
        $('expand').focus({preventScroll:true});
        options.apply(values,selection);
    };
    function simulation(link) {
        // Set the dimensions before bounding the position of the beam.
        for(const key of ['sizeX','sizeY','entryX','entry','sigma','sigmaT','sourceDistance',
                'azimuth','surfaceAzimuth']) {
            const control=controls[key];
            if(!control)continue;
            if(link.reading && (key==='entryX' || key==='entry')) {
                const limit=controls[key==='entryX'?'sizeX':'sizeY'].value/2;
                for(const el of [control.number,control.range]) {el.min=-limit;el.max=limit;}
            }
            const value=link.number(key,control.value);
            if(link.reading) {
                if(value<+control.number.min || value>+control.number.max)
                    throw Error('Invalid volume parameter “'+key+'”.');
                control.update(value);
            }
        }
        link.controls($,['component','projection','planes','normals','dots','amplify','trueScale']);
        const palette=state.y?'volumeColors':'colormap';
        if(link.reading && $('component').value.endsWith('-phase'))$('palette').value='twilight';
        link.control($('palette'),palette);
        link.control($('log'),'volumeLog');
        if(beam3d) {
            link.controls($,['showRays','showScreen','rayGain','rayDistance','rayColor','fullSpot','spotLog']);
            if(!link.reading && !$('slices').hidden)link.controls($,['sliceDepth','sliceAcross']);
        }
        const orbit=link.list('orbit',3,link.reading?undefined:viewer.camera);
        if(link.reading) {
            if(orbit && (Math.abs(orbit[0])>Math.PI || Math.abs(orbit[1])>Math.PI/2 ||
                orbit[2]<.6 || orbit[2]>4))throw Error('Invalid crystal camera.');
            viewer.restoreView(orbit);
        }
    }
    return {
        simulation,
        unitsChanged() {if(lastPoint)showLocation(lastPoint);},
        pause() {host.hidden=true;dragging=false;viewer.pause(true);},
        async set(cfg,x,angle,range,{x:axis,y,bounds},link) {
            if(cfg.geometry!==state?.cfg.geometry) {
                const beam=cfg.geometry.endsWith('transmitted')?'0':'h';
                $('component').value=beam+$('component').value.slice(1);
            }
            const first=y ? 0 : Number(ui('probe').min);
            const last=y ? axis.length : Number(ui('probe').max)+1;
            const changed=cfg!==state?.cfg;
            state={cfg,x,angle,range,first,axis:axis.subarray(first,last),y,bounds};
            if(link)simulation(link);
            if(changed && !dragging && !edit) {
                $('shapeNote').hidden=true;
                syncShape();
            }
            host.hidden=false;
            viewer.pause(false);
            await viewer.refresh();
            if(link && beam3d && !$('slices').hidden && state.cfg===cfg) {
                link.controls($,['sliceDepth','sliceAcross']);
                $('sliceDepth').oninput();
            }
        }
    };
}

// Work with the actual sampled axes, including a refined map. Keep edits
// local during dragging, then apply all edits together on close.
function editScan($,state,change,shapeValues) {
    const {cfg,x,angle,range,axis,y,first}=state;
    for(const id of ['position','cut'])$(id).replaceChildren();
    function sampled(key,title,axis,value,unit) {
        if(unit) {
            axis=unit.values(axis);
            value=unit.display(value);
        }
        const lo=axis[0],hi=axis.at(-1);
        const control=slider($('position'),key,title,lo,hi,'any',value,change,{samples:axis});
        return ()=>control.range.valueAsNumber;
    }
    const col=sampled('scanX',axes[cfg.axis],axis,x,!y && scanAngle(cfg.axis,true));
    const row=y && sampled('scanY',axes.angle,y,angle,rocking);
    const entries=[];
    function parameter(group,key,label,min,max,value,convert=v=>v) {
        const control=slider($(group),key,label,Math.min(min,value),Math.max(max,value),'any',value,change);
        entries.push({key,control,value,convert});
    }
    if(!row) {
        const fixedAngle=['energy','wavelength'].includes(cfg.axis);
        if(fixedAngle)parameter('position','fixed',axes.grazing,grazing.display(range[0]),
            grazing.display(range[1]),grazing.display(cfg.fixed),v=>grazing.read(v));
        else parameter('position','fixed',cfg.axis==='energyOffset' ? 'Reference (eV)' : axes.energy,
            range[0],range[1],cfg.fixed);
    }
    parameter('cut','thickness','Thickness (µm)',5,5000,cfg.thickness*1000,v=>v/1000);
    if(cfg.rotation!=null)parameter('cut','rotation','In-plane (°)',0,360,cfg.rotation);
    return ()=>{
        const values=shapeValues();
        for(const {key,control,value,convert} of entries)
            if(control.value!==value)values[key]=convert(control.value);
        const index=col(),sample=axis[index],offset=row && y[row()];
        return {cfg:adjusted(cfg,values),values,x:sample,angle:offset,
            selection:row ? {energy:sample,angle:offset} : {index:index+first}};
    };
}

async function checkScan(catalog,cfg) {
    if(cfg.optic==='bent' && !cfg.rm && !cfg.rs)
        throw Error('A bent crystal needs at least one nonzero curvature.');
    const ends=[fieldPoint(catalog,cfg,cfg.start,cfg.angleStart),
        fieldPoint(catalog,cfg,cfg.stop,cfg.angleStop)];
    const {columns,ray}=await crystal(catalog,cfg,ends.map(p=>p.energy));
    for(const column of columns)
        for(const end of ends)ray(column,end.degrees);
}
