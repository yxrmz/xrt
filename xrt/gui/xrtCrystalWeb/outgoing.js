// Exit directions from a complex TT envelope on the local tangent slab.
// Lengths are in µm, k in radians/µm. The nominal carrier is k0 or k0+H.
// The displacement phase is already present in Dh, so adding local lattice
// rotations at each pixel here would count the bending a second time.
import {localNormal,sectionPoint} from './model.js';

const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const unit=v=>{const n=Math.hypot(...v);return v.map(x=>x/n);};

export function exitFrame(m) {
    const rear=m.laue || m.forward;
    const {invR,invS}=m.strain;
    const h=localNormal(m.normal,m.meridian*invR,m.sagittal*invS);
    const scale=m.forward?0:2*Math.sin(m.thetaB);
    const x=m.beam[0]+scale*h[0], y=m.beam[1]+scale*h[1];
    const z2=1-x*x-y*y;
    if(!(z2>0))return null;
    const chief=[x,y,(rear?-1:1)*Math.sqrt(z2)];
    // Project wafer X onto the plane perpendicular to the nominal beam.
    // Orient the other axis toward wafer Y. These axes stay fixed over
    // the entire exit, including for a rotated cut and beam skew.
    const mer=unit(cross(chief,[0,-m.along,0])).map(v=>rear?-v:v);
    const sag=cross(mer,chief).map(v=>rear?-v:v);
    return {depth:rear?m.thickness:0,chief,sag,mer};
}

// Phase differences of neighbours need no global unwrapping. Reject dark
// neighbours and near-Nyquist slopes instead of drawing spurious rays.
function gradient(field,power,i,d,limit) {
    if(power[i-d]<limit || power[i+d]<limit)return NaN;
    const a=field[2*i],b=field[2*i+1];
    const l=field[2*(i-d)],m=field[2*(i-d)+1];
    const r=field[2*(i+d)],n=field[2*(i+d)+1];
    const left=Math.atan2(b*l-a*m,a*l+b*m);
    const right=Math.atan2(a*n-b*r,a*r+b*n);
    if(Math.max(Math.abs(left),Math.abs(right))>.95*Math.PI)return NaN;
    return .5*(left+right);
}

export function exitDirections(m,field) {
    const frame=exitFrame(m);
    if(!frame)return {warning:'No propagating exit carrier',rays:[]};
    const {depth,chief,sag,mer}=frame;
    const {nx,ny,dx,dr}=m.grid3d;
    const power=new Float32Array(nx*ny);
    const values=new Float32Array(2*power.length).fill(NaN);
    let peak=0;
    for(let i=0;i<power.length;i++) {
        power[i]=field[2*i]**2+field[2*i+1]**2;
        peak=Math.max(peak,power[i]);
    }
    const center=m.center+m.drift*depth;
    let first=nx,last=-1,top=ny,bottom=-1,skipped=0,count=0;
    const [cx,cy,cz]=chief;
    for(let j=1;j<ny-1;j++)for(let i=1;i<nx-1;i++) {
        const p=j*nx+i,s=center+(i-nx/2)*dx;
        if(power[p]<=1e-4*peak || s<m.left || s>m.right)continue;
        const ds=gradient(field,power,p,1,peak*1e-6)/(dx*m.k);
        const dray=gradient(field,power,p,nx,peak*1e-6)/(dr*m.k);
        const vx=cx+m.ex*ds-m.ey*dray,vy=cy+m.ey*ds+m.ex*dray;
        const z2=1-vx*vx-vy*vy;
        if(!(z2>0)) {skipped++;continue;}
        const v=[vx,vy,Math.sign(cz)*Math.sqrt(z2)];
        const axial=dot(v,chief);
        if(axial<=0)continue;
        // Slopes in µrad, to first order in the small angular deviations.
        values[2*p]=1e6*dot(v,sag)/axial;
        values[2*p+1]=1e6*dot(v,mer)/axial;
        count++;
        first=Math.min(first,i);last=Math.max(last,i);
        top=Math.min(top,j);bottom=Math.max(bottom,j);
    }
    // Sample the brightest point in each occupied tile. Empty tiles between
    // the branches of a fan must stay empty.
    const rays=[];
    const di=Math.max(1,Math.ceil((last-first+1)/12));
    const dj=Math.max(1,Math.ceil((bottom-top+1)/15));
    for(let y=top;y<=bottom;y+=dj)for(let x=first;x<=last;x+=di) {
        let p=-1;
        for(let j=y;j<y+dj && j<=bottom;j++)for(let i=x;i<x+di && i<=last;i++) {
            const q=j*nx+i;
            if(Number.isFinite(values[2*q]) &&
                (p<0 || power[q]>power[p]))p=q;
        }
        if(p<0)continue;
        const s=center+(p%nx-nx/2)*dx,r=(Math.floor(p/nx)-ny/2)*dr;
        const origin=sectionPoint(m,s,depth,r);
        if(Math.abs(origin[0])>m.sizeY/2 || Math.abs(origin[1])>m.sizeX/2)continue;
        const slope=sag.map((a,i)=>a*values[2*p]+mer[i]*values[2*p+1]);
        rays.push({origin,slope,p,weight:power[p]/peak});
    }
    const warning=!count?'No resolved exit signal':!rays.length?'Outside wafer · Try Fit field':
        skipped?'Some phase steps unresolved':'';
    return {...frame,values,power,peak,rays,warning};
}

// Angular magnification compresses longitudinal distance only. A slope
// of 1 µrad always gives 1 µm transverse displacement per physical metre.
export function rayOffset(chief,slope,metres,gain) {
    return chief.map((v,i)=>metres*(1e6*v/gain+slope[i]));
}

export function directionColors(bundle,kind) {
    const {values,power,peak}=bundle;
    const vector=kind==='vector',axis=kind==='meridional'?1:0;
    const value=i=>vector?Math.hypot(values[2*i],values[2*i+1]):values[2*i+axis];
    const levels=[];
    for(let i=0;i<power.length;i++)
        if(power[i]>.01*peak && Number.isFinite(values[2*i]))levels.push(Math.abs(value(i)));
    levels.sort((a,b)=>a-b);
    // Symmetric clipping keeps a few weak fringe gradients from dominating.
    const max=Math.max(.01,levels[Math.floor(.99*levels.length)]||0);
    const pixels=new Uint8Array(4*power.length);
    for(let i=0;i<power.length;i++) {
        if(!Number.isFinite(values[2*i]))continue;
        const f=Math.min(1,Math.abs(value(i))/max);
        const angle=vector?Math.atan2(values[2*i+1],values[2*i]):0;
        const end=vector ? [0,1,2].map(j=>128+120*Math.cos(angle-j*2*Math.PI/3)):
            value(i)<0 ? [19,89,198] : [205,44,30];
        for(let j=0;j<3;j++)pixels[4*i+j]=Math.round(248+(end[j]-248)*f);
        pixels[4*i+3]=255;
    }
    return {pixels,max};
}
