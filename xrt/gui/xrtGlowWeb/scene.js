import {optics} from './simulation.js';

// Instrument housings are schematic. All optical faces, footprint UVs and
// ray endpoints use the same exaggerated world coordinates.
export function geometry(p,maps) {
    const m=optics(p);
    // Keep exaggeration fixed during pitch edits so deflection remains visible.
    const [sx,sy,sz]=[990/p.halfX,6000/p.mirrorY,(p.slitY?90:3)*6000/p.mirrorY];
    const end=(m[7]+m[12])*sy, high=m[13]*sz, slit=p.slitY*sy;
    const labels=[[0,0,0],[0,slit,0],[0,6000,0],[0,end,high]];
    const data=[];
    function quad(a,b,c,d,color,kind=-1,uv=[[0,0],[0,0],[0,0],[0,0]]) {
        const pts=[a,b,c,d];
        for (const i of [0,1,2,0,2,3]) data.push(...pts[i],...color,...uv[i],kind);
    }
    function shade(c,f) { return [c[0]*f,c[1]*f,c[2]*f,c[3]]; }
    function box(x,y,z,w,l,h,c) {
        const a=x-w/2,b=x+w/2,j=y-l/2,k=y+l/2,u=z-h/2,v=z+h/2;
        quad([a,j,v],[b,j,v],[b,k,v],[a,k,v],shade(c,1.4));
        quad([a,j,u],[b,j,u],[b,k,u],[a,k,u],shade(c,.42));
        quad([a,j,u],[b,j,u],[b,j,v],[a,j,v],c);
        quad([a,k,u],[b,k,u],[b,k,v],[a,k,v],shade(c,.7));
        for (const side of [a,b]) {
            quad([side,j,u],[side,k,u],[side,k,v],[side,j,v],shade(c,.54));
        }
    }
    const steel=[.37,.49,.64,1], bright=[.64,.78,.91,1], dark=[.16,.23,.32,1];
    const cyan=[.26,.92,.98,1], gold=[1,.63,.14,1];
    const floor=Math.min(-950,high-950);
    const grid=[[-14,-14],[14,-14],[14,14],[-14,14]];
    quad(...grid.map(([x,y])=>[x*640,end/2+y*640,floor]),[0,0,0,1],-2,grid);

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

    if (slit) {
        const w=m[4]*sx,h=m[5]*sz;
        const outer=Math.max(705,w+150);
        for (const sign of [-1,1]) {
            box(sign*(outer+w)/2,slit,0,outer-w,150,1000,steel);
            box(0,slit,sign*(510+h)/2,2*w,130,510-h,steel);
            box(0,slit-70,sign*(h+17),2*w,12,34,bright);
            box(sign*(w+16),slit-79,0,32,12,978,bright);
            box(0,slit,sign*534,2*outer+80,220,60,dark);
            box(sign*(outer+18),slit,0,48,204,1070,dark);
        }
    }
    function face(x,y,d=0) {
        const z=.5*y*y/m[11]+x*x/(m[10]+Math.sqrt(m[10]**2-x*x));
        return [sx*x*p.flip,6000+sy*(y*m[9]-z*m[8]),p.flip*(sz*(y*m[8]+z*m[9])-d)];
    }
    const w=p.halfX,l=p.halfY;
    for (let i=0;i<32;i++) {
        const x=w*(i/16-1),u=x+w/16;
        for(let j=0;j<32;j++) {
            const y=l*(j/16-1),v=y+l/16;
            const corners=[[x,y],[x,v],[u,v],[u,y]];
            const spec=.85+.24*Math.cos((i+j*.4)*.18);
            quad(...corners.map(([a,b])=>face(a,b)),shade([.45,.67,.82,1],spec),
                2,corners.map(([a,b])=>[b,a]));
            if(i===0 || i===31) {
                const a=i===0?x:u;
                quad(face(a,y),face(a,v),face(a,v,170),face(a,y,170),dark);
                quad(face(a,y,12),face(a,v,12),face(a,v,30),face(a,y,30),bright);
            }
            if(j===0 || j===31) {
                const b=j===0?y:v;
                quad(face(x,b),face(u,b),face(u,b,170),face(x,b,170),steel);
            }
        }
    }
    box(0,6000,-p.flip*207,1900,2*l*sy,72,dark);
    for(const side of [-1,1]) {
        box(0,6000+side*l*sy*.65,-p.flip*298,1210,135,122,steel);
        box(0,6000+side*l*sy*.65,-p.flip*377,1360,200,48,dark);
    }
    const a=865,b=610;
    for(const sign of [-1,1]) {
        box(sign*(a+18),end,high,36,80,2*b+68,steel);
        box(0,end,high+sign*(b+18),2*a,80,36,bright);
        box(sign*a,end-44,high,12,8,2*b,cyan);
        box(0,end-44,high+sign*b,2*a,8,12,cyan);
    }
    const edges=[[-a,-b],[a,-b],[a,b],[-a,b]];
    quad(...edges.map(([x,z])=>[x,end,high+z]),[.08,.58,.74,.31],3,
        edges.map(([x,z])=>[x/sx,z/sz]));
    const solidCount=data.length/10;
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
    return {data:new Float32Array(data),scale:[sx,sy,sz],labels,solidCount};
}

// Measure the home projection only on scene load or explicit Fit. Orbiting
// then changes the view basis without changing pixels per world unit.
export function home(scene,factors,inspecting) {
    const az=inspecting ? -.75 : -.61, el=inspecting ? .49 : .33;
    const [kx,ky,kz]=factors;
    const [,end,z]=scene.labels[3];
    const a=Math.abs(Math.sin(az)),b=Math.cos(az),c=Math.sin(el),d=Math.cos(el);
    const width=inspecting ? b*8000+2050 : b*ky*(end+850)+a*kx*2050;
    const height=inspecting ? a*c*8000+2800 :
        b*c*kx*2050+a*c*ky*(end+850)+d*kz*(Math.abs(z)+1300);
    return {az,el,width,height,zoom:1,dx:0,dy:0};
}

export function orbit(view,dx,dy,height) {
    // xrtGlWidget.mouseMoveEvent uses 120° per normalized viewport unit.
    // aspect * (2 dx / width) = 2 dx / height. Browser Y points down.
    const step=(240*Math.PI/180)/height;
    const az=view.az-dx*step;
    view.az=az-2*Math.PI*Math.floor((az+Math.PI)/(2*Math.PI));
    view.el=Math.max(-Math.PI/2,Math.min(Math.PI/2,view.el+dy*step));
}

export function camera(scene,view,w,h,inspecting,factors) {
    const {az,el,dx,dy,zoom,width,height}=view;
    const a=Math.sin(az),b=Math.cos(az),c=Math.sin(el),d=Math.cos(el);
    const [_,end,z]=inspecting?[0,8000,0]:scene.labels[3];
    const [kx,ky,kz]=inspecting?[1,1,1]:factors;
    const scale=zoom*Math.min((w-50)/width,(h-84)/height);
    function row(x,y,u,f,offset) {
        return [x*kx*f,y*ky*f,u*kz*f,offset-(end*y*ky+z*u*kz)*.5*f];
    }
    // Glow's camera up is the elevation tangent, including at the poles.
    const right=row(-a,b,0,scale*2/w,2*dx/w);
    const up=row(-b*c,-a*c,d,scale*2/h,-2*dy/h);
    const depth=row(b*d,a*d,c,-1/(60000*Math.max(kx,ky,kz)),.5);
    function project(pt) {
        const dot=r=>r[0]*pt[0]+r[1]*pt[1]+r[2]*pt[2]+r[3];
        return [(1+dot(right))*w/2,(1-dot(up))*h/2];
    }
    function verticalExtent(x,y,z) {
        return (Math.abs(up[0])*x+Math.abs(up[1])*y+Math.abs(up[2])*z)*h/2;
    }
    return {right,up,depth,project,verticalExtent};
}
