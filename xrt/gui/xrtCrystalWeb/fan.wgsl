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
    sweep: f32,        // g T^2 / 4, including the sign for conjugation
    scale: f32,        // |H / (vh - v0)|^2
    attenuation: f32,
    imbalance: f32,
    logScale: f32,
    logRange: f32,
}
@group(0) @binding(3) var<uniform> fan: Fan;
@group(0) @binding(4) var<storage,read> table: FanTable;
@group(0) @binding(5) var<storage,read_write> envelope: array<vec4f,32>;
@group(0) @binding(6) var<storage,read_write> field: array<vec2f>;
@group(0) @binding(7) var<storage,read_write> maximum: atomic<u32>;
@group(0) @binding(8) var<storage,read> edgePhase: array<vec4f>;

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

fn kernelEnvelope(u:f32) -> vec2f {
    if (u==0.) { return one; }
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
    // The common exp(-iu/2) cancels its inverse in the transport phase.
    let y = ab.xy + mul(vec2f(cos(u),sin(u)),ab.zw)/den;
    return select(y,vec2f(y.x,-y.y),fan.sweep>0.);
}

@compute @workgroup_size(64)
fn fanImage(@builtin(global_invocation_id) id:vec3u) {
    let z = f32(id.y)/256.;
    // Each half uses 1-|t|=r². Evaluate 1-t² as r²(2-r²) so the
    // small edge coordinate survives conversion to single precision.
    let r = f32(id.x)/1023.;
    let u = abs(fan.sweep)*z*z*r*r*(2.-r*r);
    let a = select(zero,sqrt(fan.scale)*kernelEnvelope(u),id.y!=0u);
    let delta = fan.imbalance*(1.-r*r);
    let edge = edgePhase[id.y];
    let eta = .5*r*r;
    let l = edge.x + eta*(edge.z-(2.-eta)*edge.w);
    let h = edge.y + eta*(-edge.z+eta*edge.w);
    let left = mul(a,vec2f(cos(l),sin(l)))*exp(.5*z*(fan.attenuation-delta));
    let right = mul(a,vec2f(cos(h),sin(h)))*exp(.5*z*(fan.attenuation+delta));
    field[id.y*2048u+id.x] = left;
    field[id.y*2048u+2047u-id.x] = right;
    atomicMax(&maximum,bitcast<u32>(max(dot(left,left),dot(right,right))));
}
