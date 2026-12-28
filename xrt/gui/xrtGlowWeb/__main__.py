"""Serve WebGlow and its optional loopback command bridge."""
import argparse
import json
import math
from pathlib import Path
import shutil
import webbrowser

from .server import GlowServer


SOURCE = Path(__file__).resolve().parent
QOOK = SOURCE.parents[2] / 'examples' / 'withRaycing' / '_QookBeamlines'


def source_constants():
    from xrt.backends.raycing.physconsts import (
        C, CHeVcm, E2W, E2WC, EV2ERG, K2B, M0, SIE0, SIM0)
    return dict(gammaPerGeV=1e9*EV2ERG/(M0*C**2), K2B=K2B, e2wc=E2WC,
                criticalFactor=1.5*SIE0/SIM0/E2W, radiusFactor=SIM0*(C/100)/SIE0*1000,
                diffractionFactor=2*CHeVcm*10/(2*math.pi)**2)


def build_orbit(target, constants):
    """Use xrtSource's orbit integrator without building the calculator UI."""
    import numpy as np
    from xrt.backends.raycing.physconsts import FINE_STR, SIE0
    target.mkdir(exist_ok=True)
    for name in ('sources.js', 'orbit.js', 'orbit-gpu.js', 'orbit.wgsl'):
        shutil.copyfile(SOURCE.parent / 'xrtSourceWeb' / name, target / name)
    nodes, weights = np.polynomial.hermite.hermgauss(9)
    values = dict(constants, charge=SIE0, alpha=FINE_STR,
                  critical=constants['criticalFactor'], radius=constants['radiusFactor']/1000,
                  spread=np.column_stack((nodes*np.sqrt(2), weights/np.sqrt(np.pi))).tolist())
    (target / 'constants.js').write_text(
        'export default ' + json.dumps(values, allow_nan=False) + ';\n', encoding='utf-8')


def bessel_table(path):
    """Interleave log2 K_1/3 and log2 K_2/3 on a uniform log2 argument grid."""
    import numpy as np
    from scipy.special import kv
    eta = np.exp2(np.linspace(-16., 6., 4096))[:, None]
    np.log2(kv([1./3., 2./3.], eta)).astype('<f4').tofile(path)


def build(target):
    """Copy raw Qook projects. Only the browser interprets their contents."""
    target = Path(target)
    target.mkdir(parents=True, exist_ok=True)
    templates = QOOK.resolve()
    files = sorted(path for path in templates.rglob('*')
                   if path.suffix.lower() == '.xml' and path.is_file()
                   and path.resolve().is_relative_to(templates)
                   and not path.resolve().is_relative_to(target.resolve()))
    if not files:
        raise ValueError(f'No XML templates in {templates}')
    # Keep the diffraction example with its Python model and export the
    # original XML under its short name for the same share links as Qook.
    projects = {path.relative_to(templates): path for path in files}
    powder = templates.parent / '15_XRD' / 'P02_PD.xml'
    projects[Path(powder.name)] = powder
    paths = []
    for relative, path in sorted(projects.items()):
        destination = target / 'templates' / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(path, destination)
        paths.append(relative.as_posix())
    # The browser probe checks these hints against readQook on every template.
    # Keep the path list usable by clients that don't consume status metadata.
    hints = json.loads((SOURCE / 'compatibility.json').read_text(encoding='utf-8'))
    catalog = dict(name=templates.name, templates=paths,
                   compatibility={p: hints[p] for p in paths if p in hints})
    (target / 'templates' / 'catalog.json').write_text(json.dumps(catalog, indent=2), encoding='utf-8')
    bessel_table(target / 'bessel.bin')
    from .optical_data import export_optics
    assemblies = json.loads((SOURCE / 'assemblies.json').read_text(encoding='utf-8'))
    tables = export_optics(target, assemblies['models'])
    tables['source'] = source_constants()
    build_orbit(target / 'source', tables['source'])
    (target / 'optics.json').write_text(json.dumps(tables, indent=2), encoding='utf-8')
    (target / 'assemblies.json').write_text(json.dumps(assemblies, indent=2), encoding='utf-8')
    for asset in SOURCE.iterdir():
        if asset.suffix in ('.js', '.css', '.html', '.wgsl') or asset.name == 'webglow.json':
            shutil.copyfile(asset, target / asset.name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8767)
    parser.add_argument('--open', action='store_true')
    parser.add_argument('--output', type=Path, default=Path('build/glow'))
    parser.add_argument('--build-only', action='store_true')
    parser.add_argument('--no-api', action='store_true', help='Serve only static files')
    args = parser.parse_args()
    build(args.output)
    if args.build_only:
        return
    with GlowServer(args.output.resolve(), args.port, api=not args.no_api) as server:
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
