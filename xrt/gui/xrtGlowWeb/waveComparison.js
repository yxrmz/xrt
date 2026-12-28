// A local intensity check, independent of the finite-emittance ray atlas.
// Both predictions start at the same emitting grid and stop just BEFORE
// the next material response. Integrate onto the same 16 x 16 detector.
import {dot,sub,reflect,unit,intersect} from './waveGeometry.js';
const bins=16;
const power=()=>new Float64Array(bins*bins);

function flux(g,i) {
    const {direction,normal,blocked,exit}=g.samples[i];
    if(blocked) return 0;
    const other=g.pi?g.pi[2*i]**2+g.pi[2*i+1]**2:0;
    return (g.field[2*i]**2+g.field[2*i+1]**2+other)*Math.abs(dot(exit||direction,normal))*g.dx*g.dy;
}

function binField(g) {
    const out=power(),w=(g.nx-1)/bins,h=(g.ny-1)/bins;
    for(let j=0;j<g.ny-1;j++) for(let i=0;i<g.nx-1;i++) {
        const k=j*g.nx+i;
        out[Math.floor(j/h)*bins+Math.floor(i/w)]+=.25*(
            flux(g,k)+flux(g,k+1)+flux(g,k+g.nx)+flux(g,k+g.nx+1));
    }
    return out;
}

// Intersect an outgoing geometric characteristic with the receiver's
// extended surface. Clip the projected cells, not the vertices, to its edges.
function project(from,to,i) {
    const a=from.samples[i],n=to.node,[X,Y,Z]=n.axes;
    const d=a.exit||(from.node.kind==='mirror'?reflect(a.direction,unit(a.normal)):a.direction);
    const p=sub(a.pos,n.center),x=dot(X,p),y=dot(Y,p),z=dot(Z,p);
    const dx=dot(X,d),dy=dot(Y,d),dz=dot(Z,d),mirror=n.kind==='mirror';
    const t=n.R||n.conic?intersect(n,x,y,z,dx,dy,dz)?.t:mirror?-z/dz:-y/dy;
    if(!Number.isFinite(t)) return;
    const u=x+t*dx,v=mirror?y+t*dy:z+t*dz;
    // On the extension of a long grazing mirror a vertex can project
    // upstream of the emitter, well beyond the physical aperture.
    if(t<=0 && Math.abs(u-to.center[0])<=to.span[0]/2 && Math.abs(v-to.center[1])<=to.span[1]/2) return;
    return [bins*(.5+(u-to.center[0])/to.span[0]),
        bins*(.5+(v-to.center[1])/to.span[1]),flux(from,i)];
}

function clip(poly,axis,edge,sign) {
    const out=[];
    let a=poly.at(-1);
    for(const b of poly) {
        const inside=sign*(b[axis]-edge)>=0;
        if(inside!==(sign*(a[axis]-edge)>=0)) {
            const t=(edge-a[axis])/(b[axis]-a[axis]);
            out.push([a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1])]);
        }
        if(inside) out.push(b);
        a=b;
    }
    return out;
}
const area=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);

// Each triangle carries half a source cell's projected power. Area overlap
// handles tiny apertures even when none of the ray vertices hit them.
function deposit(out,a,b,c) {
    const l=Math.floor(Math.min(a[0],b[0],c[0])),r=Math.floor(Math.max(a[0],b[0],c[0]));
    const lo=Math.floor(Math.min(a[1],b[1],c[1])),hi=Math.floor(Math.max(a[1],b[1],c[1]));
    if(r<0 || hi<0 || l>=bins || lo>=bins) return;
    const amount=(a[2]+b[2]+c[2])/6;
    if(!amount) return;
    const full=Math.abs(area(a,b,c));
    if((l===r && lo===hi) || full<1e-15) {
        const x=Math.floor((a[0]+b[0]+c[0])/3),y=Math.floor((a[1]+b[1]+c[1])/3);
        if(x>=0 && x<bins && y>=0 && y<bins) out[y*bins+x]+=amount;
        return;
    }
    for(let y=Math.max(0,lo);y<=Math.min(bins-1,hi);y++) {
        const row=clip(clip([a,b,c],1,y,1),1,y+1,-1);
        for(let x=Math.max(0,l);x<=Math.min(bins-1,r);x++) {
            const poly=clip(clip(row,0,x,1),0,x+1,-1);
            let part=0;
            for(let i=2;i<poly.length;i++) part+=area(poly[0],poly[i-1],poly[i]);
            out[y*bins+x]+=amount*Math.abs(part)/full;
        }
    }
}

function binRays(from,to) {
    const points=from.samples.map((_,i)=>project(from,to,i));
    if(points.some(q=>!q)) return;
    const out=power();
    for(let j=0;j<from.ny-1;j++) for(let i=0;i<from.nx-1;i++) {
        const k=j*from.nx+i,h=k+from.nx;
        deposit(out,points[k],points[k+1],points[h]);
        deposit(out,points[h+1],points[h],points[k+1]);
    }
    return out;
}

const total=map=>map.reduce((s,x)=>s+x,0);
function distance(a,b) {
    const A=total(a),B=total(b);
    if(!A || !B) return A===B?0:1;
    return .5*a.reduce((s,x,i)=>s+Math.abs(x/A-b[i]/B),0);
}

// Eikonal gaps need only a sparse Kirchhoff check. These receivers never
// replace the transported field used for the next leg.
export function probe(g) {
    const size=49,sx=(g.nx-1)/(size-1),sy=(g.ny-1)/(size-1);
    const samples=[],field=new Float32Array(2*size*size);
    for(let j=0;j<size;j++) for(let i=0;i<size;i++) {
        const k=Math.round(j*sy)*g.nx+Math.round(i*sx);
        field[2*samples.length]=g.field[2*k];
        field[2*samples.length+1]=g.field[2*k+1];
        samples.push(g.samples[k]);
    }
    return {...g,samples,field,nx:size,ny:size,mid:(samples.length-1)/2,dx:g.dx*sx,dy:g.dy*sy};
}

export function compare(from,to,transport) {
    // Cell overlap below clips to a rectangle. Do not report a ray error
    // for a receiver whose circular rim actually cuts the sampled window.
    if(to.node.round && to.samples.some(s=>s.blocked)) return;
    const ray=transport?binField(transport):binRays(from,to);
    if(!ray) return;
    const wave=binField(to),r=total(ray),w=total(wave);
    if(!Number.isFinite(r+w) || !(r+w>0)) return;
    return {ray,wave,probe:transport?.nx,delta:distance(ray,wave),power:(w-r)/Math.max(w,r)};
}

export function assess(low,high) {
    if(!low || !high) return;
    const sensitivity=Math.max(distance(low.ray,high.ray),distance(low.wave,high.wave),
        Math.abs(low.power-high.power));
    return {delta:high.delta,power:high.power,sensitivity,probe:high.probe};
}

// Squared normalized complex overlap on common nodes of the last pupil.
// Factor out a single global phase and amplitude, retaining spatial phase
// differences. A different reference path must be restored point by point.
export function pupilOverlap(low,high,k) {
    if(low.node.kind!=='slit' || low.node!==high.node || !!low.pi!==!!high.pi) return;
    const sx=(high.nx-1)/(low.nx-1),sy=(high.ny-1)/(low.ny-1);
    if(!Number.isInteger(sx) || !Number.isInteger(sy)) return;
    const fields=low.pi?['field','pi']:['field'];
    let re=0,im=0,a=0,b=0;
    for(let y=0;y<low.ny;y++) for(let x=0;x<low.nx;x++) {
        const i=y*low.nx+x,j=y*sy*high.nx+x*sx;
        const l=low.samples[i],h=high.samples[j];
        if(Math.hypot(...sub(l.pos,h.pos))>1e-9) return;
        const w=(x===0||x===low.nx-1 ? .5 : 1)*(y===0||y===low.ny-1 ? .5 : 1);
        const angle=k*(h.path-l.path),c=Math.cos(angle),s=Math.sin(angle);
        for(const key of fields) {
            const u=low[key][2*i],v=low[key][2*i+1],p=high[key][2*j],q=high[key][2*j+1];
            const r=p*c-q*s,t=p*s+q*c;
            re+=w*(u*r+v*t);
            im+=w*(u*t-v*r);
            a+=w*(u*u+v*v);
            b+=w*(p*p+q*q);
        }
    }
    if(a && b) return Math.min(1,(re*re+im*im)/(a*b));
}
