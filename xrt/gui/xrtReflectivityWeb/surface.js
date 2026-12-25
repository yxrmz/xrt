import {superscript, tickStep} from './plot.js';
import {colors} from './palette.js';

export const home = () => ({yaw: 26, elevation: 23, zoom: 1, height: 1});

// One orthographic transform for the labels, WGSL vertices and CPU mesh.
// Its three rows map normalized energy, angle and height into clip space.
export function cameraFor(camera, zoom, w, h, ratio) {
    const {c0, r0, c1, r1} = zoom;
    const yaw = camera.yaw * Math.PI / 180, tilt = camera.elevation * Math.PI / 180;
    const cos = Math.cos(yaw), sin = Math.sin(yaw);
    const up = Math.cos(tilt), back = Math.sin(tilt);
    const x = 1.7, y = 1, z = 0.56 * camera.height;
    const extentX = x * Math.abs(cos) + y * Math.abs(sin);
    const extentY = (x * Math.abs(sin) + y * Math.abs(cos)) * back + z * up;
    const margin = w < 400 ? 40 : 88;
    const scale = camera.zoom * Math.min((w - margin) / extentX, (h - 85) / extentY);
    const row = (a, b, c, factor, center) =>
        [a * factor, b * factor, c * factor, center - (a + b + c) * factor / 2];
    const projection = [
        ...row(x * cos, y * sin, 0, 2 * scale / w, 0),
        ...row(x * sin * back, -y * cos * back, z * up, 2 * scale / h, 28 / h),
        ...row(x * sin * up, -y * cos * up, -z * back, 0.3, 0.5)
    ];
    return {projection, crop: [c0, r0, c1 - c0 + 1, r1 - r0 + 1],
            width: Math.round(w * ratio), height: Math.round(h * ratio)};
}

export function drawGrid(canvas, frame, w, h, x, y, view, offset, unit) {
    canvas.width = frame.width;
    canvas.height = frame.height;
    const ctx = canvas.getContext('2d');
    ctx.scale(frame.width / w, frame.height / h);
    const p = frame.projection;
    const point = ([a, b, c]) => [
        (1 + p[0]*a + p[1]*b + p[2]*c + p[3]) * w/2,
        (1 - p[4]*a - p[5]*b - p[6]*c - p[7]) * h/2
    ];
    const farX = Number(p[8] >= 0), farY = Number(p[9] >= 0);
    const nearX = 1 - farX, nearY = 1 - farY;
    function line(a, b, stroke = '#d8e2e9') {
        ctx.beginPath();
        ctx.moveTo(...point(a));
        ctx.lineTo(...point(b));
        ctx.strokeStyle = stroke;
        ctx.stroke();
    }
    for (let i = 0; i <= 4; ++i) {
        const z = i / 4;
        line([nearX,farY,z], [farX,farY,z]);
        line([farX,nearY,z], [farX,farY,z]);
    }
    for (const [a,b] of [[farX, farY], [nearX, farY], [farX, nearY]]) {
        line([a,b,0], [a,b,1], '#afc0cd');
    }
    const small = w < 430;
    ctx.font = (small ? '10px' : '12px') + ' "Segoe UI", sans-serif';
    ctx.fillStyle = '#456075';
    ctx.textAlign = 'center';
    function axis(k, values, start, count, title) {
        const edge = (u, far, z) => k === 0
            ? [u, far ? farY : nearY, z] : [far ? farX : nearX, u, z];
        const a = point(edge(0, false, 0)), b = point(edge(1, false, 0));
        const dx = b[0] - a[0], dy = b[1] - a[1];
        const length = Math.hypot(dx, dy);
        const min = values[start], max = values[start + count - 1];
        const step = tickStep(max - min, Math.max(2, length / (k ? 45 : 78)));
        const first = Math.ceil(min / step - 1e-9);
        const labels = [];
        for (let i = 0; i < 80; ++i) {
            const value = (first + i) * step;
            if (value > max + step * 1e-8) break;
            const u = (value - min) / (max - min);
            line(edge(u, false, 0), edge(u, true, 0));
            line(edge(u, true, 0), edge(u, true, 1));
            const digits = Math.min(15,Math.max(6,2+Math.ceil(Math.log10(Math.abs(value)/step))));
            if (length > 70 && u > 0.04 && u < 0.96) labels.push([u, +value.toPrecision(digits)]);
        }
        line(edge(0, false, 0), edge(1, false, 0), '#7d98a9');
        if (length < 34) return;
        ctx.save();
        ctx.translate((a[0]+b[0])/2, (a[1]+b[1])/2);
        ctx.rotate(Math.atan2(dy, dx) + (dx < 0 ? Math.PI : 0));
        for (const [u, label] of labels) ctx.fillText(label, (u-0.5)*length*Math.sign(dx), 15);
        ctx.font = (small ? '11px' : '13px') + ' "Segoe UI", sans-serif';
        ctx.fillText(title, 0, labels.length ? 32 : 19);
        ctx.restore();
    }
    const [c, r, cols, rows] = frame.crop;
    axis(0, x, c, cols, small ? 'E (eV)' : 'Photon energy (eV)');
    axis(1, y, r, rows, (offset ? 'Δθ' : small ? 'θ' : 'Grazing angle') + ` (${unit})`);
    const side = point([nearX, farY, 0])[0] < point([farX, nearY, 0])[0]
        ? [nearX, farY] : [farX, nearY];
    const [left, base] = point([...side, 0]), top = point([...side, 1])[1];
    ctx.textAlign = 'right';
    if (!small && top < base - 36) {
        const n = view.decades ? view.decades : 4;
        const step = Math.ceil(n / Math.max(1, Math.floor((base - top)/28)));
        for (let i = 0; i <= n; i += step) {
            const label = view.phase ? (360 * i / n - 180) + '°' :
                view.decades ? '10' + superscript(i - n) : String(i / n);
            ctx.fillText(label, left - 7, base - (base-top)*i/n + 4);
        }
    }
}

// Canvas fallback. Each triangle uses the same diagonal and depth convention
// as the WebGPU strips. No sorting by average height or viewing direction.
export function drawSoftware(canvas, frame, view, heights, stride) {
    const {width, height, projection:p, crop:[c0, r0, cols, rows]} = frame;
    canvas.width = width;
    canvas.height = height;
    const pixels = new ImageData(width, height);
    const depth = new Float32Array(width * height).fill(1);
    const palette = colors(view);
    const vertices = new Float32Array(4 * cols * rows);
    for (let row = 0; row < rows; ++row) {
        const y = row / (rows - 1);
        for (let col = 0; col < cols; ++col) {
            const x = col / (cols - 1), z = heights[(row + r0) * stride + col + c0];
            const i = 4 * (row * cols + col);
            vertices[i] = (1 + p[0]*x + p[1]*y + p[3]) * width/2;
            vertices[i+1] = (1 - p[4]*x - p[5]*y - p[6]*z - p[7]) * height/2;
            vertices[i+2] = p[8]*x + p[9]*y + p[10]*z + p[11];
            vertices[i+3] = z;
        }
    }
    function triangle(a, b, c, direction) {
        const v = vertices;
        const ax = v[a], ay = v[a+1], az = v[a+3];
        const bx = v[b], by = v[b+1], bz = v[b+3];
        const cx = v[c], cy = v[c+1], cz = v[c+3];
        if (view.phase && Math.max(az,bz,cz) - Math.min(az,bz,cz) > 0.5) return;
        const det = (bx-ax)*(cy-ay) - (by-ay)*(cx-ax);
        if (Math.abs(det) < 1e-9) return;
        const x0 = Math.max(0, Math.ceil(Math.min(ax,bx,cx) - 0.5));
        const x1 = Math.min(width-1, Math.floor(Math.max(ax,bx,cx) - 0.5));
        const y0 = Math.max(0, Math.ceil(Math.min(ay,by,cy) - 0.5));
        const y1 = Math.min(height-1, Math.floor(Math.max(ay,by,cy) - 0.5));
        const nx = (az-bz) * (cols-1) * direction, ny = (az-cz) * (rows-1) * direction;
        const light = 0.65 + 0.35 * Math.abs(-0.4*nx + 0.3*ny + 0.8660254) / Math.sqrt(nx*nx+ny*ny+1);
        for (let y = y0; y <= y1; ++y) {
            for (let x = x0; x <= x1; ++x) {
                const u = ((x+0.5-ax)*(cy-ay) - (y+0.5-ay)*(cx-ax)) / det;
                const t = ((y+0.5-ay)*(bx-ax) - (x+0.5-ax)*(by-ay)) / det;
                if (u < 0 || t < 0 || u+t > 1) continue;
                const i = y * width + x;
                const d = (1-u-t)*v[a+2] + u*v[b+2] + t*v[c+2];
                if (d >= depth[i]) continue;
                depth[i] = d;
                const color = 4 * Math.round(255 * ((1-u-t)*az + u*bz + t*cz));
                for (let k = 0; k < 3; ++k) pixels.data[i*4+k] = palette[color+k] * light;
                pixels.data[i*4+3] = 255;
            }
        }
    }
    for (let row = 0; row < rows-1; ++row) {
        for (let col = 0; col < cols-1; ++col) {
            const i = 4 * (row * cols + col), j = i + 4 * cols;
            triangle(i, i+4, j, 1);
            triangle(j+4, j, i+4, -1);
        }
    }
    canvas.getContext('2d').putImageData(pixels, 0, 0);
}
