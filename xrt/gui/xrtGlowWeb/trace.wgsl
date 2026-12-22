// Millimetres, radians, +Y along the incident beam, Z up.
// Each ray is a pure function of its index. Only the first batch is retained.
struct Optics {
    source: vec4f, // RMS x, z, x', z'
    slit: vec4f,   // half widths, distance, mirror centre
    toroid: vec4f, // sin, cos, sagittal and meridional radius
    screen: vec4f, // distance along Y, centre Z, mirror half width and length
}
struct Hit {
    initial: vec4f, // source x,z and slit x,z
    mirror: vec4f,  // local x,y,z and last stage (0 blocked, 1 missed, 2 reflected)
    image: vec2f,   // screen x,z relative to chief ray
}
@group(0) @binding(0) var<uniform> model: Optics;
@group(0) @binding(1) var<storage,read_write> paths: array<Hit>;
@group(0) @binding(2) var<storage,read_write> extent: array<atomic<u32>>;
@group(0) @binding(3) var<storage,read_write> counts: array<atomic<u32>>;
@group(0) @binding(4) var<uniform> maps: array<vec4f,6>; // half ranges, nx, ny
@group(0) @binding(5) var<uniform> first: u32;

fn hash(seed: u32) -> u32 {
    var x = seed;
    x = (x ^ (x >> 16u)) * 0x7feb352du;
    x = (x ^ (x >> 15u)) * 0x846ca68bu;
    return x ^ (x >> 16u);
}

fn gaussian(i: u32) -> vec2f {
    let u = (vec2f(vec2u(hash(i),hash(i+1u))) + 0.5) * (1.0 / 4294967296.0);
    let angle = 6.28318530718 * u.y;
    return sqrt(-2.0 * log(u.x)) * vec2f(cos(angle),sin(angle));
}

fn trace(i: u32) -> Hit {
    var hit: Hit;
    let seed = 4u*i + 19u;
    let o = gaussian(seed)*model.source.xy;
    let d = gaussian(seed+2u)*model.source.zw;
    let sl = o + d*model.slit.z;
    hit.initial = vec4f(o,sl);
    if model.slit.z>0 && any(abs(sl)>model.slit.xy) { return hit; }
    hit.mirror.w = 1.0;
    let sc = model.toroid.xy;
    let s = sc.x;
    let c = sc.y;
    let r = model.toroid.z;
    let R = model.toroid.w;
    let flip = sign(model.screen.y);
    let intercept = flip*(o + d*model.slit.w);
    // Parameterize by local meridional coordinate v near the mirror centre.
    let inv = 1.0/(c + flip*d.y*s);
    let slope = (flip*d.y*c - s)*inv;
    let z0 = intercept.y*inv;
    var v = -z0/slope;
    var x = 0.0;
    var z = 0.0;
    var dx = 0.0;
    var dy = 0.0;
    for (var step=0; step<5; step++) {
        x = intercept.x + flip*d.x*(v-s*intercept.y)*inv;
        if abs(x)>=r { return hit; }
        let root = sqrt(r*r-x*x);
        // ToroidMirror.local_z, rationalized for shallow sagittal curvature.
        z = 0.5*v*v/R + x*x/(r+root);
        dx = x/root;
        dy = v/R;
        let error = z0 + slope*v - z;
        let derivative = slope - dy - dx*flip*d.x*inv;
        if derivative>=-1e-7 { return hit; }
        if abs(error)<1e-6 { break; }
        if step==4 { return hit; }
        v -= error/derivative;
    }
    if any(abs(vec2f(x,v))>model.screen.zw) { return hit; }
    hit.mirror = vec4f(x,v,z,2.0);
    let normal = normalize(vec3f(-dx*flip,-dy*c-s,(c-dy*s)*flip));
    let reflected = reflect(vec3f(d.x,1,d.y),normal);
    let distance = model.screen.x - (v*c-z*s);
    hit.image = flip*vec2f(x,v*s+z*c) + reflected.xz*(distance/reflected.y)
                - vec2f(0,model.screen.y);
    return hit;
}

fn coordinates(h: Hit, k: u32) -> vec2f {
    switch k {
        case 0u: { return h.initial.xy; }
        case 1u: { return h.initial.zw; }
        case 2u: { return h.mirror.yx; }
        default: { return h.image; }
    }
}

fn surfaces(h: Hit) -> u32 {
    if h.mirror.w==0.0 { return 1u; }
    return select(2u,4u,h.mirror.w==2.0);
}

@compute @workgroup_size(128)
fn pilot(@builtin(global_invocation_id) id: vec3u) {
    let h = trace(id.x);
    paths[id.x] = h;
    for (var k=0u;k<surfaces(h);k++) {
        let a = bitcast<vec2u>(abs(coordinates(h,k)));
        atomicMax(&extent[2u*k],a.x);
        atomicMax(&extent[2u*k+1u],a.y);
    }
}

fn deposit(k: u32, uv: vec2f) {
    let m = maps[k];
    if all(uv>=vec2f(0)) && all(uv<vec2f(1)) {
        let ij = vec2u(uv*m.zw);
        atomicAdd(&counts[k*65536u + ij.y*u32(m.z)+ij.x],1u);
    }
}

// Two finite-thickness longitudinal sections, both centred on the chief ray.
// Sample a different position in each eighth of the flight per ray. This
// bounds work at eight samples instead of walking all 512 columns.
fn caustic(h: Hit, i: u32) {
    let v = h.mirror.y;
    let z = h.mirror.z;
    let s = model.toroid.x;
    let c = model.toroid.y;
    let y0 = (c*v-s*z)/model.screen.x;
    let xz = sign(model.screen.y)*vec2f(h.mirror.x,s*v+c*z)-vec2f(0,y0*model.screen.y);
    let half = vec2f(maps[4].y,maps[5].y);
    for (var j=0u; j<8u; j++) {
        let u = (f32(j)+f32(hash(8u*i+j+0x8ac324edu))*(1.0/4294967296.0))/8.0;
        let t = (1.25*u-y0)/(1.0-y0);
        if t<0 { continue; }
        let pos = mix(xz,h.image,t)/half;
        if abs(pos.y)<0.05 { deposit(4u,vec2f(u,0.5+0.5*pos.x)); }
        if abs(pos.x)<0.05 { deposit(5u,vec2f(u,0.5+0.5*pos.y)); }
    }
}

fn bin(h: Hit, i: u32) {
    for (var k=0u;k<surfaces(h);k++) {
        if k==1u && model.slit.z==0 { continue; }
        deposit(k,0.5+0.5*coordinates(h,k)/maps[k].xy);
    }
    if h.mirror.w==2.0 { caustic(h,i); }
}

@compute @workgroup_size(128)
fn binPilot(@builtin(global_invocation_id) id: vec3u) {
    bin(paths[id.x],id.x);
}

@compute @workgroup_size(128)
fn refine(@builtin(global_invocation_id) id: vec3u) {
    bin(trace(first+id.x),first+id.x);
}
