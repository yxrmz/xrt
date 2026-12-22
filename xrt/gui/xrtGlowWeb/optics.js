// Row-major local-to-world transforms in mm. Plates are transformed unit
// solids, exactly as in xrtGlow/ogl/stage_meshes.py. Optical surfaces keep
// their local coordinates for sampling the footprint atlas.
export const stride=14;
const zero=[0,0],white=[1,1,1,1];
const cross=([x,y,z],[a,b,c])=>[y*c-z*b,z*a-x*c,x*b-y*a];
const axis=(i,v=1)=>[0,1,2].map(j=>j===i?v:0);
const box=(x,y,z,w,l,h)=>[w,0,0,x, 0,l,0,y, 0,0,h,z];
// Lit vertices use the color slot for contour distances. Interpolating
// these avoids outlining internal triangles or the toroid's tessellation.
const edges=(x,y)=>[x,1-x,y,1-y];

export function hardware(data,materials,scale=[1,1,1]) {
    function emit(model,material) {
        const id=materials[material];
        if(!id) throw Error('Missing Glow material '+material);
        const m=model.map((v,i)=>v*scale[i>>2]);
        const a=[m[0],m[4],m[8]],b=[m[1],m[5],m[9]],c=[m[2],m[6],m[10]];
        // Cofactors give the inverse transpose up to an overall factor.
        const u=cross(b,c),v=cross(c,a),w=cross(a,b);
        const sign=Math.sign(a[0]*u[0]+a[1]*u[1]+a[2]*u[2]);
        return ([x,y,z],[i,j,k],edge=white,uv=zero,kind=-1)=>{
            const nx=u[0]*i+v[0]*j+w[0]*k, ny=u[1]*i+v[1]*j+w[1]*k, nz=u[2]*i+v[2]*j+w[2]*k;
            const f=sign/Math.hypot(nx,ny,nz);
            data.push(m[0]*x+m[1]*y+m[2]*z+m[3],
                      m[4]*x+m[5]*y+m[6]*z+m[7],
                      m[8]*x+m[9]*y+m[10]*z+m[11],
                      ...edge,...uv,kind,nx*f,ny*f,nz*f,id);
        };
    }
    function plate(model,material) {
        const put=emit(model,material);
        for(let i=0;i<3;i++) for(const sign of [-1,1]) {
            const n=axis(i,sign);
            for(const [x,y] of [[-1,-1],[1,-1],[1,1],[-1,-1],[1,1],[-1,1]]) {
                const p=axis(i,sign*.5);
                p[(i+1)%3]=x*.5;
                p[(i+2)%3]=y*.5;
                put(p,n,edges((x+1)/2,(y+1)/2));
            }
        }
    }
    function disk(model,material,chord) {
        const put=emit(model,material);
        const cut=chord!==undefined;
        const arc=cut?Math.acos(2*chord):Math.PI;
        const rim=i=>{
            const t=Math.PI/2+arc*(2*i/60-1);
            return [.5*Math.cos(t),.5*Math.sin(t)];
        };
        // The chord and the arc enclose the backing of a pitch cradle.
        for(let i=0;i<60+(cut?1:0);i++) {
            const a=rim(i),b=rim(i===60?0:i+1);
            for(const s of [-1,1]) {
                const n=axis(2,s);
                if(i<60) {
                    put([0,chord??0,s*.5],n,cut?[1,0,1,1]:white);
                    for(const [x,y] of [a,b])put([x,y,s*.5],n,[0,cut?y-chord:1,1,1]);
                }
            }
            const end=(p,z)=>put([...p,z],i===60?[0,-1,0]:[...p,0],[z+.5,.5-z,1,1]);
            end(a,-.5);end(b,-.5);end(b,.5);
            end(a,-.5);end(b,.5);end(a,.5);
        }
    }
    function toroid({model,material,x:[x0,x1],y:[y0,y1],R,r,back},kind) {
        const put=emit(model,material);
        const nx=48,ny=32;
        const surface=(i,j)=>{
            const x=x0+(x1-x0)*i/nx,y=y0+(y1-y0)*j/ny;
            const q=Math.sqrt(r*r-x*x);
            const z=.5*y*y/R+x*x/(r+q);
            return {top:[x,y,z],bottom:[x,y,back],normal:[-x/q,-y/R,1],uv:[y,x],edge:edges(i/nx,j/ny)};
        };
        const face=p=>put(p.top,p.normal,p.edge,p.uv,kind);
        function wall(a,b,n) {
            const d=n[0]?2:0;
            const side=(p,t)=>put(t?p.top:p.bottom,n,edges(p.edge[d],t));
            side(a,1);side(b,1);side(b,0);side(a,1);side(b,0);side(a,0);
        }
        // The sides terminate on the same curved edges as the reflective
        // face. The backing plane is flat in the optic's pitched frame.
        let row=Array.from({length:nx+1},(_,i)=>surface(i,0));
        for(let j=0;j<ny;j++) {
            const next=Array.from({length:nx+1},(_,i)=>surface(i,j+1));
            for(let i=0;i<nx;i++) {
                const a=row[i],b=row[i+1],c=next[i+1],d=next[i];
                face(a);face(b);face(c);face(a);face(c);face(d);
                if(!j)wall(a,b,[0,-1,0]);
                if(j===ny-1)wall(c,d,[0,1,0]);
            }
            wall(row[0],next[0],[-1,0,0]);
            wall(row[nx],next[nx],[1,0,0]);
            row=next;
        }
        for(const [x,y] of [[x0,y0],[x1,y0],[x1,y1],[x0,y0],[x1,y1],[x0,y1]])
            put([x,y,back],[0,0,-1],edges(Number(x===x0),Number(y===y0)));
    }
    function component(part) {
        if(part.shape==='toroid') toroid(part,-1);
        else if(part.shape==='box') plate(part.model,part.material);
        else disk(part.model,part.material,part.chord);
    }
    function beamline(p,m,maps,mark) {
        if(p.slitY) {
            mark('Slit');
            const {style='mask',apertureBladeWidth=5,slitThicknessFraction=50,
                   apertureDefaultSpan=10,thickness=1}=p.aperture;
            const mask=style==='mask',w=apertureBladeWidth*(mask?slitThicknessFraction/50:1);
            const fullX=mask?p.width+2*w:Math.max(p.width,apertureDefaultSpan);
            const fullZ=mask?p.height:Math.max(p.height,apertureDefaultSpan);
            const shift=mask?0:thickness/2;
            for(const s of [-1,1]) {
                plate(box(s*(p.width+w)/2,p.slitY+shift,0,w,thickness,fullZ),'Cu');
                plate(box(0,p.slitY-shift,s*(p.height+w)/2,fullX,thickness,w),'Cu');
            }
        }
        mark('Toroidal mirror');
        const f=p.flip,s=m[8],c=m[9];
        toroid({model:[f,0,0,0, 0,c,-s,p.mirrorY, 0,f*s,f*c,0],material:'Si',
            x:[-p.halfX,p.halfX],y:[-p.halfY,p.halfY],r:m[10],R:m[11],back:-p.thickness},2);
        mark('Screen');
        const half=Math.max(maps[12],maps[13]);
        const [x0,x1]=p.screenX||[-half,half],[z0,z1]=p.screenZ||[-half,half];
        const screen=emit(box(0,p.mirrorY+m[12],m[13],1,1,1),'Screen');
        for(const [x,z] of [[x0,z0],[x1,z0],[x1,z1],[x0,z0],[x1,z1],[x0,z1]])
            screen([x,0,z],[0,-1,0],edges(Number(x===x0),Number(z===z0)),[x,z],3);
    }
    return {beamline,component};
}
