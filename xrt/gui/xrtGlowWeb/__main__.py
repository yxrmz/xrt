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


def spectrum(source):
    """Preserve GeometricSource's eV parameters, including weighted lines."""
    if 'eMin' in source:
        # The band bounds the joint angular and spectral sampler.
        return dict(distE='flat', energies=[float(source['eMin']), float(source['eMax'])])

    def values(name):
        value = ast.literal_eval(source.get(name, 'None'))
        if value is None:
            return None
        return list(map(float, value if isinstance(value, (list, tuple)) else [value]))

    dist = source.get('distE', 'lines')
    if dist == 'None':
        return dict(distE='lines', energies=[9000.])
    if dist not in ('lines', 'flat', 'normal'):
        raise ValueError(f'Unsupported energy distribution {dist!r}')
    return dict(distE=dist, energies=values('energies') or [9000.],
                energyWeights=values('energyWeights') if dist == 'lines' else None,
                filamentBeam=source.get('filamentBeam') == 'True')


def magnet(source):
    """Export the zero-spread, symmetric acceptance used by the magnet examples."""
    from xrt.backends.raycing.physconsts import (
        C, CHeVcm, E2W, EV2ERG, K2B, M0, SIE0, SIM0)
    if float(source.get('eEspread', 0)) or source.get('filamentBeam') == 'True':
        raise ValueError('Expected zero energy spread and a non-filament source')
    gamma = float(source['eE']) * 1e9 * EV2ERG / (M0*C**2)
    widths, divergences = [], []
    for axis in 'XZ':
        eps = float(source['eEpsilon'+axis]) * 1e-6  # nm rad to mm rad
        sigma = source.get('eSigma'+axis, 'None')
        width = (math.sqrt(eps * float(source['beta'+axis]) * 1000)
                 if sigma == 'None' else float(sigma)*.001)
        widths.append(width)
        divergences.append(eps / width if width else 0.)
    period = float(source.get('period', 0))
    k = float(source.get('K', 0))
    field = K2B*k/period if k else float(source['B0'])
    n = int(source.get('n', 0))
    return dict(
        magnet=dict(gamma=gamma, field=field, period=period, periods=n, K=k,
                    critical=1.5*gamma**2*field*SIE0/SIM0/E2W,
                    radius=float(source.get('rho', 0))*1000,
                    diffraction=2*CHeVcm*10*period*n/(2*math.pi)**2,
                    perEV=source['distE'] == 'eV'),
        widths=widths + divergences, xPrimeMax=float(source['xPrimeMax']),
        zPrimeMax=float(source['zPrimeMax']), strength=k or field)


def bessel_table(path):
    """Interleave log2 K_1/3 and log2 K_2/3 on a uniform log2 argument grid."""
    import numpy as np
    from scipy.special import kv
    eta = np.exp2(np.linspace(-16., 6., 4096))[:, None]
    np.log2(kv([1./3., 2./3.], eta)).astype('<f4').tofile(path)


def bioxas(path, project, nodes):
    """Read the serial BioXAS flow. The channel cut has two optical faces."""
    from xrt.backends.raycing.materials import CrystalSi

    props = [{p.tag: p.text for p in e.find('properties')} for e in nodes]
    src = props[0]
    steps = [dict(name='Wiggler', kind='source', center=ast.literal_eval(src['center']))]

    def bounds(obj, prefix='limPhys', suffix=''):
        return [v for axis in 'XY'
                for v in ast.literal_eval(obj[prefix+axis+suffix])]

    def optical(key):
        spec = project.find('Materials').find(key).find('properties')
        if spec.find('coating') is not None:
            return dict(coating=optical(spec.findtext('coating')),
                        substrate=optical(spec.findtext('substrate')),
                        **{k: float(spec.findtext(k)) for k in
                           ('cThickness', 'surfaceRoughness', 'substRoughness')})
        result = dict(element=spec.findtext('elements'), table=spec.findtext('table'))
        if spec.find('hkl') is not None:
            result.update(hkl=ast.literal_eval(spec.findtext('hkl')), tK=float(spec.findtext('tK')))
        else:
            result.update(rho=float(spec.findtext('rho')))
        return result

    for element, obj in zip(nodes[1:], props[1:]):
        kind = element.findtext('_object').split('.')[-1]
        auto = 'auto' in obj['center']
        center = ast.literal_eval(obj['center'].replace('auto', '0'))
        step = dict(name=obj['name'], center=center, autoZ=auto, inputs=[len(steps)-1])
        if obj.get('material') not in (None, 'None'):
            step['optical'] = optical(obj['material'])
        if kind == 'RectangularAperture':
            step.update(kind='slit', bounds=list(ast.literal_eval(obj['opening'])))
        elif kind == 'Plate':
            step.update(kind='slit', bounds=bounds(obj), thickness=float(obj['t']))
        elif kind == 'Screen':
            step.update(kind='screen')
        elif kind == 'DCM':
            material = project.find('Materials').find(obj['material']).find('properties')
            crystal = CrystalSi(hkl=ast.literal_eval(material.findtext('hkl')),
                                tK=float(material.findtext('tK')), table=material.findtext('table'))
            energy = float(obj['bragg'].split()[0])
            bragg = crystal.get_Bragg_angle(energy) - crystal.get_dtheta_symmetric_Bragg(energy)
            step.update(kind='mirror', name='DCM 1', crystal=True, bounds=bounds(obj),
                        bragg=float(bragg), energy=energy, thickness=8.)
            steps.append(step)
            step = dict(name='DCM 2', center=center, kind='mirror', crystal=True,
                        optical=optical(obj['material2']),
                        bounds=bounds(obj, suffix='2'), inputs=[len(steps)-1], thickness=8.,
                        gap=float(obj['cryst2perpTransl']), along=float(obj['cryst2longTransl']))
        elif kind in ('ToroidMirror', 'OE'):
            # M2's placeholder physical extent exceeds the sagittal radius.
            # Its actual clear aperture is specified by limOptX/Y.
            angle = math.radians(float(obj['pitch'].split()[0]))
            flip = -1 if obj['positionRoll'] == 'np.pi' else 1
            step.update(kind='mirror', bounds=bounds(obj, 'limOpt'), pitch=angle,
                        flip=flip, thickness=20. if kind == 'ToroidMirror' else 6.)
            if kind == 'ToroidMirror':
                step.update(r=float(obj['r']), R=float(obj['R']))
        else:
            raise ValueError('Unsupported BioXAS element '+kind)
        steps.append(step)
    return dict(name=path.name, **magnet(src), **spectrum(src), steps=steps)


def scene(path):
    """Read the known, centred toroid layouts without evaluating Qook code."""
    project = ElementTree.parse(path).getroot()
    line = next(e for e in project if e.findtext('_object', '').endswith('.BeamLine'))
    nodes = [e for e in line if e.find('_object') is not None]
    kinds = [e.findtext('_object').split('.')[-1] for e in nodes]
    if path.name == 'BioXAS_Main.xml':
        if kinds != ['Wiggler', 'RectangularAperture', 'Plate', 'RectangularAperture',
                     'ToroidMirror', 'RectangularAperture', 'DCM', 'Screen', 'ToroidMirror',
                     'RectangularAperture', 'OE', 'OE', 'RectangularAperture', 'Screen']:
            raise ValueError('Unexpected BioXAS beamline')
        return bioxas(path, project, nodes)
    if kinds not in (['GeometricSource', 'RectangularAperture', 'ToroidMirror', 'Screen'],
                     ['BendingMagnet', 'ToroidMirror', 'Screen']):
        raise ValueError(f'Unsupported layout in {path.name}')
    source, *slits, mirror, screen = [
        {p.tag: p.text for p in e.find('properties')} for e in nodes]

    def y(element):
        return ast.literal_eval(element['center'])[1]

    pitch = mirror['pitch']
    angle = math.radians(float(pitch[:-3])) if pitch.endswith('deg') else float(pitch)
    aperture = {}
    if slits:
        slit = slits[0]
        aperture.update(ast.literal_eval(slit.get('renderSize', '{}')) or {})
        aperture['style'] = slit.get('renderStyle', 'mask')
        aperture.update(ast.literal_eval(slit.get('renderOptions', '{}')) or {})
        if 'apertureThickness' in aperture:
            aperture.setdefault('thickness', aperture.pop('apertureThickness'))
        aperture = {k: v for k, v in aperture.items() if v is not None}
        left, right, bottom, top = ast.literal_eval(slit['opening'])
        size = 1000 * float(source['dx'])
        divergence = 1000 * float(source['dxprime'])
        z_ratio = 1000 * float(source['dz']) / size
        dz_ratio = 1000 * float(source['dzprime']) / divergence

    def limits(key):
        physical = ast.literal_eval(screen.get(key, 'None'))
        return physical if physical and any(physical) else None

    params = (dict(size=size, divergence=divergence, zRatio=z_ratio, dzRatio=dz_ratio)
              if slits else magnet(source))
    return dict(name=path.name, **params, **spectrum(source),
                screenX=limits('limPhysX'), screenZ=limits('limPhysY'),
                thickness=(ast.literal_eval(mirror.get('renderOptions', '{}')) or {}).get('thickness') or 5.,
                aperture=aperture,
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
              ('glow_toroid.xml', 'toroid_focus.xml', 'toroid_focus_lips.xml', 'BioXAS_Main.xml')]
    bessel_table(target / 'bessel.bin')
    from .optical_data import export_optics
    assemblies = json.loads((SOURCE / 'assemblies.json').read_text(encoding='utf-8'))
    export_optics(target, scenes + assemblies['models'])
    (target / 'scenes.json').write_text(json.dumps(scenes, indent=2), encoding='utf-8')
    (target / 'assemblies.json').write_text(json.dumps(assemblies, indent=2), encoding='utf-8')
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
