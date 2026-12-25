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

### Experimental coherent beam

Both viewers keep the original 2D section unless the URL includes
`?beam=3d`. In this preview, set **Beam σ** and **Transverse σ**
above zero. They are RMS intensity widths in µm along
and across the surface trace of the diffraction plane. The illumination
is a coherent Gaussian with a flat incident phase. Set **Transverse σ** to
zero for the single diffraction section and its exit curve.

The upper map is a longitudinal section. The lower map starts at the exit
face, including the entrance face for a Bragg reflection. **Depth** and
**Across** move the two cuts through the stored complex field. Clicking a
map moves the intersecting cut. **Exit face** returns both cuts to their
starting positions. Hover over the lower map for intensity or amplitude
and the wrapped phase of the selected envelope in radians. Both cuts use
one color scale. The transverse coordinate follows the common drift of the two waves.
The wafer outline only clips the drawing. Use **Fit field** after changing
the geometry.

### Outgoing rays and observation screen

Open `?beam=3d&preset=sagittal` for a Si(111) Laue example at 25 keV, 500 µm
thickness, 35.3° asymmetry and sagittal curvature −2 m⁻¹. The incident
Gaussian has RMS intensity widths of 3 µm in the diffraction plane and
10 µm across it. The screen starts at 5.23 m, near the minimum sagittal
RMS width of 2.11 µm. The geometric crossing is at 5.47 m. Move the screen
past the crossing, or reverse the curvature to see the beam spread out.
Use an orthographic view with bend magnification off and 1:1 axes for
geometrical comparisons.

With both beam widths positive, **Outgoing rays** reads the selected
complex exit face. The diffracted Bragg beam exits at the entrance.
All other beams exit at the rear. The direction map stays on that face
as you move the depth slider. **Exit face** shows it in the lower plot.
Choose **TT field** under **Exit direction** to retain the bundle while
viewing the usual amplitude, intensity or phase. Hover on the direction
map for both angular deviations in µrad. **Both axes** encodes angle
by hue and magnitude by saturation. The signed color scales are centred
at zero and saturate at the 99th percentile of absolute deviations where
the intensity exceeds 1% of its exit peak.

The two tangential derivatives use phase differences between neighbouring
complex samples. The carrier is the incident wave vector for D₀ and the
incident vector plus the reciprocal lattice vector at entry for Dₕ.
The vacuum dispersion relation fixes the normal component with the sign
of the exit face. Sagittal and meridional slopes use a common frame
normal to that carrier, with sagittal along projected wafer X. The
displacement phase already includes the bend. Directions rely on the
local tangent-slab approximation and omit side apertures. Samples below
10⁻⁴ of peak intensity or near a π phase step are masked. A coarsely
sampled field can still alias. Check resolution before interpreting it.

The bundle draws the brightest sample in each occupied tile. Line opacity
scales with the fourth root of intensity. At distance L in metres, a
slope of 1 µrad offsets the endpoint by L µm. **Angular magnification**
divides only the displayed axial length by its value. Both sliders reuse
the exit directions. These lines show local phase gradients.

**Screen** replaces the TT sections with the intensity on a movable plane
normal to the nominal outgoing beam. **Propagation distance** moves that
plane from the exit to 25 m. Turn off **Outgoing rays** to see the screen
alone. Turn off **Screen** to return to the TT sections. Select D₀ or Dₕ
to propagate the forward or diffracted field. The screen always shows
intensity, regardless of the quantity displayed in the crystal.

The close-up keeps a fixed scale and follows the centroid. **Full field**
also fits secondary lobes down to 10⁻⁵ of peak intensity. **Log** covers
four decades. The colour scale and sagittal projection are each normalised
to their own maximum. The peak readout uses the incident peak as reference.
Both RMS widths include the entire sampled field, including faint lobes.

The calculation projects the complex TT envelope on the tangent exit face
onto a transverse plane, to leading paraxial order. It includes the
oblique sampling metric and assumes a locally planar interface with no
side aperture. For transverse angular spatial frequency **q**, wave
number k and distance L, free propagation multiplies the Fourier spectrum
by exp(−i L |**q**|² / 2k). The WebGPU transform zero-pads both axes and
increases the detector pitch at large distances through a scaled Fresnel
transform. Only the output intensity is retained. The exit field is
reused as the screen moves. Ray selection and magnification have no effect
on this calculation. Check the sampling of the TT field and the screen
before interpreting very tight spots or beams near grazing exit.

### Controls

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
* Choose **Forward** (D₀) or **Diffracted** (Dₕ) and intensity |D|²,
  amplitude |D| or phase arg D. Switching quantities reuses the selected
  complex field. Switching beams recomputes it. Phase excludes the plane-wave
  carrier and uses the cyclic Twilight colormap from −π to π radians.
  Phase is hidden at or below 10⁻⁸ of peak intensity. A rapid phase change
  can still exceed the spatial sampling of a bright, smooth intensity map.
* Intensity and amplitude default to Turbo, relative to the peak. Log scale
  displays four decades of the selected quantity. With it disabled the
  colors follow the amplitude. Switching geometry selects an initial
  rocking offset and asymmetry while keeping all three crystal dimensions.
* The **Exit** curve shares the map's horizontal coordinate. For a rotated
  section, Δs measures distance parallel to its intersection with the
  entrance face, with the same sign convention as ΔY at zero rotation.
  The origin at each depth is the closest point on that line to the beam
  entry. Hover or touch either plot for the exit value and the corresponding
  ΔX and ΔY on the selected face. Intensity and amplitude profiles use
  their own peak. Phase profiles break at wraps. Values come from the
  rear face for the Laue fan and forward beams, and the entrance face for
  Bragg diffraction. No flux correction is applied.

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
curve retain the full tangent slab. The default section solver propagates
one diffraction plane at a time. Neither solver imposes side apertures.

JavaScript performs structure factor, compliance, entrance chirp and angular
preparation in double precision. The WebGPU shader evolves 2048 transverse
modes across 256 intervals in FP32. It uses the constant midpoint transfer
matrix with the first gradient correction, subdividing for strong coupling
or strain. Bragg uses rear-face admittance and forward reconstruction.
Laue starts at the entrance. Its Fourier window follows the midpoint of
the two characteristics to preserve sampling across oblique fans. Depth
rows are transformed by an inverse FFT.
The solver restores the TT envelope phase, including the entrance chirp,
the diffracted displacement phase and the point-source frequency shift.

For zero σ the FFT uses a constant spectrum with a smooth taper in the last quarter of
the band. The band is centred on the midpoint of the detuning sweep.
For unresolved Bragg sweeps it covers the entrance condition instead.
This shift only changes a phase in the
infinite-bandwidth impulse response. A finite FFT window can introduce
ringing and periodic images, particularly in Bragg tails. A warning flags
an insufficient spectral width for a Gaussian or a point-source detuning
sweep. Very strong bends can exceed the limit of 192 substeps per interval.
The map and 3D cutaway share the same complex WebGPU buffer. The timer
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
evaluates their interference with relative phase u, restores transport phase and absorption
on both sides and samples each half more finely toward its edge.
The plot, hover readout and cutaway use this same nonuniform grid.

This path applies when an otherwise undersampled Laue impulse has
0 < |g| T²/4 ≤ 32768, Re(BH) < 0, |BH/g| ≤ 4 and |Im(BH/g)| < 0.1,
with polarization included in the couplings. These are numerical limits
of this basis. Other cases retain the FFT and its resolution warning.
Finite-width beams and forward fields always use the FFT.

### Coherent volume model

For the two-beam tangent slab let s follow the diffraction plane along
the entrance face. Let r be the perpendicular surface coordinate after
subtracting the common transverse drift w z. At a given r the usual
entrance chirp still removes the s dependence of the coupling. The
deviation parameter gains the term −r ∂ᵣ Lₕ Φ, where Φ = H·u and Lₕ
is the diffracted transport derivative per unit inward depth.
Both output phases are restored. The implementation expands their
quadratic polynomials about the moving window centre in FP64 before
evaluating them on the GPU.

In Laue mode each SGE interval is bracketed by two transverse Fresnel
half steps on the physical complex amplitudes. The transverse dispersion
is −(1+w²) qᵣ²/(2 k γ) with γ the signed inward direction cosine of each
wave. This is a paraxial extension in r only. Meridional second derivatives
and mixed derivatives are omitted. In Bragg mode, when Φ is independent
of r, both Fourier coordinates separate and the same dispersion is included
in the two diagonal terms of the stable rear-to-front solve. For a Bragg
plate with transversely varying strain the viewer displays **3D · TT only**.
That case retains the transverse variation of the complex wavefront but
omits Fresnel propagation between neighbouring sections.

The selected complex envelope occupies 64.5 MiB, with 129 depth planes
and 512 × 128 (Laue) or 1024 × 64 (Bragg) points per plane. The grids
are periodic. Check resolution and possible wrapping for strong bends,
grazing directions and very small beams. The resolution warning is an
estimate, not a convergence test.

## Checks

```sh
python -m unittest -v tests.gui.test_xrtCrystalWeb
python -m tests.gui.benchmark_crystal_beam --repeats 11 --output beam-report.json
```

The browser comparison uses optional Node.js, Playwright and Chrome with
WebGPU. It serves the exported files through Playwright routing under a
nested path, exercises the controls, and compares sampled intensities
against the NumPy FP64 Fourier solver at 17 depths and separately at the
selected exit face. For the two-phase solver the test uses a 90-digit
Kummer series at selected points on both sides of the 5 mm fan.

The coherent benchmark reports separate warm timings for a 2D section,
the 3D field and slice extraction. Rendering is excluded. It checks
complex fields and intensities at the entrance, midpoint and rear face.
The FP64 checks use constant-coefficient angular spectra for flat plates,
the NumPy TT solver for decoupled transverse frequencies or three bent
Bragg sections, and a physical-space split-step calculation with
Richardson extrapolation for general bent Laue beams. Reference runtimes
cover the sampled planes only.
