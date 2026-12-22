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
    angles: vec2f,  // incident slopes, including for layouts without a slit
}
struct Color {
    limits: vec2f, selection: vec2f,
    axis: u32, first: u32, replay: u32,
}
struct Bin { r: atomic<u32>, g: atomic<u32>, b: atomic<u32>, n: atomic<u32> }
@group(0) @binding(0) var<uniform> model: Optics;
@group(0) @binding(1) var<storage,read_write> paths: array<Hit>;
@group(0) @binding(2) var<storage,read_write> extent: array<atomic<u32>>;
@group(0) @binding(3) var<storage,read_write> counts: array<atomic<u32>>;
@group(0) @binding(4) var<uniform> maps: array<vec4f,6>; // half ranges, nx, ny
@group(0) @binding(5) var<uniform> color: Color;
@group(0) @binding(6) var<storage,read_write> bins: array<Bin>;
@group(0) @binding(7) var<storage,read_write> histogram: array<atomic<u32>>;
@group(0) @binding(8) var<storage,read> spectrum: array<vec2f>;
@group(0) @binding(9) var<storage,read_write> rayColors: array<vec4f>;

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

fn energy(i: u32) -> f32 {
    // Disjoint seeds keep the optical paths independent of the spectrum.
    let seed = 0x40000000u + 2u*select(i,0u,spectrum[0].y!=0.0);
    let e = spectrum[1];
    if spectrum[0].x==2.0 { return e.x + e.y*gaussian(seed).x; }
    let u = f32(hash(seed)>>8u)*(1.0/16777216.0);
    if spectrum[0].x==1.0 { return e.x + u*e.y; }
    var low=1u;
    var high=arrayLength(&spectrum)-1u;
    while low<high {
        let mid=(low+high)/2u;
        if u<spectrum[mid].y { high=mid; } else { low=mid+1u; }
    }
    return spectrum[low].x;
}

fn colorValue(h: Hit, i: u32) -> f32 {
    switch color.axis {
        case 0u: { return h.angles.x*1000.0; }
        case 1u: { return h.angles.y*1000.0; }
        case 2u: { return h.initial.x*1000.0; }
        case 3u: { return h.initial.y*1000.0; }
        case 4u: { return energy(i); }
        case 5u: { return h.mirror.x; }
        case 6u: { return h.mirror.y; }
        case 7u: { return h.image.x; }
        default: { return h.image.y; }
    }
}

fn xrtRGB(t: f32) -> vec3f {
    // HSV with xrt.plotter's colorFactor and colorSaturation, both 0.85.
    let k = (vec3f(5,3,1)+6.0*.85*t)%vec3f(6);
    return 1.0-.85*clamp(min(k,4.0-k),vec3f(0),vec3f(1));
}

fn trace(i: u32) -> Hit {
    var hit: Hit;
    let seed = 4u*i + 19u;
    let o = gaussian(seed)*model.source.xy;
    let d = gaussian(seed+2u)*model.source.zw;
    hit.angles = d;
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

fn deposit(k: u32, uv: vec2f, rgba: vec4u) {
    let m = maps[k];
    if all(uv>=vec2f(0)) && all(uv<vec2f(1)) {
        let ij = vec2u(uv*m.zw);
        let index=k*65536u + ij.y*u32(m.z)+ij.x;
        if color.replay==0u { atomicAdd(&counts[index],1u); }
        if rgba.w!=0u {
            // At most one hit per ray per bin, even for the eight disjoint
            // caustic strata. 255 * 2^22 fits comfortably in a u32.
            atomicAdd(&bins[index].r,rgba.r);
            atomicAdd(&bins[index].g,rgba.g);
            atomicAdd(&bins[index].b,rgba.b);
            atomicAdd(&bins[index].n,1u);
        }
    }
}

// Two finite-thickness longitudinal sections, both centred on the chief ray.
// Sample a different position in each eighth of the flight per ray. This
// bounds work at eight samples instead of walking all 512 columns.
fn caustic(h: Hit, i: u32, rgba: vec4u) {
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
        if abs(pos.y)<0.05 { deposit(4u,vec2f(u,0.5+0.5*pos.x),rgba); }
        if abs(pos.x)<0.05 { deposit(5u,vec2f(u,0.5+0.5*pos.y),rgba); }
    }
}

fn bin(h: Hit, i: u32) -> vec4f {
    var rgba=vec4f(0);
    // A lost ray has no value at a downstream reference surface. Never
    // add such rays as a fictitious spike at zero.
    if color.axis<5u || h.mirror.w==2.0 {
        let v=colorValue(h,i);
        let t=clamp((v-color.limits.x)/(color.limits.y-color.limits.x),0.0,1.0);
        atomicAdd(&histogram[min(255u,u32(t*256.0))],1u);
        if v>=color.selection.x && v<=color.selection.y {
            atomicAdd(&histogram[256],1u);
            rgba=vec4f(xrtRGB(t),1);
        }
    }
    if color.replay!=0u && rgba.w==0.0 { return rgba; }
    let packed=vec4u(round(rgba*vec4f(255,255,255,1)));
    for (var k=0u;k<surfaces(h);k++) {
        if k==1u && model.slit.z==0 { continue; }
        deposit(k,0.5+0.5*coordinates(h,k)/maps[k].xy,packed);
    }
    if h.mirror.w==2.0 { caustic(h,i,packed); }
    return rgba;
}

@compute @workgroup_size(128)
fn binPilot(@builtin(global_invocation_id) id: vec3u) {
    let rgba=bin(paths[id.x],id.x);
    if id.x<1024u { rayColors[id.x]=rgba; }
}

@compute @workgroup_size(128)
fn refine(@builtin(global_invocation_id) id: vec3u) {
    let i=color.first+id.x;
    bin(trace(i),i);
}
