"""Full scans of the browser diffraction solvers. See the web README."""
import argparse
from concurrent.futures import ProcessPoolExecutor, as_completed
import csv
import json
from pathlib import Path
import sys

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tests.gui.diffraction_reference import fourier
from xrt.backends.raycing.physconsts import CHBAR

ROOT = Path('build/diffraction-check')
ORDERS = [-1, 1]
GOLD = dict(name='Au', density=19.32)
SI = dict(name='Si', density=2.33)


def profile(kind, density):
    cfg = dict(density=density, aspect=.5, table='Chantler total', substrate=SI)
    if kind == 'laminar':
        return dict(cfg, optic=kind, substrate=GOLD, depth=15.)
    if kind == 'zonePlate':
        return dict(cfg, optic=kind, zone=GOLD, height=100., period=density)
    checker = kind == 'checkerboard'
    return dict(cfg, optic='mlGrating', preset=kind, aspect=.3, pairs=40,
                depth=7.5 if kind == 'coated' else 0.,
                top=dict(name='C', density=1.7, width=3.),
                bottom=dict(name='W', density=19.3, width=3. if checker else 2.))


def outputs(cfg):
    if cfg['optic'] == 'laminar':
        return [(False, None)]
    if cfg['optic'] == 'zonePlate':
        return [(False, 100.), (True, 100.)]
    return [(False, None), (True, 0.)]


def axes(cfg):
    x = np.linspace(cfg['start'], cfg['stop'], cfg['points'])
    fixed = np.full_like(x, cfg['fixed'])
    return (fixed, x) if cfg['axis'] == 'angle' else (x, fixed)


def scans():
    for density in (400, 600, 1200):
        for kind in ('laminar', 'etched', 'coated', 'checkerboard'):
            cfg = profile(kind, density)
            yield f'{kind}-{density}-angle', dict(cfg, axis='angle', start=.5, stop=9., fixed=1000., points=301)
            yield f'{kind}-{density}-energy', dict(cfg, axis='energy', start=300., stop=3000., fixed=3., points=301)
            yield f'{kind}-{density}-high-energy', dict(
                cfg, axis='energy', start=3010., stop=5000., fixed=3., points=200)
            yield f'{kind}-{density}-high-angle', dict(
                cfg, axis='angle', start=.2, stop=5., fixed=5000., points=241)
            # Sample both sides of the +1 Rayleigh cutoff. Include the
            # mathematical threshold but report it separately from its neighbors.
            step = 2*np.pi*CHBAR*1e-7*density/1000.
            cutoff = np.rad2deg(2*np.arcsin(np.sqrt(step/2)))
            yield f'{kind}-{density}-cutoff', dict(cfg, axis='angle', start=cutoff-1e-5,
                                                   stop=cutoff+1e-5, fixed=1000., points=21)
            edge = 2*np.pi*CHBAR*1e-7*density/(2*np.sin(np.deg2rad(1.5))**2)
            yield f'{kind}-{density}-edge', dict(cfg, axis='energy', start=edge-.001,
                                                 stop=edge+.001, fixed=3., points=21)
            if kind == 'etched':
                peak = dict(cfg, table='Henke', aspect=.26, pairs=50,
                            top=dict(name='C', density=2.2, width=5.775),
                            bottom=dict(name='Cr', density=7.19, width=4.725))
                yield f'CrC-{density}-peak', dict(peak, axis='angle', start=1., stop=1.4,
                                                fixed=3000., points=201)
        deep = dict(profile('laminar', density), depth=85., aspect=.6)
        yield f'deep-{density}-energy', dict(deep, axis='energy', start=300.,
                                           stop=2000., fixed=2., points=301)
        yield f'deep-{density}-high-energy', dict(
            deep, axis='energy', start=2010., stop=5000., fixed=2., points=300)
        yield f'laminar-{density}-orders', dict(deep, axis='angle', start=.5, stop=9.,
                                               fixed=1000., points=121, testOrders=[0,-3,3,-7,7])
        yield f'etched-{density}-Bragg', dict(profile('etched', density), axis='angle',
                                             start=6.4, stop=7.8, fixed=1000., points=141,
                                             testOrders=[-1,1,0,-3,3,-7,7])
    # Energy scan across a known early cotangent pole at 35 and 70 nm.
    pole = 9820.624401652276
    for depth in (35., 70.):
        cfg = profile('laminar', 750.9184041890632)
        yield f'pole-{int(depth)}-energy', dict(cfg, aspect=.6, depth=depth, axis='energy',
                                               start=pole-1., stop=pole+1.,
                                               fixed=np.rad2deg(np.arcsin(.057914061315938556)),
                                               points=101, testOrders=[-1,0,-2])
    for period in (30, 60, 120):
        cfg = profile('zonePlate', period)
        yield f'zone-{period}-angle', dict(cfg, axis='angle', start=60., stop=90.,
                                         fixed=1000., points=301)
        yield f'zone-{period}-energy', dict(cfg, axis='energy', start=300., stop=2000.,
                                          fixed=90., points=301)
        yield f'zone-{period}-tilt', dict(cfg, axis='energy', start=300., stop=2000.,
                                         fixed=89., points=151)
        cutoff = np.rad2deg(np.arccos(1-2*np.pi*CHBAR/(10000*period)))
        yield f'zone-{period}-cutoff', dict(cfg, axis='angle', start=cutoff-.01,
                                          stop=cutoff+.01, fixed=1000., points=41)


def reference(cfg, limit):
    energy, angle = axes(cfg)
    orders = cfg.get('testOrders', ORDERS)
    return np.concatenate([fourier(cfg, energy[ix], angle[ix], limit, outputs(cfg), orders)
                           for ix in np.array_split(np.arange(len(energy)), (len(energy)+15)//16)], axis=1)


def crystals():
    for optic, symbol, hkl, energy, rm, rs, alpha in (
            ('crystal', 'Si', '111', 9000., None, None, 0.),
            ('bent', 'Si', '111', 9000., 3., -8., 2.),
            ('bent', 'Ge', '220', 12000., -2., 4., -3.)):
        for geometry in ('Bragg reflected', 'Bragg transmitted', 'Laue reflected', 'Laue transmitted'):
            if optic == 'bent' and geometry == 'Bragg transmitted':
                continue
            for axis, width in (('angle', 160.), ('energyOffset', 5.)):
                cfg = dict(optic=optic, crystal=symbol, hkl=hkl, geometry=geometry,
                           table='Chantler total', thickness=.1, rm=rm, rs=rs, rotation=13.,
                           asymmetry=alpha, axis=axis, start=-width, stop=width,
                           points=301, fixed=energy)
                yield f'{optic}-{symbol}-{geometry.replace(" ", "-")}-{axis}', cfg


def cases():
    for name, cfg in scans():
        for beam, (transmit, base) in enumerate(outputs(cfg)):
            for oi, order in enumerate(cfg.get('testOrders', ORDERS)):
                geometry = 'transmitted' if transmit else 'reflected'
                yield f'{name}-{beam}-{oi}', dict(cfg, base=base, geometry=geometry, order=order)
    yield from crystals()


def integrate_tt(d0, gradient, cb, ch, polarization, thickness, laue, transmitted):
    """Full two-wave ODE with no wing approximation or reduced steps."""
    from scipy.integrate import solve_ivp
    coupling = np.array([np.ones_like(polarization), polarization])
    b, h = coupling*cb, coupling*ch

    def rhs(z, fields):
        u, v = fields.reshape(2, 2, -1)
        d = (d0+gradient*z)*.5
        return (1j*np.stack([-d*u-b*v, h*u+d*v])).ravel()

    start, end = (0., -thickness) if laue else (-thickness, 0.)
    initial = np.stack([np.ones_like(b), np.zeros_like(b)])
    sol = solve_ivp(rhs, (start, end), initial.ravel(), method='DOP853',
                    atol=1e-13, rtol=2e-11, t_eval=[end])
    if not sol.success:
        raise RuntimeError(sol.message)
    u, v = sol.y[:, -1].reshape(2, 2, -1)
    return (u if transmitted else v) if laue else v/u


def crystal_reference(cfg):
    from xrt.backends.raycing.materials import crystals
    from xrt.gui.commons.crystalscan import direction_cosines, parse_hkl
    c = getattr(crystals, cfg['crystal'])(geom=cfg['geometry'], t=cfg['thickness'],
                                          hkl=parse_hkl(cfg['hkl']), table=cfg['table'])
    x = np.linspace(cfg['start'], cfg['stop'], cfg['points'])
    e0 = np.full_like(x, cfg['fixed'])
    energy = e0+x if cfg['axis'] == 'energyOffset' else e0
    theta = c.get_Bragg_angle(e0)
    if cfg['axis'] == 'angle':
        theta += x*1.e-6
    alpha = np.deg2rad(cfg['asymmetry'])
    args = (energy, *direction_cosines(c.geom, theta, alpha))
    if cfg['optic'] == 'crystal':
        return np.asarray(c.get_amplitude(*args)).T
    return np.asarray(c._get_amplitude_pytte_reduced(
        integrate_tt, *args, None, None, alpha, np.deg2rad(cfg['rotation']),
        1000*cfg['rm'], 1000*cfg['rs'])).T


def raw_laminar(cfg, solver='8+4+4'):
    """Same-basis CPU comparison without the usual FP64 / RK45 retries."""
    from xrt.backends.raycing import materials as rm
    from xrt.backends.raycing.materials.grating_reduced import _solve_reduced
    energy, angle = axes(cfg)
    k = energy/CHBAR
    s = cfg['substrate']
    m = rm.Material(s['name'], rho=s['density'], table=cfg['table'])
    chi = np.conj(m.get_refractive_index(energy))**2-1
    z, t = np.sin(np.deg2rad(angle)), np.cos(np.deg2rad(angle))
    pols = (0,) if solver == '4+4' else (0, 1)
    orders = np.tile(cfg.get('testOrders', ORDERS), (len(k), 1))
    v, bad = _solve_reduced(
        solver, 25, cfg['aspect'], chi, z, t, np.ones_like(z),
        2*np.pi*1.e-7*cfg['density']/k, orders, pols,
        None, 'auto', k, 10*cfg['depth'], 0., None, None)
    v[bad] = np.nan
    return v.transpose(0, 2, 1)[None]


def extra(name, cfg, solver='cpu'):
    if cfg.get('crystal'):
        data = crystal_reference(cfg)
    else:
        data = raw_laminar(cfg, '8+4+4' if solver == 'cpu' else solver)
    np.save(ROOT / f'{name}-{solver}.npy', data)
    return name, solver


def read_fields(raw, key):
    return np.asarray(raw[key]['fields'], float).view(complex).reshape(-1, 2)


def read_scan(raw, name, cfg):
    shape = len(outputs(cfg)), len(cfg.get('testOrders', ORDERS))
    return np.array([[read_fields(raw, f'{name}-{i}-{j}') for j in range(shape[1])]
                     for i in range(shape[0])]).transpose(0, 2, 1, 3)


def power_error(a, b):
    return abs(abs(a)**2-abs(b)**2)


def outside(gpu, ref, intensity, amplitude):
    return ((power_error(gpu, ref) > intensity) | (abs(gpu-ref) > amplitude)).any(axis=-1)


def refine(name, cfg, gpu, intensity, amplitude, baseline=None):
    # Recheck the worst intensity and complex errors, the largest change
    # between truncations, and the strongest peak in each output beam.
    ref = np.load(ROOT / f'{name}-25.npy')
    mid = np.load(ROOT / f'{name}-15.npy')
    indices = {cfg['points']//2}
    for score in (power_error(gpu, ref), abs(gpu-ref), power_error(mid, ref), abs(ref)):
        for block in score:
            if np.isfinite(block).any():
                indices.add(np.unravel_index(np.nanargmax(block), block.shape)[0])
    # Recheck every above-limit sample too, not just the most extreme.
    indices.update(np.flatnonzero(outside(gpu, ref, intensity, amplitude).any(axis=(0, 2))))
    if baseline is not None:
        indices.update(np.flatnonzero(outside(baseline, ref, intensity, amplitude).any(axis=(0, 2))))
    ix = sorted(indices)
    e, a = axes(cfg)
    data = np.concatenate([
        fourier(cfg, e[sub], a[sub], 45, outputs(cfg), cfg.get('testOrders', ORDERS))
        for sub in np.array_split(ix, (len(ix)+7)//8)], axis=1)
    suffix = 'adaptive' if baseline is not None else 'fine'
    np.savez(ROOT / f'{name}-{suffix}.npz', indices=ix, fields=data)
    return name


def load_browser(adaptive=False):
    submissions = json.loads((ROOT / 'cases.json').read_text())
    if submissions != dict(cases()):
        raise ValueError('Scan definitions changed. Regenerate the reference and rerun Chrome.')
    browser = json.loads((ROOT / ('adaptive.json' if adaptive else 'chrome.json')).read_text())
    if browser.get('adaptive', False) != adaptive:
        raise ValueError('Wrong basis setting in browser results')
    if browser['cases'] != submissions:
        raise ValueError('Browser inputs are stale. Rerun Chrome and refine.')
    raw = browser['scans']
    if set(raw) != set(submissions):
        raise ValueError('Missing or unexpected browser scans')
    for key, cfg in submissions.items():
        if len(raw[key]['fields']) != 4*cfg['points']:
            raise ValueError(f'{key}: unexpected number of complex s,p samples')
    return raw


def refine_all(workers, intensity, amplitude, adaptive=False):
    raw = load_browser(adaptive)
    original = load_browser() if adaptive else None
    with ProcessPoolExecutor(workers) as pool:
        tasks = [pool.submit(refine, name, cfg, read_scan(raw, name, cfg), intensity, amplitude,
                             read_scan(original, name, cfg) if adaptive else None)
                 for name, cfg in scans()]
        for i, task in enumerate(as_completed(tasks)):
            name = task.result()
            if not i%10:
                print(i+1, len(tasks), name, flush=True)


def maximum(values):
    return float(np.max(values)) if values.size else None


def metrics(key, cfg, scan, gpu, ref):
    if gpu.shape != ref.shape or not np.isfinite(ref).all():
        raise ValueError(f'{key}: invalid reference')
    finite = np.isfinite(gpu).all(axis=1)
    flags = scan['flags']
    valid = finite.copy()
    for i, code in flags:
        valid[i] = False
    x = np.linspace(cfg['start'], cfg['stop'], cfg['points'])
    row = dict(scan=key, optic=cfg['optic'], geometry=cfg['geometry'],
               stress=key.startswith('pole-'),
               lines_mm=cfg.get('density') if not cfg.get('zone') else None,
               period_nm=cfg.get('period'), order=cfg.get('order'), axis=cfg['axis'],
               start=x[0], stop=x[-1], fixed=cfg['fixed'], points=len(x),
               missing=int(sum(~finite)), flagged=len(flags),
               codes=' '.join(map(str, sorted({code for i, code in flags}))),
               invalid=int(sum(~valid)), sizes=' '.join(map(str, sorted(set(scan['sizes'])))))
    a, b = gpu[valid], ref[valid]
    di = power_error(a, b)
    strong = (abs(a)**2 > 1e-6) & (abs(b)**2 > 1e-6)
    phase = np.angle(a[strong]*b[strong].conj(), deg=True)
    row.update(max_dI=maximum(di), rms_dI=float(np.sqrt(np.mean(di**2))) if di.size else None,
               max_dA=maximum(abs(a-b)), max_phase_deg=maximum(abs(phase)))
    if di.size:
        i, p = np.unravel_index(di.argmax(), di.shape)
        row.update(worst_x=x[valid][i], pol='sp'[p], gpu_I=abs(a[i, p])**2,
                   ref_I=abs(b[i, p])**2)
    if '-cutoff-' in key or '-edge-' in key:
        mid = len(x)//2
        row['threshold_dI'] = maximum(power_error(gpu[mid], ref[mid])) if valid[mid] else None
    return row, valid


def comparison_rows(raw, intensity, amplitude, adaptive=False):
    for name, cfg in crystals():
        gpu = read_fields(raw, name)
        ref = np.load(ROOT / f'{name}-cpu.npy')
        row, _ = metrics(name, cfg, raw[name], gpu, ref)
        row['reference'] = 'DOP853' if cfg['optic'] == 'bent' else 'analytic'
        row['outside'] = sum(outside(gpu, ref, intensity, amplitude))
        yield row
    for name, cfg in scans():
        gpu = read_scan(raw, name, cfg)
        orders = cfg.get('testOrders', ORDERS)
        laminar = cfg['optic'] == 'laminar'
        variants = ['cpu'] if laminar else [7]
        if laminar and 'testOrders' not in cfg:
            variants += ['4+4', '4+4+4', '16+4+4']
        data = {n: np.load(ROOT / f'{name}-{n}.npy') for n in {*variants, 7, 15, 25}}
        suffix = 'adaptive' if adaptive else 'fine'
        with np.load(ROOT / f'{name}-{suffix}.npz') as fine:
            ix, wide = fine['indices'], fine['fields']
        if not all(np.isfinite(a).all() for a in [*data.values(), wide]):
            raise ValueError(f'{name}: nonfinite CPU fields')
        for b, (tr, _) in enumerate(outputs(cfg)):
            for j, order in enumerate(orders):
                key = f'{name}-{b}-{j}'
                beam = dict(cfg, geometry='transmitted' if tr else 'reflected', order=order)
                a, ref = gpu[b, :, j], data[25][b, :, j]
                row, valid = metrics(key, beam, raw[key], a, ref)
                # A zone plate may select a smaller basis per batch. CPU
                # ±7 is its unprojected parent, not a same-basis comparison.
                base = data[variants[0]][b, :, j]
                label = 'gpu_vs_7_dI' if cfg['optic'] == 'zonePlate' else 'same_basis_dI'
                same = base
                if adaptive and cfg['optic'] != 'zonePlate':
                    sizes = np.array(raw[key]['sizes'])
                    same = base.copy()
                    for n in (7, 15):
                        mask = sizes == 2*n+1
                        same[mask] = data[n][b, mask, j]
                    # Recompute any widths outside the cached 7 and 15.
                    for size in set(sizes)-{15, 16, 31}:
                        mask = sizes == size
                        if size % 2 != 1 or size//2 < abs(order):
                            raise ValueError(f'{key}: invalid Fourier size {size}')
                        e, theta = axes(cfg)
                        same[mask] = np.concatenate([
                            fourier(cfg, e[sub], theta[sub], int(size//2),
                                    [outputs(cfg)[b]], [order])[0, :, 0]
                            for sub in np.array_split(np.where(mask)[0], (mask.sum()+7)//8)])
                row[label] = maximum(power_error(a[valid], same[valid]))
                bad = valid & outside(a, ref, intensity, amplitude)
                if bad.sum() != bad[ix].sum():
                    raise ValueError(f'{key}: rerun refine at these tolerances before comparing')
                row['outside'] = int(bad.sum())
                row['also_cpu'] = int(sum(bad & outside(same, ref, intensity, amplitude)))
                row['also_45'] = int(sum(bad[ix] & outside(a[ix], wide[b, :, j], intensity, amplitude)))
                mid = data[15][b, :, j]
                row['outside_15_vs_25'] = int(sum(outside(mid, ref, intensity, amplitude)))
                row['outside_15_vs_45'] = int(sum(outside(mid[ix], wide[b, :, j], intensity, amplitude)))
                for n in [*variants, 15]:
                    alt = data[n][b, :, j]
                    solver = '8+4+4' if n == 'cpu' else n
                    row[f'cpu_{solver}_vs_25_dI'] = maximum(power_error(alt, ref[:, :alt.shape[-1]]))
                ok = valid[ix]
                row.update(reference='modal 25', checks_45=len(ix),
                           max_25_vs_45_dI=maximum(power_error(ref[ix], wide[b, :, j])),
                           gpu_vs_45_dA=maximum(abs(a[ix][ok]-wide[b, ok, j])),
                           gpu_vs_45_dI=maximum(power_error(a[ix][ok], wide[b, ok, j])))
                # A disagreement between reference widths deserves its
                # own check, independent of the GPU error.
                drift = power_error(ref[ix], wide[b, :, j]).max(axis=1) > 1e-4
                if drift.any():
                    e, theta = axes(cfg)
                    ind = ix[drift]
                    check = fourier(cfg, e[ind], theta[ind], 65,
                                    [outputs(cfg)[b]], [order])[0, :, 0]
                    keep = valid[ind]
                    row.update(max_45_vs_65_dI=maximum(power_error(check, wide[b, drift, j])),
                               gpu_vs_65_dI=maximum(power_error(check[keep], a[ind][keep])),
                               gpu_vs_65_dA=maximum(abs(check[keep]-a[ind][keep])))
                yield row


def violations(row, intensity, amplitude):
    if row['invalid']:
        yield 'invalid'
    if max(row['max_dI'] or 0., row.get('gpu_vs_45_dI') or 0., row.get('gpu_vs_65_dI') or 0.) > intensity:
        yield 'intensity'
    if max(row['max_dA'] or 0., row.get('gpu_vs_45_dA') or 0., row.get('gpu_vs_65_dA') or 0.) > amplitude:
        yield 'amplitude'
    if (row.get('same_basis_dI') or 0.) > 5e-5:
        yield 'same basis'
    if (row.get('max_45_vs_65_dI', row.get('max_25_vs_45_dI')) or 0.) > 1e-4:
        yield 'reference drift'


def compare(intensity, amplitude, adaptive=False):
    raw = load_browser(adaptive)
    rows = list(comparison_rows(raw, intensity, amplitude, adaptive))
    for row in rows:
        row['failures'] = ' | '.join(violations(row, intensity, amplitude))
    path = ROOT / ('adaptive.csv' if adaptive else 'summary.csv')
    with path.open('w', newline='') as stream:
        columns = dict.fromkeys(key for row in rows for key in row)
        writer = csv.DictWriter(stream, fieldnames=columns)
        writer.writeheader()
        writer.writerows(rows)
    print(f'{len(rows)} scans, {sum(r["points"] for r in rows)} samples. Written to {path}')
    def category(row):
        return 'pole stress' if row['stress'] else row['optic']
    for optic in sorted(set(map(category, rows))):
        group = [r for r in rows if category(r) == optic]
        worst = max(group, key=lambda r: r['max_dI'] or 0.)
        print(optic, 'points', sum(r['points'] for r in group),
              'invalid', sum(r['invalid'] for r in group), 'outside', sum(r['outside'] for r in group),
              'max dI', worst['max_dI'], worst['scan'])
    # Expose known failures too. A contiguous or accurately reproduced
    # reduced curve can still disagree with the wider independent reference.
    failures = [r['scan'] for r in rows if r['failures']]
    if failures:
        raise SystemExit(f'{len(failures)} scans outside checks: ' + ', '.join(failures))


def samples(stress=False, count=512, seed=None):
    """Independent rays. A random index determines the geometry, not its rank."""
    rng = np.random.default_rng(seed if seed is not None else (2718 if stress else 482))
    for j in range(count):
        kind = rng.choice(['etched', 'coated', 'checkerboard']) if j%2 else 'laminar'
        cfg = profile(kind, rng.uniform(400, 1200))
        energy = rng.uniform(300, 5000)
        cfg.update(axis='energy', start=energy, stop=energy, fixed=rng.uniform(.5, 9),
                   points=1, aspect=rng.uniform(.2, .8), order=int(rng.choice([-1,-1,1])),
                   geometry='reflected', base=None)
        if kind == 'laminar':
            cfg['depth'] = rng.uniform(8, 85)
        else:
            cfg['pairs'] = int(rng.integers(10, 61))
            if rng.random() < .5:
                cfg.update(geometry='transmitted', base=0.)
        if stress:
            # Concentrate around order openings and multilayer Bragg
            # peaks, including higher orders near the original ±7 limit.
            cfg['order'] = int(rng.choice([-1, -1, 0, -3, -7, 1]))
            if kind == 'laminar':
                energy = rng.uniform(300, 1800)
                r = rng.integers(1, 7) + rng.uniform(-.25, .25)
                step = 2*np.pi*CHBAR*1e-7*cfg['density']/energy
                angle = 2*np.arcsin(np.sqrt(r*step/2))
            else:
                energy = rng.uniform(800, 5000)
                period = cfg['top']['width'] + cfg['bottom']['width']
                angle = np.arcsin(np.pi*CHBAR*rng.uniform(.86, 1.14)/(10*period*energy))
            cfg.update(start=energy, stop=energy, fixed=np.rad2deg(angle))
        yield str(j), cfg


def sampled_reference(pair):
    key, cfg = pair
    e, a = axes(cfg)
    beams = [(cfg['geometry'] == 'transmitted', cfg['base'])]
    values = [fourier(cfg, e, a, n, beams, [cfg['order']])[0, 0, 0]
              if n >= abs(cfg['order']) else np.full(2, np.nan+0j)
              for n in (3, 5, 7, 11, 15, 25, 45)]
    if cfg['optic'] == 'laminar':
        reduced = raw_laminar(dict(cfg, testOrders=[cfg['order']]))[0,0,0]
    else:
        reduced = values[2]
    return key, np.array([reduced, *values])


def sample_folder(stress, seed):
    return ROOT / (('resonances' if stress else 'random') + (f'-{seed}' if seed is not None else ''))


def random_reference(workers, stress=False, seed=None):
    folder = sample_folder(stress, seed)
    folder.mkdir(parents=True, exist_ok=True)
    configs = dict(samples(stress, seed=seed))
    (folder / 'cases.json').write_text(json.dumps(configs))
    with ProcessPoolExecutor(workers) as pool:
        data = dict(pool.map(sampled_reference, configs.items(), chunksize=4))
    np.savez(folder / 'reference.npz', **data)


def compare_random(stress, intensity, amplitude, seed=None):
    folder = sample_folder(stress, seed)
    browser = json.loads((folder / 'adaptive.json').read_text())
    cases = dict(samples(stress, seed=seed))
    if not browser['adaptive'] or browser['cases'] != cases:
        raise ValueError('Regenerate the sample and rerun Chrome with --adaptive')
    raw = browser['scans']
    sizes = [16, 7, 11, 15, 23, 31, 51, 91]  # projected, then symmetric
    rows = []
    with np.load(folder / 'reference.npz') as archive:
        for key, cfg in cases.items():
            refs = archive[key]
            gpu = read_fields(raw, key)[0]
            n, = raw[key]['sizes']
            ref = refs[-1]
            if not np.isfinite(ref).all():
                raise ValueError(f'{key}: nonfinite reference')
            def error(x, y):
                return max(power_error(x, y).max()/intensity, abs(x-y).max()/amplitude)
            # Would a comparison to the next wider basis catch this error?
            # Evaluate the check offline. It is not part of rank selection.
            next_size = 31 if n == 16 else sizes[sizes.index(n)+1]
            invalid = bool(raw[key]['flags'] or not np.isfinite(gpu).all())
            rows.append(dict(ray=key, kind=cfg.get('preset', cfg['optic']), order=cfg['order'],
                             energy=cfg['start'], angle=cfg['fixed'], density=cfg['density'],
                             basis='8+4+4' if n == 16 else n//2, invalid=invalid,
                             old_error=error(refs[0], ref), error=error(gpu, ref),
                             dI=power_error(gpu, ref).max(), dA=abs(gpu-ref).max(),
                             next_error=error(gpu, refs[sizes.index(next_size)]),
                             reference_dI=power_error(refs[-2], ref).max()))
    with (folder / 'comparison.csv').open('w', newline='') as stream:
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    failures = [r for r in rows if r['invalid'] or r['error'] > 1]
    print(len(rows), 'rays. Original FP64 outside', sum(r['old_error'] > 1 for r in rows),
          'adaptive WebGPU outside', len(failures),
          'max dI', max(r['dI'] for r in rows), 'max dA', max(r['dA'] for r in rows),
          'max reference drift', max(r['reference_dI'] for r in rows))
    print('Disagree with next width at half tolerance',
          sum(r['next_error'] > .5 for r in rows), 'missed failures',
          sum(r['next_error'] <= .5 for r in failures))
    if failures:
        raise SystemExit('Outside checks: ' + ', '.join(r['ray'] for r in failures))


def save(name, cfg, limit):
    data = reference(cfg, limit)
    np.save(ROOT / f'{name}-{limit}.npy', data)
    return name, limit


def generate(workers):
    ROOT.mkdir(parents=True, exist_ok=True)
    path = ROOT / 'cases.json'
    current = dict(cases())
    if path.exists():
        previous = json.loads(path.read_text())
        if any(current.get(k) != v for k, v in previous.items()):
            raise ValueError(f'Scan definitions changed. Move {ROOT} aside before regenerating.')
    path.write_text(json.dumps(current))
    tasks = []
    with ProcessPoolExecutor(workers) as pool:
        for name, cfg in [*crystals(), *scans()]:
            if cfg['optic'] in ('crystal', 'bent', 'laminar') and not (ROOT / f'{name}-cpu.npy').exists():
                tasks.append(pool.submit(extra, name, cfg))
        for name, cfg in scans():
            if cfg['optic'] == 'laminar' and 'testOrders' not in cfg:
                for solver in ('4+4', '4+4+4', '16+4+4'):
                    if not (ROOT / f'{name}-{solver}.npy').exists():
                        tasks.append(pool.submit(extra, name, cfg, solver))
            for n in (7, 15, 25):
                if not (ROOT / f'{name}-{n}.npy').exists():
                    tasks.append(pool.submit(save, name, cfg, n))
        for i, task in enumerate(as_completed(tasks)):
            name, n = task.result()
            if not i%10:
                print(i+1, len(tasks), name, n, flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=['reference', 'refine', 'compare', 'random', 'check-random'])
    parser.add_argument('--workers', type=int, default=4)
    parser.add_argument('--adaptive', action='store_true')
    parser.add_argument('--stress', action='store_true')
    parser.add_argument('--seed', type=int)
    parser.add_argument('--max-intensity-error', type=float, default=1e-3,
                        help='absolute WebGPU vs independent FP64 limit for compare')
    parser.add_argument('--max-amplitude-error', type=float, default=5e-3,
                        help='absolute complex amplitude limit for compare')
    args = parser.parse_args()
    if args.mode == 'random':
        random_reference(args.workers, args.stress, args.seed)
    elif args.mode == 'check-random':
        compare_random(args.stress, args.max_intensity_error, args.max_amplitude_error, args.seed)
    elif args.mode == 'reference':
        generate(args.workers)
    elif args.mode == 'refine':
        refine_all(args.workers, args.max_intensity_error, args.max_amplitude_error, args.adaptive)
    else:
        compare(args.max_intensity_error, args.max_amplitude_error, args.adaptive)
