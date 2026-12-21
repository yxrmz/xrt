// The two columns share a bilayer period. Heights are in nm, measured
// from the groove floor. The diagram and shader plan use the same offsets.
export function stackProfile({preset = 'etched', depth, top, bottom, pairs}) {
    if (!['etched','coated','checkerboard'].includes(preset))
        throw new Error('Unknown multilayer grating preset.');
    if (preset === 'checkerboard' && top.width !== bottom.width)
        throw new Error('Checkerboard requires equally thick layers.');
    const relief = preset === 'etched' ? 0 : preset === 'checkerboard' ? bottom.width : depth;
    const period = bottom.width + top.width;
    if (!(Number.isFinite(relief) && relief >= 0 && top.width > 0 && bottom.width > 0 &&
          Number.isInteger(pairs) && pairs > 0 && Number.isFinite(period*pairs)))
        throw new Error('Check the grating depth, layer thicknesses and pair count.');
    return {relief, period, height:period*pairs, coated:preset !== 'etched'};
}

// Equivalent to grating_multilayer._plan for the common bilayer presets.
// Split at the ends of the stacks and merge interfaces within one period
// per region. Terminate each cell with its repeat count for binary doubling.
export function stackPlan(cfg) {
    const {relief,period,height,coated} = stackProfile(cfg);
    const groove = coated ? height : 0;
    const regions = [...new Set([0, relief, groove, relief+height])].sort((a,b) => a-b);
    const layers = [];
    const tolerance = 16*Number.EPSILON*(relief+height);
    function cell(start, length, repeats) {
        const cuts = [0,length];
        function column(base, stop, outside) {
            if (start < base || start >= stop) return () => outside;
            const offset = (start-base)%period;
            for (const boundary of [cfg.bottom.width,period]) {
                let next = boundary-offset;
                if (next <= tolerance) next += period;
                cuts.push(next,next+period);
            }
            return z => (offset+z)%period < cfg.bottom.width ? 2 : 3;
        }
        const land = column(relief,relief+height,start < relief ? 1 : 0);
        const gap = column(0,groove,0);
        let low = 0;
        for (const high of cuts.sort((a,b) => a-b)) {
            if (high-low <= tolerance || high > length) continue;
            const mid = (low+high)/2;
            layers.push([10*(high-low),land(mid),gap(mid),0]);
            low = high;
        }
        layers.at(-1)[3] = repeats;
    }
    for (let i = 1; i < regions.length; i++) {
        const start = regions[i-1], length = regions[i]-start;
        if (length <= tolerance) continue;
        const periodic = start >= relief || start < groove;
        const count = periodic ? Math.floor((length+tolerance)/period) : 0;
        if (count > 1) {
            cell(start,period,count);
            const tail = length-count*period;
            if (tail > tolerance) cell(start+count*period,tail,1);
        } else cell(start,length,1);
    }
    // Layer in grating_multilayer.wgsl is f32 width (Å) followed by three u32s.
    const plan = new Uint32Array(4*layers.length), widths = new Float32Array(plan.buffer);
    layers.forEach(([width,land,gap,count],i) => {
        widths[4*i] = width;
        plan.set([land,gap,count],4*i+1);
    });
    return {plan,layers,height:10*height,relief:10*relief};
}
