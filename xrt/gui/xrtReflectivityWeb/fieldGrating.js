import {material, multiply as mul, divide, root, exponential} from './materials.js';
import {susceptibility} from './diffraction.js';
import {stackPlan} from './gratingStack.js';
import {matrix, product, combine, solve, scattering, frequency, interior} from './fieldMatrix.js';
import {grid,quantity,materialRegions} from './field.js';

const pi = Math.PI, air = [1,0], zero = [0,0];
const at = (v,i) => [v[2*i],v[2*i+1]];
const phase = ([x,y],d) => exponential([-y*d,x*d]);
const diagonal = v => matrix(v.length,(i,j) => i===j ? v[i] : zero);

async function profile(catalog,cfg,probe,period) {
    const {energy,samples} = probe;
    async function eps(m) {
        if (!m) return air;
        const [r,i] = susceptibility((await material(catalog,cfg.table,m))(energy));
        return [1+r,i];
    }
    const [base,bottom,top,zone] = await Promise.all([cfg.substrate,cfg.bottom,cfg.top,cfg.zone].map(eps));
    const media = [air,base,bottom,top,zone];
    const layers = [], edges = [];
    let height = 0, last = [[0,1,air]];
    // Cuts use fractions of the local period. Only outline changes of material.
    function append(d,cuts) {
        const face = height;
        height += d;
        if (cfg.optic!=='blazed') {
            for (const [i,[a,b,m]] of cuts.entries()) {
                if (m!==cuts.at(i-1)[2] && d) edges.push([a,face,a,height]);
                for (const [x,y,n] of last) {
                    const l = Math.max(x,a), r = Math.min(y,b);
                    if (m!==n && l<r) edges.push([l,face,r,face]);
                }
            }
        }
        if (d) layers.push({z:face,end:height,cuts});
        last = cuts;
    }
    if (cfg.optic==='blazed') {
        const cot = 1/Math.tan(cfg.blaze*pi/180), back = 1/Math.tan(cfg.antiblaze*pi/180);
        const depth = period/(cot+back), valley = back/(cot+back), steps = Math.floor(samples/4);
        edges.push([0,0,valley,depth],[valley,depth,1,0]);
        for (let i=0; i<steps; i++) {
            const u = (i+.5)/steps, left = valley*u, right = 1-(1-valley)*u;
            append(depth/steps,[[0,left,base],[left,right,air],[right,1,base]]);
        }
    } else {
        const plan = cfg.zone ? [[10*cfg.height,4,0,1]] :
            cfg.preset ? stackPlan(cfg).layers : [[10*cfg.depth,1,0,1]];
        const split = 1-cfg.aspect, stack = [];
        let cell = [];
        for (const [h,a,b,repeat] of plan) {
            if (h>0) cell.push([h/10,[[0,split,media[b]],[split,1,media[a]]].filter(([l,r]) => r>l)]);
            if (!repeat) continue;
            if (stack.length+repeat*cell.length>10000) throw new Error('Use at most 10,000 grating layers.');
            for (let i=0; i<repeat; i++) stack.push(...cell);
            cell = [];
        }
        for (const layer of stack.reverse()) append(...layer);
    }
    if (cfg.base>0) append(cfg.base,[[0,1,base]]);
    const substrate = cfg.base==null ? base : air;
    append(0,[[0,1,substrate]]);
    return {layers,substrate,edges,height,media};
}

// Fourier factorization of the same TE and TM operators as field_map._modes.
function operators(cuts,tangent,I,tm) {
    const n = tangent.length;
    function convolution(inverse) {
        const coefficients = Array.from({length:2*n-1},(_,j) => {
            const m = j-n+1;
            let re = 0, im = 0;
            for (const [a,b,value] of cuts) {
                const scale = m ? Math.sin(pi*m*(b-a))/(pi*m) : b-a;
                const angle = -pi*m*(a+b);
                const [x,y] = mul(inverse ? divide(air,value) : value,[Math.cos(angle),Math.sin(angle)]);
                re += scale*x;
                im += scale*y;
            }
            return [re,im];
        });
        return matrix(n,(i,j) => coefficients[i-j+n-1]);
    }
    const eps = convolution(false);
    if (!tm) {
        tangent.forEach((t,i) => eps[2*i*(n+1)] -= t*t);
        return {A:I,B:eps};
    }
    const D = diagonal(tangent.map(t => [t,0]));
    const longitudinal = solve(eps,D).map(v => -v);
    const B = I.slice();
    for (let i=0; i<n; i++) for (let j=0; j<2*n; j++) {
        const p = 2*i*n+j;
        B[p] += tangent[i]*longitudinal[p];
    }
    return {A:solve(convolution(true),I),B,longitudinal};
}

// Sample at most one period, starting exactly at the selected left edge.
// Wider views repeat that tile. Narrower ones retain all 256 columns.
let lateral;
function lateralGrid(nx,n,orders,[left,right]) {
    const start = left-Math.floor(left), span = Math.min(1,right-left);
    if (lateral?.n===n && lateral.start===start && lateral.span===span) return lateral;
    const x = Float64Array.from({length:nx},(_,j) => {
        const v = start+span*(j+.5)/nx;
        return v-Math.floor(v);
    });
    const basis = matrix(nx,(j,m) => phase(air,2*pi*(m-orders)*x[j]),n);
    // Classify pixel centres in FP64. A reversed pair denotes an interval
    // split across the ends of the tile, including views crossing a seam.
    const pixel = v => Math.min(nx,Math.ceil(nx*v/span-.5));
    function interval(a,b) {
        const lo = pixel(a-start+(a<start ? 1 : 0));
        const hi = pixel(b-start+(b<=start ? 1 : 0));
        if (a<start && start<b && lo===hi) return [0,nx];
        return [lo,hi];
    }
    lateral = {start,span,n,x,basis,interval};
    return lateral;
}

// Put a seam at each physical face and sample centre. Splitting a
// constant slice adds no geometric approximation. It lets the parallel
// solve recover both waves right at the samples, without interpolation.
function treeInput(layers,field,probe,tangent,beta2,beta,sub,admittance,y,substrate,gridX) {
    const {k,tm,kind,orders} = probe, n = tangent.length;
    const rows = new Float32Array(4*field.z.length);
    // Match the shader's four vec2f entries per slice. A binary section
    // has one interval embedded in a surrounding material. It may touch
    // the cell edge, as in a laminar profile, or fill a uniform support.
    const stride = 8, slabs = new Array(stride).fill(0); // upper radiation condition
    const unique = new Map();
    let row = 0;
    while (field.z[row]<0) {
        rows.set([0,k*field.z[row],0,256],4*row);
        row++;
    }
    for (const {z,end,cuts} of layers) {
        const outside = cuts[0][2];
        const [left,right,inside] = cuts[1] ?? cuts[0];
        const [lo,hi] = gridX.interval(left,right);
        const profileKey = [left,right,...outside,...inside].join(',');
        let start = z;
        function split(stop) {
            if (stop>start) {
                // Reuse identical scattering matrices between equally spaced
                // samples. Compare lengths at the exact GPU upload precision.
                const length = Math.fround(k*(stop-start));
                const key = profileKey+','+length;
                if (!unique.has(key)) unique.set(key,slabs.length/stride);
                slabs.push(length,unique.get(key),left,right,
                    outside[0]-1,outside[1],inside[0]-1,inside[1]);
            }
            start = stop;
        }
        while (field.z[row]<end) {
            split(field.z[row]);
            rows.set([slabs.length/stride,0,lo,hi],4*row);
            row++;
        }
        split(end);
    }
    const count = slabs.length/stride+1, base = 2**Math.ceil(Math.log2(count));
    const height = layers.at(-1)?.end ?? 0;
    for (; row<field.z.length; ++row)
        rows.set([count-1,k*(field.z[row]-height),0,0],4*row);
    const components = kind==='Normal flux' || (tm && kind!=='Phase') ? 2 : 1;
    const params = new Float32Array(8+8*n+slabs.length);
    params.set([y,+tm,substrate[0]-1,substrate[1],
        ['Intensity','Amplitude','Phase','Absorption','Normal flux'].indexOf(kind),components,
        base,k]);
    for (let i=0; i<n; i++)
        params.set([tangent[i],beta2[i],...beta[i],...sub[i],...admittance[i]],8+8*i);
    params.set(slabs,8+8*n);
    const source = new Float32Array(4*n);
    const normal = beta[orders][0];
    source[2*orders] = 2*normal/(y+normal);
    return {n,count,base,params,rows,source,fourier:gridX.basis,components,tm,repeats:unique.size<count-2};
}

export async function gratingField(catalog,cfg,probe,x) {
    const {angle,k,tm,orders,periods} = probe;
    if (!(Number.isInteger(orders) && orders>=1 && orders<=64 &&
          Number.isInteger(periods) && periods>=1 && periods<=8))
        throw new Error('Use 1–64 orders per side and 1–8 periods.');
    const radius = cfg.axis==='radius' ? x : probe.radius;
    if (cfg.outerWidth && (!(radius>0 && radius<=1) || (cfg.whole && radius<cfg.stopRatio)))
        throw new Error('Choose a positive radius in the illuminated part of the plate.');
    const period = cfg.zone ? cfg.period ?? 2*cfg.outerWidth/radius : 1e6/cfg.density;
    if (!(angle>0 && angle<=pi/2 && Number.isFinite(period) && period>0))
        throw new Error('Use a positive grazing angle and a finite period.');
    const {layers,substrate,edges,height,media} = await profile(catalog,cfg,probe,period);
    const field = grid(probe,height,Math.max(5,.12*height));
    const region = materialRegions(field,cfg);
    const roles = ['vacuum','substrate','bottom','top','zone'];
    region('vacuum',field.lo,0);
    for (const {z,end,cuts} of layers) {
        for (const [left,right,m] of cuts)
            region(roles[media.indexOf(m)],z,end,left,right);
    }
    region(roles[media.indexOf(substrate)],height,field.hi);
    const n = orders*2+1, nx = 256, s = Math.sin(angle), c = Math.cos(angle);
    const shifts = Array.from({length:n},(_,i) => (i-orders)*2*pi/(k*period));
    const tangent = shifts.map(t => c+t), beta2 = shifts.map(t => s*s-t*(2*c+t));
    const beta = beta2.map(v => root([v,0]));
    const sub = beta2.map(v => root([v+(substrate[0]-1),substrate[1]]));
    const admittance = sub.map(v => tm ? divide(v,substrate) : v);
    const y = Math.max(s,...sub.map(q => Math.hypot(...q)),1e-5);
    const gpu = probe.gpu;
    const gridX = lateralGrid(nx,n,orders,field.xRange);
    const {basis} = gridX;
    const blaze = cfg.optic==='blazed';
    let note = `Fourier ±${orders} · Sharp interfaces`;
    if (blaze) note += ` · ${Math.floor(probe.samples/4)} slices`;
    if (cfg.outerWidth) note += ` · Local r/R = ${+radius.toPrecision(5)}`;
    if (gpu && (probe.backend==='resident' || probe.backend==='auto')) {
        const job = treeInput(layers,field,probe,tangent,beta2,beta,sub,admittance,y,substrate,gridX);
        const values = await gpu.resident(job);
        return {...field,edges,values,note,periods,width:period*periods};
    }
    const I = diagonal(beta.map(() => air));
    let values = gpu ? null : new Float64Array(nx*field.z.length);
    const synthesis = gpu?.reconstruction(probe,n,gridX);
    function render(row,cuts,f,g,longitudinal) {
        const ez = !tm || probe.kind==='Phase' || probe.kind==='Normal flux' ? null :
            longitudinal ? product(longitudinal,f) :
            matrix(n,i => divide(mul([-tangent[i],0],at(f,i)),cuts[0][2]),1);
        if (synthesis) return synthesis.row(row,cuts,f,g,ez);
        for (let j=0; j<nx; j++) {
            let cut = 0;
            while (gridX.x[j]>=cuts[cut][1] && cut+1<cuts.length) cut++;
            let a=0,b=0,u=0,v=0,r=0,t=0;
            for (let m=0; m<2*n; m+=2) {
                const p = 2*n*j+m, re = basis[p], im = basis[p+1];
                a += re*f[m]-im*f[m+1];
                b += re*f[m+1]+im*f[m];
                u += re*g[m]-im*g[m+1];
                v += re*g[m+1]+im*g[m];
                if (ez) {
                    r += re*ez[m]-im*ez[m+1];
                    t += re*ez[m+1]+im*ez[m];
                }
            }
            values[row*nx+j] = quantity(probe,[a,b],[u,v],[r,t],cuts[cut][2]);
        }
    }

    // Reuse the few recurring profiles in a multilayer stack. Split thick
    // layers at sample centres to keep the transfer series bounded.
    const steps = [], cache = new Map();
    // A blaze has a distinct pair of operators at every height. Keep them
    // across planning, scattering and reconstruction within a per-map budget.
    const capacity = blaze ? Math.max(1,Math.floor(32*1024**2/(I.byteLength*(tm ? 5 : 3)))) : 8;
    function section(key,cuts) {
        if (!cache.has(key)) {
            if (cache.size>=capacity) cache.delete(cache.keys().next().value);
            const op = operators(cuts,tangent,I,tm);
            cache.set(key,{...op,rate:frequency(op.A,op.B),slices:new Map()});
        }
        return cache.get(key);
    }
    let row = 0;
    while (field.z[row]<0) row++;
    const above = row;
    for (const {z,end,cuts} of layers) {
        const key = blaze ? cuts : JSON.stringify(cuts);
        const d = end-z;
        if (field.z[row]<end && k*d*section(key,cuts).rate<=4) {
            const first = row;
            while (field.z[row]<end) row++;
            steps.push({key,cuts,d,first,last:row,end});
        } else {
            let start = z;
            while (field.z[row]<end) {
                steps.push({key,cuts,d:field.z[row]-start,first:row,last:row+1});
                start = field.z[row++];
            }
            steps.push({key,cuts,d:end-start});
        }
    }
    // The default blaze fits in one dispatch. For larger maps use the
    // same blocks for GPU batches and FP64 load checkpoints. Recompute
    // one block at a time on the forward pass to bound memory on both.
    const capacitySteps = Math.floor(32*1024**2/(2*I.byteLength));
    const block = steps.length<=capacitySteps ? Math.max(1,steps.length) :
        Math.min(capacitySteps,Math.ceil(Math.sqrt(steps.length)));
    const checkpoints = [], history = [];
    function cpuSlab(index) {
        const {key,cuts,d} = steps[index];
        const op = section(key,cuts), {slices} = op, size = d.toPrecision(14);
        if (!slices.has(size)) {
            if (slices.size>=(blaze ? 1 : 5)) slices.delete(slices.keys().next().value);
            slices.set(size,scattering(op,I,y,k*d));
        }
        return slices.get(size);
    }
    async function backward(start,load,save) {
        const stop = Math.min(start+block,steps.length);
        const matrices = gpu && await gpu.scatter(steps.slice(start,stop),section,n,k,y,
            i => cpuSlab(start+i));
        for (let i=stop-1; i>=start; --i) {
            const {R,T} = matrices ? matrices[i-start] : cpuSlab(i);
            const advance = solve(combine(I,product(R,load),-1),T);
            if (save) history.push({advance,load:steps[i].first==null ? null : load});
            load = combine(R,product(T,product(load,advance)));
        }
        return load;
    }
    let load = diagonal(admittance.map(([a,b]) => divide([y-a,-b],[y+a,b])));
    for (let i=Math.floor((steps.length-1)/block)*block; i>=0; i-=block) {
        if (i) checkpoints.push(load);
        load = await backward(i,load,i===0);
    }
    const source = matrix(n,i => i===orders ? air : zero,1);
    const lhs = combine(product(diagonal(beta),combine(I,load)),combine(I,load,-1),y);
    let down = solve(lhs,source.map(v => v*2*s));
    const reflected = combine(combine(down,product(load,down)),source,-1);
    for (let j=0; j<above; ++j) {
        const d = k*field.z[j];
        const up = matrix(n,i => mul(at(reflected,i),phase(beta[i],-d)),1);
        const inc = matrix(n,i => i===orders ? phase(beta[i],d) : zero,1);
        render(j,[[0,1,air]],combine(inc,up),product(diagonal(beta),combine(inc,up,-1)));
    }
    for (let i=0; i<steps.length; ++i) {
        if (i && i%block===0) await backward(i,checkpoints.pop(),true);
        const {advance,load:back} = history.pop();
        down = product(advance,down);
        if (back) {
            const up = product(back,down);
            const {first,last,end,key,cuts,d} = steps[i];
            const op = section(key,cuts);
            const f = combine(down,up), g = combine(down,up,-1).map(v => y*v);
            if (end==null) render(first,cuts,f,g,op.longitudinal);
            else {
                const sample = interior(op,k*d,f,g);
                for (let j=first; j<last; j++)
                    render(j,cuts,...sample((end-field.z[j])/d),op.longitudinal);
            }
        }
    }
    const exit = matrix(n,i => mul(at(down,i),divide([2*y,0],[y+admittance[i][0],admittance[i][1]])),1);
    for (; row<field.z.length; row++) {
        const f = matrix(n,i => mul(at(exit,i),phase(sub[i],k*(field.z[row]-height))),1);
        render(row,[[0,1,substrate]],f,product(diagonal(admittance),f));
    }
    if (synthesis) values = await synthesis.finish();
    return {...field,edges,values,note,periods,width:period*periods};
}
