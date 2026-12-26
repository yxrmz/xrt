import {defaultMap, names} from './palette.js';
import {fieldPlot} from './fieldPlot.js';
import {fieldPosition} from './plot.js';
import {grazing} from './angleUnits.js';

function limits(input) {
    if (input.trim().toLowerCase()==='auto') return null;
    const bounds = input.split(',').map(v => v.trim() ? Number(v) : NaN);
    if (bounds.length!==2 || !bounds.every(Number.isFinite) || bounds[0]>=bounds[1])
        throw new Error('Enter two increasing limits separated by a comma, or auto.');
    return bounds;
}

export function fieldPanel(ui,run,volumeOptions) {
    const panel = ui('fieldPanel'), fixed = ui('fixedSlider'), probe = ui('probe');
    const plot = fieldPlot(ui,request);
    let cfg, axis, point, grid, worker, active, pending, range, rangeKey, coordinates;
    let angular, manualRange;
    let scanning = false, nextFixed;
    const counts = {};
    let periodKind;
    for (const name of names) ui('fieldColors').add(new Option(name,name));
    ui('fieldColors').value = defaultMap(false);

    const volumeMode = () => !ui('crystalModes').hidden &&
        ui('crystalModes').querySelector(':checked').value==='volume';
    let volume, loading, generation=0, volumeLink;
    function modes() {
        const crystal = ['crystal','bent'].includes(ui('family').value);
        ui('crystalModes').hidden = !crystal;
        const viewing = volumeMode();
        ui('standingPanel').hidden = viewing;
        ui('volumePanel').hidden = !viewing;
        for (const id of ['fieldKind','fieldReset','fieldSettings']) ui(id).hidden = viewing;
        ui('fieldLive').parentElement.hidden = !viewing && ui('plot').hidden;
        if (!viewing || panel.hidden) {
            generation++;
            volume?.pause();
        }
    }
    async function showVolume(x) {
        const ticket = ++generation;
        const message = ui('volumeMessage');
        if (!volume) message.textContent = 'Preparing diffraction volume…';
        try {
            loading ??= import('./volumePanel.js').then(m => m.mountVolume(ui,volumeOptions));
            volume = await loading;
            if (ticket!==generation) return;
            message.textContent = '';
            const link = volumeLink;
            volumeLink = null;
            await volume.set(cfg,x,point?.angle,range,grid,link);
        } catch (e) {
            if (ticket===generation) message.textContent = e.message;
        } finally {
            if (ticket===generation && !ui('download').disabled) ui('share').disabled = false;
        }
    }
    function cancel() {
        worker?.terminate();
        worker = active = pending = null;
    }
    function visibility() {
        const opened = ui('showField').checked, map = ui('plot').hidden;
        panel.hidden = !opened;
        ui('probeBar').hidden = !opened || map;
        modes();
        ui('mapProbeHint').hidden = !map;
        fixed.hidden = !opened || map || !cfg || (cfg.whole && cfg.axis==='energy');
        ui('sliderLabel').hidden = fixed.hidden;
        ui('fixedValue').hidden = fixed.hidden;
        if (!opened) cancel();
    }
    function fail(message) {
        coordinates = null;
        generation++;
        volume?.pause();
        ui('volumeMessage').textContent = message;
        ui('fieldError').textContent = message;
        ui('fieldError').hidden = false;
        ui('fieldTime').textContent = ui('fieldPosition').textContent = '';
        ui('fieldNote').textContent = ui('fieldValue').textContent = '';
    }
    // Only one job is in flight. Coalesce intermediate positions while the
    // worker is busy, showing completed frames during sustained dragging.
    function send(job) {
        if (active) { pending = job; return; }
        if (!worker) {
            worker = new Worker(new URL('fieldWorker.js',import.meta.url),{type:'module'});
            worker.onmessage = ({data}) => {
                if (!active.cancelled) {
                    if (data.error) fail(data.error);
                    else {
                        plot.paint(data,!pending);
                        ui('fieldError').hidden = true;
                        coordinates = data.coordinates;
                        ui('fieldPosition').textContent = coordinates ? fieldPosition(coordinates) : data.position;
                        ui('fieldNote').textContent = data.note;
                        const ms = Math.round(performance.now()-active.start);
                        ui('fieldTime').textContent = `${data.backend ?? 'CPU FP64'} · ${ms} ms${pending ? ' · updating' : ''}`;
                    }
                }
                active = null;
                if (pending) {
                    const next = pending;
                    pending = null;
                    send(next);
                }
            };
            worker.onerror = event => {
                cancel();
                fail(event.message || 'Could not start field worker.');
            };
        }
        active = job;
        worker.postMessage(job);
    }
    function request() {
        if (panel.hidden || !cfg) return;
        const x = point ? point.energy : axis[probe.valueAsNumber];
        if (volumeMode()) return showVolume(x);
        const mean = cfg.crystal && ['Absorption','Normal flux'].includes(ui('fieldKind').value);
        ui('periodsLabel').hidden = !periodKind || Boolean(mean);
        if (!active) ui('fieldTime').textContent = 'Computing…';
        const options = {tm:ui('fieldPol').value==='p',kind:ui('fieldKind').value,
            backend:ui('fieldBackend').value,
            samples:+ui('fieldSamples').value,orders:+ui('fieldOrders').value,
            periods:+ui('fieldPeriods').value,radius:+ui('fieldRadius').value};
        try {
            if (plot.view) Object.assign(options,plot.view);
            else options.limits = limits(ui('fieldDepth').value);
            if (point) options.mapAngle = point.angle;
            send({cfg,x,options,start:performance.now()});
        } catch (error) {
            if (active) active.cancelled = true;
            pending = null;
            fail(error.message);
        }
    }
    function showFixed(value) {
        const text = angular ? +grazing.display(value).toPrecision(9) + grazing.suffix :
            +value.toPrecision(9) + ' eV';
        fixed.setAttribute('aria-valuetext',text);
        ui('fixedValue').textContent = text;
    }
    function showRange() {
        const unit = angular ? grazing.label : 'eV';
        fixed.title = angular ? `Grazing angle (${unit})` : 'Photon energy (eV)';
        fixed.setAttribute('aria-label',fixed.title);
        ui('rangeTitle').textContent = `Slider range (${unit})`;
        const input = ui('sliderRange');
        if (angular && manualRange) input.value = manualRange.map(v => grazing.input(v)).join(', ');
        input.placeholder = range.map(v => +(angular ? grazing.display(v) : v).toPrecision(7)).join(', ');
        input.title = input.placeholder;
        showFixed(cfg.fixed);
    }
    function configureRange() {
        angular = ['energy','wavelength'].includes(cfg.axis);
        const key = [cfg.optic,cfg.geometry,cfg.axis,cfg.crystal,cfg.hkl].join();
        if (rangeKey!==key) {
            if (rangeKey!=null) ui('sliderRange').value = 'auto';
            manualRange = null;
            rangeKey = key;
        }
        const span = cfg.crystal ? (angular ? .01 : cfg.axis==='grazing' ? 5 : .1*cfg.fixed) :
            angular ? (cfg.fixed>80 ? 5 : 2) : .5*cfg.fixed;
        try {
            if (!manualRange) {
                const entered = limits(ui('sliderRange').value);
                manualRange = angular && entered ? entered.map(v => grazing.read(v)) : entered;
            }
            range = manualRange ??
                [Math.max(cfg.fixed-span,cfg.fixed*.1),Math.min(cfg.fixed+span,angular ? 90 : Infinity)];
            if (range[0]<=0 || (angular && range[1]>90) || cfg.fixed<range[0] || cfg.fixed>range[1])
                throw new Error(`Use positive limits containing the fixed value. Angles cannot exceed ${grazing.input(90)}${grazing.suffix}.`);
            fixed.disabled = false;
            fixed.value = 10000*(cfg.fixed-range[0])/(range[1]-range[0]);
            ui('sliderRange').setCustomValidity('');
        } catch (error) {
            range = [cfg.fixed,cfg.fixed];
            fixed.disabled = true;
            ui('sliderRange').setCustomValidity(error.message);
            ui('sliderRange').reportValidity();
            ui('sliderRange').setCustomValidity('');
        }
        showRange();
    }
    function moveFixed() {
        const value = range[0]+fixed.valueAsNumber*(range[1]-range[0])/10000;
        showFixed(value);
        return +value.toPrecision(14);
    }
    function submitFixed(value) {
        if (scanning) { nextFixed = value; return; }
        if (cfg.fixed===value) return;
        volumeOptions.setFixed(value);
        scanning = true;
        run(true);
    }
    fixed.oninput = () => {
        const value = moveFixed();
        if (ui('fieldLive').checked) submitFixed(value);
    };
    fixed.onchange = () => submitFixed(moveFixed());
    ui('showField').onchange = () => {
        visibility();
        if (cfg && !panel.hidden) {
            if (!point) configureRange();
            request();
        }
    };
    ui('fieldSettings').onclick = () => {
        const options = ui('fieldOptions');
        options.hidden = !options.hidden;
        ui('fieldSettings').setAttribute('aria-expanded',String(!options.hidden));
    };
    ui('sliderRange').onchange = () => {
        manualRange = null;
        if (cfg) configureRange();
    };
    panel.onchange = event => {
        if (event.target.name==='crystalMode') modes();
        if (event.target===ui('volumeHost')) return;
        if (['fieldColors','fieldEdges','sliderRange','fieldLive'].includes(event.target.id)) return;
        if (['fieldDepth','fieldPeriods'].includes(event.target.id))
            plot.clear(event.target.id==='fieldDepth');
        if (active) cancel();
        if (event.target.id==='fieldKind') ui('fieldColors').value =
            ui('fieldKind').value==='Phase' ? 'twilight' : defaultMap(false);
        request();
    };
    panel.onkeydown = event => {
        if (event.key==='Enter' && event.target.type==='text') {
            event.preventDefault();
            event.target.blur();
        }
    };
    return {
        request, visibility,
        get restoring() { return Boolean(volumeLink); },
        simulation(link) {
            if (panel.hidden) return;
            link.controls(ui,['fieldPol','fieldLive']);
            if (!ui('plot').hidden) link.control(ui('sliderRange'));
            if (volumeMode()) {
                if (link.reading) volumeLink = link;
                else volume?.simulation(link);
                return;
            }
            link.controls(ui,['fieldKind','fieldSamples','fieldEdges']);
            if (link.reading && ui('fieldKind').value === 'Phase') ui('fieldColors').value = 'twilight';
            link.control(ui('fieldColors'),ui('plot').hidden ? 'fieldColors' : 'colormap');
            const family = ui('family').value;
            if (!['planar','plate'].includes(family)) link.control(ui('fieldPeriods'));
            if (['zonePlate','laminar','blazed','mlGrating'].includes(family))
                link.controls(ui,['fieldBackend','fieldOrders']);
            if (family === 'zonePlate') link.control(ui('fieldRadius'));
            plot.simulation(link);
        },
        unitsChanged() {
            if (!cfg || panel.hidden) return;
            if (!point && range) showRange();
            if (coordinates) ui('fieldPosition').textContent = fieldPosition(coordinates);
            volume?.unitsChanged();
        },
        clear() {
            plot.clear();
            volumeLink = null;
            scanning = false;
            nextFixed = cfg = axis = point = grid = pending = null;
            if (active) cancel();
            visibility();
            if (!panel.hidden) fail('Waiting for spectrum…');
        },
        failed() {
            scanning = false;
            nextFixed = pending = null;
            if (active) active.cancelled = true;
            if (!panel.hidden) fail('Check the scan parameters.');
        },
        set(config,{x,selection,sliding,grid:mapGrid}) {
            cfg = config;
            axis = x;
            grid = mapGrid ?? {x};
            point = selection;
            // Discard the previous map probe, but keep showing intermediate
            // frames when navigating the field at the same probe.
            if (point && active) active.cancelled = true;
            scanning = false;
            visibility();
            if (!point && !sliding && !panel.hidden) configureRange();
            // Remember the local zone plate, grating and crystal views separately.
            const periods = ui('fieldPeriods');
            if (periodKind) counts[periodKind] = periods.value;
            const initial = periodKind === undefined;
            periodKind = cfg.crystal ? 'crystal' : cfg.zone ? 'zone' : cfg.order!=null ? 'grating' : null;
            if (!initial) periods.value = counts[periodKind] ?? periods.defaultValue;
            ui('periodsTitle').textContent = cfg.crystal ? 'Lattice spacings' : 'Periods';
            ui('ordersLabel').hidden = cfg.order==null;
            ui('fieldBackendLabel').hidden = cfg.order==null;
            ui('radiusLabel').hidden = !cfg.whole || cfg.axis==='radius';
            ui('fieldEdges').parentElement.hidden = Boolean(cfg.crystal);
            request();
            if (nextFixed!=null) {
                const next = nextFixed;
                nextFixed = null;
                submitFixed(next);
            }
        }
    };
}
