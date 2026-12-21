import {tickStep} from './plot.js';
import {colors} from './palette.js';

const pretty = n => String(+n.toPrecision(4));
export function fieldPlot(ui) {
    const canvas = ui('fieldCanvas'), ctx = canvas.getContext('2d');
    const raster = document.createElement('canvas');
    let field, bounds, min, max, palette;

    function paint(data) {
        field = data;
        const {values,z,kind} = data;
        min = 0;
        max = -Infinity;
        for (const v of values) {
            min = Math.min(min,v);
            max = Math.max(max,v);
        }
        if (kind==='Phase') { min = -Math.PI; max = Math.PI; }
        if (max<=min) max = min+1;
        palette = colors({colormap:ui('fieldColors').value});
        raster.width = values.length/z.length;
        raster.height = z.length;
        const tile = raster.getContext('2d');
        const pixels = tile.createImageData(raster.width,raster.height);
        const rgba = new Uint32Array(pixels.data.buffer), lut = new Uint32Array(palette.buffer);
        for (let i=0; i<values.length; i++)
            rgba[i] = lut[Math.max(0,Math.min(255,Math.round(255*(values[i]-min)/(max-min))))];
        tile.putImageData(pixels,0,0);
        canvas.setAttribute('aria-label',`${data.label} by depth in nm, ranging from ${pretty(min)} to ${pretty(max)}`);
        ui('fieldValue').textContent = '';
        draw();
    }
    function draw() {
        const w = canvas.clientWidth, h = canvas.clientHeight;
        if (!w || !h || !field) return;
        const {lo,hi,edges,width,periods=1,label} = field;
        const ratio = window.devicePixelRatio || 1;
        canvas.width = Math.round(w*ratio);
        canvas.height = Math.round(h*ratio);
        ctx.setTransform(ratio,0,0,ratio,0,0);
        ctx.font = '12px "Segoe UI", sans-serif';
        ctx.fillStyle = '#476072';
        const left = w<450 ? 64 : 78, right = w-(w<450 ? 84 : 99);
        const top = 24, bottom = h-(width ? 44 : 10), span = right-left;
        bounds = {left,right,top,bottom};
        const xp = t => left+span*t, yp = z => top+(bottom-top)*(z-lo)/(hi-lo);
        ctx.textAlign = 'right';
        ctx.fillText(label,w-2,14);
        ctx.textAlign = 'left';
        ctx.fillText('Depth (nm)',0,14);
        ctx.imageSmoothingEnabled = false;
        const tileWidth = span/periods;
        for (let j=0; j<periods; j++) {
            const start = Math.round(left+j*tileWidth);
            ctx.drawImage(raster,start,top,Math.round(left+(j+1)*tileWidth)-start,bottom-top);
        }
        if (ui('fieldEdges').checked) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(left,top,span,bottom-top);
            ctx.clip();
            ctx.beginPath();
            for (let j=0; j<periods; j++) for (const [a,z,b,end] of edges) {
                if (end<lo || z>hi) continue;
                ctx.moveTo(xp((j+a)/periods),yp(z));
                ctx.lineTo(xp((j+b)/periods),yp(end));
            }
            // Let the field remain visible through closely spaced bilayers.
            const dense = edges.length>(bottom-top)/5;
            ctx.strokeStyle = dense ? '#16293438' : '#16293488';
            ctx.lineWidth = 1.6;
            ctx.stroke();
            ctx.strokeStyle = dense ? '#ffffff55' : '#ffffffbb';
            ctx.lineWidth = .8;
            ctx.stroke();
            ctx.restore();
        }
        ctx.textAlign = 'right';
        const step = tickStep(hi-lo,(bottom-top)/42);
        const first = Math.ceil(lo/step-1e-9);
        for (let i=0; i<32 && (first+i)*step<=hi+step*1e-9; i++) {
            const v = (first+i)*step;
            ctx.fillText(pretty(v),left-7,yp(v)+4,left-8);
        }
        if (width) {
            ctx.textAlign = 'center';
            const dx = tickStep(width,Math.max(2,span/73));
            for (let i=0; i*dx<=width+dx*1e-9; i++)
                ctx.fillText(pretty(i*dx),xp(i*dx/width),bottom+16);
            ctx.fillText(field.periods ? 'Position along period (nm)' : 'Position within lattice spacing (x/d)',
                         xp(.5),h-5,span+48);
        }
        for (let i=0; i<256; i++) {
            ctx.fillStyle = `rgb(${palette[4*i]},${palette[4*i+1]},${palette[4*i+2]})`;
            ctx.fillRect(right+14,bottom-(i+1)*(bottom-top)/256,12,(bottom-top)/256+1);
        }
        ctx.textAlign = 'left';
        ctx.fillStyle = '#476072';
        for (let j=0; j<=4; j++) ctx.fillText(pretty(max-(max-min)*j/4),
            right+31,top+(bottom-top)*j/4+4,w-right-31);
    }
    canvas.onpointermove = canvas.onpointerdown = event => {
        if (!bounds) return;
        const {left,right,top,bottom} = bounds;
        const x = (event.offsetX-left)/(right-left), y = (event.offsetY-top)/(bottom-top);
        if (!(x>=0 && x<1 && y>=0 && y<1)) { ui('fieldValue').textContent = ''; return; }
        const row = Math.floor(y*raster.height);
        const col = Math.floor(x*(field.periods ?? 1)*raster.width);
        const v = field.values[row*raster.width+col%raster.width];
        const position = field.width ? `${pretty((col+.5)*field.width/(field.periods ?? 1)/raster.width)}${field.periods ? ' nm' : ' x/d'} · ` : '';
        ui('fieldValue').textContent = `${position}z = ${pretty(field.z[row])} nm · ${v.toPrecision(6)}`;
    };
    canvas.onpointerleave = () => { ui('fieldValue').textContent = ''; };
    new ResizeObserver(draw).observe(canvas);
    ui('fieldColors').onchange = () => { if (field) paint(field); };
    ui('fieldEdges').onchange = draw;
    return paint;
}
