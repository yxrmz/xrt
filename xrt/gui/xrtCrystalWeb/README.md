# Crystal fields

The [reflectivity calculator](../xrtReflectivityWeb/README.md#diffraction-volume)
embeds this same workspace and solver. Its volume follows the scan probe
and scattering table. This standalone entry point keeps its own controls,
the Chantler total table and the point-source default.

From the root of the xrt checkout, using the same Python environment as
the reflectivity calculator, run

```sh
python -m xrt.gui.xrtCrystalWeb --open
```

The local server binds only to 127.0.0.1, on port 8766 by default. Use
`--port 0` for an automatically selected port. Stop it with Ctrl+C. Run the
command again to rebuild after editing the sources.

For static hosting, run

```sh
python -m xrt.gui.xrtCrystalWeb --build-only --output build/crystal
```

Put the **contents** of the output directory at any path on the HTTPS site.
For example, to try a subdirectory of the calculator build, use
`--output build/reflectivity/crystal` after building the calculator. No
server-side computations, CDN assets or user data uploads are involved.
Use a WebGPU browser over localhost or HTTPS. Opening index.html as a
local file does not serve the ES modules and data tables.

## Exploring the field

* The viewer starts with Si(111) at 10 keV and a 500 × 1000 × 100 µm wafer.
  Choose a material and type three Miller indices, such as `220`, `1-11`,
  `(1, −1, 1)` or `10 0 0`. Multi-digit indices require separators.
  Press Enter to apply immediately or pause for a live update.
  The catalog, index parser, structure factors and tensor
  rotation are shared with xrtReflectivityWeb. The selector groups crystals
  by availability of elastic data. Flat-only materials temporarily disable
  both bends. Returning to a material with elastic data restores them.
* The cutaway opens in perspective. Choose Orthographic for parallel
  projection. Drag to orbit at fixed magnification, scroll or pinch to zoom
  and double-click to reset the camera. You can rotate all the way to
  either pole. At symmetric cut with both rotations at zero, +Y follows the incident beam projected
  onto the central tangent plane, X is sagittal and +Z points out of the
  entrance face. These axes stay fixed as the cut sweeps through normal
  incidence. With both rotations at zero, ΔY decreases to the right in Laue and increases in Bragg.
* **Width X** and **Length Y** set the lateral dimensions from 10 µm to
  100 mm on logarithmic sliders. Numeric entries are in µm. Thickness runs
  from 5 to 5000 µm. Entry X and Y are measured from the centre of the
  entrance face, with limits at the wafer edges. Altering the cut rotates
  the incident ray about the chosen point. **Fit field** resizes the wafer
  around its centre to show the section, up to the size limits.
* The dotted curves show intersections of representative (hkl)
  sheets with the diffraction section. Grid points are coarse samples.
  The separate face-on diagram shows sites in one occupied atomic layer
  and marks a direct-lattice direction in the plane. Blue normals describe
  the surface and teal normals the lattice.
* The two signed curvatures run independently from −20 to +20 m⁻¹.
  Zero gives a flat direction. The limits correspond to radii of ±50 mm.
  The diagram magnifies displacement and scales depth by default. Turn off
  Magnify bend and enable 1:1 axes for unexaggerated geometry.
* The cut angle is measured from symmetric Bragg or symmetric Laue.
  In-plane rotation acts about the reciprocal vector before introducing
  the cut. The full anisotropic orientation enters the strain calculation.
* **Surface azimuth** turns the cut crystal and beam together about the
  outward wafer normal +Z. The entry point, outline and bending axes stay
  fixed. With zero beam skew, the section follows Y at 0°, runs diagonally
  at ±45° and follows X at ±90°. Positive angles rotate +Y toward −X.
  The crystal's elastic tensor rotates with the cut before the two signed
  curvatures are applied in wafer coordinates.
* **Beam skew** rotates the incident wave vector about the reference
  reciprocal vector H, following the right-hand rule. The wafer, entry
  point and angle to the reference planes stay fixed. The orange arrow
  in **Along H** shows the beam projection. The Laue slider stops just
  before either characteristic becomes parallel to a face. In Bragg
  geometry it covers −180° to +180°.
* Energy runs from 5 to 50 keV. Rocking spans ±1000 µrad around the
  Bragg angle at the selected energy. Moving X translates the diffraction
  section. Both entry coordinates contribute to the local lattice normal
  used for the angular offset at fixed incident direction.
  Beam σ is the RMS intensity width **along the entrance surface** in µm.
  Positive σ gives a coherent Gaussian of unit peak intensity. Try 3 µm
  for rocking. At zero the solver launches a unit-area point impulse with
  broad angular content. Its forward spike depends on the numerical bandwidth.
* Turbo is the default colormap in both views. The color bar shows intensity
  relative to the peak in the visible window.
  Log scale displays four decades. With it disabled the colors follow the
  square root of intensity. Switching geometry selects an initial
  rocking offset and asymmetry while keeping all three crystal dimensions.
* The **Exit** curve shares the map's horizontal coordinate. For a rotated
  section, Δs measures distance parallel to its intersection with the
  entrance face, with the same sign convention as ΔY at zero rotation.
  The origin at each depth is the closest point on that line to the beam
  entry. Hover or touch either plot for exit intensity and the corresponding
  ΔX and ΔY on the selected face. The curve
  uses a linear scale divided by its own peak. Its values come from the
  rear face for the Laue fan and forward beams, and the entrance face for
  Bragg diffraction. They are field intensities, without a flux correction.

## Numerical scope

The solver uses the Fourier reduction in
`xrt/backends/raycing/materials/pytte_fourier.py` and the **Strain-Gradient
Expansion (SGE)** to propagate each component in depth. It computes a local
two-beam section for a parallel tangent slab and a quadratic displacement
phase. The local lattice normal sets the angular offset at the entry.
The two transport directions are then constructed at that angle in the
rotated section. Their signed surface cosines set the TT coefficients.
With inward depth as the independent variable, contracting the Hessian
of H·u with the two transport directions gives the strain gradient.
Contracting it with the surface trace and the diffracted direction gives
the numerator of the entrance phase curvature. Both contractions include
the sagittal bend. The viewer draws the section in material coordinates
on the bent mesh and clips it at all four side faces. The 2D map and exit
curve retain the full tangent slab. The solver propagates one diffraction
plane at a time and omits coupling between sections and side apertures.

JavaScript performs structure factor, compliance, entrance chirp and angular
preparation in double precision. The WebGPU shader evolves 2048 transverse
modes across 256 intervals in FP32. It uses the constant midpoint transfer
matrix with the first gradient correction, subdividing for strong coupling
or strain. Bragg uses rear-face admittance and forward reconstruction.
Laue starts at the entrance. Its Fourier window follows the midpoint of
the two characteristics to preserve sampling across oblique fans. Depth
rows are transformed by an inverse FFT.
The endpoint phase of unit modulus is unnecessary for intensity.

For zero σ the FFT uses a constant spectrum with a smooth taper in the last quarter of
the band. The band is centred on the midpoint of the detuning sweep.
For unresolved Bragg sweeps it covers the entrance condition instead.
This shift only changes a phase in the
infinite-bandwidth impulse response. A finite FFT window can introduce
ringing and periodic images, particularly in Bragg tails. A warning flags
an insufficient spectral width for a Gaussian or a point-source detuning
sweep. Very strong bends can exceed the limit of 192 substeps per interval.
The map and 3D cutaway share the same WebGPU intensity buffer. The timer
covers geometry/material preparation and GPU field calculation including
the peak and one exit row readback. It excludes drawing.

### Thick Laue point responses

For Si(111), select Laue diffraction, 50 000 eV, 5000 µm thickness,
44° asymmetry, zero rotation, meridional curvature 0.1 m⁻¹, zero sagittal
curvature and σ = 0. Choose the diffracted component. The grid label
shows **64 probes** when the two-phase solver is active. Use **Fit field**
to see the entire section in the 3D view.

For a point input the normalized diffracted kernel depends on depth z
and fan coordinate t in [−1, 1] through u = |g| z² (1−t²)/4.
Here g is the derivative of the deviation parameter. We solve 64
plane-wave problems for one reference slab with |g| T²/4 = 32768.
Its interval in u covers every smaller depth. The static build selects
the Fourier probes, reduces their surface phases in double precision,
and factors the projection onto two degree-31 Chebyshev envelopes.
These data are independent of the material and load on first use.

The first WebGPU pass reconstructs the envelopes for the selected
polarization, imposing the value and slope at the edge. The second
evaluates their interference with relative phase u, restores absorption
on both sides and samples each half more finely toward its edge.
The plot, hover readout and cutaway use this same nonuniform grid.

This path applies when an otherwise undersampled Laue impulse has
0 < |g| T²/4 ≤ 32768, Re(BH) < 0, |BH/g| ≤ 4 and |Im(BH/g)| < 0.1,
with polarization included in the couplings. These are numerical limits
of this basis. Other cases retain the FFT and its resolution warning.
Finite-width beams and forward fields always use the FFT.

## Checks

```sh
python -m unittest -v tests.gui.test_xrtCrystalWeb
```

The browser comparison uses optional Node.js, Playwright and Chrome with
WebGPU. It serves the exported files through Playwright routing under a
nested path, exercises the controls, and compares sampled intensities
against the NumPy FP64 Fourier solver at 17 depths and separately at the
selected exit face. For the two-phase solver the test uses a 90-digit
Kummer series at selected points on both sides of the 5 mm fan.
