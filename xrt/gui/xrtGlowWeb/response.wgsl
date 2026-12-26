// Energy is in eV. The packed tables come from the assigned xrt materials,
// independently of the mesh finish. Record 0 holds hc and hbar*c in eV Å.
@group(0) @binding(15) var<storage,read> optics:array<vec4f>;

fn interval(base:u32, stride:u32, energyEV:f32) -> u32 {
    var lo=base+1u;
    var hi=lo+(u32(optics[base].y)-1u)*stride;
    while hi-lo>stride {
        let mid=lo+((hi-lo)/(2u*stride))*stride;
        if optics[mid].x<=energyEV {lo=mid;} else {hi=mid;}
    }
    return lo;
}

fn indexDelta(base:u32, e:f32) -> vec2f {
    let i=interval(base,1u,e);
    let a=optics[i];
    let b=optics[i+1u];
    let t=clamp((e-a.x)/(b.x-a.x),0.,1.);
    return mix(a.yz,b.yz,t)/(e*e);
}

fn braggPair(base:u32, e:f32, sine:f32, reference:vec2f, offset:f32,
             incident:f32, outgoing:f32) -> vec4f {
    let i=interval(base,2u,e);
    let a=optics[i];
    let b=optics[i+2u];
    let t=clamp((e-a.x)/(b.x-a.x),0.,1.);
    let scale=1./(e*e);
    let chi0=mix(a.yz,b.yz,t)*scale;
    let chi=mix(optics[i+1u],optics[i+3u],t)*scale;
    let s=optics[base].z/e;
    if s>=1. || incident<=0. || outgoing<=0. {return vec4f(0);}
    // Evaluate hc/(2d) - E sin(theta) near zero without rounding the
    // absolute energy or subtracting two independently rounded sines.
    let deviation=(reference.x-sine)*model.start.w+(reference.y-sine*offset);
    // xrtReflectivityWeb diffraction.js coefficients, with the common
    // k/(2 gamma_h) absorbed in the thickness. Both cosines here are positive.
    let ratio=outgoing/incident;
    let d0=chi0*(1.+ratio)-vec2f(4.*s*deviation/e,0);
    let B=ratio*chi.zw;
    let H=chi.xy;
    let pol=1.-2.*s*s;
    let mm=optics[base].w;
    let depth=select(-1.,5e6*mm*e/(optics[0].y*outgoing),mm>0.);
    return sqrt(ratio)*vec4f(flat_bragg(d0,B,H,depth),flat_bragg(d0,B*pol,H*pol,depth));
}

fn amplitudes(element:Element, offset:f32, sine:f32) -> vec4f {
    let base=u32(element.curve.w);
    let e=model.start.w+offset;
    let spec=optics[base];
    let kind=u32(spec.x);
    let k=e/optics[0].y;
    if kind==4u {return braggPair(base,e,sine,element.outer.xy,offset,sine,sine);}
    if kind==3u {
        // Coated uses the conjugated index and Q² + 8 k² (n−1).
        let film=indexDelta(u32(spec.y),e)*vec2f(1,-1);
        let sub=indexDelta(u32(spec.z),e)*vec2f(1,-1);
        let q=vec2f(2.*k*sine,0);
        let k28=8.*k*k;
        let qb=principal_root(q*q+k28*film);
        let qs=principal_root(q*q+k28*sub);
        let rms2=optics[base+1u];
        let front=boundary(q,qb,vec2f(0),film,k28,roughness(q,qb,rms2.x));
        let rear=boundary(qb,qs,film,sub,k28,roughness(qb,qs,rms2.y));
        return layer(Stack(rear.r,vec4f(0)),front.r,front.t,phase_for(qb,spec.w)).r;
    }
    let d=indexDelta(base,e);
    let contrast=product(d,2.*ONE+d);
    let qt=principal_root(vec2f(sine*sine,0)+contrast);
    let r=fresnel(vec2f(sine,0),qt,vec2f(0),d,-contrast).r;
    if kind==2u {
        // Direct transmission through both parallel interfaces. Absorption
        // acts on amplitude along the refracted path, thickness in mm.
        let inside=sqrt(max(1e-12,1.-(1.-sine*sine)/((1.+d.x)*(1.+d.x))));
        return (BOTH-mul(r,r))*exp(-abs(d.y)*k*spec.z*1e7/inside);
    }
    return r;
}

struct Polarization {
    sigma:vec3f,
    j:vec4f, // Jss, Jpp, Re Jsp, Im Jsp
}
fn applyPair(state:Polarization, incident:vec3f, normal:vec3f, f:vec4f) -> Polarization {
    let direction=normalize(incident);
    let crossPlane=cross(direction,normal);
    var axis=state.sigma;
    if dot(crossPlane,crossPlane)>1e-16 {axis=normalize(crossPlane);}
    let c=dot(axis,state.sigma);
    let s=dot(axis,cross(state.sigma,direction));
    let j=state.j;
    // Repeated changes of polarization basis in a stack must conserve flux.
    let norm=1./(c*c+s*s);
    let js=clamp((c*c*j.x+s*s*j.y+2.*c*s*j.z)*norm,0.,j.x+j.y);
    let rotated=vec4f(js,j.x+j.y-js,((c*c-s*s)*j.z+c*s*(j.y-j.x))*norm,j.w);
    let sp=product(f.xy,f.zw*vec2f(1,-1));
    return Polarization(axis,vec4f(rotated.x*dot(f.xy,f.xy),rotated.y*dot(f.zw,f.zw),
                                  product(rotated.zw,sp)));
}

fn interact(state:Polarization, incident:vec3f, outgoing:vec3f, normal:vec3f, element:Element, offset:f32) -> Polarization {
    if element.z.w>=4 {
        let d=normalize(incident);
        let planes=element.y.xyz*element.outer.z+normal*element.outer.w;
        let f=braggPair(u32(element.curve.w),model.start.w+offset,-dot(d,planes),element.outer.xy,
                        offset,-dot(d,normal),dot(outgoing,normal));
        return applyPair(state,d,outgoing,f);
    }
    let f=amplitudes(element,offset,min(1.,abs(dot(normalize(incident),normal))));
    return applyPair(state,incident,normal,f);
}
