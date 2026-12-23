import {prepare, readAsset} from './materials.js';
import {openGPU} from './gpu.js';
import {cpu} from './cpu.js';

let gpu, catalog, canvas, resident, original, latest, zoomTimer, running = false;
let queue = [];
const gratingPlans = new Map();

function correctSign(fields, conjugate) {
    if (conjugate) {
        for (let j = 1; j < fields.length; j += 2) fields[j] *= -1;
    }
    return fields;
}

async function calculate({id, config, view, detail, restore}) {
    resident = null;
    const started = performance.now();
    // The original CPU samples and both axes stay in the window. GPU maps
    // keep their original result in 'out' while refinements reuse 'detail'.
    if (restore) {
        if (original) {
            original = resident = {...original,id};
            await gpu.draw(canvas,original.width,original.height,original.conjugate,view);
            await gpu.done();
        }
        postMessage({id,restore,view,elapsed:performance.now()-started});
        return;
    }
    if (!detail) original = null;
    const outputKey = detail ? 'detail' : 'out';
    // The window and worker have separate time origins. Start the display
    // when the scan leaves the queue, even if GPU compilation takes a while.
    postMessage({id, started: performance.timeOrigin + started});
    catalog ??= await (await readAsset('data/catalog.json')).json();
    const {x, y, batch, conjugate, gpuOnly, samples=1, accumulate} = await prepare(catalog, config);
    const count = x.length * (y?.length ?? 1) * samples;
    const efficiency = accumulate && new Float64Array(x.length);
    let accelerated = false, reason = '';
    if (config.backend !== 'cpu') {
        try {
            if (y && !canvas) throw new Error('OffscreenCanvas is unavailable.');
            gpu ??= await openGPU();
            accelerated = true;
        } catch (error) {
            if (config.backend === 'gpu') throw error;
            reason = error.message;
        }
    }
    if (gpuOnly && !accelerated) throw new Error('Crystals, gratings and zone plates require WebGPU. ' + reason);
    let plan;
    if (['laminar','blazed','mlGrating','zonePlate'].includes(config.optic)) {
        let key = config.optic;
        if (key === 'blazed' && config.rcwa) key = 'rcwa'+config.rcwa.orders;
        else if (key === 'blazed' && config.blazeTruncation) key += config.blazeTruncation;
        if (key === 'mlGrating' && config.geometry === 'transmitted') key = 'mlTransmission';
        if (key === 'zonePlate' && (config.full || y || config.axis === 'angle' ||
            (config.axis === 'energy' && !config.whole && config.fixed !== 90))) key = 'zoneTilt';
        plan = gratingPlans.get(key);
        if (!plan) {
            const {checkGrating} = await import('./gratingCheck.js');
            plan = await checkGrating(gpu, catalog, key);
            gratingPlans.set(key, plan);
        }
        if (plan.failures.length) reason = gpu.adapterName + ' · ' + plan.failures.join(' · ');
    }
    const backend = accelerated ? 'WebGPU FP32' + (plan?.label ?? '') : 'CPU FP64';
    if (config.predict && config.optic === 'laminar' && (config.density < 400 ||
        (config.axis === 'angle' ? config.fixed : Math.min(x[0],x[x.length-1])) < 300)) {
        reason = [reason,'Below 300 eV or 400 lines/mm the reduced basis can miss strong coupling. '+
            'Check the result with the Adaptive scan basis.'].filter(Boolean).join(' · ');
    }
    const widths = (config.adaptive || config.predict) && new Set();
    let fields = accelerated ? null : new Float64Array(4 * count);
    const pairs = config.optic === 'multilayer' ? config.pairs : 1;
    // At 1024² cells the resident result binding is 24 MiB.
    let size = plan ? plan.size : accelerated ? Math.min(16384, 256 * Math.floor(2000000 / pairs / 256))
                             : Math.min(8192, Math.floor(50000 / pairs));
    // Bound long cubic solves so that a refinement can be cancelled between
    // dispatches. A full ±25 batch can run for seconds on integrated GPUs.
    if (config.rcwa) {
        const {orders,slices} = config.rcwa;
        const cost = (orders/12)**3 * slices/96;
        size = Math.max(1, Math.floor(size/Math.max(1,cost)));
    }
    let lastUpdate = started;
    for (let first = 0; first < count;) {
        if (id!==latest) return;
        const input = batch(first, Math.min(size,count-first), accelerated ? Float32Array : Float64Array);
        const n = input.count;
        if (widths) widths.add((config.predict && config.optic !== 'mlGrating') ||
            input.kernel === 'grating_reduced' ?
            (input.constants.n-8)+'+4+4' :
            '±'+(input.constants.n-1)/2);
        if (accelerated) {
            await gpu.dispatch(plan ? plan.apply(input) : input, efficiency ? 0 : first, efficiency ? n : count, outputKey);
            // Bound queued uploads and allow cancellation between submissions.
            if (efficiency) accumulate(efficiency,await gpu.readFields(0,n),first);
            else if (plan || (first / size) % 8 === 7) await gpu.done();
        } else {
            fields.set(cpu(input), first * 4);
        }
        first += n;
        if (performance.now() - lastUpdate > 60 && first < count) {
            postMessage({id, progress:first/count});
            await new Promise(resolve => setTimeout(resolve, 0));
            lastUpdate = performance.now();
        }
    }
    if (id!==latest) return;
    if (accelerated && y) {
        await gpu.draw(canvas, x.length, y.length, conjugate, view, outputKey);
        await gpu.done();
        resident = {id, width: x.length, height: y.length, conjugate, outputKey};
        if (!detail) original = resident;
    } else if (!efficiency) {
        if (accelerated) fields = await gpu.readFields(0, count);
        if (fields.some(v => !Number.isFinite(v) && !(gpuOnly && Number.isNaN(v))))
            throw new Error('Nonfinite amplitude. Check scan parameters.');
        correctSign(fields, conjugate);
    }
    const transfer = [x.buffer];
    if (y) transfer.push(y.buffer);
    if (fields) transfer.push(fields.buffer);
    if (efficiency) transfer.push(efficiency.buffer);
    postMessage({id, x, y, fields, efficiency, reason, backend, view, detail,
                 widths:widths ? [...widths] : null,
                 elapsed: performance.now() - started}, transfer);
}

async function mapCommand({id, type, view, index}) {
    // A preview draw queued during computation must never overwrite the
    // finished refinement on the shared OffscreenCanvas.
    if (resident?.id===latest && id!==latest) return;
    const source = resident?.id===id ? resident : original;
    if (source?.id !== id) return;
    const {width, height, conjugate, outputKey} = source;
    if (type === 'draw') {
        await gpu.draw(canvas, width, height, conjugate, view, outputKey);
        // Keep only the newest camera update while a dense mesh is drawing.
        if (view.camera) await gpu.done();
    } else {
        const sample = type === 'pick';
        const raw = await gpu.readFields(sample ? index : 0, sample ? 1 : width * height, outputKey);
        const fields = correctSign(raw, conjugate);
        postMessage({id, type, index, fields}, [fields.buffer]);
    }
}

// Serialize compute, render and readback on the same device. Coalesce
// pointer moves and view changes without cancelling an active scan.
self.onmessage = ({data}) => {
    if (data.canvas) {
        canvas = data.canvas;
        return;
    }
    if (data.config) {
        latest = data.id;
        clearTimeout(zoomTimer);
        queue = [];
        // Cancel obsolete batches immediately, but wait for wheel bursts
        // to settle before starting another full grid.
        if (data.detail) {
            zoomTimer = setTimeout(() => enqueue(data),100);
            return;
        }
    } else queue = queue.filter(req => req.type !== data.type);
    enqueue(data);
};

async function enqueue(data) {
    queue.push(data);
    if (running) return;
    running = true;
    while (queue.length) {
        const request = queue.shift();
        try {
            if (request.config) await calculate(request);
            else await mapCommand(request);
        } catch (error) {
            postMessage({id: request.id, type: request.type, index: request.index, error: error.message});
        }
    }
    running = false;
}
