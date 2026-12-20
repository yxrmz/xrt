import {readAsset} from './materials.js';
import {chart, channels} from './plot.js';
import {heatmap} from './map.js';

const ui = id => document.getElementById(id);
const form = ui('setup');
const plot = chart(ui);
const worker = new Worker(new URL('worker.js', import.meta.url), {type: 'module'});
const map = heatmap(ui, worker);
const mapping = () => form.elements.mode.value === 'map';
const optic = () => ui('family').value === 'planar' ? form.elements.optic.value : ui('family').value;
const crystal = () => ['crystal', 'bent'].includes(optic());
const grating = () => ['laminar', 'blazed', 'etched'].includes(optic());
const number = id => ui(id).valueAsNumber;
const colors = {top: '#219a93', bottom: '#365c82', substrate: '#9dabb9'};
let catalog, revision = 0, config, timer, result;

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
    for (const preset of Object.keys(catalog.materials).sort((a, b) => a.localeCompare(b))) {
        select.add(new Option(preset, preset));
    }
    select.value = name;
    select.onchange = () => { ui(key + 'Density').value = catalog.materials[select.value].density; };
    select.onchange();
}

function show(el, enabled) {
    el.hidden = !enabled;
    for (const field of el.querySelectorAll('input,select')) field.disabled = !enabled;
}

function diagram() {
    const multi = optic() === 'multilayer', coated = optic() === 'coated';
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
        const text = ui(key).value;
        svg += `<rect x="236" y="${height - 8}" width="8" height="8" rx="1" fill="${colors[key]}"/>
            <text x="250" y="${height}" font-size="12" fill="#234559">${text.length > 10 ? text.slice(0, 9) + '…' : text}</text>`;
    }
    ui('slab').innerHTML = svg;
}

function layout() {
    const grid = mapping();
    show(ui('curveSettings'), !grid);
    show(ui('mapSettings'), grid);
    ui('curveTools').hidden = ui('plot').hidden = grid;
    ui('mapTools').hidden = ui('map').hidden = !grid;
    const surface = grid && form.elements.projection.value === 'surface';
    ui('map').classList.toggle('surface', surface);
    ui('cameraTools').hidden = !surface;
    ui('readout').hidden = surface;
    ui('runTitle').textContent = grid ? 'Run map' : 'Run scan';
    const planar = ui('family').value === 'planar';
    const multi = ['multilayer', 'etched'].includes(optic()), stack = multi || optic() === 'coated';
    show(document.querySelector('.optics'), planar);
    document.querySelector('figure').hidden = !planar;
    document.querySelector('.sample').classList.toggle('single', !stack);
    show(ui('crystalSettings'), crystal());
    show(ui('bending'), optic() === 'bent');
    show(ui('gratingSettings'), grating());
    show(ui('aspectLabel'), ['laminar', 'etched'].includes(optic()));
    show(ui('depthLabel'), optic() === 'laminar');
    show(ui('blazeLabel'), optic() === 'blazed');
    show(ui('backLabel'), optic() === 'blazed');
    ui('backend').querySelector('[value=cpu]').disabled = !planar;
    if (!planar && ui('backend').value === 'cpu') ui('backend').value = 'gpu';
    if (crystal()) {
        const cut = catalog.crystals[ui('crystal').value][ui('hkl').value];
        ui('spacing').textContent = `Symmetric cut · d = ${cut.d.toFixed(6)} Å. ` +
            `Bragg cutoff at ${(catalog.ch/(2*cut.d)).toFixed(1)} eV.`;
    }
    ui('profile').textContent = optic() === 'blazed' ?
        'Triangular grooves · Reduced basis 8+4+4' :
        optic() === 'etched' ? 'Multilayer ridges on a flat substrate · 15 Fourier orders' :
        'Rectangular grooves · Reduced basis 8+4+4';
    ui('convention').textContent = crystal() && (grid || ui('axis').value === 'angle') ?
        'Δθ is measured from the Bragg angle at each energy.' : grating() ?
        'In-plane reflection · Negative orders decrease the tangential wave number.' :
        'Grazing angles are measured from the surface.';
    if (grid && !planar) ui('convention').textContent += ' Magenta marks failed cells.';
    ui('layerHeader').hidden = crystal();
    show(ui('substrateLayer'), !crystal());
    document.querySelectorAll('.stack-only').forEach(el => show(el, stack));
    show(ui('roughLabel'), stack && planar);
    show(ui('topLayer'), multi);
    show(ui('bottomLayer'), stack);
    show(ui('pairLabel'), multi);
    show(ui('rmsLabel'), optic() === 'coated');
    ui('topTitle').textContent = 'Top layer';
    ui('bottomTitle').textContent = multi ? 'Bottom layer' : 'Coating';
    ui('substrateTitle').textContent = 'Substrate';
    ui('roughTitle').textContent = multi ? 'Interface RMS (nm)' : 'Surface RMS (nm)';
    if (planar) diagram();
}

function centerEnergyScan() {
    const cut = catalog.crystals[ui('crystal').value][ui('hkl').value];
    const center = Math.max(8050, Math.ceil(catalog.ch/(1.6*cut.d)/100)*100);
    const theta = Math.asin(catalog.ch/(2*cut.d*center))*180/Math.PI;
    ui('start').value = center-5;
    ui('stop').value = center+5;
    ui('fixed').value = (ui('geometry').value.startsWith('Laue') ? 90-theta : theta).toFixed(8);
}

function swapAxis() {
    const angle = ui('axis').value === 'angle';
    const unit = angle ? (crystal() ? 'µrad' : '°') : 'eV';
    ui('from').textContent = `Start (${unit})`;
    ui('to').textContent = `Stop (${unit})`;
    ui('fixedTitle').textContent = angle ? 'Energy (eV)' : 'Grazing angle (°)';
    for (const id of ['start', 'stop', 'fixed']) {
        const isAngle = (id === 'fixed') !== angle;
        const offset = angle && crystal() && isAngle;
        if (offset) ui(id).removeAttribute('min');
        else ui(id).min = 0;
        if (isAngle && !offset) ui(id).max = 90;
        else ui(id).removeAttribute('max');
    }
    if (crystal() && !angle) return centerEnergyScan();
    const defaults = crystal() ? [-120, 160, 8050] :
        optic() === 'blazed' ? (angle ? [.5, 4, 1000] : [500, 1200, 3]) :
        grating() ? (angle ? [0.5, 6, 1000] : [300, 2000, 3]) :
        angle ? [0.05, 3, 8050] : [200, 2000, 4.5];
    [ui('start').value, ui('stop').value, ui('fixed').value] = defaults;
}

const families = new Map();
let previousFamily = 'planar';
function changeFamily() {
    const keys = ['axis','start','stop','fixed','points','emin','emax','amin','amax',
                  'columns','rows','substrate','substrateDensity','backend'];
    families.set(previousFamily, keys.map(id => ui(id).value));
    previousFamily = ui('family').value;
    const saved = families.get(previousFamily);
    if (saved) ui('axis').value = saved[0];
    ui('axis').options[0].textContent = crystal() ? 'Bragg offset' : 'Grazing angle';
    ui('aminTitle').textContent = crystal() ? 'Min (µrad)' : 'Min (°)';
    ui('amaxTitle').textContent = crystal() ? 'Max (µrad)' : 'Max (°)';
    for (const id of ['amin','amax']) {
        ui(id).min = crystal() ? -1e6 : 0;
        ui(id).max = crystal() ? 1e6 : 90;
    }
    const grid = crystal() ? [8000, 15000, -120, 160, 384, 256] :
        optic() === 'blazed' ? [500, 1200, .5, 4, 96, 64] :
        grating() ? [500, 2000, .5, 6, 96, 64] : [4000, 15000, .05, 4, 640, 384];
    ['emin','emax','amin','amax','columns','rows'].forEach((id, i) => ui(id).value = grid[i]);
    ui('points').value = grating() ? 301 : 2001;
    ui('substrate').value = ['blazed','laminar'].includes(optic()) ? 'Au' : 'Si';
    ui('substrate').onchange();
    swapAxis();
    if (saved) keys.forEach((id, i) => ui(id).value = saved[i]);
    if (crystal()) checkBraggRange();
}

function checkBraggRange() {
    const cut = catalog.crystals[ui('crystal').value][ui('hkl').value];
    const cutoff = catalog.ch/(2*cut.d);
    const min = Math.ceil(cutoff/.95/100)*100;
    if (ui('axis').value === 'energy') centerEnergyScan();
    else if (number('fixed') <= cutoff) ui('fixed').value = min;
    if (number('emin') <= cutoff) ui('emin').value = min;
    if (number('emax') <= number('emin')) ui('emax').value = min + 5000;
}

function parameters() {
    const cfg = {optic: optic(), backend: ui('backend').value, table: ui('table').value};
    if (mapping()) Object.assign(cfg, {
        axis: 'map', start: number('emin'), stop: number('emax'), points: number('columns'),
        angleStart: number('amin'), angleStop: number('amax'), rows: number('rows')
    });
    else Object.assign(cfg, {
        axis: ui('axis').value, start: number('start'), stop: number('stop'),
        fixed: number('fixed'), points: number('points')});
    if (!((cfg.start > 0 || (crystal() && cfg.axis === 'angle')) && cfg.stop > cfg.start && (mapping()
        ? (crystal() || cfg.angleStart > 0) && cfg.angleStop > cfg.angleStart : cfg.fixed > 0)))
        throw new Error('Use positive energies and angles, with stop greater than start.');
    const narrow = (a,b,n) => (b-a)/(n-1) <= Number.EPSILON*Math.max(Math.abs(a), Math.abs(b));
    if (narrow(cfg.start, cfg.stop, cfg.points) ||
        (mapping() && narrow(cfg.angleStart, cfg.angleStop, cfg.rows)))
        throw new Error('The scan range is too narrow for this many points.');
    for (const key of Object.keys(colors)) {
        if (ui(key).disabled) continue;
        const layer = {name: ui(key).value, density: number(key + 'Density')};
        if (key !== 'substrate') layer.width = number(key + 'Width');
        if (layer.density <= 0 || layer.width <= 0) throw new Error('Density and layer thickness must be positive.');
        cfg[key] = layer;
    }
    if (crystal()) {
        Object.assign(cfg, {crystal:ui('crystal').value, hkl:ui('hkl').value,
            geometry:ui('geometry').value, thickness:number('thickness')});
        if (optic() === 'bent') {
            cfg.rm = number('rm');
            cfg.rs = number('rs');
            if (!cfg.rm && !cfg.rs) throw new Error('Set a bending radius or choose Flat crystal.');
            if ([cfg.rm, cfg.rs].some(r => r && Math.abs(r) < .01))
                throw new Error('Use bending radii of at least 0.01 m in magnitude.');
        }
    }
    if (grating()) {
        cfg.density = number('density');
        cfg.order = number('order');
        if (optic() === 'blazed') {
            cfg.blaze = Number(ui('blaze').value);
            cfg.antiblaze = Number(ui('antiblaze').value) || 90-cfg.blaze;
        } else cfg.aspect = Number(ui('aspect').value);
        if (optic() === 'laminar') cfg.depth = number('depth');
    }
    if (cfg.bottom && !grating()) cfg.roughness = number('roughness');
    if (cfg.top) cfg.pairs = number('pairs');
    if (cfg.optic === 'coated') cfg.substrateRms = number('substrateRms');
    return cfg;
}

function describe(cfg) {
    let name = cfg.crystal ? `${cfg.crystal} (${cfg.hkl}) · ${cfg.geometry}` : cfg.substrate.name;
    if (cfg.top) name = `(${cfg.top.name} / ${cfg.bottom.name}) × ${cfg.pairs} on ${name}`;
    else if (cfg.bottom) name = `${cfg.bottom.name} on ${name}`;
    if (cfg.order != null) name += ` · order ${cfg.order}`;
    const fixed = cfg.axis === 'map' ? (cfg.crystal ? 'Energy × Δθ' : 'Energy × angle') :
        cfg.axis === 'angle' ? cfg.fixed + ' eV' : cfg.fixed + '° grazing';
    return `${name}  ·  ${fixed}  ·  ${cfg.table}`;
}

function exportCsv({x, y, fields, backend}, config) {
    const angle = config.crystal ? 'bragg_offset_urad' : 'angle_deg';
    const header = y ? 'energy_eV,' + angle : config.axis === 'angle' ? angle : 'energy_eV';
    const fieldsHeader = config.geometry?.endsWith('transmitted') ?
        'Ts,Tp,T_unpolarized,ts_real,ts_imag,tp_real,tp_imag' : 'Rs,Rp,R_unpolarized,rs_real,rs_imag,rp_real,rp_imag';
    const parts = ['# xrtReflectivity ' + backend, '# ' + JSON.stringify(config),
        header + ',' + fieldsHeader].map(line => line + '\n');
    for (let row = 0; row < (y?.length ?? 1); row++) {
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

function fail(message) {
    ui('status').textContent = 'Scan unavailable';
    ui('light').className = 'light error';
    ui('error').hidden = false;
    ui('error').textContent = message;
    ui('download').disabled = true;
}

function run() {
    clearTimeout(timer);
    revision++;
    map.clear();
    result = null;
    ui('download').disabled = true;
    if (!form.checkValidity()) {
        const invalid = form.querySelector(':invalid');
        fail(invalid.validationMessage);
        return;
    }
    try {
        config = parameters();
        ui('error').hidden = true;
        ui('error').textContent = '';
        ui('status').textContent = 'Calculating…';
        ui('light').className = 'light';
        worker.postMessage({id: revision, config, view: mapping() ? map.options() : null});
    } catch (error) {
        fail(error.message);
    }
}

worker.onerror = event => fail(event.message);
worker.onmessage = ({data}) => {
    if (data.id !== revision) return;
    if (data.type === 'pick') return map.picked(data);
    if (data.error) return fail(data.error);
    if (data.type === 'export') {
        exportCsv({...result, fields:data.fields}, config);
        ui('download').disabled = false;
        return;
    }
    if (data.progress) {
        ui('status').textContent = `Calculating ${Math.round(100 * data.progress)}%`;
        return;
    }
    result = data;
    data.offset = Boolean(config.crystal);
    data.transmit = config.geometry?.endsWith('transmitted');
    if (data.y) map.set(data);
    else plot(data, config);
    ui('light').className = 'light ok';
    ui('subtitle').textContent = describe(config);
    const points = data.y ? `${data.x.length} × ${data.y.length}` : data.x.length.toLocaleString();
    ui('status').textContent = `${data.backend} · ${points} points · ${Math.round(data.elapsed)} ms`;
    if (data.fields) {
        const failed = data.fields.reduce((n, v) => n + Number(Number.isNaN(v)), 0)/4;
        if (failed) ui('status').textContent += ` · ${failed} unconverged`;
    }
    ui('status').title = data.reason;
    ui('download').disabled = false;
    ui('download').onclick = () => {
        if (data.fields) return exportCsv(data, config);
        ui('download').disabled = true;
        worker.postMessage({type:'export', id:data.id});
    };
};

async function init() {
    catalog = await (await readAsset('data/catalog.json')).json();
    addLayer('top', 'C', 3);
    addLayer('bottom', 'W', 2);
    addLayer('substrate', 'Si');
    for (const key of Object.keys(catalog.crystals)) ui('crystal').add(new Option(key, key));
    for (const hkl of Object.keys(catalog.crystals.Si)) ui('hkl').add(new Option(hkl, hkl));
    for (const a of catalog.gratings.aspects) ui('aspect').add(new Option(a, a));
    for (const a of catalog.gratings.angles) ui('blaze').add(new Option(a, a));
    ui('aspect').value = '0.5';
    for (const a of catalog.gratings.backs) ui('antiblaze').add(new Option(a, a));
    ui('antiblaze').add(new Option('90° − blaze', '0'));
    ui('blaze').value = '1.5';
    ui('antiblaze').value = '6';
    if (['#map', '#surface'].includes(location.hash)) form.elements.mode.value = 'map';
    if (location.hash === '#surface') form.elements.projection.value = 'surface';
    layout();
    ui('backend').onchange = run;
    form.onsubmit = event => { event.preventDefault(); run(); };
    form.addEventListener('change', event => {
        if (['mode', 'projection'].includes(event.target.name)) {
            const fragment = form.elements.projection.value === 'surface' ? '#surface' : '#map';
            history.replaceState(null, '', location.pathname + location.search + (mapping() ? fragment : ''));
        }
        if (event.target.closest('.chart')) return;
        if (event.target.id === 'family') changeFamily();
        if (event.target.id === 'axis') swapAxis();
        if (['crystal', 'hkl','geometry','axis'].includes(event.target.id) && crystal()) checkBraggRange();
        layout();
        revision++;
        ui('download').disabled = true;
        clearTimeout(timer);
        timer = setTimeout(run, 120);
    });
    form.querySelector('button[type=submit]').disabled = false;
    run();
}
init().catch(error => fail(error.message));
