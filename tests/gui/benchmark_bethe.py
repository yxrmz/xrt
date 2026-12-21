"""Compare the per-ray predictors with fixed 8+4+4 or stack ±7 and FP64.

Use single-threaded BLAS. First prepare the original FP64 references
(benchmark_diffraction.py and benchmark_blazed.py), then see the web README.
"""
import argparse
from concurrent.futures import ProcessPoolExecutor, as_completed
import csv
import json
from pathlib import Path
import sys

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tests.gui import benchmark_diffraction as bench

ROOT = bench.ROOT / 'bethe'
BLAZE = Path('build/blaze-symmetric')
SETS = [(False, None), (True, None), (True, 1907), (True, 8293)]


def facet(cfg, rng):
    return dict(optic='blazed', geometry='reflected', density=cfg['density'], order=cfg['order'],
                substrate=cfg['substrate'], table=cfg['table'], axis='energy', points=1,
                fixed=cfg['fixed'], start=cfg['start'], stop=cfg['stop'],
                blaze=rng.uniform(.5, 1.5), antiblaze=rng.uniform(3, 6))


def blaze_cases():
    common = dict(optic='blazed', geometry='reflected', blaze=1.5, antiblaze=6.,
                  substrate=bench.GOLD, table='Chantler total', points=301, order=-1)
    for density in (400, 600):
        yield f'blaze:{density}', dict(common, density=density, axis='angle',
                                       start=.5, stop=5., fixed=1000.)
    yield 'blaze:Ni', dict(common, density=400, axis='energy', start=500., stop=1200.,
                           fixed=3., substrate=dict(name='Nickel', density=8.902))
    # Reuse the first 64 laminar configurations in each set. Preserve
    # the ray, material, period and requested beam. Vary the two facets.
    rng = np.random.default_rng(885)
    for i, (stress, seed) in enumerate(SETS):
        for j, cfg in bench.samples(stress, count=128, seed=seed):
            if cfg['optic'] != 'laminar':
                continue
            yield f'facet:{i}:{j}', facet(cfg, rng)


def heldout(suite='heldout'):
    fresh = suite == 'fresh'
    rng = np.random.default_rng(71597 if fresh else 416)
    first = 82137 if fresh else 6113
    for stress, seed in [(False, first), (True, first+1)]:
        for j, cfg in bench.samples(stress, count=128, seed=seed):
            if cfg['optic'] != 'laminar':
                continue
            yield ('ray' if fresh else 'binary')+f'_{seed}_{j}', cfg
            yield f'facet_{seed}_{j}', facet(cfg, rng)


def isolated(key, cfg):
    if key.startswith('facet_'):
        return rk45(key, cfg, 35)
    energy, angle = bench.axes(cfg)
    beam = (cfg['geometry'] == 'transmitted', cfg['base'])
    return bench.fourier(cfg, energy, angle, 45, [beam], [cfg['order']])[0, 0, 0]


def configs():
    yield from blaze_cases()
    for name, cfg in bench.cases():
        if cfg['optic'] == 'laminar':
            yield 'scan:'+name, cfg
    for i, (stress, seed) in enumerate(SETS):
        for key, cfg in bench.samples(stress, seed=seed):
            if cfg['optic'] == 'laminar':
                yield f'ray:{i}:{key}', cfg


def test_cases(blind=None, stack=False):
    if not stack:
        yield from (heldout(blind) if blind else configs())
        return
    if blind:
        # Test both outputs for the same randomly sampled geometry.
        first = {'heldout': 6113, 'fresh': 82137, 'validation': 25703}[blind]
        count = 512 if blind == 'validation' else 128
        for stress, seed in [(False, first), (True, first+1)]:
            for j, cfg in bench.samples(stress, count=count, seed=seed):
                if cfg['optic'] == 'mlGrating':
                    for beam, (transmit, base) in enumerate(bench.outputs(cfg)):
                        yield f'stack_{seed}_{j}_{beam}', dict(
                            cfg, geometry='transmitted' if transmit else 'reflected', base=base)
        return
    for name, cfg in bench.cases():
        if cfg['optic'] == 'mlGrating':
            yield 'scan:'+name, cfg
    for i, (stress, seed) in enumerate(SETS):
        for key, cfg in bench.samples(stress, seed=seed):
            if cfg['optic'] == 'mlGrating':
                yield f'ray:{i}:{key}', cfg


def suite_root(stack):
    return ROOT/'stack' if stack else ROOT


def rk45(key, cfg, width):
    from xrt.backends.raycing import materials as rm
    symbol = 'Ni' if cfg['substrate']['name'] == 'Nickel' else cfg['substrate']['name']
    substrate = rm.Material(symbol, rho=cfg['substrate']['density'], table=cfg['table'])
    optic = rm.Grating(substrate=substrate, truncation=width, reducedSolver=None,
                       integrationTolerance=1.e-7)
    theta = np.deg2rad([cfg['fixed']])
    fields = optic.get_amplitude(
        np.array([cfg['start']]), np.sin(theta), beamInDotG=np.cos(theta),
        rho=cfg['density'], order=cfg['order'], blaze=np.deg2rad(cfg['blaze']),
        antiblaze=np.deg2rad(cfg['antiblaze']), polarization=('s', 'p'))
    a = np.asarray(fields).reshape(2)
    if not np.isfinite(a).all():
        raise ValueError((key, cfg, width))
    return a


def generate(workers, blind, stack=False):
    folder = suite_root(stack)/(blind or '')
    folder.mkdir(parents=True, exist_ok=True)
    cases = dict(test_cases(blind,stack))
    target = folder/'predict-cases.json'
    if target.exists() and json.loads(target.read_text()) != cases:
        raise ValueError('Move the old Bethe cache aside before changing inputs')
    target.write_text(json.dumps(cases))
    jobs = {}
    with ProcessPoolExecutor(workers) as pool:
        for key, cfg in cases.items():
            if blind:
                path = folder / (key+'.npy')
                if not path.exists():
                    jobs[pool.submit(isolated, key, cfg)] = path
                continue
            if not key.startswith('facet:'):
                continue
            for width in (35, 45):
                if width == 45 and int(key.split(':')[-1]) % 16:
                    continue
                path = facet_path(key, width)
                if not path.exists():
                    jobs[pool.submit(rk45, key, cfg, width)] = path
        for i, task in enumerate(as_completed(jobs)):
            np.save(jobs[task], task.result())
            if i % 20 == 0:
                print(i+1, '/', len(jobs), flush=True)


def facet_path(key, width):
    return ROOT / (key.replace(':', '-')+f'-{width}.npy')


def read_cases(blind=None, stack=False):
    folder = suite_root(stack)/(blind or '')
    raw = json.loads((folder/'predict.json').read_text())
    cases = dict(test_cases(blind,stack))
    if raw['cases'] != cases or set(raw['scans']) != set(cases):
        raise ValueError('Regenerate inputs and rerun Chrome after a test case change')
    print(raw['adapter'])
    return raw['scans']


def family(key, cfg):
    if cfg['optic'] == 'mlGrating':
        return cfg['geometry']
    if key.startswith('scan:pole-'):
        return 'pole'
    return cfg['optic']


def reference(key, archives):
    if key.startswith('scan:'):
        name, beam, order = key[5:].rsplit('-', 2)
        return np.load(bench.ROOT / (name+'-25.npy'))[int(beam), :, int(order)], 25
    if key.startswith('ray:'):
        _, i, ray = key.split(':')
        return archives[int(i)][ray][-1:], 45
    if key.startswith('blaze:'):
        return np.load(BLAZE / f"rk45-35-{key[6:]}.npy"), 35
    return np.load(facet_path(key, 35))[None, :], 35


def summary(rows):
    for group in sorted(set((r['sample'], r['optic'], r['method']) for r in rows)):
        sub = [r for r in rows if (r['sample'], r['optic'], r['method']) == group]
        totals = {k: sum(r[k] for r in sub) for k in
                  ('points', 'missing', 'outside', 'outside_intensity', 'outside_amplitude')}
        print(*group, totals, 'max |dI| %.5g |dA| %.5g' % tuple(
            max(r[k] or 0 for r in sub) for k in ('max_dI', 'max_dA')))


def csv_file(name, rows, stack=False):
    with (suite_root(stack)/name).open('w', newline='') as stream:
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def compare(blind, stack=False):
    data = read_cases(blind, stack)
    rows = []
    counts = {}
    archives = None if blind else random_references()
    for key, cfg in test_cases(blind,stack):
        if blind:
            ref = np.load(suite_root(stack)/blind/(key+'.npy'))[None, :]
            rank = 35 if key.startswith('facet_') else 45
        else:
            ref, rank = reference(key, archives)
        if ref.shape != (cfg['points'], 2) or not np.isfinite(ref).all():
            raise ValueError('Invalid reference '+key)
        methods = {'original', 'predicted'}
        if stack:
            methods.update(['adaptive', 'eight'])
        if set(data[key]) != methods:
            raise ValueError('Missing paths for '+key)
        predicted = data[key]['predicted']['sizes']
        allowed = (15, 17, 19, 23, 31) if stack else (
            (16,20,24) if cfg['optic'] == 'laminar' else (16,20,24,28,32,36))
        if len(predicted) != len(ref) or any(n not in allowed for n in predicted):
            raise ValueError('Unexpected projected width '+key)
        for method, result in data[key].items():
            gpu = bench.read_fields(data[key], method)
            if method == 'eight' and set(result['sizes']) != {17}:
                raise ValueError('Expected fixed ±8 for '+key)
            if gpu.shape != ref.shape or len(result['sizes']) != len(gpu):
                raise ValueError('Missing samples '+key)
            valid = np.isfinite(gpu).all(axis=1)
            di = bench.power_error(gpu[valid], ref[valid])
            da = abs(gpu[valid]-ref[valid])
            bad_i = (di > .001).any(axis=1)
            bad_a = (da > .005).any(axis=1)
            bad = ~valid
            bad[valid] = bad_i | bad_a
            widths = ' '.join(str(n//2) if stack else f'{n-8}+4+4'
                              for n in sorted(set(result['sizes'])))
            if method == 'original':
                if any(n != (15 if stack else 16) for n in result['sizes']):
                    raise ValueError('Baseline changed '+key)
                for i, size in enumerate(predicted):
                    group = (family(key,cfg), 'random' if len(ref)==1 else 'scan',
                             size//2 if stack else size-8)
                    count = counts.setdefault(group,[0,0])
                    count[0] += 1
                    count[1] += int(bad[i])
            rows.append(dict(case=key, sample='random' if len(ref)==1 else 'scan',
                             optic=family(key,cfg), method=method, order=cfg['order'],
                             geometry=cfg['geometry'], lines_mm=cfg['density'], widths=widths,
                             reference=rank, points=len(gpu), missing=int(sum(~valid)),
                             outside=int(sum(bad_i | bad_a)), outside_intensity=int(sum(bad_i)),
                             outside_amplitude=int(sum(bad_a)), max_dI=bench.maximum(di),
                             max_dA=bench.maximum(da),
                             sum_dI2=np.sum(di*di), sum_dA2=np.sum(da*da)))
    csv_file('predict-'+(blind or 'comparison')+'.csv', rows, stack)
    summary(rows)
    for group, (total, failed) in sorted(counts.items()):
        print(*group, total, 'rays,', failed, 'outside or missing at the fixed width')
    failed = [r['case'] for r in rows if r['method'] == 'predicted' and (r['outside'] or r['missing'])]
    if failed:
        raise SystemExit('Outside checks: '+', '.join(failed))


def timings(stack=False):
    data = read_cases(stack=stack)
    rows = []
    for key, cfg in test_cases(stack=stack):
        if not data[key]['predicted']['times'] and cfg['points'] != 1:
            continue
        trials = data[key]
        for method, result in trials.items():
            if len(result['times']) != (5 if cfg['points'] > 1 else 1):
                raise ValueError('Wrong number of timing runs')
        current = trials['predicted']
        warm = np.median(current['times'])
        for method, old in trials.items():
            if method == 'predicted':
                continue
            base = np.median(old['times'])
            rows.append(dict(case=key, optic=family(key, cfg), points=cfg['points'],
                             baseline=method, baseline_ms=base, predicted_ms=warm,
                             speedup=base/warm, baseline_batches=old['batches'],
                             predicted_batches=current['batches']))
    csv_file('predict-timings.csv',rows,stack)
    for group in sorted(set((r['points'], r['optic'], r['baseline']) for r in rows)):
        sample = [r for r in rows if (r['points'], r['optic'], r['baseline']) == group]
        print(*group, len(sample), 'median (ms) baseline, predicted, paired speedup',
              *[round(float(np.median([r[k] for r in sample])), 3)
                for k in ('baseline_ms', 'predicted_ms', 'speedup')],
              'total (ms)', *[round(sum(r[k] for r in sample), 2)
                               for k in ('baseline_ms','predicted_ms')])


def check_wider(item):
    key, cfg, gpu, ref, indices = item
    e, theta = bench.axes(cfg)
    transmit = cfg['geometry'] == 'transmitted'
    result = []
    for i in indices:
        blaze = cfg['optic'] == 'blazed'
        if blaze:
            width = 45
            if key.startswith('facet:') and facet_path(key, width).exists():
                wide = np.load(facet_path(key, width))
            elif key.startswith('blaze:') and i % 15 == 0:
                wide = np.load(BLAZE / f"rk45-45-{key[6:]}.npy")[i]
            else:
                wide = rk45(key, dict(cfg, start=e[i], fixed=theta[i]), width)
        else:
            width = 65 if key.startswith('ray:') else 45
            def modal(n):
                return bench.fourier(cfg, e[i:i+1], theta[i:i+1], n,
                                     [(transmit, cfg['base'])], [cfg['order']])[0, 0, 0]
            wide = modal(width)
            if width == 45 and (bench.power_error(wide, ref[i]).max() > 1e-4
                                or abs(wide-ref[i]).max() > .001):
                width = 65
                wide = modal(width)
        if not np.isfinite(wide).all():
            raise ValueError('Nonfinite reference '+key)
        result.append(dict(case=key, index=i, energy=e[i], angle=theta[i], width=width,
                           max_dI=bench.power_error(gpu[i], wide).max(),
                           max_dA=abs(gpu[i]-wide).max(),
                           reference_dI=bench.power_error(ref[i], wide).max(),
                           reference_dA=abs(ref[i]-wide).max()))
    return result


def random_references():
    if json.loads((bench.ROOT/'cases.json').read_text()) != dict(bench.cases()):
        raise ValueError('Regenerate the diffraction reference after a test case change')
    archives = []
    for stress, seed in SETS:
        folder = bench.sample_folder(stress, seed)
        if json.loads((folder/'cases.json').read_text()) != dict(bench.samples(stress, seed=seed)):
            raise ValueError(f'Regenerate {folder} after changes')
        with np.load(folder/'reference.npz') as f:
            archives.append(dict(f))
    return archives


def refine(workers, stack=False):
    data = read_cases(stack=stack)
    items = []
    archives = random_references()
    for key, cfg in test_cases(stack=stack):
        gpu = bench.read_fields(data[key], 'predicted')
        ref, _ = reference(key, archives)
        di = bench.power_error(gpu, ref).max(axis=1)
        da = abs(gpu-ref).max(axis=1)
        indices = set(np.flatnonzero((di > .0008) | (da > .004)))
        if key.startswith('blaze:'):
            indices.update(range(0, len(ref), 15))
        elif key.startswith('facet:') and facet_path(key, 45).exists():
            indices.add(0)
        if len(ref) > 1:
            indices.update([di.argmax(), da.argmax()])
        if indices:
            items.append((key,cfg,gpu,ref,sorted(indices)))
    with ProcessPoolExecutor(workers) as pool:
        rows = [r for group in pool.map(check_wider,items) for r in group]
    csv_file('predict-wider.csv', rows, stack)
    print(len(rows), 'wider checks', 'max dI', max(r['max_dI'] for r in rows),
          'max dA', max(r['max_dA'] for r in rows))
    bad = [r for r in rows if not (r['max_dI'] <= .001 and r['max_dA'] <= .005)]
    if bad:
        raise SystemExit(f'{len(bad)} outside, first {bad[0]}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=('reference', 'compare', 'timings', 'refine'))
    parser.add_argument('--workers', type=int, default=6)
    parser.add_argument('--stack', action='store_true', help='Compare multilayer gratings with fixed ±7')
    suite = parser.add_mutually_exclusive_group()
    suite.add_argument('--heldout', dest='blind', action='store_const', const='heldout')
    suite.add_argument('--fresh', dest='blind', action='store_const', const='fresh')
    suite.add_argument('--validation', dest='blind', action='store_const', const='validation')
    args = parser.parse_args()
    if args.blind == 'validation' and not args.stack:
        parser.error('--validation requires --stack')
    if args.blind and args.mode not in ('reference', 'compare'):
        parser.error('Use random validation sets with reference or compare')
    if args.mode == 'reference':
        generate(args.workers, args.blind, args.stack)
    elif args.mode == 'timings':
        timings(args.stack)
    elif args.mode == 'refine':
        refine(args.workers, args.stack)
    else:
        compare(args.blind, args.stack)
