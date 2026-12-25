"""Check the local 3D beam against FP64 and measure completed WebGPU calls.

Run python -m tests.gui.benchmark_crystal_beam from the checkout. Requires
Chrome, Node with Playwright and the normal xrt GUI Python environment.
"""
import argparse
import base64
import json
from pathlib import Path
import subprocess
import tempfile
import time
from dataclasses import replace

import numpy as np
from scipy.fft import fft2, ifft2
from scipy.spatial.transform import Rotation

from tests.gui.test_xrtCrystalWeb import local_slab, phase_hessian
from xrt.backends.raycing.materials import crystals, pytte_fourier as tt
from xrt.backends.raycing.physconsts import CH
from xrt.gui.xrtCrystalWeb.__main__ import build


def cases():
    base = dict(crystal='Si', hkl='111', indices=[1, 1, 1], energy=10000,
                sigma=3., sigmaT=5., km=0., ks=0., entry=0., entryX=0.,
                rotation=0., alpha=0., rock=0., laue=True, forward=False, pi=False,
                thickness=100.)
    yield 'Flat Laue σ', base
    yield 'Narrow Laue π', dict(base, pi=True, forward=True, sigmaT=.05, thickness=300.)
    bent = dict(base, km=.33, ks=-.5, alpha=8.)
    yield 'Bent Laue σ', bent
    yield 'Skew Laue π', dict(bent, pi=True, surfaceAzimuth=35., azimuth=12., rotation=17.)
    bragg = dict(base, laue=False, rock=25., sigma=5.)
    yield 'Flat Bragg σ', bragg
    yield 'Flat Bragg π', dict(bragg, pi=True, forward=True, sigmaT=.25)
    yield 'Meridional Bragg π', dict(bragg, km=.2, pi=True, sigmaT=.25, thickness=50.)
    yield 'Bent Bragg σ', dict(bragg, km=.2, ks=-.5, surfaceAzimuth=30., thickness=50.)
    yield 'Bent Bragg π', dict(bragg, km=.2, ks=-.5, pi=True, forward=True, thickness=50.)
    yield 'Thick Laue σ', dict(base, energy=50000., alpha=44., thickness=5000.,
                               km=.1, rock=300., sigma=3.)


def capture(site, configs, repeats):
    run = subprocess.run(['node', str(Path(__file__).with_suffix('.cjs')), str(site)],
                         input=json.dumps(dict(cases=configs, repeats=repeats)),
                         capture_output=True, text=True, timeout=180)
    if run.returncode:
        raise RuntimeError(run.stderr)
    return json.loads(run.stdout)


def unpack(row):
    grid = row['model']['grid3d']
    return np.array([np.frombuffer(base64.b64decode(p), dtype='<c8').reshape(
        grid['ny'], grid['nx']) for p in row.pop('planes')])


def axes(m):
    grid = m['grid3d']
    (nx, ny, dx, dy) = (grid[k] for k in ('nx', 'ny', 'dx', 'dr'))
    x = (np.arange(nx)-nx//2)*dx + m['center']
    r = (np.arange(ny)-ny//2)[:, None]*dy
    q = 2*np.pi*np.fft.fftfreq(nx, dx)
    qr = 2*np.pi*np.fft.fftfreq(ny, dy)[:, None]
    return x, r, q, qr


def reference(cfg, m, steps=256):
    """Physical-envelope FP64 reference, independent of the GPU chirp gauge."""
    slab = local_slab(cfg)
    t = slab.thickness
    x, r, q, qr = axes(m)
    envelope = np.exp(-.25*((x/cfg['sigma'])**2+(r/cfg['sigmaT'])**2))
    pol = slab.pol if cfg['pi'] else 1.
    b, h = slab.B*pol, slab.H*pol
    v0, vh = slab.v0-m['drift'], slab.vh-m['drift']
    k = 2*np.pi*1e4*cfg['energy']/CH
    a0 = (1+m['skew']**2)*np.sqrt(1+m['skew']**2+slab.v0**2)/(2*k)
    ah = (1+m['skew']**2)*np.sqrt(1+m['skew']**2+slab.vh**2)/(2*k)
    if not slab.laue:
        ah = -ah
    d0 = slab.d0
    z = np.array([0., t/2, t])
    if not cfg['km'] and not cfg['ks']:
        # Exact constant-coefficient 2x2 exponential per angular frequency.
        diag = slab.g0-v0*q-a0*qr**2
        d = d0+(vh-v0)*q+(ah-a0)*qr**2
        root = np.sqrt(b*h-d*d/4+0j)
        spectrum = fft2(envelope)
        def pair(length):
            s = np.sinh(root*length)/root
            c = np.cosh(root*length)
            return c+(.5j if slab.laue else -.5j)*d*s, (-1j if slab.laue else 1j)*h*s
        if not slab.laue:
            spectrum /= pair(t)[0]
        return np.array([ifft2(spectrum*np.exp(1j*(diag-d/2)*depth)*
                         pair(depth if slab.laue else t-depth)[0 if cfg['forward'] else 1])
                         for depth in z])

    crystal = getattr(crystals, cfg['crystal'])(hkl=tuple(cfg['indices']),
        geom='Laue reflected' if slab.laue else 'Bragg reflected', t=t/1000)
    turn = Rotation.from_euler('z', cfg.get('surfaceAzimuth', 0), degrees=True)
    hess = phase_hessian(cfg, crystal, np.array(m['normal']), m['phi'], turn)
    e = np.array([m['ex'], m['ey'], 0.])
    n = np.array([-m['ey'], m['ex'], 0.])
    depth = n*m['skew']-[0., 0., 1.]
    basis = np.array([e, n, depth+e*m['drift']])
    ((xx, xr, xz), (_, rr, rz), (_, _, zz)) = basis @ hess @ basis.T

    if not slab.laue and not m['grid3d']['spectralR']:
        # Compare three sections, using the existing independent NumPy solver
        # with the strain at each transverse entry and its full endpoint phase.
        out = []
        for j in bragg_rows(m):
            y = r[j, 0]
            local = replace(slab, d0=d0-y*(rz+vh*xr))
            value = tt.field(local, x, envelope[j], z,
                             polarization='p' if cfg['pi'] else 's')[0 if cfg['forward'] else 1]
            if not cfg['forward']:
                value *= np.exp(-1j*y*(xr*x+rz*z[:, None]+rr*y/2))
            out.append(value)
        return np.stack(out, axis=1)

    if np.max(abs(np.array([xr, rr, rz]))) < 1e-16:
        # The displacement is independent of r. Fourier transform that axis
        # analytically in the equations. Each transverse frequency is a NumPy
        # TT solve with shifted diagonal terms. The moving frame is essential
        # for a thick asymmetric wafer. Avoid under-resolving the rapid
        # displacement phase in a physical-space splitting reference.
        drift = m['drift']
        moving = replace(slab, v0=v0, vh=vh, xz=slab.xz+drift*slab.xx,
                         zz=slab.zz+2*drift*slab.xz+drift**2*slab.xx)
        spec = np.fft.fft(envelope, axis=0)
        out = np.zeros((3, *spec.shape), complex)
        for j in range(len(r)//2+1):
            if np.max(abs(spec[j])) < 1e-11:
                continue
            shift = float(qr[j, 0])**2
            local = replace(moving, d0=d0+(ah-a0)*shift, g0=slab.g0-a0*shift)
            field = tt.field(local, x, spec[j], z, polarization='p' if cfg['pi'] else 's')
            out[:, j] = out[:, -j] = field[0 if cfg['forward'] else 1]
        return np.fft.ifft(out, axis=1)

    # Independent split in the physical frame. Fourier translation and
    # dispersion alternate with a local, phase-bearing coupling exponential.
    # No SGE, entrance chirp or transverse deviation correction is used here.
    dz = t/steps
    free = np.exp(-.5j*dz*np.stack([v0*q+a0*qr**2, vh*q+ah*qr**2]))
    root = np.sqrt(b*h-d0*d0/4+0j)
    s, c = np.sinh(root*dz)/root, np.cosh(root*dz)
    scale = np.exp(1j*(slab.g0-d0/2)*dz)
    a, d = scale*(c+.5j*d0*s), scale*(c-.5j*d0*s)
    b, h = 1j*scale*b*s, -1j*scale*h*s
    index = 0 if cfg['forward'] else 1
    u = np.stack([envelope, np.zeros_like(envelope)])
    out = [u[index]]
    spec = fft2(u)*free
    spatial = .5*xx*x*x+xr*x*r+.5*rr*r*r
    linear = xz*x+rz*r
    full = free*free
    for i in range(steps):
        depth = dz*(i+.5)
        ph = np.exp(1j*(spatial+depth*(linear+.5*zz*depth)))
        u, v = ifft2(spec)
        spec = fft2(np.stack([a*u+b*ph*v, h*ph.conj()*u+d*v]))
        if i+1 in (steps//2, steps):
            out.append(ifft2(spec[index]*free[index]))
        spec *= full
    return np.array(out)


def bragg_rows(m):
    mid = m['grid3d']['ny']//2
    return [mid-5, mid, mid+5]


def relative(a, b):
    return float(np.sqrt(np.sum(abs(a-b)**2)/np.sum(abs(b)**2)))


def check(cfg, row, verify=True):
    m = row['model']
    got = unpack(row)
    if not np.isfinite(got).all():
        raise ValueError('Non-finite GPU field')
    if cfg['forward']:
        # Report rms intensity on the exit face, integrated along the fan.
        r = axes(m)[1][:, 0]
        intensity = np.sum(abs(got[-1])**2, axis=1, dtype=float)
        if intensity.sum():
            center = np.average(r, weights=intensity)
            row['width_um'] = np.sqrt(np.average((r-center)**2, weights=intensity))
    if m['undersampled'] or not verify:
        return {}
    if not cfg['laue'] and not m['grid3d']['spectralR']:
        got = got[:, bragg_rows(m)]
    start = time.perf_counter()
    ref = reference(cfg, m)
    if cfg['laue'] and not m['grid3d']['spectralR']:
        # Richardson extrapolation removes the leading Strang error.
        coarse = reference(cfg, m, 128)
        ref += (ref-coarse)/3
    elapsed = time.perf_counter()-start
    face = -1 if cfg['laue'] or cfg['forward'] else 0
    return dict(field=relative(got, ref), intensity=relative(abs(got)**2, abs(ref)**2),
                exit=relative(got[face], ref[face]), reference_s=elapsed)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repeats', type=int, default=7)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--timing-only', action='store_true')
    args = parser.parse_args()
    if args.repeats<1:
        parser.error('Use a positive repeat count.')
    configs = dict(cases())
    with tempfile.TemporaryDirectory() as folder:
        build(folder)
        report = capture(folder, list(configs.values()), args.repeats)
    if not report:
        raise RuntimeError('Chrome has no WebGPU adapter')
    print(report['gpu'], report['browser'], flush=True)
    for (name, cfg), row in zip(configs.items(), report['rows']):
        row['case'] = name
        errors = check(cfg, row, not args.timing_only)
        row.update(errors)
        medians = [np.median(row[k]) for k in ('base', 'times', 'slices')]
        print(name, '2D %.2f ms, 3D %.2f ms, slices %.3f ms' % tuple(medians),
              'undersampled' if row['model']['undersampled'] else errors, flush=True)
    if args.output:
        args.output.write_text(json.dumps(report, indent=2), encoding='utf-8')


if __name__ == '__main__':
    main()
