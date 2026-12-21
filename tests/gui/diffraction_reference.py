"""Independent FP64 reference for the web calculator's binary gratings.

Match Fourier eigenmodes directly at both faces. No reduced projection,
Taylor/Padé propagation, xrt slab plan or desktop retry is used. Lengths
are in nm. The only shared physical inputs are xrt's scattering factors.
"""
import numpy as np

from xrt.backends.raycing import materials as rm
from xrt.backends.raycing.physconsts import CHBAR


def layers(cfg):
    """Explicit land and gap columns from vacuum down to the substrate."""
    if cfg['optic'] == 'laminar':
        return [(cfg['depth'], 'substrate', None)], 0.
    if cfg['optic'] == 'zonePlate':
        return [(cfg['height'], 'zone', None)], 0.
    pair = (('top', cfg['top']['width']), ('bottom', cfg['bottom']['width']))
    film = pair * cfg['pairs']
    height = sum(d for _, d in film)
    if cfg['preset'] == 'etched':
        return [(d, mat, None) for mat, d in film], height
    relief = cfg['bottom']['width'] if cfg['preset'] == 'checkerboard' else cfg['depth']
    land = film + (('substrate', relief),)
    gap = ((None, relief),) + film
    x, y = [np.cumsum([d for _, d in col]) for col in (land, gap)]
    result = []
    bounds = np.unique(np.round(np.r_[0., x, y], 10))
    for lo, hi in zip(bounds, bounds[1:]):
        mid = (lo+hi)/2
        result.append((round(hi-lo, 10), land[x.searchsorted(mid)][0], gap[y.searchsorted(mid)][0]))
    return result, height


def combine(upper, lower, eye):
    # S maps incoming waves at the upper and lower faces to outgoing waves.
    # Solve for both directions at the internal interface together.
    a, b, c, d = upper
    e, f, g, h = lower
    down = np.linalg.solve(eye-d@e, np.concatenate([c, d@f], axis=-1))
    left, right = np.split(down, 2, axis=-1)
    return a+b@e@left, b@(f+e@right), g@left, h+g@right


def slab(width, land, gap, k, x, mask, eye, tm, scale):
    eps = gap*eye+(land-gap)*mask
    if tm:
        metric = eye/gap + (1/land-1/gap)*mask
        h = eye - x[:, :, None]*np.linalg.inv(eps)*x[:, None, :]
        operator = np.linalg.solve(metric, h)
    else:
        operator = eps - x[:, :, None]**2*eye
    roots, basis = np.linalg.eig(operator)
    q = np.sqrt(roots)
    q = np.where(q.imag < 0, -q, q)
    admittance = (metric@basis if tm else basis)*q[:, None, :]
    phase = np.exp(1j*width*k[:, None]*q)[:, None, :]

    # Even/odd incidence gives two n by n systems. All exponentials decay
    # or have unit modulus, including near total external reflection.
    def solution(p):
        u = scale*basis*(1+p)
        v = admittance*(1-p)
        return (u-v)@np.linalg.inv(u+v)

    even, odd = solution(phase), solution(-phase)
    r, t = (even+odd)*.5, (even-odd)*.5
    return r, t, t, r


def stack(sequence, make, eye):
    # Memoize exact sub-stacks. Group equal cells for efficiency, without
    # assuming anything about which end of a stack starts a repeated region.
    cache = {}

    def get(seq):
        if seq not in cache:
            if len(seq) == 1:
                cache[seq] = make(*seq[0])
            else:
                cut = len(seq)//2
                cache[seq] = combine(get(seq[:cut]), get(seq[cut:]), eye)
        return cache[seq]
    # Find consecutive repeats in the explicit slabs. Split at whole
    # period boundaries to maximize reuse when a coating has an offset.
    def blocks(seq):
        for i in range(len(seq)):
            for p in range(1, min(8, (len(seq)-i)//2)+1):
                cell = seq[i:i+p]
                j = i+p
                while seq[j:j+p] == cell:
                    j += p
                if j >= i+2*p:
                    result = get(cell)
                    count = (j-i)//p
                    for bit in bin(count)[3:]:
                        result = combine(result, result, eye)
                        if bit == '1':
                            result = combine(result, get(cell), eye)
                    if i:
                        result = combine(get(seq[:i]), result, eye)
                    if j < len(seq):
                        result = combine(result, blocks(seq[j:]), eye)
                    return result
        return get(seq)
    return blocks(tuple(sequence))


def fourier(cfg, energy, angle, limit, outputs, orders):
    """Compute all requested beams at once, indexed [beam, ray, order, pol]."""
    k = 10*energy/CHBAR
    theta = np.deg2rad(angle)
    z, tangent = np.sin(theta), np.cos(theta)
    zone = cfg['optic'] == 'zonePlate'
    period = cfg['period'] if zone else 1e6/cfg['density']
    m = np.arange(-limit, limit+1)
    eye = np.eye(len(m))
    mask = cfg['aspect']*np.sinc(cfg['aspect']*(m[:, None]-m))
    shift = 2*np.pi*m/(k[:, None]*period)
    x = tangent[:, None]+shift
    beta = np.sqrt(z[:, None]**2 - shift*(2*tangent[:, None]+shift)+0j)
    indices = limit+np.asarray(orders)
    exit_wave = beta[:, indices].real
    seq, height = layers(cfg)
    thickness = sum(row[0] for row in seq)
    eps = {None: 1.}
    for role in ('substrate', 'zone', 'top', 'bottom'):
        if cfg.get(role):
            medium = cfg[role]
            material = rm.Material(medium['name'], rho=medium['density'], table=cfg['table'])
            eps[role] = (material.get_refractive_index(energy).conj()**2)[:, None, None]
    scale = .15
    fields = np.empty((len(outputs), len(z), len(orders), 2), complex)
    gamma = beta[:, :, None]
    for pol in (0, 1):
        def make(d, a, b):
            return slab(d, eps[a], eps[b], k, x, mask, eye, pol, scale)
        a, b, c, d = stack(seq, make, eye)
        for ix, (transmit, support) in enumerate(outputs):
            if support == 0:
                load = gamma
                exit_factor = 1.
            else:
                dielectric = eps['substrate']
                q = np.sqrt(gamma**2+dielectric-1)
                y = q/dielectric if pol else q
                load, exit_factor = y, 1.
                if support is not None:
                    p = np.exp(1j*q*k[:, None, None]*support)
                    r = (y-gamma)/(y+gamma)
                    load = y*(1-r*p*p)/(1+r*p*p)
                    exit_factor = (1+r)*p/(1+r*p*p)
            bottom = (scale-load)/(scale+load)
            down = np.linalg.solve(eye-d*bottom.transpose(0, 2, 1), c)
            reflection = a+b@(bottom*down)
            lhs = (gamma+scale)*eye+(gamma-scale)*reflection
            incident = np.linalg.solve(lhs, (2*z[:, None]*eye[limit])[:, :, None])
            if transmit:
                field = exit_factor*(1+bottom)*(down@incident)
                phase = -k[:, None]*z[:, None]*(thickness+support)
            else:
                field = (eye+reflection)@incident-eye[limit, :, None]
                phase = -k[:, None]*height*(z[:, None]+exit_wave)
            if not zone:
                phase = phase + np.pi*cfg['aspect']*np.asarray(orders)
            amp = field[:, indices, 0]*np.exp(1j*phase)*np.sqrt(exit_wave/z[:, None])
            fields[ix, :, :, pol] = amp if transmit else amp.conj()
    if not np.isfinite(fields).all():
        raise FloatingPointError('Nonfinite modal reference')
    return fields
