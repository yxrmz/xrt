import {gridBounds} from './propagation.js';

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

// Map a square mesh onto an ellipse without changing the rim.
function ellipse(l,r,b,t,u,v) {
    return [(l+r+(r-l)*u*Math.sqrt(1-v*v/2))/2,(b+t+(t-b)*v*Math.sqrt(1-u*u/2))/2];
}

// The perimeter remains solid even when adjacent openings touch.
export function gridFrame(grid) {
    const {dx,dz,px,pz,stop}=grid;
    const [,x,,z]=gridBounds(grid);
    const rimX=stop?0:Math.max(px-dx,px*.1);
    const rimZ=stop?0:Math.max(pz-dz,pz*.1);
    return {x,z,rimX,rimZ};
}

// Finite blade bodies are for display only. An unpaired edge can still
// clip a beam anywhere along its length in the propagation model.
export function bladeBoxes([l,r,b,t],{style='mask',apertureBladeWidth=5,
    slitThicknessFraction=50,apertureDefaultSpan=10,thickness=1}={},outer) {
    const mask=style==='mask',shift=mask?0:thickness/2;
    const w=apertureBladeWidth*(mask?slitThicknessFraction/50:1);
    const pairX=l!=null && r!=null,pairZ=b!=null && t!=null;
    const x=pairX?(l+r)/2:0,z=pairZ?(b+t)/2:0;
    const width=pairX && mask?r-l+2*w:Math.max(pairX?r-l:0,apertureDefaultSpan);
    const height=pairZ && mask?t-b:Math.max(pairZ?t-b:0,apertureDefaultSpan);
    const boxes=[];
    const [left,right,bottom,top]=mask && outer || [];
    const x0=left??x-width/2,x1=right??x+width/2;
    const l0=left??l-w,r1=right??r+w,b0=bottom??b-w,t1=top??t+w;
    if(l!=null) boxes.push([(l0+l)/2,shift,z,l-l0,thickness,height]);
    if(r!=null) boxes.push([(r1+r)/2,shift,z,r1-r,thickness,height]);
    if(b!=null) boxes.push([(x0+x1)/2,-shift,(b0+b)/2,x1-x0,thickness,b-b0]);
    if(t!=null) boxes.push([(x0+x1)/2,-shift,(t1+t)/2,x1-x0,thickness,t1-t]);
    return boxes;
}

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
                if(face.transmission) uv.reverse();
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
    function curvedMirror({model,material,x:[x0,x1],y:[y0,y1],R,r,conic,back},kind,round) {
        const put=emit(model,material);
        const nx=r||round?48:1,ny=32;
        const surface=(i,j)=>{
            let x=x0+(x1-x0)*i/nx,y=y0+(y1-y0)*j/ny;
            if(round) [x,y]=ellipse(x0,x1,y0,y1,2*i/nx-1,2*j/ny-1);
            if(conic) {
                const [a,b,d]=conic,root=Math.sqrt(1-y*(2*b+d*y));
                const z=a*y*y/(1-b*y+root);
                return {top:[x,y,z],bottom:[x,y,back],normal:[0,-(a*y+b*z)/root,1],uv:[y,x],edge:edges(i/nx,j/ny)};
            }
            const q=r?Math.sqrt(r*r-x*x):0;
            const z=r ? .5*y*y/R+x*x/(r+q) : .5*(y*y-y0*y0)/R;
            return {top:[x,y,z],bottom:[x,y,back],normal:[r?-x/q:0,-y/R,1],uv:[y,x],edge:edges(i/nx,j/ny)};
        };
        const face=p=>put(p.top,p.normal,p.edge,p.uv,kind);
        function wall(a,b,n) {
            const d=n[0]?2:0;
            if(round) {
                const dx=b.top[0]-a.top[0],dy=b.top[1]-a.top[1];
                n=dy*n[0]-dx*n[1]>0?[dy,-dx,0]:[-dy,dx,0];
                const down=[0,0,-1];
                put([(x0+x1)/2,(y0+y1)/2,back],down,white);
                for(const p of [a,b]) put(p.bottom,down,[0,1,1,1]);
            }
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
        if(round) return;
        for(const [x,y] of [[x0,y0],[x1,y0],[x1,y1],[x0,y0],[x1,y1],[x0,y1]])
            put([x,y,back],[0,0,-1],edges(Number(x===x0),Number(y===y0)));
    }
    // The in/out nodes share a prescription. Draw the stack from each
    // outer vertex inward, with a footprint only on the exposed face.
    function lens(node,k,cutaway) {
        const {center,axes,round,exit}=node;
        const {count,t,focus,zmax,spacing,double,cylinder}=node.lens;
        const model=center.flatMap((v,i)=>[axes[0][i],axes[1][i],axes[2][i],v]);
        const put=emit(model,'Aluminum (machined)');
        const [l,r,b,u]=node.bounds;
        const half=cutaway && l<0 && r>0 && (!round || l===-r);
        const side=exit?-1:1,curved=!exit||double;
        const steps=count>16?16:32;
        const nx=half?steps/2:steps;
        const radius=Math.sqrt(4*focus*zmax);
        const rim=!round && l===-r && b===-u && radius<Math.min(r,u);
        function vertex(i,j) {
            const a=i/nx,h=j/steps;
            let x=l+((half?0:r)-l)*a,y=b+(u-b)*h;
            let onRim=false;
            if(round) {
                [x,y]=ellipse(l,r,b,u,half?a-1:2*a-1,2*h-1);
            } else if(rim) {
                // Put a whole grid ring on the sharp lip. Use the exact
                // parabolic normal inside it and a plane normal outside.
                const v=Math.max(cylinder?0:Math.abs(x/r),Math.abs(y/u));
                const length=Math.hypot(cylinder?0:x,y);
                if(length>0) {
                    const t=Math.max(0,4*v-3);
                    const factor=radius*Math.min(1,v/.75)*(1-t)/length+t/v;
                    if(!cylinder) x*=factor;
                    y*=factor;
                }
                onRim=Math.abs(v-.75)<1e-8;
            }
            const dx=cylinder?0:x;
            const z=onRim?zmax:(dx*dx+y*y)/(4*focus);
            const grad=curved && (onRim||z<zmax)?-.5/focus:0;
            return {x,y,z:Math.min(z,zmax),normal:[dx*grad,y*grad,side],edge:edges(a,h)};
        }
        const rows=Array.from({length:steps+1},(_,j)=>Array.from({length:nx+1},(_,i)=>vertex(i,j)));
        for(let m=0;m<count;m++) {
            const offset=-side*m*spacing;
            function face({x,y,z,normal,edge},flat) {
                put([x,y,offset+(curved?side*z:0)],flat?[0,0,side]:normal,edge,[x,y],m?-1:k);
            }
            function wall(a,b,n) {
                if(exit) return;
                const edge=n[0]?2:0;
                const normal=round && !(half && n[0]>0)?[b.y-a.y,a.x-b.x,0]:n;
                if(normal[0]*n[0]+normal[1]*n[1]<0) {
                    normal[0]*=-1;
                    normal[1]*=-1;
                }
                function end(p,back) {
                    const z=back?-t-(double?p.z:0):p.z;
                    put([p.x,p.y,offset+z],normal,edges(p.edge[edge],back));
                }
                end(a,0);end(b,0);end(b,1);end(a,0);end(b,1);end(a,1);
            }
            for(let j=0;j<steps;j++) for(let i=0;i<nx;i++) {
                const a=rows[j][i],b=rows[j][i+1],c=rows[j+1][i+1],d=rows[j+1][i];
                const flat=Math.min(a.z,b.z,c.z,d.z)===zmax;
                face(a,flat);face(b,flat);face(c,flat);face(a,flat);face(c,flat);face(d,flat);
                if(!i) wall(a,d,[-1,0,0]);
                if(i===nx-1) wall(b,c,[1,0,0]);
                if(!j) wall(a,b,[0,-1,0]);
                if(j===steps-1) wall(d,c,[0,1,0]);
            }
        }
    }
    function component(part,face) {
        if(part.shape==='toroid') curvedMirror(part,face?.index??-1,face?.round);
        else if(part.shape==='box') plate(part.model,part.material,face);
        else disk(part.model,part.material,part.chord,face);
    }
    // Mounted sources use desktop Glow's pole dimensions in mm. Schematic
    // sources keep their display size independently of the axis scales.
    function magnet({period,periods,pole},center=[0,0,0],axes=[axis(0),axis(1),axis(2)]) {
        const [sx,sy,sz]=scale;
        const count=periods?2*periods:1;
        const pitch=periods?period/2:680/sy;
        const [width,length,height,gap]=pole??[520/sx,.91*pitch,230/sz,220/sz];
        const offset=(gap+height)/2;
        for(let i=0;i<count;i++) {
            const y=(i+.5-count/2)*pitch;
            for(const side of [-1,1]) {
                const red=((i%2)===0)===(side>0);
                const [u,v,w]=axes;
                const model=center.flatMap((a,j)=>[u[j]*width,v[j]*length,w[j]*height,
                    a+v[j]*y+w[j]*side*offset]);
                plate(model,red?'Aluminum (red anodized)':'Aluminum (blue anodized)');
            }
        }
        return [sx*width/2,sy*((count-1)*pitch+length)/2,sz*(offset+height/2)];
    }
    function aperture(node,k,options) {
        const {center,axes,bounds,finish='Cu'}=node;
        if(node.thickness) {
            const [l,r,b,t]=bounds;
            const model=center.flatMap((v,i)=>[axes[0][i]*(r-l),axes[2][i]*(t-b),
                -axes[1][i]*node.thickness,v+axes[0][i]*(r+l)/2+
                axes[2][i]*(b+t)/2+axes[1][i]*node.thickness/2]);
            const face={bounds,index:k,transmission:true};
            if(node.round) disk(model,finish,undefined,face);
            else plate(model,finish,face);
        } else if(node.round) {
            const put=emit(center.flatMap((v,i)=>[axes[0][i],axes[1][i],axes[2][i],v]),finish);
            const r=bounds[1],width=options?.apertureBladeWidth??5,depth=options?.thickness??1;
            const segments=128;
            const point=(i,d,y)=>[d*Math.cos(i*2*Math.PI/segments),y,d*Math.sin(i*2*Math.PI/segments)];
            const quad=[[0,0],[1,0],[1,1],[0,0],[1,1],[0,1]];
            for(let i=0;i<segments;i++) for(const s of [-1,1]) {
                // Emit complete triangles for each annulus and cylinder.
                // Contour only the rims, leaving adjacent sectors seamless.
                for(const [j,k] of quad) {
                    const a=i+(s>0?j:1-j);
                    put(point(a,r+width*k,s*depth/2),[0,s,0],[k,1-k,1,1]);
                }
                for(const [j,k] of quad) {
                    const a=i+(s>0?1-j:j);
                    put(point(a,s<0?r:r+width,(k-.5)*depth),point(a,s,0),[k,1-k,1,1]);
                }
            }
        } else {
            for(const [x0,y0,z0,w,h,d] of bladeBoxes(bounds,options,node.outer))
                plate(center.flatMap((v,i)=>[axes[0][i]*w,axes[1][i]*h,axes[2][i]*d,
                    v+axes[0][i]*x0+axes[1][i]*y0+axes[2][i]*z0]),finish);
        }
    }
    function beamline(p,line,mark,cutaway,geometricSource) {
        line.nodes.forEach((node,k)=>{
            if(!k || node.kind==='skip') return;
            mark(node.name,k);
            const {center,axes}=node;
            const [cx,y,z]=center;
            if(node.kind==='source') {
                if(node.magnet) magnet(node.magnet,center,axes);
                else geometricSource(k);
            } else if(node.lens) {
                lens(node,k,cutaway);
            } else if(node.kind==='lens') {
                // A disk marks the envelope of the compound lens assembly.
                const diameter=node.bounds[1]-node.bounds[0];
                disk([diameter,0,0,cx, 0,0,1,y, 0,diameter,0,z],'Si');
            } else if(node.grid) {
                const {dx,dz,px,pz,nx,nz,stop}=node.grid;
                if(stop) {
                    for(let i=-nx;i<=nx;i++) for(let j=-nz;j<=nz;j++)
                        plate(box(cx+i*px,y,z+j*pz,dx,1,dz),'Cu');
                } else {
                    const {x:halfX,z:halfZ,rimX,rimZ}=gridFrame(node.grid);
                    for(const s of [-1,1]) {
                        plate(box(cx+s*(halfX+rimX/2),y,z,rimX,1,2*(halfZ+rimZ)),'Cu');
                        plate(box(cx,y,z+s*(halfZ+rimZ/2),2*halfX,1,rimZ),'Cu');
                    }
                    if(px>dx) for(let i=-nx;i<nx;i++)
                        plate(box(cx+(i+.5)*px,y,z,px-dx,1,2*halfZ),'Cu');
                    if(pz>dz) for(let i=-nx;i<=nx;i++) for(let j=-nz;j<nz;j++)
                        plate(box(cx+i*px,y,z+(j+.5)*pz,dx,1,pz-dz),'Cu');
                }
            } else if(node.kind==='mirror') {
                const model=center.flatMap((v,i)=>[axes[0][i],axes[1][i],axes[2][i],v]);
                const depth=p.viewOptions?.[k]?.depth??node.thickness??p.thickness;
                if(node.R || node.conic) {
                    const size=node.physical||node.bounds;
                    curvedMirror({model,material:'Si',x:size.slice(0,2),y:size.slice(2),
                        r:node.r,R:node.R,conic:node.conic,back:-depth},k,node.round);
                } else {
                    // The two channel-cut faces have different eccentric
                    // bounds. Use the same optical origin as the ray kernel.
                    const bounds=node.displayBounds||node.bounds;
                    const [l,r,b,t]=bounds;
                    const offset=[(l+r)*.5,(b+t)*.5,-depth*.5];
                    const size=[r-l,t-b,depth];
                    for(let i=0;i<3;i++) for(let j=0;j<3;j++) {
                        model[i*4+3]+=axes[j][i]*offset[j];
                        model[i*4+j]*=size[j];
                    }
                    const material=node.crystal?'Silicon':'Si';
                    if(node.round) disk(model,material,undefined,{bounds,index:k});
                    else plate(model,material,{bounds,index:k});
                }
            } else if(node.kind==='screen') {
                const [x0,x1,z0,z1]=node.displayBounds;
                const screen=emit(center.flatMap((v,i)=>[axes[0][i],axes[1][i],axes[2][i],v]),'Screen');
                for(const [x,h] of [[x0,z0],[x1,z0],[x1,z1],[x0,z0],[x1,z1],[x0,z1]])
                    screen([x,0,h],[0,-1,0],edges(Number(x===x0),Number(h===z0)),[x,h],k);
            } else if(node.round && node.stop) {
                const diameter=node.bounds[1]-node.bounds[0];
                disk([diameter,0,0,cx, 0,0,1,y, 0,diameter,0,z],'Cu');
            } else if(node.thickness) {
                detector(node,node.bounds[1],node.bounds[3],k);
            } else aperture(node,k,p.viewOptions?.[k]?.aperture||node.aperture||p.aperture);
        });
    }
    function detector({center,axes},w,h,index) {
        const model=center.flatMap((v,i)=>[axes[0][i],axes[1][i],axes[2][i],v]);
        const put=emit(model,'Screen');
        for(const [x,z] of [[-w,-h],[w,-h],[w,h],[-w,-h],[w,h],[-w,h]])
            put([x,0,z],[0,-1,0],edges(Number(x>0),Number(z>0)),[x,z],index);
    }
    return {beamline,component,detector,magnet,aperture};
}
