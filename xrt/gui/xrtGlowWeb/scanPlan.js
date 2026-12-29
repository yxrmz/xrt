import {editCommand} from './commands.js';

// Tracks use inspector units. Group simultaneous edits per object *before*
// validating: two moving blades can translate past the original opening.
function messages(tracks,values) {
    const grouped=new Map();
    tracks.forEach(({parameter:{element,field}},i)=>{
        const message=editCommand(element,field,values[i]);
        if(grouped.has(element)) Object.assign(grouped.get(element).kwargs,message.kwargs);
        else grouped.set(element,message);
    });
    return [...grouped.values()];
}

export function compileScan(tracks,count,prepare) {
    if(!Number.isInteger(count) || count<2 || count>501) throw Error('Choose 2–501 points.');
    if(!tracks.length || !tracks.some(t=>t.from!==t.to)) throw Error('Set two different endpoints.');
    if(new Set(tracks.map(t=>t.parameter)).size!==tracks.length) throw Error('Remove duplicate parameters.');
    const frames=Array.from({length:count},(_,i)=>{
        const values=tracks.map(({from,to})=>i===count-1?to:from+(to-from)*i/(count-1));
        const edits=messages(tracks,values);
        // Validate the entire trajectory before the first move. Check live
        // limits again on playback in case another setting has since changed.
        prepare(edits);
        return {values,apply:scanning=>prepare(edits)(scanning)};
    });
    const original=messages(tracks,tracks.map(t=>t.parameter.field.get()));
    return {frames,restore:()=>prepare(original)(false)};
}

export function quantities(node) {
    const axes=node.kind==='mirror'?['Y','X']:node.lens?['X','Y']:['X','Z'];
    const choices={flux:'Transmission (%)',hits:'Hits',effective:'Effective hits'};
    axes.forEach((axis,i)=>{
        choices['center'+i]=axis+' center (mm)';
        choices['rms'+i]=axis+' RMS (mm)';
    });
    if(node.kind==='screen') {
        choices.global0='Global X (mm)';
        choices.global2='Global Z (mm)';
    }
    return choices;
}

export function measurement(result,line,{index:k,key}) {
    const map=result.quality[k],rays=result.launches[k],node=line.nodes[k];
    let value=null;
    if(key==='flux') value=100*map.visiblePower/rays;
    else if(key==='hits') value=result.accepted[k];
    else if(key==='effective') value=map.visibleEffective;
    else if(map.center) {
        const i=Number(key.at(-1));
        if(key.startsWith('global')) {
            // Reconstruct the physical point even if the monitor follows
            // the beam during automatic alignment. Local screen axes are X,Z.
            value=line.source[i]+node.center[i]+node.axes[0][i]*map.center[0]+node.axes[2][i]*map.center[1];
        } else value=(key.startsWith('center')?map.center:map.rms)[i];
    }
    return {value,rays,effective:map.visibleEffective};
}

// Desktop v1 timeline subset: synchronous full-length tracks. Keep browser
// acquisition preferences separate from desktop beam-name scanTargets.
export function recipe(tracks,frames,webGlow) {
    const items=tracks.map(({parameter:{element,field},from,to})=>{
        const target=element.stage?'Stage: '+element.id:element.id;
        const property=field.path==='bragg.energy'?(element.node.autoPitch?'pitch':'bragg'):field.path;
        const format=v=>element.stage?v:String(v)+(field.unit?' '+field.unit:'');
        return {type:'track',id:target+'.'+property,target,property,start:0,duration:frames,
            values:{type:'linspace',start:format(from),stop:format(to),steps:frames}};
    });
    return {version:1,kind:'timeline_recipe',frames,items,webGlow};
}

const unitScale={mm:['length',1],m:['length',1000],um:['length',.001],'µm':['length',.001],
    rad:['angle',1],mrad:['angle',.001],urad:['angle',1e-6],'µrad':['angle',1e-6],deg:['angle',Math.PI/180],
    eV:['energy',1],keV:['energy',1000]};

function convert(raw,{element,field}) {
    const match=String(raw).trim().match(/^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*([a-zµ]*)$/i);
    if(!match || !Number.isFinite(+match[1])) throw Error('Invalid endpoint '+raw);
    const unit=field.unit;
    const source=match[2] || (!element.stage && unit==='mrad'?'rad':!element.stage && unit==='m'?'mm':unit);
    if(source===unit) return +match[1];
    const a=unitScale[source],b=unitScale[unit];
    if(!a || !b || a[0]!==b[0]) throw Error('Expected '+unit+' for '+field.path);
    return +match[1]*a[1]/b[1];
}

export function readRecipe(data,parameters) {
    const {version,kind,frames,items,webGlow}=data;
    if(version!==1 || kind!=='timeline_recipe' || !Array.isArray(items))
        throw Error('Expected a Glow v1 timeline recipe.');
    const tracks=items.filter(t=>t.enabled!==false).map(t=>{
        const v=t.values;
        if(t.type!=='track' || t.start!==0 || t.duration!==frames || (v?.steps??frames)!==frames ||
            !['linspace','constant'].includes(v?.type)) throw Error('Only synchronized, full-length tracks are supported.');
        const from=v.type==='constant'?v.value:v.start,to=v.type==='constant'?v.value:v.stop;
        const path=['pitch','bragg'].includes(t.property) && /eV$/i.test(String(from).trim())?'bragg.energy':t.property;
        const matches=parameters.filter(({element:e,field})=>field.path===path && (e.stage?
            t.target==='Stage: '+e.id:[e.id,e.xml?.name,e.node.name].includes(t.target)));
        if(!t.target || matches.length!==1) throw Error('Cannot resolve '+t.target+'.'+path);
        const [parameter]=matches;
        return {parameter,from:convert(from,parameter),to:convert(to,parameter)};
    });
    return {tracks,frames,webGlow};
}
