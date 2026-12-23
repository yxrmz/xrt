"""Material-independent Fourier projection for the point-source Laue fan."""
from functools import lru_cache

import numpy as np
from numpy.polynomial.chebyshev import chebvander
from numpy.polynomial.legendre import leggauss
from scipy.fft import dct
from scipy.linalg import qr


# At depth z the normalized response depends on u = |g| z² (1-t²)/4.
# A single reference slab therefore covers all depths and all smaller sweeps.
LIMIT = 32768
SCALE = 12
ORDER = 32


def _basis(t):
    u = LIMIT * (1 - t*t)
    phase = np.exp(-0.5j*u)[:, None]
    x = 2*np.log1p(u/SCALE)/np.log1p(LIMIT/SCALE) - 1
    poly = chebvander(x, ORDER-1)
    return np.hstack((phase*poly, phase.conj()*poly/(1+u[:, None]/SCALE)))


def _probes():
    # A padded cosine transform estimates candidate rows of the even Fourier
    # transform. Pivot in an orthonormal basis, independent of optical data.
    n = 65536
    basis = _basis(np.arange(n+1)/n)
    freq = np.arange(int(8*LIMIT/np.pi)+1)*(np.pi/2)
    rows = np.empty((len(freq), 2*ORDER), complex)
    samples = np.zeros(2*n+1, complex)
    for j in range(2*ORDER):
        samples[:n+1] = basis[:, j]
        samples[n] *= 0.5
        rows[:, j] = dct(samples, type=1)[:len(freq)]/(2*n)
    pivots = qr(np.linalg.qr(rows)[0].T, mode='economic', pivoting=True)[2]
    return np.sort(freq[pivots[:2*ORDER]])


def _transform(freq):
    # Reintegrate the selected rows, resolving both the fastest phase and
    # the narrow layer near t=1.
    x, w = leggauss(32)
    n = int(np.ceil((freq[-1]+LIMIT)/34))
    panels = np.unique(np.r_[np.linspace(0, 1, n+1), 1 - np.exp2(-np.arange(1, 24))])
    half = np.diff(panels)/2
    t = (panels[:-1, None]+half[:, None]*(1+x)).ravel()
    weighted = _basis(t)*(half[:, None]*w).reshape(-1, 1)
    return np.vstack([np.cos(q[:, None]*t) @ weighted
                      for q in np.array_split(freq, 4)])


def _projection(matrix):
    # Constraints at u=0: K=1, K'=BH/|g| - i/2 for the negative-gradient
    # convention. Eliminate both before the weighted least-squares solve.
    j = np.arange(ORDER)
    val = (-1.)**j
    grad = -val*2*j*j/(SCALE*np.log1p(LIMIT/SCALE))
    C = np.array([np.r_[val, val],
                  np.r_[grad-0.5j*val, grad+(0.5j-1/SCALE)*val]])
    weights = 1/np.linalg.norm(matrix, axis=1)
    A = weights[:, None]*matrix
    null = np.linalg.svd(C, full_matrices=True)[-1].conj().T[:, 2:]
    edge = np.linalg.pinv(C)
    fit = null @ np.linalg.pinv(A @ null)
    # Keep the last rotation separate. Rounding the full inverse to FP32
    # mixes large, nearly cancelling coefficients into resolved modes.
    U, s, Vh = np.linalg.svd(np.c_[fit, edge-fit @ (A @ edge)], full_matrices=False)
    return Vh*np.r_[weights, 1., 1.], U*s


@lru_cache(maxsize=1)
def projection():
    """Generate once per static build. Only the selected projection is shipped."""
    freq = _probes()
    first, second = _projection(_transform(freq))
    # In units of 1/sqrt(|g|), the reference gradient is -1 and the
    # thickness is 2 sqrt(LIMIT). Reduce both endpoint phases in FP64.
    phases = -(freq[:, None]+[-LIMIT, LIMIT])**2/(4*LIMIT)
    phases -= 2*np.pi*np.rint(phases/(2*np.pi))
    probes = np.column_stack(((freq-LIMIT)/np.sqrt(LIMIT), phases, np.zeros_like(freq)))
    table = np.r_[probes.ravel(), first.ravel().view(float), second.ravel().view(float)]
    return dict(limit=LIMIT, scale=SCALE, table=table.astype(np.float32).tolist())
