"""Export mounted hardware and its propagation graph from desktop xrt.

Run this file as a script with the desktop checkout on PYTHONPATH. Neither
the regular web build nor the browser needs Qt or the kinematics backend.
"""
import json
from collections import Counter
from pathlib import Path
from types import SimpleNamespace

import numpy as np

import xrt
from xrt.backends import raycing
from xrt.backends.raycing.oes import Plate, ToroidMirror
from xrt.backends.raycing.apertures import RoundAperture
from xrt.backends.raycing.detectors import DetectorScreen
from xrt.backends.raycing.sources import Wiggler
from xrt.backends.raycing.physconsts import CHeVcm, E2W, SIE0, SIM0
from xrt.backends.raycing.stages import LinearStage, RotationStage, Stage
from xrt.gui.commons.render_materials import get_render_material
from xrt.gui.xrtGlow._utils import is_aperture, is_oe
from xrt.gui.xrtGlow.ogl.objects import OEMesh3D
from xrt.gui.xrtGlow.ogl.stage_meshes import stage_plates
from xrt.gui.xrtGlow.widgets.opengl import _aperture_surfaces


def matrix(pose):
    return np.round(pose[:3].ravel(), 9).tolist()


def outgoing(line, key, center):
    """Use Glow's first downstream beam consumer, including split branches."""
    for element, operations in line.flowU.items():
        for args in operations.values():
            if key not in raycing.beam_input_ids(args.get('beam')):
                continue
            try:
                delta = np.asarray(line.oesDict[element][0].center, float) - center
            except (ValueError, TypeError):
                return None  # Auto-positioned screen needs propagation.
            length = np.linalg.norm(delta)
            if np.isfinite(length) and length > 1e-12:
                return np.round(delta / length, 12).tolist()
            return None


def appearance(materials, obj, fallback):
    name = obj.renderOptions.get('color', 'auto')
    optical = getattr(obj, 'material', None)
    if isinstance(optical, (list, tuple)):
        optical = optical[0] if optical else None
    material = get_render_material(name, fallback, optical)
    if name == 'auto':
        name = fallback if material == get_render_material('auto', fallback) else optical.name
    materials[name] = material
    return name


def bulk(material):
    el = material.elements[0]
    return dict(element=el.name, rho=float(material.rho), table=el.table)


def wiggler(oe, parent):
    mesh = OEMesh3D(oe, parent)
    pole = mesh._magnet_dimensions(mesh._resolve_magnet_shape(None))
    return dict(distE='flat', energies=[oe.eMin, oe.eMax],
                widths=[oe.dx, oe.dz, oe.dxprime, oe.dzprime],
                xPrimeMax=oe.xPrimeMax, zPrimeMax=oe.zPrimeMax,
                strength=oe.K, magnet=dict(
                    gamma=oe.gamma, period=oe.period, periods=oe.n, pole=pole,
                    K=oe.K, field=oe.B, radius=oe.rho * 1000,
                    critical=1.5 * oe.gamma**2 * oe.B * SIE0 / SIM0 / E2W,
                    diffraction=2*CHeVcm*10*oe.period*oe.n/(2*np.pi)**2,
                    perEV=oe.distE == 'eV'))


def source_settings(oe, parent):
    if isinstance(oe, Wiggler):
        return wiggler(oe, parent)
    widths, profiles = [], []
    for dim in ('x', 'z', 'xprime', 'zprime'):
        dist = getattr(oe, 'dist'+dim)
        if dist not in (None, 'flat', 'normal'):
            raise ValueError(dist)
        widths.append(float(getattr(oe, 'd'+dim)) if dist else 0.)
        profiles.append(dist)
    source = dict(widths=widths, profiles=profiles, distE=oe.distE,
                  energies=list(oe.energies), filamentBeam=oe.filamentBeam)
    if oe.energyWeights is not None:
        source['energyWeights'] = list(oe.energyWeights)
    return source


def combine_filter_frames(steps, targets, parts):
    """Trace a plate and its coplanar mask at one intersection and plot."""
    uses = Counter(i for s in steps for i in s['inputs'])
    frames = {}
    for plate in steps:
        if plate.get('overEdge') != 'all' or plate.get('round'):
            continue
        index, = plate['inputs']
        mask = steps[index]
        if uses[index] != 1 or 'outer' not in mask or mask['bounds'] != plate['bounds']:
            continue
        a, b = targets.get(mask['name']), targets.get(plate['name'])
        if not (a and b and a['mount'] == b['mount'] and
                np.allclose(a['center'], b['center'], rtol=0, atol=1e-7) and
                np.allclose(a['axes'], b['axes'], atol=1e-7)):
            continue
        plate.update(inputs=mask['inputs'], outer=mask['outer'])
        frames[mask['name']] = plate['name']
        del targets[mask['name']]

    # Keep the mask solids attached to the plate's visibility and stage.
    for part in parts:
        if part['name'] in frames:
            part['name'] = frames[part['name']]
    indices = {}
    for i, step in enumerate(steps):
        if step['name'] not in frames:
            step['inputs'] = [indices[j] for j in step['inputs']]
            indices[i] = len(indices)
    return [steps[i] for i in indices]


def propagation(line, targets, materials, parent, parts):
    """Keep flow order. Slits change the beam in place, reflect creates a branch."""
    steps, outputs = [], {}
    for key, operations in line.flowU.items():
        oe = line.oesDict[key][0]
        for op, args in operations.items():
            inputs = raycing.beam_input_ids(args.get('beam'))
            step = dict(name=oe.name, inputs=[outputs[k] for k in inputs])
            if op == 'shine':
                assert not steps
                step.update(kind='source', center=list(oe.center))
                source = source_settings(oe, parent)
            elif op == 'double_refract':
                step.update(kind='slit', bounds=[*oe.limPhysX, *oe.limPhysY],
                            thickness=oe.t, round=oe.shape == 'round',
                            optical=bulk(oe.material), finish=appearance(materials, oe, 'Quartz'),
                            overEdge=str(oe.overEdge).lower())
            elif op == 'propagate' and isinstance(oe, RoundAperture):
                step.update(kind='slit', bounds=[-oe.r, oe.r, -oe.r, oe.r], round=True)
            elif op == 'propagate':
                def limits(blades):
                    return [blades.get(k) for k in ('left', 'right', 'bottom', 'top')]
                step.update(kind='slit', bounds=limits(oe.blades))
                if oe.outerLimits:
                    step['outer'] = limits(oe.outerLimits)
            elif op == 'reflect':
                step.update(kind='mirror', bounds=[*oe.limPhysX, *oe.limPhysY],
                            round=bool(oe.shape == 'round'))
                if isinstance(oe, ToroidMirror):
                    step.update(r=oe.r, R=oe.R)
                if oe.limOptX is not None or oe.limOptY is not None:
                    step['physical'] = step['bounds']
                    x = oe.limPhysX if oe.limOptX is None else oe.limOptX
                    y = oe.limPhysY if oe.limOptY is None else oe.limOptY
                    step['bounds'] = [*x, *y]
                if hasattr(oe.material, 'hkl'):
                    step['crystal'] = True
                    step['optical'] = dict(element='Si', hkl=list(oe.material.hkl),
                                           tK=float(oe.material.tK), table=oe.material.elements[0].table)
                elif hasattr(oe.material, 'coating'):
                    m = oe.material
                    step['optical'] = dict(coating=bulk(m.coating), substrate=bulk(m.substrate),
                                           cThickness=m.cThickness, surfaceRoughness=m.surfaceRoughness,
                                           substRoughness=m.substRoughness)
                elif oe.material is not None:
                    step['optical'] = bulk(oe.material)
                if ('physical' in step and not step.get('crystal') and
                        not step['round'] and oe.overEdge == 'yMax'):
                    step.update(overBounds=step['physical'],
                                thickness=oe.renderOptions.get('thickness', 0))
            elif op == 'expose':
                x, z = np.asarray(oe.x), np.asarray(oe.z)
                center = list(oe.center)
                auto = bool(center[2] == 'auto')
                if auto:
                    center[2] = targets[steps[step['inputs'][0]]['name']]['center'][2]
                step.update(kind='screen', center=center, autoZ=auto,
                            axes=[x.tolist(), np.cross(z, x).tolist(), z.tolist()],
                            width=oe.renderOptions.get('width', 0),
                            height=oe.renderOptions.get('height', 0))
                if (isinstance(oe, DetectorScreen) and args.get('withHistogram') and
                        any(oe.limPhysX) and any(oe.limPhysY)):
                    x0, x1 = oe.limPhysX
                    y0, y1 = oe.limPhysY
                    step.update(bounds=[x0, x1, y0, y1],
                                width=x1-x0, height=y1-y0)
            else:
                raise ValueError(f'Unsupported operation {op}')
            if op == 'propagate' and (oe.mount is None or oe.name == 'JJslits'):
                step.update(finish=appearance(materials, oe, 'Cu'), aperture=oe.renderOptions)
            if step['kind'] == 'slit' and oe.mount is None:
                # Seed the free window/shutter heights from the last fixed
                # optical center. The GPU survey refines each auto coordinate.
                center = list(oe.center)
                auto = [v == 'auto' for v in center]
                if any(auto):
                    prior = steps[step['inputs'][0]]
                    seed = targets.get(prior['name'], prior)['center']
                    center = [seed[i] if flag else v for i, (flag, v) in enumerate(zip(auto, center))]
                    step['autoCenter'] = auto
                step['center'] = center
            outputs[inputs[0] if op == 'propagate' else key] = len(steps)
            steps.append(step)
    steps = combine_filter_frames(steps, targets, parts)
    for i, step in enumerate(steps):
        if step['name'] == 'JJslits':
            source['jjIndex'] = i
    return dict(steps=steps, **source)


def stage_settings(line):
    """Store the mount graph in evaluation order, in desktop controller units."""
    for key in line.sort_stages():
        stage = line.stagesDict[key]
        supports = [s for s in (stage.mount, stage.mount2, stage.mount3) if s]
        pose = stage.mountOffset if supports else stage.globalPose
        entry = dict(name=stage.name, mounts=[s.name for s in supports],
                     pose=pose.matrix[:3].ravel().tolist())
        if len(supports) > 1:
            entry['reference'] = (stage.yReference or stage.mount).name
        if isinstance(stage, Stage):
            entry.update(axis=stage.axis, position=stage.position,
                         min=stage.positionMin, max=stage.positionMax,
                         unit=stage.positionUnit, direction=stage.direction,
                         offset=stage.positionOffset,
                         factor=stage._units[stage.positionUnit])
        if isinstance(stage, RotationStage):
            entry['pivot'] = list(stage.pivotPoint)
            if stage.positionUnit == 'eV':
                entry['crystal'] = next(oe.name for oe, *_ in line.oesDict.values()
                                        if getattr(oe, 'material', None) is stage.crystal)
        yield entry


def assembly(path, materials):
    line = raycing.BeamLine()
    line.load_from_xml(str(path))
    settings = path.with_suffix('.scene_properties.json')
    parent = SimpleNamespace(**json.loads(settings.read_text(encoding='utf-8')))
    parts = []
    meshes = {}
    targets = {}
    # Sources and image planes are generated from the propagated beam.
    for key, (oe, *_) in line.oesDict.items():
        if getattr(oe, 'mount', None) is None:
            continue
        if not (is_oe(oe) or is_aperture(oe)):
            x, z = np.asarray(oe.x), np.asarray(oe.z)
            targets[oe.name] = dict(mount=oe.mount.name, center=list(oe.center),
                                    axes=[x.tolist(), np.cross(z, x).tolist(), z.tolist()], beam=None)
            continue
        mesh = meshes[key] = OEMesh3D(oe, parent)
        mesh.isEnabled = True
        mesh.transMatrix[0] = mesh.get_loc2glo_transformation_matrix(oe)
        # Capture the physical frame before converting the optical surfaces
        # to scaled primitives. A crystal's center can be far from its centroid.
        local = np.array(mesh.transMatrix[0].data()).reshape(4, 4, order='F')
        center = np.asarray(oe.center, float)
        targets[oe.name] = dict(mount=oe.mount.name, center=center.tolist(), axes=local[:3, :3].T.tolist(),
                                beam=outgoing(line, key, center))
        if isinstance(oe, Plate):
            # The web aperture kernel uses X/Z for the face and +Y for
            # depth. A desktop Plate uses X/Y and -Z respectively.
            x, y, z = local[:3, :3].T
            targets[oe.name]['axes'] = [x.tolist(), (-z).tolist(), y.tolist()]
            points, *_ = mesh.generate_surface_local_f(0, False, *mesh.get_limits(0))
            mesh.surfaceBounds[0] = np.array((points.min(axis=0), points.max(axis=0)))
            continue
        if is_oe(oe):
            targets[oe.name]['sequence'] = oe.rotationSequence
        aperture = is_aperture(oe)
        material = appearance(materials, oe, 'Cu' if aperture else 'Si')
        for face in _aperture_surfaces(oe) if aperture else [0]:
            limits = mesh.get_limits(face)
            points, *_ = mesh.generate_surface_local_f(face, False, *limits)
            bounds = np.array((points.min(axis=0), points.max(axis=0)))
            mesh.surfaceBounds[face] = bounds
            if oe.name == 'JJslits':
                continue  # Draw the adjustable blades from the live opening.
            pose = np.array(mesh.surface_orientation(face).data()).reshape(4, 4, order='F')
            part = dict(name=oe.name, material=material)
            if isinstance(oe, ToroidMirror):
                part.update(shape='toroid', model=matrix(pose), r=oe.r, R=oe.R,
                            x=limits[0], y=limits[1], back=float(bounds[0, 2]))
            else:
                # Bake flat surfaces as scaled unit primitives. Preserve the
                # exact diameter rather than the bounds of a sampled circle.
                disk = not aperture and oe.shape == 'round'
                if disk:
                    bounds[:, :2] = np.array(limits).T
                pose[:3, 3] += pose[:3, :3] @ bounds.mean(axis=0)
                pose[:3, :3] *= bounds[1] - bounds[0]
                part.update(shape='disk' if disk else 'box', model=matrix(pose))
            parts.append(part)
    plate_indices = {}
    for stage, kind, pose in stage_plates(line, meshes):
        targets[stage.name] = dict(center=list(stage.center))
        part = dict(name=stage.name, material=appearance(materials, stage, 'Steel'),
                    model=matrix(pose))
        if isinstance(kind, tuple):
            part.update(shape='cradle', chord=kind[1])
        else:
            part.update(shape='disk' if kind else 'box')
        # stage_plates emits the carriage, bed, then the piston or tongues
        # and shoulders. A cradle rotates with its top, a bearing stays put.
        i = plate_indices.get(stage, 0)
        plate_indices[stage] = i + 1
        if isinstance(stage, LinearStage) and stage.axis == 'z' and kind == 1:
            part['motion'] = 'piston'
        elif isinstance(stage, Stage) and (i == 0 or part['shape'] == 'cradle'):
            part['motion'] = 'carriage'
        parts.append(part)
    for stage, count in plate_indices.items():
        if isinstance(stage, LinearStage) and stage.axis != 'z' and count > 2:
            # One more shoulder than tongue.
            plates = [p for p in parts if p['name'] == stage.name]
            for part in plates[2:2 + (count - 3) // 2]:
                part['motion'] = 'carriage'
    return dict(name=path.name, stages=len(line.stagesDict), parts=parts,
                kinematics=list(stage_settings(line)), targets=targets,
                azimuth=line.azimuth, **propagation(line, targets, materials, parent, parts))


if __name__ == '__main__':
    folder = Path(xrt.__file__).resolve().parents[1] / 'examples' / 'withRaycing' / '21_Kinematics'
    materials = {k: get_render_material('auto', k) for k in ('Cu', 'Si', 'Screen', 'Steel')}
    models = [assembly(folder / name, materials) for name in (
        '06_kb_platform.xml', '07_round_tripod.xml', 'dcm_stages.xml', 'tripod_mirror.xml',
        'bioxas-main-kinematics.xml')]
    # Use the same finish for the two magnet polarities, including the
    # highlights. Keep the blue preset available for any optical hardware.
    ambient, diffuse, specular, gloss = materials['Aluminum (red anodized)']
    materials['Aluminum (blue anodized)'] = (
        ambient[::-1], diffuse[::-1], specular, gloss)
    output = Path(__file__).with_name('assemblies.json')
    output.write_text(json.dumps(dict(materials=materials, models=models),
                                 allow_nan=False, indent=2) + '\n', encoding='utf-8')
