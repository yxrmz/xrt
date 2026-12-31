# xrtGlow WebGPU prototype

From the root of an xrt source checkout, run

```console
python -m xrt.gui.xrtGlowWeb --open
```

The launcher exports the viewer to `build/glow` and serves it on
[localhost](http://127.0.0.1:8767/). Use `--port 8768` to change the port.
Rebuild after editing the viewer or bundled XML files. Export requires NumPy and SciPy.
For static hosting run
`python -m xrt.gui.xrtGlowWeb --build-only` and serve the **contents** of
`build/glow` under any HTTPS path. The browser needs WebGPU. The application
uses relative URLs and has no external runtime dependencies.

## Commands from Python and JavaScript

The default launcher also runs a command queue on the same loopback port.
Open the viewer in Chrome and look for **HTTP connected** under Beamline.
One tab owns the simulation on each port. Other tabs remain independent.
Use `--no-api` for static serving only. Without a connected viewer there is
no GPU worker, and command submission returns HTTP 503. Keep the active
tab open throughout an acquisition.

The inspector, scans and scripts use the same `modify` messages. An optical
command takes `object_type: "oe"`, a `uuid` from the beamline description
(the XML element identifier, or the node name for mounted assemblies), and
a dictionary of properties. Use **mm, radians and eV**, even where the UI
uses m or mrad. For example, `pitch: 0.003` means 3 mrad. Send display
parameters under `object_type: "scene"`. Each element lists the supported
keys, including outgoing rays by destination index. A display change
preserves the current measurement.

Mounted beamlines also expose a `stages` array. Each entry lists its
supports, axis and properties. Set `position` in the controller unit shown
in `properties.position.unit`, regardless of the display unit selected
under **Stages**. For example, this command
moves one jack in `07_round_tripod.xml`.

```js
await webGlow.command({command: 'modify', object_type: 'stage',
    uuid: 'Downstream', kwargs: {position: 0.75}});
```

| Request | Response |
| --- | --- |
| `GET /api/beamline` | Scene, revision, control state and elements with properties, units, bounds, write access and scene settings |
| `POST /api/commands` | JSON body, HTTP 202 and a command ID once queued |
| `GET /api/results?id=ID&wait=10` | Optional wait up to 30 seconds. HTTP 202 while pending, HTTP 200 on completion. Inspect `status` for `complete` or `error` |
| `GET /api/results` | Latest resolved summary, or HTTP 503 when no measurement is current |
| `GET /api/events` | Server-sent `update` events with state and summaries |

Commands execute in order. A manual edit can supersede a pending
measurement. Disconnecting fails outstanding commands. The queue holds
up to 32 pending commands and retains the last 64 IDs. Use the per-ID
result for scans so subsequent refinement cannot change the measurement.
The loopback API accepts JSON posts and rejects cross-origin browser
requests. It is intended for trusted local clients.

With `BioXAS_Main.xml` selected, try this short DCM scan from Python.

```python
import json
from urllib.request import Request, urlopen

base = "http://127.0.0.1:8767/api/"

def command(name, **fields):
    body = json.dumps(dict(command=name, **fields)).encode()
    request = Request(base + "commands", body, {"Content-Type": "application/json"})
    with urlopen(request, timeout=5) as response:
        key = json.load(response)["id"]
    with urlopen(base + "results?id=" + key + "&wait=30", timeout=35) as response:
        reply = json.load(response)
    if reply["status"] != "complete":
        raise RuntimeError(reply)
    return reply["result"]

command("auto_update", kwargs={"value": 0})
try:
    for energy in (7999, 8000, 8001):
        command("modify", object_type="oe", uuid="SSRL_DCM",
                kwargs={"bragg.energy": energy})
        result = command("run_once", kwargs={"rays": 262144})
        print(energy, result["screen"]["flux"])
finally:
    command("auto_update", kwargs={"value": 1})
```

* With automatic updates enabled, a physical edit resolves after the
  first survey and map measurement. Disable them to stage multiple edits.
  `run_once` applies those edits, measures a fixed number of source rays,
  and pauses. Request a multiple of 16,384 up to 1,048,576 rays. The
  default is 262,144. `flux` is a fraction of launched intensity.
* Include `"histogram": true` in `run_once` kwargs for a copy of the current
  filtered screen map. The `histogram` result has `width`, `height`,
  `x_mm`, `z_mm` and a flat `intensity` array, X fastest, starting at the
  lower X and Z bounds. Ordinary updates transfer only summaries.
* `pause` and `resume` control progressive refinement. `restart` starts
  accumulation again at current settings. `reset` restores the scene.
  Schematic layouts support scene edits only.

### Static sites and Read the Docs

Static exports have no HTTP bridge. The JavaScript interface works in
the viewer and from a same-origin parent page. A Sphinx build can copy
the complete export under `_static/webglow/`. A future example can open
`index.html#BioXAS_Main.xml` in a frame and use the following code after
the frame's load event. Each viewer owns a separate WebGPU simulation.

```js
const viewer = await frame.contentWindow.webGlowReady;
const state = viewer.beamline();
const result = await viewer.command({
    command: 'modify', object_type: 'oe', uuid: 'SSRL_DCM',
    kwargs: {'bragg.energy': 8001}
});
console.log(state.scene, result.screen.flux);
```

In the viewer itself use `await window.webGlowReady` or `window.webGlow`
once initialized. `viewer.results()` returns the latest summary. A
cross-origin GitHub Pages frame can run its own controls, but direct
access from a Read the Docs parent requires a same-origin copy.

## Template URLs

At startup Glow fetches [webglow.json](webglow.json) beside the viewer. Set
`catalog` to a relative path or an absolute URL. The default settings are

```json
{
  "catalog": "./templates/catalog.json",
  "defaultTemplate": "glow_toroid.xml"
}
```

The build copies the original XML files from
[the Qook examples](../../../examples/withRaycing/_QookBeamlines/) and
[the P02 powder diffraction example](../../../examples/withRaycing/15_XRD/P02_PD.xml), then
generates a catalog of their relative paths. Glow resolves the catalog
relative to the configuration and the projects relative to the catalog.
For example, a separately hosted library can publish

```json
{
  "name": "Beamlines",
  "templates": ["BioXAS/Main.xml", "BioXAS/Side.xml"]
}
```

Open **Library**, paste a URL and choose **Load**. **Use default** restores
the configured catalog. The browser remembers a manually loaded library.
The scene selector includes the five bundled kinematic assemblies as a
separate group. Only the selected XML is downloaded.

The dot beside each template describes the viewer's support for it.

| Dot | Meaning |
| --- | --- |
| Green | Ray tracing available. Mounted examples have interactive stages. |
| Amber | Figure errors omitted, or individual source paths available. |
| Blue | Schematic layout only. |
| Gray | Unchecked. Open the file to determine compatibility. |
| Red | The file could not be loaded. The previous scene stays active. |

An optional `compatibility` object in a catalog maps relative XML paths to
`trace`, `idealized`, `paths` or `layout`. For example, use
`"compatibility": {"BioXAS/Main.xml": "trace"}` alongside `templates`.
The viewer replaces the hint with the XML reader's result when opened.
The bundled catalog takes its hints from [compatibility.json](compatibility.json).
The browser tests compare each entry with the reader.

* A direct XML URL opens one project. Public GitHub file links work too.
* A public GitHub repository or folder link such as
  [the example folder](https://github.com/yxrmz/xrt/tree/GlowWebGPU/examples/withRaycing/_QookBeamlines)
  uses the [Git Trees API](https://docs.github.com/en/rest/git/trees) to
  find XML files recursively. Use a commit SHA in place of a branch to
  pin a revision. Public API rate limits apply.
* An HTTP(S) folder URL looks for `catalog.json`, then follows ordinary
  directory listings if available. A static site without listings needs
  a catalog or a direct link. Other hosts must allow
  [cross-origin reads](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS).
* For a link to a specific project, append `?xml=<encoded URL>` or
  `?catalog=<encoded URL>#BioXAS/Main.xml` to the viewer URL. Encode the
  query value with `encodeURIComponent`. Query overrides apply to this
  visit only. Local filesystem paths are outside this URL-based reader.

The browser parses Qook XML as data. It recognizes numeric literals, lists,
tuples, elementary arithmetic, pi, angles with units and auto placement.
It never executes Python imports or scripts.

### Sharing a beamline

Choose **Share** beside **Library** to copy a link to the current template
and its changed settings. If the browser blocks clipboard access, copy the
selected URL from the dialog. The same link works in a documentation iframe.

For a hand-written link, append a fragment to the viewer URL. The `.xml`
extension is optional. You can also use `?template=BioXAS_Main` or
`?name=BioXAS_Main`. WebGlow looks for an exact path first, then accepts
a unique case-insensitive name. Include the folder for duplicate filenames.

| URL suffix | What opens |
| --- | --- |
| `#lens1` | The first lens example with its default XZ′ color axis |
| `#BioXAS_Main?oe.DBHR1.pitch=0.0023&center=DBHR2&zoom=16` | See the beams clearing DBHR2 at a DBHR1 pitch of 2.3 mrad. Append `&over=0` or `&lost=0` to hide either category. |
| `#BioXAS_Main?jj=20&axis=xp` | A square 20 µm JJ opening, colored by source X′ |
| `#glow_toroid?waves=1&waveEnergy=9000` | Compare ray and coherent wave footprints at 9 keV |
| `#BioXAS_Main?jj=2&waves=1&waveEnergy=8000` | Inspect diffraction from a 2 µm square JJ opening |
| `#BioXAS_Main?jj=2&waves=1&waveEnergy=8000&fineWaves=1&waveTolerance=1` | Check every segment against a 1% tolerance |
| `#BioXAS_Main?jj=2&waves=1&kirchhoff=auto` | Repeat with automatic short-gap transport |
| `#canted_undulators?source=undulator02` | The second undulator's beam path |
| `#07_round_tripod?stage.Downstream.position=0.75&scene.Downstream.motion=1` | The downstream jack at 0.75 mm with its travel indicator |
| `#dcm_stages?scene.Bragg_disk.positionUnit=deg&scene.Bragg_disk.motion=1` | The Bragg disk with its travel and position in degrees |
| `#canted_undulators?detector=screen02&oe.undulator02.yaw=0.04` | All sources, with screen02 selected and a 40 mrad yaw on undulator02 |
| `#glow_toroid?oe.mirror.pitch=0.0032&scene.mirror.axes=1&scale=100,1,60` | A 3.2 mrad mirror pitch, local axes and custom X, Y, Z scales |

Named links use the configured catalog even if the reader last opened a
different library. Share includes the library URL for external templates.
Use a public URL without access tokens and pin a revision if the XML must
stay fixed. Following a link leaves the reader's saved library unchanged.

Share stores settings after `#`, including source and detector choices,
editable element values, visibility, color range, smoothing and the beamline
camera. Element keys use `oe.<XML id>.<property>` with the command interface's
units (mm, radians and eV). Scene keys use `scene.<XML id>.<property>`.
Use Share to see the exact keys for a particular template. WebGlow reloads
the XML and starts a fresh calculation. Accumulated histograms, running
scans, detail views and personal theme preferences stay out of the link.

## Wave footprints

Under **Beamline**, select **Zero emittance Kirchhoff (experimental)** and
choose a photon energy in eV. The usual upper limit is 30 keV. For an
undulator illuminating apertures, screens and flat symmetric Laue plates,
the selector also accepts energies up to the source's configured maximum
when the crystal tables cover the band. The viewer runs the ray survey
first and uses its resolved positions, orientations and footprint limits.
Changing the wave controls leaves the geometry and ray acquisition
unchanged. When an automatic position or angle is
unresolved, or a layout has an unsupported element, the checkbox explains
why propagation is unavailable.

At a first aperture parallel to the undulator's transverse plane, the
wave grid covers the intersection of the opening with the source's
angular limits. A zero-emittance beam can occupy a small fraction of the
ray footprint. For apertures downstream of the first illuminated surface, 128
transmitted pilot rays suffice to estimate a wave window. The solver adds
6% on each side, at least four Fresnel lengths and, after another slit,
at least four first-zero diffraction widths. It clips each axis to the
physical opening. A sparse pilot or an opening up to 0.2 mm wide retains
the physical limits on that axis. A slit can therefore transmit a wave
even when the ray plot is empty. Truncating a weak diffracted tail remains
possible. For a missing blade the padded survey sets the numerical
boundary. If the survey is sparse, the ray plot supplies that side of
the window. A round aperture also masks samples outside its radius.
The tooltip identifies cropped windows. The ray plots keep their own ranges.

**Full Kirchhoff** defaults to **All gaps**, integrating every flight
after the incident source field. The selector appears when a gap qualifies
for eikonal transport. Choose **Auto** to allow short-gap transport, or
select a specific pair to require Kirchhoff there while allowing automatic
transport elsewhere. Screens always
observe the preceding wavefront without becoming secondary emitters.

Click **3D**, **Ray footprints** or **Wave footprints** to collapse or
restore each section. The two strips scroll together. Click a footprint to
enlarge it. Hover over a wave plot for the method and center, and over a
screen for approximate widths through its peak. Check the spans below each
plot. The wave source shows angular intensity, and a narrow slit can require
a wider screen window than the ray footprint.

Each wave preview shows √(I / peak) for that surface. In the enlarged
view you can also choose linear or logarithmic intensity. **Grid Δ** compares
two runs with both surface integration orders doubled, keeping screen pixels
fixed. It is half the sum of absolute differences between the two intensity
maps on common nodes, each normalized to unit sum. The tooltip also gives
the relative change in integrated intensity from coarse to fine, including
the upstream transmission. This estimate uses projected surface areas and
trapezoidal weights. An asterisk marks a power change above **Wave
tolerance**. A stable normalized image can accompany substantial changes
in power, particularly at narrow slits.

Click the status beside **Wave footprints** to inspect the first unresolved
segment and a table of checks for every receiving optic. **Wave tolerance**
defaults to 2% and accepts 0.1%, 0.5%, 1%, 2%, 5% and 10% (shared links
use the percentage in `waveTolerance`). Changing it reclassifies the
completed run immediately. Adaptive detector sampling depends on this
target and runs again. The top bar tracks the separate ray survey.

For each Kirchhoff step WebGlow compares the two full paths and three
additional integrations on the same coarse receiver. Each extra integration
uses the finer incoming field, including its accumulated gain, with a
subset of the emitting nodes. These fields go through the same material
response as the original. They never feed the next step.

* **Inherited** compares the original coarse output with the result from
  the finer input restricted to the coarse emitting nodes. Both integrations
  use identical orders. This measures how much the changed input matters
  at this particular receiver.
* **Local** compares that restricted result with the full fine result.
  Both sample the same input field. This includes receiver sampling and
  material response, such as the Laue filter at the receiving plate.
* **X** and **Y / Z** independently refine one emitting dimension from
  the restricted input. X and Y are sagittal and meridional coordinates
  on a mirror or crystal. A slit uses X and Z. These checks keep the
  receiving grid coarse. Joint changes need not equal their sum.
* Each check uses the largest of normalized image change, absolute relative
  power change and 1 − **Overlap²**. Overlap² is the squared normalized
  complex inner product on common nodes with trapezoid weights, including
  both polarizations where tracked. It restores the spatial phase reference
  and ignores an overall phase. Hover over a card for the individual values.

**Converged** means the available refinement passed at this step and
along its incoming path. **Grid limit reached** means a local or combined
check exceeded tolerance at the selected grid pair. **Path** means only
the combination exceeded tolerance. Use **Refine all surfaces** to try a
higher order. The general surface integrator performs one doubling per
run. **Uncertain** marks an inherited change, an unresolved upstream step,
an unavailable comparison or an eikonal gap without a local integral.
An observation screen can fail its own check without passing this flag to
a later optic. The first illuminated grid has a sampling check only.
These differences estimate stability on the selected windows. They cannot
exclude common aliasing, clipping, phase errors between nodes or a bias
shared by both resolutions.

The preview normally compares 49 × 49 with 97 × 97 samples. It doubles the
order along the length of grazing mirrors, and along both axes for mirrors
in simple layouts, for slits immediately after a curved mirror, and for
a grating and the surface just upstream of it.
**Refine all surfaces** raises the minimum comparison to 97 × 97 versus
193 × 193 on every integration surface. The default screen has 129 × 129
sample positions. For consecutive parallel apertures the solver estimates the
quartic phase term k h⁴/(8 D³) for pitch h and separation D. It doubles
each axis independently toward 0.01 rad on the finer grid, up to 769 × 193
nodes. This heuristic helps with the 17 mm gap in CLAESS. Grid Δ and
the power check still matter downstream.

**Adaptive focal plane** separates detector sampling from propagation
after the last curved mirror. It appears when another emitting surface
lies between that mirror and the terminal screen. Try
`#CLAESS?waves=1&fineWaves=1&adaptiveFocus=1&waveEnergy=9001.2`.
Use **After VFM** to choose the downstream comparison independently
of **Refine all surfaces**. Auto uses the usual surface orders. A choice
such as **193 → 385** (`focusGrid=385`) overrides them downstream, subject
to the minimum orders for short gaps. Keep the upstream setting, geometry
and energy unchanged when comparing different downstream grids.

* The comparison through the VFM is unchanged. WebGlow then reuses the
  finer outgoing complex field, its phase reference and gain for both
  downstream paths. Only the downstream surface orders change. The last
  slit tooltip gives Grid Δ. The sample tooltip also gives the squared
  normalized overlap of the two complex fields at the last aperture on
  shared nodes. This overlap is insensitive to an overall phase or scale.
* **Path Δ** compares the two final images at identical receiver positions
  with the same quadrature weights. The full ray-derived window is divided
  into 128 × 128 pixels. Each pixel integrates projected intensity. The
  separate power comparison restores the gain along each path.
* **Pixel Δ** keeps the finer propagated field fixed. It reports the
  largest normalized image change when halving the number of integration
  intervals inside each pixel along X, Z or both. Hover for each change,
  the largest signed power change by magnitude and the coarser path check.
  The adaptive screen uses these diagnostics in place of Ray Δ and a
  point-sampled peak width.
* Both fields share a nested trapezoid grid. Starting at 257 × 257
  positions, the sampler reuses nodes and preferentially doubles the X
  or Z order in 4 × 4 pixel tiles contributing the most error. It targets
  the selected wave tolerance in both shape and power on both paths.
  A star beside Pixel Δ means
  the position budget (1,048,576 per path) or the local limit (256
  intervals per axis per pixel) was reached before meeting that target.
  The comparisons measure stability of pixel integrals in this window.
  Subpixel structure, clipping and upstream errors can remain unresolved.
  Because pixel integrals discard phase, the convergence table uses a
  separate 65 × 65 complex-field probe over the same detector window for
  overlap and local, inherited and directional checks. The image and power
  columns retain the integrated pixel comparisons.

**Ray Δ** estimates the local effect of diffraction on intensity. Starting
with the same coherent field on the preceding optic, it compares Kirchhoff
propagation with geometric transport along the reference rays. It measures
the incident intensity in the next surface's window before applying that
surface's material response. Both estimates are integrated into 16 × 16 bins.
The percentage is half the sum of absolute differences after normalizing
each distribution. The separate ray row can include emittance and energy
spread and does not enter the comparison. Intermediate screens are observers.

Hover over the plot for the emitting surface, the signed difference in
window power relative to the larger estimate, and the change on refinement.
An amber **?** means the comparison is inconclusive. The input or output
Grid Δ, the change in either binned distribution or the change in the power
comparison reached 10%. A small, stable Ray Δ suggests geometric transport
may suffice for the intensity at this scale. Check the power change too.
This test cannot establish that phase errors, fine fringes, or effects
further downstream are negligible.

The WebGPU preview propagates a single coherent front. For an undulator,
xrtSource evaluates the complex horizontal and vertical orbit integrals
directly at the directions of the first surface samples. Each direction
uses the source frame, the selected photon energy and zero energy spread.
This retains the phase reversal of off-axis lobes. No ray histogram or
electron size convolution enters this calculation. Other source models
use a point source with the configured angular distribution, a bending
magnet envelope or a single-pole approximation for a wiggler. The preview
omits electron emittance, spectral averaging, wiggler pole interference
and absolute flux calibration.

The σ + π mode uses two scalar Kirchhoff integrals in a common transverse
frame per flight. At each optic the solver rotates the components into
the local incidence plane, applies the two complex material responses,
then rotates back into the outgoing frame. This assumes a narrow angular
spread about the chief ray on each leg. The displayed intensity is the
sum of the two squared moduli. These layouts use full integration at
every gap. The original coplanar previews use a single σ component.
The integral uses quadratic phase interpolation on uniform surface panels.
The solver estimates the stationary point across each row, then recenters
a local quadratic fit up to three times to capture the nonquadratic path
on wide surfaces separated by short gaps.
For each flight the host subtracts the longitudinal part of each reference
path in double precision. For forward separations the GPU computes the
remaining distance as transverse separation squared divided by the sum
of the full distance and longitudinal separation. This identity retains
the full nonparaxial distance even for short gaps. With materials enabled,
the viewer applies local complex amplitudes and treats a normal plate
as a thin transmission element.

The phase reference follows a specular ray from the source through the
preceding mirrors and crystal planes. Newton iteration adjusts the two
launch angles to hit each grid point. The carrier uses the sum of the
actual flight lengths. Near a caustic the solver may find only one branch
or none. At a miss it continues the nearest solved tangent in the same
column. A fully missed column uses the fallback phase reference. At a
spatial line focus the solver retains curvature along the resolved axis
and uses the tangent plane along the focused axis. The local ray
comparison leaving such a focus is flagged as uncertain.
The tooltip reports the fraction of sampled intensity on these points.
All field samples still enter the diffraction integral. This phase
reference also works in **All gaps** mode.

**Auto** transports the complex envelope between parallel DCM faces.
For two opposed parallel flat mirrors, including the BioXAS DBHR pair,
**Auto** uses eikonal transport if the gap is forward, no focus is crossed
and the projected windows span at least 32 Fresnel lengths (√(λL), with
L the local flight distance). This is a preview heuristic. The viewer
traces back from each exit sample, interpolates the complex envelope and
accounts for clipping, path length and projected beam expansion. It still
applies both mirrors' material responses. A 49 × 49 Kirchhoff check at
transported gaps supplies Ray Δ without feeding that check downstream.
For example, `#BioXAS_Main?jj=2&waves=1&waveEnergy=8000&kirchhoff=all&fineWaves=1`
selects a 2 µm square slit and full integration at 8 keV on the fine grid.
Use `kirchhoff=7` or `kirchhoff=12` for just the DCM or DBHR gap in this
layout. Older `mirrorGap=kirchhoff` links still override mirror pairs.

The preview handles one forward path with rectangular or round apertures, ideal
mirrors including elliptical cylinders, symmetric crystals and screens.
It also supports far-field undulators and single-order plane gratings
with a blaze profile or a constant order efficiency. Near-field undulator orbits, lens stacks,
asymmetric crystals, grids, mounted assemblies and surface figure errors
are among the unsupported cases. Turning off **Apply figure
errors** lets you inspect the ideal optics on otherwise supported layouts.

### Symmetric Laue plates

Try `#P02_PD?source=Undulator01&waves=1`. The preview follows the 60 keV
illumination through LP1 and LP2, past FSM_DCM, to Slit_EH. The full
layout includes the powder experiment. Its source path ends at the
rectangular aperture immediately before the powder sample.

The wave calculation follows the specified hkl, Si(111) in P02_PD.
**Laue diffraction** selects the wave model without realigning the optics.
All three choices resolve the incident complex field into σ and π. The
two spectral models remove the tangent plane and use a zero-padded 2D
FFT. The lattice phase enters the outgoing eikonal in all three cases.
Every free flight uses the full Kirchhoff distance.

* **TT · back face** (default) evaluates the diffracted Takagi–Taupin
  envelope at the physical rear face. For a flat symmetric unstrained
  slab the two waves share the same sagittal drift and dispersion.
  This common propagation factor commutes with the two-beam evolution
  in the diffraction plane. A single constant-coefficient matrix
  exponential therefore gives the same solution as the 3D crystal
  calculator's depth steps. Only the entry taking incident D₀ to exit
  Dₕ is needed. The two 1D spectra and one reusable 2D complex work
  array replace the volume. The field, its phase reference and the
  starting points of the next Kirchhoff integral all move to the back
  face. The model uses first-order meridional transport and paraxial
  sagittal dispersion inside the crystal. It assumes the illuminated
  fan fits on the wafer and within the sampled window.
* **Single surface** (`&laueModel=surface`) applies the original
  finite-thickness plane-wave rocking amplitudes to the angular spectrum
  and emits at the entrance coordinates. Its plotted field and the TT
  field occupy different planes. To compare complex fields at the same
  physical depth, propagate this outgoing field in vacuum to the rear.
* **Pointwise** (`&laueModel=pointwise`) multiplies each entrance field
  sample by the finite-thickness complex σ and π amplitudes at its local
  incident eikonal direction. The flux amplitudes are converted to
  electric fields with the local incident and outgoing surface cosines.
  This skips both FFTs and assumes a single plane wave at each point.
  It omits angular spread within that sample and crystal transport
  between samples. Emission starts at the entrance plane. Grid
  refinement alone cannot detect errors from this approximation.

The example surveys the XML source spectrum before running waves.
For a monochromatic alignment set `Undulator01.shine`'s `fixedEnergy` to
`60000` in a copy of the XML. Changing only the preview photon energy
keeps the existing broadband alignment.

The wave windows follow the projected corners of the coherent beam with
four Fresnel lengths or four first-zero diffraction widths of padding on
each side, whichever is larger. They clip at the mechanical edges. Weak
tails can extend beyond these windows. The ray footprints retain their
own ranges. Compare 97 → 193 nodes per plate axis, or 193 → 385 with
**Refine all surfaces**. Both passes evaluate the same 193 × 193 points
at Slit_EH. Grid Δ there measures changes in the incoming wave calculation.
It does not test the slit observation grid or the window size.

## Element controls and scans

Use the **Center on** crosshair beside any name under **Beamline → Elements**
to bring an off-screen element to the center of the view. It works with the
row collapsed and keeps the beamline orientation, zoom, axis scales and
accumulated histograms. From the caustic view it returns to the beamline.
For a double-crystal monochromator the pivot is the first crystal's optical
origin. Use **View** to select the second crystal separately.

To inspect an optic, click it or its label in the 3D view, or expand its
row in the tree. The inspector uses a subset of xrt's EPICS
property paths. Hover a property to see its path. All edits live in the
current browser session. **Reset** reloads the original settings for this
scene. No EPICS connection or write access to the XML is required.

* Switch the surface, footprint overlay, label, local axes and outgoing
  ray segments independently. Mirror body depth and slit rendering options
  change the drawing only. The footprint plots continue accumulating.
* Change a supported position, blade edge, mirror pitch or radius to
  rerun propagation. Blade positions are signed distances in mm. The
  separate JJ preset controls the full opening in µm and recenters it.
  Calculated positions marked **auto** and mounted optical poses are
  readbacks. Move the supporting stages to change a mounted optic's pose.

### Synchronized ray scans

Choose **Scan…** beside **Beamline** or inside an element or motor.
**+ Parameter** adds a track. All tracks interpolate linearly over the same
2–501 points, including both endpoints. A descending range reverses one
motion. WebGlow checks the ranges before moving, then applies each point's
settings together and updates the mounting chain once.

* For **BioXAS_Main.xml**, the Beamline shortcut starts with DCM energy
  from 7998 to 8002 eV and transmission at Sample. Add a monitor at M2
  Paddle to compare the beam before and after the downstream optics.
* For **07_round_tripod.xml**, both upstream jacks move from −0.05 to
  +0.05 mm. The plot follows global Z at Beam_monitor. Compare it with
  local Z center to see how automatic screen alignment follows the spot.

Each point starts with the same ray sequence per source. **Preview**
uses 16,384 rays. **Fixed** defaults to 262,144. **Adaptive** adds batches
until every selected monitor reaches the requested effective hit count
(sum of weights squared divided by the sum of squared weights) or the ray
limit is reached. Amber points reached the limit with insufficient signal.
Narrow JJ slits can require millions of launches even for a few hits.

Monitors use the current color selection and raw bin intensities, before
Gaussian smoothing. Transmission is visible intensity in the footprint as a
percentage of launched rays. Center and RMS are intensity-weighted estimates
from bin centers in mm. An empty distribution has no center or width and
leaves a gap in the plot. Global screen coordinates include the screen pose.
The command API reports the two local map axes in `center` and `rms` and
the effective count in `effective`. The existing `sigma` is blur in bins.

**Pause** keeps the current scan. **Stop** retains measured points. After
the scan, click a plot or move the point slider to replay all tracks at a
point. **Restore** returns the scanned parameters to their pre-scan values.
Ray refinement resumes at the final setting unless paused. Kirchhoff
calculations wait until the ray scan ends. **CSV** exports the measured
values even after a partial scan.

**Save** downloads a v1 `timeline_recipe` with acquisition options under
`webGlow`. **Load** accepts synchronous, full-length `linspace` and
`constant` tracks for supported properties. For example, load
`_QookBeamlines/BXM_M1_pitch_scan.json` with BioXAS Main. Angles in degrees
are converted to the inspector units. Stage targets use `Stage: <name>`
and values in the motor's own unit. Desktop events, staggered tracks,
movie output and desktop plot targets are outside this subset.

Scan endpoints, plots and CSV columns follow the unit selected for each
stage. Changing units preserves the scan points and the saved recipe.
Steps are uniform in the motor's own unit. On a Bragg disk, equal energy
steps therefore appear at unequal angular intervals.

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
* Drag to orbit, Shift-drag to pan and scroll to zoom from 0.3× to 4096×. Orbiting uses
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
* **Rays** controls all ray lines. **Over** shows paths clearing a mirror
  without reflecting. **Lost** shows the final segment ending on a blade
  or the leading face of a mirror body. A bypass ending on a blade needs
  both switches to show its last segment. These display changes preserve
  the accumulated histograms. Sparse bypasses get extra opacity in 3D.
* Drag a slit, mirror or screen parameter. The first 16,384 rays establish
  the plot ranges and the first 1,024 supply the visible lines. When a
  third crystal or a finite mirror follows two crystals and materials are
  enabled, the viewer draws the full pilot after the second crystal. A fixed
  source sequence makes successive settings comparable. Edits reset the
  statistics. Changing the camera, smoothing or display palette preserves them.
* Pause near the beginning of a run. Compare **Raw**, **Adaptive** and
  **Fixed** on the same counts. Click a footprint to enlarge it. Press
  Escape or use the close button to return. The labels show the plotted spans and
  Gaussian standard deviation in bins. Screen and source axes are X and Z.
  Aperture maps show transmitted rays in X and Z. The mirror map uses
  longitudinal Y horizontally and sagittal X vertically. Each image uses
  its own peak and a square-root intensity scale. When the strip overflows,
  use the arrows, wheel or trackpad to scroll through the plots. The screen
  stays on the right. Hover over a plot for the number of hits, or over its
  dimensions to see the coordinates of its center.
* In an enlarged ray or wave footprint, scroll over the point of interest
  to zoom, drag to pan and double-click to fit the entire map. The crosshair
  reads out local coordinates. The arrow buttons rotate the view by 90°.
  Selecting the other **Horizontal** or **Vertical** coordinate swaps the
  axes. **Reverse** changes the direction of one axis. Units and numeric
  limits follow their coordinate when the axes move.
* **1D histograms** shows the horizontal profile above the image and the
  vertical profile on the right. Heights use linear intensity, normalized
  to each profile's peak. Bars mark the outer half-maximum crossings.
  The corner shows the full widths (FWHM) when there is room. A dash
  means that the full width cannot be measured in the sampled range.
  Each ray profile accepts hits within its own coordinate limits even
  when the other coordinate falls outside the image. Wave profiles
  integrate the sampled intensity across the other coordinate.
* For ray plots, **Color axis** defaults to **Follow scene**, including
  the selected range. Pick a full axis or **Intensity** for this plot
  alone. The histogram above the color bar shows the distribution at
  this element, weighted by transmitted intensity. **Center** is the
  weighted mean and **RMS** is the standard deviation about that mean.
  **FWHM** spans the outer half-height crossings and shows a dash for
  a clipped peak or a single occupied bin. All three use the color-axis
  units. A monochromatic source uses its line energy as the center.
  Intensity-only and monochromatic wave views have no color-axis histogram.
* **Keep accumulating** lets the open ray footprint pass its normal
  quality target. A frozen plot first fills in the launches it missed.
  Once caught up, new batches also refine other unfinished maps.
  **Stop accumulating** or closing the plot restores normal convergence
  and the previous pause setting. Existing samples are retained. The
  sequence limit and RGB overflow protection still apply. This control
  is unavailable during scans.
* **Grid**, **Crosshair** and the intensity scale apply to this view only.
  **Center** and **RMS** describe the full selected ray distribution before
  smoothing, even when zoomed. Changing the view preserves all accumulated
  counts. **Fit** restores both ranges and **Reset view** restores all
  defaults. Each footprint remembers its settings until the scene reloads.
  **PNG** includes the visible histograms, title, ticks and axis labels.
* Check **Caustic** to see two crossing slices in the beamline. **View
  caustic** opens a rotatable view with separate transverse magnification
  and a line marking the screen. Try increasing the sagittal radius or
  moving the screen through the waist. Each slice accepts rays within
  5% of the other coordinate's half-range about the chief ray. Eight
  stratified longitudinal samples per detected ray span 1.25 times the
  distance from the reference plane to the screen. The reference plane is
  the last mirror or lens exit. On an unfocused line it is the last
  aperture or plate, or the source for a direct beam. Each plane uses
  a logarithmic display scale.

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
view keeps its own camera and can center on the mirror or screen. Stages
support centering and local frames. Outgoing beam frames belong to optics.

## Optical elements and mounted beamlines

The traced layouts use Glow's copper aperture, silicon mirror and screen
materials. The toroid has a flat back and walls that follow the optical
face. Its mesh uses the same pitch, roll and radii as the tracing kernel.
The aperture and screen use the XML dimensions. Without screen limits
the pilot footprint determines the size. The source housing is schematic.

Choose **Kinematics** for the KB platform, round tripod, DCM stages,
twin toroids or BioXAS Main. Each opens on the full beamline with equal scale along all
axes. **View assembly** frames the mounted hardware. **Full beamline**
returns to the source-to-screen view. Both share the same running
accumulation, as does **View caustic**.

**Beamline → Stages** shows the mounting hierarchy. Use the plus or minus
button to fold a branch and click a name to open its inspector. A platform
with several supports appears under the first one. **Mounted on** links
lead to all its supports. Click a stage in the viewport to reveal its row,
or use the crosshair beside its name to center the camera on its base.

* Choose a unit beside **Position** for each motor. The number field,
  slider limits and motion label update together. Switching units keeps
  the motor in place and preserves the accumulated histograms.
* Set **Position** with the slider or number field. Each move updates the hardware and
  downstream optical poses and restarts propagation. **Reset** restores the
  exported settings. **Share** includes positions, display units and visibility.
* **Motion** shows the travel range and current setting. **Surface**,
  **Label** and **Local axes** control the stage independently of the
  optics it carries. Display changes preserve the accumulated histograms.
* On the DCM, **Bragg disk** accepts eV, keV or an angle. The angle includes
  the crystal's refraction correction. Higher energies give smaller angles.
  Adjust the X2 translations separately to set the exit beam.
  The geometric source energy distribution remains independent.

The source controls show RMS values for Gaussian distributions and full
widths for uniform ones. The KB source is a point. The round tripod uses
a uniform rectangular source. Both templates use Pt mirror reflectivity.
The DCM stages use two Si(111) Bragg reflections and two slits.
The two branches in `tripod_mirror.xml` share a detector. The default
source illuminates Toroid77 almost exclusively. To see both branches,
set **X′ RMS** and **X′ offset** to **4 mrad** each. To put Toroid33 on
the source axis instead, leave the source at its defaults and set both
**Xstage1** and **Xstage2** to **−30 mm**. **Reset** restores the
XML settings. A plot marked **No hits** has no rays in the current selection.

`assemblies.json` holds source distributions, ordered beam connections,
aperture limits, material presets, local optical parameters,
support relationships, controller settings, assembly transforms and
navigation targets exported from five XML examples in
`examples/withRaycing/21_Kinematics`. To refresh the file, install the
desktop GUI dependencies and run `python -m xrt.gui.xrtGlowWeb.export_assemblies`
from the repository root before rebuilding Web Glow. The exporter
uses Glow's own surface bounds, optical axes, stage centers and `stage_plates`.
The web build resolves the optical materials to coefficient table offsets. No desktop checkout is needed
to serve these beamlines. The viewer estimates automatic screen Z from
the mean local height of pilot hits and repeats the pilot at that position.
This can give a different center from desktop auto-alignment.

## Color and selection

**lens1.xml** and **lens3.xml** open with **xzprime (axial)** in mrad.
All other templates open with **Energy** in eV. **Reset** restores the
template's default axis. For most axes one reference value colors the whole
ray, including its footprints and both caustic slices. Choose source X′,
Z′, X, Z or energy to include all launched rays. Local mirror X or Y requires
a hit on the reference mirror. Lens lines offer exit X and Y,
and unfocused lines offer X and Z at the last aperture or plate.
Screen X or Z follows only rays
that reached the detector back through the system.

**xzprime (axial)** shows the axial divergence √(X′² + Z′²) in mrad for
forward rays. As in `raycing.get_xzprime`, backward rays have a negative sign.
Like Qt Glow, it colors each outgoing segment and footprint using the
beam direction at that surface. All segments share the range measured
across the pilot paths. The 1D histogram and selection percentage describe
the active detector. A selected band applies independently to each segment
and surface. The two caustic slices use the detector's incoming beam.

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

* The build samples bulk materials on each element's scattering-factor
  grid and stores `(n − 1) E²` in `optics.bin`. The browser applies the XML
  density, coating and filter thickness at load time. For Qook crystals
  it uses the reflectivity calculator's catalog, atomic tables and structure
  factors. It samples χ₀, χₕ and χ₋ₕ times E² at the union of the constituent
  energy knots. The GPU interpolates before restoring the wavelength
  dependence. Use energies within the tabulated range.
* Bulk mirrors use Fresnel amplitudes. The Rh coating on Si includes the
  film phase and roughness at both boundaries. The build takes these
  interface functions from the WebGPU reflectivity calculator.
* The parallel diamond filter uses direct transmission through both faces
  and Beer–Lambert attenuation along the refracted path. The exit ray
  follows the incident line. The small lateral shift and internal reflected
  beams are omitted.
* Perfect flat crystals use the calculator's WebGPU Bragg reflection
  solver for both polarizations. An omitted thickness selects the
  semi-infinite limit. Qook can specify a named calculator crystal,
  temperature-dependent `CrystalSi` or a `CrystalFromCell` unit cell.
  A signed cut on a single flat OE tilts the diffracting planes relative
  to the surface. Auto alignment accounts for refraction and the trace
  uses the tangential component of the reciprocal lattice vector for
  each ray's exit direction. The DCM shortcut requires symmetric cuts.
* Flat symmetric rectangular `LauePlate` elements support the **Laue
  reflected** branch of finite perfect crystals. The ray geometry uses
  the surface normal for intersections and the lattice normal for momentum
  transfer. For a fixed `CrystalHarmonics` unit cell, each ray retains
  the order maximizing |rσ| + |rπ| over the specified harmonics (up to 16).
  The wave preview uses the fundamental order. Asymmetric Laue cuts,
  the transmitted branch, bent crystals and powder diffraction are unsupported.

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

Of the 22 bundled Qook XML templates, 19 support full ray tracing, including
`4crystals.xml` and the three independent beams in `canted_undulators.xml`.
The five mounted beamlines use pre-exported scene data.
`glow_toroid.xml` uses a Gaussian geometric source, centred rectangular slit,
ideal specular toroid and screen. Changes to the source width or divergence
preserve the XML's vertical-to-horizontal ratios. The screen follows the
chief ray. The bending magnet and wiggler examples are described below.

All traceable templates compile into the same WebGPU propagation model. It
supports multiple independent sources, rectangular and round apertures, grid apertures and grid beam
stops, flat, bent flat, toroidal and elliptical cylinder mirrors, reflective gratings, parabolic lenses,
intermediate screens and one or more terminal detectors in up to 30 steps. Each DCM reflection occupies
one step. Intermediate screens record footprints and pass the original
beam to the next element. Apertures update their input beam in place.
A shared screen takes up to two disjoint inputs from one source. Arbitrary Qook flows
and absolute flux are outside this ray model. The optional wave preview
has its own limits described under **Wave footprints**.

### Beamline examples

These layouts use fixed alignments from the corresponding Python examples.
Select **Full layout** to inspect a partially supported line, then select
the source path to run through its last supported monitor or the slit
immediately before a powder sample.

| Layout | WebGlow measurement |
| --- | --- |
| `P02_PD.xml` | `#P02_PD?source=Undulator01&waves=1&fineWaves=1` traces through the two 0.2 mm Si Laue plates to Slit_EH at 60 keV. Their nominal horizontal offset is 529.20 mm. The powder sample and the round beamstop remain schematic. |
| `CLAESS.xml` | `#CLAESS?waves=1&waveEnergy=9001.2` traces the Rh stripes, two cold Si(111) crystals, slits and round flange to the sample. The XML uses the 9 keV alignment and 25 mm fixed exit from `08_CLAESS_BL`. The wiggler preview uses a single pole. The final focus remains sensitive to the grid. |
| `FlexPES.xml` | `#FlexPES?waves=1` follows the 80 eV, 30 µm exit-slit setting of `09_Gratings/GratingFlexPES.py`. The grating uses the first-order efficiency interpolated from `efficiency1-LEG.txt` at 80 eV, held fixed at 48.6795%. Both polarizations use its positive square root and the signed groove phase. |
| `SoftiMAX_STXM.xml` | `#SoftiMAX_STXM?source=Softi53&waves=1` stops at FSMFZP, the 280 eV illumination of the zone plate. The 3750-zone plate and its sample are available in the desktop XML ray trace. |
| `BalderDMM.xml` | `#BalderDMM?source=SoleilW50&waves=1` stops at FSMVCM before the Si/W multilayer pair. The Python example `12_Multilayer/traceDMM.py` and desktop XML continue to FSMDCM. For the full crystal beamline use `Balder.xml`. |
| `QWP_convergent.xml` | Layout only. The `05_QWP/07_convergent_LT_slit.py` source is vertically parallel. Its toroid has unspecified physical limits and the diamond plate uses Laue transmission. |

### Beam routing and grating orders

Each operation reads a previously defined global beam by name. A new
global output leaves the input available for another arm. In
`testGrating.xml`, both gratings receive the same source rays. The flat
300 lines/mm grating feeds LGScreen and the curved 1,200 lines/mm grating
feeds SGScreen. Both arms accumulate footprints together. In **Color**,
choose **Detector** to set the caustic, screen and grating color axes,
detected spectrum, flux and initial scan monitor. The last terminal screen is the
default. Switching detectors starts a fresh accumulation with the same
ray sequence.

The GPU draws one order uniformly per ray and grating. A hash of the
launch index and element index reproduces the draw during alignment,
refinement and range replay. The reader accepts a single integer, a list
or tuple, or an integer-valued range such as `np.linspace(-2, 2, 5)`.
The groove density follows the local X or Y polynomial in
`OE.local_g`. The reflected direction follows the geometric ray routine
in desktop xrt, including its square root of the absolute discriminant.
This example uses silicon mirror reflectivity for every order. Clear
**Apply material properties** to see dispersion with unit weights.
For a single order, a constant efficiency such as `[(1, 0.4)]` sets the
transmitted fraction of the incident power in that order. This replaces
the mirror reflectivity in the ray trace. External efficiency tables are
outside this model.

### SoftiMAX CXI

`SoftiMAX_CXI.xml` follows the 280 eV ray configuration in
`14_SoftiMAX/Softi_CXIw2D.py` at nominal focus. The undulator uses
equal-weight sampling with zero electron emittance and energy spread.
The `shine` method's `fixedEnergy` selects 280 eV within the source band.
The −2° beamline azimuth rotates the source, mirrors and default slit axes.
The sample has explicit global axes.

M1 and M3 have effectively infinite meridional radii. The 300 lines/mm
plane grating sends 40% of incident power into first order. The final
Kirkpatrick–Baez pair uses open elliptical cylinders with fixed focal
distances `p` and `q`. The nominal incident direction `pAxis` is a global
vector and defaults to +Y. The GPU evaluates the ellipse and its slope
in the tangent plane at each intersection. The sample's geometric RMS
widths are about 3.4 µm horizontally and 3.1 µm vertically.

Open `#SoftiMAX_CXI?waves=1` to compare the ray and wave images. The
first-order wave calculation uses the triangular profile from the Python
example. The WebGlow attributes `waveBlaze="0.6deg"` and
`waveAntiblaze="89.982deg"` on the grating element specify its two
facets. Keep these attributes when editing the template. The preview
requires constant groove density along local Y and one selected order.
For this grating the signed groove vector is −300 lines/mm and the
xrtReflectivity solver order is −1.

With material properties enabled, the browser uses xrtReflectivity's
symmetric C-method with Fourier orders −25 to +25. It interpolates the
complex amplitudes over the incidence angles, converts from power to
surface-field normalization, and includes the signed groove phase once
in the outgoing optical path. The grating tooltip gives the central σ
and π efficiencies. At 280 eV the σ efficiency is about 38.7%. The
Python CXI reference uses a different solver (RK45, truncation 35) and
gives about 32.2%. This difference affects power even when normalized
images agree. The wave sample has a central FWHM of about 9.6 × 5.8 µm.
The sample window follows the ray survey and can clip diffracted tails.

### 3D alignment

`testAlignment.xml` sends a bending magnet beam through four Si(111)
crystals and two flat mirrors. In **Elements**, change the yaw or roll
of **Crystal1** and watch the centers and pitches of the other crystals
update. The angles shown in the tree are in mrad. Commands use radians.
For an automatically pitched crystal, edit its energy to change the
Bragg setpoint. The reported pitch includes the incoming beam tilt.

For each automatic element, the GPU sums the incoming positions and unit
directions weighted by intensity. WebGlow projects this mean ray onto
the first usable fixed coordinate plane, preserving the fixed center
coordinates. It solves the pitch in the yawed and rolled frame using
raycing's default `RzRyRx` sequence. The next survey uses the new pose.
Turning material weighting off keeps the same alignment for comparison.

The alignment survey uses 16,384 launches by default. With several
automatically pitched crystals, it uses the XML source ray count bounded
to 16,384–262,144 (200,000 for this example). The display pilot and
histograms remain separate from the survey. Default ±1,000 mm flat faces
in the 3D view are drawn around the measured footprint. The original
limits still apply during tracing.

### Apertures and beam stops

In `mask_tests.xml` the first grid passes rays inside any of its nine
openings. The second grid blocks rays inside its nine rectangles and
passes everything else, including rays beyond the outermost cells.
Use **Elements** to change the width and pitch on each axis. Width can
equal the pitch. The cell count on each side of the central cell ranges
from 0 to 32, so `nx=1` and `nz=1` give a 3 × 3 grid.

Rectangular apertures accept a `blades` dictionary or the older
`kind` and `opening` lists. Only defined edges clip rays and appear
in the controls. A lone `bottom` blade, for example, passes every ray
at or above that height. The drawing has finite dimensions and the
pilot rays set the histogram limits on open sides.

### Compound refractive lenses

Open **lens1.xml** for a beryllium stack designed for a 2 m focal distance
at 9 keV. The material table gives 12 lenslets. **lens3.xml** has three
separate lenses spaced 3 mm apart. **Lens section** opens a cutaway at
equal X, Y and Z scales. **Full beamline** restores the previous view.
Neither action disturbs the accumulating histograms. Use **View caustic**
to inspect the waist or clear **Apply material properties** to compare
with straight rays through the same apertures.

The default **xzprime (axial)** color axis shows how the initially
parallel rays change direction at each refracting face. In **lens3.xml**
all six faces have their own divergence values. A stack represented by
one element in **lens1.xml** shows its first and last surfaces.

WebGlow accepts `ParaboloidFlatLens`, `DoubleParaboloidLens`,
`ParabolicCylinderFlatLens` and `DoubleParabolicCylinderLens` normal to the
beamline, including roll around the beam. Either `focus` or `nCRL` may be
a (focal distance in mm, energy in eV) pair. A stack needs a finite
`zmax` for spacing and is limited to 64 lenslets. Each stack occupies two
steps, with footprints on the entrance and exit faces. The GPU traces
every intervening surface, using Snell's law and Fresnel transmission with
the real refractive index and absorption along the actual material path.
The displayed rays connect the two stored footprints across each stack.

Propagation and histogramming run on one WebGPU device. Each footprint has
65,536 bins. A pilot batch sets fixed limits with a margin, using the
projected mirror length for grazing surfaces. If fewer than 128 rays
reach the screen on an aperture line, an additional survey helps size
the downstream maps. Later out-of-range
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
All ten color axes accumulate together. Each bin stores three 32-bit sums
per axis. The five source axes and axial divergence share a hit count.
Mirror and screen axes each share their own count of eligible rays.
Switching axes or clearing a band
uses these cached sums and recolors the retained paths without retracing.
Each axis also has a 256-bin histogram over the full launch sequence.
Each footprint keeps its own 256-bin distributions up to its freeze point.
The inspector sums columns and rows on the GPU before smoothing, adding
the hits that fell outside the other coordinate's range. A private image
tile lets it display a different color axis without changing the atlas
used by the beamline, plot strip or scan monitors.

An exact subrange needs the original ray values. The viewer keeps the
last image visible and replays deterministic ray indices for the selected
band, even while paused. The replay respects each frozen map's cutoff and
leaves unfiltered sums, convergence, launch count and stored paths intact.

Adaptive smoothing uses the effective number N of visible hits in each map.
The GPU computes its Gaussian width in bins before either filter pass as `min(4, 0.45 + 1.6 * (65536 / max(1, N))^0.4)`.

## Bending magnets and wigglers

`toroid_focus.xml` and `toroid_focus_lips.xml` use a 3 GeV bending magnet.
Change the field or angular acceptance to see how the source changes.
The second example rolls the mirror by 180°.

### Reproducible figure errors

Both toroid examples combine 1 nm RMS roughness, a 100 nm Gaussian bump
and 10 nm waviness. `BioXAS_Main_figerr.xml` applies seeded roughness to M1.
Toggle **Apply figure errors** to compare the same source rays with an
ideal surface. Expand the mirror in **Elements** to edit its profile.
**Reset** restores the XML values. Changes to the surface restart the
accumulation. View changes and new batches reuse the same surface.

WebGlow reads `RandomRoughness`, `GaussianBump` and `Waviness` from Qook
XML, following `baseFE` in order. This also works for direct XML URLs.
The browser generates the maps in JavaScript FP64. Roughness uses sfc32
with a decimal 128-bit seed, Gaussian noise, FFT correlation filtering
and height or slope RMS normalization. An absent seed defaults to zero.
The same seed reproduces the WebGlow pattern. NumPy generates a different
realization with the same statistical settings. Pass seeds as strings in
commands to preserve all digits, for example
`{"figureError.baseFE.baseFE.seed":"130611874515324953496543486510706783452"}`
for the toroid's nested roughness layer.

Each layer resamples its base on its own grid. WebGlow fits cubic splines
with the same not-a-knot boundary conditions as desktop xrt and uploads
the coefficients in nm as FP32. WebGPU samples the height during intersection
and uses both derivatives to rotate the reflecting normal. Beyond the map
edges, xrt uses the height and slopes at the nearest edge. This matters for
M1, which extends beyond its roughness grid.

Figure errors are supported on flat, toroidal and bent flat mirrors.
The XML reader limits chains to 32 layers and the total to 4,194,304
grid points. Unsupported profiles, including imported metrology, are
marked as omitted in the viewer.

### Balder

`Balder.xml` follows the 3 GeV wiggler through the diamond filter, the
silicon collimator (VCM), two Si(111) reflections at 102.15 K and 133.15 K,
the beam stop and the SiO₂ focusing mirror (VFM) to the sample. Open
**VCM** in the element tree to change the pitch or meridional radius.
The `BentFlatMirror` surface is flat across X and parabolic along Y.
It is pinned to the blank at ±680 mm, with a 10.056 µm central sag.
Only the polished stripe out to ±670 mm along Y accepts rays.

Balder sets the DCM angle directly in the beamline frame. The incident
beam is already tilted by about 4.4 mrad after the VCM. Balder exposes
the fixed DCM angle in mrad. BioXAS uses an energy setpoint in eV relative
to the incoming direction. Both models trace the gap in the first
crystal's frame and preserve the incoming direction after two parallel
reflections. Each crystal has its own diffraction response.

### BioXAS

Choose **Kinematics → bioxas-main-kinematics.xml** for the mounted
beamline. Its 57 stages include the mirror tripods, Si(220) monochromator,
filter drives and endstation. The wiggler uses desktop Glow's pole dimensions
and gap at the same scale as the supports. The **Detector** menu selects the monitor
before M2, the monitor before the DBHR, the sample or the endstation exit.

The two movable monitors use **PreDBHRScreen_X** and **EndstationExitScreen_X**.
Under **Beamline → Stages**, set **Position** to **0 mm** to insert a
monitor or **50 mm** to withdraw it toward positive X. Each 15 × 10 mm
detector records hits within its face. Rays continue downstream through
the opening or around the frame. Only the 3 mm aluminum rim blocks rays.
Try `#bioxas-main-kinematics?stage.PreDBHRScreen_X.position=5.3&detector=SampleScreen`
to see the rim intercept part of the beam before the DBHR.

Under **Beamline → Stages**, set a filter's **Position** to **0 mm** to
insert it. The following drives are independent.

| Drives | Thickness (µm) | Withdrawn position |
| --- | --- | --- |
| `Diamond700um_Z`, `Diamond50um_Z` | 700, 50 | 12 mm |
| `Al250um_Z`, `Al500um_Z`, `Al1000um_Z`, `Al10000um_Z` | 250, 500, 1000, 10000 | 20 mm |

The default inserts only the 50 µm diamond. The four 10 × 10 mm aluminum
plates sit on 20 mm centers just upstream of the JJ slits. Each of the six
filters shares its vertical drive with a rectangular mask. Its 10 × 10 mm
opening matches the plate. The modeled holder is 34 mm wide, 18 mm high
and 3 mm thick. Its finite `outerLimits` stop rays that hit the rim while
letting the beam pass underneath when the drive is raised.

Web Glow traces each coplanar mask and plate together. With
`overEdge='all'`, rays clearing the holder and both plate faces retain
their incident intensity and leave no footprint on the withdrawn filter.
Rays crossing one face are lost. Rays crossing both receive the plate's attenuation
when **Apply material properties** is enabled. Web Glow traces straight
paths through these normal plates. This assembly supports ray tracing only.

Try `#bioxas-main-kinematics?stage.Diamond700um_Z.position=0&stage.Al250um_Z.position=0&detector=SampleScreen`
to insert both diamonds and the thinnest aluminum filter. To change the
energy, adjust the wiggler energy band and **Bragg disk** independently.
For example, `#bioxas-main-kinematics?energies=19998,20002&stage.Bragg_disk.position=20000&stage.Al10000um_Z.position=0`
puts the 10 mm aluminum plate in the beam at 20 keV.

The separate optical example `BioXAS_Main.xml` follows the 2.9 GeV wiggler through the front-end mask,
diamond filter, white beam slits, M1, CM slits, both Si(220) crystals,
M2 Paddle, M2, PS1, DBHR1, DBHR2 and JJ slits to the sample. The red
and blue magnet blocks use reusable anodized aluminum materials.
Their shapes are schematic. Wiggler period and length come from the XML.
Choose **Source Z′** to inspect the angular distribution and try changing K.

To see how the JJ blades reject unwanted paths, keep **XML opening**
(10 × 0.4 mm), choose **Scan… → Load** and open
[`BXM_DBHR1_pitch_scan.json`](../../../examples/withRaycing/_QookBeamlines/BXM_DBHR1_pitch_scan.json).
This diagnostic sweep moves DBHR1 from 3.5 to 1.9 mrad in 17 steps.
The XML's automatic centers follow the reflected beam at each step.
Replay point 13 (2.3 mrad) and toggle **Over**. Rays that reflect from
DBHR1 alone reach the upper blade. Rays that clear both mirrors reach
the lower blade. Move to point 15 (2.1 mrad) to see some of the upper
bundle pass the slit. The scan plots follow the doubly reflected beam.

The ray solver implements the default `yMax` edge of rectangular mirrors
with finite physical Y limits in the XML. A ray must clear the surface
at both ends within the physical width. Missing only the polished stripe
does not qualify. The 3D display keeps the incident direction, polarization
and intensity across a bypass. From that point on, the path is excluded
from all plots, scan measurements, automatic alignment and wave calculations.
This treatment excludes round mirrors, gratings and crystals.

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
The source retains each cell's horizontal and vertical intensity fractions.
The bending magnet also carries the imaginary cross term with its sign
set by the emission angle. Opposite wiggler poles average that term to zero.
Geometric templates start horizontally polarized.
These grids were tested on the narrow energy bands in the XML.

## Undulators

`canted_undulators.xml` opens with **All sources**. The bending magnet
illuminates **screen03** through the rectangular aperture. The elliptical
undulator feeds **screen02**, and the planar one feeds **screen01**.
**Detector** selects the caustic, screen color coordinates, transmission
and initial scan monitor. Expand either undulator in **Elements** to change its
pitch or yaw. Its auto-centered screen follows that beam. **Beam path**
opens an individual source with its original XML settings.

Each source has its own radiation table, random stream and retained rays.
The header and command ray counts are per source. Flux uses the number
launched by the source feeding that map. The source histograms pool
equal numbers of rays on common axes. The sources have no absolute
brightness weighting or mutual interference. Try **Source X′** to see
the narrow undulator beams near ±43.66 mrad on either side of the
bending magnet's fan. Select one peak to isolate that beam in the scene.

In `4crystals.xml`, the 36 mm undulator with 0.1% RMS
energy spread illuminates two Si(111) crystals at 80 K with cuts of
+0.25 and −0.25 rad, then two α-quartz (102) crystals. The beam travels
toward decreasing Y between the quartz crystals. Compare the three
screen footprints and the transmitted spectrum over the source histogram.

A single undulator with supported downstream optics opens directly in
tracing mode. The XML can specify K, Kx and Ky, field strengths or targetE.
The source controls adjust Ky, Kx, phase and angular acceptance. The
automatic acceptance limits follow the XML. Tapered or custom fields,
filament beams and uniform ray density are unsupported.

The static build includes the xrtSource orbit modules under `source/`.
The WebGPU integral uses compensated phase evaluation and Kahan summation
in FP32. It supports finite-distance fields via R0 and smooth ends via
terminationPeriods. WebGlow samples a midpoint grid of 32 energies and
64 × 64 signed angles, with one energy plane for a monochromatic source.
Electron energy spread uses nine Gauss–Hermite samples. Each cell stores
the horizontal polarization fraction and both parts of the normalized
cross term. The table is reused when only downstream optics change.
The screen flux is relative to launched rays. Narrow bands help resolve
sharp harmonics on this grid. A request exceeding four billion quadrature
evaluations is rejected before dispatch.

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
For each canted undulator, it compares cell probabilities and the complex
polarization cross term against desktop NumPy at 18 grid points. It also
compares combined and isolated ray positions, checks source isolation
by angle and energy, and tests a terminated near-field case and the
final screen of the four-crystal project. A monochromatic test compares
all four bounces with desktop xrt, and a finite Ge(111) wafer exercises
the calculator catalog and asymmetric diffraction across an energy band.
A separate 128-point scan compares σ and π intensities with desktop xrt
at identical input energies and incidence angles for diamond, Rh/Si,
Si(220), carbon, Si, both cryogenic Si(111) crystals and SiO₂.
The Balder test also replays 512 accepted rays from the VCM through the
sample in desktop xrt and compares all five local footprints.
For `testAlignment.xml`, both engines align independently using the same
16,384 source rays and polarizations. The test compares centers, axes,
pitches, individual ray weights and screen positions.
For `testGrating.xml`, the test compares both screens against all five
desktop orders for each shared launch, checks the joint order distribution
and verifies that detector switching preserves the paths.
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
