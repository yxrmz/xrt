// Browser packing for raycing/materials/zone_plate.py and zone_plate.wgsl.
import {material, root, divide} from './materials.js';
import {support, susceptibility, wave} from './diffraction.js';
import {zoneBasis} from './gratingGeometry.js';

const pi = Math.PI;
const truncation = 7;

// Gauss-Legendre on illuminated area u = (r/R)^2. Weights are normalized
// to that area, excluding the central stop, as in xrtGrating.set_radii.
function quadrature(count, stop) {
    const nodes = [];
    for (let i = 1; i <= count; ++i) {
        let x = Math.cos(pi*(i-.25)/(count+.5)), slope;
        for (let j = 0; j < 12; ++j) {
            let p = 1, prev = 0;
            for (let k = 1; k <= count; ++k)
                [p,prev] = [((2*k-1)*x*p-(k-1)*prev)/k,p];
            slope = count*(prev-x*p)/(1-x*x);
            x -= p/slope;
            if (Math.abs(p/slope) < Number.EPSILON) break;
        }
        nodes.push({radius:Math.sqrt(stop*stop+(1-stop*stop)*(x+1)/2),
                    weight:1/((1-x*x)*slope*slope)});
    }
    return nodes;
}

// Exact opposite-order pairs at normal incidence, otherwise approximate
// only weak, well-separated tails. Keep the full slab near cutoffs.
function basisSize({z,t,step,thickness,delta}, order, full) {
    if (full) return -1;
    if (!t) return 0;
    const size = Math.max(2,Math.abs(order)+1);
    const outer = t+truncation*step, inner = Math.max(0,size*step-t);
    if (size+4 > truncation || outer >= .5 || thickness*delta > z*pi) return -1;
    const span = thickness*(Math.sqrt(1-inner*inner)-Math.sqrt(1-outer*outer));
    return span <= 8 ? -size : -1;
}

function pack(job, ray, j, cfg, modes, center) {
    const {z,t,step,thickness,delta,chi,base,k} = ray;
    const [params,waves,boundary] = job.inputs, n = modes.length;
    const transmit = job.layout.transmit;
    const phase = thickness*z, shift = modes.at(-1)*step;
    const contrast = delta/Math.max(1-delta,.5);
    const h = shift*(2*t+shift)+contrast*Math.max(1,(t+shift)**2);
    const bound = (1+contrast)*h/(z*z)+contrast;
    // Separate the vacuum carrier and scale the remaining propagator
    // before rounding. Degree zero selects the scattering slab.
    const degree = bound <= .25 ? Math.ceil(Math.log(2**-23)/Math.log(Math.max(bound,2**-1022))) : 0;
    const steps = Math.ceil(Math.log2(Math.max(1,2*phase*bound)));
    params.set([...chi,Math.cos(phase),Math.sin(phase),z,thickness,
                Math.max(z,.5*Math.sqrt(delta)),phase*2**-steps,degree,steps,0,transmit ? 0 : 1],12*j);

    const width = base ? cfg.base : 0;
    const length = width === null ? null : 10*k*width;
    for (let i = 0; i < n; i++) {
        const b2 = wave(waves,j*n+i,z,t,modes[i]*step);
        const beta = root([b2,0]);
        const q = base && root([b2+base[0],base[1]]);
        for (let pol = 0; pol < 2; ++pol) {
            const index = 2*((2*j+pol)*3*n+i);
            const [load,exit] = base ? support(q,beta,pol ? [1+base[0],base[1]] : [1,0],length)
                                     : [beta,[1,0]];
            boundary.set(load,index);
            if (exit) boundary.set(exit,index+2*n);
            if (base && degree) {
                const [a,b] = load;
                boundary.set(divide([beta[0]-a,beta[1]-b],[beta[0]+a,beta[1]+b]),index+4*n);
            }
        }
    }
    const offset = cfg.order*step, exit2 = z*z-offset*(2*t+offset);
    if (exit2 <= 0 || (cfg.height === 0 && cfg.order !== 0)) return;
    const split = !center && cfg.order !== 0 ? Math.SQRT1_2 : 1;
    const flux = split*Math.sqrt(Math.sqrt(exit2)/z);
    const angle = transmit ? -k*z*(10*cfg.height+10*width) : 0;
    job.factors.set([flux*Math.cos(angle),flux*Math.sin(angle)],2*j);
}

export async function zonePlate(catalog, cfg, x, y) {
    const {geometry,aspect,order,axis,whole,stopRatio,radialPoints} = cfg;
    const radial = axis === 'radius', angular = axis === 'angle';
    const transmit = geometry === 'transmitted';
    if (!(aspect > 0 && aspect < 1)) throw new Error('Zone / period must be strictly between 0 and 1.');
    if (radial && (x[0] < 0 || x.at(-1) > 1))
        throw new Error('Normalized radius must be between 0 and 1.');
    if (!(Number.isInteger(order) && Math.abs(order) <= truncation))
        throw new Error('Choose a zone plate order from −7 to 7.');
    if (cfg.substrate && !((cfg.base === null && !transmit) || (cfg.base > 0 && Number.isFinite(cfg.base))))
        throw new Error('Use a positive support thickness, finite for transmission.');
    const period = radial || whole ? 2*cfg.outerWidth : cfg.period;
    if (!(Number.isFinite(period) && period > 0 && cfg.height >= 0 && Number.isFinite(cfg.height)))
        throw new Error('Use a positive period and a nonnegative zone height.');
    if (whole && (!(stopRatio >= 0 && stopRatio < 1) || angular || y))
        throw new Error('Whole plate requires normal incidence and a central stop ratio in [0, 1).');
    const samples = whole && !radial ? radialPoints : 1;
    if (!(Number.isInteger(samples) && samples >= 1 && samples <= 256))
        throw new Error('Use 1 to 256 radial points.');
    const nodes = whole && !radial ? quadrature(samples,stopRatio) : null;
    const zone = await material(catalog,cfg.table,cfg.zone);
    const substrate = cfg.substrate && await material(catalog,cfg.table,cfg.substrate);
    const columns = Array.from(angular || radial ? [cfg.fixed] : x, energy => {
        const k = energy/catalog.chbar, chi = susceptibility(zone(energy));
        const base = substrate && susceptibility(substrate(energy));
        return {k,chi,base,delta:Math.hypot(...chi),thickness:k*10*cfg.height,
                spacing:2*pi*1e-7*(1e6/period)/k};
    });
    // Each dispatch uses one matrix size. End a batch at a basis change,
    // keeping the original order of samples in the resident map buffer.
    const bases = new Map();
    function batch(first, limit) {
        const rays = [];
        let size;
        for (let j = first; j < first+limit; ++j) {
            const index = Math.floor(j/samples), column = columns[index%columns.length];
            const angle = radial || whole ? 90 : angular ? x[index] :
                y ? y[Math.floor(index/x.length)] : cfg.fixed;
            const z = Math.sin(angle*pi/180), t = angle === 90 ? 0 : Math.cos(angle*pi/180);
            const radius = radial ? x[index] : nodes ? nodes[j%samples].radius : 1;
            const ray = {...column,z,t,step:column.spacing*radius};
            const next = basisSize(ray,order,cfg.full);
            if (rays.length && next !== size) break;
            size = next;
            rays.push(ray);
        }
        if (!bases.has(size)) bases.set(size,zoneBasis(truncation,aspect,size));
        const {modes,center,table} = bases.get(size);
        const n = modes.length, count = rays.length, s = center ? center+order : Math.abs(order);
        const workspace = Math.max(6*n*n+3*n,3*n*n+7*n);
        const inputs = [new Float32Array(12*count), new Float32Array(4*n*count),
                        new Float32Array(12*n*count),table];
        const job = {count,groups:count,inputs,kernel:'zone_plate',scratch:8,
            factors:new Float32Array(2*count),
            constants:{n,center,pol_count:2,workgroup_size_x:64,workspace,spill:false},
            layout:{stride:2*n+1,s,p:n+s,flag:2*n,grating:true,transmit}};
        rays.forEach((ray,j) => pack(job,ray,j,cfg,modes,center));
        return job;
    }
    function accumulate(power, fields, first) {
        for (let i = 0; i < fields.length; i += 4) {
            const j = first+i/4, index = Math.floor(j/samples);
            if (radial && x[index] < stopRatio) continue;
            const weight = nodes ? nodes[j%samples].weight : 1;
            power[index] += weight*.5*(fields[i]**2+fields[i+1]**2+fields[i+2]**2+fields[i+3]**2);
        }
    }
    return {batch,samples,accumulate:whole ? accumulate : null};
}
