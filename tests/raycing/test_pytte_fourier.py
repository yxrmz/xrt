"""Independent real-space and analytic checks for the Fourier TT experiment."""
import unittest
from decimal import Decimal, localcontext

import numpy as np
from scipy.special import jv

from xrt.backends.raycing.materials import pytte_fourier as tt
from xrt.backends.raycing.materials.crystal import isPyTTE
from xrt.backends.raycing.materials.crystals import Si


def silicon(geometry='Laue', thickness=100., alpha=5., rm=3000.,
            energy=8050., offset=20., rs=-8000.):
    crystal = Si(hkl=(1, 1, 1), geom=geometry+' reflected',
                 t=thickness*.001, table='Chantler total')
    theta = crystal.get_Bragg_angle(energy)+np.asarray(offset)*1e-6
    return tt.prepare(crystal, energy, theta, alpha=np.radians(alpha),
                      rm=rm, rs=rs, rotation=np.radians(13.))


def beam(x):
    return np.exp(-0.5*(x/3)**2 + 0.06j*x)


def direct(slab, polarization, n):
    """Trapezoidal FP64 propagation of the coupled PDE in physical D0,Dh.

    Shear coordinates by the mean slope so that each characteristic
    advances one transverse cell per depth step. March in depth for Laue
    and along the surface for Bragg. No gauge, FFT or reduced solver.
    Return the same observation points on refinement.
    """
    mean, speed = (slab.v0+slab.vh)/2, (slab.v0-slab.vh)/2
    dz = slab.thickness/n
    z = np.arange(n+1)*dz
    x = np.arange(-3*n, 5*n)*abs(speed)*dz
    pol = 1. if polarization == 's' else slab.pol
    r = .5j*dz
    s = r if slab.laue else -r
    a, b = r*slab.g0, r*slab.B*pol
    c, d = -s*slab.H*pol, s*(slab.g0-slab.d0)
    det = (1-a)*(1-d)-b*c

    def coupling(X, Z):
        return np.exp(1j*slab.phase(X+mean*Z, Z))

    if slab.laue:
        u, phase = beam(x), coupling(x, 0.)
        shift = int(np.sign(speed))
    else:
        u, phase = np.zeros_like(z, complex), coupling(x[0], z)
        shift = 1
    h = np.zeros_like(u)
    rows = []
    for i in range(len(z) if slab.laue else len(x)):
        if i:
            p = np.roll((1+a)*u+b*phase*h, shift)
            q = np.roll(c*phase.conj()*u+(1+d)*h, -shift)
            phase = coupling(x, z[i]) if slab.laue else coupling(x[i], z)
            u = ((1-d)*p+b*phase*q)/det
            h = ((1-a)*q+c*phase.conj()*p)/det
            if not slab.laue:
                u[0] = beam(x[i])
                h[0] = (q[0]+c*phase[0].conj()*u[0])/(1-d)
                h[-1] = 0.
                u[-1] = p[-1]/(1-a)
        if slab.laue and i % (n//8) == 0:
            rows.append([u[::n//32], h[::n//32]])
        elif not slab.laue and i % (n//32) == 0:
            rows.append([u[::n//8], h[::n//8]])
    return np.array(rows).transpose((1, 0, 2) if slab.laue else (1, 2, 0))


def fourier(slab, polarization):
    # Pad the Bragg beam well beyond the observation window to absorb
    # the multiply-reflected tail. Evaluate at the sheared grid by shifting.
    dx = abs(slab.v0-slab.vh)*slab.thickness/2/64
    x = np.arange(-1024, 3072)*dx
    z = np.linspace(0., slab.thickness, 9)
    fields = tt.field(slab, x, beam(x), z, polarization=polarization)
    q = 2*np.pi*np.fft.fftfreq(len(x), dx)
    phase = np.exp(.5j*(slab.v0+slab.vh)*z[:, None]*q)
    return np.fft.ifft(np.fft.fft(fields)*phase)[:, :, 832:1344:2]


def errors(solution, ref):
    return (np.linalg.norm(solution-ref, axis=(1, 2)) /
            np.linalg.norm(ref, axis=(1, 2)))


def kummer_product(bh, g, p):
    """M(i B H/g, 1, -i g p), evaluated independently at high precision.

    Combine the argument with each rising factor before division. Ordinary
    FP64 summation loses many digits near the middle of thick fans.
    """
    if g == 0:
        return jv(0, 2*np.sqrt(-bh*p))
    with localcontext() as ctx:
        ctx.prec = 90
        x = Decimal(float(bh.real*p))
        y = Decimal(float(bh.imag*p))
        step = Decimal(float(-g*p))
        re = u = Decimal(1)
        im = v = Decimal(0)
        for k in range(1, 2000):
            b = y+(k-1)*step
            u, v = (x*u-b*v)/(k*k), (x*v+b*u)/(k*k)
            re += u
            im += v
            if abs(u)+abs(v) < Decimal('1e-48'):
                return complex(re, im)
    raise ArithmeticError('Kummer reference did not converge.')


def kummer(slab, eta, polarization, x=None):
    """Guigay & Sanchez del Rio (2022), Eq. 11, in inward-depth coordinates.

    If x is given, integrate contributions from a finite incident beam
    at these exit positions. eta must then be Gauss-Legendre nodes on [0,1].
    """
    pol = 1. if polarization == 's' else slab.pol
    t, g = slab.thickness, slab.gradient
    z = t*(1-eta)
    dh = -1j*slab.H*pol*np.exp(1j*(slab.g0-slab.d0*eta)*t)
    bh = slab.B*slab.H*pol**2
    dh *= [kummer_product(bh, g, t*t*e*(1-e)) for e in eta]
    if x is None:
        return (dh*np.exp(-1j*slab.phase(slab.v0*z, z)) /
                abs(slab.vh-slab.v0))
    scatter = x[:, None]-slab.vh*(t*eta)
    incident = beam(scatter-slab.v0*z)
    weights = np.polynomial.legendre.leggauss(len(eta))[1]/2
    return t*(incident*np.exp(-1j*slab.phase(scatter, z))) @ (dh*weights)


@unittest.skipUnless(isPyTTE, 'pyTTE is unavailable')
class FourierTests(unittest.TestCase):
    def test_real_space_propagation(self):
        for geom, thickness in (('Bragg', 8.), ('Laue', 50.)):
            slab = silicon(geom, thickness)
            for pol in 'sp':
                with self.subTest(geometry=geom, polarization=pol):
                    ref = fourier(slab, pol)
                    coarse = direct(slab, pol, 256)
                    fine = direct(slab, pol, 512)
                    # Independent second-order grid refinement for each
                    # complex wave, before and after Richardson extrapolation.
                    ratio = errors(coarse, ref)/errors(fine, ref)
                    np.testing.assert_allclose(ratio, 4., rtol=.01)
                    diff = errors((4*fine-coarse)/3, ref)
                    self.assertLess(diff.max(), 5e-6)

    def test_internal_and_exit_fields(self):
        for geom, t in (('Bragg', 8.), ('Laue', 50.)):
            slab = silicon(geom, t, alpha=-4., rm=-5000.)
            x = np.arange(-512, 1536)*(.25 if slab.laue else 1.)
            incoming = beam(x)
            exit_h = tt.diffracted(slab, x, incoming)
            for i, pol in enumerate('sp'):
                with self.subTest(geometry=geom, polarization=pol):
                    u, h = tt.field(slab, x, incoming, [0., .3*t, t],
                                    polarization=pol)
                    np.testing.assert_allclose(u[0], incoming, atol=1e-13)
                    np.testing.assert_allclose(h[0 if slab.laue else -1], 0.,
                                               atol=1e-13)
                    np.testing.assert_allclose(h[-1 if slab.laue else 0],
                                               exit_h[i], rtol=0., atol=1e-7)

    def test_plane_wave_convention(self):
        # A single gauged q=0 mode must agree with xrt's 1D calculation
        # after restoring physical phase and the flux normalization.
        for geom in ('Bragg', 'Laue'):
            crystal = Si(hkl=(1, 1, 1), geom=geom+' reflected',
                         t=.1, table='Chantler total')
            e = np.array([8050., 9000., 10000.])
            theta = crystal.get_Bragg_angle(e)+np.array([-25., 0., 40.])*1e-6
            alpha = np.radians(5.)
            slab = tt.prepare(crystal, e, theta, alpha=alpha, rm=3000.)
            phi = alpha+(np.pi/2 if slab.laue else 0.)
            incoming = -np.sin(theta+phi)
            outgoing = np.sin(theta-phi)
            ref = crystal.get_amplitude_pytte_numpy(
                e, incoming, outgoing, -np.sin(theta), alphaAsym=alpha,
                Ry=3000., inPlaneRotation=0.)
            x = np.arange(16.)
            wave = np.exp(1j*slab.entrance_phase(x))
            h = tt.diffracted(slab, x, wave)
            z = slab.thickness if slab.laue else 0.
            f = slab.entrance_phase(x-slab.v0[:, None]*z)-slab.phase(x, z)
            flux = np.sqrt(abs(outgoing/incoming))
            got = h*np.exp(-1j*f)*flux[:, None]
            np.testing.assert_allclose(got, np.broadcast_to(
                np.array(ref)[..., None], got.shape), atol=2e-12, rtol=0.)

    def test_kummer_impulse(self):
        eta = np.linspace(0., 1., 129)
        for t, rm in ((100., 3000.), (200., -3000.), (100., None)):
            slab = silicon(thickness=t, rm=rm, rs=-8000. if rm else None)
            if rm is None:
                self.assertEqual(slab.gradient, 0.)
            ref = np.stack([kummer(slab, eta, p) for p in 'sp'])
            result = tt.laue_fan(slab, eta)
            with self.subTest(thickness=t, radius=rm):
                np.testing.assert_allclose(result, ref, rtol=0., atol=1e-8)

    def test_kummer_finite_beam(self):
        slab = silicon()
        x = np.arange(-512, 512)*.25
        eta = (np.polynomial.legendre.leggauss(128)[0]+1)/2
        exit_h = tt.diffracted(slab, x, beam(x))
        for i, pol in enumerate('sp'):
            ref = kummer(slab, eta, pol, x[::8])
            np.testing.assert_allclose(exit_h[i, ::8], ref, rtol=0., atol=1e-8)

    def test_inverse_distribution(self):
        class Stratified:
            @staticmethod
            def random(n):
                return (np.arange(n)+.5)/n

        # Dense, independent trapezoidal CDF on a uniform grid.
        eta = np.linspace(0., 1., 32769)
        s, p = abs(tt.laue_fan(silicon(), eta))**2
        slab = silicon(energy=np.full((8, 16), 8050.))
        for weight in (0., .4, 1.):
            y = weight*s+(1-weight)*p
            cdf = np.r_[0., np.cumsum(y[1:]+y[:-1])]
            x = tt.sample_laue(slab, Stratified(), s_fraction=weight)
            self.assertEqual(x.shape, slab.d0.shape)
            pos = (x/slab.thickness-slab.v0)/(slab.vh-slab.v0)
            q = np.interp(pos.ravel(), eta, cdf/cdf[-1])
            np.testing.assert_allclose(q, Stratified.random(x.size),
                                       rtol=0., atol=1e-4)

    def test_resolution_and_geometry(self):
        with self.assertRaises(ArithmeticError):
            tt.laue_fan(silicon(), [0., .5, 1.], modes=8)
        with self.assertRaises(ValueError):
            tt.laue_fan(silicon('Bragg'), [.5])
        with self.assertRaises(ValueError):
            tt.laue_fan(silicon(), [-.01])
        with self.assertRaises(ValueError):
            tt.field(silicon(), [0., 1., 3.], 1., [1.])
        with self.assertRaises(ValueError):
            tt.field(silicon(), [0., 1.], 1., [-.01])
        with self.assertRaises(ValueError):
            silicon('Bragg', alpha=20.)


@unittest.skipUnless(isPyTTE, 'pyTTE is unavailable')
class FourierWebGPUTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from xrt.backends.raycing import mywgpu
        try:
            import wgpu
            adapter = wgpu.gpu.request_adapter_sync()
        except (ImportError, RuntimeError) as exc:
            raise unittest.SkipTest(str(exc))
        if adapter is None:
            raise unittest.SkipTest('No WebGPU adapter')
        cls.gpu = mywgpu.XRT_WGPU(device=adapter.request_device_sync())

    def test_batched_exit(self):
        rng = np.random.default_rng(19)
        energy = rng.uniform(8000., 12000., (3, 4))
        angles = rng.uniform(-50., 50., (3, 4))
        for geom, t in (('Bragg', 8.), ('Laue', 100.)):
            slab = silicon(geom, t, energy=energy, offset=angles)
            x = np.arange(-256, 768)*(.25 if slab.laue else 1.)
            ref = tt.diffracted(slab, x, beam(x))
            result = tt.diffracted(slab, x, beam(x), gpu=self.gpu)
            np.testing.assert_allclose(result, ref, rtol=0., atol=2e-5)
            if slab.laue:
                eta = np.linspace(0., 1., 129)
                ref = tt.laue_fan(slab, eta)
                result = tt.laue_fan(slab, eta, gpu=self.gpu)
                np.testing.assert_allclose(result, ref, rtol=0., atol=2e-5)
                seed = 432
                ref = tt.sample_laue(slab, np.random.default_rng(seed))
                x = tt.sample_laue(slab, np.random.default_rng(seed),
                                   gpu=self.gpu)
                np.testing.assert_allclose(x, ref, rtol=0., atol=.01)


if __name__ == '__main__':
    unittest.main()
