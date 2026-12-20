import {readAsset} from './materials.js';
import {colors} from './palette.js';

const resultBytes = 24; // Result in fresnel.wgsl, two vec2f, status and padding

export async function openGPU() {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) throw new Error('No WebGPU adapter available.');
    const device = await adapter.requestDevice();
    const pipelines = new Map(), buffers = new Map();
    let lost = false;
    device.lost.then(() => { lost = true; });

    async function shader(name) {
        const source = await Promise.all(['fresnel', name].map(async shader =>
            (await readAsset(shader + '.wgsl')).text()));
        return device.createShaderModule({label: name, code: source.join('\n')});
    }

    async function pipeline(name) {
        if (!pipelines.has(name)) {
            const module = await shader(name);
            const constants = name === 'multilayer' ? {fixed_width: 1} : {};
            pipelines.set(name, await device.createComputePipelineAsync({
                layout: 'auto', compute: {module, entryPoint: 'main', constants}
            }));
        }
        return pipelines.get(name);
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
    async function dispatch({rays, shared, count}, first, total) {
        if (lost) throw new Error('WebGPU device lost. Reload or select CPU.');
        const compute = await pipeline(shared ? 'multilayer' : 'planar');
        const entries = [];
        for (const field of shared ? [rays, shared] : [rays]) {
            const data = field instanceof Float32Array ? field : new Float32Array(field);
            const binding = entries.length;
            const input = buffer(binding, data.byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
            if (field !== shared || first === 0) {
                for (let i = 0; i < data.length; ++i) {
                    if (!Number.isFinite(data[i])) throw new Error('FP32 input out of range.');
                }
                device.queue.writeBuffer(input, 0, data);
            }
            entries.push({binding, resource: {buffer: input, size: data.byteLength}});
        }
        const size = count * resultBytes;
        const output = buffer('out', total * resultBytes, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
        entries.push({binding: entries.length, resource: {buffer: output, offset: first * resultBytes, size}});
        const group = device.createBindGroup({layout: compute.getBindGroupLayout(0), entries});
        const commands = device.createCommandEncoder();
        const pass = commands.beginComputePass();
        pass.setPipeline(compute);
        pass.setBindGroup(0, group);
        pass.dispatchWorkgroups(Math.ceil(count / 64));
        pass.end();
        device.queue.submit([commands.finish()]);
    }

    async function readFields(first, count) {
        const size = count * resultBytes;
        const read = buffer('read', size, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
        const commands = device.createCommandEncoder();
        commands.copyBufferToBuffer(buffers.get('out'), first * resultBytes, read, 0, size);
        device.queue.submit([commands.finish()]);
        await read.mapAsync(GPUMapMode.READ, 0, size);
        try {
            const bytes = read.getMappedRange(0, size);
            const values = new Float32Array(bytes), status = new Uint32Array(bytes);
            const fields = new Float64Array(4 * count);
            for (let i = 0; i < count; ++i) {
                const code = status[6 * i + 4];
                if (code) throw new Error(code === 1 ? 'Singular Fresnel denominator.' : 'FP32 overflow.');
                fields.set(values.subarray(6 * i, 6 * i + 4), 4 * i);
            }
            return fields;
        } finally {
            read.unmap();
        }
    }

    let context, mapModule, depth;
    const format = navigator.gpu.getPreferredCanvasFormat();
    async function draw(canvas, width, height, conjugate, view) {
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
        colors(view).forEach((value, i) => { floats[i + 8] = value / 255; });
        if (camera) {
            new Uint32Array(data, cameraOffset, 4).set(camera.crop);
            new Float32Array(data, cameraOffset + 16).set(camera.projection);
        }
        const settings = buffer('view', data.byteLength, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
        device.queue.writeBuffer(settings, 0, data);
        const group = device.createBindGroup({layout: render.getBindGroupLayout(0), entries: [
            {binding: 0, resource: {buffer: buffers.get('out'), size: width * height * resultBytes}},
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

    return {dispatch, draw, readFields, done: () => device.queue.onSubmittedWorkDone()};
}
