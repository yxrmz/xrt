// Run against the static export, including the real workers. Intercept
// clipboard writes so the test never touches the desktop clipboard.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

async function test(browser) {
    const page = await browser.newPage({viewport:{width:1440,height:960}});
    const root = 'http://localhost/xrt/', errors = [];
    page.setDefaultTimeout(20000);
    page.on('pageerror',e => errors.push(e.message));
    await page.route('**/*', route => {
        const url = route.request().url();
        assert.ok(url.startsWith(root));
        return route.fulfill({path:path.join(process.argv[2],url.slice(root.length).split('?')[0] || 'index.html')});
    });
    await page.addInitScript(() => {
        if (location.protocol === 'about:') return;
        navigator.clipboard.writeText = async url => { window.copied = url; };
        const post = Worker.prototype.postMessage;
        window.configs = [];
        Worker.prototype.postMessage = function(data,...args) {
            if (data.config) window.configs.push(structuredClone(data.config));
            return post.call(this,data,...args);
        };
    });
    const read = id => page.evaluate(key => document.getElementById(key).value,id);
    const configs = () => page.evaluate(() => window.configs);
    async function ready() {
        await page.waitForFunction(() => !document.querySelector('#share').disabled ||
            !document.querySelector('#error').hidden);
        assert.deepEqual(errors,[]);
        assert.equal(await page.textContent('#error'),'',page.url()+' '+await page.textContent('#error'));
    }
    async function load(url) {
        await page.goto('about:blank');
        await page.goto(url);
        await ready();
    }
    async function copy() {
        await page.evaluate(() => {window.copied = null;});
        await page.click('#share');
        assert.deepEqual(errors,[]);
        const url = await page.evaluate(() => window.copied);
        assert.ok(url?.startsWith(root));
        assert.match(url,/&v=1/);
        return url;
    }
    async function roundTrip(wait) {
        const before = await configs();
        const url = await copy();
        await load(url);
        if (wait) await wait();
        assert.deepEqual(await configs(),before);
        assert.equal(await copy(),url);
        return url;
    }
    // Start from a regular page, including changes made after the scan.
    await load(root);
    await page.selectOption('#substrate','Sapphire');
    await ready();
    await page.selectOption('#angleUnit','arcsec');
    await page.locator('#probe').fill('80');
    await page.uncheck('#s');
    const manual = (await configs()).at(-1);
    const shared = await copy();
    await load(shared);
    assert.deepEqual(await configs(),[manual]);
    assert.equal(await read('angleUnit'),'arcsec');
    assert.equal(await read('probe'),'80');
    assert.ok(!await page.isChecked('#s'));
    await page.evaluate(() => {location.hash = 'mirror?material=Au&view=none';});
    await page.waitForFunction(() => document.getElementById('substrate')?.value === 'Au');
    await ready();
    assert.equal(await read('angleUnit'),'deg');
    await load(root+'?tracking=discard#mirror?material=Au&energy=12000&points=31&view=none');
    assert.equal(await read('substrate'),'Au');
    assert.equal(await read('fixed'),'12000');
    assert.equal(await read('start'),'0.05');
    assert.equal(await read('substrateDensity'),'19.32');
    assert.match(await roundTrip(),/xrt\/#mirror\?/);
    const gpu = await page.evaluate(async () => !!(await navigator.gpu?.requestAdapter()));
    const planar = [
        'coated-mirror?bottom=Pt&bottomWidth=12&substrate=Sapphire&substrateRms=0.7',
        'multilayer?top=Be&bottom=W&pairs=15&bottomDensity=18&axis=energy&angle=4.2',
        'plate?thicknessMm=0.005&material=Be&angle=89',
        'coated-plate?rear=1&bottom=Au&roughness=0.5&thicknessMm=0.001',
        'multilayer-plate?rear=1&pairs=3&topWidth=1.8&bottomWidth=2.1'
    ];
    const diffraction = [
        'flat-crystal?geometry=Bragg+transmitted&material=Ge&hkl=2+2+0&axis=energy&angle=auto',
        'bent-crystal?geometry=Laue+transmitted&Rm=inf&Rs=-2&rotation=20&axis=energyOffset',
        'laminar-grating?density=600&aspect=0.42&depth=11&binaryBasis=fixed',
        'blazed-grating?density=400&blaze=2&antiblaze=5&blazeBasis=rcwa&rcwaSlices=48',
        'multilayer-grating?preset=checkerboard&beam=transmitted&pairs=3&topWidth=1.5&base=5',
        'zone-plate?zoneMode=whole&axis=radius&outerWidth=35&membrane=1&material=Pt&substrate=Si'
    ];
    for (const fragment of gpu ? planar.concat(diffraction) : planar) {
        await load(root+'#'+fragment+'&view=none&points=9');
        assert.equal((await configs()).length,1);
        const url = await roundTrip();
        assert.equal(new URL(url).hash.split('?')[0],'#'+fragment.split('?')[0]);
    }
    await load(root+'#multilayer?points=201&displayUnit=mrad&polarization=p&angle=1&zoom=10,150&'+
        'fieldKind=Phase&colormap=jet&fieldSamples=128&sliderRange=4000,10000&fieldLive=0');
    const field = () => page.waitForFunction(() => document.getElementById('fieldTime').textContent.includes('ms'));
    await field();
    assert.equal(await read('fieldColors'),'jet');
    assert.equal(await read('fieldPol'),'p');
    assert.equal(await read('probe'),'64');
    const canvas = await page.locator('#fieldCanvas').boundingBox();
    await page.mouse.move(canvas.x+canvas.width/2,canvas.y+canvas.height/2);
    await page.mouse.wheel(0,-200);
    await page.waitForFunction(() => !document.getElementById('fieldReset').disabled);
    assert.match(await roundTrip(field),/fieldZoom=/);
    await page.click('#fieldReset');
    assert.equal(await read('fieldDepth'),'auto');
    await load(root+'#mirror?mode=surface&columns=31&rows=11&energy=9500&angle=1.5&'+
        'zoom=8000,11000,1,2&camera=49,35,1.4&height=120&colormap=jet&view=none');
    assert.equal((await configs()).length,2);
    assert.equal(await read('colormap'),'jet');
    assert.match(await roundTrip(),/camera=49%2C35%2C1.4/);
    await page.click('#unzoom');
    await ready();
    assert.equal((await configs()).at(-1).start,4000);
    if (gpu) {
        const wait = () => page.waitForFunction(() => document.getElementById('volumeHost').shadowRoot
            ?.getElementById('timing')?.textContent.includes('ms'));
        await load(root+'#bent-crystal?geometry=Laue&material=Si&hkl=111&energy=10000&thickness=100&'+
            'Rm=3&Rs=-8&asymmetry=5&rotation=0&polarization=s&rocking=25&view=volume&sigma=0&'+
            'sizeX=800&entryX=310&component=h-phase&colormap=jet&projection=orthographic&orbit=0.3,0.2,2');
        await wait();
        const v = id => page.locator('#volumeHost').locator('#'+id);
        assert.equal(await read('geometry'),'Laue reflected');
        assert.equal(await read('thickness'),'0.1');
        assert.equal(await v('entryX').inputValue(),'310');
        assert.equal(await v('sigma').inputValue(),'0');
        assert.equal(await v('palette').inputValue(),'jet');
        assert.match(await v('location').innerText(),/10000 eV · Δθ 25/);
        assert.match(await roundTrip(wait),/orbit=0.3%2C0.2%2C2/);
        await load(root+'?beam=3d#bent-crystal?geometry=Laue&view=volume&points=31&sigmaT=4&'+
            'showScreen=1&rayDistance=2.5&sliceDepth=40&sliceAcross=-5');
        const screen = () => page.waitForFunction(() => document.getElementById('volumeHost').shadowRoot
            ?.getElementById('screenPosition')?.textContent.includes('2.50 m'));
        await screen();
        assert.equal(await v('sliceDepth').inputValue(),'40');
        assert.equal(await v('sliceAcross').inputValue(),'-5');
        assert.equal(await v('sourceDistance').inputValue(),'0');
        await v('sourceDistance').fill('12.35');
        await v('sourceDistance').press('Tab');
        const link = await roundTrip(screen);
        assert.match(link,/beam=3d#bent-crystal/);
        assert.match(link,/&sourceDistance=12\.35&/);
        assert.equal(await v('sourceDistance').inputValue(),'12.35');
        await load(root+'#laminar-grating?points=17&fieldPeriods=3&fieldOrders=7&fieldSamples=128');
        await field();
        assert.equal(await read('fieldPeriods'),'3');
        await roundTrip(field);
    }
    await page.setViewportSize({width:360,height:780});
    await load(root+'#mirror?mode=map&columns=24&rows=12&polarization=p&quantity=phase&view=none');
    assert.equal(await read('polarization'),'1');
    assert.equal(await read('colormap'),'xrt phase');
    assert.ok(await page.locator('header').evaluate(el => el.scrollWidth<=el.clientWidth));
    await page.evaluate(() => { navigator.clipboard.writeText = async () => {throw Error('denied');}; });
    await page.click('#share');
    assert.ok(await page.isVisible('#shareDialog'));
    assert.match(await read('shareUrl'),/#mirror\?mode=map/);
    await page.click('#closeShare');
    for (const query of ['v=99','points=50000000','substrate=unknown','mode=map&zoom=-1,1,0,1','zoom=1,1']) {
        await page.goto('about:blank');
        await page.goto(root+'#mirror?'+query);
        await page.waitForSelector('#error:not([hidden])');
        assert.deepEqual(await configs(),[]);
    }
    assert.deepEqual(errors,[]);
    console.log(gpu ? 'All optical systems' : 'Planar systems only (no WebGPU)');
}

(async()=>{
    const browser=await chromium.launch({channel:'chrome',headless:true});
    try {await test(browser);}
    finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
