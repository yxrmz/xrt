import {grazing, rocking, scanAngle} from './angleUnits.js';

// Draw in CSS pixels and retain each complex sample for inspection and CSV.
const tau = 2 * Math.PI;
// Preserve enough significant digits to distinguish adjacent map cells.
export function formatSample(value,step) {
    const digits = step>0 ? Math.max(7,2+Math.ceil(Math.log10(Math.abs(value)/step))) : 8;
    return String(+value.toPrecision(Math.min(15,digits)));
}

export function fieldPosition({energy,angle,offset,dx,dy}) {
    const delta = offset == null ? '' :
        ' · Δθ ' + formatSample(rocking.display(offset),rocking.display(dy)) + rocking.suffix;
    return formatSample(energy,dx) + ' eV' + delta + ' · ' +
        formatSample(grazing.display(angle),offset == null ? grazing.display(dy) : 0) + grazing.suffix;
}
export const superscript = n => String(n).split('').map(c => c === '-' ? '⁻' : '⁰¹²³⁴⁵⁶⁷⁸⁹'[c]).join('');

export function tickStep(range, count) {
    const unit = 10 ** Math.floor(Math.log10(range / count));
    return unit * [1, 2, 2.5, 5, 10].find(n => n * unit >= range / count);
}

export function channels(fields, phase) {
    const count = fields.length / 4;
    const data = {s: new Float64Array(count), p: new Float64Array(count), mean: new Float64Array(count)};
    for (let i = 0; i < count; ++i) {
        const [a, b, c, d] = fields.subarray(4 * i, 4 * i + 4);
        data.s[i] = phase ? Math.atan2(b, a) * 360 / tau : a * a + b * b;
        data.p[i] = phase ? Math.atan2(d, c) * 360 / tau : c * c + d * d;
        data.mean[i] = (data.s[i] + data.p[i]) * 0.5;
    }
    return data;
}

export function chart(ui, onProbe) {
    const canvas = ui('plot'), ctx = canvas.getContext('2d');
    const style = getComputedStyle(canvas);
    const keys = ['s', 'p', 'mean'];
    let x, fields, efficiency, data, phase, log, axis, unit, transmit, lo, hi, cursor, drag, bounds, active;
    const probe = ui('probe');
    const linked = () => !ui('fieldPanel').hidden;
    function setScan(result, config, keepProbe=false,index,zoom) {
        ({x, fields, efficiency, transmit} = result);
        [axis, unit] = result.axisLabel ?? (config.axis === 'angle'
            ? ['Grazing angle', '°'] : ['Photon energy', 'eV']);
        const angle = scanAngle(config.axis,config.crystal);
        if (angle) {
            x = angle.values(x);
            unit = angle.label;
        }
        if (!keepProbe) {
            [lo,hi] = zoom ?? [0,x.length - 1];
        }
        drag = null;
        if (index!=null) cursor = Math.min(hi,Math.max(lo,index));
        update(keepProbe || index!=null);
    }
    function update(keepProbe=false) {
        phase = !efficiency && document.querySelector('[name=quantity]:checked').value === 'phase';
        log = !phase && ui('log').checked;
        ui('log').disabled = ui('mean').disabled = phase;
        ui('title').textContent = efficiency ? 'Diffraction efficiency' :
            transmit ? (phase ? 'Transmission phase' : 'Transmittance') :
            phase ? 'Reflection phase' : 'Reflectivity';
        active = efficiency ? ['mean'] : keys.filter(k => ui(k).checked && (!phase || k !== 'mean'));
        if (!active.length) {
            ui('s').checked = true;
            active = ['s'];
        }
        if (!fields && !efficiency) return;
        data = efficiency ? {mean:efficiency} : channels(fields, phase);
        if (!keepProbe) {
            cursor = lo;
            for (let i = lo + 1; i <= hi; ++i) {
                if (!Number.isFinite(data[active[0]][cursor]) ||
                    data[active[0]][i] > data[active[0]][cursor]) cursor = i;
            }
        }
        draw();
    }
    function draw() {
        if (!x) return;
        const w = canvas.clientWidth, h = canvas.clientHeight;
        if (!w || !h) return;
        const ratio = window.devicePixelRatio || 1;
        if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
            canvas.width = Math.round(w * ratio);
            canvas.height = Math.round(h * ratio);
        }
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        ctx.clearRect(0, 0, w, h);
        const left = w < 450 ? 57 : 68, right = w - 20, top = 15, bottom = h - 54;
        bounds = {left, right};
        probe.min = lo;
        probe.max = hi;
        probe.value = cursor;
        if (linked()) {
            ui('probeBar').style.marginLeft = left-7+'px';
            ui('probeBar').style.width = right-left+14+'px';
        }
        const xStep = tickStep(x[hi] - x[lo], Math.max(2, (right - left) / 80));
        const xp = i => left + (right - left) * (x[i] - x[lo]) / (x[hi] - x[lo]);
        let min = Infinity, max = 0;
        for (const key of active) {
            for (let i = lo; i <= hi; ++i) {
                const v = data[key][i];
                if (!Number.isFinite(v)) continue;
                if (v > 0) min = Math.min(min, v);
                max = Math.max(max, v);
            }
        }
        const upper = phase ? 180 : log ? Math.ceil(Math.log10(Math.max(max, 1e-24))) : (max || 1);
        const step = phase ? 90 : log ? 1 : tickStep(upper, 5);
        const ymax = log ? upper : Math.ceil(upper / step) * step;
        const ymin = phase ? -180 : log ? Math.max(ymax - 12, Math.min(ymax - 2, Math.floor(Math.log10(min)))) : 0;
        const yp = v => bottom - (bottom - top) * (v - ymin) / (ymax - ymin);
        const py = (key, i) => yp(log ? Math.log10(Math.max(data[key][i], 1e-40)) : data[key][i]);
        function line(x0, y0, x1, y1, color = '#dfe8ed') {
            ctx.beginPath();
            ctx.moveTo(x0, y0);
            ctx.lineTo(x1, y1);
            ctx.lineWidth = 1;
            ctx.strokeStyle = color;
            ctx.stroke();
        }
        ctx.font = '12px "Segoe UI", sans-serif';
        ctx.fillStyle = '#476072';
        ctx.textAlign = 'center';
        const first = Math.ceil(x[lo] / xStep - 1e-9);
        for (let tick = first; tick * xStep <= x[hi] + xStep * 1e-8; ++tick) {
            const v = tick * xStep, px = left + (v - x[lo]) * (right - left) / (x[hi] - x[lo]);
            line(px, top, px, bottom);
            ctx.fillText(String(+v.toPrecision(8)), px, bottom + 19);
        }
        ctx.textAlign = 'right';
        for (let v = ymin; v <= ymax + step / 2; v += step) {
            const y = yp(v);
            line(left, y, right, y);
            ctx.fillText(log ? '10' + superscript(v) : String(+v.toPrecision(4)), left - 9, y + 4);
        }
        line(left, top, left, bottom, '#95adbc');
        line(left, bottom, right, bottom, '#95adbc');
        ctx.textAlign = 'center';
        ctx.font = '13px "Segoe UI", sans-serif';
        ctx.fillText(`${axis} (${unit})`, (left + right) / 2, h - 10);
        ctx.save();
        ctx.translate(13, (top + bottom) / 2);
        ctx.rotate(-Math.PI / 2);
        ctx.fillText(efficiency ? 'Efficiency η' : phase ? 'Phase (°)' : transmit ? 'Transmittance' : 'Reflectivity', 0, 0);
        ctx.restore();
        ctx.save();
        ctx.beginPath();
        ctx.rect(left, top - 2, right - left, bottom - top + 3);
        ctx.clip();
        for (const key of active) {
            ctx.strokeStyle = style.getPropertyValue('--' + key);
            ctx.lineWidth = 1.8;
            ctx.setLineDash(key === 'p' && active.length > 1 ? [6, 4] : []);
            ctx.beginPath();
            for (let i = lo; i <= hi; ++i) {
                if (!Number.isFinite(data[key][i])) continue;
                if (i === lo || !Number.isFinite(data[key][i-1]) ||
                    (phase && Math.abs(data[key][i] - data[key][i - 1]) > 180))
                    ctx.moveTo(xp(i), py(key, i));
                else ctx.lineTo(xp(i), py(key, i));
            }
            ctx.stroke();
        }
        ctx.setLineDash([3, 3]);
        line(xp(cursor), top, xp(cursor), bottom, '#527285');
        if (drag != null) {
            ctx.fillStyle = '#0d8d8a22';
            ctx.fillRect(xp(drag), top, xp(cursor) - xp(drag), bottom - top);
        }
        ctx.restore();
        ui('position').textContent = (+x[cursor].toPrecision(8)) + (unit === '°' ? unit : ' ' + unit);
        for (const key of keys) {
            const value = ui(key + 'Value');
            value.textContent = '';
            if (!active.includes(key)) continue;
            const v = data[key][cursor];
            if (!Number.isFinite(v)) {
                value.textContent = 'Unconverged';
                continue;
            }
            value.textContent = (efficiency ? 'η' : key === 'mean' ? 'avg' : key) + '  ' +
                (phase ? v.toFixed(3) + '°' : v.toPrecision(5));
            ctx.beginPath();
            ctx.arc(xp(cursor), Math.min(bottom, py(key, cursor)), 4, 0, tau);
            ctx.fillStyle = style.getPropertyValue('--' + key);
            ctx.fill();
            ctx.strokeStyle = '#fff';
            ctx.lineWidth = 1;
            ctx.stroke();
        }
        ui('reset').hidden = lo === 0 && hi === x.length - 1;
    }
    function inspect(event) {
        if (!bounds) return;
        const {left, right} = bounds;
        const fraction = (event.offsetX - left) / (right - left);
        cursor = Math.max(lo, Math.min(hi, lo + Math.round(fraction * (hi - lo))));
        draw();
    }
    canvas.onpointermove = event => {
        if (!linked() || drag!=null) inspect(event);
    };
    canvas.onpointerdown = event => {
        if (!bounds) return;
        inspect(event);
        drag = cursor;
        canvas.setPointerCapture(event.pointerId);
    };
    canvas.onpointerup = event => {
        if (drag == null) return;
        inspect(event);
        if (Math.abs(drag - cursor) >= 2) [lo, hi] = [Math.min(drag, cursor), Math.max(drag, cursor)];
        drag = null;
        draw();
        if (linked()) onProbe();
    };
    canvas.onpointercancel = () => { drag = null; draw(); };
    canvas.ondblclick = ui('reset').onclick = () => {
        if (!x) return;
        lo = 0;
        hi = x.length - 1;
        draw();
    };
    canvas.onkeydown = event => {
        if (!x || !['ArrowRight', 'ArrowLeft'].includes(event.key)) return;
        event.preventDefault();
        cursor = Math.min(hi, Math.max(lo, cursor + (event.key === 'ArrowLeft' ? -1 : 1)));
        draw();
        if (linked()) onProbe();
    };
    probe.oninput = () => {
        cursor = probe.valueAsNumber;
        draw();
        if (ui('fieldLive').checked) onProbe();
    };
    probe.onchange = () => { if (!ui('fieldLive').checked) onProbe(); };
    new ResizeObserver(draw).observe(canvas);
    document.querySelector('.chart').addEventListener('change', event => {
        if (!canvas.hidden && event.target.matches('#s,#p,#mean,#log,[name=quantity]')) update(linked());
    });
    return setScan;
}
