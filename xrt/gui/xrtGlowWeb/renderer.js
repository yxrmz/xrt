import {bindings,shader} from './simulation.js';
import {assembly,camera,geometry,home,orbit} from './scene.js';
import {stride} from './optics.js';
import {navigation} from './navigation.js';

// Only the display transform sees these multipliers. Keep typed values exact
// even when their logarithms fall between adjacent slider ticks.
function scaleControls(redraw) {
    const actions=document.querySelector('#scaleActions');
    const lock=document.querySelector('#lockScale');
    const reset=document.querySelector('#resetScale');
    const factors=[1,1,1];
    let values=[1,1,1],defaults=values,sceneName,ratios=null;
    const clamp=n=>Math.min(1e7,Math.max(1,n));
    function apply(next) {
        values=next;
        axes.forEach((set,i)=>set(values[i]));
        redraw();
    }
    function edit(i,value) {
        if(!Number.isFinite(value)) return apply(values);
        const next=values.slice();
        if(ratios) {
            // Clamp the common multiplier, so reaching an axis limit never
            // distorts the model. Always use the ratios captured at lock time.
            const requested=value/ratios[i];
            const scale=Math.max(1/Math.min(...ratios),Math.min(requested,1e7/Math.max(...ratios)));
            ratios.forEach((v,j)=>{next[j]=clamp(+(v*scale).toPrecision(12));});
            if(requested===scale) next[i]=clamp(value);
        } else next[i]=clamp(value);
        apply(next);
    }
    function setProportions(next) {
        if(ratios) ratios=next;
        apply(next);
    }
    const axes=['X','Y','Z'].map((axis,i)=>{
        const row=document.createElement('div');
        row.className='axis';
        row.innerHTML=`<label for="scale${axis}Value">${axis}</label>
            <input id="scale${axis}" type="range" min="0" max="7" step="0.01"
                   aria-label="${axis} scale, logarithmic">
            <input id="scale${axis}Value" type="number" min="1" max="10000000" step="any"
                   aria-label="${axis} scale factor">`;
        actions.before(row);
        const [rail,field]=row.querySelectorAll('input');
        function set(value) {
            factors[i]=value/defaults[i];
            field.value=value;
            rail.value=Math.log10(value);
            rail.style.setProperty('--pct',100*rail.value/7+'%');
            rail.setAttribute('aria-valuetext',value+'×');
        }
        rail.oninput=()=>edit(i,Number((10**rail.value).toPrecision(5)));
        field.onchange=()=>edit(i,field.valueAsNumber);
        field.onkeydown=e=>{if(e.key==='Enter') field.blur();};
        return set;
    });
    lock.onclick=()=>{
        ratios=ratios?null:values;
        lock.setAttribute('aria-pressed',String(!!ratios));
    };
    document.querySelector('#equalScale').onclick=()=>setProportions(Array(3).fill(Math.max(...values)));
    reset.onclick=()=>setProportions(defaults);
    function initialize(name,[x,y,z]) {
        if(name===sceneName) return;
        sceneName=name;
        defaults=[Math.round(x/y),1,Math.round(z/y)];
        reset.onclick();
    }
    return {factors,initialize};
}

export async function renderer(device,sim,presets) {
    const module=await shader(device,'view.wgsl');
    const format=navigator.gpu.getPreferredCanvasFormat();
    const uniform=device.createBuffer({size:192,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
    const materials={},values=[];
    for(const [key,[ambient,diffuse,specular,shininess]] of Object.entries(presets)) {
        materials[key]=1+values.length/12;
        values.push(...ambient,0,...diffuse,0,...specular,shininess);
    }
    const table=device.createBuffer({size:values.length*4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
    device.queue.writeBuffer(table,0,new Float32Array(values));
    const atlas=sim.texture.createView();
    const alpha={srcFactor:'src-alpha',dstFactor:'one-minus-src-alpha'};
    const meshLayout={arrayStride:4*stride,attributes:['float32x3','float32x4','float32x2','float32','float32x4']
        .map((format,shaderLocation)=>({shaderLocation,format,offset:[0,12,28,36,40][shaderLocation]}))};
    async function pipeline(vertex,fragment,resources,{transparent=false,additive=false}={}) {
        const scene=vertex!=='monitor',ray=vertex==='rays';
        const blend=scene ? {color:additive ? {...alpha,dstFactor:'one'} : alpha,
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
    const shadowMap=device.createTexture({size:[2048,2048],format:'depth24plus',
        usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING}).createView();
    const shadowSampler=device.createSampler({compare:'less-equal',minFilter:'linear',magFilter:'linear'});
    const shadow=await device.createRenderPipelineAsync({
        layout:'auto',vertex:{module,entryPoint:'shadow',buffers:[meshLayout]},
        depthStencil:{format:'depth24plus',depthWriteEnabled:true,depthCompare:'less',
            depthBias:4,depthBiasSlopeScale:2}
    });
    const solids=[atlas,sim.stats,sim.maps,uniform,null,null,sim.style,null,table,shadowMap,shadowSampler];
    const paths=[null,null,null,uniform,sim.paths,sim.model,sim.style,sim.rayColors];
    // Additive rays saturate on a white background. Both pipelines share
    // the same paths and color buffer so a theme change is just a redraw.
    const [mesh,rays,lightRays,monitor,sections]=await Promise.all([
        pipeline('mesh','surface',solids),
        pipeline('rays','glow',paths,{additive:true}),
        pipeline('rays','glow',paths),
        pipeline('monitor','heatmap',[atlas,sim.stats,sim.maps,uniform,null,null,sim.style]),
        pipeline('mesh','surface',solids,{transparent:true})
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
    let depth,color,scene,vertices,view,otherView,cam,queued=false;
    const drawRays=document.querySelector('#rays');
    const caustic=document.querySelector('#caustic');
    const projection=document.querySelector('#projection');
    const inspect=document.querySelector('#inspect');
    const controls=document.querySelector('#viewport');
    const sectionLabels=document.querySelector('#sectionLabels');
    let inspecting=false,sectionScale='',needsFit=true;
    const scales=scaleControls(redraw);
    const nav=navigation(canvas,()=>({scene,view,cam,inspecting}),redraw);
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
        cam=camera(scene,view,canvas.clientWidth,canvas.clientHeight,inspecting,scales.factors,
            projection.value==='perspective');
        const {theme,histograms}=document.documentElement.dataset;
        const light=theme==='light';
        const opacity=caustic.checked ? (light ? .013 : .008) : (light ? .036 : .023);
        device.queue.writeBuffer(uniform,0,new Float32Array([
            ...cam.right,...cam.up,...cam.depth,...scene.scale,inspecting ? -1 : opacity,
            ...cam.gain,Number(!!scene.size),...cam.clipW,...cam.eye,Number(light),Number(histograms==='white'),
            0,0,...cam.axes.flatMap(axis=>[...axis,0]),...cam.gridOrigin,0
        ]));
        const pass=cmd.beginRenderPass({
            colorAttachments:[{view:color.createView(),resolveTarget:contexts[0].getCurrentTexture().createView(),
                clearValue:light?[1,1,1,1]:[.038,.064,.105,1],loadOp:'clear',storeOp:'discard'}],
            depthStencilAttachment:{view:depth.createView(),depthLoadOp:'clear',depthClearValue:1,depthStoreOp:'discard'}
        });
        mesh(pass);
        pass.setVertexBuffer(0,vertices);
        if(!inspecting) pass.draw(scene.solidCount);
        if(!scene.size && (inspecting||caustic.checked)) {
            sections(pass);
            const start=scene.solidCount+(inspecting?24:0);
            const farX=cam.depth[0]<0 ? 0 : 1;
            pass.draw(6,1,start+farX*6);
            pass.draw(12,1,start+12);
            pass.draw(6,1,start+(1-farX)*6);
        }
        if(!scene.size && drawRays.checked&&!inspecting) {
            (light?lightRays:rays)(pass);
            pass.draw(6,1024);
        }
        pass.end();
        if(scene.size) {
            device.queue.submit([cmd.finish()]);
            return;
        }
        sectionLabels.hidden=!inspecting;
        document.querySelector('#labels').hidden=inspecting;
        document.querySelector('#scale').hidden=!inspecting;
        document.querySelector('#scale').textContent=sectionScale;
        if (inspecting) {
            const anchors=[[0,0,0],[0,6400,1350],[1350,4000,0],[0,4000,1350]];
            Array.from(sectionLabels.children).forEach((label,k)=>{
                const pos=cam.project(anchors[k]);
                label.hidden=!pos;
                if(!pos) return;
                const [x,y]=pos;
                label.style.left=x+'px';
                label.style.top=(y+(k===2?14:-14))+'px';
            });
        }
        labels.forEach((label,i)=>{
            const pos=cam.project(scene.labels[i]);
            label.style.visibility=pos?'':'hidden';
            if(!pos) return;
            const [x,y]=pos;
            label.style.left=x+'px';
            const lift=cam.verticalExtent(scene.labels[i],scene.extents[i],y);
            const below=i===1 || i===2 || (y-lift<94 && y+lift+64<canvas.clientHeight);
            label.classList.toggle('below',below);
            label.style.top=(y+(below?1:-1)*(lift+22))+'px';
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
        if(e.button!==0 && e.button!==1) return;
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
    drawRays.onchange=caustic.onchange=projection.onchange=redraw;
    function update(p,maps) {
        scene=p.parts?assembly(p,materials):geometry(p,maps,materials);
        if(!p.parts) scales.initialize(p.name,scene.scale);
        else if(inspecting) inspect.click();
        if(needsFit) {
            view=home(scene,scales.factors,inspecting);
            otherView=home(scene,scales.factors,!inspecting);
            needsFit=false;
        }
        if(!p.parts) sectionScale='X ±'+maps[17].toFixed(2)+' mm   ·   Z ±'+maps[21].toFixed(2)+' mm   ·   Screen '+p.distance+' m';
        if(!vertices || scene.data.byteLength>vertices.size) {
            vertices?.destroy();
            vertices=device.createBuffer({size:scene.data.byteLength,
                usage:GPUBufferUsage.VERTEX|GPUBufferUsage.COPY_DST});
        }
        device.queue.writeBuffer(vertices,0,scene.data);
        if(p.parts) {
            const cmd=device.createCommandEncoder();
            const pass=cmd.beginRenderPass({colorAttachments:[],depthStencilAttachment:{
                view:shadowMap,depthLoadOp:'clear',depthClearValue:1,depthStoreOp:'store'}});
            pass.setPipeline(shadow);
            pass.setVertexBuffer(0,vertices);
            pass.draw(scene.solidCount);
            pass.end();
            device.queue.submit([cmd.finish()]);
            return;
        }
        labels[1].hidden=!p.slitY;
        plots[1].closest('article').hidden=!p.slitY;
    }
    return {update,draw,resetView() { nav.close();needsFit=true; }};
}
