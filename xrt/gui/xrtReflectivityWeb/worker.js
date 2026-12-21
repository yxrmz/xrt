import {prepare, readAsset} from './materials.js';
import {openGPU} from './gpu.js';
import {cpu} from './cpu.js';

let gpu, catalog, canvas, resident, running = false;
let queue = [];
const gratingPlans = new Map();

function correctSign(fields, conjugate) {
    if (conjugate) {
        for (let j = 1; j < fields.length; j += 2) fields[j] *= -1;
    }
    return fields;
}

async function calculate({id, config, view}) {
    resident = null;
    const started = performance.now();
    // The window and worker have separate time origins. Start the display
    // when the scan leaves the queue, even if GPU compilation takes a while.
    postMessage({id, started: performance.timeOrigin + started});
    catalog ??= await (await readAsset('data/catalog.json')).json();
    const {x, y, batch, conjugate, gpuOnly} = await prepare(catalog, config);
    const count = x.length * (y?.length ?? 1);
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
    if (gpuOnly && !accelerated) throw new Error('Crystal and grating calculations require WebGPU. ' + reason);
    let plan;
    if (['laminar','blazed','mlGrating'].includes(config.optic)) {
        const key = config.geometry === 'transmitted' ? 'mlTransmission' : config.optic;
        plan = gratingPlans.get(key);
        if (!plan) {
            const {checkGrating} = await import('./gratingCheck.js');
            plan = await checkGrating(gpu, catalog, key);
            gratingPlans.set(key, plan);
        }
        if (plan.failures.length) reason = gpu.adapterName + ' · ' + plan.failures.join(' · ');
    }
    const backend = accelerated ? 'WebGPU FP32' + (plan?.label ?? '') : 'CPU FP64';
    let fields = accelerated ? null : new Float64Array(4 * count);
    const pairs = config.optic === 'multilayer' ? config.pairs : 1;
    // GPU output offsets are 256-byte aligned. Only the last chunk can
    // be short. At 1024² cells the resident result binding is 24 MiB.
    const size = plan ? plan.size : accelerated ? Math.min(16384, 256 * Math.floor(2000000 / pairs / 256))
                             : Math.min(8192, Math.floor(50000 / pairs));
    let lastUpdate = started;
    for (let first = 0; first < count; first += size) {
        if (queue.some(req => req.config)) return;
        const n = Math.min(size, count - first);
        const input = batch(first, n, accelerated ? Float32Array : Float64Array);
        if (accelerated) {
            await gpu.dispatch(plan ? plan.apply(input) : input, first, count);
            // Bound queued uploads and allow cancellation between submissions.
            if (plan || (first / size) % 8 === 7) await gpu.done();
        } else {
            fields.set(cpu(input), first * 4);
        }
        if (performance.now() - lastUpdate > 60 && first + n < count) {
            postMessage({id, progress: (first + n) / count});
            await new Promise(resolve => setTimeout(resolve, 0));
            lastUpdate = performance.now();
        }
    }
    if (accelerated && y) {
        await gpu.draw(canvas, x.length, y.length, conjugate, view);
        await gpu.done();
        resident = {id, width: x.length, height: y.length, conjugate};
    } else {
        if (accelerated) fields = await gpu.readFields(0, count);
        if (fields.some(v => !Number.isFinite(v) && !(gpuOnly && Number.isNaN(v))))
            throw new Error('Nonfinite amplitude. Check scan parameters.');
        correctSign(fields, conjugate);
    }
    const transfer = [x.buffer];
    if (y) transfer.push(y.buffer);
    if (fields) transfer.push(fields.buffer);
    postMessage({id, x, y, fields, reason, backend, view,
                 elapsed: performance.now() - started}, transfer);
}

async function mapCommand({id, type, view, index}) {
    if (resident?.id !== id) return;
    const {width, height, conjugate} = resident;
    if (type === 'draw') {
        await gpu.draw(canvas, width, height, conjugate, view);
        // Keep only the newest camera update while a dense mesh is drawing.
        if (view.camera) await gpu.done();
    } else {
        const sample = type === 'pick';
        const raw = await gpu.readFields(sample ? index : 0, sample ? 1 : width * height);
        const fields = correctSign(raw, conjugate);
        postMessage({id, type, index, fields}, [fields.buffer]);
    }
}

// Serialize compute, render and readback on the same device. Coalesce
// pointer moves and view changes without cancelling an active scan.
self.onmessage = async ({data}) => {
    if (data.canvas) {
        canvas = data.canvas;
        return;
    }
    if (data.config) queue = [];
    else queue = queue.filter(req => req.type !== data.type);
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
};
