"""Static crystal and scattering data shared by xrtReflectivity and WebGlow."""
import json

import numpy as np

from xrt.backends.raycing.materials import CrystalDiamond, crystals, element
from xrt.backends.raycing.pyTTE_x.crystal_vectors import crystal_vectors
from xrt.backends.raycing.pyTTE_x.elastic_tensors import CRYSTALS, elastic_matrices


def write_json(path, data):
    path.write_text(json.dumps(data, allow_nan=False, separators=(',', ':')),
                    encoding='utf-8')


def write_scattering_tables(data):
    """Shared by the reflectivity calculator and WebGlow's crystal reader."""
    for table, columns in element.read_f1f2_all().items():
        for key in columns:
            if key.endswith('_E'):
                symbol = key[:-2]
                # Preserve every tabulated value, including both Chantler f2s.
                values = {field: columns[symbol+'_'+field].tolist()
                          for field in ('E', 'f1', 'f2', 'f2tot')
                          if symbol+'_'+field in columns}
                write_json(data / f'{table}-{symbol}.json', values)


def crystal_catalog():
    """Unit cells, atomic form factors and unrotated elastic compliance."""
    result = {}
    for name in crystals.__all__:
        c = getattr(crystals, name)(hkl=(1, 1, 1))
        lattice = dict(a=c.a, b=c.b, c=c.c, alpha=np.degrees(c.alphaRad),
                       beta=np.degrees(c.betaRad), gamma=np.degrees(c.gammaRad))
        direct, reciprocal = crystal_vectors(lattice)
        atoms = {}
        for atom in c.elements:
            atoms[atom.name] = dict(z=atom.Z, coeff=list(atom.f0coeffs), sites=[])
        if isinstance(c, CrystalDiamond):
            # Face-centred lattice and the second basis atom at (¼,¼,¼).
            sites = atoms[c.elements[0].name]['sites']
            for u in (0., .25):
                for xyz in ((0, 0, 0), (.5, .5, 0), (.5, 0, .5), (0, .5, .5)):
                    sites.append([*(v+u for v in xyz), 1.])
        else:
            for atom, xyz, weight in zip(c.elements, c.atomsXYZ, c.atomsFraction):
                atoms[atom.name]['sites'].append([*xyz, weight])
        item = result[name] = dict(chi=c.chiToF, direct=direct.tolist(),
                                   reciprocal=reciprocal.tolist(), atoms=atoms)
        if c.name in CRYSTALS:
            if getattr(c, 'nu', None) is None:
                item['compliance'] = (.01*elastic_matrices(c.name)[1]).tolist()
            else:
                item['nu'] = c.nu
    return result
