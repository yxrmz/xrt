// FP64 reference / fallback. Consume the same ray layout as the WGSL entry points.
import {divide, exponential, multiply, root} from './materials.js';

const add = ([a, b], [c, d]) => [a + c, b + d];
const scale = ([a, b], s) => [s * a, s * b];
const reflect = (a, b) => divide(add(a, scale(b, -1)), add(a, b));

function mirror(ray) {
    const n = [1 + ray[0], ray[1]];
    const q = multiply(n, root(ray.subarray(4, 6)));
    const incident = [ray[2], 0];
    return [...reflect(incident, q), ...reflect(scale(multiply(n, n), ray[2]), q)];
}

function layer(front, back, phase2) {
    const echo = multiply(back, phase2);
    return divide(add(front, echo), add([1, 0], multiply(front, echo)));
}

function stack(ray, shared) {
    const q = [[ray[0], 0], ray.subarray(2, 4), ray.subarray(4, 6), ray.subarray(6, 8)];
    const n = [[1, 0], [1 + ray[8], ray[9]], [1 + ray[10], ray[11]], [1 + ray[12], ray[13]]];
    const top = ray.subarray(14, 16), bottom = ray.subarray(16, 18);
    const top2 = multiply(top, top), bottom2 = multiply(bottom, bottom);
    const rough = [0, 1, 2].map(i =>
        exponential(scale(multiply(q[i], q[i + 1]), -0.5 * shared[i === 2 ? 1 : 0])));
    function polarization(waves) {
        const [vt, tb, bs] = rough.map((factor, i) =>
            multiply(factor, reflect(waves[i], waves[i + 1])));
        const bt = scale(tb, -1);
        let field = bs;
        for (let i = shared.length / 2 - 1; i > 0; --i) {
            field = layer(tb, field, bottom2);
            field = layer(i === 1 ? vt : bt, field, top2);
        }
        return field;
    }
    const p = q.map((wave, i) => divide(wave, multiply(n[i], n[i])));
    return [...polarization(q), ...polarization(p)];
}

export function cpu({rays, shared, count}) {
    const fields = new Float64Array(4 * count);
    const stride = shared ? 18 : 6;
    for (let i = 0; i < count; ++i) {
        const ray = rays.subarray(stride * i, stride * (i + 1));
        fields.set(shared ? stack(ray, shared) : mirror(ray), 4 * i);
    }
    return fields;
}
