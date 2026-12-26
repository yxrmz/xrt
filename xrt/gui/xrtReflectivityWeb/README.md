# xrtReflectivity for the browser

Choose a mirror, plate, coating, periodic multilayer, flat or bent crystal,
grating or zone plate. Scan photon energy, angle or both. The worker calculates
complex s and p amplitudes locally. Crystals, gratings and zone plates require WebGPU.
Mirrors, plates, coatings and periodic multilayers also have a JavaScript CPU path.

## Try it online

The [calculator](https://yxrmz.github.io/xrt/),
[energy–angle map](https://yxrmz.github.io/xrt/#map) and
[3D surface](https://yxrmz.github.io/xrt/#surface) run in the browser.
On the yxrmz/xrt fork, pushes to `web-reflectivity` trigger the
[Pages workflow](../../../.github/workflows/reflectivity-pages.yml).
It runs the browser reference tests and publishes only the static build.
Pages puts the modules, workers, styles, shaders and tables under
`assets/<commit>/` so a new page cannot reuse an older cached solver.
The public calculator URL stays the same. Reload an open tab after a
deployment to pick up the new release.

The same workflow publishes [WebGlow](https://yxrmz.github.io/xrt/glow/)
under `glow/`, including its generated XML catalog. Try
[BioXAS Main](https://yxrmz.github.io/xrt/glow/#BioXAS_Main.xml). To release
a newer WebGlow build, update the pinned `ref` in the **Check out WebGlow**
step to a tested commit from `GlowWebGPU` and push to `web-reflectivity`.
Only the static viewer is published. Its optional Python command server
runs locally.

The footer links the xrt version to the upstream repository and the short
commit ID to the exact calculator revision on the fork. Local builds use
the checkout's HEAD or show “Local build” when Git metadata is unavailable.
The documentation, PyPI package and MIT license open in separate tabs.

## Share a simulation

Click **Share** beside **Export CSV** to copy a link. If the browser blocks
clipboard access, copy the selected text in the dialog. Opening the link
recalculates the scan locally. The link contains settings, including the
selected sample and zoom. Use CSV to keep the numerical results. The link
records the build ID when available and warns when the receiving calculator
has a different revision. It always runs the installed build.

You can also write a short link by hand. Append a fragment to the calculator
URL and supply only the settings you want to change. For example,

```text
#bent-crystal?geometry=Laue&material=Si&hkl=111&energy=10000&Rm=3&Rs=-8&thicknessMm=0.1&asymmetry=5&rocking=25&sigma=0
#multilayer?top=C&bottom=W&pairs=80&substrate=Si&mode=map
#blazed-grating?density=600&order=-1&blaze=1.5&antiblaze=6&energy=1000
#zone-plate?axis=radius&zoneMode=whole&outerWidth=30&energy=1000
```

Supported fragment names are `mirror`, `coated-mirror`, `multilayer`, `plate`,
`coated-plate`, `multilayer-plate`, `flat-crystal`, `bent-crystal`,
`laminar-grating`, `blazed-grating`, `multilayer-grating` and `zone-plate`.
The original short view links such as `#map` and `#volume` still work.

* `mode=curve` uses `axis`, `start`, `stop` and `points`. An angle scan
  accepts fixed `energy` in eV. An energy scan accepts fixed `angle` in degrees
  or `auto` for crystals. Give the scanned coordinate to select the nearest
  sample, e.g. `rocking=25` for a crystal angle scan or `energy=9200` for an
  energy scan. `probe` also accepts a value along the scan axis.
* `mode=map` and `mode=surface` use `emin`, `emax`, `amin`, `amax`, `columns`
  and `rows`. Select the probe with `energy` and `angle` (crystals use
  `rocking`). All grazing angles are degrees and Bragg offsets are µrad.
  `displayUnit` changes only the display, keeping the original precision.
* Use `geometry=Bragg` or `geometry=Laue` for reflection and e.g.
  `geometry=Laue+transmitted` for transmission. `Rm` and `Rs` are signed
  radii in metres or `inf`. `asymmetry` and `rotation` are degrees.
  Crystal and plate thickness uses `thicknessMm` in mm or `thickness` in µm.
  Layer widths and groove depths use nm. `density` for gratings is lines/mm.
* Choose `view=none`, `view=field` or, for crystals, `view=volume`.
  `sigma`, `entryX`, `entry` (Y), `sizeX` and `sizeY` use µm. The opt-in
  coherent viewer retains `?beam=3d` **before** the fragment.
* `polarization` accepts `s`, `p` or `mean`, with comma-separated combinations
  on curves. `fieldPol` sets the field independently. Checkboxes use 1 or 0.
  For other options, set up the calculator and copy its link as a template.
  Encode values with `URLSearchParams` or Python's `urllib.parse.urlencode`.

## Optional Google Analytics on GitHub Pages

Use a GA4 web stream for [the calculator](https://yxrmz.github.io/xrt/).
In Google Analytics, open **Admin → Data streams → Web** and copy the
[measurement ID](https://support.google.com/analytics/answer/12270356)
starting with `G-`. Turn off enhanced measurement on this stream to
avoid counting view switches as new page views and recording form events.

The fork's Pages workflow passes the public `GA_MEASUREMENT_ID` to the
build step. The ID appears in the published HTML. Set it to an empty
string in the workflow to disable analytics on the next deployment.
The local build command below omits the tag. Even a configured build
only offers analytics at `https://yxrmz.github.io/xrt/`.

Visitors can allow or decline Google Analytics cookies and change their
choice using **Analytics settings** in the footer. The calculator remembers
the choice in local storage when available. It loads Google's tag only
after opt-in. The tag configuration uses the calculator URL without query
parameters or fragments and the referring site's origin. It disables
advertising features and does not pass scan inputs or results to Google.
Check **Reports → Realtime** in GA4 after allowing analytics on the live site.

## Run locally

From the root of an xrt checkout with the Python dependencies installed, run

```sh
python -m xrt.gui.xrtReflectivityWeb
python -m http.server 8765 --bind 127.0.0.1 --directory build/reflectivity
```

Open [the calculator](http://127.0.0.1:8765/). Rebuild and reload after
changing the source, tables or shaders. The build accepts an optional output
directory. Its contents can also be served unchanged at a subpath on a static
HTTPS host such as GitHub Pages. Use HTTP on localhost or HTTPS for deployment.
Opening the HTML directly from disk prevents module and worker loading.

The browser fetches only static assets. Python exports the material presets,
physical constants and per-element scattering tables from xrt at build time.
It also exports elastic matrices and geometry-specific Fourier projections.
No Python, npm, external CDN or calculation service is required at runtime.

## Calculation

The material menus group presets into **Elements** and **Compounds**.
Select **Au — Gold** to see **Au** in the schematic, plot subtitle and
field map. Presets with the same formula, such as **SiO₂ — Quartz** and
**SiO₂ — Silica**, retain their own editable default densities.

Use **Angle unit** beside **1D scan** and **2D map** to switch between
degrees, mrad, µrad, mdeg and arcsec. The limits, fixed grazing angle,
sliders, readouts and CSV coordinates follow your selection. Changing
units preserves the scan, zoom and probe. The calculator remembers
separate choices for grazing angles and Bragg offsets during the session.
Optic geometry and complex amplitude phase stay in degrees.

- A module worker loads the selected elements on demand and caches the data.
  JavaScript uses FP64 for linear interpolation, composition, index offsets,
  normal wavevectors and propagation phases. A fixed energy scan evaluates each
  index once. The tabulated precision is that of xrt's original NPZ files.
- The header shows elapsed time and scan progress. The final time includes
  preparation, any shader compilation, calculation and GPU map rendering.
  Changing the plot view alone leaves the scan time unchanged.
- Auto uses WebGPU when an adapter and device are available. The FP32 path
  loads the same `fresnel.wgsl`, `planar.wgsl` and `multilayer.wgsl` files
  as the desktop runner. The build copies them from `backends/raycing/wgpu`.
  Layouts in `materials.js` follow `mywgpu.py`. One coating is represented
  by one pair with a zero-width vacuum top layer, as in `Coated`.
- CPU FP64 runs the Fresnel equations and layer recursion in JavaScript. Auto
  selects it for planar optics when WebGPU is unavailable. Choose a backend explicitly to
  compare curves. Compilation and numerical errors are reported to the user.
- The plot shows intensity or phase in degrees. Select unpolarized intensity
  for the arithmetic mean of the two polarized intensities. Drag horizontally
  to zoom. CSV export includes the entire scan, complex s and p amplitudes,
  intensities, parameters and the backend that produced the data.

### Local field map

**Real-space field** is on by default. Clear the checkbox beside
**Intensity** and **Phase** to hide it. The calculator remembers this
choice as you switch optical systems in the same session.

On a **2D map**, click or tap a cell to place the circular field marker.
The arrow keys move it one sample at a time. Hovering inspects intensity
without moving the marker. The field uses the selected energy and grazing
angle or, for crystals, the Bragg offset at that energy. The field
polarization can be chosen independently. Zooming selects the nearest
new sample, or the central sample if the previous point is outside the
new bounds. Switching to 3D retains the field. Return to 2D to move the marker.

On a **1D scan**, click the curve, use the arrow keys or move the horizontal slider to probe
a sample. The vertical slider changes the fixed energy or grazing angle
and recalculates the spectrum. Change its range under **Settings**.
Clear **Live** to calculate on slider release. Dragging the curve still zooms.

The standing-wave and non-crystal fields run locally in a separate worker. The timer
above the map includes the wait for the worker and canvas drawing. The
spectrum keeps its selected backend. During a drag only the latest pending
position is retained. The map shows the energy and grazing angle of the
displayed result, which can trail the slider on slower devices.

Choose s or p and amplitude, intensity, phase (radians), absorption per nm
or normal flux. Fields are relative to unit incident electric amplitude.
Depth increases into the sample from zero in nm. Hover or touch the
image for a numerical value.

Scroll over the field to zoom around the pointer or drag a rectangle to
select a region. Drag straight up or down to select just a depth band.
For a laterally uniform field, every selection is a depth band.

**Shift-drag** to pan. On a touchscreen, drag with one finger to pan and
pinch with two fingers to zoom. Drag up to follow a multilayer deeper
into the stack. Drag down to see more vacuum above a grating or zone plate.
Panning can move beyond the initial depth range even at the original zoom.
Crystal fields stay within the two faces. Lateral motion stays within
the chosen number of periods or lattice spacings.

The solver recalculates the visible region as you drag, keeping the
configured sample count. Moving either probe slider keeps the view.
Double-click the field or
choose **Reset zoom** to restore the original view. To set exact depth
limits, enter two comma-separated values under **Settings**.

**Interfaces** shows a material strip beside planar fields and labels
inside patterned regions where space permits. Colors match the optic
sketch. Hover or touch a sample to identify vacuum, the substrate or the
layer even when labels are hidden. Pairs are numbered from 1 at the top
of each stack, independently on the land and in the groove.

- In transmission, plates, multilayer gratings and zone plates show the
  full thickness including any support. The automatic view adds at least
  30% of that thickness or 10 nm of vacuum on each side, whichever is
  larger. Zoom or enter depth limits to resolve coatings on thick plates.
- Planar fields use smooth interfaces and omit interface RMS.
  The coherent rear-face option includes the return through the substrate.
- Crystal fields in **Standing wave** mode use two-wave propagation with the scan's asymmetry and
  elastic data. Amplitude, intensity and phase show two lattice spacings
  by default. **Settings → Lattice spacings** accepts 1–8. Absorption and
  normal flux are averaged over one spacing and shown as depth profiles.
- Gratings and zone plates use a local Fourier expansion with independent
  truncation (default ±8), including all retained orders together. A
  scattering matrix propagates both directions through the pattern.
  Blazed profiles use one horizontal slice per four depth samples.
  Gratings and zone plates start with two periods. **Settings → Periods**
  repeats the same cell 1–8 times. For whole-plate spectra,
  choose the illuminated local radius in **Settings**. The centre has
  no finite local period.

For gratings and zone plates, **Settings → Field backend** controls the field
independently of the spectrum. **Auto** selects **WebGPU FP32** and
reports a CPU retry if the GPU fails or cannot fit the requested map.
Selecting a specific backend surfaces errors directly.

- **WebGPU FP32** uploads geometry, material properties and boundary data.
  A binary tree combines neighboring scattering matrices, then propagates
  the incident waves back down the tree. Sample planes split uniform
  slices without moving any physical interfaces. Identical slices share
  one scattering calculation per map, including repeated sections of
  multilayer stacks and uniform zone plate supports. All intermediate
  matrices, wave amplitudes and Fourier coefficients stay on the GPU.
  Only the scalar map and solver status return to the worker for plotting
  and inspection. The first field at a new order count can take longer
  while the browser compiles the compute pipelines.
- **WebGPU + FP64** uses the GPU for slice scattering and Fourier synthesis.
  JavaScript FP64 handles the operators, layer joins and depth propagation.
- **CPU FP64** is the reference. Check optically deep grooves and long
  propagation phases here. Phase near a field zero is particularly sensitive.

The GPU checks for singular solves and inconsistent boundary waves.
To assess convergence of the physical model, increase **Orders ±** and
**Samples** separately. Only blazed gratings refine the staircase geometry
with **Samples**. Laminar and multilayer gratings and zone plates have exact
layer boundaries, so increasing **Samples** refines the plotted grid.
Agreement between backends alone cannot establish that the Fourier
truncation resolves the field.

To compare all three field backends in Chrome with Playwright available to
Node.js, serve the local build and run the optional benchmark from the
repository root. It checks both polarizations at and around the first
cutoff, including all three multilayer presets and zone plates with and
without a support. It measures relative RMS changes on refinement and
reports warm median calculation times without UI rendering.

```sh
node tests/gui/benchmark_field_maps.cjs http://127.0.0.1:8765/
```

### Mirrors and plates

Use **Mirrors and multilayers** for reflection from the front surface or
stack. For transmission select **Plates · transmission**, then choose
**Bulk**, **Coated** or **Multilayer**. The substrate thickness is measured
normal to the surface in mm. Film thicknesses and RMS roughness are in nm.
The initial plate scan uses a 0.1 mm Si substrate at normal incidence
(90° grazing), with zero roughness for added layers.

- **Bulk** follows the direct refracted ray through both interfaces. The
  path length inside the material sets the absorption and optical phase.
  Rays below the critical angle have zero transmitted amplitude.
- **Coated** and **Multilayer** retain interference inside the front stack.
  As in desktop xrtReflectivity, transmission through the substrate is
  single-pass by default. Check **Include rear-face reflections** to include
  coherent returns from the substrate’s rear surface. Use a fine enough scan
  to resolve substrate fringes.

The browser computes both Snell radicands, normal wavevectors and complex
propagation factors in FP64 before uploading them to the shared Fresnel
shaders. The CPU FP64 path accepts the same inputs. Transmission exports
include Ts, Tp, their unpolarized mean and both complex amplitudes.

### Diffraction volume

The experimental coherent beam requires the direct link `?beam=3d#volume`.
Only that mode exposes **Transverse σ**. Move **Depth** and
**Across** to inspect two intersecting field slices. Hover over the
lower map to inspect the complex phase. A transverse width of zero restores
the exit curve. See the [coherent volume model](../xrtCrystalWeb/README.md#coherent-volume-model)
for the transverse diffraction approximation and bent Bragg limitations.

For a Laue beam with both widths positive, **Source (m)** sets the
distance to a coherent point source along the incident beam. Zero keeps
the wavefront flat. **Share** saves this value as `sourceDistance` in
metres, independently of the observation screen distance `rayDistance`.

**Flat crystal** and **Bent crystal** open in **Diffraction volume** mode.
Choose **Standing wave** for the lattice-scale
field and its zoom controls. The two views share the probe and polarization.
Open `#volume`, `#map-volume` or `#surface-volume` to start with bent
Si(111) in Laue geometry. The fragment selects a starting view and does
not save the current scan parameters.

Move the probe on a 1D scan or select a cell on a 2D map. The cutaway
and the TT section use the same complex field buffer. The exit profile
is taken from the rear face except for Bragg diffraction, which exits
through the entrance face. Choose **Forward** or **Diffracted** independently
of the plotted spectrum. Each beam offers intensity |D|², amplitude |D|
and wrapped phase arg D. Changing quantities reuses the current field.
Intensity and amplitude use the map and profile peaks independently,
without the flux correction used for reflectivity. Phase refers to the
TT envelope and spans −π to π radians. It is hidden at or below 10⁻⁸
of peak intensity.

In the 3D viewer, enable **Outgoing rays** to display the local directions
of the selected beam on its exit face. Use **Angular magnification** and
**Propagation distance** to trace the bundle. **Screen** propagates the
complex exit field to that distance and shows the focal spot, sagittal
projection and RMS widths. It also works with the rays hidden.
The [Si(111) example and direction conventions](../xrtCrystalWeb/README.md#outgoing-rays-and-observation-screen) describe
the projection and sampling limits.

**Rocking** changes the angle to the lattice planes. **Beam skew** rotates
the beam around the reciprocal vector H at fixed rocking. **Surface azimuth**
turns the beam and cut crystal together about the wafer normal +Z while
the entry point and both bending axes stay fixed. With zero skew, try
0°, 45° and 90° to move the section from Y through the diagonal to X.
**In-plane** changes the crystal orientation before cutting.

Beam skew and surface azimuth apply only to the diffraction volume.
The spectrum and energy–angle map remain coplanar at zero surface azimuth.
With either rotation active, Δs runs along the intersection of the diffraction
plane with each constant-depth plane. Hover over the map or exit curve
to read both ΔX and ΔY at the exit. Use **Fit field** if the skew section
extends beyond the displayed wafer.

**Beam σ** is the RMS intensity width along the entrance surface. The
initial 3 µm Gaussian has unit peak intensity. Zero gives a unit-area point
excitation with a broad angular spectrum. Move **Entry X** or **Entry Y**
to change the entry position at a fixed incident direction. **Settings**
controls the 500 × 1000 µm lateral dimensions and **Fit field**. Thickness,
asymmetry, elastic data, rotation, signed radii and the scattering table
come from the scan.

Drag **Asymmetry** to change the cut. The slider limits account for the
incidence and exit angles across the full scan. For a bent crystal,
**Meridional** and **Sagittal** control the signed curvatures 1/R in m⁻¹.
The sliders give finer control near zero. Type an exact value in either box.
The corresponding radii in metres appear below. Zero curvature gives an
infinite radius along that axis. Use **Flat crystal** for two flat axes.

With **Live** enabled the section, exit profile and cutaway follow the
sliders. The 1D curve updates as each scan finishes. The full energy–angle
map recalculates on release, preserving the zoom and marker. Clear **Live**
to defer all slider calculations until release.

**Expand** opens the viewer across the browser window. Scan sliders
follow the sampled coordinates, including the current map refinement.
The fixed slider on a 1D scan uses the same range as the calculator.
Edit thickness in µm and signed curvatures in m⁻¹ here. **Back to calculator**
or Escape returns to the selected point and applies all edits together.
For a zoomed map the calculator updates both the base and refined grids. On narrow screens, **Controls** hides the slider panel.

The field is a two-beam, 2D Takagi–Taupin section through a local tangent
slab with constant strain gradient. Wafer edges clip the drawing only.
The viewer loads on demand and uses a separate WebGPU device from the
scan worker. The [standalone viewer](../xrtCrystalWeb/README.md) uses
the same renderer and solvers. For a thick Laue plate, setting σ to zero
can select the [two-phase reconstruction](../xrtCrystalWeb/README.md#thick-laue-point-responses)
of the diffracted field. The **64 probes** label indicates that this path
is active. Finite-width beams retain the Fourier solver.

### Crystals

The orange rays show the selected beam path at a schematic Bragg angle.
The blue arrow H is normal to the selected lattice planes. The dashed
reference for a nonzero asymmetry α is the surface normal in Bragg geometry
and the surface tangent in Laue geometry. The flat crystal inset shows
one plane of the selected family in the direct unit cell. The bent crystal
section shows meridional curvature with exaggerated sag. The radius inset
shows Rm, or Rs when only sagittal bending is specified.

Select a material from the desktop crystal catalogue and enter Miller
indices such as `111`, `1-11` or `2, 2, 0`. Thickness is in mm. The signed
asymmetry α is in degrees. With θ measured from the lattice planes, the
incident grazing angle is θ + α in Bragg geometry and 90° − θ − α in Laue
geometry. Both incident and outgoing directions must remain consistent
with the selected geometry throughout the scan.

Bent crystals use the **Strain-Gradient Expansion (SGE)** for Bragg
reflection and both Laue beams. Flat crystals use the same shader
(`pytte_reduced.wgsl`) at zero strain gradient with the analytical phase
convention. Flat Bragg transmission uses `bragg_transmit.wgsl` with a
scaled denominator. Bent Bragg transmission requires desktop pyTTE.

Bent crystals require elastic data in xrt. Enter meridional and sagittal
radii in metres, including the sign. Use `inf` for an unbent direction.
Rotation about the reciprocal vector is in degrees for anisotropic
crystals. The browser uses the desktop elastic model, including the
in-plane torque rotation convention in `anisotropic_plate_fixed_shape`.
The compliance transformation, strain gradient, surface phase reduction
and flux normalization factors are calculated in FP64.

Rocking curves and maps use Δθ in µrad relative to the Bragg angle at each
energy. Absolute grazing angle scans use degrees. Bragg energy offset
scans hold the incidence at the Bragg condition for the reference photon
energy. Energy and wavelength scans hold the grazing angle fixed. Enter
`auto` to center the Bragg condition at the mean of the endpoint energies.

### Gratings

In the profile sketch, p is the line period and h is the groove depth or
ridge height above the groove floor. Vertical dimensions and ray angles
are schematic. Multilayer gratings show up to five representative pairs
with the selected thickness ratio and relative layer offset. The label
and calculation use the full number of pairs.

Select a single order from −7 through +7 for in-plane incidence.
Negative orders decrease the tangential wave number. A nonpropagating
order has zero efficiency. Thickness and groove depth are in nm.

- For laminar and multilayer gratings, **Land / period** accepts any fraction
  greater than zero and at most one. At one the surface is continuous and
  only order zero propagates. The worker loads precomputed Fourier tables for
  common fractions and computes other tables locally in FP64.
- **Scan basis** defaults to **RFB · Bethe predictor** for laminar gratings
  and **Bethe predictor** for multilayer gratings. The predictor chooses a basis for each ray
  before batching. The status shows the widths used in curves and maps.
  Real-space field maps keep their own **Orders ±** setting.
- For laminar and blazed gratings the predictor starts from the **Reduced
  Fourier Basis (RFB)** with eight explicit orders and two groups of four
  auxiliary fields. Select **RFB 8+4+4** to keep that width fixed.
  Check laminar results with **Adaptive** below 300 eV or 400 lines/mm.
  A converged RFB solution can still have substantial truncation error.
- For multilayer gratings the predictor selects ±7, ±8, ±9, ±11 or ±15
  for reflection and transmission. A width of ±N includes order zero and
  both signs through N. **Fixed ±7** keeps the original 15 orders.
- **Adaptive** is an alternative for laminar and multilayer gratings. The cutoff
  index `r = (1 − cos θ)d/λ` uses the grazing angle θ and period d.
  A positive order m starts carrying power at r = m. The selector also
  uses dielectric contrast relative to the spacing of adjacent orders,
  land fraction, groove depth, the requested order and proximity to
  multilayer Bragg peaks. See `gratingBasis.js`. Weakly coupled rays can
  use ±3 or ±5. Laminar rays may retain the RFB projection or switch
  to symmetric slab matching. Strong VUV coupling can require ±125 or
  ±165 and be very slow. Multilayer scans currently stop at ±15.
  These rules estimate the required width. They cannot guarantee
  convergence, and changing width can cause small steps in a curve.
- Blazed gratings use a bare semi-infinite substrate.
  **Blaze angle** and **Antiblaze** accept
  decimal degrees strictly between 0° and 90°. Optionally link antiblaze
  to 90° minus blaze. **Scan solver** defaults to **RCWA** (rigorous
  coupled-wave analysis) for both curves and energy–angle maps. It starts
  with 17 Fourier orders (−8 through +8) and 96 horizontal slices. **Order**
  selects the outgoing beam. Increase **Fourier orders ±** and **Depth
  slices** separately to check convergence. The real-space map has its own
  resolution controls.
- Each RCWA slice samples the triangular profile at its midpoint. The worker
  prepares the width-dependent Fourier masks once per resolution in FP64.
  The WebGPU multilayer solver propagates each slice with the Padé slab
  solver and shifts the accumulated reflection into the next slice's frame.
  The final phase refers to the groove crest. Both polarizations use the
  same geometry.
- The **C-method** group offers **RFB · Bethe predictor**, **RFB 8+4+4** and
  symmetric ±12, ±16 and ±25 bases. These can be faster for shallow
  profiles. Check steep facets against RCWA. A nearly vertical antiblaze
  can give a smooth but inaccurate C-method curve even in a wide basis.
- Multilayer gratings use sharp interfaces.
  **Etched** leaves bilayers only on the lands of a flat substrate.
  **Coated** deposits the same bilayers on the lands and in the grooves,
  offset by the substrate **Depth**. **Checkerboard** uses equal layer
  thicknesses and shifts the stacks by one layer. Change the top thickness
  to adjust both layers.
- For multilayer gratings, **Base** is the substrate thickness below the
  groove floor. Use `auto` for a semi-infinite substrate in reflection or
  zero thickness in transmission. A finite base in nm works for either
  output beam. Reflection also accepts `inf`.
- The browser retains the WGSL convergence checks, including the conditional
  second Newton pass for the C-method. There is no desktop FP64 or RK45
  retry in the browser. Failed samples leave gaps in curves, appear magenta
  on maps and have `NaN` amplitudes and intensities in CSV.

Each grating kernel uses 64 lanes per ray. On a Galaxy Tab S7 FE, larger
workgroups compiled but returned incorrect fields. The first use of each
solver checks two propagating rays against stored FP64 amplitudes. The
RCWA checks use the field solver at the same width and 96 slices.
If the check fails, the worker tries a more compact layout where available
and caches the first configuration that passes. Symmetric ±16 and ±25
already store both matrix iterates in storage buffers.
**Grating GPU checks** below the scan status shows the earlier failure
when a retry succeeds. If all available layouts fail,
the plot reports the adapter and errors instead of displaying unreliable
data. The check is independent of the selected order, so a physically dark
scan still gives zero efficiency.

### Zone plates

Choose reflected or transmitted output and one order from −7 through +7.
The zone fraction must be strictly between zero and one. A freestanding
plate has no support. Enable **Include support** to set the support material,
density and thickness in nm. Reflection also accepts `inf` for a semi-infinite
support. Normal incidence is 90°.

- **Local** computes complex s and p amplitudes for one zone and gap.
  Use a local period in nm for energy scans, angle scans and maps. At normal
  incidence s is along a zone and p is across it. The stripe is centered.
  Transmission is relative to vacuum propagation through the same distance.
- **Normalized radius** uses the selected photon energy at normal incidence.
  The period at the rim is twice the outer zone width. Line density varies
  linearly with r/R, including the zero-density limit at the center.
- **Whole plate** averages power over azimuth at normal incidence. Radial
  scans show the ring mean and zero inside the central stop. Energy scans
  integrate the ring means over the illuminated area using Gauss–Legendre
  quadrature in (r/R)². The CSV contains efficiency η for each point.

The browser uses the desktop WGSL solver with Fourier truncation 7.
**RFB (auto)** pairs opposite orders at normal incidence and reduces
tilted rays only for weak material phases and small phase spreads away
from cutoff. **Fourier slab** retains all 15 signed modes. The worker
computes vacuum carrier phases, cutoff differences, support admittance
and exit factors in FP64 before FP32 upload. The shader checks outgoing
power and convergence. Failed rays follow the same display rules as gratings.

## Energy–angle maps

Select **2D map** or append `#map` to the URL. The horizontal axis is photon
energy in eV. Grazing angle or Bragg offset increases upwards. The limits specify
the first and last sample centers, with up to 1024 samples per axis.
Choose s, p or unpolarized intensity, or s or p phase. The logarithmic floor
clips the displayed colors only. Magenta indicates a shader error at a cell.

Intensity maps, real-space fields and diffraction volumes default to Turbo.
Use **Colormap** to choose another palette, including Jet. The 2D map,
3D surface and color key share the same selection.
Intensity and phase remember separate choices while the page is open.
Phase maps default to the cyclic xrt phase palette and real-space phase
fields use twilight.

Scroll over the 2D map to zoom around the pointer, or drag a rectangle
to select a region. The existing samples give an immediate preview. After
100 ms without another zoom gesture the calculator recomputes the selected
energy and angle ranges with the original numbers of columns and rows.
The form retains the original scan limits. Double-click in 2D or use
**Reset zoom** in either view to restore the cached full map.

The cursor and arrow keys inspect one sample. CSV export becomes available
when the calculation finishes and includes the displayed grid and its
limits, in ascending angle order with energy varying fastest.

The worker prepares each material once per energy and dispatches batches into
aligned slices of a storage buffer. The map fragment shader reads those
same complex fields and draws into an OffscreenCanvas on the same GPU device.
Changing the polarization, quantity or scale redraws the map without another
solve. Inspection reads one 24-byte result, and CSV export reads the active
buffer. Zoom retains the original buffer and reuses a second one for the
refined grid. Each uses up to 24 MiB at the maximum grid size.
Without WebGPU or OffscreenCanvas, Auto uses JavaScript FP64 and a 2D canvas
for planar optics.

### 3D surface

Select **3D** above a map or append `#surface` to the URL. Drag to rotate,
scroll or pinch to zoom and adjust **Height** to scale the vertical axis.
Double-click or use **Reset view** to restore the camera. With the plot focused,
the arrow keys rotate, + and − zoom, and Home resets the camera.

The surface uses the current 2D grid. To isolate a peak, zoom in 2D and switch
to 3D. The surface updates when the refined grid is ready. The 3D wheel
and **Reset view** control the camera independently. Switch back to
2D for individual cell values. Both views use the same color and height limits.
In phase mode, triangles spanning more than 180° are omitted to avoid drawing
across phase wraps. Camera changes leave the exported samples unchanged.

WebGPU draws a depth-tested strip between each pair of angle rows directly
from the resident buffer. Moving the camera and switching views do not require
another solve or reading the fields back to JavaScript. The CPU fallback uses
the same projection with a software depth buffer.

## Validation

```sh
python -m unittest discover -s tests/gui -p test_xrtReflectivityWeb.py -v
```

The tests check shader identity and use Node.js, if installed, to compare
the JavaScript FP64 calculation against NumPy. The reference cases cover the
Si critical angle, the Si edge in silica, an Au coating, C/W multilayers,
single-pass and coherent transmission, long plate phases,
all four scattering table choices and non-square maps spanning multiple batches.
The diffraction tests compare flat crystal phases with the analytical solution
and check packed browser inputs and phase factors against the desktop runner
for bent crystals, all three grating types and zone plates. These tests run without a GPU.
They also check the modal reference against laminar RK45, laminar RFB
projections against full Fourier solutions, multilayer and zone plate complex
amplitudes against modal matching, and bent crystals against adaptive integration.

### Full diffraction scans

Build and serve the calculator as above. With Chrome and the Node.js
`playwright` package available, run these commands from the checkout.
Use a single BLAS thread per Python worker for the small dense matrices.

```sh
export OPENBLAS_NUM_THREADS=1 MKL_NUM_THREADS=1
python tests/gui/benchmark_diffraction.py reference --workers 6
node tests/gui/benchmark_diffraction.cjs http://127.0.0.1:8765/
python tests/gui/benchmark_diffraction.py refine --workers 6
python tests/gui/benchmark_diffraction.py compare
```

The browser runs the calculator's actual preparation and WebGPU dispatch,
recording solver flags and complex s and p amplitudes before any desktop
retry. The grating scans cover 300–5000 eV at 400, 600 and 1200 lines/mm,
including angle sweeps at 1 and 5 keV, both sides of the +1
cutoff in angle and energy, laminar poles, three patterned multilayer
presets, Bragg peaks, higher orders and tilted and normal zone plates.
Reflection and transmission are checked where supported. The separate
9.82 keV pole stress test is excluded from the operating-range totals.

The FP64 reference matches slab eigenmodes at both faces with symmetric
Fourier orders through ±25. The ±15 sweep and selected ±45 points test
truncation sensitivity. The ±45 checks sample peaks, centers and every
point outside the specified error limits. They do not bound the error
everywhere. The reference uses
the same atomic data as xrt. Flat crystals use the analytical solution.
For bent crystals, SciPy DOP853 integrates the full two-wave system using
the desktop strain and diffraction coefficients.

`build/diffraction-check/summary.csv` has one row per scan. It separates
invalid samples, absolute intensity and complex amplitude errors, wrapped
phase errors where both intensities exceed 10⁻⁶, and reference drift.
The same-basis column compares WebGPU with the corresponding FP64
projection or symmetric width on each ray. For zone plates, ±7 is the full parent
basis. The desktop 4+4 comparison covers s only.

`compare` writes the report and exits nonzero on any invalid sample, absolute
intensity error over 0.001, complex amplitude error over 0.005, same-basis
intensity error over 0.00005 or reference drift over 0.0001. If ±25
and ±45 disagree beyond that threshold, the test rechecks at ±65.
These are diagnostic thresholds. Use `--max-intensity-error` and
`--max-amplitude-error` on both `refine` and `compare` to change the two
comparison limits. Known low-density
and laminar pole failures remain visible. After changing the reference or
material data, move `build/diffraction-check` aside before regenerating.
For shader changes rebuild the site, then repeat the browser, refinement
and comparison steps.

To compare adaptive selection, leave the original browser results in
place and run the following. The timing run alternates the original and
adaptive paths for five warm repetitions each. It includes preparation,
upload, dispatch, queue waits and readback. The first run of each path
is recorded separately and can include compilation.

```sh
node tests/gui/benchmark_diffraction.cjs http://127.0.0.1:8765/ --adaptive
python tests/gui/benchmark_diffraction.py refine --adaptive --workers 6
python tests/gui/benchmark_diffraction.py compare --adaptive
node tests/gui/benchmark_diffraction.cjs http://127.0.0.1:8765/ --timings
```

The adaptive outputs are `adaptive.json`, `adaptive.csv` and `timings.json`.
In the raw output, `sizes` stores the matrix dimension per ray. Even size
16 is the projection. Odd sizes are symmetric Fourier systems.

For independent single-ray configurations, run the following tests. The
first samples a broad range of settings. The second concentrates on
cutoffs, higher orders and multilayer resonances. Add `--seed N` to both
Python commands and append `-N` to the corresponding folder to draw a
fresh sample. `comparison.csv` records the larger of the intensity and
complex amplitude errors divided by their respective tolerances. The
next-width check is an offline diagnostic and does not influence dispatch.

```sh
python tests/gui/benchmark_diffraction.py random
node tests/gui/benchmark_diffraction.cjs http://127.0.0.1:8765/ build/diffraction-check/random --adaptive
python tests/gui/benchmark_diffraction.py check-random
python tests/gui/benchmark_diffraction.py random --stress
node tests/gui/benchmark_diffraction.cjs http://127.0.0.1:8765/ build/diffraction-check/resonances --adaptive
python tests/gui/benchmark_diffraction.py check-random --stress
```

Blazed gratings use a separate full Fourier RK45 reference at ±35 with
±45 spot checks. See `tests/gui/benchmark_blazed.py` for the commands.

### Reduced Fourier Basis (RFB) with a Bethe predictor

The [strong and weak beam criterion](https://doi.org/10.1016/j.ultramic.2015.09.006)
from electron diffraction motivates the predictor. For each ray
it estimates the ratio of the first Fourier
coupling to the adjacent spacing of squared normal wave numbers near
incidence and exit. It also checks the cutoff index `r = (1−cos θ)d/λ`,
the magnitude of the requested order and, for blazed gratings, the
mixed derivative and the extent of the two facet projections.
The thresholds are empirical. No neighbouring rays or trial solves
enter the decision.

The first eight explicit orders are 0 through −7, mirrored when the
requested order is positive. The first expansion adds +1 through +4.
At 16 explicit waves the window is −7 through +8. Subsequent expansions
add two orders at each end. Each projection retains two auxiliary
quartets. For laminar profiles the sources are 0 through −3. For
expanded blazed profiles two sources lie at each edge of the explicit
window. The auxiliary blocks approximate successive orders of mixing
through the discarded waves and are orthogonalized in FP64.

Laminar widths are 8, 12 and 16 plus the eight auxiliaries. Near a
cotangent pole the predictor mode permits up to 256 repeated thin-layer
matches instead of 64, independently of width. The extra matches only
run when the pole check triggers. For blazed gratings the predictor
can also select 20, 24 or 28 explicit orders. The 28+4+4 case uses
39 parent Fourier orders to keep the projected tails short near the
sign split. Other widths use 51 parent orders. The largest **solved**
basis therefore has 36 modes. Expanded facet projections use −80°
rotation with the same trace, correction and seven-step retry tests.
No symmetric solver or CPU fallback is used in this mode.

First generate the binary scan and blazed RK45 references and the two
default random sets above. Use the same BLAS settings. These commands
generate two further stress sets, then compare the predictor and
original 8+4+4 on the same laminar and blazed cases.

```sh
python tests/gui/benchmark_diffraction.py random --stress --seed 1907
python tests/gui/benchmark_diffraction.py random --stress --seed 8293
python tests/gui/benchmark_bethe.py reference
node tests/gui/benchmark_bethe.cjs http://127.0.0.1:8765/ --timings
python tests/gui/benchmark_bethe.py compare
python tests/gui/benchmark_bethe.py refine
python tests/gui/benchmark_bethe.py timings
python tests/gui/benchmark_bethe.py reference --heldout
node tests/gui/benchmark_bethe.cjs http://127.0.0.1:8765/ --heldout
python tests/gui/benchmark_bethe.py compare --heldout
python tests/gui/benchmark_bethe.py reference --fresh
node tests/gui/benchmark_bethe.cjs http://127.0.0.1:8765/ --fresh
python tests/gui/benchmark_bethe.py compare --fresh
```

The `predict-*.csv` files in `build/diffraction-check/bethe/` report
missing samples separately from errors in intensity and complex amplitude.
The absolute tolerances are 0.001 and 0.005 respectively, for both
polarizations. The references use modal FP64 at ±25 for laminar scans,
±45 for individual laminar rays and RK45 at ±35 for blazed profiles.
Refinement rechecks the worst intensity and amplitude errors on each
scan and every predictor error over 80% of either limit.

The 256 random blazed cases reuse the first 64 laminar rays from each
set with new facet angles. Both additional validation suites contain
128 laminar and 128 blazed rays each. The last three commands use
independent seeds 82137 and 82138, with seed 71597 for facet angles.

The timing comparison uses five warm repetitions of 301-point scans
and one timed call per independent random configuration after pipeline
warmup, alternating the execution order. Each call includes material
preparation, uploads, GPU dispatch, queue waits and readback. Random
configurations are submitted individually, so their timing includes
the cost of a separate submission and readback per ray.

### Multilayer grating predictor

For each ray, the predictor estimates the coupling of the incident and
requested beams to orders ±8 through ±15. It takes the root sum of
squares of the binary Fourier coefficients divided by the corresponding
separations of squared normal wave numbers. A second check compares
the refracted incident and exit angles with bilayer Bragg peaks. The
margin accounts for the number of pairs. Near a peak, coated and
checkerboard reflection use at least ±11. Transmission through etched
stacks can accumulate phase error away from a peak, so the selector
also guards against a large cutoff index or strong first harmonic.
These are empirical checks. The worker picks a width before dispatch
and runs the existing multilayer solver once per ray.

Use the binary scan and four random reference sets above. Add
`--stack` to the `benchmark_bethe.py` and `benchmark_bethe.cjs`
commands, including `--heldout` and `--fresh`, for multilayer gratings.
The comparison covers fixed ±7, fixed ±8, Adaptive and the predictor.
It uses independent FP64 modal matching at ±25 for scans and ±45 for
random rays. The refinement step repeats the worst cases at ±45 or ±65.
The following extra check uses 512 new configurations with both beams
for each geometry (seeds 25703 and 25704). Results are written to
`build/diffraction-check/bethe/stack/`.

```sh
python tests/gui/benchmark_bethe.py reference --stack --validation
node tests/gui/benchmark_bethe.cjs http://127.0.0.1:8765/ --stack --validation
python tests/gui/benchmark_bethe.py compare --stack --validation
```

### Laminar operating curves and peak shifts

```sh
python tests/gui/benchmark_grating_trajectories.py prepare
node tests/gui/benchmark_diffraction.cjs http://127.0.0.1:8765/ build/diffraction-check/trajectories
python tests/gui/benchmark_grating_trajectories.py compare
node tests/gui/benchmark_diffraction.cjs http://127.0.0.1:8765/ build/diffraction-check/trajectories --adaptive
python tests/gui/benchmark_grating_trajectories.py compare --adaptive
node tests/gui/benchmark_diffraction.cjs http://127.0.0.1:8765/ build/diffraction-check/trajectories --predict
python tests/gui/benchmark_grating_trajectories.py compare --predict
```

This diagnostic follows the first order of idealized local grating profiles.
It uses the two included angles and Ni groove geometry of the
[BOREAS LEG](https://doi.org/10.1107/S1600577516013461) and representative
[ESM gratings](https://doi.org/10.18429/JACoW-MEDSI2018-FROAMA05) at fixed
nominal cff. It assumes bulk metals, Au and 50% LEG land fraction for ESM,
and central line densities. These calculations test the Fourier basis.
They do not model the complete beamlines or reproduce measured efficiencies.

`trajectories/profiles.csv`, `trajectories/adaptive-profiles.csv` and
`trajectories/predict-profiles.csv` include
the final reference width and its intensity change on refinement. Initial
checks range from ±45 and ±65 to ±165 and ±205. The diagnostic further
widens the reference at rays with large drift. Check drift before
interpreting the VUV results. Three additional 1 eV scans through the
400 lines/mm Au pattern at 3° compare s and p peak and minimum locations.
The diagnostic fails if positions differ by more than 2 eV, or on excessive
profile errors, reference drift or solver failures.
