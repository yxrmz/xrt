// The scalar atlas is shared by the optical surfaces and the four monitors.
// Per-map normalization is display-only. Statistics use the unfiltered counts.
struct View {
    right: vec4f, up: vec4f, depth: vec4f,
    scale: vec4f, // physical to displayed coordinates and ray opacity
}
struct Path {
    initial: vec4f, mirror: vec4f, image: vec2f,
}
@group(0) @binding(0) var atlas: texture_2d<f32>;
@group(0) @binding(1) var<storage,read> stats: array<f32>;
@group(0) @binding(2) var<uniform> maps: array<vec4f,6>;
@group(0) @binding(3) var<uniform> view: View;
@group(0) @binding(4) var<storage,read> paths: array<Path>;
@group(0) @binding(5) var<uniform> model: array<vec4f,4>;

fn sampleMap(k: u32, uv: vec2f) -> f32 {
    if any(uv<vec2f(0)) || any(uv>vec2f(1)) || stats[k]<=0.0 { return 0; }
    let size = maps[k].zw;
    let pos = clamp(uv*size-0.5,vec2f(0),size-1.001);
    let a = vec2i(pos)+vec2i(0,512*i32(k));
    let f = fract(pos);
    let lo = mix(textureLoad(atlas,a,0).x,textureLoad(atlas,a+vec2i(1,0),0).x,f.x);
    let hi = mix(textureLoad(atlas,a+vec2i(0,1),0).x,textureLoad(atlas,a+vec2i(1),0).x,f.x);
    return clamp(mix(lo,hi,f.y)/stats[k],0,1);
}

fn palette(intensity: f32) -> vec3f {
    let colors = array(vec3f(.025,.045,.093),vec3f(.15,.18,.51),vec3f(.08,.45,.88),
        vec3f(.04,.81,.88),vec3f(.38,.94,.53),vec3f(.99,.91,.24),
        vec3f(1,.49,.11),vec3f(.98,.13,.09));
    let t = min(6.999,sqrt(intensity)*7);
    return mix(colors[u32(t)],colors[u32(t)+1u],fract(t));
}

struct Vertex {
    @builtin(position) position: vec4f,
    @location(0) color: vec4f,
    @location(1) uv: vec2f,
    @location(2) @interpolate(flat) kind: i32,
}

@vertex fn monitor(@builtin(vertex_index) index: u32, @builtin(instance_index) k: u32) -> Vertex {
    let xy = array(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));
    return Vertex(vec4f(xy[index],0,1),vec4f(1),0.5+0.5*xy[index],i32(k));
}
@fragment fn heatmap(v: Vertex) -> @location(0) vec4f {
    return vec4f(palette(sampleMap(u32(v.kind),v.uv)),1);
}

fn project(p: vec3f) -> vec4f {
    let a = vec4f(p,1);
    return vec4f(dot(view.right,a),dot(view.up,a),dot(view.depth,a),1);
}
@vertex fn mesh(@location(0) p: vec3f, @location(1) color: vec4f,
                @location(2) uv: vec2f, @location(3) kind: f32) -> Vertex {
    return Vertex(project(p),color,uv,i32(kind));
}
@fragment fn surface(v: Vertex) -> @location(0) vec4f {
    let spacing = max(fwidth(v.uv),vec2f(0.001));
    if v.kind==-2 {
        let q = v.uv;
        let d = abs(fract(q-0.5)-0.5)/spacing;
        let line = 1.0-smoothstep(0.0,1.0,min(d.x,d.y));
        let a = 1.0-smoothstep(3.0,12.0,length(q*vec2f(1.15,0.83)));
        return vec4f(.34,.51,.68,a*(line*0.32+0.018));
    }
    if v.kind>=0 {
        let k = u32(v.kind);
        if k>=4u {
            let t = log(1.0+1000.0*sampleMap(k,v.uv))/log(1001.0);
            let base = vec3f(0.12,0.28,0.4);
            let col = mix(base,palette(t*t),smoothstep(0.0,0.25,t));
            let edge = min(v.uv,1.0-v.uv);
            if view.scale.w<0.0 {
                if abs(v.uv.x-0.8)<spacing.x*0.75 { return vec4f(1,.95,.8,.8); }
                if any(edge<spacing*1.25) { return vec4f(.45,.86,1,.64); }
            }
            return vec4f(col,0.21+0.75*smoothstep(0.0,0.45,t));
        }
        let uv = 0.5+0.5*v.uv/maps[k].xy;
        let t = sampleMap(k,uv);
        return mix(v.color,vec4f(palette(t),1),smoothstep(0.0,0.08,t));
    }
    return v.color;
}

@vertex fn rays(@builtin(vertex_index) index: u32, @builtin(instance_index) ray: u32) -> Vertex {
    let h = paths[ray];
    let slit = model[1];
    let m = model[2];
    let screen = model[3];
    let flip = sign(screen.y);
    let v = h.mirror.y;
    let z = h.mirror.z;
    let start = vec3f(h.initial.x,0,h.initial.y);
    let aperture = vec3f(h.initial.z,slit.z,h.initial.w);
    let mirror = vec3f(flip*h.mirror.x,slit.w+v*m.y-z*m.x,flip*(v*m.x+z*m.y));
    let end = vec3f(h.image.x,slit.w+screen.x,screen.y+h.image.y);
    var points = array(start,aperture,aperture,mirror,mirror,end);
    let blocked = h.mirror.w<2.0;
    var p = points[index];
    if blocked && index>=2u { p=aperture; }
    let c = select(vec3f(1,.66,.17),vec3f(1,.39,.12),blocked);
    return Vertex(project(p*view.scale.xyz),vec4f(c,view.scale.w*select(1.0,0.4,blocked)),vec2f(0),-1);
}
@fragment fn glow(v: Vertex) -> @location(0) vec4f {
    return v.color;
}
