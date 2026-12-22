"""Serve the static Glow viewer on loopback. All ray tracing runs in the browser."""
import argparse
import ast
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import math
from pathlib import Path
import shutil
import webbrowser
from xml.etree import ElementTree


SOURCE = Path(__file__).resolve().parent
QOOK = SOURCE.parents[2] / 'examples' / 'withRaycing' / '_QookBeamlines'


def scene(path):
    """Read the known, centred toroid layouts without evaluating Qook code."""
    project = ElementTree.parse(path).getroot()
    line = next(e for e in project if e.findtext('_object', '').endswith('.BeamLine'))
    nodes = [e for e in line if e.find('_object') is not None]
    kinds = [e.findtext('_object').split('.')[-1] for e in nodes]
    if kinds not in (['GeometricSource', 'RectangularAperture', 'ToroidMirror', 'Screen'],
                     ['BendingMagnet', 'ToroidMirror', 'Screen']):
        raise ValueError(f'Unsupported layout in {path.name}')
    source, *slits, mirror, screen = [
        {p.tag: p.text for p in e.find('properties')} for e in nodes]

    def y(element):
        return ast.literal_eval(element['center'])[1]

    pitch = mirror['pitch']
    angle = math.radians(float(pitch[:-3])) if pitch.endswith('deg') else float(pitch)
    if slits:
        slit = slits[0]
        left, right, bottom, top = ast.literal_eval(slit['opening'])
        size = 1000 * float(source['dx'])
        divergence = 1000 * float(source['dxprime'])
        z_ratio = 1000 * float(source['dz']) / size
        dz_ratio = 1000 * float(source['dzprime']) / divergence
    else:
        # Approximate the bending magnet by a Gaussian with the specified
        # electron size and 3 RMS deviations across each angular half-range.
        size = float(source['eSigmaX'])
        divergence = float(source['xPrimeMax']) / 3
        z_ratio = float(source['eSigmaZ']) / size
        dz_ratio = float(source['zPrimeMax']) / (3 * divergence)
    return dict(name=path.name, size=size, divergence=divergence,
                zRatio=z_ratio, dzRatio=dz_ratio,
                width=right-left if slits else 0, height=top-bottom if slits else 0,
                slitY=y(slit) if slits else 0, mirrorY=y(mirror),
                halfX=ast.literal_eval(mirror['limPhysX'])[1],
                halfY=ast.literal_eval(mirror['limPhysY'])[1],
                flip=-1 if mirror.get('roll') == '180deg' else 1,
                pitch=angle*1000, distance=(y(screen)-y(mirror))/1000,
                sagittal=float(mirror['r']), meridional=float(mirror['R'])/1000)


def build(target):
    target = Path(target)
    target.mkdir(parents=True, exist_ok=True)
    scenes = [scene(QOOK / name) for name in
              ('glow_toroid.xml', 'toroid_focus.xml', 'toroid_focus_lips.xml')]
    (target / 'scenes.json').write_text(json.dumps(scenes, indent=2), encoding='utf-8')
    for asset in SOURCE.iterdir():
        if asset.suffix in ('.js', '.css', '.html', '.wgsl'):
            shutil.copyfile(asset, target / asset.name)


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map,
                      '.js': 'text/javascript', '.wgsl': 'text/plain'}

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8767)
    parser.add_argument('--open', action='store_true')
    parser.add_argument('--output', type=Path, default=Path('build/glow'))
    parser.add_argument('--build-only', action='store_true')
    args = parser.parse_args()
    build(args.output)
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
