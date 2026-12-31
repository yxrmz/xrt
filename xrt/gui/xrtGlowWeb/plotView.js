// One inspector for the live ray and wave strips. A range belongs to the
// physical coordinate, so swapping or reversing the axes never changes it.
import {axisKey} from './colorControls.js';
import {waveProfiles,drawProfiles,drawSpectrum,spectrumStats} from './plotProfiles.js';

const $=id=>document.getElementById(id);
const dialog=$('plotViewer'),paper=$('plotPaper'),frame=$('plotFrame'),ticks=$('plotTicks');
const cursor=$('plotCursor'),readout=$('plotReadout');
const accumulate=$('plotAccumulate');
const lengths={m:.001,mm:1,'µm':1000,nm:1e6},angles={mrad:1,'µrad':1000,nrad:1e6};
const hint='Wheel to zoom · Drag to pan · Double-click to fit';
let records=new WeakMap(),active,drag;
const number=v=>String(+v.toPrecision(8));
const full=a=>[a.center-a.span/2,a.center+a.span/2];
const range=a=>a.limits||full(a);
const factor=a=>a.units[a.unit];
const label=a=>a.name+' ('+a.unit+')';
const visible=a=>a.reverse?range(a).slice().reverse():range(a);
const clamp=(x,lo,hi)=>Math.max(lo,Math.min(hi,x));

function defaults(data) {
    const {names,span,angular}=data;
    const axes=names.map((name,index)=>{
        const w=span[index];
        const unit=angular?(w<1?'µrad':'mrad'):w<.001?'nm':w<1?'µm':'mm';
        return {name,index,span:w,center:data.center[index],unit,units:angular?angles:lengths,
            reverse:false,limits:null};
    });
    return {axes,scale:'sqrt',grid:true,cross:true,profiles:true,color:''};
}

export function describePlot(card,node,data,render) {
    const names=data.angular?['X′','Z′']:node.kind==='mirror'?['Y','X']:node.lens?['X','Y']:['X','Z'];
    const title=node.name.replaceAll('_',' ');
    const previous=records.get(card);
    const record={...data,names,title,render};
    if(previous && previous.title===title && previous.names.join()===names.join()) {
        record.view=previous.view;
        for(const a of record.view.axes) {
            a.span=data.span[a.index];
            a.center=data.center[a.index];
        }
    } else record.view=defaults(record);
    records.set(card,record);
    if(active?.card===card) {
        active.data=record;
        openData();
    }
}

export function clearPlot(card) {
    if(active?.card===card) close();
    records.delete(card);
}

export function plotMetrics(card,{center,rms,visiblePower},key,updated,acquisition) {
    const data=records.get(card);
    if(!data) return;
    const changed=data.key!==key;
    Object.assign(data,{mean:center,rms,key,empty:!visiblePower,acquisition});
    if(active?.card===card) {
        updateStatus();
        if(updated || changed) readProfiles();
    }
}

export function resetPlots() {
    close();
    records=new WeakMap();
}

export function bindPlot(card) {
    const panel=card.querySelector('.plot'),strip=card.parentElement;
    let scroll;
    panel.setAttribute('aria-haspopup','dialog');
    panel.addEventListener('pointerdown',()=>{if(!active) scroll=strip.scrollLeft;});
    panel.onclick=()=>{
        const data=records.get(card);
        if(active || !data) return;
        // Keep the live canvas in its own article so ongoing accumulation,
        // wave diagnostics and the sticky detector continue to work.
        const slot=document.createElement('div');
        slot.className='plotSlot';
        active={card,data,panel,slot,strip,scroll:scroll??strip.scrollLeft};
        scroll=undefined;
        panel.before(slot);
        card.append(dialog);
        paper.append(panel);
        panel.setAttribute('role','img');
        panel.setAttribute('aria-label',data.title+' footprint');
        panel.tabIndex=-1;
        dialog.showModal();
        openData();
        resize.observe(frame);
    };
    panel.onkeydown=e=>{
        if(!active && (e.key==='Enter'||e.key===' ')) {e.preventDefault();panel.click();}
    };
}

function close() {
    if(!active) return;
    resize.disconnect();
    const {slot,panel,data,scroll,strip}=active;
    if(!data.wave) data.keep(false);
    drag=active=null;
    dialog.close();
    slot.replaceWith(panel);
    if(!data.wave) panel.classList.toggle('empty',data.empty);
    panel.setAttribute('role','button');
    panel.setAttribute('aria-label','Enlarge '+data.title+(data.wave?' wave':'')+' footprint');
    panel.tabIndex=0;
    document.body.append(dialog);
    panel.focus({preventScroll:true});
    strip.scrollLeft=scroll;
    data.render(null);
}
dialog.oncancel=e=>{e.preventDefault();close();};
dialog.onclick=e=>{
    if(e.target!==dialog) return;
    const b=dialog.getBoundingClientRect();
    if(e.clientX<b.left || e.clientX>b.right || e.clientY<b.top || e.clientY>b.bottom) close();
};
$('plotClose').onclick=close;
accumulate.onclick=()=>active.data.keep(accumulate.getAttribute('aria-pressed')!=='true');

const color=$('plotColorAxis');
function openData() {
    const {data}=active;
    $('plotColorRow').hidden=!!data.wave;
    accumulate.hidden=!!data.wave;
    if(!data.wave) {
        const options=Array.from($('colorAxis').options).filter(o=>!o.disabled);
        color.replaceChildren(new Option('Follow scene',''),new Option('Intensity','intensity'),
            ...options.map(o=>new Option(o.textContent,o.value)));
    }
    active.detail=null;
    refresh();
    readProfiles();
}
function plotKey() {
    return active.data.view.color?active.detail?.key:active.data.key;
}
async function readProfiles() {
    const current=active,{data}=current,{color,profiles}=data.view;
    const pending=current.pending={};
    // When an edit has supplied new map extents, wait for its first
    // resolved frame before reading the new color and sample buffers.
    if(!data.wave && data.empty===undefined) return;
    if(data.wave) {
        if(profiles) data.profiles??=waveProfiles(data);
        current.detail={profiles:data.profiles};
    } else if(profiles || color) {
        const detail=await data.inspect(color,profiles);
        if(current!==active || current.pending!==pending) return;
        if(detail.limits) detail.key=axisKey(color,detail.limits);
        current.detail=detail;
    } else current.detail=null;
    updateStatus();
    drawKey();
    draw();
}
color.onchange=()=>{
    active.data.view.color=color.value;
    readProfiles();
};
$('plotProfiles').onchange=e=>{
    active.data.view.profiles=e.target.checked;
    readProfiles();
};

function updateStatus() {
    if(!active) return;
    const {card,data,detail}=active;
    const stats=data.view.color && detail?.hits!=null?detail:data;
    const mean=stats===data?data.mean:stats.center;
    if(data.wave) $('plotStats').textContent=card.querySelector('.meta span:last-child').textContent;
    else {
        const {continuous,disabled,limit,catchUp}=data.acquisition||{disabled:true};
        accumulate.disabled=disabled;
        accumulate.setAttribute('aria-pressed',String(!!continuous));
        accumulate.textContent=continuous?'Stop accumulating':'Keep accumulating';
        const [hits,progress]=[...card.querySelectorAll('.quality>*')].map(el=>el.textContent);
        const count=stats===data?hits:stats.hits.toLocaleString('en-US')+(stats.hits===1?' hit':' hits');
        const state=limit?'Ray limit':continuous?(catchUp?'Catching up':'Accumulating'):
            progress+(progress.endsWith('%')?' of target':'');
        $('plotStats').textContent=count+' · '+state;
        active.panel.classList.toggle('empty',stats===data?data.empty:!stats.center);
    }
    const rows=$('plotAxes').querySelectorAll('.axisStats');
    data.view.axes.forEach((a,i)=>{
        const row=rows[i];
        row.hidden=!mean;
        if(!mean) return;
        const value=array=>Number((array[a.index]*factor(a)).toPrecision(5));
        row.firstElementChild.textContent='Center '+value(mean);
        row.lastElementChild.textContent='RMS '+value(stats.rms);
    });
}
const resize=new ResizeObserver(()=>{if(active) draw();});

// Use the same hue stops and domain as the active xrt color axis. The
// intensity palettes instead run from the plot paper to the local peak.
function drawKey() {
    const {wave,view}=active.data,key=plotKey();
    const el=$('plotKey'),ctx=el.getContext('2d');
    const caption=key?key.name+' ('+key.unit+')':'Relative intensity';
    const lo=key?.low??'0',hi=key?.high??'Peak';
    const bars=view.profiles && key;
    const spectrum=active.detail?.spectrum;
    const stats=bars && spectrumStats(spectrum,key.limits,active.detail?.lineEnergy);
    el.width=600;
    el.height=bars?172:88;
    el.style.height=el.height/2+'px';
    ctx.scale(2,2);
    ctx.fillStyle=getComputedStyle(dialog).getPropertyValue('--caption');
    ctx.font='12px "Segoe UI", system-ui, sans-serif';
    ctx.textAlign='center';
    ctx.fillText(caption,150,13,150);
    ctx.textAlign='left';
    ctx.fillText(lo,2,13,71);
    ctx.textAlign='right';
    ctx.fillText(hi,298,13,71);
    const gradient=ctx.createLinearGradient(2,0,298,0);
    const stops=key?.stops||[getComputedStyle(dialog).getPropertyValue('--zero').trim(),
        '#262e82','#1473e0','#0acfe0','#61f087','#fae83d','#ff7d1c','#fa2117'];
    stops.forEach((color,i)=>gradient.addColorStop(wave && i?Math.max(.02,(i-1)/6):i/(stops.length-1),color));
    const labels=[caption,lo+' – '+hi];
    if(bars) {
        drawSpectrum(ctx,spectrum,gradient,stats);
        const digits=stats?clamp(2-Math.floor(Math.log10(stats.step)),0,14):0;
        const center=stats?String(+stats.center.toFixed(digits)):'—';
        const width=v=>v==null?'—':String(+v.toPrecision(4));
        const fields=['Center '+center,'FWHM '+width(stats?.fwhm),'RMS '+width(stats?.rms)];
        labels.push(...fields);
        ctx.fillStyle=getComputedStyle(dialog).getPropertyValue('--caption');
        ctx.font='11.5px "Segoe UI", system-ui, sans-serif';
        ctx.textAlign='left';
        ctx.fillText(fields[0],2,81,112);
        ctx.fillText(fields[1],119,81,92);
        ctx.textAlign='right';
        ctx.fillText(fields[2],298,81,82);
    }
    el.setAttribute('aria-label',labels.join(' · '));
    el.title=labels.join('\n');
    ctx.fillStyle=gradient;
    ctx.fillRect(2,bars?58:24,296,7);
}

const controls=['Horizontal','Vertical'].map((direction,i)=>{
    const box=document.createElement('div');
    box.className='chartAxis';
    box.innerHTML='<div><h3>'+direction+'</h3><label><input type="checkbox" aria-label="Reverse '+direction.toLowerCase()+' axis">Reverse</label></div>'+
        '<div><select aria-label="'+direction+' coordinate"></select><select aria-label="'+direction+' unit"></select></div>'+
        '<div><label>Min<input aria-label="'+direction+' minimum" type="number" step="any" required></label>'+
        '<label>Max<input aria-label="'+direction+' maximum" type="number" step="any" required></label></div>'+
        '<div class="axisStats" title="Full footprint in the selected units, before smoothing"><span></span><span></span></div>';
    $('plotAxes').append(box);
    const [coordinate,unit]=box.querySelectorAll('select');
    const [reverse,min,max]=box.querySelectorAll('input');
    const axis=()=>active.data.view.axes[i];
    coordinate.onchange=()=>{
        if(+coordinate.value!==axis().index) active.data.view.axes.reverse();
        refresh();
    };
    reverse.onchange=()=>{axis().reverse=reverse.checked;refresh();};
    unit.onchange=()=>{axis().unit=unit.value;refresh();};
    for(const input of [min,max]) {
        input.onkeydown=e=>{if(e.key==='Enter') input.blur();};
        input.oninput=()=>input.setCustomValidity('');
        input.onchange=()=>{
            const a=axis(),f=factor(a);
            const lo=min.valueAsNumber/f,hi=max.valueAsNumber/f;
            if(!(hi-lo>=a.span/1e5 && hi-lo<=a.span*1e5 && Number.isFinite(lo+hi) &&
                lo<full(a)[1] && hi>full(a)[0])) {
                input.setCustomValidity('Choose increasing limits that include part of this footprint.');
                input.reportValidity();
                return;
            }
            a.limits=[lo,hi];
            refresh();
        };
    }
    return (limitsOnly=false)=>{
        const a=axis();
        if(!limitsOnly) {
            coordinate.replaceChildren(...active.data.names.map((s,j)=>new Option(s,j)));
            coordinate.value=String(a.index);
            unit.replaceChildren(...Object.keys(a.units).map(u=>new Option(u,u)));
            unit.value=a.unit;
            reverse.checked=a.reverse;
        }
        [min,max].forEach((input,j)=>{
            input.setCustomValidity('');
            input.value=number(range(a)[j]*factor(a));
        });
    };
});

function refresh() {
    const {view,title,wave,nx,ny,energy}=active.data;
    $('plotName').textContent=title;
    $('plotInfo').textContent=(wave?'Wave footprint · '+energy+' eV':'Ray footprint')+' · '+nx+' × '+ny+(wave?' samples':' bins');
    drawKey();
    color.value=view.color;
    $('plotProfiles').checked=view.profiles;
    $('plotScale').value=view.scale;
    $('plotGrid').checked=view.grid;
    $('plotCross').checked=view.cross;
    controls.forEach(sync=>sync());
    updateStatus();
    hideCursor();
    draw();
}
function rotate(clockwise) {
    const axes=active.data.view.axes.reverse();
    const a=axes[clockwise?1:0];
    a.reverse=!a.reverse;
    refresh();
}
$('plotLeft').onclick=()=>rotate(false);
$('plotRight').onclick=()=>rotate(true);
$('plotScale').onchange=e=>{active.data.view.scale=e.target.value;draw();};
$('plotGrid').onchange=e=>{active.data.view.grid=e.target.checked;draw();};
$('plotCross').onchange=e=>{active.data.view.cross=e.target.checked;hideCursor();};
$('plotReset').onclick=()=>{active.data.view=defaults(active.data);openData();};
function fit() {
    for(const a of active.data.view.axes) a.limits=null;
    refresh();
}
$('plotFit').onclick=paper.ondblclick=fit;

// Rows of the inverse affine mapping. Data and chart coordinates here
// both start at the lower left, irrespective of the canvas origin.
function transform({axes,scale,color}) {
    const rows=[];
    axes.forEach((a,i)=>{
        const [l,h]=visible(a),s=(h-l)/a.span;
        rows[a.index]=[i?0:s,i?s:0,(l-a.center)/a.span+.5];
    });
    return {u:rows[0],v:rows[1],scale,local:!!color && active.detail?.hits!=null};
}

// Choose 1, 2, 2.5, 5 or 10 times a power of ten. Work from integer tick
// indices so a small range at a large offset never drifts by a tick.
function divisions(a,count) {
    const f=factor(a),[lo,hi]=range(a).map(v=>v*f);
    const raw=(hi-lo)/Math.max(2,Math.floor(count));
    const base=10**Math.floor(Math.log10(raw));
    const step=base*[1,2,2.5,5,10].find(v=>v*base>=raw);
    const decimals=Math.max(0,1-Math.floor(Math.log10(step)));
    const first=Math.ceil(lo/step-1e-8),last=Math.floor(hi/step+1e-8);
    const result=[];
    for(let j=0;j<=last-first;j++) {
        const value=(first+j)*step;
        const text=String(+value.toFixed(Math.min(14,decimals))).replace('-','−');
        const t=(value-lo)/(hi-lo);
        result.push({pos:a.reverse?1-t:t,text});
    }
    return result;
}

function draw() {
    const {data}=active,{view}=data,[x,y]=view.axes;
    const w=frame.clientWidth,h=frame.clientHeight;
    if(!w || !h) return;
    const ratio=Math.min(devicePixelRatio,3);
    ticks.width=Math.round(w*ratio);
    ticks.height=Math.round(h*ratio);
    const ctx=ticks.getContext('2d');
    ctx.scale(ticks.width/w,ticks.height/h);
    const style=getComputedStyle(dialog),compact=w<500;
    const ink=style.getPropertyValue('--ink'),muted=style.getPropertyValue('--caption');
    ctx.font=(compact?11:12)+'px "Segoe UI", system-ui, sans-serif';
    const widest=list=>Math.ceil(Math.max(...list.map(t=>ctx.measureText(t.text).width)));
    const gap=compact?4:8;
    const profile=view.profiles?Math.round(Math.min(120,w*.15,h*.19)):0;
    const pad=view.profiles?profile+gap:0;
    const top=(compact?16:22)+pad,bottom=compact?49:60;
    const height=h-top-bottom;
    const yt=divisions(y,height/49);
    const left=(compact?35:49)+widest(yt);
    let width=w-left-pad-(compact?24:32);
    let xt=divisions(x,width/(compact?54:86));
    width=w-left-pad-Math.max(compact?24:32,Math.ceil(widest(xt)/2)+8);
    if(width/xt.length<widest(xt)+12) xt=divisions(x,width/(widest(xt)+18));
    if(width<1 || height<1) return;
    const box={left:left+'px',top:top+'px',width:width+'px',height:height+'px'};
    Object.assign(paper.style,box);
    Object.assign(cursor.style,box);
    ticks.setAttribute('aria-label',label(x)+' × '+label(y));
    data.render(transform(view));

    ctx.translate(left,top);
    if(view.profiles) drawProfiles(ctx,active.detail?.profiles,view.axes.map(a=>({
        ...a,label:label(a),factor:factor(a),range:visible(a)
    })),{width,height,profile,gap,style,xt,yt,grid:view.grid,key:plotKey(),wave:data.wave,detector:data.detector});
    const line=(x,y,u,v)=>{
        ctx.beginPath();
        ctx.moveTo(x,y);ctx.lineTo(u,v);
        ctx.stroke();
    };
    const white=document.documentElement.dataset.histograms==='white';
    if(view.grid) {
        ctx.strokeStyle=white?'#12345640':'#d9f1ff40';
        ctx.setLineDash([3,4]);
        xt.forEach(t=>line(t.pos*width,0,t.pos*width,height));
        yt.forEach(t=>line(0,(1-t.pos)*height,width,(1-t.pos)*height));
        ctx.setLineDash([]);
    }
    ctx.strokeStyle=style.getPropertyValue('--muted');
    ctx.strokeRect(0,0,width,height);
    ctx.fillStyle=muted;
    ctx.textAlign='center';
    ctx.textBaseline='top';
    for(const {pos,text} of xt) {
        line(pos*width,height,pos*width,height+5);
        ctx.fillText(text,pos*width,height+8);
    }
    ctx.textAlign='right';
    ctx.textBaseline='middle';
    for(const {pos,text} of yt) {
        line(-5,(1-pos)*height,0,(1-pos)*height);
        ctx.fillText(text,-9,(1-pos)*height);
    }
    ctx.fillStyle=ink;
    ctx.font='600 '+(compact?12:14)+'px "Segoe UI", system-ui, sans-serif';
    ctx.textAlign='center';
    ctx.fillText(label(x),width/2,height+bottom-15);
    ctx.rotate(-Math.PI/2);
    ctx.fillText(label(y),-height/2,16-left);
}

function point(e) {
    const b=paper.getBoundingClientRect();
    return [(e.clientX-b.left)/b.width,1-(e.clientY-b.top)/b.height];
}
function hideCursor() {
    cursor.hidden=true;
    readout.textContent=hint;
}
function locate(e) {
    const p=point(e),{axes,cross}=active.data.view;
    cursor.hidden=!cross;
    cursor.style.setProperty('--x',100*p[0]+'%');
    cursor.style.setProperty('--y',100*(1-p[1])+'%');
    readout.textContent=axes.map((a,i)=>{
        const [start,end]=visible(a);
        return a.name+'  '+Number(((start+(end-start)*p[i])*factor(a)).toPrecision(6))+' '+a.unit;
    }).join('    ·    ');
}
// Retain the part of the window inside the measured field while panning.
// A manually widened range can include padding on either side.
function move(a,lo,width) {
    const [min,max]=full(a);
    const start=clamp(lo,Math.min(min,max-width),Math.max(min,max-width));
    a.limits=[start,start+width];
}
function moveView(e) {
    controls.forEach(sync=>sync(true));
    draw();
    locate(e);
}
paper.onwheel=e=>{
    e.preventDefault();
    const p=point(e),scale=Math.exp(clamp(e.deltaY*(e.deltaMode?18:1)*.0018,-1,1));
    active.data.view.axes.forEach((a,i)=>{
        const [lo,hi]=range(a);
        const w=clamp((hi-lo)*scale,a.span/2048,Math.max(a.span,hi-lo));
        if(w>=a.span && hi-lo<=a.span) a.limits=null;
        else move(a,lo+((hi-lo)-w)*(a.reverse?1-p[i]:p[i]),w);
    });
    moveView(e);
};
paper.onpointerdown=e=>{
    if(e.button!==0 || drag) return;
    paper.setPointerCapture(e.pointerId);
    drag={id:e.pointerId,start:point(e),ranges:active.data.view.axes.map(range)};
};
paper.onpointermove=e=>{
    if(drag?.id===e.pointerId) {
        const p=point(e);
        active.data.view.axes.forEach((a,i)=>{
            const [lo,hi]=drag.ranges[i];
            const distance=(p[i]-drag.start[i])*(hi-lo)*(a.reverse?-1:1);
            if(a.limits) move(a,lo-distance,hi-lo);
        });
        moveView(e);
    } else locate(e);
};
paper.onlostpointercapture=()=>{drag=null;};
paper.onpointerleave=hideCursor;

// Capture a freshly rendered GPU canvas in the same task, before presentation
// discards its backing store. The crosshair and controls stay out of the PNG.
$('plotSave').onclick=()=>{
    const {data,panel}=active;
    const ratio=ticks.width/frame.clientWidth;
    const output=document.createElement('canvas');
    const key=$('plotKey'),keyHeight=key.height/2,keyWidth=Math.min(frame.clientWidth-12,300);
    const stacked=frame.clientWidth<=570,header=(stacked?54:9)+keyHeight;
    output.width=ticks.width;
    output.height=ticks.height+Math.round(header*ratio);
    const ctx=output.getContext('2d'),style=getComputedStyle(dialog);
    ctx.fillStyle=style.getPropertyValue('--bg');
    ctx.fillRect(0,0,output.width,output.height);
    ctx.scale(ratio,ratio);
    ctx.fillStyle=style.getPropertyValue('--ink');
    ctx.font='600 17px "Segoe UI", system-ui, sans-serif';
    const available=frame.clientWidth-36-(stacked?0:keyWidth);
    ctx.fillText(data.title,18,22,available);
    ctx.fillStyle=style.getPropertyValue('--caption');
    ctx.font='12px "Segoe UI", system-ui, sans-serif';
    ctx.fillText($('plotInfo').textContent+' · '+$('plotScale').selectedOptions[0].textContent,18,41,available);
    ctx.drawImage(key,stacked?(frame.clientWidth-keyWidth)/2:frame.clientWidth-keyWidth-18,header-keyHeight-4,keyWidth,keyHeight);
    ctx.translate(0,header);
    const canvas=panel.querySelector('canvas');
    const w=paper.clientWidth,h=paper.clientHeight;
    ctx.save();
    ctx.translate(paper.offsetLeft,paper.offsetTop);
    ctx.beginPath();ctx.rect(0,0,w,h);ctx.clip();
    ctx.fillStyle=getComputedStyle(panel).backgroundColor;
    ctx.fillRect(0,0,w,h);
    data.render(transform(data.view));
    if(canvas.style.transform) {
        const {a,b,c,d,e,f}=new DOMMatrix(canvas.style.transform);
        ctx.transform(a,b,c,d,e,f);
    }
    ctx.drawImage(canvas,0,0,w,h);
    ctx.restore();
    ctx.drawImage(ticks,0,0,frame.clientWidth,frame.clientHeight);
    output.toBlob(blob=>{
        const a=document.createElement('a');
        a.href=URL.createObjectURL(blob);
        a.download=data.title+(data.wave?' wave':' rays')+'.png';
        a.click();
        setTimeout(()=>URL.revokeObjectURL(a.href),1000);
    });
};
