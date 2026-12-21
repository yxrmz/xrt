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

function plate(ray) {
    const n = [1+ray[0],ray[1]], vacuum = [1,0];
    const propagation = ray.subarray(8,10);
    function face(left, right, cosine, beta2) {
        const beta = root(beta2);
        const a = scale(left,cosine), b = multiply(right,beta);
        const flux = Math.sqrt(Math.max(0,(b[0]*left[0]+b[1]*left[1])/cosine))/Math.hypot(...left);
        const numerator = scale(a,2*flux);
        return [divide(numerator,add(a,b)),
                divide(numerator,add(scale(right,cosine),multiply(left,beta)))];
    }
    const front = face(vacuum,n,ray[2],ray.subarray(4,6));
    const rear = face(n,vacuum,ray[3],ray.subarray(6,8));
    return front.flatMap((t,i) => multiply(multiply(t,rear[i]),propagation));
}

function stack(ray, shared, transmit) {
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
        let field = bs, forward, vtT, tbT, btT;
        function through(i,j,rms) {
            return multiply(rms,divide(scale(waves[i],2),add(waves[i],waves[j])));
        }
        if (transmit) {
            vtT = through(0,1,rough[0]);
            tbT = through(1,2,rough[1]);
            btT = through(2,1,rough[1]);
            // The substrate uses the same roughness on both faces.
            const rear = multiply(rough[2],reflect(waves[3],waves[0]));
            forward = multiply(through(3,0,rough[2]),ray.subarray(20,22));
            field = multiply(rear,ray.subarray(18,20));
            layer(bs,through(2,3,rough[2]),[1,0],[1,0]);
        }
        function layer(r,t,phase,phase2) {
            const echo = multiply(field,phase2);
            const den = add([1,0],multiply(r,echo));
            if (transmit) forward = divide(multiply(multiply(t,forward),phase),den);
            field = divide(add(r,echo),den);
        }
        for (let i = shared.length / 2 - 1; i > 0; --i) {
            layer(tb,tbT,bottom,bottom2);
            layer(i === 1 ? vt : bt,i === 1 ? vtT : btT,top,top2);
        }
        return transmit ? forward : field;
    }
    const p = q.map((wave, i) => divide(wave, multiply(n[i], n[i])));
    return [...polarization(q), ...polarization(p)];
}

export function cpu({rays, shared, count, constants}) {
    const fields = new Float64Array(4 * count);
    const stride = rays.length/count;
    for (let i = 0; i < count; ++i) {
        const ray = rays.subarray(stride * i, stride * (i + 1));
        fields.set(shared ? stack(ray,shared,constants.transmit) :
            constants.plate ? plate(ray) : mirror(ray), 4 * i);
    }
    return fields;
}
