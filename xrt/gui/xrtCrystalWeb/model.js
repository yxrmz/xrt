// Coordinates in µm. x is meridional, y sagittal, z inward. The wave
// calculation uses a tangent slab at the selected entry point.
import {crystal} from './diffraction.js';
import {reflection} from './crystal.js';

export const N = 2048, STEPS = 256;
const rad = Math.PI / 180;

// The diffraction plane intersects each depth at a line parallel to e.
// Its origin moves perpendicular to e by 'skew' per µm of inward depth.
export function sectionPoint(m, s, depth, transverse=0) {
    const {ex,ey,skew}=m;
    const r=transverse+skew*depth;
    return [m.meridian+ex*s-ey*r, m.sagittal+ey*s+ex*r, depth];
}

export function sectionCorners(m, transverse=0) {
    const {left,right,thickness:t}=m;
    return [sectionPoint(m,left,0,transverse),sectionPoint(m,right,0,transverse),
            sectionPoint(m,right,t,transverse),sectionPoint(m,left,t,transverse)];
}

// Local reciprocal vector at the entrance, to first order in the surface
// slopes u and v. Use the same rotation for the field and the cutaway.
export function localNormal([hx,hy,hz],u,v) {
    return [hx-u*hz,hy-v*hz,hz+u*hx+v*hy];
}

// Set beam skew about H, then rotate the whole section around +Z.
// Use outward Z for the unit directions and inward depth for transport.
function geometry(cfg, thetaB, phi, strain, h) {
    const {laue,rock,azimuth=0,surfaceAzimuth=0}=cfg;
    const along=laue ? -1 : 1;
    const meridian=along*cfg.entry, sagittal=-along*(cfg.entryX ?? 0);
    const sp=Math.sin(phi), cp=Math.cos(phi);
    const ca=Math.cos(azimuth*rad), sa=Math.sin(azimuth*rad);
    const cs=Math.cos(surfaceAzimuth*rad), ss=Math.sin(surfaceAzimuth*rad);
    const rotate=(x,y)=>[cs*x-ss*y,ss*x+cs*y];
    const normal=[sp*cs,sp*ss,cp];
    function direction(angle) {
        const c=Math.cos(angle), s=Math.sin(angle);
        return [...rotate(c*ca*cp-s*sp,c*sa), -c*ca*sp-s*cp];
    }
    const nominal=thetaB+rock*1e-6;
    const beam=direction(nominal);
    const {invR,invS,c1,c2,c3}=strain;
    // Keep the incident beam fixed as the entry point moves. Project it
    // onto the local reciprocal vector from BentLaue2D.local_n_depth.
    const [nx,ny,nz]=localNormal(normal,meridian*invR,sagittal*invS);
    const sine=-(beam[0]*nx+beam[1]*ny+beam[2]*nz)/Math.hypot(nx,ny,nz);
    const theta=Math.asin(Math.min(1,sine));
    const [x0,y0,incident]=direction(theta);
    const [xh,yh,outgoing]=direction(-theta);
    if (!(nominal>0 && nominal<=Math.PI/2 && theta>0 && theta<Math.PI/2))
        throw Error('The angle to the planes must be between 0° and 90°. Check rocking and beam entry.');
    if (!(incident < -1e-10 && (laue ? outgoing < -1e-10 : outgoing > 1e-10))) {
        const limit=Math.acos(Math.min(1,Math.abs(Math.tan(theta)*cp/sp)))/rad;
        throw Error(laue && limit>0 ? 'Laue requires |beam skew| below '+limit.toFixed(3)+'° at this cut.' :
            'The beam crosses the wrong face for this geometry. Check the cut, rocking and beam skew.');
    }
    const length=Math.hypot(ca,cp*sa);
    const [ex,ey]=rotate(ca/length,cp*sa/length);
    const skew=sp*sa/length;
    const ax=-x0/incident, ay=-y0/incident, bx=-xh/outgoing, by=-yh/outgoing;
    const v0=ex*ax+ey*ay, vh=ex*bx+ey*by;
    // Contract the Hessian of Phi = H.u with the two characteristics
    // (ax,ay,1), (bx,by,1), and with the surface trace (ex,ey,0).
    const [hx,hy]=normal;
    const gradient=h*(cp*(c1+invR*ax*bx+invS*ay*by)+
        hx*(c2+invR*(ax+bx))+hy*(c3+invS*(ay+by)));
    const chirp=h*(invR*ex*(cp*bx+hx)+invS*ey*(cp*by+hy))/(vh-v0);
    const phiSS=h*cp*(invR*ex*ex+invS*ey*ey);
    // Derivative of Lh Phi across the surface trace, at fixed s and z.
    const crossGradient=h*(-invR*ey*(cp*bx+hx)+invS*ex*(cp*by+hy));
    return {azimuth,surfaceAzimuth,normal,along,meridian,sagittal,beam,theta,incident,outgoing,ex,ey,skew,
            offset:(theta-thetaB)*1e6,v0,vh,gradient,chirp,phiSS,crossGradient};
}

export async function prepare(catalog, cfg) {
    const {laue, energy, thickness: t, alpha, rotation, km, ks, sigma,
        crystal:name='Si', hkl='111'} = cfg;
    const cell = catalog.crystals[name];
    const cut = reflection(cell,hkl);
    if ((km || ks) && !cell.compliance && cell.nu==null)
        throw Error('No elastic data for '+name+'. Use a flat crystal.');
    const spec = {
        optic: km || ks ? 'bent' : 'crystal', crystal:name, hkl, table: cfg.table ?? 'Chantler total',
        thickness: t/1000, geometry: laue ? 'Laue reflected' : 'Bragg reflected',
        asymmetry: alpha, rotation, surfaceAzimuth: cfg.surfaceAzimuth,
        rm: km ? 1/km : 0, rs: ks ? 1/ks : 0, axis: 'angle'
    };
    const {columns: [column], coefficients, strain} = await crystal(catalog, spec, [energy]);
    const {thetaB,ch,cb,chi0} = column;
    // Do not amplify roundoff in an extinct reflection into a full-scale map.
    const extinct = Math.hypot(...ch,...cb) < 1e-12*Math.hypot(...chi0);
    if(extinct) {ch.fill(0);cb.fill(0);}
    // Fix the wafer axes at the symmetric cut. Sweeping alpha through
    // normal incidence must not reflect the user's X and Y coordinates.
    const phi = alpha*rad + (laue ? Math.PI/2 : 0);
    const section=geometry(cfg,thetaB,phi,strain,2*Math.PI*1e4/cut.d);
    const {theta,incident,outgoing,v0,vh,gradient,chirp}=section;
    const {d0,g0,B,H,pol}=coefficients(column,theta,incident,outgoing);
    // Entrance phase f(x) = chirp*x²/2 in pytte_fourier. Transform the
    // Gaussian analytically. A delta has a constant spectrum at sigma=0.
    const spread = 2*sigma*sigma*chirp;
    const real = sigma*sigma/(1+spread*spread);
    const imag = real*spread;
    // Include the forward edge even when both slopes have the same sign.
    // A reflected Bragg path can travel (v0-vh)*t along the entrance face.
    const lo = Math.min(0, v0*t);
    const hi = laue ? Math.max(0, vh*t) : Math.max(v0,v0-vh)*t;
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
    const model = {...cfg, ...section, crystal:name, cut, extinct, params, left, right, width, dx, center, strain, phi, thetaB, drift, fan,
        k:column.k*1e4,
        dReal:d0[0],gReal:g0[0],qShift:(detuning-d0[0])/(vh-v0),
        undersampled:undersampled && !fan};
    if (cfg.sigmaT>0) prepareBeam(model, column.k*1e4, 2*Math.PI*1e4/cut.d, substeps,d0[0]);
    return model;
}

// s follows the surface trace. r is transverse to it in the entrance face,
// translating by skew*z at depth z. Phi is relative to the entry tangent.
function prepareBeam(m,k,h,substeps,detuning) {
    if (!(m.sigma>0)) throw Error('For a 3D beam set both beam widths above zero. Set transverse σ to 0 for a section.');
    const {laue,thickness:t,skew,sigmaT,incident,outgoing,strain}=m;
    const {invR,invS,c1,c2,c3}=strain;
    const [hx,hy,hz]=m.normal;
    const nx=laue ? 512 : 1024, ny=laue ? 128 : 64, nz=128;
    const width=laue ? m.width : 1.2*(m.right-m.left);
    const dx=width/nx;
    // Paraxial dispersion in r only. The signed z cosines also cover
    // counterpropagating waves in a flat Bragg plate.
    const a0=-(1+skew*skew)/(2*k*incident), ah=-(1+skew*skew)/(2*k*outgoing);
    const phase=[h*hz*invR,h*hz*invS,h*hx*invR,h*hy*invS,h*(hx*c2+hy*c3+hz*c1)];
    // Even a bent plate separates in transverse frequency if Phi has no
    // r dependence (e.g. a coplanar, purely meridional bend).
    const spectralR=phase[0]*m.ey===0 && phase[1]*m.ex===0 &&
        phase[2]*m.ey===phase[3]*m.ex;
    const spread=laue || spectralR ? t*Math.max(Math.abs(a0),Math.abs(ah))/sigmaT : 0;
    const dr=12*Math.hypot(sigmaT,spread)/ny;
    const steps=substeps*STEPS/nz;
    // A spherical input, expanded on the entrance tangent. Project offsets
    // onto the plane normal to the central ray before forming k rho²/(2p).
    const scale=laue && m.sourceDistance>0 ? k/(2e6*m.sourceDistance) : 0;
    const bs=m.ex*m.beam[0]+m.ey*m.beam[1],br=m.ex*m.beam[1]-m.ey*m.beam[0];
    const inputPhase=[scale*(1-bs*bs),-2*scale*bs*br,scale*(1-br*br)];
    m.grid3d={nx,ny,nz,dx,dr,a0,ah,phase,spectralR,detuning,inputPhase};
    m.params[11]=t/nz;
    m.params[15]=dx;
    m.params[17]=steps;
    m.params[18]=3;
    // Check both the input curvature and phase ramps from the bend.
    // Dh contains the transverse lattice phase even in coplanar Laue,
    // where crossGradient vanishes. Test both beams out to 3.5 sigma.
    const rr=phase[0]*m.ey**2+phase[1]*m.ex**2;
    const sr=(phase[1]-phase[0])*m.ex*m.ey;
    const slopeR=Math.max(Math.abs(2*inputPhase[2]),Math.abs(2*inputPhase[2]-rr));
    const slopeS=Math.max(Math.abs(inputPhase[1]),Math.abs(inputPhase[1]-sr));
    const maxQ=4/sigmaT+Math.abs(m.crossGradient)*t+3.5*(slopeR*sigmaT+slopeS*m.sigma);
    const alongQ=4/m.sigma+3.5*(Math.abs(m.chirp-2*inputPhase[0])*m.sigma+
        Math.abs(inputPhase[1])*sigmaT);
    m.undersampled=dx*alongQ>Math.PI*.85 || dr*maxQ>Math.PI*.85;
}
