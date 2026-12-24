import C from './constants.js';

export const labels = ['Energy (eV)', 'θ (mrad)', 'φ (mrad)'];
export const presets = {
    bm: {name:'Example 01 · Bending magnet', kind:'bm', eE:3, eI:.1, B0:1.7},
    w: {name:'Example 01 · Wiggler', kind:'w', eE:3, eI:.1, K:13, period:80, n:10},
    u: {name:'Example 01 · Planar U30', kind:'u', eE:3, eI:.5, K:1.45, period:30, n:40,
        limits:[[6600,7200,81,6900],[-.5,.5,31,0],[-.5,.5,31,0]]},
    eu: {name:'Example 01 · Elliptical U30', kind:'u', eE:3, eI:.5, K:1.45, Kx:1.45, phaseDeg:90,
        period:30, n:40, limits:[[6600,7200,81,6900],[-.6,.6,31,0],[-.6,.6,31,0]]},
    wu: {name:'Example 01 · K = 13, coherent', kind:'u', eE:3, eI:.5, K:13, period:80, n:10,
        limits:[[6600,7200,31,6900],[-2,2,17,0],[-1,1,13,0]]},
    biomax: {name:'BioMAX · IVU18.5 with ends', kind:'u', eE:3, eI:.5, K:1.92, period:18.5, n:108,
        terminationPeriods:2, betaX:9, betaZ:2, eEpsilonX:.263, eEpsilonZ:.008,
        limits:[[100,200100,201,6900],[-.1,.1,101,0],[-.05,.05,101,0]]},
    balder: {name:'Balder · W50 wiggler', kind:'w', eE:3, eI:.14, K:8.446*.9, period:50, n:39,
        eSigmaX:48.66, eSigmaZ:6.197, eEpsilonX:.263, eEpsilonZ:.008,
        limits:[[50,300050,241,6900],[-7/36,7/36,81,0],[-.2/36,.2/36,41,0]]},
    bioxas: {name:'BioXAS · Flat-top wiggler', kind:'w', eE:2.9, eI:.25, K:35, period:150, n:11,
        betaX:9.1, betaZ:2.8, eEpsilonX:18.1, eEpsilonZ:.0362,
        limits:[[7998,8002,51,8000],[-1,1,81,0],[-.375,.375,221,0]]}
};

function requireValue(valid, message) {
    if (!valid) throw Error(message);
}

export function magnet(c) {
    const gamma = c.eE*C.gammaPerGeV;
    const periodic = c.kind==='w' || c.kind==='u';
    const K = periodic ? (c.fieldMode === 'B0' ? c.B0*c.period/C.K2B : c.K) : 0;
    const B = periodic ? K*C.K2B/c.period :
        c.fieldMode === 'rho' ? C.radius*gamma/c.rho : c.B0;
    const poles = c.kind === 'w' ? 2*c.n : 1;
    const Kx = c.kind==='u' ? (c.Kx ?? 0) : 0;
    requireValue([gamma,poles,c.eI].every(v => Number.isFinite(v) && v>0) &&
        Number.isFinite(B) && (c.kind==='bm' ? B>0 :
            periodic && c.period>0 && Number.isFinite(Kx) && K>=0 && Kx>=0 &&
            K+Kx>0 && c.n>0 && Number.isSafeInteger(c.n)),
        'Check electron energy, current and magnet parameters.');
    const divergence = ['X','Z'].map(d => {
        const eps = c['eEpsilon'+d] ?? 0;
        const size = c.sizeMode === 'beta' ? Math.sqrt(eps*c['beta'+d]*1000) : c['eSigma'+d];
        requireValue(Number.isFinite(eps) && eps>=0 && (size==null || size>=0) &&
            (!eps || (Number.isFinite(size) && size>0)), 'Enter positive beam sizes or β for nonzero emittance.');
        return eps ? eps*1e-3/size : 0; // nm rad / µm → rad
    });
    return {gamma, B, K, Kx, poles, divergence, rho:C.radius*gamma/B, critical:C.critical*B*gamma**2};
}

// Config axes are E, θ, φ. Angles enter in mrad, all integration uses radians.
// Storage order within an energy slab is [E][φ][θ][s, p, power_s, power_p].
export function prepare(c) {
    const m = magnet(c);
    const spread = c.eEspread ?? 0;
    requireValue(spread>=0 && spread<.2, 'RMS relative energy spread must be between 0 and 0.2 (exclusive upper limit).');
    // Desktop intensities_on_mesh skips both filters on a line cut.
    const skipBlur = c.desktop && c.axes.slice(1).some(a=>a.role==='fixed');
    const axes = c.axes.map(({role, min, max, count, fixed}, i) => {
        const factor = i ? 1e-3 : 1;
        const sigma = i && !skipBlur ? m.divergence[i-1] : 0;
        if (role === 'fixed') {
            min = max = fixed;
            count = 1;
        } else {
            requireValue(Number.isInteger(count) && count>=2 && count<=16384 && max>min,
                labels[i]+' needs increasing limits and 2–16384 samples.');
        }
        requireValue(Number.isFinite(min) && Number.isFinite(max) && (i || min>0), 'Check '+labels[i]+' limits.');
        const step = count>1 ? (max-min)*factor/(count-1) : sigma/4;
        const radius = sigma && step ? Math.round(4*sigma/step) : 0;
        requireValue(radius<=512, 'Widen the angular range or use fewer angular samples for this emittance.');
        const pad = c.desktop ? 0 : radius;
        return {role, count, min, max, start:min*factor, step, sigma, radius, pad, size:count+2*pad};
    });
    const [,x,z] = axes;
    const shape = axes.map(a => a.role==='plot' ? a.count : 1);
    const length = shape[0]*shape[1]*shape[2];
    requireValue(length<=4194304 && x.size*z.size<=2097152,
        'Reduce the mesh to at most 4M displayed samples and 2M angular samples per plane.');
    let capacity = 262144, orbit;
    if (c.kind==='u') {
        const {period,n,terminationPeriods:ends=0,R0=0,phaseDeg=0,gIntervals=0,gNodes=128} = c;
        requireValue(Number.isInteger(ends) && (ends===0 || ends>=2) && Number.isFinite(phaseDeg),
            'Enter a phase in degrees and either 0 or at least 2 periods per end.');
        requireValue(R0===0 || (Number.isFinite(R0) && R0>period*(n/2+ends)),
            'Set the screen distance in mm beyond the last period, or use 0 for far field.');
        requireValue(Number.isInteger(gNodes) && gNodes>=8 && gNodes<=512 &&
            Number.isInteger(gIntervals) && gIntervals>=0, 'Use 8–512 nodes and a nonnegative interval count.');
        // Resolve the fastest local phase at the edge of the padded aperture.
        const extent = a=>Math.max(Math.abs(a.start-a.pad*a.step),
            Math.abs(a.start+(a.size-a.pad-1)*a.step));
        const g = m.gamma*(1+spread*C.spread[0][0]);
        const mean = 1+(m.K*m.K+m.Kx*m.Kx)/2;
        const wu = 2*Math.PI/(period*C.e2wc)*(1-mean/(2*g*g));
        const clearance = R0 ? R0/(R0-period*(n/2+ends)) : 1;
        const slope = axes[0].max/(2*g*g*wu)*(1+(clearance*g*extent(x)+m.K)**2+
            (clearance*g*extent(z)+m.Kx)**2);
        const suggested = Math.max(4, Math.ceil(1.35*Math.PI*slope/(gNodes-1)));
        const intervals = gIntervals || suggested;
        const visits = intervals*gNodes*((R0?n:1)+2*ends);
        requireValue(wu>0 && visits>0 && intervals*gNodes*(1+2*ends)<=1000000,
            'Reduce the energy, aperture or quadrature size for this orbit.');
        orbit = {period,n,ends,R0,phase:phaseDeg*Math.PI/180,intervals,nodes:gNodes,suggested};
        capacity = Math.min(capacity, Math.max(1,Math.floor(2e7/(visits*(spread?9:1)))));
    }
    const slab = Math.max(1,Math.floor(capacity/(x.size*z.size)));
    return {axes, shape, length, m, spread, current:c.eI, desktop:!!c.desktop, slab, orbit};
}

// One execution schedule, two independent implementations of every pass.
// Angular padding keeps Gaussian broadening separate from aperture clipping.
export function passes(plan, first, count) {
    const [e,x,z] = plan.axes;
    let size = count*x.size*z.size;
    const steps = [{kind:'emit', size, first, count}];
    function axis(a, stride, energy=false) {
        if (a.radius) {
            size = size/a.size*a.count;
            steps.push({kind:'blur', size, stride, n:a.size, out:a.count, radius:a.radius,
                        pad:a.pad, scale:a.step/a.sigma});
        }
        if (a.role==='integrate') {
            const n = energy ? count : a.count;
            size /= n;
            steps.push({kind:'sum', size, stride, n, delta:a.step,
                left:!plan.desktop && (!energy || first===0),
                right:!plan.desktop && (!energy || first+count===a.count)});
        }
    }
    axis(x,1);
    axis(z,plan.shape[1]);
    axis(e,plan.shape[1]*plan.shape[2],true);
    return steps;
}

export async function calculate(plan, solve, progress=()=>{}) {
    const [e] = plan.axes;
    const result = new Float64Array(4*plan.length);
    for (let first=0; first<e.count; first+=plan.slab) {
        const count = Math.min(e.count-first, plan.slab);
        const part = await solve(plan, passes(plan,first,count));
        if (part.some(value => !Number.isFinite(value))) throw Error('Nonfinite result. Check the input range.');
        if (e.role==='integrate') {
            // Combine independent slab integrals in host double precision.
            for (let j=0; j<part.length; ++j) result[j] += part[j];
        } else result.set(part, first*4*plan.shape[1]*plan.shape[2]);
        progress((first+count)/e.count);
    }
    return result;
}

export function index(shape, [e,x,z]) {
    return (e*shape[2]+z)*shape[1]+x;
}
export function coordinate(axis, i) {
    return axis.count===1 ? axis.min : axis.min+(axis.max-axis.min)*i/(axis.count-1);
}

export function units(plan, quantity) {
    const [e,...angles] = plan.axes;
    let unit = quantity==='power' ? 'W' : 'ph/s';
    if (e.role!=='integrate') unit += quantity==='bw' ? '/0.1% BW' : '/eV';
    return unit+['','/mrad','/mrad²'][angles.filter(a=>a.role!=='integrate').length];
}

export function value(plan, data, i, quantity, pol) {
    const [e,x,z] = plan.axes;
    const start = 4*i+(quantity==='power' ? 2 : 0);
    let v = (pol==='p' ? 0 : data[start]) + (pol==='s' ? 0 : data[start+1]);
    if (quantity==='bw' && e.role!=='integrate')
        v *= .001*coordinate(e,Math.floor(i/(plan.shape[1]*plan.shape[2])));
    if (x.role!=='integrate') v *= .001;
    if (z.role!=='integrate') v *= .001;
    return v;
}

// Integrate remaining plotted coordinates for the acceptance summary.
export function totals(plan, data) {
    const [ne,nx,nz] = plan.shape;
    const weights = plan.axes.map(a => Float64Array.from({length:a.role==='plot'?a.count:1},
        (_,i) => a.role!=='plot' ? 1 : a.step*(!plan.desktop && (i===0 || i===a.count-1) ? .5 : 1)));
    const total = new Float64Array(4);
    for (let e=0,i=0; e<ne; ++e) for (let z=0; z<nz; ++z) for (let x=0; x<nx; ++x) {
        const w = weights[0][e]*weights[1][x]*weights[2][z];
        for (let k=0; k<4; ++k) total[k] += data[i++]*w;
    }
    return total;
}
