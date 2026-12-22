import {batch,target,simulation} from './simulation.js';
import {renderer} from './renderer.js';

const $=id=>document.getElementById(id);
const names=['Source','Slit','Toroidal mirror','Screen'];
const plots=names.map((title,k)=>{
    const plot=document.createElement('article');
    plot.innerHTML='<div class="plotTitle">'+title+'<span></span></div>'+
        '<div class="plot" tabindex="0" role="button" aria-label="Enlarge '+title+' footprint"><canvas></canvas></div>'+
        '<div class="meta"><span></span><span></span></div>';
    $('plots').append(plot);
    const panel=plot.querySelector('.plot');
    panel.onclick=()=>plot.classList.toggle('expanded');
    panel.onkeydown=e=>{
        if(e.key==='Enter'||e.key===' ') {e.preventDefault();panel.click();}
    };
    return plot;
});
document.addEventListener('keydown',e=>{
    if(e.key==='Escape') plots.forEach(plot=>plot.classList.remove('expanded'));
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
    group('Geometric source',[
        ['size','RMS width',10,350,1,'µm'],
        ['divergence','RMS divergence',.02,.7,.01,'mrad']
    ]);
    if(p.slitY) group('Rectangular slit',[
        ['width','Width',.05,4,.05,'mm'],['height','Height',.05,3,.05,'mm']
    ]);
    group('Toroidal mirror',[
        ['pitch','Pitch',...(p.slitY?[1,6,.01]:[60,110,.01]),'mrad'],
        ['sagittal','Sagittal radius',...(p.slitY?[6,30,.001]:[650,1800,.1]),'mm'],
        ['meridional','Meridional radius',...(p.slitY?[700,2400,.01]:[90,250,.01]),'m']
    ]);
    group('Screen',[['distance','From mirror',...(p.slitY?[1,6,.01]:[4,16,.01]),'m']]);
    $('preview').hidden=!!p.slitY;
}

function ranges(maps) {
    const length=x=>x>=1 ? +x.toFixed(2)+' mm' : +(1000*x).toFixed(1)+' µm';
    plots.forEach((plot,k)=>{
        const [x,y,nx,ny]=maps.subarray(k*4,k*4+4);
        plot.querySelector('.plotTitle span').textContent=nx+' × '+ny;
        const text=plot.querySelector('.meta span');
        text.textContent=length(2*x)+' × '+length(2*y);
        text.title=(k===2?'Y × X':'X × Z')+' · full plotted span';
    });
}

async function start() {
    const scenes=await (await fetch('./scenes.json')).json();
    for (const s of scenes) $('scene').add(new Option(s.name,s.name));
    const adapter=await navigator.gpu?.requestAdapter();
    if(!adapter) throw Error('WebGPU is unavailable. Open this viewer on localhost or HTTPS in a WebGPU browser with hardware acceleration enabled.');
    const device=await adapter.requestDevice();
    device.addEventListener('uncapturederror',e=>failure(e.error));
    device.lost.then(info=>failure(Error('WebGPU device lost. Reload to resume. '+info.message)));
    const sim=await simulation(device);
    const display=await renderer(device,sim);
    let config,mode='adaptive',sigma=1.5,paused=false,revision=0,applied=-1;
    let dirty=true,busy=false,scheduled=false,changed=0;
    function request() {
        if(busy || scheduled || document.hidden || !$('error').hidden) return;
        scheduled=true;
        requestAnimationFrame(()=>{
            scheduled=false;
            work().catch(failure);
        });
    }
    function change() {
        revision++;
        changed=performance.now();
        request();
    }
    function reset() {
        config={...scenes[$('scene').selectedIndex]};
        parameters(config,change);
        paused=false;
        display.resetView();
        change();
    }
    $('scene').onchange=$('reset').onclick=reset;
    $('restart').onclick=()=>{paused=false;change();};
    $('toggle').onclick=()=>{
        if (sim.rays===target) {paused=false;change();}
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
        const done=sim.rays>=target;
        $('status').textContent=done?'Complete':paused?'Paused':'Refining';
        $('status').dataset.idle=paused||done;
        $('total').textContent=sim.rays.toLocaleString('en-US')+' rays';
        $('toggle').textContent=done?'Replay':paused?'Resume':'Pause';
        $('progress').value=sim.rays/target;
    }
    function metrics(result) {
        const {accepted,rays,sigmas}=result;
        $('transmission').textContent=(100*accepted[3]/rays).toFixed(1)+'% in screen map';
        $('sigma').textContent=mode==='raw'?'Unfiltered counts':
            'Screen σ = '+sigmas[3].toFixed(2)+' bins';
        plots.forEach((plot,k)=>{
            plot.querySelector('.meta span:last-child').textContent='σ '+sigmas[k].toFixed(2);
            plot.title=accepted[k].toLocaleString('en-US')+' rays in map · Click to enlarge';
        });
    }
    // Limit outstanding GPU work to one group. Coalesce slider events and
    // discard a stale pilot before presenting any of its statistics.
    async function work() {
        busy=true;
        const current=revision;
        if(applied!==current) {
            const maps=await sim.reset(config);
            if(current===revision) {
                display.update(config,maps);
                ranges(maps);
                applied=current;
                dirty=true;
            }
        } else if(!dirty && !paused && sim.rays<target && performance.now()-changed>=200) {
            await sim.advance(Math.min(4*batch,target-sim.rays));
            dirty=true;
        }
        if(current===revision && dirty) {
            dirty=false;
            const result=await sim.resolve(mode,sigma);
            if(current===revision && !dirty) {
                metrics(result);
                display.draw(true);
            }
        }
        status();
        busy=false;
        if(applied!==revision || dirty) request();
        else if(!paused && sim.rays<target) setTimeout(request,85);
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
