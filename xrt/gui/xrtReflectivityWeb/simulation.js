// Public fragment format. Keep the optic independent of the two selectors
// used for the planar families. All scan coordinates use solver units.
const systems = new Map([
    ['mirror', ['planar','mirror']], ['coated-mirror', ['planar','coated']],
    ['multilayer', ['planar','multilayer']], ['plate', ['plate','mirror']],
    ['coated-plate', ['plate','coated']], ['multilayer-plate', ['plate','multilayer']],
    ['flat-crystal', ['crystal']], ['bent-crystal', ['bent']],
    ['laminar-grating', ['laminar']], ['blazed-grating', ['blazed']],
    ['multilayer-grating', ['mlGrating']], ['zone-plate', ['zonePlate']]
]);

function invalid(key) {
    throw Error('Invalid simulation parameter “' + key + '”.');
}

function numeric(key, text) {
    if (!text.trim() || !Number.isFinite(+text)) invalid(key);
    return +text;
}

// Only controls explicitly chosen by the calculator can be addressed.
// Reading and writing use the same keys, including zero and false values.
export class Simulation {
    constructor(fragment) {
        this.reading = fragment != null;
        const [name, query] = (fragment ?? '').slice(1).split('?',2);
        this.params = new URLSearchParams(query);
        if (!this.reading) return;
        const aliases = new Map([['bent','bent-crystal'],['crystal','flat-crystal'],
            ['blazed','blazed-grating'],['laminar','laminar-grating'],
            ['mlGrating','multilayer-grating'],['zonePlate','zone-plate']]);
        this.system = systems.get(aliases.get(name) ?? name);
        if (!this.system) throw Error('Unknown optical system in the simulation link.');
        if (this.params.has('v') && this.params.get('v') !== '1')
            throw Error('This calculator cannot read that simulation link version.');
    }

    value(key, current, choices) {
        if (!this.reading) {
            if (current != null) this.params.set(key,current);
            return current;
        }
        const value = this.params.get(key);
        if (value == null) return current;
        if (choices && !choices.includes(value)) invalid(key);
        return value;
    }

    number(key, current) {
        const value = this.value(key,current);
        return value == null ? undefined : numeric(key,String(value));
    }

    list(key, count, current) {
        const text = this.value(key,current?.join(','));
        if (text == null) return;
        const values = text.split(',').map(v => numeric(key,v));
        if (values.length !== count) invalid(key);
        return values;
    }

    control(el, key=el.id) {
        if (el.type === 'checkbox') {
            const v = this.value(key,Number(el.checked));
            if (this.reading) {
                if (!['0','1','true','false'].includes(String(v))) invalid(key);
                el.checked = v === 'true' || +v === 1;
            }
            return;
        }
        const value = this.value(key,el.value);
        if (!this.reading || !this.params.has(key)) return;
        if (el.options && !Array.from(el.options).some(o => o.value === value)) invalid(key);
        if (el.type === 'number' || el.type === 'range') {
            const n = numeric(key,value);
            if ((el.min && n < +el.min) || (el.max && n > +el.max)) invalid(key);
            el.value = n;
            if (el.valueAsNumber !== n) invalid(key);
        } else {
            el.value = value;
            if (el.value !== value) invalid(key);
        }
    }

    controls(ui, keys) {
        for (const key of keys) this.control(ui(key));
    }

    url(location, family, optic, revision) {
        const system = [...systems].find(([, [f,o]]) => f === family && (!o || o === optic))[0];
        const url = new URL(location.pathname,location.origin);
        if (new URLSearchParams(location.search).get('beam') === '3d') url.search = 'beam=3d';
        this.params.set('v','1');
        if (revision) this.params.set('rev',revision);
        url.hash = system + '?' + this.params;
        return url.href;
    }

    // A saved zoom uses sample indices on a curve, physical bounds on a
    // refined map. Reject unsafe ranges before submitting a second grid.
    selection(cfg) {
        const {axis, start, stop, points} = cfg;
        const p = this.params;
        const key = cfg.crystal && (axis === 'angle' || axis === 'map') ? 'rocking' :
            axis === 'map' ? 'angle' : axis;
        const probe = this.number(p.has('probe') ? 'probe' : key);
        if (axis !== 'map') {
            const zoom = this.list('zoom',2) ?? [0,points-1];
            const [lo,hi] = zoom;
            if (!zoom.every(Number.isInteger) || lo < 0 || hi >= points || lo >= hi) invalid('zoom');
            if (probe == null) return {zoom};
            if (probe < start || probe > stop) invalid(key);
            const index = Math.round((probe-start)/(stop-start)*(points-1));
            if (index < lo || index > hi) invalid('probe');
            return {zoom,index};
        }
        const bounds = this.list('zoom',4);
        let range;
        if (bounds) {
            const [a,b,c,d] = bounds;
            const valid = (x,y,n) => (y-x)/(n-1) > Number.EPSILON*Math.max(1,Math.abs(x),Math.abs(y));
            if (a < start || b > stop || c < cfg.angleStart || d > cfg.angleStop ||
                !valid(a,b,points) || !valid(c,d,cfg.rows)) invalid('zoom');
            range = {start:a,stop:b,angleStart:c,angleStop:d};
        }
        const grid = range ?? cfg;
        const energy = this.number('energy');
        if (energy < grid.start || energy > grid.stop) invalid('energy');
        if (probe < grid.angleStart || probe > grid.angleStop) invalid(key);
        return {range,energy,angle:probe};
    }
}

export function shareButton(ui, getUrl) {
    const button = ui('share'), text = button.querySelector('span');
    const dialog = ui('shareDialog'), input = ui('shareUrl');
    let timer;
    ui('closeShare').onclick = () => dialog.close();
    input.onclick = () => input.select();
    button.onclick = async () => {
        const url = getUrl();
        try {
            await navigator.clipboard.writeText(url);
            text.textContent = 'Copied';
            clearTimeout(timer);
            timer = setTimeout(() => { text.textContent = 'Share'; },2000);
        } catch {
            // HTTP previews and browsers that disallow clipboard access.
            input.value = url;
            dialog.showModal();
            input.select();
        }
    };
}
