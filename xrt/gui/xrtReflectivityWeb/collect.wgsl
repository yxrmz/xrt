// Select one order and restore the reference plane and flux in-place
// on the GPU. All views consume the same Result format as planar optics.
override stride: u32;
override s: u32;
override p: u32;
override flag: u32;
override grating: bool;
@group(0) @binding(0) var<storage, read> raw: array<vec2u>;
@group(0) @binding(1) var<storage, read> factors: array<vec2f>;
@group(0) @binding(2) var<storage, read_write> results: array<Result>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
    let j = id.x;
    if (j >= arrayLength(&results)) { return; }
    let factor = factors[j];
    let base = stride*j;
    var field = Result();
    if (!grating || any(factor != vec2f(0))) {
        let sign_im = vec2f(1, select(1.0, -1.0, grating));
        field.s = sign_im * product(bitcast<vec2f>(raw[base+s]), factor);
        field.p = sign_im * product(bitcast<vec2f>(raw[base+p]), factor);
        // TT stores a u32 status in the first word, gratings a float.
        if (raw[base+flag].x != 0u || all(factor == vec2f(0)) ||
            (grating && max(dot(field.s, field.s), dot(field.p, field.p)) > 1.00001)) {
            field = Result(vec2f(0), vec2f(0), 3u);
        }
    }
    results[j] = field;
}
