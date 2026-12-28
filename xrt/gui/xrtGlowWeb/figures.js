// Surface maps follow raycing.figure_error. Work in nm and mm in FP64
// through composition and spline fitting. Only the final upload uses FP32.
const tau=2*Math.PI;

export const validSeed=value=>typeof value==='string' && /^\d{1,39}$/.test(value) && BigInt(value)<(1n<<128n);

// sfc32 with a full 128-bit seed. The stream depends only on the XML seed,
// never on ray counts, iteration order, wall clock or other optical elements.
function noise(seed,n) {
    let bits=BigInt(seed);
    let [a,b,c,d]=[0n,32n,64n,96n].map(i=>Number((bits>>i)&0xffffffffn));
    function uniform() {
        const t=(a+b+d)>>>0;
        d=(d+1)>>>0;
        a=b^(b>>>9);
        b=(c+(c<<3))>>>0;
        c=(((c<<21)|(c>>>11))+t)>>>0;
        return (t+.5)/4294967296;
    }
    for(let i=0;i<20;i++) uniform();
    const z=new Float64Array(n);
    for(let i=0;i<n;) {
        const x=2*uniform()-1,y=2*uniform()-1,r=x*x+y*y;
        if(r>=1 || r===0) continue;
        const s=Math.sqrt(-2*Math.log(r)/r);
        z[i++]=x*s;
        z[i++]=y*s;
    }
    return z;
}

// Batched radix-2 FFT along rows (stride 1) or columns (stride nx).
export function transform(re,im,n,stride,inverse) {
    const block=n*stride;
    for(let i=1,j=0;i<n;i++) {
        let bit=n>>1;
        while(j&bit) {j^=bit;bit>>=1;}
        j^=bit;
        if(i>=j) continue;
        for(let base=0;base<re.length;base+=block) {
            for(let k=base;k<base+stride;k++) {
                const p=k+i*stride,q=k+j*stride;
                const x=re[p],y=im[p];
                re[p]=re[q];im[p]=im[q];re[q]=x;im[q]=y;
            }
        }
    }
    for(let half=1;half<n;half*=2) {
        const step=half*stride;
        for(let j=0;j<half;j++) {
            const angle=(inverse?Math.PI:-Math.PI)*j/half;
            const c=Math.cos(angle),s=Math.sin(angle);
            for(let k=j*stride;k<re.length;k+=2*step) {
                for(let p=k;p<k+stride;p++) {
                    const q=p+step;
                    const x=re[q]*c-im[q]*s,y=re[q]*s+im[q]*c;
                    re[q]=re[p]-x;im[q]=im[p]-y;
                    re[p]+=x;im[p]+=y;
                }
            }
        }
    }
}

function filter(z,nx,ny,kx,ky,weight) {
    const im=new Float64Array(z.length);
    transform(z,im,nx,1,false);
    transform(z,im,ny,nx,false);
    for(let j=0,k=0;j<ny;j++) for(let i=0;i<nx;i++,k++) {
        const f=weight(kx[i],ky[j])/z.length;
        z[k]*=f;im[k]*=f;
    }
    transform(z,im,ny,nx,true);
    transform(z,im,nx,1,true);
}

function roughness({nx,ny,x,y,seed,rms,rmsKind,corrLength}) {
    const z=noise(seed,nx*ny),pair=Array.isArray(rms);
    const width=x[1]-x[0],height=y[1]-y[0];
    // raycing uses span/n for FFT sampling and span/(n-1) on the physical grid.
    const frequencies=(n,span)=>Float64Array.from({length:n},(_,i)=>tau*Math.min(i,n-i)/span);
    const kx=frequencies(nx,width),ky=frequencies(ny,height);
    if(corrLength) {
        const cx=pair?corrLength*rms[0]/rms[1]:corrLength;
        // The mean is discarded and the RMS is set below. Keep the strongest
        // nonzero mode even when the correlation length exceeds the map size.
        const first=Math.min((kx[1]*cx)**2,(ky[1]*corrLength)**2);
        filter(z,nx,ny,kx,ky,(u,v)=>u || v ?
            Math.exp(-.5*((u*cx)**2+(v*corrLength)**2-first)):0);
    }
    let mean=0;
    for(let i=0;i<z.length;i++) mean+=z[i];
    mean/=z.length;
    let sum=0;
    for(let i=0;i<z.length;i++) {
        z[i]-=mean;
        sum+=z[i]*z[i];
    }
    let scale;
    if(rmsKind==='height') {
        scale=rms/Math.sqrt(sum/z.length);
    } else {
        // np.gradient uses one-sided differences only on the two edges.
        const dx=width/(nx-1),dy=height/(ny-1);
        let pitch=0,roll=0;
        for(let j=0,k=0;j<ny;j++) for(let i=0;i<nx;i++,k++) {
            const l=i?k-1:k,r=i+1<nx?k+1:k;
            const b=j?k-nx:k,t=j+1<ny?k+nx:k;
            pitch+=Math.atan((z[t]-z[b])*1e-6/((t-b)/nx*dy))**2;
            roll+=Math.atan((z[r]-z[l])*1e-6/((r-l)*dx))**2;
        }
        if(pair) {
            const sy=pitch?rms[0]*1e-6/Math.sqrt(pitch/z.length):0;
            const sx=roll?rms[1]*1e-6/Math.sqrt(roll/z.length):0;
            filter(z,nx,ny,kx,ky,(u,v)=>Math.sqrt(((sx*u)**2+(sy*v)**2)/(u*u+v*v+1e-30)));
            return z;
        }
        scale=rms*1e-6/Math.sqrt(.5*(pitch+roll)/z.length);
    }
    if(!Number.isFinite(scale)) throw Error('Degenerate roughness spectrum');
    for(let i=0;i<z.length;i++) z[i]*=scale;
    return z;
}

// Uniform, not-a-knot cubic splines as in RectBivariateSpline. In units of
// one grid step, c[i]=f[i]-f''[i]/6. The first two spans are one cubic,
// so f''[1] is its central difference. Solve the tridiagonal interior.
function fit(data,n,stride,count,pitch) {
    const d=new Float64Array(n),a=new Float64Array(n);
    for(let i=2;i<n-2;i++) a[i]=1/(4-a[i-1]);
    for(let line=0;line<count;line++) {
        const start=line*pitch+stride;
        const diff=i=>{
            const k=start+i*stride;
            return data[k-stride]-2*data[k]+data[k+stride];
        };
        d[1]=diff(1);
        d[n-2]=diff(n-2);
        for(let i=2;i<n-2;i++) d[i]=(6*diff(i)-d[i-1])*a[i];
        for(let i=n-3;i>=2;i--) d[i]-=a[i]*d[i+1];
        d[0]=2*d[1]-d[2];
        d[n-1]=2*d[n-2]-d[n-3];
        const left=data[start],end=start+(n-1)*stride,right=data[end];
        for(let i=0;i<n;i++) data[start+i*stride]-=d[i]/6;
        data[start-stride]=6*left-4*data[start]-data[start+stride];
        data[end+stride]=6*right-4*data[end]-data[end-stride];
    }
}

function weights(t) {
    const v=1-t;
    return [v**3/6,(4-3*t*t*(2-t))/6,(4-3*v*v*(2-v))/6,t**3/6];
}

// Resample a baseFE at the child's physical coordinates, including the
// constant edge extension when the child spans a larger domain.
function axis(n,limits,baseN,origin,scale) {
    return Array.from({length:n},(_,i)=>{
        const x=limits[0]+i*(limits[1]-limits[0])/(n-1);
        const u=Math.min(baseN-1,Math.max(0,(x-origin)*scale));
        const k=Math.min(baseN-2,Math.floor(u));
        return {k,w:weights(u-k)};
    });
}

export function profile(layer,base) {
    const {kind,nx,ny,x,y}=layer;
    const sx=(nx-1)/(x[1]-x[0]),sy=(ny-1)/(y[1]-y[0]),stride=nx+4;
    const rough=kind==='RandomRoughness'?roughness(layer):null;
    const data=new Float64Array(stride*(ny+2));
    const xs=base && axis(nx,x,base.nx,base.x0,base.sx);
    const ys=base && axis(ny,y,base.ny,base.y0,base.sy);
    for(let j=0;j<ny;j++) for(let i=0;i<nx;i++) {
        const u=x[0]+i/sx,v=y[0]+j/sy;
        let z;
        if(rough) z=rough[j*nx+i];
        else if(kind==='GaussianBump') {
            const dx=(u-layer.cX)/layer.sigmaX,dy=(v-layer.cY)/layer.sigmaY;
            z=layer.bumpHeight*Math.exp(-dx*dx-dy*dy);
        } else if(kind==='Waviness') {
            z=layer.amplitude*Math.cos(tau*u/layer.xWaveLength)*Math.cos(tau*v/layer.yWaveLength);
        } else throw Error('Unknown surface generator');
        if(base) {
            const bx=xs[i],by=ys[j];
            for(let r=0;r<4;r++) {
                const index=(by.k+r)*base.stride+bx.k;
                let row=0;
                for(let c=0;c<4;c++) row+=bx.w[c]*base.data[index+c];
                z+=row*by.w[r];
            }
        }
        data[(j+1)*stride+i+1]=z;
    }
    fit(data.subarray(stride),nx,1,ny,stride);
    fit(data,ny,stride,nx+2,1);
    return {data,nx,ny,stride,x0:x[0],y0:y[0],sx,sy};
}

// Only profiles actually attached to mirrors need GPU storage. Leave the
// material and grating offsets intact by packing the maps after those rows.
export function figureMaps(layers,indices) {
    const maps=new Map(),offsets=new Map();
    function build(i) {
        if(!maps.has(i)) {
            const layer=layers[i];
            maps.set(i,profile(layer,layer.base==null?null:build(layer.base)));
        }
        return maps.get(i);
    }
    let size=0;
    for(const i of indices) {
        offsets.set(i,size/4);
        size+=8+build(i).data.length;
    }
    const packed=new Float32Array(size);
    for(const [i,offset] of offsets) {
        const {data,nx,ny,stride,x0,y0,sx,sy}=maps.get(i);
        packed.set([x0,y0,sx,sy,nx-1,ny-1,stride,0],4*offset);
        packed.set(data,4*offset+8);
    }
    if(!packed.every(Number.isFinite)) throw Error('Non-finite surface map');
    return {packed,offsets};
}
