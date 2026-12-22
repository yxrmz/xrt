// The scan owns the crystal and the incidence. The viewer owns the beam
// footprint, local entry point, camera and the selected output component.
import {createViewer,slider} from './viewer.js';
import {readAsset} from './materials.js';
import {names,colors} from './palette.js';
import {fieldPoint} from './field.js';
import {reflection} from './crystal.js';
import {crystal,crystalIncidence} from './diffraction.js';

const axes = {
    angle:'Rocking (µrad)', map:'Energy (eV)', energy:'Energy (eV)',
    energyOffset:'ΔE (eV)', wavelength:'Wavelength (nm)', grazing:'Grazing angle (°)'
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
        energy,rock,alpha:cfg.asymmetry,rotation:cfg.rotation ?? 0,thickness:1000*cfg.thickness,
        km:cfg.rm ? 1/cfg.rm : 0,ks:cfg.rs ? 1/cfg.rs : 0};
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
          <div class="expanded">
            <div id="cut"></div>
            <div id="bend"></div>
            <div class="muted" id="radii"></div>
            <p class="muted">Returning to the calculator keeps the probe and updates the scan with your changes.</p>
            <button id="restore" class="quiet">Reset scan controls</button>
          </div>
        </aside>
        ${markup}
      </div>
      <p class="hint">Drag to orbit · Scroll or pinch to zoom · Beam σ is measured along the entrance face. Zero gives a point source. The TT section uses the local tangent slab.</p>`;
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
    add('beam','sigma','Beam σ (µm)',0,15,.1,3);
    add('beam','entryX','Entry X (µm)',-250,250,.5,0);
    add('beam','entry','Entry Y (µm)',-500,500,.5,0);
    add('size','sizeX','Width X (µm)',10,100000,1,500,true);
    add('size','sizeY','Length Y (µm)',10,100000,1,1000,true);
    $('sigma').title='RMS intensity width on the entrance surface. Zero gives a point source.';
    function current() {
        const {cfg,x,angle}=edit ? edit() : state;
        const values=Object.fromEntries(Object.entries(controls).map(([key,c])=>[key,c.value]));
        return {...volumePoint(catalog,cfg,x,angle),...values,
            pi:ui('fieldPol').value==='p',forward:$('component').value==='0'};
    }
    function onResult(m,ms) {
        $('location').textContent=+m.energy.toPrecision(9)+' eV · Δθ '+(+m.rock.toFixed(4))+' µrad';
        $('sample').textContent=m.crystal+' ('+m.hkl+') · '+(m.laue?'Laue':'Bragg');
        $('timing').textContent='WebGPU · '+ms.toFixed(1)+' ms';
        const radius=k=>k ? +(1/k).toPrecision(5)+' m' : 'flat';
        $('radii').textContent='Rₘ '+radius(m.km)+' · Rₛ '+radius(m.ks);
    }
    function onError(message) {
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
        edit=editScan($,state,change);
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
        edit=editScan($,state,change);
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
        edit=editScan($,state,change);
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
        host.removeAttribute('expanded');
        host.removeAttribute('collapsed');
        $('toggle').setAttribute('aria-expanded','true');
        ui('volumePanel').append(host);
        ui('volumePanel').style.minHeight='';
        $('expand').focus({preventScroll:true});
        options.apply(values,selection);
    };
    return {
        pause() {host.hidden=true;viewer.pause(true);},
        set(cfg,x,angle,range,{x:axis,y,bounds}) {
            if(cfg.geometry!==state?.cfg.geometry)
                $('component').value=cfg.geometry.endsWith('transmitted')?'0':'h';
            const first=y ? 0 : Number(ui('probe').min);
            const last=y ? axis.length : Number(ui('probe').max)+1;
            state={cfg,x,angle,range,first,axis:axis.subarray(first,last),y,bounds};
            host.hidden=false;
            viewer.pause(false);
            viewer.refresh();
        }
    };
}

// Work with the actual sampled axes, including a refined map. Keep edits
// local during dragging, then apply all edits together on close.
function editScan($,state,change) {
    const {cfg,x,angle,range,axis,y,first}=state;
    for(const id of ['position','cut','bend'])$(id).replaceChildren();
    function sampled(key,title,axis,value) {
        const lo=axis[0],hi=axis.at(-1);
        const control=slider($('position'),key,title,lo,hi,'any',value,change,{samples:axis});
        return ()=>control.range.valueAsNumber;
    }
    const col=sampled('scanX',axes[cfg.axis],axis,x);
    const row=y && sampled('scanY',axes.angle,y,angle);
    const entries=[];
    function parameter(group,key,label,min,max,value,convert=v=>v) {
        const control=slider($(group),key,label,Math.min(min,value),Math.max(max,value),'any',value,change);
        entries.push({key,control,value,convert});
    }
    if(!row) {
        const fixedAngle=['energy','wavelength'].includes(cfg.axis);
        parameter('position','fixed',fixedAngle ? axes.grazing :
            cfg.axis==='energyOffset' ? 'Reference (eV)' : axes.energy,range[0],range[1],cfg.fixed);
    }
    parameter('cut','thickness','Thickness (µm)',5,2000,cfg.thickness*1000,v=>v/1000);
    parameter('cut','asymmetry','Asymmetry (°)',-90,90,cfg.asymmetry);
    if(cfg.rotation!=null)parameter('cut','rotation','In-plane (°)',0,360,cfg.rotation);
    if(cfg.optic==='bent') {
        $('bend').innerHTML='<div class="group row"><h3>Curvature</h3><span class="muted">1/R · m⁻¹</span></div>';
        for(const [key,name] of [['rm','Meridional'],['rs','Sagittal']])
            parameter('bend',key,name,-20,20,cfg[key]?1/cfg[key]:0,v=>v ? 1/v : null);
    }
    return ()=>{
        const values={};
        for(const {key,control,value,convert} of entries)
            if(control.value!==value)values[key]=convert(control.value);
        const index=col(),sample=axis[index],offset=row && y[row()];
        return {cfg:{...cfg,...values},values,x:sample,angle:offset,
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
