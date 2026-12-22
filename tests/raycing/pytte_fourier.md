# Fourier reduction of the two-dimensional Takagi–Taupin equations

This opt-in experiment uses the existing sixth-order reduced TT propagator.
The plate has parallel faces, constant two-beam directions and a quadratic
displacement phase in the diffraction plane. Both the asymmetry and the
anisotropic bending coefficients enter the calculation. The reference
lattice is tangent at the entrance origin, as in xrt's reduced solver.

## Working with the fields

```python
import numpy as np
from xrt.backends.raycing.materials.crystals import Si
from xrt.backends.raycing.materials import pytte_fourier as tt

crystal = Si(hkl=(1, 1, 1), t=.1, geom='Laue reflected', table='Chantler total')
bend = dict(alpha=np.radians(5.), rm=3000., rs=-8000., rotation=np.radians(13.))
slab = tt.prepare(crystal, 8050., crystal.get_Bragg_angle(8050.)+20e-6, **bend)
x = np.arange(-512, 512)*.25
incident = np.exp(-.5*(x/3)**2 + .06j*x)
d0, dh = tt.field(slab, x, incident, np.linspace(0., 100., 129))
exit_s, exit_p = tt.diffracted(slab, x, incident)

rng = np.random.default_rng(17)
energy = rng.uniform(8000., 12000., 4096)
theta = crystal.get_Bragg_angle(energy)+rng.uniform(-50., 50., 4096)*1e-6
slabs = tt.prepare(crystal, energy, theta, **bend)
dx = tt.sample_laue(slabs, rng)
```

Thickness and radii passed to xrt are in mm. Field coordinates and exit
displacements are in µm. The angles are in radians. The output consists of
complex envelopes of the forward and diffracted plane waves. To convert a
diffracted amplitude to xrt's flux convention, multiply by the square root
of the absolute outgoing to incoming surface direction cosine ratio.

For WebGPU, create one `XRT_WGPU()` from `xrt.backends.raycing.mywgpu` and
pass it as `gpu=` to `diffracted`, `laue_fan` or `sample_laue`. The shader
computes both polarizations together. Preparation, phase restoration, FFTs
and sampling run on the host. The full internal map from `field` uses NumPy.

## What is reduced

For a quadratic displacement phase Φ, an entrance phase correction makes
the projected detuning linear in depth alone. A transverse Fourier transform
then gives independent one-dimensional TT systems. The module docstring
gives the transformation. This separation is exact within the model. The
propagator, frequency truncation and periodic window introduce numerical
errors. For Laue both initial waves are known. For Bragg the rear condition
is zero incoming diffracted wave. Propagating the amplitude ratio backwards
then the forward multiplier inwards avoids exponentially large transfers.

A point source in Laue geometry admits an additional shortcut. Let η run
from 0 at the forward edge to 1 at the diffracted edge of the fan. With
thickness t and projected gradient g, remove the known phase and expand
the remaining symmetric response in even Legendre polynomials. Their
Fourier transforms are spherical Bessel functions. A cached pivoted QR
selects frequencies for the reduced solver. This avoids ringing across
the abrupt fan edges and handles g = 0 without a division by g.

The initial probe count is a heuristic for the whole batch. The endpoint
identity and high-degree coefficients check the fit, with retries up to
64 probes. These checks do not guarantee a uniform error bound. Unresolved
fits or invalid distributions raise an exception. The sampler integrates
a Chebyshev interpolant of the intensity and inverts its cumulative
distribution. It draws one exit position **conditional on diffraction**
for a point input with specified incident s fraction. It supplies neither
the probability of diffraction nor a coherent wavefront for each ray.

## Reproducing the checks

```sh
python -m unittest tests.raycing.test_pytte_fourier tests.raycing.test_pytte_reduced
python -m tests.raycing.benchmark_pytte_fourier --wgpu --mpmath --beams 1024
```

Omit the flags for NumPy-only benchmarks. Set `OPENBLAS_NUM_THREADS=1`
and `MKL_NUM_THREADS=1` for the timings below. These are warm medians on
a Radeon 780M, Vulkan, wgpu-py 0.24, Python 3.9. The ray batches randomize
energy from 8 to 12 keV and angular offset from −50 to +50 µrad with the
bend above. Times include material preparation, transfers and readback.

| Work | Time |
| --- | ---: |
| 4,096 conditional Laue samples, 100 µm, NumPy FP64 | 368 ms |
| Same batch, 24 probes, WebGPU FP32 | 48–53 ms |
| 1,024 diffracted Laue exit profiles, 100 µm, 256 transverse samples, WebGPU | 135–146 ms |
| 1,024 diffracted Bragg exit profiles, 8 µm, 2,048 transverse samples, WebGPU | 741–743 ms |

The profile timings use batches of 256. A single CPU map of both internal
waves at 129 depths took about 53–57 ms in Laue and 186–215 ms in Bragg
on those grids. A separate timing of mpmath 1.1 at 15 digits gave 188 ms
for **one** Kummer evaluation per ray over 4,096 rays. This measures one
implementation of the special function and does not include a distribution.

### Independent checks

* The FP64 reference marches along the two characteristics with trapezoidal
  coupling and the physical phase at every node. It shares material and
  geometry inputs with the Fourier solver. At 8.05 keV and +20 µrad, the
  worst relative complex L2 differences across both waves and polarizations
  were 7.3e-5 for 8 µm Bragg and 2.84e-4 for 50 µm Laue with 1,024 depth
  steps. Richardson extrapolation from 512 and 1,024 steps gave 2.0e-8 and
  2.7e-7 respectively.
* The Laue reference evaluates the Kummer series from
  [Guigay & Sanchez del Rio, Eq. 11](https://journals.iucr.org/s/issues/2022/01/00/yi5111/)
  with 90-digit decimal arithmetic. At 100 µm, the worst complex error
  divided by the polarization's peak was 1.14e-10 in NumPy and 3.65e-6
  on WebGPU. Integrating the analytical response over the incident
  Gaussian gave 3.15e-11 maximum absolute error against the FP64 exit.
  Across 4,096 mixed rays, the optional mpmath spot check of the s wave
  gave 8.46e-10 and 4.95e-6 relative to the batch peak.
* Check the FFT window by doubling its width and halving its pitch. For
  the first 12 benchmark beams the maximum absolute change was 3.0e-6 in
  Bragg and 5.1e-11 in Laue. Bragg tails can wrap around a short window
  even when CPU and GPU agree. Padding requirements depend on the beam,
  geometry and absorption. General spatially varying strain and curved
  entrance or exit boundaries are outside this experiment.
