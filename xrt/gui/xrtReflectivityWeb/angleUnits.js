// Solver coordinates stay in degrees (grazing) and µrad (Bragg offset).
// The two angle conventions have independent display preferences.
const radians = {deg: Math.PI/180, mdeg: Math.PI/180000, mrad: 1e-3,
    urad: 1e-6, arcsec: Math.PI/648000};

class AngleUnit {
    constructor(native) {
        this.native = this.key = native;
    }
    get label() { return {deg:'°', urad:'µrad'}[this.key] ?? this.key; }
    get suffix() { return this.key === 'deg' ? '°' : ' ' + this.label; }
    get factor() { return radians[this.native] / radians[this.key]; }
    display(value) { return value * this.factor; }
    input(value) {
        const exact = this.display(value);
        const rounded = +exact.toPrecision(10);
        // Rounding π/2 in mrad can exceed the maximum allowed by the form.
        return this.native === 'deg' && rounded > this.display(90) ? exact : rounded;
    }
    read(value) {
        // Normal incidence must stay exactly 90° for the zone plate solver.
        const angle = value / this.factor;
        if (this.native === 'deg' && Math.abs(angle-90) <= 90*Number.EPSILON) return 90;
        return angle;
    }
    values(samples) {
        const factor = this.factor;
        return factor === 1 ? samples : samples.map(v => v * factor);
    }
}

export const grazing = new AngleUnit('deg');
export const rocking = new AngleUnit('urad');

export function scanAngle(axis, crystal) {
    if (axis === 'angle' || axis === 'map') return crystal ? rocking : grazing;
    if (axis === 'grazing') return grazing;
}
