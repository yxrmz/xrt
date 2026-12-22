"""Compare WebGPU emission and BioXAS throughput with desktop xrt.

Run from the checkout with python -m tests.gui.compare_glow_sources [plot.png].
Requires Node, Playwright and a WebGPU-capable Chrome.
"""
from pathlib import Path
import subprocess
import sys
import tempfile

import numpy as np
from scipy.special import kv
from scipy.stats import ks_2samp

from xrt.backends import raycing
from xrt.gui.xrtGlowWeb.__main__ import QOOK, build

N = 262144
LAYOUTS = ('BioXAS_Main.xml', 'toroid_focus.xml')


def gpu_samples():
    probe = Path(__file__).with_name('glow_source_probe.cjs')
    with tempfile.TemporaryDirectory() as folder:
        build(folder)
        data = subprocess.check_output(['node', str(probe), folder], timeout=120)
    size = N*32 + (65536+16+4+32)*4
    assert len(data) == size*len(LAYOUTS)
    for i, name in enumerate(LAYOUTS):
        values = np.frombuffer(data, '<f4', N*8, offset=i*size).reshape(N, 8).T
        image = np.frombuffer(data, '<u4', 65536, offset=i*size+N*32)
        tail = i*size + N*32 + 65536*4
        counts = np.frombuffer(data, '<u4', 16, offset=tail)
        x, z, nx, nz = np.frombuffer(data, '<f4', 4, offset=tail+64)
        power, effective = np.frombuffer(data, '<f4', 32, offset=tail+80).reshape(2, 16)
        image = image.reshape(int(nz), int(nx))
        rms = []
        for axis, half in enumerate((x, z)):
            weights = image.sum(axis=axis)
            centers = (2*np.arange(len(weights))+1)*half/len(weights)
            delta = centers - np.average(centers, weights=weights)
            rms.append(np.sqrt(np.average(delta**2, weights=weights)))
        if not i:
            eta = np.exp2(-16 + 22*np.arange(N)/N)
            for order, sample in zip((1/3, 2/3), values[6:]):
                error = np.abs(sample/kv(order, eta)-1).max()
                print(f'K({order:.4f}) max relative error {error:.4g}')
                assert error < .00025
        yield name, values[:6].astype(float), counts, rms, power, effective


def desktop(name):
    line = raycing.BeamLine()
    line.load_from_xml(str(QOOK/name))
    source, *elements = [obj for obj, *_ in line.oesDict.values()]
    source.nrays = N
    np.random.seed(125)
    beam = source.shine()
    values = np.array([beam.x, beam.y, beam.z, beam.E-source.eMin,
                       beam.a/beam.b, beam.c/beam.b])
    counts, power, effective = [], [], []

    def record(b):
        w = (b.Jss + b.Jpp)[b.state == 1]
        counts.append(w.size)
        power.append(w.sum())
        effective.append(w.sum()**2 / np.sum(w*w))

    record(beam)
    rms = None
    if name == LAYOUTS[0]:
        mask, diamond, white, m1, cm, dcm, paddle, m2, ps, db1, db2, jj, sample = elements
        for oe in elements:
            if oe is diamond:
                beam, *_ = diamond.double_refract(beam)
            elif oe in (m1, m2, db1, db2):
                beam, *_ = oe.reflect(beam)
            elif oe is dcm:
                beam, first, _ = dcm.double_reflect(beam)
                record(first)
            elif oe in (paddle, sample):
                local = oe.expose(beam)
                if oe is sample:
                    rms = [v[beam.state == 1].std() for v in (local.x, local.z)]
            else:
                oe.propagate(beam)
            record(beam)
    return values, np.array(counts), rms, power, effective


def plot(results, filename):
    from matplotlib.figure import Figure
    from matplotlib.ticker import MaxNLocator

    fig = Figure(figsize=(13, 7.6), dpi=140, facecolor='#f8fafc')
    axes = fig.subplots(2, 3)
    fig.subplots_adjust(left=.065, right=.97, top=.79, bottom=.135, hspace=.67, wspace=.25)
    fig.text(.05, .925, 'Synchrotron source comparison', fontsize=20,
             color='#102c49', weight='bold')
    fig.text(.05, .875, 'BioXAS_Main   /   2.9 GeV   ·   K = 35   ·   11 periods   ·   7998–8002 eV',
             fontsize=12, color='#38546b')
    bio, bend = results
    charts = [
        ('Horizontal angle', 'mrad', bio, 4, 1000, (-1.25, 1.25)),
        ('Vertical angle', 'mrad', bio, 5, 1000, (-.43, .43)),
        ('Energy offset from 7998 eV', 'eV', bio, 3, 1, (0, 4)),
        ('Source X', 'mm', bio, 0, 1, (-1.65, 1.65)),
        ('Source Z', 'µm', bio, 2, 1000, (-42, 42)),
        ('Bending magnet · vertical angle', 'mrad', bend, 5, 1000, (-.26, .26))]
    for ax, (title, unit, pair, dim, factor, limits) in zip(axes.flat, charts):
        for sample, label, color, style in zip(pair, ('Desktop xrt', 'WebGPU'),
                                               ('#136a9c', '#d45222'), ('-', '--')):
            h, edges = np.histogram(sample[dim]*factor, bins=64, range=limits)
            ax.stairs(h*100/N, edges, label=label, color=color, lw=1.8, linestyle=style)
        ax.set_title(f'{title} ({unit})', loc='left', fontsize=11, weight='bold', pad=10)
        ax.set_xlim(*limits)
        ax.set_ylim(bottom=0)
        ax.xaxis.set_major_locator(MaxNLocator(6))
        ax.yaxis.set_major_locator(MaxNLocator(5))
        ax.set_axisbelow(True)
        ax.grid(axis='y', color='#dce6ed')
        ax.spines[:].set_visible(False)
        ax.tick_params(labelsize=9, colors='#435767', length=0, pad=6)
    fig.legend(*axes[0, 0].get_legend_handles_labels(), loc='upper right',
               bbox_to_anchor=(.98, .965), ncol=2, frameon=False, fontsize=11)
    fig.text(.05, .042, 'Each bin shows the percentage of all 262,144 rays per run. '
             'The last panel uses toroid_focus.xml at 9990–10010 eV.', fontsize=10,
             color='#38546b')
    fig.savefig(filename)


def main(filename=None):
    raycing._VERBOSITY_ = 0
    results = []
    for name, gpu, counts, rms, power, effective in gpu_samples():
        cpu, reference, expected, flux, neff = desktop(name)
        results.append((cpu, gpu))
        print(name, 'desktop / GPU standard deviations and maximum CDF difference')
        for axis, x, y in zip(['X mm', 'Y mm', 'Z mm', 'E eV', 'Xprime rad', 'Zprime rad'], cpu, gpu):
            diff = ks_2samp(x, y, method='asymp').statistic
            print(f'{axis:12s} {x.std():.7g} / {y.std():.7g}  {diff:.5f}')
            assert diff < .012 and abs(x.std()/y.std()-1) < .02
        steps = ['source', 'FE mask', 'diamond', 'white slits', 'M1', 'CM slits',
                 'DCM 1', 'DCM 2', 'M2 Paddle', 'M2', 'PS1', 'DBHR1', 'DBHR2',
                 'JJ slits', 'Sample']
        for k, (step, a, b) in enumerate(zip(steps, reference, counts)):
            print(f'{step:12s} hits {a/N:.4%} / {b/N:.4%}   '
                  f'flux {flux[k]/N:.4%} / {power[k]/N:.4%}   '
                  f'effective {neff[k]:.0f} / {effective[k]:.0f}')
            assert abs(float(a)-float(b)) < .01*N
            # Independent Monte Carlo streams, with ~4k effective rays at the sample.
            assert abs(flux[k]/power[k] - 1) < .05
            assert abs(neff[k]/effective[k] - 1) < .05
        if expected is not None:
            for axis, a, b in zip('XZ', expected, rms):
                print(f'Sample {axis} RMS in mm {a:.6f} / {b:.6f}')
                assert abs(a/b - 1) < .05
    if filename:
        plot(results, filename)


if __name__ == '__main__':
    main(*sys.argv[1:])
