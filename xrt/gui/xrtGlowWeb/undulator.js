// xrtSource supplies the orbit and the fields. WebGlow samples equal-weight
// rays from the joint density and carries the normalized coherency matrix.
import C from './source/constants.js';
import {prepare} from './source/sources.js';
import {orbitSolver} from './source/orbit-gpu.js';

const nx=64,nz=64,ne=32;
export const undulatorWords=ne*(nz*(4*nx+1)+1);

export function packUndulator(p) {
    const {magnet:m,strength:ky,Kx:kx,energies:[lo,hi]}=p;
    const {reduceX,reduceZ}=m.undulator;
    const half=(angle,k,reduce)=>Math.min(angle*.001,reduce?(k||2)/m.gamma:Infinity);
    const theta=half(p.xPrimeMax,ky,reduceX)+p.widths[2];
    const psi=half(p.zPrimeMax,kx,reduceZ)+p.widths[3];
    // A zero critical energy selects the coherent source in radiation.wgsl.
    return new Float32Array([lo,hi-lo,m.gamma,0,theta,psi,nx,nz,lo===hi?1:ne,0,m.diffraction,0]);
}

function midpoints(lo,hi,count) {
    const d=(hi-lo)/(2*count);
    return count===1?{role:'fixed',fixed:lo}:{role:'plot',min:lo+d,max:hi-d,count};
}

export function undulatorPlan(p) {
    const {magnet:m,energies:[lo,hi]}=p;
    const [,,,,x,z,,,nE]=packUndulator(p);
    const plan=prepare({kind:'u',...m.undulator,period:m.period,n:m.periods,
        K:p.strength,Kx:p.Kx,phaseDeg:p.phaseDeg,terminationPeriods:p.terminationPeriods,
        axes:[midpoints(lo,hi,nE),midpoints(-1000*x,1000*x,nx),midpoints(-1000*z,1000*z,nz)]});
    const {intervals,nodes,n,ends,R0}=plan.orbit;
    const visits=intervals*nodes*((R0?n:1)+2*ends);
    if(visits*plan.length*(plan.spread?C.spread.length:1)>4e9)
        throw Error('Undulator orbit too large. Narrow the cone or choose a single photon energy.');
    return plan;
}

function coherency(out,first,rows,fields,spread) {
    const samples=spread?C.spread.length:1;
    for(let i=0;i<fields.length/4;i++) {
        const k=4*i,j=4*Math.floor((first+i)/samples),scale=rows[10*i+8];
        const a=fields[k],b=fields[k+1],c=fields[k+2],d=fields[k+3];
        out[j]+=scale*(a*a+b*b);
        out[j+1]+=scale*(c*c+d*d);
        out[j+2]+=scale*(a*c+b*d);
        out[j+3]+=scale*(b*c-a*d); // Im(Es * conj(Ep))
    }
}

// raycing.get_sigma_r2 with onlyOddHarmonics=False. Integrate 1/Qa²
// directly to avoid cancellation in the small energy-spread limit.
function sizeCorrection(plan,energy) {
    if(!plan.spread) return 1;
    const {m:{K,Kx,gamma},orbit:{n,period}}=plan;
    const mean=1+(K*K+Kx*Kx)/2;
    const fundamental=2*Math.PI*(2*gamma*gamma-mean)/(period*C.e2wc*mean);
    const y=Math.PI/Math.SQRT2*Math.floor(energy/fundamental)*n*plan.spread;
    if(!y) return 1;
    if(y>6) return (y*y/(Math.sqrt(Math.PI)*y-1))**(2/3);
    let sum=1;
    for(let j=1;j<128;j++) {
        const t=j/128;
        sum+=(j%2?4:2)*(1-t)*Math.exp(-((y*t)**2));
    }
    return (192/sum)**(2/3);
}

// Conditional CDF along signed theta, marginal over (energy, signed psi),
// three normalized polarization planes, then one size correction per energy.
function distribution(plan,values,perEV) {
    const [energy]=plan.axes,rows=energy.size*nz,cells=rows*nx,pol=cells+rows;
    const data=new Float32Array(pol+3*cells+energy.size);
    let total=0;
    for(let e=0;e<energy.size;e++) {
        const ev=energy.start+energy.step*e;
        data[pol+3*cells+e]=sizeCorrection(plan,ev);
        for(let z=0;z<nz;z++) {
            const row=e*nz+z;
            let sum=0;
            for(let x=0;x<nx;x++) {
                const i=row*nx+x,j=4*i;
                const intensity=values[j]+values[j+1];
                if(intensity>0) {
                    data[pol+i]=values[j]/intensity;
                    data[pol+cells+i]=values[j+2]/intensity;
                    data[pol+2*cells+i]=values[j+3]/intensity;
                }
                sum+=intensity;
                data[i]=sum;
            }
            if(sum) for(let i=row*nx;i<(row+1)*nx;i++) data[i]/=sum;
            total+=sum*(perEV?1:ev);
            data[cells+row]=total;
        }
    }
    if(!(total>0) || !data.every(Number.isFinite)) throw Error('No finite undulator emission in this band.');
    for(let i=0;i<rows;i++) data[cells+i]/=total;
    return data;
}

function solver(device) {
    return orbitSolver(device,null,'auto',async()=>{
        const response=await fetch(new URL('./source/orbit.wgsl',import.meta.url));
        if(!response.ok) throw Error('Could not load the undulator shader.');
        return response.text();
    });
}

// Keep the signed complex orbit integral before the incoherent ray reducer.
// The carrier exp(ikR)/R is supplied by the physical wavefront.
const waveSolvers=new WeakMap();
export async function undulatorFields(device,p,energy,angles) {
    if(!waveSolvers.has(device)) waveSolvers.set(device,solver(device));
    const {magnet:m}=p;
    const extent=[0,0];
    for(let i=0;i<angles.length;i++) extent[i%2]=Math.max(extent[i%2],Math.abs(angles[i])*1000);
    const plan=prepare({kind:'u',...m.undulator,eEspread:0,period:m.period,n:m.periods,
        K:p.strength,Kx:p.Kx,phaseDeg:p.phaseDeg,terminationPeriods:p.terminationPeriods,
        axes:[{role:'fixed',fixed:energy},...extent.map(fixed=>({role:'fixed',fixed}))]});
    const step={first:0,size:angles.length/2,angles};
    const {nodes,intervals,ends}=plan.orbit;
    if(nodes*intervals*(1+2*ends)*step.size>4e9) throw Error('Undulator wave sampling exceeds the orbit budget.');
    return waveSolvers.get(device)(plan,step,(out,first,rows,fields)=>out.set(fields,4*first));
}

export function undulatorSolver(device) {
    const solve=solver(device);
    return async p=>{
        const plan=undulatorPlan(p);
        const values=await solve(plan,{first:0,size:plan.length},coherency);
        return distribution(plan,values,p.magnet.perEV);
    };
}
