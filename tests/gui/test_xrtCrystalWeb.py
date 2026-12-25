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


def phase_hessian(cfg, crystal, normal, phi, turn):
    """Rotate the cut elastic tensor with pyTTE, keeping wafer radii fixed."""
    from xrt.backends.raycing.pyTTE_x import TTcrystal, Quantity
    from xrt.backends.raycing.pyTTE_x.elastic_tensors import rotate_elastic_matrix

    km, ks = cfg['km']*1e-6, cfg['ks']*1e-6
    c1 = c2 = c3 = 0.
    if getattr(crystal, 'nu', None) is not None:
        c1 = crystal.nu/(1-crystal.nu)*(km+ks)
    elif km or ks:
        rm, rs = 1/km if km else np.inf, 1/ks if ks else np.inf
        cut = TTcrystal(crystal=cfg['crystal'], xrt_crystal=crystal, hkl=crystal.hkl,
                        thickness=Quantity(cfg['thickness'], 'um'), debye_waller=1,
                        Rx=Quantity(rm, 'um'), Ry=Quantity(rs, 'um'),
                        asymmetry=Quantity(phi, 'rad'),
                        in_plane_rotation=Quantity(cfg['rotation'], 'deg'))
        elastic = rotate_elastic_matrix(cut.S.in_units('GPa^-1'), 'S', turn.as_matrix())
        # Independent plane-stress solution in the wafer frame.
        compliance = elastic[:, [0, 1, 5]]
        stress = np.linalg.solve(compliance[[0, 1, 5]], [-km, -ks, 0.])
        c1, c2, c3 = (compliance @ stress)[[2, 4, 3]]
    x, y, z = normal * (2*np.pi/crystal.d*1e4)
    return np.array([[z*km, 0, -x*km], [0, z*ks, -y*ks],
                     [-x*km, -y*ks, x*c2+y*c3+z*c1]])


def local_slab(cfg):
    from scipy.spatial.transform import Rotation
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
    k = np.array([np.cos(theta+phi), 0., -np.sin(theta+phi)])
    azimuth = np.radians(cfg.get('azimuth', 0))
    normal = np.array([np.sin(phi), 0., np.cos(phi)])
    turn = Rotation.from_euler('z', cfg.get('surfaceAzimuth', 0), degrees=True)
    k = turn.apply(Rotation.from_rotvec(azimuth*normal).apply(k))
    normal = turn.apply(normal)
    h = normal + np.cross([v, -u, 0.], normal)
    local = np.arcsin(-k.dot(h)/np.linalg.norm(h))
    if not azimuth and not cfg.get('surfaceAzimuth'):
        return tt.prepare(crystal, energy, local,
                          alpha=np.radians(cfg['alpha']), rotation=np.radians(cfg['rotation']),
                          rm=1000/cfg['km'] if cfg['km'] else None,
                          rs=1000/cfg['ks'] if cfg['ks'] else None)

    # Independent construction: rotate the wafer into the diffraction plane,
    # use the ordinary NumPy solver at the apparent cut, then express its
    # velocities and rates per unit normal depth instead of slant depth.
    plane = np.cross(normal, k)
    plane /= np.linalg.norm(plane)
    trace = np.cross(plane, [0, 0, 1])
    trace /= np.linalg.norm(trace)
    inward = np.cross(plane, trace)
    scale = -1/inward[2]
    cut = np.arctan2(normal @ trace, -normal @ inward)
    flat = tt.prepare(crystal, energy, local,
                      alpha=cut-(np.pi/2 if cfg['laue'] else 0))
    hessian = phase_hessian(cfg, crystal, normal, phi, turn)
    basis = np.array([trace, scale*inward])
    projected = basis @ hessian @ basis.T
    return replace(flat, v0=scale*flat.v0, vh=scale*flat.vh,
                   d0=scale*flat.d0, g0=scale*flat.g0,
                   B=scale*flat.B, H=scale*flat.H,
                   xx=projected[0, 0], xz=projected[0, 1], zz=projected[1, 1])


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
    field = fields[0 if cfg['forward'] else 1]
    if not sigma:
        field = field*np.exp(1j*q0*x)
    return field


class TestCrystalWeb(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(folder.cleanup)
        cls.site = Path(folder.name)
        build(cls.site)

    def test_export(self):
        for path in ('index.html', 'app.js', 'profile.js', 'view.wgsl', 'field.wgsl',
                     'fan.wgsl', 'beam3d.wgsl', 'beam3d.js', 'pytte_reduced.wgsl', 'data/fan.json',
                     'screen.js', 'screenPlot.js', 'screen.wgsl',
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
    def test_coherent_beam(self):
        from tests.gui import benchmark_crystal_beam as bench
        if subprocess.run(['node', '-e', 'require.resolve("playwright")'],
                          stderr=subprocess.DEVNULL).returncode:
            self.skipTest('Needs Playwright for Node')
        names = ('Narrow Laue π', 'Skew Laue π', 'Flat Bragg σ', 'Bent Bragg σ')
        selected = [cfg for name, cfg in bench.cases() if name in names]
        result = bench.capture(self.site, selected, 0)
        if not result:
            self.skipTest('No WebGPU adapter')
        self.assertEqual(len(result['rows']), len(names))
        for cfg, row in zip(selected, result['rows']):
            with self.subTest(cfg=cfg):
                self.assertFalse(row['model']['undersampled'])
                errors = bench.check(cfg, row)
                for quantity in ('field', 'intensity', 'exit'):
                    self.assertLess(errors[quantity], 1e-3)
                if cfg['forward'] and cfg['laue']:
                    width = cfg['sigmaT']
                    a0 = row['model']['grid3d']['a0']
                    expected = np.hypot(width, a0*cfg['thickness']/width)
                    self.assertAlmostEqual(row['width_um'], expected, places=5)
                    self.assertGreater(row['width_um'], width*1.4)

    def test_fan_projection(self):
        # In the weak-coupling limit the normalized kernel is exp(-iu/2).
        # Its Fourier probes are Fresnel integrals. Test the exported FP32
        # phases and projection even when no WebGPU device is available.
        from scipy.special import fresnel
        from xrt.gui.xrtCrystalWeb import fan
        data = json.loads((self.site/'data/fan.json').read_text())
        table = np.asarray(data['table'], np.float32)
        limit = data['limit']
        d, front, rear, _ = table[:256].reshape(64, 4).astype(float).T
        # Recover the exact half-pi frequency grid from the FP32 deviation.
        omega = np.rint((d*np.sqrt(limit)+limit)*2/np.pi)*(np.pi/2)
        bounds = (omega + np.array([[-limit], [limit]]))/np.sqrt(np.pi*limit)
        s, c = fresnel(bounds)
        probes = (0.5*np.sqrt(np.pi/limit)*np.exp(1j*(front+rear)) *
                  np.diff(c+1j*s, axis=0)[0])
        factors = table[256:].view(np.complex64)
        first = factors[:64*66].reshape(64, 66)
        second = factors[64*66:].reshape(64, 64)
        coeff = second @ (first @ np.r_[probes, 1, -0.5j].astype(np.complex64))
        t = np.linspace(0, 1, 2049)
        np.testing.assert_allclose(fan._basis(t) @ coeff, np.exp(-0.5j*limit*(1-t*t)),
                                   atol=1e-4, rtol=0)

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
                if cfg.get('azimuth') or cfg.get('surfaceAzimuth'):
                    slab = local_slab(cfg)
                    np.testing.assert_allclose([model['v0'], model['vh'], model['gradient'],
                                                model['chirp']],
                                               [slab.v0, slab.vh, slab.gradient,
                                                2*slab.entrance_phase(1.).item()],
                                               rtol=2e-10, atol=1e-11)
                pairs = np.asarray(samples, dtype=float)
                field = pairs[:, ::2] + 1j*pairs[:, 1::2]
                actual = abs(field)**2
                self.assertEqual(actual.shape, (17, 2048))
                self.assertTrue(np.isfinite(actual).all())
                self.assertLess(model['left'], 0)
                self.assertGreater(model['right'], 0)
                if model.get('fan'):
                    self.check_two_phase(cfg, model, field)
                    continue
                expected = reference(cfg, model)
                self.assertLess(np.linalg.norm(field-expected)/np.linalg.norm(expected), 1e-3)
                ref = abs(expected)**2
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

    def check_two_phase(self, cfg, model, field):
        from tests.raycing.test_pytte_fourier import kummer
        slab = local_slab(cfg)
        actual = abs(field)**2
        self.assertFalse(model['undersampled'])
        self.assertEqual(actual[0].max(), 0.)
        pol = 'p' if cfg['pi'] else 's'
        # Compare against the independent 90-digit product series at both
        # edges, and throughout the early fan where it still converges.
        for depth in [1, 4, 8, 16]:
            local = replace(slab, thickness=slab.thickness*depth/16)
            j = np.array([0, 1, 3, 8, 12, 20, 29, 53, 100, 289, 512, 900, 1023])
            eta = .5*(j/1023.)**2
            p = local.thickness**2*eta*(1-eta)
            valid = abs(local.gradient)*p < 120
            j, eta = j[valid], eta[valid]
            for sign in (1, -1):
                expected = kummer(local, eta if sign==1 else 1-eta, pol)
                wave = field[depth, j if sign==1 else 2047-j]
                self.assertLess(abs(wave-expected).max()/abs(expected[0]), 1e-3)
                ref = abs(expected)**2
                values = actual[depth, j if sign==1 else 2047-j]
                self.assertLess(abs(values-ref).max()/ref[0], 3e-4)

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
