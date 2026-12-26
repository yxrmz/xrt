import {readAsset} from './materials.js';
import {reflection} from './crystal.js';
import {chart, channels} from './plot.js';
import {grazing, scanAngle} from './angleUnits.js';
import {fieldPanel} from './fieldPanel.js';
import {Simulation, shareButton} from './simulation.js';
import {heatmap, limits as mapLimits} from './map.js';
import {crystalSketch, gratingSketch, zoneSketch, plateSketch, materialColors as colors} from './diagrams.js';

const ui = id => document.getElementById(id);
const form = ui('setup');
const buildId = document.querySelector('.commit a')?.textContent;
const field = fieldPanel(ui,run,{
    setFixed: value => setScanValue('fixed',value),
    get catalog() { return catalog; },
    get scanning() { return !result || !!volumeSelection; },
    apply: applyVolume
});
const plot = chart(ui,field.request);
const worker = new Worker(new URL('worker.js', import.meta.url), {type: 'module'});
const map = heatmap(ui, worker, refineMap, (selection,grid) => field.set(config,{selection,grid}));
const mapping = () => form.elements.mode.value === 'map';
const plate = () => ui('family').value === 'plate';
const planarFamily = () => plate() || ui('family').value === 'planar';
function optic() {
    if (!planarFamily()) return ui('family').value;
    const structure = form.elements.optic.value;
    return plate() && structure === 'mirror' ? 'plate' : structure;
}
const crystal = () => ['crystal', 'bent'].includes(optic());
const grating = () => ['laminar', 'blazed', 'mlGrating'].includes(optic());
const zone = () => optic() === 'zonePlate';
const radial = () => zone() && !mapping() && ui('axis').value === 'radius';
const whole = () => zone() && !mapping() && ui('axis').value !== 'angle' && ui('zoneMode').value === 'whole';
const number = id => ui(id).valueAsNumber;
const cell = () => catalog.crystals[ui('crystal').value];
const cut = () => reflection(cell(), ui('hkl').value);
const laue = () => ui('geometry').value.startsWith('Laue');
const fixedAngle = axis => axis === 'energy' || axis === 'wavelength';
let scanUnits = {start:grazing, stop:grazing, amin:grazing, amax:grazing};
const activeAngle = () => mapping() ? scanUnits.amin : scanUnits.start ?? scanUnits.fixed;
// Preserve full precision across display changes, including repeated switches
// between families. Only parse the rounded text if the user edited it.
const displayed = new Map();
function setScanValue(id, value) {
    const unit = scanUnits[id];
    if (unit && Number.isFinite(value)) {
        ui(id).value = unit.input(value);
        displayed.set(id,{value,text:ui(id).value});
    } else {
        displayed.delete(id);
        ui(id).value = value;
    }
}
function scanValue(id) {
    const text = ui(id).value, cached = displayed.get(id);
    if (!scanUnits[id] || !text.trim() || !Number.isFinite(+text)) return text;
    return cached?.text === text ? cached.value : scanUnits[id].read(+text);
}
let volumeSelection;
let catalog, revision = 0, config, timer, result, originalMap, runtimeTimer, percent, sliding;

function addLayer(key, name, width) {
    const element = document.createElement('div');
    element.id = key + 'Layer';
    element.innerHTML = `<label class="layer-name" style="--chip:${colors[key]}" for="${key}" id="${key}Title"></label>
        <div class="layer-grid">
            <select id="${key}"></select>
            <input id="${key}Density" aria-label="${key} density" type="number" min="0" step="any" required>
            ${width ? `<input id="${key}Width" aria-label="${key} thickness" type="number" value="${width}" min="0" step="any" required>` : ''}
        </div>`;
    ui('layers').append(element);
    const select = ui(key);
    for (const [title, entries] of Object.entries(catalog.materialGroups)) {
        const group = document.createElement('optgroup');
        group.label = title;
        for (const [preset, label] of entries) group.append(new Option(label, preset));
        select.append(group);
    }
    select.value = name;
    select.onchange = () => { ui(key + 'Density').value = catalog.materials[select.value].density; };
    select.onchange();
}

function show(el, enabled) {
    el.hidden = !enabled;
    for (const field of el.querySelectorAll('input,select')) field.disabled = !enabled;
}

const layerSymbol = key => catalog.materials[ui(key).value].symbol;
const stackSymbols = () => ({
    top:layerSymbol('top'), bottom:layerSymbol('bottom'), substrate:layerSymbol('substrate')
});

function planarDiagram() {
    const multi = optic() === 'multilayer', coated = optic() === 'coated';
    ui('reflectionBeam').style.display = plate() ? 'none' : '';
    if (plate()) {
        ui('slab').innerHTML = plateSketch({colors, coated, multi, rear:ui('rear').checked, ...stackSymbols()});
        return;
    }
    const layers = multi ? ['top', 'bottom', 'top', 'bottom', 'top', 'bottom'] : coated ? ['bottom'] : [];
    layers.push('substrate');
    let svg = '', y = 67;
    for (const key of layers) {
        const h = key === 'substrate' ? 23 : multi ? 6 : 16;
        svg += `<path fill="${colors[key]}" d="M40 ${y}h147v${h}H40Z"/>
            <path fill="${colors[key]}" d="M187 ${y}l30 -24v${h}l-30 24Z"/>
            <path fill="#122b4744" d="M187 ${y}l30 -24v${h}l-30 24Z"/>`;
        y += h;
    }
    const surface = multi ? 'url(#face)' : coated ? '#759bc0' : '#bdcbd6';
    svg += `<path d="M40 67L70 43H217L187 67Z" fill="${surface}"/>`;
    const labels = multi ? [['top', 49], ['bottom', 72], ['substrate', 104]] :
        coated ? [['bottom', 53], ['substrate', 82]] : [['substrate', 60]];
    for (const [key, height] of labels) {
        const text = layerSymbol(key);
        svg += `<rect x="236" y="${height - 8}" width="8" height="8" rx="1" fill="${colors[key]}"/>
            <text x="250" y="${height}" font-size="12" fill="#234559">${text.length > 10 ? text.slice(0, 9) + '…' : text}</text>`;
    }
    ui('slab').innerHTML = svg;
}

function baseThickness(beam) {
    const base = ui('base').value.trim().toLowerCase();
    if (base === 'auto') return beam === 'transmitted' ? 0 : null;
    if (beam === 'reflected' && /^(\+?inf(inity)?|∞)$/.test(base)) return null;
    if (!base || !Number.isFinite(+base) || +base < 0)
        throw new Error('Use auto or a nonnegative base thickness. Only reflection accepts inf.');
    return +base;
}

function gratingProfile() {
    const cfg = {density:number('density'), order:number('order')};
    const basis = ui(optic() === 'blazed' ? 'blazeBasis' : 'binaryBasis').value;
    if (basis === 'predict') cfg.predict = true;
    if (optic() === 'blazed') {
        cfg.blaze = number('blaze');
        if (basis === 'rcwa') cfg.rcwa = {orders:+ui('rcwaOrders').value, slices:+ui('rcwaSlices').value};
        if (+basis) cfg.blazeTruncation = +basis;
        cfg.antiblaze = ui('linkFacets').checked ? 90-cfg.blaze : number('antiblaze');
    } else {
        cfg.aspect = number('aspect');
        cfg.adaptive = basis === 'adaptive';
    }
    if (optic() === 'laminar') cfg.depth = number('depth');
    if (optic() === 'mlGrating') {
        cfg.preset = ui('preset').value;
        cfg.geometry = ui('beam').value;
        cfg.base = baseThickness(cfg.geometry);
        if (cfg.preset === 'coated') cfg.depth = number('relief');
    }
    return cfg;
}

function zoneProfile() {
    const geometry = ui('zoneBeam').value;
    const cfg = {geometry, order:number('zoneOrder'), aspect:number('zoneRatio'),
        height:number('zoneHeight'), whole:whole(), full:ui('zoneSolver').value === 'full'};
    if (radial() || whole()) cfg.outerWidth = number('outerWidth');
    else cfg.period = number('period');
    if (whole()) {
        cfg.stopRatio = number('stopRatio');
        if (!radial()) cfg.radialPoints = number('radialPoints');
    }
    if (ui('membrane').checked) {
        const width = ui('supportWidth').value.trim();
        cfg.base = geometry === 'reflected' && /^(\+?inf(inity)?|∞)$/i.test(width) ? null : +width;
        if (cfg.base !== null && !(Number.isFinite(cfg.base) && cfg.base > 0))
            throw new Error('Use a positive support thickness. Only reflection accepts inf.');
    }
    return cfg;
}

function diagram() {
    const planar = planarFamily();
    const figure = ui('schematic');
    const drawing = ui('drawing');
    ui('planar').style.display = planar ? '' : 'none';
    figure.parentElement.hidden = false;
    drawing.replaceChildren();
    if (planar) {
        figure.setAttribute('aria-label',plate() ? 'Transmitted beam through a parallel plate of normal thickness d' :
            'Incident and reflected beams at grazing angle θ');
        return planarDiagram();
    }
    const invalid = document.querySelector('.sample :invalid');
    if (invalid) {
        figure.parentElement.hidden = true;
        return;
    }
    if (zone()) {
        let profile;
        try { profile = zoneProfile(); }
        catch { figure.parentElement.hidden = true; return; }
        const name = layerSymbol('zone');
        drawing.innerHTML = zoneSketch({...profile,colors,name,
            substrate:ui('membrane').checked ? layerSymbol('substrate') : null});
        figure.setAttribute('aria-label', `Zone plate with concentric ${name} zones, ` +
            `${profile.geometry} order ${profile.order}. Cross section shows zone height and period.`);
    } else if (crystal()) {
        const bent = optic() === 'bent', name = ui('crystal').value;
        const geometry = ui('geometry').value, alpha = number('asymmetry');
        let indices, rm, rs;
        try {
            indices = cut();
            if (bent) {
                rm = radius('rm');
                rs = radius('rs');
            }
        } catch {
            figure.parentElement.hidden = true;
            return;
        }
        drawing.innerHTML = crystalSketch({direct:cell().direct, cut:indices, name, geometry, alpha, bent, rm, rs});
        figure.setAttribute('aria-label', `${name} ${geometry}, plane normal H for (${indices.hkl.join(' ')}). ` +
            `Asymmetry ${alpha}° from the symmetric cut. ` +
            (bent ? `Meridional and sagittal radii ${rm ?? '∞'} and ${rs ?? '∞'} m.` : 'Direct unit cell.'));
    } else {
        let profile;
        try {
            profile = gratingProfile();
            drawing.innerHTML = gratingSketch({optic:optic(), colors, ...profile,
                topWidth:number('topWidth'), bottomWidth:number('bottomWidth'), pairs:number('pairs'),
                materials:stackSymbols()});
        } catch {
            figure.parentElement.hidden = true;
            return;
        }
        const kind = profile.preset ? `${profile.preset} multilayer` : optic();
        figure.setAttribute('aria-label', `${kind} grating, ${profile.geometry ?? 'reflected'} order ${number('order')}. ` +
            'Period p and height h. Groove height and layer repetitions are schematic.');
    }
}

function layout() {
    const grid = mapping();
    angleLabels();
    show(ui('curveSettings'), !grid);
    show(ui('mapSettings'), grid);
    ui('curveTools').hidden = ui('plot').hidden = grid;
    field.visibility();
    ui('mapTools').hidden = ui('map').hidden = !grid;
    const surface = grid && form.elements.projection.value === 'surface';
    ui('map').classList.toggle('surface', surface);
    ui('cameraTools').hidden = !surface;
    ui('readout').hidden = surface;
    ui('runTitle').textContent = grid ? 'Run map' : 'Run scan';
    ui('plotHint').textContent = grid ? 'Scroll or drag to refine the map · Double-click to reset' :
        'Drag to zoom · Double-click to reset';
    const planar = planarFamily();
    const ml = optic() === 'mlGrating', preset = ui('preset').value;
    const multi = optic() === 'multilayer' || ml, stack = multi || optic() === 'coated';
    show(document.querySelector('.optics'), planar);
    ui('bulkTitle').textContent = plate() ? 'Bulk' : 'Mirror';
    show(ui('plateSettings'),plate());
    show(ui('rearLabel'),plate() && stack);
    ui('plateInfo').textContent = !stack ? 'Single pass through both faces, including absorption.' :
        ui('rear').checked ? 'Coherent reflections in the front stack and substrate.' :
        'Single pass through the substrate. The front stack includes interference.';
    document.querySelector('.sample').classList.toggle('single', !stack);
    show(ui('crystalSettings'), crystal());
    show(ui('bending'), optic() === 'bent');
    show(ui('rotationLabel'), optic() === 'bent' && Boolean(cell().compliance));
    const braggTransmission = ui('geometry').options[1];
    braggTransmission.disabled = optic() === 'bent';
    if (braggTransmission.disabled && braggTransmission.selected) ui('geometry').selectedIndex = 0;
    show(ui('gratingSettings'), grating());
    show(ui('zoneSettings'), zone());
    show(ui('zoneModeLabel'), zone() && !grid && ui('axis').value !== 'angle');
    show(ui('periodLabel'), zone() && !radial() && !whole());
    show(ui('outerLabel'), radial() || whole());
    show(ui('stopLabel'), whole());
    show(ui('radialLabel'), whole() && !radial());
    show(ui('supportLabel'), zone() && ui('membrane').checked);
    ui('quantitySelector').hidden = whole();
    ui('meanEfficiency').hidden = !whole();
    for (const field of ['s','p','mean']) ui(field).parentElement.hidden = whole();
    if (whole() && !radial()) {
        setScanValue('fixed',90);
        ui('fixed').disabled = true;
    }
    ui('zoneInfo').textContent = whole() ? (radial() ?
        'Ring mean at normal incidence. Efficiency is zero inside the central stop.' :
        'Normal incidence · Power averaged over the illuminated area.') : radial() ?
        'Normal incidence · Local period decreases toward the rim.' :
        'One material zone and a gap per period. Normal incidence is 90°.';
    if (zone() && ui('membrane').checked && ui('zoneBeam').value === 'reflected')
        ui('zoneInfo').textContent += ' Use inf for a semi-infinite support.';
    show(ui('stackSettings'), ml);
    show(ui('baseLabel'), ml);
    show(ui('reliefLabel'), ml && preset === 'coated');
    show(ui('aspectLabel'), optic() === 'laminar' || ml);
    show(ui('depthLabel'), optic() === 'laminar');
    show(ui('blazeLabel'), optic() === 'blazed');
    show(ui('backLabel'), optic() === 'blazed');
    show(ui('linkLabel'), optic() === 'blazed');
    show(ui('blazeBasisLabel'), optic() === 'blazed');
    const rcwa = optic() === 'blazed' && ui('blazeBasis').value === 'rcwa';
    show(ui('rcwaSettings'), rcwa);
    show(ui('binaryBasisLabel'), optic() === 'laminar' || ml);
    ui('binaryBasis').querySelector('[value="predict"]').textContent = ml ?
        'Bethe predictor' : 'RFB · Bethe predictor';
    ui('binaryBasis').querySelector('[value="fixed"]').textContent = ml ?
        'Fixed ±7' : 'RFB 8+4+4';
    if (ui('linkFacets').checked) ui('antiblaze').disabled = true;
    ui('backend').querySelector('[value=cpu]').disabled = !planar;
    if (!planar && ui('backend').value === 'cpu') ui('backend').value = 'gpu';
    if (crystal()) {
        for (const option of ui('crystal').options) {
            const material = catalog.crystals[option.value];
            option.disabled = optic() === 'bent' && !material.compliance && material.nu == null;
        }
        try {
            const {d} = cut();
            ui('spacing').textContent = `d = ${d.toFixed(6)} Å · Bragg cutoff ${(catalog.ch/(2*d)).toFixed(1)} eV. ` +
                (laue() ? 'Grazing angle = 90° − θ − α.' : 'Grazing angle = θ + α.') +
                ' α is the signed asymmetry.';
        } catch (error) { ui('spacing').textContent = error.message; }
    }
    const transmitting = ml && ui('beam').value === 'transmitted';
    const stackInfo = {
        etched:'Bilayers on a flat substrate',
        coated:'Identical bilayers follow the substrate relief',
        checkerboard:'Equal thicknesses · Offset by one layer'
    };
    const truncation = +ui('blazeBasis').value;
    const basisMenu = ui(optic() === 'blazed' ? 'blazeBasis' : 'binaryBasis');
    const basis = basisMenu.value;
    basisMenu.title = !ml && ['predict', 'fixed', ''].includes(basis) ? 'Reduced Fourier Basis' : '';
    const method = rcwa ? 'RCWA · Horizontal slices' : basis === 'predict' ?
        (ml ? 'Bethe predictor · ±7…±15' : 'RFB · Bethe predictor') : '';
    ui('profile').textContent = optic() === 'blazed' ?
        'Triangular grooves · ' + (method ||
            (truncation ? `${2*truncation+1} Fourier orders` : 'RFB 8+4+4')) :
        number('aspect') === 1 ?
        'Full land · Only order 0 propagates.' :
        (ml ? stackInfo[preset] : 'Rectangular grooves') + ' · ' +
        (method || (basis === 'adaptive' ? 'Adaptive basis' :
            ml ? '15 Fourier orders' : 'RFB 8+4+4'));
    if (ml && ui('base').value.trim().toLowerCase() === 'auto')
        ui('profile').textContent += transmitting ? ' · Base 0 nm' : ' · Semi-infinite base';
    if (!rcwa && optic() === 'blazed' && Math.max(number('blaze'),number('antiblaze')) > 6)
        ui('profile').textContent += ' · Check steep facets against RCWA.';
    ui('convention').textContent = crystal() && (grid || ui('axis').value === 'angle') ?
        'Δθ is measured from the Bragg angle at each energy.' :
        crystal() && ui('axis').value === 'energyOffset' ? 'ΔE is relative to the reference photon energy at fixed incidence.' :
        crystal() && fixedAngle(ui('axis').value) ? 'Use auto to center the Bragg condition on the scan midpoint.' : grating() ?
        `In-plane ${transmitting ? 'transmission' : 'reflection'} · Negative orders decrease the tangential wave number.` :
        zone() ? 'At normal incidence s is along a zone and p is across it.' :
        plate() ? 'Thickness is measured normal to the plate. Normal incidence is 90°.' :
        'Grazing angles are measured from the surface.';
    if (grid && !planar) ui('convention').textContent += ' Magenta marks failed cells.';
    ui('layerHeader').hidden = crystal();
    show(ui('zoneLayer'), zone());
    show(ui('substrateLayer'), !crystal() && (!zone() || ui('membrane').checked));
    document.querySelectorAll('.stack-only').forEach(el => show(el, stack));
    show(ui('roughLabel'), stack && planar);
    show(ui('topLayer'), multi);
    show(ui('bottomLayer'), stack);
    show(ui('pairLabel'), multi);
    show(ui('rmsLabel'), optic() === 'coated');
    const bottom = ui('bottomWidth');
    if (ml && preset === 'checkerboard') {
        if (!bottom.readOnly) bottom.dataset.manual = bottom.value;
        bottom.readOnly = true;
        bottom.value = ui('topWidth').value;
    } else if (bottom.readOnly) {
        bottom.readOnly = false;
        bottom.value = bottom.dataset.manual;
    }
    ui('topTitle').textContent = 'Top layer';
    ui('bottomTitle').textContent = bottom.readOnly ? 'Bottom layer · matches top thickness' :
        multi ? 'Bottom layer' : 'Coating';
    ui('zoneTitle').textContent = 'Zone material';
    ui('substrateTitle').textContent = zone() ? 'Support' : 'Substrate';
    for (const select of ui('layers').querySelectorAll('select'))
        select.title = select.selectedOptions[0].text;
    ui('roughTitle').textContent = multi ? 'Interface RMS (nm)' : 'Surface RMS (nm)';
    diagram();
}

const crystalAxes = {
    angle: ['Bragg angle offset', 'µrad', -80, 120, 9000],
    energy: ['Photon energy', 'eV', 8998, 9002, 'auto'],
    energyOffset: ['Bragg energy offset', 'eV', -2, 2, 9000],
    grazing: ['Grazing angle', '°', 12.68, 12.70, 9000],
    wavelength: ['Wavelength', 'nm', .13773, .13779, 'auto']
};

function angleLabels() {
    const axis = ui('axis').value;
    const active = activeAngle();
    ui('angleUnitLabel').hidden = !active;
    if (active) ui('angleUnit').value = active.key;
    const unit = scanUnits.start?.label ?? (crystal() ? crystalAxes[axis][1] : axis === 'radius' ? 'r/R' : 'eV');
    ui('from').textContent = `Start (${unit})`;
    ui('to').textContent = `Stop (${unit})`;
    ui('fixedTitle').textContent = fixedAngle(axis) ? `Grazing angle (${grazing.label})` : 'Photon energy (eV)';
    ui('aminTitle').textContent = `Min (${scanUnits.amin.label})`;
    ui('amaxTitle').textContent = `Max (${scanUnits.amax.label})`;
    for (const [id,angle] of Object.entries(scanUnits)) {
        if (angle === grazing) ui(id).max = grazing.display(90);
        if (id === 'amin' || id === 'amax') {
            ui(id).min = crystal() ? -angle.input(1e6) : 0;
            if (crystal()) ui(id).max = angle.input(1e6);
        }
    }
}

function changeAngleUnit() {
    const active = activeAngle();
    const entries = Object.keys(scanUnits).filter(id => scanUnits[id] === active)
        .map(id => [id,scanValue(id)]);
    active.key = ui('angleUnit').value;
    for (const [id,value] of entries) setScanValue(id,value);
    angleLabels();
    if (result) {
        ui('subtitle').textContent = describe(config);
        if (result.y) map.unitsChanged();
        else plot(result,config,true);
    }
    field.unitsChanged();
}

function swapAxis() {
    const axis = ui('axis').value;
    const angle = axis === 'angle';
    const x = scanAngle(axis,crystal()), y = scanAngle('map',crystal());
    scanUnits = {start:x, stop:x, fixed:fixedAngle(axis) ? grazing : null, amin:y, amax:y};
    ui('fixed').type = crystal() && fixedAngle(axis) ? 'text' : 'number';
    for (const id of ['start', 'stop','fixed']) {
        const offset = crystal() && id !== 'fixed' && (angle || axis === 'energyOffset');
        if (offset) ui(id).removeAttribute('min');
        else ui(id).min = 0;
        if (axis === 'radius' && id !== 'fixed') ui(id).max = 1;
        else ui(id).removeAttribute('max');
    }
    const defaults = crystal() ? crystalAxes[axis].slice(2) :
        plate() ? (angle ? [85,90,12000] : [8000,20000,90]) :
        zone() ? (angle ? [85,90,1000] : axis === 'radius' ? [0,1,1000] : [300,2000,90]) :
        optic() === 'blazed' ? (angle ? [.5, 4, 1000] : [500, 1200, 3]) :
        grating() ? (angle ? [0.5, 6, 1000] : [300, 2000, 3]) :
        angle ? [0.05, 3, 8050] : [200, 2000, 4.5];
    ['start','stop','fixed'].forEach((id,i) => setScanValue(id,defaults[i]));
}

const families = new Map();
const structures = new Map();
let previousFamily = 'planar';
function changeFamily() {
    const keys = ['axis','start','stop','fixed','points','emin','emax','amin','amax',
                  'columns','rows','substrate','substrateDensity','backend'];
    families.set(previousFamily, keys.map(scanValue));
    if (['planar','plate'].includes(previousFamily))
        structures.set(previousFamily,[form.elements.optic.value,ui('roughness').value,ui('substrateRms').value]);
    previousFamily = ui('family').value;
    if (planarFamily()) {
        const [structure,roughness,rms] = structures.get(previousFamily) ?? ['mirror',0,0];
        form.elements.optic.value = structure;
        ui('roughness').value = roughness;
        ui('substrateRms').value = rms;
    }
    const saved = families.get(previousFamily);
    const axis = ui('axis').value;
    const axes = crystal() ? Object.entries(crystalAxes).map(([id, [name]]) => new Option(name, id)) :
        [new Option('Grazing angle','angle'), new Option('Photon energy','energy')];
    if (zone()) axes.push(new Option('Normalized radius','radius'));
    ui('axis').replaceChildren(...axes);
    ui('axis').value = saved?.[0] ?? (zone() || plate() ? 'energy' : axes.some(o => o.value === axis) ? axis : 'angle');
    swapAxis();
    const grid = crystal() ? [8000, 15000, -120, 160, 384, 256] :
        plate() ? [8000,20000,85,90,640,384] :
        zone() ? [300,2000,85,90,96,64] :
        optic() === 'blazed' ? [500, 1200, .5, 4, 96, 64] :
        grating() ? [500, 2000, .5, 6, 96, 64] : [4000, 15000, .05, 4, 640, 384];
    ['emin','emax','amin','amax','columns','rows'].forEach((id, i) => setScanValue(id,grid[i]));
    ui('points').value = crystal() ? 901 : grating() || zone() ? 301 : 2001;
    ui('substrate').value = ['blazed','laminar'].includes(optic()) ? 'Au' : 'Si';
    ui('substrate').onchange();
    if (saved) keys.forEach((id, i) => setScanValue(id,saved[i]));
    if (crystal()) checkBraggRange();
}

function checkBraggRange() {
    let d;
    try { d = cut().d; } catch { return; } // parameters() reports invalid indices.
    const cutoff = catalog.ch/(2*d);
    const min = Math.ceil(cutoff/.95/100)*100;
    const axis = ui('axis').value;
    if (!fixedAngle(axis) && number('fixed') <= cutoff) ui('fixed').value = min;
    if (axis === 'energy' && number('start') <= cutoff) {
        ui('start').value = min-2;
        ui('stop').value = min+2;
    }
    if (axis === 'grazing') {
        const theta = Math.asin(cutoff/number('fixed'))*180/Math.PI + number('asymmetry');
        const center = laue() ? 90-theta : theta;
        setScanValue('start',+(center-.01).toFixed(7));
        setScanValue('stop',+(center+.01).toFixed(7));
    }
    if (number('emin') <= cutoff) ui('emin').value = min;
    if (number('emax') <= number('emin')) ui('emax').value = min + 5000;
}

function radius(id) {
    const value = ui(id).value.trim();
    if (/^[+-]?(inf(inity)?|∞)$/i.test(value)) return null;
    const r = Number(value);
    if (!Number.isFinite(r) || !r) throw new Error('Enter nonzero bending radii in metres or inf.');
    return r;
}

function grazingAngle(cfg) {
    const value = ui('fixed').value.trim();
    if (value.toLowerCase() !== 'auto') {
        const angle = Number(scanValue('fixed'));
        if (!(angle > 0 && angle <= 90)) throw new Error(`Use auto or a grazing angle in (0, ${grazing.input(90)}${grazing.suffix}].`);
        return angle;
    }
    const energy = cfg.axis === 'energy' ? (cfg.start+cfg.stop)/2 :
        catalog.ch*(1/cfg.start+1/cfg.stop)/20;
    const theta = Math.asin(catalog.ch/(2*cut().d*energy))*180/Math.PI + number('asymmetry');
    if (!Number.isFinite(theta)) throw new Error('Scan center below the Bragg cutoff for this reflection.');
    return laue() ? 90-theta : theta;
}

function parameters() {
    const cfg = {optic: optic(), backend: ui('backend').value, table: ui('table').value};
    if (mapping()) Object.assign(cfg, {
        axis: 'map', start: number('emin'), stop: number('emax'), points: number('columns'),
        angleStart: +scanValue('amin'), angleStop: +scanValue('amax'), rows: number('rows')
    });
    else Object.assign(cfg, {
        axis: ui('axis').value, start: +scanValue('start'), stop: +scanValue('stop'),
        fixed: +scanValue('fixed'), points: number('points')});
    if (crystal() && fixedAngle(cfg.axis)) {
        cfg.autoAngle = ui('fixed').value.trim().toLowerCase()==='auto';
        cfg.fixed = grazingAngle(cfg);
    }
    const offset = crystal() && ['angle','energyOffset'].includes(cfg.axis);
    if (!((cfg.start > 0 || offset || (radial() && cfg.start === 0)) && cfg.stop > cfg.start && (mapping()
        ? (crystal() || cfg.angleStart > 0) && cfg.angleStop > cfg.angleStart : cfg.fixed > 0)))
        throw new Error('Use positive energies and angles, with stop greater than start.');
    const narrow = (a,b,n) => (b-a)/(n-1) <= Number.EPSILON*Math.max(Math.abs(a), Math.abs(b));
    if (narrow(cfg.start, cfg.stop, cfg.points) ||
        (mapping() && narrow(cfg.angleStart, cfg.angleStop, cfg.rows)))
        throw new Error('The scan range is too narrow for this many points.');
    for (const key of Object.keys(colors)) {
        if (ui(key).disabled) continue;
        const layer = {name: ui(key).value, density: number(key + 'Density')};
        if (key === 'top' || key === 'bottom') layer.width = number(key + 'Width');
        if (layer.density <= 0 || layer.width <= 0) throw new Error('Density and layer thickness must be positive.');
        cfg[key] = layer;
    }
    if (crystal()) {
        cut();
        Object.assign(cfg, {crystal:ui('crystal').value, hkl:ui('hkl').value.trim(),
            geometry:ui('geometry').value, thickness:number('thickness'), asymmetry:number('asymmetry')});
        if (cfg.thickness <= 0) throw new Error('Thickness must be positive.');
        if (optic() === 'bent') {
            if (!cell().compliance && cell().nu == null)
                throw new Error('No elastic data for this material. Choose another crystal or switch to Flat crystal.');
            cfg.rm = radius('rm');
            cfg.rs = radius('rs');
            if (cell().compliance) cfg.rotation = number('rotation');
            if (!cfg.rm && !cfg.rs) throw new Error('Set a bending radius or choose Flat crystal.');
        }
    }
    if (grating()) Object.assign(cfg, gratingProfile());
    if (zone()) Object.assign(cfg, zoneProfile());
    if (plate()) {
        cfg.geometry = 'transmitted';
        cfg.thickness = number('plateThickness');
        if (cfg.thickness <= 0) throw new Error('Plate thickness must be positive.');
        if (cfg.bottom) cfg.rear = ui('rear').checked;
    }
    if (cfg.bottom && !grating()) cfg.roughness = number('roughness');
    if (cfg.top) cfg.pairs = number('pairs');
    if (cfg.optic === 'coated') cfg.substrateRms = number('substrateRms');
    return cfg;
}

function describe(cfg) {
    const symbol = layer => catalog.materials[layer.name].symbol;
    let name = cfg.crystal ? `${cfg.crystal} (${cfg.hkl}) · ${cfg.geometry}` :
        cfg.substrate && symbol(cfg.substrate);
    if (cfg.zone) name = `${symbol(cfg.zone)}${name ? ' on '+name : ''} · ${cfg.geometry}`;
    if (cfg.crystal) name += ` · α = ${cfg.asymmetry}°`;
    if (cfg.top) name = `(${symbol(cfg.top)} / ${symbol(cfg.bottom)}) × ${cfg.pairs} on ${name}`;
    else if (cfg.bottom) name = `${symbol(cfg.bottom)} on ${name}`;
    if (cfg.preset) name += ` · ${cfg.preset}`;
    if (cfg.geometry === 'transmitted' && cfg.thickness) name += ` · ${cfg.thickness} mm`;
    if (cfg.order != null) name += ` · order ${cfg.order}`;
    const fixed = cfg.axis === 'map' ? (cfg.crystal ? 'Energy × Δθ' : 'Energy × angle') :
        fixedAngle(cfg.axis) ? +grazing.display(cfg.fixed).toPrecision(8) + grazing.suffix + ' grazing' : cfg.fixed + ' eV';
    return `${name}  ·  ${fixed}  ·  ${cfg.table}`;
}

function exportCsv({x, y, fields, efficiency, backend}, config) {
    const unit = scanAngle(config.axis,config.crystal);
    const metadata = {...config};
    let header = {radius:'radius_over_R', energyOffset:'bragg_offset_eV',
        wavelength:'wavelength_nm', energy:'energy_eV'}[config.axis];
    if (unit) {
        const offset = config.crystal && config.axis !== 'grazing';
        header = (y ? 'energy_eV,' : '') + (offset ? 'bragg_offset_' : 'angle_') + unit.key;
        metadata.angleUnit = unit.key;
        if (y) {
            y = unit.values(y);
            metadata.angleStart = y[0];
            metadata.angleStop = y.at(-1);
        } else {
            x = unit.values(x);
            metadata.start = x[0];
            metadata.stop = x.at(-1);
        }
    } else if (fixedAngle(config.axis)) {
        metadata.angleUnit = grazing.key;
        metadata.fixed = grazing.display(config.fixed);
    }
    const fieldsHeader = config.whole ? 'efficiency' : config.geometry?.endsWith('transmitted') ?
        'Ts,Tp,T_unpolarized,ts_real,ts_imag,tp_real,tp_imag' : 'Rs,Rp,R_unpolarized,rs_real,rs_imag,rp_real,rp_imag';
    const parts = ['# xrtReflectivity ' + backend, '# ' + JSON.stringify(metadata),
        header + ',' + fieldsHeader].map(line => line + '\n');
    if (efficiency) parts.push(Array.from(x,(v,i) => `${v},${efficiency[i]}\n`).join(''));
    for (let row = 0; fields && row < (y?.length ?? 1); row++) {
        const values = fields.subarray(4 * row * x.length, 4 * (row + 1) * x.length);
        const {s, p, mean} = channels(values, false);
        const lines = [];
        x.forEach((value, i) => lines.push([y ? value + ',' + y[row] : value,
            s[i], p[i], mean[i], ...values.subarray(4*i, 4*i+4)].join(',')));
        parts.push(new Blob([lines.join('\n') + '\n']));
    }
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob(parts, {type:'text/csv'}));
    link.download = `xrt-${config.optic}-${config.axis}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function startRuntime(started) {
    const start = started - performance.timeOrigin;
    percent = 0;
    function tick() {
        const seconds = (performance.now() - start) / 1000;
        ui('elapsed').textContent = `${percent ? percent + '% ·' : 'Running'} ${seconds.toFixed(1)} s`;
    }
    tick();
    ui('runtime').hidden = false;
    runtimeTimer = setInterval(tick, 100);
}

function stopRuntime(elapsed) {
    clearInterval(runtimeTimer);
    ui('runtime').hidden = elapsed == null;
    if (elapsed != null) ui('elapsed').textContent = `Ready in ${(elapsed / 1000).toFixed(3)} s`;
}

function fail(message) {
    field.failed();
    stopRuntime();
    ui('status').textContent = 'Scan unavailable';
    ui('light').className = 'light error';
    ui('error').hidden = false;
    ui('error').textContent = message;
    ui('share').disabled = ui('download').disabled = true;
}

// Geometry sliders and expanded edits share the same probe and zoom.
// A new probe alone can use the already computed array.
function applyVolume(values, selection) {
    for (const [key,value] of Object.entries(values)) setScanValue(key,value ?? 'inf');
    if (Object.keys(values).length) {
        if (selection.inline) diagram();
        else layout();
        // Rebuild both the reset map and its refinement after crystal edits.
        if (result?.detail) selection.range = mapLimits(result);
        else if (volumeSelection?.range) selection.range = volumeSelection.range;
        run(false,selection);
    } else if (result?.y) {
        map.select(selection);
    } else if (result) {
        ui('probe').value = selection.index;
        ui('probe').dispatchEvent(new Event('input'));
        if (!ui('fieldLive').checked) ui('probe').dispatchEvent(new Event('change'));
    }
}

function run(fromSlider=false,selection=null,link=null) {
    volumeSelection = selection;
    sliding = fromSlider===true;
    if (!sliding && !selection?.inline) field.clear();
    clearTimeout(timer);
    stopRuntime();
    ui('gpuDetails').hidden = true;
    revision++;
    map.clear();
    originalMap = result = null;
    ui('share').disabled = ui('download').disabled = true;
    if (!form.checkValidity()) {
        const invalid = form.querySelector(':invalid');
        fail(invalid.validationMessage);
        return;
    }
    try {
        config = parameters();
        if (link) {
            volumeSelection = link.selection(config);
            if (mapping()) map.simulation(link);
            field.simulation(link);
        }
        ui('error').hidden = true;
        ui('error').textContent = '';
        ui('status').textContent = 'Calculating…';
        ui('light').className = 'light';
        worker.postMessage({id: revision, config, view: mapping() ? map.options() : null});
    } catch (error) {
        fail(error.message);
    }
}

// Keep the form limits as the reset range. CSV metadata and readback
// follow the completed grid, including after a change of projection.
function refineMap(range,restore) {
    stopRuntime();
    config = {...config,...range};
    ui('share').disabled = ui('download').disabled = true;
    ui('error').hidden = true;
    ui('error').textContent = '';
    ui('status').textContent = restore ? 'Restoring map…' : 'Refining map…';
    ui('light').className = 'light';
    worker.postMessage({id:++revision,config,view:map.options(),detail:!restore,restore});
}

worker.onerror = event => fail(event.message);
worker.onmessage = ({data}) => {
    if (data.id !== revision) return;
    if (data.started != null) return startRuntime(data.started);
    if (data.type === 'pick') return map.picked(data);
    if (data.error) return fail(data.error);
    if (data.type === 'export') {
        exportCsv({...result, fields:data.fields}, config);
        ui('download').disabled = false;
        return;
    }
    if (data.progress) {
        percent = Math.floor(100 * data.progress);
        ui('status').textContent = `Calculating ${percent}%`;
        return;
    }
    stopRuntime(data.elapsed);
    if (data.restore) data = {...originalMap,...data};
    result = data;
    data.offset = Boolean(config.crystal);
    if (config.crystal && !data.y) data.axisLabel = crystalAxes[config.axis].slice(0, 2);
    if (config.axis === 'radius') data.axisLabel = ['Normalized radius','r/R'];
    data.transmit = config.geometry?.endsWith('transmitted');
    if (data.y) {
        if (!data.detail) originalMap = data;
        if (volumeSelection?.range && !data.detail) return refineMap(volumeSelection.range,false);
        map.set(data,originalMap,volumeSelection);
    }
    else plot(data, config, sliding || Boolean(volumeSelection && !volumeSelection.zoom),
        volumeSelection?.index, volumeSelection?.zoom);
    volumeSelection = null;
    ui('light').className = 'light ok';
    ui('subtitle').textContent = describe(config);
    const points = data.y ? `${data.x.length} × ${data.y.length}` : data.x.length.toLocaleString();
    const used = config.optic === 'bent' ? ' · SGE' :
        config.rcwa ? ` · RCWA ±${config.rcwa.orders} · ${config.rcwa.slices} slices` :
        config.optic === 'zonePlate' ? (config.full ? ' · Fourier slab' : ' · RFB (auto)') :
        data.widths ? ' · '+data.widths.join(', ') : '';
    ui('status').textContent = `${data.backend}${used} · ${points} points · ${Math.round(data.elapsed)} ms`;
    if (data.fields || data.efficiency) {
        const failed = (data.fields ?? data.efficiency).reduce((n,v) => n + Number(Number.isNaN(v)), 0) /
            (data.fields ? 4 : 1);
        if (failed) ui('status').textContent += ` · ${failed} unconverged`;
    }
    ui('status').title = data.reason;
    if ((grating() || zone()) && data.reason) {
        ui('gpuDetails').querySelector('span').textContent = data.reason;
        ui('gpuDetails').hidden = false;
    }
    ui('download').disabled = false;
    ui('share').disabled = field.restoring;
    ui('download').onclick = () => {
        if (data.fields || data.efficiency) return exportCsv(data, config);
        ui('download').disabled = true;
        worker.postMessage({type:'export', id:data.id});
    };
    if (!data.y) field.set(config,{x:data.x,sliding});
};

// Apply the same defaults as an interactive family/axis change first.
// A partial URL can then override any subset, including material densities.
function prepareSimulation(link) {
    const p = link.params;
    const [family,structure] = link.system;
    ui('family').value = family;
    if (family !== 'planar') changeFamily();
    if (structure) form.elements.optic.value = structure;
    const mode = link.value('mode','curve',['curve','map','surface']);
    form.elements.mode.value = mode === 'curve' ? 'curve' : 'map';
    form.elements.projection.value = mode === 'surface' ? 'surface' : 'flat';
    if (!mapping() && p.has('axis')) {
        link.control(ui('axis'));
        swapAxis();
    }
    if (crystal()) {
        const geometry = p.get('geometry');
        if (geometry && /^(bragg|laue)$/i.test(geometry))
            p.set('geometry',(/laue/i.test(geometry) ? 'Laue' : 'Bragg') + ' reflected');
        for (const key of ['rm','rs']) if (p.has(key)) p.set('R'+key[1],p.get(key));
    }
    if (p.has('thickness') && (crystal() || plate()) && !p.has('thicknessMm'))
        p.set('thicknessMm',link.number('thickness')/1000);
    if (p.has('material')) p.set(crystal() ? 'crystal' : zone() ? 'zone' : 'substrate',p.get('material'));
    if (p.get('blazeBasis') === 'fixed') p.set('blazeBasis','');
    // These selectors govern which other controls participate in the run.
    if (crystal()) link.control(ui('crystal'));
    if (zone()) link.controls(ui,['zoneMode','membrane']);
    if (optic() === 'mlGrating') link.control(ui('preset'));
    if (optic() === 'blazed') link.controls(ui,['blazeBasis','linkFacets']);
    layout();
}

function simulationForm(link) {
    const {params:p,reading} = link;
    if (reading) prepareSimulation(link);
    else {
        const surface = form.elements.projection.value === 'surface';
        p.set('mode',mapping() ? (surface ? 'surface' : 'map') : 'curve');
        if (!mapping()) link.control(ui('axis'));
    }
    const names = {thickness:'thicknessMm',plateThickness:'thicknessMm',rm:'Rm',rs:'Rs'};
    if (!reading) names.crystal = names.zone = 'material';
    for (const el of form.querySelectorAll('.sample input[id]:enabled, .sample select[id]:enabled')) {
        if (el.id === 'family') continue;
        link.control(el,names[el.id] ?? el.id);
        if (reading && Object.hasOwn(colors,el.id)) el.onchange();
    }
    if (!reading && p.get('blazeBasis') === '') p.set('blazeBasis','fixed');
    if (reading) {
        ui('aspect').oninput();
        ui('blaze').oninput();
        if (optic() === 'bent' && ui('geometry').value === 'Bragg transmitted')
            throw Error('Bragg transmission is unavailable for bent crystals.');
    }
    link.control(ui('backend'));
    simulationScan(link);
    simulationView(link);
}

function simulationScan(link) {
    const {params:p,reading} = link;
    const angle = activeAngle();
    if (angle) {
        if (!reading) p.set('displayUnit',angle.key);
        else if (p.has('displayUnit')) {
            link.control(ui('angleUnit'),'displayUnit');
            changeAngleUnit();
        }
    }
    function scan(id, key=id) {
        if (!reading) p.set(key,scanValue(id));
        else if (p.has(key)) {
            const auto = id === 'fixed' && crystal() && fixedAngle(ui('axis').value) && p.get(key) === 'auto';
            setScanValue(id,auto ? 'auto' : link.number(key));
        }
    }
    const fixedKey = p.has('fixed') ? 'fixed' : fixedAngle(ui('axis').value) ? 'angle' : 'energy';
    if (reading && crystal()) {
        // A grazing-angle scan needs the chosen energy to center its defaults.
        if (!mapping() && ui('axis').value === 'grazing') scan('fixed',fixedKey);
        checkBraggRange();
    }
    if (mapping()) {
        for (const id of ['emin','emax','amin','amax']) scan(id);
        link.controls(ui,['columns','rows','decades']);
    } else {
        scan('fixed',fixedKey);
        scan('start');
        scan('stop');
        link.control(ui('points'));
    }
}

function simulationView(link) {
    const {reading} = link;
    link.control(form.elements.quantity,'quantity');
    link.control(ui('log'));
    const channels = ['s','p','mean'];
    const pol = link.value('polarization',mapping() ? channels[+ui('polarization').value] :
        channels.filter(k => ui(k).checked).join(','));
    if (reading) {
        const selected = pol.split(',');
        if (selected.some(k => !channels.includes(k)) || mapping() && selected.length !== 1)
            throw Error('Choose s, p or mean for polarization.');
        if (mapping()) ui('polarization').value = channels.indexOf(pol);
        else for (const k of channels) ui(k).checked = selected.includes(k);
        if (pol === 'p') ui('fieldPol').value = 'p';
    }
    const view = link.value('view',!ui('showField').checked ? 'none' :
        crystal() && form.elements.crystalMode.value === 'volume' ? 'volume' : 'field',
        crystal() ? ['none','field','volume'] : ['none','field']);
    if (reading) {
        ui('showField').checked = view !== 'none';
        if (crystal()) form.elements.crystalMode.value = view === 'field' ? 'wave' : 'volume';
    }
}

function simulationUrl() {
    const link = new Simulation();
    simulationForm(link);
    if (mapping()) map.simulation(link);
    else {
        const probe = ui('probe');
        const axis = config.axis === 'angle' && crystal() ? 'rocking' : config.axis;
        link.params.set(axis,result.x[probe.valueAsNumber]);
        if (!ui('reset').hidden) link.params.set('zoom',[probe.min,probe.max]);
    }
    field.simulation(link);
    return link.url(location,ui('family').value,form.elements.optic.value,buildId);
}

async function init() {
    catalog = await (await readAsset('data/catalog.json')).json();
    addLayer('top', 'C', 3);
    addLayer('bottom', 'W', 2);
    addLayer('zone', 'Au');
    addLayer('substrate', 'Si');
    ui('topWidth').oninput = () => {
        if (ui('bottomWidth').readOnly) ui('bottomWidth').value = ui('topWidth').value;
    };
    for (const key of Object.keys(catalog.crystals)) ui('crystal').add(new Option(key, key));
    for (const hkl of ['111','220','311','400','331','422','333','511','440','531','620','444','711','800'])
        ui('reflections').append(new Option(hkl, hkl));
    ui('aspect').oninput = () => {
        const a = number('aspect');
        ui('aspect').setCustomValidity(a > 0 && a <= 1 ? '' :
            'Land / period must be greater than 0 and at most 1.');
    };
    const back = ui('antiblaze'), facets = ui('linkFacets');
    let manualBack = back.value;
    function updateFacets() {
        if (facets.checked) {
            const angle = number('blaze');
            back.value = angle > 0 && angle < 90 ? +(90-angle).toPrecision(14) : '';
        }
        for (const field of [ui('blaze'), back]) {
            const angle = field.valueAsNumber;
            field.setCustomValidity(angle > 0 && angle < 90 ? '' :
                'Blaze and antiblaze must each be greater than 0° and less than 90°.');
        }
    }
    ui('blaze').oninput = back.oninput = updateFacets;
    facets.onchange = () => {
        if (facets.checked) manualBack = back.value;
        else back.value = manualBack;
        updateFacets();
    };
    const mode = location.hash.split('-')[0];
    if (['#map', '#surface'].includes(mode)) form.elements.mode.value = 'map';
    if (['#field','#map-field','#surface-field'].includes(location.hash)) ui('showField').checked = true;
    if (['#volume','#map-volume','#surface-volume'].includes(location.hash)) {
        ui('family').value = 'bent';
        ui('crystal').value = 'Si';
        ui('geometry').value = 'Laue reflected';
        ui('showField').checked = true;
        form.elements.crystalMode.value = 'volume';
        changeFamily();
    }
    if (mode === '#surface') form.elements.projection.value = 'surface';
    let link, linkError;
    const notice = ui('shareNotice');
    const isSimulation = () => location.hash && !/^#(?:(?:map|surface)(?:-(?:field|volume))?|field|volume)$/.test(location.hash);
    if (isSimulation()) {
        try {
            link = new Simulation(location.hash);
            simulationForm(link);
            const revision = link.params.get('rev');
            if (revision && buildId && revision !== buildId) {
                notice.textContent = 'Shared from build ' + revision + '. Recalculating with build ' + buildId + '.';
                notice.hidden = false;
            }
        } catch (error) { linkError = error; }
    }
    layout();
    shareButton(ui,simulationUrl);
    // Opening a different fragment in this tab must also start with fresh
    // defaults, without inheriting the last simulation's controls or zoom.
    window.addEventListener('hashchange',() => { if (isSimulation()) location.reload(); });
    ui('backend').onchange = run;
    form.onsubmit = event => { event.preventDefault(); run(); };
    form.addEventListener('change', event => {
        if (event.target.id === 'angleUnit') return changeAngleUnit();
        if (['mode', 'projection', 'crystalMode'].includes(event.target.name) ||
                ['showField','family'].includes(event.target.id)) {
            let fragment = mapping() ? (form.elements.projection.value === 'surface' ? '#surface' : '#map') : '';
            if (ui('showField').checked) {
                const volume = crystal() && form.elements.crystalMode.value === 'volume';
                fragment += (mapping() ? '-' : '#') + (volume ? 'volume' : 'field');
            }
            history.replaceState(null, '', location.pathname + location.search + fragment);
        }
        if (event.target.closest('.chart')) return;
        map.clear();
        field.clear();
        if (event.target.id === 'family') changeFamily();
        if (event.target.id === 'axis') swapAxis();
        if (['crystal','hkl','geometry','axis','asymmetry'].includes(event.target.id) && crystal()) checkBraggRange();
        layout();
        revision++;
        ui('share').disabled = ui('download').disabled = true;
        clearTimeout(timer);
        timer = setTimeout(run, 120);
    });
    form.querySelector('button[type=submit]').disabled = false;
    if (linkError) fail(linkError.message);
    else run(false,null,link);
}
init().catch(error => fail(error.message));
