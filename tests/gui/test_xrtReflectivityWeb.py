"""Exercise the static calculator with xrt reference curves and optional Node.js."""
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

import numpy as np

from xrt.backends.raycing import materials as rm
from xrt.gui.commons.opticalmaterials import medium
from xrt.gui.xrtReflectivityWeb.__main__ import build, SHADERS


def cases():
    """An angle scan over the Si cutoff, absorption edges and a Bragg peak."""
    base = dict(axis='angle', start=.16, stop=.28, fixed=8050., points=513,
                substrate=dict(name='Si', density=2.33), table='Chantler total')
    yield dict(base, optic='mirror')
    yield dict(base, optic='mirror', axis='energy', start=1800., stop=1900.,
               fixed=1.5, table='Henke', substrate=dict(name='SiO2', density=2.2))
    yield dict(base, optic='coated', start=.05, stop=1.2, roughness=.1,
               substrateRms=.2, bottom=dict(name='Au', width=20., density=19.32),
               table='BrCo')
    stack = dict(base, optic='multilayer', pairs=40, roughness=.2,
                 top=dict(name='C', width=3., density=1.7),
                 bottom=dict(name='W', width=2., density=19.3))
    yield dict(stack, start=.05, stop=3., points=2001)
    yield dict(stack, axis='energy', start=200., stop=2000., fixed=4.5,
               table='Chantler', points=8201)
    # Non-square grids cross batch boundaries in the middle of a row.
    grid = dict(axis='map', start=6500., stop=10500., points=193, rows=91,
                angleStart=.12, angleStop=.38)
    yield dict(base, optic='mirror', **grid)
    yield dict(base, optic='coated', roughness=.1, substrateRms=.2,
               bottom=dict(name='Au', width=20., density=19.32), **grid)
    yield dict(stack, **dict(grid, angleStop=2.5))


def reference(case):
    def mat(key):
        layer = case[key]
        return medium(layer['name'], str(layer['density']), case['table'])

    x = np.linspace(case['start'], case['stop'], case['points'])
    if case['axis'] == 'map':
        y = np.linspace(case['angleStart'], case['angleStop'], case['rows'])
        energy, angle = np.tile(x, len(y)), np.repeat(y, len(x))
    elif case['axis'] == 'angle':
        energy, angle = case['fixed'], x
    else:
        energy, angle = x, case['fixed']
    m = mat('substrate')
    if case['optic'] == 'multilayer':
        m = rm.Multilayer(mat('top'), case['top']['width']*10, mat('bottom'),
                          case['bottom']['width']*10, case['pairs'], m,
                          idThickness=case['roughness']*10)
    elif case['optic'] == 'coated':
        m = rm.Coated(substrate=m, coating=mat('bottom'),
                      cThickness=case['bottom']['width']*10,
                      surfaceRoughness=case['roughness']*10,
                      substRoughness=case['substrateRms']*10)
    return np.array(m.get_amplitude(energy, np.sin(np.deg2rad(angle)))[:2])


# Run the production modules directly with local asset reads in place of HTTP.
NODE = """
import {readFile} from 'node:fs/promises';
import {prepare} from './materials.js';
import {cpu} from './cpu.js';
globalThis.fetch = async url => ({ok: true, json: async () => JSON.parse(await readFile(url))});
const catalog = JSON.parse(await readFile('data/catalog.json'));
const cases = JSON.parse(await readFile('cases.json'));
const results = [];
for (const config of cases) {
    const {x, y, batch} = await prepare(catalog, config);
    const total = x.length * (y?.length ?? 1);
    const fields = [];
    for (let start = 0; start < total; start += 512) {
        const input = batch(start, Math.min(512, total - start));
        const data = cpu(input);
        if (input.conjugate) for (let i = 1; i < data.length; i += 2) data[i] *= -1;
        fields.push(...data);
    }
    results.push(fields);
}
console.log(JSON.stringify(results));
"""


SURFACE = """
import assert from 'node:assert/strict';
import {home, cameraFor, drawSoftware} from './surface.js';
import {colors, names} from './palette.js';
assert.ok(names.includes('viridis') && names.includes('twilight'));
assert.notDeepEqual(colors({phase: true}), colors({phase: false}));
for (const colormap of names) {
    const rgba = colors({colormap});
    assert.equal(rgba.length, 256 * 4);
    assert.ok(rgba.every((v, i) => i % 4 !== 3 || v === 255));
}
const crop = {c0:1, c1:3, r0:1, r1:2};
for (const yaw of [0, 25, 90, 135, 180, 270]) {
    const frame = cameraFor({...home(), yaw}, crop, 650, 400, 1);
    assert.deepEqual(frame.crop, [1, 1, 3, 2]);
    const p = frame.projection;
    for (const x of [0,1]) for (const y of [0,1]) for (const z of [0,1]) {
        const dot = i => p[i]*x + p[i+1]*y + p[i+2]*z + p[i+3];
        assert.ok(Math.abs(dot(0)) < 1 && Math.abs(dot(4)) < 1);
        assert.ok(dot(8) > 0 && dot(8) < 1);
    }
    assert.ok(p[6] > 0 && p[10] < 0); // higher values project up and closer
}
globalThis.ImageData = class {
    constructor(w, h) { this.data = new Uint8ClampedArray(w*h*4); }
};
const canvas = {getContext: () => ({putImageData: image => {canvas.pixels = image.data;}})};
const frame = cameraFor(home(), crop, 300, 220, 1);
const grid = new Float32Array(15);
grid.fill(0.99, 6, 9);
grid.fill(0.01, 11, 14);
drawSoftware(canvas, frame, {phase: false}, grid, 5);
assert.ok(canvas.pixels.some(Boolean));
const original = canvas.pixels;
drawSoftware(canvas, frame, {phase: false, colormap: 'inferno'}, grid, 5);
assert.notDeepEqual(canvas.pixels, original);
assert.deepEqual(canvas.pixels.filter((v,i) => i % 4 === 3), original.filter((v,i) => i % 4 === 3));
// Every visible triangle crosses the phase wrap. No artificial ramps.
drawSoftware(canvas, frame, {phase: true}, grid, 5);
assert.ok(!canvas.pixels.some(Boolean));
"""


class TestWebReflectivity(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(folder.cleanup)
        cls.site = Path(folder.name)
        build(cls.site)
        (cls.site / 'package.json').write_text('{"type":"module"}')

    def test_build(self):
        for name in ('fresnel.wgsl', 'planar.wgsl', 'multilayer.wgsl'):
            self.assertEqual((self.site / name).read_bytes(), (SHADERS / name).read_bytes())
        for name in ('index.html', 'app.js', 'worker.js', 'gpu.js', 'style.css',
                     'map.js', 'map.wgsl', 'palette.js', 'colormaps.js', 'surface.js'):
            self.assertTrue((self.site / name).is_file())

    @unittest.skipUnless(shutil.which('node'), 'Requires Node.js for the surface renderer')
    def test_surface(self):
        result = subprocess.run(['node', '--input-type=module'], cwd=self.site,
                                input=SURFACE, capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)

    @unittest.skipUnless(shutil.which('node'), 'Requires Node.js for the JS reference')
    def test_fp64(self):
        params = list(cases())
        (self.site / 'cases.json').write_text(json.dumps(params))
        result = subprocess.run(['node', '--input-type=module'], cwd=self.site,
                                input=NODE, capture_output=True, text=True, timeout=60)
        self.assertEqual(result.returncode, 0, result.stderr)
        curves = json.loads(result.stdout)
        self.assertEqual(len(curves), len(params))
        for case, raw in zip(params, curves):
            with self.subTest(optic=case['optic'], table=case['table'], axis=case['axis']):
                values = np.array(raw).reshape(-1, 4)
                actual = (values[:, ::2] + 1j*values[:, 1::2]).T
                np.testing.assert_allclose(actual, reference(case), atol=2e-10, rtol=0)
