'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

async function checkExport(browser, build, output) {
  const page = await browser.newPage({ acceptDownloads: true, viewport: { width: 1500, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(pathToFileURL(path.resolve(build)).href);
  await page.waitForFunction('typeof cur !== "undefined" && cur && cur.g', null, { timeout: 300000 });
  const download = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('No .vmap download')), 300000);
    page.on('download', item => {
      if (item.suggestedFilename().endsWith('.vmap')) {
        clearTimeout(timer);
        resolve(item);
      }
    });
  });
  await page.locator('#vmap').click();
  const file = await download;
  await file.saveAs(output);
  const binary = await fs.readFile(output, 'utf8');
  const expected = 'materials/dev/default_sky.vmat';
  const lines = binary.split(/\r?\n/);
  const line = lines.findIndex(value => value.includes(expected));
  assert.ok(line >= 0);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ file: file.suggestedFilename(), size: Buffer.byteLength(binary),
    material: expected, line: line + 1, export: await page.evaluate('window.__vmapLast') }));
  await page.close();
}

async function checkCatalog(browser, index, minRows) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(pathToFileURL(path.resolve(index)).href);
  const rows = await page.evaluate(() => JSON.parse(document.querySelector('#inventory').textContent));
  assert.ok(rows.length >= minRows);
  const sample = rows.find(row => row[4]);
  assert.ok(sample, 'No previews in the catalog');
  await page.locator('#query').fill(sample[0]);
  await page.locator('#filter').selectOption('preview');
  const card = page.locator('article').filter({ hasText: sample[0] }).first();
  assert.ok(await card.isVisible());
  await page.waitForFunction(() => [...document.querySelectorAll('article img')].some(image => image.naturalWidth > 0));
  await page.locator('#query').fill('string_that_cannot_match_any_resource_89553f4');
  assert.equal(await page.locator('article').count(), 0);
  await page.locator('#query').fill('');
  await page.locator('#filter').selectOption('');
  if (rows.length > 60) {
    await page.locator('#next').click();
    assert.match(await page.locator('#page').innerText(), /^2\s/);
  }
  assert.deepEqual(errors, []);
  await page.getByRole('link', { name: 'Файлы карт' }).click();
  await page.locator('#map-search').fill('maps/de_dust2');
  const map = page.locator('tbody tr:visible').filter({ hasText: 'steam-1/game/csgo' }).first();
  assert.ok(await map.isVisible());
  const components = map.locator('details');
  assert.equal(await components.count(), 5);
  for (const component of await components.all()) {
    await component.locator('summary').click();
  }
  assert.match(await map.innerText(), /maps\/de_dust2\/world\.vwrld_c/);
  assert.match(await map.innerText(), /de_dust2_radar_psd\.vtex_c/);
  assert.match(await map.innerText(), /maps\/de_dust2\.nav/);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ rows: rows.length, withPreview: rows.filter(row => row[4]).length, sample: sample[0] }));
  await page.close();
}

(async () => {
  const [mode, input, output] = process.argv.slice(2);
  const browser = await chromium.launch({
    executablePath: process.env.CS2_CHECK_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  });
  try {
    if (mode === 'export') await checkExport(browser, input, output);
    else if (mode === 'catalog') await checkCatalog(browser, input, Number(output));
    else throw new Error('Expected export or catalog');
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
