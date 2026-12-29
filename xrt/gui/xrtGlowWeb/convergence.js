// Convergence is measured on unfiltered intensities, before color selection and smoothing.
// Each map has 256 tiles of 16 x 16 bins irrespective of its aspect ratio.
const tilesEnd=7+256;
export const summaryWords=tilesEnd+4;
const minInterval=16384;
const minHits=32768;
const hitsPerBin=8;
const tolerance=.06;

export function convergence(line) {
    const maps=Array.from({length:line.count+2},(_,k)=>({
        skip:line.nodes[k]?.kind==='skip', hits:0, largestTile:0, goal:minHits, progress:0,
        stop:0, previous:null, stable:0, distance:null
    }));

    function observe(k,summary,rays,hold=false) {
        const m=maps[k];
        const values=new Float32Array(summary.buffer,summary.byteOffset,summaryWords);
        m.visiblePower=values[5];
        m.visibleEffective=values[6];
        if(m.stop || m.skip) return;
        const tiles=values.subarray(7,tilesEnd);
        m.largestTile=summary[1];
        m.hits=summary[2];
        m.power=values[3];
        m.effective=values[4];
        m.goal=Math.max(minHits,summary[0]*hitsPerBin);

        // Compare the new independent interval with the earlier distribution.
        // Two neighboring cumulative images can look stable even with no new hits.
        const old=m.previous?.power??0;
        const added=m.power-old;
        const before=m.previous?.effective??0;
        if(added>0 && m.effective-before>=Math.max(minInterval,before/4)) {
            if(old) {
                const previous=m.previous.tiles;
                let delta=0;
                for(let i=0;i<tiles.length;i++)
                    delta+=Math.abs((tiles[i]-previous[i])/added-previous[i]/old);
                m.distance=delta/2;
                m.stable=m.distance<=tolerance?m.stable+1:0;
            }
            m.previous={power:m.power,effective:m.effective,tiles:tiles.slice()};
        }
        if(!hold && m.effective>=m.goal && m.stable>=2) {
            m.stop=rays;
            m.previous=null;
        }
        m.progress=m.stop?1:Math.min(m.effective/m.goal,.8+.1*m.stable);
    }
    return {maps,observe,get done(){return maps.every(m=>m.skip || m.stop);}};
}
