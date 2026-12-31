// Millimetres, radians, +Y along the incident beam, Z up.
// Each ray is a pure function of its index. Only the first batch is retained.
// Centers and axes are expressed in the source frame. W components store
// the kind, upstream indices and face flags (1 round, 2 DCM exit, 3 grating,
// 4 asymmetric crystal, 5 round asymmetric crystal, 6 elliptical cylinder,
// 7 flat symmetric Laue reflector).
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
    angles:vec4f, // slopes, reference hit index, energy offset (eV)
    points:array<vec4f,MAX_ELEMENTS>, // local XYZ, previous node + 1 (negative for display only)
    power:array<f32,MAX_ELEMENTS>, // cumulative outgoing intensity
    divergence:array<f32,MAX_ELEMENTS>, // outgoing axial divergence in mrad
    over:u32, // display path continuing after a bypass, one bit per node
}
struct Color {
    limits: vec2f, selection: vec2f,
    axis: u32, first: u32, replay: u32, filtered: u32,
    // Exclusive ray-index cutoff for each map, including during recoloring.
    ends: array<vec4u,(MAX_MAPS+3u)/4u>,
    domains: array<vec4f,AXES>,
}
// Each axis has its own RGB sums. Axes defined at the same reference
// surface share a count (source, reference plane, or screen).
struct Paint {
    rgb: array<vec4u,AXES>, // quantized RGB and color-axis bin
    eligible: u32,
    selected: vec4u,
}
const MAP_BINS=TILE*MAX_MAPS;
@group(0) @binding(0) var<uniform> model: Optics;
@group(0) @binding(1) var<storage,read_write> paths: array<Hit>;
@group(0) @binding(2) var<storage,read_write> extent: array<atomic<u32>>;
@group(0) @binding(3) var<storage,read_write> counts: array<atomic<u32>>;
@group(0) @binding(4) var<uniform> maps: array<vec4f,2*MAX_MAPS>; // half ranges, nx, ny
@group(0) @binding(5) var<uniform> color: Color;
@group(0) @binding(6) var<storage,read_write> bins: array<atomic<u32>>;
@group(0) @binding(7) var<storage,read_write> histogram: array<atomic<u32>>;
@group(0) @binding(8) var<storage,read> spectrum: array<vec2f>;
@group(0) @binding(9) var<storage,read_write> rayColors: array<vec4f>;

@group(0) @binding(14) var<storage,read_write> sums: array<atomic<u32>>;

// Reuse the resolved optical tables for a separate coherent sigma field.
// Each job supplies the incident cosine and, on the first surface, source
// angles. Writing a private buffer leaves the pilot and ray counts intact.
@group(0) @binding(17) var<uniform> waveInfo:vec4f;
@group(0) @binding(18) var<storage,read_write> waveNodes:array<vec4f>;
@compute @workgroup_size(64)
fn waveFactors(@builtin(global_invocation_id) id:vec3u) {
    if id.x>=arrayLength(&waveNodes) {return;}
    let sample=waveNodes[id.x];
    let e=model.nodes[u32(waveInfo.x)];
    var a=vec4f(1,0,1,0);
    if waveInfo.x>0. && e.curve.w>0. {
        if e.z.w==7 {
            // One continuous lattice order over the coherent pupil.
            if waveInfo.w>0. {a=laueExit(e,waveInfo.y,sample);}
            else {a=laueReflection(e,waveInfo.y,sample.z,sample.w,1u).f;}
        } else {a=amplitudes(e,waveInfo.y,sample.z);}
    }
    if waveInfo.z>0. {
        a*=sqrt(density(model.start.w+waveInfo.y,sample.x,sample.y).x);
    }
    waveNodes[id.x]=a;
}

fn hash(seed: u32) -> u32 {
    var x = seed;
    x = (x ^ (x >> 16u)) * 0x7feb352du;
    x = (x ^ (x >> 15u)) * 0x846ca68bu;
    return x ^ (x >> 16u);
}

fn uniform01(i:u32) -> f32 {
    return f32(hash(i)>>8u)*(1./16777216.);
}

fn gaussian(i: u32) -> vec2f {
    let u = (vec2f(vec2u(hash(i),hash(i+1u))) + 0.5) * (1.0 / 4294967296.0);
    let angle = 6.28318530718 * u.y;
    return sqrt(-2.0 * log(u.x)) * vec2f(cos(angle),sin(angle));
}

fn energy(i: u32) -> f32 {
    // Disjoint seeds keep the optical paths independent of the spectrum.
    let seed = 0x40000000u + 2u*select(i,0u,spectrum[0].y!=0.0);
    let e = spectrum[1];
    if spectrum[0].x==2.0 { return e.x + e.y*gaussian(seed).x; }
    let u = uniform01(seed);
    if spectrum[0].x==1.0 { return e.x + u*e.y; }
    var low=1u;
    var high=arrayLength(&spectrum)-1u;
    while low<high {
        let mid=(low+high)/2u;
        if u<spectrum[mid].y { high=mid; } else { low=mid+1u; }
    }
    return spectrum[low].x;
}

// A dispatch owns one source. The geometry indices and footprint atlas
// are shared, but the spectrum and launch coordinates are source-local.
fn sourceIndex() -> u32 { return u32(model.nodes[0].outer.x); }

fn colorValue(h: Hit, axis:u32) -> f32 {
    switch axis {
        case 0u: { return h.angles.x*1000.0; }
        case 1u: { return h.angles.y*1000.0; }
        case 2u: { return h.points[sourceIndex()].x*1000.0; }
        case 3u: { return h.points[sourceIndex()].z*1000.0; }
        case 4u: { return h.angles.w+model.nodes[0].outer.z; }
        case 5u: { return h.points[u32(h.angles.z)].x; }
        case 6u: {
            let k=u32(h.angles.z);
            let kind=model.nodes[k].center.w;
            return select(h.points[k].z,h.points[k].y,kind==2 || kind==4);
        }
        case XZPRIME: { return h.divergence[u32(model.info.z)]; }
        case 8u: { return h.points[u32(model.info.z)].x; }
        default: { return h.points[u32(model.info.z)].z; }
    }
}

fn xrtRGB(t: f32) -> vec3f {
    // HSV with xrt.plotter's colorFactor and colorSaturation, both 0.85.
    let k = (vec3f(5,3,1)+6.0*.85*t)%vec3f(6);
    return 1.0-.85*clamp(min(k,4.0-k),vec3f(0),vec3f(1));
}

fn divergenceColor(v:f32) -> vec4f {
    let limits=color.domains[XZPRIME].xy;
    let t=clamp((v-limits.x)/(limits.y-limits.x),0.,1.);
    let visible=v>=color.selection.x && v<=color.selection.y;
    return vec4f(xrtRGB(t),select(0.,1.,visible));
}

fn axes(e: Element) -> mat3x3f { return mat3x3f(e.x.xyz,e.y.xyz,e.z.xyz); }
fn world(h: Hit,k:u32) -> vec3f {
    let e=model.nodes[k];
    return e.center.xyz+axes(e)*h.points[k].xyz;
}
const GOOD=1u;
const OVER=3u;
const LOST=4u;
struct Ray { origin:vec3f, previous:u32, direction:vec3f, state:u32 }

// raycing.get_xzprime in the beamline frame. Use the actual wave direction
// even across adjacent CRL faces where differencing positions loses precision.
fn axialDivergence(d:vec3f) -> f32 {
    // Preserve the sign of b for backward-going beams, as in raycing.
    let b=select(max(d.y,1e-12),min(d.y,-1e-12),d.y<0.);
    return 1000.*length(d.xz)/b;
}

fn launch(i:u32) -> vec4f {
    let seed=4u*i+19u;
    let g=vec4f(gaussian(seed),gaussian(seed+2u));
    let flat=vec4f(vec4u(hash(seed),hash(seed+1u),hash(seed+2u),hash(seed+3u)))*(1.0/4294967296.0)-.5;
    let u=select(g,flat,model.profile==vec4f(2));
    return u*model.widths+vec4f(0,0,model.info.w,0);
}

fn outside(p:vec2f,box:vec4f) -> bool {
    return any(p<box.xz) || any(p>box.yw);
}

fn bypassEdge(e:Element,p:vec2f) -> bool {
    let mask=u32(e.overEdges);
    if mask==15u {return true;}
    if e.z.w==1 {return false;}
    return ((mask & 1u)!=0u && p.x<e.bounds.x) ||
           ((mask & 2u)!=0u && p.x>e.bounds.y) ||
           ((mask & 4u)!=0u && p.y<e.bounds.z) ||
           ((mask & 8u)!=0u && p.y>e.bounds.w);
}

fn outsideAperture(e:Element,p:vec2f) -> bool {
    return outside(p,e.bounds) || (e.z.w==1 && dot(p,p)>e.bounds.y*e.bounds.y);
}

// Test only the closest rectangle in the finite grid. A beam stop
// inverts the whole result, including points beyond the outer cells.
fn passesGrid(e:Element, p:vec2f) -> bool {
    let pitch=e.outer.xy;
    let count=e.bounds.zw;
    let cell=clamp(round(p/pitch),-count,count);
    let inside=all(abs(p-cell*pitch)<=e.bounds.xy);
    return inside!=(e.center.w==6.);
}

// Uniform cubic B-splines. Take differences before weighting the slopes
// so small local derivatives survive on top of a large height offset.
fn cubicWeights(t:f32) -> vec4f {
    let v=1.-t;
    return vec4f(v*v*v,4.-3.*t*t*(2.-t),4.-3.*v*v*(2.-v),t*t*t)/6.;
}
fn cubicSlope(t:f32) -> vec3f {
    return vec3f(.5*(1.-t)*(1.-t),.5+t-t*t,.5*t*t);
}
fn figureSample(base:u32,xy:vec2f) -> vec3f {
    let domain=optics[base];
    let grid=optics[base+1u];
    // RectBivariateSpline.ev clamps both height and derivatives at the edge.
    let uv=clamp((xy-domain.xy)*domain.zw,vec2f(0),grid.xy);
    let cell=min(floor(uv),grid.xy-1.);
    let t=uv-cell;
    let wx=cubicWeights(t.x);
    let wy=cubicWeights(t.y);
    let dx=cubicSlope(t.x);
    let stride=u32(grid.z);
    let first=u32(cell.y)*stride+u32(cell.x);
    var z=vec4f(0);
    var x=vec4f(0);
    for(var j=0u;j<4u;j++) {
        let i=first+j*stride;
        let row=vec4f(tableValue(base+2u,i),tableValue(base+2u,i+1u),
                      tableValue(base+2u,i+2u),tableValue(base+2u,i+3u));
        z[j]=dot(row,wx);
        x[j]=dot(row.yzw-row.xyz,dx);
    }
    let slopes=vec2f(dot(x,wy),dot(z.yzw-z.xyz,cubicSlope(t.y)))*domain.zw;
    return vec3f(dot(z,wy),slopes)*1e-6; // nm to mm, then mm/mm
}

// Local normal and height for both the intersection and physical edge
// tests. A zero normal marks an undefined part of the surface.
fn profileAt(e:Element,q:vec2f) -> vec4f {
    let r=e.curve.x;
    let R=e.curve.y;
    if e.z.w==6 {
        // Exact elliptical cylinder. Differentiate the implicit conic.
        let a=e.outer.x;
        let b=e.outer.y;
        let discriminant=1.-q.y*(2.*b+e.outer.z*q.y);
        if discriminant<=0. {return vec4f(0);}
        let root=sqrt(discriminant);
        let sag=a*q.y*q.y/(1.-b*q.y+root);
        return vec4f(0,-(a*q.y+b*sag)/root,1,sag);
    }
    if R==0 {return vec4f(0,0,1,0);}
    if r==0 {
        // BentFlatMirror is flat across X and pinned at the physical ends.
        return vec4f(0,-q.y/R,1,.5*(q.y*q.y-e.outer.z)/R);
    }
    if abs(q.x)>=r {return vec4f(0);}
    let root=sqrt(r*r-q.x*q.x);
    return vec4f(-q.x/root,-q.y/R,1,.5*q.y*q.y/R+q.x*q.x/(r+root));
}

fn clearance(e:Element,q:vec3f) -> f32 {
    let profile=profileAt(e,q.xy);
    var sag=profile.w;
    if e.z.w<=1 && e.outer.w<0. {sag+=figureSample(u32(-e.outer.w),q.xy).x;}
    return select(-1e30,q.z-sag,profile.z!=0);
}

const missed=Ray(vec3f(0),0u,vec3f(0),0u);
fn mirrorHit(e:Element,p:vec3f,d:vec3f,ray:Ray,surface:ptr<function,vec3f>) -> Ray {
    if d.z>=-1e-8 {return missed;}
    var t=-p.z/d.z;
    var q=p+d*t;
    var normal=vec3f(0,0,1);
    q.z=0;
    let distorted=e.z.w<=1 && e.outer.w<0.;
    if e.curve.y!=0 || distorted || e.z.w==6 {
        for(var it=0;it<8;it++) {
            q=p+d*t;
            let profile=profileAt(e,q.xy);
            if profile.z==0 {return missed;}
            normal=profile.xyz;
            var sag=profile.w;
            var perturb=vec3f(0);
            if distorted {
                perturb=figureSample(u32(-e.outer.w),q.xy);
                sag+=perturb.x;
            }
            let slope=dot(d,normal-vec3f(perturb.yz,0));
            if slope>=-1e-8 {return missed;}
            if abs(q.z-sag)<1e-6 && (!distorted || it>0) {
                q.z=sag;
                if distorted {
                    // raycing rotates the ideal normal by atan(dz/dy)
                    // about X, followed by -atan(dz/dx) about Y.
                    let nyz=vec2f(normal.y-perturb.z*normal.z,normal.z+perturb.z*normal.y)/
                        sqrt(1.+perturb.z*perturb.z);
                    let nxz=vec2f(normal.x-perturb.y*nyz.y,nyz.y+perturb.y*normal.x)/
                        sqrt(1.+perturb.y*perturb.y);
                    normal=vec3f(nxz.x,nyz.x,nxz.y);
                }
                break;
            }
            if it==7 {return missed;}
            t-=(q.z-sag)/slope;
        }
    }
    if outside(q.xy,e.bounds) {return missed;}
    if e.z.w==1 || e.z.w==5 {
        let v=(2.0*q.xy-e.bounds.xz-e.bounds.yw)/(e.bounds.yw-e.bounds.xz);
        if dot(v,v)>1 {return missed;}
    }
    *surface=normalize(axes(e)*normal);
    return Ray(q,ray.previous,reflect(ray.direction,*surface),GOOD);
}

// Start at the global Y of this element so the small grazing-incidence
// correction isn't added to metres.
fn intercept(e:Element, ray:Ray, surface:ptr<function,vec3f>,display:bool) -> Ray {
    let rotation=axes(e);
    let delta=ray.origin-e.center.xyz;
    if abs(ray.direction.y)<1e-8 {return missed;}
    let offset=vec3f(delta.xz-ray.direction.xz*(delta.y/ray.direction.y),0).xzy;
    let p=transpose(rotation)*offset;
    let d=transpose(rotation)*ray.direction;
    if e.center.w!=2.0 {
        if abs(d.y)<1e-8 {return missed;}
        var q=p-d*(p.y/d.y);
        q.y=0;
        // A detector samples its own branch. The next optic still reads
        // the input beam after the frame, including rays outside the sensor.
        if e.center.w==3 && outside(q.xz,e.bounds) {return missed;}
        return Ray(q,ray.previous,ray.direction,ray.state);
    }
    let hit=mirrorHit(e,p,d,ray,surface);
    if !display || hit.state!=0u || e.overBounds.w<=e.overBounds.z || d.y<=1e-8 {return hit;}
    // raycing's default overEdge is yMax. Test both ends on the vacuum
    // side, even when the ray recedes from an inverted second mirror.
    let exit=p+d*((e.overBounds.w-p.y)/d.y);
    let entry=p+d*((e.overBounds.z-p.y)/d.y);
    if entry.x<e.overBounds.x || entry.x>e.overBounds.y {return missed;}
    let gap=clearance(e,entry);
    // A ray arriving below the leading edge ends on the front of the
    // substrate. A side miss or a ray below the body has no such endpoint.
    if gap<=0 && gap>=-e.thickness {return Ray(entry,ray.previous,ray.direction,LOST);}
    if gap>0 && exit.x>=e.overBounds.x && exit.x<=e.overBounds.y && clearance(e,exit)>0 {
        return Ray(exit,ray.previous,ray.direction,OVER);
    }
    return missed;
}

fn tableValue(base:u32,index:u32) -> f32 {
    return optics[base+index/4u][index%4u];
}

// OE._grating_deflection, reflected port. Use a separate random stream
// per element, keyed by launch index so pilot and range replay agree.
fn gratingExit(incident:vec3f,normal:vec3f,g:vec3f,shift:f32) -> vec3f {
    let d=normalize(incident);
    let dn=dot(d,normal);
    let u=dn*dn-shift*(2.*dot(d,g)+shift);
    // Match raycing's geometric convention even across the order cutoff.
    return normalize(d-normal*(dn-sqrt(abs(u)))+g*shift);
}

fn diffract(e:Element,i:u32,k:u32,energyEV:f32,q:vec3f,incident:vec3f,normal:vec3f) -> vec3f {
    let base=u32(e.outer.x);
    let count=u32(e.outer.y);
    let draw=uniform01(i ^ hash(0x91e10da5u+k));
    let order=tableValue(base,u32(draw*f32(count)));
    let alongX=e.outer.w>0.;
    let coordinate=select(q.y,q.x,alongX);
    var density=0.;
    for(var j=u32(abs(e.outer.w));j>0u;j--) {
        density=density*coordinate+tableValue(base,count+j-1u);
    }
    let g=select(e.y.xyz,e.x.xyz,alongX);
    let shift=order*optics[0].x*1e-7*density/energyEV;
    return gratingExit(incident,normal,g,shift);
}

fn trace(i:u32,alignAt:u32,display:bool) -> Hit {
    var h:Hit;
    let src=sourceIndex();
    // Offset within the 28-bit launch sequence. A solo view uses the same
    // stream as its beam in the combined view, including during replay.
    let sampleIndex=i^((u32(model.nodes[0].outer.y)*0x09e3779bu) & 0x0fffffffu);
    if magnet.beam.z>0 {
        h=synchrotron(sampleIndex);
    } else {
        let sample=launch(sampleIndex);
        h.angles=vec4f(sample.zw,0,energy(sampleIndex));
        h.points[0]=vec4f(sample.x,0,sample.y,1);
    }
    let horiz=select(1.,h.power[0],magnet.beam.z>0.);
    let jsp=vec2f(h.power[2],h.power[1]);
    let launchPoint=h.points[0];
    h.points[0]=vec4f(0);
    h.points[src]=launchPoint;
    h.angles.z=f32(src);
    h.power[0]=0.;
    h.power[1]=0.;
    h.power[2]=0.;
    h.power[src]=1.;
    // Sibling beams inherit the same incident state independently.
    var polarization:array<Polarization,MAX_ELEMENTS>;
    let direction=vec3f(h.angles.x,1,h.angles.y);
    let horizontal=normalize(cross(direction,model.nodes[src].z.xyz));
    polarization[src]=Polarization(horizontal,vec4f(horiz,1.-horiz,jsp));
    var beams:array<Ray,MAX_ELEMENTS>;
    beams[src]=Ray(world(h,src),src,direction,GOOD);
    h.divergence[src]=axialDivergence(direction);
    for(var k=src+1u;k<u32(model.info.x);k++) {
        let e=model.nodes[k];
        if e.center.w==0 {continue;}
        var ray=beams[u32(e.x.w)];
        // A shared detector records a launch once. Always prefer a
        // contributing input over a display-only path from its sibling.
        if ray.state!=GOOD && e.y.w>=0 {
            let other=beams[u32(e.y.w)];
            if ray.state==0u || other.state==GOOD {ray=other;}
        }
        if ray.state==0u {continue;}
        // Alignment sees the incoming distribution, before this element
        // can reject any rays. The partial path is never displayed.
        if k==alignAt {
            h.points[k]=vec4f(ray.origin,h.power[ray.previous]);
            h.angles=vec4f(normalize(ray.direction),0);
            break;
        }
        if e.center.w==4 {
            // Like multiple_refract, retain the first and last footprints
            // regardless of the number of intermediate lenslets.
            let lens=throughLens(e,ray,h.angles.w,polarization[ray.previous]);
            let signLink=select(1.,-1.,ray.state==OVER);
            if lens.front.w>0 {
                if ray.state==OVER {h.over|=1u<<k;}
                h.points[k]=vec4f(lens.front.xyz,signLink*f32(ray.previous+1u));
                h.power[k]=lens.front.w;
                h.divergence[k]=lens.frontDivergence;
            }
            k+=1u;
            if !lens.valid {continue;}
            if ray.state==OVER {h.over|=1u<<k;}
            else if model.nodes[k].curve.z!=0 {h.angles.z=f32(k);}
            h.points[k]=vec4f(lens.back,signLink*f32(k));
            h.power[k]=clamp(lens.state.j.x+lens.state.j.y,0.,1.);
            h.divergence[k]=axialDivergence(lens.direction);
            polarization[k]=lens.state;
            beams[k]=Ray(model.nodes[k].center.xyz+axes(e)*lens.back,k,lens.direction,ray.state);
            continue;
        }
        var surface=vec3f(0,1,0);
        var hit:Ray;
        var origin=ray.origin;
        if e.z.w==2 {
            // For parallel DCM faces, trace the short flight in the first
            // crystal's frame. The output is exactly parallel to its input,
            // displaced by twice the normal gap. This avoids subtracting
            // two large reflected slopes to recover a milliradian angle.
            let first=model.nodes[ray.previous];
            let input=beams[u32(first.x.w)];
            let d=transpose(axes(first))*input.direction;
            let q=h.points[ray.previous].xy-d.xy*(e.outer.w/d.z);
            let xy=vec2f(-q.x,q.y-e.outer.z);
            if outside(xy,e.bounds) {continue;}
            surface=e.z.xyz;
            hit=Ray(vec3f(xy,0),ray.previous,input.direction,GOOD);
            origin=input.origin+2.*e.outer.w*first.z.xyz;
        } else {
            hit=intercept(e,ray,&surface,display);
            if e.center.w==2 {origin=e.center.xyz+axes(e)*hit.origin;}
        }
        if hit.state==0u {continue;}
        let parent=f32(ray.previous+1u);
        if hit.state==LOST {
            h.points[k]=vec4f(hit.origin,-parent);
            continue;
        }
        if e.center.w==1 {
            let clear=outside(hit.origin.xz,e.outer);
            if clear && e.overEdges==0. {beams[k]=ray;continue;}
            let missFront=outsideAperture(e,hit.origin.xz);
            if e.overEdges!=0. {
                // Plate and holder share the entrance plane. Only rays
                // clearing the holder and both faces can bypass the filter.
                let local=transpose(axes(e))*ray.direction;
                let back=hit.origin.xz+local.xz*(e.thickness/local.y);
                let missBack=outsideAperture(e,back);
                if clear && missFront && missBack &&
                   bypassEdge(e,hit.origin.xz) && bypassEdge(e,back) {
                    h.over|=1u<<k;
                    h.points[k]=vec4f(hit.origin,-parent);
                    h.power[k]=h.power[ray.previous];
                    h.divergence[k]=h.divergence[ray.previous];
                    polarization[k]=polarization[ray.previous];
                    beams[k]=Ray(ray.origin,k,ray.direction,ray.state);
                    continue;
                }
                if missBack {
                    h.points[k]=vec4f(hit.origin,-parent);
                    continue;
                }
            }
            if missFront {
                h.points[k]=vec4f(hit.origin,-parent);
                continue;
            }
        } else if (e.center.w==5 || e.center.w==6) && !passesGrid(e,hit.origin.xz) {
            h.points[k]=vec4f(hit.origin,-parent);
            continue;
        }
        if e.z.w==3 {
            hit.direction=diffract(e,i,k,model.start.w+h.angles.w,hit.origin,ray.direction,surface);
        } else if e.z.w==4 || e.z.w==5 {
            // The cut tilts H towards local +Y. The tangential shift is
            // lambda/d * sin(alpha), independent of the material toggle.
            let s=e.outer.x+(e.outer.y-e.outer.x*h.angles.w)/(model.start.w+h.angles.w);
            hit.direction=gratingExit(ray.direction,surface,e.y.xyz,2.*s*e.outer.z);
        }
        // A mirror bypass is retained only in the display pilot. Keep its entire
        // continuation out of plots, color references and wave windows,
        // even if it later reflects or passes through an open slit.
        let bypass=ray.state==OVER || hit.state==OVER;
        if bypass {h.over|=1u<<k;}
        else if e.curve.z!=0 {h.angles.z=f32(k);}
        h.points[k]=vec4f(hit.origin,select(parent,-parent,bypass));
        if hit.state==OVER && e.center.w==2 {
            polarization[k]=polarization[ray.previous];
            h.power[k]=h.power[ray.previous];
            h.divergence[k]=h.divergence[ray.previous];
            beams[k]=Ray(ray.origin,k,ray.direction,OVER);
            continue;
        }
        var state=polarization[ray.previous];
        if e.z.w==7 {
            let d=normalize(ray.direction);
            let signH=select(1.,-1.,dot(d,e.y.xyz)>0.);
            let plane=signH*e.y.xyz;
            let offset=h.angles.w;
            let eV=model.start.w+offset;
            let sineB=e.outer.x+(e.outer.y-e.outer.x*offset)/eV;
            let incident=-dot(d,surface);
            let difference=e.outer.x+dot(d,plane);
            var shift=2.*sineB;
            var correction=incident-sqrt(max(0.,incident*incident-2.*shift*(sineB+dot(d,plane))));
            if e.curve.w>0. {
                let order=laueReflection(e,offset,incident,difference,u32(e.outer.z));
                shift=order.shift;
                correction=order.correction;
                state=applyPair(state,d,plane,order.f);
            }
            hit.direction=normalize(d+shift*plane+correction*surface);
        } else if e.curve.w>0. {
            state=interact(state,ray.direction,hit.direction,surface,e,h.angles.w);
        }
        polarization[k]=state;
        h.power[k]=clamp(state.j.x+state.j.y,0.,1.);
        h.divergence[k]=axialDivergence(hit.direction);
        // Screens and slits sample the beam without moving its optical
        // origin. Keep the segment link for rendering through each plane.
        beams[k]=Ray(origin,k,hit.direction,select(GOOD,OVER,bypass));
    }
    return h;
}

fn coordinates(h:Hit,k:u32) -> vec2f {
    let p=h.points[k];
    if model.nodes[k].center.w==4 {return p.xy;}
    return select(p.xz,p.yx,model.nodes[k].center.w==2);
}

// Encode signed floats in monotonic unsigned order for atomic extrema.
// Both extrema matter for off-axis spots much narrower than their offset.
fn measure(k:u32,q:vec2f) {
    let bits=bitcast<vec2u>(q);
    let key=select(bits^vec2u(0x80000000u),~bits,(bits>>vec2u(31))!=vec2u(0));
    atomicMax(&extent[4*k],key.x);
    atomicMax(&extent[4*k+1],key.y);
    atomicMax(&extent[4*k+2],~key.x);
    atomicMax(&extent[4*k+3],~key.y);
}
// Weighted position and direction sums. Pairwise reduction avoids
// integer clipping for steep rays and loss of small diffraction weights.
@group(0) @binding(16) var<storage,read_write> alignment:array<vec4f>;
var<workgroup> positions:array<vec4f,128>;
var<workgroup> directions:array<vec4f,128>;
@compute @workgroup_size(128)
fn surveyAlignment(@builtin(global_invocation_id) id:vec3u,
                   @builtin(local_invocation_index) j:u32,
                   @builtin(workgroup_id) group:vec3u) {
    let k=u32(model.nodes[0].curve.z);
    if id.x<u32(model.nodes[0].curve.x) {
        let h=trace(id.x,k,false);
        let p=h.points[k];
        positions[j]=vec4f(p.xyz,1)*p.w;
        directions[j]=h.angles*p.w;
    }
    for(var step=64u;step>0u;step>>=1u) {
        workgroupBarrier();
        if j<step {
            positions[j]+=positions[j+step];
            directions[j]+=directions[j+step];
        }
    }
    if j==0u {
        alignment[2u*group.x]=positions[0];
        alignment[2u*group.x+1u]=directions[0];
    }
}

@compute @workgroup_size(128)
fn pilot(@builtin(global_invocation_id) id:vec3u) {
    let h=trace(id.x,0u,true);
    paths[id.x]=h;
    let count=u32(model.info.x);
    var lo=h.divergence[sourceIndex()];
    var hi=lo;
    for(var k=0u;k<count;k++) {
        if h.points[k].w<=0 {continue;}
        measure(k,coordinates(h,k));
        atomicAdd(&extent[4u*(MAX_MAPS+2u)+k],1u);
        lo=min(lo,h.divergence[k]);
        hi=max(hi,h.divergence[k]);
    }
    measure(MAX_MAPS+1u,vec2f(lo,hi));
    measureExit(h);
}

fn measureExit(h:Hit) {
    let count=u32(model.info.x);
    let end=u32(model.info.z);
    let screen=h.points[end];
    if screen.w>0 {
        // Measure the outgoing bundle at the two longitudinal reference planes.
        let a=world(h,u32(h.angles.z));
        let b=world(h,end);
        let slope=(b.xz-a.xz)/(b.y-a.y);
        measure(count,a.xz+slope*(model.start.y-a.y));
        measure(count+1u,b.xz+slope*(model.nodes[end].center.y-b.y));
        // Sum local Z in microns for automatic screen positioning.
        atomicAdd(&extent[4*MAX_MAPS],bitcast<u32>(i32(clamp(screen.z,-130.,130.)*1000.)));
        atomicAdd(&extent[4*MAX_MAPS+1],1u);
    }
}

// Sparse final apertures may need more rays for sizing than we retain
// for drawing. These indices are counted only by the usual refinement.
@compute @workgroup_size(128)
fn surveyExit(@builtin(global_invocation_id) id:vec3u) {
    let h=trace(id.x+arrayLength(&paths),0u,false);
    let end=u32(model.info.z);
    if h.points[end].w>0 {
        let plane=u32(model.info.y);
        if model.nodes[plane].center.w!=2 && model.nodes[plane].center.w!=4 {
            measure(plane,coordinates(h,plane));
        }
        measure(end,coordinates(h,end));
        measureExit(h);
    }
}

fn accumulating(k: u32, i: u32) -> bool {
    // 0 appends new launches, 1 replays a range, k+2 fills a frozen
    // footprint's missing interval without depositing anywhere else.
    if color.replay>=2u {return k+2u==color.replay;}
    return i<color.ends[k/4u][k%4u];
}

// Float accumulation preserves weak off-Bragg tails without an intensity
// threshold. The integer fast path remains exact upstream of the optics.
fn addMoment(i:u32,value:f32) {
    var old=atomicLoad(&bins[i]);
    loop {
        let next=bitcast<u32>(bitcast<f32>(old)+value);
        let r=atomicCompareExchangeWeak(&bins[i],old,next);
        if r.exchanged {break;}
        old=r.old_value;
    }
}
fn addRGB(i:u32,value:f32) {
    var old=atomicLoad(&sums[i]);
    loop {
        let next=bitcast<u32>(bitcast<f32>(old)+value);
        let r=atomicCompareExchangeWeak(&sums[i],old,next);
        if r.exchanged {break;}
        old=r.old_value;
    }
}
fn addCoordinate(i:u32,value:f32) {
    var old=atomicLoad(&counts[i]);
    loop {
        let next=bitcast<u32>(bitcast<f32>(old)+value);
        let r=atomicCompareExchangeWeak(&counts[i],old,next);
        if r.exchanged {break;}
        old=r.old_value;
    }
}
fn moments(group:u32,index:u32,w:f32) {
    let addr=(4u+2u*group)*MAP_BINS+2u*index;
    addMoment(addr,w);
    addMoment(addr+1u,w*w);
}

fn deposit(k: u32, uv: vec2f, paint: ptr<function,Paint>, w:f32) {
    let m = maps[k];
    // Like xrt.plotter, accept X and Y independently. Store the rare
    // one-coordinate hits after the image, using the same RGB accumulators.
    let inside=(uv>=vec2f(0)) & (uv<vec2f(1));
    if any(inside) {
        let ij=vec2u(uv*m.zw);
        var index=k*TILE+ij.y*u32(m.z)+ij.x;
        if !all(inside) {index=k*TILE+65536u+select(512u+ij.y,ij.x,inside.x);}
        let weighted=k>=u32(model.nodes[0].curve.w);
        // Each ray contributes at most once per bin, including caustics.
        if color.replay!=1u {
            atomicAdd(&counts[index],1u);
            if (*paint).eligible>=7u {atomicAdd(&counts[MAP_BINS+index],1u);}
            if (*paint).eligible==AXES {atomicAdd(&counts[2u*MAP_BINS+index],1u);}
            if weighted {
                moments(1u,index,w);
                if (*paint).eligible>=7u {moments(2u,index,w);}
                if (*paint).eligible==AXES {moments(3u,index,w);}
            }
            for(var a=0u;a<5u;a++) {
                let rgb=(*paint).rgb[a];
                let base=3u*(index*5u+a);
                if weighted {
                    addRGB(base,f32(rgb.r)*w);
                    addRGB(base+1u,f32(rgb.g)*w);
                    addRGB(base+2u,f32(rgb.b)*w);
                } else {
                    atomicAdd(&sums[base],rgb.r);
                    atomicAdd(&sums[base+1u],rgb.g);
                    atomicAdd(&sums[base+2u],rgb.b);
                }
            }
            // Mirror and screen coordinates share the counts buffer.
            for(var a=5u;a<(*paint).eligible;a++) {
                if a==XZPRIME {continue;}
                let rgb=(*paint).rgb[a];
                let base=3u*MAP_BINS+3u*(4u*index+a-5u-select(0u,1u,a>XZPRIME));
                for(var j=0u;j<3u;j++) {
                    if weighted {addCoordinate(base+j,f32(rgb[j])*w);}
                    else {atomicAdd(&counts[base+j],rgb[j]);}
                }
            }
            // Every hit has divergence, even if it never reaches the detector.
            let base=12u*MAP_BINS+3u*index;
            for(var j=0u;j<3u;j++) {
                let value=(*paint).rgb[XZPRIME][j];
                if weighted {addMoment(base+j,f32(value)*w);}
                else {atomicAdd(&bins[base+j],value);}
            }
        }
        let rgba=(*paint).selected;
        if rgba.w!=0u {
            let base=4u*index;
            atomicAdd(&bins[base+3u],1u);
            if weighted {
                moments(0u,index,w);
                addMoment(base,f32(rgba.r)*w);
                addMoment(base+1u,f32(rgba.g)*w);
                addMoment(base+2u,f32(rgba.b)*w);
            } else {
                atomicAdd(&bins[base],rgba.r);
                atomicAdd(&bins[base+1u],rgba.g);
                atomicAdd(&bins[base+2u],rgba.b);
            }
        }
    }
}

// Two finite-thickness longitudinal sections, both centred on the chief ray.
// Sample a different position in each eighth of the flight per ray. This
// bounds work at eight samples instead of walking all 512 columns.
fn caustic(h: Hit, i: u32, paint: ptr<function,Paint>) {
    let k=u32(model.info.x);
    let x=accumulating(k,i);
    let z=accumulating(k+1u,i);
    if !x && !z {return;}
    let screen=u32(model.info.z);
    let start=vec3f(maps[MAX_MAPS+k].xy,model.start.y).xzy;
    let delta=vec3f(maps[MAX_MAPS+k+1].xy,model.nodes[screen].center.y).xzy-start;
    let a=world(h,u32(h.angles.z))-start;
    let b=world(h,screen)-start;
    let y0=a.y/delta.y;
    let y1=b.y/delta.y;
    let xz=a.xz-y0*delta.xz;
    let end=b.xz-y1*delta.xz;
    let half=vec2f(maps[k].y,maps[k+1].y);
    for (var j=0u; j<8u; j++) {
        let u = (f32(j)+f32(hash(8u*i+j+0x8ac324edu))*(1.0/4294967296.0))/8.0;
        let t = (1.25*u-y0)/(y1-y0);
        if t<0 { continue; }
        let pos = mix(xz,end,t)/half;
        if x && abs(pos.y)<0.05 { deposit(k,vec2f(u,0.5+0.5*pos.x),paint,h.power[screen]); }
        if z && abs(pos.x)<0.05 { deposit(k+1u,vec2f(u,0.5+0.5*pos.y),paint,h.power[screen]); }
    }
}

// A second energy histogram shows the accepted spectrum in the same
// energy coordinates as the source, independent of the current selection.
fn addFlux(addr:u32,w:f32) {
    var old=atomicLoad(&histogram[addr]);
    loop {
        let next=bitcast<u32>(bitcast<f32>(old)+w);
        let r=atomicCompareExchangeWeak(&histogram[addr],old,next);
        if r.exchanged {break;}
        old=r.old_value;
    }
}

// Independent color histograms per footprint, including each segment's
// own xzprime. Stripe the counters to spread collisions on narrow lines.
fn spectrumHit(k:u32,i:u32,axis:u32,index:u32,w:f32) {
    let base=256u*(AXES+1u)+1u;
    let stripe=(axis*MAX_MAPS+k)*STRIPES+i%STRIPES;
    let addr=base+256u*stripe+index;
    if k>=u32(model.nodes[0].curve.w) {addFlux(addr,w);}
    else {atomicAdd(&histogram[addr],1u);}
}

fn bin(h: Hit, i: u32) -> vec4f {
    // A ray stopped before a reference surface has no color there.
    let reached=h.points[u32(model.info.z)].w>0;
    var paint:Paint;
    paint.eligible=select(select(5u,7u,u32(h.angles.z)!=sourceIndex()),AXES,reached);
    var rgba=vec4f(0);
    if color.axis<paint.eligible {
        let v=colorValue(h,color.axis);
        if v>=color.selection.x && v<=color.selection.y {
            let t=clamp((v-color.limits.x)/(color.limits.y-color.limits.x),0.,1.);
            rgba=vec4f(xrtRGB(t),1);
            if color.filtered!=0u {
                if color.replay<2u {atomicAdd(&histogram[256u*(AXES+1u)],1u);}
                paint.selected=vec4u(round(rgba*vec4f(255,255,255,1)));
                paint.rgb[color.axis].w=min(255u,u32(t*256.));
            }
        }
    }
    if color.replay!=1u {
        for(var a=0u;a<paint.eligible;a++) {
            let limits=color.domains[a].xy;
            let t=clamp((colorValue(h,a)-limits.x)/(limits.y-limits.x),0.,1.);
            let index=min(255u,u32(t*256.));
            if color.replay==0u {atomicAdd(&histogram[256u*a+index],1u);}
            let screen=u32(model.info.z);
            if a==4u && reached && color.domains[a].z>0. && accumulating(screen,i) {
                addFlux(256u*AXES+index,h.power[screen]);
            }
            paint.rgb[a]=vec4u(vec3u(round(255.*xrtRGB(t))),index);
        }
    } else if color.filtered==0u || (rgba.w==0. && color.axis!=XZPRIME) {
        // A switch to a full axis only has to recolor the display rays.
        return rgba;
    }
    // Use the selected detector's outgoing slope for the 1D histogram
    // and both caustic slices. Each surface has its own outgoing beam.
    if reached { caustic(h,i,&paint); }
    for(var k=0u;k<u32(model.info.x);k++) {
        if h.points[k].w<=0 || !accumulating(k,i) { continue; }
        if color.replay!=1u || color.axis==XZPRIME {
            let col=divergenceColor(h.divergence[k]);
            let rgb=vec3u(round(255.*col.rgb));
            let limits=color.domains[XZPRIME].xy;
            let t=(h.divergence[k]-limits.x)/(limits.y-limits.x);
            paint.rgb[XZPRIME]=vec4u(rgb,min(255u,u32(t*256.)));
            if color.axis==XZPRIME && color.filtered!=0u {
                paint.selected=vec4u(rgb,u32(col.a));
            }
        }
        if color.replay!=1u {
            for(var a=0u;a<paint.eligible;a++) {
                if a!=XZPRIME {spectrumHit(k,i,a,paint.rgb[a].w,h.power[k]);}
            }
            spectrumHit(k,i,XZPRIME,paint.rgb[XZPRIME].w,h.power[k]);
        }
        if paint.selected.w!=0u {spectrumHit(k,i,AXES,paint.rgb[color.axis].w,h.power[k]);}
        deposit(k,0.5+0.5*(coordinates(h,k)-maps[MAX_MAPS+k].xy)/maps[k].xy,&paint,h.power[k]);
    }
    return rgba;
}

@compute @workgroup_size(128)
fn binPilot(@builtin(global_invocation_id) id: vec3u) {
    let rgba=bin(paths[id.x],id.x);
    if color.axis==XZPRIME {
        for(var k=0u;k<u32(model.info.x);k++) {
            rayColors[id.x+k*arrayLength(&paths)]=divergenceColor(paths[id.x].divergence[k]);
        }
    } else {
        rayColors[id.x]=rgba;
    }
}

@compute @workgroup_size(128)
fn refine(@builtin(global_invocation_id) id: vec3u) {
    let i=color.first+id.x;
    bin(trace(i,0u,false),i);
}
