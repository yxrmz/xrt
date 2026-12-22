// Disjoint 64k-bin blocks. Actual dimensions come from the pilot.
// A normalized separable Gaussian never modifies the integer histograms.
@group(0) @binding(0) var<uniform> maps: array<vec4f,6>;
@group(0) @binding(1) var<uniform> kernels: array<vec4f,24>; // 16 coefficients per map
@group(0) @binding(2) var<storage,read> counts: array<u32>;
@group(0) @binding(3) var<storage,read_write> tmp: array<vec4f>;
@group(0) @binding(4) var outputMap: texture_storage_2d<rgba32float, write>;
@group(0) @binding(5) var<storage,read_write> stats: array<atomic<u32>>;
@group(0) @binding(6) var<storage,read> bins: array<vec4u>;
@group(0) @binding(7) var<uniform> style: vec2u; // intensity, all rays

fn sampleBin(i: i32) -> vec4u {
    if style.y!=0u { return vec4u(0,0,0,counts[i]); }
    return bins[i];
}

// Strips of 128 adjacent texels limit contention at the global peak and total.
var<workgroup> block: array<vec2u,128>;
fn reduce(i: u32, k: u32, count: u32, peak: f32) {
    block[i] = vec2u(count,bitcast<u32>(peak));
    for (var stride=64u;stride>0u;stride/=2u) {
        workgroupBarrier();
        if i<stride {
            let other = block[i+stride];
            block[i] = vec2u(block[i].x+other.x,max(block[i].y,other.y));
        }
    }
    if i==0u {
        atomicAdd(&stats[k+6u],block[0].x);
        atomicMax(&stats[k],block[0].y);
    }
}
fn weight(k: u32, j: i32) -> f32 {
    let index = u32(abs(j));
    return kernels[k*4u+index/4u][index%4u];
}

@compute @workgroup_size(128)
fn horizontal(@builtin(global_invocation_id) id: vec3u) {
    let k = id.y;
    let width = i32(maps[k].z);
    let x = i32(id.x)%width;
    let index = i32(k*65536u+id.x);
    let radius = i32(kernels[4u*k+3u].w);
    var sum = vec4f(0);
    for (var j=max(-radius,-x); j<=min(radius,width-x-1); j++) {
        sum += vec4f(sampleBin(index+j))*weight(k,j);
    }
    tmp[index] = sum/vec4f(255,255,255,1);
}

@compute @workgroup_size(128)
fn vertical(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) i: u32) {
    let k = id.y;
    let width = i32(maps[k].z);
    let height = i32(maps[k].w);
    let x = i32(id.x)%width;
    let y = i32(id.x)/width;
    let index = i32(k*65536u+id.x);
    let radius = i32(kernels[4u*k+3u].w);
    var sum = vec4f(0);
    for (var j=max(-radius,-y); j<=min(radius,height-y-1); j++) {
        sum += tmp[index+j*width]*weight(k,j);
    }
    textureStore(outputMap,vec2i(x,y+512*i32(k)),sum);
    reduce(i,k,sampleBin(index).w,sum.w);
}
