// Desktop solver input layouts follow raycing/mywgpu.py. Keep grazing
// differences, material properties and origin phases in FP64 until upload.
import {material, readAsset, divide, multiply, root, exponential} from './materials.js';
import {stackPlan} from './gratingStack.js';
import {reducedSelector, scanBasis, stackSelector} from './gratingBasis.js';
import {reflection, structure, compliance} from './crystal.js';

const pi = Math.PI;
const scale = ([x, y], s) => [s*x, s*y];
const add = ([x,y],[u,v]) => [x+u,y+v];
const floats = n => new Float32Array(n);

export async function diffraction(catalog, cfg, energies, angles) {
    const prepare = ['crystal', 'bent'].includes(cfg.optic) ? crystal : grating;
    const {columns, allocate, select} = await prepare(catalog, cfg, energies);
    return (first, count) => {
        // Preserve scan order and split the resident map at changes of
        // Fourier width, including those inside an energy row.
        let limit;
        if (select) {
            const basis = i => select(columns[i % columns.length],
                angles[Math.floor(i / columns.length)]);
            limit = basis(first);
            // Bound storage traffic for long-wavelength, high-contrast
            // profiles. The largest workspace uses about 8.4 MiB per ray.
            if (limit > 45) count = Math.min(count, limit > 125 ? 1 : 4);
            let end = first+1;
            while (end < first+count && basis(end) === limit) ++end;
            count = end-first;
        }
        const factors = floats(2*count);
        const {write, ...job} = allocate(count, limit);
        for (let j = 0; j < count; ++j) {
            const i = first + j;
            const angle = angles[Math.floor(i / columns.length)];
            factors.set(write(j, columns[i % columns.length], angle), 2*j);
        }
        return {...job, count, factors};
    };
}

// pyTTE_x.deformation.anisotropic_plate_fixed_shape. Both curvatures
// determine the torque axes, so their strain fields cannot be added.
function strain(S, rm, rs) {
    const x = rm ? 1e-6/rm : 0, y = rs ? 1e-6/rs : 0;
    const sum = y+x, diff = y-x;
    const [a, b] = S[0], d = S[1][1], [u, v] = S[5], w = S[5][5];
    let alpha = 0;
    if ([u, v, d-a, a+d-2*b-w].some(n => Math.abs(n) >= Number.EPSILON)) {
        const A = w*(a+d+2*b) - (u+v)**2;
        const B = 2*(v*(b+a)-u*(b+d));
        const C = w*(d-a) + u*u-v*v;
        const D = 2*(v*(b-a)+u*(b-d));
        alpha = .5*Math.atan2(D*sum-B*diff, A*diff-C*sum);
    }
    // Match the desktop call to inplane_rotation(alpha), which accepts
    // degrees. The torque and displacement formulas use alpha in radians.
    const c = Math.cos(alpha*pi/180), s = Math.sin(alpha*pi/180);
    const rotation = [
        [c*c,s*s,0,0,0,-s*c], [s*s,c*c,0,0,0,s*c], [0,0,1,0,0,0],
        [0,0,0,c,s,0], [0,0,0,-s,c,0]
    ];
    const dot = (a, b) => a.reduce((sum, v, i) => sum + v*b[i], 0);
    const [m, n] = rotation.slice(0, 2).map(row => {
        const column = S.map(r => dot(r, row));
        return rotation.map(r => dot(r, column));
    });
    const denom = 2*(m[0]*n[1]-m[1]**2);
    const delta = diff*Math.cos(2*alpha);
    const mx = ((m[1]-n[1])*sum + (m[1]+n[1])*delta)/denom;
    const my = ((m[1]-m[0])*sum - (m[1]+m[0])*delta)/denom;
    const coeff = i => m[i]*mx + n[i]*my;
    // Same ordering as pyTTE's djparams, including the sagittal terms.
    return [coeff(2), coeff(4)*Math.cos(alpha)-coeff(3)*Math.sin(alpha), x,
            coeff(4)*Math.sin(alpha)+coeff(3)*Math.cos(alpha), y];
}

// Return the angle to the planes in radians. Energy-offset scans keep
// the reference incidence, even though the Bragg angle changes with energy.
export function crystalIncidence(cfg, cutoff) {
    if (cfg.axis === 'energyOffset') {
        const reference = Math.asin(cutoff / cfg.fixed);
        return () => reference;
    }
    if (cfg.axis === 'angle' || cfg.axis === 'map')
        return (thetaB, angle) => thetaB + angle*1e-6;
    const laue = cfg.geometry.startsWith('Laue'), alpha = (cfg.asymmetry ?? 0)*pi/180;
    return (_, angle) => (laue ? 90-angle : angle)*pi/180 - alpha;
}

export async function crystal(catalog, cfg, energies) {
    const cell = catalog.crystals[cfg.crystal];
    const cut = reflection(cell, cfg.hkl);
    const factors = await structure(cell, cut, cfg.table);
    const laue = cfg.geometry.startsWith('Laue');
    const transmitted = cfg.geometry.endsWith('transmitted');
    const flat = cfg.optic === 'crystal';
    if (!flat && !laue && transmitted) throw new Error('Bent Bragg transmission requires desktop pyTTE.');
    const alpha = (cfg.asymmetry ?? 0)*pi/180;
    const phi = alpha + (laue ? pi/2 : 0);
    const sp = Math.sin(phi), cp = Math.cos(phi);
    // Crystal.set_OE_properties uses the isotropic model if nu is set.
    let [c1, c2, invR, c3, invS] = [0, 0, 0, 0, 0];
    if (!flat && cell.nu != null) {
        invR = cfg.rm ? 1e-6/cfg.rm : 0;
        invS = cfg.rs ? 1e-6/cfg.rs : 0;
        c1 = cell.nu/(1-cell.nu)*(invR + invS);
    } else if (!flat) {
        const S = compliance(cell, cut.vector, phi, (cfg.rotation ?? 0)*pi/180,
                             (cfg.surfaceAzimuth ?? 0)*pi/180);
        [c1, c2, invR, c3, invS] = strain(S, cfg.rm, cfg.rs);
    }
    const thickness = 1000*cfg.thickness; // mm to µm
    const params = Float32Array.of(thickness, ...catalog.coefficients);
    const h = 2*pi/cut.d;
    const incidence = crystalIncidence(cfg, catalog.ch/(2*cut.d));
    const columns = Array.from(energies, energy => {
        const wavelength = catalog.ch/energy, k = 2*pi/wavelength;
        const sinB = wavelength/(2*cut.d);
        if (sinB >= 1) throw new Error('Energy below the Bragg cutoff for this reflection.');
        return {k, sinB, thetaB: Math.asin(sinB), ...factors(energy, wavelength)};
    });
    // Signed cosines to the outward normal also cover skew incidence in
    // the volume viewer. Keep the angular difference in double precision.
    function coefficients({k, sinB, chi0, ch, cb}, theta, incident, outgoing) {
        const g0 = scale(chi0, -5000*k/incident);
        const d0 = scale(chi0, 5000*k*(-1/incident+1/outgoing));
        d0[0] += 1e4*h/outgoing*(Math.sin(theta)-sinB);
        return {incident, outgoing, g0, d0, pol:1-2*sinB*sinB,
                B:scale(cb,-5000*k/incident), H:scale(ch,5000*k/outgoing)};
    }
    function ray(column, angle) {
        const {thetaB} = column;
        const theta = incidence(thetaB, angle);
        if (!(theta > 0 && theta <= pi/2))
            throw new Error('Check grazing angle and asymmetry. The angle to the planes must be in (0°, 90°].');
        const limit = laue ? pi/2-theta : theta;
        if (Math.abs(alpha) >= limit - Number.EPSILON)
            throw new Error(`${cfg.geometry} requires |asymmetry| below ${(limit*180/pi).toFixed(5)}° at this sample. Adjust the cut or scan range.`);
        const incident = laue ? -Math.cos(theta+alpha) : -Math.sin(theta+alpha);
        const outgoing = laue ? -Math.cos(theta-alpha) : Math.sin(theta-alpha);
        const result = coefficients(column, theta, incident, outgoing);
        const sh = Math.sin(theta-phi), chCos = Math.cos(theta-phi);
        result.gradient = flat ? 0 : 1e4*h/outgoing*(sp*sh*c2 - sp*chCos*invR + cp*sh*c1 +
            invR/Math.tan(theta+phi)*(sp*sh-cp*chCos));
        return result;
    }
    function allocate(count) {
        const rays = floats(10*count);
        function write(j, column, angle) {
            const {incident,outgoing,g0,d0,gradient,pol,B,H} = ray(column,angle);
            const rear = d0[0] - gradient*thickness;
            const reduce = d => {
                if (!gradient) return 0;
                const a = (d*d - d0[1]**2)/(4*gradient);
                return a - 2*pi*Math.round(a/(2*pi));
            };
            const phases = [reduce(d0[0]), reduce(rear)];
            rays.set([...d0, ...B, ...H, gradient, pol, ...(laue ? phases : phases.reverse())], 10*j);
            const flux = transmitted ? 1 : Math.sqrt(Math.abs(outgoing/incident));
            if (!laue && !transmitted) return [flux, 0];
            // Restore the removed trace. The flat Laue diffracted field in
            // Crystal.get_amplitude uses a different overall phase from TT.
            const trace = [-thickness*(g0[1] - d0[1]/2), thickness*(g0[0] - (d0[0]+rear)/4)
                           - (flat && !transmitted ? pi/2 : 0)];
            if (!laue) {
                // No wing phases at zero curvature. Pass the log of the
                // common factor to combine with the scaled denominator.
                rays.set([trace[0], trace[1] % (2*pi)], 10*j+8);
                return [1, 0];
            }
            return scale(exponential(trace), flux);
        }
        return {write, kernel:!laue && transmitted ? 'bragg_transmit' : 'pytte_reduced', inputs:[rays, params],
                constants:!laue && transmitted ? {} : {laue, transmitted}, groups:Math.ceil(count/64),
                layout:{stride:3, s:0, p:1, flag:2, grating:false}};
    }
    return {columns, allocate, ray, coefficients, strain: {c1, c2, invR, c3, invS}};
}

export function susceptibility([dr,di]) {
    return [2*dr + dr*dr - di*di, -2*di*(1+dr)];
}

async function grating(catalog, cfg, energies) {
    const {optic, order, density, aspect, blaze, antiblaze} = cfg;
    const sizes = catalog.gratings;
    const stacked = optic === 'mlGrating', blazed = optic === 'blazed';
    const transmit = stacked && cfg.geometry === 'transmitted';
    if (stacked && (cfg.base != null || transmit) && !(Number.isFinite(cfg.base) && cfg.base >= 0))
        throw new RangeError('Use a nonnegative base thickness, finite for transmission.');
    if (blazed && !(blaze > 0 && blaze < 90 && antiblaze > 0 && antiblaze < 90))
        throw new RangeError('Blaze and antiblaze must each be greater than 0° and less than 90°.');
    if (!blazed && !(aspect > 0 && aspect <= 1))
        throw new RangeError('Land / period must be greater than 0 and at most 1.');
    const rcwa = blazed && cfg.rcwa;
    if (rcwa && (![8,12,16,25].includes(rcwa.orders) || Math.abs(order)>rcwa.orders ||
            ![48,96,192].includes(rcwa.slices)))
        throw new RangeError('Choose an RCWA width covering the order and 48, 96 or 192 slices.');
    let geometry, table;
    const symmetric = cfg.blazeTruncation;
    if (blazed && symmetric != null && (![12,16,25].includes(symmetric) || Math.abs(order)>symmetric))
        throw new RangeError('Use symmetric truncation 12, 16 or 25 covering the requested order.');
    const preset = blazed ?
        symmetric == null && sizes.angles.includes(blaze) &&
            (sizes.backs.includes(antiblaze) || antiblaze === 90-blaze) :
        sizes.aspects.includes(aspect);
    const projected = cfg.predict && !stacked && !rcwa;
    let select;
    if (!rcwa && cfg.predict) select = stacked ? stackSelector(cfg) : reducedSelector(cfg);
    else if (cfg.adaptive && !blazed) select = (column,angle) => scanBasis(cfg,column,angle);
    const build = (select || rcwa) && await import('./gratingGeometry.js');
    // Build predicted projections on first use. Other modes can use presets.
    if (rcwa) {
        geometry = build.blazeRCWA(cfg);
        table = geometry.table;
    } else if (!projected && preset) {
        const shape = blazed ? `${blaze}-${antiblaze}` : aspect;
        geometry = await (await readAsset(`data/${optic}-${shape}.json`)).json();
        table = Float32Array.from(geometry.table);
    } else if (!projected && blazed) {
        const {blazeGeometry} = await import('./gratingGeometry.js');
        geometry = blazeGeometry(sizes, blaze, antiblaze, symmetric);
        table = geometry.table;
    } else if (!projected) {
        const {landTable} = await import('./gratingGeometry.js');
        table = landTable(sizes, optic, aspect);
    }
    const tables = new Map();
    if (stacked) {
        geometry = stackPlan(cfg);
        if (table) tables.set(sizes.stack, table);
    } else if (select && !projected) {
        // A laminar groove is one patterned slab on its own substrate.
        // Keep the ordinary grating reference plane at the ridge surface.
        const plan = new Uint32Array([0,1,0,1]);
        new Float32Array(plan.buffer)[0] = 10*cfg.depth;
        geometry = {plan};
    }
    const media = stacked ? [cfg.substrate, cfg.bottom, cfg.top] : [cfg.substrate];
    const indices = await Promise.all(media.map(m => material(catalog, cfg.table, m)));
    const columns = Array.from(energies, energy => {
        const k = energy/catalog.chbar;
        const chi = indices.map(index => susceptibility(index(energy)));
        const step = 2*pi*1e-7*density/k;
        return {k, chi, step};
    });
    function allocate(count, limit) {
        const solver = {laminar, blazed:blazeProfile, mlGrating:stack}[optic];
        const profile = projected ? build.reducedSizes(sizes,limit,blazed) : sizes;
        if (limit && !tables.has(limit)) {
            if (blazed) tables.set(limit, build.blazeGeometry(profile,blaze,antiblaze));
            else tables.set(limit, projected ? build.landTable(profile,optic,aspect) :
                build.landTable({stack:limit},'mlGrating',aspect));
        }
        const shape = blazed && limit ? tables.get(limit) : geometry;
        const activeTable = !limit ? table : blazed ? shape.table : tables.get(limit);
        const width = rcwa ? rcwa.orders : !projected && limit;
        const {pack, ...job} = width ?
            stack(count, cfg, {stack:width}, shape, activeTable) :
            solver(count, cfg, profile, shape, activeTable);
        function write(j, {k, chi, step}, angle) {
            const z = Math.sin(angle*pi/180), t = Math.cos(angle*pi/180);
            const shift = order*step;
            const beta = Math.sqrt(Math.max(0, z*z - shift*(2*t + shift)));
            // Only the RFB and C-method kernels mirror positive orders.
            // The slab kernel reads the signed column in the original frame.
            const signed = !stacked && !width && order > 0 ? -step : step;
            pack(j, z, t, signed, k, chi, beta);
            if (!beta || (aspect === 1 && order !== 0)) return [0, 0];
            let phase = pi*aspect*order;
            // The top RCWA slice is centred half a step from the crest.
            if (rcwa) phase = pi*order*shape.shift;
            else if (blazed) phase = pi*(shape.height*(z+beta) - shape.a*shift)/step;
            if (transmit) phase -= k*z*(geometry.height+geometry.relief+10*cfg.base);
            else if (stacked) phase -= k*geometry.height*(z+beta);
            return scale([Math.cos(phase), Math.sin(phase)], Math.sqrt(beta/z));
        }
        return {write, ...job, groups:count};
    }
    return {columns, allocate, select};
}

function matrix(n) {
    // The Adreno 6xx on the Galaxy Tab S7 FE accepts larger workgroups
    // but produced corrupt matrix solves at 128, 192 and 256 lanes.
    // All three kernels stride over the full matrix at the WGSL default.
    return {n, first_pol:0, pol_count:2, workgroup_size_x:64};
}

function laminar(count, cfg, {physical, auxiliary, truncation, opposite}, geometry, table) {
    const n = physical + auxiliary, modes = 2*truncation+1;
    const full = 6*n*n + physical + auxiliary**2 + 16 + Math.max(8*n, modes);
    const compact = 8*full+12 > 16384;
    const workspace = compact ? full-3*n*n : full;
    const rays = floats(count*24), b2 = floats(count*modes);
    const s = Math.abs(cfg.order);
    function pack(j, z, t, step, k, [chi]) {
        rays.set([z, t, step, z*z+chi[0]*cfg.aspect, ...chi, ...chi, 0, 0,
                  k*cfg.depth*10], 24*j);
        for (let m = -truncation; m <= truncation; m++) {
            b2[j*modes+m+truncation] = z*z - m*step*(2*t + m*step);
        }
    }
    return {pack, kernel:'grating_reduced', inputs:[rays, table, b2],
            scratch:compact ? 8*count*3*n*n : 8,
            constants:{...matrix(n), physical, ...(opposite && {opposite}), modes, workspace, compact,
                       ...(cfg.predict && {max_pole_doublings:8}),
                       // Full land is just the substrate at the ridge surface.
                       half_space:false, layer_count:cfg.aspect === 1 ? 0 : 1},
            layout:{stride:2*physical+1, s, p:s+physical, flag:2*physical, grating:true}};
}

function sinc(x) {
    return x === 0 ? 1 : Math.sin(pi*x)/(pi*x);
}

function blazeProfile(count, cfg, sizes, {a, height, basis, projected}, table) {
    const n = projected.length, packed = n*(2*n+1);
    const temp = 16*n + 16;
    // Keep pivot rows local. Spill the previous iterate first, then the
    // active triangle if necessary, reserving room for two status words.
    const capacity = (16384-32)/8;
    const compact = temp+2*packed > capacity;
    const spill = temp+packed > capacity;
    const local = spill ? 0 : compact ? 1 : 2;
    const workspace = temp+local*packed;
    const media = floats(6*count), diagonal = floats(2*n*count), weights = floats(4*n*count);
    const sums = new Float64Array(4*n);
    function pack(j, z, t, step, k, [chi], beta) {
        media.set(chi, j*6);
        for (let i = 0; i < n; i++) {
            const shift = step*projected[i];
            diagonal.set([t+shift, z*z - shift*(2*t+shift)], 2*(j*n+i));
        }
        sums.fill(0);
        // Project both facets in FP64 before rounding the incident wave
        // and the outgoing Green identity weights (grating_blazed.py).
        for (const exit of [false, true]) {
            if (exit && !beta) continue;
            const order = exit ? Math.abs(cfg.order) : 0;
            const turns = height*(exit ? beta : z)/Math.abs(step);
            const base = exit ? 2*n : 0;
            for (let row = 0; row < (basis ? basis.length : n); ++row) {
                const m = basis ? row - sizes.truncation : projected[row];
                const q = Math.sign(step)*(exit ? -order-m : m);
                const back = sinc(turns - a*q);
                const front = sinc(turns + (1-a)*q)*(q%2 ? -1 : 1);
                const f = a*back+(1-a)*front, slope = height*(front-back);
                const v = (exit ? beta : -z)*f - (t-order*step)*slope;
                const x = exit ? v/(2*beta) : f, y = exit ? f/(2*beta) : v;
                if (!basis) {
                    sums[base+2*row] = x;
                    sums[base+2*row+1] = y;
                    continue;
                }
                for (let i = 0; i < n; ++i) {
                    sums[base+2*i] += x*basis[row][i];
                    sums[base+2*i+1] += y*basis[row][i];
                }
            }
        }
        weights.set(sums, 4*n*j);
    }
    return {pack, kernel:'grating_blazed', inputs:[media, table, diagonal, weights],
            scratch:8*(2*n*n+(2-local)*packed)*count,
            constants:{...matrix(n), workspace, compact, ...(spill && {spill_matrix:true}),
                       coated:false, orders:1},
            layout:{stride:4, s:0, p:1, flag:2, grating:true}};
}

// Finite support from zone_plate._support. Use decaying waves only and
// evaluate (1-exp(2i k q d))/2 without cancellation at the critical angle.
export function support(q, beta, eps, length) {
    const y = divide(q,eps);
    if (length === null) return [y];
    if (!length) return [beta,[1,0]];
    const u = -length*q[1], v = length*q[0], p = exponential([u,v]);
    const odd = [p[1]*p[1]-.5*Math.expm1(2*u), -p[0]*p[1]];
    const even = [1-odd[0],-odd[1]];
    const ratio = y[0] || y[1] ? divide(odd,y) : [length*eps[1],-length*eps[0]];
    const den = add(even,multiply(beta,ratio));
    return [divide(add(multiply(beta,even),multiply(y,odd)),den),divide(p,den)];
}

// Keep the small grazing differences in FP64 until the WGSL Wave upload.
export function wave(waves, index, z, t, shift) {
    const delta = -shift*(2*t+shift), b2 = z*z+delta;
    waves.set([t+shift, delta, b2, -delta/(z+Math.sqrt(Math.max(b2, 0)))], 4*index);
    return b2;
}

function stack(count, cfg, {stack:center}, {plan}, table) {
    const n = 2*center+1, local = 6*n*n+3*n;
    const workspace = 8*local+8 <= 16384 ? local : 1;
    const params = floats(4*count), waves = floats(4*n*count);
    const transmit = cfg.geometry === 'transmitted', stride = transmit ? 2*n : n;
    const media = floats(8*count), boundary = floats(4*stride*count);
    function pack(j, z, t, step, k, chi) {
        const ref = Math.max(z, .5*Math.sqrt(Math.max(...chi.map(c => Math.hypot(...c)))));
        const [r, im] = chi[0];
        const length = cfg.base == null ? null : k*10*cfg.base;
        params.set([z, k, ref, 0], 4*j);
        media.set([0, 0, ...chi.flat()], 8*j);
        for (let i = 0; i < n; i++) {
            const b2 = wave(waves,j*n+i,z,t,(i-center)*step);
            const q = root([b2+r, im]);
            const beta = root([b2,0]);
            for (let pol = 0; pol < 2; ++pol) {
                const [[x,y],exit] = support(q,beta,pol ? [1+r,im] : [1,0],length);
                const index = 2*((2*j+pol)*stride+i);
                boundary.set(divide([ref-x,-y],[ref+x,y]),index);
                if (transmit) boundary.set(divide(scale(exit,2*ref),[ref+x,y]),index+2*n);
            }
        }
    }
    const s = center+cfg.order;
    const blocks = cfg.rcwa ? 1 : transmit ? 5 : 4;
    return {pack, kernel:'grating_multilayer', inputs:[params, waves, boundary, table, media, plan],
            ...(cfg.rcwa && {shared:table}),
            scratch:8*(blocks*n*n+(workspace === 1 ? local : 0))*count,
            constants:{...matrix(n), center, transmit,
                ...(cfg.rcwa && {rcwa:true}), track_exit:transmit, workspace, spill:true},
            layout:{stride:2*n+1, s, p:n+s, flag:2*n, grating:true, transmit}};
}
