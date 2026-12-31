// Wave plots own their canvases and never write the ray atlas or acquisition counters.
import {unsupported,propagate,kirchhoffMode,polarized,focusAnchor} from './wavefront.js';
import {mirrorPair} from './waveGeometry.js';
import {assessPath,errorSize} from './waveConvergence.js';
import {describePlot,clearPlot} from './plotView.js';
const $=id=>document.getElementById(id);
const length=x=>x>=1 ? +x.toPrecision(4)+' mm' : +(1000*x).toPrecision(4)+' µm';
const percent=x=>(100*x).toFixed(1)+'%';

const precise=v=>Number.isFinite(v)?Number((v*100).toFixed(3))+'%':'—';
const describe=c=>c?'shape '+precise(c.delta)+', power '+precise(c.power)+
    ', overlap² '+precise(c.overlap):'unavailable';

function diagnostics(checks,line,cards,tolerance) {
    const summary=$('waveSummary'),body=$('waveDetails').querySelector('tbody');
    const {states,first,state}=assessPath(checks,tolerance);
    const label=first==null?'':' · '+line.nodes[first].name;
    summary.textContent=state+label;
    summary.classList.toggle('warning',first!=null);
    summary.hidden=!checks.some(Boolean);
    body.replaceChildren();
    const segment=i=>{
        const j=checks[i].previousIndex;
        return (j!=null?line.nodes[j].name+' → ':'')+line.nodes[i].name;
    };
    const text='Tolerance '+precise(tolerance)+' · '+(first==null?'All checked steps passed.':
        'First unresolved step · '+segment(first)+'.')+
        ' Grid limit refers to the selected refinement. Passing these checks does not guarantee absolute accuracy.';
    $('waveExplanation').textContent=text;
    summary.title=text+' Click for details.';
    checks.forEach((c,i)=>{
        const {state,reason,ok}=states[i],card=cards[i];
        const {path,local,inherited,x,y,axis,detector}=c;
        const tag=card.querySelector('.waveCheck');
        tag.textContent=state+(reason?' · '+reason:'');
        tag.classList.toggle('warning',!ok);
        const kind=card.querySelector('.meta span:last-child');
        const shape=detector?detector.delta:path?.delta;
        const power=detector?detector.powerChange:path?.power;
        if(shape!=null && !c.incident) {
            kind.textContent=(detector?'Path Δ ':'Grid Δ ')+percent(shape)+
                (Math.abs(power)>tolerance?' *':'');
            kind.classList.toggle('sensitive',!ok);
        }
        const notes=[tag.textContent+' at '+precise(tolerance)+' · '+segment(i)];
        if(c.probe) notes.push('Complex checks on '+c.probe+' × '+c.probe+' positions. Path Δ uses integrated pixels.');
        notes.push('Path · '+describe(path));
        if(c.transport) notes.push('Transport selected. No local Kirchhoff refinement.');
        else if(c.fixed) notes.push('Fixed emitter. Only receiver sampling changes.');
        else if(!c.incident) notes.push('Local · '+describe(local),'Inherited · '+describe(inherited),
            'Emitter X · '+describe(x),'Emitter '+axis+' · '+describe(y));
        card.title=card.dataset.baseTitle+'\n'+notes.join('\n');
        const row=body.insertRow();
        row.title=notes.join('\n');
        const cell=(value,warn=false)=>{
            const td=row.insertCell();
            td.textContent=value;
            td.classList.toggle('warning',warn);
        };
        cell(line.nodes[i].name);
        cell(state,!ok);
        cell(reason||'—');
        cell(precise(shape),shape>tolerance);
        cell(precise(power),Math.abs(power)>tolerance);
        cell(precise(path?.overlap),1-path?.overlap>tolerance);
        for(const metric of [local,inherited,x,y]) {
            const score=errorSize(metric);
            cell(precise(score),score>tolerance);
        }
    });
    if(checks.some(c=>c?.detector))
        $('waveExplanation').textContent+=' At the adaptive detector, shape and power use integrated pixels. Complex and segment checks use a 65 × 65 probe.';
}

function comparison(card,result,line) {
    const {local,delta,previousIndex}=result;
    if(previousIndex==null) return;
    if(!local) {
        card.title+='\nNo reliable local ray projection.';
        return;
    }
    const {upstream,sensitivity,power}=local;
    const uncertain=result.fromFocus || Math.max(delta,upstream,sensitivity,Math.abs(result.powerChange||0))>=.1;
    const label=card.querySelector('.plotTitle span');
    label.textContent='Ray Δ '+percent(local.delta)+(uncertain?' ?':'');
    label.classList.toggle('sensitive',uncertain);
    card.title+='\nFrom '+line.nodes[previousIndex].name+' · same incoming field · before optical response'+
        '\nRay Δ '+percent(local.delta)+' · difference in normalized intensity from local geometric transport (16 × 16 bins).'+
        '\nWindow power difference (wave − geometric) / larger power = '+percent(power)+
        '\nSensitivity to sampling = '+percent(sensitivity)+
        (local.probe?'\nChecked with '+local.probe+' × '+local.probe+' Kirchhoff receivers.':'')+
        (result.fromFocus?'\nAt a line focus the tangent reference cannot resolve all incident ray directions.':
         uncertain?'\nInconclusive — this segment or its input varies with grid size.':
            local.delta<=sensitivity?'\nThe shape difference is within the observed grid sensitivity.':'')+
        '\nIntensity only. Phase differences can matter downstream.';
}

// Width of the connected lobe through the brightest pixel. Do not give
// a width for a clipped peak or one sampled by fewer than three intervals.
function widths({intensity,peak,nx,ny,span}) {
    const i=intensity.indexOf(peak);
    return [nx,ny].map((count,axis)=>{
        const step=axis?nx:1,c=axis?Math.floor(i/nx):i%nx;
        function crossing(sign) {
            let last=peak;
            for(let j=1;j<=(sign>0?count-1-c:c);j++) {
                const v=intensity[i+j*sign*step];
                if(v<peak/2) return j-1+(last-peak/2)/(last-v);
                last=v;
            }
        }
        const w=crossing(-1)+crossing(1);
        return w>=3?length(w*span[axis]/(count-1)):'unresolved';
    }).join(' × ');
}

function draw(canvas,result,scale='sqrt') {
    const {nx,ny,intensity,peak}=result;
    canvas.width=nx;
    canvas.height=ny;
    const ctx=canvas.getContext('2d'),pixels=ctx.createImageData(nx,ny);
    const ramp=[[38,46,130],[20,115,224],[10,207,224],[97,240,135],[250,232,61],[255,125,28],[250,33,23]];
    for(let i=0;i<intensity.length;i++) {
        const t=intensity[i]/peak;
        const value=scale==='linear'?t:scale==='log'?Math.log1p(1000*t)/Math.log(1001):Math.sqrt(t);
        const s=value*(ramp.length-1),j=Math.min(Math.floor(s),ramp.length-2);
        const dest=4*((ny-1-Math.floor(i/nx))*nx+i%nx);
        for(let k=0;k<3;k++) pixels.data[dest+k]=ramp[j][k]+(s-j)*(ramp[j+1][k]-ramp[j][k]);
        pixels.data[dest+3]=255*Math.min(1,5*value);
    }
    ctx.putImageData(pixels,0,0);
}

// Wave maps are already CPU images. Use the inverse of the same UV transform
// as the ray shader, accounting for the top-left origin of a canvas.
function waveImage(canvas,{nx,ny,intensity,peak,detector}) {
    let scale;
    function render(view) {
        const next=view?.scale??'sqrt';
        if(scale!==next) {
            draw(canvas,{nx,ny,intensity,peak},next);
            scale=next;
        }
        if(!view) {
            canvas.style.transform='';
            return;
        }
        // Field samples include both endpoints. Integrated detector pixels
        // already describe cells spanning the full window.
        const row=(r,n)=>detector?r:r.map((x,i)=>(x*(n-1)+(i===2 ? .5 : 0))/n);
        const u=row(view.u,nx),v=row(view.v,ny);
        const m=new DOMMatrix([u[0],-v[0],-u[1],v[1],u[1]+u[2],1-v[1]-v[2]]).inverse();
        const w=canvas.clientWidth,h=canvas.clientHeight;
        canvas.style.transform='matrix('+[m.a,m.b*h/w,m.c*w/h,m.d,m.e*w,m.f*h]+')';
    }
    render();
    return render;
}

export function waveView(device,sim,makePlot,sizeStrip) {
    const mode=$('waveMode'),energy=$('waveEnergy'),status=$('waveStatus');
    const defaultMax=Number(energy.max);
    const validEnergy=E=>E>=Number(energy.min) && E<=Number(energy.max);
    const propagation=$('wavePropagation'),refine=$('fineWaves');
    const laue=$('laueModel'),tolerance=$('waveTolerance'),summary=$('waveSummary');
    summary.onclick=()=>$('waveDetails').showModal();
    let completed;
    const adaptive=$('adaptiveFocus'),focusGrid=$('focusGrid');
    const strip=$('waveStrip'),bar=$('wavePlots'),reason=$('waveReason');
    let snapshot,version=0,timer,cards=[],running=Promise.resolve();
    const message=(card,text)=>{
        clearPlot(card);
        const panel=card.querySelector('.plot');
        card.title='';
        const tag=card.querySelector('.waveCheck');
        if(tag) tag.textContent='';
        panel.dataset.message=text;
        panel.querySelector('canvas').width=0;
        card.querySelector('.plotTitle span').textContent='';
        for(const el of card.querySelectorAll('.meta span')) el.textContent='';
    };
    function invalidate(p) {
        snapshot=null;
        completed=null;
        summary.hidden=true;
        $('waveDetails').close();
        ++version;
        clearTimeout(timer);
        for(const card of cards) message(card,'Waiting');
        status.textContent='Waiting for ray alignment…';
        if(p) availability(unsupported(p));
    }
    function show() {
        if(strip.hidden===!mode.checked) return;
        strip.hidden=$('waveSettings').hidden=!mode.checked;
        if(!mode.checked) {
            bar.replaceChildren();
            cards=[];
        }
        sizeStrip();
    }
    function availability(problem) {
        mode.disabled=!!problem;
        if(problem) mode.checked=false;
        reason.textContent=problem || '';
        show();
    }
    function reset(p,link) {
        invalidate();
        bar.replaceChildren();
        cards=[];
        const [low,high=low]=p.energies||[9000];
        // Permit the configured undulator band on paths whose Laue
        // tables cover it and which have no other optical materials.
        const covered=p.magnet?.undulator && p.steps?.every(n=>{
            if(!n.laue) return ['source','screen','slit'].includes(n.kind) && !n.response;
            const base=n.crystalOffset,rows=p.coefficients;
            return low>=rows[base+4] && high<=rows[base+4+8*(rows[base+1]-1)];
        });
        energy.max=String(covered?Math.max(defaultMax,high):defaultMax);
        const initial=p.steps?.find(n=>n.crystal && n.energy)?.energy??(p.distE==='lines'?low:(low+high)/2);
        energy.value=String(initial);
        refine.checked=false;
        tolerance.value='2';
        link?.field('waveTolerance',()=>+tolerance.value,v=>{tolerance.value=String(v);},
            v=>[...tolerance.options].some(o=>+o.value===v),2);
        laue.value='exit';
        laue.parentElement.hidden=true;
        adaptive.checked=false;
        adaptive.parentElement.hidden=true;
        focusGrid.value='0';
        focusGrid.parentElement.hidden=true;
        link?.field('waves',()=>mode.checked,v=>{mode.checked=v;},undefined,false);
        link?.field('fineWaves',()=>refine.checked,v=>{refine.checked=v;},undefined,false);
        if(p.steps?.some(n=>n.laue))
            link?.field('laueModel',()=>laue.value,v=>{laue.value=v;},v=>['exit','surface','pointwise'].includes(v),'exit');
        link?.field('adaptiveFocus',()=>adaptive.checked,v=>{adaptive.checked=v;},undefined,false);
        link?.field('focusGrid',()=>adaptive.checked?+focusGrid.value:0,v=>{focusGrid.value=v;},
            v=>[0,97,193,385].includes(v),0);
        link?.field('mirrorGap',()=>p.mirrorGap,v=>{p.mirrorGap=v;},
            v=>['auto','kirchhoff'].includes(v),'auto');
        link?.field('kirchhoff',()=>p.kirchhoff,v=>{p.kirchhoff=v;},
            v=>/^(auto|all|[1-9]\d*)$/.test(v),'all');
        link?.field('waveEnergy',()=>mode.checked && validEnergy(energy.valueAsNumber)?energy.valueAsNumber:null,
            v=>{energy.value=String(v);},validEnergy,initial);
        availability(unsupported(p));
    }
    // Only these gaps can use envelope transport. Every other free flight
    // already uses Kirchhoff. Use receiver indices, even for duplicate names.
    function choices(p,line) {
        laue.parentElement.hidden=p.materials===false || !line.nodes.some(n=>n.laue);
        const anchor=focusAnchor(line);
        adaptive.parentElement.hidden=anchor<0;
        $('focusStart').textContent=anchor<0?'':'After '+line.nodes[anchor].name;
        if(anchor<0) adaptive.checked=false;
        else adaptive.parentElement.title='Hold the field leaving '+line.nodes[anchor].name+
            ' fixed. Compare propagation beyond it and refine detector pixels independently.';
        let previous;
        const all=polarized(p,line);
        const options=[new Option('All gaps','all'),new Option('Auto','auto')];
        for(const [index,n] of line.nodes.entries()) {
            if(n.kind==='skip' || n.kind==='screen') continue;
            if(!all && (n.gap!==undefined || mirrorPair(previous,n)))
                options.push(new Option(previous.name+' → '+n.name,String(index)));
            previous=n;
        }
        // Preserve older shared links with the mirror-pair override.
        if(p.mirrorGap==='kirchhoff') options.push(new Option('Mirror pairs','mirrors'));
        propagation.replaceChildren(...options);
        propagation.parentElement.hidden=options.length===2;
        propagation.value=kirchhoffMode(p);
        if(!propagation.value) propagation.value=p.kirchhoff='all';
    }
    function populate(line) {
        if(cards.length!==line.nodes.length) {
            bar.replaceChildren();
            cards=line.nodes.map(()=>{
                const card=makePlot(bar),tag=document.createElement('div');
                tag.className='waveCheck';
                card.append(tag);
                return card;
            });
        }
        line.nodes.forEach((n,k)=>{
            const card=cards[k];
            card.hidden=n.kind==='skip';
            card.classList.toggle('detector',k===line.screen);
            const name=n.name.replaceAll('_',' ');
            card.querySelector('strong').textContent=name;
            card.querySelector('.plot').setAttribute('aria-label','Enlarge '+name+' wave footprint');
            message(card,'Waiting');
        });
        sizeStrip();
        if($('plots').clientWidth) bar.scrollLeft=$('plots').scrollLeft;
    }
    function schedule() {
        const job=++version,checks=[];
        completed=null;
        summary.hidden=true;
        $('waveDetails').close();
        clearTimeout(timer);
        show();
        focusGrid.parentElement.hidden=!adaptive.checked;
        if(!mode.checked || !snapshot) return;
        const {line,maps,p}=snapshot,E=energy.valueAsNumber;
        populate(line);
        if(!validEnergy(E)) {
            status.textContent='Enter an energy between '+energy.min+' and '+
                Number(energy.max).toLocaleString('en-US')+' eV.';
            return;
        }
        const live=()=>job===version;
        const report=(k,result)=>{
            if(!live()) return;
            const card=cards[k],panel=card.querySelector('.plot');
            const {nx,ny,span,center,peak,method,delta}=result;
            if(result.check) checks[k]=result.check;
            if(!peak) return message(card,'No transmitted field');
            delete panel.dataset.message;
            describePlot(card,line.nodes[k],{nx,ny,span,center,wave:true,angular:result.angular,energy:E,
                intensity:result.intensity,detector:result.detector},
                waveImage(panel.querySelector('canvas'),result));
            const resolution=card.querySelector('.plotTitle span');
            resolution.classList.remove('sensitive');
            resolution.textContent=nx+' × '+ny;
            const [range,kind]=card.querySelectorAll('.meta span');
            range.textContent=span.map(result.angular?x=>+x.toPrecision(4)+' mrad':length).join(' × ');
            kind.textContent=result.angular?'':method;
            if(result.angular) card.querySelector('.waveCheck').textContent=method+' · angular source';
            card.title=method+' · '+nx+' × '+ny+' · '+E+' eV · √(I / peak) · center '+
                center.map(x=>+x.toPrecision(5)).join(', ')+(result.angular?' mrad':' mm');
            if(line.nodes[k].terminal) card.title+='\nFixed observation grid on the illuminated part of the slit.';
            else if(result.coneLimited) card.title+='\nUndulator angular limits projected onto the physical opening.';
            else if(result.cropped) card.title+='\nPadded ray footprint clipped to the physical opening.';
            if(result.fixedAt) card.title+='\nBoth propagation grids start from the same complex field at '+result.fixedAt+'.';
            if(result.efficiency)
                card.title+=(line.nodes[k].laue?'\nLaue reflected · first lattice order. Center efficiency (σ, π) = ':
                    result.blazed?'\nxrtReflectivity · blazed grating · ±25 Fourier orders. Center efficiency (σ, π) = ':
                    '\nConstant order efficiency (σ, π) = ')+
                    result.efficiency.map(percent).join(', ')+'.';
            if(line.nodes[k].laue && result.efficiency)
                card.title+=result.exitDepth?'\nTakagi–Taupin · back face at '+length(result.exitDepth)+'.':
                    result.laueModel==='pointwise'?'\nPointwise reflectivity · local incident eikonal at the entrance plane.':
                    '\nSingle-surface response at the entrance plane.';
            if(result.focal) card.title+='\nLine focus. The phase reference uses the tangent plane in the focused direction.';
            if(result.fallback!=null) card.title+='\nPhase reference outside the specular solution uses a continuation ('+
                (result.fallback<.0001?'<0.01%':percent(result.fallback))+' of sampled intensity).';
            kind.classList.remove('sensitive');
            if(delta!=null) {
                const change=percent(delta);
                kind.textContent='Grid Δ '+change;
                card.title+='\nNormalized intensity changed by '+change+' after doubling both integration orders.';
                if(result.powerChange!=null) card.title+='\nIntegrated intensity change on refinement = '+
                    percent(result.powerChange);
            }
            if(result.detector) {
                const {history,converged,tolerance,overlap}=result.detector;
                const {high,low,samples,x,z}=history.at(-1);
                resolution.textContent='Pixel Δ '+percent(high.delta)+(converged?'':' *');
                resolution.classList.toggle('sensitive',!converged);
                kind.textContent=kind.textContent.replace('Grid Δ','Path Δ');
                if(overlap!=null) card.title+='\nSquared field overlap at '+line.nodes[result.previousIndex].name+
                    ' on shared nodes = '+percent(overlap)+'.';
                card.title+='\nPath Δ compares the two propagated fields on identical integrated pixels.'+
                    '\nPixel Δ uses the fixed finer field and halves the sampling on X, Z or both.'+
                    '\nShape changes (X, Z, both) = '+[high.x,high.z,high.both].map(v=>percent(v.delta)).join(', ')+
                    '\nLargest pixel power change = '+(high.powerChange==null?'undefined':percent(high.powerChange))+
                    '\nPixel Δ on the coarser path = '+percent(low.delta)+
                    '\n'+samples.toLocaleString()+' positions per path. Up to '+x+' × '+z+' intervals per pixel.'+
                    '\n'+(converged?'Both pixel checks within '+percent(tolerance)+'.':
                        'Sampling limit reached. Detector accuracy remains uncertain.');
            } else {
                comparison(card,result,line);
                if(line.nodes[k].kind==='screen') card.title+='\nPeak FWHM (X × Z) ≈ '+widths(result);
            }
        };
        status.textContent='Preparing wavefront…';
        timer=setTimeout(()=>{
            running=running.then(async()=>{
                if(!live()) return;
                const start=performance.now();
                const settings={...p,fineWaves:refine.checked,laueModel:laue.value,waveTolerance:+tolerance.value/100,
                    adaptiveFocus:adaptive.checked,focusGrid:+focusGrid.value};
                await propagate(device,sim,settings,line,maps,E,live,report,name=>{
                    if(live()) status.textContent=E+' eV · '+name+'…';
                });
                if(!live()) return;
                for(const card of cards) card.dataset.baseTitle=card.title;
                completed=()=>diagnostics(checks,line,cards,+tolerance.value/100);
                completed();
                status.textContent=E+' eV · '+(polarized(p,line)?'σ + π':'σ')+(p.magnet?.K?' · single pole':'')+
                    ' · √(I / peak) · '+((performance.now()-start)/1000).toFixed(2)+' s';
            }).catch(error=>{
                if(!live()) return;
                status.textContent=error.message;
                for(const card of cards) if(card.querySelector('.plot').dataset.message==='Waiting') message(card,'Unavailable');
            });
        },180);
    }
    function aligned(p,line,maps) {
        const missing=line.nodes.find(n=>n.aligned===false || ![...n.center,...n.axes.flat()].every(Number.isFinite));
        availability(unsupported(p,line) || (missing && 'Alignment unresolved at '+missing.name+'.'));
        if(mode.disabled) return;
        snapshot={p,line,maps};
        choices(p,line);
        schedule();
    }
    mode.onchange=schedule;
    refine.onchange=schedule;
    tolerance.onchange=()=>{
        if(adaptive.checked) schedule();
        else completed?.();
    };
    laue.onchange=schedule;
    adaptive.onchange=focusGrid.onchange=schedule;
    energy.oninput=schedule;
    propagation.onchange=()=>{
        if(!snapshot) return;
        const mirrors=propagation.value==='mirrors';
        snapshot.p.mirrorGap=mirrors?'kirchhoff':'auto';
        snapshot.p.kirchhoff=mirrors?'all':propagation.value;
        schedule();
    };
    return {invalidate,aligned,reset};
}
