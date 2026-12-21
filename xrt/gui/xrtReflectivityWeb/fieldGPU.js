// Dedicated to the field worker. All dispatches share one device, pipeline
// cache, storage buffers and staging area. No spectrum buffers are touched.
import {readAsset} from './materials.js';

let backend;
export async function fieldGPU() {
    if (!backend) backend = open().catch(error => { backend = null; throw error; });
    return backend;
}

async function open() {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) throw new Error('WebGPU unavailable for fields.');
    const device = await adapter.requestDevice();
    const {limits} = device, usage = GPUBufferUsage;
    const pipelines = new Map(), buffers = new Map(), checked = new Set();
    device.lost.then(() => { backend = null; });
    const [core,slab,synthesis] = await Promise.all(['grating_slab','field_slab','field_synthesis']
        .map(async name => (await readAsset(name+'.wgsl')).text()));
    const matrices = device.createShaderModule({label:'Field slabs',code:core+'\n'+slab});
    const pixels = device.createShaderModule({label:'Field synthesis',code:synthesis});

    function pipeline(key,module,constants={},entryPoint='main') {
        if (!pipelines.has(key)) pipelines.set(key,device.createComputePipelineAsync({
            layout:'auto',compute:{module,entryPoint,constants}
        }));
        return pipelines.get(key);
    }
    function buffer(key,size,flags) {
        let buf = buffers.get(key);
        if (!buf || buf.size<size) {
            buf?.destroy();
            buf = device.createBuffer({size,usage:flags});
            buffers.set(key,buf);
        }
        return buf;
    }
    async function dispatch(pipe,resources,target,output,count,rows=1) {
        const bytes = output*4;
        device.pushErrorScope('validation');
        let read;
        try {
            const entries = resources.map((data,binding) => {
                const size = data.byteLength ?? data;
                if (size>limits.maxStorageBufferBindingSize) throw new Error('Field exceeds WebGPU binding limit.');
                const buf = buffer(binding,size,usage.STORAGE | usage.COPY_SRC | usage.COPY_DST);
                if (data.byteLength) device.queue.writeBuffer(buf,0,data);
                return {binding,resource:{buffer:buf,size}};
            });
            read = buffer('read',bytes,usage.COPY_DST | usage.MAP_READ);
            const encoder = device.createCommandEncoder();
            const pass = encoder.beginComputePass();
            pass.setPipeline(pipe);
            pass.setBindGroup(0,device.createBindGroup({layout:pipe.getBindGroupLayout(0),entries}));
            pass.dispatchWorkgroups(count,rows);
            pass.end();
            encoder.copyBufferToBuffer(entries[target].resource.buffer,0,read,0,bytes);
            device.queue.submit([encoder.finish()]);
            await read.mapAsync(GPUMapMode.READ,0,bytes);
            return new Float32Array(read.getMappedRange(0,bytes)).slice();
        } finally {
            read?.unmap();
            const error = await device.popErrorScope();
            if (error) throw new Error(error.message);
        }
    }

    async function scatter(steps,section,n,k,y,reference) {
        const nn = n*n, size = 6*nn+3*n;
        const spill = 8*size+32>limits.maxComputeWorkgroupStorageSize;
        const pipe = await pipeline(n,matrices,{n,workspace:spill ? 1 : size,spill});
        const stride = 4*(nn+n), output = 4*nn+2;
        const count = steps.length;
        const data = new Float32Array(count*stride);
        for (let j=0; j<count; ++j) {
            const {cuts,key,d} = steps[j], {A,B} = section(key,cuts);
            const start = j*stride;
            data[start] = k*d;
            data[start+1] = y;
            const [left,right] = cuts[1] ?? cuts[0];
            for (let m=1-n; m<n; ++m) {
                const angle = Math.PI*m*(left+right), index = start+2*(n+m);
                data[index] = Math.cos(angle);
                data[index+1] = Math.sin(angle);
            }
            data.set(A,start+4*n);
            data.set(B,start+4*n+2*nn);
        }
        const result = await dispatch(pipe,[data,count*output*4,spill ? 8*size*count : 8],1,count*output,count);
        const slabs = steps.map((_,i) => {
            const start = i*output, end = start+4*nn;
            if (![1,2].includes(result[end]) || result[end+1]!==0)
                throw new Error(`WebGPU scattering failed at slice ${i+1}.`);
            // The sequential joins must not inherit Float32Array arithmetic.
            const T = new Float64Array(result.subarray(start+2*nn,end));
            if (result[end]===2) for (let j=0; j<n; ++j) T[2*j*(n+1)] += 1;
            return {R:new Float64Array(result.subarray(start,start+2*nn)),T};
        });
        // Some mobile drivers can return finite but incorrect matrix
        // solves. Check one interior slice on first use of each pipeline.
        if (!checked.has(n)) {
            const i = Math.floor(count/2), expected = reference(i);
            for (const key of ['R','T']) {
                if (!slabs[i][key].every((v,j) => Math.abs(v-expected[key][j])<=1e-4))
                    throw new Error('WebGPU field slice failed the FP64 comparison.');
            }
            checked.add(n);
        }
        return slabs;
    }

    let sourceBasis, basis;
    function pixelBasis(fourier) {
        if (sourceBasis!==fourier) {
            sourceBasis = fourier;
            basis = new Float32Array(fourier);
        }
        return basis;
    }
    function reconstruction(probe,n,gridX) {
        const {kind,samples,tm,k} = probe;
        const flux = kind==='Normal flux', electric = tm && !flux && kind!=='Phase';
        const components = flux || electric ? 2 : 1;
        const stride = 4+2*n*components;
        const coeff = new Float32Array(4+samples*stride);
        coeff.set([n,['Intensity','Amplitude','Phase','Absorption','Normal flux'].indexOf(kind),components]);
        function row(i,cuts,f,g,ez) {
            const start = 4+i*stride;
            if (kind==='Absorption') {
                // The inner interval can be a gap or a second material.
                const [left,right,epsilon] = cuts[1] ?? cuts[0];
                // Classify pixel centres before rounding the edges to FP32.
                coeff.set([...gridX.interval(left,right),
                           k*cuts[0][2][1],k*epsilon[1]],start);
            }
            coeff.set(electric ? g : f,start+4);
            if (components===2) coeff.set(electric ? ez : g,start+4+2*n);
        }
        async function finish() {
            const count = 256*samples;
            return dispatch(await pipeline('pixels',pixels),[coeff,pixelBasis(gridX.basis),count*4],2,count,4,samples);
        }
        return {row,finish};
    }
    let treeShader;
    async function resident(job) {
        const {n,count,base,params,rows,source,fourier,components,tm} = job;
        const nn = n*n, samples = rows.length/4, total = samples*256;
        const size = 6*nn+3*n, spill = 8*size+32>limits.maxComputeWorkgroupStorageSize;
        // Entries 0..7 follow field_tree.wgsl. Only the final scalar image
        // and two status words are mapped to the host.
        const sizes = [params.byteLength,64*count*nn,spill ? 8*count*size : 8,
            tm ? 8*count*nn : 8,32*count*n,8,rows.byteLength,8*(2+samples*(2+components*n)),
            fourier.length*4,4*total];
        if (sizes.some(bytes => bytes>limits.maxStorageBufferBindingSize) ||
            sizes.reduce((a,b)=>a+b,0)>256*1024**2)
            throw new Error('The field exceeds the WebGPU working memory budget.');
        treeShader ??= readAsset('field_tree.wgsl').then(r=>r.text()).then(shader =>
            device.createShaderModule({label:'Grating field tree',code:core+'\n'+shader}));
        const shader = await treeShader;
        const constants = {n,workspace:spill ? 1 : size,spill};
        const [slices,repeat,join,descend,check,sample,pixel] = await Promise.all([
            pipeline('slices'+n,shader,constants,'slices'),
            job.repeats && pipeline('repeat'+n,shader,{n},'repeat_slices'),
            pipeline('join'+n,shader,constants,'join'),
            pipeline('down'+n,shader,{n},'descend'),
            pipeline('check'+n,shader,{n},'check_faces'),
            pipeline('sample'+n,shader,{n},'sample_rows'),
            pipeline('pixels',pixels)
        ]);
        const bytes = 4*total+8;
        device.pushErrorScope('validation');
        let read;
        try {
            const views = sizes.map((size,i) => ({size,buffer:buffer('tree'+i,size,
                usage.STORAGE | usage.COPY_DST | usage.COPY_SRC)}));
            function upload(i,data,offset=0) {
                device.queue.writeBuffer(views[i].buffer,offset,data);
            }
            upload(0,params);
            upload(4,source,16*n);
            upload(5,new Uint32Array(2));
            upload(6,rows);
            upload(8,pixelBasis(fourier));
            read = buffer('read',bytes,usage.COPY_DST | usage.MAP_READ);
            const encoder = device.createCommandEncoder(), pass = encoder.beginComputePass();
            function select(pipe,indices,remap=false) {
                const entries = indices.map((i,j) => ({binding:remap ? j : i,resource:views[i]}));
                pass.setPipeline(pipe);
                pass.setBindGroup(0,device.createBindGroup({layout:pipe.getBindGroupLayout(0),entries}));
            }
            select(slices,[0,1,2,3,5]);
            pass.dispatchWorkgroups(count);
            if (repeat) {
                select(repeat,[0,1,5]);
                pass.dispatchWorkgroups(count);
            }
            select(join,[1,2,5]);
            for (let level=base/2; level>=1; level/=2) pass.dispatchWorkgroups(level);
            select(descend,[1,4]);
            for (let level=1; level<base; level*=2) pass.dispatchWorkgroups(level);
            select(check,[0,1,4,5]);
            pass.dispatchWorkgroups(count);
            select(sample,[0,3,4,6,7]);
            pass.dispatchWorkgroups(samples);
            select(pixel,[7,8,9],true);
            pass.dispatchWorkgroups(4,samples);
            pass.end();
            encoder.copyBufferToBuffer(views[5].buffer,0,read,0,8);
            encoder.copyBufferToBuffer(views[9].buffer,0,read,8,4*total);
            device.queue.submit([encoder.finish()]);
            await read.mapAsync(GPUMapMode.READ,0,bytes);
            const data = read.getMappedRange(0,bytes);
            const [failed,completed] = new Uint32Array(data,0,2);
            if (failed & 2) throw new Error('WebGPU waves disagree at a slice boundary.');
            if (failed || completed!==3*count-1)
                throw new Error('Incomplete or singular WebGPU field solve.');
            return new Float32Array(data,8,total).slice();
        } finally {
            read?.unmap();
            const error = await device.popErrorScope();
            if (error) throw new Error(error.message);
        }
    }
    return {scatter,reconstruction,resident};
}
