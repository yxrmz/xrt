import {sectionPoint} from './model.js';

// Both hosts use the same map box. With a finite transverse beam the exit
// profile becomes an independently movable, phase-inspectable depth plane.
export function beamSlices($,solver,redraw) {
    const box=$('map').closest('.mapbox');
    const depth=$('sliceDepth'),across=$('sliceAcross');
    let model,readback,quantity,peak;
    const rear=m=>m.laue || m.forward;
    const length=x=>+(x.toFixed(3))+' µm';
    function update() {
        const m=model;
        if(!m?.grid3d)return;
        const {dr,ny,nz}=m.grid3d;
        const z=depth.valueAsNumber, r=-m.along*across.valueAsNumber;
        if(m.sliceZ!==z*m.thickness/nz)readback=null;
        m.sliceZ=z*m.thickness/nz;
        m.sliceR=r*dr;
        $('depthValue').textContent=length(m.sliceZ);
        $('acrossValue').textContent=length(across.valueAsNumber*dr);
        $('depthLine').style.top=(100*z/nz)+'%';
        $('acrossLine').style.top=(50-50*across.valueAsNumber/(ny/2-1))+'%';
        $('faceLabel').textContent=z===0?'Entrance face':z===nz?'Rear face':'Depth '+length(m.sliceZ);
        $('exitValue').textContent='';
        solver.slice(z,r+ny/2,m);
        redraw();
    }
    depth.oninput=across.oninput=update;
    $('toExit').onclick=()=>{
        depth.value=rear(model)?model.grid3d.nz:0;
        across.value=0;
        update();
    };
    function setFromMap(e) {
        const b=e.currentTarget.getBoundingClientRect();
        const f=Math.max(0,Math.min(1,(e.clientY-b.top)/b.height));
        if(e.currentTarget===$('map'))depth.value=Math.round(model.grid3d.nz*f);
        else across.value=Math.round((1-2*f)*(model.grid3d.ny/2-1));
        update();
    }
    let cursor=0;
    function reset() {
        cursor++;
        $('cursor').hidden=true;
        $('exitValue').textContent='';
    }
    async function inspect(e) {
        const m=model, token=++cursor;
        const bounds=$('plane').getBoundingClientRect();
        const u=(e.clientX-bounds.left)/bounds.width;
        const v=(e.clientY-bounds.top)/bounds.height;
        if(u<0 || u>1)return reset();
        $('cursor').hidden=false;
        $('cursor').style.left=(e.clientX-box.getBoundingClientRect().left)+'px';
        if(v<0 || v>1) { $('exitValue').textContent='';return; }
        const {dx,dr,nx,ny}=m.grid3d;
        const j=Math.round((m.left+u*(m.right-m.left)-m.center-m.drift*m.sliceZ)/dx)+nx/2;
        const i=Math.round(m.along*(2*v-1)*(ny/2-1))+ny/2;
        if(j<0 || j>=nx) { $('exitValue').textContent='Outside FFT window';return; }
        if(m.inspectDirections && m.bundle?.values) {
            const k=2*(i*nx+j);
            const s=m.bundle.values[k],r=m.bundle.values[k+1];
            $('exitValue').textContent=Number.isFinite(s)?
                'S '+s.toFixed(3)+' · M '+r.toFixed(3)+' µrad':'Direction unresolved';
            $('plane').title='S = sagittal, M = meridional, relative to the central carrier';
            return;
        }
        readback ??= solver.readPlane(depth.valueAsNumber,m);
        const request=readback;
        const data=await request;
        if(!data || token!==cursor || model!==m || request!==readback)return;
        const k=2*(i*nx+j),a=data[k],b=data[k+1];
        const power=a*a+b*b;
        const phase=power>peak*1e-8?Math.atan2(b,a).toFixed(3)+' rad':'undefined';
        const s=m.center+m.drift*m.sliceZ+(j-nx/2)*dx;
        const [x,y]=sectionPoint(m,s,m.sliceZ,(i-ny/2)*dr);
        const level=quantity==='intensity'?'I '+power.toPrecision(4):'|D| '+Math.sqrt(power).toPrecision(4);
        $('exitValue').textContent=level+' · φ '+phase;
        $('plane').title='ΔX '+length(-m.along*(y-m.sagittal))+' · ΔY '+length(m.along*(x-m.meridian));
    }
    return (m,result,kind)=>{
        quantity=kind;
        peak=result.peak;
        const phase=kind==='phase', amplitude=kind==='amplitude';
        if(m===model && m.grid3d) {reset();return;}
        const enabled=Boolean(m.grid3d);
        box.classList.toggle('beam3d',enabled);
        for(const key of ['plane','slices','acrossLine','depthLine'])$(key).hidden=!enabled;
        $('profile').toggleAttribute('hidden',enabled);
        $('faceAxis').textContent=enabled?'Across (µm)':phase?'φ (rad)':amplitude?'|D| / |D|ₘₐₓ':'I / Iₘₐₓ';
        $('faceTitle').textContent=enabled?'':'Exit · ';
        $('map').onclick=$('plane').onclick=enabled?setFromMap:null;
        reset();
        readback=null;
        const previous=model;
        model=m;
        const labels=$('iaxis').children;
        if(!enabled) {
            (phase?['π','0','−π']:['1','0.5','0']).forEach((text,i)=>labels[i].textContent=text);
            $('profile').setAttribute('aria-label','Exit '+kind+(phase?' in radians':' relative to the face maximum'));
            return exitProfile(m,result,$,kind);
        }
        const {ny,nz,dr}=m.grid3d;
        m.rExtent=(ny/2-1)*dr;
        [m.rExtent,0,-m.rExtent].forEach((r,i)=>labels[i].textContent=+r.toPrecision(3));
        depth.max=nz;
        across.max=ny/2-1;
        across.min=1-ny/2;
        if(!previous?.grid3d || previous.laue!==m.laue || previous.forward!==m.forward) {
            depth.value=rear(m)?nz:0;
            across.value=0;
        }
        box.onpointermove=inspect;
        box.onpointerleave=box.onpointercancel=reset;
        update();
    };
}

// Display the same samples and physical support as view.wgsl. The map uses
// a global peak, but the exit curve gets its own linear scale so that even
// strongly attenuated outputs remain visible.
export function profileData(m,row,quantity='intensity',envelope,maximum) {
    const {left,right,dx,thickness:t,v0,vh}=m;
    const center=m.center+m.drift*(m.laue || m.forward?t:0);
    const phase=quantity==='phase';
    const outside=phase?NaN:0;
    function sample(i,j=i,t=0) {
        if(phase) {
            const a=envelope[2*i]*(1-t)+envelope[2*j]*t;
            const b=envelope[2*i+1]*(1-t)+envelope[2*j+1]*t;
            return a*a+b*b>maximum*1e-8?Math.atan2(b,a):NaN;
        }
        const value=row[i]+(row[j]-row[i])*t;
        return quantity==='amplitude'?Math.sqrt(value):value;
    }
    const impulse=m.laue && m.sigma===0;
    const lo=impulse ? v0*t : left, hi=impulse ? vh*t : right;
    // The two-phase shader stores each half from its edge to the centre
    // with a quadratic spacing. Mirror the coordinate used by view.wgsl.
    const half=row.length/2, span=(hi-lo)/2;
    const at=x=>{
        if(x<lo || x>hi)return outside;
        const edge=Math.min(x-lo,hi-x);
        const jEdge=m.fan ? (half-1)*Math.sqrt(edge/span) : 0;
        const f=m.fan ? (x<center?jEdge:row.length-1-jEdge) : (x-center)/dx+half;
        if(f<0 || f>row.length-1)return outside;
        const j=Math.min(row.length-2,Math.floor(f));
        return sample(j,j+1,f-j);
    };
    const points=[];
    if(!phase && lo>left)points.push([left,0],[lo,0]);
    points.push([lo,at(lo)]);
    for(let i=0;i<row.length;i++) {
        const r=Math.min(i,row.length-1-i)/(half-1);
        const x=m.fan ? (i<half ? lo+span*r*r : hi-span*r*r) : center+(i-half)*dx;
        if(x>lo && x<hi)points.push([x,sample(i)]);
    }
    points.push([hi,at(hi)]);
    if(!phase && hi<right)points.push([hi,0],[right,0]);
    const peak=phase?Math.PI:points.reduce((max,[,v])=>Math.max(max,v),0);
    let path='',last=NaN;
    for(const [x,v] of points) {
        // Do not draw a vertical line through a wrap or a dark region.
        if(Number.isFinite(v)) {
            const move=!Number.isFinite(last) || (phase && Math.abs(v-last)>Math.PI);
            const y=phase?50-50*v/Math.PI:100-100*v/(peak||1);
            path+=(move?'M':' ')+(1000*(x-left)/(right-left)).toFixed(3)+','+y.toFixed(3);
        }
        last=v;
    }
    return {at,peak,path};
}

export function exitProfile(m,result,$,quantity) {
    const {at,peak,path}=profileData(m,result.exit,quantity,result.envelope,result.peak);
    const phase=quantity==='phase', amplitude=quantity==='amplitude';
    const unit=m.sigma?' × incident':amplitude?' µm⁻¹':' µm⁻²';
    const level=v=>(v && v<1e-3?v.toExponential(2):v.toPrecision(4))+unit;
    const rear=m.laue || m.forward;
    const label=rear?'Rear face':'Entrance face';
    $('curve').setAttribute('d',path);
    $('area').setAttribute('d',phase?'':path+' L1000,100 0,100 Z');
    const reset=()=>{
        $('cursor').hidden=true;
        $('faceLabel').textContent=label;
        $('exitValue').textContent=phase?'−π to π rad':'Peak '+level(peak);
    };
    reset();
    const box=$('map').closest('.mapbox');
    box.onpointermove=e=>{
        const bounds=$('map').getBoundingClientRect();
        const u=(e.clientX-bounds.left)/bounds.width;
        if(u<0 || u>1)return reset();
        const x=m.left+u*(m.right-m.left);
        $('cursor').hidden=false;
        $('cursor').style.left=(e.clientX-box.getBoundingClientRect().left)+'px';
        const [a,b]=sectionPoint(m,x,rear ? m.thickness : 0);
        const dx=-m.along*(b-m.sagittal), dy=m.along*(a-m.meridian);
        $('faceLabel').textContent=(m.azimuth || m.surfaceAzimuth ? 'ΔX '+(+dx.toFixed(2))+' · ' : '')+
            'ΔY '+(+dy.toFixed(2))+' µm';
        const v=at(x);
        $('exitValue').textContent=phase?(Number.isFinite(v)?'φ '+v.toFixed(3)+' rad':'φ undefined'):
            (amplitude?'|D| ':'I ')+level(v);
    };
    box.onpointerleave=reset;
    box.onpointercancel=reset;
}
