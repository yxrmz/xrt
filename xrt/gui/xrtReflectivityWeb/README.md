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

The footer links the xrt version to the upstream repository and the short
commit ID to the exact calculator revision on the fork. Local builds use
the checkout's HEAD or show “Local build” when Git metadata is unavailable.
The documentation, PyPI package and MIT license open in separate tabs.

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

Select **Real-space field** beside **Intensity** and **Phase**. Open
`#field` for a 1D scan or `#map-field` for an energy–angle map.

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

The field runs locally in a separate worker. The timer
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
For a laterally uniform field, every selection is a depth band. The
solver recalculates the selected region with the configured sample count.
Moving either probe slider keeps the zoom. Double-click the field or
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
- Crystal fields use two-wave propagation with the scan's asymmetry and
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

Bragg reflection and both Laue beams use the shared `pytte_reduced.wgsl`
solver. Flat crystals use zero strain gradient and the analytical phase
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
- Laminar and blazed gratings use bare semi-infinite substrates, truncation
  25 and the 8+4+4 reduced basis. **Blaze angle** and **Antiblaze** accept
  decimal degrees strictly between 0° and 90°. Optionally link antiblaze
  to 90° minus blaze. The worker computes custom geometry in FP64. The
  FP32 solver can lose accuracy when either facet angle exceeds 6°.
- Multilayer gratings use sharp interfaces and Fourier truncation 7.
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
  second Newton pass for blazed gratings. There is no desktop FP64 or RK45
  retry in the browser. Failed samples leave gaps in curves, appear magenta
  on maps and have `NaN` amplitudes and intensities in CSV.

Each grating kernel uses 64 lanes per ray. On a Galaxy Tab S7 FE, larger
workgroups compiled but returned incorrect fields. The first use of each
solver checks two propagating rays against stored NumPy FP64 amplitudes.
If the check fails, the worker tries a compact layout with more matrices
in storage buffers and caches the first configuration that passes.
**Grating GPU checks** below the scan status shows the earlier failure
when a retry succeeds. If both layouts fail,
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
**Reduced (auto)** pairs opposite orders at normal incidence and reduces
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

Use **Colormap** to switch between the original xrt palettes and Matplotlib
colormaps. The 2D map, 3D surface and color key share the same selection.
Intensity and phase remember separate choices while the page is open.
For wrapped phase, try the cyclic xrt phase or twilight palette.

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
