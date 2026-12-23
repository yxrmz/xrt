// Geometry from grating_reduced.py and grating_blazed.py. Build once per
// custom profile in the worker. Round to FP32 only for the shader upload.
const array = (n, fn) => Array.from({length:n}, (_,i) => fn(i));
const matrix = (m,n,fn) => array(m, i => array(n, j => fn(i,j)));
const identity = (i,j) => Number(i === j);
const transpose = a => matrix(a[0].length, a.length, (i,j) => a[j][i]);
const product = (a,b) => matrix(a.length, b[0].length, (i,j) =>
    a[i].reduce((sum,x,k) => sum+x*b[k][j], 0));

// Cyclic Jacobi rotations for real symmetric matrices.
function eigen(input) {
    const n = input.length, a = input.map(row => row.slice());
    const vectors = matrix(n,n,identity);
    // Spreading a large Fourier mask as individual arguments can exceed
    // the engine's call-stack limit, especially in mobile browsers.
    let norm = 0;
    for (const row of input) for (const value of row) norm = Math.max(norm,Math.abs(value));
    const tolerance = Number.EPSILON * norm;
    for (let sweep = 0; sweep < 40; sweep++) {
        let changed = false;
        for (let i = 0; i < n; i++) for (let j = i+1; j < n; j++) {
            const off = a[i][j];
            if (Math.abs(off) <= tolerance) continue;
            changed = true;
            const tau = (a[j][j]-a[i][i])/(2*off);
            const t = (tau < 0 ? -1 : 1)/(Math.abs(tau)+Math.hypot(1,tau));
            const c = 1/Math.sqrt(1+t*t), s = c*t;
            a[i][i] -= t*off;
            a[j][j] += t*off;
            a[i][j] = a[j][i] = 0;
            for (let k = 0; k < n; k++) {
                const v = vectors[k], x = v[i], y = v[j];
                v[i] = c*x-s*y;
                v[j] = s*x+c*y;
                if (k === i || k === j) continue;
                const p = a[k][i], q = a[k][j];
                a[i][k] = a[k][i] = c*p-s*q;
                a[j][k] = a[k][j] = s*p+c*q;
            }
        }
        if (!changed) return {values:a.map((row,i) => row[i]), vectors};
    }
    throw new Error('Grating geometry decomposition did not converge.');
}

// Thin Householder QR. If a source column vanishes (full land), leave the
// corresponding coordinate direction in Q. It is decoupled from the orders.
function orthogonalColumns(a) {
    const m = a.length, n = a[0].length;
    const columns = transpose(a), q = matrix(n,m,identity);
    function reflect(v, x) {
        const twice = 2*v.reduce((sum,y,i) => sum+y*x[i], 0);
        for (let i = 0; i < m; i++) x[i] -= twice*v[i];
    }
    const reflectors = columns.map((column,j) => {
        const v = column.fill(0,0,j);
        const norm = Math.hypot(...v);
        if (!norm) return v;
        v[j] += v[j] < 0 ? -norm : norm;
        const length = Math.hypot(...v);
        for (let i = j; i < m; i++) v[i] /= length;
        for (let k = j+1; k < n; k++) reflect(v,columns[k]);
        return v;
    });
    for (const v of reflectors.reverse()) for (const x of q) reflect(v,x);
    return transpose(q);
}

function projection(land, {truncation,physical,auxiliary,opposite=0,facet=false}) {
    const modes = array(land.length, i => i-truncation);
    const direct = physical-opposite;
    const explicit = [...array(direct,i => -i), ...array(opposite,i => i+1)];
    const basis = matrix(modes.length,physical+auxiliary,
        (i,j) => Number(modes[i] === explicit[j]));
    const rows = modes.map((_,i) => i).filter(i => modes[i] > opposite || modes[i] <= -direct);
    const first = (indices,sources) => indices.map(i => sources.map(m =>
        land[i][truncation+m]/(modes[i]-m)));
    // The original quartet is centered at incidence. For expanded
    // facet spectra take two sources at each edge of the explicit set.
    const sources = facet && opposite ? [1-direct,2-direct,opposite,opposite-1] : [0,-1,-2,-3];
    const block = first(rows,sources);
    const omitted = rows.map(i => rows.map(j => land[i][j]));
    const second = product(omitted,block);
    const aux = orthogonalColumns(block.map((row,i) => row.concat(
        second[i].map((x,j) => x/(modes[rows[i]]-sources[j])))));
    rows.forEach((r,i) => basis[r].splice(physical,auxiliary,...aux[i]));
    const mask = product(transpose(basis), product(land,basis));
    return {mask,basis,modes,explicit};
}

function reducedTable(land, {values,vectors}, sizes) {
    const {physical,minRatio} = sizes;
    const {mask,basis,modes} = projection(land,sizes);
    const weights = basis.flatMap(row => {
        const v = row.slice(physical);
        return v.flatMap(x => v.map(y => x*y));
    });
    const vt = transpose(vectors);
    const constant = product(vt,basis);
    const slope = product(vt,basis.map((row,i) => row.map(x => x*modes[i])));
    const spectrum = values.flatMap((x,i) => [x,...constant[i],...slope[i]]);
    return [...mask.flat(), ...weights, ...spectrum, minRatio];
}

function fourierMask(n, aspect) {
    // Use the complement for wide lands to retain narrow gaps. At exactly
    // one the mask is the identity with no coupling to diffracted orders.
    const coefficients = array(n, j => {
        if (!j) return aspect;
        const angle = Math.PI*j;
        return aspect <= .5 ? Math.sin(angle*aspect)/angle :
            (j%2 ? 1 : -1)*Math.sin(angle*(1-aspect))/angle;
    });
    return matrix(n,n,(i,j) => coefficients[Math.abs(i-j)]);
}

const cache = new Map();

// Reuse the same size descriptors across scans so the last geometry for
// each width survives slider changes without accumulating custom shapes.
export function reducedSizes(sizes, physical, facet) {
    if (physical === sizes.physical) return sizes;
    const key = (facet ? 'facet' : 'groove')+physical;
    if (cache.get(key)?.parent !== sizes) {
        const opposite = physical-Math.max(8,physical/2);
        // At large cutoff indices a broad projection mixes propagating
        // and evanescent orders near the sign split. Leave 11 orders for
        // the eight auxiliary modes in the largest C-method basis.
        const truncation = facet && physical === 28 ? 19 : sizes.truncation;
        cache.set(key,{parent:sizes,value:{...sizes,physical,opposite,facet,truncation}});
    }
    return cache.get(key).value;
}

// zone_plate._paired_basis and _signed_basis. At the calculator's
// truncation of seven the paired basis is exact. For tilted rays keep
// independent positive and negative tails only when the phase bound allows.
export function zoneBasis(n, aspect, count) {
    const land = fourierMask(2*n+1,aspect);
    let modes, mask, odd;
    if (count === 0) {
        modes = array(n+1,i => i);
        mask = matrix(n+1,n+1,(i,j) => (land[i][j]+land[0][i+j]) *
            (i ? 1 : Math.SQRT1_2)*(j ? 1 : Math.SQRT1_2));
        odd = matrix(n+1,n+1,(i,j) => land[i][j]-land[0][i+j]);
    } else if (count === -1) {
        modes = array(2*n+1,i => i-n);
        mask = land;
    } else {
        const size = -count, length = n+1-size;
        const q = orthogonalColumns(array(length,i => {
            const j = i+size, a = land[0][j], b = land[1][j];
            return [a,b,j*a,j*b];
        }));
        const square = product(transpose(q),q.map((row,i) => row.map(x => x*(i+size)**2)));
        const {values,vectors} = eigen(square);
        const order = array(4,i => i).sort((a,b) => values[a]-values[b]);
        const tail = product(q,vectors.map(row => order.map(j => row[j])));
        const freq = order.map(i => Math.sqrt(values[i]));
        modes = [...freq.map(x => -x).reverse(),...array(2*size-1,i => i+1-size),...freq];
        const basis = matrix(2*n+1,modes.length,(i,j) => {
            if (j < 4) return i < length ? tail[length-1-i][3-j] : 0;
            if (j >= modes.length-4) return i >= n+size ? tail[i-n-size][j+4-modes.length] : 0;
            return Number(i-n === modes[j]);
        });
        mask = product(transpose(basis),product(land,basis));
    }
    const table = mask.flat();
    for (const block of odd ? [mask,odd] : [mask]) {
        const {values,vectors} = eigen(block);
        table.push(...values,...vectors.flat());
    }
    return {modes,center:count === 0 ? 0 : (modes.length-1)/2,table:Float32Array.from(table)};
}

function binaryMask(n, aspect) {
    const land = fourierMask(n,aspect);
    const {values,vectors} = eigen(land);
    return [...land.flat(), ...values, ...vectors.flat()];
}

export function landTable(sizes, optic, aspect) {
    const stacked = optic === 'mlGrating';
    // The adaptive scan reuses several widths at the same land fraction.
    // Keep just the latest fraction per width across scans and zooms.
    const key = stacked ? optic+sizes.stack : optic+sizes.physical;
    const previous = cache.get(key);
    if (previous?.aspect === aspect && (stacked || previous.sizes === sizes)) return previous.table;
    let table;
    if (stacked) table = Float32Array.from(binaryMask(2*sizes.stack+1,aspect));
    else {
        const land = fourierMask(2*sizes.truncation+1,aspect);
        table = Float32Array.from(reducedTable(land,eigen(land),sizes));
    }
    cache.set(key,{sizes,aspect,table});
    return table;
}

// Midpoint slices, bottom to top. At fractional depth u from the crest
// the land has width u and centre (valley - 1/2) u in units of the pitch.
// The masks depend only on resolution. All rays share their eigensystems.
export function blazeRCWA({blaze, antiblaze, density, rcwa:{orders,slices}}) {
    const n = 2*orders+1, prefix = 2*(2*n-1), stride = 2*n*n+n;
    const cot = 1/Math.tan(blaze*Math.PI/180), back = 1/Math.tan(antiblaze*Math.PI/180);
    const height = 1e7/density/(cot+back); // Å
    const shift = (.5-back/(cot+back))/slices;
    let geometry = cache.get('rcwa');
    if (geometry?.orders !== orders || geometry.slices !== slices) {
        const table = new Float32Array(prefix+slices*stride);
        for (let j = 0; j < slices; ++j)
            table.set(binaryMask(n,1-(j+.5)/slices),prefix+j*stride);
        geometry = {orders,slices,table};
        cache.set('rcwa',geometry);
    }
    const table = geometry.table.slice();
    for (let q = 1-n; q < n; ++q) {
        const phase = 2*Math.PI*q*shift;
        table.set([Math.cos(phase),Math.sin(phase)],2*(n-1+q));
    }
    const plan = new Uint32Array(4*slices), widths = new Float32Array(plan.buffer);
    for (let j = 0; j < slices; ++j) {
        widths[4*j] = height/slices;
        plan.set([1,0,1],4*j+1); // substrate and vacuum
    }
    return {table,plan,shift};
}

function reducedBlaze(sizes, a) {
    const {truncation,physical} = sizes;
    const {mask,basis,modes,explicit} = projection(fourierMask(2*truncation+1,a),sizes);

    // Only the auxiliary modes need diagonalizing. The shader eliminates
    // columns from the right, starting with the explicit order zero.
    const aux = basis.map(row => row.slice(physical));
    const weighted = aux.map((row,i) => row.map(x => x*modes[i]));
    const {values,vectors} = eigen(product(transpose(aux),weighted));
    const order = array(values.length,i => i).sort((i,j) => Math.abs(values[i])-Math.abs(values[j]));
    const n = mask.length;
    const rotation = matrix(n,n,(i,j) => i < physical || j < physical ?
        identity(i,j) : vectors[i-physical][order[j-physical]]);
    for (const row of rotation) row.reverse();
    const projected = [...explicit, ...order.map(i => values[i])].reverse();
    return {projected,basis:product(basis,rotation),mask:product(transpose(rotation),product(mask,rotation))};
}

function symmetricBlaze(truncation, a) {
    const n = 2*truncation+1;
    // Sweep 0, -1, +1, -2, +2, ... . The facet projections are just a
    // permutation of the Fourier coefficients, with no auxiliary modes.
    const projected = array(n,i => i%2 ? -(i+1)/2 : i/2).reverse();
    const land = fourierMask(n,a);
    const mask = projected.map(i => projected.map(j => land[i+truncation][j+truncation]));
    return {projected,mask};
}

export function blazeGeometry(sizes, blaze, antiblaze, truncation) {
    const key = 'blazed'+(truncation ?? 'reduced'+sizes.physical);
    const previous = cache.get(key);
    if (previous?.sizes === sizes && previous.blaze === blaze && previous.antiblaze === antiblaze &&
        previous.truncation === truncation)
        return previous.geometry;
    const front = Math.tan(blaze*Math.PI/180), back = Math.tan(antiblaze*Math.PI/180);
    const a = front/(front+back), height = a*back;
    const {mask,basis,projected} = truncation == null ?
        reducedBlaze(sizes,a) : symmetricBlaze(truncation,a);
    const n = mask.length;
    const slope = matrix(n,n,(i,j) => front*identity(i,j)-(front+back)*mask[i][j]);

    // C = inverse(I + slope²) in the slope eigenbasis. Form I-C as B*slope
    // to avoid cancellation at grazing incidence.
    const eig = eigen(slope);
    const scaled = eig.vectors.map(row => row.map((x,j) => x/(1+eig.values[j]**2)));
    const c = product(scaled,transpose(eig.vectors)), b = product(c,slope);
    const params = sizes.blazeParams.slice();
    if (sizes.opposite) {
        // Expanded facet projections can straddle the sign split at
        // -70 degrees. Keep both Newton tests with the new rotation.
        const rotation = -80*Math.PI/180;
        params[0] = Math.cos(rotation);
        params[1] = Math.sin(rotation);
    }
    const table = Float32Array.from([...c.flat(), ...b.flat(), ...product(b,slope).flat(),
        ...slope.flat(), Math.hypot(...c.flat()), ...params]);
    const geometry = {a,height,basis,projected,table};
    cache.set(key,{sizes,blaze,antiblaze,truncation,geometry});
    return geometry;
}
