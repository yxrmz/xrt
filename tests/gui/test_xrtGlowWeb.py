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
                     'color.js', 'colorControls.js', 'optics.js', 'navigation.js', 'assemblies.json',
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

    def test_static_assemblies(self):
        data = json.loads((self.site / 'assemblies.json').read_text())
        models = {s['name']: s for s in data['models']}
        self.assertEqual({name: model['stages'] for name, model in models.items()},
                         {'06_kb_platform.xml': 7, '07_round_tripod.xml': 5,
                          'dcm_stages.xml': 5, 'tripod_mirror.xml': 8})
        for model in models.values():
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
        if json.loads(result) == 'no WebGPU':
            self.skipTest('No browser WebGPU adapter')
        for name, maps, values in json.loads(result):
            with self.subTest(name=name):
                p = self.scenes[name]
                for _, _, nx, ny in np.reshape(maps, (-1, 4)):
                    self.assertEqual(nx * ny, 65536)
                rays = np.reshape(values, (-1, 12))
                self.assertTrue(np.isfinite(rays).all())
                good = rays[:, 7] == 2
                self.assertGreater(good.sum(), 60)
                x, y, z = rays[good, 4:7].T
                mirror = ToroidMirror(r=p['sagittal'], R=p['meridional']*1000)
                np.testing.assert_allclose(z, mirror.local_z(x, y), atol=2e-6)
                a = p['pitch'] / 1000
                s, c, f = np.sin(a), np.cos(a), p['flip']
                pos = np.array([x*f, p['mirrorY']+y*c-z*s, (y*s+z*c)*f])
                incoming = pos.copy()
                incoming[[0, 2]] -= rays[good, :2].T
                if p['slitY']:
                    slopes = (rays[good, 2:4]-rays[good, :2]).T / p['slitY']
                    np.testing.assert_allclose(incoming[[0, 2]]/incoming[1], slopes, atol=4e-10)
                nx, ny, nz = mirror.local_n(x, y)
                normal = np.array([nx*f, ny*c-nz*s, (ny*s+nz*c)*f])
                reflected = incoming-2.*(incoming*normal).sum(axis=0)*normal
                distance = p['distance']*1000
                screen = pos + reflected*((distance+p['mirrorY']-pos[1])/reflected[1])
                screen[2] -= distance*np.tan(2*a)*f
                np.testing.assert_allclose(screen[[0, 2]].T, rays[good, 8:10],
                                           atol=0.001 if f < 0 or not p['slitY'] else 2e-5)
