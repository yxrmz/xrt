import {tickStep} from './plot.js';
import {colors} from './palette.js';
import {materialColors} from './diagrams.js';

function materialName({role,name,pair}) {
    if (role==='vacuum') return name;
    if (pair) return `${name} · ${role==='top' ? 'Top' : 'Bottom'} · Pair ${pair}`;
    return name+' · '+({substrate:'Substrate',bottom:'Coating',zone:'Zone'})[role];
}

const pretty = n => String(+n.toPrecision(4));
// Keep neighbouring tick labels distinct even far from the origin.
const coordinate = (v,step) => String(+v.toPrecision(Math.min(15,
    Math.max(4,2+Math.ceil(Math.log10(Math.abs(v)/step))))));

export function fieldPlot(ui,request) {
    const canvas = ui('fieldCanvas'), ctx = canvas.getContext('2d');
    const raster = document.createElement('canvas');
    let field, bounds, min, max, palette;

    function paint(data,latest=true) {
        field = data;
        if (!view && latest) home = null;
        const {values,z,kind} = data;
        min = 0;
        max = -Infinity;
        for (const v of values) {
            min = Math.min(min,v);
            max = Math.max(max,v);
        }
        if (kind==='Phase') { min = -Math.PI; max = Math.PI; }
        if (max<=min) max = min+1;
        palette = colors({colormap:ui('fieldColors').value});
        if (raster.width!==values.length/z.length) raster.width = values.length/z.length;
        if (raster.height!==z.length) raster.height = z.length;
        const tile = raster.getContext('2d');
        const pixels = tile.createImageData(raster.width,raster.height);
        const rgba = new Uint32Array(pixels.data.buffer), lut = new Uint32Array(palette.buffer);
        for (let i=0; i<values.length; i++)
            rgba[i] = lut[Math.max(0,Math.min(255,Math.round(255*(values[i]-min)/(max-min))))];
        tile.putImageData(pixels,0,0);
        canvas.setAttribute('aria-label',`${data.label} by depth in nm, ranging from ${pretty(min)} to ${pretty(max)}`);
        draw();
        inspect(hover);
    }
    function drawMaterials(xp,yp,strip) {
        const {lo,hi,xRange:[x0,x1],regions} = field;
        const {left} = bounds;
        ctx.save();
        ctx.font = '600 11px "Segoe UI", sans-serif';
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'center';
        for (const region of regions) {
            const {role,name} = region;
            const start = yp(Math.max(lo,region.lo)), end = yp(Math.min(hi,region.hi));
            const y = (start+end)/2, color = materialColors[role] ?? '#edf3f7';
            if (strip) {
                ctx.fillStyle = color;
                ctx.fillRect(left-strip,start,strip-3,end-start);
                if (end-start<13) continue;
                ctx.fillStyle = role==='bottom' ? 'white' : '#102939';
                const x = left-(strip+3)/2;
                const subtitle = role==='substrate' && end-start>=30;
                ctx.fillText(name,x,y-(subtitle ? 7 : 0),strip-8);
                if (subtitle) ctx.fillText('Substrate',x,y+7,strip-8);
                continue;
            }
            if (end-start<18) continue;
            // A grating can have different materials at the same depth.
            // Keep each label inside its visible part of the unit cell.
            for (let j=Math.floor(x0); j<x1; j++) {
                const x = xp(Math.max(x0,j+region.left))+4;
                const stop = xp(Math.min(x1,j+region.right))-4;
                const full = role==='substrate' ? materialName(region) : name;
                const text = ctx.measureText(full).width+17<=stop-x ? full : name;
                const w = Math.ceil(ctx.measureText(text).width)+17;
                if (w>stop-x) continue;
                ctx.fillStyle = '#102939de';
                ctx.fillRect(x,y-8,w,16);
                ctx.fillStyle = color;
                ctx.fillRect(x+4,y-4,4,8);
                ctx.fillStyle = 'white';
                ctx.fillText(text,x+(w+6)/2,y);
            }
        }
        ctx.restore();
    }
    function draw() {
        const w = canvas.clientWidth, h = canvas.clientHeight;
        if (!w || !h || !field) return;
        const {lo,hi,edges,width,periods=1,label,xRange:[x0,x1]} = field;
        const ratio = window.devicePixelRatio || 1;
        // Keep the backing stores allocated across successive pan frames.
        if (canvas.width!==Math.round(w*ratio)) canvas.width = Math.round(w*ratio);
        if (canvas.height!==Math.round(h*ratio)) canvas.height = Math.round(h*ratio);
        ctx.setTransform(ratio,0,0,ratio,0,0);
        ctx.clearRect(0,0,w,h);
        ctx.font = '12px "Segoe UI", sans-serif';
        ctx.fillStyle = '#476072';
        const interfaces = ui('fieldEdges').checked && Boolean(field.regions);
        const strip = interfaces && !width ? (w<450 ? 48 : 68) : 0;
        const ticks = w<450 ? 64 : 78;
        const left = ticks+strip, right = w-(w<450 ? 84 : 99);
        const top = 24, bottom = h-(width ? 44 : 10), span = right-left;
        bounds = {left,right,top,bottom,ticks};
        const xp = x => left+span*(x-x0)/(x1-x0), yp = z => top+(bottom-top)*(z-lo)/(hi-lo);
        ctx.textAlign = 'right';
        ctx.fillText(label,w-2,14);
        ctx.textAlign = 'left';
        ctx.fillText('Depth (nm)',0,14);
        ctx.imageSmoothingEnabled = false;
        ctx.save();
        ctx.beginPath();
        ctx.rect(left,top,span,bottom-top);
        ctx.clip();
        const tiles = width ? Math.max(1,x1-x0) : 1;
        const tileWidth = span/tiles;
        for (let j=0; j<tiles; j++)
            ctx.drawImage(raster,left+j*tileWidth,top,tileWidth,bottom-top);
        if (interfaces) {
            ctx.beginPath();
            let visible = 0;
            for (let j=Math.floor(x0); j<x1; j++) for (const [a,z,b,end] of edges) {
                if (Math.max(z,end)<lo || Math.min(z,end)>hi || j+b<x0 || j+a>x1) continue;
                ctx.moveTo(xp(j+a),yp(z));
                ctx.lineTo(xp(j+b),yp(end));
                visible++;
            }
            // Let the field remain visible through closely spaced bilayers.
            const dense = visible>(bottom-top)/5;
            ctx.strokeStyle = dense ? '#16293438' : '#16293488';
            ctx.lineWidth = 1.6;
            ctx.stroke();
            ctx.strokeStyle = dense ? '#ffffff55' : '#ffffffbb';
            ctx.lineWidth = .8;
            ctx.stroke();
        }
        ctx.restore();
        if (interfaces) drawMaterials(xp,yp,strip);
        ctx.textAlign = 'right';
        const step = tickStep(hi-lo,(bottom-top)/42);
        const first = Math.ceil(lo/step-1e-9);
        for (let i=0; i<32 && (first+i)*step<=hi+step*1e-9; i++) {
            const v = (first+i)*step;
            ctx.fillText(coordinate(v,step),ticks-7,yp(v)+4,ticks-8);
        }
        if (width) {
            ctx.textAlign = 'center';
            const unit = width/periods;
            const dx = tickStep((x1-x0)*unit,Math.max(2,span/73));
            const firstX = Math.ceil(x0*unit/dx-1e-9);
            for (let i=firstX; i*dx<=x1*unit+dx*1e-9; i++)
                ctx.fillText(coordinate(i*dx,dx),xp(i*dx/unit),bottom+16,dx*span/((x1-x0)*unit)-4);
            ctx.fillText(field.xUnit==='x/d' ? 'Position in lattice spacings (x/d)' : 'Position along period (nm)',
                         xp((x0+x1)/2),h-5,span+48);
        }
        for (let i=0; i<256; i++) {
            ctx.fillStyle = `rgb(${palette[4*i]},${palette[4*i+1]},${palette[4*i+2]})`;
            ctx.fillRect(right+14,bottom-(i+1)*(bottom-top)/256,12,(bottom-top)/256+1);
        }
        ctx.textAlign = 'left';
        ctx.fillStyle = '#476072';
        for (let j=0; j<=4; j++) ctx.fillText(pretty(max-(max-min)*j/4),
            right+31,top+(bottom-top)*j/4+4,w-right-31);
    }
    const reset = ui('fieldReset'), selection = ui('fieldSelection'), depth = ui('fieldDepth');
    let home, view, drag, hover, pan;
    const pointers = new Map();
    function clear(keepDepth=false) {
        if (home && !keepDepth) depth.value = home.input;
        home = view = drag = pan = hover = null;
        pointers.clear();
        canvas.style.cursor = '';
        selection.hidden = reset.disabled = true;
    }
    function restore() {
        if (!home) return;
        clear();
        request();
    }
    reset.onclick = canvas.ondblclick = restore;
    function current() {
        return view ?? home ?? {limits:[field.lo,field.hi],xRange:field.xRange};
    }
    function zoom(limits,xRange) {
        const same = other => limits.every((v,i) => v===other.limits[i]) &&
            xRange.every((v,i) => v===other.xRange[i]);
        if (same(current())) return;
        home ??= {...current(),input:depth.value};
        // A drag can cross the initial view without ending the gesture.
        view = same(home) ? null : {limits,xRange};
        depth.value = view ? limits.map(z => +z.toPrecision(12)).join(', ') : home.input;
        reset.disabled = !view;
        request();
    }
    function point(event) {
        // The material strip is part of the depth-only interaction area.
        const {ticks:left,right,top,bottom} = bounds;
        const x = (event.offsetX-left)/(right-left), y = (event.offsetY-top)/(bottom-top);
        return {x,y,inside:x>=0 && x<1 && y>=0 && y<1};
    }
    function inspect(p) {
        hover = p;
        if (!p?.inside) { ui('fieldValue').textContent = ''; return; }
        const {x,y} = p;
        const [x0,x1] = field.xRange;
        const row = Math.floor(y*raster.height), dx = Math.min(1,x1-x0)/raster.width;
        const col = Math.floor(x*(x1-x0)/dx);
        const v = field.values[row*raster.width+col%raster.width];
        const unit = field.width/(field.periods ?? 1);
        const centre = x0+(col+.5)*dx, z = field.z[row], local = centre-Math.floor(centre);
        const region = field.regions?.find(r => z>=r.lo && z<r.hi && local>=r.left && local<r.right);
        const material = region ? materialName(region)+' · ' : '';
        const position = field.width ? coordinate(centre*unit,dx*unit)+
            ' '+(field.xUnit ?? 'nm')+' · ' : '';
        ui('fieldValue').textContent = `${material}${position}z = ${coordinate(z,field.dz)} nm · ${v.toPrecision(6)}`;
    }
    // Keep the sample under the initial pointer (or pinch centre) under
    // the moving pointer. Use requested bounds, even if rendering lags.
    function navigate(origin,from,to,scale) {
        const base = home ?? origin;
        function move([a,b],[lo,hi],start,end,range) {
            const span = b-a, full = hi-lo;
            const size = span*scale>=full*(1-1e-12) ? full : Math.max(full*1e-7,span*scale);
            if (size===span && start===end) return [a,b];
            const left = a+(start-end)*span+end*(span-size);
            if (range) {
                if (size>=range[1]-range[0]) return range;
                if (left<=range[0]) return [range[0],range[0]+size];
                if (left+size>=range[1]) return [range[1]-size,range[1]];
            }
            return [left,left+size];
        }
        // Only crystals require a finite depth domain. Keep ordinary wheel
        // zoom bounded until the user pans outside the initial view.
        const within = origin.limits[0]>=base.limits[0] && origin.limits[1]<=base.limits[1];
        const depthRange = !pan && within ? base.limits : field.depthRange;
        zoom(move(origin.limits,base.limits,from.y,to.y,depthRange),
             field.width ? move(origin.xRange,base.xRange,from.x,to.x,base.xRange) : origin.xRange);
    }
    canvas.addEventListener('wheel',event => {
        if (!bounds || drag || pan || event.ctrlKey || !event.deltaY) return;
        const p = point(event);
        if (!p.inside) return;
        event.preventDefault();
        const delta = event.deltaY*(event.deltaMode===1 ? 16 : event.deltaMode===2 ? 300 : 1);
        const scale = Math.exp(Math.max(-1,Math.min(1,delta*.003)));
        navigate(current(),p,p,scale);
    },{passive:false});
    function gesture() {
        const [a,b] = pointers.values();
        if (!b) return {...a,distance:1};
        const {ticks,right,top,bottom} = bounds;
        const distance = Math.hypot((a.x-b.x)*(right-ticks),(a.y-b.y)*(bottom-top));
        return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,distance:Math.max(1,distance)};
    }
    // Re-anchor when a finger joins or leaves, so a pinch can continue
    // directly into a one-finger pan without jumping.
    function anchor() {
        pan = pointers.size ? {origin:current(),from:gesture()} : null;
        canvas.style.cursor = pan ? 'grabbing' : '';
    }
    canvas.onpointerdown = event => {
        const touch = event.pointerType==='touch';
        if (!bounds || event.button!==0 || drag) return;
        if (pan) {
            if (!touch || event.isPrimary || pointers.size>=2) return;
        } else if (!event.isPrimary) return;
        const p = point(event);
        if (!p.inside) return;
        inspect(p);
        if (touch || event.shiftKey) {
            pointers.set(event.pointerId,p);
            anchor();
        } else drag = {...p,id:event.pointerId};
        canvas.setPointerCapture(event.pointerId);
    };
    function rectangle(p) {
        const {ticks:left,right,top,bottom} = bounds;
        p.x = Math.max(0,Math.min(1,p.x));
        p.y = Math.max(0,Math.min(1,p.y));
        const horizontal = field.width && Math.abs(p.x-drag.x)*(right-left)>=5;
        const vertical = Math.abs(p.y-drag.y)*(bottom-top)>=5;
        const x = horizontal ? [Math.min(p.x,drag.x),Math.max(p.x,drag.x)] : [0,1];
        const y = vertical ? [Math.min(p.y,drag.y),Math.max(p.y,drag.y)] : [0,1];
        selection.hidden = !horizontal && !vertical;
        Object.assign(selection.style,{left:left+x[0]*(right-left)+'px',top:top+y[0]*(bottom-top)+'px',
            width:(x[1]-x[0])*(right-left)+'px',height:(y[1]-y[0])*(bottom-top)+'px'});
        return {x,y};
    }
    function movePointer(event) {
        if (!bounds) return;
        const p = point(event);
        if (pan) {
            if (!pointers.has(event.pointerId)) return;
            pointers.set(event.pointerId,p);
            const to = gesture();
            navigate(pan.origin,pan.from,to,pan.from.distance/to.distance);
        } else if (drag?.id===event.pointerId) rectangle(p);
        else canvas.style.cursor = event.shiftKey ? 'grab' : '';
        inspect(p);
    }
    canvas.onpointermove = movePointer;
    canvas.onpointerup = event => {
        if (pointers.has(event.pointerId)) {
            movePointer(event);
            pointers.delete(event.pointerId);
            anchor();
            return;
        }
        if (drag?.id!==event.pointerId) return;
        const {x,y} = rectangle(point(event));
        drag = null;
        if (selection.hidden) return;
        selection.hidden = true;
        const window = current(), base = home ?? window;
        function crop([a,b],[lo,hi],[l,r]) {
            if ((r-l)*(b-a)<(hi-lo)*1e-7) return [a,b];
            return [a+l*(b-a),Math.min(b,a+r*(b-a))];
        }
        zoom(crop(window.limits,base.limits,y),crop(window.xRange,base.xRange,x));
    };
    canvas.onpointercancel = canvas.onlostpointercapture = event => {
        if (pointers.delete(event.pointerId)) anchor();
        if (drag?.id===event.pointerId) {
            drag = null;
            selection.hidden = true;
        }
    };
    canvas.onpointerleave = () => inspect(null);
    new ResizeObserver(draw).observe(canvas);
    ui('fieldColors').onchange = () => { if (field) paint(field,false); };
    ui('fieldEdges').onchange = draw;
    function simulation(link) {
        // Keep the reset extent separate from the current panned window.
        if (!link.reading) {
            link.value('fieldDepth',home?.input ?? depth.value);
            if (view) link.list('fieldZoom',8,[...view.limits,...view.xRange,...home.limits,...home.xRange]);
            return;
        }
        link.control(depth);
        const bounds = link.list('fieldZoom',8);
        if (!bounds) return;
        const [a,b,c,d,e,f,g,h] = bounds;
        if (!(a<b && c<d && e<f && g<h && g<=c && d<=h)) throw Error('Invalid field zoom.');
        home = {input:depth.value,limits:[e,f],xRange:[g,h]};
        view = {limits:[a,b],xRange:[c,d]};
        depth.value = view.limits.map(z => +z.toPrecision(12)).join(', ');
        reset.disabled = false;
    }
    return {paint,clear,simulation,get view() { return view; }};
}
