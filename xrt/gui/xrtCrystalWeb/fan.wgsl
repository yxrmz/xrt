// Appended to pytte_reduced.wgsl. One projection for the entire diffracted
// Laue point response, including the exit fan. Lengths in the probe solve
// are in units of 1/sqrt(|g|); the reference gradient is -1.
struct FanTable {
    // Initial deviation and two FP64-reduced endpoint phases.
    frequency: array<vec4f,64>,
    first: array<vec2f,4224>,  // 64 x (64 probes + two constraints)
    second: array<vec2f,4096>,
}
struct Fan {
    coupling: vec2f,   // BH / |g|, conjugated for positive g
    sweep: f32,        // |g| T^2 / 4
    scale: f32,        // |H / (vh - v0)|^2
    attenuation: f32,
    imbalance: f32,
    logScale: f32,
    logRange: f32,
}
@group(0) @binding(3) var<uniform> fan: Fan;
@group(0) @binding(4) var<storage,read> table: FanTable;
@group(0) @binding(5) var<storage,read_write> envelope: array<vec4f,32>;
@group(0) @binding(6) var<storage,read_write> intensity: array<f32>;
@group(0) @binding(7) var<storage,read_write> maximum: atomic<u32>;

var<workgroup> probes: array<vec2f,66>;
var<workgroup> projected: array<vec2f,64>;

// K/(-i H T) depends on B and H only through their product. Choose H=1.
// Using a fixed reference slab makes the surface phase residual exactly
// zero. The physical thickness enters when evaluating the two envelopes.
@compute @workgroup_size(64)
fn fitFan(@builtin(local_invocation_index) j:u32) {
    let entry = table.frequency[j];
    let ray = Ray(entry.x*one, fan.coupling, one, -1., 1., entry.yz);
    probes[j] = times_i(propagate(ray, 1.))/params.thickness;
    if (status!=0u) { atomicMax(&maximum,0x7f800000u); }
    if (j==0u) {
        probes[64] = one;
        probes[65] = fan.coupling-vec2f(0,.5);
    }
    workgroupBarrier();
    var a = zero;
    for (var i=0u; i<66u; i++) {
        a += mul(table.first[66u*j+i],probes[i]);
    }
    projected[j] = a;
    workgroupBarrier();
    var c = zero;
    for (var i=0u; i<64u; i++) {
        c += mul(table.second[64u*j+i],projected[i]);
    }
    probes[j] = c;
    workgroupBarrier();
    if (j<32u) { envelope[j] = vec4f(probes[j],probes[j+32u]); }
}

fn kernelPower(u:f32) -> f32 {
    if (u==0.) { return 1.; }
    let den = 1.+u/fan.logScale;
    let x = 2.*log(den)/fan.logRange-1.;
    // Clenshaw evaluation of both degree-31 Chebyshev envelopes.
    var a = vec4f(0);
    var b = vec4f(0);
    for (var k=31u; k>0u; k--) {
        let next = envelope[k] + (2.*x*a-b);
        b = a;
        a = next;
    }
    let ab = envelope[0]+(x*a-b);
    // Drop the common exp(-iu/2), retaining the relative phase exp(iu).
    let y = ab.xy + mul(vec2f(cos(u),sin(u)),ab.zw)/den;
    return dot(y,y);
}

@compute @workgroup_size(64)
fn fanImage(@builtin(global_invocation_id) id:vec3u) {
    let z = f32(id.y)/256.;
    // Each half uses 1-|t|=r². Evaluate 1-t² as r²(2-r²) so the
    // small edge coordinate survives conversion to single precision.
    let r = f32(id.x)/1023.;
    let u = fan.sweep*z*z*r*r*(2.-r*r);
    let power = select(0.,fan.scale*kernelPower(u),id.y!=0u);
    let delta = fan.imbalance*(1.-r*r);
    let left = power*exp(z*(fan.attenuation-delta));
    let right = power*exp(z*(fan.attenuation+delta));
    intensity[id.y*2048u+id.x] = left;
    intensity[id.y*2048u+2047u-id.x] = right;
    atomicMax(&maximum,max(bitcast<u32>(left),bitcast<u32>(right)));
}
