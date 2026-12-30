import {opticsData} from './qook.js';
import {convergence,summaryWords} from './convergence.js';
import {axes,domain,spectrum,defaultAxis,xzprimeIndex} from './color.js';
import {compileLine,alignNode,packLine,packMagnet,mapLimits,maxMaps,maxElements,pathFloats,modelFloats} from './propagation.js';
import {undulatorSolver,undulatorWords} from './undulator.js';
import {figureMaps} from './figures.js';

// One queue owns both propagation and drawing. The pilot and all later
// batches sample disjoint ranges of the same reproducible ray sequence.
export const batch = 16384;
// The first run is safe even with every ray in one bin. Sparse maps can
// extend it until the 16-seeds-per-ray synchrotron sequence would repeat.
export const target = 2**24;
const maxLaunches=2**28;

export async function shader(device, name, extra='') {
    const file = await fetch(new URL(name,import.meta.url));
    if (!file.ok) throw Error('Could not load '+name);
    const limits='const MAX_ELEMENTS='+maxElements+'u; const MAX_MAPS='+maxMaps+'u; const AXES='+axes.length+'u; '+
        'const XZPRIME='+xzprimeIndex+'u;\n';
    if(name==='trace.wgsl') {
        for(const part of ['interfaces.wgsl','response.wgsl','lens.wgsl']) {
            const source=await fetch(new URL(part,import.meta.url));
            if(!source.ok) throw Error('Could not load '+part);
            extra+='\n'+await source.text();
        }
    }
    const module = device.createShaderModule({code:limits+await file.text()+'\n'+extra,label:name});
    const report = await module.getCompilationInfo();
    const errors = report.messages.filter(m=>m.type==='error');
    if (errors.length) throw Error(errors.map(m=>name+' '+m.lineNum+' '+m.message).join('\n'));
    return module;
}

export function bindings(device,pipe,resources) {
    return device.createBindGroup({layout:pipe.getBindGroupLayout(0),
        entries:resources.flatMap((r,binding)=>r ? [{binding,
            resource:r instanceof GPUBuffer ? {buffer:r} : r}] : [])});
}

export async function simulation(device) {
    const {UNIFORM,STORAGE,COPY_DST,COPY_SRC,MAP_READ} = GPUBufferUsage;
    const buffer = (size,usage=UNIFORM|COPY_DST)=>device.createBuffer({size,usage});
    const domains=8+4*Math.ceil(maxMaps/4);
    const words=new Uint32Array(domains+4*axes.length),floats=new Float32Array(words.buffer);
    const maps=buffer(32*maxMaps), color=buffer(words.byteLength);
    const jobs=buffer(16*maxMaps),kernels=buffer(64*maxMaps,STORAGE);
    const style=buffer(16);
    // Map bounds, automatic screen height, then per-ray divergence extrema.
    // Retain pilot counts separately from the ranges and exit statistics.
    const extent=buffer(16*(maxMaps+2)+4*maxElements,STORAGE|COPY_SRC|COPY_DST);
    const maxAlignment=16*batch;
    const alignment=buffer(32*(maxAlignment/128),STORAGE|COPY_SRC);
    const stats=buffer(4*(3+summaryWords)*maxMaps,STORAGE|COPY_SRC|COPY_DST);
    const histogram=buffer((axes.length*256+256+1)*4,STORAGE|COPY_SRC|COPY_DST);
    const read=buffer(Math.max(stats.size+513*4,alignment.size),MAP_READ|COPY_DST);
    const mapBytes=maxMaps*4*65536;
    let counts;
    const partials=buffer(256*32*maxMaps,STORAGE);
    const tmp=buffer(4*mapBytes,STORAGE);
    const texture=device.createTexture({size:[512,128*maxMaps],format:'rgba32float',
        usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_SRC});
    const {rows:coefficients}=await opticsData();
    const [source,table]=await Promise.all(['radiation.wgsl','bessel.bin'].map(async name=>{
        const file=await fetch(new URL(name,import.meta.url));
        if(!file.ok) throw Error('Could not load '+name);
        return name.endsWith('.bin')?file.arrayBuffer():file.text();
    }));
    const [trace,filter]=await Promise.all([shader(device,'trace.wgsl',source),shader(device,'filter.wgsl')]);
    const bessel=buffer(table.byteLength,STORAGE|COPY_DST);
    device.queue.writeBuffer(bessel,0,table);
    // Keep the surface block separate from the project tables so a source
    // or geometry edit cannot overwrite an already uploaded profile.
    const surfaceStart=coefficients.byteLength+1024*1024;
    let optical=buffer(surfaceStart,STORAGE|COPY_DST);
    device.queue.writeBuffer(optical,0,coefficients);
    let figureKey,figureOffsets;
    function prepareFigures(config,nodes) {
        if(!config.figures?.length || config.applyFigures===false) return;
        const indices=[...new Set(nodes.map(n=>n.figureIndex).filter(i=>i!=null))];
        if(!indices.length) return;
        const key=JSON.stringify([indices,config.figures]);
        if(key!==figureKey) {
            const {packed,offsets}=figureMaps(config.figures,indices);
            const size=surfaceStart+packed.byteLength;
            if(size>optical.size) {
                optical.destroy();
                optical=buffer(size,STORAGE|COPY_DST);
                device.queue.writeBuffer(optical,0,coefficients);
            }
            device.queue.writeBuffer(optical,surfaceStart,packed);
            figureKey=key;
            figureOffsets=offsets;
        }
        for(const n of nodes) if(n.figureIndex!=null)
            n.figureAddress=surfaceStart/16+figureOffsets.get(n.figureIndex);
    }
    // Each emission model has a private launch table and retained pilot.
    // All streams deposit directly into one atlas using global node indices.
    function createStream() {
        return {
            model:buffer(modelFloats*4),
            paths:buffer(batch*pathFloats*4,STORAGE|COPY_SRC),
            rayColors:buffer(batch*maxElements*16,STORAGE|COPY_SRC),
            magnet:buffer(48),
            cdf:buffer(Math.max(1024*(2*256+1),undulatorWords)*4,STORAGE|COPY_SRC|COPY_DST)
        };
    }
    const streams=[createStream()];
    const undulator=undulatorSolver(device);
    let sums,bins;
    async function command(module,entryPoint,resources) {
        const pipe=await device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint}});
        const groups=new WeakMap();
        return (cmd,x,y=1,stream=streams[0])=>{
            let cached=groups.get(stream);
            if(!cached || cached.sums!==sums || cached.optical!==optical || cached.table!==stream.energyTable) {
                cached={sums,optical,table:stream.energyTable,group:bindings(device,pipe,resources(stream))};
                groups.set(stream,cached);
            }
            const pass=cmd.beginComputePass();
            pass.setPipeline(pipe);
            pass.setBindGroup(0,cached.group);
            pass.dispatchWorkgroups(x,y);
            pass.end();
        };
    }
    const [integrate,marginal,align,pilot,surveyExit,binPilot,refine,tally,gaussian,blurX,blurY]=await Promise.all([
        command(trace,'integrate',s=>[...Array(10),s.magnet,bessel,s.cdf]),
        command(trace,'integrateRows',s=>[...Array(12),s.cdf]),
        command(trace,'surveyAlignment',s=>[s.model,...Array(7),s.energyTable,null,s.magnet,null,s.cdf,null,null,optical,alignment]),
        command(trace,'pilot',s=>[s.model,s.paths,extent,...Array(5),s.energyTable,null,s.magnet,null,s.cdf,null,null,optical]),
        command(trace,'surveyExit',s=>[s.model,s.paths,extent,...Array(5),s.energyTable,null,s.magnet,null,s.cdf,null,null,optical]),
        command(trace,'binPilot',s=>[s.model,s.paths,null,counts,maps,color,bins,histogram,null,s.rayColors,...Array(4),sums]),
        command(trace,'refine',s=>[s.model,null,null,counts,maps,color,bins,histogram,s.energyTable,null,s.magnet,null,s.cdf,null,sums,optical]),
        command(filter,'tally',()=>[maps,null,counts,null,null,stats,bins,style,null,jobs,partials]),
        command(filter,'gaussian',()=>[null,kernels,null,null,null,stats,null,null,null,jobs,partials]),
        command(filter,'horizontal',()=>[maps,kernels,counts,tmp,null,null,bins,style,sums,jobs]),
        command(filter,'vertical',()=>[maps,kernels,null,tmp,texture.createView(),stats,null,null,null,jobs])
    ]);
    async function prepareSource(s,p) {
        const {data}=spectrum(p);
        s.bandwidth=p.distE==='lines'?data.length>4:data[3]>0;
        if(s.energyTable?.size!==data.byteLength) {
            s.energyTable?.destroy();
            s.energyTable=buffer(data.byteLength,STORAGE|COPY_DST);
        }
        device.queue.writeBuffer(s.energyTable,0,data);
        const params=packMagnet(p);
        const coherent=p.magnet?.undulator;
        // Pitch and yaw rotate sampled rays without changing the local orbit.
        const orbit=coherent && {...p.magnet,undulator:{...coherent,yaw:0,pitch:0}};
        const key=JSON.stringify(coherent?[...params,orbit,p.energies,p.strength,
            p.Kx,p.phaseDeg,p.terminationPeriods]:[...params]);
        if(key===s.previousMagnet) return;
        if(coherent) device.queue.writeBuffer(s.cdf,0,await undulator(p));
        device.queue.writeBuffer(s.magnet,0,params);
        if(p.magnet && !coherent) {
            const cmd=device.createCommandEncoder();
            integrate(cmd,16,1,s);
            marginal(cmd,1,1,s);
            device.queue.submit([cmd.finish()]);
        }
        s.previousMagnet=key;
    }
    async function submit(cmd,buffer,bytes=buffer.size) {
        cmd.copyBufferToBuffer(buffer,0,read,0,bytes);
        if(buffer===stats) {
            cmd.copyBufferToBuffer(histogram,words[4]*1024,read,stats.size,1024);
            cmd.copyBufferToBuffer(histogram,histogram.size-1028,read,stats.size+1024,1028);
        }
        device.queue.submit([cmd.finish()]);
        await read.mapAsync(GPUMapMode.READ);
        // The readback is shared. A smaller survey must not see statistics
        // from the previous scene in the tail of this buffer.
        const data = read.getMappedRange().slice(0,buffer===stats?stats.size+513*4:bytes);
        read.unmap();
        return data;
    }
    let rays=0, colored=0, launches, quality, lastStyle;
    let config,ranges,limits,selection,line,budget,safeUntil;
    async function reset(p,axis=defaultAxis(p.name),band=null) {
        config={...p};
        line=compileLine(config);
        prepareFigures(config,line.nodes);
        if(config.coefficients?.length) {
            if(config.coefficients.byteLength>surfaceStart-coefficients.byteLength)
                throw Error('Project material table is too large.');
            device.queue.writeBuffer(optical,coefficients.byteLength,config.coefficients);
        }
        // Distribute RGB across three bindings, each at most 15 words per
        // bin (120 MiB for 30 elements plus two caustic maps).
        const rgbBytes=(line.count+2)*65536*3*4;
        const bytes=rgbBytes*5;
        if(sums?.size!==bytes) {
            sums?.destroy();
            bins?.destroy();
            counts?.destroy();
            sums=buffer(bytes,STORAGE|COPY_DST); // Source axes
            bins=buffer(12*mapBytes+rgbBytes,STORAGE|COPY_DST); // Selection, moments and divergence
            counts=buffer(3*mapBytes+4*rgbBytes,STORAGE|COPY_DST|COPY_SRC); // Hit counts, mirror and screen RGB
        }
        for(const s of streams.splice(line.emitters.length)) {
            for(const key of ['model','paths','rayColors','magnet','cdf','energyTable']) s[key]?.destroy();
        }
        for(const [i,emitter] of line.emitters.entries()) {
            const s=streams[i]??=createStream();
            s.emitter=emitter;
            await prepareSource(s,emitter.params);
        }
        const screen=line.nodes[line.screen];
        const streamFor=node=>streams.find(s=>s.emitter.index===node.sourceIndex);
        const active=streamFor(screen);
        let initial=true;
        async function survey() {
            const cmd=device.createCommandEncoder();
            if(initial) {cmd.clearBuffer(counts);cmd.clearBuffer(stats);}
            initial=false;
            cmd.clearBuffer(extent);
            for(const s of streams) {
                device.queue.writeBuffer(s.model,0,packLine(line,0,0,s.emitter));
                pilot(cmd,batch/128,1,s);
            }
            return submit(cmd,extent);
        }
        if(line.xmlSteps || config.parts && line.nodes.some(n=>n.autoCenter)) {
            // Apply each pose before tracing up to the next optical element.
            const samples=Math.max(batch,Math.min(maxAlignment,Math.round(config.alignmentRays||0)));
            const groups=Math.ceil(samples/128);
            for(const [k,node] of line.nodes.entries()) {
                if(!node.autoCenter?.some(Boolean) && !node.autoPitch && !(node.bragg && !node.absolute)) continue;
                const s=streamFor(node);
                device.queue.writeBuffer(s.model,0,packLine(line,k,samples,s.emitter));
                const cmd=device.createCommandEncoder();
                align(cmd,groups,1,s);
                // Keep nominal poses for drawing. They do not establish wave geometry.
                node.aligned=alignNode(line,k,await submit(cmd,alignment,32*groups));
            }
            line.start=line.nodes[line.reference].center.slice();
        }
        let dataBounds=await survey();
        if(screen.autoZ && !line.xmlSteps) {
            const [sum,n]=new Int32Array(dataBounds,16*maxMaps,2);
            screen.aligned=!!n && Math.abs(screen.axes[2][2])>1e-6;
            if(screen.aligned) {
                screen.center[2]+=sum/(1000*n*screen.axes[2][2]);
                dataBounds=await survey();
            }
        }
        // Keep the XML survey for alignment. A very narrow final aperture
        // can leave the pilot without enough hits to size the downstream maps.
        let sparse=false;
        if(line.nodes[line.reference].kind==='slit' && !config.jj) {
            const hits=new Uint32Array(dataBounds)[4*maxMaps+1];
            if(hits<128) {
                sparse=true;
                const cmd=device.createCommandEncoder();
                surveyExit(cmd,Math.min(8192,Math.ceil(batch/Math.max(1,hits))),1,active);
                dataBounds=await submit(cmd,extent);
            }
        }
        if(config.jj) {
            const slit=line.nodes[config.jjIndex];
            const [x,z]=config.jj.map(v=>v/2000); // full µm to half mm
            const [cx,cz]=config.jjOffset||[0,0];
            slit.bounds=[cx-x,cx+x,cz-z,cz+z];
            let narrow=await survey();
            const initialHits=new Uint32Array(narrow)[4*maxMaps+1];
            sparse=initialHits<128;
            if(sparse) {
                // Use a small neighborhood for the range estimate if even a
                // million launches would give only a handful of samples.
                const opening=slit.bounds;
                const dx=Math.max(.01,x),dz=Math.max(.01,z);
                slit.bounds=[cx-dx,cx+dx,cz-dz,cz+dz];
                device.queue.writeBuffer(active.model,0,packLine(line,0,0,active.emitter));
                const cmd=device.createCommandEncoder();
                surveyExit(cmd,Math.ceil(batch/Math.max(1,initialHits)),1,active);
                narrow=await submit(cmd,extent);
                slit.bounds=opening;
                device.queue.writeBuffer(active.model,0,packLine(line,0,0,active.emitter));
            }
            if(new Uint32Array(narrow)[4*maxMaps+1]>=32) dataBounds=narrow;
        }
        ranges=mapLimits(config,line,new Uint32Array(dataBounds),sparse);
        quality=convergence(line);
        budget=safeUntil=target;
        words.fill(maxLaunches,8,domains);
        axes.forEach(([key],i)=>{
            const offset=key==='energy'?config.energies[0]:0;
            floats.set(domain(config,ranges,key,line).map(v=>v-offset),domains+4*i);
            // A monochromatic beam has no bandwidth to compare. Avoid
            // serializing every screen ray on one FP32 atomic in that case.
            if(key==='energy') floats[domains+4*i+2]=Number(line.weightFrom<line.count && active.bandwidth);
        });
        launches=new Uint32Array(line.count+2);
        device.queue.writeBuffer(maps,0,ranges);
        rays=batch;
        recolor(axis,band,false);
        return ranges;
    }
    // Full axes are already accumulated. Only an exact subrange needs
    // the original deterministic ray sequence, clipped per frozen map.
    function recolor(axis,band=null,replay=true) {
        limits=domain(config,ranges,axis,line);
        // Keep absolute physical bounds across optics edits when they still fit.
        selection=band && band[0]>=limits[0] && band[1]<=limits[1] ? band : null;
        const origin=axis==='energy'?config.energies[0]:0;
        floats.set(limits.map(v=>v-origin));
        floats[2]=!selection || selection[0]<=limits[0] ? -3e38 : selection[0]-origin;
        floats[3]=!selection || selection[1]>=limits[1] ? 3e38 : selection[1]-origin;
        words.set([axes.findIndex(([key])=>key===axis),0,Number(replay),Number(!!selection)],4);
        device.queue.writeBuffer(color,0,words);
        const next=device.createCommandEncoder();
        if(!replay) {
            next.clearBuffer(sums);
            next.clearBuffer(bins);
            next.clearBuffer(histogram);
        } else next.clearBuffer(histogram,histogram.size-4,4);
        if(selection && replay) next.clearBuffer(bins,0,6*mapBytes);
        const cached=replay && !selection;
        for(const s of streams) binPilot(next,batch/128,1,s);
        device.queue.submit([next.finish()]);
        colored=cached?rays:batch;
        lastStyle=null;
    }
    async function advance(n) {
        const replay=colored<rays;
        n=Math.min(n,(replay?rays:Math.min(budget,safeUntil))-colored);
        if(n<=0 || (!replay && quality.done)) return;
        words.set([colored,Number(replay)],5);
        device.queue.writeBuffer(color,0,words);
        const cmd=device.createCommandEncoder();
        for(const s of streams) refine(cmd,n/128,1,s);
        device.queue.submit([cmd.finish()]);
        colored+=n;
        if(!replay) rays+=n;
        await device.queue.onSubmittedWorkDone();
    }
    async function resolve(mode,sigma,intensity=false,monitors=null) {
        const all=intensity && !selection;
        const samples=all ? rays : colored;
        device.queue.writeBuffer(style,0,new Uint32Array([intensity,all,words[4],words[7]]));
        const key=[mode,mode==='fixed'?sigma:0,all,intensity].join('/');
        const schedule=new Float32Array(4*maxMaps);
        const width=mode==='raw'?0:mode==='fixed'?sigma:-1;
        const cmd=device.createCommandEncoder();
        const changed=[];
        for(const [k,m] of quality.maps.entries()) {
            if(m.skip) continue;
            const end=Math.min(samples,m.stop||maxLaunches);
            if(key===lastStyle && end===launches[k]) continue;
            schedule.set([k,width,Number(k>=line.weightFrom)],4*changed.length);
            changed.push(k);
            launches[k]=end;
            // Frozen maps keep their peak, total and atlas pixels.
            cmd.clearBuffer(stats,4*k,4);
            cmd.clearBuffer(stats,4*(maxMaps+k),4);
            cmd.clearBuffer(stats,4*(3*maxMaps+k*summaryWords),4*summaryWords);
        }
        lastStyle=key;
        if(changed.length) {
            device.queue.writeBuffer(jobs,0,schedule);
            tally(cmd,256,changed.length);
            gaussian(cmd,changed.length);
            blurX(cmd,512,changed.length);
            blurY(cmd,512,changed.length);
        }
        const data=await submit(cmd,stats);
        const accepted=new Uint32Array(data,4*maxMaps,line.count+2);
        const sigmas=new Float32Array(data,8*maxMaps,line.count+2);
        for(const k of changed) {
            const summary=new Uint32Array(data,4*(3*maxMaps+k*summaryWords),summaryWords);
            // A selected population may need more samples than the whole map.
            quality.observe(k,summary,rays,monitors?.has(k));
            const m=quality.maps[k];
            words[8+k]=m.stop||maxLaunches;
            const sums=new Float32Array(data,summary.byteOffset+4*(summaryWords-4),4);
            m.center=null;
            m.rms=null;
            if(m.visiblePower>0) {
                const mean=[sums[0]/m.visiblePower,sums[1]/m.visiblePower];
                m.center=mean.map((v,i)=>ranges[4*(maxMaps+k)+i]+ranges[4*k+i]*v);
                m.rms=mean.map((v,i)=>ranges[4*k+i]*Math.sqrt(Math.max(0,sums[2+i]/m.visiblePower-v*v)));
            }
        }
        // A bin cannot receive more than one hit per new ray. Bound its
        // existing count by its entire tile to protect 8-bit RGB sums.
        const peak=Math.max(...quality.maps.map(m=>m.stop?0:m.largestTile));
        safeUntil=rays+Math.max(0,Math.floor((target-peak)/128))*128;
        const distribution=new Uint32Array(data,stats.size,256);
        const selected=selection?new Uint32Array(data,stats.size+2048,1)[0]:
            distribution.reduce((total,n)=>total+n,0);
        return {rays,colored,samples,accepted,sigmas,launches:launches.slice(),
            quality:quality.maps,changed,peaks:new Float32Array(data,0,accepted.length),
            histogram:distribution,selected,transmitted:new Float32Array(data,stats.size+1024,256)};
    }
    // The atlas holds a row-major, packed 65536-bin tile for each footprint.
    // Only read back the requested screen, never a buffer of individual rays.
    async function screenHistogram() {
        const k=line.screen,bytes=65536*16;
        const copy=buffer(bytes,MAP_READ|COPY_DST);
        try {
            const cmd=device.createCommandEncoder();
            cmd.copyTextureToBuffer({texture,origin:[0,128*k,0]},
                {buffer:copy,bytesPerRow:512*16},[512,128]);
            device.queue.submit([cmd.finish()]);
            await copy.mapAsync(GPUMapMode.READ);
            const rgba=new Float32Array(copy.getMappedRange());
            const [x,z,width,height]=ranges.subarray(4*k,4*k+4);
            const [cx,cz]=ranges.subarray(4*(maxMaps+k));
            return {width,height,x_mm:[cx-x,cx+x],z_mm:[cz-z,cz+z],
                intensity:Array.from({length:width*height},(_,i)=>rgba[4*i+3])};
        } finally {copy.destroy();}
    }
    const {paths,magnet,cdf,model,rayColors}=streams[0];
    return {reset,recolor,advance,resolve,screenHistogram,streams,paths,magnet,bessel,cdf,get counts(){return counts;},texture,stats,maps,model,style,rayColors,trace,
        get optical(){return optical;},
        get done(){return quality?.done || rays>=Math.min(budget,safeUntil);},
        get canExtend(){return rays===budget && !quality.done && budget<maxLaunches && rays<safeUntil;},
        extend(){if(this.canExtend) budget*=4;},
        get converged(){return quality?.done;},
        get line(){return line;},get rays(){return rays;},get remaining(){return rays-colored;},
        get limits(){return limits;},get selection(){return selection;}};
}
