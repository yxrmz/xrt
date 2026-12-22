"""Static export and optional Chrome/WebGPU vs NumPy field checks."""
import json
from dataclasses import replace
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

import numpy as np

from xrt.gui.xrtCrystalWeb.__main__ import build
from xrt.gui.commons.crystalscan import parse_hkl
from xrt.backends.raycing.materials import crystals


def local_slab(cfg):
    from xrt.backends.raycing.materials import pytte_fourier as tt

    t, energy = cfg['thickness'], cfg['energy']
    geom = 'Laue reflected' if cfg['laue'] else 'Bragg reflected'
    crystal = getattr(crystals, cfg['crystal'])(
        hkl=tuple(cfg['indices']), geom=geom, t=t/1000, table='Chantler total')
    theta = crystal.get_Bragg_angle(energy) + cfg['rock']*1e-6
    phi = np.radians(cfg['alpha'] + (90 if cfg['laue'] else 0))
    along = -1 if cfg['laue'] else 1
    u = along*cfg['entry']*cfg['km']*1e-6
    v = -along*cfg['entryX']*cfg['ks']*1e-6
    h = np.array([np.sin(phi)-u*np.cos(phi), -v*np.cos(phi), np.cos(phi)+u*np.sin(phi)])
    k = np.array([np.cos(theta+phi), 0., -np.sin(theta+phi)])
    local = np.arcsin(-k.dot(h)/np.linalg.norm(h))
    return tt.prepare(crystal, energy, local,
                      alpha=np.radians(cfg['alpha']), rotation=np.radians(cfg['rotation']),
                      rm=1000/cfg['km'] if cfg['km'] else None,
                      rs=1000/cfg['ks'] if cfg['ks'] else None)


def reference(cfg, model):
    from xrt.backends.raycing.materials import pytte_fourier as tt

    slab = local_slab(cfg)
    t, sigma = cfg['thickness'], cfg['sigma']
    # Shear x by the mean Laue velocity, transforming the Hessian as well
    # as the two transport velocities. This preserves the projected gradient.
    w = (slab.v0+slab.vh)/2 if cfg['laue'] else 0.
    slab = replace(slab, v0=slab.v0-w, vh=slab.vh-w, xz=slab.xz+w*slab.xx,
                   zz=slab.zz+2*w*slab.xz+w*w*slab.xx)
    x = model['center'] + np.arange(-1024, 1024)*model['dx']
    if sigma:
        beam = np.exp(-.25*(x/sigma)**2)
    else:
        # Shift the integration variable to the centre of the sampled band.
        mid = 0 if not slab.laue and model['undersampled'] else slab.gradient*t/2
        q0 = (mid-slab.d0.real)/(slab.vh-slab.v0)
        slab = replace(slab, d0=slab.d0+(slab.vh-slab.v0)*q0, g0=slab.g0-slab.v0*q0)
        # Same finite-bandwidth impulse as the shader. Account for the
        # fractional sampling origin and the entrance phase transformation.
        q = 2*np.pi*np.fft.fftfreq(len(x), model['dx'])
        f = np.clip((np.abs(q)*model['dx']/np.pi-.75)*4, 0., 1.)
        beam = np.fft.ifft((1-f*f*(3-2*f))*np.exp(1j*q*x[0]))/model['dx']
        beam *= np.exp(1j*slab.entrance_phase(x))
    fields = tt.field(slab, x, beam, np.linspace(0, t, 17),
                      polarization='p' if cfg['pi'] else 's')
    return abs(fields[0 if cfg['forward'] else 1])**2


class TestCrystalWeb(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(folder.cleanup)
        cls.site = Path(folder.name)
        build(cls.site)

    def test_export(self):
        for path in ('index.html', 'app.js', 'profile.js', 'view.wgsl', 'field.wgsl',
                     'data/Chantler-Si.json', 'data/palettes.json'):
            self.assertGreater((self.site / path).stat().st_size, 0)
        catalog = json.loads((self.site / 'data/catalog.json').read_text())
        palettes = json.loads((self.site / 'data/palettes.json').read_text())
        self.assertEqual(len(palettes['jet']), 256*4)
        self.assertEqual(set(catalog['crystals']), set(crystals.__all__))
        for cell in catalog['crystals'].values():
            for symbol in cell['atoms']:
                self.assertTrue((self.site / 'data' / f'Chantler-{symbol}.json').is_file())
        self.assertEqual(np.shape(catalog['crystals']['Si']['compliance']), (6, 6))

    @unittest.skipUnless(shutil.which('node'), 'Needs Node and Playwright')
    def test_browser_fields(self):
        if subprocess.run(['node', '-e', 'require.resolve("playwright")'],
                          stderr=subprocess.DEVNULL).returncode:
            self.skipTest('Needs Playwright for Node')
        probe = Path(__file__).with_name('crystal_web_probe.cjs')
        run = subprocess.run(['node', str(probe), str(self.site)], check=True,
                             stdout=subprocess.PIPE, text=True, timeout=90)
        if run.stdout.strip() == 'no WebGPU':
            self.skipTest('No WebGPU adapter')
        cases = json.loads(run.stdout)
        self.assertGreaterEqual(len(cases), 24)
        for cfg, model, samples in cases:
            with self.subTest(cfg=cfg):
                actual = np.asarray(samples, dtype=float)
                self.assertEqual(actual.shape, (17, 2048))
                self.assertTrue(np.isfinite(actual).all())
                self.assertLess(model['left'], 0)
                self.assertGreater(model['right'], 0)
                ref = reference(cfg, model)
                self.assertLess(np.linalg.norm(actual-ref)/np.linalg.norm(ref), 5e-4)
                self.assertLess(abs(actual-ref).max()/ref.max(), 1e-3)
                face = -1 if cfg['laue'] or cfg['forward'] else 0
                self.assertLess(np.linalg.norm(actual[face]-ref[face]) /
                                np.linalg.norm(ref[face]), 1e-3)
                if not cfg['laue'] and not cfg['forward']:
                    self.assertEqual(actual[-1].max(), 0.)
                if (cfg['laue'] and not cfg['sigma'] and not cfg['forward'] and
                        abs(model['gradient'])*cfg['thickness']**2 < 100):
                    # Independent check of the physical fan positions. Avoid
                    # the narrow transition at each band-limited impulse edge.
                    from tests.raycing.test_pytte_fourier import kummer
                    slab = local_slab(cfg)
                    j = np.arange(-650, 651, 40)
                    y = model['drift']*slab.thickness + j*model['dx']
                    eta = (y/slab.thickness-slab.v0)/(slab.vh-slab.v0)
                    exact = abs(kummer(slab, eta, 'p' if cfg['pi'] else 's'))**2
                    self.assertLess(np.linalg.norm(actual[-1, j+1024]-exact) /
                                    np.linalg.norm(exact), 1e-3)

    @unittest.skipUnless(shutil.which('node'), 'Needs Node')
    def test_miller_indices_match_qt(self):
        entries = ['111', '1-11', '+2-20', '(-1, 1, 1)', '[0 0 12]', '  (10; -1; 0) ',
                   '1  -1,  3', '[(111)]', '1−11', '000', '', '11', '1-1', '1010',
                   '1, 2, 3, 4', '1, 1, 1.5', '1x1', 'one', '2, -, 1']
        code = """
            import {reflection} from './crystal.js';
            import {readFileSync} from 'node:fs';
            const {Si}=JSON.parse(readFileSync('data/catalog.json')).crystals;
            const result=JSON.parse(readFileSync(0,'utf8')).map(text=>{
                try { return reflection(Si,text).hkl; } catch { return []; }
            });
            console.log(JSON.stringify(result));
        """
        output = subprocess.check_output(
            ['node', '--input-type=module', '-e', code], cwd=self.site,
            input=json.dumps(entries), text=True)
        for text, result in zip(entries, json.loads(output)):
            indices = parse_hkl(text.replace('−', '-'))
            self.assertEqual(result, list(indices) if any(indices) else [], text)


if __name__ == '__main__':
    unittest.main()
