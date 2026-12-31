import {braggAngle} from './qook.js';
import {stageDisplay} from './stageUnits.js';

// The desktop exporter stores row-major 3x4 affine matrices. Evaluate the
// mounting chain in double precision, before centering the mesh for WebGPU.
const xyz=[0,1,2],identity=[1,0,0,0,0,1,0,0,0,0,1,0];
const column=(m,i)=>[m[i],m[4+i],m[8+i]];
const origin=m=>column(m,3);
const axes=m=>xyz.map(i=>column(m,i));
const sub=(a,b)=>a.map((v,i)=>v-b[i]);
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const cross=(a,b)=>xyz.map(i=>a[(i+1)%3]*b[(i+2)%3]-a[(i+2)%3]*b[(i+1)%3]);
const unit=a=>{const n=Math.hypot(...a);return a.map(v=>v/n);};
const matrix=(basis,p)=>xyz.flatMap(i=>[...basis.map(axis=>axis[i]),p[i]]);
const vector=(m,p)=>xyz.map(i=>m[4*i]*p[0]+m[4*i+1]*p[1]+m[4*i+2]*p[2]);
const point=(m,p)=>vector(m,p).map((v,i)=>v+m[4*i+3]);
const multiply=(a,b)=>matrix(axes(b).map(v=>vector(a,v)),point(a,origin(b)));
function inverse(m) {
    return matrix(xyz.map(i=>m.slice(4*i,4*i+3)),axes(m).map(v=>-dot(v,origin(m))));
}

// MountingFrame._support_pose uses the reference jack for +Y and the
// supports' average up direction to disambiguate the normal.
function supportPose(s,parents) {
    const points=parents.map(origin);
    const sum=vs=>xyz.map(i=>vs.reduce((total,v)=>total+v[i],0));
    const center=sum(points).map(v=>v/points.length);
    const y=unit(sub(points[s.mounts.indexOf(s.reference)],center));
    const up=sum(parents.map(m=>column(m,2)));
    let z=parents.length===2?sub(up,y.map(v=>v*dot(up,y))):
        cross(sub(points[1],points[0]),sub(points[2],points[0]));
    if(dot(z,up)<0) z=z.map(v=>-v);
    z=unit(z);
    return matrix([cross(y,z),y,z],center);
}

function move(stage,travel) {
    const m=identity.slice(),i=stage.axisIndex;
    if(!stage.pivot) m[4*i+3]=travel;
    else {
        const j=(i+1)%3,k=(i+2)%3;
        m[4*j+j]=m[4*k+k]=Math.cos(travel);
        m[4*k+j]=Math.sin(travel);
        m[4*j+k]=-m[4*k+j];
        // Rotating about the carriage origin would translate the crystal.
        const shift=sub(stage.pivot,vector(m,stage.pivot));
        for(const a of xyz) m[4*a+3]=shift[a];
    }
    return m;
}

// Resolve the fixed-axis order used by raycing.Orientation.as_euler.
export function angles({axes,sequence='RzRyRx'}) {
    const [i,j,k]=[5,3,1].map(n=>'xyz'.indexOf(sequence[n]));
    const sign=(i+1)%3===j?1:-1;
    const cos=Math.hypot(axes[i][i],axes[i][j]),result=[0,0,0];
    result[j]=Math.atan2(-sign*axes[i][k],cos);
    if(cos>1e-7) {
        result[i]=Math.atan2(sign*axes[j][k],axes[k][k]);
        result[k]=Math.atan2(sign*axes[i][j],axes[i][i]);
    } else result[i]=Math.atan2(-sign*axes[k][j],axes[j][j]);
    return result;
}

export function kinematics(model,rows) {
    const {parts,targets,steps}=model;
    const stages=structuredClone(model.kinematics);
    const byName=new Map(stages.map(s=>[s.name,s]));
    for(const s of stages) {
        if(!s.axis) continue;
        s.axisIndex=(s.pivot?['pitch','roll','yaw']:['x','y','z']).indexOf(s.axis);
        const crystal=s.crystal && steps.find(step=>step.name===s.crystal);
        s.travel=value=>s.direction*(crystal?braggAngle(rows,crystal,value):(value-s.offset)*s.factor);
        s.range=[s.travel(s.min),s.travel(s.max)].sort((a,b)=>a-b);
        s.display=stageDisplay(s);
    }
    // Keep each part's native mesh, including its scale. Apply the change
    // from the exported pose, never the previous frame, to avoid drift.
    function update() {
        const next={};
        for(const s of stages) {
            const parents=s.mounts.map(name=>byName.get(name).attachment);
            const support=parents.length>1?supportPose(s,parents):parents[0];
            s.base=support?multiply(support,s.pose):s.pose;
            s.current=s.axis?s.travel(s.position):0;
            s.attachment=s.axis?multiply(s.base,move(s,s.current)):s.base;
            s.initial??={base:inverse(s.base),attachment:inverse(s.attachment),travel:s.current};
            s.fixed=multiply(s.base,s.initial.base);
            s.moving=multiply(s.attachment,s.initial.attachment);
            next[s.name]={center:origin(s.base),axes:axes(s.base)};
            if(s.axis) next[s.name].motion={axis:s.axisIndex,pivot:s.pivot,range:s.range,
                current:s.current,get label(){return s.display.label(s.position);}};
        }
        for(const [name,t] of Object.entries(targets)) {
            if(!t.mount) continue;
            const {moving}=byName.get(t.mount);
            next[name]={...t,center:point(moving,t.center),axes:t.axes.map(v=>vector(moving,v))};
        }
        // Reorient the outgoing beam frames after all children have moved.
        for(const [i,{name}] of steps.entries()) {
            if(!next[name]?.beam) continue;
            const child=steps.find(step=>step.inputs.includes(i));
            if(child) next[name].beam=unit(sub(next[child.name]?.center||child.center,next[name].center));
        }
        model.targets=next;
        model.parts=parts.map(part=>{
            const stage=byName.get(part.name);
            const mount=stage||byName.get(targets[part.name].mount);
            const m=multiply(stage && part.motion!=='carriage'?mount.fixed:mount.moving,part.model);
            if(part.motion==='piston') {
                // Extend only the top of the cylinder, leaving its foot fixed.
                const delta=stage.current-stage.initial.travel;
                for(const j of [2,6,10]) {
                    m[j]+=delta*stage.base[j];
                    m[j+1]+=delta*stage.base[j]/2;
                }
            }
            return {...part,model:m};
        });
    }
    update();
    return {stages,update};
}
