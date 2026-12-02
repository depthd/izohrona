'use strict';
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

async function check() {
  const [entry, screenshots] = process.argv.slice(2);
  const server = /^http:/.test(entry);
  const browser = await chromium.launch({executablePath: process.env.CHROME_PATH || undefined,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']});
  try {
    const page = await browser.newPage({viewport: {width: 1152, height: 768}});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route(/https:\/\//, route => route.abort());
    await page.goto(server ? entry : pathToFileURL(path.resolve(entry)).href);
    await page.waitForFunction(() => window.__api?.cur()?.g, null, {timeout: 180000});
    await page.locator('#walk').click();
    await page.locator('.pg-materials').click({timeout: 120000});
    const dialog = page.locator('.pg-library');
    assert.ok(await dialog.isVisible());
    assert.match(await dialog.locator('footer').innerText(), /1–30 из \d+/);
    const rows = await page.evaluate(async () => (await ПАЛИТРА_CS2.загрузить()).rows.length);
    await dialog.locator('.pg-next').click();
    assert.match(await dialog.locator('footer').innerText(), /31–60/);
    await dialog.locator('.pg-prev').click();
    const search = dialog.getByRole('searchbox');
    await search.fill('train_steel_grate_01');
    await dialog.locator('.pg-origin').selectOption('Штатные файлы');
    const card = dialog.locator('article').filter({hasText: 'train_steel_grate_01.vmat_c'}).first();
    await card.locator('img').evaluate(img => img.decode());
    const target = await dialog.locator('.pg-target').evaluate(select => {
      const options = [...select.options];
      return (options.find(o => /brick|wall|concrete/.test(o.value)) || options[0]).value;
    });
    await dialog.locator('.pg-target').selectOption(target);
    const texture = () => page.evaluate(name => {
      let found;
      ПРОГУЛКА.состояние().С.traverse(mesh => {
        if (Array.isArray(mesh.material)) found ||= mesh.material.find(m => m.name === name);
      });
      return found && {src: found.map.image.currentSrc || '', width: found.map.image.width,
                       height: found.map.image.height, grid: found.vertexColors};
    }, target);
    const before = await texture();
    assert.equal(before.grid, false);
    await card.getByRole('button').click();
    await page.waitForFunction(isServer => {
      const s = document.querySelector('.pg-applied').textContent;
      return s.includes('train_steel_grate_01') && (isServer ? /\d+ × \d+/.test(s) : s.endsWith('Превью'));
    }, server, {timeout: 180000});
    const after = await texture();
    assert.notEqual(before.src, after.src);
    assert.equal(after.grid, false);
    if (server) assert.ok(after.width > 160 || after.height > 160);
    if (screenshots) await page.screenshot({path: path.join(screenshots, 'palette.png')});
    await search.fill('zzzz-unmatched-material');
    assert.match(await dialog.locator('footer').innerText(), /Совпадений нет/);
    if (server) await dialog.locator('.pg-original').uncheck();
    await dialog.locator('.pg-reset').click();
    await page.waitForFunction(() => document.querySelector('.pg-applied').textContent.endsWith('Превью'));
    assert.equal((await texture()).src, before.src);
    await page.keyboard.press('Escape');
    assert.equal(await dialog.isVisible(), false);
    assert.equal(await page.locator('.pg-pauza').isVisible(), true);
    if (screenshots) {
      await page.locator('.pg-dalee').click();
      await page.locator('.pg-pauza').waitFor({state: 'hidden'});
      await page.screenshot({path: path.join(screenshots, 'map.png')});
    }
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({rows, target, applied: [after.width, after.height], pageErrors: errors}));
  } finally { await browser.close(); }
}
check().catch(e => { console.error(e); process.exitCode = 1; });
