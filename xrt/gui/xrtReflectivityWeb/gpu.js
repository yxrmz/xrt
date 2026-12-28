import {readAsset} from './materials.js';

const resultBytes = 24; // Result in fresnel.wgsl, two vec2f, status and padding

export async function openGPU() {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) throw new Error('No WebGPU adapter available.');
    const device = await adapter.requestDevice();
    return createGPU(device,adapter.info);
}

// Share the compute kernels and complex readback with WebGlow's device.
export function createGPU(device,info) {
    const pipelines = new Map(), buffers = new Map();
    let lost = false;
    device.lost.then(() => { lost = true; });

    async function shader(name) {
        const parts = ['grating_multilayer','zone_plate'].includes(name) ? ['grating_slab', 'grating_binary', name] :
            name === 'bragg_transmit' ? ['pytte_reduced', name] :
            name.startsWith('grating_') || name === 'pytte_reduced' ? [name] : ['fresnel', name];
        const source = await Promise.all(parts.map(async shader =>
            (await readAsset(shader + '.wgsl')).text()));
        return device.createShaderModule({label: name, code: source.join('\n')});
    }

    async function pipeline(name, constants = name === 'multilayer' ? {fixed_width: 1} : {}) {
        const key = name + JSON.stringify(constants);
        if (!pipelines.has(key)) {
            const module = await shader(name);
            const entryPoint = name === 'bragg_transmit' ? 'transmission' : 'main';
            pipelines.set(key, await device.createComputePipelineAsync({
                layout: 'auto', compute: {module, entryPoint, constants}
            }));
        }
        return pipelines.get(key);
    }

    function buffer(key, size, usage) {
        let buf = buffers.get(key);
        if (!buf || buf.size < size) {
            buf?.destroy();
            buf = device.createBuffer({size, usage});
            buffers.set(key, buf);
        }
        return buf;
    }

    // The worker serializes submissions. Bind only active ranges so that
    // arrayLength and the final partial workgroup agree on the ray count.
    async function dispatch(job, first, total, outputKey='out') {
        const {rays, shared, count, kernel, constants, layout, scratch, factors} = job;
        if (lost) throw new Error('WebGPU device lost. Reload or select CPU.');
        const compute = await pipeline(kernel ?? (shared ? 'multilayer' : 'planar'), constants);
        const collect = layout && await pipeline('collect', layout);
        function upload(field, binding) {
            const data = field instanceof Float64Array ? new Float32Array(field) : field;
            const input = buffer(binding, data.byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
            if (field !== shared || first === 0) {
                for (let i = 0; i < data.length; ++i) {
                    if (!Number.isFinite(data[i])) throw new Error('FP32 input out of range.');
                }
                device.queue.writeBuffer(input, 0, data);
            }
            return {buffer: input, size: data.byteLength};
        }
        const inputs = (job.inputs ?? (shared ? [rays, shared] : [rays])).map(upload);
        const output = buffer(outputKey, total * resultBytes, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
        // Zone basis changes can split a row at any ray. Bind from an aligned
        // offset and let collect skip the leading slots in that binding.
        const prefix = layout ? first % 32 : 0;
        const result = {buffer: output, offset:(first-prefix)*resultBytes, size:(count+prefix)*resultBytes};
        const commands = device.createCommandEncoder();
        function dispatchPass(pipe, resources, groups) {
            const entries = resources.map((resource, binding) => ({binding, resource}));
            const group = device.createBindGroup({layout:pipe.getBindGroupLayout(0), entries});
            const pass = commands.beginComputePass();
            pass.setPipeline(pipe);
            pass.setBindGroup(0, group);
            pass.dispatchWorkgroups(groups);
            pass.end();
        }
        if (collect) {
            const size = count*layout.stride*8;
            const raw = {buffer:buffer('raw', size, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC), size};
            inputs.push(raw);
            if (scratch) inputs.push({buffer:buffer('scratch', scratch, GPUBufferUsage.STORAGE), size:scratch});
            dispatchPass(compute, inputs, job.groups);
            dispatchPass(collect, [raw, upload(factors, 'factors'), result], Math.ceil(count/64));
        } else dispatchPass(compute, [...inputs, result], Math.ceil(count/64));
        device.queue.submit([commands.finish()]);
    }

    async function readBuffer(key, offset, size, decode) {
        const read = buffer('read', size, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
        const commands = device.createCommandEncoder();
        commands.copyBufferToBuffer(buffers.get(key), offset, read, 0, size);
        device.queue.submit([commands.finish()]);
        await read.mapAsync(GPUMapMode.READ, 0, size);
        try {
            return decode(read.getMappedRange(0, size));
        } finally {
            read.unmap();
        }
    }

    function readFields(first, count, outputKey='out') {
        return readBuffer(outputKey, first * resultBytes, count * resultBytes, bytes => {
            const values = new Float32Array(bytes), status = new Uint32Array(bytes);
            const fields = new Float64Array(4 * count);
            for (let i = 0; i < count; ++i) {
                const code = status[6 * i + 4];
                if (code === 3) {
                    fields.fill(NaN, 4*i, 4*i+4);
                    continue;
                }
                if (code) throw new Error(code === 1 ? 'Singular Fresnel denominator.' : 'FP32 overflow.');
                fields.set(values.subarray(6 * i, 6 * i + 4), 4 * i);
            }
            return fields;
        });
    }

    // Validation errors from bind groups and command submission otherwise
    // appear only in the developer console, even when readback succeeds.
    async function probe(job) {
        device.pushErrorScope('validation');
        try {
            await dispatch(job, 0, job.count);
            return await readFields(0, job.count);
        } finally {
            const validation = await device.popErrorScope();
            if (validation) throw new Error(validation.message);
        }
    }

    // A failed grating check needs the solver flag and Newton iteration
    // counts, which are deliberately omitted from the displayed fields.
    function readRaw(job) {
        return readBuffer('raw', 0, job.count * job.layout.stride * 8,
                          bytes => new Float32Array(bytes).slice());
    }

    let context, mapModule, depth;
    const format = navigator.gpu.getPreferredCanvasFormat();
    async function draw(canvas, width, height, conjugate, view, outputKey='out') {
        if (lost) throw new Error('WebGPU device lost. Reload or select CPU.');
        if (!context) {
            context = canvas.getContext('webgpu');
            if (!context) throw new Error('WebGPU canvas unavailable. Select CPU.');
            context.configure({device, format, alphaMode: 'premultiplied'});
        }
        const camera = view.camera;
        const key = camera ? 'surface' : 'heatmap';
        if (!pipelines.has(key)) {
            mapModule ??= await shader('map');
            const module = mapModule;
            const pipeline = await device.createRenderPipelineAsync({
                layout: 'auto', vertex: {module, entryPoint: camera ? 'surface' : 'screen'},
                fragment: {module, entryPoint: camera ? 'shade' : 'heatmap', targets: [{format}]},
                primitive: {topology: camera ? 'triangle-strip' : 'triangle-list'},
                depthStencil: camera ? {format: 'depth24plus', depthWriteEnabled: true,
                    depthCompare: 'less'} : undefined
            });
            pipelines.set(key, pipeline);
        }
        const render = pipelines.get(key);
        const w = camera?.width ?? width, h = camera?.height ?? height;
        if (canvas.width !== w) canvas.width = w;
        if (canvas.height !== h) canvas.height = h;
        if (camera && (depth?.width !== w || depth?.height !== h)) {
            depth?.destroy();
            depth = device.createTexture({size: [w, h], format: 'depth24plus',
                usage: GPUTextureUsage.RENDER_ATTACHMENT});
        }
        // View.colors starts at the next 16-byte boundary after the six scalars.
        const cameraOffset = 32 + 256 * 16;
        const data = new ArrayBuffer(cameraOffset + 64);
        new Uint32Array(data).set([width, height, view.polarization, Number(view.phase)]);
        const floats = new Float32Array(data);
        floats.set([view.decades, conjugate ? -1 : 1], 4);
        const {colors} = await import('./palette.js');
        colors(view).forEach((value, i) => { floats[i + 8] = value / 255; });
        if (camera) {
            new Uint32Array(data, cameraOffset, 4).set(camera.crop);
            new Float32Array(data, cameraOffset + 16).set(camera.projection);
        }
        const settings = buffer('view', data.byteLength, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
        device.queue.writeBuffer(settings, 0, data);
        const group = device.createBindGroup({layout: render.getBindGroupLayout(0), entries: [
            {binding: 0, resource: {buffer: buffers.get(outputKey), size: width * height * resultBytes}},
            {binding: 1, resource: {buffer: settings}}
        ]});
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginRenderPass({
            colorAttachments: [{
                view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store'
            }],
            depthStencilAttachment: camera ? {
                view: depth.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard'
            } : undefined
        });
        pass.setPipeline(render);
        pass.setBindGroup(0, group);
        if (camera) pass.draw(2 * camera.crop[2], camera.crop[3] - 1);
        else pass.draw(3);
        pass.end();
        device.queue.submit([encoder.finish()]);
    }

    const {vendor, architecture} = info ?? {};
    const adapterName = [vendor, architecture].filter(Boolean).join(' ') || 'WebGPU';
    return {dispatch, draw, readFields, probe, readRaw, adapterName,
            done: () => device.queue.onSubmittedWorkDone()};
}
