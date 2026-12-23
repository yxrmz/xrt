// Grating kernels cooperate across a workgroup for each ray. A pipeline can
// compile and complete yet silently return zeros or fail the matrix solve.
// Check two propagating rays before trusting a kernel on this device.
import {prepare} from './materials.js';

// NumPy FP64, [Re(s), Im(s), Re(p), Im(p)] at two scan points.
// test_xrtReflectivityWeb checks these values against the desktop solver.
const gold = {name:'Au', density:19.32};
const blaze = {optic:'blazed', substrate:gold, blaze:1.5, antiblaze:6};
const steep = {optic:'blazed', substrate:gold, blaze:1.85, antiblaze:88, density:600,
               axis:'energy', start:116, stop:200, fixed:4};
const plate = {optic:'zonePlate', zone:gold, height:100, period:60, aspect:.5, order:1,
    substrate:{name:'Si',density:2.33},base:100, axis:'energy',start:900,stop:1000};
const bilayer = {substrate:{name:'Si', density:2.33}, aspect:.3,
    top:{name:'C', density:1.7, width:3}, bottom:{name:'W', density:19.3, width:2}};
export const checks = {
    zonePlate: {
        shape: {...plate,fixed:90,geometry:'transmitted'},
        fields: [-.29030154,-.05557222,-.29023215,-.05555066,
                 -.27267166,-.08478200,-.27261873,-.08476029]
    },
    zoneTilt: {
        shape: {...plate,fixed:70,geometry:'reflected'},
        fields: [.00070847,.00009845,-.00053303,-.00007340,
                 .00045573,-.00008108,-.00034279,.00006218]
    },
    laminar: {
        shape: {substrate:gold, aspect:.5, depth:15},
        fields: [-.24468564, -.02355391, -.24414246, -.02451320,
                 -.10645732, .09142894, -.10613452, .09060957]
    },
    blazed: {
        shape: blaze,
        fields: [.30394032, .13564571, .30287286, .13692548,
                 .01785358, -.23107121, .01875316, -.23071603]
    },
    blazed12: {
        shape: {...blaze, blazeTruncation:12},
        fields: [.30438471, .13462252, .30331746, .13590153,
                 .01784129, -.23104460, .01873770, -.23068984]
    },
    blazed16: {
        shape: {...blaze, blazeTruncation:16},
        fields: [.30405370, .13533965, .30298607, .13661993,
                 .01791712, -.23097548, .01881590, -.23062013]
    },
    blazed25: {
        shape: {...blaze, blazeTruncation:25},
        fields: [.30398117, .13570153, .30291373, .13698191,
                 .01797426, -.23099809, .01887403, -.23064255]
    },
    // FP64 horizontal slices from fieldGrating.js at 384 depth samples.
    // Check each specialized width on a steep facet, including the phase.
    rcwa8: {
        shape: {...steep, rcwa:{orders:8,slices:96}},
        fields: [-.53428001,.41342650,-.55461785,.37745164,
                  .21343313,.34998637,.20259062,.35158359]
    },
    rcwa12: {
        shape: {...steep, rcwa:{orders:12,slices:96}},
        fields: [-.53498541,.41319101,-.55567782,.37660766,
                  .21366888,.34966523,.20257274,.35124016]
    },
    rcwa16: {
        shape: {...steep, rcwa:{orders:16,slices:96}},
        fields: [-.53485218,.41324228,-.55574509,.37629974,
                  .21367726,.34953975,.20245632,.35110297]
    },
    rcwa25: {
        shape: {...steep, rcwa:{orders:25,slices:96}},
        fields: [-.53478288,.41323078,-.55588938,.37589269,
                  .21368044,.34947032,.20231992,.35101632]
    },
    mlGrating: {
        shape: {...bilayer, preset:'etched', pairs:40},
        fields: [.02264017, .08179199, .02248216, .08170096,
                 -.00197597, -.03983092, -.00193706, -.03967064]
    },
    mlTransmission: {
        shape: {...bilayer, optic:'mlGrating', preset:'coated', pairs:4, depth:7.5,
                geometry:'transmitted', base:5},
        fields: [.04645757, -.13391854, .04589045, -.13366395,
                 .02823141, -.14899120, .02765377, -.14891445]
    }
};

export function checkConfig(optic) {
    return {optic, axis:'angle', start:2, stop:3, points:2, fixed:1000,
            density:1200, order:-1, table:'Chantler total', ...checks[optic].shape};
}

// Keep the same 64 lanes, equations and order count. Move saved matrices
// to storage buffers using the same compact layout as the desktop runner.
function compactJob(job) {
    const c = job.constants, n = c.n;
    if (job.kernel === 'grating_reduced' && c.compact) return job;
    if (job.kernel === 'zone_plate') {
        job.scratch = 8 * job.count * c.workspace;
        c.spill = true;
        c.workspace = 1;
    } else if (job.kernel === 'grating_multilayer') {
        if (c.workspace === 1) return job;
        job.scratch += 8 * job.count * c.workspace;
        c.workspace = 1; // grating_slab.local_size() == 0
    } else if (job.kernel === 'grating_blazed' && c.compact) {
        if (c.spill_matrix) return job;
        c.spill_matrix = true;
        c.workspace -= n*(2*n+1);
        job.scratch += 8*job.count*n*(2*n+1);
    } else {
        const saved = job.kernel === 'grating_reduced' ? 3*n*n : n*(2*n+1);
        c.compact = true;
        c.workspace -= saved;
        const resident = job.kernel === 'grating_reduced' ? 0 : 2*n*n;
        job.scratch = 8 * job.count * (resident + saved);
    }
    return job;
}

function diagnose(job, raw, expected, j) {
    const {stride, s, p, flag} = job.layout;
    const base = 2*j*stride, status = raw[base+2*flag];
    if (status) {
        if (job.kernel === 'grating_blazed') {
            const [vacuum, substrate] = raw.subarray(base+6, base+8);
            return `flag ${status}, Newton steps ${vacuum}/${substrate}`;
        }
        return `solver flag ${status}`;
    }
    const x = job.factors[2*j], y = job.factors[2*j+1];
    const values = [s,p].flatMap(k => {
        const a = raw[base+2*k], b = raw[base+2*k+1];
        return [a*x-b*y, (job.layout.transmit ? 1 : -1)*(a*y+b*x)];
    });
    if (!values.every(Number.isFinite)) return 'nonfinite solver output';
    if (values.every(v => v === 0)) return 'zero solver output';
    const error = Math.max(...values.map((v,i) => Math.abs(v-expected[4*j+i])));
    return error <= tolerance ? 'order collection failed' : `solver error ${error.toExponential(2)}`;
}

const tolerance = 2e-4; // absolute error in a real or imaginary component

export async function checkGrating(gpu, catalog, optic) {
    const {batch} = await prepare(catalog, checkConfig(optic));
    const expected = checks[optic].fields;
    const failures = [];
    const baseline = batch(0, 2);
    const compactOnly = baseline.constants.spill_matrix || baseline.constants.workspace === 1;
    for (const compact of compactOnly ? [false] : [false, true]) {
        const name = compact ? 'compact' : 'standard';
        const apply = compact ? compactJob : job => job;
        const job = compact ? apply(batch(0, 2)) : baseline;
        try {
            const fields = await gpu.probe(job);
            const bad = fields.findIndex((v,i) => !Number.isFinite(v) || Math.abs(v-expected[i]) > tolerance);
            if (bad < 0) {
                return {apply, size:64, label:compact ? ' · compact' : '', failures};
            }
            const raw = await gpu.readRaw(job);
            failures.push(`${name}: ${diagnose(job, raw, expected, Math.floor(bad/4))}`);
        } catch (error) {
            failures.push(`${name}: ${error.message}`);
        }
    }
    throw new Error(`${optic} WebGPU check failed (${gpu.adapterName}). ${failures.join(' · ')}`);
}
