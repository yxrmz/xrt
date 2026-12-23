import {centerView,targetsFor} from './scene.js';
import {stride} from './optics.js';

// Pick only on demand. Test the same triangles that were sent to WebGPU,
// excluding the reference grid, transparent sections and rays.
export function pick(scene,cam,x,y) {
    let best=Infinity,hit='';
    const {data,parts,solidCount}=scene;
    const project=i=>cam.project(data.subarray(i,i+3));
    function edge(a,b) {
        return (a[0]-x)*(b[1]-y)-(a[1]-y)*(b[0]-x);
    }
    parts.forEach(({name,start,index},k)=>{
        if(scene.options?.[index]?.surface===false) return;
        const end=parts[k+1]?.start??solidCount;
        for(let i=start*stride;i<end*stride;i+=3*stride) {
            const a=project(i),b=project(i+stride),c=project(i+2*stride);
            if(!a||!b||!c) continue;
            const u=edge(b,c),v=edge(c,a),w=edge(a,b);
            if(Math.min(u,v,w)<0 && Math.max(u,v,w)>0) continue;
            const z=(u*a[2]+v*b[2]+w*c[2])/(u+v+w);
            if(z>=0 && z<=1 && z<best) { best=z;hit=name; }
        }
    });
    return hit;
}

const presets={side:[0,0],front:[89.99,0],top:[0,90],isometric:[-45,35]};
const frames={global:'Global',local:'Local',beamLocal:'Y local',beamGlobal:'Y global'};
const rad=Math.PI/180;

export function navigation(canvas,state,redraw) {
    const $=id=>document.getElementById(id);
    const menu=$('navigation'),button=$('viewMenu'),target=$('viewTarget');
    const actions=menu.querySelectorAll('[data-frame]');
    const angles=menu.querySelectorAll('[data-preset]');
    function close() { menu.hidePopover(); }
    function syncActions() {
        const {scene,inspecting}=state();
        const item=targetsFor(scene,inspecting)[target.value];
        for(const b of actions) {
            const mode=b.dataset.frame;
            b.disabled=(mode==='local'&&!item?.axes) || (mode.startsWith('beam')&&!item?.beam);
        }
    }
    function syncAngles() {
        const {view}=state();
        $('azimuth').value=+(view.az/rad).toFixed(2);
        $('elevation').value=+(view.el/rad).toFixed(2);
        for(const b of angles) {
            const [az,el]=presets[b.dataset.preset];
            const active=Math.abs(az*rad-view.az)<1e-8 && Math.abs(el*rad-view.el)<1e-8;
            b.setAttribute('aria-pressed',String(active));
        }
    }
    function open(x,y,name) {
        const {scene,view,inspecting}=state();
        if(!scene) return;
        const midpoint=inspecting?'Caustic center':view.detail?
            (scene.channel?'DCM center':scene.lenses?'Lens center':'Assembly center'):'Beamline center';
        target.replaceChildren(new Option(midpoint,''));
        for(const key of Object.keys(targetsFor(scene,inspecting))) target.add(new Option(key,key));
        target.value=name||view.target;
        const reference=view.reference?' at '+view.reference:'';
        $('viewFrame').textContent=(view.target||midpoint)+' · '+frames[view.mode]+reference;
        syncAngles();
        syncActions();
        menu.showPopover();
        menu.style.left=Math.max(8,Math.min(x,innerWidth-menu.offsetWidth-8))+'px';
        menu.style.top=Math.max(8,Math.min(y,innerHeight-menu.offsetHeight-8))+'px';
    }
    button.onclick=e=>{
        e.preventDefault();
        if(menu.matches(':popover-open')) return close();
        const r=button.getBoundingClientRect();
        open(r.left,r.bottom+7);
    };
    menu.ontoggle=()=>button.setAttribute('aria-expanded',String(menu.matches(':popover-open')));
    $('closeView').onclick=close;
    target.onchange=syncActions;
    function center(name,mode) {
        centerView(state().view,name,mode);
        close();
        redraw();
    }
    for(const b of actions) b.onclick=()=>center(target.value,b.dataset.frame);
    for(const b of angles) b.onclick=()=>{
        const {view}=state();
        const [az,el]=presets[b.dataset.preset];
        view.az=az*rad;
        view.el=el*rad;
        close();
        redraw();
    };
    for(const [id,key] of [['azimuth','az'],['elevation','el']]) {
        const input=$(id);
        input.onchange=()=>{
            if(input.value!=='') state().view[key]=Math.min(+input.max,Math.max(+input.min,input.valueAsNumber))*rad;
            syncAngles();
            redraw();
        };
        input.onkeydown=e=>{if(e.key==='Enter') input.blur();};
    }
    function hit(x,y) {
        const {scene,cam,inspecting}=state();
        if(!scene||!cam) return '';
        const r=canvas.getBoundingClientRect();
        const labels=$(inspecting?'sectionLabels':'labels');
        const label=Array.from(labels.children).find(el=>{
            const box=el.getBoundingClientRect();
            return x>=box.left&&x<box.right&&y>=box.top&&y<box.bottom&&el.style.visibility!=='hidden';
        });
        const key=label?.dataset.name||label?.textContent;
        return targetsFor(scene,inspecting)[key]?key:inspecting?'':pick(scene,cam,x-r.left,y-r.top);
    }
    canvas.oncontextmenu=e=>{
        e.preventDefault();
        open(e.clientX,e.clientY,hit(e.clientX,e.clientY));
    };
    return {close,hit,center};
}
