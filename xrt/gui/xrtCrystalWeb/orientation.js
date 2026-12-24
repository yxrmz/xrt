import {compliance,orientationMatrix} from './crystal.js';

// Cut the periodic basis through one occupied site. Two lattice translations
// are free. The third must make h·(site-origin+translation) zero.
function atomicLayer(cell,{vector,hkl}) {
    const align=orientationMatrix(vector,0,0);
    const dot=(r,x)=>r[0]*x[0]+r[1]*x[1]+r[2]*x[2];
    function planar(fractional) {
        const p=cell.direct.map(row=>dot(row,fractional));
        return [dot(align[0],p),-dot(align[1],p)];
    }
    const sites=Object.values(cell.atoms).flatMap(a=>a.sites).filter(p=>p[3]>0);
    const origin=sites[0];
    const i=hkl.map(Math.abs).indexOf(Math.max(...hkl.map(Math.abs)));
    const j=(i+1)%3,k=(i+2)%3;
    const points=[];
    for(const site of sites) {
        const delta=site.slice(0,3).map((q,n)=>q-origin[n]);
        for(let u=-8;u<=8;u++)for(let v=-8;v<=8;v++) {
            const p=delta.slice();
            p[j]+=u;
            p[k]+=v;
            p[i]=-(hkl[j]*p[j]+hkl[k]*p[k])/hkl[i];
            const shift=p[i]-delta[i];
            if(Math.abs(shift-Math.round(shift))>1e-6)continue;
            const [x,y]=planar(p);
            points.push({x,y,r:Math.hypot(x,y)});
        }
    }
    points.sort((a,b)=>a.r-b.r);
    // The [k −h 0] row lies in the selected plane even for noncubic cells.
    const [h,b]=hkl;
    const gcd=(a,b)=>b ? gcd(b,a%b) : a;
    const g=gcd(Math.abs(h),Math.abs(b));
    const row=g ? [b/g,-h/g,0] : [1,0,0];
    const [x,y]=planar(row);
    const radius=points[Math.min(points.length-1,60)].r || Math.hypot(x,y);
    return {points:points.filter(p=>p.r<radius*1.02),radius,row,angle:Math.atan2(y,x)};
}
let cached;

function canvas(el) {
    const w=el.clientWidth,h=el.clientHeight,s=window.devicePixelRatio||1;
    el.width=w*s; el.height=h*s;
    const ctx=el.getContext('2d');
    ctx.scale(s,s);
    ctx.translate(w/2,h/2);
    ctx.textAlign='center';
    ctx.font='600 12px system-ui';
    function line(x,y,X,Y,color,width=1) {
        ctx.strokeStyle=color;
        ctx.lineWidth=width;
        ctx.beginPath(); ctx.moveTo(x,y); ctx.lineTo(X,Y); ctx.stroke();
    }
    return {ctx,line,w,h};
}

export function orientation({rotation,azimuth,surfaceAzimuth,phi,cut},cell,$) {
    const a=rotation*Math.PI/180, c=Math.cos(phi),s=Math.sin(phi);
    const teal='#007f78',navy='#3b5db8';
    const turn=surfaceAzimuth*Math.PI/180;
    $('cutLabel').textContent=surfaceAzimuth ? 'Cut at '+surfaceAzimuth+'° about Z' : 'Meridional section';
    {
        const {ctx,line,w,h}=canvas($('side'));
        const L=w*.45,r=Math.min(h*.44,L*.84),b=r*.44;
        ctx.fillStyle='#edf3f9';
        ctx.fillRect(-L,-b,2*L,2*b);
        ctx.save();
        ctx.beginPath();ctx.rect(-L,-b,2*L,2*b);ctx.clip();
        ctx.rotate(phi);
        for(let i=-14;i<=14;i++)line(-2*L,i*12,2*L,i*12,i? '#98bcc3':teal,i?1:2.5);
        ctx.restore();
        for (const d of [-b,b])line(-L,d,L,d,navy,1.5);
        function normal(x,y,u,v,label,color) {
            ctx.save();ctx.translate(x,y);
            ctx.rotate(Math.atan2(v,u));line(0,0,Math.hypot(u,v),0,color,1.8);
            ctx.translate(Math.hypot(u,v),0);
            ctx.fillStyle=color;
            ctx.beginPath();ctx.moveTo(0,0);ctx.lineTo(-7,-3);ctx.lineTo(-7,3);ctx.fill();
            ctx.restore();ctx.fillStyle=color;ctx.fillText(label,x+u+9,y+v+4);
        }
        normal(-L*.7,-b,0,-r*.39,'n',navy);
        normal(0,0,s*r*.91,-c*r*.91,'H',teal);
    }
    {
        const {ctx,line,w,h}=canvas($('face'));
        const key=cut.hkl.join(',');
        if(cached?.cell!==cell || cached.key!==key)
            cached={cell,key,...atomicLayer(cell,cut)};
        const {points,radius,row,angle}=cached;
        const r=Math.min(w,h)*.44,d=.91*r/radius;
        $('rowLabel').textContent='['+row.join(' ').replaceAll('-','−')+']';
        ctx.fillStyle='#edf5f6';ctx.strokeStyle='#abcecc';
        ctx.beginPath();ctx.arc(0,0,r,0,2*Math.PI);ctx.fill();ctx.stroke();
        ctx.setLineDash([4,4]);line(-r-9,0,r+9,0,navy,1.4);ctx.setLineDash([]);
        ctx.save();
        ctx.rotate(-a);
        for(const {x,y} of points) {
            const marked=Math.abs(x*Math.sin(angle)-y*Math.cos(angle))<1e-5;
            ctx.fillStyle=marked?teal:'#7996ac';
            ctx.beginPath();ctx.arc(x*d,y*d,r*(marked ? .062 : .04),0,Math.PI*2);ctx.fill();
        }
        ctx.rotate(angle);
        line(-.9*r,0,.95*r,0,teal,2);
        ctx.fillStyle=teal;
        ctx.beginPath();ctx.moveTo(r+6,0);ctx.lineTo(r-2,-4);ctx.lineTo(r-2,4);ctx.fill();
        ctx.restore();
        // Looking along H removes the rocking angle from the beam projection.
        ctx.rotate(-azimuth*Math.PI/180);
        line(-r-4,0,-.26*r,0,'white',4);
        line(-r-4,0,-.26*r,0,'#e95812',2);
        ctx.translate(-.16*r,0);
        ctx.fillStyle='#e95812';
        ctx.beginPath();ctx.moveTo(0,0);ctx.lineTo(-9,-4);ctx.lineTo(-9,4);ctx.fill();
    }
    const modulus=$('modulus');
    modulus.textContent=cell.compliance ?
        (1/compliance(cell,cut.vector,phi,a,turn)[0][0]).toFixed(1)+' GPa' : 'Unavailable';
}
