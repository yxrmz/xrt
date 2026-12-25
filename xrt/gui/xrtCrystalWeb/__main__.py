"""Build and serve the static crystal field viewer on loopback."""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import shutil
import webbrowser

from matplotlib import colormaps
import numpy as np

from . import fan
from xrt.gui.xrtReflectivityWeb.__main__ import (
    CH, SHADERS, SOURCE as CALCULATOR, crystal_catalog, element, pytte_reduced, write_json)


SOURCE = Path(__file__).resolve().parent


def build(target):
    target = Path(target)
    data = target / 'data'
    data.mkdir(parents=True, exist_ok=True)
    for asset in SOURCE.iterdir():
        if asset.suffix in ('.js', '.css', '.wgsl'):
            shutil.copyfile(asset, target / asset.name)
    html = (SOURCE / 'index.html').read_text(encoding='utf-8')
    workspace = (SOURCE / 'viewer.html').read_text(encoding='utf-8')
    (target / 'index.html').write_text(html.replace('{{workspace}}', workspace), encoding='utf-8')
    for name in ('materials', 'crystal', 'diffraction', 'gratingBasis', 'gratingStack'):
        shutil.copyfile(CALCULATOR / (name + '.js'), target / (name + '.js'))
    crystals = crystal_catalog()
    shutil.copyfile(SHADERS / 'pytte_reduced.wgsl', target / 'pytte_reduced.wgsl')
    write_json(data / 'fan.json', fan.projection())
    write_json(data / 'catalog.json', dict(ch=CH, fanLimit=fan.LIMIT, crystals=crystals,
               coefficients=pytte_reduced._packed_coefficients(np.float32).tolist()))
    write_json(data / 'palettes.json', {
        name: colormaps[name].resampled(256)(range(256), bytes=True).ravel().tolist()
        for name in ('jet', 'inferno', 'viridis', 'turbo', 'gnuplot', 'gray', 'twilight')})
    columns = element.read_f1f2_all()['Chantler']
    for symbol in sorted({s for cell in crystals.values() for s in cell['atoms']}):
        write_json(data / f'Chantler-{symbol}.json', {
            field: columns[f'{symbol}_{field}'].tolist()
            for field in ('E', 'f1', 'f2', 'f2tot')})


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map,
                      '.js': 'text/javascript', '.wgsl': 'text/plain'}

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=Path('build/crystal'))
    parser.add_argument('--build-only', action='store_true', help='Export for static hosting')
    parser.add_argument('--port', type=int, default=8766)
    parser.add_argument('--open', action='store_true', help='Open the local viewer')
    args = parser.parse_args()
    build(args.output)
    print('Built', args.output.resolve(), flush=True)
    if args.build_only:
        return
    handler = partial(Handler, directory=str(args.output.resolve()))
    with ThreadingHTTPServer(('127.0.0.1', args.port), handler) as server:
        url = f'http://127.0.0.1:{server.server_port}/'
        print(url, flush=True)
        if args.open:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == '__main__':
    main()
