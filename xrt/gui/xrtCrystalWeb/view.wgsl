// Both views read the same FP32 intensity buffer. A negative u marks
// solid geometry. The field mesh carries material coordinates in [0,1]².
struct Vertex {
    @builtin(position) pos:vec4f,
    @location(0) uv:vec2f,
    @location(1) color:vec4f,
}
@vertex
fn vertex(@location(0) pos:vec3f, @location(1) uv:vec2f,
          @location(2) color:vec4f) -> Vertex {
    // Restore homogeneous w for perspective-correct sampling of the TT cut.
    return Vertex(vec4f(pos.xy*pos.z,0,pos.z),uv,color);
}
@group(0) @binding(0) var<uniform> p:array<vec4f,6>;
@group(0) @binding(1) var<storage,read> field:array<f32>;
@group(0) @binding(2) var<storage,read> peak:f32;
@group(0) @binding(3) var<storage,read> palette:array<vec4f,256>;

@fragment
fn fragment(in:Vertex) -> @location(0) vec4f {
    if (in.uv.x<0.) { return in.color; }
    let x = mix(p[5].x,p[5].y,in.uv.x);
    let z = p[5].z*in.uv.y;
    var sampleX = (x-p[3].z-p[5].w*z)/p[3].w+1024.;
    if (p[4].z==2.) {
        // Map physical coordinates into the same edge-refined grid at
        // both interpolated depths. t is constant along each fan radius.
        if (z<=0.) { return vec4f(0); }
        let t = 2.*(x/z-p[5].w)/(p[2].z-p[2].y);
        let edge = 1023.*sqrt(max(0.,1.-abs(t)));
        sampleX = select(edge,2047.-edge,t>=0.);
    }
    let pix = clamp(vec2f(sampleX,256.*in.uv.y),
                    vec2f(0),vec2f(2046.999,255.999));
    let i = u32(pix.x)+2048u*u32(pix.y);
    let t = fract(pix);
    var value = mix(mix(field[i],field[i+1],t.x),
                    mix(field[i+2048],field[i+2049],t.x),t.y);
    // Causal support for a point excitation in Laue geometry.
    if (sampleX<0. || sampleX>2047.) { value=0.; }
    if (p[4].x>0 && p[4].z>0 && (x<p[2].y*z || x>p[2].z*z)) { value=0.; }
    let u = clamp(value/max(1e-30,peak),0.,1.);
    let mapped = select(sqrt(u),max(0.,1.+log2(max(1e-8,u))/13.28771238),in.color.g>0.);
    let rgb = palette[u32(255.*mapped+.5)].rgb;
    return vec4f(rgb,mix(in.color.r,1.,smoothstep(0.,.045,mapped)));
}
