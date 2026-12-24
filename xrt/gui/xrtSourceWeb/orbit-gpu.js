import C from './constants.js';
import {orbitGrid,regions,rays,accumulate} from './orbit.js';
const tau = 2*Math.PI;

// In far field the largest high component has at most 11 significant
// binary digits. In near field every operand needs its own residual.
function split(dst,offset,values,near) {
    const step = 2**(Math.floor(Math.log2(Math.max(...values.map(Math.abs))))-10) || 1;
    values.forEach((v,j)=>{
        const hi = near ? Math.fround(v) : Math.round(v/step)*step;
        dst[offset+j] = hi;
        dst[offset+j+4] = v-hi;
    });
}

function pair(v) {
    return [Math.fround(v),v-Math.fround(v)];
}

export function packOrbit(plan) {
    const grid = orbitGrid(plan), near = !!plan.orbit.R0;
    const nodes = new Float32Array(grid.length/8*12);
    for (let i=0,j=0;i<grid.length;i+=8,j+=12) {
        const t = grid[i], x = grid[i+1], y = grid[i+2], ip2 = grid[i+3];
        split(nodes,j,near?[x,y,-t,.5*(t+ip2)]:[t,x,y,ip2],near);
        nodes.set(grid.subarray(i+4,i+8),j+8);
    }
    const parts = regions(plan);
    const offsets = new Float32Array(parts.length*8);
    parts.forEach(([start,count,t,delay,side],i)=>{
        offsets.set([start,count,side,0,...pair(-t),...pair(delay)],8*i);
    });
    return {nodes,offsets};
}

export function packRays(plan,rows) {
    const {R0,ends} = plan.orbit;
    const packed = new Float32Array(rows.length/10*16);
    for (let i=0,j=0;i<rows.length;i+=10,j+=16) {
        const f = rows[i]/tau, h = rows[i+1], v = rows[i+2], u = rows[i+3];
        if (R0) {
            split(packed,j,[h,v,u,2*f],true);
            packed.set(pair(rows[i+4]),j+8);
        } else {
            split(packed,j,[f*(1+h*h+v*v),-2*f*h,-2*f*v,f],false);
            packed.set([h,v,ends?0:u],j+8);
        }
        packed.set(rows.subarray(i+5,i+8),j+12);
    }
    return packed;
}

export function orbitSolver(device,layout,pipelineLayout,shader) {
    const {STORAGE,COPY_DST,COPY_SRC,MAP_READ} = GPUBufferUsage;
    const buffer = (size,usage)=>device.createBuffer({size,usage});
    function upload(array) {
        const resource = buffer(array.byteLength,STORAGE|COPY_DST);
        device.queue.writeBuffer(resource,0,array);
        return resource;
    }
    let cached, grid, shifts, module;
    const pipelines = {};
    // WebGlow needs both complex field components before the cross term
    // is discarded. Its reducer also averages incoherently over spread.
    return async (plan,step,reduce=accumulate)=>{
        const near = !!plan.orbit.R0;
        const entryPoint = near?'nearField':'farField';
        module ??= device.createShaderModule({code:await shader()});
        pipelines[entryPoint] ??= await device.createComputePipelineAsync({
            layout:pipelineLayout, compute:{module,entryPoint}});
        if (plan!==cached) {
            grid?.destroy();
            shifts?.destroy();
            const {nodes,offsets} = packOrbit(plan);
            grid = upload(nodes);
            shifts = upload(offsets);
            cached = plan;
        }
        const {n,ends,nodes,intervals} = plan.orbit;
        const visits = nodes*intervals*((near?n:1)+2*ends);
        // Bound the work in each dispatch even for a single large angular plane.
        const batch = Math.max(1,Math.min(131072,Math.floor((near?2e6:2e7)/visits)));
        const length = step.size*(plan.spread?C.spread.length:1);
        const result = new Float32Array(4*step.size);
        for (let first=0;first<length;first+=batch) {
            const count = Math.min(length-first,batch);
            const rows = rays(plan,step,first,count);
            const samples = upload(packRays(plan,rows));
            const out = buffer(count*16,STORAGE|COPY_SRC);
            const read = buffer(count*16,MAP_READ|COPY_DST);
            device.pushErrorScope('validation');
            try {
                const encoder = device.createCommandEncoder();
                const pass = encoder.beginComputePass();
                const entries = [samples,grid,shifts,out].map((buffer,binding)=>({binding,resource:{buffer}}));
                pass.setPipeline(pipelines[entryPoint]);
                const groupLayout = layout ?? pipelines[entryPoint].getBindGroupLayout(0);
                pass.setBindGroup(0,device.createBindGroup({layout:groupLayout,entries}));
                pass.dispatchWorkgroups(Math.ceil(count/64));
                pass.end();
                encoder.copyBufferToBuffer(out,0,read,0,count*16);
                device.queue.submit([encoder.finish()]);
                const error = await device.popErrorScope();
                if (error) throw Error(error.message);
                await read.mapAsync(GPUMapMode.READ);
                reduce(result,first,rows,new Float32Array(read.getMappedRange()),plan.spread);
                read.unmap();
            } finally {
                samples.destroy();
                out.destroy();
                read.destroy();
            }
        }
        return result;
    };
}
