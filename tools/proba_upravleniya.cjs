'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require('playwright');

// node tools/proba_upravleniya.cjs out/cs2-viewer
async function check(browser, directory, embedded) {
  const page = await browser.newPage({viewport: {width: 900, height: 600}});
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'progulka.test') return route.abort();
    if (url.pathname === '/frame') {
      return route.fulfill({contentType: 'text/html', body:
        '<iframe style="position:fixed;inset:0;width:100%;height:100%;border:0" sandbox="allow-scripts allow-same-origin" src="/index.html"></iframe>'});
    }
    const file = url.pathname.slice(1);
    if (!['index.html', 'cs2-palette.js', 'three.min.js'].includes(file)) return route.abort();
    return route.fulfill({path: path.join(directory, file)});
  });
  try {
    await page.goto('http://progulka.test/' + (embedded ? 'frame' : 'index.html'));
    const frame = page.frames().find(f => f.url().endsWith('/index.html'));
    await frame.waitForFunction(() => window.__api?.cur()?.g, null, {timeout: 180000});
    await frame.locator('#walk').click();
    const pause = frame.locator('.pg-pauza');
    const resume = frame.locator('.pg-dalee');
    await resume.click({timeout: 120000});
    await pause.waitFor({state: 'hidden', timeout: 5000});
    if (embedded) {
      assert.equal(await frame.evaluate(() => document.pointerLockElement), null);
      await frame.locator('.pg-drag-help').waitFor();
      const box = await frame.locator('.pg-3d').boundingBox();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      const yaw = () => frame.evaluate(() => ПРОГУЛКА.состояние().рыск);
      const before = await yaw();
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 60, y + 10, {steps: 3});
      await page.mouse.up();
      const after = await yaw();
      assert.notEqual(after, before);
      await page.mouse.move(x, y);
      assert.equal(await yaw(), after);
    } else {
      await frame.waitForFunction(() => document.pointerLockElement?.classList.contains('pg-3d'));
    }
    // В полёте движение проверяется независимо от препятствий у точки спавна.
    await page.keyboard.press('v');
    assert.ok(await frame.evaluate(() => ПРОГУЛКА.состояние().полёт));
    const start = await frame.evaluate(() => ПРОГУЛКА.состояние().P.slice());
    await page.keyboard.down('w');
    await frame.waitForFunction(p => Math.hypot(...ПРОГУЛКА.состояние().P.map((n,i) => n-p[i])) > 5, start);
    await page.keyboard.up('w');
    await page.keyboard.press('m');
    await frame.locator('.pg-karta.on').waitFor();
    await page.keyboard.press('m');
    await pause.waitFor({state:'hidden'});
    if (embedded) await page.keyboard.press('Escape');
    else {
      await frame.waitForFunction(() => !!document.pointerLockElement);
      await frame.evaluate(() => document.exitPointerLock());
    }
    await pause.waitFor();
    await frame.locator('.pg-materials').click();
    await frame.locator('.pg-back').click();
    await resume.click();
    await pause.waitFor({state:'hidden'});
    assert.deepEqual(errors, []);
    console.log(embedded ? 'sandbox: resume, drag, walk, map, pause, palette OK' :
      'browser: resume, pointer lock, walk, map, pause, palette OK');
  } finally { await page.close(); }
}

(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROME_PATH || undefined,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']});
  try {
    for (const embedded of [true, false]) await check(browser, path.resolve(process.argv[2]), embedded);
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
