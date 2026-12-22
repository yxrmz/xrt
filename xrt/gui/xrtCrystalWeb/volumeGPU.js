import {N, STEPS} from './model.js';
import {readAsset} from './materials.js';

export async function shader(device, file) {
    const module = device.createShaderModule({label:file, code:await (await readAsset(file)).text()});
    const report = await module.getCompilationInfo();
    const errors = report.messages.filter(m=>m.type==='error');
    if (errors.length) throw Error(errors.map(m=>file+':'+m.lineNum+' '+m.message).join(' '));
    return module;
}

export function bind(device, pipeline, buffers) {
    return device.createBindGroup({layout:pipeline.getBindGroupLayout(0),
        entries:buffers.flatMap((buffer,binding)=>buffer ? [{binding,resource:{buffer}}] : [])});
}

export async function fieldSolver(device) {
    const module = await shader(device,'field.wgsl');
    const [propagate, transform] = await Promise.all(['propagate','transform'].map(entryPoint=>
        device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint}})));
    const {STORAGE, UNIFORM, COPY_SRC, COPY_DST} = GPUBufferUsage;
    const buffer = (size,usage)=>device.createBuffer({size,usage});
    const params = buffer(96,UNIFORM|COPY_DST);
    const count = N*(STEPS+1);
    const modes = buffer(8*count,STORAGE);
    const factors = buffer(8*N*STEPS,STORAGE);
    const image = buffer(4*count,STORAGE|COPY_SRC);
    const peak = buffer(4,STORAGE|COPY_SRC|COPY_DST);
    const readback = buffer(4*(N+1),GPUBufferUsage.MAP_READ|COPY_DST);
    const roots = buffer(4*N,STORAGE|COPY_DST);
    const table = new Float32Array(N);
    for (let i=0; i<N; i+=2) {
        table[i] = Math.cos(Math.PI*i/N);
        table[i+1] = Math.sin(Math.PI*i/N);
    }
    device.queue.writeBuffer(roots,0,table);
    const forward = bind(device,propagate,[params,modes,factors]);
    const fft = bind(device,transform,[params,modes,null,image,peak,roots]);
    async function solve(model) {
        device.queue.writeBuffer(params,0,model.params);
        const cmd = device.createCommandEncoder();
        cmd.clearBuffer(peak);
        const pass = cmd.beginComputePass();
        pass.setPipeline(propagate);
        pass.setBindGroup(0,forward);
        pass.dispatchWorkgroups(N/64);
        pass.setPipeline(transform);
        pass.setBindGroup(0,fft);
        pass.dispatchWorkgroups(STEPS+1);
        pass.end();
        cmd.copyBufferToBuffer(peak,0,readback,0,4);
        // Only the selected exit row and the scalar legend leave the GPU.
        const row = model.laue || model.forward ? STEPS : 0;
        cmd.copyBufferToBuffer(image,4*row*N,readback,4,4*N);
        device.queue.submit([cmd.finish()]);
        await readback.mapAsync(GPUMapMode.READ);
        const values = new Float32Array(readback.getMappedRange());
        const value = values[0], exit = values.slice(1);
        readback.unmap();
        if (!Number.isFinite(value) || !exit.every(Number.isFinite))
            throw Error('Unresolved field. Reduce the thickness or curvature.');
        return {peak:value,exit};
    }
    return {image,peak,params,solve};
}
