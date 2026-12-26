import {beam3d,beamSkew,createViewer,defaultPalette,slider as makeSlider,sourceDistance,
    surfaceAzimuth,transverseWidth} from './viewer.js';
import {readAsset} from './materials.js';
import {reflection} from './crystal.js';

const $=id=>document.getElementById(id);
const controls={};
let catalog,viewer,laue=true;
const refresh=()=>viewer.refresh();

function slider(group,key,name,min,max,step,initial,logarithmic=false) {
    controls[key]=makeSlider($(group),key,name,min,max,step,initial,refresh,{logarithmic});
}

function configure() {
    const bent=document.createElement('optgroup'),flat=document.createElement('optgroup');
    bent.label='Elastic data available';
    flat.label='Flat only';
    for(const [name,cell] of Object.entries(catalog.crystals)) {
        (cell.compliance || cell.nu!=null ? bent : flat).append(new Option(name,name));
    }
    $('crystal').append(bent,flat);
    $('crystal').value='Si';
    // Leave partial triples alone during typing. Enter or leaving the field
    // applies immediately, otherwise update after a short pause.
    const indices=$('hkl');
    let pending;
    function applyIndices() {clearTimeout(pending);refresh();}
    indices.oninput=()=>{
        clearTimeout(pending);
        pending=setTimeout(applyIndices,320);
    };
    indices.onchange=applyIndices;
    indices.onkeydown=e=>{if(e.key==='Enter')applyIndices();};
    $('crystal').onchange=refresh;
    slider('beam','energy','Energy (eV)',5000,50000,1,10000);
    slider('beam','rock','Rocking (µrad)',-1000,1000,.5,0);
    controls.azimuth=beamSkew($('beam'),refresh);
    slider('beam','sigma','Beam σ (µm)',0,15,.1,beam3d ? 3 : 0);
    if(beam3d) {
        controls.sigmaT=transverseWidth($('beam'),refresh);
        controls.sourceDistance=sourceDistance($('beam'),refresh);
    }
    slider('beam','entryX','Entry X (µm)',-250,250,.5,0);
    slider('beam','entry','Entry Y (µm)',-500,500,.5,0);
    slider('cut','sizeX','Width X (µm)',10,100000,1,beam3d ? 80 : 500,true);
    slider('cut','sizeY','Length Y (µm)',10,100000,1,beam3d ? 110 : 1000,true);
    slider('cut','thickness','Thickness (µm)',5,5000,1,100);
    slider('cut','alpha','Asymmetry (°)',-55,55,.1,8);
    controls.surfaceAzimuth=surfaceAzimuth($('cut'),refresh);
    slider('cut','rotation','In-plane (°)',0,360,1,0);
    slider('bend','km','Meridional',-20,20,.01,.33);
    slider('bend','ks','Sagittal',-20,20,.01,-.5);
    $('pol').onchange=refresh;
    $('laue').onclick=()=>geometry(true);
    $('bragg').onclick=()=>geometry(false);
    $('fit').onclick=()=>{
        const sizes=viewer.fit();
        if(!sizes)return;
        for(const [key,value] of Object.entries(sizes))controls[key].update(value);
        refresh();
    };
    $('reset').onclick=()=>{
        clearTimeout(pending);
        $('crystal').value='Si';
        $('hkl').value='111';
        $('projection').value='perspective';
        savedBend=null;
        for(const control of Object.values(controls))control.update(control.initial);
        $('pol').value='s';
        $('component').value='h';
        $('palette').value=defaultPalette;
        for(const id of viewer.units)$(id).checked=$(id).defaultChecked;
        laue=false;
        geometry(true);
        viewer.home();
    };
    $('sigma').title='RMS intensity width along the entrance face. Zero gives a point excitation.';
    $('rock').title='Angular offset relative to the Bragg angle at the current energy';
    $('entry').title='Meridional position. The incoming direction stays fixed as the local tangent rotates.';
    $('entryX').title='Sagittal position of the beam and the diffraction section.';
    $('rotation').title='pyTTE rotation of the crystal about H before cutting the wafer';
}

function geometry(next) {
    if (laue===next)return;
    laue=next;
    $('laue').setAttribute('aria-pressed',laue);
    $('bragg').setAttribute('aria-pressed',!laue);
    controls.rock.update(laue?0:25);
    for(const el of [controls.alpha.range,controls.alpha.number]) {el.min=-90;el.max=90;}
    controls.alpha.update(laue?8:0);
    refresh();
}
let savedBend=null;
function elasticControls(cell) {
    const flat=!cell.compliance && cell.nu==null;
    const pair=[controls.km,controls.ks];
    if(flat && !savedBend) {
        savedBend=pair.map(c=>c.value);
        for(const c of pair)c.update(0);
    } else if(!flat && savedBend) {
        pair.forEach((c,i)=>c.update(savedBend[i]));
        savedBend=null;
    }
    for(const c of pair)c.number.disabled=c.range.disabled=flat;
}
function limits(){
    const cell=catalog.crystals[$('crystal').value];
    elasticControls(cell);
    const label=$('spacing');
    label.classList.add('invalid');
    label.textContent='Use 220, 1-11 or 10, 0, 0.';
    $('hkl').setAttribute('aria-invalid','true');
    const {d}=reflection(cell,$('hkl').value);
    $('hkl').removeAttribute('aria-invalid');
    const cutoff=catalog.ch/(2*d);
    label.textContent='d = '+d.toFixed(4)+' Å · Cutoff '+cutoff.toFixed(1)+' eV';
    if(controls.energy.value<=cutoff)
        throw Error('This reflection needs an energy above '+cutoff.toFixed(1)+' eV. Change energy or hkl.');
    label.classList.remove('invalid');
    const theta=Math.asin(cutoff/controls.energy.value)*180/Math.PI;
    function bound({number,range,update,value},limit) {
        for(const el of [number,range]) {el.max=limit;el.min=-limit;}
        if(Math.abs(value)>limit)update(value);
    }
    const limit=laue?Math.min(55,90-theta-1):theta-1;
    bound(controls.alpha,Math.max(0,Math.floor(10*limit)/10));
    controls.azimuth.setLimits(laue,controls.alpha.value,theta*Math.PI/180+controls.rock.value*1e-6);
    bound(controls.entryX,controls.sizeX.value/2);
    bound(controls.entry,controls.sizeY.value/2);
}
function current() {
    limits();
    if(controls.sourceDistance)controls.sourceDistance.number.closest('.control').hidden=
        !laue || !controls.sigmaT.value || !controls.sigma.value;
    const data=Object.fromEntries(Object.entries(controls).map(([key,c])=>[key,c.value]));
    return {...data,crystal:$('crystal').value,hkl:$('hkl').value.trim(),
        laue,pi:$('pol').value==='p',forward:$('component').value.startsWith('0')};
}

function onError(message,fatal) {
    $('status').parentElement.classList.add('error');
    $('status').textContent=fatal?'WebGPU unavailable':'Check settings';
    $('notice').hidden=false;
    $('notice').textContent=message;
}

function onResult(m,ms) {
    $('status').parentElement.classList.remove('error');
    $('status').textContent=(m.km || m.ks ? 'WebGPU · SGE · ' : 'WebGPU · ')+ms.toFixed(1)+' ms';
    const cell=catalog.crystals[m.crystal];
    const radius=k=>k?(1/k).toFixed(2)+' m':'flat';
    $('radii').textContent=!cell.compliance && cell.nu==null?'Flat only · No elastic data for '+m.crystal:
        'Rₘ '+radius(m.km)+'   ·   Rₛ '+radius(m.ks);
}

async function start() {
    const json=async name=>(await readAsset('data/'+name+'.json')).json();
    catalog=await json('catalog');
    viewer=await createViewer(document,catalog,await json('palettes'),{current,onResult,onError});
    configure();
    if(beam3d && new URLSearchParams(location.search).get('preset')==='sagittal') {
        // Collimated Si(111) beam. The first-order sagittal focus is 5.47 m.
        for(const [key,value] of Object.entries({energy:25000,thickness:500,alpha:35.3,
                km:0,ks:-2,sigma:3,sigmaT:10,sizeX:140,sizeY:1100}))controls[key].update(value);
        $('showRays').checked=true;
        $('showScreen').checked=true;
        $('amplify').checked=false;
        $('planes').checked=false;
        $('trueScale').checked=true;
        $('projection').value='orthographic';
        viewer.sagittalView();
    }
    refresh();
}
start().catch(e=>onError(e.message,true));
