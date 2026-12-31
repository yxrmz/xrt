// Profiles use the native axis order and linear intensity. The first three
// components are accumulated ray RGB and the fourth is intensity.
export function waveProfiles({nx,ny,intensity,detector}) {
    const x=new Float64Array(4*nx),y=new Float64Array(4*ny);
    // Wave fields include their endpoints. Detector samples are whole pixels.
    for(let j=0;j<ny;j++) for(let i=0;i<nx;i++) {
        const v=intensity[j*nx+i];
        x[4*i+3]+=!detector && (j===0||j===ny-1)?v/2:v;
        y[4*j+3]+=!detector && (i===0||i===nx-1)?v/2:v;
    }
    return [x,y];
}

// Work in bin indices until the final conversion. Subtracting two large
// absolute energy moments would lose precision for narrow passbands.
export function spectrumStats(bins,[lo,hi],lineEnergy) {
    if(!bins) return null;
    let total=0,moment=0,peak=0;
    for(let i=0;i<bins.length;i++) {
        total+=bins[i];
        moment+=i*bins[i];
        peak=Math.max(peak,bins[i]);
    }
    if(!total) return null;
    const step=(hi-lo)/bins.length;
    const mean=moment/total;
    const variance=peak===total?0:bins.reduce((sum,w,i)=>sum+w*(i-mean)**2,0)/total;
    const center=lineEnergy??lo+(mean+.5)*step;
    const rms=Math.sqrt(variance)*step;
    const half=variance>0?halfWidth(bins,peak):null;
    return {center,rms,half,peak,step,fwhm:half?(half[1]-half[0])*step:null};
}

export function drawSpectrum(ctx,bins,gradient,stats) {
    ctx.fillStyle=getComputedStyle(document.documentElement).getPropertyValue('--zero');
    ctx.fillRect(2,18,296,38);
    if(!stats) return;
    const {peak,half}=stats;
    ctx.fillStyle=gradient;
    for(let i=0;i<bins.length;i++) {
        const x=Math.round(i*592/bins.length)/2,end=Math.round((i+1)*592/bins.length)/2;
        if(bins[i]) ctx.fillRect(2+x,56,end-x,-Math.max(1,36*bins[i]/peak));
    }
    if(half) markWidth(ctx,half.map(i=>2+(i+.5)*296/bins.length),38);
}

// Interpolate the outer half-height crossings. A profile cut off above
// half maximum has no measurable full width in the acquisition window.
function halfWidth(bins,peak,stride=1) {
    const n=bins.length/stride,half=peak/2,at=i=>bins[(i+1)*stride-1];
    if(!peak || at(0)>=half || at(n-1)>=half) return null;
    function crossing(i,step) {
        while(at(i+step)<half) i+=step;
        return i+step*(half-at(i))/(at(i+step)-at(i));
    }
    return [crossing(0,1),crossing(n-1,-1)];
}

function markWidth(ctx,[a,b],y) {
    const white=document.documentElement.dataset.histograms==='white';
    ctx.beginPath();
    ctx.moveTo(a,y);ctx.lineTo(b,y);
    for(const x of [a,b]) {ctx.moveTo(x,y-4);ctx.lineTo(x,y+4);}
    ctx.strokeStyle=white?'#fffa':'#091524ab';
    ctx.lineWidth=3;ctx.stroke();
    ctx.strokeStyle=white?'#163757':'#f2f7ff';
    ctx.lineWidth=1;ctx.stroke();
}

function drawStrip(ctx,bins,axis,length,thickness,ticks,options) {
    const {style,grid,key,wave,detector}=options;
    const white=document.documentElement.dataset.histograms==='white';
    ctx.fillStyle=style.getPropertyValue('--zero');
    ctx.fillRect(0,0,length,thickness);
    ctx.strokeStyle=style.getPropertyValue('--rule');
    ctx.strokeRect(0,0,length,thickness);
    if(!bins) return;
    const count=bins.length/4,step=axis.span/(wave && !detector?count-1:count);
    const [start,end]=axis.range;
    const pitch=length*step/(end-start);
    const origin=length*(axis.center-start)/(end-start)-pitch*(count-1)/2;
    const center=i=>origin+pitch*i;
    let peak=0;
    for(let j=3;j<bins.length;j+=4) peak=Math.max(peak,bins[j]);
    if(!peak) return;
    ctx.save();
    ctx.beginPath();ctx.rect(0,0,length,thickness);ctx.clip();
    const height=thickness-3;
    const edge=white?'#163757':'#f2f7ff';
    const ramp=ctx.createLinearGradient(0,0,0,height);
    const colors=['#262e82','#1473e0','#0acfe0','#61f087','#fae83d','#ff7d1c','#fa2117'];
    colors.forEach((c,i)=>ramp.addColorStop(i/(colors.length-1),c));
    // Round adjacent edges in device pixels to avoid hairline gaps.
    const m=ctx.getTransform(),dpr=Math.hypot(m.a,m.b);
    const pixel=v=>Math.round(v*dpr)/dpr;
    for(let i=0;i<count;i++) {
        const j=i*4,v=bins[j+3];
        if(!v) continue;
        const x=center(i),w=Math.abs(pitch);
        if(x+w<0 || x-w>length) continue;
        const left=pixel(x-w/2),width=Math.max(1/dpr,pixel(x+w/2)-left);
        const h=Math.max(.75,height*v/peak);
        if(key) {
            const r=bins[j]/v,g=bins[j+1]/v,b=bins[j+2]/v;
            const offset=white?1-Math.min(r,g,b)-Math.max(r,g,b):0;
            ctx.fillStyle='rgb('+255*(r+offset)+' '+255*(g+offset)+' '+255*(b+offset)+')';
            ctx.globalAlpha=.26+.74*v/peak;
        } else ctx.fillStyle=ramp;
        ctx.fillRect(left,0,width,h);
        ctx.globalAlpha=.75;
        ctx.fillStyle=edge;
        ctx.fillRect(left,h-1,width,1);
        ctx.globalAlpha=1;
    }
    if(grid) {
        ctx.fillStyle=white?'#12345638':'#d9f1ff38';
        for(const {pos} of ticks) ctx.fillRect(pos*length,0,1,thickness);
    }
    const half=halfWidth(bins,peak,4);
    if(half) markWidth(ctx,half.map(center),height/2);
    ctx.restore();
    if(half) return (half[1]-half[0])*step*axis.factor;
}

export function drawProfiles(ctx,profiles,axes,options) {
    const {width,height,profile,gap,xt,yt,style}=options;
    const widths=axes.map((a,i)=>{
        ctx.save();
        if(i) ctx.transform(0,-1,1,0,width+gap,height);
        else ctx.transform(1,0,0,-1,0,-gap);
        const value=drawStrip(ctx,profiles?.[a.index],a,i?height:width,profile,i?yt:xt,options);
        ctx.restore();
        return value;
    });
    if(profile<65 || !profiles) return;
    ctx.save();
    const x=width+gap+profile/2,y=-gap-profile/2;
    ctx.textAlign='center';ctx.textBaseline='middle';
    ctx.fillStyle=style.getPropertyValue('--muted');
    ctx.font='11px "Segoe UI", system-ui, sans-serif';
    ctx.fillText('FWHM',x,y-19);
    ctx.fillStyle=style.getPropertyValue('--ink');
    ctx.font='600 12px "Segoe UI", system-ui, sans-serif';
    axes.forEach((a,i)=>{
        const text=widths[i]?+widths[i].toPrecision(4)+' '+a.unit:'—';
        ctx.fillText(a.name+'  '+text,x,y+1+17*i,profile-2);
    });
    ctx.restore();
}
