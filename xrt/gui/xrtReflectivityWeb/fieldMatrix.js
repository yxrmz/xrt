// Small dense complex matrices for a single Fourier cell. Interleaved
// real/imaginary entries in row-major order. A right operand can be a vector.
export function matrix(n, entry, columns=n) {
    const a = new Float64Array(2*n*columns);
    for (let i=0; i<n; i++) for (let j=0; j<columns; j++) a.set(entry(i,j),2*(i*columns+j));
    return a;
}

export function combine(a,b,scale=1) {
    const out = new Float64Array(a.length);
    for (let i=0; i<a.length; i++) out[i] = a[i]+scale*b[i];
    return out;
}

export function product(a,b) {
    const n = Math.sqrt(a.length/2), stride = b.length/n;
    const c = new Float64Array(b.length);
    // The forward pass applies many small matrices to just one wave.
    if (stride===2) {
        for (let i=0; i<n; i++) {
            let re = 0, im = 0;
            for (let j=0; j<b.length; j+=2) {
                const p = 2*i*n+j;
                re += a[p]*b[j]-a[p+1]*b[j+1];
                im += a[p]*b[j+1]+a[p+1]*b[j];
            }
            c[2*i] = re;
            c[2*i+1] = im;
        }
        return c;
    }
    for (let i=0; i<n; i++) for (let k=0; k<n; k++) {
        const p = 2*(i*n+k), x = a[p], y = a[p+1];
        for (let j=0; j<stride; j+=2) {
            const q = k*stride+j, r = i*stride+j;
            c[r] += x*b[q]-y*b[q+1];
            c[r+1] += x*b[q+1]+y*b[q];
        }
    }
    return c;
}

// Eliminate with partial pivoting, solving all RHS columns together.
export function solve(left,right) {
    const a = left.slice(), b = right.slice();
    const n = Math.sqrt(a.length/2), stride = b.length/n;
    function swap(m,width,i,j) {
        for (let k=0; k<width; k++) {
            const p = i*width+k, q = j*width+k, tmp = m[p];
            m[p] = m[q];
            m[q] = tmp;
        }
    }
    function subtract(m,width,i,j,start,x,y) {
        for (let k=start; k<width; k+=2) {
            const p = i*width+k, q = j*width+k;
            m[p] -= x*m[q]-y*m[q+1];
            m[p+1] -= y*m[q]+x*m[q+1];
        }
    }
    for (let j=0; j<n; ++j) {
        let pivot = j, best = 0;
        for (let i=j; i<n; ++i) {
            const p = 2*(i*n+j), size = a[p]**2+a[p+1]**2;
            if (size>best) { best = size; pivot = i; }
        }
        if (!best) throw new Error('Singular Fourier system. Try a nearby angle or fewer orders.');
        if (pivot!==j) {
            swap(a,2*n,pivot,j);
            swap(b,stride,pivot,j);
        }
        const p = 2*(j*n+j), x = a[p]/best, y = -a[p+1]/best;
        for (let i=j+1; i<n; ++i) {
            const q = 2*(i*n+j), u = x*a[q]-y*a[q+1], v = x*a[q+1]+y*a[q];
            subtract(a,2*n,i,j,2*j+2,u,v);
            subtract(b,stride,i,j,0,u,v);
        }
    }
    for (let j=n-1; j>=0; --j) {
        const p = 2*(j*n+j), size = a[p]**2+a[p+1]**2;
        const x = a[p]/size, y = -a[p+1]/size;
        for (let k=0; k<stride; k+=2) {
            const q = j*stride+k, u = b[q], v = b[q+1];
            b[q] = u*x-v*y;
            b[q+1] = v*x+u*y;
        }
        for (let i=0; i<j; ++i) {
            const q = 2*(i*n+j);
            subtract(b,stride,i,j,0,a[q],a[q+1]);
        }
    }
    return b;
}

function rowNorm(a) {
    const stride = Math.sqrt(2*a.length);
    let max = 0;
    for (let i=0; i<a.length; i+=stride) {
        let sum = 0;
        for (let j=i; j<i+stride; j++) sum += Math.abs(a[j]);
        max = Math.max(max,sum);
    }
    return max;
}

// Bound the frequency of the system d(F,G)/dz = ik (A G, B F).
export function frequency(A,B) {
    return Math.sqrt(rowNorm(A)*rowNorm(B));
}

// Form the rear-to-front transfer only for a thin slice, then double its
// scattering matrix. This avoids diagonalizing nearly degenerate modes and
// never exponentiates a growing wave in a deep slab.
export function scattering({A,B,rate},I,y,length) {
    const steps = Math.max(0,Math.ceil(Math.log2(length*rate*2)));
    if (!Number.isFinite(steps) || steps>60) throw new Error('Check period and field depth.');
    const h = length*2**-steps;
    // cos(h√AB) = I + AB P, sinc(h√AB) = S. ||h² AB|| ≤ 1/4.
    const AB = A===I ? B : product(A,B);
    let P = new Float64Array(I.length), S = I;
    for (let j=7; j>=1; --j) {
        const t = -h*h/(2*j);
        P = combine(I,product(AB,P)).map(v => v*t/(2*j-1));
        S = combine(I,product(AB,S),t/(2*j+1));
    }
    const C = combine(I,product(AB,P)), F = A===I ? C : combine(I,product(product(B,P),A));
    const D = A===I ? S : product(S,A), E = product(B,S);
    // Change to down/up amplitudes (F ± G/y)/2 at both faces.
    const down = new Float64Array(I.length), up = new Float64Array(I.length);
    for (let j=0; j<I.length; j++) {
        const imag = j%2 ? -h : h;
        const f = C[j]+imag*y*D[j^1], g = F[j]+imag/y*E[j^1];
        down[j] = (f+g)/2;
        up[j] = (f-g)/2;
    }
    let T = solve(down,I), R = product(up,T);
    for (let j=0; j<steps; ++j) {
        const mid = solve(combine(I,product(R,R),-1),T);
        R = combine(R,product(T,product(R,mid)));
        T = product(T,mid);
    }
    return {R,T};
}

// For a short layer evaluate the transfer series on its known rear field
// once, then evaluate that polynomial at all interior samples. Bound the
// exponent by four and never use these interpolants to propagate to a face.
export function interior({A,B,rate},length,f,g) {
    const terms = [[f,g]];
    let bound = 1;
    function derivative(a,v,h) {
        const w = product(a,v);
        for (let i=0; i<w.length; i+=2) {
            const x = w[i];
            w[i] = h*w[i+1];
            w[i+1] = -h*x;
        }
        return w;
    }
    for (let j=1; bound>1e-17; j++) {
        const h = length/j, [u,v] = terms.at(-1);
        terms.push([derivative(A,v,h),derivative(B,u,h)]);
        bound *= rate*h;
    }
    return t => {
        const u = new Float64Array(f.length), v = new Float64Array(f.length);
        for (let i=terms.length-1; i>=0; --i) {
            const [a,b] = terms[i];
            for (let j=0; j<u.length; ++j) {
                u[j] = a[j]+t*u[j];
                v[j] = b[j]+t*v[j];
            }
        }
        return [u,v];
    };
}
