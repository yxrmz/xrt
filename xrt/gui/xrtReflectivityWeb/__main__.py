"""Run from a checkout with python -m xrt.gui.xrtReflectivityWeb."""
import argparse
import json
from pathlib import Path
import re
import shutil
import subprocess

from matplotlib import colormaps
import numpy as np

from xrt.backends.raycing.materials import (
    element, elemental, grating_blazed as blaze,
    grating_reduced as reduced, pytte_reduced)
from xrt.backends.raycing.physconsts import AVOGADRO, CH, CHBAR, PI2, R0
from xrt.gui.xrtReflectivityWeb.crystal_data import (
    crystal_catalog, write_json, write_scattering_tables)
from xrt.gui.commons.opticalmaterials import CATALOGUE, medium
from xrt.version import __version__

SOURCE = Path(__file__).resolve().parent
PROJECT = SOURCE.parents[2]
SHADERS = Path(element.dataDir) / 'wgpu'
COLORMAPS = ('viridis', 'plasma', 'inferno', 'magma', 'cividis', 'turbo',
             'jet', 'gnuplot', 'gray', 'coolwarm', 'twilight', 'hsv')
COMPOUND_NAMES = {
    'CVDDiamond': 'CVD diamond', 'ULEGlass': 'ULE glass', 'PMMA': 'PMMA',
    'ParyleneC': 'Parylene C', 'ParyleneN': 'Parylene N',
    'Cromium3Oxide': 'Chromium(III) oxide', 'Indium3Oxide': 'Indium(III) oxide',
    'Manganese2Oxide': 'Manganese(II) oxide', 'Manganese4Oxide': 'Manganese(IV) oxide',
    'Molybdenum4Oxide': 'Molybdenum(IV) oxide', 'Molybdenum6Oxide': 'Molybdenum(VI) oxide',
    'Ruthenium4Oxide': 'Ruthenium(IV) oxide', 'Uranium4Oxide': 'Uranium(IV) oxide',
}
SUBSCRIPTS = str.maketrans('0123456789', '₀₁₂₃₄₅₆₇₈₉')


def material_catalog():
    """Keep every lookup alias, but offer each preset class only once."""
    materials, presets = {}, {}
    groups = {'Elements': [], 'Compounds': []}
    for alias, (cls, density) in CATALOGUE.items():
        if density <= 0:
            continue
        if cls not in presets:
            key = cls.__name__
            m = medium(key)
            if key in elemental.__all__:
                group, symbol, name = 'Elements', key, m.name
            else:
                group = 'Compounds'
                words = re.sub(r'(?<=[a-z])(?=[A-Z])', ' ', key)
                name = COMPOUND_NAMES.get(key, words.capitalize())
                # Air and optical glasses have lengthy fractional compositions.
                symbol = name if '.' in m.name else m.name.translate(SUBSCRIPTS)
            label = name if symbol == name else f'{symbol} — {name}'
            groups[group].append((key, label))
            presets[cls] = dict(symbol=symbol, density=m.rho, mass=m.mass, atoms=[
                [atom.name, atom.Z, count] for atom, count in zip(m.elements, m.quantities)])
        materials[alias] = presets[cls]
    for entries in groups.values():
        entries.sort(key=lambda entry: entry[1].casefold())
    return materials, groups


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
        write_json(data / f'mlGrating-{aspect}.json', dict(table=table.tolist()))
    blaze_params = (blaze._ROTATION.real, blaze._ROTATION.imag,
                    blaze._TRACE_TOLERANCE, blaze._SIGN_TOLERANCE_FP32)
    for angle in angles:
        for back in set(backs + [90-angle]):
            a, height, basis, (blocks, p) = blaze._geometry(
                solver, truncation, *np.deg2rad([angle, back]))
            table = np.r_[blocks.ravel(), np.linalg.norm(blocks[0]), blaze_params]
            write_json(data / f'blazed-{angle}-{back}.json', dict(
                a=a, height=height, basis=basis.tolist(), projected=p.tolist(), table=table.tolist()))
    return dict(aspects=aspects, angles=angles, backs=backs, stack=stack, truncation=truncation,
                minRatio=reduced._MIN_RATIO, blazeParams=blaze_params,
                physical=reduced._SIZES[solver][0], auxiliary=reduced._SIZES[solver][1])


def checkout_revision():
    """Resolve local HEAD only when building from an xrt checkout."""
    if not (PROJECT / '.git').exists():
        return None
    try:
        return subprocess.check_output(
            ['git', 'rev-parse', '--verify', 'HEAD'], cwd=PROJECT,
            stderr=subprocess.DEVNULL, text=True).strip()
    except (OSError, subprocess.CalledProcessError):
        return None


def build(target, revision=None, measurement_id=None):
    """Export only static assets. The browser fetches tables by element."""
    # Every module, worker, shader and data URL resolves relative to app.js
    # or one of its imports. Keep the entire dependency tree in one release.
    if revision is not None and not re.fullmatch(r'[0-9a-f]{7,64}', revision):
        raise ValueError('Expected a hexadecimal Git revision.')
    if measurement_id and not re.fullmatch(r'G-[A-Z0-9]+', measurement_id):
        raise ValueError('Expected a GA4 web measurement ID starting with G-.')
    root = target
    prefix = f'assets/{revision}/' if revision else ''
    target = root / prefix
    data = target / 'data'
    data.mkdir(parents=True, exist_ok=True)
    for asset in SOURCE.iterdir():
        if asset.suffix in ('.css', '.js', '.wgsl'):
            shutil.copyfile(asset, target / asset.name)
    # The crystal workspace shares the calculator's catalog and ES modules.
    viewer = SOURCE.parent / 'xrtCrystalWeb'
    for name in ('viewer.html', 'viewer.js', 'volumeGPU.js', 'model.js', 'renderer.js',
                 'scene.js', 'orientation.js', 'profile.js', 'field.wgsl', 'view.wgsl'):
        shutil.copyfile(viewer / name, target / name)
    shutil.copyfile(viewer / 'style.css', target / 'volume.css')
    for shader in ('fresnel', 'planar', 'multilayer', 'pytte_reduced', 'grating_reduced',
                   'grating_blazed', 'grating_slab', 'grating_binary', 'grating_multilayer',
                   'zone_plate', 'field_slab', 'field_synthesis', 'field_tree'):
        shutil.copyfile(SHADERS / (shader + '.wgsl'), target / (shader + '.wgsl'))

    # Sample the same Matplotlib tables for rendering and the color key.
    tables = {}
    for name in COLORMAPS:
        cmap = colormaps[name].resampled(256)
        tables[name] = cmap(range(256), bytes=True).ravel().tolist()
    (target / 'colormaps.js').write_text(
        'export default ' + json.dumps(tables, separators=(',', ':')) + ';\n',
        encoding='utf-8')

    presets, groups = material_catalog()
    write_json(data / 'catalog.json', dict(
        crystals=crystal_catalog(), coefficients=pytte_reduced._packed_coefficients(np.float32).tolist(),
        gratings=grating_tables(data),
        materials=presets, materialGroups=groups, ch=CH, chbar=CHBAR,
        factor=1e-24 * AVOGADRO * R0 / PI2))
    write_scattering_tables(data)

    html = (SOURCE / 'index.html').read_text(encoding='utf-8')
    html = html.replace('href="style.css"', f'href="{prefix}style.css"')
    html = html.replace('src="app.js"', f'src="{prefix}app.js"')
    analytics = (f'<script defer src="{prefix}analytics.js" '
                 f'data-measurement-id="{measurement_id}"></script>') if measurement_id else ''
    html = html.replace('{{analytics}}', analytics)
    commit = revision or checkout_revision()
    link = 'Local build'
    if commit:
        link = (f'<a href="https://github.com/yxrmz/xrt/commit/{commit}" '
                f'target="_blank" rel="noopener" title="Calculator commit {commit}" '
                f'aria-label="Calculator commit {commit[:8]}">{commit[:8]}</a>')
    html = html.replace('{{version}}', __version__).replace('{{commit}}', link)
    if (PROJECT / 'LICENSE.txt').is_file():
        shutil.copyfile(PROJECT / 'LICENSE.txt', root / 'LICENSE.txt')
    else:
        # Installed packages may not have the repository's top-level files.
        html = html.replace('href="LICENSE.txt"',
                            'href="https://github.com/kklmn/xrt/blob/master/LICENSE.txt"')
    (root / 'index.html').write_text(html, encoding='utf-8')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', nargs='?', type=Path, default=Path('build/reflectivity'))
    parser.add_argument('--revision', help='Git commit for versioned deployment assets')
    parser.add_argument('--ga-measurement-id', help='Optional GA4 ID for the GitHub Pages calculator')
    args = parser.parse_args()
    build(args.output, revision=args.revision, measurement_id=args.ga_measurement_id)
    print(f'Static calculator built in {args.output.resolve()}')
