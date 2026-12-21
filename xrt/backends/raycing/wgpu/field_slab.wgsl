// One workgroup per independent binary slice, after grating_slab.wgsl.
// Input per slice: (k*d, reference admittance), 2n-1 translation factors,
// then A and B (normal propagation operators, formed in FP64).
@group(0) @binding(0) var<storage, read> layers: array<vec2f>;
@group(0) @binding(1) var<storage, read_write> result: array<vec2f>;
@group(0) @binding(2) var<storage, read_write> scratch: array<vec2f>;

@compute @workgroup_size(workgroup_size_x)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) local: u32) {
    lane = local;
    nn = n*n;
    b = nn;
    h = 2*nn;
    u = 3*nn;
    z = 4*nn;
    t = 5*nn;
    aux = 6*nn;
    offset = group.x*(aux+3*n-local_size());
    let start = group.x*(2*n+2*nn);
    let end = group.x*(2*nn+1);
    let params = layers[start];
    // Translate each gap to the origin so both matrices are symmetric.
    // C(HU) = transpose(C(UH)) in this basis even for an asymmetric blaze.
    for (var p = lane; p < nn; p += workgroup_size_x) {
        let shift = layers[start+n+p/n-p%n];
        put(u+p, mul(shift, layers[start+2*n+p]));
        put(h+p, mul(shift, layers[start+2*n+nn+p]));
    }
    sync();
    let relative = scatter_operators(params.x, params.y, true);
    for (var p = lane; p < nn; p += workgroup_size_x) {
        let back = layers[start+n+p%n-p/n];
        result[end+p] = mul(back, read_at(a+p));
        result[end+nn+p] = mul(back, read_at(b+p));
    }
    if (lane == 0) {
        result[end+2*nn] = vec2f(select(1.0, 2.0, relative), f32(atomicLoad(&failed)));
    }
}
