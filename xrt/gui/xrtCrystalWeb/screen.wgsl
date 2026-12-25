// Appended to field.wgsl. The four transforms are unnormalised. Padding
// avoids periodic copies of the entrance field and resolves its spectrum.
struct Screen {
    nx:u32, ny:u32, width:u32, height:u32,
    inputPhase:vec2f, gain:f32, unused:f32,
    kernel:vec4f,
}
@group(0) @binding(6) var<uniform> sc:Screen;
@group(0) @binding(7) var<storage,read> face:array<vec2f>;
@group(0) @binding(8) var<storage,read_write> work:array<vec2f>;
@group(0) @binding(9) var<storage,read_write> detector:array<f32>;

fn reverseIndex(i:u32,n:u32)->u32 {
    return reverseBits(i)>>(32u-firstTrailingBit(n));
}
fn bin(i:u32,n:u32)->f32 {
    return f32(i)-select(0.,f32(n),i>=n/2u);
}

@compute @workgroup_size(256)
fn exitRows(@builtin(workgroup_id) group:vec3u,@builtin(local_invocation_index) tid:u32) {
    let y=group.x;
    let offset=(sc.width-sc.nx)/2u;
    for(var x=tid;x<sc.width;x+=256u) {
        var f=vec2f(0);
        if(x>=offset && x<offset+sc.nx) {
            let r=vec2f(f32(x)-.5*f32(sc.width),f32(y)-.5*f32(sc.ny));
            f=mul(face[y*sc.nx+x-offset],cis(-.5*dot(sc.inputPhase,r*r)));
        }
        row[reverseIndex(x,sc.width)]=f;
    }
    rowFFT(sc.width,tid,-1.);
    for(var x=tid;x<sc.width;x+=256u) {
        work[y*sc.width+x]=row[x];
    }
}

@compute @workgroup_size(256)
fn freeSpace(@builtin(workgroup_id) group:vec3u,@builtin(local_invocation_index) tid:u32) {
    let x=group.x;
    let offset=(sc.height-sc.ny)/2u;
    for(var y=tid;y<sc.height;y+=256u) {
        var f=vec2f(0);
        if(y>=offset && y<offset+sc.ny) { f=work[(y-offset)*sc.width+x]; }
        row[reverseIndex(y,sc.height)]=f;
    }
    storageBarrier();
    rowFFT(sc.height,tid,-1.);
    let u=bin(x,sc.width);
    for(var y=tid;y<sc.height;y+=256u) {
        let v=bin(y,sc.height);
        let phase=dot(sc.kernel.xyz,vec3f(u*u,u*v,v*v));
        row[y]=mul(row[y],cis(phase));
    }
    workgroupBarrier();
    for(var y=tid;y<sc.height;y+=256u) {
        let k=reverseIndex(y,sc.height);
        if(k>y) {
            let a=row[y];row[y]=row[k];row[k]=a;
        }
    }
    rowFFT(sc.height,tid,1.);
    for(var y=tid;y<sc.height;y+=256u) { work[y*sc.width+x]=row[y]; }
}

@compute @workgroup_size(256)
fn screenRows(@builtin(workgroup_id) group:vec3u,@builtin(local_invocation_index) tid:u32) {
    let start=group.x*sc.width;
    for(var x=tid;x<sc.width;x+=256u) {
        row[reverseIndex(x,sc.width)]=work[start+x];
    }
    rowFFT(sc.width,tid,1.);
    for(var x=tid;x<sc.width;x+=256u) {
        let a=row[x]*sc.gain;
        detector[start+x]=dot(a,a);
    }
}
