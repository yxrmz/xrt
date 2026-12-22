import {bindings,shader} from './simulation.js';
import {camera,geometry,home,orbit} from './scene.js';

// Only the display transform sees these multipliers. Keep typed values exact
// even when their logarithms fall between adjacent slider ticks.
function scaleControls(redraw) {
    const reset=document.querySelector('#resetScale');
    const factors=[1,1,1];
    let defaults,sceneName;
    const axes=['X','Y','Z'].map((axis,i)=>{
        const row=document.createElement('div');
        row.className='axis';
        row.innerHTML=`<label for="scale${axis}Value">${axis}</label>
            <input id="scale${axis}" type="range" min="0" max="7" step="0.01"
                   aria-label="${axis} scale, logarithmic">
            <input id="scale${axis}Value" type="number" min="1" max="10000000" step="any"
                   aria-label="${axis} scale factor">`;
        reset.before(row);
        const [rail,field]=row.querySelectorAll('input');
        function set(value) {
            factors[i]=value/defaults[i];
            field.value=value;
            rail.value=Math.log10(value);
            rail.style.setProperty('--pct',100*rail.value/7+'%');
            rail.setAttribute('aria-valuetext',value+'×');
            redraw();
        }
        rail.oninput=()=>set(Number((10**rail.value).toPrecision(5)));
        field.onchange=()=>set(field.value==='' ? defaults[i]*factors[i] :
            Math.min(1e7,Math.max(1,field.valueAsNumber)));
        field.onkeydown=e=>{if(e.key==='Enter') field.blur();};
        return set;
    });
    reset.onclick=()=>axes.forEach((set,i)=>set(defaults[i]));
    function initialize(name,[x,y,z]) {
        if(name===sceneName) return;
        sceneName=name;
        defaults=[Math.round(x/y),1,Math.round(z/y)];
        reset.onclick();
    }
    return {factors,initialize};
}

export async function renderer(device,sim) {
    const module=await shader(device,'view.wgsl');
    const format=navigator.gpu.getPreferredCanvasFormat();
    const uniform=device.createBuffer({size:64,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
    const atlas=sim.texture.createView();
    const alpha={srcFactor:'src-alpha',dstFactor:'one-minus-src-alpha'};
    const meshLayout={arrayStride:40,attributes:['float32x3','float32x4','float32x2','float32']
        .map((format,shaderLocation)=>({shaderLocation,format,offset:[0,12,28,36][shaderLocation]}))};
    async function pipeline(vertex,fragment,resources,transparent=false) {
        const scene=vertex!=='monitor',ray=vertex==='rays';
        const blend=scene ? {color:ray ? {...alpha,dstFactor:'one'} : alpha,
            alpha:{srcFactor:'one',dstFactor:'one-minus-src-alpha'}} : undefined;
        const pipeline=await device.createRenderPipelineAsync({
            layout:'auto',vertex:{module,entryPoint:vertex,buffers:vertex==='mesh'?[meshLayout]:[]},
            fragment:{module,entryPoint:fragment,targets:[{format,blend}]},
            primitive:{topology:ray?'line-list':'triangle-list'},
            multisample:{count:scene?4:1},
            depthStencil:scene?{format:'depth24plus',depthWriteEnabled:!ray&&!transparent,
                depthCompare:'less-equal'}:undefined
        });
        const group=bindings(device,pipeline,resources);
        return pass=>{ pass.setPipeline(pipeline); pass.setBindGroup(0,group); };
    }
    const [mesh,rays,monitor,sections]=await Promise.all([
        pipeline('mesh','surface',[atlas,sim.stats,sim.maps,uniform]),
        pipeline('rays','glow',[null,null,null,uniform,sim.paths,sim.model]),
        pipeline('monitor','heatmap',[atlas,sim.stats,sim.maps]),
        pipeline('mesh','surface',[atlas,sim.stats,sim.maps,uniform],true)
    ]);
    const canvas=document.querySelector('#world');
    const plots=[...document.querySelectorAll('.plot canvas')];
    const labels=[...document.querySelectorAll('#labels .label')];
    const contexts=[canvas,...plots].map(el=>{
        const ctx=el.getContext('webgpu');
        ctx.configure({device,format,alphaMode:'opaque'});
        return ctx;
    });
    function resize(el) {
        const dpr=Math.min(devicePixelRatio,2);
        const w=Math.max(1,Math.round(el.clientWidth*dpr)),h=Math.max(1,Math.round(el.clientHeight*dpr));
        if (w!==el.width || h!==el.height) { el.width=w; el.height=h; return true; }
        return false;
    }
    let depth,color,scene,vertices,view,otherView,queued=false;
    const drawRays=document.querySelector('#rays');
    const caustic=document.querySelector('#caustic');
    const inspect=document.querySelector('#inspect');
    const controls=document.querySelector('#viewport');
    const sectionLabels=document.querySelector('#sectionLabels');
    let inspecting=false,sectionScale='',needsFit=true;
    const scales=scaleControls(redraw);
    function draw(includeMaps=false) {
        if (!scene) return;
        const cmd=device.createCommandEncoder();
        if (resize(canvas) || !color) {
            const attachment=format=>device.createTexture({size:[canvas.width,canvas.height],
                sampleCount:4,format,usage:GPUTextureUsage.RENDER_ATTACHMENT});
            depth?.destroy();
            color?.destroy();
            depth=attachment('depth24plus');
            color=attachment(format);
        }
        const cam=camera(scene,view,canvas.clientWidth,canvas.clientHeight,inspecting,scales.factors);
        device.queue.writeBuffer(uniform,0,new Float32Array([
            ...cam.right,...cam.up,...cam.depth,...scene.scale,inspecting ? -1 : caustic.checked ? .008 : .023
        ]));
        const pass=cmd.beginRenderPass({
            colorAttachments:[{view:color.createView(),resolveTarget:contexts[0].getCurrentTexture().createView(),
                clearValue:[.038,.064,.105,1],loadOp:'clear',storeOp:'discard'}],
            depthStencilAttachment:{view:depth.createView(),depthLoadOp:'clear',depthClearValue:1,depthStoreOp:'discard'}
        });
        mesh(pass);
        pass.setVertexBuffer(0,vertices);
        if(!inspecting) pass.draw(scene.solidCount);
        if(inspecting||caustic.checked) {
            sections(pass);
            const start=scene.solidCount+(inspecting?24:0);
            const farX=cam.depth[0]<0 ? 0 : 1;
            pass.draw(6,1,start+farX*6);
            pass.draw(12,1,start+12);
            pass.draw(6,1,start+(1-farX)*6);
        }
        if(drawRays.checked&&!inspecting) {
            rays(pass);
            pass.draw(6,1024);
        }
        pass.end();
        sectionLabels.hidden=!inspecting;
        document.querySelector('#labels').hidden=inspecting;
        document.querySelector('#scale').hidden=!inspecting;
        document.querySelector('#scale').textContent=sectionScale;
        if (inspecting) {
            const anchors=[[0,0,0],[0,6400,1350],[1350,4000,0],[0,4000,1350]];
            Array.from(sectionLabels.children).forEach((label,k)=>{
                const [x,y]=cam.project(anchors[k]);
                label.style.left=x+'px';
                label.style.top=(y+(k===2?14:-14))+'px';
            });
        }
        labels.forEach((label,i)=>{
            const [x,y]=cam.project(scene.labels[i]);
            label.style.left=x+'px';
            const lift=cam.verticalExtent(...[[370,520,370],[880,110,564],
                [990,900,380],[900,45,660]][i]);
            label.style.top=(y+([1,2].includes(i)?1:-1)*(lift+16))+'px';
        });
        if(includeMaps) plots.forEach((el,k)=>{
            if(!el.clientWidth) return;
            resize(el);
            const pass=cmd.beginRenderPass({colorAttachments:[{
                view:contexts[k+1].getCurrentTexture().createView(),loadOp:'clear',storeOp:'store'
            }]});
            monitor(pass);
            pass.draw(3,1,0,k);
            pass.end();
        });
        device.queue.submit([cmd.finish()]);
    }
    function redraw() {
        if(queued) return;
        queued=true;
        requestAnimationFrame(()=>{queued=false; draw();});
    }
    const observer=new ResizeObserver(()=>draw(true));
    [canvas,...plots].forEach(el=>observer.observe(el));
    function fit() {
        if (!scene) return;
        view=home(scene,scales.factors,inspecting);
        redraw();
    }
    let drag;
    canvas.onpointerdown=e=>{
        canvas.setPointerCapture(e.pointerId);
        drag={x:e.clientX,y:e.clientY,pan:e.shiftKey||e.button===1};
    };
    canvas.onlostpointercapture=()=>{drag=null;};
    canvas.onpointermove=e=>{
        if (!drag || !view) return;
        const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
        if (drag.pan) { view.dx+=dx; view.dy+=dy; }
        else orbit(view,dx,dy,canvas.clientHeight);
        drag.x=e.clientX;
        drag.y=e.clientY;
        redraw();
    };
    canvas.onwheel=e=>{
        if (!view) return;
        e.preventDefault();
        view.zoom=Math.max(.3,Math.min(16,view.zoom*Math.exp(-e.deltaY*.0015)));
        redraw();
    };
    canvas.ondblclick=fit;
    document.querySelector('#fit').onclick=fit;
    inspect.onclick=()=>{
        inspecting=!inspecting;
        [view,otherView]=[otherView,view];
        controls.classList.toggle('inspecting',inspecting);
        inspect.setAttribute('aria-pressed',String(inspecting));
        inspect.firstChild.textContent=inspecting?'Beamline ':'View caustic ';
        redraw();
    };
    drawRays.onchange=caustic.onchange=redraw;
    function update(p,maps) {
        scene=geometry(p,maps);
        scales.initialize(p.name,scene.scale);
        if(needsFit) {
            view=home(scene,scales.factors,inspecting);
            otherView=home(scene,scales.factors,!inspecting);
            needsFit=false;
        }
        sectionScale='X ±'+maps[17].toFixed(2)+' mm   ·   Z ±'+maps[21].toFixed(2)+' mm   ·   Screen '+p.distance+' m';
        if(!vertices || scene.data.byteLength>vertices.size) {
            vertices?.destroy();
            vertices=device.createBuffer({size:scene.data.byteLength,
                usage:GPUBufferUsage.VERTEX|GPUBufferUsage.COPY_DST});
        }
        device.queue.writeBuffer(vertices,0,scene.data);
        labels[1].hidden=!p.slitY;
        plots[1].closest('article').hidden=!p.slitY;
    }
    return {update,draw,resetView() { needsFit=true; }};
}
