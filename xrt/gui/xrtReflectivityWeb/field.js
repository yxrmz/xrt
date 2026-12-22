// Single-ray fields, in nm, with the tangential carrier removed. As in
// raycing field_map, the propagated pair is (Ey, -Z0 Hx) or (Z0 Hy, Ex).
import {material, multiply as mul, divide, root, exponential} from './materials.js';
import {susceptibility} from './diffraction.js';
import {formatSample} from './plot.js';

const pi = Math.PI, one = [1,0], zero = [0,0];
const plus = ([a,b],[x,y]) => [a+x,b+y];
const minus = ([a,b],[x,y]) => [a-x,b-y];
const wave = ([x,y],d) => exponential([-d*y,d*x]);

export function grid({limits,samples,xRange,periods,transmission}, height, margin) {
    // Include vacuum on both sides of a finite optic, including its support.
    if (transmission) margin = Math.max(margin,10,.3*height);
    const [lo,hi] = limits ?? [-margin,height+margin];
    if (!(Number.isFinite(lo) && Number.isFinite(hi) && hi > lo))
        throw new Error('Enter increasing depth limits in nm.');
    const dz = (hi-lo)/samples;
    const z = Float64Array.from({length:samples},(_,i) => lo+(i+.5)*dz);
    return {z,lo,hi,dz,edges:[],width:0,xRange:xRange ?? [0,periods ?? 1]};
}

// Collect the actual material boundaries used for this field. Each column
// starts its own pair count at its surface. A face in the other column
// may split a layer into several computational slices.
export function materialRegions(field,cfg,catalog) {
    const last = new Map();
    field.regions = [];
    return (role,lo,hi,left=0,right=1) => {
        if (hi<=lo || lo>=field.hi) return;
        const prev = last.get(left);
        if (prev && prev.right===right && prev.role===role && prev.hi===lo) {
            if (prev.hi<=field.lo && hi>field.lo) field.regions.push(prev);
            prev.hi = hi;
            return;
        }
        const name = role==='vacuum' ? 'Vacuum' : catalog.materials[cfg[role].name].symbol;
        const region = {left,right,lo,hi,role,name};
        if (cfg.top && (role==='top' || role==='bottom'))
            region.pair = (prev?.pair ?? 0)+(role==='top' ? 1 : 0);
        last.set(left,region);
        if (hi>field.lo) field.regions.push(region);
    };
}

export function quantity({kind,tm,k}, [a,b], [c,d], [x,y], eps) {
    if (kind === 'Phase') return Math.atan2(b,a);
    if (kind === 'Normal flux') return a*c+b*d;
    const intensity = tm ? c*c+d*d+x*x+y*y : a*a+b*b;
    if (kind === 'Absorption') return k*eps[1]*intensity;
    return kind === 'Amplitude' ? Math.sqrt(intensity) : intensity;
}

async function planar(catalog,cfg,probe) {
    const {energy,angle,tm,k} = probe;
    const s = Math.sin(angle), c = Math.cos(angle);
    const stack = Boolean(cfg.bottom), plate = cfg.geometry === 'transmitted';
    const medium = async role => {
        const m = cfg[role];
        const offset = m ? (await material(catalog,cfg.table,m))(energy) : zero;
        const chi = susceptibility(offset), eps = plus(one,chi);
        const q = root(plus([s*s,0],stack ? [2*offset[0],-2*offset[1]] : chi));
        return {role,eps,q,y:tm ? divide(q,eps) : q};
    };
    const [air,top,bottom,base] = await Promise.all(['vacuum','top','bottom','substrate'].map(medium));
    const layers = [{...air,z:0,a:one}];
    let height = 0;
    function append(m,d) {
        layers.push({...m,z:height,d,p:wave(m.q,k*d)});
        height += d;
    }
    if (stack) for (let i=0; i<(cfg.pairs ?? 1); i++) {
        if (cfg.top) append(top,cfg.top.width);
        append(bottom,cfg.bottom.width);
    }
    const margin = Math.min(100,Math.max(5,3*pi/(k*s)));
    if (plate) append(base,1e6*cfg.thickness);
    const field = grid(probe,height,margin);
    layers.push({...(plate ? air : base),z:height,b:zero});
    const region = materialRegions(field,cfg,catalog);
    region('vacuum',field.lo,0);
    for (let i=1; i<layers.length; i++)
        region(layers[i].role,layers[i].z,layers[i+1]?.z ?? field.hi);
    // Backward Fresnel recursion. Measure each wave's path from the face
    // where it enters the layer, so evanescent waves never grow.
    let load = zero;
    for (let i=layers.length-1; i>0; --i) {
        const layer = layers[i], y = layers[i-1].y;
        const r = divide(minus(y,layer.y),plus(y,layer.y));
        layer.b = mul(load,layer.p ?? one);
        const echo = mul(layer.b,layer.p ?? one);
        const den = plus(one,mul(r,echo));
        layer.a = divide(plus(one,r),den);
        load = plate && !cfg.rear && i===layers.length-1 ? zero : divide(plus(r,echo),den);
    }
    layers[0].b = load;
    let next = one;
    for (const layer of layers.slice(1)) {
        layer.a = mul(next,layer.a);
        layer.b = mul(layer.a,layer.b);
        next = mul(layer.a,layer.p ?? one);
        if (layer.z>=field.lo && layer.z<=field.hi) field.edges.push([0,layer.z,1,layer.z]);
    }
    let i = 0;
    field.values = field.z.map(z => {
        while (i+1<layers.length && layers[i+1].z<=z) i++;
        const layer = layers[i];
        const a = mul(layer.a,wave(layer.q,k*(z-layer.z)));
        const b = layer.d == null && i ? zero : mul(layer.b,wave(layer.q,k*(layer.z+(layer.d ?? 0)-z)));
        const f = plus(a,b);
        return quantity(probe,f,mul(layer.y,minus(a,b)),divide(mul([-c,0],f),layer.eps),layer.eps);
    });
    field.note = cfg.roughness || cfg.substrateRms ? 'Smooth interfaces · RMS omitted' : 'Uniform along surface';
    if (plate) {
        field.note += cfg.rear ? ' · Coherent rear face' : ' · Single pass';
        if (height>field.hi) field.note += ` · Rear face at ${+height.toPrecision(7)} nm`;
    }
    return field;
}

export function fieldPoint(catalog,cfg,x,mapAngle) {
    const {axis,fixed} = cfg;
    const energy = axis==='energy' || axis==='map' ? x : axis==='energyOffset' ? fixed+x :
        axis==='wavelength' ? catalog.ch/(10*x) : fixed;
    // Crystal map rows are offsets in µrad. crystalField passes them to
    // the same energy-dependent Bragg geometry used by the intensity map.
    const degrees = axis==='map' ? mapAngle : axis==='radius' || cfg.whole ? 90 :
        axis==='angle' || axis==='grazing' ? x : fixed;
    if (axis==='map' && !Number.isFinite(degrees)) throw new Error('Select a point on the energy–angle map.');
    return {energy,degrees};
}

export async function fieldMap(catalog,cfg,x,options) {
    const {axis} = cfg;
    const {samples,kind,tm} = options;
    if (!(Number.isInteger(samples) && samples>=32 && samples<=4096))
        throw new Error('Use 32–4096 depth samples.');
    const {energy,degrees} = fieldPoint(catalog,cfg,x,options.mapAngle);
    const probe = {...options,energy,degrees,angle:degrees*pi/180,k:10*energy/catalog.chbar,
        transmission:cfg.geometry==='transmitted'};
    if (cfg.order==null && !cfg.crystal) probe.periods = 1;
    else probe.periods ??= 2;
    if (!(Number.isInteger(probe.periods) && probe.periods>=1 && probe.periods<=8))
        throw new Error(cfg.crystal ? 'Use 1–8 lattice spacings.' : 'Use 1–8 periods.');
    if (probe.xRange) {
        const [a,b] = probe.xRange;
        if (!(a>=0 && a<b && b<=probe.periods)) throw new Error('Invalid lateral field range.');
    }
    const solver = cfg.crystal ? (await import('./fieldCrystal.js')).crystalField :
        cfg.order != null ? (await import('./fieldGrating.js')).gratingField : planar;
    let field;
    if (cfg.order!=null && ['auto','resident','gpu'].includes(options.backend)) {
        try {
            const {fieldGPU} = await import('./fieldGPU.js');
            field = await solver(catalog,cfg,{...probe,gpu:await fieldGPU()},x);
            if (!field.values.every(Number.isFinite)) throw new Error('Nonfinite WebGPU field.');
            field.backend = options.backend==='gpu' ? 'WebGPU + FP64' : 'WebGPU FP32';
        } catch (error) {
            if (options.backend!=='auto') throw error;
            field = await solver(catalog,cfg,probe,x);
            field.note += ' · '+error.message;
        }
    } else field = await solver(catalog,cfg,probe,x);
    if (!field.values.every(Number.isFinite)) throw new Error('Nonfinite field. Check depth and orders.');
    const quantityLabel = {Intensity:'|E|²',Amplitude:'|E|',Phase:cfg.crystal ? 'Projected phase (rad)' :
        (tm ? 'Hᵧ' : 'Eᵧ')+' phase (rad)',Absorption:'Absorption (nm⁻¹)','Normal flux':'Normal flux'};
    const mean = cfg.crystal && !field.width;
    const label = mean ? 'Mean '+quantityLabel[kind].toLowerCase() : quantityLabel[kind];
    const grazing = field.grazing ?? degrees;
    const dx = axis==='map' ? (cfg.stop-cfg.start)/(cfg.points-1) : 0;
    const dy = axis==='map' ? (cfg.angleStop-cfg.angleStart)/(cfg.rows-1) : 0;
    const offset = cfg.crystal && axis==='map' ? ` · Δθ ${formatSample(degrees,dy)} µrad` : '';
    const position = `${formatSample(energy,dx)} eV${offset} · ${formatSample(grazing,cfg.crystal ? 0 : dy)}°`;
    return {...field,label,kind,position};
}
