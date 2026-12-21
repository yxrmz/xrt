"""First-order laminar operating curves and peak positions (see web README).

These are idealized local profiles using central line densities, bulk metals,
no roughness and no VLS footprint averaging. They test the basis, not the
absolute efficiency of either beamline.
"""
import csv
import json
from pathlib import Path
import sys

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tests.gui import benchmark_diffraction as bench

ROOT = bench.ROOT / 'trajectories'
WINDOWS = {'peak': (1010, 1140), 'satellite': (1650, 1900), 'dip': (1450, 1550)}
# Name, lines/mm, energy limits, depth in nm, land fraction, included angle
# or cff, probe energy. BOREAS Table 3, doi:10.1107/S1600577516013461.
# ESM Table 3, doi:10.18429/JACoW-MEDSI2018-FROAMA05. Hold the nominal cff
# fixed for each sweep. Assume Au for ESM and 50% land for its LEG.
PROFILES = [
    ('BOREAS LEG SM1', 200, 80, 300, 34.6, .225, 175, 240),
    ('BOREAS LEG SM2', 200, 250, 600, 34.6, .225, 177, 400),
    ('ESM LEG', 800, 15, 100, 48.5, .5, 3, 50),
    ('ESM MEG', 600, 50, 200, 36, .3, 3, 100),
    ('ESM HEG 6 nm', 1200, 200, 1500, 6, .35, 2, 900),
    ('ESM HEG 12 nm', 1200, 200, 1500, 12, .35, 2, 900),
]


def curves():
    for j, (name, density, start, stop, depth, aspect, setting, probe) in enumerate(PROFILES):
        cfg = dict(bench.profile('laminar', density), depth=depth, aspect=aspect,
                   order=-1, geometry='reflected', axis='energy', points=1)
        for tag, e in [('sample', np.array([float(probe)])), ('sweep', np.linspace(start, stop, 31))]:
            step = 2*np.pi*1e-7*density/(e/bench.CHBAR)
            if name.startswith('BOREAS'):
                cfg['substrate'] = dict(name='Ni', density=8.902)
                center = np.deg2rad((180-setting)/2)
                theta = center-np.arcsin(step/(2*np.sin(center)))
            else:
                d = setting**2-1
                theta = np.arccos((np.sqrt(d*d+(setting*step)**2)-step)/d)
            yield f'{j}-{tag}', name, cfg, e, np.rad2deg(theta)


def cases():
    for key, _, cfg, energies, angles in curves():
        for i, (e, a) in enumerate(zip(energies, angles)):
            yield f'{key}-{i}', dict(cfg, fixed=a, start=e, stop=e)
    for key, (lo, hi) in WINDOWS.items():
        yield key, dict(bench.profile('laminar', 400), order=-1, geometry='reflected',
                        fixed=3., start=lo, stop=hi, points=hi-lo+1,
                        axis='energy', testOrders=[-1])


def compare(adaptive, predict=False):
    method = 'predict' if predict else 'adaptive' if adaptive else ''
    source = (method or 'chrome') + '.json'
    browser = json.loads((ROOT / source).read_text())
    if browser.get('adaptive', False) != adaptive or browser.get('predict', False) != predict:
        raise ValueError('Wrong basis setting in browser results')
    if browser['cases'] != dict(cases()):
        raise ValueError('Regenerate the trajectories and rerun Chrome.')
    raw = browser['scans']

    def read(key):
        fields = bench.read_fields(raw, key)
        if raw[key]['flags'] or not np.isfinite(fields).all():
            raise ValueError(f'{key}: invalid WebGPU sample')
        return fields

    failed = []
    target = (method+'-' if method else '')+'profiles.csv'
    with (ROOT / target).open('w', newline='') as stream:
        writer = csv.writer(stream)
        writer.writerow(['profile', 'energy_eV', 'grazing_deg', 'pol', 'gpu_I',
                         'ref_I', 'ref_limit', 'ref_drift', 'amplitude_error'])
        for key, name, cfg, e, a in curves():
            gpu = np.vstack([read(f'{key}-{i}') for i in range(len(e))])
            # Some VUV profiles require far more than 25 orders. Expose
            # reference drift separately, even on a smooth intensity curve.
            if len(e) == 1 or name == 'ESM LEG':
                limits = (165, 205)
            elif name.startswith('ESM HEG'):
                limits = (45, 65)
            else:
                limits = (95, 125)
            def reference(n):
                path = ROOT / f'{key}-{n}.npy'
                if not path.exists():
                    data = np.concatenate([
                        bench.fourier(cfg, e[ix], a[ix], n, bench.outputs(cfg), [-1])[0, :, 0]
                        for ix in np.array_split(np.arange(len(e)), (len(e)+2)//3)])
                    np.save(path, data)
                return np.load(path)
            prev, ref = map(reference, limits)
            if not np.isfinite([prev, ref]).all():
                raise ValueError(f'{key}: invalid modal reference')
            widths = np.full(len(e), limits[-1])
            drift = bench.power_error(prev, ref)
            # Backward propagating orders in the VUV can make a single
            # truncation misleading. Keep the wider answer on these rays.
            for n in range(limits[-1]+40, 326, 40):
                idx = np.flatnonzero(drift.max(axis=1) > 1e-4)
                if not len(idx):
                    break
                for i in idx:
                    path = ROOT / f'{key}-{i}-refine-{n}.npy'
                    if not path.exists():
                        fields = bench.fourier(cfg, e[i:i+1], a[i:i+1], n, bench.outputs(cfg), [-1])
                        np.save(path, fields[0, 0, 0])
                    fine = np.load(path)
                    drift[i] = bench.power_error(ref[i], fine)
                    ref[i], widths[i] = fine, n
            for i in range(len(e)):
                for p, pol in enumerate('sp'):
                    writer.writerow([name, e[i], a[i], pol, abs(gpu[i, p])**2,
                                     abs(ref[i, p])**2, widths[i], drift[i, p],
                                     abs(gpu[i, p]-ref[i, p])])
            if bench.outside(gpu, ref, .001, .005).any() or drift.max() > .0001:
                failed.append(key)
            print(name, key, 'max dI', bench.power_error(gpu, ref).max(), 'drift', drift.max())
    for key, (lo, _) in WINDOWS.items():
        cfg = browser['cases'][key]
        position = np.argmin if key == 'dip' else np.argmax
        gpu = read(key)
        mid, wide = [bench.reference(cfg, n)[0, :, 0] for n in (25, 45)]
        peaks = np.array([position(abs(v), axis=0) for v in (gpu, mid, wide)]) + lo
        print(key, 'WebGPU, FP64 25, FP64 45 (s,p) in eV', peaks.tolist())
        if np.ptp(peaks, axis=0).max() > 2:
            failed.append(key)
    if failed:
        raise SystemExit('Outside checks: ' + ', '.join(failed))


if __name__ == '__main__':
    if sys.argv[1:] == ['prepare']:
        ROOT.mkdir(parents=True, exist_ok=True)
        path = ROOT / 'cases.json'
        if path.exists() and json.loads(path.read_text()) != dict(cases()):
            raise ValueError(f'Trajectories changed. Move {ROOT} aside before regenerating.')
        path.write_text(json.dumps(dict(cases())))
    elif sys.argv[1:] in (['compare'], ['compare', '--adaptive'], ['compare', '--predict']):
        compare('--adaptive' in sys.argv, '--predict' in sys.argv)
    else:
        raise SystemExit('Choose prepare or compare [--adaptive | --predict].')
