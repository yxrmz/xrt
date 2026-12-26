// All arithmetic up to the WebGPU upload uses JavaScript Numbers (FP64).
const tables = new Map();

export async function readAsset(path) {
    const response = await fetch(new URL(path, import.meta.url));
    if (!response.ok) throw new Error(`Could not load ${path} (HTTP ${response.status}).`);
    return response;
}

function interpolate({E, f1, f2}, energy, symbol) {
    let lo = 0, hi = E.length - 1;
    if (energy < E[lo] || energy > E[hi]) {
        throw new RangeError(`${symbol} data cover ${E[lo]} to ${E[hi]} eV. Adjust the scan or table.`);
    }
    while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (E[mid] <= energy) lo = mid;
        else hi = mid;
    }
    const fraction = (energy - E[lo]) / (E[hi] - E[lo]);
    return [f1[lo] + fraction * (f1[hi] - f1[lo]),
            f2[lo] + fraction * (f2[hi] - f2[lo])];
}

export async function scattering(table, symbol, grids) {
    const file = `data/${table.split(' ')[0]}-${symbol}.json`;
    if (!tables.has(file)) {
        tables.set(file, readAsset(file).then(r => r.json()).catch(error => {
            tables.delete(file);
            throw error;
        }));
    }
    const {E, f1, f2, f2tot} = await tables.get(file);
    grids?.push(E);
    const data = {E, f1, f2: table === 'Chantler total' ? f2tot : f2};
    return energy => interpolate(data, energy, symbol);
}

export async function material(catalog, table, {name, density}) {
    const {atoms, mass} = catalog.materials[name];
    const rows = await Promise.all(atoms.map(async ([symbol, z, count]) =>
        ({z, count, factors: await scattering(table, symbol)})));
    // A grazing angle scan reuses one evaluation per material.
    let previous, offset;
    return energy => {
        if (previous === energy) return offset;
        let real = 0, imag = 0;
        for (const atom of rows) {
            const [f1, f2] = atom.factors(energy);
            real += (atom.z + f1) * atom.count;
            imag += f2 * atom.count;
        }
        const scale = -catalog.factor * (catalog.ch / energy) ** 2 * density / mass;
        previous = energy;
        offset = [scale * real, scale * imag]; // n - 1
        return offset;
    };
}

export function multiply([a, b], [c, d]) {
    return [a * c - b * d, a * d + b * c];
}

export function divide([a, b], [c, d]) {
    const norm = c * c + d * d;
    return [(a * c + b * d) / norm, (b * c - a * d) / norm];
}

export function root([a, b]) {
    // Recover the smaller component without subtracting near-equal numbers.
    const big = Math.sqrt((Math.hypot(a, b) + Math.abs(a)) / 2);
    if (!big) return [0, 0];
    const small = b / (2 * big);
    return a >= 0 ? [big, small] : [Math.abs(small), b < 0 ? -big : big];
}

export function exponential([real, imag]) {
    const abs = Math.exp(real);
    return [abs * Math.cos(imag), abs * Math.sin(imag)];
}

function mirrorRay(normal, [dr, di]) {
    // Match NumPy's scaled complex reciprocal before the sensitive
    // subtraction in Snell's law. Keep n-1 separately for Fresnel.
    const real = 1 + dr;
    const ratio = di / real;
    const scale = 1 / (real + di * ratio);
    const inverse = [scale, -ratio * scale];
    const [a, b] = multiply(inverse, inverse);
    const tangent2 = 1 - normal * normal;
    return [dr, di, normal, 0, 1 - a * tangent2, -b * tangent2];
}

// Match opticalmaterials.plate_transmission and mywgpu.run_fresnel.
// Use the real index for the ray direction, the complex index at both
// faces and the full path inside the plate for phase and absorption.
function plateRay(normal, energy, chbar, offset, thickness) {
    const [dr,di] = offset, real = 1+dr;
    const inside2 = 1-(1-normal*normal)/(real*real);
    // Preserve map indexing for blocked rays with a zero propagation
    // factor and nonsingular, normal-incidence interface inputs.
    if (inside2 <= 0 || normal <= 0) return [0,0,1,1,1,0,1,0,0,0];
    const ray = mirrorRay(normal,offset);
    const inside = Math.sqrt(inside2), tangent2 = 1-inside*inside;
    const path = .1*thickness/inside; // mm to cm along the ray
    const attenuation = Math.exp(-Math.abs(di)*energy/chbar*1e8*path);
    const phase = real*energy/chbar*1e8*path;
    ray[3] = inside;
    ray.push(1-(real*real-di*di)*tangent2, -2*real*di*tangent2,
             attenuation*Math.cos(phase), attenuation*Math.sin(phase));
    return ray;
}

function stackRay(normal, k, offsets, widths, rays, base, thickness, rear) {
    // Multilayer uses conjugated n and Q² = Qvac² + 8 k² (n-1).
    const q = 2 * k * normal, k28 = 8 * k ** 2;
    rays[base] = q;
    rays[base + 1] = k28;
    // Write the fixed-width layout directly. Use the FP64 locals for
    // phase, even when the destination is the FP32 upload array.
    for (let i = 0; i < 3; ++i) {
        const [r, imag] = offsets[i];
        const [re, im] = root([q * q + k28 * r, k28 * imag]);
        const slot = base + 2 * i;
        rays[slot + 2] = re;
        rays[slot + 3] = im;
        rays[slot + 8] = r;
        rays[slot + 9] = imag;
        if (i < 2 || thickness) {
            const half = 0.5 * (i < 2 ? widths[i] : thickness);
            const attenuation = Math.exp(-half * im);
            const x = attenuation * Math.cos(half * re), y = attenuation * Math.sin(half * re);
            if (i < 2) {
                rays[slot + 14] = x;
                rays[slot + 15] = y;
            } else {
                // A zero round trip suppresses returns from the rear face.
                // Keep the one-way phase for both transmission modes.
                if (rear) {
                    rays[base + 18] = x*x-y*y;
                    rays[base + 19] = 2*x*y;
                }
                rays[base + 20] = x;
                rays[base + 21] = y;
            }
        }
    }
}

export async function prepare(catalog, config) {
    const {optic, table, substrate, top, bottom, axis, fixed, start, stop, points} = config;
    // Match np.linspace's operation order. A last-bit energy difference
    // can become several nanoradians after a long path through a plate.
    const linear = (a, b, n) => {
        const step = (b-a)/(n-1);
        return Float64Array.from({length:n}, (_,i) => i === n-1 ? b : a+i*step);
    };
    const x = linear(start, stop, points);
    const y = axis === 'map' ? linear(config.angleStart, config.angleStop, config.rows) : null;
    if (optic === 'zonePlate') {
        const {zonePlate} = await import('./zonePlate.js');
        return {x, y, ...await zonePlate(catalog, config, x, y), conjugate:false, gpuOnly:true};
    }
    const angular = axis === 'angle' || axis === 'grazing';
    const energies = angular ? [fixed] :
        axis === 'energyOffset' ? x.map(delta => fixed + delta) :
        axis === 'wavelength' ? x.map(nm => catalog.ch/(nm*10)) : x;
    const angles = y ?? (angular ? x : Float64Array.of(fixed));
    if (!['mirror', 'plate', 'coated', 'multilayer'].includes(optic)) {
        const {diffraction} = await import('./diffraction.js');
        const batch = await diffraction(catalog, config, energies, angles);
        return {x, y, batch, conjugate: false, gpuOnly: true};
    }
    const coated = optic === 'coated', stack = coated || optic === 'multilayer';
    const plate = optic === 'plate', transmit = plate || (stack && config.geometry === 'transmitted');
    if (transmit && !(Number.isFinite(config.thickness) && config.thickness > 0))
        throw new RangeError('Plate thickness must be positive and finite.');
    const thickness = transmit ? config.thickness * 1e7 : 0; // mm to Å
    const constants = stack ? {fixed_width:true, transmit} : {plate, transmit};
    const media = stack ? [coated ? null : top, bottom, substrate] : [substrate];
    const indices = await Promise.all(media.map(m => m ? material(catalog, table, m) : () => [0, 0]));
    const pairs = coated ? 1 : config.pairs;
    let widths, shared;
    if (stack) {
        // Coated is a zero-width vacuum layer followed by the coating.
        widths = [coated ? 0 : top.width * 10, bottom.width * 10]; // nm to Å
        const variance = (10 * config.roughness) ** 2;
        shared = new Float64Array(2 * (pairs + 1));
        shared.set([variance, coated ? (10 * config.substrateRms) ** 2 : variance]);
        for (let i = 1; i <= pairs; ++i) shared.set(widths, 2 * i);
    }
    // Maps are row-major, starting at the lowest angle. Tabulate n-1 only
    // once per energy column. Each angle row reuses all material properties.
    const normals = angles.map(angle => Math.sin(angle * (Math.PI / 180)));
    const columns = Array.from(energies, energy => ({
        energy, k: energy / catalog.chbar,
        offsets: indices.map(index => {
            const [r, im] = index(energy);
            return [r, stack ? -im : im];
        })
    }));
    // Same convention as Multilayer._reflection for each energy scan.
    const conjugate = stack && !transmit && columns[0].offsets[0][0] > 0;
    const stride = (stack ? 18 : 6) + (transmit ? 4 : 0);
    function batch(first, count, ArrayType = Float64Array) {
        const rays = new ArrayType(stride * count);
        for (let j = 0; j < count; ++j) {
            const i = first + j;
            const normal = normals[y ? Math.floor(i / points) : i % normals.length];
            const {energy, k, offsets} = columns[i % columns.length];
            if (stack) stackRay(normal, k, offsets, widths, rays, j * stride, thickness, config.rear);
            else if (plate) rays.set(plateRay(normal,energy,catalog.chbar,offsets[0],config.thickness),j*stride);
            else rays.set(mirrorRay(normal, offsets[0]), j * stride);
        }
        return {rays, shared, count, conjugate, constants};
    }
    return {x, y, batch, conjugate};
}
