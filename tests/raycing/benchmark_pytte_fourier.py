"""Reproduce the 2D TT accuracy and warm throughput measurements.

Run from the project root with python -m tests.raycing.benchmark_pytte_fourier
and optionally --wgpu. Set BLAS to one thread to compare small matrix products.
"""
import argparse
from time import perf_counter

import numpy as np

from tests.raycing.test_pytte_fourier import (
    beam, direct, errors, fourier, kummer, silicon)
from xrt.backends.raycing.materials import pytte_fourier as tt


def median_ms(func, repeats=5):
    func()  # compile and fill caches
    times = []
    for _ in range(repeats):
        start = perf_counter()
        func()
        times.append((perf_counter()-start)*1e3)
    return np.median(times)


def validate(gpu):
    for geom, t in (('Bragg', 8.), ('Laue', 50.)):
        slab = silicon(geom, t)
        for pol in 'sp':
            wave = fourier(slab, pol)
            coarse = direct(slab, pol, 512)
            fine = direct(slab, pol, 1024)
            print(geom, pol, 'relative L2 [D0, Dh] direct', errors(fine, wave),
                  'extrapolated', errors((4*fine-coarse)/3, wave))

    eta = np.linspace(0., 1., 129)
    for t in (50., 100., 200.):
        slab = silicon(thickness=t)
        ref = np.stack([kummer(slab, eta, p) for p in 'sp'])
        for dev in ([None, gpu] if gpu else [None]):
            modes = tt._fan_coefficients(slab, None, dev).shape[-1]
            fan = tt.laue_fan(slab, eta, gpu=dev)
            error = abs(fan-ref).max(axis=1)/abs(ref).max(axis=1)
            print(t, 'um', modes, 'probes', 'GPU' if dev else 'CPU',
                  'peak-normalized Kummer error [s, p]', error)
    slab = silicon()
    nodes = (np.polynomial.legendre.leggauss(128)[0]+1)/2
    x = np.arange(-512, 512)*.25
    ref = np.stack([kummer(slab, nodes, p, x[::8]) for p in 'sp'])
    exit_h = tt.diffracted(slab, x, beam(x))
    print('Kummer integral max absolute error', abs(ref-exit_h[:, ::8]).max())


def mixed_kummer(slab, gpu):
    """Check one independent complex s amplitude per ray, not a full CDF."""
    import mpmath as mp

    i = np.arange(slab.d0.size)
    eta = np.linspace(0., 1., 129)
    e = eta[i % len(eta)]
    t, g = slab.thickness, slab.gradient
    a = 1j*slab.B*slab.H/g
    arg = -1j*g*t*t*e*(1-e)

    def evaluate():
        return np.array([complex(mp.hyp1f1(c, 1, z)) for c, z in zip(a, arg)])

    print('mpmath', mp.__version__, mp.mp.dps, 'digits, one M per ray ms',
          median_ms(evaluate, 3))
    z = t*(1-e)
    phase = t*(slab.g0-slab.d0*e)-slab.phase(slab.v0*z, z)
    ref = -1j*slab.H*np.exp(1j*phase)*evaluate()/abs(slab.vh-slab.v0)
    for dev in ([None, gpu] if gpu else [None]):
        fan = tt.laue_fan(slab, eta, gpu=dev)
        err = abs(fan[0, i, i % len(eta)]-ref)
        print('GPU' if dev else 'CPU', 'mixed Kummer peak-normalized error',
              err.max()/abs(ref).max())


def benchmark(gpu, rays, beams, mpmath):
    rng = np.random.default_rng(17)
    energy = rng.uniform(8000., 12000., rays)
    offset = rng.uniform(-50., 50., rays)

    def prepare():
        return silicon(energy=energy, offset=offset)

    def sample(dev):
        return tt.sample_laue(prepare(), np.random.default_rng(39), gpu=dev)

    print(rays, 'random rays, material + geometry ms', median_ms(prepare))
    cpu = sample(None)
    if gpu:
        delta = abs(sample(gpu)-cpu)
        print('paired exit displacement |GPU-CPU| um, median/p99/max',
              np.quantile(delta, [.5, .99, 1.]))
    for dev in ([None, gpu] if gpu else [None]):
        print('GPU' if dev else 'CPU', rays, 'Laue samples incl. prep ms',
              median_ms(lambda: sample(dev)))
    if mpmath:
        mixed_kummer(prepare(), gpu)

    # Finite-beam FFTs need appreciably more transverse padding in Bragg.
    for geom, t, size in (('Bragg', 8., 2048), ('Laue', 100., 256)):
        x = np.arange(-size//2, size//2)
        xp = np.arange(-size, size, .5)
        slab = silicon(geom, t, energy=energy[:12], offset=offset[:12])
        ref = tt.diffracted(slab, xp, beam(xp))[..., size:3*size:2]
        cpu = tt.diffracted(slab, x, beam(x))
        print(geom, 'double width, half pitch max difference',
              abs(cpu-ref).max())
        if gpu:
            print(geom, 'exit |GPU-CPU| max',
                  abs(tt.diffracted(slab, x, beam(x), gpu=gpu)-cpu).max())

        def exits():
            # Bound host memory when processing many distinct inputs.
            for i in range(0, beams, 256):
                group = slice(i, min(i+256, beams))
                batch = silicon(geom, t, energy=energy[group],
                                offset=offset[group])
                tt.diffracted(batch, x, beam(x), gpu=gpu)

        single = silicon(geom, t)
        z = np.linspace(0., t, 129)
        print(geom, f'one CPU field (129 x {size}) ms',
              median_ms(lambda: tt.field(single, x, beam(x), z), 3))
        if beams:
            print(geom, beams, 'exit wavefronts,', size, 'points',
                  'GPU' if gpu else 'CPU', 'incl. prep ms', median_ms(exits, 3))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--wgpu', action='store_true')
    parser.add_argument('--mpmath', action='store_true',
                        help='Time a single Kummer value per ray using mpmath.')
    parser.add_argument('--rays', type=int, default=4096)
    parser.add_argument('--beams', type=int, default=0,
                        help='Also time this many finite-beam FFTs.')
    args = parser.parse_args()
    if not 0 <= args.beams <= args.rays or args.rays < 1:
        parser.error('Require positive rays and 0 <= beams <= rays.')
    runner = None
    if args.wgpu:
        from xrt.backends.raycing.mywgpu import XRT_WGPU
        runner = XRT_WGPU()
        print(runner.device.adapter.info)
    validate(runner)
    benchmark(runner, args.rays, args.beams, args.mpmath)
