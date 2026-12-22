"""Experimental two-dimensional, two-beam TT solver for parallel-faced plates.

x is tangential, z increases into the plate, both in micrometres. D0, Dh
are electric field envelopes multiplying the two reference plane waves.
The displacement phase Phi = H.u enters the first coupling as exp(+i Phi)
and the second as exp(-i Phi). The reference lattice is tangent at x=z=0,
as in xrt's surface-referenced reduced solver.

Write L_j = d/dz + v_j d/dx. For quadratic Phi and g = L0 Lh Phi,

    D0 = exp(i F) U,   Dh = exp(i (F-Phi)) V,
    F = f(x-v0 z),   (vh-v0) f'(x) = Lh Phi(x,0).

Then L0 F = 0 and Lh(Phi-F) = g z. Fourier modes of U,V decouple:
each sees d0 + (vh-v0) q - g z and g0 - v0 q. The input phase, transport
phase and both output phases are essential, even if g vanishes.
"""
from copy import copy
from dataclasses import dataclass
from functools import lru_cache

import numpy as np
from numpy.polynomial.chebyshev import chebint, chebvander
from numpy.polynomial.legendre import legvander
from scipy import linalg, special

from . import pytte_reduced as tt


@dataclass(frozen=True)
class Slab:
    """Prepared geometry and coefficients for a single ray or ray batch."""
    thickness: float
    laue: bool
    v0: np.ndarray
    vh: np.ndarray
    d0: np.ndarray
    g0: np.ndarray
    B: np.ndarray
    H: np.ndarray
    pol: np.ndarray
    # Hessian of Phi in the (x, inward depth) section.
    xx: float
    xz: float
    zz: float

    @property
    def gradient(self):
        return self.zz + (self.v0+self.vh)*self.xz + self.v0*self.vh*self.xx

    def phase(self, x, z):
        return 0.5*self.xx*x*x + self.xz*x*z + 0.5*self.zz*z*z

    def entrance_phase(self, x):
        coeff = 0.5*(self.xz+self.vh*self.xx)/(self.vh-self.v0)
        return np.asarray(coeff)[..., None]*x*x


def prepare(crystal, energy, theta, *, alpha=0., rm=None, rs=None, rotation=0.):
    """Use xrt material data. Energy (eV) and angle to planes (rad) broadcast.

    Crystal thickness and signed meridional/sagittal radii are in mm,
    asymmetry and in-plane rotation in radians. None means flat.
    """
    energy, theta = np.broadcast_arrays(np.asarray(energy, float),
                                        np.asarray(theta, float))
    laue = crystal.geom.startswith('Laue')
    phi = alpha + (np.pi/2 if laue else 0.)
    if crystal.t is None or not 0 < crystal.t < np.inf:
        raise ValueError('Use a positive finite crystal thickness.')
    if not np.all((theta > 0) & (theta < np.pi/2) &
                  (abs(alpha) < (np.pi/2-theta if laue else theta))):
        raise ValueError('Invalid or degenerate two-beam geometry.')
    if not energy.size or not np.all(np.isfinite(energy) & (energy > 0)):
        raise ValueError('Expected positive photon energies.')
    if any(r is not None and (r == 0 or np.isnan(r)) for r in (rm, rs)):
        raise ValueError('Use a nonzero bending radius or None.')
    c1 = c2 = inv_r = 0.
    if any(r is not None and np.isfinite(r) for r in (rm, rs)):
        crystal = copy(crystal)
        crystal.set_OE_properties(alpha, rm, rs, rotation)
        c1, c2, inv_r = crystal.djparams[:3]
    h = 2*np.pi/crystal.d
    chi = [np.asarray(value).reshape(energy.shape)
           for value in crystal.get_F_chi(energy.ravel(), 0.5/crystal.d)[3:]]
    incident, outgoing = -np.sin(theta+phi), np.sin(theta-phi)
    beta, c0, H, B, g0 = crystal._pytte_coefficients(
        energy, incident, outgoing, -np.sin(theta), h, *chi)
    d0 = c0 + h*1e4/outgoing*beta
    sp, cp = np.sin(phi), np.cos(phi)
    return Slab(1000.*crystal.t, laue, 1/np.tan(theta+phi), -1/np.tan(theta-phi),
                d0, g0, B, H, np.cos(2*crystal.get_Bragg_angle(energy)),
                h*1e4*cp*inv_r, h*1e4*sp*inv_r, h*1e4*(sp*c2+cp*c1))


def _spectrum(slab, x, incident):
    x = np.asarray(x, float)
    if x.ndim != 1 or len(x) < 2 or not np.isfinite(x).all():
        raise ValueError('Use a uniformly spaced transverse grid.')
    dx = x[1]-x[0]
    if dx <= 0 or not np.allclose(np.diff(x), dx, rtol=1e-9, atol=0):
        raise ValueError('Use an increasing uniform transverse grid.')
    q = 2*np.pi*np.fft.fftfreq(len(x), dx)
    f = slab.entrance_phase(x)
    wave = np.broadcast_to(incident, f.shape)
    return q, np.fft.fft(wave*np.exp(-1j*f))


def field(slab, x, incident, depths, *, polarization='s'):
    """Return D0 and Dh on (depths, x) for a single incident wavefront.

    Supply a padded transverse grid. FFT propagation is periodic in the
    transformed fields. Check convergence in pitch AND padded width.
    The Bragg boundary condition is Dh=0 at the far face, including when
    that face lies outside the requested depth range.
    """
    if np.ndim(slab.d0) or polarization not in ('s', 'p'):
        raise ValueError('Use one ray and s or p polarization.')
    x = np.asarray(x, float)
    q, spectrum = _spectrum(slab, x, incident)
    t = slab.thickness
    depths = np.asarray(depths, float)
    if (depths.ndim != 1 or not depths.size or not np.isfinite(depths).all()
            or depths.min() < 0 or depths.max() > t):
        raise ValueError('Depths must lie within the slab.')
    pol = slab.pol if polarization == 'p' else 1.
    B, H = slab.B*pol, slab.H*pol
    g = slab.gradient
    d = slab.d0 + (slab.vh-slab.v0)*q
    # Keep the sixth-order expansion local, including outside the image.
    n = max(1, int(np.ceil(t*max(2*np.sqrt(abs(g)),
                                (np.sqrt(abs(B*H))+abs(slab.d0.imag))/4))))
    faces = np.unique(np.r_[np.linspace(0., t, n+1), depths])
    u = np.empty((len(faces), len(q)), complex)
    v = np.empty_like(u)
    u[0] = spectrum
    v[0 if slab.laue else -1] = 0.
    for j in range(len(faces)-1):
        i = j if slab.laue else len(faces)-2-j
        step = faces[i+1]-faces[i]
        mid = d-g*(faces[i]+step/2)
        a, b, c, e, shift = tt._interval_matrix(
            mid, g, B, H, -step if slab.laue else step, slab.laue)
        phase = np.exp(1j*step*(slab.g0-slab.v0*q-mid/2)-shift)
        if slab.laue:
            u[i+1] = phase*(a*u[i]+b*v[i])
            v[i+1] = phase*(c*u[i]+e*v[i])
        else:
            # Rear-to-front admittance and forward multiplier. This avoids
            # constructing a transfer matrix across the whole stop band.
            den = a+b*v[i+1]
            v[i] = (c+e*v[i+1])/den
            u[i+1] = phase/den
    if not slab.laue:
        np.cumprod(u, axis=0, out=u)
        v *= u
    rows = np.searchsorted(faces, depths)
    z = depths[:, None]
    f = slab.entrance_phase(x-slab.v0*z)
    return (np.fft.ifft(u[rows])*np.exp(1j*f),
            np.fft.ifft(v[rows])*np.exp(1j*(f-slab.phase(x, z))))


def _diffracted_modes(slab, d, gpu):
    g, B, H, pol = [np.asarray(a)[..., None] for a in
                    (slab.gradient, slab.B, slab.H, slab.pol)]
    args = np.broadcast_arrays(d, g, B, H, pol)
    solve = tt.numpy if gpu is None else tt.wgpu
    return np.stack(solve(*args, slab.thickness, slab.laue, False,
                          **({} if gpu is None else {'ucl': gpu})))


def diffracted(slab, x, incident, *, gpu=None):
    """Batched complex exit wave, shape (2, *ray_shape, len(x)), s then p.

    The input envelope is common to both polarizations. Its final axis is
    the same uniform padded grid as field(). Optional gpu is an XRT_WGPU.
    """
    x = np.asarray(x, float)
    v0, vh = slab.v0[..., None], slab.vh[..., None]
    q, spectrum = _spectrum(slab, x, incident)
    d = slab.d0[..., None]+(vh-v0)*q
    amp = _diffracted_modes(slab, d, gpu)
    z = slab.thickness if slab.laue else 0.
    if slab.laue:
        trace = slab.g0[..., None]-v0*q-(d-slab.gradient[..., None]*z/2)/2
        spectrum *= np.exp(1j*z*trace)
    phase = slab.entrance_phase(x-v0*z)-slab.phase(x, z)
    return np.fft.ifft(amp*spectrum)*np.exp(1j*phase)


@lru_cache(maxsize=8)
def _projection(n):
    """Choose n Fourier probes for a well-conditioned even Legendre fit.

    On [-1,1], the Fourier transform of P_(2j) divided by two is
    (-1)^j spherical_jn(2j, omega). Pivot in the orthonormal basis.
    Both the sampling frequencies and inverse are independent of the rays.
    """
    j = np.arange(n)
    scale = np.sqrt(4*j+1)
    candidates = np.pi*np.unique(np.r_[np.arange(4*n+1)*.5,
                                        np.geomspace(2*n, n*n, 4*n)])
    matrix = special.spherical_jn(2*j, candidates[:, None])*(-1.)**j*scale
    indices = linalg.qr(matrix.T, mode='economic', pivoting=True)[2][:n]
    return candidates[indices], np.linalg.inv(matrix[indices].T)*scale


def _fan_coefficients(slab, modes, gpu):
    """Fit the symmetric fan after removing transport and quadratic phase.

    For s = eta*(1-eta), G = g*t**2, the trace-free exit V at detuning
    gt/2 + 2 omega/t is the integral over 0 <= eta <= 1 of
        -i H t exp(i G s/2) M(i B H/g, 1, -i G s) exp(-i omega (2 eta-1)).
    Obtain V directly from the existing reduced solver, without evaluating M.
    Endpoint values and the last two coefficients serve as resolution checks.
    """
    if not slab.laue:
        raise ValueError('The Borrmann fan requires Laue geometry.')
    t = slab.thickness
    g = slab.gradient
    expected = -1j*t*np.stack((slab.H, slab.H*slab.pol))
    if modes is None:
        # Estimate the required polynomial degree from coupling and bend.
        # Check the actual fit below, including after a retry.
        estimate = np.max(.65*t*np.sqrt(abs(slab.B*slab.H)) + abs(g)*t*t/12)
        sizes = [n for n in (12, 16, 24, 32, 48, 64) if n >= estimate+6 or n == 64]
    elif isinstance(modes, (int, np.integer)) and 4 <= modes <= 64:
        sizes = [modes]
    else:
        raise ValueError('Expected 4 to 64 Fourier probes.')
    for n in sizes:
        omega, inverse = _projection(n)
        d = (.5*t*g[..., None] + 2*omega/t).astype(complex)
        v = _diffracted_modes(slab, d, gpu)
        coeff = v.reshape(-1, n) @ inverse
        coeff = coeff.reshape(v.shape)
        residual = np.maximum(abs(coeff.sum(axis=-1)-expected),
                              abs(coeff[..., -2:]).max(axis=-1))
        tol = 3e-4 if gpu is not None else 2e-6
        if np.all(residual <= tol*np.maximum(abs(expected), 1e-14)):
            return coeff
    raise ArithmeticError(f'Laue fan unresolved with {n} Fourier probes.')


def laue_fan(slab, eta, *, modes=None, gpu=None):
    """Diffracted Laue impulse response per micrometre, s then p.

    A unit delta at x=0 spreads from v0*t to vh*t. eta is a common 1D
    grid of fractional distances across this fan, including its inner
    limits at the two edges. Shape is (2, *ray_shape, len(eta)).
    """
    eta = np.asarray(eta, float)
    if eta.ndim != 1 or not eta.size or not np.all((0 <= eta) & (eta <= 1)):
        raise ValueError('Expected a 1D grid within the fan [0, 1].')
    coeff = _fan_coefficients(slab, modes, gpu)
    n = coeff.shape[-1]
    basis = legvander(2*eta-1, 2*n-2)[:, ::2]
    kernel = (coeff.reshape(-1, n) @ basis.T).reshape(coeff.shape[:-1]+eta.shape)
    t = slab.thickness
    z = t*(1-eta)
    phase = ((slab.g0[..., None]-slab.d0[..., None]*eta)*t
             - slab.phase(slab.v0[..., None]*z, z)
             - .5*slab.gradient[..., None]*z*t*eta)
    return kernel*np.exp(1j*phase)/abs(t*(slab.vh-slab.v0))[..., None]


@lru_cache(maxsize=8)
def _sampling_grid(n):
    # |amplitude|^2 has degree 4n-4 before differential absorption.
    # Integrate its Chebyshev interpolant once for every possible set
    # of nodal values. The grid clusters at the sharp fan edges.
    degree = 4*n+4
    x = -np.cos(np.linspace(0, np.pi, degree+1))
    values = chebvander(x, degree+1)
    primitives = chebint(np.eye(degree+1), lbnd=-1., scl=.5)
    integral = values[1:] @ primitives
    weights = np.linalg.solve(values[:, :-1].T, integral.T)
    basis = np.ascontiguousarray(legvander(x, 2*n-2)[:, ::2].T)
    return (1+x)/2, basis, weights


def sample_laue(slab, rng, *, s_fraction=.5, modes=None, gpu=None):
    """Draw one tangential exit displacement (um) per diffracted Laue ray.

    Conditional on diffraction of a point input. s_fraction is the incident
    s intensity fraction. This does not calculate the diffraction probability.
    """
    weights = np.broadcast_to(s_fraction, np.shape(slab.d0))
    if not np.all((0 <= weights) & (weights <= 1)):
        raise ValueError('Expected s intensity fraction between 0 and 1.')
    coeff = _fan_coefficients(slab, modes, gpu)
    n = coeff.shape[-1]
    eta, basis, integral = _sampling_grid(n)
    # Only the absorption part of the transport phase changes this CDF.
    # The constant normalization and the real displacement phase cancel.
    amp = coeff.reshape(-1, n) @ basis
    s, p = (abs(amp)**2).reshape(2, -1, len(eta))
    w = weights.reshape(-1, 1)
    t = slab.thickness
    rate = 2*slab.d0.imag.reshape(-1, 1)*t
    density = (w*s+(1-w)*p)*np.exp(rate*eta-np.maximum(rate, 0.))
    cdf = density @ integral
    total = cdf[:, -1]
    if (not np.isfinite(cdf).all() or np.any(cdf[:, 0] <= 0)
            or np.any(np.diff(cdf, axis=1) <= 0)):
        raise ArithmeticError('Empty or unresolved fan distribution.')
    target = rng.random(len(total))*total
    i = np.arange(len(total))
    j = np.sum(cdf < target[:, None], axis=1)
    # Invert a monotone cubic Hermite CDF only in the selected cell.
    width = eta[j+1]-eta[j]
    left = np.where(j == 0, 0., cdf[i, j-1])
    area = cdf[i, j]-left
    target = (target-left)/area
    a = np.minimum(3., width*density[i, j]/area)
    b = np.minimum(3., width*density[i, j+1]/area)
    lo, hi = 0., 1.
    for _ in range(20):
        u = .5*(lo+hi)
        below = u*(u*(3-2*u)+(1-u)*((1-u)*a-u*b)) < target
        lo, hi = np.where(below, u, lo), np.where(below, hi, u)
    position = eta[j]+.5*(lo+hi)*width
    return t*(slab.v0+(slab.vh-slab.v0)*position.reshape(weights.shape))
