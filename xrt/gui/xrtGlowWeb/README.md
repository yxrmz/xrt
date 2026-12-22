# xrtGlow WebGPU prototype

From the root of an xrt source checkout, run

```console
python -m xrt.gui.xrtGlowWeb --open
```

The launcher exports the viewer to `build/glow` and serves it on
[localhost](http://127.0.0.1:8767/). Use `--port 8768` to change the port.
Rebuild after editing the sources or XML. For static hosting run
`python -m xrt.gui.xrtGlowWeb --build-only` and serve the **contents** of
`build/glow` under any HTTPS path. The browser needs WebGPU. The application
uses relative URLs and has no external runtime dependencies.

## Try it

* Select a Qook scene from the header. Beamlines, caustics and static
  assemblies open in **Perspective** with a 60° vertical field of view.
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
  its own peak and a square-root intensity scale.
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

## Optical elements and static assemblies

The traced layouts use Glow's copper aperture, silicon mirror and screen
materials. The toroid has a flat back and walls that follow the optical
face. Its mesh uses the same pitch, roll and radii as the tracing kernel.
The aperture and screen use the XML dimensions. Without screen limits
the pilot footprint determines the size. The source housing is schematic.

Choose **Kinematics · static models** in the scene menu to inspect the
KB platform, round tripod, DCM stages or twin toroids. These views show
mounted hardware at the stored stage positions, with equal scale along
all axes. Orbit, pan, zoom and Fit work as in the beamline. No propagation,
actuator controls or remote unmounted components are included in these
views. Switching to a beamline resumes the normal tracing interface.

`assemblies.json` holds the material presets, local optical parameters,
assembly transforms and navigation targets exported from the four XML examples in
`examples/withRaycing/21_Kinematics` at xrt revision `f0c054db`.
To refresh it, run `export_assemblies.py` as a script with that desktop
checkout on `PYTHONPATH` and its GUI dependencies installed. The exporter
uses Glow's own surface bounds, optical axes, stage centers and `stage_plates`.
Beam alignment uses the first downstream consumer with a beam input from
the selected element. Unresolved auto-positioned screens have no alignment.
The web build copies the resulting file. No desktop checkout is needed
to serve the snapshots.

## Color and selection

**xrt** starts on source X′ in mrad. One reference value colors the whole
ray, including its footprints and both caustic slices. Choose source X′,
Z′, X, Z or energy to include all launched rays. Choose local mirror X or
Y, or screen X or Z, to follow reflected rays back through the system.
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
uses all launched rays. Changing the axis or scene clears the band.
Optics edits retain physical bounds that still fit in the new range.

Source position, divergence and normal energy use ±3σ. Geometric distances
on the mirror and screen use the pilot limits. Outliers take the endpoint
hue and enter the outermost histogram bins. A selection extending to the
edge includes that tail. The same hue scale is used for all plots.

Choosing **Energy** opens the geometric source spectrum editor. Use
comma-separated lines in eV with optional relative weights, a flat band
with lower and upper limits, or a normal distribution with center and
RMS width. The example starts with one 9000 eV line. To try three lines,
enter `8995, 9000, 9005` and weights `1, 2, 1`, then **Apply spectrum**.
The editor changes the in-memory source only. The ideal mirror is
achromatic. Energy labels the rays without changing their trajectories.

## Scope

The tracer reads three named layouts from
[the Qook examples](../../../examples/withRaycing/_QookBeamlines/).
`glow_toroid.xml` uses a Gaussian geometric source, centred rectangular slit,
ideal specular toroid and screen. Changes to the source width or divergence
preserve the XML's vertical-to-horizontal ratios. The screen follows the
chief ray. In `toroid_focus.xml` and `toroid_focus_lips.xml`, the bending
magnet is approximated by a Gaussian with a flat energy band between
the XML energy limits. Figure errors are omitted. These
scenes have no slit. The second mirror orientation is rolled 180 degrees.
The exporter handles this specific family of layouts. Arbitrary Qook
flows, material response, absolute flux and coherent phase are outside
this prototype.

Propagation and histogramming run on one WebGPU device. Each footprint has
65,536 bins. The first batch sets fixed limits with a margin, using the
projected mirror length to choose its aspect ratio. Later out-of-range
hits are excluded. The screen percentage is the fraction of launched
rays in the screen map. Refinement processes groups of 65,536 additional
rays up to a fixed budget of 4,194,304. Completion indicates the sampling
budget was reached. It does not measure statistical convergence.

Each selected ray contributes a count and its RGB components to each
bin, using xrt's HSV hue span and saturation of 0.85. The two-pass Gaussian
smooths the sums and count together before display normalization.
The GPU keeps the original counts separately. Changing the axis or band
reuses the pilot and replays the existing deterministic ray indices in
batches, even while paused. This never increments the launch counter or
changes the stored display paths. Switching palettes only resolves the
existing maps. A 256-bin color histogram is read back with the map stats.

Adaptive width uses the previous in-range fraction to estimate
the current count N for each map, starting with the pilot size. Its width
in bins is `min(4, 0.45 + 1.6 * (65536 / max(1, N))^0.4)`.

## Checks

```console
python -m unittest discover -s tests/gui -p test_xrtGlowWeb.py -v
```

The optional browser check uses Node, Playwright and Chrome. It loads a
nested static site, exercises the viewer controls and spectra, verifies
stable display rays and raw counts across selection and recoloring,
compares the smoothed screen with a direct Gaussian
convolution, and checks sample coordinates against the NumPy toroid
height, normal and specular reflection.
