// Flat Bragg transmission. Appended to pytte_reduced.wgsl. The two
// surface phase slots carry the FP64-prepared common log amplitude.
fn forward(ray: Ray, pol: f32) -> vec2f {
    let t = params.thickness;
    let a = -0.5*t*times_i(ray.d0);
    let q = mul(ray.cb*pol, ray.ch*pol)*(t*t) + mul(a, a);
    let z = csqrt(q);
    // Factor exp(Re(z)) out of both cosh(z) and sinh(z) to avoid
    // overflow in the stop band. Restore the trace at the same scale.
    let shift = max(0.0, z.x - 4.0)*one;
    let ep = cexp(z-shift);
    let em = cexp(-z-shift);
    var sinc = one + q/6 + mul(q, q)/120;
    if (dot(q, q) >= 1e-6) { sinc = 0.5*divide(ep-em, z); }
    return divide(cexp(ray.phases-shift), 0.5*(ep+em) + mul(a, sinc));
}

@compute @workgroup_size(workgroup_size_x)
fn transmission(@builtin(global_invocation_id) id: vec3u) {
    if (id.x >= arrayLength(&results)) { return; }
    let ray = rays[id.x];
    let s = forward(ray, 1.0);
    let p = forward(ray, ray.polarization);
    results[id.x] = Result(s, p, status);
}
