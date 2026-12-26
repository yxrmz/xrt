import {createScreen} from './screen.js';

// Resample the (possibly skew) FFT lattice only for display. The moments
// and the projection always use all the original detector samples.
function raster(spot,bounds,w,h,palette,log) {
    const {width,height,a,b,c,d,det,intensity,peak}=spot;
    const [left,right,low,high]=bounds;
    const pixels=new Uint8ClampedArray(w*h*4);
    for(let j=0;j<h;j++) {
        const m=high-(high-low)*(j+.5)/h;
        for(let i=0;i<w;i++) {
            const s=left+(right-left)*(i+.5)/w;
            const x=width/2+(d*s-b*m)/det,y=height/2+(a*m-c*s)/det;
            const l=Math.floor(x),r=Math.floor(y),k=l+r*width;
            const u=x-l,v=y-r;
            let f=0;
            if(l>=0 && l<width-1 && r>=0 && r<height-1) {
                f=((1-v)*((1-u)*intensity[k]+u*intensity[k+1])+
                    v*((1-u)*intensity[k+width]+u*intensity[k+width+1]))/peak;
            }
            const p=4*(j*w+i),t=4*Math.round(255*(log?Math.max(0,1+Math.log10(f)*.25):f));
            pixels[p]=palette[t];pixels[p+1]=palette[t+1];pixels[p+2]=palette[t+2];pixels[p+3]=255;
        }
    }
    return pixels;
}

function projection(spot) {
    const {width,height,a,b,intensity}=spot;
    const step=Math.hypot(a,b);
    const mid=Math.ceil((width*Math.abs(a)+height*Math.abs(b))/(2*step));
    const bins=new Float64Array(2*mid+2);
    for(let j=0;j<height;j++)for(let i=0;i<width;i++) {
        const x=mid+(a*(i-width/2)+b*(j-height/2))/step;
        const l=Math.floor(x),u=x-l,value=intensity[j*width+i];
        bins[l]+=(1-u)*value;
        bins[l+1]+=u*value;
    }
    return {bins,step,mid,peak:Math.max(...bins)};
}

function plot(canvas,spot,span,full,log,palette) {
    const ratio=Math.min(2,window.devicePixelRatio||1);
    const W=canvas.clientWidth,H=canvas.clientHeight;
    canvas.width=Math.round(W*ratio);canvas.height=Math.round(H*ratio);
    const ctx=canvas.getContext('2d');
    ctx.scale(ratio,ratio);
    ctx.font='12px "Segoe UI",sans-serif';
    ctx.fillStyle='#425d72';
    const x=54,y=12,w=W-x-48,h=H-154;
    if(w<1 || h<1)return;
    const {s,m,bounds,profile}=spot;
    const [l,r,lo,hi]=bounds;
    // Keep the scale fixed while moving through the focus. Full field
    // includes faint satellite lobes and expands with the illuminated area.
    const pitch=full?Math.max((r-l)/w,(hi-lo)/h)*1.05:span/Math.min(w,h);
    const S=full?(l+r)/2:s, M=full?(lo+hi)/2:m;
    const left=S-w*pitch/2,top=M+h*pitch/2;
    const rw=Math.round(w*ratio),rh=Math.round(h*ratio);
    const rgba=raster(spot,[left,left+w*pitch,top-h*pitch,top],rw,rh,palette,log);
    ctx.putImageData(new ImageData(rgba,rw,rh),Math.round(x*ratio),Math.round(y*ratio));
    const bottom=y+h;
    ctx.textBaseline='middle';
    ctx.textAlign='right';
    const tick=v=>String(+v.toFixed(pitch*Math.min(w,h)<12?2:1));
    for(let i=0;i<=4;i++)ctx.fillText(tick(top-m-i*h*pitch/4),x-6,y+i*h/4);
    ctx.save();ctx.translate(11,y+h/2);ctx.rotate(-Math.PI/2);
    ctx.textAlign='center';ctx.fillText('Meridional (µm)',0,0);ctx.restore();
    for(let i=0;i<256;i++) {
        ctx.fillStyle='rgb('+palette.slice(4*i,4*i+3).join(',')+')';
        ctx.fillRect(x+w+6,bottom-h*(i+1)/256,8,h/256+1);
    }
    ctx.fillStyle='#425d72';
    ctx.textAlign='left';
    const levels=log?['1','10⁻¹','10⁻²','10⁻³','10⁻⁴']:['1','.75','.5','.25','0'];
    levels.forEach((t,i)=>ctx.fillText(t,x+w+17,y+h*i/4));
    ctx.textAlign='center';
    for(let i=0;i<=4;i++)ctx.fillText(tick(left-s+i*w*pitch/4),x+w*i/4,bottom+13);
    ctx.fillText('Sagittal (µm)',x+w/2,bottom+33);

    // Integrate over the full meridional dimension, even in the close-up.
    const {bins,mid,step,peak}=profile;
    const base=H-15,range=62;
    ctx.textAlign='left';
    ctx.fillText('Sagittal projection',x,base-range-14);
    ctx.textAlign='right';
    for(const f of [0,.5,1]) {
        ctx.fillText(f,x-6,base-range*f);
        ctx.fillStyle='#e0e8ef';ctx.fillRect(x,base-range*f,w,1);ctx.fillStyle='#425d72';
    }
    ctx.beginPath();
    for(let i=0;i<=w;i++) {
        const t=mid+(left+i*pitch)/step,j=Math.floor(t);
        const value=((bins[j]||0)*(1-(t-j))+(bins[j+1]||0)*(t-j))/peak;
        ctx.lineTo(x+i,base-range*value);
    }
    ctx.strokeStyle='#087c77';ctx.lineWidth=2;ctx.stroke();
    ctx.lineTo(x+w,base);ctx.lineTo(x,base);ctx.closePath();
    ctx.fillStyle='rgba(8,124,119,.12)';ctx.fill();
}

export function observationScreen($,device,roots,palettes,redraw) {
    const canvas=$('spot'),palette=palettes.inferno||palettes.magma||palettes.turbo;
    let propagate,busy=false,last,painted;
    function message(text,warn=false) {
        $('spotNote').textContent=text;
        $('spotNote').classList.toggle('warn',warn);
    }
    async function move(m,metres) {
        busy=true;
        try {
            propagate ??= await createScreen(device,roots);
            const spot=await propagate(m,m.frame,m.exit,metres);
            spot.profile=projection(spot);
            // Keep a visible detector in the cutaway even at a line focus.
            // Enlarge it if needed to include the dim branch of a fan.
            const half=9*Math.max(m.sigma,m.sigmaT);
            const [l,r,lo,hi]=spot.bounds;
            spot.plane=[Math.min(-half,l),Math.max(half,r),Math.min(-half,lo),Math.max(half,hi)];
            spot.pixels=raster(spot,spot.plane,256,256,palette,true);
            last={field:m.exit,metres,spot};
        } catch(e) {
            last={field:m.exit,metres,error:e.message};
        } finally {
            busy=false;
            redraw();
        }
    }
    return (m,metres)=>{
        // Single flight. The next animation frame uses the latest distance,
        // regardless of how many slider events arrived during the readback.
        const current=m.exit && last?.field===m.exit;
        if(m.frame && !busy && (!current || last.metres!==metres))move(m,metres);
        const spot=current && last.spot;
        if(!spot) {
            canvas.hidden=true;
            $('screenPosition').textContent='Fresnel screen';
            for(const id of ['sigmaS','sigmaM','spotPeak'])$(id).textContent='—';
            const error=current?last.error:m.exit && !m.frame?'No propagating exit carrier':'';
            message(error||'Propagating…',Boolean(error));
            return null;
        }
        canvas.hidden=false;
        const full=$('fullSpot').checked,log=$('spotLog').checked;
        const key=[canvas.clientWidth,canvas.clientHeight,full,log].join();
        if(painted!==spot || spot.key!==key) {
            $('screenPosition').textContent=spot.metres.toFixed(2)+' m from exit';
            $('sigmaS').textContent=spot.sigmaS.toFixed(2)+' µm';
            $('sigmaM').textContent=spot.sigmaM.toFixed(2)+' µm';
            $('spotPeak').textContent=spot.peak.toPrecision(4);
            const warning=m.undersampled?'Undersampled exit field · Spot widths unreliable':spot.warning;
            message(warning||'Offsets from centroid · RMS widths over the full field',!!warning);
            plot(canvas,spot,6*Math.max(m.sigma,m.sigmaT),full,log,palette);
            painted=spot;spot.key=key;
        }
        return spot;
    };
}
