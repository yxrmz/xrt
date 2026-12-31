// The RGB sums and counts are shared by the optical surfaces and all monitors.
// Per-map normalization is display-only. Statistics use the unfiltered counts.
struct View {
    right: vec4f, up: vec4f, depth: vec4f,
    scale: vec4f, // physical to displayed coordinates and ray opacity
    gain: vec4f, // additional display scaling since tessellation
    clipW: vec4f,
    eye: vec4f, // scaled eye position and reciprocal camera distance
    light: f32,
    whitePlots: f32,
    hiddenSegments: vec2u, // destination bits for the first and second input
    localToWorld: mat3x3f,
    gridOrigin: vec3f, elementCount: f32,
    origin: vec3f, rayFlags: u32, // 1 over, 2 lost
}
struct Material {
    ambient: vec4f, diffuse: vec4f, specular: vec4f, // shininess in specular.w
}
// Centers and axes are expressed in the source frame. W components store
// the kind, two upstream step indices and the round-aperture flag.
struct Element {
    center:vec4f, x:vec4f, y:vec4f, z:vec4f,
    bounds:vec4f, outer:vec4f, curve:vec4f, overBounds:vec4f,
    thickness:f32, overEdges:f32,
}
struct Optics {
    widths:vec4f, profile:vec4f,
    info:vec4f, // element count, reference plane, terminal screen, horizontal steering
    start:vec4f, // caustic origin
    nodes:array<Element,MAX_ELEMENTS>,
}
struct Hit {
    angles:vec4f, // launch angles and last reflection index
    points:array<vec4f,MAX_ELEMENTS>, // local XYZ, previous node + 1 (negative for display only)
    power:array<f32,MAX_ELEMENTS>, // cumulative outgoing intensity
    divergence:array<f32,MAX_ELEMENTS>, // outgoing axial divergence in mrad
    over:u32,
}
@group(0) @binding(0) var atlas: texture_2d<f32>;
@group(0) @binding(1) var<storage,read> stats: array<f32>;
@group(0) @binding(2) var<uniform> maps: array<vec4f,2*MAX_MAPS>;
@group(0) @binding(3) var<uniform> view: View;
@group(0) @binding(4) var<storage,read> paths: array<Hit>;
@group(0) @binding(5) var<uniform> model: Optics;
@group(0) @binding(6) var<uniform> style: vec4u;
@group(0) @binding(7) var<storage,read> rayColors: array<vec4f>;
@group(0) @binding(8) var<storage,read> materials: array<Material>;
@group(0) @binding(9) var shadowMap: texture_depth_2d;
@group(0) @binding(10) var shadowSampler: sampler_comparison;
// The two rows map normalized chart coordinates to the original footprint.
// The last components select the enlarged map (one-based) and brightness law.
struct Chart { u:vec4f, v:vec4f }
@group(0) @binding(11) var<uniform> chart: Chart;

fn texel(i:i32) -> vec4f {
    return textureLoad(atlas,vec2i(i%512,i/512),0);
}

fn sampleMap(k: u32, uv: vec2f) -> vec4f {
    if any(uv<vec2f(0)) || any(uv>vec2f(1)) || stats[k]<=0.0 { return vec4f(0); }
    let size = maps[k].zw;
    let pos = clamp(uv*size-0.5,vec2f(0),size-1.001);
    let width=i32(size.x);
    let tile=select(i32(k),0,textureDimensions(atlas).y==128u);
    let a=tile*65536+i32(pos.y)*width+i32(pos.x);
    let f=fract(pos);
    let lo=mix(texel(a),texel(a+1),f.x);
    let hi=mix(texel(a+width),texel(a+width+1),f.x);
    let sum=mix(lo,hi,f.y);
    let t=clamp(sum.w/stats[k],0.0,1.0);
    let value=select(sqrt(t),log(1.0+1000.0*t)/log(1001.0),k>=u32(view.elementCount));
    return vec4f(sum.rgb/max(sum.w,1e-12),value);
}

fn intensityColor(value: f32, zero: vec3f) -> vec3f {
    let colors = array(zero,vec3f(.15,.18,.51),vec3f(.08,.45,.88),
        vec3f(.04,.81,.88),vec3f(.38,.94,.53),vec3f(.99,.91,.24),
        vec3f(1,.49,.11),vec3f(.98,.13,.09));
    let t = min(6.999,value*7);
    return mix(colors[u32(t)],colors[u32(t)+1u],fract(t));
}

fn plotColor(data: vec4f, white: bool) -> vec3f {
    let paper=select(vec3f(.025,.045,.093),vec3f(1),white);
    if style.x==0u {
        var rgb=data.rgb;
        if white {
            // xrt.plotter's negative plus a half-turn of HSV hue. The
            // combined transform preserves hue even in mixed-color bins.
            let lo=min(rgb.r,min(rgb.g,rgb.b));
            let hi=max(rgb.r,max(rgb.g,rgb.b));
            rgb=rgb+(1.0-lo-hi);
        }
        return mix(paper,rgb,data.w);
    }
    return intensityColor(data.w,paper);
}

// On an optic the shaded material is the background. Use the normalized
// intensity once as coverage, without baking plot paper into the footprint.
fn footprint(data: vec4f, base: vec4f) -> vec4f {
    if data.w<=0.0 { return base; }
    var rgb=data.rgb;
    if style.x!=0u { rgb=intensityColor(data.w,base.rgb); }
    // A caustic plane is itself translucent. Return straight alpha for
    // the scene pass. For opaque optics this reduces to a single RGB mix.
    let alpha=mix(base.a,1.0,data.w);
    return vec4f(mix(base.rgb,rgb,data.w/alpha),alpha);
}

struct Vertex {
    @builtin(position) position: vec4f,
    @location(0) color: vec4f,
    @location(1) uv: vec2f,
    @location(2) @interpolate(flat) kind: i32,
    @location(3) normal: vec3f,
    @location(4) @interpolate(flat) material: u32,
    @location(5) world: vec3f,
}

@vertex fn monitor(@builtin(vertex_index) index: u32, @builtin(instance_index) k: u32) -> Vertex {
    let xy = array(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));
    return Vertex(vec4f(xy[index],0,1),vec4f(1),0.5+0.5*xy[index],i32(k),vec3f(0),0,vec3f(0));
}
@fragment fn heatmap(v: Vertex) -> @location(0) vec4f {
    let k=u32(v.kind);
    let enlarged=k+1u==u32(chart.u.w);
    let p=vec3f(v.uv,1);
    let uv=select(v.uv,vec2f(dot(chart.u.xyz,p),dot(chart.v.xyz,p)),enlarged);
    var data=sampleMap(k,uv);
    if enlarged && chart.v.w!=0. {
        let t=data.w*data.w;
        data.w=select(t,log(1.+1000.*t)/log(1001.),chart.v.w==2.);
    }
    return vec4f(plotColor(data,view.whitePlots!=0),1);
}

fn project(p: vec3f) -> vec4f {
    let a = vec4f(p,1);
    return vec4f(dot(view.right,a),dot(view.up,a),dot(view.depth,a),dot(view.clipW,a));
}
@vertex fn mesh(@builtin(instance_index) layer: u32,
                @location(0) p: vec3f, @location(1) color: vec4f,
                @location(2) uv: vec2f, @location(3) kind: f32,
                @location(4) surfaceData: vec4f) -> Vertex {
    var position=project(p);
    // The reference grid is drawn first. It must not occlude hardware
    // when inspecting a rolled mirror from underneath.
    if kind==-2.0 {
        position=project(view.gridOrigin+view.scale.xyz*(view.localToWorld*(p/view.scale.xyz)));
        position.z=position.w;
    }
    // Inverse transpose of the camera's change of basis and display scales.
    let normal=transpose(view.localToWorld)*(surfaceData.xyz*view.scale.xyz)
        /(view.scale.xyz*view.gain.xyz);
    // Instance 0 is the complete optic, 1 the solid alone, 2 the footprint alone.
    var face=i32(kind);
    if layer==1u { face=-1; }
    if layer==2u {
        if kind<0 { position=vec4f(0,0,-1,1); }
        face=-3-i32(kind);
    }
    return Vertex(position,color,uv,face,normal,u32(surfaceData.w),p);
}

// Static hardware uses a single shadow map in assembly space. Orbiting
// never invalidates it. The centered model spans at most 6000 in each axis.
const keyLight=vec3f(.36,-.48,.8);
fn lightSpace(p: vec3f) -> vec3f {
    return vec3f(dot(p,vec3f(.8,.6,0))/5300.0,
                 dot(p,vec3f(-.48,.64,.6))/5300.0,
                 .5-dot(p,keyLight)/10600.0);
}
@vertex fn shadow(@location(0) p: vec3f) -> @builtin(position) vec4f {
    return vec4f(lightSpace(p),1);
}
fn visibility(p: vec3f) -> f32 {
    if view.gain.w==0 { return 1; }
    let point=lightSpace(p);
    let uv=point.xy*vec2f(.5,-.5)+.5;
    let pixel=1.0/vec2f(textureDimensions(shadowMap));
    var lit=0.0;
    for(var y=-1;y<=1;y++) {
        for(var x=-1;x<=1;x++) {
            lit+=textureSampleCompareLevel(shadowMap,shadowSampler,uv+vec2f(f32(x),f32(y))*pixel,point.z);
        }
    }
    return lit/9.0;
}

// Glow's eight directional lights, Phong highlights and grazing reflection.
fn illuminate(v: Vertex, contour: f32) -> vec4f {
    if v.material==0u { return v.color; }
    let mat=materials[v.material-1u];
    let local=transpose(view.localToWorld)*(v.world/view.scale.xyz);
    let eye=normalize(view.eye.xyz-local*view.scale.xyz*view.gain.xyz*view.eye.w);
    let n=faceForward(normalize(v.normal),-eye,v.normal);
    var diffuse=0.0;
    var specular=0.0;
    for(var i=0u;i<8u;i++) {
        let light=(2.0*vec3f(vec3u(i,i>>1u,i>>2u)&vec3u(1))-1.0)*0.577350269;
        let ndl=dot(n,light);
        diffuse+=max(0.0,ndl);
        if ndl>0 {
            specular+=pow(max(0.0,dot(reflect(-light,n),eye)),max(1.0,mat.specular.w*1.6));
        }
    }
    let rim=pow(clamp(1.0-dot(n,eye),0.0,1.0),5.0);
    let base=.28*mat.ambient.rgb+.22*.45*diffuse*mat.diffuse.rgb;
    // A key and a broad overhead reflection separate parallel metal plates
    // that have nearly identical shading under the symmetric fill lights.
    let worldNormal=view.localToWorld*n;
    let direct=max(0.0,dot(worldNormal,keyLight));
    let sky=reflect(-eye,n);
    let panel=smoothstep(.1,.9,sky.z)+.45*pow(max(0.0,sky.x),12.0);
    let shine=(.75*specular+.25*rim+.23*panel)*mat.specular.rgb;
    let light=visibility(v.world+worldNormal*2.0);
    let metal=base*(.60+.32*n.z)+shine+mat.ambient.rgb*(.12+.36*direct);
    let shaded=metal*(.64+.36*light)*vec3f(.97,1,1.07);
    let edge=select(vec3f(.56,.62,.69)+.25*mat.specular.rgb,vec3f(.07,.10,.14),view.light!=0);
    return vec4f(mix(shaded,edge,.48*contour),1);
}
@fragment fn surface(v: Vertex) -> @location(0) vec4f {
    let spacing = max(fwidth(v.uv),vec2f(0.001));
    let dEdge=v.color/max(fwidth(v.color),vec4f(.000001));
    let contour=1.0-smoothstep(.15,1.05,min(min(dEdge.x,dEdge.y),min(dEdge.z,dEdge.w)));
    if v.kind==-2 {
        let q = v.uv;
        let d = abs(fract(q-0.5)-0.5)/spacing;
        let line = 1.0-smoothstep(0.0,1.0,min(d.x,d.y));
        let a = 1.0-smoothstep(3.0,12.0,length(q*vec2f(1.15,0.83)));
        if view.light!=0 { return vec4f(.20,.33,.47,a*(line*.24+.012)); }
        return vec4f(.34,.51,.68,a*(line*0.32+0.018));
    }
    if v.kind<=-3 {
        let k=u32(-3-v.kind);
        let uv=0.5+0.5*(v.uv-maps[MAX_MAPS+k].xy)/maps[k].xy;
        return footprint(sampleMap(k,uv),vec4f(0));
    }
    let lit=illuminate(v,contour);
    if v.kind>=0 {
        let k = u32(v.kind);
        if k>=u32(view.elementCount) {
            let data = sampleMap(k,v.uv);
            let light=view.light!=0;
            let base = select(vec3f(0.12,0.28,0.4),vec3f(.54,.72,.85),light);
            let edge = min(v.uv,1.0-v.uv);
            if view.scale.w<0.0 {
                if abs(v.uv.x-0.8)<spacing.x*0.75 {
                    return select(vec4f(1,.95,.8,.8),vec4f(.10,.21,.34,.85),light);
                }
                if any(edge<spacing*1.25) {
                    return select(vec4f(.45,.86,1,.64),vec4f(.07,.30,.48,.72),light);
                }
            }
            return footprint(data,vec4f(base,.21));
        }
        let uv = 0.5+0.5*(v.uv-maps[MAX_MAPS+k].xy)/maps[k].xy;
        return footprint(sampleMap(k,uv),lit);
    }
    return lit;
}

@vertex fn rays(@builtin(vertex_index) index: u32, @builtin(instance_index) ray: u32) -> Vertex {
    let k = index/2u+1u;
    let endpoint = paths[ray].points[k];
    let parent = u32(max(0.0,abs(endpoint.w)-1.0));
    let input=select(0u,1u,model.nodes[k].y.w==f32(parent));
    // Include both legs of a bypass, also when the next blade stops it.
    let over=(paths[ray].over & ((1u<<k)|(1u<<parent)))!=0u;
    let blocked=endpoint.w<0. && (paths[ray].over & (1u<<k))==0u;
    if endpoint.w==0. || model.nodes[k].center.w==0. || (view.hiddenSegments[input] & (1u<<k))!=0u ||
        (over && (view.rayFlags & 1u)==0u) || (blocked && (view.rayFlags & 2u)==0u) {
        return Vertex(vec4f(0,0,-1,1),vec4f(0),vec2f(0),-1,vec3f(0),0,vec3f(0));
    }
    let j = select(parent,k,index%2u==1u && endpoint.w!=0.0);
    let e = model.nodes[j];
    let p = e.center.xyz+mat3x3f(e.x.xyz,e.y.xyz,e.z.xyz)*paths[ray].points[j].xyz;
    let amber = select(vec3f(1,.66,.17),vec3f(1,.39,.12),blocked);
    let segment=select(0u,parent,style.z==XZPRIME);
    let col = rayColors[ray+segment*arrayLength(&paths)];
    let c = select(col.rgb,amber,style.x!=0u);
    let incoming=sqrt(paths[ray].power[parent]);
    // Sparse bypasses should stay legible all the way to the blade.
    // Boost display opacity only, preserving the energy/axis color.
    let visibility=select(select(1.,.4,blocked),5.,over);
    let a = incoming*select(col.a,1.0,style.y!=0u)*view.scale.w*visibility;
    return Vertex(project((p-view.origin.xyz)*view.scale.xyz),vec4f(c,a),vec2f(0),-1,vec3f(0),0,p);
}
@fragment fn glow(v: Vertex) -> @location(0) vec4f {
    return v.color;
}
