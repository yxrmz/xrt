// Crystal cell, diffraction geometry and elasticity use FP64 throughout.
import {scattering, multiply} from './materials.js';

const dot = (a, b) => a.reduce((sum, v, i) => sum + v*b[i], 0);
const product = (a, b) => a.map(row => b[0].map((_, i) =>
    row.reduce((sum, v, j) => sum + v*b[j][i], 0)));

export function reflection(cell, text) {
    // Match commons.crystalscan.parse_hkl for signed and compact triples.
    const raw = text.trim().replace(/^[()[\]]+|[()[\]]+$/g, '').replaceAll('−', '-').trim();
    let parts = raw.split(/[,;\s]+/);
    if (parts.length === 1) {
        parts = raw.match(/[+-]?\d/g) ?? [];
        if (parts.join('') !== raw) parts = [];
    }
    const hkl = parts.map(Number);
    if (parts.length !== 3 || parts.some(p => !/^[+-]?\d+$/.test(p)) ||
        !hkl.every(Number.isSafeInteger) || !hkl.some(Boolean))
        throw new Error('Enter three Miller indices, e.g. 111 or 1, −1, 1. At least one must be nonzero.');
    const vector = cell.reciprocal.map(row => dot(row, hkl));
    const d = 2*Math.PI/Math.hypot(...vector);
    return {hkl, vector, d};
}

export async function structure(cell, {hkl, d}, table) {
    // Sum site phases once per element. Each energy changes only f1 and f2.
    const atoms = await Promise.all(Object.entries(cell.atoms).map(async ([symbol, atom]) => {
        const {z, coeff, sites} = atom;
        let f0 = coeff[5], count = 0, x = 0, y = 0;
        for (let i = 0; i < 5; ++i) f0 += coeff[i]*Math.exp(-coeff[i+6]/(4*d*d));
        for (const site of sites) {
            const phase = 2*Math.PI*dot(hkl, site), w = site[3];
            count += w;
            x += w*Math.cos(phase);
            y += w*Math.sin(phase);
        }
        return {z, f0, count, x, y, scatter:await scattering(table, symbol)};
    }));
    return (energy, wavelength) => {
        const chi0 = [0,0], ch = [0,0], cb = [0,0];
        const unit = cell.chi*wavelength**2;
        for (const {z, f0, count, x, y, scatter} of atoms) {
            const [f1, f2] = scatter(energy);
            chi0[0] += unit*count*(z+f1);
            chi0[1] -= unit*count*f2;
            const f = [unit*(f0+f1), -unit*f2];
            const plus = multiply(f, [x, -y]), minus = multiply(f, [x, y]);
            for (let i = 0; i < 2; ++i) {
                ch[i] += plus[i];
                cb[i] += minus[i];
            }
        }
        return {chi0, ch, cb};
    };
}

export function orientationMatrix([x, y, z], phi, rotation, surfaceAzimuth=0) {
    // TTcrystal aligns the reciprocal vector with z, rotates in-plane
    // about z and finally tilts the crystal about y into the surface frame.
    const r = Math.hypot(x, y), u = r ? y/r : 0, v = r ? -x/r : -1;
    const angle = Math.acos(Math.max(-1, Math.min(1, z/Math.hypot(x, y, z))));
    const c = Math.cos(angle), s = Math.sin(angle);
    const align = [
        [c+u*u*(1-c), u*v*(1-c), v*s],
        [u*v*(1-c), c+v*v*(1-c), -u*s],
        [-v*s, u*s, c]
    ];
    const a = Math.cos(rotation), b = Math.sin(rotation);
    const p = Math.cos(phi), q = Math.sin(phi);
    const cut = product(product([[p,0,q],[0,1,0],[-q,0,p]],
                                 [[a,-b,0],[b,a,0],[0,0,1]]), align);
    // Rotate the cut crystal into the fixed bending axes of the wafer.
    if (!surfaceAzimuth) return cut;
    const C = Math.cos(surfaceAzimuth), S = Math.sin(surfaceAzimuth);
    return product([[C,-S,0],[S,C,0],[0,0,1]], cut);
}

export function compliance(cell, vector, phi, rotation, surfaceAzimuth=0) {
    if (!cell.compliance) throw new Error('Elastic constants unavailable. Choose a flat crystal or another material.');
    const R = orientationMatrix(vector, phi, rotation, surfaceAzimuth);
    // Voigt notation uses twice the tensor shear strain.
    const axes = [[0,0],[1,1],[2,2],[1,2],[0,2],[0,1]];
    const M = axes.map(([i,j]) => axes.map(([k,l]) =>
        (R[i][k]*R[j][l]+R[i][l]*R[j][k])*(i === j ? .5 : 1)));
    return product(M, cell.compliance).map(row => M.map(col => dot(row, col)));
}
