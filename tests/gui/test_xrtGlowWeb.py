"""Static Qook export and optional browser GPU checks against xrt's toroid."""
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import numpy as np

from xrt.gui.xrtGlowWeb.__main__ import build, QOOK
from xrt.gui.xrtGlowWeb.server import CommandQueue, GlowServer


class TestGlowWeb(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(folder.cleanup)
        cls.site = Path(folder.name)
        build(cls.site)

    def test_export(self):
        for name in ('index.html', 'app.js', 'scene.js', 'renderer.js', 'simulation.js',
                     'plotView.js', 'plotProfiles.js',
                     'propagation.js', 'figures.js', 'convergence.js', 'radiation.wgsl', 'bessel.bin',
                     'waveView.js', 'wavefront.js', 'waveGeometry.js', 'waveComparison.js',
                     'waveGPU.js', 'waveConvergence.js', 'waveFocus.js', 'laue.js', 'kirchhoff.wgsl',
                     'reflectivity/blaze.json', 'reflectivity/collect.wgsl',
                     'reflectivity/diffraction.js', 'reflectivity/grating_blazed.wgsl',
                     'undulator.js', 'source/constants.js', 'source/sources.js',
                     'source/orbit.js', 'source/orbit-gpu.js', 'source/orbit.wgsl',
                     'color.js', 'colorControls.js', 'optics.js', 'navigation.js', 'assemblies.json',
                     'kinematics.js', 'stageUnits.js',
                     'qook.js', 'library.js', 'links.js', 'elements.js', 'scan.js', 'scanPlan.js',
                     'commands.js', 'bridge.js',
                     'optics.json', 'optics.bin', 'interfaces.wgsl', 'response.wgsl',
                     'crystals.js', 'reflectivity/crystal.js', 'reflectivity/materials.js',
                     'reflectivity/data/crystals.json', 'reflectivity/data/Chantler-O.json',
                     'trace.wgsl', 'lens.wgsl', 'filter.wgsl', 'view.wgsl', 'style.css'):
            self.assertTrue((self.site / name).is_file())
        from xrt.backends import raycing
        line = raycing.BeamLine()
        line.load_from_xml(str(QOOK / 'glow_toroid.xml'))
        self.assertEqual(len(line.flowU), 4)
        settings = json.loads((self.site / 'webglow.json').read_text())
        catalog = self.site / settings['catalog']
        manifest = json.loads(catalog.read_text())
        files = manifest['templates']
        self.assertEqual(set(manifest['compatibility']), set(files))
        self.assertEqual(manifest['compatibility']['BioXAS_Main.xml'], 'trace')
        self.assertEqual(manifest['compatibility']['SoftiMAX_CXI.xml'], 'trace')
        self.assertEqual(manifest['compatibility']['SoftiMAX_STXM.xml'], 'paths')
        self.assertEqual(manifest['compatibility']['P02_PD.xml'], 'paths')
        for name in ('CLAESS.xml', 'FlexPES.xml'):
            self.assertEqual(manifest['compatibility'][name], 'trace')
        for name in ('BioXAS_Main_figerr.xml', 'toroid_focus.xml', 'toroid_focus_lips.xml'):
            self.assertEqual(manifest['compatibility'][name], 'trace')
        self.assertEqual(manifest['compatibility']['Balder.xml'], 'trace')
        self.assertEqual(manifest['compatibility']['4crystals.xml'], 'trace')
        self.assertEqual(manifest['compatibility']['canted_undulators.xml'], 'trace')
        self.assertIn(settings['defaultTemplate'], files)
        expected = {p.relative_to(QOOK).as_posix(): p for p in QOOK.rglob('*.xml')}
        expected['P02_PD.xml'] = QOOK.parent / '15_XRD' / 'P02_PD.xml'
        self.assertCountEqual(files, expected.keys())
        for name, source in expected.items():
            self.assertEqual((catalog.parent / name).read_bytes(), source.read_bytes())
        self.assertFalse((self.site / 'scenes.json').exists())

    def serve(self, api=True):
        server = GlowServer(self.site, 0, api=api)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        return f'http://127.0.0.1:{server.server_port}/'

    def test_local_server(self):
        url = self.serve()
        static = self.serve(False)
        for base, marker in [(url, True), (static, False)]:
            with urlopen(base, timeout=3) as response:
                self.assertEqual(b'webglow-api' in response.read(), marker)
        self.assertNotIn('webglow-api', (self.site / 'index.html').read_text())
        for base, headers, status in [
                (static, {}, 404), (url, {}, 503),
                (url, {'Origin': 'https://example.org'}, 403),
                (url, {'Host': 'example.org'}, 403),
                (url, {'Content-Type': 'text/plain'}, 415)]:
            request = Request(base+'api/commands', b'{"command":"pause"}',
                              {'Content-Type': 'application/json', **headers})
            with self.assertRaises(HTTPError) as caught:
                urlopen(request, timeout=3)
            self.assertEqual(caught.exception.code, status)
            caught.exception.close()

    def test_command_disconnect(self):
        bridge = CommandQueue()
        bridge.viewer = 'old'
        bridge.update({'viewer': 'old', 'beamline': {'scene': 'a.xml'}})
        _, queued = bridge.submit({'command': 'run_once'})
        bridge.disconnect('old')
        self.assertFalse(bridge.pending)
        self.assertEqual(bridge.result(queued['id'], 0)[1]['status'], 'error')
        bridge.viewer = 'new'
        self.assertEqual(bridge.update({'viewer': 'old'})[0], 409)
        self.assertEqual(bridge.viewer, 'new')

    @unittest.skipUnless(shutil.which('node'), 'Needs Node and Playwright')
    def test_http_commands(self):
        if subprocess.run(['node', '-e', 'require.resolve("playwright")'],
                          stderr=subprocess.DEVNULL).returncode:
            self.skipTest('Needs Playwright for Node')
        probe = Path(__file__).with_name('glow_http_probe.cjs')
        status = subprocess.check_output(['node', str(probe), self.serve()],
                                         text=True, timeout=80).strip()
        if status == 'no WebGPU':
            self.skipTest('No browser WebGPU adapter')
        self.assertEqual(status, 'ok')

    def test_synchrotron(self):
        from scipy.special import kv
        table = np.fromfile(self.site / 'bessel.bin', dtype='<f4').reshape(-1, 2)
        self.assertEqual(table.shape, (4096, 2))
        # Probe between knots, including both ends of the log grid.
        eta = np.exp2(np.linspace(-16, 6, 20001))
        grid = np.linspace(-16, 6, len(table))
        for i, order in enumerate([1./3., 2./3.]):
            interpolated = np.exp2(np.interp(np.log2(eta), grid, table[:, i]))
            np.testing.assert_allclose(interpolated, kv(order, eta), rtol=.00015)

    def check_projects(self, scenes):
        self.assertEqual(scenes['glow_toroid.xml']['mirrorY'], 6000)
        self.assertEqual(scenes['toroid_focus_lips.xml']['flip'], -1)
        self.assertEqual(scenes['glow_toroid.xml']['energies'], [9000.])
        self.assertEqual(scenes['glow_toroid.xml']['screenZ'], [-3., 3.])
        self.assertEqual(scenes['glow_toroid.xml']['aperture']['apertureBladeWidth'], 3.)
        self.assertEqual(scenes['toroid_focus.xml']['energies'], [9990., 10010.])

        bio = scenes['BioXAS_Main.xml']
        self.assertEqual(bio['magnet']['periods'], 11)
        self.assertAlmostEqual(bio['magnet']['field'], 2.49894, places=5)
        self.assertEqual(bio['energies'], [7998., 8002.])
        steps = bio['steps']
        self.assertEqual([i for i, step in enumerate(steps) if step.get('response')],
                         [2, 4, 6, 7, 9, 11, 12])
        self.assertEqual(steps[2]['thickness'], .05)
        self.assertEqual(steps[4]['optical']['coating']['element'], 'Rh')
        self.assertEqual(steps[4]['optical']['cThickness'], 30.)
        self.assertEqual(steps[6]['optical']['hkl'], [2, 2, 0])
        self.assertEqual(steps[6]['response'], steps[7]['response'])
        self.assertEqual([s['name'] for s in steps[6:]], [
            'DCM 1', 'DCM 2', 'M2 Paddle', 'M2', 'PS1', 'DBHR1', 'DBHR2', 'JJ slits', 'Sample'])
        self.assertAlmostEqual(steps[6]['bragg'], .41544722, places=7)
        self.assertEqual(steps[7]['bounds'], [-20, 20, -1.1951, 94.0549])
        self.assertEqual(steps[9]['bounds'], [-12, 12, -550, 550])
        self.assertAlmostEqual(steps[9]['positionRoll']+steps[9]['roll'], np.pi, places=6)
        self.assertAlmostEqual(scenes['toroid_focus.xml']['magnet']['radius'], 10006.923, places=3)

    def test_kinematic_templates(self):
        data = json.loads((self.site / 'assemblies.json').read_text())
        blue = data['materials']['Aluminum (blue anodized)']
        red = data['materials']['Aluminum (red anodized)']
        self.assertEqual(blue[:2], [c[::-1] for c in red[:2]])
        self.assertEqual(blue[2:], red[2:])
        models = {s['name']: s for s in data['models']}
        self.assertEqual({name: model['stages'] for name, model in models.items()},
                         {'06_kb_platform.xml': 7, '07_round_tripod.xml': 5,
                          'dcm_stages.xml': 5, 'tripod_mirror.xml': 8,
                          'bioxas-main-kinematics.xml': 57})
        self.assertEqual(models['tripod_mirror.xml']['steps'][-1]['inputs'], [6, 4])
        self.assertEqual(models['dcm_stages.xml']['steps'][2]['inputs'], [1])
        for model in models.values():
            self.assertEqual(len(model['kinematics']), model['stages'])
            parents = set()
            for stage in model['kinematics']:
                self.assertTrue(set(stage['mounts']) <= parents)
                if len(stage['mounts']) > 1:
                    self.assertIn(stage['reference'], stage['mounts'])
                parents.add(stage['name'])
                self.assertEqual(len(stage['pose']), 12)
                if 'axis' in stage:
                    self.assertLessEqual(stage['min'], stage['position'])
                    self.assertLessEqual(stage['position'], stage['max'])
            self.assertEqual(len(parents), model['stages'])
            steps = model['steps']
            self.assertEqual(steps[0]['kind'], 'source')
            self.assertEqual(steps[-1]['kind'], 'screen')
            self.assertEqual(len(model['widths']), 4)
            for i, step in enumerate(steps[1:], 1):
                self.assertTrue(step['inputs'])
                self.assertTrue(all(0 <= parent < i for parent in step['inputs']))
                if step['name'] in model['targets']:
                    self.assertIn(model['targets'][step['name']]['mount'], parents)
                else:
                    self.assertTrue(np.isfinite(step['center']).all())
            # A framed plate has static rim meshes as well as its live optical face.
            dynamic = {s['name'] for s in steps if s['kind'] == 'screen' or
                       (s.get('finish') and not s.get('outer'))}
            self.assertEqual({p['name'] for p in model['parts']}, set(model['targets']) - dynamic)
            for item in model['targets'].values():
                self.assertTrue(np.isfinite(item['center']).all())
                if 'axes' in item:
                    axes = np.asarray(item['axes'])
                    np.testing.assert_allclose(axes @ axes.T, np.eye(3), atol=1e-6)
                    if item['beam'] is not None:
                        self.assertAlmostEqual(np.linalg.norm(item['beam']), 1)
            for part in model['parts']:
                self.assertIn(part['material'], data['materials'])
                transform = np.reshape(part['model'], (3, 4))
                self.assertTrue(np.isfinite(transform).all())
                self.assertGreater(abs(np.linalg.det(transform[:, :3])), 1e-9)
        bio = models['bioxas-main-kinematics.xml']
        self.assertEqual(len(bio['steps']), 29)
        self.assertEqual(bio['steps'][bio['jjIndex']]['name'], 'JJslits')
        filters = [(i, s) for i, s in enumerate(bio['steps']) if s.get('overEdge') == 'all']
        self.assertEqual([i for i, _ in filters], [2, 3, 21, 22, 23, 24])
        self.assertEqual([s['thickness'] for _, s in filters], [.7, .05, .25, .5, 1, 10])
        stages = {s['name']: s for s in bio['kinematics']}
        indices = {s['name']: i for i, s in enumerate(bio['steps'])}
        for name in ('PreDBHRScreen', 'EndstationExitScreen'):
            drive = stages[name + '_X']
            self.assertEqual((drive['axis'], drive['position'], drive['min'],
                              drive['max'], drive['direction']), ('x', 0, 0, 50, 1))
            frame = name + 'Frame'
            mask = bio['steps'][indices[frame]]
            sensor = bio['steps'][indices[name]]
            self.assertEqual(sensor['inputs'], [indices[frame]])
            self.assertEqual(sensor['bounds'], [-7.5, 7.5, -5, 5])
            self.assertEqual((sensor['width'], sensor['height']), (15, 10))
            self.assertEqual(mask['bounds'], sensor['bounds'])
            self.assertEqual(mask['outer'], [-10.5, 10.5, -8, 8])
            rim = [p for p in bio['parts'] if p['name'] == frame]
            self.assertEqual(len(rim), 4)
            self.assertEqual({p['material'] for p in rim}, {'Aluminum (machined)'})
            for target in (name, frame):
                self.assertEqual(bio['targets'][target]['mount'], drive['name'])
            for key in ('center', 'axes'):
                np.testing.assert_allclose(bio['targets'][name][key],
                                           bio['targets'][frame][key], atol=1e-7)
        self.assertEqual(bio['steps'][indices['DBHR1']]['inputs'],
                         [indices['PreDBHRScreenFrame']])
        for i, s in filters:
            self.assertEqual(s['inputs'], [i-1])
            stage = stages[bio['targets'][s['name']]['mount']]
            self.assertEqual((stage['min'], stage['max']), (0, 12 if i < 4 else 20))
            self.assertEqual(s['bounds'], [-5, 5, -5, 5])
            self.assertEqual(s['outer'], [-17, 17, -9, 9])
            # Check the exported blades against the actual clear opening
            # and outside edges, including the default stage position.
            center = bio['targets'][s['name']]['center']
            blades = [np.reshape(p['model'], (3, 4)) for p in bio['parts']
                      if p['name'] == s['name']]
            self.assertEqual(len(blades), 4)
            edges = []
            for blade in blades:
                half = np.abs(blade[:, :3]).sum(axis=1) / 2
                mid = blade[:, 3] - center
                edges.append([*(mid-half)[::2], *(mid+half)[::2]])
            np.testing.assert_allclose(edges, [
                [-17, -5, -5, 5], [5, -5, 17, 5],
                [-17, -9, 17, -5], [-17, 5, 17, 9]], atol=1e-5)
            if i >= 21:
                self.assertEqual(s['optical']['element'], 'Al')
                y = bio['targets'][s['name']]['center'][1] + s['thickness']/2
                self.assertAlmostEqual(y, 30240 + 20*(i-21))
        # The first DCM crystal pivots on the optical reference, not its backing.
        x1 = models['dcm_stages.xml']['targets']['X1']
        np.testing.assert_allclose(x1['center'], [0, 10000, 0], atol=1e-6)
        self.assertGreater(x1['beam'][2], 0)
        # The two mirrors share a pitched platform and 60 mm separation.
        mirrors = [p for p in models['tripod_mirror.xml']['parts'] if p['shape'] == 'toroid']
        a, b = [np.reshape(p['model'], (3, 4)) for p in mirrors]
        np.testing.assert_allclose(a[:, :3], b[:, :3], atol=1e-7)
        np.testing.assert_allclose(b[:, 3]-a[:, 3], [60, 0, 0], atol=1e-5)
        self.assertAlmostEqual(a[2, 1]/a[1, 1], 6/1200, places=6)

    def test_optical_tables(self):
        data = json.loads((self.site / 'optics.json').read_text())
        rows = np.fromfile(self.site / 'optics.bin', '<f4').reshape(-1, 4)
        self.assertTrue(np.isfinite(rows).all())
        self.assertTrue(data['materials'])
        for item in data['materials']:
            self.assertEqual(rows[item['response'], 0], 4 if 'hkl' in item else 1)

    @unittest.skipUnless(shutil.which('node'), 'Needs Node and Playwright')
    def test_kirchhoff_preview(self):
        if subprocess.run(['node', '-e', 'require.resolve("playwright")'],
                          stderr=subprocess.DEVNULL).returncode:
            self.skipTest('Needs Playwright for Node')
        probe = Path(__file__).with_name('glow_wave_probe.cjs')
        result = subprocess.check_output(['node', str(probe), str(self.site)],
                                         text=True, timeout=420)
        data = json.loads(result)
        if data == 'no WebGPU':
            self.skipTest('No browser WebGPU adapter')
        self.assertEqual(set(data['widths']), {'1', '2', '5'})

    @unittest.skipUnless(shutil.which('node'), 'Needs Node and Playwright')
    def test_webgpu(self):
        if subprocess.run(['node', '-e', 'require.resolve("playwright")'],
                          stderr=subprocess.DEVNULL).returncode:
            self.skipTest('Needs Playwright for Node')
        from xrt.backends.raycing.oes import ToroidMirror
        probe = Path(__file__).with_name('glow_web_probe.cjs')
        result = subprocess.check_output(['node', str(probe), str(self.site)],
                                         text=True, timeout=100)
        data = json.loads(result)
        if data == 'no WebGPU':
            self.skipTest('No browser WebGPU adapter')
        self.scenes = {s['name']: s for s in data['scenes']}
        self.check_projects(self.scenes)
        self.check_undulators(data['undulators'])
        self.check_materials(data['coefficients'])
        self.check_germanium(data['ge'])
        self.check_lenses(data['lensRays'])
        self.check_grids(data['gridRays'])
        self.check_balder(data['balderRays'], data['balderCoefficients'])
        self.check_alignment(data['poses'], data['launches'])
        self.check_gratings(data['gratings'])
        self.check_softimax(data['softiRays'])
        for name, maps, stride, values in data['rows']:
            with self.subTest(name=name):
                p = self.scenes[name]
                for _, _, nx, ny in np.reshape(maps, (-1, 4)):
                    self.assertEqual(nx * ny, 65536)
                rays = np.reshape(values, (-1, stride))
                self.assertTrue(np.isfinite(rays).all())
                good = rays[:, 19] > 0
                self.assertGreater(good.sum(), 60)
                x, y, z = rays[good, 12:15].T
                mirror = ToroidMirror(r=p['sagittal'], R=p['meridional']*1000)
                surface = self.toroid_surface(p) if p.get('figures') else None
                height = mirror.local_z(x, y)
                if surface:
                    height += surface.local_z_distorted(x, y)
                np.testing.assert_allclose(z, height, atol=2e-6)
                a = p['pitch'] / 1000
                s, c, f = np.sin(a), np.cos(a), p['flip']
                pos = np.array([x*f, p['mirrorY']+y*c-z*s, (y*s+z*c)*f])
                incoming = pos.copy()
                incoming -= rays[good, 4:7].T
                if p.get('magnet'):
                    np.testing.assert_allclose(incoming[[0, 2]]/incoming[1],
                                               rays[good, :2].T, atol=5e-10)
                if p['slitY']:
                    slopes = (rays[good][:, [8, 10]]-rays[good][:, [4, 6]]).T / p['slitY']
                    np.testing.assert_allclose(incoming[[0, 2]]/incoming[1], slopes, atol=4e-10)
                nx, ny, nz = mirror.local_n(x, y)
                if surface:
                    from xrt.backends import raycing
                    pitch, roll = surface.local_n_distorted(x, y)
                    ny, nz = raycing.rotate_x(ny, nz, np.cos(pitch), np.sin(pitch))
                    nx, nz = raycing.rotate_y(nx, nz, np.cos(roll), np.sin(roll))
                normal = np.array([nx*f, ny*c-nz*s, (ny*s+nz*c)*f])
                reflected = incoming-2.*(incoming*normal).sum(axis=0)*normal
                distance = p['distance']*1000
                screen = pos + reflected*((distance+p['mirrorY']-pos[1])/reflected[1])
                screen[2] -= distance*np.tan(2*a)*f
                np.testing.assert_allclose(screen[[0, 2]].T, rays[good][:, [16, 18]],
                                           atol=0.001 if f < 0 or not p['slitY'] else 2e-5)

    def js_roughness(self, spec):
        """Recover the JS noise grid. Desktop uses a different normal stream."""
        script = """
import {profile} from './figures.js';
const {data}=profile(JSON.parse(process.argv[1]));
process.stdout.write(Buffer.from(data.buffer));
"""
        raw = subprocess.check_output(['node', '--input-type=module', '-e', script, json.dumps(spec)],
                                      cwd=self.site)
        c = np.frombuffer(raw, '<f8').reshape(spec['ny']+2, spec['nx']+4)[:, :-2]
        x = (c[:, :-2]+4*c[:, 1:-1]+c[:, 2:])/6
        return (x[:-2]+4*x[1:-1]+x[2:])/6

    @unittest.skipUnless(shutil.which('node'), 'Needs Node')
    def test_roughness(self):
        spec = dict(kind='RandomRoughness', nx=512, ny=512, x=[-100, 100], y=[-100, 100],
                    rmsKind='height', rms=1, corrLength=5,
                    seed='309050513322318869414767123371457748157')
        heights = self.js_roughness(spec)
        # Pin the BioXAS realization across releases, allowing for libm rounding.
        np.testing.assert_allclose(heights[[0, 139, 511], [0, 347, 511]],
                                   [.290771020373, -1.223113947530, .290569018235],
                                   rtol=0, atol=1e-10)
        self.assertAlmostEqual(heights.mean(), 0, places=12)
        self.assertAlmostEqual(heights.std(), 1, places=12)
        # Gaussian filtering gives correlation exp(-r² / (4 L²)).
        for axis in (0, 1):
            corr = (heights*np.roll(heights, 26, axis=axis)).mean()
            self.assertAlmostEqual(corr, np.exp(-(26*200/512)**2/100), delta=.12)
        np.testing.assert_array_equal(heights, self.js_roughness(spec))
        for bit in (0, 127):
            different = self.js_roughness(dict(spec, seed=str(int(spec['seed']) ^ (1 << bit))))
            self.assertLess(abs((heights*different).mean()), .25)
        slope = self.js_roughness(dict(spec, rmsKind='slope', rms=2))
        dy, dx = np.gradient(slope, 200/511)
        self.assertAlmostEqual(np.sqrt(np.mean((dx**2+dy**2)/2)), 2, places=8)
        long_corr = self.js_roughness(dict(spec, nx=128, ny=128, corrLength=10000, seed='0'))
        self.assertAlmostEqual(long_corr.std(), 1, places=12)

    def toroid_surface(self, config):
        from scipy.interpolate import RectBivariateSpline
        from xrt.backends.raycing import figure_error as fe
        spec = config['figures'][0]
        self.assertEqual([layer['kind'] for layer in config['figures']],
                         ['RandomRoughness', 'GaussianBump', 'Waviness'])
        grid = dict(limPhysX=[-20, 20], limPhysY=[-100, 100], gridStep=.5)
        base = fe.FigureErrorBase(skip_build_spline=True, **grid)
        base.get_grids()
        base.local_z_spline = RectBivariateSpline(base.y1d, base.x1d, self.js_roughness(spec))
        gaussian = fe.GaussianBump(baseFE=base, bumpHeight=100, sigmaX=10, sigmaY=20, **grid)
        return fe.Waviness(baseFE=gaussian, amplitude=10, xWaveLength=80, yWaveLength=50, **grid)

    def check_undulators(self, cases):
        """Recover individual cell masses and coherency from WebGlow's GPU table."""
        from xrt.backends.raycing.sources import Undulator
        self.assertEqual(len(cases), 2)
        for samples, (kx, phase) in zip(cases, [(1, 45), (0, 0)]):
            source = Undulator(eE=6., eI=.1, eEspread=0, period=50, n=5, Kx=kx, Ky=1,
                               phaseDeg=phase, distE='eV', eMin=9000, eMax=9100,
                               xPrimeMax=.01, zPrimeMax=.01, targetOpenCL=None,
                               gNodes=128, gIntervals=4)
            source.needConvergence = False
            energy, theta, psi, mass, ss, re, im = np.asarray(samples).T
            intensity, es, ep = source.build_I_map(energy, theta, psi)
            # Subtracting adjacent FP32 cumulative probabilities costs digits.
            np.testing.assert_allclose(mass/mass.max(), intensity/intensity.max(), atol=4e-4)
            np.testing.assert_allclose(ss, abs(es)**2/intensity, atol=3e-6)
            np.testing.assert_allclose(re+1j*im, es*np.conj(ep)/intensity, atol=3e-6)

    def check_softimax(self, data):
        """Replay the browser's launch coordinates and global slopes in raycing."""
        from xrt.backends import raycing
        line = raycing.BeamLine()
        line.load_from_xml(str(QOOK / 'SoftiMAX_CXI.xml'))
        xp, zp, x, z, state, sx, sz, power = np.asarray(data).T
        beam = raycing.sources.Beam(nrays=len(x))
        beam.state[:], beam.E[:] = 1, 280.
        beam.x[:], beam.z[:] = x, z
        raycing.virgin_local_to_global(line, beam, line.sources[0].center)
        beam.b[:] = 1 / np.sqrt(1 + xp**2 + zp**2)
        beam.a[:], beam.c[:] = xp * beam.b, zp * beam.b
        source, fe, m1, m2, pg, m3, slit, m4, m5, sample = [
            entry[0] for entry in line.oesDict.values()]
        fe.propagate(beam)
        for mirror in [m1, m2, pg, m3, m4, m5]:
            beam, _ = mirror.reflect(beam)
            if mirror is m3:
                slit.propagate(beam)
        screen = sample.expose(beam)
        # M5 bypasses arrive about 62 mm below the focus. Check the two
        # populations independently, allowing occasional fp32 edge crossings.
        for kind in (1, 3):
            expected, observed = screen.state == kind, state == kind
            common = expected & observed
            self.assertGreater(common.sum(), .70 * len(x) if kind == 1 else 0)
            self.assertLessEqual(np.count_nonzero(expected != observed), 4)
            for gpu, cpu in [(sx, screen.x), (sz, screen.z)]:
                rms = np.sqrt(np.mean((gpu[common] - cpu[common])**2))
                self.assertLess(rms, .0003)  # 0.3 µm
        self.assertAlmostEqual(power[state == 1].sum() / len(x), .071, delta=.004)
        self.assertGreater(power[state == 3].sum(), 0)

    def check_gratings(self, data):
        """Match each independent arm against all five desktop orders."""
        from xrt.backends import raycing
        line = raycing.BeamLine()
        line.load_from_xml(str(QOOK / 'testGrating.xml'))
        optics = [entry[0] for entry in line.oesDict.values()]
        xp, zp, energy, x, z, *samples = np.asarray(data['rays']).T
        beam = raycing.sources.Beam(nrays=len(x))
        beam.x[:], beam.z[:] = x, z
        beam.state[:], beam.E[:] = 1, energy
        beam.b[:] = 1 / np.sqrt(1 + xp**2 + zp**2)
        beam.a[:], beam.c[:] = xp * beam.b, zp * beam.b
        beam.Jss[:], beam.Jpp[:] = 1, 0
        draws = []
        for k in (1, 3):
            grating, screen = optics[k:k+2]
            parent, sx, sz, power = samples[2*k-2:2*k+2]
            center = data['z'] if k == 1 else 0
            candidates, errors = [], []
            for order in grating.order:
                grating.order = int(order)
                g, _ = grating.reflect(beam)
                candidates.append(g)
                t = (screen.center[1]-g.y) / g.b
                errors.append(np.hypot(g.x+t*g.a-sx, g.z+t*g.c-center-sz))
            # Infer the selected order without replicating the shader RNG.
            chosen = np.argmin(errors, axis=0)
            draws.append(chosen)
            out = candidates[0]
            for i, candidate in enumerate(candidates[1:], 1):
                out.replace_by_index(chosen == i, candidate)
            good = out.state == 1
            np.testing.assert_array_equal(parent > 0, good)
            local = screen.expose(out)
            self.assertAlmostEqual(screen.center[2], center, delta=.001)
            np.testing.assert_allclose([sx[good], sz[good]], [local.x[good], local.z[good]],
                                       atol=.001, rtol=0)
            intensity = out.Jss[good] + out.Jpp[good]
            self.assertLess(np.abs(power[good]-intensity).sum(), .001*intensity.sum())
        # Both arms see the same launches but must make independent draws.
        joint = np.bincount((5*draws[0]+draws[1])[good], minlength=25)
        np.testing.assert_allclose(joint, good.sum()/25, rtol=.2)

    def check_germanium(self, samples):
        """Exercise the calculator's finite-slab Bragg interval off axis."""
        from xrt.backends.raycing.materials import crystals
        ge = crystals.Ge(hkl=(1, 1, 1), t=.002, table='Chantler')
        energy, power = np.asarray(samples).T
        cut = .09
        theta = ge.get_Bragg_angle(10000.) - ge.get_dtheta(10000., cut)
        tangent = np.cos(theta+cut) + 2*np.sin(cut)*ge.get_sin_Bragg_angle(energy)
        incoming = np.full_like(energy, -np.sin(theta+cut))
        outgoing = np.sqrt(1-tangent**2)
        sigma, _ = ge.get_amplitude(energy, incoming, outgoing, np.full_like(energy, -np.sin(theta)))
        expected = abs(sigma)**2
        self.assertGreater(expected.max(), .1)
        self.assertLess(abs(power-expected).sum(), .005*expected.sum())

    def check_alignment(self, poses, samples):
        """Let desktop xrt solve all centers and pitches from the same BM beam."""
        from xrt.backends import raycing
        line = raycing.BeamLine()
        line.load_from_xml(str(QOOK / 'testAlignment.xml'))
        optics = [entry[0] for entry in line.oesDict.values()]
        xp, zp, energy, x, y, z, jss, jsp, sx, sz, *powers = np.asarray(samples).T
        beam = raycing.sources.Beam(nrays=len(x))
        beam.x[:], beam.y[:], beam.z[:] = x, y, z
        beam.state[:], beam.E[:] = 1, energy
        beam.b[:] = 1 / np.sqrt(1 + xp**2 + zp**2)
        beam.a[:], beam.c[:] = xp * beam.b, zp * beam.b
        beam.Jss[:], beam.Jpp[:], beam.Jsp[:] = jss, 1-jss, 1j*jsp
        for k, oe in enumerate(optics[1:], 1):
            center, pitch, axes = poses[k]
            if k == len(optics)-1:
                local = oe.expose(beam)
                np.testing.assert_allclose([sx, sz], [local.x, local.z], rtol=0, atol=.001)
            else:
                beam, local = oe.reflect(beam)
                self.assertAlmostEqual(pitch, oe.pitch, delta=1e-6)
                frame = [raycing.rotate_point(axis, rotationSequence='-RzRyRx',
                         pitch=oe.pitch, roll=oe.roll+oe.positionRoll, yaw=oe.yaw)
                         for axis in np.eye(3)]
                np.testing.assert_allclose(axes, frame, rtol=0, atol=1e-6)
            np.testing.assert_allclose(center, oe.center, rtol=0, atol=.001)
            intensity = local.Jss + local.Jpp
            self.assertLess(np.sum(abs(intensity-powers[k-1])), .02*intensity.sum())

    def check_balder(self, samples, coefficients):
        """Replay accepted wiggler rays and compare the four powered faces."""
        from xrt.backends import raycing
        line = raycing.BeamLine()
        line.load_from_xml(str(QOOK / 'Balder.xml'))
        optics = [entry[0] for entry in line.oesDict.values()]
        vcm, dcm, vfm = optics[5], optics[7], optics[11]
        self.assertEqual(len(samples), 512)
        xp, zp, energy, x, y, z, *hits = np.asarray(samples).T
        beam = raycing.sources.Beam(nrays=len(x))
        beam.x[:], beam.y[:], beam.z[:] = x, y, z
        beam.state[:], beam.E[:] = 1, energy
        beam.b[:] = 1 / np.sqrt(1 + xp**2 + zp**2)
        beam.a[:], beam.c[:] = xp * beam.b, zp * beam.b
        # Start at the VCM. The upstream filter is a thin absorber in WebGlow.
        beam, m1 = vcm.reflect(beam)
        beam, c1, c2 = dcm.double_reflect(beam)
        beam, m2 = vfm.reflect(beam)
        sample = optics[16].expose(beam)
        for i, (face, tol) in enumerate(zip((m1, c1, c2, m2, sample),
                                            (.001, .0002, .0002, .01, .0001))):
            np.testing.assert_allclose(hits[i*3:i*3+3], [face.x, face.y, face.z],
                                       rtol=0, atol=tol)
        surfaces = (vcm.material, dcm.material, dcm.material2, vfm.material)
        for material, scan in zip(surfaces, np.reshape(coefficients, (4, 128, 4))):
            energy, sine, sigma, pi = scan.T
            expected = abs(np.array(material.get_amplitude(energy, -sine)[:2]))**2
            np.testing.assert_allclose([sigma, pi], expected, rtol=0, atol=2e-5)

    def check_grids(self, samples):
        """Compare both mask_tests decisions for the same launch rays."""
        from xrt.backends.raycing import BeamLine, apertures, sources
        line = BeamLine()
        x, z, xp, zp, opening, stop, screen = np.asarray(samples).T
        beam = sources.Beam(nrays=len(x))
        beam.x[:], beam.z[:] = x, z
        beam.state[:] = 1
        beam.b[:] = 1 / np.sqrt(1 + xp**2 + zp**2)
        beam.a[:], beam.c[:] = xp * beam.b, zp * beam.b
        for cls, y, links in ((apertures.GridAperture, 5000, opening),
                              (apertures.GridBeamStop, 5500, stop)):
            np.testing.assert_array_equal(links != 0, beam.state > 0)
            mask = cls(bl=line, center=[0, y, 0], dx=.5, dz=.5,
                       px=1, pz=1, nx=1, nz=1)
            mask.propagate(beam=beam)
            np.testing.assert_array_equal(links > 0, beam.state > 0)
        np.testing.assert_array_equal(screen > 0, beam.state > 0)
        self.assertGreater((opening > 0).sum(), (screen > 0).sum())
        self.assertGreater((screen > 0).sum(), 0)

    def check_lenses(self, cases):
        """Send the GPU's actual launch points through desktop multiple_refract."""
        from xrt.backends.raycing import BeamLine, get_xzprime, materials, oes, sources
        be = materials.Material('Be', kind='lens', rho=1.85, table='Chantler total')
        for name, samples in cases:
            with self.subTest(lens=name):
                line = BeamLine()
                sequence = name == 'lens3.xml'
                cls = oes.DoubleParaboloidLens if name.endswith('.xml') else getattr(oes, name)
                x, z, sx, sz, power, *divergence = np.asarray(samples).T
                beam = sources.Beam(nrays=len(x))
                beam.x[:], beam.z[:] = x, z
                beam.state[:], beam.E[:] = 1, 9000
                expected = [get_xzprime(beam)]
                for y in ([10000, 10003, 10006] if sequence else [25000]):
                    lens = cls(bl=line, center=[0, y, 0], t=.1, focus=.1,
                               nCRL=1 if sequence else (2000, 9000), zmax=.5,
                               material=be, limPhysX=[-.65, .65], limPhysY=[-.65, .65])
                    beam, front, _ = lens.multiple_refract(beam)
                    lens.local_to_global(front, is2ndXtal=False)
                    expected.extend([get_xzprime(front), get_xzprime(beam)])
                expected.append(get_xzprime(beam))  # detector
                np.testing.assert_allclose(divergence, 1000*np.asarray(expected), atol=1e-6, rtol=1e-5)
                distance = ((20000 if sequence else 27000) - beam.y) / beam.b
                np.testing.assert_allclose(sx, beam.x + distance * beam.a, atol=2e-6)
                np.testing.assert_allclose(sz, beam.z + distance * beam.c, atol=2e-6)
                np.testing.assert_allclose(power, beam.Jss + beam.Jpp, atol=1e-5)

    def check_materials(self, coefficients):
        from xrt.backends import raycing
        line = raycing.BeamLine()
        line.load_from_xml(str(QOOK / 'BioXAS_Main.xml'))
        optics = [entry[0] for entry in line.oesDict.values()]
        for index, scan in zip([2, 4, 6, 10], np.reshape(coefficients, (4, 128, 4))):
            oe = optics[index]
            with self.subTest(optic=oe.name):
                energy, sine, sigma, pi = scan.T
                material = oe.material
                if index == 2:
                    front = material.get_amplitude(energy, sine)
                    back = material.get_amplitude(energy, sine, fromVacuum=False)
                    reference = abs(np.array(front[:2])*back[:2])**2 * np.exp(-front[2]*oe.t/10.)
                else:
                    reference = abs(np.array(material.get_amplitude(energy, -sine)[:2]))**2
                np.testing.assert_allclose([sigma, pi], reference, rtol=0, atol=2e-5)
