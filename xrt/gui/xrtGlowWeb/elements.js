import {braggAngle} from './qook.js';
import {validSeed} from './figures.js';
import {compileLine,maxGridIndex} from './propagation.js';
import {scanPanel} from './scan.js';
import {editCommand,elementCommands} from './commands.js';
import {kinematics,angles} from './kinematics.js';

const $=id=>document.getElementById(id);
const fmt=v=>String(+v.toPrecision(10));
const xyz=['x','y','z'];
const blades=['left','right','bottom','top'];

// The inspector addresses xrt properties by their EPICS property_path. Keep
// positions in mm, and convert angles to mrad only at the UI boundary.
function properties(p,element,rows) {
    const {index:k,node,xml,stage,mount}=element,step=p.steps?.[k];
    const editable=!!step && !p.parts, simple=!p.steps && !p.layout;
    const fields=[];
    function add(path,label,unit,get,set,limits=()=>[-1e6,1e6],span,integer=false) {
        fields.push({path,label,unit,get,set,limits,span,integer});
    }
    const jj=p.jjIndex!=null && p.jjIndex===k;
    if(stage || mount && !jj) {
        if(stage?.axis) add('position','Position',stage.unit,()=>stage.position,
            v=>{stage.position=v;},()=>[stage.min,stage.max]);
        const target=()=>p.targets[node.name];
        xyz.forEach((axis,j)=>add('center.'+axis,'Center '+axis.toUpperCase(),'mm',()=>target().center[j]));
        if(stage || target().sequence) ['pitch','roll','yaw'].forEach((key,j)=>{
            add(key,key[0].toUpperCase()+key.slice(1),'mrad',()=>angles(target())[j]*1000);
        });
        return fields;
    }
    const origin=p.xml?.[0].center||p.steps?.[0].center||[0,0,0];
    xyz.forEach((axis,j)=>{
        let get=()=>element.live.center[j]+origin[j],set,limits;
        const auto=node.autoCenter?.[j] || xml?.autoCenter?.[j] || (j===2 && node.autoZ);
        if(editable && k && !auto) {
            get=()=>step.center[j];
            set=v=>{step.center[j]=v;};
            if(j===1) limits=()=>{
                const prev=step.inputs?.[0],parent=p.steps[prev];
                const before=parent?.exit || parent?.gap!==undefined?p.steps[prev-1]:parent;
                const next=p.steps.filter(n=>n.inputs?.includes(k+(node.bragg||node.lens?1:0)));
                const upstream=n=>n.lens?.zmax||0;
                const downstream=n=>n.lens?n.lens.length+(n.lens.double?n.lens.zmax:0):0;
                return [before?before.center[1]+downstream(before)+upstream(node)+.001:-1e6,
                    Math.min(1e6,...next.map(n=>n.center[1]-upstream(n)-downstream(step)-.001))];
            };
        } else if(simple && k && j===1) {
            if(node.kind==='screen') {
                get=()=>p.mirrorY+p.distance*1000;
                set=v=>{p.distance=(v-p.mirrorY)/1000;};
                limits=()=>[p.mirrorY+1,p.mirrorY+1e6];
            } else if(node.kind==='slit') {
                get=()=>p.slitY;
                set=v=>{p.slitY=v;};
                limits=()=>[1,p.mirrorY-1];
            } else if(node.kind==='mirror') {
                get=()=>p.mirrorY;
                set=v=>{p.distance+=(p.mirrorY-v)/1000;p.mirrorY=v;};
                limits=()=>[p.slitY+1,p.mirrorY+p.distance*1000-1];
            }
        }
        add('center.'+axis,'Center '+axis.toUpperCase()+(auto?' · auto':''),'mm',get,set,limits,j===1?100:.1);
    });
    if(node.kind==='source' && editable && node.magnet?.undulator) {
        const u=node.magnet.undulator;
        for(const key of ['yaw','pitch'])
            add(key,key==='yaw'?'Yaw':'Pitch','mrad',()=>1000*u[key],v=>{u[key]=v/1000;},
                ()=>[-Math.PI*499,Math.PI*499],.1);
    }
    if(node.grid && editable) {
        const grid=step.grid;
        for(const axis of ['x','z']) {
            const suffix=' '+axis.toUpperCase();
            const d='d'+axis,period='p'+axis,n='n'+axis;
            // A single modify command can change width and pitch together.
            add(d,(grid.stop?'Stop width':'Opening')+suffix,'mm',()=>grid[d],
                v=>{grid[d]=v;},changes=>[1e-6,changes?.[period]??grid[period]]);
            add(period,'Pitch'+suffix,'mm',()=>grid[period],
                v=>{grid[period]=v;},changes=>[changes?.[d]??grid[d],1e4]);
            add(n,'Cells per side'+suffix,'',()=>grid[n],
                v=>{grid[n]=v;},()=>[0,maxGridIndex],undefined,true);
        }
    }
    if(node.kind==='slit' && node.round && editable) {
        add('r','Radius','mm',()=>step.bounds[1],r=>{step.bounds=[-r,r,-r,r];},()=>[1e-6,1e4]);
    } else if(node.kind==='slit' && !node.thickness && !node.grid && (simple || editable || jj)) {
        const opening=()=>{
            if(step && !(jj && p.jj)) return step.bounds.slice();
            const [x,z]=(simple?p.slitOffset:p.jjOffset)||[0,0];
            const [w,h]=simple?[p.width/2,p.height/2]:p.jj.map(v=>v/2000);
            return [x-w,x+w,z-h,z+h];
        };
        blades.forEach((blade,i)=>{
            if(opening()[i]==null) return;
            const limits=changes=>{
                const other=changes?.['blades.'+blades[i^1]]??opening()[i^1];
                if(other==null) return [-1e4,1e4];
                return i%2?[other+.000001,1e4]:[-1e4,other-.000001];
            };
            const set=v=>{
                const b=opening();
                b[i]=v;
                const offset=[(b[1]+b[0])/2,(b[3]+b[2])/2];
                if(simple) {
                    p.width=b[1]-b[0];
                    p.height=b[3]-b[2];
                    p.slitOffset=offset;
                } else if(jj) {
                    p.jj=[(b[1]-b[0])*1000,(b[3]-b[2])*1000];
                    p.jjOffset=offset;
                } else step.bounds=b;
            };
            add('blades.'+blade,'Blade '+blade,'mm',()=>opening()[i],set,limits);
        });
    }
    if(node.bragg && editable && step.absolute) {
        add('bragg','Bragg angle','mrad',()=>step.bragg*1000,v=>{step.bragg=v/1000;},
            ()=>[.001,Math.PI*500],.01);
    } else if((node.bragg || node.autoPitch) && editable) {
        if(step.crystalOffset!=null) rows=p.coefficients;
        const base=step.crystalOffset??4*step.response,low=rows[base+4],high=rows[base+4+8*(rows[base+1]-1)];
        add('bragg.energy','Energy','eV',()=>step.energy,v=>{
            const angle=braggAngle(rows,step,v);
            if(step.autoPitch) step.braggTarget=angle;
            else step.bragg=angle;
            step.energy=v;
        },()=>[Math.max(low,step.braggEnergy*1.001),high],2);
        if(node.autoPitch) add('pitch','Pitch · auto','mrad',()=>element.live.pitch*1000);
        else add('bragg','Bragg angle','mrad',()=>step.bragg*1000);
    } else if(node.kind==='mirror' && (simple || editable)) {
        add('pitch','Pitch','mrad',()=>simple?p.pitch:step.pitch*1000,
            v=>{if(simple) p.pitch=v;else step.pitch=v/1000;},
            ()=>simple?(p.slitY?[1,6]:[60,110]):[-780,780],step?.crystal ? .01 : .1);
        if(node.r) {
            const radius=Math.max(...node.bounds.slice(0,2).map(Math.abs));
            add('r','Sagittal r','mm',()=>simple?p.sagittal:step.r,
                v=>{if(simple) p.sagittal=v;else step.r=v;},()=>[radius+.0001,1e7]);
        }
        if(node.ellipse) {
            for(const key of ['p','q']) add(key,'Focal distance '+key,'mm',()=>step.ellipse[key],
                v=>{step.ellipse[key]=v;},()=>[.001,1e8]);
        }
        if(node.R) {
            add('R','Meridional R','m',()=>simple?p.meridional:step.R/1000,
                v=>{if(simple) p.meridional=v;else step.R=v*1000;},()=>node.R<0?[-1e7,-.01]:[.01,Math.max(1e7,node.R/1000)]);
        }
    }
    if(editable && node.kind==='mirror' && !node.bragg) {
        for(const [key,label] of [['roll','Roll'],['yaw','Yaw']]) {
            add(key,label,'mrad',()=>step[key]*1000,v=>{step[key]=v/1000;},()=>[-Math.PI*1000,Math.PI*1000],.1);
        }
    }
    let prefix='figureError.';
    for(let i=node.figureIndex;i!=null;i=p.figures[i].base) {
        const layer=p.figures[i];
        const param=(key,label,unit='mm',min=-1e6)=>add(prefix+key,label,unit,
            ()=>layer[key],v=>{layer[key]=v;},()=>[min,1e6]);
        if(layer.kind==='Waviness') {
            param('amplitude','Waviness','nm');
            param('xWaveLength','Wavelength X','mm',1e-6);
            param('yWaveLength','Wavelength Y','mm',1e-6);
        } else if(layer.kind==='GaussianBump') {
            param('bumpHeight','Bump height','nm');
            param('sigmaX','Bump σX','mm',1e-6);
            param('sigmaY','Bump σY','mm',1e-6);
            param('cX','Bump center X');
            param('cY','Bump center Y');
        } else {
            if(Array.isArray(layer.rms)) {
                for(const [axis,label] of ['Pitch RMS','Roll RMS'].entries())
                    add(prefix+'rms['+axis+']',label,'µrad',()=>layer.rms[axis],
                        v=>{layer.rms[axis]=v;},()=>[1e-6,1e6]);
            } else param('rms','Roughness RMS',layer.rmsKind==='height'?'nm':'µrad',0);
            if(layer.corrLength!=null) param('corrLength','Correlation length','mm',0);
            fields.push({path:prefix+'seed',label:'Roughness seed',text:true,accepts:validSeed,
                hint:'Enter an unsigned 128-bit decimal seed as text',
                get:()=>layer.seed,set:v=>{layer.seed=v;}});
        }
        prefix+='baseFE.';
    }
    return fields;
}

function create(tag,parent,text) {
    const el=document.createElement(tag);
    if(text!==undefined) el.textContent=text;
    parent.append(el);
    return el;
}

function sceneControls(root,p,element,line,dispatch) {
    const {node,indices,index}=element;
    const group=create('div',root);
    group.className='layers';
    const options=p.viewOptions[index];
    function bind(key,control,attr,initial,accepts,change,mesh=false) {
        const option={value:initial,accepts,mesh,set(value) {
            option.value=control[attr]=value;
            change(value);
        }};
        element.scene.set(key,option);
        control[attr]=initial;
        control.onchange=()=>{
            const value=control.type==='number'?control.valueAsNumber:control[attr];
            if(!accepts(value)) {control[attr]=option.value;return;}
            dispatch({command:'modify',object_type:'scene',uuid:element.id,kwargs:{[key]:value}});
        };
    }
    function check(title,key,on,change) {
        const label=create('label',group);
        const box=create('input',label);
        box.type='checkbox';
        box.dataset.layer=key.split('.')[0];
        bind(key,box,'checked',on,v=>typeof v==='boolean',change);
        label.append(title);
    }
    const layer=(title,key)=>check(title,key,options[key],value=>{
        for(const k of indices) p.viewOptions[k][key]=value;
    });
    if(element.stage?.axis) layer('Motion','motion');
    layer('Surface','surface');
    if(options.footprint) layer('Footprint','footprint');
    layer('Label','label');
    layer('Local axes','axes');
    if(element.stage) return bind;
    for(const from of indices) line.nodes.forEach((to,k)=>{
        if(to.kind==='skip' || !to.inputs?.includes(from)) return;
        check('Rays → '+to.name,'rays.'+k,true,show=>{
            const hidden=p.viewOptions[from].hiddenTargets;
            if(show) hidden.delete(k);else hidden.add(k);
        });
        group.lastElementChild.className='segment';
    });
    function size(key,label,value,set) {
        const row=create('label',root,label);
        row.className='property';
        const input=create('input',row);
        Object.assign(input,{type:'number',min:.001,max:10000,step:'any',value});
        bind(key,input,'value',value,v=>Number.isFinite(v) && v>=.001 && v<=10000,set,true);
        create('small',row,'mm');
    }
    if(!p.parts && node.kind==='mirror') {
        size('depth','Body depth',node.thickness??p.thickness,v=>{
            for(const k of indices) p.viewOptions[k].depth=v;
        });
    }
    if(!p.parts && node.kind==='slit' && !node.grid && !node.thickness && !node.round) {
        const aperture=options.aperture={...(node.aperture||p.aperture)};
        const label=create('label',root,'Render style');
        label.className='pair';
        const style=create('select',label);
        style.add(new Option('Mask','mask'));
        style.add(new Option('Blades','blades'));
        bind('style',style,'value',!aperture.style || aperture.style==='mask'?'mask':'blades',
            v=>['mask','blades'].includes(v),v=>{aperture.style=v;},true);
        size('bladeWidth','Blade width',aperture.apertureBladeWidth??5,v=>{aperture.apertureBladeWidth=v;});
        size('thickness','Thickness',aperture.thickness??1,v=>{aperture.thickness=v;});
    }
}

function stageControl(root,stage,field,apply,refresh,readout,bind,unitsChanged) {
    const {axis,display}=stage;
    const row=create('div',root);
    row.className='property motor';
    create('span',row,field.label);
    const control=create('input',row),units=create('select',row);
    Object.assign(control,{type:'number',step:'any',required:true});
    control.dataset.path=field.path;
    units.setAttribute('aria-label',stage.name+' position unit');
    units.title='Position and travel units';
    for(const [key,label] of display.choices) units.add(new Option(label,key));
    const slider=create('input',root);
    const name=axis.length===1?axis.toUpperCase():axis;
    Object.assign(slider,{type:'range',step:'any'});
    const limits=create('div',root);
    limits.className='travel';
    const low=create('span',limits),high=create('span',limits);
    const current=()=>display.value(stage.position);
    function show() {
        const [min,max]=display.limits,v=current();
        if(document.activeElement!==control) control.value=v;
        slider.value=v;
        slider.style.setProperty('--pct',100*(v-min)/(max-min)+'%');
        readout.textContent=name+' · '+display.label(stage.position);
        slider.setAttribute('aria-valuetext',readout.textContent);
    }
    function travel() {
        const [min,max]=display.limits;
        for(const el of [control,slider]) {
            el.min=min;
            el.max=max;
            el.setAttribute('aria-label',stage.name+' '+name+' position in '+display.unit);
        }
        low.textContent=(+min.toPrecision(7))+' '+display.unit;
        high.textContent=(+max.toPrecision(7))+' '+display.unit;
        show();
    }
    bind('positionUnit',units,'value',stage.unit,v=>display.choices.some(([key])=>key===v),v=>{
        display.select(v);
        travel();
        unitsChanged();
    });
    travel();
    refresh.push(show);
    slider.oninput=()=>apply(field,display.toMotor(slider.valueAsNumber));
    control.onchange=()=>{
        if(!control.checkValidity()) {control.reportValidity();control.value=current();return;}
        if(control.valueAsNumber!==current()) apply(field,display.toMotor(control.valueAsNumber));
    };
    control.onkeydown=e=>{
        if(e.key==='Escape') control.value=current();
        if(e.key==='Enter'||e.key==='Escape') control.blur();
    };
}

// The desktop navigator nests each stage under its first support. Keep
// the child list independent of the inspector, so the tree starts expanded.
function stageBranch(row,name) {
    const button=create('button',row);
    button.type='button';
    button.className='branch';
    button.setAttribute('aria-label','Child stages of '+name);
    button.setAttribute('aria-expanded','true');
    const children=create('div',row);
    children.className='children';
    button.onclick=()=>{
        children.hidden=!children.hidden;
        button.setAttribute('aria-expanded',String(!children.hidden));
    };
    return children;
}

// A DCM or CRL has two stored optical faces per XML element. A missing
// slit in the compact toroid model occupies an unused GPU slot.
export function inspector(p,rows,dispatch,edit,redraw,centerElement,wake) {
    const rig=p.kinematics?kinematics(p,rows):null;
    const line=p.layout?{nodes:p.layout}:compileLine(p);
    const project=$('project'),tree=$('elements');
    tree.replaceChildren();
    project.hidden=false;
    project.open=!rig;
    $('layoutHint').textContent=p.layout && p.sourcePaths?'Choose a beam path above to trace rays to the first screen. '+
        'Full layout only. '+p.reason+'.':p.layout?'Schematic layout only. Propagation unavailable for '+p.reason+'.':'';
    const elements=[],byStep=[];
    p.viewOptions=line.nodes.map(node=>({
        surface:true,label:true,axes:false,hiddenTargets:new Set(),
        footprint:!p.layout && (['mirror','screen'].includes(node.kind) || !!node.thickness || !!node.lens)
    }));
    for(const [index,node] of line.nodes.entries()) {
        if(node.kind==='skip') continue;
        if(node.exit || node.gap!==undefined && line.nodes[index-1]?.bragg) {
            byStep[index]=elements.at(-1);
            elements.at(-1).indices.push(index);
            continue;
        }
        const xml=p.xml?.[elements.length];
        const id=xml?.id||node.name;
        const element={id,index,node,xml,live:node,indices:[index],scene:new Map(),mount:p.targets?.[node.name]?.mount};
        byStep[index]=element;
        elements.push(element);
    }
    project.querySelector('summary').textContent='Elements · '+elements.length;
    const panel=$('kinematics'),stages=$('stages'),branches=new Map(),mounts=new Map();
    stages.replaceChildren();
    panel.hidden=!rig;
    if(rig) {
        panel.open=true;
        panel.querySelector('summary').textContent='Stages · '+rig.stages.length;
        for(const stage of rig.stages) {
            const index=p.viewOptions.length;
            const kind=!stage.axis?'MountingFrame':stage.pivot?'RotationStage':'LinearStage';
            const node={name:stage.name,kind};
            const element={id:stage.name,node,index,indices:[index],stage,scene:new Map()};
            mounts.set(stage.name,element);
            elements.push(element);
            byStep[index]=element;
            p.viewOptions.push({surface:true,label:false,axes:false,motion:false});
        }
    }
    const refresh=[];
    const commands=elementCommands(elements,(scanning,changed)=>{
        if(changed.some(e=>e.stage)) rig.update();
        sync();
        edit(scanning);
    },redraw);
    for(const element of elements) {
        const {node,xml,stage}=element;
        const apply=(field,v,scanning=false)=>dispatch(editCommand(element,field,v),scanning);
        const parent=stage && branches.get(stage.mounts[0]);
        const row=create('div',parent||(stage?stages:tree));
        row.className='elementRow';
        const name=xml?.name||node.name;
        const center=create('button',row);
        center.type='button';
        center.dataset.center=element.id;
        center.title='Center on '+name;
        center.setAttribute('aria-label',center.title);
        center.setAttribute('aria-controls','world');
        center.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7.5"/>'+
            '<path d="M12 1v5m0 12v5M1 12h5m12 0h5"/><circle cx="12" cy="12" r="1"/></svg>';
        center.onclick=()=>centerElement(node.name);
        const details=element.details=create('details',row);
        details.dataset[stage?'stage':'element']=element.id;
        const summary=create('summary',details);
        if(node.lens) summary.className='lensRow';
        create('span',summary,stage?name.replaceAll('_',' '):name);
        const readout=create('small',summary,xml?.type||(stage?'Frame':node.kind));
        if(stage) {
            summary.title=name+' · '+node.kind;
            if(rig.stages.some(s=>s.mounts[0]===name)) branches.set(name,stageBranch(row,name));
        }
        const supports=stage?.mounts||(element.mount?[element.mount]:[]);
        if(supports.length) {
            const links=create('div',details,'Mounted on ');
            links.className='mountLinks';
            for(const id of supports) {
                const button=create('button',links,id.replaceAll('_',' '));
                button.type='button';
                button.title=id===stage?.reference?'Y reference support':'Show stage '+id;
                button.onclick=()=>reveal(mounts.get(id).index);
            }
        }
        const bind=sceneControls(details,p,element,line,dispatch);
        const fields=element.fields=properties(p,element,rows);
        for(const field of fields) {
            if(stage && field.path==='position') {
                stageControl(details,stage,field,apply,refresh,readout,bind,()=>scan.unitsChanged(stage));
                continue;
            }
            const row=create('label',details,field.label);
            row.className='property';
            row.title=field.path;
            const control=create(field.set?'input':'output',row);
            control.dataset.path=field.path;
            if(field.text) {
                row.classList.add('seed');
                control.type='text';
                control.inputMode='numeric';
                control.oninput=()=>control.setCustomValidity(field.accepts(control.value)?'':field.hint);
                control.onchange=()=>{
                    if(field.accepts(control.value)) apply(field,control.value);
                    else {control.reportValidity();control.value=field.get();control.setCustomValidity('');}
                };
                control.onkeydown=e=>{
                    if(e.key==='Escape') {control.value=field.get();control.setCustomValidity('');}
                    if(e.key==='Enter'||e.key==='Escape') control.blur();
                };
                refresh.push(()=>{if(document.activeElement!==control) control.value=field.get();});
                continue;
            }
            if(field.set) {
                Object.assign(control,{type:'number',step:field.integer?'1':'any',required:true});
                control.onchange=()=>{
                    const v=control.valueAsNumber;
                    if(!control.checkValidity()) {control.reportValidity();control.value=fmt(field.get());return;}
                    if(control.value!==fmt(field.get())) apply(field,v);
                };
                control.onkeydown=e=>{
                    if(e.key==='Escape') control.value=fmt(field.get());
                    if(e.key==='Enter'||e.key==='Escape') control.blur();
                };
            }
            refresh.push(()=>{
                if(field.set) [control.min,control.max]=field.limits();
                if(document.activeElement===control) return;
                const v=field.get();
                if(!field.set && (stage||element.mount)) {
                    control.value=String(+v.toFixed(6));
                    control.title=field.path+' · '+v+' '+field.unit;
                } else control.value=fmt(v);
            });
            create('small',row,field.unit);
        }
        element.details=details;
    }
    function sync(line) {
        if(line) for(const e of elements) if(!e.stage) e.live=line.nodes[e.index];
        refresh.forEach(update=>update());
    }
    sync();
    function reveal(k) {
        const element=byStep[k],details=element?.details;
        if(!details) return;
        if(element.stage) {
            panel.open=true;
            for(let parent=details.closest('.children');parent;parent=parent.parentElement.closest('.children'))
                if(parent.hidden) parent.previousElementSibling.click();
        } else project.open=true;
        details.open=true;
        details.querySelector('summary').focus({preventScroll:true});
        details.scrollIntoView({block:'nearest'});
    }
    const scan=scanPanel(p,line,elements,commands.frame,wake);
    return {sync,scan,reveal,...commands};
}
