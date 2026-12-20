import {colors, defaultMap, names} from './palette.js';
import {home, cameraFor, drawGrid, drawSoftware} from './surface.js';
import {channels, superscript, tickStep} from './plot.js';

const clamp = (n, low, high) => Math.min(high, Math.max(low, n));
const format = n => String(+n.toPrecision(7));

// Only the axes, color key and crosshair live on the 2D overlay. The
// transferred canvas is presented by the worker without copying pixels.
export function heatmap(ui, worker) {
    const canvas = ui('axes'), ctx = canvas.getContext('2d');
    const gpu = ui('gpuMap'), cpu = ui('cpuMap');
    if (gpu.transferControlToOffscreen) {
        const surface = gpu.transferControlToOffscreen();
        worker.postMessage({canvas: surface}, [surface]);
    }
    let scan, view, image, bounds, zoom, cursor, drag, sample, pickTimer;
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
        ui('position').textContent = `${format(scan.x[cursor.col])} eV · ${format(scan.y[cursor.row])}` +
            (scan.offset ? ' µrad' : '°');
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
        if (surface) {
            const width = w - (w < 460 ? 49 : 66);
            const frame = cameraFor(camera, zoom, width, h,
                scan.fields ? 1 : clamp(ratio, 1.6, 2));
            Object.assign(ui('viewport').style, {left:'0', top:'0', width:width+'px', height:h+'px'});
            Object.assign(image.style, {left:'0', top:'0', width:'100%', height:'100%'});
            ui('grid').style.width = width + 'px';
            drawGrid(ui('grid'), frame, width, h, scan.x, scan.y, view, scan.offset);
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
        // Crop by scaling the original canvas. Zooming never resamples the physics.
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
                    ctx.fillText(format(v), p, bottom + 19);
                } else {
                    ctx.moveTo(left, p); ctx.lineTo(left - 4, p);
                    ctx.fillText(format(v), left - 8, p + 4);
                }
                ctx.stroke();
            }
        }
        ticks(x, c0, c1, Math.max(2, width / 75), px, true);
        ticks(y, r0, r1, Math.max(2, height / 46), py, false);
        ctx.textAlign = 'center';
        ctx.font = '13px "Segoe UI", sans-serif';
        ctx.fillText('Photon energy (eV)', left + width / 2, h - 9);
        ctx.save();
        ctx.translate(12, top + height / 2);
        ctx.rotate(-Math.PI / 2);
        ctx.fillText(scan.offset ? 'Bragg offset Δθ (µrad)' : 'Grazing angle (°)', 0, 0);
        ctx.restore();
        colorBar(w, right, top, bottom);
        if (cursor) drawCursor(px, py, left, top, right, bottom);
        ui('unzoom').hidden = cols === x.length && rows === y.length;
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
            ctx.fillRect(px(drag.col), py(drag.row), cx - px(drag.col), cy - py(drag.row));
            ctx.strokeRect(px(drag.col), py(drag.row), cx - px(drag.col), cy - py(drag.row));
        }
    }

    function pick(col, row) {
        const index = row * scan.x.length + col;
        if (index === cursor?.index) return;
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
        if (!drag && (u < 0 || v < 0 || u > 1 || v > 1)) return;
        pick(clamp(c0 + Math.floor(u * (c1 - c0 + 1)), c0, c1),
             clamp(r0 + Math.floor(v * (r1 - r0 + 1)), r0, r1));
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
        if (!surface || !scan) return;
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
        inspect(e);
        drag = cursor;
        canvas.setPointerCapture(e.pointerId);
    };
    canvas.onpointerup = e => {
        if (surface) { pointers.delete(e.pointerId); return; }
        if (!drag) return;
        inspect(e);
        const [c0, c1] = [cursor.col, drag.col].sort((a,b) => a-b);
        const [r0, r1] = [cursor.row, drag.row].sort((a,b) => a-b);
        if (c1 - c0 >= 2 && r1 - r0 >= 2) zoom = {c0, c1, r0, r1};
        drag = null;
        draw();
    };
    canvas.onlostpointercapture = e => pointers.delete(e.pointerId);
    canvas.onpointercancel = () => { pointers.clear(); drag = null; draw(); };
    canvas.ondblclick = () => surface ? resetCamera() : ui('unzoom').click();
    ui('unzoom').onclick = () => {
        if (!scan) return;
        zoom = {c0:0, r0:0, c1:scan.x.length - 1, r1:scan.y.length - 1};
        ui('unzoom').hidden = true;
        draw();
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
        const col = cursor?.col ?? c0, row = cursor?.row ?? r0;
        pick(clamp(col + (e.key === 'ArrowRight') - (e.key === 'ArrowLeft'), c0, c1),
             clamp(row + (e.key === 'ArrowUp') - (e.key === 'ArrowDown'), r0, r1));
    };
    new ResizeObserver(draw).observe(canvas);

    function update() {
        if (ui('map').hidden) return;
        const wasSurface = surface;
        const next = options();
        if (surface !== wasSurface) {
            clearTimeout(pickTimer);
            pointers.clear();
            drag = cursor = sample = null;
        }
        if (!scan) return;
        if (scan.fields) paintCPU(next);
        else if (!surface && (wasSurface || view.phase !== next.phase || view.colormap !== next.colormap ||
                view.polarization !== next.polarization || view.decades !== next.decades)) {
            worker.postMessage({id:scan.id, type:'draw', view:next});
        }
        view = next;
        if (!surface) readout();
        draw();
    }
    document.querySelector('.chart').addEventListener('change', event => {
        if (event.target.id !== 'height') update();
    });
    return {
        options,
        clear() {
            clearTimeout(pickTimer);
            pointers.clear();
            scan = sample = cursor = drag = heights = null;
            ui('unzoom').hidden = true;
        },
        set(result) {
            scan = result;
            view = result.view;
            gpu.hidden = !!result.fields;
            cpu.hidden = !result.fields;
            image = result.fields ? cpu : gpu;
            zoom = {c0:0, r0:0, c1:result.x.length - 1, r1:result.y.length - 1};
            update();
        },
        picked(data) {
            if (scan && data.index === cursor?.index) {
                sample = data;
                readout();
            }
        }
    };
}
