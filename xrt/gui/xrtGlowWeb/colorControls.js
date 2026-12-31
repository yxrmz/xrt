import {axes,spectrum,defaultAxis} from './color.js';

const $=id=>document.getElementById(id);
const format=x=>String(+x.toPrecision(12));

// Reuse the live reference plane names in the footprint inspector.
export function axisKey(id,[lo,hi]) {
    const [name,unit]=$('colorAxis').querySelector('[value="'+id+'"]').textContent.split(' · ');
    const light=$('histogramBackground').value==='white';
    const stops=Array.from({length:52},(_,i)=>'hsl('+306*i/51+' 100% '+(light?42.5:57.5)+'%)');
    const digits=Math.max(0,3-Math.floor(Math.log10(hi-lo)));
    const label=x=>format(+x.toFixed(digits));
    return {name,unit,limits:[lo,hi],low:label(lo),high:label(hi),stops};
}

export function colorControls(recolor,redraw) {
    const axis=$('colorAxis'), canvas=$('histogram'), ctx=canvas.getContext('2d');
    for(const [key,name,unit] of axes) axis.add(new Option(name+' · '+unit,key));
    axis.value=defaultAxis();
    const inputs=[$('colorMin'),$('colorMax')];
    const key=document.querySelector('.key');
    const buttons=[...$('palette').children];
    const background=$('histogramBackground');
    // xrt's negative + invertColorMap preserves hue and mirrors lightness.
    const hue=t=>'hsl('+306*t+' 100% '+(background.value==='white'?42.5:57.5)+'%)';
    let limits,selection=null,intensity=false,drag,distribution,referencePlane,colorKey;
    function reference(name) {
        referencePlane=name;
        const transverse=!['Lens','Mirror','Grating'].includes(name);
        for(const key of ['mx','my']) {
            const option=axis.querySelector('[value="'+key+'"]');
            const coordinate=key==='mx'?'X':transverse?'Z':'Y';
            option.textContent=(name==='Lens'?'Lens exit':name)+' '+coordinate+' · mm';
            option.hidden=option.disabled=name==='Source';
            if(option.disabled && option.selected) axis.value=defaultAxis();
        }
    }
    function legend() {
        if(!limits) return;
        const [lo,hi]=limits;
        const axisLegend=axisKey(axis.value,limits),{name,unit,stops}=axisLegend;
        const label=x=>format(+x.toFixed(digits()));
        key.children[0].textContent=intensity?'0':label(lo);
        key.children[1].style.background=intensity?'':'linear-gradient(to right,'+stops.join(',')+')';
        key.children[2].textContent=intensity?'Peak':label(hi)+' '+unit;
        key.title=intensity?'Relative intensity':name+' · contrast encodes intensity';
        colorKey=intensity?null:axisLegend;
        const labels=$('bounds').children;
        labels[0].textContent=label(lo);
        labels[1].textContent=label((lo+hi)/2)+' '+unit;
        labels[2].textContent=label(hi);
    }
    function draw() {
        if(!limits) return;
        const dpr=Math.min(devicePixelRatio,2);
        const w=canvas.width=Math.round(canvas.clientWidth*dpr);
        const h=canvas.height=Math.round(canvas.clientHeight*dpr);
        const bottom=h-10*dpr;
        const bins=distribution?.histogram;
        const peak=bins && Math.max(...bins);
        for(let i=0;i<256;i++){
            const x=Math.round(w*i/256),width=Math.round(w*(i+1)/256)-x;
            ctx.fillStyle=hue((i+.5)/256);
            if(peak && bins[i]) {
                const height=Math.max(1,Math.round((bottom-4*dpr)*bins[i]/peak));
                ctx.fillRect(x,bottom-height,Math.max(width,1),height);
            }
            ctx.fillRect(x,bottom+3*dpr,width,7*dpr);
        }
        const flux=axis.value==='energy' && distribution?.transmitted;
        const high=flux && Math.max(...flux);
        $('spectrumKey').hidden=!high;
        if(high) {
            // Both spectra use the same energy bins. Scale independently
            // to keep the passband visible even for very narrow apertures.
            ctx.beginPath();
            flux.forEach((v,i)=>ctx.lineTo(w*(i+.5)/flux.length,bottom-(bottom-4*dpr)*v/high));
            const white=background.value==='white';
            ctx.lineJoin='round';
            ctx.lineWidth=3*dpr;
            ctx.strokeStyle=white?'#ffffffcc':'#071224cc';
            ctx.stroke();
            ctx.lineWidth=1.4*dpr;
            ctx.strokeStyle=white?'#132842':'#ffffff';
            ctx.stroke();
        }
        if(selection) {
            const [a,b]=selection.map(v=>w*(v-limits[0])/(limits[1]-limits[0]));
            const white=background.value==='white';
            ctx.fillStyle=white?'rgba(255,255,255,.76)':'rgba(5,12,23,.76)';
            ctx.fillRect(0,0,a,h);
            ctx.fillRect(b,0,w-b,h);
            ctx.fillStyle=white?'#132842':'#ecf3fd';
            for(const x of [a,b]) {
                ctx.fillRect(x-dpr*.5,0,dpr,h);
                ctx.fillRect(x-dpr*2,0,dpr*4,dpr*6);
            }
        }
    }
    function fields() {
        const bounds=selection||limits;
        inputs.forEach((el,i)=>{
            el.value=format(selection?bounds[i]:+bounds[i].toFixed(digits()));
        });
        $('allColors').disabled=!selection;
        draw();
    }
    function select(a,b) {
        if(!limits) return;
        const clamp=v=>Math.max(limits[0],Math.min(limits[1],v));
        const low=clamp(Math.min(a,b)),high=clamp(Math.max(a,b));
        const old=selection||limits;
        selection=low===limits[0] && high===limits[1] ? null : [low,high];
        fields();
        if(low!==old[0] || high!==old[1])recolor();
    }
    function digits() {
        return Math.max(0,3-Math.floor(Math.log10(limits[1]-limits[0])));
    }
    function position(e) {
        const rect=canvas.getBoundingClientRect();
        return +(limits[0]+(limits[1]-limits[0])*(e.clientX-rect.left)/rect.width).toFixed(digits());
    }
    canvas.onpointerdown=e=>{
        if(!limits || e.button!==0) return;
        const v=position(e);
        const tolerance=7*(limits[1]-limits[0])/canvas.clientWidth;
        drag=v;
        if(selection) {
            const [a,b]=selection;
            if(Math.abs(v-a)<tolerance) drag=b;
            else if(Math.abs(v-b)<tolerance) drag=a;
        }
        canvas.setPointerCapture(e.pointerId);
    };
    canvas.onpointermove=e=>{if(drag!==undefined)select(drag,position(e));};
    canvas.onpointerup=e=>{if(drag!==undefined && drag!==position(e))select(drag,position(e));};
    canvas.onlostpointercapture=()=>{drag=undefined;};
    canvas.ondblclick=$('allColors').onclick=()=>{if(limits) select(...limits);};
    inputs.forEach((el,i)=>{
        el.onkeydown=e=>{if(e.key==='Enter')el.blur();};
        el.onchange=()=>{
            if(!limits) return;
            const values=[...(selection||limits)];
            values[i]=el.valueAsNumber;
            if(values.every(Number.isFinite))select(...values);
            else fields();
        };
    });
    axis.onchange=()=>{
        clear();
        if(axis.value==='energy' && $('spectrum')) $('spectrum').open=true;
        recolor();
    };
    function palette(value) {
        intensity=value;
        for(const b of buttons)b.setAttribute('aria-pressed',String((b.dataset.palette==='intensity')===value));
    }
    for(const b of buttons) b.onclick=()=>{
        palette(b.dataset.palette==='intensity');
        legend();
        redraw();
    };
    function configure(link) {
        link.field('axis',()=>axis.value,v=>{axis.value=v;},
            v=>Array.from(axis.options).some(option=>option.value===v && !option.disabled));
        link.field('range',()=>selection||[],v=>{selection=v;},v=>v.length===2 && v[0]<v[1]);
        link.field('intensity',()=>intensity,palette,undefined,false);
    }
    new ResizeObserver(draw).observe(canvas);
    function reset(name) {
        axis.value=defaultAxis(name);
        clear();
    }
    function clear(keepSelection=false) {
        if(!keepSelection)selection=null;
        limits=distribution=null;
        drag=undefined;
    }
    function setLimits(range,band) {
        limits=range;
        selection=band;
        legend();
        fields();
    }
    function update(result) {
        // Hold a fully refined distribution steady while brushing a subset.
        if(!distribution || result.colored>=distribution.colored) distribution=result;
        const eligible=result.histogram.reduce((a,b)=>a+b,0);
        const percentage=eligible?100*result.selected/eligible:0;
        const atPlane=referencePlane==='Lens'?'refracted':referencePlane==='Mirror'?'reflected':
            referencePlane==='Grating'?'diffracted':'transmitted';
        const population=axis.selectedIndex>=7?'detected':axis.selectedIndex>=5?atPlane:'launched';
        const message=$('population');
        if(axis.value==='xzprime') {
            message.textContent=(selection?percentage.toFixed(2)+'% of detected rays':'Detector histogram')+
                ' · Color per segment';
        } else {
            message.textContent=selection ? percentage.toFixed(2)+'% of '+population+' rays selected' :
                'All '+population+' rays · Drag to select';
        }
        draw();
    }
    return {reset,configure,clear,update,reference,setLimits,redrawPlots(){legend(); draw();},get axis(){return axis.value;},
        get selection(){return selection;},get intensity(){return intensity;},get colorKey(){return colorKey;}};
}

export function energyControls(parent,p,change,link,suffix='') {
    // The wiggler samples its own spectrum within the requested energy band.
    if(!p.magnet) {
        link.field('distE'+suffix,()=>p.distE,v=>{p.distE=v;},v=>['lines','normal','flat'].includes(v));
        link.field('weights'+suffix,()=>p.energyWeights||[],v=>{p.energyWeights=v.length?v:null;});
    }
    link.field('energies'+suffix,()=>p.energies,v=>{p.energies=v;},
        v=>!p.magnet || v.length===2 && v[0]>0 && v[1]>=v[0]);
    spectrum(p);
    const panel=document.createElement('details');
    panel.id='spectrum'+suffix;
    panel.className='spectrum';
    panel.innerHTML=`<summary></summary><form>
        <label class="pair">Distribution<select id="distE">
            <option value="lines">Lines</option><option value="flat">Flat</option>
            <option value="normal">Normal</option></select></label>
        <label class="pair"><b></b><input id="energies" required></label>
        <label class="pair"><b></b><input id="energyParam"></label>
        <button>Apply spectrum</button><p role="alert"></p></form>`;
    parent.append(panel);
    const type=panel.querySelector('select'),[first,second]=panel.querySelectorAll('input');
    for(const field of [type,first,second]) field.id+=suffix;
    const [a,b]=panel.querySelectorAll('b');
    const error=panel.querySelector('[role=alert]');
    function summary() {
        const [x,y]=p.energies;
        const description=p.distE==='lines'?(p.energies.length>1?p.energies.length+' lines':x+' eV'):
            p.distE==='flat'?x+' – '+(y||x)+' eV':x+' eV · σ '+(y||0)+' eV';
        panel.querySelector('summary').textContent='Energy · '+description;
    }
    summary();
    if(p.magnet) type.parentElement.remove();
    type.value=p.distE;
    type.onchange=()=>{
        error.textContent='';
        const lines=type.value==='lines',flat=type.value==='flat';
        const [lo,hi]=spectrum(p).range,center=(lo+hi)/2;
        const values=type.value===p.distE?p.energies:lines?[center]:
            flat?[center-10,center+10]:[center,1];
        a.textContent=lines?'Lines (eV)':flat?'Minimum (eV)':'Center (eV)';
        b.textContent=lines?'Weights':flat?'Maximum (eV)':'RMS σ (eV)';
        first.value=lines?values.join(', '):values[0];
        first.placeholder=lines?'8999, 9000, 9001':'';
        second.value=lines?p.energyWeights?.join(', ')||'':values[1]??(flat?values[0]:0);
        second.placeholder=lines?'Equal by default':'';
        second.required=!lines;
    };
    type.onchange();
    panel.querySelector('form').onsubmit=e=>{
        e.preventDefault();
        const list=el=>el.value.trim().split(/[,\s]+/).map(Number);
        const lines=type.value==='lines';
        const energies=lines?list(first):[Number(first.value),Number(second.value)];
        const energyWeights=lines && second.value.trim()?list(second):null;
        const next={distE:type.value,energies,energyWeights};
        try {
            if(lines && energies.some(v=>!(v>0))) throw Error('Enter positive line energies separated by commas.');
            if(type.value==='normal' && (energies[1]<0 || energies[1]>.1*energies[0]))
                throw Error('Use a nonnegative σ up to 10% of the center energy.');
            spectrum(next);
        } catch(err) {error.textContent=err.message;return;}
        Object.assign(p,next);
        error.textContent='';
        summary();
        change();
    };
}
