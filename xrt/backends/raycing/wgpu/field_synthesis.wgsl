// Inverse Fourier series evaluated at the 256 lateral pixel centres.
// The FP64 worker supplies only the components required by the quantity.
@group(0) @binding(0) var<storage, read> coeff: array<vec2f>;
@group(0) @binding(1) var<storage, read> basis: array<vec2f>;
@group(0) @binding(2) var<storage, read_write> pixels: array<f32>;

fn mul(x: vec2f, y: vec2f) -> vec2f {
    return x.x*y + x.y*vec2f(-y.y, y.x);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
    let n = u32(coeff[0].x);
    let kind = u32(coeff[0].y);
    let components = u32(coeff[1].x);
    let row = 2 + id.y*(n*components+2);
    var first = vec2f(0);
    var second = vec2f(0);
    for (var j = 0u; j < n; j++) {
        let factor = basis[n*id.x+j];
        let i = row+2+j;
        first += mul(factor, coeff[i]);
        if (components == 2) { second += mul(factor, coeff[i+n]); }
    }
    let power = dot(first,first) + dot(second,second);
    var value = power;
    switch kind {
        case 1u: { value = sqrt(power); }
        case 2u: {
            if (any(first != vec2f(0))) { value = atan2(first.y,first.x); }
        }
        case 3u: {
            let gap = coeff[row];
            let loss = coeff[row+1];
            let x = f32(id.x);
            // A translated view can split the interval at the tile seam.
            let inside = select((x >= gap.x && x < gap.y), (x >= gap.x || x < gap.y), gap.x > gap.y);
            value *= select(loss.x, loss.y, inside);
        }
        case 4u: { value = dot(first,second); }
        default: {}
    }
    pixels[id.y*256+id.x] = value;
}
