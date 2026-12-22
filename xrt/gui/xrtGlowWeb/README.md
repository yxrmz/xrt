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

* Select a Qook scene from the header. Drag to orbit, Shift-drag to pan
  and scroll to zoom. Both views use desktop Glow's rotation sensitivity
  and allow elevation up to either pole. Orbiting keeps the magnification
  fixed. If the beamline extends beyond the viewport, double-click or
  choose **Fit** to reframe it at the starting angle. The housings are
  schematic.
* Adjust X, Y and Z independently under the beamline. Each logarithmic
  slider runs from 1× to 10,000,000×. Type a multiplier and press Enter for
  an exact value. The arrow beside Z restores the scene's default scales.
  These are camera transforms. The current accumulation, physical footprint
  limits and enlarged caustic view are unaffected.
* Drag a slit, mirror or screen parameter. The first 16,384 rays establish
  the plot ranges and the first 1,024 supply the visible lines. A fixed
  source sequence makes successive settings comparable. Edits reset the
  statistics. Changing the camera or smoothing preserves them.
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

## Scope

The export reads three named layouts from
[the Qook examples](../../../examples/withRaycing/_QookBeamlines/).
`glow_toroid.xml` uses a Gaussian geometric source, centred rectangular slit,
ideal specular toroid and screen. Changes to the source width or divergence
preserve the XML's vertical-to-horizontal ratios. The screen follows the
chief ray. In `toroid_focus.xml` and `toroid_focus_lips.xml`, the bending
magnet is approximated by a Gaussian and figure errors are omitted. These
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

A two-pass Gaussian reads the integer histograms into a separate display
texture. Adaptive width uses the previous in-range fraction to estimate
the current count N for each map, starting with the pilot size. Its width
in bins is `min(4, 0.45 + 1.6 * (65536 / max(1, N))^0.4)`. Only bounds,
totals and peaks are read back during normal operation.

## Checks

```console
python -m unittest discover -s tests/gui -p test_xrtGlowWeb.py -v
```

The optional browser check uses Node, Playwright and Chrome. It loads a
nested static site, exercises the viewer controls, verifies stable display
rays and raw counts, compares the smoothed screen with a direct Gaussian
convolution, and checks sample coordinates against the NumPy toroid
height, normal and specular reflection.
