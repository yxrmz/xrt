// One source, ordered optical operations and a terminal detector. Positions
// are in mm relative to the source. Axes are physical unit vectors.
// Keep Hit aligned to vec4f even with its trailing array of scalar powers.
export const maxElements=20, maxMaps=maxElements+2;
// Bound the number of solid cells and walls allocated for a user-supplied grid.
export const maxGridIndex=32;
export const pathFloats=4+5*maxElements;
const identity=[[1,0,0],[0,1,0],[0,0,1]];
const zero=[0,0,0];
const extent=[-1e20,1e20,-1e20,1e20];
const kinds={source:0,skip:0,slit:1,mirror:2,screen:3,lens:4};

export function gridBounds({dx,dz,px,pz,nx,nz}) {
    const x=nx*px+dx/2,z=nz*pz+dz/2;
    return [-x,x,-z,z];
}

// An unfocused beam also has longitudinal sections.
export function referenceIndex(nodes) {
    const powered=nodes.findLastIndex(n=>n.kind==='mirror'||n.exit);
    return powered>=0?powered:Math.max(0,nodes.findLastIndex(n=>n.kind==='slit'));
}

export function referenceName(node) {
    if(node?.exit) return 'Lens';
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
        r:m[10],R:m[11]};
    const screen={name:'Screen',kind:'screen',inputs:[2],center:[0,p.mirrorY+m[12],m[13]]};
    const [x,z]=p.slitOffset||[0,0];
    return [
        source,
        {name:'Slit',kind:p.slitY?'slit':'skip',inputs:[0],center:[0,p.slitY,0],
            bounds:[x-m[4],x+m[4],z-m[5],z+m[5]]},
        mirror,screen
    ];
}

function pitchAxes(pitch,flip=1) {
    const c=Math.cos(pitch),s=Math.sin(pitch);
    return [[flip,0,0],[0,c,flip*s],[0,-s,flip*c]];
}

// Place the two parallel faces in the same crystal frame. The channel
// gap is a normal displacement, not a vertical or longitudinal offset.
function setChannel(first,second,incoming) {
    // A numeric DCM angle is in the beamline frame. Energy setpoints
    // specify the glancing angle relative to the incoming beam instead.
    const pitch=first.absolute?first.mountPitch+first.bragg:incoming+first.bragg;
    first.axes=pitchAxes(pitch);
    second.axes=pitchAxes(-pitch,-1);
    second.center=first.center.map((v,j)=>v+second.gap*first.axes[2][j]+second.along*first.axes[1][j]);
    return pitch;
}

// Seed the survey from a central ray. This also gives downstream hardware
// a well-defined pose if an upstream slit completely blocks the pilot.
function nominalLine(nodes) {
    let z=0,y=0,angle=0;
    for(const [k,n] of nodes.entries()) {
        if(n.autoZ) n.center[2]=z+(n.center[1]-y)*Math.tan(angle);
        if(n.lens && !n.exit) {
            nodes[k+1].center=[n.center[0],n.center[1]+n.lens.length,n.center[2]];
        } else if(n.bragg) {
            const pitch=setChannel(n,nodes[k+1],angle);
            const shift=2*nodes[k+1].gap*Math.cos(pitch-angle);
            z=n.center[2]+shift/Math.cos(angle);
            y=n.center[1];
        } else if(n.pitch!==undefined) {
            n.axes=pitchAxes(n.pitch,n.flip);
            angle=2*n.pitch*n.flip-angle;
            [,y,z]=n.center;
        }
    }
}

export function alignNode(line,k,survey) {
    const n=line.nodes[k];
    const [dy,dz,tilt,count]=new Int32Array(survey,16*(maxMaps+1+k),4);
    if(!count) return;
    const slope=tilt*1e-7/count;
    n.center[2]+=(dz*.001-dy*.1*slope)/count;
    if(n.lens) line.nodes[k+1].center[2]=n.center[2];
    if(n.bragg) setChannel(n,line.nodes[k+1],Math.atan(slope));
}

export function compileLine(p) {
    const steps=p.steps||toroidLine(p);
    const source=steps[0].center;
    const nodes=steps.map((step,k)=>{
        const {center,axes=identity}=p.targets?.[step.name]||step;
        if(!(step.kind in kinds) || (k && (!step.inputs.length || step.inputs.length>2 ||
            step.inputs.some(i=>!Number.isInteger(i)||i<0||i>=k))))
            throw Error('Invalid optical inputs for '+step.name);
        const node={...step,axes,center:center.map((v,i)=>v-source[i])};
        if(node.grid) {
            node.grid={...step.grid};
            node.bounds=gridBounds(node.grid);
        }
        return node;
    });
    const count=nodes.length,screen=count-1;
    if(p.materials===false) nodes.forEach(n=>n.response=0);
    const first=nodes.findIndex(n=>n.response);
    const weightFrom=first<0?maxMaps:first;
    const energyOrigin=p.energies[0];
    if(count>maxElements || nodes[0].kind!=='source' || nodes[screen].kind!=='screen')
        throw Error('Expected a source and terminal screen in up to '+maxElements+' elements');
    const reference=referenceIndex(nodes);
    const serial=!!p.steps && !p.parts;
    if(serial) nominalLine(nodes);
    const start=nodes[reference].center.slice();
    // Use one reference line for a detector receiving multiple paths.
    if(nodes[screen].inputs.length>1) {
        const parents=nodes[screen].inputs;
        for(let j=0;j<3;j++) start[j]=parents.reduce((sum,k)=>sum+nodes[k].center[j],0)/parents.length;
    }
    const widths=p.widths||Array.from(optics(p).slice(0,4));
    const profiles=p.profiles||Array(4).fill('normal');
    return {nodes,source,screen,reference,count,start,widths,profiles,serial,weightFrom,energyOrigin,angle:(p.angleX||0)/1000};
}

// Layout shared by trace.wgsl and view.wgsl. A missing secondary input
// uses -1 so index 0 always means the actual source.
export function packLine(line) {
    const {nodes,count,reference,screen,widths,profiles,start,angle}=line;
    const data=new Float32Array(16+28*maxElements);
    data.set(widths);
    data.set(profiles.map(p=>p==='flat'?2:p==='normal'?1:0),4);
    data.set([count,reference,screen,angle,...start,line.energyOrigin],8);
    nodes.forEach(({center,axes,kind,inputs=[],bounds=extent,outer=extent,round,r,R,physical,
                    autoZ,response,braggEnergy,gap,along,lens,grid},k)=>{
        if(physical && R && !r) outer=[0,0,physical[2]**2,0];
        // A crystal has no aperture mask. Use its outer field for the
        // reference Bragg sine and the residual in eV, computed in FP64.
        if(braggEnergy) {
            const sine=Math.fround(braggEnergy/line.energyOrigin);
            outer=[sine,braggEnergy-line.energyOrigin*sine,0,0];
        }
        if(gap!==undefined) outer=[outer[0],outer[1],along,gap];
        if(lens) {
            outer=[lens.count,lens.t,Number(lens.cylinder),Number(lens.double)];
            r=.25/lens.focus;
            R=lens.zmax;
        }
        if(grid) {
            bounds=[grid.dx/2,grid.dz/2,grid.nx,grid.nz];
            outer=[grid.px,grid.pz,0,0];
        } else if(kind==='slit') bounds=bounds.map((v,i)=>v??extent[i]);
        const code=grid?(grid.stop?6:5):kinds[kind];
        data.set([...center,code,...axes[0],inputs[0]??0,...axes[1],inputs[1]??-1,
            ...axes[2],gap===undefined?Number(!!round):2,...bounds,...outer,r||0,R||0,Number(!!autoZ && line.serial),
            k?(response||0):line.weightFrom],16+28*k);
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
    for(let k=0;k<count;k++) {
        const node=nodes[k];
        let bounds=limits(k);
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
        if(!bounds && node.lens) bounds=node.bounds;
        if(!bounds && node.kind==='mirror') bounds=[...node.bounds.slice(2),...node.bounds.slice(0,2)];
        const [l,r,b,t]=bounds||[0,0,0,0];
        const center=p.steps && k>0 ? [(l+r)/2,(b+t)/2] : [0,0];
        // A few dozen exit samples underestimate the beam tails.
        const pad=node.kind==='slit'?1.1:sparse && k===screen?1.6:1.12;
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
