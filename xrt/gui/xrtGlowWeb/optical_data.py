"""Pack the same scattering tables and Fresnel functions as desktop xrt."""
import json
from pathlib import Path

import numpy as np

from xrt.backends.raycing.materials import CrystalSi, Material
from xrt.backends.raycing.physconsts import CH, CHBAR


def export_optics(target, scenes):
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
        crystals = [(hkl, 297.15) for hkl in
                    ([1, 1, 1], [2, 2, 0], [3, 1, 1], [3, 3, 3], [4, 0, 0])]
        if table == 'Chantler total':
            crystals.extend(([1, 1, 1], temp) for temp in (102.15, 133.15))
        for hkl, temperature in crystals:
            spec = dict(element='Si', hkl=hkl, tK=temperature, table=table)
            address = pack(spec)
            tables.append(dict(**spec, response=address, braggEnergy=rows[address][2]))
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
    pieces = [read('fresnel'), planar[planar.index('fn principal_root'):planar.index('fn surface')],
              'override fixed_width: bool = false;',
              stack[stack.index('struct Stack'):stack.index('@compute')]]
    (target / 'interfaces.wgsl').write_text('\n'.join(pieces), encoding='utf-8')
    return dict(materials=tables)
