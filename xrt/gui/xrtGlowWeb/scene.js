import {maxMaps,referenceName} from './propagation.js';
import {bladeBoxes,gridFrame,hardware,stride} from './optics.js';

const globalAxes=[[1,0,0],[0,1,0],[0,0,1]];
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const unit=v=>{const length=Math.hypot(...v);return v.map(x=>x/length);};

function quad(data,a,b,c,d,color,kind=-1,uv=[[0,0],[0,0],[0,0],[0,0]]) {
    const pts=[a,b,c,d];
    for (const i of [0,1,2,0,2,3]) data.push(...pts[i],...color,...uv[i],kind,0,0,0,0);
}

function source(data,center,factor) {
    function shade(c,f) { return [c[0]*f,c[1]*f,c[2]*f,c[3]]; }
    const steel=[.37,.49,.64,1], bright=[.64,.78,.91,1], dark=[.16,.23,.32,1];
    const gold=[1,.63,.14,1];
    // Concentric machined rings around the geometric source.
    function ring(y0,y1,r0,r1,color) {
        const pt=(i,r,y)=>[r*Math.cos(i*Math.PI/32),y,r*Math.sin(i*Math.PI/32)]
            .map((v,j)=>center[j]+factor*v);
        for(let i=0;i<64;i++) {
            const f=y0===y1 ? 1 : .72+.26*Math.sin(i*Math.PI/32)+.13*Math.cos(i*Math.PI/16);
            quad(data,pt(i,r0,y0),pt(i+1,r0,y0),pt(i+1,r1,y1),pt(i,r1,y1),shade(color,f));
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
}

// Split along the centreline for back-to-front drawing. The inspector uses
// independent transverse scales for the same pair of longitudinal sections.
function sections(data,maps,line,scale,origin) {
    const {count,start,screen,nodes}=line;
    const offset=4*(maxMaps+count);
    const a=[maps[offset],start[1],maps[offset+1]];
    const b=[maps[offset+4],nodes[screen].center[1],maps[offset+5]];
    for(const inspect of [false,true]) {
        for(const k of [count,count+1]) for(const t0 of [0,.5]) {
            const uv=[[0,t0],[1,t0],[1,t0+.5],[0,t0+.5]];
            const points=uv.map(([u,t])=>{
                const transverse=k===count?0:2;
                if(inspect) return [0,8000*u,0].map((v,j)=>v+(j===transverse?(2*t-1)*1350:0));
                const width=(2*t-1)*maps[4*k+1];
                return a.map((v,j)=>(v-origin[j]+1.25*u*(b[j]-v)+(j===transverse?width:0))*scale[j]);
            });
            quad(data,...points,[1,1,1,1],k,uv);
        }
    }
}

export function assembly(model,materials,line,maps) {
    const vertices=[],parts=[];
    const mesh=hardware(vertices,materials);
    const items=[...line.nodes,...model.kinematics];
    for(const part of model.parts) {
        // A mounted aperture owns several blade meshes. They share the
        // visibility switch, but only reflective faces get footprint UVs.
        const index=items.findIndex(n=>n.name===part.name);
        parts.push({name:part.name,index,start:vertices.length/stride});
        const node=line.nodes[index];
        mesh.component(part,node?.kind==='mirror'?{index,bounds:node.physical||node.bounds,round:node.round}:undefined);
    }
    for(const [index,node] of line.nodes.entries()) {
        if(!node.finish) continue;
        parts.push({name:node.name,index,start:vertices.length/stride});
        mesh.aperture({...node,center:node.center.map((v,i)=>v+line.source[i])},index,node.aperture);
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
    // Append stages only to the display list. Beam indices and histogram
    // counts must still refer exclusively to optical elements.
    for(const [i,s] of model.kinematics.entries())
        items[line.count+i]={name:s.name,kind:'stage',...targets[s.name]};
    // Add the endpoints only after measuring the hardware itself.
    const hardwareCount=vertices.length/stride;
    const scale=[unit,unit,unit],origin=center.map((v,i)=>v-line.source[i]);
    const labels=line.nodes.map(n=>n.center.map((v,i)=>(v-origin[i])*unit));
    const {screen,nodes}=line;
    const first=nodes[0],last=nodes[screen];
    const factor=unit*last.center[1]/15000;
    const mark=k=>parts.push({name:nodes[k].name,index:k,start:vertices.length/stride});
    mark(0);
    const endpoints=hardware(vertices,materials,scale);
    const magnetExtent=model.magnet && endpoints.magnet(model.magnet,origin.map(v=>-v));
    if(!model.magnet) source(vertices,labels[0],factor);
    targets[first.name]={center:labels[0],axes:first.axes,beam:globalAxes[1]};
    const screens=new Map();
    for(const [k,n] of nodes.entries()) {
        if(n.finish) targets[n.name]??={center:labels[k],axes:n.axes};
        if(n.kind!=='screen') continue;
        mark(k);
        const half=i=>maps[4*k+i]+Math.abs(maps[4*(maxMaps+k)+i]);
        const w=n.width/2||Math.max(half(0),half(1)),h=n.height/2||w;
        screens.set(k,[w,0,h]);
        endpoints.detector({...n,center:n.center.map((v,i)=>v-origin[i])},w,h,k);
        targets[n.name]={center:labels[k],axes:n.axes};
    }
    // The export cannot resolve an auto-positioned screen until the pilot.
    for(const k of last.inputs) {
        const upstream=nodes[k];
        const beam=last.center.map((v,i)=>v-upstream.center[i]);
        // A detector and its frame share a center and define no outgoing axis.
        if(Math.hypot(...beam)>1e-9) targets[upstream.name].beam=beam;
    }
    const solidCount=vertices.length/stride;
    sections(vertices,maps,line,scale,origin);
    const extents=nodes.map((n,k)=>{
        if(!k) return magnetExtent??[370,520,370].map(v=>v*factor);
        if(screens.has(k)) return screens.get(k).map(v=>v*unit);
        if(n.round && n.aperture) {
            const r=n.bounds[1]+(n.aperture.apertureBladeWidth??5);
            return [r,(n.aperture.thickness??1)/2,r].map(v=>v*unit);
        }
        const [l,r,b,t]=n.outer||n.bounds,x=Math.max(-l,r),y=Math.max(-b,t);
        const axis=n.axes[n.kind==='mirror'?1:2];
        return n.axes[0].map((v,i)=>unit*(Math.abs(v)*x+Math.abs(axis[i])*y));
    });
    const mid=labels[0].map((v,i)=>(v+labels[screen][i])/2);
    return {data:new Float32Array(vertices),solidCount,hardwareCount,mid,origin,labels,extents,
        scale,size:spans.map(v=>v*unit),parts,targets,items,azimuth:model.azimuth};
}

// Optical faces, footprint UVs and rays share one display transform.
export function geometry(p,maps,materials,line,cutaway=false) {
    // Keep exaggeration fixed during pitch edits so deflection remains visible.
    const layout=!!p.layout;
    const span=axis=>Math.max(1,...line.nodes.map(n=>Math.abs(n.center[axis])));
    const mirror=line.nodes.find(n=>n.kind==='mirror');
    const lensIndex=line.nodes.findIndex(n=>n.lens);
    const u=p.magnet?.undulator;
    const onAxis=u && !u.yaw && !u.pitch && line.count===2;
    const spatial=line.xmlSteps && !onAxis && line.nodes.some((n,k)=>n.emission || n.inputs?.[0]<k-1 || n.autoCenter?.[0] || n.yaw ||
        Math.abs(Math.sin((n.positionRoll||0)+(n.roll||0)))>1e-6);
    const sy=layout||!mirror||spatial?9000/span(1):6000/(mirror.center[1]||1);
    // Size a transmissive line by the lens aperture. Keep the short
    // downstream cone visible even when the screen spot is only a few µm.
    const straight=!layout && !mirror && lensIndex<0;
    const ref=line.nodes[line.reference];
    const multiple=line.emitters?.length>1;
    const transverse=multiple?Math.max(sy,Math.min(10*sy,4200/span(0))):
        spatial?5*sy:straight?Math.max(sy,800/Math.max(.1,...(ref.bounds||[]).map(Math.abs),
        ...[0,1].map(j=>maps[4*line.screen+j]+Math.abs(maps[4*(maxMaps+line.screen)+j])))):
        lensIndex>=0 && !mirror?800/Math.max(.1,...line.nodes[lensIndex].bounds.map(Math.abs)):0;
    const small=layout && line.nodes.some(n=>n.grid || n.kind==='lens');
    const sx=layout?Math.max(sy,Math.min(small?490:36,1150/span(0))):
        transverse||(p.singleCrystal?4*sy:line.xmlSteps?48*sy:990/p.halfX);
    const sz=layout?Math.max(sy,Math.min(small?490:42,1600/span(2))):
        transverse||(p.singleCrystal?3:line.xmlSteps?55:p.slitY?90:3)*sy;
    const scale=[sx,sy,sz];
    const labels=line.nodes.map(n=>n.center.map((v,i)=>v*scale[i]));
    const data=[];
    const grid=[[-14,-14],[14,-14],[14,14],[-14,14]];
    quad(data,...grid.map(([x,y])=>[x*640,y*640,-950]),[0,0,0,1],-2,grid);

    const parts=[];
    const mark=(name,index)=>parts.push({name,index,start:data.length/stride});
    mark(line.nodes[0].name,0);
    const mesh=hardware(data,materials,scale);
    if(p.magnet||line.nodes[0].magnet) mesh.magnet(p.magnet||line.nodes[0].magnet,[0,0,0],line.nodes[0].axes);
    else source(data,labels[0],1);
    line.nodes.forEach((node,k)=>{
        // As in Glow, size a default unlimited face from the footprint.
        // Preserve the physical clipping bounds in the propagation model.
        if(spatial && node.kind==='mirror' && !node.R && !node.physical) {
            const face=node.bounds.slice();
            for(const i of [0,2]) {
                if(face[i]!==-1000 || face[i+1]!==1000) continue;
                const j=4*k+(i===0?1:0); // Mirror textures use Y, X.
                const half=Math.max(180/transverse,1.1*maps[j]);
                const mid=maps[4*maxMaps+j];
                face[i]=mid-half;
                face[i+1]=mid+half;
            }
            node.displayBounds=face;
        }
        if(node.kind==='screen') {
            if(node.bounds) {
                node.displayBounds=node.bounds;
                return;
            }
            // A dispersed spectrum may be tall, narrow and far off axis.
            // Include the screen origin without mirroring the whole spot.
            const minimum=transverse?300/transverse:0;
            const ranges=[0,1].map(i=>{
                if(layout) return small?[-1.4,1.4]:[-12,12];
                const half=maps[4*k+i],mid=maps[4*(maxMaps+k)+i];
                return [Math.min(-minimum,mid-half),Math.max(minimum,mid+half)];
            });
            const half=Math.max(...ranges.flat().map(Math.abs));
            node.displayBounds=spatial?ranges.flat():
                [...(p.screenX||[-half,half]),...(p.screenZ||[-half,half])];
        }
    });
    mesh.beamline(p,line,mark,cutaway,k=>source(data,labels[k],1));
    const solidCount=data.length/stride;
    if(layout) {
        // Unbind all footprint indices so a previous trace cannot show through.
        for(let i=9;i<data.length;i+=stride) if(data[i]>=0) data[i]=-1;
    } else sections(data,maps,line,[sx,sy,sz],[0,0,0]);
    const targets=Object.create(null),anchors=labels.slice();
    // When a beam forks, orient shared elements toward the active detector.
    const toward=new Map();
    if(!layout) for(let k=line.screen;line.nodes[k].inputs?.length;k=line.nodes[k].inputs[0])
        toward.set(line.nodes[k].inputs[0],line.nodes[k]);
    const extents=line.nodes.map((n,k)=>{
        if(n.kind==='skip') return [0,0,0];
        const target={center:labels[k],axes:n.axes};
        const next=layout?line.nodes[k+1]:toward.get(k)??line.nodes.find(s=>s.inputs?.includes(k));
        if(next) {
            const beam=next.center.map((v,j)=>v-n.center[j]);
            if(Math.hypot(...beam)) target.beam=beam;
            if(next.gap) {
                // The second crystal origin sits behind the first. Point
                // the camera along the diffracted beam to its actual hit.
                const axis=n.axes[1],c=Math.cos(n.bragg),s=Math.sin(n.bragg);
                target.beam=axis.map((v,j)=>v*c+n.axes[2][j]*s);
            }
        }
        targets[n.name]=target;
        if(!k || n.kind==='source') {
            const m=k?n.magnet:p.magnet||n.magnet;
            const length=m?.periods?m.periods*m.period/2:0;
            return scale.map((s,i)=>Math.max(i===1?520:370,Math.abs(n.axes[1][i])*s*length));
        }
        if(n.lens) {
            const [l,r,b,t]=n.bounds;
            return scale.map((v,j)=>v*(Math.abs(n.axes[0][j])*Math.max(-l,r)+
                Math.abs(n.axes[1][j])*Math.max(-b,t)+Math.abs(n.axes[2][j])*n.lens.zmax));
        }
        if(n.kind==='mirror') {
            const [l,r,b,t]=n.displayBounds||n.physical||n.bounds,depth=p.viewOptions?.[k]?.depth??n.thickness??p.thickness;
            // Asymmetric crystals have their optical origin near one end.
            // Anchor the label to the solid without moving the orbit target.
            anchors[k]=scale.map((v,j)=>labels[k][j]+v*(n.axes[0][j]*(l+r)+
                n.axes[1][j]*(b+t)-n.axes[2][j]*depth)/2);
            return scale.map((v,j)=>v*(Math.abs(n.axes[0][j])*(r-l)+
                Math.abs(n.axes[1][j])*(t-b)+Math.abs(n.axes[2][j])*depth)/2);
        }
        if(n.kind==='screen') {
            const [l,r,b,t]=n.displayBounds;
            anchors[k]=[labels[k][0]+(l+r)*sx/2,labels[k][1],labels[k][2]+(b+t)*sz/2];
            return [(r-l)*sx/2,0,(t-b)*sz/2];
        }
        if(n.grid) {
            const {x,z,rimX,rimZ}=gridFrame(n.grid);
            return [(x+rimX)*sx,sy,(z+rimZ)*sz];
        }
        if(n.round) return [(n.bounds[1]+5)*sx,sy,(n.bounds[1]+5)*sz];
        if(n.thickness) return [n.bounds[1]*sx,sy,n.bounds[3]*sz];
        const boxes=bladeBoxes(n.bounds,p.viewOptions?.[k]?.aperture||n.aperture||p.aperture,n.outer);
        return scale.map((s,j)=>s*Math.max(0,...boxes.map(box=>Math.abs(box[j])+box[j+3]/2)));
    });
    const dcm=line.nodes.findIndex(n=>n.bragg);
    let channel;
    if(dcm>=0) {
        const lo=[Infinity,Infinity,Infinity],hi=lo.map(x=>-x);
        for(let i=parts[dcm].start;i<parts[dcm+2].start;i++) for(let j=0;j<3;j++) {
            lo[j]=Math.min(lo[j],data[i*stride+j]);
            hi[j]=Math.max(hi[j],data[i*stride+j]);
        }
        channel={center:lo.map((v,j)=>(hi[j]+v)/2),half:lo.map((v,j)=>(hi[j]-v)/2),index:dcm,
            slope:line.nodes[dcm].axes[1][2]/line.nodes[dcm].axes[1][1]};
    }
    let lenses;
    if(lensIndex>=0 && !channel) {
        const lo=[Infinity,Infinity,Infinity],hi=lo.map(v=>-v);
        line.nodes.forEach((n,k)=>{
            if(!n.lens) return;
            labels[k].forEach((v,j)=>{
                lo[j]=Math.min(lo[j],v-extents[k][j]);
                hi[j]=Math.max(hi[j],v+extents[k][j]);
            });
        });
        lenses={center:lo.map((v,j)=>(v+hi[j])/2),half:lo.map((v,j)=>(hi[j]-v)/2),index:lensIndex};
    }
    const mid=multiple?scale.map((_,i)=>{
        const coords=labels.map(pt=>pt[i]);
        return (Math.min(...coords)+Math.max(...coords))/2;
    }):null;
    return {data:new Float32Array(data),scale,labels,layout,anchors,solidCount,extents,parts,targets,channel,lenses,mid,multiple,
        straight,spatial,referenceName:referenceName(ref),elevation:p.slitY || line.xmlSteps ? .33 : p.flip*.53};
}

export function targetsFor(scene,inspecting) {
    return inspecting?{[scene.referenceName||'Mirror']:{center:[0,0,0]},Screen:{center:[0,6400,0]}}:scene.targets;
}

function center(scene,inspecting,name,detail) {
    if(name) {
        const target=targetsFor(scene,inspecting)[name];
        if(target) return target.center;
    }
    if(inspecting) return [0,4000,0];
    if(detail && (scene.channel||scene.lenses)) return (scene.channel||scene.lenses).center;
    if(scene.size && detail) return [0,0,0];
    return scene.mid??scene.labels.at(-1).map(v=>v/2);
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
function frame(scene,factors,inspecting,az,el,width,height,detail=false) {
    const pivot=center(scene,inspecting,null,detail);
    const gain=inspecting?[1,1,1]:factors;
    const a=Math.sin(az),b=Math.cos(az),c=Math.sin(el),d=Math.cos(el);
    const bounds=[];
    function include(pt) {
        const [x,y,z]=pt.map((v,i)=>(v-pivot[i])*gain[i]);
        const forward=b*x+a*y;
        bounds.push([Math.abs(b*y-a*x),Math.abs(d*z-c*forward),d*forward+c*z]);
    }
    if(scene.size && !inspecting) corners([0,0,0],scene.size.map(v=>v/2),include);
    if(inspecting) {
        corners(pivot,[1350,4000,0],include);
        corners(pivot,[0,4000,1350],include);
    } else if(detail && (scene.channel||scene.lenses)) {
        corners(pivot,(scene.channel||scene.lenses).half,include);
    } else if(!detail) {
        scene.labels.forEach((pt,i)=>{
            if(pt && (scene.size || i!==1 || pt[1])) corners(scene.anchors?.[i]??pt,scene.extents?.[i]||[0,0,0],include);
        });
    }
    return {az,el,width,height,bounds,detail,zoom:1,dx:0,dy:0,target:'',reference:'',mode:'global'};
}

export function home(scene,factors,inspecting,detail=false) {
    if(scene.multiple && !inspecting) return frame(scene,factors,false,-.45,.69,0,0);
    if(scene.spatial && !inspecting) return frame(scene,factors,false,-.55,.38,0,0);
    if(scene.straight && !inspecting) return frame(scene,factors,false,-.48,.29,0,0);
    if((scene.channel||scene.lenses) && !inspecting) {
        if(scene.lenses && !detail) return frame(scene,factors,false,.38,.22,0,0);
        if(!detail) return frame(scene,factors,false,-.48,.29,0,0);
        if(scene.lenses) return frame(scene,factors,false,-.32,.24,0,0,true);
        // Look along the gap so neither face obscures the short reflected path.
        const az=.13,el=Math.atan(Math.sin(az)*scene.channel.slope);
        return frame(scene,factors,false,az,el,0,0,true);
    }
    if(scene.size && !inspecting) {
        if(!detail) return frame(scene,factors,false,.45,.33,0,0);
        const [x,y,z]=scene.size;
        // A low angle exposes the supports under the moving platform.
        const az=y>2*x ? -.61 : -.38,el=y>2*x ? .32 : .17;
        const c=Math.cos(az),s=-Math.sin(az);
        return frame(scene,factors,inspecting,az,el,(x*s+y*c)*1.12,
            ((x*c+y*s)*Math.sin(el)+z*Math.cos(el))*1.12,true);
    }
    if(scene.layout && !inspecting) return frame(scene,factors,false,-.52,.32,0,0);
    const az=inspecting ? -.75 : -.61, el=inspecting ? .49 : (scene.elevation??.33);
    const [kx,ky,kz]=factors;
    const [,end,z]=scene.labels.at(-1);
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
    const pivot=center(scene,inspecting,view.target,view.detail);
    const [kx,ky,kz]=inspecting?[1,1,1]:factors;
    // Glow's 60 degree vertical field of view. Fit the nearer corners too,
    // and use the same magnification at the pivot in either projection.
    const focal=.5*h/Math.tan(Math.PI/6);
    const margin=scene.channel && view.detail ? 152 : 96;
    const fitX=focal/Math.max(1,(w-50)/2),fitY=focal/Math.max(1,(h-margin)/2);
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
        row(b*d,a*d,c,-1/(Math.max(60000*Math.max(kx,ky,kz),4*distance)),.5);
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
