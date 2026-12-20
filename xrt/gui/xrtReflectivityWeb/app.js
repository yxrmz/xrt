import {readAsset} from './materials.js';
import {chart, channels} from './plot.js';
import {heatmap} from './map.js';

const ui = id => document.getElementById(id);
const form = ui('setup');
const plot = chart(ui);
const worker = new Worker(new URL('worker.js', import.meta.url), {type: 'module'});
const map = heatmap(ui, worker);
const mapping = () => form.elements.mode.value === 'map';
const optic = () => form.elements.optic.value;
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
    const multi = optic() === 'multilayer', stack = optic() !== 'mirror';
    document.querySelectorAll('.stack-only').forEach(el => show(el, stack));
    show(ui('topLayer'), multi);
    show(ui('bottomLayer'), stack);
    show(ui('pairLabel'), multi);
    show(ui('rmsLabel'), optic() === 'coated');
    ui('topTitle').textContent = 'Top layer';
    ui('bottomTitle').textContent = multi ? 'Bottom layer' : 'Coating';
    ui('substrateTitle').textContent = 'Substrate';
    ui('roughTitle').textContent = multi ? 'Interface RMS (nm)' : 'Surface RMS (nm)';
    diagram();
}

function swapAxis() {
    const angle = ui('axis').value === 'angle';
    const unit = angle ? '°' : 'eV';
    ui('from').textContent = `Start (${unit})`;
    ui('to').textContent = `Stop (${unit})`;
    ui('fixedTitle').textContent = angle ? 'Energy (eV)' : 'Grazing angle (°)';
    for (const id of ['start', 'stop', 'fixed']) {
        const isAngle = (id === 'fixed') !== angle;
        if (isAngle) ui(id).max = 90;
        else ui(id).removeAttribute('max');
    }
    [ui('start').value, ui('stop').value, ui('fixed').value] =
        angle ? [0.05, 3, 8050] : [200, 2000, 4.5];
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
    if (!(cfg.start > 0 && cfg.stop > cfg.start && (mapping()
        ? cfg.angleStart > 0 && cfg.angleStop > cfg.angleStart : cfg.fixed > 0)))
        throw new Error('Use positive energies and angles, with stop greater than start.');
    if ((cfg.stop - cfg.start) / (cfg.points - 1) <= Number.EPSILON * cfg.stop ||
        (mapping() && (cfg.angleStop - cfg.angleStart) / (cfg.rows - 1) <= Number.EPSILON * cfg.angleStop))
        throw new Error('The scan range is too narrow for this many points.');
    for (const key of Object.keys(colors)) {
        if (ui(key).disabled) continue;
        const layer = {name: ui(key).value, density: number(key + 'Density')};
        if (key !== 'substrate') layer.width = number(key + 'Width');
        if (layer.density <= 0 || layer.width <= 0) throw new Error('Density and layer thickness must be positive.');
        cfg[key] = layer;
    }
    if (cfg.bottom) cfg.roughness = number('roughness');
    if (cfg.top) cfg.pairs = number('pairs');
    if (cfg.optic === 'coated') cfg.substrateRms = number('substrateRms');
    return cfg;
}

function describe(cfg) {
    let name = cfg.substrate.name;
    if (cfg.top) name = `(${cfg.top.name} / ${cfg.bottom.name}) × ${cfg.pairs} on ${name}`;
    else if (cfg.bottom) name = `${cfg.bottom.name} on ${name}`;
    const fixed = cfg.axis === 'map' ? 'Energy × angle' :
        cfg.axis === 'angle' ? cfg.fixed + ' eV' : cfg.fixed + '° grazing';
    return `${name}  ·  ${fixed}  ·  ${cfg.table}`;
}

function exportCsv({x, y, fields, backend}, config) {
    const header = y ? 'energy_eV,angle_deg' : config.axis === 'angle' ? 'angle_deg' : 'energy_eV';
    const parts = ['# xrtReflectivity ' + backend, '# ' + JSON.stringify(config),
        header + ',Rs,Rp,R_unpolarized,rs_real,rs_imag,rp_real,rp_imag'].map(line => line + '\n');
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
    if (data.y) map.set(data);
    else plot(data, config);
    ui('light').className = 'light ok';
    ui('subtitle').textContent = describe(config);
    const points = data.y ? `${data.x.length} × ${data.y.length}` : data.x.length.toLocaleString();
    ui('status').textContent = `${data.backend} · ${points} points · ${Math.round(data.elapsed)} ms`;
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
        if (event.target.id === 'axis') swapAxis();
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
