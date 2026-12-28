// The normal preview compares two entire paths. To isolate a segment,
// take a nested restriction of its *fine* incident field, with the same
// normalization, ray geometry, aperture boundaries and phase reference.
export function restrict(g,sx,sy) {
    const nx=1+(g.nx-1)/sx,ny=1+(g.ny-1)/sy;
    if(!Number.isInteger(nx) || !Number.isInteger(ny) || !(nx%2 && ny%2))
        throw Error('Non-nested integration grid at '+g.node.name);
    const samples=[],field=new Float32Array(2*nx*ny);
    const pi=g.pi && new Float32Array(field.length);
    for(let y=0;y<g.ny;y+=sy) for(let x=0;x<g.nx;x+=sx) {
        const j=2*(y*g.nx+x),i=2*samples.length;
        samples.push(g.samples[j/2]);
        field[i]=g.field[j];
        field[i+1]=g.field[j+1];
        if(pi) {
            pi[i]=g.pi[j];
            pi[i+1]=g.pi[j+1];
        }
    }
    return {...g,samples,field,pi,nx,ny,mid:(nx*ny-1)/2,dx:g.dx*sx,dy:g.dy*sy};
}

// Keep compact arrays after footprint normalization. The optical response
// may shift the carrier. Screens use the same spherical reference in
// diffract() on both grids, independent of the receiving ray's eikonal.
export function capture(g,result) {
    const {nx,ny,center,span,field,pi}=g;
    const path=g.node.kind==='screen'?null:Float64Array.from(g.samples,s=>s.path);
    return {nx,ny,center,span,field,pi,path,logPower:result.logPower};
}

// Unit-sum intensity TV and the fraction of coherent power outside the
// comparison mode. The normalized inner product removes one global phase.
// Power uses the full projected-area integral of each independent grid.
export function fieldChange(a,b,k) {
    const sx=(b.nx-1)/(a.nx-1),sy=(b.ny-1)/(a.ny-1);
    if(!Number.isInteger(sx) || !Number.isInteger(sy) || !!a.pi!==!!b.pi ||
        !!a.path!==!!b.path || !Number.isFinite(a.logPower+b.logPower) ||
        a.center.some((x,i)=>Math.abs(x-b.center[i])>1e-9 || Math.abs(a.span[i]-b.span[i])>1e-9)) return;
    const p=new Float64Array(a.nx*a.ny),q=new Float64Array(p.length);
    const keys=a.pi?['field','pi']:['field'];
    let A=0,B=0,u=0,v=0,re=0,im=0;
    for(let y=0;y<a.ny;y++) for(let x=0;x<a.nx;x++) {
        const i=y*a.nx+x,j=y*sy*b.nx+x*sx;
        const w=(x===0||x===a.nx-1 ? .5 : 1)*(y===0||y===a.ny-1 ? .5 : 1);
        const angle=a.path?k*(b.path[j]-a.path[i]):0,c=Math.cos(angle),s=Math.sin(angle);
        for(const key of keys) {
            const r=a[key][2*i],t=a[key][2*i+1],h=b[key][2*j],l=b[key][2*j+1];
            p[i]+=r*r+t*t;
            q[i]+=h*h+l*l;
            re+=w*((r*h+t*l)*c-(r*l-t*h)*s);
            im+=w*((r*l-t*h)*c+(r*h+t*l)*s);
        }
        A+=p[i]; B+=q[i];
        u+=w*p[i]; v+=w*q[i];
    }
    if(!(u*v>0)) return;
    let delta=0;
    for(let i=0;i<p.length;i++) delta+=Math.abs(p[i]/A-q[i]/B);
    const overlap=Math.min(1,(re*re+im*im)/(u*v));
    const power=Math.expm1(b.logPower-a.logPower);
    if(Number.isFinite(delta+overlap+power)) return {delta:.5*delta,power,overlap};
}

export function errorSize(c) {
    if(c) return Math.max(c.delta,Math.abs(c.power),1-c.overlap);
}

// Reuse the result of the actual coarse and fine paths. The middle trial
// changes only the incoming field on the coarse emitter. X and Y/Z refine
// one emitter dimension at a time with the receiver and optics held fixed.
export async function isolate(low,high,from,k,evaluate,live) {
    const path=fieldChange(low,high,k);
    const axis=from.node.kind==='mirror'?'Y':'Z';
    const trial=async(sx,sy)=>evaluate(restrict(from,sx,sy));
    const mixed=await trial(2,2);
    if(!live()) return;
    const x=await trial(1,2);
    if(!live()) return;
    const y=await trial(2,1);
    if(!live()) return;
    return {path,axis,inherited:fieldChange(low,mixed,k),local:fieldChange(mixed,high,k),
        x:fieldChange(mixed,x,k),y:fieldChange(mixed,y,k)};
}

// Inherited and local changes can cancel. Never estimate either by
// subtracting scalar errors. Observer screens do not feed the next leg.
export function classify(check,tolerance,upstream=false) {
    const {path,local,inherited,x,y,detector,transport,fixed,incident}=check;
    const stages=transport?[path]:incident||fixed?[path,local]:[path,local,inherited,x,y];
    const missing=transport || stages.some(v=>!v);
    const exceeds=v=>errorSize(v)>tolerance;
    const here=[local,x,y].some(exceeds);
    const prior=exceeds(inherited);
    const pixel=detector && !detector.converged;
    const failed=exceeds(path) || detector && (detector.delta>tolerance ||
        Math.abs(detector.powerChange)>tolerance);
    const limit=here || pixel || failed && !prior && !missing;
    const uncertain=missing || prior || upstream || failed;
    const state=limit?'Grid limit reached':uncertain?'Uncertain':'Converged';
    const reason=transport?'transport':missing?'no comparison':pixel?'pixels':
        here?(prior?'both':'local'):prior?'inherited':failed?'path':upstream?'upstream':'';
    return {state,reason,ok:state==='Converged'};
}

export function assessPath(entries,tolerance) {
    const states=[];
    let first,limited=false;
    entries.forEach((c,i)=>{
        if(!c) return;
        const parent=states[c.previousIndex];
        const state=classify(c,tolerance,parent && !parent.ok);
        states[i]=state;
        if(!state.ok && first==null) first=i;
        if(state.state==='Grid limit reached') limited=true;
    });
    return {states,first,state:limited?'Grid limit reached':first!=null?'Uncertain':'Converged'};
}
