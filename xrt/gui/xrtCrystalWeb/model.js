// Coordinates in µm. x is meridional, y sagittal, z inward. The wave
// calculation uses a tangent slab at the selected entry point.
import {crystal} from './diffraction.js';
import {reflection} from './crystal.js';

export const N = 2048, STEPS = 256;
const rad = Math.PI / 180;

export async function prepare(catalog, cfg) {
    const {laue, energy, thickness: t, alpha, rotation, km, ks, rock, sigma,
        crystal:name='Si', hkl='111'} = cfg;
    const cell = catalog.crystals[name];
    const cut = reflection(cell,hkl);
    if ((km || ks) && !cell.compliance && cell.nu==null)
        throw Error('No elastic data for '+name+'. Use a flat crystal.');
    const spec = {
        optic: km || ks ? 'bent' : 'crystal', crystal:name, hkl, table: cfg.table ?? 'Chantler total',
        thickness: t/1000, geometry: laue ? 'Laue reflected' : 'Bragg reflected',
        asymmetry: alpha, rotation, rm: km ? 1/km : 0, rs: ks ? 1/ks : 0, axis: 'angle'
    };
    const {columns: [column], ray, strain} = await crystal(catalog, spec, [energy]);
    const {thetaB,sinB,ch,cb,chi0} = column;
    // Do not amplify roundoff in an extinct reflection into a full-scale map.
    const extinct = Math.hypot(...ch,...cb) < 1e-12*Math.hypot(...chi0);
    if(extinct) {ch.fill(0);cb.fill(0);}
    // Fix the wafer axes at the symmetric cut. Sweeping alpha through
    // normal incidence must not reflect the user's X and Y coordinates.
    const phi = alpha*rad + (laue ? Math.PI/2 : 0);
    const incidence = thetaB + rock*1e-6 + phi;
    const along = laue ? -1 : 1;
    const meridian = along*cfg.entry, sagittal = -along*(cfg.entryX ?? 0);
    // Project the central ray onto the local lattice normal at the surface.
    // BentLaue2D.local_n_depth gives H' proportional to
    // (sin(phi)-u*cos(phi), -v*cos(phi), cos(phi)+u*sin(phi)).
    // Retain the 2D tangent-slab approximation after this angular correction.
    const u = meridian*strain.invR, v = sagittal*strain.invS;
    const meridionalAngle = thetaB + rock*1e-6 + Math.atan(u);
    const theta = Math.asin(Math.sin(meridionalAngle)*Math.hypot(1,u)/
        Math.hypot(1,u,v*Math.cos(phi)));
    const offset = (theta-thetaB)*1e6;
    const {d0, g0, B, H, gradient, pol} = ray(column, offset);
    const v0 = 1/Math.tan(theta+phi), vh = -1/Math.tan(theta-phi);
    const h = 2*sinB*column.k*1e4; // 2π/d in radians per µm
    const {invR} = strain;
    const xx = h*Math.cos(phi)*invR, xz = h*Math.sin(phi)*invR;
    // Entrance phase f(x) = chirp*x²/2 in pytte_fourier. Transform the
    // Gaussian analytically. A delta has a constant spectrum at sigma=0.
    const chirp = (xz+vh*xx)/(vh-v0);
    const spread = 2*sigma*sigma*chirp;
    const real = sigma*sigma/(1+spread*spread);
    const imag = real*spread;
    // At large Laue cuts both characteristics may travel to the same side.
    const lo = laue ? Math.min(0, v0*t) : 0;
    const hi = laue ? Math.max(0, vh*t) : (v0-vh)*t;
    const pad = Math.max(.14*(hi-lo), 3.5*sigma, 1);
    const left = lo-pad, right = hi+pad;
    // In Laue, follow the fan centre rather than spending Fourier samples on
    // empty space at large asymmetry. In Bragg, pad for long reflected tails.
    const drift = laue ? .5*(v0+vh) : 0;
    const width = laue ? Math.max(4,1.35*(vh-v0)*t+14*sigma) : 3*(right-left);
    const dx = width/N, center = laue ? 0 : (right+left)/2;
    // A point impulse has a constant spectrum. Translating its integration
    // variable changes only the endpoint phase. Cover both faces when
    // possible. For an unresolved Bragg sweep keep the entrance in band.
    const coeff = cfg.pi ? pol : 1;
    const coupling = Math.sqrt(Math.hypot(...B)*Math.hypot(...H))*Math.abs(coeff);
    const bandwidth = .75*Math.PI*Math.abs(vh-v0)/dx;
    const halfSweep = gradient*t/2;
    const undersampled = sigma ? Math.PI**2*real/dx**2 < 8 :
        Math.abs(halfSweep)+2*coupling > bandwidth;
    // For a point excitation a single normalized kernel covers the whole
    // diffracted Laue section. Use it where the FFT misses the strain sweep.
    // Outside the tested two-envelope range retain the FFT and its warning.
    const sweep = Math.abs(gradient)*t*t/4;
    let fan = null;
    if (laue && !sigma && !cfg.forward && undersampled && sweep>0 && sweep<=catalog.fanLimit) {
        const factor = coeff*coeff/Math.abs(gradient);
        const re = factor*(B[0]*H[0]-B[1]*H[1]);
        // Reversing the gradient and conjugating BH conjugates the kernel.
        const im = -Math.sign(gradient)*factor*(B[0]*H[1]+B[1]*H[0]);
        if (re<0 && Math.hypot(re,im)<=4 && Math.abs(im)<.1) {
            const scale = (coeff*Math.hypot(...H)/(vh-v0))**2;
            fan = {coefficients:catalog.coefficients, coupling:[re,im], sweep, scale,
                attenuation:t*(d0[1]-2*g0[1]), imbalance:t*d0[1]};
        }
    }
    const detuning = sigma ? d0[0] : (!laue && undersampled ? 0 : halfSweep);
    const dz = t/STEPS;
    const substeps = Math.max(1, Math.ceil(dz*Math.max(
        Math.sqrt(70*Math.abs(gradient)), Math.sqrt(Math.hypot(...B)*Math.hypot(...H))/1.5,
        Math.abs(d0[1])/8)));
    if (!fan && substeps > 192) throw Error('This bend needs too many depth steps. Reduce curvature, thickness or asymmetry.');
    const params = new Float32Array([
        detuning, d0[1], ...g0, ...B.map(v=>v*coeff), ...H.map(v=>v*coeff),
        gradient, v0, vh, dz, real, imag, center, dx,
        laue ? 1 : 0, substeps, fan ? 2 : sigma === 0 ? 1 : 0, cfg.forward ? 1 : 0,
        left, right, t, drift
    ]);
    return {...cfg, crystal:name, cut, extinct, params, left, right, width, dx, center, strain, phi, theta, thetaB, v0, vh,
        along, incidence, meridian, sagittal, drift, chirp, offset, gradient, fan,
        undersampled:undersampled && !fan};
}
