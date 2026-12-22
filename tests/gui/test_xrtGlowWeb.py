"""Static Qook export and optional browser GPU checks against xrt's toroid."""
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

import numpy as np

from xrt.gui.xrtGlowWeb.__main__ import build, QOOK, spectrum


class TestGlowWeb(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(folder.cleanup)
        cls.site = Path(folder.name)
        build(cls.site)
        scenes = json.loads((cls.site / 'scenes.json').read_text())
        cls.scenes = {s['name']: s for s in scenes}

    def test_export(self):
        for name in ('index.html', 'app.js', 'scene.js', 'renderer.js', 'simulation.js',
                     'propagation.js', 'convergence.js', 'radiation.wgsl', 'bessel.bin',
                     'color.js', 'colorControls.js', 'optics.js', 'navigation.js', 'assemblies.json',
                     'optics.bin', 'interfaces.wgsl', 'response.wgsl',
                     'trace.wgsl', 'filter.wgsl', 'view.wgsl', 'style.css'):
            self.assertTrue((self.site / name).is_file())
        from xrt.backends import raycing
        line = raycing.BeamLine()
        line.load_from_xml(str(QOOK / 'glow_toroid.xml'))
        self.assertEqual(len(line.flowU), 4)
        self.assertEqual(self.scenes['glow_toroid.xml']['mirrorY'], 6000)
        self.assertEqual(self.scenes['toroid_focus_lips.xml']['flip'], -1)
        self.assertEqual(self.scenes['glow_toroid.xml']['energies'], [9000.])
        self.assertEqual(self.scenes['glow_toroid.xml']['screenZ'], [-3., 3.])
        self.assertEqual(self.scenes['glow_toroid.xml']['aperture']['apertureBladeWidth'], 3.)
        self.assertEqual(self.scenes['toroid_focus.xml']['energies'], [9990., 10010.])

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
        bio = self.scenes['BioXAS_Main.xml']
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
        self.assertEqual(steps[9]['flip'], -1)
        self.assertAlmostEqual(self.scenes['toroid_focus.xml']['magnet']['radius'], 10006.923, places=3)

    def test_kinematic_templates(self):
        data = json.loads((self.site / 'assemblies.json').read_text())
        blue = data['materials']['Aluminum (blue anodized)']
        red = data['materials']['Aluminum (red anodized)']
        self.assertEqual(blue[:2], [c[::-1] for c in red[:2]])
        self.assertEqual(blue[2:], red[2:])
        models = {s['name']: s for s in data['models']}
        self.assertEqual({name: model['stages'] for name, model in models.items()},
                         {'06_kb_platform.xml': 7, '07_round_tripod.xml': 5,
                          'dcm_stages.xml': 5, 'tripod_mirror.xml': 8})
        self.assertEqual(models['tripod_mirror.xml']['steps'][-1]['inputs'], [6, 4])
        self.assertEqual(models['dcm_stages.xml']['steps'][2]['inputs'], [1])
        for model in models.values():
            steps = model['steps']
            self.assertEqual(steps[0]['kind'], 'source')
            self.assertEqual(steps[-1]['kind'], 'screen')
            self.assertEqual(len(model['widths']), 4)
            for i, step in enumerate(steps[1:], 1):
                self.assertTrue(step['inputs'])
                self.assertTrue(all(0 <= parent < i for parent in step['inputs']))
                if step['kind'] != 'screen':
                    self.assertIn(step['name'], model['targets'])
            self.assertEqual({p['name'] for p in model['parts']}, set(model['targets']))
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

    def test_spectrum(self):
        lines = spectrum(dict(distE='lines', energies='(8000, 8500)',
                              energyWeights='[0.25, 0.75]'))
        self.assertEqual(lines['energyWeights'], [.25, .75])
        self.assertEqual(lines['energies'], [8000., 8500.])
        for dist in ('normal', 'flat'):
            source = spectrum(dict(distE=dist, energies='(8100, 10)'))
            self.assertEqual(source['distE'], dist)
            self.assertEqual(source['energies'], [8100., 10.])
        self.assertEqual(spectrum(dict(distE='None'))['energies'], [9000.])
        with self.assertRaises(ValueError):
            spectrum(dict(distE='unknown'))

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
        self.check_materials(data['coefficients'])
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
                np.testing.assert_allclose(z, mirror.local_z(x, y), atol=2e-6)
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
                normal = np.array([nx*f, ny*c-nz*s, (ny*s+nz*c)*f])
                reflected = incoming-2.*(incoming*normal).sum(axis=0)*normal
                distance = p['distance']*1000
                screen = pos + reflected*((distance+p['mirrorY']-pos[1])/reflected[1])
                screen[2] -= distance*np.tan(2*a)*f
                np.testing.assert_allclose(screen[[0, 2]].T, rays[good][:, [16, 18]],
                                           atol=0.001 if f < 0 or not p['slitY'] else 2e-5)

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
