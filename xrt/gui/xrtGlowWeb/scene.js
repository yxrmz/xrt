import {optics} from './simulation.js';
import {hardware,stride} from './optics.js';

const globalAxes=[[1,0,0],[0,1,0],[0,0,1]];
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const unit=v=>{const length=Math.hypot(...v);return v.map(x=>x/length);};

export function assembly(model,materials) {
    const vertices=[],parts=[];
    const mesh=hardware(vertices,materials);
    for(const part of model.parts) {
        parts.push({name:part.name,start:vertices.length/stride});
        mesh.component(part);
    }
    const lo=[Infinity,Infinity,Infinity],hi=lo.map(v=>-v);
    for(let i=0;i<vertices.length;i+=stride) for(let j=0;j<3;j++) {
        lo[j]=Math.min(lo[j],vertices[i+j]);
        hi[j]=Math.max(hi[j],vertices[i+j]);
    }
    // Center before converting to f32. Preserve the real mechanical aspect.
    const center=lo.map((a,i)=>(a+hi[i])/2);
    const spans=hi.map((b,i)=>b-lo[i]);
    const unit=6000/Math.max(...spans);
    for(let i=0;i<vertices.length;i+=stride) for(let j=0;j<3;j++)
        vertices[i+j]=(vertices[i+j]-center[j])*unit;
    const targets={};
    for(const [name,target] of Object.entries(model.targets)) {
        targets[name]={...target,center:target.center.map((v,i)=>(v-center[i])*unit)};
    }
    return {data:new Float32Array(vertices),solidCount:vertices.length/stride,
        scale:[1,1,1],size:spans.map(v=>v*unit),parts,targets,azimuth:model.azimuth};
}

// Optical faces, footprint UVs and rays share one display transform.
export function geometry(p,maps,materials) {
    const m=optics(p);
    // Keep exaggeration fixed during pitch edits so deflection remains visible.
    const [sx,sy,sz]=[990/p.halfX,6000/p.mirrorY,(p.slitY?90:3)*6000/p.mirrorY];
    const end=(m[7]+m[12])*sy, high=m[13]*sz, slit=p.slitY*sy;
    const labels=[[0,0,0],[0,slit,0],[0,6000,0],[0,end,high]];
    const data=[];
    function quad(a,b,c,d,color,kind=-1,uv=[[0,0],[0,0],[0,0],[0,0]]) {
        const pts=[a,b,c,d];
        for (const i of [0,1,2,0,2,3]) data.push(...pts[i],...color,...uv[i],kind,0,0,0,0);
    }
    function shade(c,f) { return [c[0]*f,c[1]*f,c[2]*f,c[3]]; }
    const steel=[.37,.49,.64,1], bright=[.64,.78,.91,1], dark=[.16,.23,.32,1];
    const gold=[1,.63,.14,1];
    const grid=[[-14,-14],[14,-14],[14,14],[-14,14]];
    quad(...grid.map(([x,y])=>[x*640,y*640,-950]),[0,0,0,1],-2,grid);

    const parts=[];
    const mark=name=>parts.push({name,start:data.length/stride});
    mark('Source');
    // Concentric machined rings around the geometric source.
    function ring(y0,y1,r0,r1,color) {
        const pt=(i,r,y)=>[r*Math.cos(i*Math.PI/32),y,r*Math.sin(i*Math.PI/32)];
        for(let i=0;i<64;i++) {
            const f=y0===y1 ? 1 : .72+.26*Math.sin(i*Math.PI/32)+.13*Math.cos(i*Math.PI/16);
            quad(pt(i,r0,y0),pt(i+1,r0,y0),pt(i+1,r1,y1),pt(i,r1,y1),shade(color,f));
        }
    }
    ring(-510,-420,265,360,dark);
    ring(-420,-70,360,360,steel);
    ring(-70,0,360,320,bright);
    ring(0,0,320,252,steel);
    ring(1,1,252,220,gold);
    ring(0,0,220,0,dark);
    ring(2,2,110,0,[1,.92,.58,1]);
    ring(-510,-510,265,0,dark);
    ring(-512,-512,224,178,bright);
    ring(-514,-514,152,120,gold);
    ring(-516,-516,74,0,[1,.91,.65,1]);
    for(const y of [-390,-302,-214,-126]) ring(y,y+35,367,367,dark);

    hardware(data,materials,[sx,sy,sz]).beamline(p,m,maps,mark);
    const solidCount=data.length/stride;
    // Split along the centreline so the crossing transparent sheets can be
    // drawn back to front. The inspector uses independent transverse scales.
    for (const inspect of [false,true]) {
        for (const k of [4,5]) for(const t0 of [0,.5]) {
            const uv=[[0,t0],[1,t0],[1,t0+.5],[0,t0+.5]];
            const points=uv.map(([u,t])=>{
                const a=2*t-1;
                if(inspect) return [k===4?a*1350:0,8000*u,k===5?a*1350:0];
                return [k===4?a*maps[17]*sx:0,6000+1.25*u*(end-6000),
                        1.25*u*high+(k===5?a*maps[21]*sz:0)];
            });
            quad(...points,[1,1,1,1],k,uv);
        }
    }
    const screenHalf=limits=>limits?Math.max(...limits.map(Math.abs)):Math.max(maps[12],maps[13]);
    const blade=p.aperture.apertureBladeWidth??5;
    const extents=[[370,520,370],[(m[4]+blade)*sx,sy,(m[5]+blade)*sz],
        [p.halfX*sx,p.halfY*sy,(p.halfY*m[8]+p.thickness)*sz],
        [screenHalf(p.screenX)*sx,0,screenHalf(p.screenZ)*sz]];
    // Centers use mesh coordinates. Orientations and beam directions must
    // remain in physical space until the user-selected scales are applied.
    const targets={Source:{center:labels[0],axes:globalAxes,beam:globalAxes[1]}};
    if(p.slitY) targets.Slit={center:labels[1],axes:globalAxes,beam:globalAxes[1]};
    const f=p.flip,s=m[8],c=m[9];
    targets['Toroidal mirror']={center:labels[2],beam:[0,m[12],m[13]],
        axes:[[f,0,0],[0,c,f*s],[0,-s,f*c]]};
    targets.Screen={center:labels[3],axes:globalAxes};
    return {data:new Float32Array(data),scale:[sx,sy,sz],labels,solidCount,extents,parts,targets,
        elevation:p.slitY ? .33 : p.flip*.53};
}

const causticTargets={Mirror:{center:[0,0,0]},Screen:{center:[0,6400,0]}};
export function targetsFor(scene,inspecting) {
    return inspecting?causticTargets:scene.targets;
}

function center(scene,inspecting,name) {
    if(name) return targetsFor(scene,inspecting)[name].center;
    if(inspecting) return [0,4000,0];
    return scene.size?[0,0,0]:scene.labels[3].map(v=>v/2);
}

export function centerView(view,name,mode='center') {
    view.target=name;
    view.dx=view.dy=0;
    // Center here preserves the active frame, even when owned by another OE.
    if(mode!=='center') {
        view.reference=mode==='global'?'':name;
        view.mode=mode;
    }
}

function orientation(scene,view) {
    if(!view.reference) return globalAxes;
    const target=scene.targets[view.reference];
    const a=scene.azimuth||0,c=Math.cos(a),s=Math.sin(a);
    const axes=view.mode==='beamGlobal'?[[c,-s,0],[s,c,0],[0,0,1]]:target.axes.map(unit);
    if(view.mode==='local') return axes;
    // Shortest rotation from the chosen +Y to the next element's center,
    // equivalent to Glow's QQuaternion.rotationTo. Keep the transverse roll.
    const [x,y,z]=axes,b=unit(target.beam);
    const denom=1+dot(y,b);
    if(denom<1e-12) return [x,b,z.map(v=>-v)];
    function turn(v) {
        const k=dot(v,b)/denom;
        return v.map((t,i)=>t-k*(y[i]+b[i]));
    }
    return [turn(x),b,turn(z)];
}

function corners(origin,half,visit) {
    for(let i=0;i<8;i++)
        visit(origin.map((v,j)=>v+((i>>j)&1?1:-1)*half[j]));
}

// Store the bounds in the starting camera frame only on scene load or Fit.
// Rotation never refits the model, including when it turns end-on.
function frame(scene,factors,inspecting,az,el,width,height) {
    const pivot=center(scene,inspecting);
    const gain=inspecting||scene.size?[1,1,1]:factors;
    const a=Math.sin(az),b=Math.cos(az),c=Math.sin(el),d=Math.cos(el);
    const bounds=[];
    function include(pt) {
        const [x,y,z]=pt.map((v,i)=>(v-pivot[i])*gain[i]);
        const forward=b*x+a*y;
        bounds.push([Math.abs(b*y-a*x),Math.abs(d*z-c*forward),d*forward+c*z]);
    }
    if(scene.size) corners(pivot,scene.size.map(v=>v/2),include);
    else if(inspecting) {
        corners(pivot,[1350,4000,0],include);
        corners(pivot,[0,4000,1350],include);
    } else {
        scene.labels.forEach((pt,i)=>{
            if(pt && (i!==1 || pt[1])) corners(pt,scene.extents?.[i]||[0,0,0],include);
        });
    }
    return {az,el,width,height,bounds,zoom:1,dx:0,dy:0,target:'',reference:'',mode:'global'};
}

export function home(scene,factors,inspecting) {
    if(scene.size) {
        const [x,y,z]=scene.size;
        // A low angle exposes the supports under the moving platform.
        const az=y>2*x ? -.61 : -.38,el=y>2*x ? .32 : .17;
        const c=Math.cos(az),s=-Math.sin(az);
        return frame(scene,factors,inspecting,az,el,(x*s+y*c)*1.12,
            ((x*c+y*s)*Math.sin(el)+z*Math.cos(el))*1.12);
    }
    const az=inspecting ? -.75 : -.61, el=inspecting ? .49 : (scene.elevation??.33);
    const [kx,ky,kz]=factors;
    const [,end,z]=scene.labels[3];
    const a=Math.abs(Math.sin(az)),b=Math.cos(az),c=Math.abs(Math.sin(el)),d=Math.cos(el);
    const width=inspecting ? b*8000+2050 : b*ky*(end+850)+a*kx*2050;
    const height=inspecting ? a*c*8000+2800 :
        b*c*kx*2050+a*c*ky*(end+850)+d*kz*(Math.abs(z)+1300);
    return frame(scene,factors,inspecting,az,el,width,height);
}

export function orbit(view,dx,dy,height) {
    // xrtGlWidget.mouseMoveEvent uses 120° per normalized viewport unit.
    // aspect * (2 dx / width) = 2 dx / height. Browser Y points down.
    const step=(240*Math.PI/180)/height;
    const az=view.az-dx*step;
    view.az=az-2*Math.PI*Math.floor((az+Math.PI)/(2*Math.PI));
    view.el=Math.max(-Math.PI/2,Math.min(Math.PI/2,view.el+dy*step));
}

export function camera(scene,view,w,h,inspecting,factors,perspective=true) {
    const {az,el,dx,dy,zoom,width,height}=view;
    const a=Math.sin(az),b=Math.cos(az),c=Math.sin(el),d=Math.cos(el);
    const pivot=center(scene,inspecting,view.target);
    const [kx,ky,kz]=inspecting||scene.size?[1,1,1]:factors;
    // Glow's 60 degree vertical field of view. Fit the nearer corners too,
    // and use the same magnification at the pivot in either projection.
    const focal=.5*h/Math.tan(Math.PI/6);
    const fitX=focal/Math.max(1,(w-50)/2),fitY=focal/Math.max(1,(h-96)/2);
    let distance=Math.max(width*fitX,height*fitY)/2;
    for(const [x,y,z] of view.bounds)
        distance=Math.max(distance,z+Math.max(x*fitX,y*fitY),1.2*Math.hypot(x,y,z));
    const scale=zoom*focal/distance;
    const inv=perspective?1/distance:0;
    const gain=[kx,ky,kz];
    const axes=orientation(scene,view);
    // The mesh already includes its initial exaggeration S. Undo S, change
    // physical frame, then scale along the new axes. This is essential at
    // grazing incidence where Z can be magnified hundreds of times.
    const initial=scene.scale||[1,1,1];
    const model=axes.map((axis,i)=>axis.map((v,j)=>v*gain[i]*initial[i]/initial[j]));
    function row(x,y,z,f,offset) {
        const r=[0,1,2].map(j=>(x*model[0][j]+y*model[1][j]+z*model[2][j])*f);
        return [...r,offset-dot(r,pivot)];
    }
    const clipW=row(b*d,a*d,c,-inv,1);
    const eye=[b*d,a*d,c].map((v,i)=>v+dot(model[i],pivot)*inv);
    eye.push(inv);
    // Center the reference grid along the line, below the lowest element
    // in the active frame. Re-centering the camera alone leaves it fixed.
    let gridOrigin=[0,0,0];
    if(!scene.size&&!inspecting) {
        const mid=center(scene,false);
        const height=p=>dot(axes[2],p.map((x,i)=>x/initial[i]));
        const dz=Math.min(...scene.labels.filter(Boolean).map(height))-height(mid);
        gridOrigin=mid.map((x,i)=>x+dz*axes[2][i]*initial[i]);
    }
    // Pan after the perspective divide so dragging moves all depths equally.
    const pan=(r,offset)=>r.map((v,i)=>v+offset*clipW[i]);
    const right=pan(row(-a,b,0,scale*2/w,0),2*dx/w);
    const up=pan(row(-b*c,-a*c,d,scale*2/h,0),-2*dy/h);
    // WebGPU depth is [0,w]. Perspective uses an infinite far plane.
    const near=.05;
    const depth=perspective?row(b*d,a*d,c,-inv,1-near):
        row(b*d,a*d,c,-1/(60000*Math.max(kx,ky,kz)),.5);
    function project(pt) {
        const q=dot(clipW,pt)+clipW[3];
        if(q<near)return null;
        return [(1+(dot(right,pt)+right[3])/q)*w/2,(1-(dot(up,pt)+up[3])/q)*h/2,
            (dot(depth,pt)+depth[3])/q];
    }
    function verticalExtent(pt,half,y) {
        let lift=0;
        corners(pt,half,corner=>{
            const p=project(corner);
            if(p)lift=Math.max(lift,Math.abs(p[1]-y));
        });
        return lift;
    }
    return {right,up,depth,clipW,eye,project,verticalExtent,gain,axes,gridOrigin};
}
