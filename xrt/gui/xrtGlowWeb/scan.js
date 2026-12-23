import {batch} from './simulation.js';

// A short one-dimensional scan shares the interactive propagation queue.
// Advance only from a resolved screen, never from a timer or a stale pilot.
const rays=16*batch;
const fmt=n=>String(+n.toPrecision(8));

export function scanPanel() {
    let active;
    function stop() {
        if(active) active.finish();
        active=null;
    }
    function sample(percent) {
        if(active) active.sample(percent);
    }
    function attach(parent,fields,apply) {
        const section=document.createElement('div');
        section.className='scan';
        section.innerHTML='<button class="scanOpen" aria-expanded="false">Scan…</button>'+
            '<div hidden><select aria-label="Scan property"></select>'+
            '<div class="interval"><label>From<input type="number" required step="any"></label>'+
            '<label>To<input type="number" required step="any"></label>'+
            '<label>Points<input type="number" required min="2" max="101" value="11"></label></div>'+
            '<div class="pair"><button class="scanRun">Run scan</button><small>'+
            rays.toLocaleString('en-US')+' rays / point</small></div>'+
            '<div class="trace" hidden><div class="pair"><span>Screen flux</span><span></span></div>'+
            '<svg viewBox="0 0 240 68" role="img" aria-label="Screen flux versus scan position"></svg>'+
            '<div class="pair"><span></span><span></span></div></div>'+
            '<p role="status"></p></div>';
        parent.append(section);
        const [open,run]=section.querySelectorAll('button');
        const panel=open.nextElementSibling,select=panel.querySelector('select');
        const [start,end,count]=panel.querySelectorAll('input');
        const plot=panel.querySelector('.trace'),chart=plot.querySelector('svg'),caption=panel.querySelector('p');
        const [,extent,left,right]=plot.querySelectorAll('span');
        fields.forEach((f,i)=>select.add(new Option(f.label+' ('+f.unit+')',i)));
        const preferred=fields.find(f=>['pitch','bragg.energy','blades.left'].includes(f.path));
        if(preferred) select.value=fields.indexOf(preferred);
        const selected=()=>fields[+select.value];
        function range() {
            const f=selected(),v=f.get(),[min,max]=f.limits();
            const delta=f.span??Math.max(Math.abs(v)*.2,.001);
            start.value=fmt(Math.max(min,v-delta));
            end.value=fmt(Math.min(max,v+delta));
            plot.hidden=true;
            caption.textContent='';
        }
        select.onchange=range;
        for(const input of [start,end,count]) input.oninput=()=>{
            plot.hidden=true;
            caption.textContent='';
        };
        open.onclick=()=>{
            panel.hidden=!panel.hidden;
            open.setAttribute('aria-expanded',String(!panel.hidden));
            open.textContent=panel.hidden?'Scan…':'Hide scan';
            if(!panel.hidden && !start.value) range();
        };
        run.onclick=()=>{
            if(active?.run===run) {stop();return;}
            const field=selected(),[min,max]=field.limits();
            for(const input of [start,end,count]) {
                if(input!==count) Object.assign(input,{min,max});
                if(!input.reportValidity()) return;
            }
            const a=start.valueAsNumber,b=end.valueAsNumber,n=count.valueAsNumber;
            if(a===b) {caption.textContent='Choose two different endpoints.';return;}
            stop();
            const values=Array.from({length:n},(_,i)=>i===n-1?b:a+(b-a)*i/(n-1));
            const flux=[];
            run.textContent='Stop';
            for(const input of [start,end,count,select]) input.disabled=true;
            chart.replaceChildren();
            plot.hidden=false;
            extent.textContent='';
            left.textContent=fmt(a)+' '+field.unit;
            right.textContent=fmt(b)+' '+field.unit;
            caption.textContent='Measuring screen flux…';
            const svg=tag=>document.createElementNS(chart.namespaceURI,tag);
            const curve=svg('polyline');
            chart.append(curve);
            const pct=v=>+v.toPrecision(5)+'%';
            const describe=i=>fmt(values[i])+' '+field.unit+' · '+pct(flux[i]);
            active={run,
                finish() {
                    run.textContent='Run scan';
                    for(const input of [start,end,count,select]) input.disabled=false;
                    if(flux.length<n) caption.textContent='Stopped at '+flux.length+' / '+n;
                },
                sample(percent) {
                    const i=flux.length;
                    flux.push(percent);
                    const dot=svg('circle'),title=svg('title');
                    title.textContent=describe(i);
                    dot.append(title);
                    chart.append(dot);
                    const low=Math.min(...flux),high=Math.max(...flux);
                    extent.textContent=low===high?pct(low):pct(low)+' – '+pct(high);
                    curve.setAttribute('points',flux.map((y,j)=>{
                        const x=5+230*j/(n-1),h=high===low?34:62-55*(y-low)/(high-low);
                        const point=chart.children[j+1];
                        point.setAttribute('cx',x);
                        point.setAttribute('cy',h);
                        point.setAttribute('r',3);
                        return x+','+h;
                    }).join(' '));
                    const summary=()=>{caption.textContent=flux.length+' / '+n+' · '+describe(flux.length-1);};
                    dot.onpointerenter=()=>{caption.textContent=(i+1)+' / '+n+' · '+describe(i);};
                    dot.onpointerleave=summary;
                    summary();
                    if(flux.length===n) stop();
                    else apply(field,values[i+1],true);
                }
            };
            apply(field,a,true);
        };
    }
    return {attach,stop,sample,rays,get running(){return !!active;}};
}
