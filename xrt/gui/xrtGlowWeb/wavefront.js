// Opt-in single-energy preview. Geometry, aperture openings and pilot ranges
// come from the completed ray survey. No sampled ray contributes to a field.
import {dot,sub,add,cross,unit,outgoing,reflected,incident,incidentBounds,limits,slitOrders,grid,acrossGap,mirrorGap} from './waveGeometry.js';
import {probe,compare,assess,pupilOverlap} from './waveComparison.js';
import {sampleFocus,pixels} from './waveFocus.js';
import {capture,fieldChange,isolate} from './waveConvergence.js';
import {waveGPU} from './waveGPU.js';
import {laueResponse} from './laue.js';

export function unsupported(p,line) {
    if(p.layout) return (p.reason?p.reason+'. ':'')+(p.sourcePaths?'Select a traceable source path for wave propagation.':
        'Waves require a ray trace. This layout has no supported source path.');
    if(p.parts) return 'Mounted assemblies are not supported for waves.';
    if(p.figureErrors) return 'This surface error model is not available for waves.';
    if(p.figures?.length && p.applyFigures!==false) return 'Turn off surface figure errors to use waves.';
    const nodes=line?.nodes||p.steps||[];
    if(nodes.filter(n=>n.kind==='source').length>1) return 'Waves require a single source.';
    if(p.magnet?.undulator?.R0) return 'Undulator waves require the far-field orbit model.';
    if(p.angleX || line?.emitters[0].angle) return 'Horizontal source steering is not supported for waves.';
    let previous=0;
    for(const [i,n] of nodes.entries()) {
        if(n.kind==='skip') continue;
        const why=reason=>'Wave propagation does not support '+reason+' at '+n.name+'.';
        if(i && (n.inputs?.length!==1 || n.inputs[0]!==previous)) return why('branched beam paths');
        previous=i;
        if(n.overEdge) return why('optional plates');
        if(n.lens || n.kind==='lens') return why('refractive lenses');
        if(n.grating) {
            const g=n.grating;
            if(n.R || g.axis!=='y' || g.coefficients.length!==1 || !g.coefficients[0] ||
                g.orders.length!==1 || Math.abs(g.orders[0])>25)
                return why('curved, variable-density or multiple-order gratings');
            if(!g.profile && g.efficiency==null) return why('gratings without a profile or order efficiency');
        }
        if(n.alpha) return why('asymmetric diffraction');
        if((n.round && n.kind!=='slit') || n.grid) return why(n.grid?'aperture grids':'round optics');
        if(!['source','mirror','slit','screen'].includes(n.kind)) return why(n.kind);
        if(n.kind==='slit') {
            if(!n.bounds?.every(x=>x===null || Number.isFinite(x) && Math.abs(x)<1e8)) return why('invalid slit limits');
            for(const j of [0,2])
                if((n.bounds[j]??-Infinity)>=(n.bounds[j+1]??Infinity)) return why('closed slits');
        }
        if(line && i && n.gap===undefined && n.center[1]<=nodes[n.inputs[0]].center[1])
            return why('backward or coincident surfaces');
    }
    if(!p.magnet && !(p.divergence>0 && p.dzRatio>0 || p.widths?.[2]>0 && p.widths[3]>0))
        return 'Waves need a source with finite angular extent in both directions.';
}

export function polarized(p,line) {
    return !!p.magnet?.undulator || line.nodes.some(n=>n.laue || n.grating || n.yaw || n.conic ||
        Math.abs(Math.sin((n.positionRoll||0)+(n.roll||0)))>1e-7 ||
        Math.abs(n.axes[0][0])<.999999);
}

// Use the line of grid centers as the longitudinal axis. Subtract each
// carrier's axial part in FP64 before uploading. For a short wide gap this
// avoids subtracting million-radian phases near the stationary point.
async function diffract(gpu,from,to,k,live) {
    const origin=from.samples[from.mid],target=to.anchor||to.samples[to.mid];
    const distance=sub(target.pos,origin.pos),L=Math.hypot(...distance),u=unit(distance);
    const x=unit(add([1,0,0],u,-u[0]));
    const z=unit([0,-u[2],u[1]]);
    const rotate=v=>[dot(v,x),dot(v,u),dot(v,z)];
    const points=new Float32Array(12*from.samples.length);
    from.samples.forEach(({pos,normal,direction,exit,path},i)=>{
        const s=rotate(sub(pos,origin.pos));
        // The diffracted Laue port emits through the back of the plate.
        const outward=from.node.laue?normal.map(v=>-v):normal;
        points.set([...s,(path-origin.path)-s[1],...rotate(outward),Math.abs(dot(normal,exit||direction)),
            from.field[2*i],from.field[2*i+1]],12*i);
    });
    const receivers=new Float32Array(4*to.samples.length);
    to.samples.forEach(({pos,path},i)=>{
        const d=rotate(sub(pos,origin.pos));
        const A=to.node.kind==='screen'?Math.hypot(...d)-L:path-target.path;
        receivers.set([...d,A-(d[1]-L)],4*i);
    });
    const scale=k*from.dx*from.dy/(4*Math.PI);
    to.sigma=from.sigma;
    for(const pol of from.pi?['field','pi']:['field']) {
        if(pol==='pi') for(let i=0;i<from.samples.length;i++) {
            points[12*i+8]=from.pi[2*i];
            points[12*i+9]=from.pi[2*i+1];
        }
        const raw=await gpu.integrate(points,receivers,from.nx,from.ny,k);
        if(!live()) return;
        for(let i=0;i<raw.length;i+=2) {
            const a=raw[i],b=raw[i+1];
            raw[i]=scale*b;
            raw[i+1]=-scale*a;
        }
        to[pol]=raw;
    }
}

function illumination(p,line,theta,psi) {
    if(p.magnet) {
        const mrad=1e-3*(1+8*Number.EPSILON);
        return +(Math.abs(theta)<=p.xPrimeMax*mrad && Math.abs(psi)<=p.zPrimeMax*mrad);
    }
    const {widths,profiles}=line.emitters[0];
    const envelope=(x,i)=>profiles[i]==='flat'?+(Math.abs(x)<=widths[i]/2):Math.exp(-.25*(x/widths[i])**2);
    return envelope(theta,2)*envelope(psi,3);
}

// Resolve the common transverse frame of each front into the local s,p
// axes, apply the complex response, and return to a common outgoing frame.
function rotate(g,i,from,to,d) {
    const a=dot(from,to)-dot(from,d)*dot(to,d),b=dot(to,cross(from,d));
    const norm=Math.hypot(a,b);
    if(!norm) return;
    for(let j=2*i;j<2*i+2;j++) {
        const s=g.field[j],p=g.pi[j];
        g.field[j]=(a*s+b*p)/norm;
        g.pi[j]=(a*p-b*s)/norm;
    }
}

function multiply(field,i,c,s) {
    const a=field[2*i],b=field[2*i+1];
    field[2*i]=a*c-b*s;
    field[2*i+1]=a*s+b*c;
}

// The solver returns flux-normalized amplitudes. Interpolate complex
// values across the incidence range, never wrapped phases or intensities.
async function blazeResponse(gpu,grating,E,data) {
    let lo=90,hi=0;
    for(let i=2;i<data.length;i+=4) {
        const angle=Math.asin(data[i])*180/Math.PI;
        lo=Math.min(lo,angle);
        hi=Math.max(hi,angle);
    }
    const count=hi-lo<1e-6?1:17;
    const angles=Array.from({length:count},(_,i)=>lo+(hi-lo)*i/Math.max(1,count-1));
    const fields=await gpu.blaze(grating,E,angles);
    for(let i=0;i<data.length;i+=4) {
        const t=count===1?0:(Math.asin(data[i+2])*180/Math.PI-lo)*(count-1)/(hi-lo);
        const k=Math.min(Math.floor(t),count-1),j=Math.min(k+1,count-1);
        for(let c=0;c<4;c++) data[i+c]=fields[4*k+c]+(t-k)*(fields[4*j+c]-fields[4*k+c]);
    }
    return data;
}

async function response(gpu,p,line,g,index,E,first,live) {
    const n=g.node,material=n.response && p.materials!==false;
    const undulator=first && p.magnet?.undulator,magnet=!!(first && p.magnet && !undulator);
    const data=(material && !n.laue) || magnet?new Float32Array(4*g.samples.length):null;
    const angles=undulator?new Float64Array(g.field.length):null;
    const source=line.nodes[0].axes;
    if(first && g.ref.spatial) {
        g.pi=new Float32Array(g.field.length);
        g.sigma=source[0];
    }
    if(!first && !material && !g.reverse && !n.shift && !n.round && !(g.pi && n.kind==='mirror')) return;
    g.samples.forEach(({normal,direction,path,blocked},i)=>{
        const theta=dot(direction,source[0]),psi=dot(direction,source[2]),axial=dot(direction,source[1]);
        data?.set([theta/axial,psi/axial,Math.min(1,Math.abs(dot(direction,unit(normal)))),0],4*i);
        if(first) g.field[2*i]=illumination(p,line,theta/axial,psi/axial)/path;
        if(angles && g.field[2*i]) {
            angles[2*i]=theta;
            angles[2*i+1]=psi;
        }
        if(blocked) {
            g.field[2*i]=g.field[2*i+1]=0;
            if(g.pi) g.pi[2*i]=g.pi[2*i+1]=0;
        }
    });
    if(angles) {
        const fields=await gpu.undulator(p,E,angles);
        if(!live()) return;
        for(let i=0;i<g.samples.length;i++) {
            const weight=g.field[2*i];
            g.field[2*i]=weight*fields[4*i];
            g.field[2*i+1]=weight*fields[4*i+1];
            g.pi[2*i]=weight*fields[4*i+2];
            g.pi[2*i+1]=weight*fields[4*i+3];
        }
    }
    // A tabulated single-order intensity supplies a real amplitude. The
    // groove phase below is still required even without a blaze profile.
    // A first-surface Laue plate needs the incident source envelope
    // before its angular decomposition. Index zero selects just the source.
    let factors=!data?null:n.grating?.profile?await blazeResponse(gpu,n.grating,E,data):
        await gpu.factors(data,n.laue?0:index,E-line.energyOrigin,magnet);
    if(!live()) return;
    if(n.laue && factors) {
        for(let i=0;i<g.samples.length;i++) g.field[2*i]*=factors[4*i];
        factors=null;
    }
    const chief=g.samples[g.mid];
    if(n.grating && factors) {
        const j=4*g.mid;
        g.efficiency=[j,j+2].map(k=>factors[k]**2+factors[k+1]**2);
    }
    const axis=s=>unit(cross(s.direction,n.laue?n.axes[1]:s.normal));
    const sigma=g.pi && n.kind==='mirror'?axis(chief):null;
    if(n.laue && material) {
        for(const [i,s] of g.samples.entries()) rotate(g,i,g.sigma,axis(s),s.direction);
        factors=await laueResponse(gpu,line,g,index,E,live);
        if(!live()) return;
    }
    for(const [i,s] of g.samples.entries()) {
        const local=sigma && axis(s);
        if(sigma && !(n.laue && material)) rotate(g,i,g.sigma,local,s.direction);
        if(factors) {
            multiply(g.field,i,factors[4*i],factors[4*i+1]);
            if(g.pi) multiply(g.pi,i,factors[4*i+2],factors[4*i+3]);
        }
        if(sigma || n.shift) {
            const normal=unit(s.normal);
            s.exit=outgoing(s.direction,normal,n.shift,n.laue);
            if(!s.exit) throw Error('Evanescent diffraction order at '+n.name);
            if(n.shift) {
                // The linear groove or lattice phase belongs to the outgoing eikonal.
                // Remove the projected-area ratio from the flux amplitudes.
                s.path+=dot(n.shift,sub(s.pos,n.center));
                if(n.exitDepth) s.pos=add(s.pos,normal,-n.exitDepth);
                // Spectral Laue models already return electric fields.
                const scale=n.laue && material && !factors?1:Math.sqrt(Math.abs(dot(s.direction,normal)/dot(s.exit,normal)));
                multiply(g.field,i,scale,0);
                if(g.pi) multiply(g.pi,i,scale,0);
            }
            if(sigma) rotate(g,i,local,sigma,s.exit);
        }
    }
    if(sigma) g.sigma=sigma;
}

// The view shows relative intensity independently for each optic. Renormalize
// by a common real factor per leg so weak reflected fields stay representable.
function footprint(g,method,logGain=0) {
    const {nx,ny,field}=g,mirror=g.node.kind==='mirror';
    const intensity=new Float32Array(nx*ny);
    let peak=0,total=0,fallback=0,power=0;
    for(let i=0;i<nx*ny;i++) {
        const x=i%nx,y=Math.floor(i/nx);
        const index=mirror?(g.reverse?nx-1-x:x)*ny+y:i;
        intensity[index]=field[2*i]**2+field[2*i+1]**2+(g.pi?g.pi[2*i]**2+g.pi[2*i+1]**2:0);
        total+=intensity[index];
        if(g.samples[i].fallback) fallback+=intensity[index];
        // The unnormalized surface normal includes the sag Jacobian.
        const {direction,normal,exit}=g.samples[i];
        const weight=(x===0||x===nx-1 ? .5 : 1)*(y===0||y===ny-1 ? .5 : 1);
        power+=weight*intensity[index]*Math.abs(dot(exit||direction,normal));
        peak=Math.max(peak,intensity[index]);
    }
    if(!Number.isFinite(peak)) throw Error('Unresolved wavefront at '+g.node.name);
    if(peak) {
        const scale=1/Math.sqrt(peak);
        for(let i=0;i<field.length;i++) field[i]*=scale;
        if(g.pi) for(let i=0;i<field.length;i++) g.pi[i]*=scale;
    }
    const cropped=g.node.kind==='slit' && g.span.some((w,j)=>
        w<(g.node.bounds[2*j+1]??Infinity)-(g.node.bounds[2*j]??-Infinity));
    return {nx:mirror?ny:nx,ny:mirror?nx:ny,intensity,peak,method,cropped,coneLimited:!!g.incidentSpan,
        efficiency:g.efficiency,exitDepth:g.node.exitDepth,laueModel:g.node.laueModel,
        blazed:!!g.node.grating?.profile,focal:g.focal,
        logPower:logGain+Math.log(power*g.dx*g.dy),
        fallback:g.fallback?fallback/total:null,
        span:mirror?g.span.slice().reverse():g.span,center:mirror?g.center.slice().reverse():g.center};
}

// Total variation of normalized intensities on the shared nodes. Compare
// two independent propagations, including errors inherited from upstream.
function difference(low,high) {
    const sx=(high.nx-1)/(low.nx-1),sy=(high.ny-1)/(low.ny-1);
    const shared=low.intensity.map((_,i)=>high.intensity[
        Math.floor(i/low.nx)*sy*high.nx+(i%low.nx)*sx]);
    const sum=v=>v.reduce((a,b)=>a+b,0);
    const a=sum(low.intensity),b=sum(shared);
    if(!a || !b) return 1;
    return .5*shared.reduce((s,v,i)=>s+Math.abs(low.intensity[i]/a-v/b),0);
}

export function kirchhoffMode(p) {
    // Legacy links requested Kirchhoff on the mirror pairs alone.
    return p.mirrorGap==='kirchhoff'?'mirrors':p.kirchhoff??'all';
}

async function trace(gpu,p,line,maps,E,live,report,progress,fine,stop=line.nodes.length,start) {
    const mode=kirchhoffMode(p);
    const lambda=.001239841984332/E,k=2*Math.PI/lambda;
    const source=line.nodes[0],{widths}=line.emitters[0];
    const extent=i=>1000*widths[i]*(line.emitters[0].profiles[i]==='flat' ? .5 : 3);
    const a=p.magnet?p.xPrimeMax:extent(2),b=p.magnet?p.zPrimeMax:extent(3);
    const spatial=polarized(p,line);
    let {ref={origin:source.center,launch:source.axes[1],spatial},prev,previousIndex,logGain=0}=start||{};
    for(const [index,node] of line.nodes.entries()) {
        if(index>=stop) break;
        if(start && index<=start.previousIndex) continue;
        const gr=node.grating;
        const shift=node.laue?2*node.braggEnergy/E:gr?lambda*gr.orders[0]*gr.coefficients[0]:0;
        const n=gr||node.laue?{...node,shift:node.axes[1].map(v=>v*shift)}:node;
        if(node.laue && node.response && p.materials!==false) {
            n.laueModel=p.laueModel??'exit';
            if(n.laueModel==='exit') n.exitDepth=node.thickness;
        }
        if(!live()) return;
        if(n.kind==='skip') continue;
        progress(n.name);
        if(!index) {
            if(!fine) continue;
            // Display angular intensity. A zero-emittance point has no spatial footprint.
            const angular=grid({...source,center:add(source.center,source.axes[1],1000)},[-a,a,-b,b],97,65,ref);
            angular.field=new Float32Array(2*angular.samples.length);
            await response(gpu,p,line,angular,0,E,true,live);
            if(!live()) return;
            report(0,{...footprint(angular,p.magnet?.undulator?'Undulator':p.magnet?.K?'Single pole':'Angular'),angular:true});
            continue;
        }
        let g,method,transported,local;
        const force=spatial || mode==='all' || mode===String(index) ||
            (mode==='mirrors' && n.gap===undefined);
        if(n.gap!==undefined && !force) {
            g=acrossGap(prev,n);
            transported=probe(g);
            method='DCM transport';
        } else {
            const aperture=limits(n,index,maps,prev,lambda);
            const bounds=!prev && p.magnet?.undulator?
                incidentBounds(n,source,aperture,a*.001,b*.001):aperture;
            // Resolve the long axis of grazing mirrors and the aberrated
            // pupil on the first aperture following a curved mirror. Both
            // runs share screen pixels and double the same panel orders.
            const mirror=n.kind==='mirror',screen=n.kind==='screen';
            const grazing=mirror && Math.abs(dot(ref.axis||ref.launch,n.axes[2]))<.05;
            const pupil=n.kind==='slit' && prev?.node.R;
            // The short pre-mirror to grating flight needs both axes.
            // Undersampling its phase can corrupt power at the next focus
            // even when the intensity on the grating itself looks stable.
            const dense=p.fineWaves || (mirror && line.count<=4) || pupil ||
                n.grating || line.nodes[index+1]?.grating;
            const next=line.nodes.slice(index+1).find(s=>s.kind!=='screen' && s.kind!=='skip');
            const [xOrder,yOrder]=slitOrders(n,next,bounds,k);
            // The optional downstream order changes neither the frozen
            // mirror nor the minimum sampling needed for short gaps.
            const selected=start && [97,193,385].includes(p.focusGrid)?p.focusGrid-1:0;
            // Resolve the rocking curve and the diffracted fringes.
            // Compare on identical points at the terminal slit.
            const count=(high,order)=>screen?129:n.terminal?193:
                n.laue?1+(p.fineWaves?384:192)/(fine?1:2):
                1+Math.max(selected||(high?192:96),order)/(fine?1:2);
            g=grid(n,bounds,count(dense,xOrder),count(dense||grazing,yOrder),ref);
            g.bounds=bounds;
            if(bounds!==aperture) g.incidentSpan=g.span;
            if(!prev) {
                g.field=new Float32Array(2*g.samples.length);
                method='Incident';
            } else if(!force && mirrorGap(prev,g,lambda)) {
                transported=probe(g);
                method='Eikonal mirror pair';
            }
        }
        if(prev) {
            if(transported) {
                const check={...transported};
                await diffract(gpu,prev,check,k,live);
                if(!live()) return;
                local=compare(prev,check,transported);
            } else {
                await diffract(gpu,prev,g,k,live);
                if(!live()) return;
                method='Kirchhoff';
                local=compare(prev,g);
            }
        }
        await response(gpu,p,line,g,index,E,!prev,live);
        if(!live()) return;
        const result=footprint(g,method,logGain);
        await report(index,{...result,local,previousIndex,fromFocus:prev?.focal},g,prev,logGain);
        if(!live()) return;
        if(n.kind==='screen') continue;
        // Restore the upstream normalizations for relative power estimates.
        // Observing a screen cannot alter the gain on the next leg.
        logGain+=Math.log(result.peak);
        if(n.kind==='mirror') ref=reflected(ref,n);
        prev=g;
        previousIndex=index;
    }
    return {prev,previousIndex,ref,logGain};
}

// A common outgoing field makes a downstream refinement meaningful only
// if at least one more surface emits before the terminal detector.
export function focusAnchor(line) {
    if(!line || line.screen!==line.nodes.length-1) return -1;
    let emitter=false;
    for(let i=line.screen-1;i>0;i--) {
        const n=line.nodes[i];
        if(n.kind==='skip' || n.kind==='screen') continue;
        if(n.kind==='mirror' && (n.R || n.r || n.conic)) return emitter?i:-1;
        emitter=true;
    }
    return -1;
}

async function detector(gpu,line,maps,E,inputs,live,progress,toleranceTarget) {
    const index=line.screen,n=line.nodes[index],lambda=.001239841984332/E;
    const {prev,ref,logGain}=inputs[1];
    const [l,r,b,t]=limits(n,index,maps,prev,lambda);
    const center=[(l+r)/2,(b+t)/2],span=[r-l,t-b];
    const [X,Y,Z]=n.axes;
    // Keep the FP32 longitudinal carrier fixed across all adaptive batches.
    const anchor={pos:add(add(n.center,X,center[0]),Z,center[1])};
    const evaluate=async points=>{
        const samples=[];
        for(let i=0;i<points.length;i+=2) {
            const pos=add(add(anchor.pos,X,points[i]*span[0]),Z,points[i+1]*span[1]);
            samples.push({pos,projection:Math.abs(dot(incident(ref,pos).direction,Y))});
        }
        const values=[];
        for(const input of inputs) {
            const to={node:n,samples,anchor};
            await diffract(gpu,input.prev,to,2*Math.PI/lambda,live);
            if(!live()) return;
            const {field,pi}=to;
            const intensity=new Float64Array(samples.length);
            for(let j=0;j<samples.length;j++) {
                const i=2*j;
                intensity[j]=samples[j].projection*(field[i]**2+field[i+1]**2+
                    (pi?pi[i]**2+pi[i+1]**2:0));
                if(!Number.isFinite(intensity[j])) throw Error('Unresolved focus at '+n.name);
            }
            values.push(intensity);
        }
        return values;
    };
    const data=await sampleFocus(evaluate,live,count=>progress(n.name+' · '+count+' samples'),
        {tolerance:toleranceTarget});
    if(!live()) return;
    const {history,images,converged,tolerance}=data;
    const area=span[0]*span[1]/pixels**2;
    // Both emitters were normalized independently. Restore their gains
    // before comparing power, including at intermediate detector levels.
    for(const {low,high,propagation} of history) {
        low.logPower=inputs[0].logGain+Math.log(low.power*area);
        high.logPower=logGain+Math.log(high.power*area);
        propagation.powerChange=low.power?Math.expm1(high.logPower-low.logPower):null;
    }
    const {high,propagation}=history.at(-1);
    const intensity=images[1];
    return {nx:pixels,ny:pixels,span,center,intensity,peak:Math.max(...intensity),
        method:'Kirchhoff',previousIndex:inputs[1].previousIndex,delta:propagation.delta,
        logPower:high.logPower,powerChange:propagation.powerChange,
        detector:{history,converged,tolerance,coarse:images[0],
            overlap:pupilOverlap(inputs[0].prev,prev,2*Math.PI/lambda)}};
}

// Make the receiver identical to the coarse run. Only the incident
// emitter changes. Apply the receiving optic too, including nonlocal
// crystal filtering. Never let a test field enter the next integral.
function receiver(gpu,p,line,index,E,live,target,gain) {
    const k=2*Math.PI*E/.001239841984332;
    return async from=>{
        // response() changes exit directions and the carrier for gratings
        // and Laue plates. Keep the original receiver for the next trial.
        const g={...target,samples:target.samples.map(s=>({...s}))};
        await diffract(gpu,from,g,k,live);
        if(!live()) return;
        await response(gpu,p,line,g,index,E,false,live);
        if(!live()) return;
        return capture(g,footprint(g,'Kirchhoff',gain));
    };
}

export async function propagate(device,sim,p,line,maps,E,live,report,progress) {
    const gpu=await waveGPU(device,sim,live),coarse=[],changes=[];
    const k=2*Math.PI*E/.001239841984332;
    const anchor=p.adaptiveFocus?focusAnchor(line):-1;
    const end=anchor<0?line.nodes.length:anchor+1;
    const save=(i,r,g)=>{coarse[i]={...r,field:capture(g,r),bounds:g.bounds};};
    await trace(gpu,p,line,maps,E,live,save,()=>{},false,end);
    if(!live()) return;
    const show=async(i,result,g,prev,logGain)=>{
        const low=coarse[i],{previousIndex}=result;
        if(low) {
            const high=capture(g,result);
            const fixed=anchor>=0 && previousIndex===anchor;
            const incident=!prev;
            const transport=low.method!==result.method || !incident && result.method!=='Kirchhoff';
            let check;
            if(incident || fixed || transport) {
                const path=fieldChange(low.field,high,k);
                check={path,local:transport?undefined:path,incident,fixed,transport};
            } else {
                progress(g.node.name+' · checking axes');
                const target=grid(g.node,low.bounds,low.field.nx,low.field.ny,g.ref);
                check=await isolate(low.field,high,prev,k,
                    receiver(gpu,p,line,i,E,live,target,logGain),live);
                if(!live()) return;
            }
            result.check={...check,previousIndex};
            if(!incident) {
                result.delta=difference(low,result);
                const power=Math.expm1(result.logPower-low.logPower);
                if(Number.isFinite(power)) result.powerChange=power;
                changes[i]=Math.max(result.delta,Math.abs(result.powerChange||0));
                result.local=assess(low.local,result.local);
                if(result.local) result.local.upstream=changes[previousIndex]||0;
            }
            coarse[i]=null;
        }
        if(anchor>=0 && i>anchor) result.fixedAt=line.nodes[anchor].name;
        report(i,result);
    };
    const fixed=await trace(gpu,p,line,maps,E,live,show,progress,true,end);
    if(anchor<0 || !live()) return;
    // Reuse the same normalized complex amplitudes, accumulated gain and
    // eikonal on both branches. Neither branch mutates the emitting grid.
    changes[anchor]=0;
    const low=await trace(gpu,p,line,maps,E,live,save,progress,false,line.screen,fixed);
    if(!live()) return;
    const high=await trace(gpu,p,line,maps,E,live,show,progress,true,line.screen,fixed);
    if(!live()) return;
    const result=await detector(gpu,line,maps,E,[low,high],live,progress,p.waveTolerance);
    if(!live()) return;
    // Integrated pixels contain no phase. Check the complex field on a
    // separate fixed probe over the same window, never on averaged pixels.
    const i=line.screen,n=line.nodes[i],{center,span,previousIndex}=result;
    progress(n.name+' · checking axes');
    const bounds=center.flatMap((c,j)=>[c-span[j]/2,c+span[j]/2]);
    const target=grid(n,bounds,65,65,high.ref);
    const evaluate=gain=>receiver(gpu,p,line,i,E,live,target,gain);
    const a=await evaluate(low.logGain)(low.prev);
    if(!live()) return;
    const b=await evaluate(high.logGain)(high.prev);
    if(!live()) return;
    const check=await isolate(a,b,high.prev,k,evaluate(high.logGain),live);
    if(!live()) return;
    const {converged}=result.detector;
    result.check={...check,previousIndex,probe:65,detector:{converged,
        delta:result.delta,powerChange:result.powerChange}};
    result.fixedAt=line.nodes[anchor].name;
    report(i,result);
}
