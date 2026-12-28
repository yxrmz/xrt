// Orbit primitives in units of c / omega_u. Each row contains phase,
// integrals of px, py, |p|², transverse p = gamma*beta and weighted dp.
import C from './constants.js';
const pi = Math.PI, tau = 2*pi;

function velocity(u,m) {
    const s = Math.sin(u), c = Math.cos(u), length = tau*m;
    const window = 1-u/length+Math.sin(u/m)/tau;
    const plus = 1+1/m, minus = 1-1/m;
    const x = s-.5*(Math.sin(u*plus)/plus+Math.sin(u*minus)/minus);
    const y = 1-c-.5*((1-Math.cos(u*plus))/plus+(1-Math.cos(u*minus))/minus);
    return [window*c+x/length, window*s+y/length, window];
}

// Eight-point Gauss integration on panels of pi/4. Prefixes are independent
// of the radiation quadrature, including repeated interval boundaries.
function endMoments(m) {
    const offsets = [.1834346424956498,.525532409916329,.7966664774136267,.9602898564975363];
    const weights = [.362683783378362,.3137066458778873,.2223810344533745,.1012285362903763];
    const step = pi/4;
    function panel(start,width,base) {
        const q = base.slice();
        for (let i=0;i<4;i++) for (const sign of [-1,1]) {
            const [x,y] = velocity(start+width*(1+sign*offsets[i])/2,m);
            const w = width*weights[i]/2;
            q[0]+=w*x; q[1]+=w*y; q[2]+=w*x*x; q[3]+=w*y*y; q[4]+=w*x*y;
        }
        return q;
    }
    const prefix = [[0,0,0,0,0]];
    for (let j=0;j<8*m;j++) prefix.push(panel(j*step,step,prefix[j]));
    return u=>{
        const j = Math.min(8*m,Math.floor(u/step));
        return panel(j*step,u-j*step,prefix[j]);
    };
}

const grids = new WeakMap();
export function orbitGrid(plan) {
    if (grids.has(plan)) return grids.get(plan);
    const {intervals,nodes,ends:m,phase} = plan.orbit;
    const {K:ky,Kx:kx} = plan.m;
    const count = intervals*nodes, n = nodes-1;
    const grid = new Float64Array(8*count*(1+2*m));
    const moments = m && endMoments(m);
    const c = Math.cos(phase), s = Math.sin(phase);
    for (let i=0;i<nodes;i++) {
        const angle = pi*i/n;
        let weight = 1;
        for (let k=2;k<=n;k+=2)
            weight -= (k===n ? 1 : 2)*Math.cos(k*angle)/(k*k-1);
        weight *= (i===0 || i===n ? 1 : 2)*pi/(n*intervals);
        for (let j=0;j<intervals;j++) {
            const point = j*nodes+i;
            const t = pi*((2*j+1-Math.cos(angle))/intervals-1);
            const px = ky*Math.cos(t), py = -kx*Math.cos(t+phase);
            const ix = ky*Math.sin(t), iy = -kx*Math.sin(t+phase);
            const ip2 = ((kx*kx+ky*ky)*t+ix*px+iy*py)/2;
            grid.set([t,ix,iy,ip2,px,py,-ix*weight,-iy*weight],8*point);
            for (let end=0;end<m;end++) {
                const u = tau*end+t+pi;
                const [x,y,window] = velocity(u,m);
                const [a,b,aa,bb,ab] = moments(u);
                for (const side of [-1,1]) {
                    const sn = side*Math.sin(u), off = 1+end+(side>0?m:0);
                    const q = side*((ky*ky+(kx*c)**2)*aa+(kx*s)**2*bb)+kx*kx*c*s*(.5-2*ab);
                    grid.set([side*u,-side*ky*a,kx*(side*c*a-s*b+s),q,
                        -ky*x,kx*(c*x-side*s*y),ky*weight*window*sn,
                        -kx*weight*window*(c*sn+s*Math.cos(u))],8*(off*count+point));
                }
            }
        }
    }
    grids.set(plan,grid);
    return grid;
}

// Centered phase of the exit and signed interference of the body. Form
// the detuning before the WebGPU conversion to single precision.
function factors(order,n) {
    const k = Math.round(order), x = pi*(order-k), parity = k%2 ? -1 : 1;
    const body = x===0 ? n : Math.sin(n*x)/Math.sin(x);
    const sign = n%2 ? parity : 1;
    return [n%2?body:body*parity,sign*Math.cos(n*x),sign*Math.sin(n*x)];
}

export function rays(plan,step,first,count) {
    const {axes:[e,x,z],m,orbit:{period,n,R0},spread,current} = plan;
    const samples = spread ? C.spread : [[0,1]];
    const mean = 1+(m.K*m.K+m.Kx*m.Kx)/2;
    const rows = new Float64Array(count*10);
    for (let i=0;i<count;i++) {
        const index = first+i, point = Math.floor(index/samples.length);
        const [node,weight] = samples[index%samples.length];
        const gamma = m.gamma*(1+spread*node), u = 1/(gamma*gamma);
        const energy = e.start+(step.first+Math.floor(point/(x.size*z.size)))*e.step;
        // A physical wavefront can request irregular source-frame directions.
        const theta = step.angles?.[2*point] ?? x.start+(point%x.size-x.pad)*x.step;
        const psi = step.angles?.[2*point+1] ?? z.start+(Math.floor(point/x.size)%z.size-z.pad)*z.step;
        const wu = tau/(period*C.e2wc)*(1-mean*u/2);
        const distance = R0*C.e2wc*wu, f = energy*u/(2*wu);
        const h = gamma*(R0?distance*Math.tan(theta):theta);
        const v = gamma*(R0?distance*Math.tan(psi):psi);
        const mult = R0 ? [1,1,0] : factors(f*(mean+h*h+v*v),n);
        const scale = C.alpha*current*weight/(C.charge*energy*u*tau*tau);
        rows.set([f,h,v,u,distance,...mult,scale,energy*C.charge],10*i);
    }
    return rows;
}

export function accumulate(out,first,rows,fields,spread) {
    const samples = spread ? C.spread.length : 1;
    for (let i=0;i<fields.length/4;i++) {
        const dst = 4*Math.floor((first+i)/samples);
        for (let pol=0;pol<2;pol++) {
            const k = 4*i+pol*2;
            const flux = (fields[k]**2+fields[k+1]**2)*rows[10*i+8];
            out[dst+pol] += flux;
            out[dst+pol+2] += flux*rows[10*i+9];
        }
    }
    return out;
}

export function regions({orbit:{n,ends,intervals,nodes,R0},m}) {
    const count = intervals*nodes, body = R0?n:1;
    const slip = .5+.25*(m.K*m.K+m.Kx*m.Kx);
    const parts = [];
    for (let p=0;p<body;p++) {
        const t = R0?pi*(2*p+1-n):0;
        parts.push([0,count,t,slip*t,0]);
    }
    if (ends) for (const side of [-1,1]) {
        const t = R0?side*pi*n:0;
        parts.push([count*(side<0?1:1+ends),count*ends,t,slip*t,side]);
    }
    return parts;
}
