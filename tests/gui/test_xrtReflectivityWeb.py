"""Exercise the static calculator with xrt reference curves and optional Node.js."""
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch
from types import SimpleNamespace
from xml.etree import ElementTree

from matplotlib.path import Path as MplPath
import numpy as np

from tests.gui import benchmark_diffraction as accuracy
from xrt.backends.raycing import materials as rm, mywgpu
from xrt.backends.raycing.materials import crystals, pytte_reduced, grating_reduced
from xrt.gui.commons.crystalscan import direction_cosines, parse_hkl
from xrt.backends.raycing.physconsts import CH, CHBAR
from xrt.gui.commons.opticalmaterials import CATALOGUE, medium, plate_transmission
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
    if case.get('blazeTruncation'):
        # Compare the browser with the raw C-method, without desktop retries.
        e, a = np.broadcast_arrays(energy, np.deg2rad(angle))
        k = e/CHBAR
        values, failed = grating_reduced._solve_reduced(
            'symmetric', case['blazeTruncation'], None,
            np.conj(m.get_refractive_index(e))**2-1,
            np.sin(a), np.cos(a), np.ones_like(a), 2*np.pi*1e-7*case['density']/k,
            np.full((len(a), 1), case['order']), (0, 1), gpu, 'auto', k, None,
            0., None, np.deg2rad([case['blaze'], case['antiblaze']]))
        if failed.any():
            raise AssertionError('Symmetric blazed reference failed')
        return values[:, :, 0].T
    if case['optic'] in ('laminar', 'blazed', 'mlGrating'):
        if case['optic'] == 'mlGrating':
            base = case.get('base')
            m = rm.MultilayerGrating(
                substrate=m, tLayer=mat('top'), tThickness=case['top']['width']*10,
                bLayer=mat('bottom'), bThickness=case['bottom']['width']*10,
                nPairs=case['pairs'], preset=case['preset'], truncation=7,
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
    } else if (config.optic !== 'blazed') {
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
    assert.ok(baseline.constants.workspace*8+32 <= 16384);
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
    if (baseline.constants.spill_matrix || baseline.constants.workspace === 1) {
        await assert.rejects(checkGrating(gpu,catalog,optic),/zero solver output/);
        assert.equal(attempts.length,1);
        const plan = await checkGrating(gpu,catalog,optic);
        const job = plan.apply(batch(0,1)), n = job.constants.n;
        if (config.rcwa) assert.equal(job.scratch,8*(7*n*n+3*n));
        else assert.equal(job.scratch,8*(2*n*n+2*n*(2*n+1)));
        continue;
    }
    const plan = await checkGrating(gpu, catalog, optic);
    assert.deepEqual(attempts.map(job => job.constants.workgroup_size_x), [64, 64]);
    const retry = plan.apply(batch(0, 1));
    assert.deepEqual(retry.constants, attempts[1].constants);
    assert.ok(retry.constants.workspace < baseline.constants.workspace);
    assert.equal(2*retry.scratch, attempts[1].scratch);
    assert.equal(retry.scratch, {laminar:6144, blazed:8320, blazed12:30400, mlGrating:18360, mlTransmission:20160,
                                 rcwa8:16592, zonePlate:3264, zoneTilt:11160}[optic]);
    assert.equal(plan.size*24 % 256, 0);
    if (optic === 'blazed') {
        // The widest predicted basis already spills the packed matrix.
        const selected = await prepare(catalog,{...config,predict:true,
            density:400,axis:'energy',start:4000,stop:4000,fixed:5,points:1});
        const job = selected.batch(0,1);
        const before = [job.scratch,job.constants.workspace];
        assert.equal(job.constants.spill_matrix,true);
        plan.apply(job);
        assert.deepEqual([job.scratch,job.constants.workspace],before);
    }
    gpu.probe = () => new Float64Array(8);
    await assert.rejects(checkGrating(gpu, catalog, optic), /zero solver output/);
}
console.log(JSON.stringify(results));
"""


ANALYTICS = """
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const source = readFileSync('analytics.js', 'utf8');
const id = 'G-TEST123456';
const site = 'https://yxrmz.github.io/xrt/';
const store = new Map();

function open(url=site, storage=store) {
    const tags = [], ui = {}, handlers = {};
    const window = {addEventListener(name, fn) { handlers[name] = fn; }};
    const document = {
        currentScript:{dataset:{measurementId:id}},
        referrer:'https://example.org/private?q=test',
        getElementById(name) { return ui[name] = {hidden:true,focus(){}}; },
        head:{append(tag) { tags.push(tag); }},
        createElement(name) { assert.equal(name,'script'); return {}; }
    };
    const localStorage = {
        getItem(key) {return storage.get(key);},
        setItem(key, value) {storage.set(key,value);}
    };
    runInNewContext(source, {document, window, location:new URL(url), URL, localStorage});
    return {tags,ui,window,handlers};
}

const first = open();
assert.equal(first.tags.length,0);
assert.equal(first.ui.analytics.hidden,false);
first.ui.declineAnalytics.onclick();
assert.equal(first.tags.length,0);
const next = open(site+'?energy=123#field');
assert.equal(next.tags.length,0);
assert.equal(next.ui.analytics.hidden,true);
next.ui.analyticsSettings.onclick();
assert.equal(next.ui.analytics.hidden,false);
next.ui.allowAnalytics.onclick();
assert.equal(next.tags[0].src,'https://www.googletagmanager.com/gtag/js?id='+id);
const [consent,js,config] = next.window.dataLayer;
assert.equal(consent[2].ad_storage,'denied');
assert.equal(config[0],'config');
assert.equal(config[1],id);
assert.equal(config[2].page_location,site);
assert.equal(config[2].page_referrer,'https://example.org');
assert.equal(open().tags.length,1);
assert.equal(open('http://localhost:8765/xrt/').tags.length,0);
assert.equal(open('https://yxrmz.github.io/other/').tags.length,0);
next.ui.declineAnalytics.onclick();
assert.equal(next.window['ga-disable-'+id],true);
assert.equal(open().tags.length,0);
next.ui.allowAnalytics.onclick();
assert.equal(next.tags.length,1);
assert.equal(next.window.dataLayer.length,3);
next.handlers.storage({key:null,newValue:null});
assert.equal(next.window['ga-disable-'+id],true);
const blocked = open(site,null);
assert.equal(blocked.tags.length,0);
blocked.ui.allowAnalytics.onclick();
assert.equal(blocked.tags.length,1);
"""


ADAPTIVE_GRATINGS = """
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {prepare} from './materials.js';
import {scanBasis,reducedSelector,stackSelector} from './gratingBasis.js';
import {checkConfig} from './gratingCheck.js';
globalThis.fetch = async url => ({ok:true, json:async () => JSON.parse(await readFile(url))});
const cat = JSON.parse(await readFile('data/catalog.json'));
const laminar = {...checkConfig('laminar'), adaptive:true};
const multi = {...checkConfig('mlGrating'), adaptive:true};
const angle = (step, r) => 360/Math.PI*Math.asin(Math.sqrt(step*r/2));
const step = .0005;
const weak = {step, k:.1, chi:[[.0001,0],[.0002,0],[.0003,0]]};
const size = (cfg, r) => scanBasis(cfg,weak,angle(step,r));
assert.equal(size(multi,1.5),3);
assert.equal(size(multi,2.5),5);
assert.equal(size(multi,3.8),7);
assert.equal(size(multi,4.5),15);
assert.equal(size({...multi,order:-7},1.5),15);
assert.equal(size(laminar,1.5),3);
assert.equal(size(laminar,.5),0);
assert.equal(size({...laminar,order:-7},1.5),15);
assert.equal(size({...laminar,order:0},1.5),7);
assert.equal(scanBasis(laminar,{...weak,chi:[[.02,.01]]},angle(step,.3)),45);
assert.equal(scanBasis(laminar,{...weak,chi:[[.5,.1]]},angle(step,.3)),165);
assert.equal(scanBasis(laminar,{...weak,step:.025,chi:[[.5,.1]]},angle(.025,.3)),125);
const blaze = checkConfig('blazed');
// A shifted, shrinking land in each slice, with a common table across
// batches. Positive orders use the original profile and can be evanescent.
const rcwa = checkConfig('rcwa8');
for (const slices of [48,96,192]) {
    const cfg = {...rcwa,rcwa:{orders:8,slices},axis:'map',rows:2,angleStart:4,angleStop:12};
    const {batch} = await prepare(cat,cfg);
    const job = batch(0,2), n = job.constants.n, table = job.inputs[3];
    assert.equal(job.kernel,'grating_multilayer');
    assert.equal(job.constants.rcwa,true);
    assert.equal(job.layout.s,7);
    assert.equal(job.shared,table);
    assert.equal(batch(2,2).shared,table);
    const plan = new Float32Array(job.inputs[5].buffer);
    assert.equal(plan.length,4*slices);
    assert.ok(Math.abs(plan[0]*slices-537.723761)<.001);
    const step = (.5-0.001126663650869177)/slices;
    assert.ok(Math.abs(table[2*n+1]-Math.sin(2*Math.PI*step))<1e-7);
    assert.ok(Math.abs(job.factors[1]/job.factors[0]+Math.tan(Math.PI*step))<1e-7);
    for (let j=0; j<slices; ++j) {
        const start = 2*(2*n-1)+j*(2*n*n+n);
        assert.ok(Math.abs(table[start]-(1-(j+.5)/slices))<1e-7);
    }
    const positive = (await prepare(cat,{...cfg,order:1})).batch(0,4);
    assert.equal(positive.layout.s,9);
    // Changing the selected order must leave the incident problem unchanged.
    assert.deepEqual(positive.inputs[1].slice(0,8*n),job.inputs[1]);
    assert.deepEqual([...positive.factors.slice(0,4)],[0,0,0,0]);
    assert.ok(positive.factors[5]>0);
}
await assert.rejects(prepare(cat,{...rcwa,order:9}),/RCWA/);
await assert.rejects(prepare(cat,{...rcwa,rcwa:{orders:8,slices:0}}),/RCWA/);
const binary = [laminar,multi,{...checkConfig('mlTransmission'),adaptive:true}];
// Choose k so that the incident beam is at the first or second
// refracted Bragg peak, without varying the order spacing.
const peak = (r, j) => {
    const a = angle(step,r)*Math.PI/180;
    const mean = (2*weak.chi[1][0]+3*weak.chi[2][0])/5;
    return {...weak,k:j*Math.PI/(50*Math.sqrt(Math.sin(a)**2+mean))};
};
const coated = stackSelector({...multi,preset:'coated'});
assert.equal(coated(weak,angle(step,1)),7);
assert.equal(coated(peak(1,1),angle(step,1)),11);
assert.equal(coated(peak(4,1),angle(step,4)),11);
assert.equal(coated(peak(8,1),angle(step,8)),11);
assert.equal(coated(peak(8,2),angle(step,8)),15);
assert.equal(stackSelector({...multi,aspect:1})(peak(8,2),angle(step,8)),7);
assert.equal(stackSelector({...multi,order:7})(weak,angle(step,6)),7);
assert.equal(stackSelector({...multi,order:-7})(weak,angle(step,1)),11);
const through = stackSelector({...multi,geometry:'transmitted'});
assert.equal(through(weak,angle(step,3.5)),11);
const absorptive = {...weak,k:1.9,chi:[[.0001,0],[.0002,0],[.0003,.003]]};
assert.equal(stackSelector(multi)(absorptive,angle(step,1)),8);
assert.equal(through(absorptive,angle(step,1)),9);
// The reduced predictor retains the first eight explicit beams. A strong
// contrast near an opening needs extra waves in the opposite direction.
const choose = reducedSelector(laminar);
assert.equal(choose(weak,angle(step,1.5)),8);
const strong = {...weak,chi:[[.0045,.0001]]};
assert.equal(choose(strong,angle(step,.5)),8);
assert.equal(choose(strong,angle(step,1.5)),12);
assert.equal(choose(strong,angle(step,5)),16);
assert.equal(reducedSelector({...laminar,order:1})(strong,angle(step,.5)),8);
const specular = reducedSelector({...blaze,order:0,blaze:1.036,antiblaze:3.094});
assert.equal(specular({...weak,step:.001746},5.065),12);
assert.equal(reducedSelector(blaze)(weak,angle(step,10)),28);
// A high cutoff index selects the widest reduced basis. The same
// facets in a fixed symmetric scan retain their original rotation.
const hard = {...blaze, density:400, axis:'energy', points:1,
    start:4000, stop:4000, fixed:5};
for (const predict of [true, false, true]) {
    const cfg = {...hard,predict,blazeTruncation:predict ? undefined : 16};
    const job = (await prepare(cat,cfg)).batch(0,1);
    assert.equal(job.constants.n,predict ? 36 : 33);
    const cos = Math.cos((predict ? 80 : 70)*Math.PI/180);
    assert.ok(Math.abs(job.inputs[1].at(-4)-cos) < 1e-7);
    assert.deepEqual([...job.inputs[1].slice(-2)],cat.gratings.blazeParams.slice(-2).map(Math.fround));
}
assert.ok(Math.abs(cat.gratings.blazeParams[0]-Math.cos(70*Math.PI/180))<1e-7);
const prediction = [...binary,blaze].flatMap(cfg=>[-1,1].map(order=>({...cfg,
    order,predict:true,adaptive:false})));
for (const cfg of [...binary,...prediction]) {
    const grid = {...cfg,axis:'map',points:37,start:300,stop:5000,rows:9,
        angleStart:.5, angleStop:9, density:400};
    const {batch,x,y} = await prepare(cat,grid);
    const widths = new Set();
    const vector = [];
    for (let i=0;i<x.length*y.length;) {
        const job = batch(i,Math.min(64,x.length*y.length-i));
        const {n,workspace,center} = job.constants;
        assert.ok(job.count > 0 && job.count <= 64 && job.groups === job.count);
        assert.ok(workspace*8+8<=16384);
        assert.ok(job.scratch<=128*1024**2);
        widths.add(n);
        if (cfg.predict && cfg.optic !== 'mlGrating') {
            assert.ok(n%4===0 && n>=16 && n<=36);
            if (cfg.optic==='laminar') {
                const {physical,opposite=0,compact,modes} = job.constants;
                assert.equal(job.kernel,'grating_reduced');
                assert.equal(physical+8,n);
                assert.equal(physical-opposite,8);
                assert.equal(job.layout.s,Math.abs(cfg.order));
                assert.equal(job.layout.p,physical+Math.abs(cfg.order));
                assert.equal(job.inputs[1].length,n*n+modes*(64+1+2*n)+1);
                assert.equal(job.scratch,compact ? 8*job.count*3*n*n : 8);
                assert.equal(job.constants.max_pole_doublings,8);
            } else {
                assert.equal(job.kernel,'grating_blazed');
                assert.equal(job.inputs[1].length,4*n*n+5);
                assert.equal(job.inputs[3].length,4*n*job.count);
                assert.ok(job.inputs[3].every(Number.isFinite));
                const cos = Math.cos((n===16 ? 70 : 80)*Math.PI/180);
                assert.ok(Math.abs(job.inputs[1].at(-4)-cos)<1e-7);
            }
        }
        if (job.kernel === 'grating_multilayer') {
            if (cfg.predict) assert.ok([7,8,9,11,15].includes(center));
            assert.equal(n,2*center+1);
            assert.equal(workspace===1,center>=9);
            assert.equal(job.layout.s,center+cfg.order);
            assert.equal(job.layout.p,n+center+cfg.order);
            assert.equal(job.inputs[3].length,2*n*n+n);
            const extra = workspace===1 ? 6*n*n+3*n : 0;
            assert.equal(job.scratch,8*job.count*((job.layout.transmit?5:4)*n*n+extra));
        }
        for (let j=0;j<job.count;j++) {
            vector.push(n);
            const one = batch(i+j,1);
            assert.equal(one.constants.n,n);
            assert.deepEqual(job.factors.slice(2*j,2*j+2),one.factors);
            const stride=one.inputs[0].length;
            assert.deepEqual(job.inputs[0].slice(j*stride,(j+1)*stride),one.inputs[0]);
        }
        i += job.count;
    }
    assert.ok(widths.size>=2);
    // Visit the same configurations in a different order. Rebuild from
    // isolated angle/energy pairs with no knowledge of the scan bounds.
    for (let i=0;i<vector.length;i+=(cfg.predict ? 13 : 1)) {
        const j = (137*i+21)%vector.length;
        const energy = x[j%x.length];
        const solo = await prepare(cat,{...grid, axis:'energy', points:1,
            start:energy, stop:energy, fixed:y[Math.floor(j/x.length)]});
        assert.equal(solo.batch(0,1).constants.n,vector[j]);
    }
}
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
for (const name of ['viridis','twilight','gnuplot','jet','turbo']) assert.ok(names.includes(name),name);
assert.equal(colors({phase: false}), colors({colormap:'turbo'}));
assert.equal(colors({phase: true}), colors({colormap:'xrt phase'}));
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
        for name in ('index.html', 'app.js', 'simulation.js', 'angleUnits.js', 'worker.js', 'gpu.js', 'style.css',
                     'map.js', 'map.wgsl', 'palette.js', 'colormaps.js', 'surface.js',
                     'diffraction.js', 'zonePlate.js', 'collect.wgsl', 'crystal.js', 'bragg_transmit.wgsl',
                     'gratingCheck.js', 'diagrams.js', 'gratingGeometry.js', 'gratingStack.js',
                     'gratingBasis.js', 'volumePanel.js', 'volumePanel.css', 'volume.css',
                     'viewer.html', 'viewer.js', 'volumeGPU.js', 'model.js', 'renderer.js',
                     'beam3d.js', 'beam3d.wgsl',
                     'screen.js', 'screenPlot.js', 'screen.wgsl',
                     'scene.js', 'orientation.js', 'profile.js', 'field.wgsl', 'view.wgsl',
                     'fan.wgsl', 'data/fan.json',
                     'field.js', 'fieldPanel.js', 'fieldPlot.js', 'fieldWorker.js',
                     'fieldCrystal.js', 'fieldGrating.js', 'fieldMatrix.js', 'fieldGPU.js'):
            self.assertTrue((self.site / name).is_file())

    @unittest.skipUnless(shutil.which('node'), 'Requires Node.js')
    def test_angle_units(self):
        code = """
import assert from 'node:assert/strict';
import {grazing,rocking,scanAngle} from './angleUnits.js';
import {fieldPosition} from './plot.js';
assert.equal(scanAngle('angle',false),grazing);
assert.equal(scanAngle('grazing',true),grazing);
assert.equal(scanAngle('map',true),rocking);
assert.equal(scanAngle('angle',true),rocking);
assert.equal(scanAngle('energy',true),undefined);
const samples = new Float64Array([.05, 1, 90]);
for (const [key,value] of Object.entries({deg:1,mdeg:1000,mrad:Math.PI/0.18,
        urad:Math.PI/.00018,arcsec:3600})) {
    grazing.key = key;
    assert.ok(Math.abs(grazing.values(samples)[1]/value-1)<1e-14);
    assert.ok(Math.abs(grazing.read(value)-1)<1e-14);
    assert.equal(grazing.read(grazing.input(90)),90);
    assert.equal(rocking.input(-80),-80);
}
assert.deepEqual([...samples],[.05,1,90]);
rocking.key='mrad';
assert.equal(rocking.read(-.08),-80);
assert.equal(fieldPosition({energy:8000,angle:1,offset:-80,dx:1,dy:.1}),
    '8000 eV · Δθ -0.08 mrad · 3600 arcsec');
"""
        subprocess.run(['node', '--input-type=module', '-e', code],
                       cwd=self.site, check=True)

    @unittest.skipUnless(shutil.which('node'), 'Requires Node.js')
    def test_volume_probe(self):
        # Equivalent points from all axes must give the same local slab.
        # Use nondefault tables, nonzero cut, bend and polarization.
        code = """
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {cutLimits,volumePoint} from './volumePanel.js';
import {prepare,sectionPoint} from './model.js';
import {reflection} from './crystal.js';
const catalog = JSON.parse(await readFile('data/catalog.json'));
globalThis.fetch = async url => new Response(await readFile(fileURLToPath(url)));
const crystal = 'Si', hkl = '111', energy = 9500, alpha = 3;
const cutoff = catalog.ch/(2*reflection(catalog.crystals[crystal],hkl).d);
const angle = Math.asin(cutoff/energy), rock = 16.25;
const fixed = cutoff/Math.sin(angle + rock*1e-6);
const flat={crystal,hkl,laue:true,energy:25000,thickness:500,alpha:2,rock:0,
    entry:0,entryX:0,km:0,ks:0,rotation:0,sigma:0};
await assert.rejects(prepare(catalog,{...flat,azimuth:90}),/skew/);
const original=await prepare(catalog,flat);
for (const surfaceAzimuth of [45,90,-30,180]) {
    const turn=surfaceAzimuth*Math.PI/180;
    const m=await prepare(catalog,{...flat,surfaceAzimuth});
    assert.ok(Math.abs(m.ex-Math.cos(turn))<1e-12 && Math.abs(m.ey-Math.sin(turn))<1e-12);
    assert.ok(Math.abs(m.offset)<1e-8 && Math.abs(m.vh-original.vh)<1e-12);
    const [x,y]=sectionPoint(m,m.v0*500,500);
    assert.ok(Math.abs(x+500*m.beam[0]/m.beam[2])<1e-9);
    assert.ok(Math.abs(y+500*m.beam[1]/m.beam[2])<1e-9);
}
for(const sign of [-1,1]) {
    const m=await prepare(catalog,{...flat,azimuth:sign});
    const [x,y]=sectionPoint(m,m.v0*500,500);
    assert.ok(Math.abs(x+500*m.beam[0]/m.beam[2])<1e-9);
    assert.ok(Math.abs(y-sign*8.75712)<1e-4 && Math.abs(m.offset)<1e-8);
}
// Rotating the whole diffraction section on a spherical bend leaves the
// field invariant. A quarter turn on a toroidal bend exchanges its radii.
for(const laue of [true,false]) {
    const bent={...flat,laue,rotation:31,azimuth:-12,thickness:25,km:.1,ks:.1};
    const reference=await prepare(catalog,bent);
    for(const surfaceAzimuth of [-90,-24,45,90]) {
        const m=await prepare(catalog,{...bent,surfaceAzimuth});
        for(const key of ['gradient','chirp','vh','v0'])
            assert.ok(Math.abs(m[key]-reference[key])<1e-11,key);
    }
    const rotated=await prepare(catalog,{...bent,ks:-.3,surfaceAzimuth:90});
    const swapped=await prepare(catalog,{...bent,km:-.3});
    for(const key of ['gradient','chirp'])
        assert.ok(Math.abs(rotated[key]-swapped[key])<1e-11,key);
}
// A symmetric flat Bragg plate is invariant under rotation around H.
const bragg={...flat,laue:false,alpha:0,thickness:10,sigma:2};
const baseline=await prepare(catalog,bragg);
const rotated=await prepare(catalog,{...bragg,azimuth:90});
// A zero phase can have either sign after projecting the floating-point axes.
assert.ok(rotated.params.every((v,i)=>v===baseline.params[i]));
assert.ok(Math.abs(rotated.ex)<1e-12 && rotated.ey===1);
for (const laue of [true,false]) {
    const theta = (angle+rock*1e-6)*180/Math.PI+alpha;
    const grazing = laue ? 90-theta : theta;
    const local = {pi:true,forward:false,sigma:3,entryX:47,entry:-58,sizeX:500,sizeY:1000,
        azimuth:22,surfaceAzimuth:-33};
    // The most restrictive corner of a map combines opposite endpoints
    // on the two axes. Include sufficient rocking to expose a wrong corner.
    const base = {crystal,hkl,geometry:laue?'Laue reflected':'Bragg reflected',
        asymmetry:0,axis:'map',start:8000,stop:15000,angleStart:-12000,angleStop:9000};
    const [low,high] = cutLimits(catalog,base);
    const a = Math.asin(cutoff/(laue?8000:15000))+(laue?.009:-.012);
    const limit = laue ? 90-a*180/Math.PI : a*180/Math.PI;
    assert.equal(-low,high);
    assert.ok(high < limit && limit-high <= .10001);
    const [gmin,gmax] = cutLimits(catalog,{...base,axis:'grazing',start:12,stop:15});
    assert.deepEqual([gmin,gmax],laue ? [-5.9,74.9] : [-74.9,5.9]);
    const expected = await prepare(catalog,{...local,crystal,hkl,table:'Henke',energy,
        laue,rock,alpha,thickness:150,km:.25,ks:-.125,rotation:37});
    for (const [axis,x,f,offset] of [
        ['angle',rock,energy],['map',energy,null,rock],['grazing',grazing,energy],
        ['energy',energy,grazing],['wavelength',catalog.ch/(10*energy),grazing],
        ['energyOffset',energy-fixed,fixed]
    ]) {
        const cfg = {crystal,hkl,geometry:laue?'Laue reflected':'Bragg reflected',
            optic:'bent',axis,fixed:f,thickness:.15,rm:4,rs:-8,rotation:37,
            asymmetry:alpha,table:'Henke'};
        const point = volumePoint(catalog,cfg,x,offset);
        assert.ok(Math.abs(point.rock-rock)<1e-8,axis);
        assert.ok(Math.abs(point.energy-energy)<1e-9,axis);
        const actual = await prepare(catalog,{...point,...local});
        for (const [i,v] of expected.params.entries())
            assert.ok(Math.abs(actual.params[i]-v)<1e-6*(1+Math.abs(v)),axis+' '+i);
    }
}
"""
        subprocess.run(['node', '--input-type=module', '-e', code],
                       cwd=self.site, check=True)

    @unittest.skipUnless(shutil.which('node'), 'Requires Node.js')
    def test_volume_browser(self):
        if subprocess.run(['node', '-e', 'require.resolve("playwright")'],
                          stderr=subprocess.DEVNULL).returncode:
            self.skipTest('Needs Playwright for Node')
        probe = Path(__file__).with_name('volume_web_probe.cjs')
        with tempfile.TemporaryDirectory() as target:
            build(Path(target), revision='123456789abc')
            run = subprocess.run(['node', str(probe), target], check=True,
                                 stdout=subprocess.PIPE, text=True, timeout=90)
        if run.stdout.strip() == 'no WebGPU':
            self.skipTest('Needs WebGPU in Chrome')

    @unittest.skipUnless(shutil.which('node'), 'Requires Node.js')
    def test_simulation_links(self):
        code = """
import assert from 'node:assert/strict';
import {Simulation} from './simulation.js';
const curve = {axis:'angle', crystal:'Si', start:-80, stop:120, points:901};
const link = new Simulation('#bent-crystal?geometry=Laue&Rm=3&Rs=-8&rocking=25');
assert.deepEqual(link.system,['bent']);
assert.equal(link.number('Rs'),-8);
assert.equal(link.selection(curve).index,473);
assert.equal(new Simulation('#mirror').selection(curve).index,undefined);
const map = {...curve,axis:'map',start:8000,stop:10000,angleStart:-100,angleStop:100,rows:50};
const grid = new Simulation('#flat-crystal?mode=map&energy=8800&zoom=8500,9500,-10,10');
assert.deepEqual(grid.selection(map),{energy:8800,angle:undefined,
    range:{start:8500,stop:9500,angleStart:-10,angleStop:10}});
for (const query of ['zoom=0,0','zoom=0,901','zoom=4.5,500','rocking=Infinity','rocking=121'])
    assert.throws(()=>new Simulation('#bent-crystal?'+query).selection(curve));
for (const query of ['zoom=0,1,0,1','zoom=8500,9500,-10,-10','energy=1'])
    assert.throws(()=>new Simulation('#flat-crystal?'+query).selection(map));
assert.throws(()=>new Simulation('#mirror?v=2'));
const out = new Simulation();
out.value('hkl','1 -1 1');
out.number('sigma',0);
const url = new URL(out.url(new URL('https://example.org/xrt/?beam=3d&extra=no#volume'),
    'bent',null,'abcdef12'));
assert.equal(url.search,'?beam=3d');
const decoded = new Simulation(url.hash);
assert.equal(decoded.value('hkl'),'1 -1 1');
assert.equal(decoded.number('sigma'),0);
assert.equal(decoded.value('rev'),'abcdef12');
"""
        subprocess.run(['node', '--input-type=module'], input=code,
                       cwd=self.site, text=True, check=True)

    @unittest.skipUnless(shutil.which('node'), 'Requires Node.js')
    def test_simulation_browser(self):
        if subprocess.run(['node', '-e', 'require.resolve("playwright")'],
                          stderr=subprocess.DEVNULL).returncode:
            self.skipTest('Needs Playwright for Node')
        probe = Path(__file__).with_name('simulation_web_probe.cjs')
        subprocess.run(['node', str(probe), str(self.site)], check=True, timeout=180)

    def test_material_selector(self):
        catalog = json.loads((self.site / 'data/catalog.json').read_text(encoding='utf-8'))
        groups, materials = catalog['materialGroups'], catalog['materials']
        self.assertEqual(list(groups), ['Elements', 'Compounds'])
        keys = [key for entries in groups.values() for key, _ in entries]
        self.assertCountEqual(keys, {cls.__name__ for cls, rho in CATALOGUE.values() if rho > 0})
        for entries in groups.values():
            labels = [label for _, label in entries]
            self.assertEqual(labels, sorted(labels, key=str.casefold))
        self.assertEqual(dict(groups['Elements'])['Au'], 'Au — Gold')
        self.assertEqual(materials['Gold'], materials['Au'])
        self.assertEqual(materials['Au']['symbol'], 'Au')
        compounds = dict(groups['Compounds'])
        for key, rho in [('Quartz', 2.65), ('Silica', 2.2)]:
            self.assertEqual(compounds[key], f'SiO₂ — {key}')
            self.assertEqual(materials[key]['symbol'], 'SiO₂')
            self.assertEqual(materials[key]['density'], rho)
        self.assertEqual(materials['SiO2'], materials['Silica'])
        self.assertEqual(materials['Diamond'], materials['CVDDiamond'])
        self.assertNotEqual(materials['C']['density'], materials['CVDDiamond']['density'])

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
const quartz = await fieldMap(cat,{optic:'mirror',axis:'angle',fixed:8050,table:'Chantler total',
    substrate:{name:'Quartz',density:2.65}},.22,{...settings,tm:false,limits:[-2,2]});
assert.equal(regionAt(quartz,1)[0],cat.materials.Quartz.symbol);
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
            assert.deepEqual(f.depthRange,[0,f.hi]);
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
// Extract the -1 order from a vacuum row of the independent field map
// inside the Ni gap. Its intensity should agree with the RK45 probe at
// 920 eV below even when the scan basis rejects this ray.
const ni = {...CONFIGS.find(c=>c.optic==='blazed'),density:400,axis:'energy',
            fixed:3,substrate:{name:'Nickel',density:8.902}};
const opts = {...settings,samples:384,tm:false,backend:'cpu'};
const amp = await fieldMap(cat,ni,920,opts);
const phase = await fieldMap(cat,ni,920,{...opts,kind:'Phase'});
const s = Math.sin(Math.PI/60), shift = 2*Math.PI*1e-7*400*cat.chbar/920;
const beta = Math.sqrt(s*s+shift*(2*Math.cos(Math.PI/60)-shift));
const nx = amp.values.length/amp.z.length;
for (const row of [0,10]) {
    assert.ok(amp.z[row]<0);
    let re=0, im=0;
    for (let j=0; j<nx; j++) {
        const i=row*nx+j, phi=phase.values[i]+2*Math.PI*(j+.5)/nx;
        re += amp.values[i]*Math.cos(phi)/nx;
        im += amp.values[i]*Math.sin(phi)/nx;
    }
    assert.ok(Math.abs((re*re+im*im)*beta/s-.0012286)<2e-6);
}
for (const cfg of [crystal,laminar,plate]) {
    const f = await fieldMap(cat,cfg,cfg.crystal?20:2,{...settings,periods:undefined});
    assert.equal(f.periods,2);
}
const thin = await fieldMap(cat,{...plate,height:5,base:0},90,settings);
assert.deepEqual([thin.lo,thin.hi],[-10,15]);
// Pan the entire sample grid above the profile and then below it. Check
// the same physical rows in a taller reference view at the same pitch.
for (const cfg of [laminar,plate]) {
    const angle = cfg.zone ? 90 : 2;
    const height = cfg.zone ? cfg.height+cfg.base : cfg.depth;
    for (const [lo,role] of [[-20,'vacuum'],[height+10,cfg.zone?'vacuum':'substrate']]) {
        const options = {...settings,tm:false,xRange:[.75,1.25]};
        const pan = await fieldMap(cat,cfg,angle,{...options,limits:[lo,lo+10]});
        const ref = await fieldMap(cat,cfg,angle,{...options,samples:128,limits:[lo-5,lo+15]});
        assert.equal(regionAt(pan,lo+5)[1],role);
        assert.equal(pan.values.length,64*256);
        assert.ok(pan.values.every((v,i)=>Math.abs(v-ref.values[32*256+i])<1e-7));
    }
}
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
        # Three pixel centres, s then p per geometry. Bent-crystal probes
        # use independent DOP853 integration of the two-wave equations.
        # Other probes use Qt field_map NumPy FP64 with eigendecomposition.
        np.testing.assert_allclose(json.loads(result.stdout), [
            [.001085731005687, 2.627556e-14, 3.759291e-26],
            [.002438616993005, 1.516737e-12, 2.552557e-23],
            [.001417633684155, .000154334021347, .000045768418333],
            [.003370065495061, .000562846173523, .000175942124324],
            [.8161723175426, .9789064792418, .2962303279149],
            [.7797546454241, .9302029327720, .5708519408611],
            [.8100673846242, .9820405271513, .5114909662057],
            [.7744615163824, .9006663824634, .5608590160746],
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

    @unittest.skipUnless(shutil.which('node'), 'Requires Node.js for field navigation')
    def test_field_navigation(self):
        script = """
import assert from 'node:assert/strict';
import {fieldPanel} from './fieldPanel.js';
// Run the real handlers with a delayed worker and a canvas that records
// the plotted rectangle. No browser or GPU is needed for gesture tests.
let rect, worker, job;
const ctx = new Proxy({
    rect(...args) { rect = args; },
    createImageData(w,h) { return {data:new Uint8ClampedArray(4*w*h)}; }
},{get:(obj,key)=>obj[key] ?? (()=>{})});
globalThis.window = {devicePixelRatio:1};
globalThis.document = {createElement:()=>({getContext:()=>ctx})};
globalThis.ResizeObserver = class { observe() {} };
globalThis.Option = class {};
globalThis.Worker = class {
    constructor() { worker = this; }
    postMessage(data) { assert.ok(!job); job = data; }
};
const controls = {}, ui = key => controls[key] ??= {style:{},parentElement:{},add(){}};
const canvas = Object.assign(ui('fieldCanvas'),{
    clientWidth:800,clientHeight:350,getContext:()=>ctx,setAttribute(){},setPointerCapture(){},
    addEventListener(key,handler) { this['on'+key] = handler; }
});
ui('fieldDepth').value = 'auto';
ui('fieldSamples').value = 64;
ui('fieldSelection').hidden = ui('showField').checked = ui('plot').hidden = true;
const panel = fieldPanel(ui);
function finish(width=0,depthRange) {
    const {limits,xRange=[0,width ? 2 : 1],samples,mapAngle} = job.options;
    const [lo,hi] = limits ?? [0,100];
    assert.equal(samples,64);
    assert.equal(mapAngle,2);
    job = null;
    const dz = (hi-lo)/samples, z = Array.from({length:samples},(_,i)=>lo+(i+.5)*dz);
    worker.onmessage({data:{lo,hi,dz,z,width,xRange,depthRange,edges:[],values:z,position:String(lo)}});
}
const event = (x,y,id=0) => ({button:0,pointerId:id,pointerType:id?'touch':'mouse',isPrimary:id!==2,
    offsetX:rect[0]+x*rect[2],offsetY:rect[1]+y*rect[3]});
const wheel = scale => canvas.onwheel({...event(.5,.5),deltaY:Math.log(scale)/.003,preventDefault(){}});
panel.set({axis:'map'},{selection:{angle:2,energy:1000}});
finish();
canvas.onpointerdown(event(.5,0));
canvas.onpointerup(event(.5,.2));
assert.deepEqual(job.options.limits,[0,20]);
finish();
canvas.onpointerdown({...event(.5,.75),shiftKey:true});
canvas.onpointermove(event(.25,.5));
assert.deepEqual(job.options.limits,[5,25]);
canvas.onpointermove(event(.25,.4));
canvas.onpointermove(event(.25,.25));
finish();
assert.equal(ui('fieldPosition').textContent,'5'); // visible before pointerup
assert.deepEqual(job.options.limits,[10,30]);
canvas.onpointerup(event(.25,.25));
finish();
assert.equal(job,null);
assert.equal(ui('fieldSelection').hidden,true);
ui('fieldReset').onclick();
assert.equal(ui('fieldDepth').value,'auto');
finish(2);
// Move through the original view in a single drag, then wheel-zoom
// around a point outside the automatic depth range.
canvas.onpointerdown({...event(.5,.25),shiftKey:true});
canvas.onpointermove(event(.5,0));
finish(2);
canvas.onpointermove(event(.5,.25));
assert.equal(job.options.limits,null);
finish(2);
canvas.onpointerup(event(.5,1));
assert.deepEqual(job.options.limits,[-75,25]);
wheel(.5);
finish(2);
assert.deepEqual(job.options.limits,[-50,0]);
finish(2);
ui('fieldReset').onclick();
finish(2);
canvas.onpointerdown(event(.25,.25,1));
canvas.onpointermove(event(.25,.75,1));
assert.deepEqual(job.options.limits,[-50,50]);
finish(2);
canvas.onpointerdown(event(.75,.75,2));
canvas.onpointermove(event(0,.75,1));
canvas.onpointermove(event(1,.75,2));
finish(2);
assert.deepEqual(job.options.xRange,[.5,1.5]);
assert.deepEqual(job.options.limits,[-12.5,37.5]);
finish(2);
canvas.onpointerup(event(1,.75,2));
canvas.onlostpointercapture({pointerId:2});
canvas.onpointermove(event(.75,.25,1));
assert.deepEqual(job.options.xRange,[0,1]);
assert.deepEqual(job.options.limits,[12.5,62.5]);
canvas.onpointercancel({pointerId:1});
finish(2);
canvas.ondblclick();
finish(2,[0,100]);
wheel(.5);
assert.deepEqual(job.options.limits,[25,75]);
finish(2,[0,100]);
canvas.onpointerdown({...event(.5,.5),shiftKey:true});
canvas.onpointermove(event(.5,-1));
assert.deepEqual(job.options.limits,[50,100]);
canvas.onpointerup(event(.5,2));
finish(2,[0,100]);
assert.deepEqual(job.options.limits,[0,50]);
finish(2,[0,100]);
assert.equal(job,null);
"""
        result = subprocess.run(['node', '--input-type=module'], cwd=self.site,
                                input=script, capture_output=True, encoding='utf-8', timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)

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
        for diagram, groove in zip(sketches['gratings'][3:], ('teal', 'blue')):
            # Front and side of five top layers in each of six columns, plus legend.
            self.assertEqual(diagram.count('fill="teal"'), 2*5*6+1)
            # SVG paints the last overlapping face on top. Sample just to
            # the right of each step, inside the projected sidewall.
            svg = ElementTree.fromstring('<svg>' + diagram + '</svg>')
            faces = [(MplPath([np.fromstring(p, sep=',') for p in path.get('d')[1:-1].split('L')]),
                      path.get('fill')) for path in svg.findall('path') if path.get('fill') != 'none']

            def visible(x, y):
                return next(fill for face, fill in reversed(faces) if face.contains_point((x, y)))

            for i in range(3):
                self.assertEqual(visible(31 + 57*i, 74), 'teal')
                self.assertEqual(visible(59.5 + 57*i, 74), groove)
            # The exposed step above the groove and the outer end stay shaded.
            self.assertEqual(visible(59.5, 49), visible(202, 74))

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
        local = (self.site / 'index.html').read_text(encoding='utf-8')
        self.assertNotIn('analytics.js', local)
        self.assertNotIn('{{analytics}}', local)
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            revision = 'abc12345' * 5
            with self.assertRaises(ValueError):
                build(root, revision=revision, measurement_id='G-TEST" onload="alert(1)')
            build(root, revision=revision, measurement_id='G-TEST123456')
            prefix = f'assets/{revision}/'
            html = (root / 'index.html').read_text(encoding='utf-8')
            self.assertIn(f'src="{prefix}app.js"', html)
            self.assertIn(f'src="{prefix}analytics.js"', html)
            self.assertIn('data-measurement-id="G-TEST123456"', html)
            self.assertNotIn('googletagmanager.com', html)
            self.assertIn(f'href="{prefix}style.css"', html)
            self.assertIn(f'href="https://github.com/yxrmz/xrt/commit/{revision}"', html)
            self.assertIn(f'>{revision[:8]}</a>', html)
            self.assertTrue((root / 'LICENSE.txt').is_file())
            for name in ('style.css', 'app.js', 'analytics.js', 'worker.js', 'diffraction.js',
                         'gratingCheck.js', 'gratingStack.js', 'collect.wgsl', 'grating_reduced.wgsl',
                         'colormaps.js', 'data/catalog.json', 'data/laminar-0.5.json'):
                self.assertTrue((root / prefix / name).is_file(), name)
                self.assertFalse((root / name).exists(), name)

    @unittest.skipUnless(shutil.which('node'), 'Requires Node.js for the analytics checks')
    def test_analytics_consent(self):
        result = subprocess.run(['node', '--input-type=module'], cwd=self.site,
                                input=ANALYTICS, capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)

    @unittest.skipUnless(shutil.which('node'), 'Requires Node.js for the GPU checks')
    def test_grating_checks(self):
        result = subprocess.run(['node', '--input-type=module'], cwd=self.site,
                                input=GRATING_CHECK, capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)
        for check in json.loads(result.stdout):
            with self.subTest(optic=check['config']['optic'], rcwa=check['config'].get('rcwa')):
                if check['config'].get('rcwa'):
                    # Independent RK45 ±35, 1e-7 tolerance. The GPU checks
                    # themselves use FP64 at the same staircase resolution.
                    expected = [-.534531, .413584, -.556037, .375534,
                                 .214042, .349388, .202378, .350899]
                    np.testing.assert_allclose(check['fields'], expected, atol=.002, rtol=0)
                    continue
                expected = reference(check['config']).T.copy().view(float).ravel()
                np.testing.assert_allclose(check['fields'], expected, atol=1e-7, rtol=0)

    @unittest.skipUnless(shutil.which('node'), 'Requires Node.js for the GPU checks')
    def test_grating_basis_defaults(self):
        html = (self.site / 'index.html').read_text(encoding='utf-8')
        for control, default in [('binaryBasis', 'predict'), ('blazeBasis', 'rcwa')]:
            with self.subTest(control=control):
                options = html.split(f'<select id="{control}">', 1)[1].split('</select>', 1)[0]
                self.assertIn(f'<option value="{default}" selected>', options)
                self.assertEqual(options.count(' selected'), 1)

    def test_adaptive_grating_batches(self):
        result = subprocess.run(['node', '--input-type=module'], cwd=self.site,
                                input=ADAPTIVE_GRATINGS, capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_blazed_symmetric_scans(self):
        # Independent complex s,p references from benchmark_blazed.py,
        # RK45 at ±35 and 1e-7 tolerance. Include both the failed 8+4+4
        # windows and a finite but inaccurate value at 600 lines/mm, 4.25°.
        au = dict(name='Au', density=19.32)
        ni = dict(name='Nickel', density=8.902)
        probes = [
            (au, 400, 1000., 4.25, -.023989025-.030232971j, -.024018259-.030316651j),
            (au, 400, 1000., 5., .001689389+.017042430j, .001537027+.017101017j),
            (au, 600, 1000., 3.8, .044513650-.083196355j, .044830874-.082819430j),
            (au, 600, 1000., 4.25, -.009480356+.040153383j, -.009762141+.040100841j),
            (ni, 400, 710., 3., -.140639049-.180842452j, -.140109690-.181396373j),
            (ni, 400, 920., 3., .031394544-.015586346j, .031340020-.015457692j),
            (ni, 400, 1060., 3., -.023115803-.002753426j, -.023063403-.002828755j)]
        for substrate, density, energy, angle, s, p in probes:
            cfg = dict(optic='blazed', axis='angle', start=angle, stop=angle,
                       fixed=energy, substrate=substrate, density=density, order=-1,
                       points=1, table='Chantler total', blaze=1.5, antiblaze=6.)
            # The native predictor should cover these failed or inaccurate
            # windows without falling back to the reference integrator.
            metal = rm.Material('Au' if substrate is au else 'Ni',
                                rho=substrate['density'], table=cfg['table'])
            auto = rm.Grating(substrate=metal, reducedSolver='auto')
            with patch.object(auto, 'get_amplitude_grating_numpy', side_effect=AssertionError):
                fields = np.asarray(auto.get_amplitude(
                    energy, np.sin(np.deg2rad(angle)), rho=density, order=-1,
                    blaze=np.deg2rad(1.5), antiblaze=np.deg2rad(6.)))
            np.testing.assert_allclose(abs(fields)**2, np.abs([s, p])**2,
                                       atol=.00012, rtol=0)
            for n in (12, 16, 25):
                with self.subTest(density=density, angle=angle, energy=energy, n=n):
                    fields = reference(dict(cfg, blazeTruncation=n))[:, 0]
                    self.assertTrue(np.isfinite(fields).all())
                    if n == 25:
                        # The two methods truncate different Fourier systems.
                        # The largest amplitude difference is 0.002026
                        # for s at 400 lines/mm, 5 degrees.
                        np.testing.assert_allclose(fields, [s, p], atol=.0021, rtol=0)
                        np.testing.assert_allclose(abs(fields)**2, np.abs([s, p])**2,
                                                   atol=.00016, rtol=0)

    def test_laminar_modal_reference(self):
        # Validate the independent reference at two finite but inaccurate
        # points in the 400 lines/mm scans. RK45 uses a different TM/TE
        # discretization of the discontinuity, so compare at finite tolerance.
        cfg = accuracy.profile('laminar', 400)
        energy = np.array([1000., 1245.])
        angle = np.array([3.475, 3.])
        grating = rm.Grating(substrate=rm.Material('Au', rho=19.32, table=cfg['table']),
                             truncation=25, integrationTolerance=1e-8, reducedSolver=None)
        rk = np.array(grating.get_amplitude(
            energy, np.sin(np.deg2rad(angle)), beamInDotG=np.cos(np.deg2rad(angle)),
            rho=400, order=accuracy.ORDERS, aspect=.5, depth=15e-6)).transpose(2, 1, 0)
        for n in (15, 25, 45):
            modal = accuracy.fourier(cfg, energy, angle, n, accuracy.outputs(cfg),
                                     accuracy.ORDERS)[0]
            if n == 25:
                np.testing.assert_allclose(modal, rk, atol=5e-5, rtol=0, equal_nan=False)
            np.testing.assert_allclose(abs(modal[:, 0, 0])**2, [.07999844, .05854993],
                                       atol=2e-5, rtol=0)

    def test_laminar_projections(self):
        cases = dict(accuracy.scans())
        # Regression ceilings for today's 8+4+4 approximation, not accuracy
        # targets. The browser benchmark separately rejects large errors.
        for density, limit in ((400, .024), (600, .0096), (1200, .0008)):
            for axis in ('angle', 'energy'):
                cfg = dict(cases[f'laminar-{density}-{axis}'], points=61)
                with self.subTest(density=density, axis=axis):
                    reduced = accuracy.raw_laminar(cfg)
                    wide = accuracy.reference(cfg, 25)
                    self.assertLess(accuracy.power_error(reduced, wide).max(), limit)
                    predicted = accuracy.raw_laminar(cfg, 'auto')
                    self.assertLess(accuracy.power_error(predicted, wide).max(), .001)
                    self.assertLess(accuracy.power_error(
                        accuracy.reference(cfg, 15), wide).max(), .0007)
        # Use the raw solve so a desktop retry cannot hide a gap. Compare
        # all supported projections in both wings and around the +1 cutoff.
        for name in ('laminar-1200-angle', 'laminar-1200-energy', 'laminar-400-cutoff'):
            cfg = dict(cases[name], points=8)
            expected = accuracy.reference(cfg, 25)
            for solver, bound in [('4+4', .0012), ('4+4+4', .0004),
                                  ('8+4+4', .0008), ('16+4+4', .0005)]:
                if name.endswith('cutoff') and solver == '4+4':
                    bound = .008  # s-only, poorest truncation close to threshold
                with self.subTest(name=name, solver=solver):
                    fields = accuracy.raw_laminar(cfg, solver)
                    ref = expected[..., :fields.shape[-1]]
                    self.assertLess(accuracy.power_error(fields, ref).max(), bound)
        for depth in (35, 70):
            cfg = dict(cases[f'pole-{depth}-energy'], points=5)
            with self.subTest(depth=depth):
                fields = accuracy.raw_laminar(cfg)
                ref = accuracy.reference(cfg, 25)
                self.assertLess(accuracy.power_error(fields, ref).max(), 1e-7)

    def test_diffraction_validation(self):
        # A flagged ray can still have a finite placeholder. A finite,
        # unflagged answer can have the right intensity and wrong phase.
        cfg = dict(accuracy.cases())['laminar-400-energy-0-0']
        fields = np.ones((cfg['points'], 2), complex)
        ref = fields.copy()
        fields[0, 1] = np.nan
        fields[2, 1] = -1
        scan = dict(flags=[[1, 2]], sizes=[])
        row, valid = accuracy.metrics('probe', cfg, scan, fields, ref)
        self.assertEqual(row['invalid'], 2)
        self.assertTrue(valid[2:].all())
        self.assertEqual(row['max_dI'], 0)
        self.assertEqual(row['max_phase_deg'], 180.)
        self.assertEqual(list(accuracy.violations(row, .001, .005)), ['invalid', 'amplitude'])
        fields[3, 0] = 1.001
        row, _ = accuracy.metrics('probe', cfg, scan, fields, ref)
        self.assertIn('intensity', accuracy.violations(row, .001, .005))

    def test_laminar_peak_positions(self):
        from tests.gui import benchmark_grating_trajectories as trajectories
        cases = dict(trajectories.cases())
        # These FP64 positions agree at ±25, ±45 and ±65. Check a smaller
        # symmetric basis on every build. The Chrome diagnostic measures
        # the production projection against the wider solutions.
        for key, energy in [('peak', 1068), ('dip', 1507), ('satellite', 1835)]:
            cfg = cases[key]
            fields = accuracy.reference(cfg, 15)[0, :, 0]
            position = np.argmin if key == 'dip' else np.argmax
            with self.subTest(key=key):
                actual = cfg['start'] + position(abs(fields), axis=0)
                np.testing.assert_allclose(actual, energy, rtol=0, atol=1)

    def test_laminar_design_points(self):
        from tests.gui import benchmark_grating_trajectories as trajectories
        cases = dict(trajectories.cases())
        # s,p intensity probes from ±205, cross-checked at ±165.
        for i, expected in [(0, [.2691386, .2677172]), (1, [.1950523, .1948319]),
                            (3, [.1947089, .1924292]), (4, [.1425399, .1417705]),
                            (5, [.0405659, .0405018])]:
            cfg = dict(cases[f'{i}-sample-0'], testOrders=[-1])
            with self.subTest(profile=trajectories.PROFILES[i][0]):
                full = accuracy.reference(cfg, 65)[0, 0, 0]
                np.testing.assert_allclose(abs(full)**2, expected, rtol=0, atol=2e-5)
                if i in (4, 5):
                    reduced = accuracy.raw_laminar(cfg)[0, 0, 0]
                    np.testing.assert_allclose(abs(reduced)**2, expected, rtol=0, atol=3e-5)

    def test_multilayer_modes(self):
        cases = dict(accuracy.scans())
        # Same Fourier width isolates errors in the slab construction,
        # recursion, normalization and phase from errors in truncation.
        for preset in ('etched', 'coated', 'checkerboard'):
            for scan in ('cutoff', 'energy'):
                cfg = dict(cases[f'{preset}-400-{scan}'], points=8)
                self.check_binary_fields(cfg)
        cfg = dict(cases['etched-400-Bragg'], points=2, stop=6.63, testOrders=[-7, -1])
        self.check_binary_fields(cfg)
        for n in (25, 45):
            fields = accuracy.reference(cfg, n)
            # Reflected -7 and transmitted -1 near the C/W Bragg peak.
            np.testing.assert_allclose(abs(fields[[0, 1], [0, 1], [0, 1], 0])**2,
                                       [.00046356, .11473486], rtol=0, atol=1.5e-5)

    def test_zone_plate_modes(self):
        cases = dict(accuracy.scans())
        for name in ('zone-60-cutoff', 'zone-60-energy', 'zone-120-tilt'):
            self.check_binary_fields(dict(cases[name], points=8))

    def check_binary_fields(self, cfg):
        same = accuracy.reference(cfg, 7)
        zone = cfg['optic'] == 'zonePlate'
        if zone:
            wide = accuracy.reference(cfg, 25)
        for b, (tr, base) in enumerate(accuracy.outputs(cfg)):
            for j, order in enumerate(cfg.get('testOrders', accuracy.ORDERS)):
                case = dict(cfg, order=order, base=base,
                            geometry='transmitted' if tr else 'reflected')
                with self.subTest(case=case):
                    values = reference(dict(case, full=True)).T
                    np.testing.assert_allclose(values, same[b, :, j], atol=2e-9,
                                               rtol=0, equal_nan=False)
                    if zone:
                        error = accuracy.power_error(reference(case).T, wide[b, :, j])
                        self.assertLess(error.max(), 2e-4)

    def test_bent_crystal_propagation(self):
        # Use the same tensor and direction cosines with an independent
        # adaptive ODE integrator over the full depth, including the wings.
        for name, cfg in accuracy.crystals():
            if cfg['optic'] == 'bent':
                with self.subTest(name=name):
                    cfg = dict(cfg, points=15)
                    np.testing.assert_allclose(reference(cfg).T, accuracy.crystal_reference(cfg),
                                               atol=3e-8, rtol=0, equal_nan=False)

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
        cases.extend(dict(blazed, blazeTruncation=n, density=400.) for n in (12, 16, 25))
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
                    n = job['constants']['n']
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
