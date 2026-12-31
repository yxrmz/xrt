import {batch,bindings,shader} from './simulation.js';
import {assembly,camera,geometry,home,orbit} from './scene.js';
import {stride} from './optics.js';
import {navigation} from './navigation.js';

const minZoom=.3,maxZoom=4096;

function defaultScale([x,y,z]) {
    return [Math.round(x/y),1,Math.round(z/y)];
}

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
    function initialize(name,scale,fresh) {
        if(!fresh && name===sceneName) return;
        sceneName=name;
        defaults=defaultScale(scale);
        reset.onclick();
    }
    return {factors,initialize,setProportions,get values(){return values.slice();}};
}

// Linear travel is in mm. The rotation pointer has a fixed screen length
// at the pivot, and its arc follows the projected plane of the carriage.
function motionGuide(ctx,cam,{center,axes,motion},scale,light,color,showAxes) {
    const {axis,pivot,range:[lo,hi],current,label}=motion;
    const start=center.map((v,i)=>v+(pivot?scale[i]*axes.reduce((a,b,j)=>a+b[i]*pivot[j],0):0));
    const origin=cam.project(start);
    if(!origin) return;
    const radius=58/Math.max(.0001,...axes.map(a=>{
        const p=cam.project(start.map((v,i)=>v+a[i]));
        return p?Math.hypot(p[0]-origin[0],p[1]-origin[1]):0;
    }));
    function project(value) {
        if(!pivot) return cam.project(start.map((v,i)=>v+scale[i]*axes[axis][i]*value));
        const a=axes[(axis+1)%3],b=axes[(axis+2)%3];
        return cam.project(start.map((v,i)=>v+radius*(Math.cos(value)*a[i]+Math.sin(value)*b[i])));
    }
    const marker=project(current);
    if(!marker) return;
    const border=light?'#fffe':'#0a101bee';
    ctx.save();
    ctx.lineCap='round';
    ctx.beginPath();
    const n=pivot?48:1;
    for(let j=0;j<=n;j++) {
        const p=project(lo+(hi-lo)*j/n);
        if(p) ctx.lineTo(p[0],p[1]);
    }
    if(pivot) {
        ctx.moveTo(origin[0],origin[1]);
        ctx.lineTo(marker[0],marker[1]);
    }
    ctx.lineWidth=5;ctx.strokeStyle=border;ctx.stroke();
    ctx.lineWidth=2.5;ctx.strokeStyle=color;ctx.stroke();
    const [x,y]=marker;
    ctx.beginPath();
    ctx.arc(x,y,4,0,2*Math.PI);
    ctx.fillStyle=color;ctx.fill();
    ctx.strokeStyle=border;ctx.stroke();
    // Leave room for the triad when the throw is shorter than an axis.
    const right=x<105 || (x>=origin[0] && x+105<ctx.canvas.clientWidth);
    const offset=showAxes?Math.max(9,60-(right?1:-1)*(x-origin[0])):9;
    const tx=x+(right?offset:-offset);
    ctx.textAlign=right?'left':'right';
    ctx.lineWidth=4;ctx.strokeText(label,tx,y-8);
    ctx.fillText(label,tx,y-8);
    ctx.restore();
}

// Project each physical basis through the same anisotropic transform as the
// optic. Normalize in screen pixels so a metre-long mirror still has a legible triad.
function localAxes(canvas,scene,cam,light,inspecting) {
    const enabled=inspecting?[]:scene.options.flatMap((o,k)=>o.axes||o.motion?[k]:[]);
    canvas.hidden=!enabled.length;
    if(canvas.hidden) return;
    const ctx=canvas.getContext('2d'),dpr=canvas.width/canvas.clientWidth;
    ctx.setTransform(dpr,0,0,dpr,0,0);
    ctx.clearRect(0,0,canvas.clientWidth,canvas.clientHeight);
    ctx.font='bold 12px system-ui';
    ctx.textAlign='center';
    ctx.textBaseline='middle';
    const palette=light?['#bc2c38','#00713a','#1557b8']:['#ff7977','#65e695','#72baff'];
    for(const k of enabled) {
        const item=scene.items[k];
        if(scene.options[k].motion)
            motionGuide(ctx,cam,item,scene.scale,light,palette[item.motion.axis],scene.options[k].axes);
        if(!scene.options[k].axes) continue;
        const center=scene.labels[k]??item.center,pos=cam.project(center);
        if(!pos) continue;
        item.axes.forEach((axis,i)=>{
            const step=axis.map((v,j)=>v*scene.scale[j]);
            const end=cam.project(center.map((v,j)=>v+step[j]/Math.hypot(...step)));
            if(!end) return;
            const [x,y]=pos,dx=end[0]-x,dy=end[1]-y,r=Math.hypot(dx,dy);
            if(r<1e-6) return;
            const a=dx/r,b=dy/r;
            ctx.beginPath();
            ctx.moveTo(x,y);
            ctx.lineTo(x+37*a,y+37*b);
            ctx.moveTo(x+30*a+3*b,y+30*b-3*a);
            ctx.lineTo(x+37*a,y+37*b);
            ctx.lineTo(x+30*a-3*b,y+30*b+3*a);
            ctx.strokeStyle=light?'#fffe':'#0a101bdd';
            ctx.lineWidth=4;
            ctx.stroke();
            ctx.strokeText('XYZ'[i],x+47*a,y+47*b);
            ctx.strokeStyle=ctx.fillStyle=palette[i];
            ctx.lineWidth=2;
            ctx.stroke();
            ctx.fillText('XYZ'[i],x+47*a,y+47*b);
        });
    }
}

export async function renderer(device,sim,presets,reveal) {
    const module=await shader(device,'view.wgsl');
    const format=navigator.gpu.getPreferredCanvasFormat();
    const uniform=device.createBuffer({size:208,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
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
        const groups=new WeakMap();
        return (pass,stream=sim.streams[0])=>{
            if(!groups.has(stream)) groups.set(stream,bindings(device,pipeline,typeof resources==='function'?resources(stream):resources));
            pass.setPipeline(pipeline);
            pass.setBindGroup(0,groups.get(stream));
        };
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
    const paths=s=>[null,null,null,uniform,s.paths,s.model,sim.style,s.rayColors];
    const chart=device.createBuffer({size:32,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
    // Additive rays saturate on a white background. Both pipelines share
    // the same paths and color buffer so a theme change is just a redraw.
    const [mesh,rays,lightRays,monitor,sections]=await Promise.all([
        pipeline('mesh','surface',solids),
        pipeline('rays','glow',paths,{additive:true}),
        pipeline('rays','glow',paths),
        pipeline('monitor','heatmap',s=>[s.atlas,s.stats,sim.maps,uniform,null,null,s.style,null,null,null,null,chart]),
        pipeline('mesh','surface',solids,{transparent:true})
    ]);
    const canvas=document.querySelector('#world');
    const axesCanvas=document.querySelector('#localAxes');
    const plots=[...document.querySelectorAll('#plots .plot canvas')];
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
    const drawOver=document.querySelector('#over');
    const drawLost=document.querySelector('#lost');
    const caustic=document.querySelector('#caustic');
    const projection=document.querySelector('#projection');
    const hardware=document.querySelector('#hardware');
    const inspect=document.querySelector('#inspect');
    const controls=document.querySelector('#viewport');
    const sectionLabels=document.querySelector('#sectionLabels');
    let inspecting=false,detail=false,sectionScale='',needsFit=true,pendingCenter='';
    const scales=scaleControls(redraw);
    const nav=navigation(canvas,()=>({scene,view,cam,inspecting}),redraw);
    // A direct beam can cover less than one pixel in a shared overview.
    // Reduce additive overdraw there and restore detail as the spot grows.
    function visibleRays(stream) {
        if(!scene.multiple || sim.selection) return 1024;
        const k=stream.emitter.index;
        const screen=scene.nodes.findIndex(n=>n.sourceIndex===k && n.kind==='screen');
        if(screen<0 || scene.nodes.some((n,i)=>n.sourceIndex===k && i!==screen && i!==k)) return 1024;
        const origin=scene.labels[screen],point=cam.project(origin);
        if(!point) return 1024;
        const radius=Math.max(...[0,2].map((axis,i)=>{
            const edge=origin.slice();
            edge[axis]+=scene.scale[axis]*scene.maps[4*screen+i];
            const end=cam.project(edge);
            return end?Math.hypot(end[0]-point[0],end[1]-point[1]):0;
        }));
        return Math.min(1024,Math.max(64,Math.round(64*radius)));
    }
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
        // At physical scale a whole mounted beam can land on one pixel.
        const opacity=scene.lenses && detail ? (light ? .009 : .012) : scene.size && !detail ? (light ? .005 : .004) :
            caustic.checked ? (light ? .013 : .008) : (light ? .036 : .023);
        const frame=new Float32Array([
            ...cam.right,...cam.up,...cam.depth,...scene.scale,inspecting ? -1 : opacity,
            ...cam.gain,Number(!!scene.size),...cam.clipW,...cam.eye,Number(light),Number(histograms==='white'),
            0,0,...cam.axes.flatMap(axis=>[...axis,0]),...cam.gridOrigin,scene.labels.length,...(scene.origin||[0,0,0]),0
        ]);
        new Uint32Array(frame.buffer)[51]=Number(drawOver.checked) | (Number(drawLost.checked)<<1);
        const hidden=new Uint32Array(frame.buffer,120,2);
        for(const [k,n] of scene.nodes.entries()) n.inputs?.forEach((parent,j)=>{
            if(scene.options[parent]?.hiddenTargets.has(k)) hidden[j]|=1<<k;
        });
        device.queue.writeBuffer(uniform,0,frame);
        const pass=cmd.beginRenderPass({
            colorAttachments:[{view:color.createView(),resolveTarget:contexts[0].getCurrentTexture().createView(),
                clearValue:light?[1,1,1,1]:[.038,.064,.105,1],loadOp:'clear',storeOp:'discard'}],
            depthStencilAttachment:{view:depth.createView(),depthLoadOp:'clear',depthClearValue:1,depthStoreOp:'discard'}
        });
        mesh(pass);
        pass.setVertexBuffer(0,vertices);
        if(!inspecting) {
            // The grid precedes all elements. Footprints on hidden surfaces
            // are drawn last with depth writes disabled.
            if(scene.parts[0].start) pass.draw(scene.parts[0].start);
            for(const part of scene.parts) {
                const options=scene.options[part.index];
                if(options?.surface===false) continue;
                pass.draw(part.count,1,part.start,options?.footprint===false?1:0);
            }
            sections(pass);
            for(const part of scene.parts) {
                const options=scene.options[part.index];
                if(options && !options.surface && options.footprint)
                    pass.draw(part.count,1,part.start,2);
            }
        }
        if(!scene.layout && (inspecting||caustic.checked)) {
            sections(pass);
            const start=scene.solidCount+(inspecting?24:0);
            const farX=cam.depth[0]<0 ? 0 : 1;
            pass.draw(6,1,start+farX*6);
            pass.draw(12,1,start+12);
            pass.draw(6,1,start+(1-farX)*6);
        }
        if(!scene.layout && drawRays.checked&&!inspecting) {
            for(const stream of sim.streams) {
                (light?lightRays:rays)(pass,stream);
                pass.draw(2*(scene.labels.length-1),visibleRays(stream));
                if(scene.extraRaysFrom) {
                    const start=scene.extraRaysFrom;
                    pass.draw(2*(scene.labels.length-1-start),batch-1024,2*start,1024);
                }
            }
        }
        pass.end();
        if(axesCanvas.width!==canvas.width || axesCanvas.height!==canvas.height) {
            axesCanvas.width=canvas.width;
            axesCanvas.height=canvas.height;
        }
        localAxes(axesCanvas,scene,cam,light,inspecting);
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
        const placed=[];
        if(!inspecting) scene.labelOrder.forEach(i=>{
            const label=labels[i];
            label.hidden=scene.items[i].kind==='skip' || scene.options[i]?.label===false;
            if(label.hidden) return;
            const point=(scene.anchors??scene.labels)[i]??scene.items[i].center;
            const pos=cam.project(point);
            label.style.visibility=pos?'':'hidden';
            if(!pos) return;
            const [x,y]=pos;
            label.style.left=x+'px';
            const lift=scene.extents[i]?cam.verticalExtent(point,scene.extents[i],y):5;
            const below=scene.multiple ? y-lift<80 || (scene.nodes[i].kind!=='screen' && y+lift+82<canvas.clientHeight) :
                scene.channel ? i===scene.channel.index || (!detail && (i===1 || i===scene.labels.length-1)) :
                scene.straight || scene.spatial ? i%2===1 && i<scene.labels.length-1 :
                i===1 || i===2 || (y-lift<94 && y+lift+64<canvas.clientHeight);
            label.classList.toggle('below',below);
            const gap=scene.multiple && scene.nodes[i].kind==='slit'?42:22;
            const top=y+(below?1:-1)*(lift+gap);
            label.style.top=top+'px';
            if(scene.size || scene.lenses || scene.straight || scene.labels.length>4) {
                const half=label.offsetWidth/2,cy=top+(below?8:-8);
                const clearance=scene.channel?42:24;
                if(placed.some(([px,py,w])=>Math.abs(x-px)<half+w+12 && Math.abs(cy-py)<clearance))
                    label.style.visibility='hidden';
                else placed.push([x,cy,half]);
            }
        });
        if(includeMaps && !scene.layout) plots.forEach((el,k)=>{
            if(includeMaps===true || includeMaps.includes(k)) drawMap(cmd,k);
        });
        device.queue.submit([cmd.finish()]);
    }
    let localMap=-1;
    function drawMap(cmd,k) {
        const el=plots[k];
        if(!el.clientWidth) return;
        resize(el);
        const pass=cmd.beginRenderPass({colorAttachments:[{
            view:contexts[k+1].getCurrentTexture().createView(),loadOp:'clear',storeOp:'store'
        }]});
        monitor(pass,k===localMap?sim.detail:sim.scene);
        pass.draw(3,1,0,k);
        pass.end();
    }
    // Resample just the open map on the GPU, even while acquisition is paused.
    function inspectMap(k,view) {
        localMap=view?.local?k:-1;
        const data=new Float32Array(8);
        if(view) data.set([...view.u,k+1,...view.v,{sqrt:0,linear:1,log:2}[view.scale]]);
        device.queue.writeBuffer(chart,0,data);
        const cmd=device.createCommandEncoder();
        drawMap(cmd,k);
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
        view=home(scene,scales.factors,inspecting,detail);
        redraw();
    }
    let drag;
    canvas.onpointerdown=e=>{
        if(e.button!==0 && e.button!==1) return;
        canvas.setPointerCapture(e.pointerId);
        drag={x:e.clientX,y:e.clientY,pan:e.shiftKey||e.button===1,moved:0};
    };
    canvas.onpointerup=e=>{
        if(!drag || drag.pan || drag.moved>3 || inspecting || !scene) return;
        const name=nav.hit(e.clientX,e.clientY);
        if(name) reveal?.(scene.items.findIndex(n=>n.name===name));
    };
    canvas.onlostpointercapture=()=>{drag=null;};
    canvas.onpointermove=e=>{
        if (!drag || !view) return;
        const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
        drag.moved+=Math.hypot(dx,dy);
        if (drag.pan) { view.dx+=dx; view.dy+=dy; }
        else orbit(view,dx,dy,canvas.clientHeight);
        drag.x=e.clientX;
        drag.y=e.clientY;
        redraw();
    };
    canvas.onwheel=e=>{
        if (!view) return;
        e.preventDefault();
        const unit=e.deltaMode===1?16:e.deltaMode===2?canvas.clientHeight:1;
        const zoom=Math.max(minZoom,Math.min(maxZoom,view.zoom*Math.exp(-e.deltaY*unit*.0015)));
        if(zoom===view.zoom) return;
        view.zoom=zoom;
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
    function centerElement(name) {
        // The tree is available while the first batch is still preparing the scene.
        if(needsFit) { pendingCenter=name;return; }
        if(inspecting) inspect.click();
        nav.center(name);
        if(matchMedia('(max-width:920px)').matches) canvas.scrollIntoView({block:'nearest'});
    }
    drawRays.onchange=drawOver.onchange=drawLost.onchange=caustic.onchange=projection.onchange=redraw;
    let overview,rebuildLens;
    let restoreView,fresh;
    function resetView(link) {
        nav.close();
        needsFit=true;
        fresh=link.linked;
        pendingCenter='';
        link.field('projection',()=>projection.value,v=>{projection.value=v;},
            v=>['perspective','orthographic'].includes(v),'perspective');
        const names=document.querySelector('#names');
        for(const [key,control,on] of [['rays',drawRays,true],['over',drawOver,true],['lost',drawLost,true],
            ['caustic',caustic,false],['labels',names,true]])
            link.field(key,()=>control.checked,v=>{control.checked=v;},undefined,on);
        controls.classList.toggle('noLabels',!names.checked);
        // Validate before starting the survey. Named targets and the initial
        // camera frame are only available once the measured scene is built.
        const scale=link.value('scale',[],v=>v.length===3 && v.every(x=>x>=1 && x<=1e7));
        const az=link.value('azimuth',0,v=>Math.abs(v)<=180);
        const el=link.value('elevation',0,v=>Math.abs(v)<=90);
        const zoom=link.value('zoom',1,v=>v>=minZoom && v<=maxZoom);
        const pan=link.value('pan',[],v=>v.length===2 && v.every(x=>Math.abs(x)<=1e5*maxZoom));
        const target=link.value('center',''),reference=link.value('reference','')||target;
        const frame=link.value('frame','',v=>['global','local','beamLocal','beamGlobal'].includes(v));
        const rad=Math.PI/180;
        let initial;
        restoreView=()=>{
            initial={az:view.az,el:view.el};
            if(scale) scales.setProportions(scale);
            if(az!=null) view.az=az*rad;
            if(el!=null) view.el=el*rad;
            if(zoom) view.zoom=zoom;
            if(pan) [view.dx,view.dy]=pan;
            if(target && Object.hasOwn(scene.targets,target)) view.target=target;
            const ref=reference && Object.hasOwn(scene.targets,reference) && scene.targets[reference];
            if(ref && (frame==='local'?ref.axes:frame?.startsWith('beam') && ref.beam)) {
                view.reference=reference;
                view.mode=frame;
            }
        };
        link.writers.push(out=>{
            // Share can be clicked while the first survey is still running.
            if(!initial) {
                for(const key of ['scale','azimuth','elevation','zoom','pan','center','reference','frame'])
                    if(link.params.has(key)) out.set(key,link.params.get(key));
                if(pendingCenter) out.set('center',pendingCenter);
                return;
            }
            const camera=overview?.view??(inspecting?otherView:view);
            const factors=overview?.values??scales.values;
            if(String(factors)!==String(defaultScale(scene.scale))) out.set('scale',factors);
            if(camera.az!==initial.az) out.set('azimuth',+(camera.az/rad).toFixed(8));
            if(camera.el!==initial.el) out.set('elevation',+(camera.el/rad).toFixed(8));
            if(camera.zoom!==1) out.set('zoom',camera.zoom);
            if(camera.dx||camera.dy) out.set('pan',[camera.dx,camera.dy]);
            if(camera.target) out.set('center',camera.target);
            if(camera.reference) {
                out.set('frame',camera.mode);
                if(camera.reference!==camera.target) out.set('reference',camera.reference);
            }
        });
    }
    function detailLabel() {
        hardware.textContent=detail?'Full beamline':scene.channel?'View DCM':scene.lenses?'Lens section':'View assembly';
    }
    hardware.onclick=()=>{
        detail=!detail;
        detailLabel();
        if(!scene.channel && !scene.lenses) return fit();
        rebuildLens?.();
        const strip=document.querySelector('#plots');
        if(detail) {
            overview={view,values:scales.values,scroll:strip.scrollLeft};
            scales.setProportions(Array(3).fill(Math.max(...overview.values)));
            const index=(scene.channel||scene.lenses).index;
            const pitch=parseFloat(strip.style.getPropertyValue('--step'));
            strip.scrollLeft=index*pitch;
            fit();
        } else {
            scales.setProportions(overview.values);
            view=overview.view;
            strip.scrollLeft=overview.scroll;
            overview=null;
            redraw();
        }
    };
    function update(p,maps,line) {
        scene=p.parts?assembly(p,materials,line,maps):geometry(p,maps,materials,line,detail&&!needsFit);
        rebuildLens=scene.lenses?()=>update(p,maps,line):null;
        const multiple=line.outputs?.length>1;
        const [from,to]=sectionLabels.children;
        from.dataset.name=scene.referenceName||'Mirror';
        from.textContent=multiple?line.nodes[line.reference].name:from.dataset.name;
        to.dataset.name='Screen';
        to.textContent=multiple?line.nodes[line.screen].name:'Screen';
        scene.options=p.viewOptions||[];
        scene.nodes=line.nodes;
        scene.items??=line.nodes;
        scene.maps=maps;
        scene.parts.forEach((part,i)=>{
            part.count=(scene.parts[i+1]?.start??scene.solidCount)-part.start;
        });
        while(labels.length<scene.items.length) {
            const label=document.createElement('span');
            label.className='label';
            document.getElementById('labels').append(label);
            labels.push(label);
        }
        if(needsFit && overview) {
            scales.setProportions(overview.values);
            overview=null;
        }
        scales.initialize(p.pathName??p.name,scene.scale,needsFit && fresh);
        hardware.hidden=!p.parts && !scene.channel && !scene.lenses;
        if(needsFit) {
            if(inspecting) inspect.click();
            detail=false;
            detailLabel();
            view=home(scene,scales.factors,inspecting);
            otherView=home(scene,scales.factors,!inspecting);
            needsFit=false;
            restoreView();
            if(pendingCenter) centerElement(pendingCenter);
            pendingCenter='';
        }
        const {nodes,count,screen,start}=line;
        // Two Bragg reflections can leave very few bright paths, especially
        // in the tails clearing a downstream mirror. Draw the rest of the
        // retained pilot from the second crystal on, without re-tracing.
        const crystals=nodes.flatMap((n,i)=>n.crystal?[i]:[]);
        if(crystals.length>=2 && p.materials!==false &&
            (crystals.length>2 || nodes.slice(crystals[1]+1).some(n=>n.overBounds)))
            scene.extraRaysFrom=crystals[1];
        scene.labelOrder=scene.items.map((_,i)=>i);
        if(p.kinematics) scene.labelOrder.sort((a,b)=>Number(b>=count)-Number(a>=count));
        // Give the sample and reflectors first choice of space on long lines.
        if(line.xmlSteps) {
            const priority=i=>i===screen?0:nodes[i].kind==='mirror'||nodes[i].lens?1:2;
            scene.labelOrder.sort((a,b)=>priority(a)-priority(b));
        }
        const span=i=>+maps[4*(count+i)+1].toPrecision(3);
        const length=(nodes[screen].center[1]-start[1])/1000;
        sectionScale=p.layout?'':'X ±'+span(0)+' mm   ·   Z ±'+span(1)+' mm   ·   Screen '+(+length.toPrecision(4))+' m';
        labels.forEach((label,k)=>{
            const item=scene.items[k];
            label.hidden=!item || item.kind==='skip';
            if(!label.hidden) {
                label.dataset.name=item.name;
                label.textContent=item.name.replaceAll('_',' ');
            }
        });
        if(!vertices || scene.data.byteLength>vertices.size) {
            vertices?.destroy();
            vertices=device.createBuffer({size:scene.data.byteLength,
                usage:GPUBufferUsage.VERTEX|GPUBufferUsage.COPY_DST});
        }
        device.queue.writeBuffer(vertices,0,scene.data);
        if(p.parts) shadows();
    }
    function shadows() {
        if(scene.size) {
            const cmd=device.createCommandEncoder();
            const pass=cmd.beginRenderPass({colorAttachments:[],depthStencilAttachment:{
                view:shadowMap,depthLoadOp:'clear',depthClearValue:1,depthStoreOp:'store'}});
            pass.setPipeline(shadow);
            pass.setVertexBuffer(0,vertices);
            for(const part of scene.parts) {
                if(part.start<scene.hardwareCount && scene.options[part.index]?.surface!==false)
                    pass.draw(part.count,1,part.start);
            }
            pass.end();
            device.queue.submit([cmd.finish()]);
        }
    }
    return {update,draw,redraw,shadows,centerElement,resetView,inspectMap};
}
