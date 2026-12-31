import {library} from './library.js';
import {Settings} from './links.js';
import {inspector} from './elements.js';
import {commandInterface,summary,validate} from './commands.js';
import {connect} from './bridge.js';
import {opticsData} from './qook.js';
import {batch,target,simulation} from './simulation.js';
import {maxElements,maxMaps,detectors,referenceIndex,referenceName} from './propagation.js';
import {renderer} from './renderer.js';
import {colorControls,energyControls} from './colorControls.js';
import {waveView} from './waveView.js';
import {bindPlot,describePlot,plotMetrics,resetPlots} from './plotView.js';

const $=id=>document.getElementById(id);
const appearance=document.documentElement.dataset;
const theme=$('theme'),background=$('histogramBackground');
function setTheme(light) {
    appearance.theme=light?'light':'dark';
    theme.title=light?'Switch to dark theme':'Switch to light theme';
    theme.setAttribute('aria-label',theme.title);
}
// Keep the scene and the plot paper independent, including on reload.
function preference(key,value) {
    try {
        if(value===undefined) return localStorage.getItem('xrtGlow.'+key);
        localStorage.setItem('xrtGlow.'+key,value);
    } catch { /* Storage may be disabled in an embedded viewer. */ }
}
setTheme(preference('theme')==='light');
background.value=appearance.histograms=preference('histograms')==='white'?'white':'dark';
theme.onclick=()=>{
    setTheme(appearance.theme!=='light');
    preference('theme',appearance.theme);
};
background.onchange=()=>{
    appearance.histograms=background.value;
    preference('histograms',background.value);
};

const bar=$('plots');
const plots=Array.from({length:maxElements},()=>{
    const label=document.createElement('span');
    label.className='label';
    $('labels').append(label);
    return makePlot(bar);
});
function makePlot(strip) {
    const plot=document.createElement('article');
    plot.hidden=true;
    plot.innerHTML='<div class="plotTitle"><strong></strong><span></span></div>'+
        '<div class="plot" tabindex="0" role="button"><canvas></canvas></div>'+
        (strip===bar?'<div class="quality"><span></span><b></b></div>':'')+
        '<div class="meta"><span></span><span></span></div>';
    strip.append(plot);
    bindPlot(plot);
    return plot;
}
const waveBar=$('wavePlots');
function sizeStrip() {
    sizeRow(bar,$('plotScroll'));
    sizeRow(waveBar,$('waveScroll'));
}
function sizeRow(bar,controls) {
    if(!bar.clientWidth) return;
    const [prev,next]=controls.querySelectorAll('button');
    const gap=parseFloat(getComputedStyle(bar).columnGap);
    const slots=Math.max(3,Math.floor((bar.clientWidth+gap)/(185+gap)));
    const scroll=matchMedia('(min-width:921px)').matches && plots.filter(p=>!p.hidden).length>slots;
    const step=(bar.clientWidth+gap)/slots;
    bar.classList.toggle('scrollable',scroll);
    controls.hidden=!scroll;
    bar.style.setProperty('--slot',step-gap+'px');
    bar.style.setProperty('--step',step+'px');
    function shift(direction) {
        const index=Math.round(bar.scrollLeft/step)+direction;
        bar.scrollTo({left:index*step,behavior:'smooth'});
    }
    prev.onclick=()=>shift(-1);
    next.onclick=()=>shift(1);
    const buttons=()=>{
        prev.disabled=bar.scrollLeft<1;
        next.disabled=bar.scrollLeft+bar.clientWidth>=bar.scrollWidth-1;
    };
    bar.onscroll=()=>{
        buttons();
        const other=bar===waveBar?$('plots'):waveBar;
        if(bar.clientWidth && other.clientWidth && Math.abs(other.scrollLeft-bar.scrollLeft)>1)
            other.scrollLeft=bar.scrollLeft;
    };
    buttons();
}
for(const [button,section] of [['foldScene','viewport'],['foldRays','footprints'],['foldWaves','waveStrip']]) {
    $(button).onclick=()=>{
        const folded=$(section).classList.toggle('folded');
        $(button).setAttribute('aria-expanded',String(!folded));
        sizeStrip();
        if(!folded && bar.clientWidth && waveBar.clientWidth) {
            if(section==='footprints') bar.scrollLeft=waveBar.scrollLeft;
            if(section==='waveStrip') waveBar.scrollLeft=bar.scrollLeft;
        }
    };
}
// Retain native trackpad, scrollbar and keyboard scrolling. Translate a
// vertical mouse wheel only when the strip can move in that direction.
for(const bar of [$('plots'),waveBar]) {
    new ResizeObserver(()=>sizeRow(bar,$(bar===waveBar?'waveScroll':'plotScroll'))).observe(bar);
    bar.addEventListener('wheel',e=>{
        if(e.ctrlKey || e.shiftKey || e.deltaX || $('plotViewer').open) return;
        const before=bar.scrollLeft;
        bar.scrollLeft+=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?bar.clientWidth:1);
        if(before!==bar.scrollLeft) e.preventDefault();
    },{passive:false});
}
$('names').onchange=()=>$('viewport').classList.toggle('noLabels',!$('names').checked);

function slider(root,key,title,value,min,max,step,unit,change) {
    const pair=document.createElement('div');
    pair.className='pair';
    pair.innerHTML='<label for="'+key+'">'+title+'</label><input type="number" id="'+key+'"><span>'+unit+'</span>';
    const field=pair.querySelector('input');
    const rail=document.createElement('input');
    rail.type='range';
    rail.setAttribute('aria-label',title+' in '+unit);
    for(const el of [field,rail]) Object.assign(el,{min,max,step});
    function show(number) {
        const val=Math.max(min,Math.min(max,number));
        field.value=+number.toPrecision(10);
        rail.value=val;
        rail.style.setProperty('--pct',100*(val-min)/(max-min)+'%');
    }
    rail.oninput=()=>{show(+rail.value);change(+rail.value);};
    field.onchange=()=>{
        show(field.value===''?Number(rail.value):Math.max(min,Math.min(max,Number(field.value))));
        change(+field.value);
    };
    field.onkeydown=e=>{if(e.key==='Enter') field.blur();};
    root.append(pair,rail);
    show(value);
    return show;
}
function jjControls(root,p,update) {
    const bounds=p.steps[p.jjIndex].bounds;
    const maximum=[(bounds[1]-bounds[0])*1000,(bounds[3]-bounds[2])*1000];
    const group=document.createElement('div');
    group.className='group jj';
    group.innerHTML='<h3>JJ slits <select aria-label="JJ slit opening" id="jjPreset">'+
        '<option value="">XML opening</option><option value="100">100 × 100 µm</option>'+
        '<option value="20">20 × 20 µm</option><option value="custom" disabled>Custom</option></select></h3>'+
        '<label>X <input type="number" id="jjWidth" aria-label="JJ width in µm"></label>'+
        '<label>Z <input type="number" id="jjHeight" aria-label="JJ height in µm"></label> µm';
    root.append(group);
    const fields=[...group.querySelectorAll('input')],preset=$('jjPreset');
    function show() {
        const [x,z]=p.jj||maximum;
        preset.value=!p.jj?'':!p.jjOffset?.some(Boolean) && x===z && [20,100].includes(x)?String(x):'custom';
        fields[0].value=+x.toPrecision(10);
        fields[1].value=+z.toPrecision(10);
    }
    function apply(values) {
        p.jjOffset=null;
        p.jj=values.every((v,i)=>v===maximum[i])?null:values;
        show();
        update();
        bar.scrollLeft=bar.scrollWidth;
    }
    preset.onchange=()=>apply(preset.value?Array(2).fill(+preset.value):maximum);
    fields.forEach((field,i)=>{
        Object.assign(field,{min:1,max:maximum[i],step:1});
        field.onchange=()=>{
            if(field.value==='') return show();
            apply(fields.map((f,k)=>Math.max(1,Math.min(maximum[k],Math.round(+f.value)))));
        };
        field.onkeydown=e=>{if(e.key==='Enter') field.blur();};
    });
    show();
    return show;
}


function parameters(p,update,sync,link) {
    const root=$('controls');
    root.replaceChildren();
    function group(name,fields,params=p,suffix='') {
        const section=document.createElement('div');
        section.className='group';
        const title=document.createElement('h3');
        title.textContent=name;
        section.append(title);
        for(const [key,label,min,max,step,unit] of fields) {
            // Optical edits already travel via the element tree in xrt units.
            if(['strength','Kx','phaseDeg','xPrimeMax','zPrimeMax','size','divergence'].includes(key))
                link.field(key+suffix,()=>params[key],v=>{params[key]=v;},v=>v>=min && v<=max);
            const show=slider(section,key+suffix,label,params[key],min,max,step,unit,val=>{params[key]=val;update();});
            sync.push(()=>show(params[key]));
        }
        root.append(section);
    }
    const sources=p.steps?.flatMap((step,k)=>step.kind==='source'?[{name:step.name,params:step.emission||p,k}]:[])||[];
    const multiple=sources.length>1;
    const mode=$('materialMode');
    const materials=new Set();
    const crystalName=o=>(o.name||o.element||o.type)+'('+o.hkl.join(o.hkl.some(i=>i<0 || i>=10)?',':'')+')';
    const gratings=p.steps?.filter(n=>n.grating).map(n=>n.grating)||[];
    let lenslets=0;
    for(const {kind,optical:o,thickness,lens} of p.steps||[]) {
        if(!o) continue;
        if(o.coating) materials.add(o.coating.element+'/'+o.substrate.element);
        else if(o.hkl) materials.add(crystalName(o));
        else if(lens) {materials.add(o.element);lenslets+=lens.count;}
        else if(kind==='slit') materials.add(o.element+' '+thickness*1000+' µm');
        else materials.add(o.element);
    }
    $('materialOption').hidden=!materials.size;
    $('figureOption').hidden=!p.figures?.length;
    if(materials.size) link.field('materials',()=>p.materials!==false,v=>{p.materials=v;});
    if(p.figures?.length) link.field('figures',()=>p.applyFigures!==false,v=>{p.applyFigures=v;});
    $('figureMode').checked=p.applyFigures!==false;
    $('figureMode').onchange=()=>{p.applyFigures=$('figureMode').checked;update();};
    mode.checked=materials.size>0 && p.materials!==false;
    $('preview').hidden=!p.parts && !p.magnet && !p.steps && !p.figureErrors;
    function describe() {
        const optics=mode.checked?[...materials].join(' · '):'Geometric propagation';
        if(p.parts) $('preview').textContent=p.kinematics.filter(s=>s.axis).length+' actuators · '+optics;
        else if(multiple) $('preview').textContent=sources.length+' independent sources · '+optics;
        else if(p.steps || p.magnet) $('preview').textContent=(p.steps?optics:'Bending magnet')+
            (gratings.length?' · '+(!mode.checked?'Equal order weights':
                gratings.every(g=>g.efficiency==null)?'Mirror reflectivity for all orders':
                gratings.map(g=>g.efficiency==null?'Mirror reflectivity':
                    'Ray order '+g.orders[0]+' at '+(100*g.efficiency)+'% efficiency').join(' · ')):'')+
            (lenslets?' · '+lenslets+(lenslets===1?' lenslet':' lenslets'):'')+
            ' · '+(p.energies[0]===p.energies[1]?p.energies[0]:p.energies.join('–'))+'\u00a0eV';
        else $('preview').textContent='';
        if(p.figureErrors) $('preview').textContent+=
            ($('preview').textContent?' · ':'')+'Figure errors omitted ('+p.figureErrors+')';
        if($('channel')) {
            const first=p.steps.find(n=>n.bragg);
            const mrad=+(1000*first.bragg).toPrecision(10);
            $('channel').textContent=(first.absolute?'Fixed at '+mrad+' mrad':'Aligned at '+first.energy+' eV')+
                (mode.checked?' · Two symmetric Bragg reflections':' · Specular reflections only');
        }
    }
    mode.onchange=()=>{p.materials=mode.checked;describe();update();};
    describe();
    function geometric(params,name,suffix) {
        group(name,[]);
        const section=root.lastElementChild;
        params.profiles.forEach((profile,i)=>{
            if(!profile) return;
            const unit=i<2?'µm':'mrad',axis=['X','Z','X′','Z′'][i];
            const label=axis+(profile==='flat'?' full width':' RMS');
            link.field('width'+i+suffix,()=>params.widths[i]*1000,v=>{params.widths[i]=v/1000;},
                v=>v>=0 && v<=(i<2?5000:5));
            slider(section,'width'+i+suffix,label,params.widths[i]*1000,0,i<2?5000:5,i<2?1:.001,unit,
                val=>{params.widths[i]=val/1000;update();});
        });
        link.field('angleX'+suffix,()=>params.angleX||0,v=>{params.angleX=v;},v=>Math.abs(v)<=10);
        slider(section,'angleX'+suffix,'X′ offset',params.angleX||0,-10,10,.01,'mrad',val=>{params.angleX=val;update();});
        energyControls(section,params,update,link,suffix);
    }
    function magnetic(params,name,suffix) {
        const m=params.magnet;
        const label=name||(m.undulator?'Undulator':m.K?'Wiggler':'Bending magnet');
        const title=label+(m.periods?' · '+m.periods+' × '+m.period+' mm':'');
        if(m.undulator) group(title,[
            ['strength','Ky',0,60,.001,''],
            ['Kx','Kx',0,60,.001,''],
            ['phaseDeg','Phase',-360,360,.1,'°'],
            ['xPrimeMax','X′ half-angle',.001,1.5,.001,'mrad'],
            ['zPrimeMax','Z′ half-angle',.001,1,.001,'mrad']
        ],params,suffix);
        else group(title,[
            m.K?['strength','K',.001,60,.001,'']:['strength','Field',.4,2.5,.01,'T'],
            ['xPrimeMax','X′ half-angle',.001,Math.max(1.5,params.xPrimeMax),.001,'mrad'],
            ['zPrimeMax','Z′ half-angle',.001,Math.max(1,params.zPrimeMax),.001,'mrad']
        ],params,suffix);
    }
    if(multiple) {
        for(const {params,name,k} of sources)
            (params.magnet?magnetic:geometric)(params,name,k?'-'+k:'');
    } else if(p.steps && !p.magnet) {
        geometric(p,'Geometric source','');
        return;
    } else if(p.magnet) {
        magnetic(p,'','');
        if(p.parts) energyControls(root.lastElementChild,p,update,link);
    } else {
        group('Geometric source',[
            ['size','RMS width',10,350,1,'µm'],
            ['divergence','RMS divergence',.02,.7,.01,'mrad']
        ]);
        energyControls(root.lastElementChild,p,update,link);
    }
    if(p.steps) {
        if(p.jjIndex!=null) sync.push(jjControls(root,p,update));
        const first=p.steps.find(n=>n.bragg);
        if(!first) return;
        group(first.optical?.hkl?crystalName(first.optical)+' DCM':'DCM',[]);
        const section=root.lastElementChild;
        const info=document.createElement('p');
        info.id='channel';
        section.append(info);
        sync.push(describe);
        describe();
        return;
    }
    if(p.slitY) group('Rectangular slit',[
        ['width','Width',.05,4,.05,'mm'],['height','Height',.05,3,.05,'mm']
    ]);
    group('Toroidal mirror',[
        ['pitch','Pitch',...(p.slitY?[1,6,.01]:[60,110,.01]),'mrad'],
        ['sagittal','Sagittal radius',...(p.slitY?[6,30,.001]:[650,1800,.1]),'mm'],
        ['meridional','Meridional radius',...(p.slitY?[700,2400,.01]:[90,250,.01]),'m']
    ]);
    group('Screen',[['distance','From mirror',...(p.slitY?[1,6,.01]:[4,16,.01]),'m']]);
}

function ranges(maps,line,display,sim,keep) {
    const length=x=>x>=1 ? +x.toFixed(2)+' mm' : +(1000*x).toFixed(1)+' µm';
    plots.forEach((plot,k)=>{
        const node=line.nodes[k];
        plot.hidden=!node || node.kind==='skip';
        if(plot.hidden) return;
        plot.classList.toggle('detector',k===line.screen);
        const title=node.name.replaceAll('_',' ');
        const heading=plot.querySelector('strong');
        heading.title=heading.textContent=title;
        plot.querySelector('.plot').setAttribute('aria-label','Enlarge '+title+' footprint');
        const [x,y,nx,ny]=maps.subarray(k*4,k*4+4);
        plot.querySelector('.plotTitle span').textContent=nx+' × '+ny;
        const text=plot.querySelector('.meta span');
        text.textContent=length(2*x)+' × '+length(2*y);
        const [cx,cy]=maps.subarray(4*(maxMaps+k));
        describePlot(plot,node,{span:[2*x,2*y],center:[cx,cy],nx,ny,
            inspect:(axis,show)=>sim.inspect(k,axis,show),keep:on=>keep(k,on)},view=>display.inspectMap(k,view));
        text.title=(node.kind==='mirror'?'Y × X':node.lens?'X × Y':'X × Z')+' · full span, centered at '+
            (+cx.toPrecision(4))+', '+(+cy.toPrecision(4))+' mm';
    });
    sizeStrip();
}

async function start() {
    const {materials,models}=await (await fetch('./assemblies.json')).json();
    const adapter=await navigator.gpu?.requestAdapter();
    if(!adapter) throw Error('WebGPU is unavailable. Open this viewer on localhost or HTTPS in a WebGPU browser with hardware acceleration enabled.');
    const device=await adapter.requestDevice();
    device.addEventListener('uncapturederror',e=>failure(e.error));
    device.lost.then(info=>failure(Error('WebGPU device lost. Reload to resume. '+info.message)));
    const sim=await simulation(device);
    const {rows}=await opticsData();
    let tree,currentLine,currentMaps;
    const display=await renderer(device,sim,materials,k=>tree?.reveal(k));
    const waves=waveView(device,sim,makePlot,sizeStrip);
    let config,mode='adaptive',sigma=1.5,paused=false,revision=0,applied=-1;
    let dirty=true,busy=false,scheduled=0,changed=0;
    let latest=null,waiting=null,notify=()=>{},automatic=true,staged=false,launches=0;
    let recolor=false,wavePending=false;
    let continuous=-1;
    function keep(k,on) {
        if(on && (staged || applied!==revision || tree.scan.running || waiting)) return;
        if(!on && k!==continuous) return;
        continuous=on?k:-1;
        request();
    }
    const colors=colorControls(()=>{tree?.scan.stop();recolor=true;request();},
        ()=>{tree?.scan.stop();dirty=true;request();});
    // Redraw directly from the existing atlas, even when paused or complete.
    theme.addEventListener('click',()=>display.draw());
    background.addEventListener('change',()=>{
        colors.redrawPlots();
        display.draw(true);
    });
    function request() {
        if(!config || config.layout || staged || busy || !$('error').hidden) return;
        const run=()=>{
            scheduled=0;
            const current=revision;
            if(!config.layout && !staged) work().catch(error=>{
                busy=false;
                if(current!==revision) return request();
                cancel(error);
                tree.scan.stop(error.message);
                failure(error);
            });
        };
        // Animation frames may be suspended in a background tab. An explicit
        // measurement still needs to complete when the user switches to Python.
        if(waiting) {
            if(scheduled) cancelAnimationFrame(scheduled);
            run();
        } else if(!scheduled && !document.hidden) scheduled=requestAnimationFrame(run);
    }
    function cancel(error=Error('Superseded by a beamline change')) {
        waiting?.reject(error);
        waiting=null;
    }
    function change(scanning=false,force=false,rays=0) {
        cancel();
        continuous=-1;
        waves.invalidate(config);
        wavePending=false;
        if(config.magnet?.undulator || config.steps?.some(n=>n.emission?.magnet?.undulator)) {
            $('error').hidden=true;
            $('restart').disabled=false;
        }
        if(!scanning) tree.scan.stop();
        launches=scanning?tree.scan.rays:rays;
        staged=!automatic && !force && !scanning;
        latest=null;
        colors.clear(true);
        recolor=false;
        revision++;
        $('status').textContent=staged?'Pending':'Surveying';
        $('status').dataset.idle=staged;
        $('progress').value=0;
        $('toggle').disabled=true;
        changed=performance.now();
        notify();
        request();
    }
    let original,link;
    function reset(project,params,path=0) {
        resetPlots();
        cancel();
        link=new Settings(params);
        const picker=$('sourcePath'),paths=project.sourcePaths||[];
        link.field('source',()=>path?paths[path-1].xml[0].id:'',value=>{
            if(!value) return;
            path=paths.findIndex(({xml})=>[xml[0].id,xml[0].name].includes(value))+1;
            if(!path) throw Error('Unknown beam path “'+value+'”.');
        },undefined,'');
        $('pathPicker').hidden=!paths.length;
        picker.replaceChildren(new Option(project.layout?'Full layout':'All sources','0'),...paths.map(({xml},i)=>
            new Option(xml[0].name+' → '+xml.at(-1).name,String(i+1))));
        picker.value=String(path);
        picker.onchange=()=>reset(project,undefined,Number(picker.value));
        const scene=path?paths[path-1]:project;
        $('error').hidden=true;
        automatic=true;
        staged=false;
        latest=null;
        tree?.scan.dispose();
        original=()=>reset(project,undefined,path);
        config={...scene};
        if(path) config.pathName=scene.name+'#'+scene.xml[0].id;
        if(scene.steps) config.steps=structuredClone(scene.steps);
        if(scene.magnet) config.magnet=structuredClone(scene.magnet);
        if(scene.figures) config.figures=structuredClone(scene.figures);
        currentLine=currentMaps=null;
        applied=-1;
        document.body.classList.toggle('layout',!!config.layout);
        document.querySelector('aside').scrollTop=0;
        colors.reset(config.name);
        const outputs=detectors(config.steps||[]),detector=$('detector');
        detector.parentElement.hidden=outputs.length<2;
        detector.replaceChildren(...outputs.map(k=>new Option(config.steps[k].name,String(k))));
        if(outputs.length) link.field('detector',()=>config.steps[config.detector??outputs.at(-1)].name,value=>{
            config.detector=outputs.find(k=>config.steps[k].name===value);
            if(config.detector==null) throw Error('Unknown detector “'+value+'”.');
        });
        function selectDetector() {
            const steps=config.steps||[];
            colors.reference(referenceName(steps[referenceIndex(steps,config.detector)]));
            if(outputs.length) detector.value=String(config.detector??outputs.at(-1));
        }
        selectDetector();
        detector.onchange=()=>{
            config.detector=Number(detector.value);
            if(['mx','my','sx','sz'].includes(colors.axis)) colors.clear();
            selectDetector();
            change();
        };
        if(config.widths) config.widths=config.widths.slice();
        plots.forEach(plot=>plot.classList.remove('expanded'));
        $('plots').scrollLeft=0;
        paused=false;
        display.resetView(link);
        const sync=[];
        let restoring=true;
        tree=inspector(config,rows,dispatch,scanning=>{
            if(restoring) return;
            sync.forEach(show=>show());
            change(scanning);
        },key=>{
            if(restoring) return;
            notify();
            if(!currentLine) return;
            if(key==='mesh') display.update(config,currentMaps,currentLine);
            if(key==='surface') display.shadows();
            display.redraw();
        },display.centerElement,()=>{notify();request();});
        link.elements(tree,config);
        restoring=false;
        if(config.layout && $('viewport').classList.contains('folded')) $('foldScene').click();
        if(config.layout) {
            waves.reset(config);
            revision++;
            const nodes=config.layout;
            const line={nodes,count:nodes.length,screen:nodes.length-1,start:[0,0,0],xmlSteps:true};
            currentLine=line;
            display.update(config,null,line);
            display.draw();
            $('status').textContent='Layout only';
            $('status').dataset.idle=true;
            $('total').textContent=nodes.length+' elements';
            notify();
            return;
        }
        parameters(config,()=>{tree.sync();change();},sync,link);
        waves.reset(config,link);
        colors.configure(link);
        link.field('smooth',()=>mode,setSmoothing,v=>buttons.some(b=>b.dataset.mode===v),'adaptive');
        link.field('blur',()=>sigma,v=>{showBlur(v);sigma=v;},v=>v>=.1 && v<=4,1.5);
        $('restart').disabled=false;
        change();
    }
    function dispatch(message,scanning=false) {
        validate(message);
        const {command,kwargs={}}=message;
        if(command==='modify') return tree.modify({...message,kwargs},scanning);
        if(command==='reset') return original();
        if(config.layout) throw Error('Propagation unavailable for a schematic layout');
        if(command==='run_once') {
            const {rays=16*batch,histogram=false}=kwargs;
            if(!Number.isInteger(rays) || rays<batch || rays>64*batch || rays%batch)
                throw Error('rays must be a multiple of '+batch+' up to '+64*batch);
            if(typeof histogram!=='boolean') throw Error('histogram must be boolean');
            paused=true;
            return change(false,true,rays);
        }
        if(command==='auto_update') {
            if(![false,true,0,1].includes(kwargs.value)) throw Error('Expected auto_update value 0 or 1');
            automatic=!!kwargs.value;
            if(automatic && (staged || kwargs.clear_beams)) return change();
            notify();
            return;
        }
        tree.scan.stop();
        paused=command==='pause';
        if(paused) continuous=-1;
        if(command==='restart' || (!paused && staged)) return change(false,true);
        if(!paused && sim.canExtend) sim.extend();
        else if(!paused && sim.done) return change(false,true);
        notify();
        request();
    }
    function beamline() {
        const items=tree.describe();
        return {scene:config.name,revision,layoutOnly:!!config.layout,paused,
            auto_update:automatic,staged,scanning:tree.scan.running,
            elements:items.filter(e=>!e.mounts),stages:items.filter(e=>e.mounts)};
    }
    async function execute(message) {
        if(!$('error').hidden) throw Error($('error').textContent);
        const before=revision;
        dispatch(message);
        if(revision!==before && !staged && !config.layout) {
            return new Promise((resolve,reject)=>{
                waiting={resolve,reject,histogram:message.kwargs?.histogram};
                request();
            });
        }
        return {revision,paused,staged};
    }
    $('reset').onclick=()=>dispatch({command:'reset'});
    $('restart').onclick=()=>dispatch({command:'restart'});
    $('toggle').onclick=()=>dispatch({command:sim.done||paused?'resume':'pause'});

    document.addEventListener('visibilitychange',request);
    const showBlur=slider($('fixed'),'blur','Kernel σ',sigma,0.1,4,0.1,'bins',val=>{
        sigma=val; dirty=true; request();
    });
    const buttons=[...$('mode').children];
    function setSmoothing(value) {
        mode=value;
        for(const b of buttons) b.setAttribute('aria-pressed',String(b.dataset.mode===mode));
        $('fixed').hidden=mode!=='fixed';
    }
    for (const button of buttons) button.onclick=()=>{
        setSmoothing(button.dataset.mode);
        dirty=true;
        request();
    };
    function status() {
        if(applied!==revision) return;
        $('toggle').disabled=tree.scan.running;
        const done=sim.done;
        $('status').textContent=tree.scan.running?(tree.scan.paused?'Scan paused':'Scanning'):sim.remaining?'Recoloring '+Math.floor(100*(1-sim.remaining/sim.rays))+'%':
            sim.converged?'Converged':
            done?'Ray limit':paused?'Paused':'Refining';
        $('status').dataset.idle=paused||done;
        $('total').textContent=sim.rays.toLocaleString('en-US')+(sim.streams.length>1?' rays/source':' rays');
        $('toggle').textContent=sim.canExtend?'Continue':done?'Replay':paused?'Resume':'Pause';
        $('toggle').title=sim.canExtend?'Keep frozen maps and increase the launch limit fourfold':'';
    }
    function metrics(result) {
        const {accepted,launches,sigmas,quality}=result;
        colors.update(result);
        const {screen}=sim.line;
        const active=quality.filter(m=>!m.skip);
        const percent=m=>m.stop?'Frozen':m.progress>0 && m.progress<.01?'<1%':Math.floor(100*m.progress)+'%';
        const fmt=n=>n.toLocaleString('en-US');
        $('progress').value=active.reduce((sum,m)=>sum+m.progress,0)/active.length;
        $('frozen').textContent=active.filter(m=>m.stop).length+' / '+active.length+' frozen';
        $('frozen').title='All footprints and both caustic maps · X '+percent(quality.at(-2))+
            ' · Z '+percent(quality.at(-1));
        const weighted=sim.line.weightFrom<sim.line.count;
        const flux=k=>{
            const rate=100*quality[k].visiblePower/launches[k];
            return (rate>0 && rate<10?rate.toPrecision(3):rate.toFixed(1))+'%';
        };
        $('transmission').textContent=flux(screen)+(weighted?' screen flux':' in screen map');
        $('transmission').title='Visible intensity in '+sim.line.nodes[screen].name+
            ' as a fraction of rays launched by '+sim.line.nodes[sim.line.nodes[screen].sourceIndex].name;
        $('sigma').textContent=mode==='raw'?(weighted?'Unfiltered intensity':'Unfiltered counts'):
            'Screen σ = '+sigmas[screen].toFixed(2)+' bins';
        plots.forEach((plot,k)=>{
            if(plot.hidden) return;
            plot.querySelector('.plot').classList.toggle('empty',quality[k].visiblePower===0);
            plot.querySelector('.meta span:last-child').textContent='σ '+sigmas[k].toFixed(2);
            const m=quality[k];
            plot.dataset.frozen=!!m.stop;
            plot.style.setProperty('--complete',100*m.progress+'%');
            plot.querySelector('.quality span').textContent=fmt(accepted[k])+(accepted[k]===1?' hit':' hits');
            plot.querySelector('.quality b').textContent=percent(m);
            const limit=sim.done && !sim.canExtend && !m.stop;
            plotMetrics(plot,m,colors.colorKey,result.changed.includes(k),{
                continuous:k===sim.held,catchUp:sim.catchUp,limit,
                get disabled(){return tree.scan.running || staged || limit;}
            });
            plot.title=fmt(accepted[k])+' visible hits from '+fmt(launches[k])+' launches'+
                (weighted?'\n'+flux(k)+' of launched flux · '+fmt(Math.round(m.visibleEffective))+' effective hits':'')+
                '\n'+fmt(m.hits)+' unfiltered hits · Target ≥ '+fmt(m.goal)+(weighted?' effective':'')+
                '\n'+(m.stop?'Frozen at '+fmt(m.stop)+' launches':
                    (sim.done?'Ray limit reached · ':'')+Math.min(m.stable,2)+' / 2 stable intervals')+
                '\nClick to enlarge';
        });
    }
    // Limit outstanding GPU work to one group. Coalesce slider events and
    // discard a stale pilot before presenting any of its statistics.
    async function work() {
        busy=true;
        const current=revision;
        if(applied===current && sim.held!==continuous) {
            sim.keep(continuous);
            dirty=true;
        }
        if(continuous>=0 && sim.canExtend) sim.extend();
        if(applied!==current) {
            const maps=await sim.reset(config,colors.axis,colors.selection);
            if(current===revision && launches>sim.rays) await sim.advance(launches-sim.rays);
            if(current===revision) {
                currentLine=sim.line;
                currentMaps=maps;
                tree.sync(sim.line);
                display.update(config,maps,sim.line);
                ranges(maps,sim.line,display,sim,keep);
                if(config.jj && applied<0) bar.scrollLeft=bar.scrollWidth;
                if(!recolor) colors.setLimits(sim.limits,sim.selection);
                applied=current;
                wavePending=true;
                dirty=true;
            }
        } else if(recolor) {
            sim.recolor(colors.axis,colors.selection);
            colors.setLimits(sim.limits,sim.selection);
            recolor=false;
            dirty=true;
        } else if(sim.remaining) {
            await sim.advance((sim.rays>target?64:16)*batch);
            dirty=true;
        } else if(!dirty && tree.scan.more) {
            await sim.advance(tree.scan.more);
            dirty=true;
        } else if(!dirty && !tree.scan.running && (!paused || continuous>=0) && !sim.done && performance.now()-changed>=200) {
            // With fewer active maps amortize the readback over larger batches.
            await sim.advance((sim.rays>=target?64:sim.rays>=target/4?16:4)*batch);
            dirty=true;
        }
        // Keep the last resolved texture visible during a range replay.
        // Full color-axis changes never enter the replay path.
        if(current===revision && dirty && !recolor && !sim.remaining) {
            dirty=false;
            const result=await sim.resolve(mode,sigma,colors.intensity,tree.scan.monitors);
            if(current===revision && !dirty && !recolor) {
                if(sim.held>=0 && sim.done) {
                    if(sim.canExtend) sim.extend();
                    else {continuous=-1;sim.keep(-1);}
                }
                metrics(result);
                display.draw(result.changed);
                latest=summary(result,sim.line,revision);
                notify();
                if(waiting) {
                    const measured=structuredClone(latest);
                    if(waiting.histogram) measured.histogram=await sim.screenHistogram();
                    if(current===revision) {
                        waiting.resolve(measured);
                        waiting=null;
                    }
                }
                if(current===revision) tree.scan.sample(result,sim.line,sim.done);
            }
        }
        // Defer Kirchhoff propagation until a scan settles on one frame.
        if(wavePending && current===revision && !tree.scan.running) {
            wavePending=false;
            waves.aligned(config,sim.line,currentMaps);
        }
        status();
        busy=false;
        if(waiting || applied!==revision || dirty || recolor || sim.remaining || tree.scan.more || sim.held!==continuous) request();
        else if(!tree.scan.running && (!paused || continuous>=0) && !sim.done) setTimeout(request,85);
    }
    await library(models,reset,preference,()=>link.snapshot());
    if(tree) {
        window.webGlow=commandInterface(beamline,()=>latest,execute);
        notify=connect(window.webGlow);
        return window.webGlow;
    }
}

function failure(e) {
    $('error').hidden=false;
    $('error').textContent=e.message;
    $('status').textContent='Stopped';
    $('toggle').disabled=$('restart').disabled=true;
    console.error(e);
}
// A same-origin manual can await readiness after its iframe's load event.
window.webGlowReady=start();
window.webGlowReady.catch(failure);
