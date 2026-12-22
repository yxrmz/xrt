import colormaps from './colormaps.js';

// One color table for WebGPU, the CPU fallback and the scale beside the map.
const sequential = ['140f37', '30236c', '354598', '256ab0', '148baf',
                    '17a99b', '59c27d', 'a4d861', 'e4e85c', 'fff5a2'];
const cyclic = ['392061', '4a69b5', '44bfc7', 'bbebc4', 'fff6c4',
                'ffbe77', 'dd5c5c', '983964', '392061'];

function palette(stops) {
    const rgb = stops.map(hex => hex.match(/../g).map(c => parseInt(c, 16)));
    const colors = new Uint8ClampedArray(256 * 4);
    for (let i = 0; i < 256; i++) {
        const t = i / 255 * (rgb.length - 1);
        const j = Math.min(Math.floor(t), rgb.length - 2);
        for (let c = 0; c < 3; c++) {
            colors[4*i+c] = rgb[j][c] + (t-j) * (rgb[j+1][c] - rgb[j][c]);
        }
        colors[4*i+3] = 255;
    }
    return colors;
}

const tables = new Map([['xrt', palette(sequential)], ['xrt phase', palette(cyclic)]]);
for (const [name, rgba] of Object.entries(colormaps)) {
    tables.set(name, new Uint8ClampedArray(rgba));
}

export const names = [...tables.keys()];
export const defaultMap = phase => phase ? 'xrt phase' : 'turbo';
export const colors = view => tables.get(view.colormap ?? defaultMap(view.phase));
