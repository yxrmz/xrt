// Read the data subset of Qook XML. Never import _object paths, run Python,
// or insert project markup into the viewer.
import {maxElements,maxGridIndex,sourceAxes} from './propagation.js';
import {spectrum} from './color.js';
import {undulatorPlan} from './undulator.js';
import {crystalTable} from './crystals.js';
import {validSeed} from './figures.js';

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
function number(value,fallback,limit=1e20) {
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
    if(i!==text.length || !Number.isFinite(result) || Math.abs(result)>limit) fail();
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

// xrt uses a very large finite meridional radius for cylindrical toroids.
const meridional=value=>positive(number(value,undefined,1e30),'meridional radius');

function unitAxis(value,fallback) {
    if(missing(value) || auto(value)) return fallback;
    const v=vector(value);
    if(v.length!==3) throw Error('Expected a three-component axis');
    const norm=positive(Math.hypot(...v),'axis length');
    return v.map(a=>a/norm);
}

// Explicit aperture and detector axes are global. Defaults follow the beamline.
function planeAxes(p,azimuth) {
    const x=unitAxis(p.x,[Math.cos(azimuth),-Math.sin(azimuth),0]);
    const z=unitAxis(p.z,[0,0,1]);
    if(Math.abs(x.reduce((s,v,i)=>s+v*z[i],0))>1e-8) throw Error('Nonorthogonal plane axes');
    const y=[z[1]*x[2]-z[2]*x[1],z[2]*x[0]-z[0]*x[2],z[0]*x[1]-z[1]*x[0]];
    return [x,y,z];
}

// Accept the numeric subset used by Qook without evaluating Python.
function diffractionOrders(value) {
    if(missing(value)) return [1];
    const linspace=/^np\.linspace\(([^()]*)\)$/.exec(value);
    let orders;
    if(linspace) {
        const args=vector(linspace[1]),[a,b,n]=args;
        if(args.length!==3 || !Number.isInteger(n) || n<1 || n>1024)
            throw Error('Invalid grating order range');
        orders=Array.from({length:n},(_,i)=>a+i*(b-a)/Math.max(n-1,1));
    } else orders=vector(value);
    if(!orders.length || orders.length>1024 || orders.some(m=>!Number.isInteger(m) || Math.abs(m)>16777216))
        throw Error('Expected 1–1024 integer diffraction orders');
    return orders;
}

function gratingSpec(p,material,reader,data) {
    if(!missing(material?.efficiencyFile)) throw Error('External grating efficiency table');
    const [dir,rho,...terms]=items(p.gratingDensity);
    const axis=dir?.replace(/['"]/g,'');
    if(!['x','y'].includes(axis) || !terms.length || terms.length>16)
        throw Error('Expected grating axis, density and 1–16 polynomial coefficients');
    const density=positive(number(rho),'grating density');
    // OE.local_g differentiates the groove count polynomial. Pack the
    // derivative and order list once, alongside the project optical data.
    const coefficients=terms.map((term,i)=>(i+1)*density*number(term));
    const orders=diffractionOrders(p.order);
    let efficiency;
    if(!missing(material?.efficiency)) {
        const pair=/^\[\s*\(\s*([^,()]+),\s*([^,()]+)\)\s*,?\s*\]$/.exec(material.efficiency);
        if(!pair || orders.length!==1 || number(pair[1])!==orders[0])
            throw Error('Expected one constant efficiency for the selected grating order');
        efficiency=number(pair[2]);
        if(efficiency<0 || efficiency>1) throw Error('Invalid grating efficiency');
    }
    const offset=(data.rows.length+reader.extra.length)/4;
    reader.extra.push(...orders,...coefficients);
    while(reader.extra.length%4) reader.extra.push(0);
    return {axis,offset,orders,coefficients,efficiency};
}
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
        const kind=type(node);
        const center=items(p.center);
        if(center.length!==3) throw Error('Invalid center for '+name);
        const {beam:input,fixedEnergy,withHistogram}=values(child(method,'parameters'));
        const detector=kind==='DetectorScreen' && withHistogram==='True';
        const waveBlaze=node.getAttribute('waveBlaze'),waveAntiblaze=node.getAttribute('waveAntiblaze');
        return {id:node.localName,name,type:kind==='DetectorScreen'?'Screen':kind,detector,p,
            waveBlaze,waveAntiblaze,center:center.map(v=>auto(v)?0:number(v)),
            autoCenter:center.map(auto),autoZ:auto(center[2]),input,fixedEnergy,
            output:values(child(method,'output')).beamGlobal,method:type(method)};
    });
    if(nodes.length<2 || nodes.length>128) throw Error('Expected 2–128 elements in the beamline.');
    const materials=new Map(children(child(root,'Materials')).map(m=>[m.localName,{...props(m),type:type(m)}]));
    const figures=new Map(children(child(root,'FigureErrors')).map(entry=>
        [entry.localName,{kind:type(entry),...props(entry)}]));
    return {nodes,materials,alignE:props(line).alignE,azimuth:props(line).azimuth,figures};
}

function figureLayer(p) {
    const {kind}=p;
    const step=positive(number(p.gridStep,.5),'figure error grid step');
    const range=v=>missing(v)?[-100,100]:limits(v);
    const x=range(p.limPhysX),y=range(p.limPhysY);
    if(!x || !y) throw Error('Invalid figure error bounds');
    const size=([lo,hi])=>Math.max(128,2**Math.ceil(Math.log2((hi-lo)/step)));
    const layer={kind,x,y,nx:size(x),ny:size(y)};
    const length=(key,value)=>positive(number(p[key],value),key);
    if(kind==='GaussianBump') {
        return {...layer,bumpHeight:number(p.bumpHeight,10),cX:number(p.cX,0),cY:number(p.cY,0),
            sigmaX:length('sigmaX',10),sigmaY:length('sigmaY',10)};
    }
    if(kind==='Waviness') {
        return {...layer,amplitude:number(p.amplitude,10),
            xWaveLength:length('xWaveLength',20),yWaveLength:length('yWaveLength',50)};
    }
    if(kind!=='RandomRoughness') throw Error('Unsupported figure error '+kind);
    // Preserve all bits of Qook's decimal NumPy seed. A missing seed gets
    // a fixed default so that opening the same URL always gives the same map.
    const seed=missing(p.seed)?'0':p.seed;
    if(!validSeed(seed)) throw Error('Invalid roughness seed');
    const rmsKind=p.rmsKind||'height',values=missing(p.rms)?[1]:vector(p.rms);
    if(!['height','slope'].includes(rmsKind) || !(values.length===1 && values[0]>=0 ||
        rmsKind==='slope' && values.length===2 && values.every(v=>v>0)))
        throw Error('Invalid roughness RMS');
    const corrLength=p.corrLength==='None'?null:number(p.corrLength,5);
    if(corrLength<0) throw Error('Invalid correlation length');
    return {...layer,rmsKind,rms:values.length===1?values[0]:values,corrLength,seed};
}

// Resolve only referenced profiles, in base-first order. An unknown or
// cyclic chain must not silently produce a different, partial surface.
function figureReader(definitions) {
    const layers=[],indices=new Map();
    let samples=0,omitted=false;
    function resolve(key,seen,pending=0) {
        if(missing(key)) return null;
        if(indices.has(key)) return indices.get(key);
        if(!definitions.has(key) || seen.has(key) || seen.size>=32) throw Error('Invalid figure error chain');
        seen.add(key);
        const p=definitions.get(key),layer=figureLayer(p);
        pending+=layer.nx*layer.ny;
        if(samples+pending>4194304) throw Error('Figure error grids too large');
        layer.base=resolve(p.baseFE,seen,pending);
        samples+=layer.nx*layer.ny;
        indices.set(key,layers.length);
        layers.push(layer);
        return layers.length-1;
    }
    function attach(step,p,type,material) {
        if(missing(p.figureError)) return;
        try {
            if(!['OE','ToroidMirror','BentFlatMirror'].includes(type) ||
                !missing(material?.hkl) || !missing(p.gratingDensity))
                throw Error('Figure errors require a reflecting mirror');
            step.figureIndex=resolve(p.figureError,new Set());
        } catch(error) { omitted=error.message; }
    }
    return {attach,config:()=>({figures:layers,figureErrors:omitted})};
}

const sourceTypes=['GeometricSource','Wiggler','BendingMagnet','Undulator'];

function undulator(p,constants,gamma,period,periods) {
    if(p.uniformRayDensity==='True') throw Error('undulators with uniform ray density');
    if(!missing(p.taper) || !missing(p.customField)) throw Error('taper or custom fields');
    positive(period,'undulator period');
    positive(periods,'undulator length');
    let Kx=number(p.Kx,0),Ky=number(p.Ky,0);
    if(!missing(p.targetE)) {
        const target=items(p.targetE);
        if(target.length<2 || target.length>3) throw Error('Invalid undulator targetE');
        const [energy,harmonic,ellipse]=target;
        Ky=Math.sqrt(8*Math.PI*gamma**2*positive(number(harmonic),'harmonic')/
            (period*constants.e2wc*positive(number(energy),'target energy'))-2);
        Kx=0;
        if(ellipse==='True') Kx=Ky=Ky/Math.SQRT2;
        else if(!missing(ellipse) && ellipse!=='False' && number(ellipse)) {
            Kx=Ky*Math.cos(number(ellipse));
            Ky*=Math.sin(number(ellipse));
        }
    } else if(!Kx && !Ky) {
        Ky=number(p.K,0);
        if(!Ky) {
            Kx=number(p.B0x,0)*period/constants.K2B;
            Ky=number(p.B0y,0)*period/constants.K2B;
        }
    }
    const R0=number(p.R0,0),ends=Math.max(0,Math.trunc(number(p.terminationPeriods,0)));
    const yaw=angle(p.yaw),pitch=angle(p.pitch);
    if(Math.cos(yaw)*Math.cos(pitch)<=0) throw Error('Expected forward source direction');
    return {strength:Ky,Kx,phaseDeg:number(p.phaseDeg,0),terminationPeriods:ends?Math.max(2,ends):0,
        magnet:{gamma,period,periods,perEV:p.distE==='eV',diffraction:constants.diffractionFactor*period*periods,
            undulator:{eE:number(p.eE),eI:number(p.eI,.1),eEspread:number(p.eEspread,0),R0,yaw,pitch,
                reduceX:!!R0 || p.xPrimeMaxAutoReduce!=='False',
                reduceZ:!!R0 || p.zPrimeMaxAutoReduce!=='False'}}};
}

function source({p,type,fixedEnergy},constants) {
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
    if(!sourceTypes.includes(type)) throw Error(type+' emission');
    if((type!=='Undulator' && number(p.eEspread,0)) || p.filamentBeam==='True')
        throw Error('Energy spread or filament emission');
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
    const beam={distE:'flat',energies:[number(p.eMin),number(p.eMax)],widths:[...widths,...divergences],
        xPrimeMax:number(p.xPrimeMax),zPrimeMax:number(p.zPrimeMax)};
    if(type==='Undulator') {
        if(!missing(fixedEnergy) && fixedEnergy!=='False' && number(fixedEnergy)!==0)
            beam.energies=Array(2).fill(positive(number(fixedEnergy),'fixed energy'));
        const src={...beam,...undulator(p,constants,gamma,period,periods)};
        undulatorPlan(src);
        return src;
    }
    const field=positive(K?constants.K2B*K/period:number(p.B0),'field');
    return {...beam,strength:K||field,
        magnet:{gamma,period,periods,K,field,critical:gamma*gamma*field*constants.criticalFactor,
            radius:missing(p.rho)?constants.radiusFactor*gamma/field:number(p.rho)*1000,
            diffraction:constants.diffractionFactor*period*periods,perEV:p.distE==='eV'}};
}

function crystalSpec(p) {
    const laue=p.geom==='Laue reflected';
    if(p.geom && !laue && p.geom!=='Bragg reflected') throw Error('Unsupported crystal geometry '+p.geom);
    const spec={type:p.type,hkl:vector(p.hkl),table:p.table||'Chantler',
        factDW:positive(number(p.factDW,1),'Debye-Waller factor'),
        thickness:missing(p.t)?0:positive(number(p.t),'crystal thickness')};
    if(laue) {
        if(!spec.thickness || number(p.mosaicity,0) || p.volumetricDiffraction==='True' ||
            p.useTT==='True') throw Error('Expected a finite perfect flat Laue crystal');
        spec.laue=p.type==='CrystalHarmonics'?number(p.Nmax,3):1;
        if(!Number.isInteger(spec.laue) || spec.laue<1 || spec.laue>16)
            throw Error('Expected 1–16 Laue harmonics');
        if(p.type==='CrystalHarmonics') {
            if(number(p.tK,0)) throw Error('Temperature-dependent harmonic cell');
            spec.type='CrystalFromCell';
        }
    }
    if(p.type==='CrystalSi') Object.assign(spec,{element:'Si',tK:number(p.tK,297.15)});
    if(spec.type==='CrystalFromCell') {
        spec.name=missing(p.name)?'Crystal':p.name;
        const a=number(p.a),atoms=items(p.atoms).map(v=>v.replace(/['"]/g,''));
        const lengths=[a,number(p.b,a),number(p.c,a)];
        const angles=[p.alpha,p.beta,p.gamma].map(v=>number(v,90));
        const fractions=vector(p.atomsFraction);
        // Parse triples with the same restricted arithmetic as other Qook
        // fields (the quartz cell contains 1./3 and 2./3).
        if(!atoms.length || atoms.length>4096 || !p.atomsXYZ)
            throw Error('Expected 1–4096 atomic sites');
        const sites=p.atomsXYZ.slice(1,-1).trim().split(/[\])]\s*,\s*[\[(]/)
            .map(v=>vector(v.replace(/^[\[(]|[\])]$/g,'')));
        if(sites.length!==atoms.length || sites.some(x=>x.length!==3) ||
            fractions.length && (fractions.length!==atoms.length || fractions.some(f=>f<0 || f>1)))
            throw Error('Inconsistent crystal sites or occupancies');
        Object.assign(spec,{lengths,angles,atoms,sites,fractions});
    }
    return spec;
}

async function projectCrystals({nodes,materials}) {
    const keys=new Set(nodes.flatMap(({p})=>[p.material,p.material2]));
    const crystals=new Map();
    await Promise.all([...keys].map(async key=>{
        const p=materials.get(key);
        if(missing(p?.hkl)) return;
        // Defer errors to the node using this material. A supported source
        // prefix must remain usable when later optics are unavailable.
        try {
            const spec=crystalSpec(p),table=await crystalTable(spec);
            // One complete susceptibility table per harmonic. The first
            // remains the alignment and coherent diffraction order.
            for(let h=2;h<=spec.laue;h++) {
                const next=await crystalTable({...spec,hkl:spec.hkl.map(i=>h*i)});
                for(const value of next.rows) table.rows.push(value);
            }
            crystals.set(key,table);
        }
        catch(error) { crystals.set(key,{error}); }
    }));
    return crystals;
}

// Coefficients for a project are appended after the shared read-only tables.
// Keep XML names local to a single project. Never trust an address from XML.
function materialReader(specs,{materials,rows,crystals}) {
    const extra=[],cache=new Map();
    function resolve(key,thickness=0,depth=0) {
        if(missing(key)) return {};
        const id=JSON.stringify([key,thickness]);
        if(cache.has(id)) return cache.get(id);
        const p=specs.get(key);
        if(!p || depth>1) throw Error('Unknown material '+key);
        let info;
        if(p.type==='Multilayer') throw Error('Unsupported multilayer '+key);
        if(p.type==='Coated') {
            const film=resolve(p.coating,0,depth+1),substrate=resolve(p.substrate,0,depth+1);
            if(!film.response || !substrate.response) throw Error('Incomplete coating '+key);
            const optical={coating:film.optical,substrate:substrate.optical,cThickness:number(p.cThickness),
                surfaceRoughness:number(p.surfaceRoughness,0),substRoughness:number(p.substRoughness,0)};
            info={optical,response:(rows.length+extra.length)/4};
            extra.push(3,film.response,substrate.response,optical.cThickness,
                optical.surfaceRoughness**2,optical.substRoughness**2,0,0);
        } else if(!missing(p.hkl)) {
            const crystal=crystals.get(key);
            if(!crystal || crystal.error) throw Error(key+': '+(crystal?.error?.message||'Missing crystal data'));
            const {optical,braggEnergy}=crystal;
            info={optical,braggEnergy,crystalOffset:extra.length,response:(rows.length+extra.length)/4};
            for(const value of crystal.rows) extra.push(value);
        } else {
            const elements=items(p.elements).map(x=>x.replace(/['"]/g,''));
            const amounts=vector(p.quantities);
            const data=materials.find(m=>!m.hkl && m.table===p.table &&
                (m.elements ? m.elements.join()===elements.join() && m.quantities.join()===amounts.join() :
                    elements.length===1 && elements[0]===m.element));
            if(!data) throw Error('No optical coefficients for '+key);
            const rho=positive(number(p.rho),'density');
            info={optical:{element:data.element,rho,table:p.table},response:(rows.length+extra.length)/4};
            const start=4*data.response,count=rows[start+1];
            extra.push(thickness?2:1,count,thickness,0);
            for(let i=start+4;i<=start+4*count;i+=4)
                extra.push(rows[i],rows[i+1]*rho,rows[i+2]*rho,0);
        }
        cache.set(id,info);
        return info;
    }
    // The browser material rows store (n - 1) E². Use the same linear
    // interpolation as indexDelta() when sizing an automatic CRL.
    function decrement(info,energy) {
        const base=4*info.response-rows.length;
        const end=base+4*extra[base+1];
        if(energy<extra[base+4] || energy>extra[end]) throw Error('Lens energy outside material table');
        let i=base+4;
        while(i+4<end && extra[i+4]<energy) i+=4;
        const t=(energy-extra[i])/(extra[i+4]-extra[i]);
        return -(extra[i+1]+t*(extra[i+5]-extra[i+1]))/energy**2;
    }
    return {resolve,decrement,bragg:(info,energy)=>braggAngle(extra,info,energy),extra};
}

const lensTypes=['ParaboloidFlatLens','DoubleParaboloidLens',
    'ParabolicCylinderFlatLens','DoubleParabolicCylinderLens'];

function lensParameters(type,p,method,reader,info) {
    if(!info.optical?.element || info.braggEnergy) throw Error('Expected a bulk lens material');
    if(!['double_refract','multiple_refract'].includes(method) ||
        (!missing(p.pitch) && Math.abs(angle(p.pitch)-Math.PI/2)>1e-7) ||
        angle(p.yaw) || angle(p.extraPitch) || angle(p.extraYaw) || angle(p.extraRoll))
        throw Error('Tilted or unsupported lens');
    if(!missing(p.shape) && !['rect','round'].includes(p.shape)) throw Error('Unsupported lens aperture');
    const double=type.startsWith('Double'),cylinder=type.includes('Cylinder');
    const f=missing(p.focus)?[1]:vector(p.focus),n=missing(p.nCRL)?[1]:vector(p.nCRL);
    if(!f.length || !n.length || f.length+n.length>3 || f[0]<=0 || n[0]<=0)
        throw Error('Invalid lens prescription');
    // raycing allows either focus or nCRL to be a (distance, energy) pair.
    const design=([distance,energy])=>positive(distance,'focal distance')*
        positive(reader.decrement(info,energy),'index decrement')*(double?1:.5);
    let count=Math.max(1,Math.round(n.length===2?f[0]/design(n):n[0]));
    const focus=positive(f.length===2?design(f)*count:f[0],'lens focus');
    if(method==='double_refract') count=1;
    if(count>64) throw Error('More than 64 lenslets in a stack');
    const t=number(p.t,0);
    if(t<0 || count>1 && missing(p.zmax)) throw Error('Invalid lens thickness or stack spacing');
    const [l,r,b,u]=bounds(p);
    const sag=((cylinder?0:Math.max(l*l,r*r))+Math.max(b*b,u*u))/(4*focus);
    const zmax=positive(number(p.zmax,sag),'lens depth');
    const spacing=t+(double?2:1)*zmax;
    return {focus,t,zmax,count,spacing,length:(count-1)*spacing+t,double,cylinder};
}

// Use the same refraction correction for a live energy change and an XML setpoint.
export function braggAngle(rows,info,energy) {
    const theta=Math.asin(info.braggEnergy/energy);
    if(!Number.isFinite(theta) || theta<=0 || theta>=Math.PI/2) throw Error('Invalid Bragg energy');
    const base=info.crystalOffset??4*info.response;
    if(energy<rows[base+4] || energy>rows[base+4+8*(rows[base+1]-1)])
        throw Error('Alignment energy outside crystal data');
    if(info.optical?.laue) return theta;
    let i=base+4;
    while(i<base+4+8*(rows[base+1]-2) && rows[i+8]<energy) i+=8;
    const t=(energy-rows[i])/(rows[i+8]-rows[i]);
    const chi=(rows[i+1]+t*(rows[i+9]-rows[i+1]))/energy**2;
    // Crystal.get_dtheta, rationalized for the near-normal limit.
    const cut=info.alpha||0;
    if(Math.abs(cut)>=theta) throw Error('Asymmetry exceeds the Bragg angle');
    const g0=Math.sin(theta+cut),gh=-Math.sin(theta-cut);
    const shift=(g0-gh)*chi/Math.sin(2*theta);
    return theta-shift/(g0+Math.sqrt(g0*g0-Math.abs(Math.cos(theta+cut))*shift));
}

// Missing sides stay null until GPU packing. Neither display limits nor
// the histogram range should behave like additional blades.
function opening(p) {
    const order=['left','right','bottom','top'];
    const sides=new Map();
    function add(key,value) {
        const name=key.trim().replace(/^['"]|['"]$/g,'');
        if(!order.includes(name) || sides.has(name)) throw Error('Invalid slit blade '+name);
        sides.set(name,missing(value)?null:number(value));
    }
    if(!missing(p.opening)) {
        const values=items(p.opening);
        const names=missing(p.kind)?order.slice(0,values.length):items(p.kind);
        if(names.length!==values.length) throw Error('Slit blade and opening counts differ');
        names.forEach((name,i)=>add(name,values[i]));
    } else if(!missing(p.blades)) {
        if(!/^\{.*\}$/s.test(p.blades)) throw Error('Invalid slit blades');
        for(const item of items(p.blades.slice(1,-1))) {
            const pair=item.split(':');
            if(pair.length!==2) throw Error('Invalid slit blade');
            add(pair[0],pair[1].trim());
        }
    } else if(p.blades===undefined) return [-10,10,-10,10];
    const bounds=order.map(k=>sides.get(k)??null);
    for(const i of [0,2]) {
        if(bounds[i]!=null && bounds[i+1]!=null && bounds[i]>=bounds[i+1])
            throw Error('Crossed slit blades');
    }
    return bounds;
}

function gridSpec(type,p) {
    const grid={stop:type==='GridBeamStop'};
    for(const axis of ['x','z']) {
        const d='d'+axis,period='p'+axis,n='n'+axis;
        grid[d]=positive(number(p[d],.5),'grid width');
        grid[period]=positive(number(p[period],1),'grid pitch');
        grid[n]=number(p[n],7);
        if(grid[d]>grid[period]) throw Error('Grid cells overlap');
        if(!Number.isInteger(grid[n]) || grid[n]<0 || grid[n]>maxGridIndex)
            throw Error('Grid half-count must be an integer from 0 to '+maxGridIndex);
    }
    return grid;
}

function bentFlat(p,pitch) {
    if(p.R==='None') return {}; // Infinite radius in raycing.
    const y=limits(p.limPhysY);
    if(!y) throw Error('BentFlatMirror needs physical Y limits');
    const radii=missing(p.R)?[5e6]:vector(p.R);
    if(!radii.length || radii.length>2) throw Error('Expected R or (p, q) for BentFlatMirror');
    const [a,b]=radii;
    const R=b===undefined?a:2*a*b/((a+b)*Math.sin(Math.abs(pitch)));
    // raycing pins the parabola at limPhysY[0], even when the polished
    // stripe is shorter than the blank.
    if(!R || !Number.isFinite(R)) throw Error('Invalid meridional radius');
    return {R,physical:[...(limits(p.limPhysX)||bounds(p).slice(0,2)),...y]};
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
    if([left,right,bottom,top].includes(null) || left!==-right || bottom!==-top || x0!==-x1 || y0!==-y1 ||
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
        meridional:meridional(p.R)/1000};
}

function traceable(project,data) {
    const {nodes,materials,alignE}=project;
    const azimuth=angle(project.azimuth);
    if(azimuth && nodes.some(n=>sourceTypes.includes(n.type) && n.type!=='Undulator' || lensTypes.includes(n.type)))
        throw Error('Beamline azimuth with this source or lens');
    const first=nodes[0],last=nodes.at(-1);
    const atSlit=last.type==='RectangularAperture' && project.stopAtSlit;
    if(last.type!=='Screen' && !atSlit) throw Error('Expected a terminal screen');
    const src=source(first,data.source);
    spectrum(src);
    const reader=materialReader(materials,data);
    const surfaces=figureReader(project.figures);
    const steps=[{kind:'source',center:first.center,azimuth,name:first.type==='Wiggler'?'Wiggler':first.name}];
    function branch(node,emission) {
        const [lo,hi]=emission.energies;
        const energy=missing(alignE)||auto(alignE)?(emission.distE==='flat'?(lo+(hi??lo))/2:lo):number(alignE);
        return {xml:[node],energy};
    }
    const branches=[branch(first,src)];
    // Resolve global beam names in execution order. A new output leaves
    // its input available to siblings. In-place apertures and intermediate
    // monitors advance only the segment for the beam they consume.
    const beams=new Map([[first.output,{parent:0,path:branches[0]}]]);
    let current=first.output;
    for(const node of nodes.slice(1)) {
        const {type,name,center,autoCenter,autoZ,p,input,output,method}=node;
        if(sourceTypes.includes(type)) {
            const emission=source(node,data.source);
            spectrum(emission);
            const path=branch(node,emission);
            branches.push(path);
            current=output;
            beams.set(current,{parent:steps.length,path});
            steps.push({kind:'source',center,name,emission,azimuth});
            continue;
        }
        const key=missing(input)?current:input;
        if(!beams.has(key)) throw Error('Unknown input beam '+key+' at '+name);
        const {parent,path}=beams.get(key);
        path.xml.push(node);
        const {energy}=path;
        current=missing(output)?key:output;
        if(autoCenter.every(Boolean)) throw Error('Automatic center needs a fixed coordinate');
        const step={name,center,autoCenter,autoZ,inputs:[parent]};
        surfaces.attach(step,p,type,materials.get(p.material));
        const positionRoll=angle(p.positionRoll),roll=positionRoll+angle(p.roll),yaw=angle(p.yaw);
        const mirror=['OE','ToroidMirror','BentFlatMirror','EllipticalMirrorParam','DCM','LauePlate'].includes(type);
        if(type==='NormalFZP') throw Error('Fresnel zone plate at '+name);
        if(type==='LauePlate') {
            const mat=materials.get(p.material);
            if(mat?.type==='Powder') throw Error('Powder diffraction at '+name);
            if(mat?.geom!=='Laue reflected' || angle(p.alpha) || p.shape!=='rect' && !missing(p.shape))
                throw Error('Expected a symmetric rectangular Laue reflector at '+name);
        } else if(materials.get(p.material)?.geom==='Laue reflected') {
            throw Error('Laue reflection requires a Laue plate at '+name);
        }
        if(type==='RoundBeamStop') throw Error('Round beamstop at '+name);
        if((mirror || lensTypes.includes(type)) && !autoCenter[1] && center[1]<=path.xml[0].center[1])
            throw Error('Non-forward beamline');
        if(lensTypes.includes(type)) {
            const info=reader.resolve(p.material);
            const lens=lensParameters(type,p,method,reader,info);
            const c=Math.cos(roll),s=Math.sin(roll);
            const axes=[[c,0,-s],[s,0,c],[0,-1,0]];
            const face={kind:'lens',bounds:bounds(p),round:p.shape==='round',axes,lens};
            steps.push({...step,...face,...info,name:name+' in'});
            steps.push({...face,exit:true,inputs:[steps.length-1],name:name+' out',
                center:[center[0],center[1]+lens.length,center[2]]});
            beams.set(current,{parent:steps.length-1,path});
            continue;
        }
        if(mirror) {
            if(!missing(p.rotationSequence) && p.rotationSequence!=='RzRyRx')
                throw Error('Unsupported rotation sequence');
            if([p.extraPitch,p.extraRoll,p.extraYaw].some(v=>angle(v)))
                throw Error('Secondary element rotations');
            if(angle(p.alpha)) {
                if(type!=='OE' || missing(materials.get(p.material)?.hkl))
                    throw Error('Asymmetric cuts require a single flat crystal');
                step.alpha=angle(p.alpha);
            }
            Object.assign(step,{positionRoll,roll:angle(p.roll),yaw,azimuth});
        } else if(Math.abs(Math.sin(roll))>1e-6 || yaw) throw Error('Off-plane aperture rotations');
        if(['Screen','RectangularAperture','RoundAperture','GridAperture','GridBeamStop'].includes(type))
            step.axes=planeAxes(p,azimuth);
        if(type==='GridAperture' || type==='GridBeamStop') {
            Object.assign(step,{kind:'slit',grid:gridSpec(type,p)});
        } else if(type==='RoundAperture') {
            const r=positive(number(p.r),'aperture radius');
            Object.assign(step,{kind:'slit',round:true,bounds:[-r,r,-r,r]});
        } else if(type==='RectangularAperture') {
            Object.assign(step,{kind:'slit',bounds:opening(p),
                aperture:{style:p.renderStyle||'mask',...renderOptions(p)}});
            if(!missing(p.outerLimits)) {
                const outer=opening({blades:p.outerLimits});
                if(outer.some(v=>v!=null)) step.outer=outer;
            }
            if(atSlit && node===last) step.terminal=true;
        } else if(type==='Plate') {
            const thickness=positive(number(p.t),'plate thickness');
            if(Math.abs(Math.cos(angle(p.pitch)))>1e-6) throw Error('Inclined plate');
            Object.assign(step,{kind:'slit',bounds:bounds(p),round:p.shape==='round',
                thickness,overEdge:missing(p.overEdge) || p.overEdge==='none'?'':p.overEdge},reader.resolve(p.material,thickness));
        } else if(type==='Screen') {
            step.kind='screen';
            if(node.detector) {
                const x=limits(p.limPhysX),y=limits(p.limPhysY);
                if(x && y) step.bounds=[...x,...y];
            }
        } else if(type==='LauePlate') {
            const info=reader.resolve(p.material);
            const autoPitch=auto(p.pitch),theta=reader.bragg(info,energy);
            Object.assign(step,info,{kind:'mirror',crystal:true,laue:info.optical.laue,
                bounds:bounds(p),thickness:info.optical.thickness,energy,autoPitch,
                braggTarget:theta,pitch:autoPitch?Math.PI/2+theta:angle(p.pitch)});
        } else if(type==='DCM') {
            if([p.cryst1roll,p.cryst2roll,p.cryst2pitch,p.cryst2finePitch].some(v=>angle(v)))
                throw Error('Nonparallel DCM crystals');
            const info=reader.resolve(p.material);
            const e=/eV$/i.test(p.bragg)?number(p.bragg.slice(0,-2)):energy;
            const absolute=!auto(p.bragg) && !/eV$/i.test(p.bragg);
            const bragg=absolute?angle(p.bragg):reader.bragg(info,e);
            if(!bragg) throw Error('Zero DCM angle');
            steps.push({...step,...info,name:'DCM 1',kind:'mirror',crystal:true,bragg,energy:e,
                absolute,mountPitch:angle(p.pitch),
                thickness:8,bounds:bounds(p)});
            Object.assign(step,{kind:'mirror',crystal:true,name:'DCM 2',autoZ:false,autoCenter:null,inputs:[steps.length-1],
                bounds:bounds(p,'2'),thickness:8,gap:number(p.cryst2perpTransl),along:number(p.cryst2longTransl,0)},
                reader.resolve(missing(p.material2)?p.material:p.material2));
        } else if(mirror) {
            const material=materials.get(p.material);
            if(!missing(p.gratingDensity)) {
                if(!missing(material?.hkl)) throw Error('Crystal grating');
                step.grating=gratingSpec(p,material,reader,data);
                if(node.waveBlaze && node.waveAntiblaze && material) {
                    const [name]=items(material.elements).map(x=>x.replace(/['"]/g,''));
                    if(items(material.elements).length===1) step.grating.profile={
                        optic:'blazed',blaze:angle(node.waveBlaze)*180/Math.PI,
                        antiblaze:angle(node.waveAntiblaze)*180/Math.PI,table:material.table,
                        substrate:{name,density:positive(number(material.rho),'grating density')}};
                }
            } else if(material?.kind==='grating' || !missing(p.order) && p.order!=='1')
                throw Error('Missing grating density');
            // A prescribed order efficiency replaces Fresnel reflection.
            const efficiency=step.grating?.efficiency;
            const info=efficiency==null?reader.resolve(p.material):
                {optical:{element:p.material},response:(data.rows.length+reader.extra.length)/4};
            if(efficiency!=null) reader.extra.push(5,Math.sqrt(efficiency),0,0);
            const autoPitch=auto(p.pitch);
            const pitch=autoPitch?reader.bragg({...info,alpha:step.alpha},energy):angle(p.pitch);
            const face=bounds(p);
            if(p.shape==='round') {
                if(step.grating || type==='EllipticalMirrorParam')
                    throw Error('Unsupported round aperture on '+name);
                step.round=true;
            }
            const depth=face.every(v=>Math.abs(v)===1000) ? .6 : 6;
            Object.assign(step,info,{kind:'mirror',bounds:face,pitch,autoPitch,
                crystal:!!info.braggEnergy,thickness:type==='OE'?depth:20});
            // Only a finite physical end can be cleared. The polished area
            // can be much shorter than the substrate (e.g. BioXAS M2).
            const ends=limits(p.limPhysY);
            if(ends && !step.round && !step.crystal && !step.grating &&
                (missing(p.overEdge) || /ymax/i.test(p.overEdge))) {
                step.overBounds=[...(limits(p.limPhysX)||face.slice(0,2)),...ends];
            }
            if(autoPitch) Object.assign(step,{energy,braggTarget:pitch});
            if(type==='BentFlatMirror') Object.assign(step,bentFlat(p,pitch));
            if(type==='ToroidMirror') {
                step.r=positive(number(p.r),'sagittal radius');
                step.R=meridional(p.R);
                if(Math.max(...step.bounds.slice(0,2).map(Math.abs))>=step.r)
                    throw Error('Mirror bounds exceed the sagittal radius');
            }
            if(type==='EllipticalMirrorParam') {
                if(p.isCylindrical!=='True' || p.isClosed==='True' || !missing(p.f1) || !missing(p.f2) ||
                    auto(p.pAxis) || autoPitch || step.crystal || step.grating)
                    throw Error('Expected an open elliptical cylinder with fixed p, q and axis');
                step.ellipse={p:positive(number(p.p),'p'),q:positive(number(p.q),'q'),
                    axis:unitAxis(p.pAxis,[0,1,0])};
            }
        } else throw Error(type);
        steps.push(step);
        // A finite detector samples the beam without restricting its next consumer.
        beams.set(current,{parent:node.detector?parent:steps.length-1,path});
    }
    for(const [i,s] of steps.entries()) {
        if(!s.lens || s.exit) continue;
        const end=s.center[1]+s.lens.length+(s.lens.double?s.lens.zmax:0);
        if(steps.some(next=>next.inputs?.includes(i+1) && end>next.center[1]-(next.lens?.zmax||0)))
            throw Error('Lens extends into the next element');
    }
    const linear=branches.length===1 && steps.every((s,k)=>!k || s.inputs[0]===k-1);
    const simple=linear && !last.detector && !steps.some(s=>s.outer || s.grating ||
        s.axes?.[1][1]!==undefined && s.axes[1][1]!==1) && toroid(nodes,src);
    if(simple) return {...simple,...surfaces.config(),figureIndex:steps.at(-2).figureIndex,
        round:steps.at(-2).round,overBounds:steps.at(-2).overBounds};
    if(steps.length>maxElements) throw Error('More than '+maxElements+' propagation steps');
    if(!steps.some(s=>s.kind==='mirror'||s.lens)) {
        for(const s of steps) if(s.inputs) {
            const parent=steps[s.inputs[0]],dy=s.center[1]-parent.center[1];
            // The frame and its detector can occupy the same plane.
            if(dy<0 || (dy===0 && !(parent.outer && s.kind==='screen' && s.bounds)))
                throw Error('Expected forward aperture and screen positions');
        }
    }
    const coefficients=new Float32Array(reader.extra);
    if(!coefficients.every(Number.isFinite)) throw Error('Invalid material coefficients');
    const lastOptic=steps[steps.at(-1).inputs[0]];
    // Successive auto-pitched crystals select a very small part of the
    // spectrum. Use the requested source statistics to set their poses.
    const alignmentRays=steps.filter(s=>s.autoPitch).length>1?number(first.p.nrays,0):0;
    // Keep the isolated views, using the same named-beam routing even if
    // the XML interleaves sources and their downstream optics.
    const sourcePaths=branches.length>1?branches.map(({xml},stream)=>({
        xml,stream,...traceable({...project,nodes:xml},data)
    })):undefined;
    return {...src,...surfaces.config(),steps,coefficients,alignmentRays,sourcePaths,
        jjIndex:linear && lastOptic.aperture && !lastOptic.bounds.includes(null) &&
            /^JJ\s*slits$/i.test(lastOptic.name)?steps.length-2:undefined,
        singleCrystal:steps.length===3 && steps[1].crystal};
}

export async function readQook(text,path) {
    const parsed=project(text);
    const data={...await opticsData(),crystals:await projectCrystals(parsed)};
    const base={name:path,xml:parsed.nodes};
    try {
        const scene={...base,...traceable(parsed,data)};
        for(const path of scene.sourcePaths||[]) path.name=base.name;
        return scene;
    } catch(error) {
        // Keep unsupported projects inspectable without inventing trajectories.
        const scene={...base,layout:layout(parsed,data),reason:error.message};
        if(parsed.nodes.some(n=>n.type==='Undulator' || n.type==='Wiggler')) {
            // Keep the full schematic. Only offer a prefix if the same
            // compiler can trace every element up to a detector.
            const paths=[];
            for(let i=0;i<parsed.nodes.length;i++) {
                if(!sourceTypes.includes(parsed.nodes[i].type)) continue;
                const nodes=[parsed.nodes[i]];
                let path;
                for(let j=i+1;j<parsed.nodes.length;j++) {
                    const node=parsed.nodes[j];
                    if(sourceTypes.includes(node.type)) break;
                    nodes.push(node);
                    // The last physical aperture before a powder sample
                    // is itself a useful detector for the illumination.
                    const next=parsed.nodes[j+1];
                    const stopAtSlit=node.type==='RectangularAperture' &&
                        parsed.materials.get(next?.p.material)?.type==='Powder';
                    if(node.type!=='Screen' && !stopAtSlit) continue;
                    try {
                        // Keep the last reachable monitor before an unsupported
                        // optic, even if the source has its own nearby screen.
                        const xml=nodes.slice();
                        path={...base,xml,...traceable({...parsed,nodes:xml,stopAtSlit},data)};
                    } catch { break; }
                }
                if(path) paths.push(path);
            }
            if(paths.length) scene.sourcePaths=paths;
        }
        return scene;
    }
}

// Nominal placement only, for a symmetric, horizontally dispersing Laue
// plate in a cubic cell. Its surface is perpendicular to its lattice planes.
function horizontalLaue(p,mat,energy,yaw,e2wc) {
    if(!auto(p.pitch) || mat?.geom!=='Laue reflected' || !(energy>0)) return;
    try {
        const sr=Math.sin(angle(p.positionRoll)+angle(p.roll));
        if(Math.abs(sr)<1-1e-12 || angle(p.alpha) || angle(p.yaw)) return;
        const a=number(mat.a);
        if(!(a>0) || [mat.b,mat.c].some(v=>number(v,a)!==a) ||
            [mat.alpha,mat.beta,mat.gamma].some(v=>number(v,90)!==90)) return;
        const hkl=vector(mat.hkl);
        if(hkl.length!==3) return;
        const d=a*1e-7/Math.hypot(...hkl); // Å to mm
        const theta=Math.asin(Math.PI/(energy*e2wc*d));
        if(!(theta>0)) return;
        const sign=Math.sign(sr),pitch=Math.PI/2+theta+sign*yaw;
        const s=Math.sin(pitch),c=Math.cos(pitch);
        return {yaw:yaw+sign*2*theta,
            axes:[[0,0,-sign],[sign*s,c,0],[sign*c,-s,0]]};
    } catch { return; }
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
        const placement={name,center,kind:'screen',axes:[[1,0,0],[0,1,0],[0,0,1]]};
        let slope=incoming,yaw=parent?.yaw||0,energy=parent?.energy;
        if(sourceTypes.includes(type)) {
            placement.kind='source';
            try {
                energy=missing(alignE)||auto(alignE)?(number(p.eMin)+number(p.eMax))/2:number(alignE);
            } catch { energy=undefined; }
            yaw=-rad(p.yaw);
            if(type==='Undulator') placement.axes=sourceAxes(-yaw,rad(p.pitch));
            if(type!=='GeometricSource') placement.magnet={period:Math.abs(rad(p.period)),
                periods:Math.min(300,Math.max(0,Math.round(rad(p.n))))};
        } else if(type.includes('Lens')) {
            placement.kind='lens';
            placement.bounds=bounds(p);
        } else if(type.includes('Aperture') || type.includes('BeamStop')) {
            placement.kind='slit';
            try {
                if(type==='RoundBeamStop') {
                    const r=positive(number(p.r),'beamstop radius');
                    Object.assign(placement,{round:true,stop:true,bounds:[-r,r,-r,r]});
                } else if(type==='GridAperture'||type==='GridBeamStop') placement.grid=gridSpec(type,p);
                else if(type==='RectangularAperture') {
                    placement.bounds=opening(p);
                    placement.aperture={style:p.renderStyle||'mask',...renderOptions(p)};
                }
            } catch { /* Keep a schematic marker for unsupported apertures. */ }
            placement.bounds??=[-2,2,-2,2];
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
            let thickness=5;
            if(type==='LauePlate') {
                try { thickness=positive(number(materials.get(p.material)?.t),'plate thickness'); }
                catch { /* Keep the schematic depth for incomplete materials. */ }
            }
            Object.assign(placement,{kind:'mirror',crystal:!!crystal,bounds:box,thickness,
                axes:[[flip,0,0],[0,c,flip*s],[0,-s,flip*c]]});
            if(type==='ToroidMirror' && rad(p.r)>Math.max(-box[0],box[1]) && rad(p.R)>0)
                Object.assign(placement,{r:rad(p.r),R:rad(p.R)});
            if(type==='BentFlatMirror') {
                try {Object.assign(placement,bentFlat(p,pitch));} catch { /* Flat schematic. */ }
            }
            const laue=type==='LauePlate' && !incoming &&
                horizontalLaue(p,materials.get(p.material),energy,yaw,data.source.e2wc);
            if(laue) {
                placement.axes=laue.axes;
                yaw=laue.yaw;
            } else if(type!=='DCM') slope=2*pitch*flip-incoming;
        }
        objects.push(placement);
        if(output) beams.set(output,{center,slope,yaw,energy});
    }
    return objects;
}
