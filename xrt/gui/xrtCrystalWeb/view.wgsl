// Both views read the same complex envelope. A negative u marks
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
@group(0) @binding(1) var<storage,read> field:array<vec2f>;
@group(0) @binding(2) var<storage,read> peak:f32;
@group(0) @binding(3) var<storage,read> palette:array<vec4f,256>;

@group(0) @binding(4) var<uniform> quantity:u32;
@group(0) @binding(5) var<storage,read> directions:array<u32>;
@group(0) @binding(6) var<storage,read> screen:array<u32>;

// Exit map uses the same moving FFT window and across-axis orientation as
// the TT slices. Its depth stays fixed when browsing interior sections.
fn exitColor(uv:vec2f,x:f32) -> vec4f {
    let laue=p[4].x>0.;
    let nx=select(1024u,512u,laue);
    let ny=select(64u,128u,laue);
    let z=select(0.,p[5].z,laue || p[4].w>0.);
    let col=(x-p[3].z-p[5].w*z)/p[3].w+0.5*f32(nx);
    let row=f32(ny/2u)+select(-1.,1.,laue)*(1.-2.*uv.y)*f32(ny/2u-1u);
    if(col<0. || col>=f32(nx-1u)) {return vec4f(0);}
    let k=min(u32(row),ny-2u)*nx+u32(col);
    let a=mix(unpack4x8unorm(directions[k]),unpack4x8unorm(directions[k+1u]),fract(col));
    let b=mix(unpack4x8unorm(directions[k+nx]),unpack4x8unorm(directions[k+nx+1u]),fract(col));
    let rgba=mix(a,b,row-f32(min(u32(row),ny-2u)));
    return vec4f(rgba.rgb/max(1e-8,rgba.a),rgba.a);
}

// Preserve the intensity interpolation for power plots. Interpolate the
// complex envelope before taking arg, so +π and −π are neighbours.
fn samplePair(i:u32) -> vec2f {
    let a=field[i];
    return select(vec2f(dot(a,a),0),a,quantity==2u);
}
fn bilinear(i:u32, stride:u32, u:f32, v:f32) -> vec2f {
    return mix(mix(samplePair(i),samplePair(i+1u),u),
               mix(samplePair(i+stride),samplePair(i+stride+1u),u),v);
}
fn beamSample(uv:vec2f, x:f32, face:bool) -> vec2f {
    let laue=p[4].x>0.;
    let nx=select(1024u,512u,laue);
    let ny=select(64u,128u,laue);
    let nz=u32(p[3].y);
    let z=select(uv.y*p[5].z,p[3].x,face);
    let col=(x-p[3].z-p[5].w*z)/p[3].w+0.5*f32(nx);
    if(col<0. || col>f32(nx-1u)) { return vec2f(0); }
    let r=f32(ny/2u)+select(-1.,1.,laue)*(1.-2.*uv.y)*f32(ny/2u-1u);
    let row=select(uv.y*f32(nz),r,face);
    let i=min(u32(col),nx-2u);
    let j=min(u32(row),select(nz-1u,ny-2u,face));
    let first=(select(0u,nz+1u,face)+j)*nx+i;
    let u=col-f32(i);
    return bilinear(first,nx,u,row-f32(j));
}

fn sectionSample(v:f32,x:f32) -> vec2f {
    let z = p[5].z*v;
    var sampleX = (x-p[3].z-p[5].w*z)/p[3].w+1024.;
    if (p[4].z==2.) {
        // Map physical coordinates into the same edge-refined grid at
        // both interpolated depths. t is constant along each fan radius.
        let t = 2.*(x/z-p[5].w)/(p[2].z-p[2].y);
        let edge = 1023.*sqrt(max(0.,1.-abs(t)));
        sampleX = select(edge,2047.-edge,t>=0.);
    }
    let pix = clamp(vec2f(sampleX,256.*v),
                    vec2f(0),vec2f(2046.999,255.999));
    let i = u32(pix.x)+2048u*u32(pix.y);
    let t = fract(pix);
    // Causal support for a point excitation in Laue geometry.
    if (sampleX<0. || sampleX>2047.) { return vec2f(0); }
    if (p[4].x>0 && p[4].z>0 && (x<p[2].y*z || x>p[2].z*z)) { return vec2f(0); }
    return bilinear(i,2048u,t.x,t.y);
}

@fragment
fn fragment(in:Vertex) -> @location(0) vec4f {
    if (in.uv.x<0.) { return in.color; }
    if(in.color.b>2.5) {
        let pixel=vec2u(clamp(in.uv*256.,vec2f(0),vec2f(255)));
        return unpack4x8unorm(screen[256u*pixel.y+pixel.x]);
    }
    let x = mix(p[5].x,p[5].y,in.uv.x);
    if(in.color.b>1.5) { return exitColor(in.uv,x); }
    if(p[4].z==2. && in.uv.y<=0.) { return vec4f(0); }
    var value:vec2f;
    if(p[4].z==3.) { value=beamSample(in.uv,x,in.color.b>0.5); }
    else { value=sectionSample(in.uv.y,x); }
    if(quantity==2u) {
        if(dot(value,value)<=peak*1e-8) { return vec4f(0); }
        let angle=0.5+atan2(value.y,value.x)/6.28318530718;
        return vec4f(palette[u32(255.*clamp(angle,0.,1.)+.5)].rgb,1.);
    }
    let u = clamp(value.x/max(1e-30,peak),0.,1.);
    let relative = select(u,sqrt(u),quantity==1u);
    let mapped = select(sqrt(u),max(0.,1.+log2(max(1e-8,relative))/13.28771238),in.color.g>0.);
    let rgb = palette[u32(255.*mapped+.5)].rgb;
    return vec4f(rgb,mix(in.color.r,1.,smoothstep(0.,.045,mapped)));
}
