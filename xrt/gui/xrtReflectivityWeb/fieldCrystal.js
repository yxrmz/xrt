import {multiply as mul, divide, root, exponential} from './materials.js';
import {crystal} from './diffraction.js';
import {grid} from './field.js';

const add = ([x,y],[u,v]) => [x+u,y+v];
const sub = ([x,y],[u,v]) => [x-u,y-v];
const scale = ([x,y],s) => [x*s,y*s];
const timesI = ([x,y],s) => [-y*s,x*s];
const norm = ([x,y]) => x*x+y*y;

// Strain-Gradient Expansion (SGE) for one TT interval (materials/pytte_reduced.py). Recurse
// backwards near zero to avoid subtracting nearly equal hyperbolic functions.
function interval(d,g,B,H,h,laue) {
    const a = timesI(d,-h/2), b = scale(mul(B,H),h*h), q = add(b,mul(a,a));
    const r = root(q), shift = laue ? 0 : Math.max(0,r[0]-4);
    const ep = exponential([r[0]-shift,r[1]]), em = exponential([-r[0]-shift,-r[1]]);
    const c = scale(add(ep,em),.5);
    const s = norm(r) ? divide(sub(ep,em),scale(r,2)) : [1,0];
    let trace = c, t = s, x = s, w = [0,0];
    if (g) {
        const f = [c,s];
        if (norm(q)<121**2) {
            let u = [1,0], v = [0,0];
            for (let j=35; j>=1; --j) {
                if (j<=10) f[j] = u;
                [u,v] = [add(u,scale(mul(q,v),1/(4*j*j-1))),u];
            }
            const factor = scale(add(mul([u[0],-u[1]],c),mul([v[0],-v[1]],s)),1/(norm(u)+norm(v)));
            let factorial = 1;
            for (let j=1; j<=10; j++) {
                f[j] = scale(mul(factor,f[j]),1/factorial);
                factorial *= 2*j*(2*j+1);
            }
        } else {
            f[2] = divide(sub(c,s),scale(q,2));
            for (let j=2; j<10; ++j)
                f[j+1] = divide(sub(f[j-1],scale(f[j],(4*j-2)*(j-1))),scale(q,4*j*(j-1)));
        }
        const k = -.5*g*h*h, k2 = -k*k;
        const series = (p,l,m) => add(p,scale(add(l,scale(m,k2)),k2));
        const poly = (j,l,m,n=0) => add(scale(f[j],l),mul(b,add(scale(f[j+1],m),
            n ? scale(mul(b,f[j+2]),n) : [0,0])));
        trace = add(c,scale(mul(b,series(scale(f[3],1/3),scale(poly(5,18,25),2/15),
            scale(poly(7,405,1323,980),8/63))),k2));
        t = add(s,scale(mul(b,series(scale(f[4],2),poly(6,24,40),poly(8,720,2688,2240))),k2));
        x = add(t,scale(series(scale(f[3],2),poly(5,24,40),poly(7,720,2688,2240)),k2));
        w = timesI(series(f[2],poly(4,6,8),poly(6,120,384,280)),k);
    }
    const at = mul(a,t);
    return [add(trace,at),timesI(mul(B,add(x,w)),-h),timesI(mul(H,sub(x,w)),h),sub(trace,at),shift];
}

export async function crystalField(catalog,cfg,probe) {
    const {energy,degrees,kind,tm} = probe;
    const {columns,ray} = await crystal(catalog,cfg,[energy]);
    const {incident,outgoing,g0,d0,gradient:g,pol,...coupling} = ray(columns[0],degrees);
    const laue = cfg.geometry.startsWith('Laue'), thickness = cfg.thickness*1000; // µm
    const height = thickness*1000; // nm
    const field = grid(probe,height,0);
    if (field.lo<0 || field.hi>height) throw new Error('Choose depths within the crystal.');
    const projection = tm ? pol : 1;
    const B = scale(coupling.B,projection), H = scale(coupling.H,projection);
    const n = Math.max(1,Math.ceil(thickness*Math.max(Math.sqrt(Math.abs(g)),
        (norm(mul(B,H))**.25+Math.abs(d0[1]))/4)));
    if (n>100000) throw new Error('Too many depth intervals for this crystal field.');
    const samples = field.z.map(z => z/1000);
    const faces = [...new Set([...samples,...Array.from({length:n+1},(_,i) => i*thickness/n)])].sort((a,b)=>a-b);
    const plus = new Array(faces.length), minus = new Array(faces.length);
    plus[0] = [1,0];
    minus[laue ? 0 : faces.length-1] = [0,0];
    // Laue is an initial value problem. For Bragg, start with no return
    // at the rear face and propagate ratios to keep thick slabs bounded.
    for (let j=1; j<faces.length; j++) {
        const i = laue ? j-1 : faces.length-1-j;
        const dz = faces[i+1]-faces[i], d = [d0[0]-g*(faces[i]+dz/2),d0[1]];
        const [a,b,l,m,shift] = interval(d,g,B,H,laue ? -dz : dz,laue);
        const phase = exponential([-(g0[1]-d[1]/2)*dz-shift,(g0[0]-d[0]/2)*dz]);
        if (laue) {
            plus[i+1] = mul(phase,add(mul(a,plus[i]),mul(b,minus[i])));
            minus[i+1] = mul(phase,add(mul(l,plus[i]),mul(m,minus[i])));
        } else {
            const den = add(a,mul(b,minus[i+1]));
            minus[i] = divide(add(l,mul(m,minus[i+1])),den);
            plus[i+1] = divide(phase,den);
        }
    }
    if (!laue) for (let i=1; i<faces.length; i++) {
        plus[i] = mul(plus[i],plus[i-1]);
        minus[i] = mul(plus[i],minus[i]);
    }
    const mean = kind==='Normal flux' || kind==='Absorption';
    const nx = mean ? 1 : 256;
    const values = new Float64Array(nx*samples.length);
    const [left,right] = field.xRange;
    // As for gratings, the canvas repeats a single full-resolution tile.
    const start = left-Math.floor(left), span = Math.min(1,right-left);
    const angle = j => 2*Math.PI*(start+span*(j+.5)/nx);
    const cosine = Float64Array.from({length:nx},(_,j) => Math.cos(angle(j)));
    const sine = Float64Array.from({length:nx},(_,j) => Math.sin(angle(j)));
    let i = 0;
    samples.forEach((z,row) => {
        while (faces[i]<z) i++;
        const u = plus[i], v = minus[i], uv = norm(u), vv = norm(v);
        if (mean) values[row] = -incident*uv-outgoing*vv;
        else for (let j=0; j<nx; j++) {
            const re = v[0]*cosine[j]-v[1]*sine[j], im = v[1]*cosine[j]+v[0]*sine[j];
            const intensity = (u[0]+projection*re)**2+(u[1]+projection*im)**2+(1-projection**2)*vv;
            values[row*nx+j] = kind==='Phase' ? Math.atan2(u[1]+projection*im,u[0]+projection*re) :
                kind==='Amplitude' ? Math.sqrt(Math.max(0,intensity)) : intensity;
        }
    });
    if (kind==='Absorption') {
        const flux = values.slice();
        for (let j=0; j<flux.length; j++) {
            const a = Math.max(0,j-1), b = Math.min(flux.length-1,j+1);
            values[j] = (flux[a]-flux[b])/((b-a)*field.dz);
        }
    }
    return {...field,values,width:mean ? 0 : probe.periods,periods:probe.periods,xUnit:'x/d',
            depthRange:[0,height],
            note:'Two-wave crystal field',
            grazing:Math.asin(-incident)*180/Math.PI};
}
