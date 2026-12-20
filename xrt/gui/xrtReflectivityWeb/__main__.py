"""Run from a checkout with python -m xrt.gui.xrtReflectivityWeb."""
import argparse
import json
from pathlib import Path
import shutil

from matplotlib import colormaps

from xrt.backends.raycing.materials import element
from xrt.backends.raycing.physconsts import AVOGADRO, CH, CHBAR, PI2, R0
from xrt.gui.commons.opticalmaterials import CATALOGUE, medium

SOURCE = Path(__file__).resolve().parent
SHADERS = Path(element.dataDir) / 'wgpu'
COLORMAPS = ('viridis', 'plasma', 'inferno', 'magma', 'cividis', 'turbo',
             'jet', 'gray', 'coolwarm', 'twilight', 'hsv')


def write_json(path, data):
    path.write_text(json.dumps(data, allow_nan=False, separators=(',', ':')),
                    encoding='utf-8')


def build(target):
    """Export only static assets. The browser fetches tables by element."""
    data = target / 'data'
    data.mkdir(parents=True, exist_ok=True)
    for asset in SOURCE.iterdir():
        if asset.suffix in ('.html', '.css', '.js', '.wgsl'):
            shutil.copyfile(asset, target / asset.name)
    for shader in ('fresnel', 'planar', 'multilayer'):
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
