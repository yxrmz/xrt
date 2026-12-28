// Complex Laue response on the local X (sagittal), Y (diffraction) grid.
// All lengths in mm, angular spatial frequencies in rad/mm.
import {dot,sub} from './waveGeometry.js';
import {transform} from './figures.js';

const frequency=(j,n,pitch)=>2*Math.PI*(j<n/2?j:j-n)/(n*pitch);

// Unstrained, symmetric plate. In the calculator's 3D Takagi–Taupin
// equations the transverse part is identical for D0 and Dh, so it commutes
// with the two-beam matrix. One exact interval spans the entire thickness.
// Store just two 1D multipliers and reuse the 2D FFT scratch for σ and π.
async function exitFilter(gpu,index,offset,n,w,h,dx,dy,k,u,v,sineB) {
    const gamma=Math.sqrt(1-u*u-v*v),skew=u/gamma;
    if(!(gamma>0 && v<0 && sineB<1)) throw Error('Invalid Laue incidence at '+n.name);
    const meridian=new Float32Array(4*h),across=new Float64Array(2*w);
    // d(q) = d0 + (vh-v0)*q, v0=v/gamma, vh=-v0.
    // Upload d*gamma/k to retain the deviation from Bragg in FP64.
    const alpha=2*sineB*(sineB+v);
    for(let j=0;j<h;j++) {
        const q=frequency(j,h,dy);
        meridian.set([alpha,alpha-2*v*q/k,gamma,1-2*sineB*sineB],4*j);
    }
    for(let i=0;i<w;i++) {
        const q=frequency(i,w,dx);
        const angle=-n.exitDepth*(skew*q+(1+skew*skew)*q*q/(2*k*gamma));
        across[2*i]=Math.cos(angle)/(w*h);
        across[2*i+1]=Math.sin(angle)/(w*h);
    }
    const f=await gpu.factors(meridian,index,offset,false,true);
    return {f,apply(re,im,pol) {
        for(let j=0;j<h;j++) {
            const a=f[4*j+2*pol],b=f[4*j+2*pol+1];
            for(let i=0,m=j*w;i<w;i++,m++) {
                const x=re[m]*a-im[m]*b,y=re[m]*b+im[m]*a;
                re[m]=x*across[2*i]-y*across[2*i+1];
                im[m]=x*across[2*i+1]+y*across[2*i];
            }
        }
    }};
}

// Original single-surface model. Evaluate the flux-normalized plane-wave
// amplitude at each incident angle and convert it to an electric field.
async function surfaceFilter(gpu,index,offset,n,w,h,dx,dy,k,u,v,sineB,origin) {
    const reference=Math.fround(n.braggEnergy/origin);
    const shift=2*sineB;
    const data=new Float32Array(4*w*h),scale=new Float64Array(w*h);
    for(let j=0;j<h;j++) {
        const b=v+frequency(j,h,dy)/k;
        for(let i=0;i<w;i++) {
            const a=u+frequency(i,w,dx)/k;
            const m=j*w+i;
            const in2=1-a*a-b*b,out2=1-a*a-(b+shift)**2;
            if(!(in2>0 && out2>0 && b<0)) continue;
            data[4*m+2]=Math.sqrt(in2);
            data[4*m+3]=reference+b;
            scale[m]=(in2/out2)**.25/(w*h);
        }
    }
    const f=await gpu.factors(data,index,offset,false);
    return {f,apply(re,im,pol) {
        for(let m=0;m<w*h;m++) {
            const a=f[4*m+2*pol]*scale[m],b=f[4*m+2*pol+1]*scale[m];
            const r=re[m];
            re[m]=r*a-im[m]*b;
            im[m]=r*b+im[m]*a;
        }
    }};
}

// One local plane wave per surface sample. Use the incident eikonal
// direction even at dark fringes, where a wrapped phase gradient is noisy.
// Pack the small deviation in FP64 before sending it to the ray shader.
async function pointResponse(gpu,line,g,index,E,live) {
    const {node:n,samples,mid}=g,[,Y,Z]=n.axes;
    const reference=Math.fround(n.braggEnergy/line.energyOrigin);
    const data=new Float32Array(4*samples.length);
    for(let i=0;i<samples.length;i++) {
        const d=samples[i].direction,b=dot(d,Y),gamma=-dot(d,Z);
        if(!(gamma>0 && b<0)) throw Error('Invalid Laue incidence at '+n.name);
        data[4*i+2]=gamma;
        data[4*i+3]=reference+b;
    }
    const f=await gpu.factors(data,index,E-line.energyOrigin,false);
    if(!live()) return;
    g.efficiency=[4*mid,4*mid+2].map(j=>f[j]**2+f[j+1]**2);
    // The caller applies the local projected-area correction when it
    // constructs the outgoing direction, just as for a plane grating.
    return f;
}

export async function laueResponse(gpu,line,g,index,E,live) {
    if(g.node.laueModel==='pointwise') return pointResponse(gpu,line,g,index,E,live);
    const {node:n,samples,nx,ny,dx,dy}=g,[X,Y]=n.axes,chief=samples[g.mid];
    const k=2*Math.PI*E/.001239841984332;
    const u=dot(chief.direction,X),v=dot(chief.direction,Y);
    const w=2**Math.ceil(Math.log2(2*nx)),h=2**Math.ceil(Math.log2(2*ny));
    const filter=n.exitDepth?exitFilter:surfaceFilter;
    const {f,apply}=await filter(gpu,index,E-line.energyOrigin,n,w,h,dx,dy,k,u,v,n.braggEnergy/E,line.energyOrigin);
    if(!live()) return;
    g.efficiency=[0,2].map(j=>f[j]**2+f[j+1]**2);
    // Keep curvature in the incoming spectrum. Restore the same reference
    // on the output grid. The lattice phase is added by the outgoing eikonal.
    const phase=new Float64Array(nx*ny);
    for(const [i,s] of samples.entries())
        phase[i]=k*((s.path-chief.path)-dot(sub(s.pos,chief.pos),chief.direction));
    const re=new Float64Array(w*h),im=new Float64Array(w*h);
    for(const [pol,field] of [g.field,g.pi].entries()) {
        re.fill(0);im.fill(0);
        for(let j=0;j<ny;j++) for(let i=0;i<nx;i++) {
            const m=j*nx+i,t=j*w+i;
            const c=Math.cos(phase[m]),s=Math.sin(phase[m]);
            re[t]=field[2*m]*c-field[2*m+1]*s;
            im[t]=field[2*m]*s+field[2*m+1]*c;
        }
        transform(re,im,w,1,false);
        transform(re,im,h,w,false);
        apply(re,im,pol);
        transform(re,im,h,w,true);
        transform(re,im,w,1,true);
        for(let j=0;j<ny;j++) for(let i=0;i<nx;i++) {
            const m=j*nx+i,t=j*w+i;
            const c=Math.cos(phase[m]),s=Math.sin(phase[m]);
            field[2*m]=re[t]*c+im[t]*s;
            field[2*m+1]=im[t]*c-re[t]*s;
        }
    }
}
