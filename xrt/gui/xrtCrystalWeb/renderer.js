import {shader, bind} from './volumeGPU.js';

// The two panes use the very same buffer. Only the camera, mesh and transfer
// function change on redraw. No GPU -> host texture transfer is needed.
export async function renderer(device,solver,panes) {
    const module = await shader(device,'view.wgsl');
    const format = navigator.gpu.getPreferredCanvasFormat();
    const pipeline = await device.createRenderPipelineAsync({
        layout:'auto',
        vertex:{module,entryPoint:'vertex',buffers:[{arrayStride:36,attributes:[
            {shaderLocation:0,format:'float32x3',offset:0},
            {shaderLocation:1,format:'float32x2',offset:12},
            {shaderLocation:2,format:'float32x4',offset:20}
        ]}]},
        fragment:{module,entryPoint:'fragment',targets:[{format,blend:{
            color:{srcFactor:'src-alpha',dstFactor:'one-minus-src-alpha'},
            alpha:{srcFactor:'one',dstFactor:'one-minus-src-alpha'}
        }}]},multisample:{count:4}
    });
    const lut = device.createBuffer({size:4096,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
    const mode = device.createBuffer({size:4,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
    // Both 3D grids have 65536 points per face. One packed RGBA per point.
    const directions=device.createBuffer({size:4*65536,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
    const screen=device.createBuffer({size:4*256*256,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
    const group = bind(device,pipeline,[solver.params,solver.image,solver.peak,lut,mode,directions,screen]);
    let last, lastQuantity, lastMap, lastSpot;
    return panes.map(canvas=>{
        const context=canvas.getContext('webgpu');
        context.configure({device,format,alphaMode:'premultiplied'});
        let texture, vertices;
        return (data, palette, quantity='intensity', map, spot)=>{
            const scale = Math.min(window.devicePixelRatio||1,2);
            const width = Math.max(1,Math.round(canvas.clientWidth*scale));
            const height = Math.max(1,Math.round(canvas.clientHeight*scale));
            if (!texture || width!==canvas.width || height!==canvas.height) {
                canvas.width=width;
                canvas.height=height;
                texture?.destroy();
                texture=device.createTexture({size:[width,height],format,sampleCount:4,
                    usage:GPUTextureUsage.RENDER_ATTACHMENT});
            }
            if (!vertices || vertices.size < data.byteLength) {
                vertices?.destroy();
                vertices=device.createBuffer({size:2**Math.ceil(Math.log2(data.byteLength)),
                    usage:GPUBufferUsage.VERTEX|GPUBufferUsage.COPY_DST});
            }
            if(map && map!==lastMap) {
                device.queue.writeBuffer(directions,0,map);
                lastMap=map;
            }
            if(spot && spot!==lastSpot) {
                device.queue.writeBuffer(screen,0,spot);
                lastSpot=spot;
            }
            if (lastQuantity!==quantity) {
                const code=quantity==='phase'?2:quantity==='amplitude'?1:0;
                device.queue.writeBuffer(mode,0,new Uint32Array([code]));
                lastQuantity=quantity;
            }
            if (last!==palette) {
                device.queue.writeBuffer(lut,0,Float32Array.from(palette,x=>x/255));
                last=palette;
            }
            device.queue.writeBuffer(vertices,0,data);
            const cmd=device.createCommandEncoder();
            const pass=cmd.beginRenderPass({colorAttachments:[{
                view:texture.createView(),resolveTarget:context.getCurrentTexture().createView(),
                loadOp:'clear',storeOp:'discard',clearValue:[0,0,0,0]
            }]});
            pass.setPipeline(pipeline);
            pass.setBindGroup(0,group);
            pass.setVertexBuffer(0,vertices);
            pass.draw(data.length/9);
            pass.end();
            device.queue.submit([cmd.finish()]);
        };
    });
}

// Emit the projected lattice and TT surface as
// triangles, splitting at the selected slice so rear planes can't obscure it.
export class Mesh {
    constructor(width,height,log) {
        this.w=width;
        this.h=height;
        this.log=log;
        this.data=new Float32Array(32768);
        this.count=0;
    }
    get array() {return this.data.subarray(0,this.count);}
    // Projected positions are [x,y,w]. Only the TT surface appends UVs.
    // Screen-space lines and markers omit w and use the default of one.
    vertex([x,y,w=1,u=-1,v=-1],color) {
        if (this.count+9>this.data.length) {
            const larger=new Float32Array(2*this.count);
            larger.set(this.data);
            this.data=larger;
        }
        const a=this.data;
        a[this.count++]=2*x/this.w-1;
        a[this.count++]=1-2*y/this.h;
        a[this.count++]=w;
        a[this.count++]=u;
        a[this.count++]=v;
        a.set(color,this.count);
        this.count+=4;
    }
    tri(a,b,c,color) {
        this.vertex(a,color); this.vertex(b,color); this.vertex(c,color);
    }
    quad(a,b,c,d,color) {
        this.tri(a,b,c,color); this.tri(a,c,d,color);
    }
    line([x,y],[X,Y],color,width=1) {
        const r=width/(2*Math.hypot(X-x,Y-y)||1),dx=r*(Y-y),dy=r*(x-X);
        this.quad([x+dx,y+dy],[x-dx,y-dy],[X-dx,Y-dy],[X+dx,Y+dy],color);
    }
    dot([x,y],r,color) {
        let a=[x+r,y];
        for (let j=1;j<=10;j++) {
            const b=[x+r*Math.cos(.2*Math.PI*j),y+r*Math.sin(.2*Math.PI*j)];
            this.tri([x,y],a,b,color);
            a=b;
        }
    }
    arrow(a,b,color,size=8) {
        const x=b[0]-a[0],y=b[1]-a[1],f=size/Math.max(1,Math.hypot(x,y));
        const X=b[0]-x*f,Y=b[1]-y*f;
        this.line(a,[X,Y],color,size*.23);
        this.tri(b,[X-y*f*.46,Y+x*f*.46],[X+y*f*.46,Y-x*f*.46],color);
    }
}

export function section(log,face=false,direction=false) {
    const m=new Mesh(1,1,log);
    m.quad([0,0,1,0,0],[1,0,1,1,0],[1,1,1,1,1],[0,1,1,0,1],[1,+log,direction?2:+face,1]);
    return m.array;
}
