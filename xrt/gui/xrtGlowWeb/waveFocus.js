// A detector pixel measures an area integral. Keep the image window and
// pixels fixed while changing the quadrature inside each pixel. Both
// incident fields are evaluated at exactly the same physical positions.
export const pixels=128;
const tileSize=4,units=256,side=pixels*units+1;
const sum=a=>a.reduce((s,v)=>s+v,0);

export function imageChange(a,b) {
    const A=sum(a),B=sum(b);
    if(!A || !B) return {delta:A===B?0:1,powerChange:A?-1:null};
    const delta=.5*a.reduce((s,v,i)=>s+Math.abs(v/A-b[i]/B),0);
    return {delta,powerChange:B/A-1};
}

// Dyadic coordinates give a unique cache address even across tile edges.
function nodes(t,cache,points) {
    const w=tileSize*t.x,h=tileSize*t.z;
    const ids=new Uint32Array((w+1)*(h+1));
    for(let j=0;j<=h;j++) for(let i=0;i<=w;i++) {
        const x=t.left*units+i*units/t.x,z=t.bottom*units+j*units/t.z;
        const key=z*side+x;
        if(!cache.has(key)) {
            cache.set(key,cache.size);
            points.push(x/(side-1)-.5,z/(side-1)-.5);
        }
        ids[j*(w+1)+i]=cache.get(key);
    }
    return ids;
}

// Store the tensor trapezoid integral and its three nested restrictions
// per pixel. The restrictions use every second node on X, Z or both.
function integrate(t,ids,{values,full,halfX,halfZ,halfBoth}) {
    const {x,z}=t,stride=tileSize*x+1;
    let ex=0,ez=0,both=0;
    for(let j=0;j<tileSize;j++) for(let i=0;i<tileSize;i++) {
        const p=(t.bottom+j)*pixels+t.left+i,base=j*z*stride+i*x;
        let a=0,b=0,c=0,d=0;
        for(let v=0;v<=z;v++) for(let u=0;u<=x;u++) {
            const w=(u===0||u===x ? .5 : 1)*(v===0||v===z ? .5 : 1);
            const q=values[ids[base+v*stride+u]]*w/(x*z);
            a+=q;
            if(!(u%2)) b+=2*q;
            if(!(v%2)) c+=2*q;
            if(!(u%2 || v%2)) d+=4*q;
        }
        full[p]=a;
        halfX[p]=b;
        halfZ[p]=c;
        halfBoth[p]=d;
        ex+=Math.abs(a-b);
        ez+=Math.abs(a-c);
        both+=Math.abs(a-d);
    }
    return [ex,ez,both];
}

function measure({full,halfX,halfZ,halfBoth}) {
    const [x,z,both]=[halfX,halfZ,halfBoth].map(a=>imageChange(a,full));
    const changes=[x,z,both];
    const delta=Math.max(...changes.map(v=>v.delta));
    const powerChange=changes.some(v=>v.powerChange==null)?null:
        changes.reduce((a,b)=>Math.abs(a.powerChange)>Math.abs(b.powerChange)?a:b).powerChange;
    return {power:sum(full),delta,powerChange,x,z,both};
}

// Always cover the entire window at 129 and 257 nodes per axis before
// prioritizing tiles. No extrapolation or crop of the weak wings.
export async function sampleFocus(evaluate,live,progress,{budget=1048576,tolerance=.02}={}) {
    const cache=new Map(),history=[],tiles=[];
    const fields=Array.from({length:2},()=>({
        values:new Float64Array(budget),full:new Float64Array(pixels**2),
        halfX:new Float64Array(pixels**2),halfZ:new Float64Array(pixels**2),
        halfBoth:new Float64Array(pixels**2)
    }));
    for(let j=0;j<pixels;j+=tileSize) for(let i=0;i<pixels;i+=tileSize)
        tiles.push({left:i,bottom:j,x:2,z:2});
    let work=tiles.slice(),converged=false;
    while(live()) {
        const start=cache.size,points=[];
        for(const t of work) t.ids=nodes(t,cache,points);
        if(cache.size>budget) throw Error('Detector sampling budget too small');
        progress(cache.size);
        // Limit temporary receiver geometry to 64k points even on a large
        // refinement. The GPU checks for cancellation inside each chunk.
        for(let i=0;i<points.length;i+=131072) {
            const samples=await evaluate(points.slice(i,i+131072));
            if(!live()) return;
            fields.forEach((f,k)=>f.values.set(samples[k],start+i/2));
        }
        for(const t of work) {
            t.errors=fields.map(f=>integrate(t,t.ids,f));
            t.ids=null;
        }
        const checks=fields.map(measure);
        const [low,high]=checks;
        const propagation=imageChange(fields[0].full,fields[1].full);
        const x=Math.max(...tiles.map(t=>t.x)),z=Math.max(...tiles.map(t=>t.z));
        history.push({samples:cache.size,low,high,propagation,x,z});
        converged=checks.every(c=>c.delta<=tolerance && c.powerChange!=null &&
            Math.abs(c.powerChange)<=tolerance);
        if(converged) break;
        // Rank directional errors by their contribution to either image.
        // A large mixed residual with small marginal errors needs both axes.
        for(const t of tiles) {
            const [ex,ez,both]=[0,1,2].map(j=>Math.max(...t.errors.map((e,k)=>e[j]/(checks[k].power||1))));
            t.score=Math.max(ex,ez,both);
            const mixed=both>1.01*(ex+ez);
            t.refineX=ex>=.5*ez || mixed;
            t.refineZ=ez>=.5*ex || mixed;
        }
        tiles.sort((a,b)=>b.score-a.score);
        work=[];
        let left=budget-cache.size,goal=.8*sum(tiles.map(t=>t.score));
        for(const t of tiles) {
            if(goal<=0 || !t.score) break;
            const x=t.refineX?Math.min(units,2*t.x):t.x;
            const z=t.refineZ?Math.min(units,2*t.z):t.z;
            const cost=(tileSize*x+1)*(tileSize*z+1)-(tileSize*t.x+1)*(tileSize*t.z+1);
            if(!cost || cost>left) continue;
            left-=cost;
            goal-=t.score;
            t.x=x;
            t.z=z;
            work.push(t);
        }
        if(!work.length) break;
    }
    if(!live()) return;
    return {images:fields.map(f=>f.full),history,tolerance,converged};
}
