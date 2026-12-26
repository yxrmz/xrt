import {maxMaps,packMagnet} from './propagation.js';

export function defaultAxis(name='') {
    const file=name.split('/').at(-1);
    return file==='lens1.xml' || file==='lens3.xml'?'xzprime':'energy';
}

// Axial divergence varies along a path. The other axes use one reference
// value per ray. Order and units match colorValue() in trace.wgsl.
export const axes=[
    ['xp','Source X′','mrad'],['zp','Source Z′','mrad'],
    ['x','Source X','µm'],['z','Source Z','µm'],['energy','Energy','eV'],
    ['mx','Mirror X','mm'],['my','Mirror Y','mm'],
    ['xzprime','xzprime (axial)','mrad'],
    ['sx','Screen X','mm'],['sz','Screen Z','mm']
];
export const xzprimeIndex=axes.findIndex(([key])=>key==='xzprime');

// First pair identifies the distribution and filament mode. The remaining
// pairs are either an inverse CDF for lines or two distribution parameters.
export function spectrum(p) {
    const kind=['lines','flat','normal'].indexOf(p.distE);
    const values=p.energies;
    const a=values[0], b=values[1];
    const data=[kind,Number(!!p.filamentBeam)];
    let lo=a,hi=a;
    if(kind<0 || !(a>0) || !values.every(Number.isFinite))
        throw Error('Enter valid energies in eV.');
    if(kind===0) {
        const lines=values.filter(v=>v!==0);
        const weights=p.energyWeights??lines.map(()=>1);
        const total=weights.reduce((sum,w)=>sum+w,0);
        if(lines.some(v=>v<0) || weights.length!==lines.length ||
           weights.some(w=>w<0) || !Number.isFinite(total) || total<=0)
            throw Error('Use positive energies and one nonnegative weight per line.');
        let sum=0;
        lines.forEach((v,i)=>{
            sum+=weights[i];
            if(weights[i]>0) data.push(v,sum/total);
            lo=Math.min(lo,v);
            hi=Math.max(hi,v);
        });
        const pad=(hi-lo)*.04;
        lo-=pad;
        hi+=pad;
    } else if(kind===1) {
        hi=values.length===2 && b ? b : a;
        if(hi<a) throw Error('The upper energy must be at least the lower energy.');
        data.push(a,hi-a);
    } else {
        // Same broad-sigma fallback as raycing.sources.geoms.make_energy.
        const sigma=values.length===2 && Math.abs(b)<=.1*a ? Math.abs(b) : 0;
        lo=a-3*sigma;
        hi=a+3*sigma;
        data.push(a,sigma);
    }
    if(lo===hi) { lo-=1; hi+=1; }
    // Form offsets in JS before converting to FP32. Narrow lines near
    // 9 keV can be much closer than one FP32 step in absolute energy.
    for(let i=2;i<data.length;i+=2) data[i]-=a;
    return {data:new Float32Array(data),range:[lo,hi]};
}

function sourceDomain({params:p,index,widths,profiles,angle},axis,line) {
    if(axis==='energy') return spectrum(p).range;
    const k={xp:2,zp:3,x:0,z:1}[axis];
    if(k!==undefined) {
        if(p.magnet && k>=2) {
            if(p.magnet.undulator) {
                const d=line.nodes[index].axes[1];
                const center=1000*d[k===2?0:2]/d[1];
                const half=1000*(packMagnet(p)[k+2]+3*widths[k])/(d[1]*d[1]);
                return [center-half,center+half];
            }
            const half=k===2?p.xPrimeMax:p.zPrimeMax;
            const spread=Math.hypot(widths[k],k===2 && !p.magnet.K?1/p.magnet.gamma:0);
            const width=half+3000*spread;
            return [-width,width];
        }
        const center=axis==='xp'?angle*1000:0;
        const half=widths[k]*1000*(profiles[k]==='flat' ? .5 : 3)||1;
        return [center-half,center+half];
    }
}

export function domain(p,maps,axis,line) {
    if(axis==='xzprime') return line.divergence;
    if(['energy','xp','zp','x','z'].includes(axis)) {
        const spans=line.emitters.map(e=>sourceDomain(e,axis,line));
        return [Math.min(...spans.map(r=>r[0])),Math.max(...spans.map(r=>r[1]))];
    }
    const ref=line.nodes[line.reference];
    const screen=axis==='sx'||axis==='sz';
    if(screen || ref.kind==='slit' || ref.kind==='source') {
        const i=4*(screen?line.screen:line.reference)+Number(axis==='sz'||axis==='my');
        const mid=maps[4*maxMaps+i];
        return [mid-maps[i],mid+maps[i]];
    }
    const half=Math.max(...line.nodes.map((e,i)=>{
        if(!e.reference) return 0;
        const j=4*i+Number(e.exit?axis==='my':axis==='mx');
        return maps[j]+Math.abs(maps[4*maxMaps+j]);
    }));
    return [-half,half];
}
