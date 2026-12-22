// Google Docs and Sheets paint on <canvas>. The Docs-like fixtures are served under https://docs.google.com by
// request interception (nothing reaches Google), so the extension's real registration does the work.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { start, settled, screenshot, sleep, EXTENSION } from './lib/harness.mjs';
import { IMAGES } from './lib/images.mjs';
import { hueDistance, luminance } from './lib/color.mjs';

let dusk;
let page;
const URL_ = 'https://docs.google.com/document/d/dusk-fixture/edit';

const VIEW_URL = 'https://docs.google.com/document/d/dusk-fixture/view';

const fixture = (name) => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const pages = { [URL_]: fixture('docs.html'), [VIEW_URL]: fixture('docs-view.html') };

// Serves the fixture as if it were Docs; nothing reaches Google.
async function intercept(p) {
  await p.setRequestInterception(true);
  p.on('request', (request) => {
    const url = new URL(request.url());
    if (url.protocol !== 'https:') return request.continue();
    if (url.pathname.endsWith('img/photo.png')) return request.respond({ contentType: 'image/png', body: IMAGES['photo.png'] });
    if (pages[url.href]) return request.respond({ contentType: 'text/html; charset=utf-8', body: pages[url.href] });
    return request.respond({ status: 404, body: '' });
  });
}

before(async () => {
  dusk = await start();
  page = await dusk.open(URL_, { scheme: 'light', wait: false, before: intercept });
  await settled(page, 'off');
});
after(async () => dusk?.close());

// Canvas coordinates -> screen pixel.
async function grab() {
  const origin = await page.$eval('#page', (c) => {
    const r = c.getBoundingClientRect();
    return [r.left + c.clientLeft, r.top + c.clientTop];
  });
  const image = await screenshot(page);
  const at = (x, y) => image.pixel(origin[0] + x, origin[1] + y);
  const area = (x0, y0, w, h) => {
    const out = [];
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) out.push(at(x, y));
    return out;
  };
  return { at, area };
}
const lum = (p) => (p[0] * 3 + p[1] * 6 + p[2]) / 10;

let light;
let lightPhoto;

test('control: in a light scheme the canvas is black on white', async () => {
  light = await grab();
  lightPhoto = light.area(45, 235, 230, 150);
  assert.deepEqual(light.at(560, 300), [255, 255, 255]);
  assert.ok(light.area(40, 35, 200, 25).some((p) => lum(p) < 30), 'black text');
});

test('the DOM around the canvas is themed too, on docs.google.com itself', async () => {
  await dusk.scheme(page, 'dark');
  await settled(page, 'on');
  for (const selector of ['body', '.toolbar']) {
    const background = await page.$eval(selector, (e) => getComputedStyle(e).backgroundColor);
    assert.ok(luminance(background) < 0.04, `${selector} ${background}`);
  }
  await dusk.scheme(page, 'light');
  await settled(page, 'off');
});

test('turning dark repaints the canvas: dark paper, light ink, marks stay visible', async () => {
  const draws = await page.evaluate(() => window.draws);
  await dusk.scheme(page, 'dark');
  await settled(page, 'on');
  assert.ok((await page.evaluate(() => window.draws)) > draws, 'the app was asked to paint again');
  const dark = await grab();
  const paper = dark.at(560, 300);
  assert.ok(paper.every((c) => c >= 24 && c <= 45), 'paper ' + paper);
  const text = dark.area(40, 35, 200, 25);
  assert.ok(text.filter((p) => lum(p) > 180).length > 300, 'text is light');
  assert.ok(lum(dark.at(120, 73)) > 110, 'underline visible: ' + dark.at(120, 73));
  assert.ok(lum(dark.at(44, 104)) > 150, 'bullet visible: ' + dark.at(44, 104));
  assert.ok(lum(dark.at(300, 125)) > 100, 'box border visible: ' + dark.at(300, 125));
  const highlight = dark.at(250, 145);
  assert.ok(lum(highlight) < 130 && highlight[0] > highlight[2] + 20, 'highlight is a dark yellow: ' + highlight);
  const words = dark.area(48, 136, 130, 18);
  assert.ok(words.some((p) => lum(p) > lum(highlight) + 100), 'text on the highlight is readable');
  assert.ok(hueDistance(`rgb(${dark.at(500, 125)})`, 'rgb(26, 115, 232)') < 20, 'brand cell stays blue');
});

test('a picture drawn with drawImage is untouched', async () => {
  const dark = await grab();
  assert.deepEqual(dark.area(45, 235, 230, 150), lightPhoto);
});

test('the context keeps the values the page set, and the page sees no Dusk global', async () => {
  assert.equal(await page.evaluate(() => window.fillAfterDraw), '#123456');
  assert.equal(await page.evaluate(() => typeof window.DuskColor), 'undefined');
});

test('print draws originals', async () => {
  const pixel = () => page.evaluate(() => {
    dispatchEvent(new Event('focus')); // the fixture repaints
    return [...document.getElementById('page').getContext('2d').getImageData(560, 300, 1, 1).data];
  });
  await page.evaluate(() => dispatchEvent(new Event('beforeprint')));
  assert.deepEqual(await pixel(), [255, 255, 255, 255]);
  await page.evaluate(() => dispatchEvent(new Event('afterprint')));
  assert.ok((await pixel())[0] < 50);
});

test('a copy restores the originals for a moment without asking the app to paint again', async () => {
  await sleep(1800); // the repaints that follow turning dark
  const draws = await page.evaluate(() => window.draws);
  await page.evaluate(() => dispatchEvent(new Event('copy')));
  await sleep(1800);
  assert.equal(await page.evaluate(() => window.draws), draws);
});

test('a document opened in the dark is painted dark from the start', async () => {
  await dusk.scheme(page, 'dark');
  await page.reload({ waitUntil: 'load' });
  await settled(page, 'on');
  await sleep(300);
  assert.ok((await grab()).at(560, 300).every((c) => c >= 24 && c <= 45));
});

test('turning off repaints in the original colours', async () => {
  await dusk.scheme(page, 'light');
  await settled(page, 'off');
  await sleep(200);
  const again = await grab();
  assert.deepEqual(again.area(40, 30, 500, 180), light.area(40, 30, 500, 180));
});

test('site Off for docs.google.com leaves the canvas entirely alone', async () => {
  await dusk.scheme(page, 'dark');
  await dusk.settings({ sites: { 'docs.google.com': 'off' } });
  await page.reload({ waitUntil: 'load' });
  await sleep(600);
  assert.equal(await page.evaluate(() => CanvasRenderingContext2D.prototype.fillRect.toString().includes('[native code]')), true);
  assert.deepEqual((await grab()).at(560, 300), [255, 255, 255]);
});

test('a document that was open while Dusk was off is painted dark when it is switched on', async () => {
  await dusk.settings({ mode: 'off' });
  await page.close();
  page = await dusk.open(URL_, { scheme: 'dark', wait: false, before: intercept });
  await sleep(500);
  assert.deepEqual((await grab()).at(560, 300), [255, 255, 255]);

  await dusk.settings();
  await settled(page, 'on');
  await sleep(2000);
  const paper = (await grab()).at(560, 300);
  assert.ok(paper.every((c) => c >= 24 && c <= 45), 'paper ' + paper);
});

test('a viewer that repaints only a restored canvas follows a live switch both ways', async () => {
  await dusk.settings();
  const view = await dusk.open(VIEW_URL, { scheme: 'light', wait: false, before: intercept });
  await settled(view, 'off');
  const paper = () => view.$eval('#page', (c) => [...c.getContext('2d').getImageData(560, 250, 1, 1).data]);
  assert.deepEqual(await paper(), [255, 255, 255, 255]);
  await dusk.scheme(view, 'dark');
  await settled(view, 'on');
  assert.ok((await paper())[0] < 50, 'dark paper: ' + (await paper()));
  await dusk.scheme(view, 'light');
  await settled(view, 'off');
  assert.deepEqual(await paper(), [255, 255, 255, 255]);
  await view.close();
});

// A canvas is opaque: what is on it may be a barcode, a game or a picture about to be saved, and draw calls do not
// say which. Outside the registered document hosts nothing is patched.
test('a canvas anywhere else is left alone, on screen and in what the page exports', async () => {
  const app = await dusk.open('/canvas-apps.html', { scheme: 'light', wait: false });
  await settled(app, 'off');
  const light = await app.evaluate(() => window.exported());
  await dusk.scheme(app, 'dark');
  await settled(app, 'on');
  assert.equal(await app.evaluate(() => window.exported()), light);
  for (const method of ['fillRect', 'fill', 'fillText', 'getImageData']) {
    assert.match(await app.evaluate((m) => CanvasRenderingContext2D.prototype[m].toString(), method), /native code/, method);
  }
  await app.close();
});

// Chrome gives a path to only one world of a frame, so the page world needs the colour maths under a second path.
// A copy, not a link: links do not survive every checkout or zip.
test('canvas-color.js is a plain copy of color.js, and the extension holds no links', () => {
  const links = fs.readdirSync(EXTENSION, { recursive: true }).filter((f) => fs.lstatSync(path.join(EXTENSION, f)).isSymbolicLink());
  assert.deepEqual(links, []);
  const read = (file) => fs.readFileSync(path.join(EXTENSION, file), 'utf8');
  assert.ok(read('surfaces/canvas-color.js') === read('shared/color.js'),
    'out of date: cp extension/shared/color.js extension/surfaces/canvas-color.js');
});

test('Everywhere: On reaches the canvas, on a site whose entry says Auto too', async () => {
  for (const sites of [{}, { 'docs.google.com': 'auto' }]) {
    await dusk.settings({ mode: 'on', sites });
    const before = page;
    page = await dusk.open(URL_, { scheme: 'light', expect: 'on', before: intercept });
    await sleep(500);
    const { area } = await grab();
    const pixels = area(2, 2, 200, 100).map(lum);
    assert.ok(pixels.filter((l) => l < 60).length > pixels.length * 0.6, `${JSON.stringify(sites)}: the page is dark`);
    await page.close();
    page = before;
  }
  await dusk.settings();
});
