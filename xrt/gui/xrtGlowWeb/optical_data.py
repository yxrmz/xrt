"""Pack the same scattering tables and Fresnel functions as desktop xrt."""
import json
from pathlib import Path
import shutil

import numpy as np

from xrt.backends.raycing.materials import CrystalSi, Material, element
from xrt.backends.raycing.physconsts import CH, CHBAR, PI, R0


def export_crystals(target):
    from xrt.gui.xrtReflectivityWeb.crystal_data import (
        crystal_catalog, write_json, write_scattering_tables)
    source = Path(__file__).resolve().parent.parent / 'xrtReflectivityWeb'
    data = target / 'data'
    data.mkdir(parents=True, exist_ok=True)
    for name in ('materials.js', 'crystal.js'):
        shutil.copyfile(source / name, target / name)
    write_scattering_tables(data)
    write_json(data / 'crystals.json', dict(
        crystals=crystal_catalog(), ch=CH, chiVolume=-R0 / PI,
        symbols=element.elementsList, formFactors=element.read_f0_all()))


def export_blaze(target):
    """Bundle xrtReflectivity's single-order differential solver on demand."""
    from xrt.backends.raycing.materials import grating_blazed as blaze
    from xrt.backends.raycing.physconsts import AVOGADRO, PI2
    source = Path(__file__).resolve().parent.parent / 'xrtReflectivityWeb'
    for name in ('gpu.js', 'diffraction.js', 'gratingStack.js', 'gratingBasis.js',
                 'gratingGeometry.js', 'collect.wgsl'):
        shutil.copyfile(source / name, target / name)
    for name in ('fresnel.wgsl', 'grating_blazed.wgsl'):
        shutil.copyfile(Path(element.dataDir) / 'wgpu' / name, target / name)
    params = [blaze._ROTATION.real, blaze._ROTATION.imag,
              blaze._TRACE_TOLERANCE, blaze._SIGN_TOLERANCE_FP32]
    materials = {name: dict(atoms=[[name, z, 1]], mass=element.read_atomic_data(z))
                 for z, name in enumerate(element.elementsList) if 0 < z <= 92}
    catalog = dict(ch=CH, chbar=CHBAR, factor=1e-24*AVOGADRO*R0/PI2,
                   materials=materials, gratings=dict(blazeParams=params))
    (target / 'blaze.json').write_text(json.dumps(catalog), encoding='utf-8')


def export_optics(target, scenes):
    export_crystals(target / 'reflectivity')
    export_blaze(target / 'reflectivity')
    # Addresses are in vec4f units. Zero denotes an ideal surface.
    rows = [[CH, CHBAR, 0, 0]]
    addresses = {}

    def pack(spec, thickness=0):
        key = (json.dumps(spec, sort_keys=True), thickness)
        if key in addresses:
            return addresses[key]
        if 'coating' in spec:
            coating = pack(spec['coating'])
            substrate = pack(spec['substrate'])
            index = len(rows)
            rows.append([3, coating, substrate, spec['cThickness']])
            rows.append([spec['surfaceRoughness']**2, spec['substRoughness']**2, 0, 0])
        else:
            index = len(rows)
            if 'hkl' in spec:
                crystal = CrystalSi(hkl=spec['hkl'], tK=spec['tK'], table=spec['table'])
                energy = crystal.elements[0].E.astype(float)
                rows.append([4, len(energy), CH/(2*crystal.d), 0])
                # chi at fixed reciprocal vector is linear between the
                # anomalous-factor knots once the wavelength² is removed.
                chi = crystal.get_F_chi(energy, .5/crystal.d)[3:]
                a, b, c = [v*energy**2 for v in chi]
                for e, x, y, z in zip(energy, a, b, c):
                    rows.append([e, x.real, x.imag, 0])
                    rows.append([y.real, y.imag, z.real, z.imag])
            else:
                material = Material(spec.get('elements', spec['element']),
                                    quantities=spec.get('quantities'), rho=spec['rho'],
                                    table=spec['table'])
                # Each constituent has its own absorption edges. Preserve
                # all knots in the common energy domain of a compound.
                grids = [element.E.astype(float) for element in material.elements]
                energy = np.unique(np.concatenate(grids))
                energy = energy[(energy >= max(g[0] for g in grids)) &
                                (energy <= min(g[-1] for g in grids))]
                rows.append([2 if thickness else 1, len(energy), thickness, 0])
                delta = (material.get_refractive_index(energy)-1)*energy**2
                rows.extend(np.column_stack((energy, delta.real, delta.imag, np.zeros_like(energy))))
        addresses[key] = index
        return index

    for scene in scenes:
        for step in scene.get('steps', []):
            if 'optical' in step:
                thickness = step['thickness'] if step['kind'] == 'slit' else 0
                step['response'] = pack(step['optical'], thickness)
                if 'hkl' in step['optical']:
                    # Retain double precision until the viewer knows the source band.
                    step['braggEnergy'] = rows[step['response']][2]
    # Scene-independent coefficients for browser-loaded projects. The
    # refractive index decrement scales linearly with mass density.
    tables = []
    for table in ('Chantler', 'Chantler total'):
        for element in ('Be', 'C', 'Al', 'Si', 'Ni', 'Cu', 'Rh', 'Pd', 'Pt', 'Au'):
            spec = dict(element=element, rho=1., table=table)
            tables.append(dict(**spec, response=pack(spec)))
        spec = dict(element='SiO2', elements=['Si', 'O'], quantities=[1, 2],
                    rho=1., table=table)
        tables.append(dict(**spec, response=pack(spec)))
    data = np.asarray(rows, dtype='<f4')
    if not np.isfinite(data).all():
        raise ValueError('Invalid scattering coefficients')
    data.tofile(target / 'optics.bin')

    # Reuse the backend's complex interfaces and rough-layer recursion.
    # Exclude its standalone entry points and their buffer bindings.
    shaders = Path(__file__).resolve().parents[2] / 'backends' / 'raycing' / 'wgpu'

    def read(name):
        return (shaders / (name + '.wgsl')).read_text(encoding='utf-8')

    planar = read('planar')
    stack = read('multilayer')
    # Use the calculator's constant-coefficient TT interval. The Fresnel
    # module names its two-channel multiply "mul" and its scalar one "product".
    tt = read('pytte_reduced')
    bragg = (tt[tt.index('fn times_i'):tt.index('fn mul(')] +
             tt[tt.index('fn conj'):tt.index('fn clog')] +
             tt[tt.index('fn slab_pair'):tt.index('fn functions(')])
    pieces = [read('fresnel'), planar[planar.index('fn principal_root'):planar.index('fn surface')],
              'override fixed_width: bool = false;',
              stack[stack.index('struct Stack'):stack.index('@compute')],
              tt[tt.index('const one'):tt.index('var<private> status')],
              bragg.replace('mul(', 'product(')]
    (target / 'interfaces.wgsl').write_text('\n'.join(pieces), encoding='utf-8')
    return dict(materials=tables)
