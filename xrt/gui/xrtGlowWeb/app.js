import {batch,target,simulation} from './simulation.js';
import {maxElements,maxMaps} from './propagation.js';
import {renderer} from './renderer.js';
import {colorControls,energyControls} from './colorControls.js';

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

const plots=Array.from({length:maxElements},()=>{
    const label=document.createElement('span');
    label.className='label';
    $('labels').append(label);
    const plot=document.createElement('article');
    plot.hidden=true;
    plot.innerHTML='<div class="plotTitle"><strong></strong><span></span></div>'+
        '<div class="plot" tabindex="0" role="button"><canvas></canvas></div>'+
        '<div class="quality"><span></span><b></b></div>'+
        '<div class="meta"><span></span><span></span></div>';
    $('plots').append(plot);
    const panel=plot.querySelector('.plot');
    // Focusing the sticky screen can scroll the strip to its logical end.
    // Keep the same upstream plots in view when the overlay closes.
    let scroll;
    panel.onpointerdown=()=>{if(!plot.classList.contains('expanded')) scroll=bar.scrollLeft;};
    panel.onclick=()=>{
        if(plot.classList.toggle('expanded')) {
            plot.dataset.scroll=scroll??bar.scrollLeft;
            scroll=undefined;
        } else bar.scrollLeft=+plot.dataset.scroll;
    };
    panel.onkeydown=e=>{
        if(e.key==='Enter'||e.key===' ') {e.preventDefault();panel.click();}
    };
    return plot;
});
const bar=$('plots');
function scrollButtons() {
    $('prevPlot').disabled=bar.scrollLeft<1;
    $('nextPlot').disabled=bar.scrollLeft+bar.clientWidth>=bar.scrollWidth-1;
}
function sizeStrip() {
    const gap=parseFloat(getComputedStyle(bar).columnGap);
    const slots=Math.max(3,Math.floor((bar.clientWidth+gap)/(185+gap)));
    const scroll=matchMedia('(min-width:921px)').matches && plots.filter(p=>!p.hidden).length>slots;
    const step=(bar.clientWidth+gap)/slots;
    bar.classList.toggle('scrollable',scroll);
    $('plotScroll').hidden=!scroll;
    bar.style.setProperty('--slot',step-gap+'px');
    bar.style.setProperty('--step',step+'px');
    function shift(direction) {
        const index=Math.round(bar.scrollLeft/step)+direction;
        bar.scrollTo({left:index*step,behavior:'smooth'});
    }
    $('prevPlot').onclick=()=>shift(-1);
    $('nextPlot').onclick=()=>shift(1);
    scrollButtons();
}
new ResizeObserver(sizeStrip).observe(bar);
bar.onscroll=scrollButtons;
// Retain native trackpad, scrollbar and keyboard scrolling. Translate a
// vertical mouse wheel only when the strip can move in that direction.
bar.addEventListener('wheel',e=>{
    if(e.ctrlKey || e.shiftKey || e.deltaX || bar.querySelector('.expanded')) return;
    const before=bar.scrollLeft;
    bar.scrollLeft+=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?bar.clientWidth:1);
    if(before!==bar.scrollLeft) e.preventDefault();
},{passive:false});
document.addEventListener('keydown',e=>{
    if(e.key==='Escape') bar.querySelector('.expanded .plot')?.click();
});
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
        field.value=+val.toFixed(4);
        rail.value=val;
        rail.style.setProperty('--pct',100*(val-min)/(max-min)+'%');
    }
    rail.oninput=()=>{show(+rail.value);change(+rail.value);};
    field.onchange=()=>{
        show(field.value===''?Number(rail.value):Number(field.value));
        change(+field.value);
    };
    field.onkeydown=e=>{if(e.key==='Enter') field.blur();};
    root.append(pair,rail);
    show(value);
}
function jjControls(root,p,update) {
    const bounds=p.steps.at(-2).bounds;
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
        preset.value=!p.jj?'':x===z && [20,100].includes(x)?String(x):'custom';
        fields[0].value=x;
        fields[1].value=z;
    }
    function apply(values) {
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
}

function parameters(p,update) {
    const root=$('controls');
    root.replaceChildren();
    function group(name,fields) {
        const section=document.createElement('div');
        section.className='group';
        section.innerHTML='<h3>'+name+'</h3>';
        for(const [key,label,min,max,step,unit] of fields) {
            slider(section,key,label,p[key],min,max,step,unit,val=>{p[key]=val;update();});
        }
        root.append(section);
    }
    const mode=$('materialMode');
    const materials=new Set();
    for(const {kind,optical:o,thickness} of p.steps||[]) {
        if(!o) continue;
        if(o.coating) materials.add(o.coating.element+'/'+o.substrate.element);
        else if(o.hkl) materials.add('Si('+o.hkl.join('')+')');
        else if(kind==='slit') materials.add(o.element+' '+thickness*1000+' µm');
        else materials.add(o.element);
    }
    $('materialOption').hidden=!materials.size;
    mode.checked=materials.size>0 && p.materials!==false;
    $('preview').hidden=!p.parts && !p.magnet;
    function describe() {
        const optics=mode.checked?[...materials].join(' · '):'Geometric propagation';
        if(p.parts) $('preview').textContent=p.stages+' fixed stages · '+optics;
        else if(p.magnet) $('preview').textContent=(p.steps?optics:'Bending magnet · Figure errors omitted')+
            ' · '+p.energies.join('–')+'\u00a0eV';
        if($('channel')) $('channel').textContent='Aligned at '+p.steps.find(n=>n.bragg).energy+' eV · '+
            (mode.checked?'Two symmetric Bragg reflections':'Specular reflections only');
    }
    mode.onchange=()=>{p.materials=mode.checked;describe();update();};
    describe();
    if(p.parts) {
        group('Geometric source',[]);
        const section=root.lastElementChild;
        p.profiles.forEach((profile,i)=>{
            if(!profile) return;
            const unit=i<2?'µm':'mrad',axis=['X','Z','X′','Z′'][i];
            const label=axis+(profile==='flat'?' full width':' RMS');
            slider(section,'width'+i,label,p.widths[i]*1000,0,i<2?5000:5,i<2?1:.001,unit,
                val=>{p.widths[i]=val/1000;update();});
        });
        slider(section,'angleX','X′ offset',0,-10,10,.01,'mrad',val=>{p.angleX=val;update();});
        energyControls(section,p,update);
        return;
    }
    if(p.magnet) {
        const m=p.magnet;
        group(m.K?'Wiggler · '+m.periods+' × '+m.period+' mm':'Bending magnet',[
            m.K?['strength','K',10,60,.1,'']:['strength','Field',.4,2.5,.01,'T'],
            ['xPrimeMax','X′ half-angle',.02,1.5,.001,'mrad'],
            ['zPrimeMax','Z′ half-angle',.02,1,.001,'mrad']
        ]);
    } else {
        group('Geometric source',[
            ['size','RMS width',10,350,1,'µm'],
            ['divergence','RMS divergence',.02,.7,.01,'mrad']
        ]);
        energyControls(root.lastElementChild,p,update);
    }
    if(p.steps) {
        jjControls(root,p,update);
        group('Si(220) channel cut',[]);
        const section=root.lastElementChild;
        const info=document.createElement('p');
        info.id='channel';
        section.append(info);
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

function ranges(maps,line) {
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
        text.title=(node.kind==='mirror'?'Y × X':'X × Z')+' · full span, centered at '+
            (+cx.toPrecision(4))+', '+(+cy.toPrecision(4))+' mm';
    });
    sizeStrip();
}

async function start() {
    const [traced,{materials,models}]=await Promise.all(['scenes','assemblies'].map(async name=>
        (await fetch('./'+name+'.json')).json()));
    const scenes=[...traced,...models];
    for(const [label,entries] of [['Beamlines',traced],['Kinematics',models]]) {
        const group=document.createElement('optgroup');
        group.label=label;
        for(const s of entries) group.append(new Option(s.name,s.name));
        $('scene').append(group);
    }
    const [initial,options]=location.hash.slice(1).split('?');
    let opening=Number(new URLSearchParams(options).get('jj'));
    if(scenes.some(s=>s.name===initial)) $('scene').value=initial;
    const adapter=await navigator.gpu?.requestAdapter();
    if(!adapter) throw Error('WebGPU is unavailable. Open this viewer on localhost or HTTPS in a WebGPU browser with hardware acceleration enabled.');
    const device=await adapter.requestDevice();
    device.addEventListener('uncapturederror',e=>failure(e.error));
    device.lost.then(info=>failure(Error('WebGPU device lost. Reload to resume. '+info.message)));
    const sim=await simulation(device);
    const display=await renderer(device,sim,materials);
    let config,mode='adaptive',sigma=1.5,paused=false,revision=0,applied=-1;
    let dirty=true,busy=false,scheduled=false,changed=0;
    let recolor=false;
    const colors=colorControls(()=>{recolor=true;request();},()=>{dirty=true;request();});
    // Redraw directly from the existing atlas, even when paused or complete.
    theme.addEventListener('click',()=>display.draw());
    background.addEventListener('change',()=>{
        colors.redrawPlots();
        display.draw(true);
    });
    function request() {
        if(busy || scheduled || document.hidden || !$('error').hidden) return;
        scheduled=true;
        requestAnimationFrame(()=>{
            scheduled=false;
            work().catch(failure);
        });
    }
    function change() {
        colors.clear(true);
        recolor=false;
        revision++;
        $('status').textContent='Surveying';
        $('status').dataset.idle=false;
        $('progress').value=0;
        $('toggle').disabled=true;
        changed=performance.now();
        request();
    }
    function reset() {
        config={...scenes[$('scene').selectedIndex]};
        colors.clear();
        if(config.widths) config.widths=config.widths.slice();
        if(config.name==='BioXAS_Main.xml' && Number.isInteger(opening) && opening>=1 && opening<=400)
            config.jj=[opening,opening];
        opening=0;
        parameters(config,change);
        plots.forEach(plot=>plot.classList.remove('expanded'));
        $('plots').scrollLeft=0;
        paused=false;
        display.resetView();
        change();
    }
    $('scene').onchange=$('reset').onclick=reset;
    $('restart').onclick=()=>{paused=false;change();};
    $('toggle').onclick=()=>{
        if(sim.canExtend) {sim.extend();paused=false;request();}
        else if(sim.done) {paused=false;change();}
        else {paused=!paused;request();}
    };
    $('toggle').disabled=$('restart').disabled=false;
    document.addEventListener('visibilitychange',request);
    slider($('fixed'),'blur','Kernel σ',sigma,0.1,4,0.1,'bins',val=>{
        sigma=val; dirty=true; request();
    });
    const buttons=[...$('mode').children];
    for (const button of buttons) button.onclick=()=>{
        mode=button.dataset.mode;
        for(const b of buttons) b.setAttribute('aria-pressed',String(b===button));
        $('fixed').hidden=mode!=='fixed';
        dirty=true;
        request();
    };
    function status() {
        if(applied!==revision) return;
        $('toggle').disabled=false;
        const done=sim.done;
        $('status').textContent=sim.remaining?'Recoloring '+Math.floor(100*(1-sim.remaining/sim.rays))+'%':
            sim.converged?'Converged':
            done?'Ray limit':paused?'Paused':'Refining';
        $('status').dataset.idle=paused||done;
        $('total').textContent=sim.rays.toLocaleString('en-US')+' rays';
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
        $('transmission').title='Visible intensity in the screen map as a fraction of all launched rays';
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
        if(applied!==current) {
            const maps=await sim.reset(config,colors.axis,colors.selection);
            if(current===revision) {
                display.update(config,maps,sim.line);
                ranges(maps,sim.line);
                if(config.jj && applied<0) bar.scrollLeft=bar.scrollWidth;
                if(!recolor) colors.setLimits(sim.limits,sim.selection);
                applied=current;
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
        } else if(!dirty && !paused && !sim.done && performance.now()-changed>=200) {
            // With fewer active maps amortize the readback over larger batches.
            await sim.advance((sim.rays>=target?64:sim.rays>=target/4?16:4)*batch);
            dirty=true;
        }
        // Keep the last resolved texture visible during a range replay.
        // Full color-axis changes never enter the replay path.
        if(current===revision && dirty && !recolor && !sim.remaining) {
            dirty=false;
            const result=await sim.resolve(mode,sigma,colors.intensity);
            if(current===revision && !dirty && !recolor) {
                metrics(result);
                display.draw(result.changed);
            }
        }
        status();
        busy=false;
        if(applied!==revision || dirty || recolor || sim.remaining) request();
        else if(!paused && !sim.done) setTimeout(request,85);
    }
    reset();
}

function failure(e) {
    $('error').hidden=false;
    $('error').textContent=e.message;
    $('status').textContent='Stopped';
    $('toggle').disabled=$('restart').disabled=true;
    console.error(e);
}
start().catch(failure);
