"""Exercise the static calculator with xrt reference curves and optional Node.js."""
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from types import SimpleNamespace
from xml.etree import ElementTree

import numpy as np

from xrt.backends.raycing import materials as rm, mywgpu
from xrt.backends.raycing.materials import crystals, pytte_reduced
from xrt.gui.commons.crystalscan import direction_cosines, parse_hkl
from xrt.backends.raycing.physconsts import CH
from xrt.gui.commons.opticalmaterials import medium, plate_transmission
from xrt.gui.xrtReflectivityWeb.__main__ import build, SHADERS
from xrt.version import __version__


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
    yield from transmission_cases()


def transmission_cases():
    plate = dict(optic='plate', geometry='transmitted', thickness=1e-6,
                 axis='angle', start=.16, stop=.28, fixed=8050., points=515,
                 substrate=dict(name='Si', density=2.33), table='Chantler total')
    yield plate
    yield dict(plate, thickness=.1, axis='energy', start=8000., stop=20000., fixed=90.)
    yield dict(plate, thickness=.1, axis='map', start=8000., stop=20000., points=53,
               rows=17, angleStart=70., angleStop=90.)
    coated = dict(plate, optic='coated', thickness=1.3e-5, start=.05, stop=1.2,
                  roughness=.1, substrateRms=.2, bottom=dict(name='Au', width=20., density=19.32))
    stack = dict(plate, optic='multilayer', thickness=1.3e-5, start=.05, stop=3.,
                 pairs=5, roughness=.2, top=dict(name='C', width=3., density=1.7),
                 bottom=dict(name='W', width=2., density=19.3))
    for rear in (False, True):
        yield dict(coated, rear=rear)
        yield dict(stack, rear=rear)
        yield dict(stack, rear=rear, axis='energy', start=750., stop=1050., fixed=4.5,
                   top=dict(name='C', width=5.25, density=1.7),
                   bottom=dict(name='Cr', width=5.25, density=7.19), roughness=0.)
    yield dict(stack, thickness=.1, axis='map', start=8000., stop=20000.,
               angleStart=80., angleStop=90., points=37, rows=15, pairs=100, roughness=0.)


def diffraction_cases():
    grid = dict(axis='map', start=8049., stop=8051., points=7, rows=5,
                angleStart=-40., angleStop=60., table='Chantler total')
    for geom in ('Bragg reflected', 'Laue reflected', 'Laue transmitted'):
        base = dict(grid, geometry=geom, crystal='Si', hkl='111', thickness=.1)
        yield dict(base, optic='crystal')
        yield dict(base, optic='bent', rm=3., rs=-8.)
    base = dict(grid, start=950., stop=1050., angleStart=2., angleStop=5.,
                density=1200., order=-1, substrate=dict(name='Au', density=19.32))
    yield dict(base, optic='laminar', depth=15., aspect=.5)
    yield dict(base, optic='blazed', blaze=1.5, antiblaze=6)
    yield dict(base, optic='mlGrating', preset='etched', aspect=.3, pairs=40,
               top=dict(name='C', density=1.7, width=3.),
               bottom=dict(name='W', density=19.3, width=2.),
               substrate=dict(name='Si', density=2.33))


def reference(case, gpu=None):
    def mat(key, kind='mirror'):
        layer = case[key]
        return medium(layer['name'], str(layer['density']), case['table'], kind)

    x = np.linspace(case['start'], case['stop'], case['points'])
    if case['axis'] == 'map':
        y = np.linspace(case['angleStart'], case['angleStop'], case['rows'])
        energy, angle = np.tile(x, len(y)), np.repeat(y, len(x))
    elif case['axis'] == 'radius':
        energy, angle = case['fixed'], 90.
    elif case['axis'] in ('angle', 'grazing'):
        energy, angle = case['fixed'], x
    elif case['axis'] == 'energyOffset':
        energy = case['fixed'] + x
    elif case['axis'] == 'wavelength':
        energy, angle = CH/(10*x), case['fixed']
    else:
        energy, angle = x, case['fixed']
    if case['optic'] in ('bent', 'crystal'):
        c = getattr(crystals, case['crystal'])(
            geom=case['geometry'], t=case['thickness'],
            hkl=parse_hkl(case['hkl']), table=case['table'])
        energy = np.broadcast_to(energy, x.shape) if np.ndim(energy) == 0 else energy
        alpha = np.deg2rad(case.get('asymmetry', 0.))
        if case['axis'] in ('energy', 'wavelength', 'grazing'):
            theta = np.deg2rad(90-angle if c.geom.startswith('Laue') else angle) - alpha
            theta = np.broadcast_to(theta, energy.shape)
        elif case['axis'] == 'energyOffset':
            theta = np.full_like(energy, c.get_Bragg_angle(case['fixed']))
        else:
            theta = c.get_Bragg_angle(energy) + angle*1e-6
        args = (energy, *direction_cosines(c.geom, theta, alpha))
        if case['optic'] == 'crystal':
            return np.asarray(c.get_amplitude(*args))
        radii = dict(Ry=(case['rm'] or 0)*1000 or None, Rx=(case['rs'] or 0)*1000 or None,
                     alphaAsym=alpha, inPlaneRotation=np.deg2rad(case.get('rotation', 0.)))
        if gpu:
            return np.asarray(c.get_amplitude_pytte_wgpu(*args, **radii, ucl=gpu))
        return np.asarray(c.get_amplitude_pytte_numpy(*args, **radii))
    if case['optic'] == 'zonePlate':
        support = mat('substrate') if case.get('substrate') else None
        base = case.get('base')
        plate = rm.ZonePlate(mat('zone'), case['height']*10, support,
                             (np.inf if base is None else 10*base) if support else None,
                             geom=case['geometry'], aspect=case['aspect'],
                             reducedSolver=None if case.get('full') else 'auto')
        radial = case['axis'] == 'radius'
        if radial:
            rho = 1e6*x/(2*case['outerWidth'])
        elif case.get('whole'):
            from scipy.special import roots_legendre
            nodes, weights = roots_legendre(case['radialPoints'])
            low = case['stopRatio']**2
            rho = 1e6*np.sqrt(low+(1-low)*(nodes+1)/2)/(2*case['outerWidth'])
            energy, angle = energy[:, None], 90.
        else:
            rho = 1e6/case['period']
        fields = np.asarray(plate.get_amplitude(
            energy, np.sin(np.deg2rad(angle)), rho=rho, order=case['order'], ucl=gpu))
        if not case.get('whole'):
            return fields
        power = np.mean(abs(fields)**2, axis=0)
        return np.where(x < case['stopRatio'], 0, power) if radial else power @ (weights/2)
    if case['optic'] == 'plate':
        e, normal = np.broadcast_arrays(energy, np.sin(np.deg2rad(angle)))
        return plate_transmission(mat('substrate', 'plate'), e, normal, case['thickness'], ucl=gpu)
    m = mat('substrate')
    if case['optic'] in ('laminar', 'blazed', 'mlGrating'):
        if case['optic'] == 'mlGrating':
            base = case.get('base')
            m = rm.MultilayerGrating(
                substrate=m, tLayer=mat('top'), tThickness=case['top']['width']*10,
                bLayer=mat('bottom'), bThickness=case['bottom']['width']*10,
                nPairs=case['pairs'], preset=case['preset'],
                substThickness=np.inf if base is None else base*10,
                geom=case.get('geometry', 'reflected'))
            shape = dict(aspect=case['aspect'], depth=case.get('depth', 0)*1e-6)
        else:
            m = rm.Grating(substrate=m, reducedSolver='8+4+4')
            if case['optic'] == 'laminar':
                shape = dict(aspect=case['aspect'], depth=case['depth']*1e-6)
            else:
                shape = dict(blaze=np.deg2rad(case['blaze']),
                             antiblaze=np.deg2rad(case['antiblaze']))
        return np.asarray(m.get_amplitude(
            energy, np.sin(np.deg2rad(angle)), beamInDotG=np.cos(np.deg2rad(angle)),
            rho=case['density'], order=case['order'], ucl=gpu, **shape))
    stack = {}
    if case.get('geometry') == 'transmitted':
        stack = dict(geom='transmitted', substThickness=case['thickness']*1e7)
    if case['optic'] == 'multilayer':
        m = rm.Multilayer(mat('top'), case['top']['width']*10, mat('bottom'),
                          case['bottom']['width']*10, case['pairs'], m,
                          idThickness=case['roughness']*10, **stack)
    elif case['optic'] == 'coated':
        m = rm.Coated(substrate=m, coating=mat('bottom'),
                      cThickness=case['bottom']['width']*10,
                      surfaceRoughness=case['roughness']*10,
                      substRoughness=case['substrateRms']*10, **stack)
    if stack:
        return np.array(m.get_amplitude(energy, np.sin(np.deg2rad(angle)), ucl=gpu,
                                        singlePass=not case.get('rear', False)))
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


class Capture(mywgpu.XRT_WGPU):
    """Record the desktop upload and return a known field to check phases."""
    def __init__(self):
        self.device = SimpleNamespace(limits={
            'max-buffer-size': 2**28, 'max-storage-buffer-binding-size': 2**27,
            'max-compute-workgroups-per-dimension': 65535,
            'max-compute-workgroup-storage-size': 16384})
        self.workgroup_size, self._matrix_lanes, self.batch_size = 64, 64, 1024

    def _pipeline(self, name, **constants):
        self.kernel, self.constants = name, constants

    def _dispatch(self, pipeline, inputs, size, dtype, **kwargs):
        self.inputs = inputs
        data = np.zeros(size, dtype)
        if self.kernel in ('planar', 'multilayer'):
            return data
        if self.kernel == 'pytte_reduced':
            data['s'] = data['p'] = .125
        else:
            rays = data.reshape(kwargs['groups'], -1)
            rays[:, :-2 if self.kernel == 'grating_blazed' else -1] = .125
        return data


TRANSMISSION_UPLOADS = """
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {prepare} from './materials.js';
globalThis.fetch = async url => ({ok:true, json:async () => JSON.parse(await readFile(url))});
const catalog = JSON.parse(await readFile('data/catalog.json'));
const results = [];
for (const config of JSON.parse(await readFile('plates.json'))) {
    await assert.rejects(prepare(catalog,{...config,thickness:0}), /thickness/);
    const {x,y,batch,conjugate} = await prepare(catalog,config);
    const {rays,shared,constants} = batch(0,x.length*(y?.length ?? 1),Float32Array);
    assert.equal(conjugate,false);
    assert.ok(rays.every(Number.isFinite));
    results.push({rays:[...rays], widths:shared ? [...new Float32Array(shared)] : null, constants});
}
console.log(JSON.stringify(results));
"""


PACK = """
import {readFile} from 'node:fs/promises';
import {prepare} from './materials.js';
globalThis.fetch = async url => ({ok:true, json:async () => JSON.parse(await readFile(url))});
const catalog = JSON.parse(await readFile('data/catalog.json'));
const cases = JSON.parse(await readFile('diffraction.json'));
const results = [];
for (const config of cases) {
    const {batch, x, y} = await prepare(catalog, config);
    const {inputs, kernel, constants, factors} = batch(0, x.length*(y?.length ?? 1));
    results.push({kernel, constants, factors:[...factors],
                  inputs:inputs.map(a => [...new Float32Array(a.buffer)])});
}
console.log(JSON.stringify(results));
"""


GRATING_CHECK = """
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {checkGrating, checks, checkConfig} from './gratingCheck.js';
import {prepare} from './materials.js';
globalThis.fetch = async url => ({ok:true, json:async () => JSON.parse(await readFile(url))});
const catalog = JSON.parse(await readFile('data/catalog.json'));
const results = [];
for (const [optic, {fields}] of Object.entries(checks)) {
    const config = checkConfig(optic);
    results.push({config, fields});
    if (config.optic === 'mlGrating') {
        await assert.rejects(prepare(catalog, {...config, preset:'checkerboard'}), /equally thick/);
        await assert.rejects(prepare(catalog, {...config, preset:'coated',depth:-1}), /depth/);
        await assert.rejects(prepare(catalog, {...config, geometry:'transmitted', base:null}), /finite/);
        const {batch} = await prepare(catalog, {...config, pairs:1000});
        const job = batch(0,2);
        assert.equal(job.layout.transmit,config.geometry === 'transmitted');
        assert.ok(job.inputs[5].length < 100); // compact cells, regardless of repeats
    }
    if (config.optic === 'zonePlate') {
        for (const aspect of [0,1,-.1,NaN])
            await assert.rejects(prepare(catalog, {...config,aspect}), /Zone/);
        await assert.rejects(prepare(catalog, {...config,geometry:'transmitted',base:null}), /finite/);
        const plate = {...config,whole:true,outerWidth:30,stopRatio:.4,radialPoints:16};
        const area = await prepare(catalog,plate);
        // Synthetic s=r/R, p=0. Area is uniform in (r/R)². Split the
        // integration across batches in the middle of a single energy.
        const power = new Float64Array(plate.points);
        for (let first = 0; first < 32; first += 7) {
            const job = area.batch(first, Math.min(7,32-first));
            const fields = new Float64Array(4*job.count);
            for (let j = 0; j < job.count; ++j) {
                const k = job.inputs[0][12*j+5]/(10*plate.height);
                const step = job.inputs[1][4*(j*job.constants.n+1)];
                fields[4*j] = step*k*10*2*plate.outerWidth/(2*Math.PI);
            }
            area.accumulate(power,fields,first);
        }
        assert.ok(power.every(v => Math.abs(v-(1+.4**2)/4) < 1e-7));
        const radial = await prepare(catalog,{...plate,axis:'radius',start:0,stop:1,fixed:1000});
        const rings = new Float64Array(2);
        radial.accumulate(rings,new Float64Array(8).fill(.5),0);
        assert.deepEqual([...rings],[0,.5]);
    } else if (optic !== 'blazed') {
        for (const aspect of [0, -.1, 1.01, NaN])
            await assert.rejects(prepare(catalog, {...config, aspect}), /Land/);
        for (const order of [-1, 0, 1]) {
            const full = await prepare(catalog, {...config, aspect:1, order});
            const job = full.batch(0,2);
            assert.ok(job.inputs.every(a => a.every(Number.isFinite)));
            assert.ok(job.factors.every(v => order ? v === 0 : Number.isFinite(v)));
            if (optic === 'laminar') assert.equal(job.constants.layer_count,0);
        }
    } else {
        for (const field of ['blaze','antiblaze']) for (const angle of [0,-.1,90,91,NaN])
            await assert.rejects(prepare(catalog, {...config,[field]:angle}), /Blaze/);
    }
    const {batch} = await prepare(catalog, config);
    const baseline = batch(0, 2);
    // Simulate successful dispatches with silent zero and failed-cell results.
    const attempts = [];
    const gpu = {
        adapterName:'test',
        probe(job) {
            attempts.push(job);
            if (attempts.length === 1) return new Float64Array(8).fill(optic === 'blazed' ? NaN : 0);
            return Float64Array.from(fields);
        },
        readRaw(job) { return new Float32Array(4*job.layout.stride); }
    };
    const plan = await checkGrating(gpu, catalog, optic);
    assert.deepEqual(attempts.map(job => job.constants.workgroup_size_x), [64, 64]);
    const retry = plan.apply(batch(0, 1));
    assert.deepEqual(retry.constants, attempts[1].constants);
    assert.ok(retry.constants.workspace < baseline.constants.workspace);
    assert.equal(2*retry.scratch, attempts[1].scratch);
    assert.equal(retry.scratch, {laminar:6144, blazed:8320, mlGrating:18360, mlTransmission:20160,
                                 zonePlate:3264, zoneTilt:11160}[optic]);
    assert.equal(plan.size*24 % 256, 0);
    gpu.probe = () => new Float64Array(8);
    await assert.rejects(checkGrating(gpu, catalog, optic), /zero solver output/);
}
console.log(JSON.stringify(results));
"""


SKETCHES = """
import {readFile} from 'node:fs/promises';
import {reflection} from './crystal.js';
import {crystalSketch, gratingSketch, zoneSketch, plateSketch} from './diagrams.js';
const {crystals} = JSON.parse(await readFile('data/catalog.json'));
const cuts = [];
for (const geometry of ['Bragg reflected','Bragg transmitted','Laue reflected','Laue transmitted']) {
    for (const alpha of [-10,0,10]) {
        const bent = alpha > 0 && geometry !== 'Bragg transmitted';
        const name = bent ? 'Si' : 'AlphaQuartz';
        const cell = crystals[name];
        const svg = crystalSketch({geometry, alpha, bent, name, direct:cell.direct,
            cut:reflection(cell,'1 -1 1'), rm:bent ? -5 : null, rs:null});
        cuts.push({geometry, alpha, svg});
    }
}
const options = {density:1000, order:-1, aspect:.5, depth:15, pairs:40, topWidth:3, bottomWidth:2,
    blaze:1.5, antiblaze:6, materials:{top:'C',bottom:'W',substrate:'Si'},
    colors:{top:'teal',bottom:'blue',substrate:'gray'}};
const gratings = ['laminar','blazed'].map(optic => gratingSketch({...options,optic}));
for (const preset of ['etched','coated','checkerboard']) {
    gratings.push(gratingSketch({...options, optic:'mlGrating', preset,
        bottomWidth:preset === 'checkerboard' ? 3 : 2}));
}
const zone = zoneSketch({aspect:.4,height:120,outerWidth:25,stopRatio:.2,order:1,
    name:'Au',substrate:'Si',geometry:'transmitted',colors:{zone:'gold',substrate:'gray'}});
const plates = [{},{coated:true},{multi:true,rear:true}].map(shape =>
    plateSketch({...shape,...options.materials,colors:options.colors}));
console.log(JSON.stringify({cuts, gratings, zone, plates}));
"""


SURFACE = """
import assert from 'node:assert/strict';
import {home, cameraFor, drawSoftware} from './surface.js';
import {colors, names} from './palette.js';
for (const name of ['viridis','twilight','gnuplot']) assert.ok(names.includes(name),name);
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
        for name in ('fresnel.wgsl', 'planar.wgsl', 'multilayer.wgsl', 'pytte_reduced.wgsl',
                     'grating_reduced.wgsl', 'grating_blazed.wgsl', 'grating_slab.wgsl',
                     'grating_binary.wgsl', 'zone_plate.wgsl', 'grating_multilayer.wgsl',
                     'field_slab.wgsl', 'field_synthesis.wgsl', 'field_tree.wgsl'):
            self.assertEqual((self.site / name).read_bytes(), (SHADERS / name).read_bytes())
        for name in ('index.html', 'app.js', 'worker.js', 'gpu.js', 'style.css',
                     'map.js', 'map.wgsl', 'palette.js', 'colormaps.js', 'surface.js',
                     'diffraction.js', 'zonePlate.js', 'collect.wgsl', 'crystal.js', 'bragg_transmit.wgsl',
                     'gratingCheck.js', 'diagrams.js', 'gratingGeometry.js', 'gratingStack.js',
                     'field.js', 'fieldPanel.js', 'fieldPlot.js', 'fieldWorker.js',
                     'fieldCrystal.js', 'fieldGrating.js', 'fieldMatrix.js', 'fieldGPU.js'):
            self.assertTrue((self.site / name).is_file())

    @unittest.skipUnless(shutil.which('node'), 'Requires Node.js for field reconstruction')
    def test_field_maps(self):
        # Uniform normal flux before the stack or beyond a finite plate.
        # Compare with the NumPy amplitude at smooth interfaces.
        mirror, _, coated, stack = list(cases())[:4]
        probes = []
        plates = [c for c in transmission_cases() if c.get('bottom') and c['axis']=='angle']
        for cfg in (mirror, coated, stack, *plates):
            cfg = dict(cfg, start=.22, stop=.23, points=2)
            ref = reference(dict(cfg, roughness=0., substrateRms=0.))
            for tm in (False, True):
                power = abs(ref[int(tm), 0])**2
                probes.append([cfg, tm, power if 'thickness' in cfg else 1-power])
        diff = list(diffraction_cases())
        crystals = [dict(c, axis='angle', fixed=9000., asymmetry=2., rotation=13.)
                    for c in diff[:4]]
        laminar, blazed, ml = diff[6:]
        gratings = [laminar, blazed, ml,
                    dict(ml, preset='coated', depth=7.5, pairs=5, base=20., geometry='transmitted'),
                    dict(ml, preset='checkerboard', pairs=6, bottom=dict(ml['bottom'], width=3.)),
                    dict(laminar, optic='zonePlate', zone=laminar['substrate'], height=150.,
                         period=80., base=20., geometry='transmitted')]
        configs = crystals + [dict(c, axis='angle', fixed=1000.) for c in gratings]
        script = """
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fieldMap} from './field.js';
globalThis.fetch = async url => ({ok:true, json:async()=>JSON.parse(await readFile(url))});
const cat = JSON.parse(await readFile('data/catalog.json'));
const settings = {samples:64, orders:8, periods:2, kind:'Amplitude'};
function regionAt(field,z,x=.5) {
    const hits = field.regions.filter(r=>r.lo<=z && z<r.hi && r.left<=x && x<r.right);
    assert.equal(hits.length,1);
    const {name,role,pair} = hits[0];
    return [name,role,pair];
}
for (const [cfg,tm,power] of PROBES) {
    const limits = cfg.thickness ? [50,70] : [-20,0];
    const flux = await fieldMap(cat,cfg,.22,{...settings,tm,limits,kind:'Normal flux'});
    const expected = Math.sin(.22*Math.PI/180)*power;
    assert.ok(flux.values.every(v => Math.abs(v-expected)<1e-10));
    assert.equal(regionAt(flux,limits[0]+1)[1],'vacuum');
    if (cfg.thickness) {
        const coating = cfg.top ? cfg.pairs*(cfg.top.width+cfg.bottom.width) : cfg.bottom.width;
        const h = coating + cfg.thickness*1e6;
        const auto = await fieldMap(cat,cfg,90,{...settings,tm});
        const margin = Math.max(10,.3*h);
        assert.deepEqual([auto.lo,auto.hi],[-margin,h+margin]);
        assert.equal(regionAt(auto,h+1)[1],'vacuum');
    }
    if (cfg.top) {
        const rear = await fieldMap(cat,cfg,.22,{...settings,tm,limits:[24,205]});
        assert.deepEqual(regionAt(rear,24),['W','bottom',5]);
        if (cfg.thickness) {
            assert.equal(regionAt(rear,25)[1],'substrate');
            assert.equal(regionAt(rear,38)[1],'vacuum');
        } else {
            assert.deepEqual(regionAt(rear,105),['C','top',22]);
            assert.deepEqual(regionAt(rear,200),['Si','substrate',undefined]);
        }
    }
    const stack = await fieldMap(cat,cfg,.22,{...settings,tm,limits:[0,12]});
    const map = await fieldMap(cat,{...cfg,axis:'map',fixed:undefined},cfg.fixed,
                               {...settings,tm,limits:[0,12],mapAngle:.22});
    assert.deepEqual(map.values,stack.values);
    const detail = await fieldMap(cat,cfg,.22,{...settings,tm,limits:[4,8]});
    assert.equal(detail.values.length,64);
    for (let i=0; i<64; i+=3)
        assert.ok(Math.abs(stack.values[21+i/3]-detail.values[i])<1e-10);
}
const values = [];
for (const cfg of CONFIGS) {
    const x = cfg.crystal ? 20 : cfg.zone ? 90 : 2;
    for (const tm of [false,true]) {
        const f = await fieldMap(cat,cfg,x,{...settings,tm});
        assert.equal(f.values.length,64*256);
        const map = await fieldMap(cat,{...cfg,axis:'map',fixed:undefined},cfg.fixed,
                                   {...settings,tm,mapAngle:x});
        assert.deepEqual(map.values,f.values);
        if (cfg.crystal) assert.ok(map.position.includes('Δθ 20 µrad'));
        let ref = f;
        if (cfg.geometry==='transmitted') {
            const h = cfg.base + (cfg.zone ? cfg.height :
                cfg.pairs*(cfg.top.width+cfg.bottom.width)+cfg.depth);
            assert.ok(Math.abs(f.lo+.3*h)<1e-10 && Math.abs(f.hi-1.3*h)<1e-10);
            assert.equal(regionAt(f,h+1)[1],'vacuum');
            // Keep the stored NumPy probes at their original physical depths.
            const margin = Math.max(5,.12*h);
            ref = await fieldMap(cat,cfg,x,{...settings,tm,limits:[-margin,h+margin]});
        }
        values.push([ref.values[7*256+41],ref.values[29*256+181],ref.values[58*256+90]]);
        assert.equal(f.periods,2);
        assert.deepEqual(f.xRange,[0,2]);
        if (cfg.crystal) {
            assert.equal(f.xUnit,'x/d');
            assert.equal(f.width,2);
            const second = await fieldMap(cat,cfg,x,{...settings,tm,xRange:[1,2]});
            assert.deepEqual(second.values,f.values);
        }
        if (cfg.preset==='checkerboard') {
            assert.deepEqual(regionAt(f,7,.2),['W','bottom',1]);
            assert.deepEqual(regionAt(f,7,.8),['C','top',2]);
        }
        if (cfg.preset==='coated') {
            assert.deepEqual(regionAt(f,11,.2),['W','bottom',1]);
            assert.deepEqual(regionAt(f,11,.8),['C','top',3]);
        }
        if (cfg.preset==='etched') assert.equal(regionAt(f,10,.2)[1],'vacuum');
        if (cfg.zone || cfg.preset) {
            assert.equal(regionAt(f,-1)[1],'vacuum');
            assert.equal(regionAt(f,f.hi-1)[1],cfg.base>0 ? 'vacuum':'substrate');
            if (cfg.base>0) assert.equal(f.regions.at(-2).role,'substrate');
        }
        // At 3x zoom every third centre coincides with a full-view sample.
        const limits = [f.lo+(f.hi-f.lo)/3,f.hi-(f.hi-f.lo)/3];
        const xRange = [1/3,2/3];
        const zoom = await fieldMap(cat,cfg,x,{...settings,tm,limits,xRange});
        assert.equal(zoom.values.length,f.values.length);
        assert.deepEqual(zoom.xRange,xRange);
        for (let i=0; i<64; i+=3) for (let j=0; j<256; j+=3) {
            const a = f.values[(21+i/3)*256+85+j/3], b = zoom.values[i*256+j];
            assert.ok(Math.abs(a-b)<1e-7,[cfg.optic,i,j,a,b].join(' '));
        }
    }
}
const plate = CONFIGS.at(-1);
const crystal = CONFIGS[0];
const laminar = CONFIGS.find(c => c.optic==='laminar');
for (const cfg of [crystal,laminar,plate]) {
    const f = await fieldMap(cat,cfg,cfg.crystal?20:2,{...settings,periods:undefined});
    assert.equal(f.periods,2);
}
const thin = await fieldMap(cat,{...plate,height:5,base:0},90,settings);
assert.deepEqual([thin.lo,thin.hi],[-10,15]);
const reflected = await fieldMap(cat,{...plate,height:5,base:null,geometry:'reflected'},90,settings);
assert.deepEqual([reflected.lo,reflected.hi],[-5,10]);
for (const kind of ['Intensity','Phase','Absorption','Normal flux']) {
    const one = await fieldMap(cat,crystal,20,{...settings,kind,periods:1});
    const two = await fieldMap(cat,crystal,20,{...settings,kind});
    assert.deepEqual(one.values,two.values);
    const mean = ['Absorption','Normal flux'].includes(kind);
    assert.equal(two.width,mean ? 0 : 2);
    assert.equal(two.values.length,64*(mean ? 1 : 256));
}
await assert.rejects(fieldMap(cat,crystal,20,{...settings,periods:9}),/spacings/);
await assert.rejects(fieldMap(cat,{...plate,axis:'map'},1000,settings),/Select a point/);
for (const cfg of CONFIGS) {
    if (cfg.crystal || globalThis.navigator?.gpu) continue;
    const angle = cfg.zone ? 90 : 2;
    const fallback = await fieldMap(cat,cfg,angle,{...settings,backend:'auto'});
    const cpu = await fieldMap(cat,cfg,angle,{...settings,backend:'cpu'});
    assert.deepEqual(fallback.values,cpu.values);
    assert.match(fallback.note,/WebGPU unavailable/);
    for (const backend of ['gpu','resident'])
        await assert.rejects(fieldMap(cat,cfg,angle,{...settings,backend}),/WebGPU unavailable/);
}
await assert.rejects(fieldMap(cat,plate,90,{...settings,orders:0}),/orders/);
await assert.rejects(fieldMap(cat,plate,90,{...settings,limits:[3,2]}),/depth/);
await assert.rejects(fieldMap(cat,plate,90,{...settings,xRange:[1,3]}),/lateral/);
console.log(JSON.stringify(values));
""".replace('PROBES', json.dumps(probes)).replace('CONFIGS', json.dumps(configs))
        result = subprocess.run(['node', '--input-type=module'], cwd=self.site,
                                input=script, capture_output=True, encoding='utf-8', timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)
        # Qt field_map NumPy FP64 at three pixel centres, s then p per
        # geometry. Its Fourier solver uses eigendecomposition, independent
        # of the browser's scattering matrix doubling.
        np.testing.assert_allclose(json.loads(result.stdout), [
            [.001085731005687, 2.627556e-14, 3.759291e-26],
            [.002438616993005, 1.516737e-12, 2.552557e-23],
            [.001418696970832, .000154718466073, .000045928671676],
            [.003372836634329, .000564144186110, .000176440505744],
            [.8161723175426, .9789064792418, .2962303279149],
            [.7797546454241, .9302029327720, .5708519408611],
            [.8090394806738, .9813095687715, .5346295133940],
            [.7735729325019, .8947587809909, .5443908511775],
            [1.357388232229, .3940603313701, .1570225453146],
            [1.356267840305, .3944682179588, .1570924191503],
            [1.515550883492, .9472766055869, .1144089217664],
            [1.514621404491, .9488458150718, .1141726957248],
            [1.055525809273, .3601534181421, .05505300298507],
            [1.055302706021, .3579210732163, .05486405916710],
            [1.506182339277, .0337375725617, .06646804966390],
            [1.505476020191, .0344053568788, .06617542374916],
            [1.551837690038, .0932088566770, .01591505548020],
            [1.550308816882, .0933325713844, .01592145559112],
            [1.001030607787, .7096585662078, .9611650468966],
            [1.001021069233, .7098399315864, .9616382194466],
        ], rtol=1e-8, atol=2e-10)

    @unittest.skipUnless(shutil.which('node'), 'Requires Node.js for the optical sketches')
    def test_sketches(self):
        result = subprocess.run(['node', '--input-type=module'], cwd=self.site,
                                input=SKETCHES, capture_output=True, encoding='utf-8', timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)
        sketches = json.loads(result.stdout)
        for i, diagram in enumerate(sketches['plates']):
            plate = ElementTree.fromstring('<svg>' + diagram + '</svg>')
            self.assertNotIn('NaN', diagram)
            self.assertEqual(len(plate.findall('path[@marker-end]')), 3 if i == 2 else 2)
            self.assertIn('Si', diagram)
            self.assertEqual('>W<' in diagram, i > 0)
            self.assertEqual('>C<' in diagram, i == 2)
        self.assertIn('Rim p = 50 nm', sketches['zone'])
        self.assertIn('Au / Si', sketches['zone'])
        self.assertNotIn('NaN', sketches['zone'])
        for case in sketches['cuts']:
            geometry, alpha = case['geometry'], case['alpha']
            with self.subTest(geometry=geometry, alpha=alpha):
                # Read the drawn beam and H vectors in screen coordinates.
                svg = ElementTree.fromstring('<svg>' + case['svg'] + '</svg>')

                def arrow(marker):
                    path = svg.find(f'path[@marker-end="url(#{marker})"]')
                    return np.array([np.fromstring(p, sep=',') for p in path.get('d')[1:].split('L')])

                def unit(v):
                    return v / np.linalg.norm(v)

                a, _, center, b = arrow('arrow')
                incoming, outgoing = unit(center-a), unit(b-center)
                origin, tip = arrow('normal')
                normal = unit(tip-origin)
                g0, gh, plane = direction_cosines(geometry, np.radians(30.), np.radians(alpha))
                expected = g0 if geometry.endswith('transmitted') else gh
                np.testing.assert_allclose([-incoming[1], -outgoing[1], incoming @ normal],
                                           [g0, expected, plane], atol=1e-10)
        for svg, height in zip(sketches['gratings'], ('15', '20.96', '200', '215', '243')):
            self.assertIn('p = 1 µm', svg)
            self.assertIn(f'h = {height} nm', svg)
            self.assertNotIn('NaN', svg)
        self.assertIn('40 pairs', sketches['gratings'][2])
        for diagram in sketches['gratings'][3:]:
            # Front and side of five top layers in each of six columns, plus legend.
            self.assertEqual(diagram.count('fill="teal"'), 2*5*6+1)

    def test_footer(self):
        html = (self.site / 'index.html').read_text(encoding='utf-8')
        self.assertIn(f'<i>xrt</i> {__version__}</a>', html)
        self.assertNotIn('{{commit}}', html)
        for url in ('https://github.com/kklmn/xrt', 'https://xrt.readthedocs.io/',
                    'https://pypi.org/project/xrt/', 'LICENSE.txt'):
            self.assertIn(f'href="{url}"', html)
        license_path = Path(__file__).resolve().parents[2] / 'LICENSE.txt'
        self.assertEqual((self.site / 'LICENSE.txt').read_bytes(), license_path.read_bytes())

    def test_pages_assets(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            revision = 'abc12345' * 5
            build(root, revision=revision)
            prefix = f'assets/{revision}/'
            html = (root / 'index.html').read_text(encoding='utf-8')
            self.assertIn(f'src="{prefix}app.js"', html)
            self.assertIn(f'href="{prefix}style.css"', html)
            self.assertIn(f'href="https://github.com/yxrmz/xrt/commit/{revision}"', html)
            self.assertIn(f'>{revision[:8]}</a>', html)
            self.assertTrue((root / 'LICENSE.txt').is_file())
            for name in ('style.css', 'app.js', 'worker.js', 'diffraction.js',
                         'gratingCheck.js', 'gratingStack.js', 'collect.wgsl', 'grating_reduced.wgsl',
                         'colormaps.js', 'data/catalog.json', 'data/laminar-0.5.json'):
                self.assertTrue((root / prefix / name).is_file(), name)
                self.assertFalse((root / name).exists(), name)

    @unittest.skipUnless(shutil.which('node'), 'Requires Node.js for the GPU checks')
    def test_grating_checks(self):
        result = subprocess.run(['node', '--input-type=module'], cwd=self.site,
                                input=GRATING_CHECK, capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)
        for check in json.loads(result.stdout):
            with self.subTest(optic=check['config']['optic']):
                expected = reference(check['config']).T.copy().view(float).ravel()
                np.testing.assert_allclose(check['fields'], expected, atol=1e-7, rtol=0)

    def check_land_table(self, actual, ref, optic):
        # Eigensolvers can choose different signs, permutations and bases
        # within repeated eigenvalues. Compare the reconstructed operators.
        def unpack(table):
            if optic == 'mlGrating':
                v = table[240:].reshape(15, 15)
                return table[:225], v @ (table[225:240, None] * v.T)
            spectrum = table[256+51*64:-1].reshape(51, 33)
            v = spectrum[:, 1:]
            return table[:256+51*64], v.T @ (spectrum[:, :1] * v), table[-1]

        for got, expected in zip(unpack(np.asarray(actual)), unpack(ref.astype(float).ravel())):
            np.testing.assert_allclose(got, expected, atol=2e-5, rtol=2e-6)

    @unittest.skipUnless(shutil.which('node'), 'Requires Node.js to pack browser rays')
    def test_diffraction_uploads(self):
        cases = list(diffraction_cases())
        cases.extend(dict(c, start=999., stop=1001., angleStart=3.14,
                          angleStop=3.15, order=1) for c in cases[-3:])
        custom = (.37489, .87231)
        cases.extend(dict(c, aspect=a) for c in cases[-3:] if 'aspect' in c for a in custom)
        blazed = next(c for c in cases if c['optic'] == 'blazed')
        cases.extend(dict(blazed, blaze=b, antiblaze=a)
                     for b, a in [(1.2345, 5.4321), (.725, 4.13), (4.2, 2.3)])
        ml = next(c for c in cases if c['optic'] == 'mlGrating')
        profiles = [ml, dict(ml, preset='checkerboard', top=dict(ml['top'], width=2.))]
        profiles.extend(dict(ml, preset='coated', depth=d, pairs=4)
                        for d in (0., 2., 5., 7.25, 13.4, 20., 31.))
        for config in profiles:
            for beam, base in [('reflected', None), ('reflected', 6.5),
                               ('transmitted', 0.), ('transmitted', 6.5)]:
                cases.append(dict(config, geometry=beam, base=base, points=3, rows=2))
        plate = dict(optic='zonePlate', axis='energy', start=900., stop=1000.,
                     fixed=90., points=7, table='Chantler total', order=1,
                     zone=dict(name='Au', density=19.32), period=60., aspect=.37,
                     height=100., substrate=ml['substrate'], base=100.)
        for beam in ('reflected', 'transmitted'):
            zp = dict(plate, geometry=beam)
            cases.extend([zp, dict(zp, full=True, order=-1),
                          dict(zp, fixed=70., order=-1, substrate=None),
                          dict(zp, height=10., fixed=89., period=100.),
                          dict(zp, height=3000., start=11900., stop=12100.),
                          dict(zp, axis='radius', start=0., stop=1., fixed=1000., outerWidth=30.)])
        for angle in (-5., 8.):
            cases.extend(dict(c, asymmetry=angle, rotation=27., hkl='1, -1, 1')
                         for c in cases[:6])
        cases.extend(dict(c, asymmetry=3., rotation=-13., crystal='GaAs', hkl='220',
                          axis='energyOffset', fixed=9000., start=-2., stop=2.)
                     for c in cases[:6])
        cases.extend([
            dict(cases[0], geometry='Bragg transmitted', asymmetry=-4.),
            dict(cases[0], axis='grazing', start=17.68, stop=17.70,
                 asymmetry=5., fixed=9000.),
            dict(cases[2], axis='wavelength', start=.13773, stop=.13779,
                 asymmetry=5., fixed=72.31),
            dict(cases[1], crystal='Diamond', hkl='311', asymmetry=7.,
                 rotation=-32., rm=-3., rs=None)])
        (self.site / 'diffraction.json').write_text(json.dumps(cases))
        result = subprocess.run(['node', '--input-type=module'], cwd=self.site,
                                input=PACK, capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)
        jobs = json.loads(result.stdout)
        self.assertEqual(len(cases), len(jobs))
        for case, job in zip(cases, jobs):
            with self.subTest(optic=case['optic'], geom=case.get('geometry'),
                              preset=case.get('preset'), depth=case.get('depth'),
                              base=case.get('base'), asymmetry=case.get('asymmetry')):
                factors = np.asarray(job['factors'], float).view(np.complex128)
                if case['optic'] == 'crystal':
                    # The zero-gradient limit must reproduce the analytical
                    # phase as well as intensity, including Laue diffraction.
                    rays = np.asarray(job['inputs'][0]).reshape(-1, 10)
                    d0, cb, ch = rays[:, :6].copy().view(np.complex128).T
                    if case['geometry'] == 'Bragg transmitted':
                        self.assertEqual(job['kernel'], 'bragg_transmit')
                        t = 1000*case['thickness']
                        trace = rays[:, 8] + 1j*rays[:, 9]
                        for pol, ref in zip((1., rays[:, 7]), reference(case)):
                            a = -.5j*t*d0
                            z = np.sqrt(cb*ch*(pol*t)**2 + a*a)
                            actual = np.exp(trace)/(np.cosh(z) + a*np.sinh(z)/z)
                            np.testing.assert_allclose(actual, ref, atol=5e-6, rtol=0)
                        continue
                    actual = pytte_reduced.numpy(
                        d0, rays[:, 6], cb, ch, rays[:, 7], case['thickness']*1000,
                        **job['constants'])
                    np.testing.assert_allclose(np.asarray(actual)*factors, reference(case),
                                               atol=5e-6, rtol=0)
                    continue
                capture = Capture()
                expected = reference(case, capture)
                self.assertEqual(job['kernel'], capture.kernel)
                self.assertEqual(job['constants'], capture.constants)
                self.assertEqual(len(job['inputs']), len(capture.inputs))
                if case['optic'] == 'blazed':
                    # Jacobi and NumPy can choose opposite signs for the same
                    # mode. Align both the facet weights and coefficient blocks.
                    n = 16
                    weights = np.asarray(job['inputs'][3]).reshape(-1, n, 2)
                    ref = capture.inputs[3].view(np.float32).reshape(-1, n, 2)
                    signs = np.where((weights*ref).sum(axis=(0, 2)) < 0, -1., 1.)
                    job['inputs'][3] = (weights*signs[:, None]).ravel()
                    table = np.asarray(job['inputs'][1])
                    table[:4*n*n].reshape(4, n, n)[:] *= np.outer(signs, signs)
                    job['inputs'][1] = table
                for i, (actual, ref) in enumerate(zip(job['inputs'], capture.inputs)):
                    if case['optic'] == 'zonePlate' and i == 3:
                        self.check_zone_table(actual, ref, job['constants'])
                        continue
                    if case['optic'] == 'mlGrating' and i == 5:
                        # The plan mixes FP32 widths and integer column IDs and
                        # repeats. Float tolerances would hide wrong bit patterns.
                        np.testing.assert_array_equal(np.asarray(actual, np.float32).view(np.uint32),
                                                      ref.view(np.uint32).ravel())
                        continue
                    if case.get('aspect') in custom and i == (1 if case['optic'] == 'laminar' else 3):
                        self.check_land_table(actual, ref, case['optic'])
                        continue
                    np.testing.assert_allclose(actual, ref.view(np.float32).ravel(),
                                               atol=2e-7, rtol=2e-6)
                if case['optic'] != 'bent' and case.get('geometry') != 'transmitted':
                    factors = factors.conj()
                np.testing.assert_allclose(.125*factors, expected[0], atol=2e-7)

    def check_zone_table(self, actual, ref, constants):
        n, center = constants['n'], constants['center']

        def operators(table):
            mask = table[:n*n].reshape(n, n)
            blocks = table[n*n:].reshape(-1, n+n*n)
            yield mask
            for block in blocks:
                v = block[n:].reshape(n, n)
                yield v @ (block[:n, None]*v.T)

        got, expected = list(operators(np.asarray(actual))), list(operators(ref.astype(float)))
        self.assertEqual(len(got), len(expected))
        # Signed auxiliary modes can independently change sign in the QR.
        signs = np.where(got[0][center]*expected[0][center] < 0, -1., 1.)
        for a, b in zip(got, expected):
            np.testing.assert_allclose(a*np.outer(signs, signs), b, atol=2e-7)

    @unittest.skipUnless(shutil.which('node'), 'Requires Node.js for map refinement')
    def test_map_zoom(self):
        script = """
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {zoomAxis,previewAxis} from './map.js';
assert.deepEqual(zoomAxis(-120,160,-120,160,.25,.5,256),[-85,55]);
assert.deepEqual(zoomAxis(-85,55,-120,160,.25,2,256),[-120,160]);
assert.deepEqual(zoomAxis(5,15,0,20,.9,1.5,256),[.5,15.5]);
assert.deepEqual(zoomAxis(0,10,0,20,.9,1.5,256),[0,15]);
const axis = [1,2,3,4,5];
assert.deepEqual(previewAxis(axis,2,4),[1,3]);
assert.deepEqual(previewAxis(axis,4.95,4.99),[3,4]);
assert.deepEqual(previewAxis([1,2],1,1.1),[0,1]);

globalThis.fetch = async url => ({ok:true, json:async()=>JSON.parse(await readFile(url))});
globalThis.self = globalThis;
await import('./worker.js');
const config = {...CONFIG,backend:'cpu',points:13,rows:7};
const started = [];
function run(...jobs) {
    return new Promise((resolve,reject) => {
        globalThis.postMessage = data => {
            if (data.error) reject(Error(data.error));
            if (data.started!=null) started.push(data.id);
            if (data.x || data.restore) resolve(data);
        };
        for (const job of jobs) self.onmessage({data:{config,...job}});
    });
}
const full = await run({id:1});
const detail = {...config,start:8000,stop:8100,angleStart:.2,angleStop:.3};
const zoom = await run({id:2,detail:true},{id:3,detail:true,config:detail});
assert.deepEqual(started,[1,3]);
assert.equal(zoom.fields.length,full.fields.length);
assert.deepEqual([zoom.x[0],zoom.x.at(-1),zoom.y[0],zoom.y.at(-1)],[8000,8100,.2,.3]);
assert.notDeepEqual(zoom.fields,full.fields);
const reset = await run({id:4,detail:true},{id:5,restore:true});
assert.equal(reset.restore,true);
assert.deepEqual(started,[1,3]);
const direct = await run({id:6,config:detail});
assert.deepEqual(zoom.fields,direct.fields);
""".replace('CONFIG', json.dumps(next(c for c in cases() if c['axis']=='map')))
        result = subprocess.run(['node', '--input-type=module'], cwd=self.site,
                                input=script, capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)

    @unittest.skipUnless(shutil.which('node'), 'Requires Node.js for the surface renderer')
    def test_surface(self):
        result = subprocess.run(['node', '--input-type=module'], cwd=self.site,
                                input=SURFACE, capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)

    @unittest.skipUnless(shutil.which('node'), 'Requires Node.js to pack plate rays')
    def test_transmission_uploads(self):
        params = list(transmission_cases())
        (self.site / 'plates.json').write_text(json.dumps(params))
        result = subprocess.run(['node', '--input-type=module'], cwd=self.site,
                                input=TRANSMISSION_UPLOADS, capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)
        jobs = json.loads(result.stdout)
        self.assertEqual(len(jobs), len(params))
        for case, job in zip(params, jobs):
            with self.subTest(optic=case['optic'], axis=case['axis'], rear=case.get('rear')):
                capture = Capture()
                reference(case, capture)
                self.assertTrue(job['constants']['transmit'])
                for key, value in job['constants'].items():
                    self.assertEqual(value, capture.constants[key])
                expected = capture.inputs[0].view(np.float32)
                actual = np.asarray(job['rays']).reshape(-1, expected.shape[1])
                if case['optic'] == 'plate':
                    # NumPy skips blocked rays. Browser maps keep their slots
                    # and multiply by zero at the end of the two-face shader.
                    active = np.any(actual[:, -2:] != 0, axis=1)
                    actual = actual[active]
                else:
                    np.testing.assert_array_equal(job['widths'], capture.inputs[1].ravel())
                np.testing.assert_allclose(actual, expected, atol=2e-7, rtol=2e-6)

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
            with self.subTest(optic=case['optic'], table=case['table'], axis=case['axis'],
                              geometry=case.get('geometry'), rear=case.get('rear')):
                values = np.array(raw).reshape(-1, 4)
                actual = (values[:, ::2] + 1j*values[:, 1::2]).T
                expected = reference(case)
                # For a 0.1 mm plate, a few FP64 ulps in k*d at 20 keV
                # correspond to several nanoradians. Intensity is independent
                # of that phase error in single-pass transmission.
                long_path = case.get('thickness', 0) >= .1
                np.testing.assert_allclose(actual, expected, atol=8e-9 if long_path else 2e-10, rtol=0)
                if long_path:
                    np.testing.assert_allclose(abs(actual)**2, abs(expected)**2, atol=2e-10, rtol=0)
                if case['optic'] == 'plate':
                    np.testing.assert_array_equal(actual[expected == 0], 0.)
