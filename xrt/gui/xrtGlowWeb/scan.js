import {batch} from './simulation.js';
import {compileScan,measurement,quantities,recipe,readRecipe} from './scanPlan.js';

const $=id=>document.getElementById('scan'+id);
const fmt=n=>n==null?'—':String(+n.toPrecision(7));
const number=n=>n.toLocaleString('en-US');
const defaultHits=2048;
const budgets=[1,4,16,64,256,1024].map(n=>n*batch);

function download(name,text,type) {
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([text],{type}));
    a.download=name;
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}

function preferred(parameters) {
    return parameters.find(p=>['position','pitch','bragg.energy','blades.left'].includes(p.field.path))||parameters[0];
}

function select(el,options,selected) {
    el.replaceChildren(...options.map(([id,text])=>new Option(text,id)));
    el.value=selected;
}

function bounds({field}) {
    const v=field.get(),[min,max]=field.limits();
    const delta=field.span??(field.path==='position'?
        Math.min((max-min)/20,field.unit==='eV'?2:.05):Math.max(Math.abs(v)*.2,.001));
    return [Math.max(min,v-delta),Math.min(max,v+delta)].map(v=>v===min||v===max?v:+fmt(v));
}

// One panel and one scan per beamline. The renderer calls sample only
// after resolving the current revision, never from a playback timer.
export function scanPanel(p,line,elements,prepare,wake) {
    const panel=$('Panel'),open=document.getElementById('openScan');
    const parameters=[],tracks=[],monitors=[];
    const samples=[];
    let active,plan,position=-1,folded=false,disposed=false;
    const names=line.nodes.map(n=>n.name);
    const maps=line.nodes.flatMap((n,i)=>n.kind==='skip'?[]:[[i,n.name]]);
    const detector=()=>p.detector??line.screen;
    const status=text=>{$('Status').textContent=text;};
    function attempt(fn) {
        try {fn();} catch(error) {status(error.message);}
    }
    function lock() {
        for(const item of panel.querySelectorAll('#scanTracks :is(input,select,button),#scanMonitors :is(select,button),'+
            '#scanLoad,#scanAdd,#scanPoints,#scanMonitor,#scanMode,#scanHits,#scanRays,#scanRun')) item.disabled=!!active;
        $('Rays').disabled=!!active || $('Mode').value==='preview';
        $('Pause').disabled=$('Stop').disabled=!active;
        $('Pause').textContent=active?.paused?'Resume':'Pause';
        $('Restore').disabled=!!active || !plan;
        $('CSV').disabled=!samples.length;
        $('Seek').hidden=!!active || !samples.length;
        $('Add').disabled=!!active || tracks.length===parameters.length;
        panel.dataset.running=!!active;
    }
    function clear() {
        samples.length=0;
        position=-1;
        plan=null;
        for(const monitor of monitors) monitor.clear();
        $('Readout').textContent='';
        status('');
        lock();
    }
    function stop(message) {
        if(!active) return;
        active=null;
        $('Cursor').max=samples.length;
        describe(position);
        status(message||'Stopped · '+samples.length+' / '+plan.frames.length);
        lock();
        wake();
    }
    function show(visible) {
        if(visible===!panel.hidden) return;
        panel.hidden=!visible;
        open.setAttribute('aria-expanded',visible);
        const rays=document.getElementById('foldRays');
        if(visible) {
            folded=rays.getAttribute('aria-expanded')==='true';
            if(folded) rays.click();
            if(!tracks.length) defaults();
            if(matchMedia('(max-width:920px)').matches) panel.scrollIntoView({block:'start'});
        } else {
            stop();
            if(folded && rays.getAttribute('aria-expanded')==='false') rays.click();
        }
    }
    function addTrack(parameter,from,to) {
        const row=document.createElement('div');
        row.className='scanTracks';
        row.innerHTML='<select aria-label="Scan parameter"></select>'+
            '<input type="number" required step="any" aria-label="From">'+
            '<input type="number" required step="any" aria-label="To">'+
            '<button aria-label="Remove parameter">×</button>';
        const picker=row.querySelector('select'),[a,b]=row.querySelectorAll('input');
        // Store endpoints in the motor's original unit. Reformatting a track
        // never changes the physical trajectory, including after a scan.
        const track={get parameter(){return parameters[+picker.value];},refresh};
        function refresh(stage) {
            if(stage) parameters.forEach((item,i)=>{
                if(item.element.stage===stage) picker.options[i].text=item.label;
            });
            const p=track.parameter;
            picker.title=p.label;
            if(stage && p.element.stage!==stage) return;
            for(const [input,key] of [[a,'from'],[b,'to']]) {
                const v=track[key];
                input.value=Number.isFinite(v)?p.element.stage?.display.value(v)??v:'';
            }
        }
        select(picker,parameters.map((item,i)=>[i,item.label]),parameters.indexOf(parameter));
        function range() {
            [track.from,track.to]=bounds(track.parameter);
            refresh();
            clear();
        }
        tracks.push(track);
        $('Tracks').append(row);
        picker.onchange=range;
        for(const [input,key] of [[a,'from'],[b,'to']]) input.oninput=()=>{
            const v=input.valueAsNumber,display=track.parameter.element.stage?.display;
            track[key]=display?display.toMotor(v):v;
            clear();
        };
        row.querySelector('button').onclick=()=>{
            tracks.splice(tracks.indexOf(track),1);
            row.remove();
            clear();
        };
        if(from==null) range();
        else {Object.assign(track,{from,to});refresh();clear();}
        return picker;
    }
    function unitsChanged(stage) {
        tracks.forEach(t=>t.refresh(stage));
        if(samples.length) {
            monitors.forEach((m,j)=>m.draw(j));
            describe(position);
        }
    }
    function describe(i) {
        const row=samples[i];
        $('Readout').textContent=row?number(row.rays)+' rays · '+row.values.map((v,j)=>{
            const p=tracks[j].parameter;
            return fmt(p.display(v))+' '+p.unit;
        }).join(' / '):'';
        monitors.forEach((m,j)=>m.read(i,row?.measurements[j]));
        if(row) $('Cursor').value=i+1;
        $('Seek').querySelector('output').textContent=row?(i+1)+' / '+samples.length:'—';
    }
    function seek(i) {
        if(active) return;
        attempt(()=>{
            plan.frames[i].apply(false);
            position=i;
            describe(i);
            status('Replaying point '+(i+1));
        });
    }
    function addMonitor(index=detector(),key='flux') {
        const card=document.createElement('div');
        card.className='scanChart';
        card.innerHTML='<div class="scanOptions"><select aria-label="Monitor"></select>'+
            '<select aria-label="Quantity"></select><output></output><button aria-label="Remove monitor">×</button></div>'+
            '<div class="scanGraph"><div class="scanTicks"><span></span><span></span><span></span></div>'+
            '<svg viewBox="0 0 320 92" preserveAspectRatio="none" role="group"></svg>'+
            '<div class="scanScale"><span></span><span></span><span></span></div></div>';
        const [map,quantity]=card.querySelectorAll('select'),value=card.querySelector('output');
        const [top,middle,bottom,left,axis,right]=card.querySelectorAll('span'),svg=card.querySelector('svg');
        select(map,maps,index);
        const m={get index(){return +map.value;},get key(){return quantity.value;},
            get label(){return names[m.index]+' · '+quantity.selectedOptions[0].text;},
            clear() {
                svg.replaceChildren();
                top.textContent=middle.textContent=bottom.textContent='';
                left.textContent=right.textContent=value.textContent='';
                axis.textContent='No measurements';
            },
            read(i,data) {
                value.textContent=data?fmt(data.value):'';
                value.title=data?fmt(data.effective)+' effective hits':'';
                svg.querySelector('.current')?.classList.remove('current');
                svg.querySelector('[data-point="'+i+'"]')?.classList.add('current');
            },
            draw(j) {
                const index=tracks.findIndex(t=>t.from!==t.to),track=tracks[index];
                const {unit,display}=track.parameter,start=display(track.from),end=display(track.to);
                left.textContent=fmt(start)+' '+unit;
                right.textContent=fmt(end)+' '+unit;
                const ys=samples.map(row=>row.measurements[j].value);
                const valid=ys.filter(Number.isFinite);
                const lo=Math.min(...valid),hi=Math.max(...valid);
                const tick=v=>String(+v.toPrecision(5));
                top.textContent=hi>lo?tick(hi):'';
                middle.textContent=valid.length?tick((lo+hi)/2):'';
                bottom.textContent=hi>lo?tick(lo):'';
                axis.textContent=valid.length?track.parameter.label:'No signal';
                svg.setAttribute('aria-label',m.label+' versus '+track.parameter.label);
                const path=document.createElementNS(svg.namespaceURI,'path');
                svg.replaceChildren(path);
                let d='',move=true;
                ys.forEach((y,i)=>{
                    // Equally spaced energies are not equally spaced angles.
                    const x=6+308*(display(samples[i].values[index])-start)/(end-start);
                    const h=y==null?86:hi===lo?46:83-74*(y-lo)/(hi-lo);
                    if(y!=null) d+=(move?'M':'L')+x+' '+h;
                    move=y==null;
                    const dot=document.createElementNS(svg.namespaceURI,'circle');
                    const row=samples[i],data=row.measurements[j];
                    dot.setAttribute('cx',x);
                    dot.setAttribute('cy',h);
                    dot.setAttribute('r',.1);
                    dot.style.strokeWidth=ys.length>80?'3px':'6px';
                    dot.dataset.point=i;
                    if(row.limited || y==null) dot.classList.add('limited');
                    const title=document.createElementNS(svg.namespaceURI,'title');
                    title.textContent='Point '+(i+1)+' · '+fmt(y)+' · '+fmt(data.effective)+' effective hits'+
                        (row.limited?' · ray limit':'');
                    dot.append(title);
                    svg.append(dot);
                });
                path.setAttribute('d',d);
            }};
        function options(selected) {
            select(quantity,Object.entries(quantities(line.nodes[m.index])),selected);
            clear();
        }
        map.onchange=()=>options('flux');
        quantity.onchange=clear;
        // Nearest point works even when hundreds of markers overlap.
        const nearest=e=>{
            const x=e.offsetX/svg.clientWidth*320;
            let closest=0,distance=Infinity;
            svg.querySelectorAll('circle').forEach((dot,i)=>{
                const d=Math.abs(dot.cx.baseVal.value-x);
                if(d<distance) {closest=i;distance=d;}
            });
            return closest;
        };
        svg.onpointermove=e=>{if(samples.length) describe(nearest(e));};
        svg.onpointerleave=()=>describe(position);
        svg.onclick=e=>{if(samples.length) seek(nearest(e));};
        card.querySelector('button').onclick=()=>{
            monitors.splice(monitors.indexOf(m),1);
            card.remove();
            clear();
        };
        monitors.push(m);
        $('Monitors').append(card);
        options(key);
    }
    function defaults() {
        const stage=name=>parameters.find(t=>t.element.stage && t.element.id===name);
        const dcm=parameters.find(t=>t.element.id==='SSRL_DCM' && t.field.path==='bragg.energy');
        if(p.name==='07_round_tripod.xml' && stage('Upstream__X') && stage('Upstream__X_2')) {
            for(const name of ['Upstream__X','Upstream__X_2']) addTrack(stage(name));
            if(!monitors.length) addMonitor(detector(),'global2');
        } else addTrack(dcm||preferred(parameters));
        if(!monitors.length) addMonitor();
    }

    function build() {
        if(!monitors.length) throw Error('Add a monitor.');
        for(const {parameter,from,to} of tracks) {
            const s=parameter.element.stage;
            if(s && [from,to].some(v=>!Number.isFinite(v)||v<s.min||v>s.max)) {
                const [lo,hi]=s.display.limits;
                throw Error(s.name+' position must be between '+lo+' and '+hi+' '+parameter.unit);
            }
        }
        if($('Mode').value==='adaptive' && !$('Hits').checkValidity())
            throw Error('Choose a positive whole number of effective hits up to '+number(budgets.at(-1))+'.');
        return compileScan(tracks,$('Points').valueAsNumber,prepare);
    }
    function startPoint() {
        active.measuring=true;
        plan.frames[samples.length].apply(true);
        status('Measuring '+(samples.length+1)+' / '+plan.frames.length);
    }
    function run() {
        const next=build();
        clear();
        plan=next;
        active={paused:false,delta:0,monitored:new Set(monitors.map(m=>m.index)),
            mode:$('Mode').value,budget:+$('Rays').value,goal:$('Hits').valueAsNumber};
        lock();
        startPoint();
    }
    function sample(result,aligned,done) {
        if(!active?.measuring) return;
        const measurements=monitors.map(m=>measurement(result,aligned,m));
        const limited=active.mode==='adaptive' && measurements.some(d=>d.effective<active.goal);
        const rays=result.rays;
        if(limited && !done && rays<active.budget) {
            active.delta=Math.min(rays,64*batch,active.budget-rays);
            status('Point '+(samples.length+1)+' · '+number(rays)+' rays');
            return;
        }
        active.delta=0;
        active.measuring=false;
        position=samples.length;
        samples.push({values:plan.frames[position].values,rays,measurements,limited});
        $('CSV').disabled=false;
        monitors.forEach((m,i)=>m.draw(i));
        describe(position);
        if(samples.length===plan.frames.length) {
            const low=samples.filter(s=>s.limited).length;
            stop(samples.length+' points'+(low?' · '+low+' at ray limit':' · Complete'));
        } else if(!active.paused) startPoint();
        else status('Paused · '+samples.length+' / '+plan.frames.length);
    }
    function modeChanged() {
        const adaptive=$('Mode').value==='adaptive';
        $('Budget').querySelector('span').textContent=adaptive?'Max rays':'Rays / point';
        $('Rays').value=$('Mode').value==='preview'?batch:adaptive?256*batch:16*batch;
        $('Rays').disabled=$('Mode').value==='preview';
        $('Target').hidden=!adaptive;
    }
    function save() {
        build();
        const data=recipe(tracks,$('Points').valueAsNumber,{mode:$('Mode').value,rays:+$('Rays').value,
            hits:$('Mode').value==='adaptive'?$('Hits').valueAsNumber:defaultHits,
            monitors:monitors.map(m=>({name:names[m.index],key:m.key}))});
        download('scan.json',JSON.stringify(data,null,2),'application/json');
    }
    function load(data) {
        const next=readRecipe(data,parameters);
        compileScan(next.tracks,next.frames,prepare);
        const {mode='fixed',rays=16*batch,hits=defaultHits,
            monitors:targets=[{name:names[detector()],key:'flux'}]}=next.webGlow||{};
        if(!['preview','fixed','adaptive'].includes(mode) || !budgets.includes(rays) ||
            !Number.isInteger(hits) || hits<1 || hits>budgets.at(-1) ||
            !Array.isArray(targets) || !targets.length) throw Error('Invalid acquisition settings.');
        for(const {name,key} of targets) {
            const node=line.nodes[names.indexOf(name)];
            if(!node || node.kind==='skip' || !Object.hasOwn(quantities(node),key)) throw Error('Unknown monitor '+name);
        }
        resetRows();
        for(const t of next.tracks) addTrack(t.parameter,t.from,t.to);
        for(const t of targets) addMonitor(names.indexOf(t.name),t.key);
        $('Points').value=next.frames;
        $('Mode').value=mode;
        $('Hits').value=hits;
        modeChanged();
        $('Rays').value=mode==='preview'?batch:rays;
        status('Recipe loaded');
    }
    function resetRows() {
        $('Tracks').replaceChildren();
        $('Monitors').replaceChildren();
        tracks.length=monitors.length=0;
        clear();
    }
    function csv() {
        const headers=['Point','Launched per source',...tracks.map(t=>t.parameter.label),
            ...monitors.flatMap(m=>[m.label,m.label+' effective hits']),'Ray limit'];
        const rows=[headers.map(text=>'"'+text.replace(/^([=+\-@])/,"'$1").replaceAll('"','""')+'"')];
        samples.forEach((s,i)=>rows.push([i+1,s.rays,...s.values.map((v,j)=>tracks[j].parameter.display(v)),
            ...s.measurements.flatMap(m=>[m.value,m.effective]),Number(s.limited)]));
        download('scan.csv',rows.map(row=>row.join(',')).join('\r\n'),'text/csv');
    }

    if(!p.layout) for(const element of elements) {
        const choices=element.fields.filter(f=>f.set && !f.integer && !f.text).map(field=>({
            element,field,
            display:element.stage?.display.toDisplay??(v=>v),
            get unit(){return element.stage?.display.unit??field.unit;},
            get label(){return (element.xml?.name||element.node.name)+' · '+field.label+
                (this.unit?' ('+this.unit+')':'');}
        }));
        if(!choices.length) continue;
        parameters.push(...choices);
        const button=document.createElement('button');
        button.className='scanOpen';
        button.textContent='Scan…';
        button.onclick=()=>{
            if(active) return;
            const parameter=preferred(choices);
            if(panel.hidden) resetRows();
            if(!tracks.some(t=>t.parameter===parameter)) addTrack(parameter);
            if(!monitors.length) addMonitor();
            show(true);
        };
        element.details.append(button);
    }
    open.hidden=!parameters.length;
    open.onclick=()=>show(panel.hidden);
    $('Close').onclick=()=>show(false);
    $('Run').onclick=()=>attempt(run);
    $('Stop').onclick=()=>stop();
    $('Pause').onclick=()=>{
        active.paused=!active.paused;
        lock();
        if(active.paused) status('Paused · '+samples.length+' / '+plan.frames.length);
        else if(!active.measuring) startPoint();
        wake();
    };
    $('Restore').onclick=()=>attempt(()=>{
        plan.restore();
        position=-1;
        describe(position);
        status('Initial settings restored');
    });
    $('Add').onclick=()=>{
        const unused=parameters.filter(t=>!tracks.some(s=>s.parameter===t));
        addTrack(preferred(unused)).focus();
    };
    $('Cursor').oninput=()=>seek($('Cursor').valueAsNumber-1);
    $('Monitor').onclick=()=>{
        const index=detector();
        const key=Object.keys(quantities(line.nodes[index])).find(key=>
            !monitors.some(m=>m.index===index && m.key===key));
        addMonitor(index,key);
        $('Monitors').scrollTop=$('Monitors').scrollHeight;
    };
    $('Points').value=11;
    $('Hits').value=defaultHits;
    $('Points').oninput=clear;
    select($('Rays'),budgets.map(n=>[n,number(n)]),16*batch);
    $('Mode').value='fixed';
    $('Mode').onchange=modeChanged;
    modeChanged();
    $('Load').onclick=()=>$('File').click();
    $('File').onchange=async()=>{
        const [file]=$('File').files;
        $('File').value='';
        if(!file) return;
        try {
            const text=await file.text();
            if(!disposed && !active) load(JSON.parse(text));
        } catch(error) {if(!disposed) status(error.message);}
    };
    $('Save').onclick=()=>attempt(save);
    $('CSV').onclick=csv;
    resetRows();
    return {stop,sample,unitsChanged,dispose(){disposed=true;show(false);resetRows();},
        get running(){return !!active;},get paused(){return !!active?.paused;},
        get rays(){return active?.mode==='fixed'?active.budget:batch;},
        get more(){return active && !active.paused?active.delta:0;},
        get monitors(){return active?.mode==='adaptive'?active.monitored:null;}};
}
