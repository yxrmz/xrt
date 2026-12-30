import {packUndulator} from './undulator.js';

// Ordered optical operations and independent sources share one coordinate
// frame in mm relative to the first source. Axes are physical unit vectors.
// Hit stores XYZ and parent, power and axial divergence for each surface,
// then an over-state bit mask padded to the next vec4 boundary.
export const maxElements=30, maxMaps=maxElements+2;
// Bound the number of solid cells and walls allocated for a user-supplied grid.
export const maxGridIndex=32;
export const pathFloats=4+6*maxElements+4;
const nodeFloats=36;
export const modelFloats=16+nodeFloats*maxElements;
const identity=[[1,0,0],[0,1,0],[0,0,1]];
const zero=[0,0,0];
const extent=[-1e20,1e20,-1e20,1e20];
const kinds={source:0,skip:0,slit:1,mirror:2,screen:3,lens:4};

export function gridBounds({dx,dz,px,pz,nx,nz}) {
    const x=nx*px+dx/2,z=nz*pz+dz/2;
    return [-x,x,-z,z];
}

export function detectors(nodes) {
    const used=new Set(nodes.flatMap(n=>n.inputs||[]));
    return nodes.flatMap((n,k)=>(n.kind==='screen' || n.terminal) && !used.has(k)?[k]:[]);
}

// Walk upstream from this detector only. A shared detector can have
// multiple disjoint last mirrors, with at most one hit per ray.
function references(nodes,screen) {
    const upstream=new Set([screen]),powered=[];
    let slit,source=0;
    for(let i=screen;i>0;i--) {
        if(!upstream.has(i)) continue;
        const n=nodes[i];
        if(n.kind==='source') source=i;
        else if(n.kind==='mirror'||n.exit) powered.push(i);
        else {
            if(!slit && n.kind==='slit') slit=i;
            for(const input of n.inputs) upstream.add(input);
        }
    }
    return powered.length?powered:[slit??source];
}

export function referenceIndex(nodes,screen=nodes.length-1) {
    return references(nodes,screen)[0];
}

export function referenceName(node) {
    if(node?.exit) return 'Lens';
    if(node?.grating) return 'Grating';
    if(node?.kind==='slit') return node.thickness?'Plate':'Aperture';
    return node?.kind==='source'?'Source':'Mirror';
}

export function optics(p) {
    const angle=p.pitch/1000;
    return new Float32Array([
        ...(p.widths||[p.size/1000,p.size*p.zRatio/1000,p.divergence/1000,p.divergence*p.dzRatio/1000]),
        p.width/2,p.height/2,p.slitY,p.mirrorY,
        Math.sin(angle),Math.cos(angle),p.sagittal,p.meridional*1000,
        p.distance*1000,p.distance*1000*Math.tan(2*angle)*p.flip,p.halfX,p.halfY
    ]);
}

export function packMagnet(p) {
    const m=p.magnet;
    if(!m) return new Float32Array(12);
    if(m.undulator) return packUndulator(p);
    const [lo,hi]=p.energies;
    const k=m.K?p.strength:0;
    const ratio=p.strength/(m.K||m.field);
    const theta=p.xPrimeMax*.001+p.widths[2],psi=p.zPrimeMax*.001+p.widths[3];
    const amplitude=k?k*m.period/(2*Math.PI*m.gamma):m.radius/ratio;
    return new Float32Array([lo,hi-lo,m.gamma,m.critical*ratio,
        k?Math.min(theta,k/m.gamma):theta,psi,k,m.periods,
        m.period,amplitude,m.diffraction,Number(m.perEV)]);
}

// The adjustable single-toroid layouts use the same GPU graph as the
// mounted layouts. Keep a vacant slit slot for their shared plot controls.
function toroidLine(p) {
    const m=optics(p),f=p.flip,s=m[8],c=m[9];
    const source={name:p.magnet?(p.magnet.K?'Wiggler':'Bending magnet'):'Source',kind:'source',center:zero};
    const mirror={name:'Toroidal mirror',kind:'mirror',inputs:[p.slitY?1:0],center:[0,p.mirrorY,0],
        axes:[[f,0,0],[0,c,f*s],[0,-s,f*c]],bounds:[-p.halfX,p.halfX,-p.halfY,p.halfY],
        r:m[10],R:m[11],round:p.round,figureIndex:p.figureIndex,overBounds:p.overBounds,thickness:p.thickness};
    const screen={name:'Screen',kind:'screen',inputs:[2],center:[0,p.mirrorY+m[12],m[13]]};
    const [x,z]=p.slitOffset||[0,0];
    return [
        source,
        {name:'Slit',kind:p.slitY?'slit':'skip',inputs:[0],center:[0,p.slitY,0],
            bounds:[x-m[4],x+m[4],z-m[5],z+m[5]]},
        mirror,screen
    ];
}

const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const offset=(p,d,t)=>p.map((v,i)=>v+t*d[i]);

// Columns of the local-to-beamline rotation Rz(yaw) Ry(roll) Rx(pitch).
// Solve pitch in the yawed, rolled frame, as in BeamLine.auto_align.
function orient(n,direction) {
    const yaw=(n.yaw||0)-(n.azimuth||0),roll=(n.roll||0)+(n.positionRoll||0);
    const c=Math.cos(yaw),s=Math.sin(yaw),cr=Math.cos(roll),sr=Math.sin(roll);
    const x=[c*cr,s*cr,-sr],y=[-s,c,0],z=[c*sr,s*sr,cr];
    let pitch=n.bragg?n.mountPitch+n.bragg:n.pitch;
    if(n.autoPitch || n.bragg && !n.absolute) {
        const b=dot(direction,y),v=dot(direction,z);
        const sine=Math.sin(n.braggTarget??n.bragg)/Math.hypot(b,v);
        if(Math.abs(sine)>1) throw Error('Cannot reach the Bragg angle at '+n.name);
        pitch=Math.asin(sine)+Math.atan2(v,b)+(n.laue?Math.PI/2:n.alpha||0);
    }
    const cp=Math.cos(pitch),sp=Math.sin(pitch);
    n.axes=[x,y.map((a,i)=>cp*a+sp*z[i]),z.map((a,i)=>cp*a-sp*y[i])];
    if(n.ellipse) {
        // Tangent-frame ellipse. The two foci are (-p cos θ, p sin θ)
        // and (q cos θ, q sin θ). Rationalize the shallow root to keep
        // micron-scale sag accurate in fp32, even very near the vertex.
        const {p,q,axis}=n.ellipse;
        const sine=Math.min(1,Math.abs(dot(axis,n.axes[2])));
        const cosine=Math.sqrt(1-sine*sine);
        const a=.5*sine*(1/p+1/q),b=.5*cosine*(1/q-1/p),d=1/(p*q);
        if(!sine || n.bounds.slice(2).some(y=>1-y*(2*b+d*y)<=0))
            throw Error('Invalid elliptical mirror extent at '+n.name);
        n.conic=[a,b,d];
    }
    if(n.autoPitch) n.pitch=pitch;
}

function place(nodes,k,origin,direction) {
    const n=nodes[k];
    let located=!n.autoCenter?.some(Boolean);
    if(n.autoCenter?.some(Boolean)) {
        // Keep fixed coordinates exactly as entered. Intersect the mean
        // ray with the first usable fixed plane in X, Y, Z order.
        for(let j=0;j<3;j++) {
            if(n.autoCenter[j] || Math.abs(direction[j])<=.001) continue;
            const t=(n.center[j]-origin[j])/direction[j];
            if(!t) continue;
            const p=offset(origin,direction,t);
            n.center=n.center.map((v,i)=>n.autoCenter[i]?p[i]:v);
            located=true;
            break;
        }
    }
    if(n.lens && !n.exit) nodes[k+1].center=offset(n.center,identity[1],n.lens.length);
    if(n.kind!=='mirror' || n.gap!==undefined) return located;
    orient(n,direction);
    if(n.bragg) {
        const second=nodes[k+1], [x,y,z]=n.axes;
        second.axes=[x.map(v=>-v),y,z.map(v=>-v)];
        second.center=offset(offset(n.center,z,second.gap),y,second.along);
    }
    return located;
}

// Seed the survey from a central ray. This also gives downstream hardware
// a well-defined pose if an upstream slit completely blocks the pilot.
function nominalLine(nodes) {
    const outgoing=[];
    for(const [k,n] of nodes.entries()) {
        if(n.kind==='source') {
            outgoing.push([n.center,n.axes[1]]);
            continue;
        }
        let [origin,direction]=outgoing[n.inputs[0]];
        place(nodes,k,origin,direction);
        if(n.kind==='mirror' && n.gap===undefined) {
            const normal=n.axes[2];
            if(n.bragg) origin=offset(n.center,normal,2*nodes[k+1].gap);
            else {
                origin=n.center;
                const dn=dot(direction,normal);
                if(n.laue) {
                    const shift=2*n.braggEnergy/nodes[n.sourceIndex].energyOrigin;
                    const tangent=offset(offset(direction,normal,-dn),n.axes[1],shift);
                    direction=offset(tangent,normal,-Math.sqrt(Math.max(0,1-dot(tangent,tangent))));
                } else if(n.alpha) {
                    // Preserve the tangential component of k+H, then choose
                    // the outward wave. The survey refines this central ray.
                    const shift=2*n.braggEnergy*Math.sin(n.alpha)/(n.energy??nodes[n.sourceIndex].energyOrigin);
                    const tangent=offset(offset(direction,normal,-dn),n.axes[1],shift);
                    direction=offset(tangent,normal,Math.sqrt(Math.abs(1-dot(tangent,tangent))));
                } else direction=offset(direction,normal,-2*dn);
            }
        }
        outgoing.push([origin,direction]);
    }
}

export function alignNode(line,k,survey) {
    // Each workgroup contributes one sum. Finish in FP64 so weak rays
    // still contribute after several narrow Bragg reflections.
    const data=new Float32Array(survey),sum=Array(8).fill(0);
    for(let i=0;i<data.length;i++) sum[i%8]+=data[i];
    const norm=Math.hypot(sum[4],sum[5],sum[6]);
    if(!sum[3] || !norm) return false;
    return place(line.nodes,k,sum.slice(0,3).map(v=>v/sum[3]),sum.slice(4,7).map(v=>v/norm));
}

export function compileLine(p) {
    const steps=p.steps||toroidLine(p);
    const source=steps[0].center;
    const nodes=steps.map((step,k)=>{
        const {center,axes=identity}=p.targets?.[step.name]||step;
        if(!(step.kind in kinds) || (step.kind!=='source' && (!step.inputs?.length || step.inputs.length>2 ||
            step.inputs.some(i=>!Number.isInteger(i)||i<0||i>=k))))
            throw Error('Invalid optical inputs for '+step.name);
        const node={...step,axes,center:center.map((v,i)=>v-source[i])};
        if(node.grid) {
            node.grid={...step.grid};
            node.bounds=gridBounds(node.grid);
        }
        return node;
    });
    const count=nodes.length,outputs=detectors(nodes),screen=p.detector??outputs.at(-1);
    // Survey with the actual optics in both modes. The material toggle
    // compares intensities on the same aligned beamline.
    const first=p.materials===false?-1:nodes.findIndex(n=>n.response);
    const weightFrom=first<0?maxMaps:first;
    const energyOrigin=p.energies[0];
    if(count>maxElements || nodes[0].kind!=='source' || !outputs.includes(screen))
        throw Error('Expected a source and terminal screen in up to '+maxElements+' elements');
    const planes=references(nodes,screen),reference=planes[0];
    for(const i of planes) nodes[i].reference=true;
    const xmlSteps=!!p.steps && !p.parts;
    const emitters=[];
    for(const [k,node] of nodes.entries()) {
        if(node.kind!=='source') {
            node.sourceIndex=nodes[node.inputs[0]].sourceIndex;
            continue;
        }
        const params=node.emission||p;
        node.sourceIndex=k;
        node.energyOrigin=params.energies[0];
        node.magnet=params.magnet;
        if(params.magnet?.undulator) {
            const {yaw,pitch}=params.magnet.undulator;
            node.axes=sourceAxes(yaw-(node.azimuth||0),pitch);
        }
        const widths=params.widths||Array.from(optics(params).slice(0,4));
        const profiles=params.profiles||Array(4).fill('normal');
        emitters.push({index:k,params,stream:p.stream??emitters.length,widths,profiles,
            angle:(params.angleX||0)/1000,energyOrigin:node.energyOrigin});
    }
    if(xmlSteps) nominalLine(nodes);
    const start=nodes[reference].center.slice();
    // Use one reference line for a detector receiving multiple paths.
    if(nodes[screen].inputs.length>1) {
        const parents=nodes[screen].inputs;
        for(let j=0;j<3;j++) start[j]=parents.reduce((sum,k)=>sum+nodes[k].center[j],0)/parents.length;
    }
    return {nodes,source,screen,outputs,reference,count,start,emitters,xmlSteps,weightFrom,energyOrigin};
}

// A source applies pitch followed by yaw to both the orbit and the rays.
export function sourceAxes(yaw,pitch) {
    const c=Math.cos(yaw),s=Math.sin(yaw),cp=Math.cos(pitch),sp=Math.sin(pitch);
    return [[c,s,0],[-s*cp,c*cp,sp],[s*sp,-c*sp,cp]];
}

// Match raycing's rectangular overEdge selectors in local coordinates.
function edgeMask(edges='') {
    const names=edges.toLowerCase();
    if(names==='all') return 15;
    return ['xmin','xmax','ymin','ymax'].reduce((mask,edge,i)=>
        names.includes(edge)?mask|(1<<i):mask,0);
}

// Layout shared by trace.wgsl and view.wgsl. A missing secondary input
// uses -1 so index 0 always means the actual source.
export function packLine(line,align=0,samples=0,emitter=line.emitters[0]) {
    const {nodes,count,reference,screen,start}=line;
    const {widths,profiles,angle,energyOrigin,index,stream}=emitter;
    const data=new Float32Array(modelFloats);
    data.set(widths);
    data.set(profiles.map(p=>p==='flat'?2:p==='normal'?1:0),4);
    data.set([count,reference,screen,angle,...start,energyOrigin],8);
    nodes.forEach(({center,axes,kind,inputs=[],bounds=extent,outer=extent,round,r,R,physical,
                    response,braggEnergy,alpha,laue,gap,along,lens,grid,grating,figureAddress,conic},k)=>{
        if(!align && line.weightFrom===maxMaps) response=0;
        // An optional bare plate has no opaque rim. Its empty outer
        // rectangle lets any ray missing both faces pass around it.
        const mask=edgeMask(nodes[k].overEdge);
        if(mask && !nodes[k].outer) outer=[1,-1,1,-1];
        if(physical && R && !r) outer=[0,0,physical[2]**2,0];
        // Plain mirrors have no mask. A negative W locates a surface map
        // in the optics buffer, leaving Z free for a bent flat's support.
        if(figureAddress) outer=[0,0,outer[2],-figureAddress];
        // A crystal has no aperture mask. Use its outer field for the
        // reference Bragg sine and the residual in eV, computed in FP64.
        if(braggEnergy) {
            const sine=Math.fround(braggEnergy/energyOrigin);
            outer=[sine,braggEnergy-energyOrigin*sine,laue||Math.sin(alpha||0),Math.cos(alpha||0)];
        }
        if(gap!==undefined) outer=[outer[0],outer[1],along,gap];
        if(grating) outer=[grating.offset,grating.orders.length,outer[2],
            grating.coefficients.length*(grating.axis==='x'?1:-1)];
        if(conic) outer=[...conic,0];
        if(lens) {
            outer=[lens.count,lens.t,Number(lens.cylinder),Number(lens.double)];
            r=.25/lens.focus;
            R=lens.zmax;
        }
        if(grid) {
            bounds=[grid.dx/2,grid.dz/2,grid.nx,grid.nz];
            outer=[grid.px,grid.pz,0,0];
        } else if(kind==='slit') {
            bounds=bounds.map((v,i)=>v??extent[i]);
            outer=outer.map((v,i)=>v??extent[i]);
        }
        const code=grid?(grid.stop?6:5):kinds[kind];
        // Source zero's unused outer box carries the active launch node,
        // independent random stream and offset into the shared energy axis.
        if(!k) outer=[index,stream,energyOrigin-line.energyOrigin,0];
        const face=laue?7:conic?6:grating?3:gap!==undefined?2:(alpha?4:0)+Number(!!round);
        data.set([...center,code,...axes[0],inputs[0]??0,...axes[1],inputs[1]??-1,
            ...axes[2],face,...bounds,...outer,k?(r||0):samples,R||0,k?Number(!!nodes[k].reference):align,
            k?(response||0):line.weightFrom,...(nodes[k].overBounds||[0,0,0,0]),
            nodes[k].thickness??0,mask,0,0],16+nodeFloats*k);
    });
    return data;
}

export function mapLimits(p,line,extents,sparse=false) {
    const {nodes,count,screen,start}=line;
    const maps=new Float32Array(8*maxMaps);
    // Invert measure()'s order-preserving keys. Zero means no hits.
    function limits(k) {
        const keys=extents.slice(4*k,4*k+4);
        if(!keys[0]) return null;
        for(let i=0;i<4;i++) {
            const key=i<2?keys[i]:~keys[i];
            keys[i]=key&0x80000000 ? key^0x80000000 : ~key;
        }
        const [right,top,left,bottom]=new Float32Array(keys.buffer);
        return [left,right,bottom,top];
    }
    // Global color span across all outgoing beams. Keep a finite interval
    // for parallel rays, including an unrefracted on-axis CRL source.
    const [lo,,,hi]=limits(maxMaps+1);
    const pad=Math.abs(lo)*.01;
    line.divergence=lo<hi?[lo,hi]:pad?[lo-pad,hi+pad]:[0,.001];
    for(let k=0;k<count;k++) {
        const node=nodes[k];
        let bounds=limits(k);
        // Preserve the unpadded footprint before fitting the visible ray
        // maps to the mechanical openings. Extra exit probes do not count.
        node.pilotBounds=extents[4*(maxMaps+2)+k]>=128?bounds:null;
        if(node.kind==='slit') {
            // Open sides and inverse masks need the transmitted pilot range.
            if(node.grid?.stop) bounds??=node.bounds;
            else {
                const measured=bounds;
                bounds=node.bounds.slice();
                for(const i of [0,2]) {
                    const lo=bounds[i],hi=bounds[i+1];
                    const span=node.aperture?.apertureDefaultSpan??10;
                    bounds[i]=lo??measured?.[i]??(hi!=null?hi-span:-span/2);
                    bounds[i+1]=hi??measured?.[i+1]??(lo!=null?lo+span:span/2);
                }
            }
        }
        // The physical sensor defines the image even when the stage is out.
        const sensor=node.kind==='screen' && node.bounds;
        if(sensor) bounds=sensor;
        if(!bounds && node.lens) bounds=node.bounds;
        if(!bounds && node.kind==='mirror') bounds=[...node.bounds.slice(2),...node.bounds.slice(0,2)];
        const [l,r,b,t]=bounds||[0,0,0,0];
        const center=p.steps && k>0 ? [(l+r)/2,(b+t)/2] : [0,0];
        // A few dozen exit samples underestimate the beam tails.
        const pad=sensor?1:node.kind==='slit'?1.1:sparse && k===screen?1.6:1.12;
        const x=Math.max(.001,pad*Math.max(r-center[0],center[0]-l));
        const y=Math.max(.001,pad*Math.max(t-center[1],center[1]-b));
        const aspect=x*(node.kind==='mirror'?Math.abs(node.axes[2][1]):1)/y;
        const nx=aspect>2?512:aspect<.5?128:256;
        maps.set([x,y,nx,65536/nx],4*k);
        maps.set(center,4*(maxMaps+k));
    }
    const span=[.001,.001];
    // Follow the measured chief ray, including a displaced or tilted focus.
    for(const [i,point] of [start,nodes[screen].center].entries()) {
        const [l,r,b,t]=limits(count+i)||[point[0],point[0],point[2],point[2]];
        const x=p.steps?(l+r)/2:point[0],z=p.steps?(b+t)/2:point[2];
        maps.set([x,z],4*(maxMaps+count+i));
        span[0]=Math.max(span[0],r-x,x-l);
        span[1]=Math.max(span[1],t-z,z-b);
    }
    const margin=sparse?1.6:1.15;
    maps.set([1,span[0]*margin,512,128,1,span[1]*margin,512,128],4*count);
    return maps;
}
