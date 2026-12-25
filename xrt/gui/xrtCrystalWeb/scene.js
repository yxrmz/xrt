import {Mesh} from './renderer.js';
import {localNormal,sectionCorners,sectionPoint} from './model.js';
import {rayOffset} from './outgoing.js';

const ink=[.12,.22,.35,.86], water=[.035,.46,.48,.9], sky=[.22,.39,.83,.9];
const orange=[.94,.34,.07,1], white=[1,1,1,.92];
const fade=(color,a)=>[color[0],color[1],color[2],a];
const mix=(a,b,u)=>a+u*(b-a);
const between=(a,b,u)=>a.map((v,i)=>mix(v,b[i],u));

// Interpolate in material coordinates, including any attached field UVs.
function clip(polygon, distance) {
    const out=[];
    let a=polygon.at(-1);
    if(!a)return out;
    let da=distance(a);
    for(const b of polygon) {
        const db=distance(b);
        if(da*db<0)out.push(between(a,b,da/(da-db)));
        if(db>=0)out.push(b);
        a=b; da=db;
    }
    return out;
}

export const homeView=Object.freeze({az:.59,el:.36,zoom:1});
const homeCos=Math.cos(homeView.az),homeSin=Math.sin(homeView.az);

// Fit the wafer at the home orientation. Orbiting changes only the view
// basis and perspective depth, even when the wafer turns edge-on.
function framingScale(width,height,rx,ry,depth) {
    const span=2*(homeCos*rx+homeSin*ry);
    const rise=1.4*depth*Math.cos(homeView.el)+2*Math.sin(homeView.el)*(homeSin*rx+homeCos*ry);
    return Math.min(.88*width/span,.78*height/rise);
}

// Build the cut in material coordinates before applying u. The TT section
// is carried by the same tessellation, so its intersections survive bending.
export function scene(canvas,m,view) {
    const W=canvas.clientWidth, H=canvas.clientHeight;
    const mesh=new Mesh(W,H,view.log);
    const {strain:{c1,c2,c3,invR,invS},thickness:t,phi,meridian:entry,sagittal}=m;
    // Frame the physical wafer, independently of the shape of the TT fan.
    const rx=m.sizeY/2, ry=m.sizeX/2;
    const ax=-rx, bx=rx;
    const bounds=[p=>rx+p[0],p=>rx-p[0],p=>ry+p[1],p=>ry-p[1]];
    const zScale=view.trueScale ? 1 : .72*Math.max(rx,ry)/t;
    const size=Math.max(rx,ry,t,.5*t*t/Math.max(rx,ry));
    const k=Math.max(Math.abs(invR),Math.abs(invS));
    // A bounded gain keeps depth layers ordered even at the end stops.
    // Keep the displayed curvature monotone as a slider moves.
    const amp=view.bend && k ?
        Math.max(1,.48/(size*(k+0.6e-6)*Math.max(1,zScale))) : 1;
    const [hx,hy,cp]=m.normal, sp=Math.sin(phi);
    const turn=m.surfaceAzimuth*Math.PI/180, cs=Math.cos(turn),ss=Math.sin(turn);
    const ca=Math.cos(view.az),sa=Math.sin(view.az),ce=Math.cos(view.el),se=Math.sin(view.el);
    const bundle=view.bundle;
    let radius=Math.hypot(rx,ry,.5*t*zScale);
    let scale=view.zoom*(view.perspective ? .91 : 1)*framingScale(W,H,rx,ry,t*zScale);
    let centerX=W/2,centerY=H*.53;
    // The orientation guide uses the view basis at the centre of the wafer.
    function direction(x,y,z) {
        return [x*ca+y*sa,(x*sa-y*ca)*se-z*ce];
    }
    function project(x,y,z) {
        z=(z+.5*t)*zScale;
        const [u,v]=direction(x,y,z);
        const w=1-camera*((x*sa-y*ca)*ce+z*se);
        return [centerX+scale*u/w,centerY+scale*v/w,w];
    }
    // Local x is meridional, y sagittal and z outward. Mirror the
    // displacement derivatives used in BentLaue2D.local_n_depth.
    function deformed(x,y,d) {
        return [x+amp*d*(x*invR+.5*c2*d),y+amp*d*(y*invS+.5*c3*d),
            -d+.5*amp*(x*x*invR+y*y*invS+d*d*c1)];
    }
    const at=(x,y,d)=>project(...deformed(x,y,d));
    // Anchor rays on the displayed mesh, but compute directions in the
    // physical frame. Never use the exaggerated bend to rotate the beam.
    // Project the exit window onto a plane normal to the carrier. Apply
    // the same axial compression to the screen and to the displayed rays.
    const screen=view.screen;
    let center,anchor;
    const screenCorners=[];
    if(screen) {
        const {chief,sag,mer,depth}=m.frame;
        anchor=sectionPoint(m,m.center+m.drift*depth,depth);
        center=deformed(...anchor).map((v,i)=>v+chief[i]*view.distance*1e6/view.gain);
        const [l,r,lo,hi]=screen.plane;
        for(const [s,u] of [[l,hi],[r,hi],[r,lo],[l,lo]]) {
            const point=center.map((v,i)=>v+s*sag[i]+u*mer[i]);
            screenCorners.push(point);
            radius=Math.max(radius,Math.hypot(point[0],point[1],(point[2]+t*.5)*zScale));
        }
    }
    const rays=(bundle?.rays ?? []).map(ray=>{
        const from=deformed(...ray.origin);
        const {chief}=bundle;
        const delta=rayOffset(chief,ray.slope,view.distance,view.gain);
        let end=from.map((v,i)=>v+delta[i]);
        if(screen) {
            const offset=ray.origin.map((v,i)=>v-anchor[i]);
            const axial=offset[0]*chief[0]+offset[1]*chief[1];
            end=center.map((v,i)=>v+offset[i]-axial*chief[i]+ray.slope[i]*view.distance);
        }
        radius=Math.max(radius,Math.hypot(end[0],end[1],(end[2]+t*.5)*zScale));
        return {from,end,ray};
    });
    const camera=view.perspective ? 1/(3.4*radius) : 0;
    if(rays.length || screen) {
        // Fit the wafer and all outgoing tips before applying user zoom.
        centerX=centerY=0;
        scale=1;
        const points=rays.flatMap(({from,end})=>[project(...from),project(...end)]);
        for(const corner of screenCorners)points.push(project(...corner));
        for(const x of [ax,0,bx])for(const y of [-ry,0,ry])
            for(const d of [0,t])points.push(at(x,y,d));
        const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
        const x0=Math.min(...xs),x1=Math.max(...xs),y0=Math.min(...ys),y1=Math.max(...ys);
        scale=view.zoom*Math.min(.83*W/(x1-x0),.73*H/(y1-y0));
        centerX=.5*W-.5*scale*(x0+x1);
        centerY=.53*H-.5*scale*(y0+y1);
    }
    // Split the translucent lattice at the tilted diffraction plane.
    const {ex,ey,skew}=m;
    const acrossSlice=m.sliceR ?? 0;
    const side=([x,y,d])=>ex*(y-sagittal)-ey*(x-entry)-skew*d-acrossSlice;
    const near=-(ey*sa+ex*ca)*ce+skew*se/zScale >
        camera*(ex*sagittal-ey*entry+.5*skew*t+acrossSlice) ? 1 : -1;
    function polygon(points,color,texture=false) {
        const p=points.map(([x,y,d,u,v])=>texture ? [...at(x,y,d),u,v] : at(x,y,d));
        for(let i=2;i<p.length;i++)mesh.tri(p[0],p[i-1],p[i],color);
    }
    function edge(a,b,color,width) {
        let prev=at(...a);
        for(let i=1;i<=20;i++) {
            const p=at(...a.map((u,j)=>mix(u,b[j],i/20)));
            mesh.line(prev,p,color,width);
            prev=p;
        }
    }
    function clippedEdge(a,b,cuts,draw) {
        for(const dist of cuts) {
            const da=dist(a), db=dist(b);
            if(da<0 && db<0)return;
            if(da<0)a=between(a,b,da/(da-db));
            else if(db<0)b=between(a,b,da/(da-db));
        }
        draw(a,b);
    }
    function outline(front,dist) {
        const color=fade(ink,front ? .59 : .27);
        const border=(a,b)=>edge(a,b,color,1.2);
        for(const y of [-ry,ry]) {
            for(const d of [0,t])clippedEdge([ax,y,d],[bx,y,d],[dist],border);
            for(const x of [ax,bx])clippedEdge([x,y,0],[x,y,t],[dist],border);
        }
        for(const x of [ax,bx])for(const d of [0,t])
            clippedEdge([x,-ry,d],[x,ry,d],[dist],border);
    }
    // Build the sheets in the frame of the cut, then clip their rotated
    // grids to the fixed rectangular wafer. Here s = cs*x + ss*y.
    const planes=[];
    const span=Math.abs(cs)*rx+Math.abs(ss)*ry;
    const across=Math.abs(ss)*rx+Math.abs(cs)*ry;
    const cx=-.5*t*cp, half=Math.abs(sp)*span+.5*t*Math.abs(cp);
    for(let i=-3;i<=3;i++) {
        const b=cx+i*half/4;
        let lo=-span, hi=span;
        if (Math.abs(cp)>1e-8 && Math.abs(sp)>1e-8) {
            const x0=b/sp, x1=(b+t*cp)/sp;
            lo=Math.max(lo,Math.min(x0,x1)); hi=Math.min(hi,Math.max(x0,x1));
        }
        const xy=Math.abs(cp)<1e-8 ? u=>[b/sp,u*t] :
            u=>{const x=mix(lo,hi,u);return [x,(sp*x-b)/cp];};
        planes.push({xy,b,color:i%2?sky:water});
    }
    if((sa*hx-ca*hy)*ce+cp*se/zScale<0)planes.reverse();
    function lattice(front) {
        const dist=p=>(front?near:-near)*side(p);
        outline(front,dist);
        if(!view.planes)return;
        const cuts=m.surfaceAzimuth ? [dist,...bounds] : [dist];
        for(const {xy,color} of planes) {
            const fill=fade(color,front ? .105 : .19);
            const fine=fade(color,front ? .20 : .32);
            const line=(a,b)=>mesh.line(at(...a),at(...b),fine);
            let last;
            for(let i=0;i<=12;i++) {
                const [s,d]=xy(i/12), row=[];
                for(let j=0;j<=16;j++) {
                    const q=(j-8)*across/8;
                    const p=[cs*s-ss*q,ss*s+cs*q,d];
                    row.push(p);
                    if(j&&i)polygon(cuts.reduce(clip,[last[j-1],last[j],p,row[j-1]]),fill);
                    if(j&&i%3===0)clippedEdge(row[j-1],p,cuts,line);
                    if(j%2===0) {
                        if(i)clippedEdge(last[j],p,cuts,line);
                        if(i%3===0 && view.dots && dist(p)>0 && bounds.every(test=>test(p)>=-1e-9))
                            mesh.dot(at(...p),1.9,fade(color,front ? .78 : .62));
                    }
                }
                last=row;
            }
        }
    }
    lattice(false);
    // The field is a parallelogram in the wafer. Clip it against all
    // four side faces without stretching the map or its exit profile.
    // Draw the two halves of the depth slice on opposite sides of the
    // longitudinal cut. Both are tessellated in the deformed wafer frame.
    let planeClipped=false;
    function plane(front,exit=false) {
        if(!m.grid3d)return;
        const depth=exit?bundle.depth:m.sliceZ;
        if(!exit && view.exitMap && depth===bundle.depth)return;
        const edgeR=(front ? near : -near)*m.rExtent;
        const atR=(s,r)=>sectionPoint(m,s,depth,r);
        const ends=[atR(m.left,acrossSlice),atR(m.right,acrossSlice),
                    atR(m.right,edgeR),atR(m.left,edgeR)];
        const cuts=bounds.filter(test=>ends.some(p=>test(p)<0));
        planeClipped ||= cuts.length>0;
        const color=[.17,+view.log,exit?2:1,1];
        let last;
        for(let j=0;j<=8;j++) {
            const r=mix(acrossSlice,edgeR,j/8);
            const row=[];
            for(let i=0;i<=28;i++) {
                const u=i/28, v=.5+.5*m.along*r/m.rExtent;
                row.push([...atR(mix(m.left,m.right,u),r),u,v]);
                if(i && j)polygon(cuts.reduce(clip,[last[i-1],last[i],row[i],row[i-1]]),color,true);
            }
            last=row;
        }
        if(exit)return;
        const border=cuts.reduce(clip,ends);
        for(let i=0;i<border.length;i++)edge(border[i],border[(i+1)%border.length],fade(ink,.52),1);
    }
    plane(false);
    const corners=sectionCorners(m,acrossSlice);
    const [a,b,c,d]=corners;
    const cuts=bounds.filter(test=>corners.some(p=>test(p)<0));
    const inside=points=>cuts.reduce(clip,points);
    const border=inside(corners);
    const field=[.19,+view.log,0,1];
    for(let j=0;j<16;j++) {
        let last;
        for(let i=0;i<=28;i++) {
            const u=i/28;
            const top=between(a,b,u), bottom=between(d,c,u);
            const column=[j/16,(j+1)/16].map(v=>[...between(top,bottom,v),u,v]);
            if(i)polygon(inside([last[0],column[0],column[1],last[1]]),field,true);
            last=column;
        }
    }
    for(let i=0;i<border.length;i++)
        edge(border[i],border[(i+1)%border.length],fade(ink,.7),1.2);
    // A lattice trace is the intersection of H.r = b with the cut polygon.
    if(view.planes)for(const {b:level} of planes) {
        const offset=([x,y,d])=>hx*x+hy*y-cp*d-level;
        const hits=[];
        for(let i=0;i<border.length;i++) {
            const p=border[i],q=border[(i+1)%border.length];
            const u=offset(p),v=offset(q);
            if(u===0)hits.push(p);
            if(u*v<0)hits.push(between(p,q,u/(u-v)));
        }
        if(hits.length===2) {
            const sample=u=>at(...between(hits[0],hits[1],u));
            for(let j=0;j<16;j++)
                mesh.line(sample(j/16),sample((j+.6)/16),fade(white,.76),1.3);
        }
    }
    plane(true);
    lattice(true);
    if(view.normals) {
        for(let i=0;i<=4;i++)for(let j=-1;j<=1;j++) {
            const x=mix(ax,bx,.1+.2*i),y=.8*ry*j;
            const p=deformed(x,y,0), l=Math.max(rx,ry)*.13;
            const arrow=(a,b,c,color)=>{
                const d=l/Math.hypot(a,b,c);
                mesh.arrow(project(...p),project(p[0]+a*d,p[1]+b*d,p[2]+c*d/zScale),color,5);
            };
            const u=amp*x*invR,v=amp*y*invS;
            arrow(-u*zScale,-v*zScale,1,sky);
            const [a,b,c]=localNormal(m.normal,u,v);
            arrow(a*zScale,b*zScale,c,water);
        }
    }
    // Moving the entry point translates the incident ray without rocking it.
    // Magnifying the bend must not change the beam's direction.
    const start=deformed(entry,sagittal,0);
    const dot=project(...start);
    const [kx,ky,kz]=m.beam;
    const norm=Math.hypot(kx,ky,zScale*kz);
    const ext=Math.min(.17*H/Math.max(.25,-zScale*kz/norm),.2*W)/(scale*norm);
    const from=project(start[0]-ext*kx,start[1]-ext*ky,start[2]-ext*kz);
    mesh.arrow(from,dot,orange,10);
    mesh.dot(dot,5.5,white);
    mesh.dot(dot,3.8,orange);
    if(view.exitMap) {
        plane(false,true);
        plane(true,true);
    }
    for(const {from,end,ray} of rays) {
        const start=project(...from), tip=project(...end);
        // A fourth-root display keeps weak branches visible on a light background.
        const a=.18+.78*Math.sqrt(Math.sqrt(ray.weight));
        const colors=view.exitMap;
        const offset=4*ray.p;
        const color=colors ? [0,0,0,a] : [.03,.42,.65,a];
        if(colors)for(let i=0;i<3;i++)color[i]=colors[offset+i]/310;
        mesh.line(start,tip,color,.85+a);
        mesh.dot(tip,1.7,color);
    }
    if(screen) {
        const quad=screenCorners.map((p,i)=>[...project(...p),+(i===1||i===2),+(i>=2)]);
        mesh.quad(...quad,[1,0,3,1]);
        for(let i=0;i<4;i++)mesh.line(quad[i],quad[(i+1)%4],ink,1.2);
    }
    // X × Y = Z. Local pyTTE (x,y) = (along*Y, -along*X).
    const axes={
        Z: direction(0,0,1),
        X: direction(0,-m.along,0),
        Y: direction(m.along,0,0)
    };
    return {data:mesh.array,amp,zScale,axes,dot,clipped:cuts.length>0 || planeClipped};
}
