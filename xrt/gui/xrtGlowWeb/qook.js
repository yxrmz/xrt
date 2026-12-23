// Read the data subset of Qook XML. Never import _object paths, run Python,
// or insert project markup into the viewer.
import {maxElements} from './propagation.js';
import {spectrum} from './color.js';

let tables;
export function opticsData() {
    async function get(name) {
        const file=await fetch(new URL(name,import.meta.url));
        if(!file.ok) throw Error('Could not load '+name);
        return name.endsWith('.json')?file.json():file.arrayBuffer();
    }
    return tables??=Promise.all([get('optics.json'),get('optics.bin')])
        .then(([info,buffer])=>({...info,rows:new Float32Array(buffer)}));
}

const missing=value=>value==null || value==='None' || value==='';
const auto=value=>/^['"]?auto['"]?$/.test(value);
const positive=(v,key)=>{
    if(!(v>0) || !Number.isFinite(v)) throw Error('Invalid '+key);
    return v;
};

// Older Qook files include simple arithmetic such as 10000-10 and np.pi/2.
// Parse only a bounded grammar of real numbers, pi, parentheses and +-*/.
function number(value,fallback) {
    if(missing(value) && fallback!==undefined) return fallback;
    const text=String(value).trim();
    const fail=()=>{throw Error('Unsupported numeric expression “'+text.slice(0,60)+'”');};
    if(text.length>128) fail();
    let i=0;
    function space() {while(/\s/.test(text[i]||'')) i++;}
    function atom() {
        space();
        if(text[i]==='-' || text[i]==='+') return (text[i++]==='-'?-1:1)*atom();
        if(text[i]==='(') {
            i++;
            const v=expression();
            if(text[i++]!==')') fail();
            return v;
        }
        const token=/^(?:(?:np\.|math\.)?pi|(?:\d+\.?\d*|\.\d+)(?:[Ee][+-]?\d+)?)/.exec(text.slice(i))?.[0];
        if(!token) fail();
        i+=token.length;
        return token.endsWith('pi')?Math.PI:Number(token);
    }
    function product() {
        let a=atom();
        space();
        while(text[i]==='*' || text[i]==='/') {
            a=text[i++]==='*'?a*atom():a/atom();
            space();
        }
        return a;
    }
    function expression() {
        let a=product();
        while(text[i]==='+' || text[i]==='-') a+=text[i++]==='+'?product():-product();
        return a;
    }
    const result=expression();
    if(i!==text.length || !Number.isFinite(result) || Math.abs(result)>1e20) fail();
    return result;
}

function angle(value) {
    if(missing(value) || auto(value)) return 0;
    const unit=value.match(/(deg(?:rees?)?|[µum]?rad)$/i)?.[0].toLowerCase();
    const scale=unit?.startsWith('deg')?Math.PI/180:unit==='mrad'?1e-3:
        unit==='urad'||unit==='µrad'?1e-6:1;
    return number(unit?value.slice(0,-unit.length):value)*scale;
}

function items(value) {
    if(missing(value)) return [];
    const text=/^\[.*\]$|^\(.*\)$/s.test(value)?value.slice(1,-1):value;
    return text.split(',').map(v=>v.trim()).filter(Boolean);
}
const vector=value=>items(value).map(x=>number(x));
function limits(value) {
    if(missing(value) || value.includes('None')) return null;
    const values=vector(value);
    if(values.length!==2 || values[1]<=values[0]) return null;
    return values;
}
function bounds(p,suffix='') {
    const axis=key=>limits(p['limOpt'+key+suffix])||limits(p['limPhys'+key+suffix])||[-10,10];
    return [...axis('X'),...axis('Y')];
}
function renderOptions(p) {
    const options={};
    for(const data of [p.renderSize,p.renderOptions]) {
        if(missing(data)) continue;
        for(const [,key,v] of data.matchAll(/['"](\w+)['"]\s*:\s*([^,}]+)/g)) {
            if(['apertureBladeWidth','apertureThickness','apertureDefaultSpan','slitThicknessFraction','thickness'].includes(key)
                && !missing(v.trim())) options[key==='apertureThickness'?'thickness':key]=number(v);
        }
    }
    return options;
}

const children=node=>Array.from(node?.children||[]);
const child=(node,key)=>children(node).find(n=>n.localName===key);
const values=node=>Object.fromEntries(children(node).map(n=>[n.localName,n.textContent.trim()]));
const type=node=>child(node,'_object')?.textContent.trim().split('.').at(-1);
const props=node=>values(child(node,'properties'));

function project(text) {
    if(text.length>8*1024*1024 || /<!DOCTYPE/i.test(text)) throw Error('Expected a Qook XML project without a DTD.');
    const doc=new DOMParser().parseFromString(text,'application/xml');
    const root=doc.documentElement;
    const line=children(root).find(node=>type(node)==='BeamLine');
    if(root.localName!=='Project' || !line || doc.querySelector('parsererror'))
        throw Error('No Qook beamline found. Check the XML and use a raw file URL.');
    const nodes=children(line).filter(type).map(node=>{
        const p=props(node),method=children(node).find(type);
        const name=missing(p.name)?node.localName:p.name;
        const center=items(p.center);
        if(center.length!==3) throw Error('Invalid center for '+name);
        return {id:node.localName,name,type:type(node),p,center:center.map(v=>auto(v)?0:number(v)),
            autoZ:auto(center[2]),input:values(child(method,'parameters')).beam,
            output:values(child(method,'output')).beamGlobal,method:type(method)};
    });
    if(nodes.length<2 || nodes.length>128) throw Error('Expected 2–128 elements in the beamline.');
    const materials=new Map(children(child(root,'Materials')).map(m=>[m.localName,{...props(m),type:type(m)}]));
    return {nodes,materials,alignE:props(line).alignE,errors:!!children(child(root,'FigureErrors')).length};
}

function source({p,type},constants) {
    if(type==='GeometricSource') {
        const distE=missing(p.distE)?'lines':p.distE;
        const dims=['x','z','xprime','zprime'];
        const profiles=dims.map(d=>missing(p['dist'+d])?null:p['dist'+d]);
        if(profiles.some(d=>d && !['normal','flat'].includes(d))) throw Error('Unsupported source distribution');
        return {distE,energies:missing(p.energies)?[9000]:vector(p.energies),
            energyWeights:missing(p.energyWeights)?null:vector(p.energyWeights),
            filamentBeam:p.filamentBeam==='True',profiles,
            widths:dims.map((d,i)=>profiles[i]?number(p['d'+d],0):0)};
    }
    if(!['Wiggler','BendingMagnet'].includes(type)) throw Error(type+' emission');
    if(number(p.eEspread,0) || p.filamentBeam==='True') throw Error('Energy spread or filament emission');
    const gamma=positive(number(p.eE),'electron energy')*constants.gammaPerGeV;
    const widths=[],divergences=[];
    for(const d of ['X','Z']) {
        const eps=number(p['eEpsilon'+d])*1e-6;
        const width=missing(p['eSigma'+d])?Math.sqrt(eps*number(p['beta'+d])*1000):number(p['eSigma'+d])*.001;
        widths.push(width);
        divergences.push(width?eps/width:0);
    }
    const K=number(p.K,0),period=number(p.period,0),periods=number(p.n,0);
    if(periods<0 || periods>1000 || !Number.isInteger(periods)) throw Error('Invalid magnet period count');
    const field=positive(K?constants.K2B*K/period:number(p.B0),'field');
    return {distE:'flat',energies:[number(p.eMin),number(p.eMax)],widths:[...widths,...divergences],
        xPrimeMax:number(p.xPrimeMax),zPrimeMax:number(p.zPrimeMax),strength:K||field,
        magnet:{gamma,period,periods,K,field,critical:gamma*gamma*field*constants.criticalFactor,
            radius:missing(p.rho)?constants.radiusFactor*gamma/field:number(p.rho)*1000,
            diffraction:constants.diffractionFactor*period*periods,perEV:p.distE==='eV'}};
}

// Coefficients for a project are appended after the shared read-only tables.
// Keep XML names local to a single project. Never trust an address from XML.
function materialReader(specs,{materials,rows}) {
    const extra=[],cache=new Map();
    function resolve(key,thickness=0,depth=0) {
        if(missing(key)) return {};
        const id=JSON.stringify([key,thickness]);
        if(cache.has(id)) return cache.get(id);
        const p=specs.get(key);
        if(!p || depth>1) throw Error('Unknown material '+key);
        let info;
        if(p.type==='Coated') {
            const film=resolve(p.coating,0,depth+1),substrate=resolve(p.substrate,0,depth+1);
            if(!film.response || !substrate.response) throw Error('Incomplete coating '+key);
            const optical={coating:film.optical,substrate:substrate.optical,cThickness:number(p.cThickness),
                surfaceRoughness:number(p.surfaceRoughness,0),substRoughness:number(p.substRoughness,0)};
            info={optical,response:(rows.length+extra.length)/4};
            extra.push(3,film.response,substrate.response,optical.cThickness,
                optical.surfaceRoughness**2,optical.substRoughness**2,0,0);
        } else {
            const element=items(p.elements).map(x=>x.replace(/['"]/g,'')).join('');
            const hkl=vector(p.hkl);
            const data=materials.find(m=>m.element===element && m.table===p.table &&
                (m.hkl||[]).join()===hkl.join() && (!hkl.length || m.tK===number(p.tK,297.15)));
            if(!data) throw Error('No optical coefficients for '+key);
            if(hkl.length) {
                if(p.type!=='CrystalSi' || !missing(p.t) || p.geom!=='Bragg reflected')
                    throw Error('Unsupported crystal geometry for '+key);
                const {response,braggEnergy,...optical}=data;
                info={optical,response,braggEnergy};
            } else {
                const rho=positive(number(p.rho),'density');
                info={optical:{element,rho,table:p.table},response:(rows.length+extra.length)/4};
                const start=4*data.response,count=rows[start+1];
                extra.push(thickness?2:1,count,thickness,0);
                for(let i=start+4;i<=start+4*count;i+=4)
                    extra.push(rows[i],rows[i+1]*rho,rows[i+2]*rho,0);
            }
        }
        cache.set(id,info);
        return info;
    }
    return {resolve,bragg:(info,energy)=>braggAngle(rows,info,energy),extra};
}

// Use the same refraction correction for a live energy change and an XML setpoint.
export function braggAngle(rows,info,energy) {
    const theta=Math.asin(info.braggEnergy/energy);
    if(!Number.isFinite(theta) || theta<=0 || theta>=Math.PI/2) throw Error('Invalid Bragg energy');
    const base=4*info.response;
    let i=base+4;
    while(i<base+4+8*(rows[base+1]-2) && rows[i+8]<energy) i+=8;
    const t=(energy-rows[i])/(rows[i+8]-rows[i]);
    const chi=(rows[i+1]+t*(rows[i+9]-rows[i+1]))/energy**2;
    return theta-chi/Math.sin(2*theta);
}

function opening(p) {
    const blades=Object.fromEntries(Array.from((p.blades||'').matchAll(/['"](left|right|bottom|top)['"]\s*:\s*([^,}]+)/g),
        ([,k,v])=>[k,number(v)]));
    const a=missing(p.opening)?['left','right','bottom','top'].map(k=>blades[k]):vector(p.opening);
    if(a.length!==4 || !a.every(Number.isFinite) || a[0]>=a[1] || a[2]>=a[3]) throw Error('Non-rectangular slit opening');
    return a;
}

// Preserve the existing linked width and pitch sliders on the simple
// centered toroid layouts, including renamed copies of the XML files.
function toroid(nodes,src) {
    const [first,slit,mirror,last]=[nodes[0],nodes.length===4?nodes[1]:null,nodes.at(-2),nodes.at(-1)];
    const kinds=nodes.map(n=>n.type).join('/');
    if(!['GeometricSource/RectangularAperture/ToroidMirror/Screen','BendingMagnet/ToroidMirror/Screen'].includes(kinds) ||
        !missing(mirror.p.material) || !last.autoZ || nodes.some(n=>n.center[0] || n.center[2]) ||
        first.center[1] || angle(mirror.p.positionRoll) || angle(mirror.p.yaw)) return;
    const p=mirror.p;
    const [left,right,bottom,top]=slit?opening(slit.p):[0,0,0,0];
    const [x0,x1,y0,y1]=bounds(p);
    if(left!==-right || bottom!==-top || x0!==-x1 || y0!==-y1 ||
        (slit && (src.profiles.some(d=>d!=='normal') || !src.widths[0] || !src.widths[2]))) return;
    const roll=angle(p.roll);
    if(Math.abs(Math.sin(roll))>1e-6) return;
    const params={...src};
    if(slit) {
        const [x,z,xp,zp]=src.widths;
        delete params.widths;
        delete params.profiles;
        Object.assign(params,{size:x*1000,divergence:xp*1000,zRatio:z/x,dzRatio:zp/xp});
    }
    return {...params,screenX:limits(last.p.limPhysX),screenZ:limits(last.p.limPhysY),
        aperture:slit?{style:slit.p.renderStyle||'mask',...renderOptions(slit.p)}:{},
        thickness:renderOptions(p).thickness||5,width:right-left,height:top-bottom,
        slitY:slit?.center[1]||0,mirrorY:positive(mirror.center[1],'mirror position'),
        halfX:x1,halfY:y1,flip:Math.cos(roll)<0?-1:1,pitch:angle(p.pitch)*1000,
        distance:(last.center[1]-mirror.center[1])/1000,sagittal:positive(number(p.r),'radius'),
        meridional:positive(number(p.R),'radius')/1000};
}

function traceable(project,data) {
    const {nodes,materials,alignE}=project;
    const first=nodes[0],last=nodes.at(-1);
    if(last.type!=='Screen') throw Error('Expected a terminal screen');
    if(nodes.some(n=>n.type==='Undulator')) throw Error('Undulator emission');
    const src=source(first,data.source);
    spectrum(src);
    const reader=materialReader(materials,data);
    const steps=[{kind:'source',center:first.center,name:first.type==='Wiggler'?'Wiggler':first.name}];
    const energy=missing(alignE)||auto(alignE)?(src.energies[0]+(src.distE==='flat'?src.energies[1]:src.energies[0]))/2:number(alignE);
    let beam=first.output;
    for(const {type,name,center,autoZ,p,input,output} of nodes.slice(1)) {
        if(input && input!==beam) throw Error('Multiple beam paths');
        if(output) beam=output;
        const step={name,center,autoZ,inputs:[steps.length-1]};
        const roll=angle(p.positionRoll)+angle(p.roll);
        if(Math.abs(Math.sin(roll))>1e-6 || angle(p.yaw)) throw Error('Off-plane element rotations');
        if(type==='RectangularAperture') {
            Object.assign(step,{kind:'slit',bounds:opening(p),
                aperture:{style:p.renderStyle||'mask',...renderOptions(p)}});
        } else if(type==='Plate') {
            const thickness=positive(number(p.t),'plate thickness');
            if(Math.abs(Math.cos(angle(p.pitch)))>1e-6) throw Error('Inclined plate');
            Object.assign(step,{kind:'slit',bounds:bounds(p),thickness},reader.resolve(p.material,thickness));
        } else if(type==='Screen') {
            step.kind='screen';
        } else if(type==='DCM') {
            const info=reader.resolve(p.material);
            const e=/eV$/i.test(p.bragg)?number(p.bragg.slice(0,-2)):energy;
            const bragg=auto(p.bragg)||/eV$/i.test(p.bragg)?reader.bragg(info,e):angle(p.bragg);
            steps.push({...step,...info,name:'DCM 1',kind:'mirror',crystal:true,bragg,energy:e,
                thickness:8,bounds:bounds(p)});
            Object.assign(step,{kind:'mirror',crystal:true,name:'DCM 2',autoZ:false,inputs:[steps.length-1],
                bounds:bounds(p,'2'),thickness:8,gap:number(p.cryst2perpTransl),along:number(p.cryst2longTransl,0)},
                reader.resolve(p.material2||p.material));
        } else if(['OE','ToroidMirror'].includes(type)) {
            if(!missing(p.order) && p.order!=='1') throw Error('Grating orders');
            const info=reader.resolve(p.material);
            const pitch=auto(p.pitch)?reader.bragg(info,energy):angle(p.pitch);
            Object.assign(step,info,{kind:'mirror',bounds:bounds(p),pitch,flip:Math.cos(roll)<0?-1:1,
                crystal:!!info.braggEnergy,thickness:type==='ToroidMirror'?20:6});
            if(type==='ToroidMirror') {
                step.r=positive(number(p.r),'sagittal radius');
                step.R=positive(number(p.R),'meridional radius');
                if(Math.max(...step.bounds.slice(0,2).map(Math.abs))>=step.r)
                    throw Error('Mirror bounds exceed the sagittal radius');
            }
        } else throw Error(type);
        steps.push(step);
    }
    if(steps.some(s=>s.kind==='mirror' && s.center[1]<=first.center[1])) throw Error('Non-forward beamline');
    const simple=toroid(nodes,src);
    if(simple) return simple;
    if(steps.length>maxElements) throw Error('More than '+maxElements+' propagation steps');
    if(!steps.some(s=>s.kind==='mirror')) throw Error('No supported reflecting surface');
    const coefficients=new Float32Array(reader.extra);
    if(!coefficients.every(Number.isFinite)) throw Error('Invalid material coefficients');
    return {...src,steps,coefficients,hasJJ:/^JJ\s*slits$/i.test(steps.at(-2).name),
        singleCrystal:steps.length===3 && steps[1].crystal};
}

export async function readQook(text,path) {
    const parsed=project(text);
    const data=await opticsData();
    const base={name:path,xml:parsed.nodes,figureErrors:parsed.errors};
    try {
        return {...base,...traceable(parsed,data)};
    } catch(error) {
        // Keep unsupported projects inspectable without inventing trajectories.
        return {...base,layout:layout(parsed,data),reason:error.message};
    }
}

// Schematic placements for unsupported layouts. Follow named global beams
// for auto centers. Positions are never used to generate measured data.
function layout({nodes,alignE,materials},data) {
    const beams=new Map(),reader=materialReader(materials,data);
    const origin=nodes[0].center;
    const objects=[];
    const rad=(v,fallback=0)=>{try{return angle(v);}catch{return fallback;}};
    for(const node of nodes) {
        const {name,p,type,input,output}=node;
        const center=node.center.map((x,j)=>x-origin[j]);
        const parent=beams.get(input);
        const incoming=parent?.slope||0;
        if(parent) {
            const dy=center[1]-parent.center[1];
            if(node.autoZ) center[2]=parent.center[2]+dy*Math.tan(incoming);
            if(auto(items(p.center)[0])) center[0]=parent.center[0]+dy*Math.tan(parent.yaw);
        }
        const placement={name,center,kind:'screen',half:10,axes:[[1,0,0],[0,1,0],[0,0,1]]};
        let slope=incoming,yaw=parent?.yaw||0;
        if(['GeometricSource','BendingMagnet','Wiggler','Undulator'].includes(type)) {
            placement.kind='source';
            yaw=-rad(p.yaw);
            if(type!=='GeometricSource') placement.magnet={period:Math.abs(rad(p.period)),
                periods:Math.min(300,Math.max(0,Math.round(rad(p.n))))};
        } else if(type.includes('Lens')) {
            placement.kind='lens';
            placement.bounds=bounds(p);
        } else if(type.includes('Aperture') || type.includes('BeamStop')) {
            placement.kind='slit';
            try {placement.bounds=opening(p);}
            catch {placement.bounds=[-2,2,-2,2];}
            if(type.startsWith('Grid')) placement.grid={stop:type==='GridBeamStop',
                dx:rad(p.dx),dz:rad(p.dz),px:rad(p.px),pz:rad(p.pz),nx:rad(p.nx),nz:rad(p.nz)};
        } else if(!type.includes('Screen')) {
            const flip=Math.cos(rad(p.positionRoll)+rad(p.roll))<0?-1:1;
            let pitch=rad(type==='DCM'?p.bragg:p.pitch);
            const crystal=materials.get(p.material)?.hkl;
            if(auto(p.pitch) && crystal) {
                try {pitch=reader.bragg(reader.resolve(p.material),number(alignE));}
                catch {pitch=0;}
            }
            const c=Math.cos(pitch),s=Math.sin(pitch);
            const box=bounds(p).map(v=>Math.abs(v)>=1000?Math.sign(v)*10:v);
            Object.assign(placement,{kind:'mirror',crystal:!!crystal,bounds:box,thickness:5,
                axes:[[flip,0,0],[0,c,flip*s],[0,-s,flip*c]]});
            if(type==='ToroidMirror' && rad(p.r)>Math.max(-box[0],box[1]) && rad(p.R)>0)
                Object.assign(placement,{r:rad(p.r),R:rad(p.R)});
            if(type!=='DCM') slope=2*pitch*flip-incoming;
        }
        objects.push(placement);
        if(output) beams.set(output,{center,slope,yaw});
    }
    return objects;
}
