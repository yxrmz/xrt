// r is the grazing cutoff index. The +m order opens at r = m.
// The thresholds below are empirical margins, not bounds on the error.
// Return the symmetric half-width, or zero for the 8+4+4 projection.
export function scanBasis(cfg, {step, k, chi}, angle) {
    const theta = angle*Math.PI/180;
    const r = 2*Math.sin(theta/2)**2/step;
    const z = Math.sin(theta);
    const lowOrder = Math.abs(cfg.order) <= 1;
    if (cfg.aspect === 1 || cfg.order > r+1e-8)
        return cfg.optic === 'laminar' ? 0 : 7;
    const laminar = cfg.optic === 'laminar';
    // First Fourier coefficient of the binary susceptibility divided
    // by the spacing of adjacent squared normal wave numbers. For stacks
    // use the stronger of the two layer contrasts with vacuum.
    const delta = laminar ? Math.hypot(...chi[0]) :
        Math.max(Math.hypot(...chi[1]),Math.hypot(...chi[2]));
    // A narrow land can have a small first harmonic but a broad tail.
    // For shrinking the basis use the envelope |chi_m| <= delta/(pi*m)
    // instead of counting the first harmonic's sine factor as a saving.
    const envelope = delta/(2*Math.PI*step*Math.abs(Math.cos(theta)));
    const coupling = envelope*Math.sin(Math.PI*cfg.aspect);
    if (laminar) {
        // Very thick grooves can exhaust the reduced solver's pole retry.
        const deep = 10*k*cfg.depth*Math.sqrt(z*z+delta) > 128;
        if (coupling > 1.5) {
            if (delta > .4) {
                // In the VUV even the opposite, backward grazing cutoff
                // can lie close to the edge of a wide Fourier basis.
                const backward = (1+Math.cos(theta))/step;
                return backward > 110 ? 165 : 125;
            }
            if (r < .5 || coupling > 3) return 45;
        } else if (!deep && r < .95 && Math.abs(cfg.order) === 1) return 0;
        if (Math.abs(cfg.order) === 1 && !deep && envelope < .65)
            return envelope < .3 ? 3 : 5;
        if (envelope < .9 && Math.abs(cfg.order) < 4) return 7;
        return 15;
    }
    // Keep several orders beyond the requested beam. Check both the
    // incoming and diffracted grazing angles for a first Bragg peak.
    const shift = cfg.order*step;
    const exit = Math.sqrt(Math.max(0, z*z-shift*(2*Math.cos(theta)+shift)));
    const scale = (cfg.top.width+cfg.bottom.width)*10*k/Math.PI;
    const bragg = z*scale, other = exit*scale;
    const resonance = Math.min(bragg,other) <= 1.2 && Math.max(bragg,other) >= .8;
    if (r >= 4 || resonance || Math.abs(cfg.order) >= 5 || coupling > 2) return 15;
    if (lowOrder && r < 2 && envelope < .18) return 3;
    if (lowOrder && r < 3.5 && envelope < .28) return 5;
    return 7;
}

// Keep the stack solver symmetric. Estimate the omitted coupling from
// the incident and requested beams before doing any matrix work. The
// margins are empirical for the three stock profiles, not error bounds.
export function stackSelector(cfg) {
    const {order, aspect, pairs, top, bottom, preset = 'etched'} = cfg;
    const transmit = cfg.geometry === 'transmitted';
    const etched = preset === 'etched', throughLand = transmit && etched;
    const period = top.width+bottom.width;
    const margin = .06+1/pairs;
    // Binary land coefficients for the first omitted orders ±8..±15.
    const harmonics = Array.from({length:16+Math.abs(order)}, (_,d) =>
        d ? Math.abs(Math.sin(Math.PI*aspect*d))/(Math.PI*d) : aspect);
    const omitted = [];
    for (let n=8; n<=15; ++n) omitted.push(-n,n);
    return function select({chi,step,k}, angle) {
        const theta = angle*Math.PI/180, t = Math.cos(theta), z = Math.sin(theta);
        const r = 2*Math.sin(theta/2)**2/step;
        if (aspect === 1 || order > r+1e-8) return 7;
        const extent = Math.max(r,r-order);
        const contrast = Math.max(Math.hypot(...chi[1]), Math.hypot(...chi[2]));
        // Sum squared Bethe ratios. Factor D_q-D_src to avoid subtracting
        // nearly equal squared normal wave numbers at grazing incidence.
        let sum = 0;
        for (const src of [0,order]) {
            for (const q of omitted) {
                const spacing = Math.abs((q-src)*step*(2*t+(q+src)*step));
                const coupling = contrast*harmonics[Math.abs(q-src)];
                sum += spacing ? (coupling/spacing)**2 : 1;
            }
        }
        const tail = Math.sqrt(sum);
        // In bilayer Bragg units, include refraction in both beams.
        // Etched grooves dilute the average susceptibility with vacuum.
        const mean = (bottom.width*chi[1][0]+top.width*chi[2][0])/period *
            (etched ? aspect : 1);
        const scale = period*10*k/Math.PI;
        const shift = order*step;
        const incident = scale*Math.sqrt(Math.max(0,z*z+mean));
        const exit = scale*Math.sqrt(Math.max(0,z*z-shift*(2*t+shift)+mean));
        const peak = Math.max(1,Math.round((incident+exit)/2));
        const high = Math.max(incident,exit);
        const bragg = Math.min(incident,exit) < peak+margin && high > peak-margin;
        // Propagation through an etched stack also accumulates phase
        // errors off peak. Use the wider widths directly, without retries.
        const wide = extent >= 7;
        if ((wide && bragg && peak > 1) || (throughLand && extent >= 5 && tail > .016))
            return 15;
        // Both columns reflect coherently in offset stacks, even when
        // the cutoff lies well inside the original ±7 window.
        if ((!transmit && bragg && (!etched || wide)) ||
            (throughLand && extent >= 4) || Math.abs(order) >= 5) return 11;
        const first = contrast*harmonics[1]/(2*step*Math.abs(t));
        if (throughLand && (high > .75 || first > .4)) return 9;
        if ((wide && tail > .04) || (bragg && tail > .018) || tail > .095) return 8;
        return 7;
    };
}

// Predict the number of explicit waves in the reduced solver. Keep the
// original 0..-7 and both perturbative quartets. Newly open waves on the
// opposite side can no longer be represented by the quartets alone.
export function reducedSelector(cfg) {
    const {order} = cfg, cover = Math.abs(order);
    const blaze = cfg.optic === 'blazed';
    const front = blaze ? Math.tan(cfg.blaze*Math.PI/180) : 0;
    const back = blaze ? Math.tan(cfg.antiblaze*Math.PI/180) : 0;
    const fraction = blaze ? front/(front+back) : cfg.aspect;
    const first = Math.sin(Math.PI*fraction);
    return function select({chi,step},angle) {
        const theta = angle*Math.PI/180, t = Math.cos(theta), z = Math.sin(theta);
        const r = 2*Math.sin(theta/2)**2/step;
        if (order > r+1e-8 || fraction === 1) return 8;
        // Bethe ratio for adjacent beams near incidence and exit. Factor
        // D_j-D_(j+1) before subtraction. Retain an envelope for narrow
        // grooves, where a small first harmonic can hide a long tail.
        const shift = order*step;
        const spacing = Math.max(0,2*Math.min(t,t+shift)-step)*step;
        const contrast = Math.hypot(...chi[0]);
        const envelope = spacing ? contrast/(Math.PI*spacing) : Infinity;
        if (!blaze) {
            if (envelope*first > 2.5) return 16;
            const tolerance = order === 0 ? .17 : order === -1 ? .24 : .5;
            if (r < .95 || (envelope*first < tolerance && envelope < .65)) return 8;
            return r > 4 && envelope > 1.2 ? 16 : 12;
        }
        // The mixed derivative couples the two facets. Also cover the
        // peaks of their incident and exit Fourier projections.
        const exit = Math.sqrt(Math.max(0,z*z-shift*(2*t+shift)));
        const normal = Math.max(z,exit);
        const coupling = first*Math.max(envelope,normal*(front+back)/(Math.PI*step));
        const extent = normal*Math.max(front,back)/step + 2*Math.max(0,cover-1);
        // Once several opposite orders propagate the projected modes
        // can cross the matrix-sign split even for shallow facets.
        if (r >= 9) return 28;
        if (cover <= 1 && r < .7 && coupling < 2) return 8;
        if (extent < 12 && coupling < 2.85) return 12;
        if (extent < 14 && coupling < 3.2) return 16;
        if (extent < 16.5 && coupling < 3.9) return 20;
        return 24;
    };
}
