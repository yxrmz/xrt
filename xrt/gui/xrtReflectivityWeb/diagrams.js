import {stackProfile} from './gratingStack.js';

export const materialColors = {top:'#219a93', bottom:'#365c82', substrate:'#9dabb9', zone:'#bd8421'};

// Cross sections are schematic. The arrows select the incident beam (orange),
// the requested exit (orange) and the reciprocal lattice vector H (blue).
const rad = Math.PI / 180;
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const line = points => 'M' + points.join('L');
const face = (points, color) => `<path d="${line(points)}Z" fill="${color}"/>`;
const stroke = (d, color, width = 1, extra = '') =>
    `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" ${extra}/>`;
const text = (x, y, value, attrs = '') =>
    `<text x="${x}" y="${y}" ${attrs}>${String(value).replaceAll('&','&amp;').replaceAll('<','&lt;')}</text>`;
const center = 'text-anchor="middle"';
const signed = n => String(n).replace('-', '−');
const short = name => name.length > 10 ? name.slice(0, 9) + '…' : name;
const blue = '#1859a1';
const normal = (a, b) => stroke(line([a,b]), blue, 2, 'marker-end="url(#normal)"');

function beams(from, point, to) {
    const mid = from.map((v,i) => v + .48*(point[i]-v));
    return stroke(line([from,mid,point,to]), '#da6329', 2.3, 'marker-end="url(#arrow)"') +
        stroke(line([from,mid]), '#da6329', 2.3, 'marker-end="url(#arrow)"');
}

// Intersect the twelve edges of the direct cell with h*u + k*v + l*w = m
// in fractional coordinates. Pick the plane nearest the middle of the cell.
function unitCell(direct, {hkl, vector}) {
    const dot = (a,b) => a.reduce((s,x,i) => s+x*b[i], 0);
    const corners = Array.from({length:8}, (_,i) => [i&1, (i>>1)&1, i>>2]);
    const level = Math.floor(hkl.reduce((a,b) => a+b)/2);
    const heights = corners.map(v => dot(hkl,v)-level);
    // Orthographic view. Avoid looking straight down the normal or along
    // the plane, including for non-cubic cells.
    const n = vector.map(v => v/Math.hypot(...vector));
    let best = Infinity, project;
    for (const angle of [28,-28,62,-62]) {
        const c = Math.cos(angle*rad), s = Math.sin(angle*rad);
        const tilt = 28*rad;
        const score = Math.abs(Math.abs(dot(n,[s*Math.cos(tilt),c*Math.cos(tilt),Math.sin(tilt)]))-.65);
        if (score >= best) continue;
        best = score;
        project = ([x,y,z]) => [c*x-s*y,(s*x+c*y)*Math.sin(tilt)-z*Math.cos(tilt)];
    }
    const xy = corners.map(v => project(direct.map(row => dot(row, v.map(x => x-.5)))));
    const scale = 38/Math.max(...xy.flat().map(Math.abs));
    const points = xy.map(([x,y]) => [266+x*scale,69+y*scale]);
    const section = points.filter((_,i) => heights[i] === 0);
    let edges = '';
    for (let i = 0; i < 8; i++) {
        for (const bit of [1,2,4]) {
            if (i & bit) continue;
            const j = i+bit;
            edges += line([points[i],points[j]]);
            if (heights[i]*heights[j] < 0) {
                const t = heights[i]/(heights[i]-heights[j]);
                section.push(points[i].map((x,k) => x + t*(points[j][k]-x)));
            }
        }
    }
    const avg = k => section.reduce((sum,p) => sum+p[k],0)/section.length;
    const x = avg(0), y = avg(1);
    const angle = p => Math.atan2(p[1]-y,p[0]-x);
    section.sort((a,b) => angle(a)-angle(b));
    const [dx,dy] = project(n);
    const length = 34/Math.hypot(dx,dy);
    return stroke(edges,'#7892a3',1.1) +
        `<path d="${line(section)}Z" fill="#48b9ae" fill-opacity=".68" stroke="#067973" stroke-width="1.4"/>` +
        normal([x,y],[x+length*dx,y+length*dy]);
}

// The radius inset is a separate section when the bend is purely sagittal.
function curvature(rm, rs) {
    const r = rm ?? rs;
    const flipped = r < 0 ? 'translate(0 120) scale(1 -1)' : '';
    const arrow = r ? `<g transform="${flipped}">
        <path d="M226 68Q266 100 306 68v7Q266 107 226 75Z" fill="url(#face)" stroke="#187d7d"/>
        ${stroke('M226 68L266 29 306 68','#658394',1,'stroke-dasharray="3 3"')}
        ${stroke('M266 29V83',blue,1.7,'marker-end="url(#normal)"')}
        <circle cx="266" cy="29" r="2.6" fill="${blue}"/>
    </g>` : stroke('M226 60H306','#36a7a2',6);
    const fmt = v => v ? signed(v)+' m' : '∞';
    return arrow + (r ? text(273,62,rm ? 'Rₘ' : 'Rₛ',`fill="${blue}"`) : '') +
        text(266,112,'Rₘ = '+fmt(rm),center) + text(266,131,'Rₛ = '+fmt(rs),center);
}

export function crystalSketch({direct, cut, name, geometry, alpha, bent, rm, rs}) {
    const laue = geometry.startsWith('Laue');
    const transmitted = geometry.endsWith('transmitted');
    const phi = (alpha + (laue ? 90 : 0))*rad;
    const s = Math.sin(phi), c = Math.cos(phi);
    // Meridional section. Exaggerate curvature but retain its sign. Keep
    // equal-distance surfaces concentric and rotate local normals with them.
    const k = rm ? Math.sign(rm)*clamp(.004*Math.sqrt(5/Math.abs(rm)),.0015,.005) : 0;
    const bend = (x,y) => k ?
        [103+(1/k+y)*Math.sin(k*x), 76+(1/k+y)*Math.cos(k*x)-1/k] : [103+x,76+y];
    const segments = k ? 20 : 1;
    const curve = fn => Array.from({length:segments+1}, (_,i) => fn(2*i/segments-1));
    const top = curve(t => bend(86*t,-20));
    const bottom = curve(t => bend(86*t,20));
    const back = ([x,y]) => [x+11,y-9];
    const front = line([...top,...bottom.slice().reverse()])+'Z';
    let svg = face([...top,...top.map(back).reverse()],'url(#face)') +
        face([top.at(-1),back(top.at(-1)),back(bottom.at(-1)),bottom.at(-1)],'#54889b') +
        `<path d="${front}" fill="#c7e7e8"/>
        <clipPath id="plate"><path d="${front}"/></clipPath><g clip-path="url(#plate)">`;
    // The central tangent is inclined by alpha to the surface in Bragg
    // geometry. In Laue geometry the planes are rotated by another 90°.
    for (let i = -11; i <= 11; i++) {
        const plane = curve(t => bend(100*t*c-9*i*s, 100*t*s+9*i*c));
        svg += stroke(line(plane), i ? '#69a9b0' : '#147979', i ? 1 : 2);
    }
    svg += '</g>';
    // Use a schematic Bragg angle so the two branches remain legible.
    const theta = (laue ? Math.min(30,(90-Math.abs(alpha))*.8) :
        Math.max(30,Math.abs(alpha)+.2*(90-Math.abs(alpha))))*rad;
    const ray = a => {
        const length = Math.min(88,60/Math.abs(Math.sin(a)));
        return [103+length*Math.cos(a),76+length*Math.sin(a)];
    };
    const incident = phi+theta;
    svg += beams(ray(incident+Math.PI),[103,76],ray(transmitted ? incident : phi-theta));
    // Measure signed asymmetry from the symmetric H direction. In Bragg
    // that is the surface normal. In Laue it is the surface tangent.
    if (alpha) {
        const zero = laue ? [145,76] : [103,34];
        const start = laue ? [135,76] : [103,44];
        const end = [103+32*s,76-32*c];
        svg += stroke(line([[103,76],zero]),'#435f78',1.3,'stroke-dasharray="3 2"') +
            stroke(`M${start}A32 32 0 0 ${alpha > 0 ? 1 : 0} ${end}`,blue,1.6);
    }
    const labelLeft = laue ? Math.cos(incident) <= 0 : alpha <= 0;
    svg += text(labelLeft ? 12 : 202,17,`α = ${signed(alpha)}°`,
        `fill="${blue}" text-anchor="${labelLeft ? 'start' : 'end'}"`);
    svg += normal([103,76],[103+54*s,76-54*c]);
    const side = alpha < 0 ? -1 : 1;
    svg += text(103+52*s+12*c*side,80-52*c+12*s*side,'H',
        center+` font-style="italic" fill="${blue}" stroke="#f3f7f9" stroke-width="2" paint-order="stroke"`);
    const hkl = cut.hkl.map(signed).join(cut.hkl.every(v => v >= 0 && v < 10) ? '' : ' ');
    svg += text(266,17,`${name} (${hkl})`,center+' font-weight="600"');
    return svg + (bent ? curvature(rm,rs) : unitCell(direct,cut) +
        text(266,130,`d = ${cut.d.toFixed(3)} Å`,center));
}

// Plan view uses the paraxial r² spacing. The enlarged local section
// shows one zone and gap per period, with the optional support below.
export function zoneSketch({aspect, height, order, period, outerWidth, stopRatio = 0,
                            name, substrate, geometry, colors}) {
    const ring = (r,fill) => `<circle cx="60" cy="66" r="${r}" fill="${fill}"/>`;
    const nm = value => `${+value.toPrecision(4)} nm`;
    const p = period ?? 2*outerWidth;
    const gap = substrate ? '#d1dce3' : '#f3f7f9';
    let svg = ring(51,gap);
    for (let i = 10; i > 0; --i) {
        svg += ring(51*Math.sqrt(i/10),colors.zone) + ring(51*Math.sqrt((i-aspect)/10),gap);
    }
    if (stopRatio) svg += ring(51*stopRatio,'#31475b');
    const floor = 79, w = 44*aspect, h = height ? clamp(20*(height/p)**.25,7,30) : 0;
    const top = floor-h;
    svg += stroke('M101 59h10v14h-10Z M111 59L143 44 M111 73L143 91','#57768a',1,'stroke-dasharray="3 2"');
    if (substrate) svg += slab(148,floor,148,11,colors.substrate,'#c0d0db');
    for (let i = 2; h && i >= 0; --i)
        svg += slab(178+44*i-w/2,top,w,h,colors.zone,'#edc873');
    const arrow = (a,b) => stroke(line([a,b]),'#da6329',2,'marker-end="url(#arrow)"');
    svg += arrow([229,5],[229,top-9]);
    const transmit = geometry === 'transmitted';
    const start = transmit ? floor+(substrate ? 13 : 2) : top-9;
    svg += arrow([229,start],[229+(order ? 41*Math.sign(order) : 0), transmit ? 114 : 8]);
    svg += stroke('M178 89v12m0 -6h44m0 -6v12','#597884') + text(200,108,'p',center+' font-style="italic"');
    svg += text(60,135,short(name)+(substrate ? ' / '+short(substrate) : ''),center);
    return svg + text(228,131,`${outerWidth ? 'Rim ' : ''}p = ${nm(p)} · h = ${nm(height)}`,center);
}

// Extrude a cross section towards the upper right, drawing from back to front.
const back = ([x,y]) => [x+14,y-13];
function slab(x, y, width, height, color, surface) {
    const a = [x,y], b = [x+width,y], c = [x+width,y+height];
    const side = [b,back(b),back(c),c];
    return face([a,b,c,[x,y+height]],color) + face(side,color) + face(side,'#122b4744') +
        (surface ? face([a,b,back(b),back(a)],surface) : '');
}

export function plateSketch({colors, coated, multi, rear, top, bottom, substrate}) {
    const left = 32, width = 161, floor = 104;
    const layers = multi ? ['bottom','top','bottom','top','bottom','top'] : coated ? ['bottom'] : [];
    const h = multi ? 4 : 11, start = 52+h*layers.length;
    let svg = slab(left,start,width,floor-start,colors.substrate,layers.length ? null : '#bdcbd6');
    layers.forEach((key,i) => {
        const face = i === layers.length-1 ? (multi ? 'url(#face)' : '#759bc0') : null;
        svg += slab(left,start-(i+1)*h,width,h,colors[key],face);
    });
    const legend = (key,material,y) =>
        `<rect x="219" y="${y-8}" width="9" height="9" rx="1" fill="${colors[key]}"/>` +
        text(234,y,short(material));
    if (multi) svg += legend('top',top,42);
    if (layers.length) svg += legend('bottom',bottom,62);
    svg += legend('substrate',substrate,85);
    svg += stroke(`M18 ${start}h10m-5 0V${floor}m-5 0h10`,'#597884') +
        text(10,(floor+start)/2+4,'d','font-style="italic"');
    const arrow = 'marker-end="url(#arrow)"';
    const inside = [[76,45],[122,floor]];
    const step = (floor-start)*46/(floor-45);
    if (rear && layers.length) inside.push([122+step,start],[122+2*step,floor]);
    svg += stroke(line(inside),'#fff',3.4) +
        stroke(line(inside),'#da6329',1.8,'stroke-dasharray="4 3"') +
        stroke('M52 5L76 45','#da6329',2.3,arrow) +
        stroke('M122 104l21 35','#da6329',2.3,arrow);
    if (rear && layers.length) svg += stroke(`M${122+2*step} 104l18 30`,'#da6329',1.5,arrow);
    return svg;
}

export function gratingSketch({optic, density, order, aspect, depth, blaze, antiblaze,
                               pairs, topWidth, bottomWidth, materials, colors,
                               preset, geometry, base}) {
    const stacked = optic === 'mlGrating', blazed = optic === 'blazed';
    const profile = stacked && stackProfile({preset,depth,pairs,
        top:{width:topWidth},bottom:{width:bottomWidth}});
    const full = !blazed && aspect === 1;
    const p = 57, left = 24, floor = 102, substrate = colors.substrate;
    const period = 1e6/density; // nm
    const front = Math.tan(blaze*rad), rear = Math.tan(antiblaze*rad);
    const fraction = blazed ? rear/(front+rear) : aspect;
    const height = stacked ? profile.relief+profile.height : blazed ? period*fraction*front : depth;
    const h = stacked ? 48 : clamp(31*Math.pow(height/period/.02,.22),13,42);
    const y = floor-h;
    const baseHeight = stacked && base === 0 ? 0 : 18;
    let svg = baseHeight ? slab(left,floor,3*p,baseHeight,substrate,'#c0d0db') : '';
    // Compress tall stacks in whole periods, keeping the relative facet
    // offset (in particular the half-period shift of a checkerboard).
    const repeats = Math.min(5,pairs);
    function bilayers(x, w, start, pitch) {
        const top = pitch*topWidth/(topWidth+bottomWidth);
        for (let j = repeats-1; j >= 0; j--) {
            const row = start+j*pitch;
            svg += slab(x,row+top,w,pitch-top,colors.bottom) +
                slab(x,row,w,top,colors.top,j === 0 ? 'url(#face)' : null);
        }
    }
    // The extrusion points up and right. Paint left to right so the next
    // column covers the buried part of its neighbour's right wall.
    for (let i = 0; i < (full ? 1 : 3); i++) {
        const x = left+i*p, w = full ? 3*p : fraction*p;
        if (blazed) {
            const a = [x,floor], crest = [x+w,y], b = [x+p,floor];
            svg += face([crest,b,back(b),back(crest)],'#536f89') +
                face([a,crest,back(crest),back(a)],'url(#face)') + face([a,crest,b],substrate);
        } else if (stacked) {
            const offset = profile.relief/profile.period;
            const shown = offset >= pairs ? repeats+Math.min(1,offset-pairs) :
                Math.min(repeats-1,Math.floor(offset))+offset%1;
            const pitch = h/(repeats+shown);
            if (shown) svg += slab(x,floor-shown*pitch,w,shown*pitch,substrate);
            bilayers(x,w,y,pitch);
            if (profile.coated && !full) bilayers(x+w,p-w,floor-repeats*pitch,pitch);
        } else {
            svg += slab(x,y,w,h,substrate,'#b9ced9');
        }
    }
    const x = left+p+fraction*p*(blazed ? 1 : .5)+7;
    const z = y-6.5;
    const run = Math.min(68,206-x);
    const transmit = geometry === 'transmitted';
    if (transmit || (full && order !== 0)) {
        const arrow = (a,b) => stroke(line([a,b]),'#da6329',2.3,'marker-end="url(#arrow)"');
        svg += arrow([x-82,z-35],[x,z]);
        if (!full || !order) svg += arrow([x+12,floor+baseHeight],[x+run,136-3*Math.sign(order)]);
    } else svg += beams([x-82,z-35],[x,z],[x+run,z-run*(.43-.16*Math.sign(order))]);
    if (!full || stacked) svg += stroke(`M12 ${y}h9m-5 0V${floor}m-4 0h9`,'#597884') +
        text(5,(floor+y)/2+4,'h','font-style="italic"');
    svg += stroke(`M${left} 124v12m0 -6h${p}m0 -6v12`,'#597884') +
        text(left+p/2,141,'p',center+' font-style="italic"');
    const nm = v => +(v >= 1000 ? v/1000 : v).toPrecision(4)+(v >= 1000 ? ' µm' : ' nm');
    const legend = (key,y) => `<rect x="220" y="${y-8}" width="8" height="8" rx="1" fill="${colors[key]}"/>` +
        text(234,y,short(materials[key]));
    if (stacked) {
        svg += legend('top',23)+legend('bottom',41)+legend('substrate',59) +
            text(220,82,`${pairs} ${pairs === 1 ? 'pair' : 'pairs'}`);
    } else {
        svg += legend('substrate',35);
        if (blazed) svg += text(220,60,`Blaze  ${+blaze.toPrecision(6)}°`)+
            text(220,79,`Back  ${+antiblaze.toPrecision(6)}°`);
        else svg += text(220,63,`Land  ${+(100*aspect).toPrecision(6)}%`);
    }
    return svg + text(220,103,`p = ${nm(period)}`) +
        (full && !stacked ? '' : text(220,122,`h = ${nm(height)}`));
}
