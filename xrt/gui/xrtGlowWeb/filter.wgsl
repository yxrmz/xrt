// Disjoint 64k-bin blocks. Actual dimensions come from the pilot.
// A normalized separable Gaussian never modifies the integer histograms.
@group(0) @binding(0) var<uniform> maps: array<vec4f,2*MAX_MAPS>;
@group(0) @binding(1) var<storage,read_write> kernels: array<f32>;
@group(0) @binding(2) var<storage,read> counts: array<u32>;
@group(0) @binding(3) var<storage,read_write> tmp: array<vec4f>;
@group(0) @binding(4) var outputMap: texture_storage_2d<rgba32float, write>;
@group(0) @binding(5) var<storage,read_write> stats: array<atomic<u32>>;
@group(0) @binding(6) var<storage,read> bins: array<u32>;
@group(0) @binding(7) var<uniform> style: vec4u; // intensity, all rays, axis, filtered
@group(0) @binding(8) var<storage,read> sums: array<u32>;

// Compact list of maps being refreshed and requested sigma (-1 for adaptive).
@group(0) @binding(9) var<uniform> jobs: array<vec4f,MAX_MAPS>;

// Per tile, keep unfiltered and visible sums of w and w² apart.
struct Tile {
    power: vec4f,
    spatial: vec4f,
}
@group(0) @binding(10) var<storage,read_write> partials:array<Tile>;
const MAP_BINS=MAX_MAPS*TILE;
const SUMMARY=267u;

fn population() -> u32 {
    if style.w!=0u {return 0u;}
    if style.y!=0u || style.z==XZPRIME {return 1u;}
    return select(select(1u,2u,style.z>=5u),3u,style.z>XZPRIME);
}
fn hits(index:u32,group:u32) -> u32 {
    if group==0u {return bins[4u*index+3u];}
    return counts[(group-1u)*MAP_BINS+index];
}
fn moments(index:u32,group:u32) -> vec2f {
    let base=(4u+group*2u)*MAP_BINS+2u*index;
    return bitcast<vec2f>(vec2u(bins[base],bins[base+1u]));
}
fn sampleBin(index:u32, weighted:bool) -> vec4f {
    let group=population();
    var rgb=vec3u(0);
    if style.x==0u {
        if group==0u {
            let b=4u*index;
            rgb=vec3u(bins[b],bins[b+1u],bins[b+2u]);
        } else if style.z==XZPRIME {
            let b=12u*MAP_BINS+3u*index;
            rgb=vec3u(bins[b],bins[b+1u],bins[b+2u]);
        } else if style.z>=5u {
            let b=3u*MAP_BINS+3u*(4u*index+style.z-5u-select(0u,1u,style.z>XZPRIME));
            rgb=vec3u(counts[b],counts[b+1u],counts[b+2u]);
        } else {
            let b=3u*(index*5u+style.z);
            rgb=vec3u(sums[b],sums[b+1u],sums[b+2u]);
        }
    }
    if weighted {return vec4f(bitcast<vec3f>(rgb),moments(index,group).x);}
    return vec4f(vec3f(rgb),f32(hits(index,group)));
}

var<workgroup> block: array<vec3u,256>;
var<workgroup> power: array<vec4f,256>;
var<workgroup> spatial: array<vec4f,256>;
@compute @workgroup_size(256)
fn tally(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) i: u32) {
    let job=jobs[group.y];
    let k=u32(job.x);
    let width=u32(maps[k].z);
    let columns=width/16u;
    let x=group.x%columns*16u+i%16u;
    let y=group.x/columns*16u+i/16u;
    let index=k*TILE+y*width+x;
    let raw=counts[index];
    let visible=hits(index,population());
    // Include spill bins in the RGB overflow guard, never in map statistics.
    if group.x<4u {
        let spill=counts[k*TILE+65536u+group.x*256u+i];
        if spill!=0u {atomicMax(&stats[3u*MAX_MAPS+SUMMARY*k+1u],spill);}
    }
    var pair=vec4f(f32(raw),f32(raw),f32(visible),f32(visible));
    if job.z!=0. {pair=vec4f(moments(index,1u),moments(index,population()));}
    power[i]=pair;
    // Accumulate visible intensity at bin centers before Gaussian blur.
    // Keep these coordinates near zero even for distant beamlines.
    let uv=2.*(vec2f(f32(x),f32(y))+.5)/maps[k].zw-1.;
    spatial[i]=pair.z*vec4f(uv,uv*uv);
    block[i]=vec3u(visible,raw,select(0u,1u,pair.x>0.));
    for(var stride=128u;stride>0u;stride/=2u) {
        workgroupBarrier();
        if i<stride {
            block[i]+=block[i+stride];
            power[i]+=power[i+stride];
            spatial[i]+=spatial[i+stride];
        }
    }
    if i==0u {
        atomicAdd(&stats[k+MAX_MAPS],block[0].x);
        let base=3u*MAX_MAPS+SUMMARY*k;
        atomicAdd(&stats[base],block[0].z);
        atomicMax(&stats[base+1u],block[0].y);
        atomicAdd(&stats[base+2u],block[0].y);
        atomicStore(&stats[base+7u+group.x],bitcast<u32>(power[0].x));
        partials[k*256u+group.x]=Tile(power[0],spatial[0]);
    }
}
fn effective(p:vec2f) -> f32 {
    if p.y==0. {return 0.;}
    return p.x*p.x/p.y;
}

@compute @workgroup_size(1)
fn gaussian(@builtin(global_invocation_id) id: vec3u) {
    let job=jobs[id.x];
    let k=u32(job.x);
    let summary=3u*MAX_MAPS+SUMMARY*k;
    var flux=vec4f(0);
    var sumsXY=vec4f(0);
    for(var i=0u;i<256u;i++) {
        let tile=partials[k*256u+i];
        flux+=tile.power;
        sumsXY+=tile.spatial;
    }
    for(var j=0u;j<4u;j++) {
        atomicStore(&stats[summary+263u+j],bitcast<u32>(sumsXY[j]));
    }
    let visible=effective(flux.zw);
    atomicStore(&stats[summary+3u],bitcast<u32>(flux.x));
    atomicStore(&stats[summary+4u],bitcast<u32>(effective(flux.xy)));
    atomicStore(&stats[summary+5u],bitcast<u32>(flux.z));
    atomicStore(&stats[summary+6u],bitcast<u32>(visible));
    var sigma=job.y;
    if sigma<0. {
        sigma=min(4.,.45+1.6*pow(65536./max(1.,visible),.4));
    }
    atomicStore(&stats[2u*MAX_MAPS+k],bitcast<u32>(sigma));
    let base=k*16u;
    let radius=u32(ceil(3.*sigma));
    kernels[base+15u]=f32(radius);
    kernels[base]=1.;
    var total=1.;
    for(var j=1u;j<=radius;j++) {
        let v=exp(-.5*f32(j*j)/(sigma*sigma));
        kernels[base+j]=v;
        total+=2.*v;
    }
    for(var j=0u;j<=radius;j++) { kernels[base+j]/=total; }
}

@compute @workgroup_size(128)
fn horizontal(@builtin(global_invocation_id) id: vec3u) {
    let k = u32(jobs[id.y].x);
    let width = i32(maps[k].z);
    let x = i32(id.x)%width;
    let index = i32(k*65536u+id.x);
    let radius = i32(kernels[16u*k+15u]);
    var sum = vec4f(0);
    for (var j=max(-radius,-x); j<=min(radius,width-x-1); j++) {
        sum += sampleBin(k*TILE+u32(i32(id.x)+j),jobs[id.y].z!=0.)*kernels[16u*k+u32(abs(j))];
    }
    tmp[index] = sum/vec4f(255,255,255,1);
}

var<workgroup> peak: array<f32,128>;
@compute @workgroup_size(128)
fn vertical(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) i: u32) {
    let k = u32(jobs[id.y].x);
    let width = i32(maps[k].z);
    let height = i32(maps[k].w);
    let y = i32(id.x)/width;
    let index = i32(k*65536u+id.x);
    let radius = i32(kernels[16u*k+15u]);
    var sum = vec4f(0);
    for (var j=max(-radius,-y); j<=min(radius,height-y-1); j++) {
        sum += tmp[index+j*width]*kernels[16u*k+u32(abs(j))];
    }
    // Every map has 65,536 bins, independent of its logical aspect.
    // Pack them in contiguous 512 x 128 blocks in one texture.
    // The inspector has a private single-tile atlas for local coloring.
    let dest=select(index,i32(id.x),jobs[id.y].w!=0.);
    textureStore(outputMap,vec2i(dest%512,dest/512),sum);
    peak[i]=sum.w;
    for(var stride=64u;stride>0u;stride/=2u) {
        workgroupBarrier();
        if i<stride {peak[i]=max(peak[i],peak[i+stride]);}
    }
    if i==0u {atomicMax(&stats[k],bitcast<u32>(peak[0]));}
}

// Only reduce the inspected footprint. One workgroup sums each column
// or row plus its off-image hits, before applying any display smoothing.
@group(0) @binding(11) var<storage,read_write> profiles:array<vec4f>;
var<workgroup> strip:array<vec4f,128>;
@compute @workgroup_size(128)
fn projectBins(@builtin(workgroup_id) group:vec3u,@builtin(local_invocation_index) i:u32) {
    let k=u32(jobs[0].x);
    let weighted=jobs[0].z!=0.;
    let size=vec2u(maps[k].zw);
    let vertical=group.x>=size.x;
    let bin=select(group.x,group.x-size.x,vertical);
    let offset=select(bin,bin*size.x,vertical);
    let stride=select(size.x,1u,vertical);
    let outBin=select(bin,512u+bin,vertical);
    var sum=vec4f(0);
    for(var j=i;j<select(size.y,size.x,vertical);j+=128u) {
        sum+=sampleBin(k*TILE+offset+j*stride,weighted);
    }
    strip[i]=sum;
    for(var d=64u;d>0u;d/=2u) {
        workgroupBarrier();
        if i<d {strip[i]+=strip[i+d];}
    }
    if i==0u {
        profiles[outBin]=(strip[0]+sampleBin(k*TILE+65536u+outBin,weighted))/vec4f(255,255,255,1);
    }
}
