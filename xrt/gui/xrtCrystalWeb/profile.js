import {sectionPoint} from './model.js';

// Display the same samples and physical support as view.wgsl. The map uses
// a global peak, but the exit curve gets its own linear scale so that even
// strongly attenuated outputs remain visible.
export function profileData(m,row) {
    const {left,right,dx,thickness:t,v0,vh}=m;
    const center=m.center+m.drift*t;
    const impulse=m.laue && m.sigma===0;
    const lo=impulse ? v0*t : left, hi=impulse ? vh*t : right;
    // The two-phase shader stores each half from its edge to the centre
    // with a quadratic spacing. Mirror the coordinate used by view.wgsl.
    const half=row.length/2, span=(hi-lo)/2;
    const at=x=>{
        if(x<lo || x>hi)return 0;
        const edge=Math.min(x-lo,hi-x);
        const jEdge=m.fan ? (half-1)*Math.sqrt(edge/span) : 0;
        const f=m.fan ? (x<center?jEdge:row.length-1-jEdge) : (x-center)/dx+half;
        if(f<0 || f>row.length-1)return 0;
        const j=Math.min(row.length-2,Math.floor(f));
        return row[j]+(row[j+1]-row[j])*(f-j);
    };
    const points=[];
    if(lo>left)points.push([left,0],[lo,0]);
    points.push([lo,at(lo)]);
    for(let i=0;i<row.length;i++) {
        const r=Math.min(i,row.length-1-i)/(half-1);
        const x=m.fan ? (i<half ? lo+span*r*r : hi-span*r*r) : center+(i-half)*dx;
        if(x>lo && x<hi)points.push([x,row[i]]);
    }
    points.push([hi,at(hi)]);
    if(hi<right)points.push([hi,0],[right,0]);
    const peak=points.reduce((max,[,v])=>Math.max(max,v),0);
    const path=points.map(([x,v])=>
        (1000*(x-left)/(right-left)).toFixed(3)+','+(100-100*v/(peak||1)).toFixed(3)
    ).join(' ');
    return {at,peak,path:'M'+path};
}

export function exitProfile(m,row,$) {
    const {at,peak,path}=profileData(m,row);
    const unit=m.sigma?' × incident':' µm⁻²';
    const intensity=v=>(v && v<1e-3?v.toExponential(2):v.toPrecision(4))+unit;
    const rear=m.laue || m.forward;
    const label=rear?'Rear face':'Entrance face';
    $('curve').setAttribute('d',path);
    $('area').setAttribute('d',path+' L1000,100 0,100 Z');
    const reset=()=>{
        $('cursor').hidden=true;
        $('faceLabel').textContent=label;
        $('exitValue').textContent='Peak '+intensity(peak);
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
        $('exitValue').textContent='I '+intensity(at(x));
    };
    box.onpointerleave=reset;
    box.onpointercancel=reset;
}
