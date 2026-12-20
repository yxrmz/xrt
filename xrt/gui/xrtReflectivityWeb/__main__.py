"""Run from a checkout with python -m xrt.gui.xrtReflectivityWeb."""
import argparse
import json
from pathlib import Path
import shutil

from matplotlib import colormaps
import numpy as np

from xrt.backends.raycing.materials import (
    crystals, element, grating_blazed as blaze, grating_reduced as reduced,
    pytte_reduced)
from xrt.backends.raycing.physconsts import AVOGADRO, CH, CHBAR, PI2, R0
from xrt.backends.raycing.pyTTE_x import Quantity, TTcrystal
from xrt.gui.commons.opticalmaterials import CATALOGUE, medium

SOURCE = Path(__file__).resolve().parent
SHADERS = Path(element.dataDir) / 'wgpu'
COLORMAPS = ('viridis', 'plasma', 'inferno', 'magma', 'cividis', 'turbo',
             'jet', 'gray', 'coolwarm', 'twilight', 'hsv')


def write_json(path, data):
    path.write_text(json.dumps(data, allow_nan=False, separators=(',', ':')),
                    encoding='utf-8')


def crystal_catalog():
    """Export the compliance matrix in the surface frame for symmetric cuts."""
    result = {}
    for name in ('Si', 'Ge', 'Diamond'):
        cuts = result[name] = {}
        for indices in ('111', '220', '311', '400', '331', '333', '422', '440', '444'):
            c = getattr(crystals, name)(hkl=tuple(map(int, indices)), t=.1)
            atom = c.elements[0]
            cut = cuts[indices] = dict(
                symbol=atom.name, z=atom.Z, d=c.d, chi=c.chiToF,
                f0=atom.get_f0(.5/c.d))
            for geom in ('Bragg', 'Laue'):
                tt = TTcrystal(
                    crystal=name, hkl=c.hkl, thickness=Quantity(100., 'um'),
                    xrt_crystal=c, Rx=Quantity(np.inf, 'um'), Ry=Quantity(np.inf, 'um'),
                    asymmetry=Quantity(0 if geom == 'Bragg' else np.pi/2, 'rad'))
                cut[geom] = tt.S.in_units('GPa^-1').tolist()
    return result


def grating_tables(data):
    """Export geometry-only projections. Fetch just the selected profile."""
    solver, truncation, stack = '8+4+4', 25, 7
    aspects = [.1, .2, .25, .3, .333333, .4, .45, .5, .55, .6, .666667, .7, .75, .8, .9]
    angles = [.1, .2, .3, .5, .75, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 12, 15, 20, 30, 45]
    backs = [3, 6, 12, 30, 45]
    modes = np.arange(-stack, stack+1)
    for aspect in aspects:
        mask, weights, _ = reduced._projection(solver, truncation, aspect)
        spectrum = reduced._tm_projection(solver, truncation, aspect)
        table = np.r_[mask.ravel(), weights.ravel(), spectrum.ravel(), reduced._MIN_RATIO]
        write_json(data / f'laminar-{aspect}.json', dict(table=table.tolist()))
        land = aspect*np.sinc(aspect*(modes[:, None]-modes))
        values, vectors = reduced._land_modes(stack, aspect)
        table = np.r_[land.ravel(), values, vectors.ravel()]
        write_json(data / f'etched-{aspect}.json', dict(table=table.tolist()))
    for angle in angles:
        for back in set(backs + [90-angle]):
            a, height, basis, (blocks, p) = blaze._geometry(
                solver, truncation, *np.deg2rad([angle, back]))
            table = np.r_[blocks.ravel(), np.linalg.norm(blocks[0]), blaze._ROTATION.real,
                          blaze._ROTATION.imag, blaze._TRACE_TOLERANCE, blaze._SIGN_TOLERANCE_FP32]
            write_json(data / f'blazed-{angle}-{back}.json', dict(
                a=a, height=height, basis=basis.tolist(), projected=p.tolist(), table=table.tolist()))
    return dict(aspects=aspects, angles=angles, backs=backs, stack=stack, truncation=truncation,
                physical=reduced._SIZES[solver][0], auxiliary=reduced._SIZES[solver][1])


def build(target):
    """Export only static assets. The browser fetches tables by element."""
    data = target / 'data'
    data.mkdir(parents=True, exist_ok=True)
    for asset in SOURCE.iterdir():
        if asset.suffix in ('.html', '.css', '.js', '.wgsl'):
            shutil.copyfile(asset, target / asset.name)
    for shader in ('fresnel', 'planar', 'multilayer', 'pytte_reduced', 'grating_reduced',
                   'grating_blazed', 'grating_slab', 'grating_multilayer'):
        shutil.copyfile(SHADERS / (shader + '.wgsl'), target / (shader + '.wgsl'))

    # Sample the same Matplotlib tables for rendering and the color key.
    tables = {}
    for name in COLORMAPS:
        cmap = colormaps[name].resampled(256)
        tables[name] = cmap(range(256), bytes=True).ravel().tolist()
    (target / 'colormaps.js').write_text(
        'export default ' + json.dumps(tables, separators=(',', ':')) + ';\n',
        encoding='utf-8')

    presets = {}
    for name, (_, density) in CATALOGUE.items():
        if density > 0:
            m = medium(name)
            presets[name] = dict(density=m.rho, mass=m.mass, atoms=[
                [atom.name, atom.Z, count]
                for atom, count in zip(m.elements, m.quantities)])
    write_json(data / 'catalog.json', dict(
        crystals=crystal_catalog(), coefficients=pytte_reduced._packed_coefficients(np.float32).tolist(),
        gratings=grating_tables(data),
        materials=presets, ch=CH, chbar=CHBAR, factor=1e-24 * AVOGADRO * R0 / PI2))
    for table, columns in element.read_f1f2_all().items():
        for key in columns:
            if key.endswith('_E'):
                symbol = key[:-2]
                # Preserve every tabulated value, including both Chantler f2s.
                values = {field: columns[symbol+'_'+field].tolist()
                          for field in ('E', 'f1', 'f2', 'f2tot')
                          if symbol+'_'+field in columns}
                write_json(data / f'{table}-{symbol}.json', values)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', nargs='?', type=Path, default=Path('build/reflectivity'))
    args = parser.parse_args()
    build(args.output)
    print(f'Static calculator built in {args.output.resolve()}')
