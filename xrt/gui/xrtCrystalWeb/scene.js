import {Mesh} from './renderer.js';

const ink=[.12,.22,.35,.86], water=[.035,.46,.48,.9], sky=[.22,.39,.83,.9];
const orange=[.94,.34,.07,1], white=[1,1,1,.92];
const fade=(color,a)=>[color[0],color[1],color[2],a];
const mix=(a,b,u)=>a+u*(b-a);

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
    const {strain:{c1,c2,c3,invR,invS},thickness:t,phi,left,right,meridian:entry,sagittal}=m;
    // Frame the physical wafer, independently of the shape of the TT fan.
    const rx=m.sizeY/2, ry=m.sizeX/2;
    const ax=-rx, bx=rx;
    const zScale=view.trueScale ? 1 : .72*Math.max(rx,ry)/t;
    const size=Math.max(rx,ry,t,.5*t*t/Math.max(rx,ry));
    const k=Math.max(Math.abs(invR),Math.abs(invS));
    // A bounded gain keeps depth layers ordered even at the end stops.
    // Keep the displayed curvature monotone as a slider moves.
    const amp=view.bend && k ?
        Math.max(1,.48/(size*(k+0.6e-6)*Math.max(1,zScale))) : 1;
    const sp=Math.sin(phi),cp=Math.cos(phi);
    const ca=Math.cos(view.az),sa=Math.sin(view.az),ce=Math.cos(view.el),se=Math.sin(view.el);
    const camera=view.perspective ? 1/(3.4*Math.hypot(rx,ry,.5*t*zScale)) : 0;
    const scale=view.zoom*(camera ? .91 : 1)*framingScale(W,H,rx,ry,t*zScale);
    // The orientation guide uses the view basis at the centre of the wafer.
    function direction(x,y,z) {
        return [x*ca+y*sa,(x*sa-y*ca)*se-z*ce];
    }
    function project(x,y,z) {
        z=(z+.5*t)*zScale;
        const [u,v]=direction(x,y,z);
        const w=1-camera*((x*sa-y*ca)*ce+z*se);
        return [W/2+scale*u/w,H*.53+scale*v/w,w];
    }
    // Local x is meridional, y sagittal and z outward. Mirror the
    // displacement derivatives used in BentLaue2D.local_n_depth.
    function deformed(x,y,d) {
        return [x+amp*d*(x*invR+.5*c2*d),y+amp*d*(y*invS+.5*c3*d),
            -d+.5*amp*(x*x*invR+y*y*invS+d*d*c1)];
    }
    const at=(x,y,d)=>project(...deformed(x,y,d));
    const near=-ca*ce>camera*sagittal?1:-1;
    function edge(a,b,color,width) {
        let prev=at(...a);
        for(let i=1;i<=20;i++) {
            const p=at(...a.map((u,j)=>mix(u,b[j],i/20)));
            mesh.line(prev,p,color,width);
            prev=p;
        }
    }
    function outline(y,front) {
        const color=fade(ink,front ? .59 : .27);
        for (const d of [0,t]) {
            edge([ax,y,d],[bx,y,d],color,1.3);
            for(const x of [ax,bx])edge([x,sagittal,d],[x,y,d],color,1.2);
        }
        for(const x of [ax,bx])edge([x,y,0],[x,y,t],color,1.2);
    }
    // sp*x - cp*depth = const. Clip each representative (hkl) plane
    // to the plate. Parameterize near-horizontal Bragg planes by x.
    const planes=[];
    const cx=-.5*t*cp, half=Math.abs(sp)*rx+.5*t*Math.abs(cp);
    for(let i=-3;i<=3;i++) {
        const b=cx+i*half/4;
        let lo=ax, hi=bx;
        if (Math.abs(cp)>1e-8 && Math.abs(sp)>1e-8) {
            const x0=b/sp, x1=(b+t*cp)/sp;
            lo=Math.max(ax,Math.min(x0,x1)); hi=Math.min(bx,Math.max(x0,x1));
        }
        const xy=Math.abs(cp)<1e-8 ? u=>[b/sp,u*t] :
            u=>{const x=mix(lo,hi,u);return [x,(sp*x-b)/cp];};
        planes.push({xy,color:i%2?sky:water});
    }
    if(sa*ce*sp+cp*se<0)planes.reverse();
    function lattice(y,front) {
        if(!view.planes || y===sagittal)return;
        // Keep the grid tied to the wafer as the section cuts through it.
        const columns=[{coord:sagittal,grid:false}];
        for(let j=-8;j<=8;j++) {
            const coord=j*y/8;
            if((coord-sagittal)*y>0)columns.push({coord,grid:j%2===0});
        }
        for(const {xy,color} of planes) {
            const fill=fade(color,front ? .105 : .19);
            const fine=fade(color,front ? .20 : .32);
            let last;
            for(let i=0;i<=12;i++){
                const [x,d]=xy(i/12);
                const row=[];
                for(let j=0;j<columns.length;j++) {
                    const {coord,grid}=columns[j];
                    const p=at(x,coord,d);
                    row.push(p);
                    if(j&&i)mesh.quad(last[j-1],last[j],p,row[j-1],fill);
                    if(j&&i%3===0)mesh.line(row[j-1],p,fine);
                    if(i&&grid)mesh.line(last[j],p,coord===y?fade(color,.56):fine);
                    if(i%3===0&&grid&&view.dots)mesh.dot(p,1.9,fade(color,front ? .78 : .62));
                }
                last=row;
            }
        }
    }
    outline(-near*ry,false);
    lattice(-near*ry,false);
    // Clip the drawn section at both ends without stretching its UVs.
    const startX=Math.max(ax,entry+left), endX=Math.min(bx,entry+right);
    const pos=(u,v)=>{
        const x=mix(startX,endX,u);
        return [...at(x,sagittal,v*t),Math.max(0,(x-entry-left)/(right-left)),v];
    };
    const field=[.19,+view.log,0,1];
    for(let j=0;j<16;j++) {
        let a=pos(0,j/16),b=pos(0,(j+1)/16);
        for(let i=1;i<=28;i++){
            const c=pos(i/28,j/16),d=pos(i/28,(j+1)/16);
            mesh.quad(a,c,d,b,field);
            a=c;b=d;
        }
    }
    for(const x of [startX,endX])edge([x,sagittal,0],[x,sagittal,t],fade(ink,.5),1);
    for(const z of [0,t])edge([startX,sagittal,z],[endX,sagittal,z],ink,1.5);
    if(view.planes)for(const {xy} of planes) {
        for(let j=0;j<48;j++) {
            const [x,d]=xy(j/48),[X,D]=xy((j+1)/48);
            if(x>=startX&&X<=endX&&j%3!==2)
                mesh.line(at(x,sagittal,d),at(X,sagittal,D),fade(white,.76),1.3);
        }
    }
    lattice(near*ry,true);
    outline(near*ry,true);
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
            arrow((sp-u*cp)*zScale,-v*cp*zScale,cp+u*sp,water);
        }
    }
    // Moving the entry point translates the incident ray without rocking it.
    // Magnifying the bend must not change the beam's direction.
    const start=deformed(entry,sagittal,0);
    const dot=project(...start);
    const angle=Math.atan2(zScale*Math.sin(m.incidence),-Math.cos(m.incidence));
    const ext=Math.min(.17*H/Math.max(.25,Math.sin(angle)),.2*W);
    const from=project(start[0]+ext/scale*Math.cos(angle),start[1],
        start[2]+ext/scale*Math.sin(angle)/zScale);
    mesh.arrow(from,dot,orange,10);
    mesh.dot(dot,5.5,white);
    mesh.dot(dot,3.8,orange);
    // X × Y = Z. Local pyTTE (x,y) = (along*Y, -along*X).
    const axes={
        Z: direction(0,0,1),
        X: direction(0,-m.along,0),
        Y: direction(m.along,0,0)
    };
    return {data:mesh.array,amp,zScale,axes,dot,clipped:startX>entry+left||endX<entry+right};
}
