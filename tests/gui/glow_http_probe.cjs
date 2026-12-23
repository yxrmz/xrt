// A Node client and an isolated Chrome tab communicate only through the
// loopback launcher. Same commands and units apply to the static page API.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const base=process.argv[2];

async function call(path,body,status=200) {
    const response=await fetch(base+'api/'+path,body?{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
    }:{});
    const result=await response.json();
    assert.equal(response.status,status,JSON.stringify(result).slice(0,200));
    return result;
}
const submit=async message=>(await call('commands',message,202)).id;
const complete=async(id,status='complete')=>{
    const reply=await call('results?id='+id+'&wait=10');
    assert.equal(reply.id,id);
    assert.equal(reply.status,status,reply.error);
    return reply.result;
};
const send=async message=>complete(await submit(message));
const modify=(uuid,kwargs,object_type='oe')=>({command:'modify',object_type,uuid,kwargs});
const measure={command:'run_once',object_type:'beamline',kwargs:{rays:65536,histogram:true}};
const mirror=state=>state.elements.find(e=>e.uuid==='mirror');
async function waitState(ready) {
    const deadline=Date.now()+5000;
    do {
        const response=await fetch(base+'api/beamline');
        const state=await response.json();
        if(response.ok && ready(state)) return state;
        await new Promise(resolve=>setTimeout(resolve,50));
    } while(Date.now()<deadline);
    throw Error('HTTP beamline state did not catch up');
}
async function test(browser) {
    const tab=await browser.newPage();
    const errors=[];
    tab.on('pageerror',e=>errors.push(e.message));
    await tab.goto(base+'#glow_toroid.xml');
    if(!await tab.evaluate(async()=>!!(await navigator.gpu?.requestAdapter()))) return 'no WebGPU';
    await tab.waitForFunction(()=>document.querySelector('#connection')?.textContent==='HTTP connected');
    const initial=await waitState(state=>state.scene==='glow_toroid.xml');
    assert.equal(mirror(initial).properties.pitch.unit,'rad');
    assert.equal(mirror(initial).properties.R.value,1473690);
    assert.equal(initial.scene,'glow_toroid.xml');
    const events=await fetch(base+'api/events',{signal:AbortSignal.timeout(5000)});
    assert.match(events.headers.get('Content-Type'),/text\/event-stream/);
    const reader=events.body.getReader();
    const firstEvent=await reader.read();
    assert.match(new TextDecoder().decode(firstEvent.value),/^event: update/);
    await reader.cancel();
    await send({command:'auto_update',kwargs:{value:0}});
    const preset=await send(modify('mirror',{pitch:.0031,R:1500000}));
    assert.ok(preset.staged);
    assert.equal(await tab.inputValue('#pitch'),'3.1');
    assert.equal(await tab.inputValue('#meridional'),'1500');
    await complete(await submit(modify('mirror',{pitch:.004,unknown:0})),'error');
    assert.equal((await call('beamline')).revision,preset.revision);
    assert.equal(await tab.inputValue('#pitch'),'3.1');
    await complete(await submit(modify('slit',{'blades.left':.2,'blades.right':-.2})),'error');
    await complete(await submit(modify('screen',{'center.z':1})),'error');
    const first=await submit(measure);
    const change=await submit(modify('slit',{'blades.left':-.05,'blades.right':.05}));
    const last=await submit({command:'run_once',kwargs:{rays:65536}});
    const wide=await complete(first);
    await complete(change);
    const narrow=await complete(last);
    assert.equal(wide.rays,65536);
    assert.equal(narrow.rays,65536);
    assert.ok(wide.revision<narrow.revision);
    assert.ok(narrow.screen.flux<wide.screen.flux/2);
    const hist=wide.histogram;
    assert.equal(hist.width*hist.height,65536);
    assert.equal(hist.intensity.length,hist.width*hist.height);
    assert.ok(hist.intensity.some(x=>x>0));
    assert.equal((await call('results')).revision,narrow.revision);
    const display=await send(modify('mirror',{surface:false,axes:true},'scene'));
    assert.equal(display.revision,narrow.revision);
    await tab.waitForSelector('#localAxes',{state:'visible',timeout:3000});
    assert.ok(!await tab.isChecked('[data-element=mirror] [data-layer=surface]'));
    await send({command:'auto_update',kwargs:{value:1}});
    const updated=await send(modify('mirror',{pitch:.0033}));
    assert.equal(updated.rays,16384);
    await send({command:'reset'});
    assert.equal(await tab.inputValue('#pitch'),'3');
    assert.equal(await tab.inputValue('#width'),'1.5');
    assert.equal(mirror(await call('beamline')).scene.surface,true);
    await tab.selectOption('#scene','BioXAS_Main.xml');
    const next=await waitState(state=>state.scene==='BioXAS_Main.xml');
    assert.deepEqual(next.elements.map(e=>e.uuid),
        await tab.locator('#elements details').evaluateAll(nodes=>nodes.map(n=>n.dataset.element)));
    assert.equal(await tab.textContent('#libraryMessage'),'');
    const bio=await send(modify('SSRL_DCM',{'bragg.energy':8001}));
    assert.equal(bio.screen.name,'Sample');
    assert.equal(await tab.inputValue('[data-path="bragg.energy"]'),'8001');
    await tab.locator('[data-element=SSRL_DCM] summary').click();
    await tab.fill('[data-path="bragg.energy"]','8000');
    await tab.press('[data-path="bragg.energy"]','Enter');
    await waitState(state=>state.elements.find(e=>e.uuid==='SSRL_DCM')
        .properties['bragg.energy'].value===8000);
    assert.deepEqual(errors,[]);
    return 'ok';
}
(async()=>{
    const browser=await chromium.launch({channel:'chrome',headless:true});
    try {console.log(await test(browser));}
    finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
