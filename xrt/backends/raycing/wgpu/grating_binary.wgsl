// Binary profiles for zone_plate and grating_multilayer. Compile after grating_slab.
override center: u32;
override pol_count: u32;
struct Wave {
    x: f32,
    delta: f32,       // beta^2 - normal^2
    beta2: f32,
    gap: f32,         // normal - beta for forward propagation
}
var<private> r: Ray;
var<private> face: u32;
var<private> dest: u32;
// One centred mask for a binary grating, one per slice for a blaze.
var<private> mask_offset: u32;

fn beta(i: u32) -> vec2f {
    let value = waves[ray*n+i].beta2;
    return sqrt(abs(value))*select(one, vec2f(0,1), value < 0);
}

// The forward expansion needs H - normal^2 I and U - I directly.
// Form the TM differences from the eigenvalues without subtracting ones.
fn operators(tm: bool, forward: bool, land: vec2f, groove: vec2f) {
    let delta = land-groove;
    let even = mask_offset+nn;
    let odd = select(even, even+n+nn, center == 0);
    if (tm) {
        for (var i = lane; i < n; i += workgroup_size_x) {
            let f = table[even+i]*delta;
            let g = groove+table[odd+i]*delta;
            put(aux+i, divide(g, one+g));
            put(aux+n+i, divide(groove+f+mul(land,groove), one+(land-f)));
        }
    }
    sync();
    for (var p = lane; p < nn; p += workgroup_size_x) {
        let i = p/n;
        let j = p%n;
        let wave = waves[ray*n+i];
        var value = identity(p)*select(wave.beta2, wave.delta, forward);
        if (tm) {
            var s = zero;
            var v = zero;
            for (var k = 0u; k < n; k++) {
                let l = n+i*n+k;
                let m = n+j*n+k;
                s += table[odd+l]*table[odd+m]*read_at(aux+k);
                v += table[even+l]*table[even+m]*read_at(aux+n+k);
            }
            value += wave.x*waves[ray*n+j].x*s;
            put(u+p, v+select(identity(p), zero, forward));
        } else {
            value += table[mask_offset+p]*delta + select(zero, groove, i == j);
            put(u+p, select(identity(p), zero, forward));
        }
        put(h+p, value);
    }
    sync();
}

// When the Fourier range approaches cutoff, retain evanescent orders.
// Start with a [9/9] Pade slice and compose its scattering matrices.
fn scattering_slab(tm: bool, thickness: f32, land: vec2f, groove: vec2f) {
    operators(tm, false, land, groove);
    _ = scatter_operators(thickness, r.reference, false);
}
