// Synchrotron source for trace.wgsl. Mirrors BendingMagnet.build_I_map
// and shine in raycing/sources/synchr.py. The current and number of poles
// multiply the whole density by a constant and cancel for equal-weight rays.
struct Magnet {
    beam:vec4f,  // minimum eV, bandwidth, gamma, on-axis critical energy in eV
    cone:vec4f,  // theta and psi half-acceptances (rad), K, number of periods
    orbit:vec4f, // period, X amplitude or bend radius (mm), sigma_r^2 * E, per-eV
}
@group(0) @binding(10) var<uniform> magnet:Magnet;
@group(0) @binding(11) var<storage,read> bessel:array<vec2f>;
@group(0) @binding(12) var<storage,read_write> cdf:array<f32>;

fn besselK(eta:f32) -> vec2f {
    let t=clamp((log2(eta)+16.)*(4095./22.),0.,4095.);
    let i=min(4094u,u32(t));
    return exp2(mix(bessel[i],bessel[i+1u],t-f32(i)));
}

fn density(energyEV:f32,theta:f32,psi:f32) -> vec2f {
    let gamma=magnet.beam.z;
    var critical=magnet.beam.w;
    if magnet.cone.z>0 {
        let a=theta*gamma/magnet.cone.z;
        if abs(a)>=1 {return vec2f(0);}
        critical*=sqrt(1.-a*a);
    }
    let g=gamma*psi;
    let u=1.+g*g;
    let ratio=energyEV/critical;
    let eta=.5*ratio*u*sqrt(u);
    if eta>=64. {return vec2f(0);}
    let k=besselK(eta);
    let amplitudes=ratio*u*vec2f(k.y,g*k.x/sqrt(u));
    return amplitudes*amplitudes/select(1.,energyEV,magnet.orbit.w!=0.);
}

// Midpoint quadrature in (E, |theta|, |psi|). The distribution is even
// in both angles. Rebuild only after an edit to the radiation parameters.
const rows=1024u; // 32 energies by 32 horizontal angles
const columns=256u;
const marginal=rows*columns;
@compute @workgroup_size(64)
fn integrate(@builtin(global_invocation_id) id:vec3u) {
    let e=magnet.beam.x+magnet.beam.y*(f32(id.x/32u)+.5)/32.;
    let theta=magnet.cone.x*(f32(id.x%32u)+.5)/32.;
    var sum=0.;
    for(var j=0u;j<columns;j++) {
        let psi=magnet.cone.y*(f32(j)+.5)/f32(columns);
        let channels=density(e,theta,psi);
        let intensity=channels.x+channels.y;
        // Wiggler poles leave an incoherent mixture. Use the same cell
        // that generated the angle, before electron divergence is added.
        cdf[marginal+rows+id.x*columns+j]=channels.x/max(intensity,1e-35);
        sum+=intensity;
        cdf[id.x*columns+j]=sum;
    }
}
@compute @workgroup_size(1)
fn integrateRows() {
    var sum=0.;
    for(var i=0u;i<rows;i++) {
        sum+=cdf[(i+1u)*columns-1u];
        cdf[marginal+i]=sum;
    }
}

fn drawCell(offset:u32,n:u32,seed:u32) -> u32 {
    let value=uniform01(seed)*cdf[offset+n-1u];
    var lo=0u;
    var hi=n-1u;
    while lo<hi {
        let mid=(lo+hi)/2u;
        if value<cdf[offset+mid] {hi=mid;} else {lo=mid+1u;}
    }
    return lo;
}

// In undulator mode cone.zw are the signed angular grid dimensions.
// orbit.xz hold the number of energies and sigma_r0² * E.
fn undulator(seed:u32) -> Hit {
    let nx=u32(magnet.cone.z);
    let nz=u32(magnet.cone.w);
    let ne=u32(magnet.orbit.x);
    let nrows=ne*nz;
    let cells=nrows*nx;
    let pol=cells+nrows;
    let row=drawCell(cells,nrows,seed);
    let col=drawCell(row*nx,nx,seed+1u);
    let e=row/nz;
    let deltaE=magnet.beam.y*(f32(e)+uniform01(seed+2u))/f32(ne);
    let bin=vec2f(f32(col)+uniform01(seed+4u),f32(row%nz)+uniform01(seed+5u));
    let thetaPsi=magnet.cone.xy*(2.*bin/magnet.cone.zw-1.);
    let sigma2=magnet.orbit.z*cdf[pol+3u*cells+e]/(magnet.beam.x+deltaE);
    let xz=gaussian(seed+6u)*sqrt(model.widths.xy*model.widths.xy+sigma2);
    let slopes=tan(thetaPsi+gaussian(seed+8u)*model.widths.zw);
    let d=axes(model.nodes[sourceIndex()])*vec3f(slopes.x,1,slopes.y);
    let cell=pol+row*nx+col;
    var hit:Hit;
    hit.power[0]=cdf[cell];
    hit.power[1]=cdf[cell+2u*cells];
    hit.power[2]=cdf[cell+cells];
    hit.angles=vec4f(d.xz/d.y,0,deltaE);
    hit.points[0]=vec4f(xz.x,0,xz.y,1);
    return hit;
}

fn synchrotron(i:u32) -> Hit {
    // Each ray has its own seed range. A replay is independent of batch size.
    let seed=0x60000000u+16u*i;
    if magnet.beam.w==0. {return undulator(seed);}
    let row=drawCell(marginal,rows,seed);
    let col=drawCell(row*columns,columns,seed+1u);
    let deltaE=magnet.beam.y*(f32(row/32u)+uniform01(seed+2u))/32.;
    let signs=select(vec2f(-1),vec2f(1),(vec2u(hash(seed+3u))&vec2u(1,2))!=vec2u(0));
    let theta=signs.x*magnet.cone.x*(f32(row%32u)+uniform01(seed+4u))/32.;
    let psi=signs.y*magnet.cone.y*(f32(col)+uniform01(seed+5u))/f32(columns);
    let position=gaussian(seed+6u);
    var jitter=gaussian(seed+8u)*model.widths.zw;
    let gamma=magnet.beam.z;
    var point:vec3f;
    if magnet.cone.z>0 {
        let period=magnet.orbit.x;
        let periods=magnet.cone.w;
        let pole=floor(uniform01(seed+10u)*2.*periods)-periods;
        let phase=acos(clamp(theta*gamma/magnet.cone.z,-1.,1.));
        let y=(phase/3.14159265359+pole-.5)*.5*period;
        let sigma2=magnet.orbit.z/(magnet.beam.x+deltaE);
        let xz=position*sqrt(model.widths.xy*model.widths.xy+sigma2);
        point=vec3f(xz.x+magnet.orbit.y*sin(6.28318530718*y/period),y,xz.y);
    } else {
        jitter.x+=gaussian(seed+10u).x/gamma;
        let dx=position.x*model.widths.x;
        let r=magnet.orbit.y+dx;
        // rho - r*cos(theta) loses micron offsets for a metre-scale radius.
        let s=sin(.5*theta);
        point=vec3f(2.*r*s*s-dx,r*sin(theta),position.y*model.widths.y);
    }
    var hit:Hit;
    hit.power[0]=cdf[marginal+rows+row*columns+col];
    // At emission these two slots carry Jss and Im(Jsp). Wiggler poles
    // cancel the cross term. A bending magnet retains its helicity.
    if magnet.cone.z==0. {
        hit.power[1]=-signs.y*sqrt(max(0.,hit.power[0]*(1.-hit.power[0])));
    }
    hit.angles=vec4f(tan(vec2f(theta,psi)+jitter),0,deltaE);
    hit.points[0]=vec4f(point,1);
    return hit;
}
