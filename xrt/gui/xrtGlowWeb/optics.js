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
    function emit(model,material,face) {
        const id=materials[material];
        if(!id) throw Error('Missing Glow material '+material);
        const m=model.map((v,i)=>v*scale[i>>2]);
        const a=[m[0],m[4],m[8]],b=[m[1],m[5],m[9]],c=[m[2],m[6],m[10]];
        // Cofactors give the inverse transpose up to an overall factor.
        const u=cross(b,c),v=cross(c,a),w=cross(a,b);
        const sign=Math.sign(a[0]*u[0]+a[1]*u[1]+a[2]*u[2]);
        return ([x,y,z],[i,j,k],edge=white,uv=zero,kind=-1)=>{
            // Unit boxes and discs are baked around their geometric center.
            // Only their top surface carries optical coordinates.
            if(face && k===1) {
                const [l,r,b,t]=face.bounds;
                uv=[b+(y+.5)*(t-b),l+(x+.5)*(r-l)];
                kind=face.index;
            }
            const nx=u[0]*i+v[0]*j+w[0]*k, ny=u[1]*i+v[1]*j+w[1]*k, nz=u[2]*i+v[2]*j+w[2]*k;
            const f=sign/Math.hypot(nx,ny,nz);
            data.push(m[0]*x+m[1]*y+m[2]*z+m[3],
                      m[4]*x+m[5]*y+m[6]*z+m[7],
                      m[8]*x+m[9]*y+m[10]*z+m[11],
                      ...edge,...uv,kind,nx*f,ny*f,nz*f,id);
        };
    }
    function plate(model,material,face) {
        const put=emit(model,material,face);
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
    function disk(model,material,chord,face) {
        const put=emit(model,material,face);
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
    function component(part,face) {
        if(part.shape==='toroid') toroid(part,face?.index??-1);
        else if(part.shape==='box') plate(part.model,part.material,face);
        else disk(part.model,part.material,part.chord,face);
    }
    // Schematic pole pieces. Keep the wiggler's actual longitudinal pitch.
    function magnet({period,periods},[x0,y0,z0]=[0,0,0]) {
        const [sx,sy,sz]=scale;
        const count=periods?2*periods:1;
        const pitch=periods?period/2:680/sy;
        for(let i=0;i<count;i++) {
            const y=(i+.5-count/2)*pitch;
            for(const side of [-1,1]) {
                const red=((i%2)===0)===(side>0);
                plate(box(x0,y+y0,z0+side*225/sz,520/sx,.91*pitch,230/sz),
                    red?'Aluminum (red anodized)':'Aluminum (blue anodized)');
            }
        }
    }
    function beamline(p,line,mark) {
        line.nodes.forEach((node,k)=>{
            if(!k || node.kind==='skip') return;
            mark(node.name,k);
            const {center,axes}=node;
            const [cx,y,z]=center;
            if(node.kind==='source') {
                magnet(node.magnet||{},center);
            } else if(node.kind==='lens') {
                // A disk marks the envelope of the compound lens assembly.
                const diameter=node.bounds[1]-node.bounds[0];
                disk([diameter,0,0,cx, 0,0,1,y, 0,diameter,0,z],'Si');
            } else if(node.grid) {
                const {dx,dz,px,pz,stop}=node.grid;
                const nx=Math.min(12,node.grid.nx),nz=Math.min(12,node.grid.nz);
                if(stop) {
                    for(let i=-nx;i<=nx;i++) for(let j=-nz;j<=nz;j++)
                        plate(box(cx+i*px,y,z+j*pz,dx,1,dz),'Cu');
                } else {
                    for(let i=-nx-1;i<=nx;i++)
                        plate(box(cx+(i+.5)*px,y,z,px-dx,1,(2*nz+2)*pz-dz),'Cu');
                    for(let i=-nx;i<=nx;i++) for(let j=-nz-1;j<=nz;j++)
                        plate(box(cx+i*px,y,z+(j+.5)*pz,dx,1,pz-dz),'Cu');
                }
            } else if(node.kind==='mirror') {
                const model=center.flatMap((v,i)=>[axes[0][i],axes[1][i],axes[2][i],v]);
                const depth=p.viewOptions?.[k]?.depth??node.thickness??p.thickness;
                if(node.r) {
                    toroid({model,material:'Si',x:node.bounds.slice(0,2),y:node.bounds.slice(2),
                        r:node.r,R:node.R,back:-depth},k);
                } else {
                    // The two channel-cut faces have different eccentric
                    // bounds. Use the same optical origin as the ray kernel.
                    const [l,r,b,t]=node.bounds;
                    const offset=[(l+r)*.5,(b+t)*.5,-depth*.5];
                    const size=[r-l,t-b,depth];
                    for(let i=0;i<3;i++) for(let j=0;j<3;j++) {
                        model[i*4+3]+=axes[j][i]*offset[j];
                        model[i*4+j]*=size[j];
                    }
                    plate(model,node.crystal?'Silicon':'Si',{bounds:node.bounds,index:k});
                }
            } else if(node.kind==='screen') {
                const half=node.half;
                const [x0,x1]=p.screenX||[-half,half],[z0,z1]=p.screenZ||[-half,half];
                const screen=emit(box(cx,y,z,1,1,1),'Screen');
                for(const [x,h] of [[x0,z0],[x1,z0],[x1,z1],[x0,z0],[x1,z1],[x0,z1]])
                    screen([x,0,h],[0,-1,0],edges(Number(x===x0),Number(h===z0)),[x,h],k);
            } else if(node.thickness) {
                // The diamond footprint is the transmitted geometric window.
                detector(node,node.bounds[1],node.bounds[3],k);
            } else {
                const {style='mask',apertureBladeWidth=5,slitThicknessFraction=50,
                       apertureDefaultSpan=10,thickness=1}=p.viewOptions?.[k]?.aperture||node.aperture||p.aperture||{};
                const mask=style==='mask',w=apertureBladeWidth*(mask?slitThicknessFraction/50:1);
                const [l,r,b,t]=node.bounds,width=r-l,height=t-b;
                const fullX=mask?width+2*w:Math.max(width,apertureDefaultSpan);
                const fullZ=mask?height:Math.max(height,apertureDefaultSpan);
                const shift=mask?0:thickness/2;
                const x0=cx+(l+r)/2,z0=z+(b+t)/2;
                for(const s of [-1,1]) {
                    plate(box(x0+s*(width+w)/2,y+shift,z0,w,thickness,fullZ),'Cu');
                    plate(box(x0,y-shift,z0+s*(height+w)/2,fullX,thickness,w),'Cu');
                }
            }
        });
    }
    function detector({center,axes},w,h,index) {
        const model=center.flatMap((v,i)=>[axes[0][i],axes[1][i],axes[2][i],v]);
        const put=emit(model,'Screen');
        for(const [x,z] of [[-w,-h],[w,-h],[w,h],[-w,-h],[w,h],[-w,h]])
            put([x,0,z],[0,-1,0],edges(Number(x>0),Number(z>0)),[x,z],index);
    }
    return {beamline,component,detector,magnet};
}
