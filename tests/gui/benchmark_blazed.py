"""Compare WebGPU blazed scans with full Fourier RK45 on the same rays.

Run from the checkout with single-threaded BLAS. The reference is expensive,
so cache it separately from the browser timings. Run these commands in order
with the calculator served from a local build and Playwright installed.

    python tests/gui/benchmark_blazed.py reference
    node tests/gui/benchmark_blazed.cjs <calculator URL>
    python tests/gui/benchmark_blazed.py browser
    python tests/gui/benchmark_blazed.py native
"""
import argparse
from concurrent.futures import ProcessPoolExecutor
import json
from pathlib import Path
import sys

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from xrt.backends.raycing import materials as rm

ANGLES = np.linspace(.5, 5., 301)
SCANS = ('400', '600', 'Ni')
FACETS = np.deg2rad([1.5, 6.])


def scan(name):
    if name == 'Ni':
        substrate = rm.Material('Ni', rho=8.902, table='Chantler total')
        return substrate, 400, np.linspace(500., 1200., len(ANGLES)), np.full_like(ANGLES, 3.)
    substrate = rm.Material('Au', rho=19.32, table='Chantler total')
    return substrate, int(name), np.full_like(ANGLES, 1000.), ANGLES


def reference(args):
    truncation, name, indices = args
    substrate, density, energy, angles = scan(name)
    grating = rm.Grating(substrate=substrate, truncation=truncation,
                         integrationTolerance=1.e-7, reducedSolver=None)
    a = np.deg2rad(angles[indices])
    values = grating.get_amplitude(
        energy[indices], np.sin(a), beamInDotG=np.cos(a),
        rho=density, order=-1, blaze=FACETS[0], antiblaze=FACETS[1],
        polarization=('s', 'p'))
    return np.asarray(values).T


def write_reference(path, workers):
    path.mkdir(parents=True, exist_ok=True)
    tasks = []
    # Check truncation sensitivity on a subset including both endpoints.
    for n, stride in [(35, 1), (45, 15)]:
        for density in SCANS:
            if (path / f'rk45-{n}-{density}.npy').exists():
                continue
            indices = np.arange(0, len(ANGLES), stride)
            tasks.extend((n, density, chunk) for chunk in np.array_split(
                indices, max(1, len(indices)//5)))
    with ProcessPoolExecutor(workers) as pool:
        for i, (args, result) in enumerate(zip(tasks, pool.map(reference, tasks))):
            n, density, indices = args
            if not np.isfinite(result).all():
                raise ValueError(f'RK45 failed at {args}')
            if i == 0 or tasks[i-1][:2] != (n, density):
                fields = np.full((len(ANGLES), 2), np.nan, complex)
            fields[indices] = result
            if i % 10 == 0:
                print(f'RK45 {i+1}/{len(tasks)}', flush=True)
            if indices[-1] == len(ANGLES)-1:
                np.save(path / f'rk45-{n}-{density}.npy', fields)


def c_method(n, name, gpu=None):
    """Bypass desktop retries to measure the original solver failure mask."""
    from xrt.backends.raycing.materials.grating_reduced import _solve_reduced
    from xrt.backends.raycing.physconsts import CHBAR
    substrate, density, energy, angles = scan(name)
    a = np.deg2rad(angles)
    k = energy/CHBAR
    step = 2*np.pi*1.e-7*density/k
    chi = np.conj(substrate.get_refractive_index(energy))**2-1
    fields, failed = _solve_reduced(
        'symmetric' if n else '8+4+4', n or 25, None, chi,
        np.sin(a), np.cos(a), np.ones_like(a), step,
        -np.ones((len(a), 1), int), (0, 1), gpu, 'auto', k, None, 0., None, FACETS)
    fields[failed] = np.nan
    return fields[:, :, 0]


def rms(x):
    return np.sqrt(np.mean(abs(x)**2))


def compare(path, native):
    if native:
        from xrt.backends.raycing.mywgpu import XRT_WGPU
        from time import perf_counter
        gpu = XRT_WGPU()
        print(gpu.device.adapter.info)
    else:
        browser = json.loads((path / 'chrome.json').read_text())
        print(browser['adapter'])
    for name in SCANS:
        ref = np.load(path / f'rk45-35-{name}.npy')
        check = np.load(path / f'rk45-45-{name}.npy')[::15]
        dr = abs(ref[::15])**2-abs(check)**2
        print(f'{name} RK45 35 vs 45: intensity RMS {rms(dr):.3g}, max {abs(dr).max():.3g}')
        for n in (0, 12, 16, 25):
            fp64 = c_method(n, name)
            if native:
                fields = c_method(n, name, gpu)
                times = []
                for _ in range(9):
                    start = perf_counter()
                    fields = c_method(n, name, gpu)
                    times.append(1000*(perf_counter()-start))
            else:
                row = next(r for r in browser['cases'] if (r['name'], r['n']) == (name, n))
                fields = np.array(row['fields'], float).view(complex).reshape(-1, 2)
                times = row['times']
            ok = np.isfinite(fields).all(axis=1)
            np.testing.assert_array_equal(ok, np.isfinite(fp64).all(axis=1))
            if n and not ok.all():
                raise AssertionError(f'{name} ±{n} missed {sum(~ok)} points')
            np.testing.assert_allclose(fields[ok], fp64[ok], atol=2e-4, rtol=0)
            fp32_error = abs(fields[ok])**2-abs(fp64[ok])**2
            amp_error = fields[ok]-ref[ok]
            di = abs(fields[ok])**2-abs(ref[ok])**2
            phase = np.angle(fields[ok]*ref[ok].conj(), deg=True)
            # Check accuracy independently of solver and plot continuity.
            # Bounds cover the worst of these three scans, not arbitrary optics.
            if n:
                intensity_limit, phase_limit = {
                    12: (8e-4, 45.), 16: (4e-4, 15.), 25: (7e-5, 1.2)}[n]
                if rms(di) > intensity_limit or rms(phase) > phase_limit:
                    raise AssertionError(f'{name} ±{n}: {rms(di)=}, {rms(phase)=}')
            print(f'{n or "8+4+4"}: {ok.sum()}/{len(ok)}, {np.median(times):.2f} ms, '
                  f'FP32 max dI {abs(fp32_error).max():.3g}, '
                  f'RK45 RMS dI {rms(di):.3g}, max {abs(di).max():.3g}, '
                  f'RMS amplitude error {rms(amp_error):.3g}, RMS phase error {rms(phase):.3g} deg')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=('reference', 'browser', 'native'))
    parser.add_argument('--workers', type=int, default=4)
    args = parser.parse_args()
    output = Path('build/blaze-symmetric')
    if args.mode == 'reference':
        write_reference(output, args.workers)
    else:
        compare(output, args.mode == 'native')
