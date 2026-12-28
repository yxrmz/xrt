import {maxMaps} from './propagation.js';

export const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
export const sub=(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]];
export const add=(a,b,t)=>[a[0]+b[0]*t,a[1]+b[1]*t,a[2]+b[2]*t];
export function unit(v) {
    const length=Math.hypot(...v);
    return v.map(t=>t/length);
}
export const reflect=(d,n)=>add(d,n,-2*dot(d,n));
export const cross=([x,y,z],[a,b,c])=>[y*c-z*b,z*a-x*c,x*b-y*a];
// Tangential momentum in units of the incident wave number. The same
// signed shift sets the outgoing carrier, geometric comparison and eikonal.
export function outgoing(d,normal,shift,laue=false) {
    if(!shift) return reflect(d,normal);
    const tangent=add(add(d,normal,-dot(d,normal)),shift,1);
    const square=1-dot(tangent,tangent);
    if(square<=0) return;
    return add(tangent,normal,(laue?-1:1)*Math.sqrt(square));
}
const vertical=d=>[0,-d[2],d[1]];

// Spherical source and fallback carrier for points without a specular
// solution. The two signed radii are also used for ray-tube magnification.
export function incident(ref,point) {
    const v=sub(point,ref.origin);
    if(!ref.axis) return {path:Math.hypot(...v),direction:unit(v)};
    if(ref.spatial) return {path:dot(v,ref.axis),direction:ref.axis};
    const z=vertical(ref.axis),s=dot(v,ref.axis),h=dot(v,z);
    // Exactly at a caustic use the tangent plane on that axis. A screen
    // takes the modulus and needs no outgoing carrier.
    const xSlope=ref.rx+s===0?0:v[0]/(ref.rx+s);
    const zSlope=ref.rz+s===0?0:h/(ref.rz+s);
    return {path:s+.5*(v[0]*xSlope+h*zSlope),
        direction:unit(add(add(ref.axis,[1,0,0],xSlope),z,zSlope))};
}
export function reflected(ref,n) {
    const d=ref.axis||ref.launch||[0,1,0],normal=n.axes[2],sine=-dot(d,normal);
    if(sine<=0) throw Error('Invalid grazing direction at '+n.name);
    const s=dot(sub(n.center,ref.origin),normal)/dot(d,normal);
    const entry=add(ref.origin,d,s);
    const origin=n.exitDepth?add(entry,normal,-n.exitDepth):entry;
    const rx=(ref.rx||0)+s,rz=(ref.rz||0)+s;
    const faces=ref.faces || !ref.axis ? [...(ref.faces||[]),n] : null;
    const axis=outgoing(d,normal,n.shift,n.laue);
    if(!axis) throw Error('Evanescent diffraction order at '+n.name);
    return {origin,axis,source:ref.source||ref.origin,spatial:ref.spatial,launch:ref.launch,
        length:(ref.length||0)+s,faces,
        rx:n.r?1/(1/rx-2*sine/n.r):rx,rz:n.R?1/(1/rz-2/(sine*n.R)):rz};
}

// Start with the tangent-plane intersection, then solve for the sag
// along the incident ray. The local intensity comparison uses the same
// extended surface as the eikonal solver.
export function intersect(n,x,y,z,dx,dy,dz) {
    let t=-z/dz;
    for(let j=0;j<10;j++) {
        const u=x+t*dx,v=y+t*dy,root=n.r?Math.sqrt(n.r*n.r-u*u):1;
        if(!(root>0)) return;
        const error=z+t*dz-sag(n,u,v,root);
        const a=n.r?u/root:0,b=slope(n,v);
        if(Math.abs(error)<1e-11) return {t,a,b};
        t-=error/(dz-a*dx-b*dy);
    }
}

// Trace a characteristic through the actual surfaces, extended beyond
// their edges for the phase reference only. Aperture clipping, diffraction
// and material responses belong to the complex field, never this ray.
function shoot(ref,point,ax,az) {
    let p=ref.source,d=unit([ax,1,az]),path=0;
    for(const n of ref.faces) {
        const [X,Y,Z]=n.axes,q=sub(p,n.center);
        const z=dot(q,Z),dz=dot(d,Z);
        let t=-z/dz,normal=Z;
        if(n.R || n.conic) {
            const hit=intersect(n,dot(q,X),dot(q,Y),z,dot(d,X),dot(d,Y),dz);
            if(!hit) return;
            normal=unit(add(add(Z,X,-hit.a),Y,-hit.b));
            t=hit.t;
        }
        if(!Number.isFinite(t) || dot(d,normal)>=0) return;
        path+=t;
        p=add(p,d,t);
        if(n.shift) path+=dot(n.shift,sub(p,n.center));
        // The exit envelope is tabulated above the same tangential
        // coordinates. Its drift and its phase are in the TT solution.
        if(n.exitDepth) p=add(p,normal,-n.exitDepth);
        d=outgoing(d,normal,n.shift,n.laue);
        if(!d) return;
    }
    const t=(point[1]-p[1])/d[1];
    return {x:p[0]+t*d[0]-point[0],z:p[2]+t*d[2]-point[2],path:path+t,direction:d};
}

// Solve for the emission angles that hit this receiver. The derivative
// probes are in radians, the miss distance and optical path are in mm.
function specular(ref,point) {
    let x=ref.launch?ref.launch[0]/ref.launch[1]:0,z=ref.launch?ref.launch[2]/ref.launch[1]:0;
    const h=1e-9;
    for(let i=0;i<12;i++) {
        const q=shoot(ref,point,x,z);
        if(!q) return;
        if(Math.abs(q.x)+Math.abs(q.z)<1e-9) return q;
        const u=shoot(ref,point,x+h,z),v=shoot(ref,point,x,z+h);
        if(!u || !v) return;
        const a=u.x-q.x,b=u.z-q.z,c=v.x-q.x,d=v.z-q.z;
        const det=a*d-b*c;
        if(!det) return;
        x-=h*(d*q.x-c*q.z)/det;
        z-=h*(a*q.z-b*q.x)/det;
    }
}

// For a parallel first aperture the hard angular bounds used by
// illumination() project to a rectangle. Keep its edges on grid nodes.
export function incidentBounds(n,source,bounds,halfX,halfZ) {
    if(n.kind!=='slit' || !n.axes.every((v,i)=>v.every((x,j)=>x===source.axes[i][j])))
        return bounds;
    const offset=sub(source.center,n.center),distance=-dot(offset,n.axes[1]);
    const clipped=bounds.slice();
    for(const j of [0,1]) {
        const c=dot(offset,n.axes[2*j]),h=distance*(j?halfZ:halfX);
        const lo=Math.max(bounds[2*j],c-h),hi=Math.min(bounds[2*j+1],c+h);
        if(!(hi>lo)) return bounds;
        clipped[2*j]=lo;
        clipped[2*j+1]=hi;
    }
    return clipped.some((v,i)=>v!==bounds[i])?clipped:bounds;
}

// Propagate the coherent window along a flat Laue train. A finite-emittance
// ray map can be tens of times wider. Keep diffraction margins at each
// flight and always respect the physical aperture. Diagnostic screens
// never become emitters.
function laueBounds(n,prev,lambda) {
    const mirror=!!n.laue;
    if(!(mirror && prev?.incidentSpan || prev?.node.laue &&
        (mirror || n.kind==='screen' || n.terminal))) return;
    const [X,Y,Z]=n.axes,normal=mirror?Z:Y;
    const {nx,ny,samples}=prev;
    const b=[Infinity,-Infinity,Infinity,-Infinity];
    let distance=0;
    for(const i of [0,nx-1,nx*(ny-1),nx*ny-1]) {
        const s=samples[i],d=s.exit||s.direction,p=sub(s.pos,n.center);
        const D=-dot(p,normal)/dot(d,normal);
        if(!(D>0 && Number.isFinite(D))) return;
        distance=Math.max(distance,D);
        const v=add(p,d,D),x=dot(v,X),y=dot(v,mirror?Y:Z);
        b[0]=Math.min(b[0],x); b[1]=Math.max(b[1],x);
        b[2]=Math.min(b[2],y); b[3]=Math.max(b[3],y);
    }
    const pad=4*Math.max(Math.sqrt(lambda*distance),lambda*distance/Math.min(...prev.span));
    for(const j of [0,2]) {
        const physical=n.kind==='screen'?null:n.bounds;
        b[j]=Math.max(physical?.[j]??-Infinity,b[j]-pad);
        b[j+1]=Math.min(physical?.[j+1]??Infinity,b[j+1]+pad);
        if(!(b[j]<b[j+1])) return;
    }
    return b;
}

export function limits(n,index,maps,prev,lambda) {
    const laue=laueBounds(n,prev,lambda);
    if(laue) return laue;
    if(n.kind==='slit') {
        const bounds=n.bounds.slice();
        const distance=prev?Math.hypot(...sub(n.center,prev.samples[prev.mid].pos)):0;
        for(let j=0;j<2;j++) {
            const i=2*j,left=bounds[i]??-Infinity,right=bounds[i+1]??Infinity;
            const lo=n.pilotBounds?.[i],hi=n.pilotBounds?.[i+1];
            if(!(hi>lo && lo>=left && hi<=right) || (!prev && Number.isFinite(right-left))) {
                // A missing blade has no physical edge. Use the ray survey's
                // finite plot window on that side only, including sparse pilots.
                if(!Number.isFinite(right-left)) {
                    const center=maps[4*(maxMaps+index)+j],half=maps[4*index+j];
                    bounds[i]??=center-half;
                    bounds[i+1]??=center+half;
                }
                continue;
            }
            // Allow 12% extra span, at least four Fresnel lengths on
            // both sides and the diffraction cone of an upstream slit.
            const spread=prev?.node.kind==='slit'?lambda*distance/prev.span[j]:0;
            const pad=Math.max(.06*(hi-lo),4*Math.sqrt(lambda*distance),4*spread);
            if(right-left<=.2) continue;
            bounds[i]=Math.max(left,lo-pad);
            bounds[i+1]=Math.min(right,hi+pad);
        }
        return bounds;
    }
    const b=[];
    for(let j=0;j<2;j++) {
        // Ray maps put the longitudinal mirror coordinate first.
        const axis=n.kind==='mirror'?1-j:j;
        const center=maps[4*(maxMaps+index)+axis],half=maps[4*index+axis];
        const opening=prev?.node.kind==='slit'?prev.incidentSpan?.[j]??
            ((prev.node.bounds[2*j+1]??Infinity)-(prev.node.bounds[2*j]??-Infinity)):Infinity;
        if(n.kind==='mirror') {
            const [lo,hi]=n.bounds.slice(2*j,2*j+2);
            const a=Math.max(lo,center-half),c=Math.min(hi,center+half);
            b.push(...(half>.00101 && a<c?[a,c]:[lo,hi]));
        } else if(opening<=.2) {
            // A narrow opening may have no surviving pilot rays. Center on
            // its geometric continuation and include several diffraction lobes.
            const t=prev.samples[prev.mid],normal=n.axes[1];
            const D=dot(sub(n.center,t.pos),normal)/dot(t.direction,normal);
            const c=dot(sub(add(t.pos,t.direction,D),n.center),n.axes[2*j]);
            const h=Math.max(.9*opening,4*lambda*D/opening);
            b.push(c-h,c+h);
        } else b.push(center-half,center+half);
    }
    return b;
}

// A wide opening followed almost immediately by another can underresolve
// even a smooth incident field. Near normal incidence the first omitted
// distance term in a quadratic panel is -h^4/(8 D^3). Use it to estimate
// the pitch, independently per axis. This is a sampling heuristic only.
export function slitOrders(n,next,bounds,k) {
    if(n.kind!=='slit' || next?.kind!=='slit' || dot(n.axes[1],next.axes[1])<.999999)
        return [0,0];
    const gap=dot(sub(next.center,n.center),n.axes[1]);
    if(!(gap>0)) return [0,0];
    const pitch=(8*.01*gap**3/k)**.25;
    // Nested 96-panel grids. The second pass of the shader stores its
    // rows in workgroup memory, while the first can use longer rows.
    return [768,192].map((cap,j)=>{
        const width=bounds[2*j+1]-bounds[2*j];
        let order=96;
        while(order<cap && width>order*pitch) order*=2;
        return order;
    });
}

export function sag(n,x,y,root) {
    if(n.conic) {
        const [a,b,d]=n.conic;
        return a*y*y/(1-b*y+Math.sqrt(1-y*(2*b+d*y)));
    }
    return n.r ? .5*y*y/n.R+x*x/(n.r+root) : .5*(y*y-(n.physical?.[2]||0)**2)/n.R;
}

function slope(n,y) {
    if(!n.conic) return y/n.R;
    const [a,b,d]=n.conic;
    return (a*y+b*sag(n,0,y))/Math.sqrt(1-y*(2*b+d*y));
}

// At a line focus shooting becomes singular in one transverse direction.
// Keep the curvature of the resolved direction, and use a tangent plane
// in the focused one. This is only a phase reference for the next integral.
function focalReference(ref,point) {
    const [a,b,c]=ref.launch,x=a/b,z=c/b,h=1e-8;
    const q=shoot(ref,point,x,z),u=shoot(ref,point,x+h,z),v=shoot(ref,point,x,z+h);
    if(!q || !u || !v) return;
    const shift=r=>[r.x-q.x,0,r.z-q.z];
    const du=shift(u),dv=shift(v);
    const major=dot(du,du)>dot(dv,dv)?u:v;
    const normal=q.direction,offset=shift(major);
    const transverse=add(offset,normal,-dot(offset,normal));
    const width=dot(transverse,transverse);
    if(Math.abs(du[0]*dv[2]-du[2]*dv[0])>width*.001 || !width) return;
    const curvature=sub(major.direction,normal);
    const origin=add(point,[q.x,0,q.z],1);
    return pos=>{
        const r=sub(pos,origin),t=dot(r,transverse)/width;
        return {direction:unit(add(normal,curvature,t)),
            path:dot(r,normal)+.5*t*dot(r,curvature)};
    };
}

// In geometric shadow continue from the nearest solved sample in the
// meridional section. A discontinuous switch to the global quadratic at
// a fold can incorrectly send a second copy of the pupil across a gap.
function extend(samples,nx,ny) {
    for(let i=0;i<nx;i++) {
        let left=-1,right=0;
        for(let j=0;j<ny;j++) {
            const a=samples[i+nx*j];
            if(!a.fallback) {
                left=j;
                continue;
            }
            if(right<=j) {
                right=j+1;
                while(right<ny && samples[i+nx*right].fallback) right++;
            }
            const k=left>=0 && (right===ny || j-left<right-j)?left:right;
            if(k===ny) continue;
            const b=samples[i+nx*k];
            a.path=b.path+dot(sub(a.pos,b.pos),b.direction);
            a.direction=b.direction;
        }
    }
}

export function grid(n,b,nx,ny,ref) {
    const [x0,x1,y0,y1]=b,span=[x1-x0,y1-y0],center=[(x0+x1)/2,(y0+y1)/2];
    const dx=span[0]/(nx-1),dy=span[1]/(ny-1);
    if(!(dx>0 && dy>0)) throw Error('Empty sampling window at '+n.name);
    const [X,Y,Z]=n.axes,mirror=n.kind==='mirror',samples=[];
    const focal=ref.spatial && ref.faces && n.kind!=='screen' && focalReference(ref,n.center);
    for(let j=0;j<ny;j++) for(let i=0;i<nx;i++) {
        const x=x0+i*dx,y=y0+j*dy;
        let pos=add(add(n.center,X,x),mirror?Y:Z,y);
        let normal=mirror?Z:Y;
        if(n.R || n.conic) {
            const root=n.r?Math.sqrt(n.r*n.r-x*x):1;
            if(!(root>0)) throw Error('Outside sagittal radius at '+n.name);
            pos=add(pos,Z,sag(n,x,y,root));
            normal=add(add(Z,X,n.r?-x/root:0),Y,-slope(n,y));
        }
        samples.push({pos,normal,...(focal?focal(pos):incident(ref,pos))});
        if(n.round && x*x+y*y>n.bounds[1]**2) samples.at(-1).blocked=true;
    }
    const mid=(nx*ny-1)/2;
    let fallback=0;
    if(ref.faces && n.kind!=='screen' && !focal) {
        // A miss in a dark corner must neither discard the diffracted
        // field there nor switch the entire pupil to a quadratic reference.
        // Refer every path to the same chief-ray length, also when the
        // grid center itself lies in geometric shadow.
        for(const s of samples) {
            const ray=specular(ref,s.pos);
            if(!ray) {
                s.fallback=true;
                fallback++;
                continue;
            }
            s.path=ray.path-ref.length;
            s.direction=ray.direction;
        }
        if(fallback) extend(samples,nx,ny);
    }
    return {node:n,ref,samples,nx,ny,mid,span,center,dx,dy,fallback,focal:!!focal};
}

// Parallel DCM faces: transport each complex envelope sample along its
// reflected ray across the short gap, adding that flight to its carrier.
// Physical clipping and the second complex Bragg response are independent.
export function acrossGap(first,n) {
    const [X,Y,Z]=n.axes;
    const samples=first.samples.map(a=>{
        const direction=reflect(a.direction,first.node.axes[2]);
        const length=-n.gap/dot(direction,Z);
        const pos=add(a.pos,direction,length),rel=sub(pos,n.center);
        const x=dot(rel,X),y=dot(rel,Y),[l,r,b,t]=n.bounds;
        return {pos,direction,normal:Z,path:a.path+length,blocked:x<l||x>r||y<b||y>t,
            fallback:a.fallback};
    });
    const c=sub(samples[first.mid].pos,n.center);
    return {...first,node:n,samples,reverse:true,center:[dot(c,X),dot(c,Y)],field:first.field.slice()};
}

// A double-bounce harmonic rejection pair has two opposed parallel flats.
// Trace backwards onto the first mirror so the exit stays on its own
// uniform grid, even when the footprint stretches or a blade clips it.
export function mirrorPair(a,b) {
    if(a?.kind!=='mirror' || b.kind!=='mirror' || a.crystal || b.crystal ||
        a.r || a.R || b.r || b.R || a.conic || b.conic || a.grating || b.grating ||
        a.gap!==undefined || b.gap!==undefined) return false;
    const Z=a.axes[2];
    if(Math.hypot(...add(Z,b.axes[2],1))>1e-7) return false;
    return dot(sub(b.center,a.center),Z)>0;
}

export function mirrorGap(first,second,lambda) {
    const a=first.node,b=second.node;
    if(!mirrorPair(a,b)) return false;
    const [X,Y,Z]=a.axes;
    const gap=dot(sub(b.center,a.center),Z);

    const {ref,samples}=second;
    const {nx,ny,dx,dy,span,center,field}=first;
    const x0=center[0]-span[0]/2,y0=center[1]-span[1]/2;
    const out=new Float32Array(2*samples.length);
    for(const [i,t] of samples.entries()) {
        const d=t.direction,sine=dot(d,Z),length=gap/sine;
        // Require at least 32 Fresnel lengths across the projected window.
        // This guards against diffraction-dominated gaps at low energy.
        const width=Math.min(span[0],second.span[0],sine*span[1],sine*second.span[1]);
        if(!(sine>0 && width>=32*Math.sqrt(lambda*length))) return false;
        const s=dot(sub(t.pos,ref.origin),ref.axis),ds=length*dot(d,ref.axis);
        // Projected ray-tube area ratio. A focus inside the gap invalidates
        // single-valued transport. Keep Kirchhoff for the entire step then.
        const mx=1-ds/(ref.rx+s),mz=1-ds/(ref.rz+s);
        if(!(mx>0 && mz>0 && Number.isFinite(mx*mz))) return false;
        const pos=add(t.pos,d,-length),q=sub(pos,a.center);
        const x=(dot(q,X)-x0)/dx,y=(dot(q,Y)-y0)/dy;
        if(x<0 || y<0 || x>nx-1 || y>ny-1) continue;

        // Interpolate only the complex envelope. The carrier above includes
        // the optical path of the flight, evaluated in double precision.
        const j=Math.min(nx-2,Math.floor(x)),k=Math.min(ny-2,Math.floor(y));
        const u=x-j,v=y-k,scale=Math.sqrt(mx*mz);
        for(let c=0;c<2;c++) {
            const l=2*(k*nx+j)+c,h=l+2*nx;
            out[2*i+c]=scale*((1-v)*((1-u)*field[l]+u*field[l+2])+
                v*((1-u)*field[h]+u*field[h+2]));
        }
    }
    second.field=out;
    return true;
}
