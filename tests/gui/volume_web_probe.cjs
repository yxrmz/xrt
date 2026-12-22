// Exercise the actual Pages export with the calculator worker and viewer
// running simultaneously. Keep browser requests local to the temporary site.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

async function test(browser) {
    const page=await browser.newPage({viewport:{width:1440,height:960}});
    const root='http://localhost/xrt/', errors=[], assets=[];
    page.setDefaultTimeout(12000);
    page.on('pageerror',e=>errors.push(e.message));
    page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
    await page.route('**/*',route=>{
        const url=route.request().url();
        if(!url.startsWith(root)) { errors.push(url);return route.abort(); }
        const asset=url.slice(root.length)||'index.html';
        assets.push(asset);
        return route.fulfill({path:path.join(process.argv[2],asset)});
    });
    await page.goto(root);
    if(!await page.evaluate(async()=>!!(await navigator.gpu?.requestAdapter())))
        return console.log('no WebGPU');
    const v=id=>page.locator('#volumeHost').locator('#'+id);
    const modes=page.locator('#crystalModes label');
    const wait=(id,fragment)=>page.waitForFunction(([key,s])=>{
        const host=document.getElementById('volumeHost');
        return !host.hidden && host.shadowRoot?.getElementById(key)?.textContent.includes(s);
    },[id,fragment]);
    const set=async(id,value)=>{
        await v(id).fill(value);
        await v(id).press('Tab');
    };
    const inline=()=>page.waitForFunction(()=>document.querySelector('#volumePanel #volumeHost:not([hidden])'));
    const main=id=>page.evaluate(key=>document.getElementById(key).value,id);
    const ready=()=>page.waitForFunction(()=>!document.getElementById('download').disabled);
    const slider=id=>v(id).locator('../..').locator('input[type=range]');
    await ready();
    assert.ok(await page.locator('#showField').isChecked());
    assert.ok(await page.locator('#fieldCanvas').isVisible());
    assert.equal(assets.some(a=>a.endsWith('/viewer.js')),false);
    await page.selectOption('#family','crystal');
    await wait('faceLabel','Entrance face');
    assert.ok(await page.locator('[name=crystalMode][value=volume]').isChecked());
    assert.ok(await slider('asymmetry').isVisible());
    assert.equal(await v('rm').isVisible(),false);
    assert.equal(await v('rs').isVisible(),false);
    assert.ok(+await v('asymmetry').getAttribute('max')<13);
    await set('asymmetry','2');
    await ready();
    assert.equal(await main('asymmetry'),'2');
    await set('asymmetry','0');
    await ready();
    await modes.first().click();
    await page.waitForFunction(()=>document.querySelector('#fieldTime').textContent.includes('ms') &&
        document.querySelector('#subtitle').textContent.includes('Bragg'));
    await modes.last().click();
    assert.equal(await v('sigma').inputValue(),'3');
    assert.equal(await v('palette').inputValue(),'jet');
    assert.ok((await v('curve').getAttribute('d')).length>500);
    await page.locator('#probe').fill('0');
    await wait('location','-80');
    await v('component').selectOption('0');
    await wait('faceLabel','Rear face');
    await page.locator('#fieldLive').uncheck();
    await v('sigma').fill('0');
    assert.match(await v('grid').innerText(),/Gaussian/);
    await v('sigma').press('Tab');
    await wait('grid','Point source');
    await page.locator('#fieldLive').check();
    await v('sigma').fill('3');
    await wait('grid','Gaussian');
    await page.selectOption('#family','bent');
    await page.selectOption('#geometry','Laue reflected');
    await wait('sample','Laue');
    const initialProbe=await main('probe');
    assert.ok(await slider('rm').isVisible());
    assert.ok(await slider('rs').isVisible());
    assert.equal(await v('rm').inputValue(),'0.2');
    assert.equal(await v('rs').inputValue(),'0');
    // Exercise an input event before releasing the range control.
    const drag=async(id,value)=>slider(id).evaluate((el,v)=>{
        el.value=v;
        el.dispatchEvent(new Event('input',{bubbles:true}));
    },value);
    await drag('rm','-250');
    await wait('radii','Rₘ -');
    await ready();
    const gentle=Number(await v('rm').inputValue());
    assert.ok(gentle<-.1 && gentle>-.3);
    assert.equal(Number(await main('rm')),1/gentle);
    await slider('rm').dispatchEvent('change');
    await set('rm','0.2');
    await ready();
    await page.locator('#fieldLive').uncheck();
    await drag('rs','-1000');
    assert.equal(await main('rs'),'inf');
    assert.match(await v('radii').innerText(),/flat/);
    await slider('rs').dispatchEvent('change');
    await wait('radii','-0.05 m');
    await ready();
    assert.equal(await main('rs'),'-0.05');
    await page.locator('#fieldLive').check();
    await set('rs','0');
    await ready();
    await set('asymmetry','3');
    await ready();
    assert.equal(await main('probe'),initialProbe);
    assert.equal(await main('asymmetry'),'3');
    assert.equal(await main('rs'),'inf');
    await v('expand').click();
    assert.equal(await v('asymmetry').inputValue(),'3');
    await set('rm','0');
    await v('back').click();
    await v('invalid').waitFor();
    await v('restore').click();
    assert.equal(await v('rm').inputValue(),'0.2');
    await set('scanX','20');
    await set('fixed','9200');
    await set('rotation','45');
    await set('rs','-0.5');
    await set('asymmetry','4');
    await set('thickness','150');
    await v('pol').selectOption('p');
    await wait('location','9200 eV · Δθ 20');
    await wait('radii','-2 m');
    await v('back').click();
    await inline();
    await wait('location','9200 eV · Δθ 20');
    for(const [id,value] of Object.entries({rotation:'45',rs:'-2',asymmetry:'4',
            fixed:'9200',thickness:'0.15',fieldPol:'p',probe:'450'}))
        assert.equal(await main(id),value,id);
    await modes.first().click();
    await page.waitForFunction(()=>document.getElementById('fieldPosition').textContent.includes('9200'));
    assert.ok(await page.locator('#fieldCanvas').isVisible());
    await modes.last().click();
    await page.locator('label:has([name=mode][value=map])').click();
    await page.fill('#columns','33');
    await page.fill('#rows','29');
    await page.locator('#rows').press('Tab');
    await wait('location','11500 eV · Δθ 20');
    await page.locator('#axes').press('ArrowUp');
    await wait('location','11500 eV · Δθ 30');
    await drag('rm','-1000');
    await wait('radii','-0.05 m');
    assert.equal(await main('rm'),'5');
    await slider('rm').dispatchEvent('change');
    await ready();
    await wait('location','11500 eV · Δθ 30');
    assert.equal(await main('rm'),'-0.05');
    await v('expand').click();
    await set('scanX','8000');
    await set('scanY','-10');
    await page.keyboard.press('Escape');
    await inline();
    await wait('location','8000 eV · Δθ -10');
    await page.locator('#axes').press('ArrowUp');
    await wait('location','8000 eV · Δθ 0');
    // Recomputing the crystal must preserve the exact zoomed grid and probe.
    await page.locator('#axes').hover();
    await page.mouse.wheel(0,-180);
    await page.locator('#unzoom').waitFor();
    await page.waitForFunction(()=>document.getElementById('status').textContent.includes('points'));
    await v('expand').click();
    const minimum=Number(await v('scanX').getAttribute('min'));
    assert.ok(minimum>8000);
    await v('scanX').fill(String(minimum));
    await v('scanX').press('Tab');
    await set('thickness','130');
    const marker=String(+minimum.toPrecision(9))+' eV';
    await wait('location',marker);
    await v('back').click();
    await inline();
    await wait('location',marker);
    assert.ok(await page.locator('#unzoom').isVisible());
    await page.locator('#unzoom').click();
    await wait('location',' eV');
    await page.setViewportSize({width:390,height:840});
    await v('expand').click();
    await v('toggle').click();
    assert.equal(await v('controls').isVisible(),false);
    assert.ok(await v('map').isVisible());
    assert.ok(await page.locator('#volumeDialog').evaluate(d=>d.scrollWidth<=d.clientWidth));
    await v('back').click();
    await inline();
    assert.ok(await page.evaluate(()=>document.body.scrollWidth<=window.innerWidth));
    await page.selectOption('#family','planar');
    assert.equal(await page.locator('#crystalModes').isVisible(),false);
    assert.equal(await page.locator('#volumePanel').isVisible(),false);
    assert.ok(await page.locator('#fieldCanvas').isVisible());
    assert.equal(assets.filter(a=>a.endsWith('/field.wgsl')).length,1);
    await page.locator('#showField').uncheck();
    await page.selectOption('#family','crystal');
    await ready();
    assert.equal(await page.locator('#fieldPanel').isVisible(),false);
    await page.goto(root+'#volume');
    await page.reload();
    await wait('sample','Laue');
    assert.equal(await main('family'),'bent');
    assert.deepEqual(errors,[]);
}

(async()=>{
    const browser=await chromium.launch({channel:'chrome',headless:true});
    try {await test(browser);}
    finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
