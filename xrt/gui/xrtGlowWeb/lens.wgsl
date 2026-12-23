// Parabolic lenses in the xrt optical frame. Local z points upstream.
// Positions are relative to the current face vertex, even inside a CRL.
struct LensPath {
    front:vec4f,
    frontDivergence:f32,
    back:vec3f,
    direction:vec3f,
    state:Polarization,
    valid:bool,
}

fn throughLens(e:Element, ray:Ray, offset:f32, initial:Polarization) -> LensPath {
    var path:LensPath;
    let rotation=axes(e);
    let energyEV=model.start.w+offset;
    var d=vec2f(0);
    if e.curve.w>0. {d=indexDelta(u32(e.curve.w),energyEV);}
    let contrast=d.x*(2.+d.x);
    let mu=2.e7*abs(d.y)*energyEV/optics[0].y; // intensity, 1/mm
    let count=u32(e.outer.x);
    let thickness=e.outer.y;
    let curved=select(vec2f(1),vec2f(0,1),e.outer.z!=0.);
    let gap=e.curve.y*(1.+e.outer.w);
    var wave=transpose(rotation)*normalize(ray.direction);
    if wave.z>=-1e-7 {return path;}
    let delta=ray.origin-e.center.xyz;
    let atVertex=delta.xz-ray.direction.xz*(delta.y/ray.direction.y);
    var p=transpose(rotation)*vec3f(atVertex,0).xzy;
    var state=initial;
    var distance=0.;
    for(var i=0u;i<2u*count;i++) {
        let exitFace=i%2u==1u;
        if i>0u {p.z+=select(gap,thickness,exitFace);}
        let curvature=select(e.curve.x,-e.curve.x*e.outer.w,exitFace);
        // Intersect the capped parabola. The rim has a plane normal.
        var t=-p.z/wave.z;
        var q=vec3f(0);
        var forward=vec3f(0);
        for(var j=0u;j<6u;j++) {
            q=p+t*wave;
            let sag=curvature*dot(q.xy*curved,q.xy);
            let dz=q.z-clamp(sag,-e.curve.y,e.curve.y);
            let slope=select(2.*curvature*q.xy*curved,vec2f(0),abs(sag)>e.curve.y);
            forward=vec3f(slope,-1);
            let normalSpeed=dot(wave,forward);
            if normalSpeed<=0. {return path;}
            if abs(dz)<1e-7 {q.z-=dz;break;}
            if j==5u {return path;}
            t+=dz/normalSpeed;
        }
        if outside(q.xy,e.bounds) {return path;}
        if e.z.w!=0. {
            let r=(2.*q.xy-e.bounds.xz-e.bounds.yw)/(e.bounds.yw-e.bounds.xz);
            if dot(r,r)>1. {return path;}
        }
        if exitFace {distance+=length(q-p);}
        p=q;
        if e.curve.w==0. {
            if i==0u {
                path.front=vec4f(p,initial.j.x+initial.j.y);
                path.frontDivergence=axialDivergence(ray.direction);
            }
            continue;
        }
        // Snell in wave-vector form. Keep the small change in n² separate:
        // subtracting two rounded cosines loses the microradian deflection.
        let normal=normalize(forward);
        let a=dot(wave,normal);
        let change=select(contrast,-contrast,exitFace);
        let b2=a*a+change;
        if b2<=0. {return path;}
        let b=sqrt(b2);
        let jump=change/(a+b);
        let n1sq=select(1.,1.+contrast,exitFace);
        let n2sq=select(1.+contrast,1.,exitFace);
        let rs=-jump/(a+b);
        let rp=(change*a-n1sq*jump)/(n2sq*a+n1sq*b);
        let transmission=sqrt(max(vec2f(0),1.-vec2f(rs*rs,rp*rp)));
        state=applyPair(state,rotation*wave,rotation*normal,vec4f(transmission.x,0,transmission.y,0));
        wave+=jump*normal;
        if wave.z>=-1e-7 {return path;}
        if i==0u {
            path.front=vec4f(p,clamp(state.j.x+state.j.y,0.,1.));
            path.frontDivergence=axialDivergence(rotation*wave);
        }
    }
    state.j*=exp(-mu*distance);
    path.back=p;
    path.direction=rotation*wave;
    path.state=state;
    path.valid=true;
    return path;
}
