// Queue-compatible optical values are in xrt units, independent of the
// display units chosen by the inspector. Scene fields are display-only.
function native(field) {
    if(field.unit==='mrad') return ['rad',.001];
    if(field.unit==='m') return ['mm',1000];
    return [field.unit,1];
}

function optical(field,changes) {
    if(field.text) return {value:field.get(),unit:'',writable:true};
    const [unit,factor]=native(field);
    const property={value:field.get()*factor,unit,writable:!!field.set};
    if(field.set) [property.min,property.max]=field.limits(changes).map(v=>v*factor);
    return property;
}

export function editCommand(element,field,value) {
    return {command:'modify',object_type:element.stage?'stage':'oe',uuid:element.id,
        kwargs:{[field.path]:field.text?value:value*native(field)[1]}};
}

export function elementCommands(elements,edit,redraw) {
    function describe() {
        return elements.map(e=>({
            uuid:e.id,name:e.xml?.name||e.node.name,type:e.xml?.type||e.node.kind,
            ...(e.stage?{mounts:e.stage.mounts.slice(),axis:e.stage.axis??null}:{}),
            ...(e.mount?{mount:e.mount}:{}),
            properties:Object.fromEntries(e.fields.map(f=>[f.path,optical(f)])),
            scene:Object.fromEntries([...e.scene].map(([key,f])=>[key,f.value]))
        }));
    }
    function prepare({uuid,object_type,kwargs}) {
        const element=elements.find(e=>e.id===uuid);
        if(!element) throw Error('Unknown element '+uuid);
        if(object_type!=='scene' && object_type!==(element.stage?'stage':'oe'))
            throw Error('Expected object_type '+(element.stage?'stage':'oe')+' or scene');
        const scene=object_type==='scene',changes=Object.entries(kwargs);
        if(!changes.length) throw Error('Empty modification');
        // Validate the entire message before changing any live field.
        const setters=changes.map(([key,value])=>{
            if(scene) {
                const option=element.scene.get(key);
                if(!option || !option.accepts(value)) throw Error('Invalid scene property '+key);
                return ()=>option.set(value);
            }
            const field=element.fields.find(f=>f.path===key);
            if(!field?.set) throw Error('Unknown or read-only property '+key);
            if(field.text) {
                if(!field.accepts(value)) throw Error(field.hint);
                return ()=>field.set(value);
            }
            const {min,max,unit}=optical(field,kwargs);
            if(field.integer && !Number.isInteger(value)) throw Error(key+' must be an integer');
            if(!Number.isFinite(value) || value<min || value>max)
                throw Error(key+' must be between '+min+' and '+max+' '+unit);
            return ()=>field.set(value/native(field)[1]);
        });
        if(!scene) {
            for(const [lo,hi] of [['left','right'],['bottom','top']]) {
                if(kwargs['blades.'+hi]-kwargs['blades.'+lo]<.000001)
                    throw Error('Slit blades would cross');
            }
        }
        return {element,apply:()=>setters.forEach(set=>set())};
    }
    // Prepare every target before touching the model. A frame produces
    // one kinematic update and one propagation revision, even for a tripod.
    function frame(messages) {
        const jobs=messages.map(prepare);
        return scanning=>{
            jobs.forEach(job=>job.apply());
            edit(scanning,jobs.map(job=>job.element));
        };
    }
    function modify(message,scanning=false) {
        if(message.object_type!=='scene') return frame([message])(scanning);
        const {element,apply}=prepare(message);
        apply();
        const keys=Object.keys(message.kwargs);
        redraw(keys.some(key=>element.scene.get(key).mesh)?'mesh':
            keys.includes('surface')?'surface':'display');
    }
    return {describe,modify,frame};
}

export function summary(result,line,revision) {
    const maps=line.nodes.flatMap(({name,kind},k)=>{
        if(kind==='skip') return [];
        const m=result.quality[k],rays=result.launches[k];
        return [{index:k,name,rays,hits:result.accepted[k],frozen:!!m.stop,
            flux:m.visiblePower/rays,sigma:result.sigmas[k],effective:m.visibleEffective,
            center:m.center,rms:m.rms}];
    });
    return {revision,rays:result.rays,screen:maps.find(m=>m.index===line.screen),maps};
}

// Serialize scripted callers even when a page submits several commands at
// once. Pointer and slider edits remain responsive and can supersede a run.
export function commandInterface(beamline,results,execute) {
    let queue=Promise.resolve();
    function command(message) {
        const copy=structuredClone(message);
        const next=queue.then(()=>execute(copy));
        queue=next.catch(()=>{});
        return next;
    }
    return Object.freeze({command,beamline,results:()=>structuredClone(results())});
}

export function validate(message) {
    if(!message || typeof message.command!=='string') throw Error('Expected a command');
    const {command,object_type='beamline',kwargs={}}=message;
    if(!kwargs || typeof kwargs!=='object' || Array.isArray(kwargs))
        throw Error('Expected a kwargs object');
    if(command==='modify') return;
    if(object_type!=='beamline') throw Error('Expected object_type beamline');
    const fields=new Map([
        ['run_once',['rays','histogram']],['auto_update',['value','clear_beams']],
        ['pause',[]],['resume',[]],['reset',[]],['restart',[]]
    ]).get(command);
    if(!fields) throw Error('Unknown command '+command);
    for(const key of Object.keys(kwargs))
        if(!fields.includes(key)) throw Error('Unknown argument '+key);
}
