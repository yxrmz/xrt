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
    await page.goto(root+'#field');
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
    await page.selectOption('#family','crystal');
    await page.waitForFunction(()=>document.querySelector('#fieldTime').textContent.includes('ms') &&
        document.querySelector('#subtitle').textContent.includes('Bragg'));
    assert.equal(assets.some(a=>a.endsWith('/viewer.js')),false);
    await modes.last().click();
    await wait('faceLabel','Entrance face');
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
    await v('expand').click();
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
    const main=id=>page.evaluate(key=>document.getElementById(key).value,id);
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
