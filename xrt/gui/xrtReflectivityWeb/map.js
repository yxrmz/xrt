import {colors, defaultMap, names} from './palette.js';
import {home, cameraFor, drawGrid, drawSoftware} from './surface.js';
import {channels, formatSample as format, superscript, tickStep} from './plot.js';
import {scanAngle} from './angleUnits.js';

const clamp = (n, low, high) => Math.min(high, Math.max(low, n));

export function limits({x,y}) {
    return {start:x[0],stop:x.at(-1),angleStart:y[0],angleStop:y.at(-1)};
}

// Limits specify the first and last sample centres, half a cell in
// from the edges of the displayed texture.
const fraction = (t,n) => clamp((t*n-.5)/(n-1),0,1);

// Keep the point under the pointer fixed until an original edge is reached.
// Keep adjacent samples representable even after repeated wheel gestures.
export function zoomAxis(a,b,lo,hi,anchor,scale,count) {
    const min = Math.max(1,Math.abs(lo),Math.abs(hi))*Number.EPSILON*count*4;
    const span = Math.max(min,(b-a)*scale);
    if (span>=(hi-lo)*(1-1e-12)) return [lo,hi];
    const start = clamp(a+anchor*((b-a)-span),lo,hi-span);
    return [start,Math.min(hi,start+span)];
}

// A provisional crop uses integer sample indices for both the texture
// and the 3D mesh. The replacement grid uses the exact requested limits.
export function previewAxis(values,a,b) {
    const last = values.length-1, factor = last/(values[last]-values[0]);
    const start = clamp(Math.round((a-values[0])*factor),0,last-1);
    return [start,clamp(Math.round((b-values[0])*factor),start+1,last)];
}

// Only the axes, color key and crosshair live on the 2D overlay. The
// transferred canvas is presented by the worker without copying pixels.
export function heatmap(ui, worker, refine, onProbe) {
    const canvas = ui('axes'), ctx = canvas.getContext('2d');
    const gpu = ui('gpuMap'), cpu = ui('cpuMap');
    if (gpu.transferControlToOffscreen) {
        const surface = gpu.transferControlToOffscreen();
        worker.postMessage({canvas: surface}, [surface]);
    }
    let scan, view, image, bounds, zoom, cursor, drag, sample, pickTimer;
    let original, target, hover, selection;
    let surface = false, camera = home(), heights, frameRequest;
    const pointers = new Map();
    const flatLabel = canvas.getAttribute('aria-label');
    const selector = ui('colormap');
    const selected = {intensity: defaultMap(false), phase: defaultMap(true)};
    const quantity = () => document.querySelector('[name=quantity]:checked').value;
    for (const name of names) selector.add(new Option(name, name));
    selector.onchange = () => { selected[quantity()] = selector.value; };

    function options() {
        surface = document.querySelector('[name=projection]:checked').value === 'surface';
        ui('map').classList.toggle('surface', surface);
        ui('grid').hidden = ui('cameraTools').hidden = !surface;
        ui('readout').hidden = surface;
        ui('mapProbeHint').textContent = surface ? 'Select a point in 2D' : 'Click a point above or use the arrow keys';
        canvas.setAttribute('aria-label', surface ?
            '3D surface. Drag or use arrow keys to rotate. Use plus and minus to zoom.' : flatLabel);
        const phase = quantity() === 'phase';
        const colormap = selected[quantity()];
        selector.value = colormap;
        const rgba = colors({colormap});
        const stops = Array.from({length: 17}, (_, i) => {
            const j = 4 * Math.round(i * 255 / 16);
            return `rgb(${rgba[j]},${rgba[j+1]},${rgba[j+2]})`;
        });
        selector.style.setProperty('--ramp', `linear-gradient(to right,${stops.join(',')})`);
        const pol = ui('polarization');
        pol.options[2].disabled = phase;
        if (phase && pol.value === '2') pol.value = '0';
        ui('log').disabled = phase;
        const decades = !phase && ui('log').checked ? Number(ui('decades').value) : 0;
        ui('floorLabel').hidden = !decades;
        ui('title').textContent = scan?.transmit ? (phase ? 'Transmission phase' : 'Transmittance') :
            phase ? 'Reflection phase' : 'Reflectivity';
        return {phase, polarization: Number(pol.value), decades, colormap};
    }

    function paintCPU(view) {
        const {x, y, fields} = scan;
        const {phase, polarization, decades} = view;
        heights = surface ? new Float32Array(x.length * y.length) : null;
        const pixels = surface ? null : new ImageData(x.length, y.length);
        const palette = colors(view);
        for (let row = 0; row < y.length; ++row) {
            for (let col = 0; col < x.length; ++col) {
                const i = 4 * (row * x.length + col);
                const offset = polarization === 1 ? i + 2 : i;
                const a = fields[offset], b = fields[offset + 1];
                let value = a * a + b * b;
                if (phase) value = 0.5 + Math.atan2(b, a) / (2 * Math.PI);
                else {
                    if (polarization === 2) value = (value + fields[i+2]**2 + fields[i+3]**2) / 2;
                    if (decades) value = 1 + Math.log10(value) / decades;
                }
                if (surface) {
                    heights[i / 4] = clamp(value, 0, 1);
                    continue;
                }
                const color = 4 * Math.round(255 * clamp(value, 0, 1));
                const dest = 4 * ((y.length - row - 1) * x.length + col);
                pixels.data.set(palette.subarray(color, color + 4), dest);
            }
        }
        if (surface) return;
        cpu.width = x.length;
        cpu.height = y.length;
        cpu.getContext('2d').putImageData(pixels, 0, 0);
    }

    function readout() {
        for (const key of ['s', 'p', 'mean']) ui(key + 'Value').textContent = '';
        if (!cursor) {
            ui('position').textContent = 'Move over the map to inspect a cell';
            return;
        }
        const {x,y} = scan;
        const unit = scanAngle('map',scan.offset);
        ui('position').textContent = `${format(x[cursor.col],x[1]-x[0])} eV · ` +
            format(unit.display(y[cursor.row]),unit.display(y[1]-y[0])) + unit.suffix;
        if (!sample) return;
        if (sample.error || !Number.isFinite(sample.fields[0])) {
            ui('position').textContent += ' · ' + (sample.error || 'Unconverged');
            return;
        }
        const values = channels(sample.fields, view.phase);
        for (const key of ['s', 'p', 'mean']) {
            if (key === 'mean' && view.phase) continue;
            const v = values[key][0];
            ui(key + 'Value').textContent = (key === 'mean' ? 'avg' : key) + ' ' +
                (view.phase ? v.toFixed(3) + '°' : v.toPrecision(5));
        }
    }

    function draw() {
        const w = canvas.clientWidth, h = canvas.clientHeight;
        if (!scan || !w || !h) return;
        const ratio = window.devicePixelRatio || 1;
        canvas.width = Math.round(w * ratio);
        canvas.height = Math.round(h * ratio);
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        const angle = scanAngle('map',scan.offset);
        const yTicks = angle.values(scan.y);
        if (surface) {
            const width = w - (w < 460 ? 49 : 66);
            const frame = cameraFor(camera, zoom, width, h,
                scan.fields ? 1 : clamp(ratio, 1.6, 2));
            Object.assign(ui('viewport').style, {left:'0', top:'0', width:width+'px', height:h+'px'});
            Object.assign(image.style, {left:'0', top:'0', width:'100%', height:'100%'});
            ui('grid').style.width = width + 'px';
            drawGrid(ui('grid'), frame, width, h, scan.x, yTicks, view, scan.offset, angle.label);
            if (scan.fields) drawSoftware(cpu, frame, view, heights, scan.x.length);
            else worker.postMessage({type:'draw', id:scan.id, view:{...view, camera:frame}});
            colorBar(w, width, 27, h - 38);
            return;
        }
        const left = w < 460 ? 46 : 64, top = 15, right = w - (w < 460 ? 53 : 68), bottom = h - 51;
        const width = right - left, height = bottom - top;
        bounds = {left, top, width, height, bottom};
        const {x, y} = scan;
        const {c0, c1, r0, r1} = zoom;
        const cols = c1 - c0 + 1, rows = r1 - r0 + 1;
        Object.assign(ui('viewport').style, {left: left+'px', top: top+'px', width: width+'px', height: height+'px'});
        // Give immediate feedback while the finer grid is in flight.
        Object.assign(image.style, {
            width: (100 * x.length / cols) + '%', height: (100 * y.length / rows) + '%',
            left: (-100 * c0 / cols) + '%', top: (-100 * (y.length - 1 - r1) / rows) + '%'
        });
        const px = i => left + width * (i - c0 + 0.5) / cols;
        const py = j => bottom - height * (j - r0 + 0.5) / rows;
        ctx.font = '12px "Segoe UI", sans-serif';
        ctx.fillStyle = '#476072';
        ctx.strokeStyle = '#758b99';
        function ticks(values, lo, hi, count, pixel, horizontal) {
            const delta = values[hi] - values[lo];
            const step = tickStep(delta, count);
            const first = Math.ceil(values[lo] / step - 1e-9);
            ctx.textAlign = horizontal ? 'center' : 'right';
            for (let i = 0; i <= count + 1; ++i) {
                const v = (first + i) * step;
                if (v > values[hi] + step * 1e-8) break;
                const p = pixel(lo + (hi - lo) * (v - values[lo]) / delta);
                ctx.beginPath();
                if (horizontal) {
                    ctx.moveTo(p, bottom); ctx.lineTo(p, bottom + 4);
                    ctx.fillText(format(v,step), p, bottom + 19, width/count-3);
                } else {
                    ctx.moveTo(left, p); ctx.lineTo(left - 4, p);
                    ctx.fillText(format(v,step), left - 8, p + 4,left-21);
                }
                ctx.stroke();
            }
        }
        ticks(x, c0, c1, Math.max(2, width / 75), px, true);
        ticks(yTicks, r0, r1, Math.max(2, height / 46), py, false);
        ctx.textAlign = 'center';
        ctx.font = '13px "Segoe UI", sans-serif';
        ctx.fillText('Photon energy (eV)', left + width / 2, h - 9);
        ctx.save();
        ctx.translate(12, top + height / 2);
        ctx.rotate(-Math.PI / 2);
        ctx.fillText((scan.offset ? 'Bragg offset Δθ' : 'Grazing angle') + ` (${angle.label})`, 0, 0);
        ctx.restore();
        colorBar(w, right, top, bottom);
        if (cursor) drawCursor(px, py, left, top, right, bottom);
        if (selection && ui('showField').checked) {
            const {col,row} = selectedCell();
            if (col>=c0 && col<=c1 && row>=r0 && row<=r1) {
                ctx.beginPath();
                ctx.arc(px(col),py(row),6,0,2*Math.PI);
                ctx.lineWidth = 5;
                ctx.strokeStyle = '#102939';
                ctx.stroke();
                ctx.lineWidth = 2.5;
                ctx.strokeStyle = 'white';
                ctx.stroke();
            }
        }
    }
    function colorBar(w, right, top, bottom) {
        const height = bottom - top;
        const bar = right + (w < 460 ? 8 : 16);
        const gradient = ctx.createLinearGradient(0, bottom, 0, top);
        const palette = colors(view);
        for (let i = 0; i < 256; ++i) {
            gradient.addColorStop(i / 255, `rgb(${palette[4*i]},${palette[4*i+1]},${palette[4*i+2]})`);
        }
        ctx.fillStyle = gradient;
        ctx.fillRect(bar, top, 12, height);
        ctx.fillStyle = '#476072';
        ctx.font = '12px "Segoe UI", sans-serif';
        ctx.textAlign = 'left';
        const n = view.decades ? view.decades / 2 : 4;
        for (let i = 0; i <= n; ++i) {
            const t = i / n;
            const label = view.phase ? (360 * t - 180) + '°' :
                view.decades ? '10' + superscript(2 * (i - n)) : String(t);
            ctx.fillText(label, bar + 16, bottom - t * height + 4);
        }
    }
    function drawCursor(px, py, left, top, right, bottom) {
        const cx = px(cursor.col), cy = py(cursor.row);
        ctx.beginPath();
        ctx.moveTo(cx, top); ctx.lineTo(cx, bottom);
        ctx.moveTo(left, cy); ctx.lineTo(right, cy);
        ctx.strokeStyle = '#10344699';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.strokeStyle = '#ffffffee';
        ctx.lineWidth = 1;
        ctx.stroke();
        if (drag) {
            ctx.fillStyle = '#ffffff33';
            const x = left+drag.u*bounds.width, y = bottom-drag.v*bounds.height;
            const w = (drag.end.u-drag.u)*bounds.width, h = (drag.v-drag.end.v)*bounds.height;
            ctx.fillRect(x,y,w,h);
            ctx.strokeRect(x,y,w,h);
        }
    }

    // Hover inspects the intensity. Only an explicit selection moves the
    // field probe. Store physical coordinates across grid refinements.
    function selectedCell() {
        const nearest = (axis,value) => Math.round((value-axis[0])/(axis.at(-1)-axis[0])*(axis.length-1));
        return {col:nearest(scan.x,selection.energy),row:nearest(scan.y,selection.angle)};
    }
    function selectCell(col,row) {
        selection = {energy:scan.x[col],angle:scan.y[row]};
        onProbe(selection,{x:scan.x, y:scan.y, bounds:limits(original)});
    }
    function inspectSelection() {
        if (!selection || surface || drag || !ui('showField').checked) return;
        const {col,row} = selectedCell();
        if (col>=zoom.c0 && col<=zoom.c1 && row>=zoom.r0 && row<=zoom.r1) pick(col,row);
    }
    function pick(col, row) {
        const index = row * scan.x.length + col;
        if (index === cursor?.index) { if (drag) draw(); return; }
        cursor = {col, row, index};
        sample = null;
        clearTimeout(pickTimer);
        if (scan.fields) sample = {fields: scan.fields.subarray(4 * index, 4 * index + 4)};
        else pickTimer = setTimeout(() => worker.postMessage({type:'pick', id:scan.id, index}), 35);
        readout();
        draw();
    }
    function inspect(e) {
        if (!scan || !bounds) return;
        const {left, bottom, width, height} = bounds;
        const {c0, c1, r0, r1} = zoom;
        const u = (e.offsetX - left) / width, v = (bottom - e.offsetY) / height;
        if (!drag && (u < 0 || v < 0 || u > 1 || v > 1)) {
            hover = null;
            return;
        }
        const point = {u:clamp(u,0,1),v:clamp(v,0,1)};
        hover = point;
        if (drag) drag.end = point;
        pick(clamp(c0 + Math.floor(u * (c1 - c0 + 1)), c0, c1),
             clamp(r0 + Math.floor(v * (r1 - r0 + 1)), r0, r1));
        return point;
    }
    function changeRange(range) {
        const full = limits(original);
        const restore = Object.keys(full).every(key => range[key]===full[key]);
        if (restore && !target) return;
        const narrow = (a,b,n) => (b-a)/(n-1)<=Number.EPSILON*Math.max(1,Math.abs(a),Math.abs(b));
        if (narrow(range.start,range.stop,scan.x.length) ||
            narrow(range.angleStart,range.angleStop,scan.y.length)) return;
        target = restore ? null : range;
        ui('unzoom').hidden = restore;
        clearTimeout(pickTimer);
        cursor = sample = drag = null;
        const {start,stop,angleStart,angleStop} = range;
        const wider = start<scan.x[0] || stop>scan.x.at(-1) ||
            angleStart<scan.y[0] || angleStop>scan.y.at(-1);
        if (wider) scan = original;
        const [c0,c1] = previewAxis(scan.x,start,stop);
        const [r0,r1] = previewAxis(scan.y,angleStart,angleStop);
        zoom = {c0,c1,r0,r1};
        refine(range,restore);
        if (wider && scan.fields) paintCPU(view);
        if (wider && !scan.fields && !surface && !restore)
            worker.postMessage({id:scan.id,type:'draw',view});
        if (!surface) readout();
        draw();
    }
    function redraw() {
        if (frameRequest) return;
        frameRequest = requestAnimationFrame(() => { frameRequest = null; draw(); });
    }
    function rotate(dx, dy) {
        camera.yaw = (camera.yaw + dx) % 360;
        camera.elevation = clamp(camera.elevation + dy, 5, 88);
        redraw();
    }
    function magnify(factor) {
        camera.zoom = clamp(camera.zoom * factor, 0.5, 4);
        redraw();
    }
    function resetCamera() {
        camera = home();
        ui('height').value = '100';
        ui('heightValue').value = '100%';
        redraw();
    }
    ui('height').oninput = () => {
        camera.height = ui('height').valueAsNumber / 100;
        ui('heightValue').value = ui('height').value + '%';
        redraw();
    };
    ui('home').onclick = resetCamera;
    canvas.onwheel = e => {
        if (!scan || drag || !e.deltaY) return;
        if (!surface) {
            if (e.ctrlKey || !bounds) return;
            const u = (e.offsetX-bounds.left)/bounds.width, v = (bounds.bottom-e.offsetY)/bounds.height;
            if (u<0 || v<0 || u>1 || v>1) return;
            e.preventDefault();
            hover = {u,v};
            const scale = Math.exp(clamp(e.deltaY*(e.deltaMode===1 ? .048 : e.deltaMode===2 ? .9 : .003),-1,1));
            const full = limits(original), from = target ?? full;
            const [start,stop] = zoomAxis(from.start,from.stop,full.start,full.stop,
                fraction(u,scan.x.length),scale,scan.x.length);
            const [angleStart,angleStop] = zoomAxis(from.angleStart,from.angleStop,
                full.angleStart,full.angleStop,fraction(v,scan.y.length),scale,scan.y.length);
            changeRange({start,stop,angleStart,angleStop});
            return;
        }
        e.preventDefault();
        magnify(Math.exp(clamp(-e.deltaY * (e.deltaMode ? 0.04 : 0.0015), -0.3, 0.3)));
    };
    canvas.onpointermove = e => {
        if (!surface) return inspect(e);
        const last = pointers.get(e.pointerId);
        if (!last) return;
        if (pointers.size === 2) {
            const other = [...pointers.values()].find(p => p !== last);
            const distance = p => Math.hypot(p.clientX - other.clientX, p.clientY - other.clientY);
            magnify(distance(e) / Math.max(1, distance(last)));
        } else {
            rotate((e.clientX - last.clientX) * 0.4, (e.clientY - last.clientY) * 0.3);
        }
        pointers.set(e.pointerId, e);
    };
    canvas.onpointerdown = e => {
        if (!scan) return;
        if (surface) {
            if (pointers.size >= 2) return;
            pointers.set(e.pointerId, e);
            canvas.setPointerCapture(e.pointerId);
            return;
        }
        if (!e.isPrimary || e.button!==0) return;
        const point = inspect(e);
        if (!point) return;
        drag = {...point,end:point,id:e.pointerId};
        canvas.setPointerCapture(e.pointerId);
    };
    canvas.onpointerup = e => {
        if (surface) { pointers.delete(e.pointerId); return; }
        if (drag?.id!==e.pointerId) return;
        inspect(e);
        const {u,v,end} = drag;
        drag = null;
        const dx = Math.abs(u-end.u)*bounds.width, dy = Math.abs(v-end.v)*bounds.height;
        if (dx>=5 && dy>=5) {
            const from = target ?? limits(original);
            const x = t => Math.min(from.stop,from.start+fraction(t,scan.x.length)*(from.stop-from.start));
            const y = t => Math.min(from.angleStop,from.angleStart+fraction(t,scan.y.length)*(from.angleStop-from.angleStart));
            changeRange({start:x(Math.min(u,end.u)),stop:x(Math.max(u,end.u)),
                         angleStart:y(Math.min(v,end.v)),angleStop:y(Math.max(v,end.v))});
        } else if (dx<5 && dy<5) selectCell(cursor.col,cursor.row);
        draw();
    };
    canvas.onlostpointercapture = e => pointers.delete(e.pointerId);
    canvas.onpointerleave = () => { hover = null; inspectSelection(); };
    canvas.onpointercancel = () => { pointers.clear(); drag = null; draw(); };
    canvas.ondblclick = () => surface ? resetCamera() : ui('unzoom').click();
    ui('unzoom').onclick = () => {
        if (scan) changeRange(limits(original));
    };
    canvas.onkeydown = e => {
        if (surface) {
            if (!scan) return;
            if (e.key === 'Home') resetCamera();
            else if (e.key === '+' || e.key === '=') magnify(1.15);
            else if (e.key === '-') magnify(1/1.15);
            else if (e.key.startsWith('Arrow')) {
                rotate(5*((e.key === 'ArrowRight') - (e.key === 'ArrowLeft')),
                       5*((e.key === 'ArrowUp') - (e.key === 'ArrowDown')));
            } else return;
            e.preventDefault();
            return;
        }
        if (!scan || !e.key.startsWith('Arrow')) return;
        e.preventDefault();
        const {c0, c1, r0, r1} = zoom;
        const source = selection && ui('showField').checked ? selectedCell() : cursor;
        const col = source?.col ?? c0, row = source?.row ?? r0;
        pick(clamp(col + (e.key === 'ArrowRight') - (e.key === 'ArrowLeft'), c0, c1),
             clamp(row + (e.key === 'ArrowUp') - (e.key === 'ArrowDown'), r0, r1));
        selectCell(cursor.col,cursor.row);
        draw();
    };
    new ResizeObserver(draw).observe(canvas);

    function update() {
        if (ui('map').hidden) return;
        const wasSurface = surface;
        const next = options();
        if (surface !== wasSurface) {
            clearTimeout(pickTimer);
            pointers.clear();
            drag = cursor = sample = hover = null;
        }
        if (!scan) return;
        if (scan.fields) paintCPU(next);
        else if (!surface && (wasSurface || view.phase !== next.phase || view.colormap !== next.colormap ||
                view.polarization !== next.polarization || view.decades !== next.decades)) {
            worker.postMessage({id:scan.id, type:'draw', view:next});
        }
        view = next;
        if (!surface) {
            if (!hover) inspectSelection();
            readout();
        }
        draw();
    }
    document.querySelector('.chart').addEventListener('change', event => {
        if (event.target.id !== 'height' && !event.target.closest('#fieldPanel')) update();
    });
    return {
        options,
        simulation(link) {
            if (link.reading) {
                if (link.params.has('colormap')) {
                    link.control(selector);
                    selected[quantity()] = selector.value;
                }
                const orbit = link.list('camera',3);
                if (orbit) {
                    const [yaw,elevation,scale] = orbit;
                    if (Math.abs(yaw)>360 || elevation<5 || elevation>88 || scale<.5 || scale>4)
                        throw Error('Invalid map camera.');
                    Object.assign(camera,{yaw,elevation,zoom:scale});
                }
                link.control(ui('height'));
                ui('height').oninput();
            } else {
                link.control(selector);
                link.number('energy',selection.energy);
                link.number(scan.offset ? 'rocking' : 'angle',selection.angle);
                if (scan.detail) link.list('zoom',4,[scan.x[0],scan.x.at(-1),scan.y[0],scan.y.at(-1)]);
                if (surface) {
                    link.list('camera',3,[camera.yaw,camera.elevation,camera.zoom]);
                    link.control(ui('height'));
                }
            }
        },
        unitsChanged() {
            if (!scan) return;
            if (!surface) readout();
            draw();
        },
        clear() {
            clearTimeout(pickTimer);
            pointers.clear();
            scan = original = target = sample = cursor = drag = heights = hover = selection = null;
            ui('unzoom').hidden = true;
        },
        select(point) {
            if (!scan) return;
            selection = point;
            const {col,row} = selectedCell();
            selectCell(col,row);
            inspectSelection();
            draw();
        },
        set(result,base,point) {
            if (point) {
                selection = {energy:point.energy ?? result.x[Math.floor(result.x.length/2)],
                    angle:point.angle ?? result.y[Math.floor(result.y.length/2)]};
                target = point.range;
                ui('unzoom').hidden = !target;
            }
            clearTimeout(pickTimer);
            cursor = sample = null;
            original = base;
            scan = result;
            view = result.view;
            gpu.hidden = !!result.fields;
            cpu.hidden = !result.fields;
            image = result.fields ? cpu : gpu;
            zoom = {c0:0, r0:0, c1:result.x.length - 1, r1:result.y.length - 1};
            const {x,y} = scan;
            if (selection && selection.energy>=x[0] && selection.energy<=x.at(-1) &&
                selection.angle>=y[0] && selection.angle<=y.at(-1)) {
                const {col,row} = selectedCell();
                selectCell(col,row);
            } else selectCell(Math.floor(x.length/2),Math.floor(y.length/2));
            update();
            // A stationary pointer should report the newly sampled value.
            if (!surface && hover && !drag)
                pick(Math.min(zoom.c1,Math.floor(hover.u*scan.x.length)),
                     Math.min(zoom.r1,Math.floor(hover.v*scan.y.length)));
        },
        picked(data) {
            if (scan && data.index === cursor?.index) {
                sample = data;
                readout();
            }
        }
    };
}
