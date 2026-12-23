// Only the Python launcher injects the marker. Static builds never request
// /api or contact the reader's loopback interface.
export function connect(api) {
    const marker=document.querySelector('meta[name="webglow-api"]');
    if(!marker || window.top!==window) return ()=>{};
    const base=marker.content;
    const badge=document.createElement('small');
    badge.id='connection';
    document.getElementById('reset').before(badge);
    let viewer,stream,timer,pending=Promise.resolve();
    function status(label,detail) {
        badge.textContent=label;
        badge.title=detail;
    }
    function publish(reply) {
        clearTimeout(timer);
        timer=null;
        if(!viewer) return;
        const session=viewer;
        const body=JSON.stringify({viewer,beamline:api.beamline(),results:api.results(),reply});
        pending=pending.then(async()=>{
            if(session!==viewer) return;
            const response=await fetch(base+'viewer',{method:'POST',
                headers:{'Content-Type':'application/json'},body});
            if(!response.ok) throw Error('Viewer update failed ('+response.status+')');
        }).catch(error=>{
            if(session===viewer) {
                close();
                status('HTTP offline',error.message+' · Reload to reconnect');
            }
        });
    }
    function close() {
        clearTimeout(timer);
        timer=null;
        stream.close();
        if(viewer) {
            fetch(base+'viewer',{method:'POST',keepalive:true,headers:{'Content-Type':'application/json'},
                body:JSON.stringify({viewer,disconnect:true})}).catch(()=>{});
            viewer=null;
        }
    }
    function open() {
        status('HTTP…','Connecting to the local command queue');
        stream=new EventSource(base+'stream');
        stream.addEventListener('occupied',()=>{
            stream.close();
            status('Local only','Another tab is handling commands on this port. Reload after closing it.');
        });
        stream.addEventListener('connected',event=>{
            viewer=JSON.parse(event.data).viewer;
            status('HTTP connected','Commands on '+location.origin+base+'commands control this tab');
            publish();
        });
        stream.addEventListener('command',async event=>{
            const session=viewer;
            const {id,message,scene}=JSON.parse(event.data);
            try {
                if(api.beamline().scene!==scene) throw Error('Scene changed before execution');
                const result=await api.command(message);
                if(session===viewer) publish({id,result});
            } catch(error) {
                if(session===viewer) publish({id,error:error.message});
            }
        });
        stream.onerror=()=>{
            viewer=null;
            status('HTTP offline','Waiting for the local command queue');
        };
    }
    open();
    window.addEventListener('pagehide',close);
    window.addEventListener('pageshow',event=>{if(event.persisted) open();});
    return ()=>{
        if(viewer && !timer) timer=setTimeout(()=>publish(),150);
    };
}
