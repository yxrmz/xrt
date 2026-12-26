// Use the calculator's unit cells, reciprocal vectors, site sums and
// anomalous scattering tables. Only the energy sampling differs from a scan.
import {reflection,structure} from './reflectivity/crystal.js';
import {readAsset} from './reflectivity/materials.js';

let catalog;
const tau=2*Math.PI;

// CrystalSi.dl_l (Swenson). The calculator's named Si preset has a fixed
// lattice constant, whereas Qook's CrystalSi carries a temperature.
function expansion(t) {
    if(t<0 || t>1000) throw Error('Expected silicon temperature in 0–1000 K');
    if(t<30) return -2.154537e-4;
    if(t<130) return -2.303956e-14*t**4+7.834799e-11*t**3-1.724143e-8*t*t+8.396104e-7*t-2.276144e-4;
    if(t<293) return -1.223001e-11*t**3+1.532991e-8*t*t-3.263667e-6*t-5.217231e-5;
    return -1.161022e-12*t**3+3.311476e-9*t*t+1.124129e-6*t-5.844535e-4;
}

function fromCell({lengths,angles,atoms,sites,fractions},data) {
    const [a,b,c]=lengths;
    if(lengths.some(v=>v<=0) || angles.some(v=>v<=0 || v>=180))
        throw Error('Invalid crystal cell dimensions');
    const [u,v,w]=angles.map(x=>Math.cos(x*Math.PI/180));
    const s=Math.sin(angles[2]*Math.PI/180), y=(u-v*w)/s, z=Math.sqrt(1-v*v-y*y);
    if(!(z>0)) throw Error('Degenerate crystal cell');
    // Direct lattice columns (a,0,0), b(w,s,0), c(v,y,z).
    const reciprocal=[[tau/a,0,0],[-tau*w/(a*s),tau/(b*s),0],
        [tau*(w*y/s-v)/(a*z),-tau*y/(b*s*z),tau/(c*z)]];
    const grouped={};
    for(const [i,id] of atoms.entries()) {
        const symbol=/^\d+$/.test(id)?data.symbols[Number(id)]:id;
        const coeff=data.formFactors[symbol],number=data.symbols.indexOf(symbol);
        if(!coeff || number<=0) throw Error('Unknown crystal atom '+id);
        const atom=grouped[symbol]??={z:number,coeff,sites:[]};
        atom.sites.push([...sites[i],fractions[i]??1]);
    }
    return {atoms:grouped,reciprocal,chi:data.chiVolume/(a*b*c*s*z)};
}

function unitCell(spec,data) {
    if(spec.type==='CrystalFromCell') return fromCell(spec,data);
    if(spec.type==='CrystalSi') {
        const a=5.430710*(1+expansion(spec.tK)-expansion(293.05));
        return {atoms:data.crystals.Si.atoms,chi:data.chiVolume/(a**3),
            reciprocal:[[tau/a,0,0],[0,tau/a,0],[0,0,tau/a]]};
    }
    if(!Object.hasOwn(data.crystals,spec.type)) throw Error('Unknown crystal '+spec.type);
    return data.crystals[spec.type];
}

export async function crystalTable(spec) {
    if(!['Chantler','Chantler total','Henke','BrCo'].includes(spec.table))
        throw Error('Unsupported crystal scattering table');
    catalog??=readAsset('data/crystals.json').then(r=>r.json()).catch(error=>{
        catalog=null;
        throw error;
    });
    const data=await catalog,cell=unitCell(spec,data);
    const cut=reflection(cell,spec.hkl.join(','));
    const grids=[],factors=await structure(cell,cut,spec.table,grids);
    // At fixed hkl each susceptibility times E² is piecewise linear.
    // Keep every participating element's absorption edges, once per material.
    const low=Math.max(...grids.map(g=>g[0])),high=Math.min(...grids.map(g=>g.at(-1)));
    const energies=[...new Set(grids.flat())].filter(e=>e>=low && e<=high).sort((a,b)=>a-b);
    if(energies.length<2) throw Error('No common crystal energy range');
    const braggEnergy=data.ch/(2*cut.d);
    const rows=[4,energies.length,braggEnergy,spec.thickness];
    for(const e of energies) {
        const {chi0,ch,cb}=factors(e,data.ch);
        rows.push(e,...chi0.map(x=>x*spec.factDW),0,...ch.map(x=>x*spec.factDW),...cb.map(x=>x*spec.factDW));
    }
    return {rows,braggEnergy,optical:spec};
}
