// Stage keys, symbols and factors follow raycing._sets_units. Positions
// stay in the exported motor unit, including the zero offset and limits.
const degree=Math.PI/180;
const length={angstroem:1e-7,nm:1e-6,um:.001,mm:1,m:1000,km:1e6};
const angle={rad:1,mrad:.001,urad:1e-6,nrad:1e-9,deg:degree,mdeg:.001*degree,arcsec:degree/3600};
const energy={eV:1,keV:1000};
const symbols={angstroem:'Å',um:'µm',urad:'µrad',deg:'°',mdeg:'m°'};
const symbol=key=>symbols[key]??key;
const groups=[length,angle,energy];
const keys=new Map(groups.flatMap(group=>Object.keys(group).flatMap(k=>[[k,k],[symbol(k),k]])));

export function convertUnit(value,from,to) {
    if(from===to) return value;
    const a=keys.get(from.replaceAll('μ','µ')),b=keys.get(to.replaceAll('μ','µ'));
    const group=groups.find(g=>Object.hasOwn(g,a) && Object.hasOwn(g,b));
    if(!group) throw Error('Expected '+to+', got '+from);
    return value*(group[a]/group[b]);
}

export function stageDisplay(stage) {
    const {unit:native,min,max}=stage;
    const options=stage.crystal?{...energy,...angle}:stage.pivot?angle:length;
    const pitch=e=>stage.direction*stage.travel(e);
    let unit,angular,scale,limits;
    function toDisplay(v) {
        return (angular?pitch(v):v)*scale;
    }
    // Match the inspector's precision for both the editor and the HTML
    // bounds. A displayed endpoint must map back to the exact motor stop.
    const value=v=>+toDisplay(v).toPrecision(10);
    function toMotor(v) {
        if(!Number.isFinite(v)) return NaN;
        if(v===limits[0]) return angular?max:min;
        if(v===limits[1]) return angular?min:max;
        if(!angular) return v/scale;
        if(v<limits[0] || v>limits[1]) return NaN;
        // Invert the same refraction-corrected Bragg angle used to move
        // the stage. Its energy decreases as the requested pitch grows.
        let lo=min,hi=max;
        for(let i=0;i<52;i++) {
            const mid=(lo+hi)/2;
            if(toDisplay(mid)>v) lo=mid;
            else hi=mid;
        }
        return (lo+hi)/2;
    }
    function select(key) {
        unit=key;
        angular=!!stage.crystal && Object.hasOwn(angle,key);
        scale=angular?1/angle[key]:options[native]/options[key];
        limits=(angular?[max,min]:[min,max]).map(value);
    }
    select(native);
    return {choices:Object.keys(options).map(k=>[k,symbol(k)]),select,toDisplay,toMotor,value,
        get limits(){return limits;},get unit(){return symbol(unit);},
        label(v){return (+toDisplay(v).toPrecision(7))+' '+symbol(unit);}};
}
