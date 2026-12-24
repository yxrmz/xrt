// General oblique orbit, including near-field propagation and smooth ends.
struct Ray {
    hi: vec4f, lo: vec4f,
    view: vec4f, // gamma angles and u, or split screen distance
    factor: vec4f, // signed body, exit real and imaginary
}
struct Node { hi: vec4f, lo: vec4f, orbit: vec4f }
struct Region { span: vec4f, offset: vec4f }
@group(0) @binding(0) var<storage,read> rays: array<Ray>;
@group(0) @binding(1) var<storage,read> nodes: array<Node>;
@group(0) @binding(2) var<storage,read> regions: array<Region>;
@group(0) @binding(3) var<storage,read_write> fields: array<vec4f>;

// Rounding barriers keep cancellation and Kahan residuals across backends.
fn rounded(a: f32) -> f32 { return max(a,bitcast<f32>(0xff7fffffu)); }
fn rounded4(a: vec4f) -> vec4f { return max(a,vec4f(bitcast<f32>(0xff7fffffu))); }
fn normPair(x: f32, e: f32) -> vec2f {
    let r = rounded(x+e);
    return vec2f(r,rounded(x-r)+e);
}
fn addPair(a: vec2f, b: vec2f) -> vec2f {
    let r = rounded(a.x+b.x);
    let v = rounded(r-a.x);
    let e = rounded(a.x-rounded(r-v))+rounded(b.x-v);
    return normPair(r,e+(a.y+b.y));
}
// WGSL fma can be lowered to a multiply followed by a separate add.
// Split the significands explicitly for a portable product residual.
fn mulPair(a: vec2f, b: vec2f) -> vec2f {
    let h = bitcast<vec2f>(bitcast<vec2u>(vec2f(a.x,b.x)) & vec2u(0xfffff000u));
    let l = vec2f(a.x,b.x)-h;
    let p = rounded(a.x*b.x);
    let e = rounded(rounded(rounded(h.x*h.y-p)+h.x*l.y)+l.x*h.y)+l.x*l.y;
    return normPair(p,e+(a.x*b.y+a.y*b.x));
}
fn ratio(a: vec2f,b: vec2f) -> vec2f {
    let q = rounded(a.x/b.x);
    let rem = addPair(a,-mulPair(vec2f(q,0.),b));
    return normPair(q,rem.x/b.x);
}
fn root(a: vec2f) -> vec2f {
    let q = rounded(sqrt(a.x));
    let rem = addPair(a,-mulPair(vec2f(q,0.),vec2f(q,0.)));
    return normPair(q,0.5*rem.x/q);
}

fn geometry(ray: Ray, node: Node, shift: vec4f) -> vec4f {
    let x = addPair(vec2f(ray.hi.x,ray.lo.x),-vec2f(node.hi.x,node.lo.x));
    let y = addPair(vec2f(ray.hi.y,ray.lo.y),-vec2f(node.hi.y,node.lo.y));
    let u = vec2f(ray.hi.z,ray.lo.z);
    let freq = vec2f(ray.hi.w,ray.lo.w);
    let slip = addPair(vec2f(node.hi.w,node.lo.w),shift.zw);
    let base = addPair(vec2f(node.hi.z,node.lo.z),shift.xy);
    let z = addPair(addPair(ray.view.xy,base),mulPair(u,slip));
    let rho = addPair(mulPair(x,x),mulPair(y,y));
    let len = root(addPair(mulPair(z,z),mulPair(u,rho)));
    let extra = ratio(rho,addPair(len,z));
    let phase = mulPair(freq,addPair(slip,extra));
    return vec4f(vec2f(x.x,y.x)/len.x,extra.x/len.x,(phase.x-round(phase.x))+phase.y);
}

fn integrate(i: u32, near: bool) -> vec4f {
    let ray = rays[i];
    var total = vec4f(0.);
    var lost = vec4f(0.);
    for (var p=0u;p<arrayLength(&regions);p++) {
        let region = regions[p];
        let start = u32(region.span.x);
        var sum = vec4f(0.);
        var correction = vec4f(0.);
        for (var j=start;j<start+u32(region.span.y);j++) {
            let node = nodes[j];
            var q = ray.view.xy;
            var a = 0.5*dot(q,q);
            var az = a*ray.view.z;
            var turns: f32;
            var longitudinal = 0.;
            if near {
                let g = geometry(ray,node,region.offset);
                q = g.xy;
                az = ray.hi.z*g.z;
                longitudinal = 0.5*g.z;
                a = 0.;
                turns = g.w;
            } else {
                // Four exact products on a common binary grid in each row.
                let hi = dot(ray.hi,node.hi);
                let lo = dot(ray.hi,node.lo)+dot(ray.lo,node.hi)+dot(ray.lo,node.lo);
                turns = (hi-round(hi))+lo;
            }
            let angle = 6.283185307179586*(turns-round(turns));
            let phase = vec2f(cos(angle),sin(angle));
            let b = node.orbit.xy;
            let bp = node.orbit.zw;
            let d = q-b;
            let den = 0.5*(1.+dot(d,d))+az*(longitudinal-0.5*(1.+dot(b,b)));
            let amp = (d*dot(d+az*b,bp)-bp*(den+az*a))/(den*den);
            let y = vec4f(amp.x*phase,amp.y*phase)-correction;
            let next = rounded4(sum+y);
            correction = rounded4(next-sum)-y;
            sum = next;
        }
        let side = region.span.z;
        let re = select(ray.factor.y,ray.factor.x,side==0.);
        let im = side*ray.factor.z;
        let delta = re*sum+im*vec4f(-sum.y,sum.x,-sum.w,sum.z)-lost;
        let next = rounded4(total+delta);
        lost = rounded4(next-total)-delta;
        total = next;
    }
    return total;
}
@compute @workgroup_size(64)
fn farField(@builtin(global_invocation_id) id: vec3u) {
    if id.x<arrayLength(&rays) { fields[id.x] = integrate(id.x,false); }
}
@compute @workgroup_size(64)
fn nearField(@builtin(global_invocation_id) id: vec3u) {
    if id.x<arrayLength(&rays) { fields[id.x] = integrate(id.x,true); }
}
