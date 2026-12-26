// Appended to field.wgsl to share the TT interval, complex arithmetic,
// material constants and 2048th roots. The volume stores physical complex
// envelopes in the tangent frame, with the carrier removed.
override NX: u32 = 512u;
override NY: u32 = 128u;
override NZ: u32 = 128u;
const TILE = 8u;
struct Beam3 {
    ex:f32, ey:f32, skew:f32, chirp:f32,
    xx:f32, yy:f32, xz:f32, yz:f32,
    zz:f32, crossGradient:f32, sigma:f32, sigmaT:f32,
    dr:f32, a0:f32, ah:f32, spectralR:f32,
    inputPhase:vec4f,
}
@group(0) @binding(6) var<uniform> b3:Beam3;
@group(0) @binding(7) var<storage,read_write> volume:array<vec2f>;
@group(0) @binding(8) var<uniform> stage:vec4u;
struct LayerPhase { base:vec2f, slope:vec2f, across:f32, detuning:f32, pad:vec2f }
@group(0) @binding(9) var<storage,read> phases:array<LayerPhase>;

fn coord(j:u32, count:u32, delta:f32) -> f32 {
    return (f32(j)-0.5*f32(count))*delta;
}
fn freq(j:u32, count:u32, delta:f32) -> f32 {
    return 6.28318530718*f32(i32(j)-select(0,i32(count),j>=count/2u))/(delta*f32(count));
}
fn phasePair(j:u32, r:f32, layer:u32) -> vec2f {
    let coeff = phases[layer];
    let s = coord(j,NX,p.dx);
    let x = b3.ex*s-b3.ey*r;
    let y = b3.ey*s+b3.ex*r;
    let phi = 0.5*(b3.xx*x*x+b3.yy*y*y);
    return coeff.base+s*(coeff.slope+0.5*b3.chirp*s)+vec2f(0,coeff.across*r-phi);
}
fn rotatePair(a:vec4f, phase:vec2f) -> vec4f {
    return vec4f(mul(a.xy,cis(phase.x)),mul(a.zw,cis(phase.y)));
}

// Each workgroup transforms both beams. Reorder at load, or in place
// when returning directly from reciprocal space. Only this scratch array
// is reachable from the 3D entry points.
var<workgroup> pair:array<vec4f,1024>;
fn reversed(j:u32,n:u32)->u32 {return reverseBits(j)>>(32u-firstTrailingBit(n));}
fn fft(n:u32,tid:u32,stride:u32,sign:f32) {
    workgroupBarrier();
    for(var half=1u;half<n;half*=2u) {
        for(var j=tid;j<n/2u;j+=stride) {
            let t=j&(half-1u);
            let i=2u*j-t;
            let w=roots[t*(N/(2u*half))]*vec2f(1,sign);
            let u=pair[i];
            let v=pair[i+half];
            let product=vec4f(mul(v.xy,w),mul(v.zw,w));
            pair[i]=u+product;
            pair[i+half]=u-product;
        }
        workgroupBarrier();
    }
}
fn reorder(n:u32,tid:u32,stride:u32) {
    workgroupBarrier();
    for(var j=tid;j<n;j+=stride) {
        let k=reversed(j,n);
        if(k>j) {
            let a=pair[j];
            pair[j]=pair[k];
            pair[k]=a;
        }
    }
}

// Laue. Strang splitting between physical transverse Fresnel propagation
// and the chirped, two-beam SGE evolution along the surface trace.
@compute @workgroup_size(128)
fn launchBeam(@builtin(global_invocation_id) id:vec3u) {
    let s=coord(id.x,NX,p.dx);
    let r=coord(id.y,NY,b3.dr);
    let i=id.y*NX+id.x;
    let norm=vec2f(s,r)/vec2f(b3.sigma,b3.sigmaT);
    let phase=dot(b3.inputPhase.xyz,vec3f(s*s,s*r,r*r));
    let a=exp(-0.25*dot(norm,norm))*cis(phase);
    modes[i]=a;
    factors[i]=vec2f(0);
    volume[i]=select(vec2f(0),a,p.forward>0);
}

@compute @workgroup_size(64)
fn transverse(@builtin(workgroup_id) group:vec3u,@builtin(local_invocation_index) tid:u32) {
    for(var j=tid;j<NY;j+=64u) {
        let i=j*NX+group.x;
        pair[reversed(j,NY)]=vec4f(modes[i],factors[i]);
    }
    fft(NY,tid,64u,-1.);
    for(var j=tid;j<NY;j+=64u) {
        let q=freq(j,NY,b3.dr);
        pair[j]=rotatePair(pair[j],-0.5*p.dz*q*q*vec2f(b3.a0,b3.ah));
    }
    reorder(NY,tid,64u);
    fft(NY,tid,64u,1.);
    for(var j=tid;j<NY;j+=64u) {
        let i=j*NX+group.x;
        let a=pair[j]/f32(NY);
        modes[i]=a.xy;
        factors[i]=a.zw;
        if(stage.y==1u) {
            volume[(stage.x+1u)*NX*NY+i]=select(a.zw,a.xy,p.forward>0);
        }
    }
}

@compute @workgroup_size(256)
fn laueLayer(@builtin(workgroup_id) group:vec3u,@builtin(local_invocation_index) tid:u32) {
    let r=coord(group.x,NY,b3.dr);
    for(var j=tid;j<NX;j+=256u) {
        let i=group.x*NX+j;
        pair[reversed(j,NX)]=rotatePair(vec4f(modes[i],factors[i]),-phasePair(j,r,stage.x));
    }
    fft(NX,tid,256u,-1.);
    let step=p.dz/p.steps;
    for(var j=tid;j<NX;j+=256u) {
        let q=freq(j,NX,p.dx);
        let d=vec2f(phases[stage.x].detuning+(p.vh-p.v0)*q-b3.crossGradient*r,p.d0.y);
        let trace=p.g0-vec2f((p.v0-p.drift)*q,0);
        var u=pair[j].xy;
        var v=pair[j].zw;
        for(var k=0u;k<u32(p.steps);k++) {
            let mid=d-vec2f(p.gradient*(f32(k)+0.5-0.5*p.steps)*step,0);
            let a=interval(mid,-step);
            let logPhase=step*(trace-mid*0.5);
            let phase=exp(-logPhase.y)*cis(logPhase.x);
            let next=mul(a.a,u)+mul(a.b,v);
            v=mul(phase,mul(a.c,u)+mul(a.d,v));
            u=mul(phase,next);
        }
        pair[j]=vec4f(u,v);
    }
    reorder(NX,tid,256u);
    fft(NX,tid,256u,1.);
    for(var j=tid;j<NX;j+=256u) {
        let i=group.x*NX+j;
        let a=rotatePair(pair[j]/f32(NX),phasePair(j,r,stage.x+1u));
        modes[i]=a.xy;
        factors[i]=a.zw;
    }
}

// Bragg. If Phi is independent of r, use both Fourier axes.
// Otherwise solve first-order 3D TT at fixed comoving r, without
// the transverse Laplacian. Start at Dh(T)=0, never amplify a growing mode.
@compute @workgroup_size(64)
fn braggTile(@builtin(global_invocation_id) id:vec3u) {
    let j=id.x;
    let i=id.y*NX+j;
    let rowIndex=stage.x+id.y;
    let r=coord(rowIndex,NY,b3.dr);
    let q=freq(j,NX,p.dx);
    let qr=freq(rowIndex,NY,b3.dr);
    let spectralR=b3.spectralR>0;
    let dispersion=select(0.,qr*qr,spectralR);
    let d=(p.vh-p.v0)*q-b3.crossGradient*r+(b3.ah-b3.a0)*dispersion;
    let trace=p.g0-vec2f(p.v0*q+b3.a0*dispersion,0);
    let step=p.dz/p.steps;
    var v=vec2f(0);
    modes[NZ*TILE*NX+i]=v;
    for(var layer=NZ;layer>0u;layer--) {
        var gain=one;
        for(var k=u32(p.steps);k>0u;k--) {
            let mid=vec2f(phases[layer-1u].detuning+d-p.gradient*(f32(k)-0.5-0.5*p.steps)*step,p.d0.y);
            let a=interval(mid,step);
            let logPhase=step*(trace-mid*0.5);
            let den=inv(a.a+mul(a.b,v));
            gain=mul(gain,mul(exp(-logPhase.y)*cis(logPhase.x),den));
            v=mul(a.c+mul(a.d,v),den);
        }
        let slot=(layer-1u)*TILE*NX+i;
        modes[slot]=v;
        factors[slot]=gain;
    }
    // Analytic Fourier transform of exp(-s²/4σ² - i F(s,0)).
    let signS=select(1.,-1.,(j&1u)==1u);
    let signR=select(1.,-1.,(rowIndex&1u)==1u);
    let weight=select(exp(-0.25*r*r/(b3.sigmaT*b3.sigmaT)),
        signR*3.54490770181*b3.sigmaT/b3.dr*exp(-b3.sigmaT*b3.sigmaT*qr*qr),spectralR);
    let norm=3.54490770181*sqrt(length(vec2f(p.real,p.imag)))/p.dx;
    var u=weight*signS*norm*exp(-p.real*q*q)*cis(p.imag*q*q+p.center*q-0.5*atan2(p.imag,p.real));
    for(var z=0u;z<=NZ;z++) {
        let slot=z*TILE*NX+i;
        modes[slot]=select(mul(u,modes[slot]),u,p.forward>0);
        if(z<NZ) { u=mul(u,factors[slot]); }
    }
}
@compute @workgroup_size(256)
fn braggRows(@builtin(workgroup_id) group:vec3u,@builtin(local_invocation_index) tid:u32) {
    let rowIndex=stage.x+group.x;
    let r=coord(rowIndex,NY,b3.dr);
    for(var j=tid;j<NX;j+=256u) {
        pair[reversed(j,NX)]=vec4f(modes[(group.y*TILE+group.x)*NX+j],0,0);
    }
    fft(NX,tid,256u,1.);
    for(var j=tid;j<NX;j+=256u) {
        let phase=phasePair(j,r,group.y);
        volume[(group.y*NY+rowIndex)*NX+j]=mul(pair[j].xy/f32(NX),cis(select(phase.y,phase.x,p.forward>0)));
    }
}
@compute @workgroup_size(64)
fn braggColumns(@builtin(workgroup_id) group:vec3u,@builtin(local_invocation_index) tid:u32) {
    let i=group.y*NX*NY+group.x;
    pair[reversed(tid,NY)]=vec4f(volume[i+tid*NX],0,0);
    storageBarrier();
    fft(NY,tid,64u,1.);
    volume[i+tid*NX]=pair[tid].xy/f32(NY);
}

@compute @workgroup_size(128)
fn findPeak(@builtin(global_invocation_id) id:vec3u) {
    var high=0.;
    for(var z=0u;z<=NZ;z++) {
        let a=volume[(z*NY+id.y)*NX+id.x];
        high=max(high,dot(a,a));
    }
    atomicMax(&peak,bitcast<u32>(high));
}
// Pack two complex sections for all three display quantities.
@compute @workgroup_size(128)
fn slices(@builtin(global_invocation_id) id:vec3u) {
    let rowIndex=stage.y;
    let depth=stage.x;
    let a=volume[(id.y*NY+rowIndex)*NX+id.x];
    image[id.y*NX+id.x]=a;
    if(id.y<NY) {
        let f=volume[(depth*NY+id.y)*NX+id.x];
        image[(NZ+1u+id.y)*NX+id.x]=f;
    }
}
