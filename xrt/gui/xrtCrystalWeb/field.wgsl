// Fourier-reduced Takagi–Taupin fields. All complex values are (real, imag).
// Each invocation propagates one mode. The second pass transforms one depth
// per workgroup. One 2048-point complex FFT uses 16 KiB of workgroup memory.
struct Slab {
    d0: vec2f, g0: vec2f, B: vec2f, H: vec2f,
    gradient: f32, v0: f32, vh: f32, dz: f32,
    real: f32, imag: f32, center: f32, dx: f32,
    laue: f32, steps: f32, point: f32, forward: f32,
    left: f32, right: f32, thickness: f32, drift: f32
}
@group(0) @binding(0) var<uniform> p: Slab;
@group(0) @binding(1) var<storage, read_write> modes: array<vec2f>;
@group(0) @binding(2) var<storage, read_write> factors: array<vec2f>;
@group(0) @binding(3) var<storage, read_write> image: array<vec2f>;
@group(0) @binding(4) var<storage, read_write> peak: atomic<u32>;
@group(0) @binding(5) var<storage, read> roots: array<vec2f>;
@group(0) @binding(10) var<storage, read> sectionPhase: array<vec4f>;

const N = 2048u;
const LAST = 256u;
const one = vec2f(1,0);
fn mul(a:vec2f, b:vec2f) -> vec2f {
    return vec2f(a.x*b.x-a.y*b.y, a.x*b.y+a.y*b.x);
}
fn ii(a:vec2f) -> vec2f { return vec2f(-a.y,a.x); }
fn inv(a:vec2f) -> vec2f { return vec2f(a.x,-a.y)/dot(a,a); }
fn cis(angle:f32) -> vec2f { return vec2f(cos(angle),sin(angle)); }

// Exact constant midpoint exponential with first strain-gradient correction
// from pytte_reduced._interval_matrix. Bound |g|*step² by subdividing on host.
struct Matrix { a:vec2f, b:vec2f, c:vec2f, d:vec2f }
fn interval(det:vec2f, h:f32) -> Matrix {
    let a = -0.5*h*ii(det);
    let q = mul(a,a) + (h*h)*mul(p.B,p.H);
    var c:vec2f;
    var s:vec2f;
    var f2:vec2f;
    if (dot(q,q)<0.04) {
        let q2 = mul(q,q);
        let q3 = mul(q,q2);
        let q4 = mul(q2,q2);
        c = one+q/2+q2/24+q3/720+q4/40320;
        s = one+q/6+q2/120+q3/5040+q4/362880;
        f2 = one/6+q/60+q2/1680+q3/90720;
    } else {
        let t = sqrt(0.5*(length(q)+abs(q.x)));
        let u = q.y/(2*t);
        let root = select(vec2f(u,t),vec2f(t,u),q.x>=0);
        let ep = exp(root.x)*cis(root.y);
        let em = exp(-root.x)*cis(-root.y);
        c = 0.5*(ep+em);
        s = 0.5*mul(ep-em,inv(root));
        f2 = 0.5*mul(c-s,inv(q));
    }
    let at = mul(a,s);
    let w = -0.5*p.gradient*h*h*ii(f2);
    return Matrix(c+at,-h*ii(mul(p.B,s+w)),h*ii(mul(p.H,s-w)),c-at);
}

@compute @workgroup_size(64)
fn propagate(@builtin(global_invocation_id) id: vec3u) {
    let j = id.x;
    let m = i32(j)-select(0,i32(N),j>=N/2u);
    let q = 6.28318530718*f32(m)/(p.dx*f32(N));
    let d = p.d0 + vec2f((p.vh-p.v0)*q,0);
    let trace = p.g0 - vec2f((p.v0-p.drift)*q,0);
    // Smooth the upper quarter of the sampled impulse spectrum to suppress
    // Gibbs oscillations at the two sharp fan edges.
    let taper = select(1.,1.-smoothstep(.75,1.,abs(f32(m))/1024.),p.point>0);
    let beam = taper*exp(-p.real*q*q)*cis(p.imag*q*q+p.center*q);
    let laue = p.laue>0;
    let sub = u32(p.steps);
    let step = p.dz/p.steps;
    let h = select(step,-step,laue);
    var u = select(one,beam,laue);
    var v = vec2f(0);
    modes[select(LAST*N,0u,laue)+j] = select(v,u,laue && p.forward>0);
    for (var layer=0u; layer<LAST; layer++) {
        let iz = select(LAST-1u-layer,layer,laue);
        var gain = one;
        for (var k=0u; k<sub; k++) {
            let l = select(sub-1u-k,k,laue);
            let mid = d-vec2f(p.gradient*step*(f32(iz*sub+l)+0.5),0);
            let a = interval(mid,h);
            let logPhase = step*(trace-mid*0.5);
            let phase = exp(-logPhase.y)*cis(logPhase.x);
            if (laue) {
                let nextU = mul(a.a,u)+mul(a.b,v);
                v = mul(phase,mul(a.c,u)+mul(a.d,v));
                u = mul(phase,nextU);
            } else {
                // Stable Bragg admittance, starting at Dh(t)=0. Retain
                // the forward multiplier for reconstruction from the top.
                let den = inv(a.a+mul(a.b,v));
                gain = mul(gain,mul(phase,den));
                v = mul(a.c+mul(a.d,v),den);
            }
        }
        if (laue) {
            modes[(iz+1u)*N+j] = select(v,u,p.forward>0);
        } else {
            modes[iz*N+j] = v;
            factors[iz*N+j] = gain;
        }
    }
    if (!laue) {
        u = beam;
        for (var iz=0u; iz<=LAST; iz++) {
            let i = iz*N+j;
            modes[i] = select(mul(u,modes[i]),u,p.forward>0);
            if (iz<LAST) { u = mul(u,factors[i]); }
        }
    }
}

var<workgroup> row: array<vec2f,2048>;
// Shared by the TT section and the downstream Fresnel screen.
fn rowFFT(n:u32, tid:u32, sign:f32) {
    workgroupBarrier();
    for (var half=1u; half<n; half*=2u) {
        for (var j=tid; j<n/2u; j+=256u) {
            let t = j & (half-1u);
            let a = 2u*j-t;
            let u = row[a];
            let v = mul(row[a+half], roots[t*(N/(2u*half))]*vec2f(1,sign));
            row[a] = u+v;
            row[a+half] = u-v;
        }
        workgroupBarrier();
    }
}
@compute @workgroup_size(256)
fn transform(@builtin(workgroup_id) group:vec3u, @builtin(local_invocation_index) tid:u32) {
    let start = group.x*N;
    for (var i=tid; i<N; i+=256u) {
        row[reverseBits(i)>>21u] = modes[start+i];
    }
    rowFFT(N,tid,1.);
    // Restore the physical TT envelope. Finite Gaussians have unit incident
    // peak and a point impulse has unit area.
    var largest = 0.;
    let z = f32(group.x)*p.dz;
    let norm = select(12.56637061436*length(vec2f(p.real,p.imag)),1.,p.point>0);
    let angle = sectionPhase[group.x];
    for (var j=tid; j<N; j+=256u) {
        let f = row[j ^ (N/2u)]/(f32(N)*p.dx);
        let power = dot(f,f)*norm;
        let s = (f32(j)-1024.)*p.dx;
        image[start+j] = mul(f,cis(angle.x+s*(angle.y+s*angle.z)))*sqrt(norm);
        let x = s+p.center+p.drift*z;
        let visible = p.laue==0 || p.point==0 || (x>=p.v0*z && x<=p.vh*z);
        if (visible && x>=p.left && x<=p.right) { largest=max(largest,power); }
    }
    atomicMax(&peak,bitcast<u32>(largest));
}
