# xrtGlow WebGPU prototype

From the root of an xrt source checkout, run

```console
python -m xrt.gui.xrtGlowWeb --open
```

The launcher exports the viewer to `build/glow` and serves it on
[localhost](http://127.0.0.1:8767/). Use `--port 8768` to change the port.
Rebuild after editing the sources or XML. Export requires NumPy and SciPy.
For static hosting run
`python -m xrt.gui.xrtGlowWeb --build-only` and serve the **contents** of
`build/glow` under any HTTPS path. The browser needs WebGPU. The application
uses relative URLs and has no external runtime dependencies.

## Try it

* Select a Qook scene from the header or append its name to the URL
  as a fragment, for example `#tripod_mirror.xml`. Beamlines, caustics and
  mounted assemblies open in **Perspective** with a 60° vertical field of view.
  Choose **Orthographic** for a view with no foreshortening from distance.
  Switching projection keeps your camera position, scale at the rotation
  center and accumulated histograms.
* Use the sun or moon in the header to switch between light and dark
  themes. Under **Color**, set **Histogram background** to **Dark** or
  **White** independently for the color histogram and all footprint plots.
  Both settings default to dark and are saved in this browser when local
  storage is available. Switching either one preserves the current view,
  ray selection and accumulated statistics.
* Drag to orbit, Shift-drag to pan and scroll to zoom. Orbiting uses
  desktop Glow's rotation sensitivity and keeps the camera at a fixed
  distance all the way to either pole. Double-click or choose **Fit**
  to reframe the scene at the starting angle.
* Adjust X, Y and Z independently under the beamline. Each logarithmic
  slider runs from 1× to 10,000,000×. Type a multiplier and press Enter for
  an exact value. **Lock** keeps the current X:Y:Z ratios when you edit
  any axis. All three stop together at the first scale limit. **Equal**
  sets all three axes to the largest current scale for true proportions. The reset
  arrow restores the scene's default scales. If Lock is on, it keeps
  the new proportions after either action.
  These are camera transforms. The current accumulation, physical footprint
  limits and enlarged caustic view are unaffected.
* Drag a slit, mirror or screen parameter. The first 16,384 rays establish
  the plot ranges and the first 1,024 supply the visible lines. A fixed
  source sequence makes successive settings comparable. Edits reset the
  statistics. Changing the camera, smoothing or display palette preserves them.
* Pause near the beginning of a run. Compare **Raw**, **Adaptive** and
  **Fixed** on the same counts. Click a footprint to enlarge it. Click
  again or press Escape to return. The labels show the plotted spans and
  Gaussian standard deviation in bins. Screen and source axes are X and Z.
  The slit map shows transmitted rays in X and Z. The mirror map uses
  longitudinal Y horizontally and sagittal X vertically. Each image uses
  its own peak and a square-root intensity scale. When the strip overflows,
  use the arrows, wheel or trackpad to scroll through the plots. The screen
  stays on the right. Hover over a plot for the number of hits, or over its
  dimensions to see the coordinates of its center.
* Check **Caustic** to see two crossing slices in the beamline. **View
  caustic** opens a rotatable view with separate transverse magnification
  and a line marking the screen. Try increasing the sagittal radius or
  moving the screen through the waist. Each slice accepts rays within
  5% of the other coordinate's half-range about the chief ray. Eight
  stratified longitudinal samples per reflected ray span the mirror
  centre to 1.25 times the screen distance, excluding points before
  reflection. Each plane uses a logarithmic display scale.

## Centering and orientation

Open **View** or right-click an element, its label or a stage. Choose a
target in the menu to reach hardware hidden behind other parts. The
**Side**, **Front**, **Top** and **Isometric** buttons set Glow's standard
camera angles. Azimuth and elevation are also editable in degrees.

* **Center here** moves the orbit pivot to the selected center and clears
  pan. It keeps the current coordinate frame, zoom and camera angles.
* **To local** centers on the optical element and uses its local axes.
  For example, select the toroidal mirror, choose **To local**, then
  **Side** to see its tangent horizontal.
* **Align with Y local** and **Align with Y global** point the Y axis
  along the beam to the next element. The first starts from the optic's
  axes, the second from the beamline axes. Try both on a rolled mirror.
  These commands need a known downstream center.
* **Restore global** restores the world axes at the target. **Fit**
  restores the whole scene, its initial angles and global axes.

The viewer applies the coordinate frame before X, Y and Z magnification.
The center follows the target when optical parameters change. The caustic
view keeps its own camera and can center on the mirror or screen. Static
stages support centering. Local and beam frames belong to optical elements.

## Optical elements and mounted beamlines

The traced layouts use Glow's copper aperture, silicon mirror and screen
materials. The toroid has a flat back and walls that follow the optical
face. Its mesh uses the same pitch, roll and radii as the tracing kernel.
The aperture and screen use the XML dimensions. Without screen limits
the pilot footprint determines the size. The source housing is schematic.

Choose **Kinematics** for the KB platform, round tripod, DCM stages or
twin toroids. Each opens on the full beamline with equal scale along all
axes. **View assembly** frames the mounted hardware. **Full beamline**
returns to the source-to-screen view. Both share the same running
accumulation, as does **View caustic**. The stage poses are fixed.

The source controls show RMS values for Gaussian distributions and full
widths for uniform ones. The KB source is a point. The round tripod uses
a uniform rectangular source. Both templates use Pt mirror reflectivity.
The DCM stages use two Si(111) Bragg reflections and two slits.
The two branches in `tripod_mirror.xml` share a detector. The default
source illuminates Toroid77 almost exclusively. To see both branches,
set **X′ RMS** and **X′ offset** to **4 mrad** each. **Reset** restores the
XML settings. A plot marked **No hits** has no rays in the current selection.

`assemblies.json` holds source distributions, ordered beam connections,
aperture limits, material presets, local optical parameters,
assembly transforms and navigation targets exported from the four XML examples in
`examples/withRaycing/21_Kinematics` at xrt revision `f0c054db`.
To refresh it, run `export_assemblies.py` as a script with that desktop
checkout on `PYTHONPATH` and its GUI dependencies installed. The exporter
uses Glow's own surface bounds, optical axes, stage centers and `stage_plates`.
The web build resolves the optical materials to coefficient table offsets. No desktop checkout is needed
to serve these beamlines. The viewer estimates automatic screen Z from
the mean local height of pilot hits and repeats the pilot at that position.
This can give a different center from desktop auto-alignment.

## Color and selection

**xrt** starts on Energy in eV. One reference value colors the whole
ray, including its footprints and both caustic slices. Choose source X′,
Z′, X, Z or energy to include all launched rays. Local mirror X or Y uses
each ray's last successful reflection. Screen X or Z follows only rays
that reached the detector back through the system.
**Intensity** shows the original density palette and amber rays. With no
selection it shows the full beam regardless of the reference surface.

On white plots, **xrt** uses the equivalent of the plotter's
`negative=True` and `invertColorMap=True` together. Weak signals fade to
white while the hue for a given axis value stays the same. **Intensity**
uses white at zero and keeps its blue-to-red scale. The histogram
background setting leaves the 3D rays, optical surfaces and caustics alone.
In the 3D view, intensity controls the opacity of each footprint. Weak bins
fade into the shaded optical surface or translucent caustic plane, and
empty bins leave that surface unchanged.

Drag over the colored histogram to isolate a band. Drag either edge or
edit the numeric bounds for precise selection. The limits are inclusive.
Use **All** or double-click the histogram to clear the band. The histogram
always describes the unfiltered population for that axis. The percentage
below it uses that population as its denominator. The screen percentage
uses launches through the screen map's own cutoff. Changing the axis or
scene clears the band.
Optics edits retain physical bounds that still fit in the new range.

Source position, divergence and normal energy use ±3σ. Geometric distances
on the mirror and screen use the pilot limits. Outliers take the endpoint
hue and enter the outermost histogram bins. A selection extending to the
edge includes that tail. The same hue scale is used for all plots.

For geometric sources, choosing **Energy** opens the spectrum editor. Use
comma-separated lines in eV with optional relative weights, a flat band
with lower and upper limits, or a normal distribution with center and
RMS width. The example starts with one 9000 eV line. To try three lines,
enter `8995, 9000, 9005` and weights `1, 2, 1`, then **Apply spectrum**.
The editor changes the in-memory source only. Mirrors without an assigned
optical material remain ideal and achromatic.

## Material properties

**Apply material properties** starts enabled for templates with optical
materials. Clear it to compare the same launch sequence and geometry with
unit efficiency. Changing the switch starts a new accumulation. The mesh
finish is independent of the optical material.

* The build samples desktop xrt on each element's own scattering-factor
  grid. It exports `(n − 1) E²` or the three complex crystal susceptibilities
  times E² to `optics.bin`. The GPU interpolates before restoring the
  wavelength dependence. Use energies within the tabulated range.
* Bulk mirrors use Fresnel amplitudes. The Rh coating on Si includes the
  film phase and roughness at both boundaries. The build takes these
  interface functions from the WebGPU reflectivity calculator.
* The parallel diamond filter uses direct transmission through both faces
  and Beer–Lambert attenuation along the refracted path. The exit ray
  follows the incident line. The small lateral shift and internal reflected
  beams are omitted.
* The crystal kernel implements thick, perfect, symmetric Bragg diffraction.
  Each bounce evaluates the σ and π amplitudes at the ray's own energy
  and local incidence angle. The outgoing direction is specular in this
  geometry. Asymmetric cuts, Laue geometry and bent crystals are outside
  this model.

  The calculator computes the Bragg deviation in JavaScript FP64 before
  uploading its scan. Here the ray directions are only available on the
  GPU. The viewer prepares a reference Bragg sine and its residual in
  JavaScript, then uses the ray's energy offset to compute the deviation
  in WGSL. This preserves small differences near the reflection edges.

Rays carry a polarization coherency matrix in the local incidence basis.
Each footprint uses the outgoing intensity. The ray segment starting there
fades with that intensity. The **screen flux** value is the visible sum
of weights inside the screen map divided by the number launched through
its cutoff. Hover over a plot to see flux, geometric hits and effective
hits. On **Energy**, colored bars show source counts. For sources with
a finite bandwidth the overlaid line shows the unfiltered transmitted
spectrum. Each uses its own peak.

## Scope

In addition to the four mounted beamlines, the build reads four layouts from
[the Qook examples](../../../examples/withRaycing/_QookBeamlines/).
`glow_toroid.xml` uses a Gaussian geometric source, centred rectangular slit,
ideal specular toroid and screen. Changes to the source width or divergence
preserve the XML's vertical-to-horizontal ratios. The screen follows the
chief ray. The bending magnet and wiggler examples are described below.

All eight templates compile into the same WebGPU propagation model. It
supports one source, rectangular apertures, flat and toroidal reflectors,
intermediate screens and a terminal detector in up to 16 steps. Each DCM
reflection occupies one step. Intermediate screens record footprints and
pass the original beam to the next element. Apertures update their input
beam in place. Rays outside a finite mask bypass it. A shared screen takes
up to two disjoint inputs. Arbitrary Qook flows, absolute flux and
coherent propagation between elements are outside this prototype.

Propagation and histogramming run on one WebGPU device. Each footprint has
65,536 bins. The first batch sets fixed limits with a margin, using the
projected mirror length to choose its aspect ratio. Later out-of-range
hits are excluded. Each map uses the number of launches that contributed
to its own run as the denominator for its in-range fraction.

## Progressive refinement

Each footprint and each of the two caustic slices freezes independently.
The bar below a footprint shows estimated progress. Hover for the number
of launches, unfiltered hits and stability checks. The header bar averages
progress over all active maps, including both caustics. **Frozen** means
later batches skip histogram updates, smoothing and texture writes for
that map. Rays still propagate through the element to downstream optics.

The stopping rule uses the effective sample size `(Σw)² / Σ(w²)`, which
equals the hit count for equal positive weights. The target is at least
32,768 effective hits and eight effective hits per occupied bin on average.
The GPU also reports the intensity in 256 tiles of 16 × 16 bins.
After at least 16,384 additional effective hits and a 25% increase over the
previous checkpoint, compare the normalized tile distribution of new flux with
the previous cumulative distribution. Two successive comparisons must
have total variation distance at most 0.06. An empty map stays unfinished.
These checks use unfiltered intensities. A narrow color selection can still be
noisy on a frozen map.

**Converged** means all maps passed. At **Ray limit** the unfinished maps
retain their progress. **Continue** extends the run from 2²⁴ launches to
2²⁶ and then 2²⁸ while keeping the frozen maps. A conservative bound on
the largest bin protects the 32-bit RGB sums. **Replay** starts over.

Each selected ray contributes a geometric hit, intensity and weighted RGB
components, using xrt's HSV hue span and saturation of 0.85. The two-pass
Gaussian smooths weighted RGB and intensity together before normalization.
Hit counts stay integral. Weighted maps use FP32 sums for RGB, intensity
and squared intensity.
All nine color axes accumulate together. Each bin stores three 32-bit sums
per axis. The five source axes share a hit count. Mirror and screen axes
each share their own count of eligible rays. For BioXAS_Main the RGB sums
take about 115 MiB of device memory. Switching axes or clearing a band
uses these cached sums and recolors the retained paths without retracing.
Each axis also has a 256-bin histogram over the full launch sequence.

An exact subrange needs the original ray values. The viewer keeps the
last image visible and replays deterministic ray indices for the selected
band, even while paused. The replay respects each frozen map's cutoff and
leaves unfiltered sums, convergence, launch count and stored paths intact.

Adaptive smoothing uses the effective number N of visible hits in each map.
The GPU computes its Gaussian width in bins before either filter pass as `min(4, 0.45 + 1.6 * (65536 / max(1, N))^0.4)`.

## Bending magnets and wigglers

`toroid_focus.xml` and `toroid_focus_lips.xml` use a 3 GeV bending magnet.
Change the field or angular acceptance to see how the source changes.
Figure errors are omitted. The second example rolls the mirror by 180°.

`BioXAS_Main.xml` follows the 2.9 GeV wiggler through the front-end mask,
diamond filter, white beam slits, M1, CM slits, both Si(220) crystals,
M2 Paddle, M2, PS1, DBHR1, DBHR2 and JJ slits to the sample. The red
and blue magnet blocks use reusable anodized aluminum materials.
Their shapes are schematic. Wiggler period and length come from the XML.
Choose **Source Z′** to inspect the angular distribution and try changing K.

Under **JJ slits**, choose 100 × 100 µm or 20 × 20 µm, or enter the full X
and Z openings in µm. **XML opening** restores 10,000 × 400 µm. A link
such as `#BioXAS_Main.xml?jj=20` opens a square 20 µm aperture. The XML
survey keeps alignment fixed while the opening changes. Below 128 pilot
hits, an extra GPU pass estimates sample and caustic ranges using a minimum
survey opening of 20 µm per axis. With fewer than 32 survey hits the XML
ranges serve as a fallback. Only the actual opening contributes to the
histograms. The first 1,024 display rays may all miss a very narrow slit.

Use **View DCM** to look into the crystal gap at equal X, Y and Z scales.
The plot strip scrolls to the two crystal footprints. **Full beamline**
restores the previous camera, scales and plot position. Both views share
the same accumulation.

On reset, the pilot estimates automatic heights and the incident beam
direction from rays reaching each element before clipping there. The first
crystal adds the refraction-corrected Bragg angle at 8000 eV to the incoming
pitch. The second uses the XML offset along the crystal normal. The XML
specifies a 50 µm diamond plate, 30 Å Rh on Si at M1 and M2, Si(220)
at both DCM faces and bulk carbon at both DBHR mirrors. M2 uses the optical
limits because the XML physical width exceeds its sagittal diameter.

The exporter calls `scipy.special.kv` to tabulate K₁⁄₃ and K₂⁄₃. The browser
loads 4,096 pairs of FP32 base-2 logarithms from `bessel.bin` (32 KiB).
`radiation.wgsl` interpolates on a log argument grid from 2⁻¹⁶ to 64.
It evaluates the two polarization components of `BendingMagnet.build_I_map`
and sums their intensities. An on-device cumulative distribution covers
32 energies, 32 absolute horizontal angles and 256 absolute vertical angles.
Rays sample this joint density with random positions within each cell.
Symmetry supplies the signs. The table is reused across downstream edits.
Each ray carries its sampled energy as an offset from the lower band edge.

The launch model follows `shine` for symmetric angular acceptance, zero
electron energy spread and non-filament sampling. It includes electron
size and divergence, bending arc and 1/γ horizontal spread, and the
wiggler's pole-dependent emission positions and diffraction source size.
The source retains each cell's horizontal and vertical intensity fractions
as an incoherent mixture. Geometric templates start horizontally polarized.
These grids were tested on the narrow energy bands in the XML.

## Checks

```console
python -m unittest discover -s tests/gui -p test_xrtGlowWeb.py -v
```

The optional browser check uses Node, Playwright and Chrome. It loads a
nested static site, exercises the viewer controls and spectra, verifies
stable display rays and raw counts across selection and recoloring,
compares the smoothed screen with a direct Gaussian
convolution, and checks sample coordinates against the NumPy toroid
height, normal and specular reflection. It also checks the mounted
beamlines against desktop geometric transmission and spot sizes, tests
both branches of the twin toroids and exercises footprint scrolling.
A separate 128-point scan compares σ and π intensities with desktop xrt
at identical input energies and incidence angles for diamond, Rh/Si,
Si(220) and carbon.
The narrow JJ test checks frozen counts, textures, recoloring cutoffs,
continued sample refinement and extension beyond the first launch limit.
It also checks that switching full color axes requires no replay and restores
the original frozen pixels after switching back.

For a direct comparison with the desktop sources, run

```console
python -m tests.gui.compare_glow_sources comparison.png
```

This optional check launches 262,144 rays per layout in each engine. It
reports the GPU Bessel interpolation error, source standard deviations,
maximum differences between empirical cumulative distributions and BioXAS
geometric acceptance, relative flux and effective sample size at every
step through the sample. It compares the GPU histograms with desktop rays
in state 1 and checks the
unweighted RMS spot widths in X and Z at the sample. The optional PNG
overlays the source histograms.
