// Axis order and units match colorValue() in trace.wgsl. Each ray carries
// its value at one reference surface through the entire beamline.
export const axes=[
    ['xp','Source X′','mrad'],['zp','Source Z′','mrad'],
    ['x','Source X','µm'],['z','Source Z','µm'],['energy','Energy','eV'],
    ['mx','Mirror X','mm'],['my','Mirror Y','mm'],
    ['sx','Screen X','mm'],['sz','Screen Z','mm']
];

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

export function domain(p,maps,axis) {
    if(axis==='energy') return spectrum(p).range;
    const half={xp:3*p.divergence,zp:3*p.divergence*p.dzRatio,
        x:3*p.size,z:3*p.size*p.zRatio,mx:maps[9],my:maps[8],sx:maps[12],sz:maps[13]}[axis];
    return [-half,half];
}
