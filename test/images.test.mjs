// Requirement 6: photos and images are never inverted; unreadable dark transparent icons are lifted.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, settled, styleOf, regionPixels, pixelAt, screenshot, sleep } from './lib/harness.mjs';
import { IMAGES } from './lib/images.mjs';
import { QR_TEXT, EAN_TEXT } from './fixtures/logos.mjs';

let dusk;
let page;
before(async () => {
  dusk = await start();
  page = await dusk.open('/images.html', { scheme: 'light', height: 900 });
});
after(async () => dusk?.close());

const PHOTOS = ['#photo', '#photo-small', '#backdrop', '#canvas', '#thumb', '#art', '#color', '#light', '#two-tone'];
const lightPictures = {};

test('light scheme: nothing is filtered', async () => {
  await sleep(500);
  for (const s of PHOTOS) lightPictures[s] = await regionPixels(page, s);
  assert.equal(await styleOf(page, '#dark', 'filter'), 'none');
});

test('dark icons are lifted: same origin, cross origin, SVG file, SVG data URL, wordmark', async () => {
  await dusk.scheme(page, 'dark');
  await settled(page, 'on');
  await sleep(800);
  for (const s of ['#dark', '#navy', '#cdn', '#svg-file', '#svg-data', '#wordmark']) {
    assert.notEqual(await styleOf(page, s, 'filter'), 'none', s);
    const pixels = await regionPixels(page, s, 1, 0);
    const bright = pixels.filter((p) => p[0] + p[1] + p[2] > 420).length;
    assert.ok(bright > 15, `${s} is readable on screen (${bright} bright pixels)`);
  }
});

test('the lifted icon keeps its hue', async () => {
  const pixels = await regionPixels(page, '#navy', 1, 0);
  const ink = pixels.filter((p) => p[2] > 120);
  assert.ok(ink.length > 15 && ink.every((p) => p[2] >= p[0]), 'still blue');
});

test('an image judged before its backdrop went dark is looked at again', async () => {
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#late')).filter !== 'none', { timeout: 8000 });
});

test('photos, thumbnails, colour, light and two-tone icons and big art are pixel-for-pixel untouched', async () => {
  for (const s of PHOTOS) {
    assert.equal(await styleOf(page, s, 'filter'), 'none', s);
    const now = await regionPixels(page, s);
    // Transparent pixels show the page behind them, which did change: compare opaque ones.
    let checked = 0;
    let changed = 0;
    lightPictures[s].forEach((was, i) => {
      if (was.every((c) => c === 255)) return;
      checked++;
      if (was.some((c, k) => Math.abs(c - now[i][k]) > 2)) changed++;
    });
    if (s === '#two-tone' || s === '#art' || s === '#color') {
      // anti-aliased edges blend with the new background
      assert.ok(changed <= checked * 0.2, `${s}: ${changed} of ${checked}`);
    } else assert.equal(changed, 0, `${s}: ${changed} of ${checked} pixels changed`);
  }
});

test('an icon sitting on a picture or on a surface that stayed light is left as it is', async () => {
  assert.equal(await styleOf(page, '#over-photo', 'filter'), 'none');
  assert.equal(await styleOf(page, '#on-white', 'filter'), 'none');
});

test('icons inside shadow roots are lifted too', async () => {
  const filter = await page.evaluate(() =>
    getComputedStyle(document.getElementById('host').shadowRoot.getElementById('shadow-icon')).filter);
  assert.notEqual(filter, 'none');
});

test('images added or re-pointed later are handled, without touching their attributes', async () => {
  await page.evaluate(() => {
    const img = document.createElement('img');
    img.id = 'added';
    img.src = 'img/icon-navy.png?late';
    img.width = 32;
    document.body.prepend(img);
    document.getElementById('color').src = 'img/icon-dark.png?swapped';
    document.getElementById('dark').src = 'img/icon-color.png?swapped';
  });
  await sleep(800);
  assert.notEqual(await styleOf(page, '#added', 'filter'), 'none');
  assert.notEqual(await styleOf(page, '#color', 'filter'), 'none');
  assert.equal(await styleOf(page, '#dark', 'filter'), 'none');
  const attributes = await page.$eval('#added', (e) => [...e.attributes].map((a) => a.name));
  assert.deepEqual(attributes, ['id', 'src', 'width']);
});

test('print and copy see unfiltered icons; turning off removes every filter', async () => {
  await page.evaluate(() => dispatchEvent(new Event('beforeprint')));
  assert.equal(await styleOf(page, '#navy', 'filter'), 'none', 'print');
  assert.equal(await page.evaluate(() =>
    getComputedStyle(document.getElementById('host').shadowRoot.getElementById('shadow-icon')).filter), 'none');
  await page.evaluate(() => dispatchEvent(new Event('afterprint')));
  assert.notEqual(await styleOf(page, '#navy', 'filter'), 'none');

  await dusk.scheme(page, 'light');
  await settled(page, 'off');
  const filtered = await page.evaluate(() => [...document.images].filter((i) => getComputedStyle(i).filter !== 'none').length);
  assert.equal(filtered, 0);
  await dusk.scheme(page, 'dark');
  await settled(page, 'on');
  await sleep(500);
  assert.notEqual(await styleOf(page, '#navy', 'filter'), 'none', 'and back');
  await screenshot(page);
});

// --- logos, mattes, codes and look-alikes (logos.html) --------------------------------------------

let logos;
const ids = (group) => logos.$$eval(`#${group} img`, (all) => all.map((i) => `#${i.id}`));
const look = (selector) =>
  logos.$eval(selector, (e) => {
    const s = getComputedStyle(e);
    return { filter: s.filter, ground: s.backgroundColor, shadow: s.boxShadow };
  });
const UNTOUCHED = { filter: 'none', ground: 'rgba(0, 0, 0, 0)', shadow: 'none' };
const bright = (pixels) => pixels.filter((p) => p[0] + p[1] + p[2] > 360).length;

// The same pictures as real JPEG files, made by Chrome.
async function addJpegs() {
  const tab = await dusk.browser.newPage();
  for (const name of ['matte', 'product-white', 'portrait-white', 'photo']) {
    const jpeg = await tab.evaluate(async (url) => {
      const image = new Image();
      image.src = url;
      await image.decode();
      const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
      canvas.getContext('2d').drawImage(image, 0, 0);
      return canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
    }, `data:image/png;base64,${IMAGES[`${name}.png`].toString('base64')}`);
    IMAGES[`${name}.jpg`] = Buffer.from(jpeg, 'base64');
  }
  await tab.close();
}

// What Chrome's barcode reader makes of an element as painted, quiet zone included.
async function decodeCode(selector) {
  await logos.bringToFront();
  const box = await logos.$eval(selector, (el) => {
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    return { x: r.left - 8 + scrollX, y: r.top - 8 + scrollY, width: r.width + 16, height: r.height + 16 };
  });
  const png = await logos.screenshot({ clip: box, encoding: 'base64' });
  return logos.evaluate(async (data) => {
    const blob = await (await fetch(`data:image/png;base64,${data}`)).blob();
    const found = await new BarcodeDetector().detect(await createImageBitmap(blob));
    return found.map((f) => f.rawValue);
  }, png);
}

test('wide, tall, mid-grey and plated dark logos are lifted and readable', async () => {
  await addJpegs();
  logos = await dusk.open('/logos.html', { width: 1100, height: 900 });
  await sleep(1500);
  for (const s of await ids('lifted')) {
    assert.match((await look(s)).filter, /^invert/, s);
    assert.ok(bright(await regionPixels(logos, s, 1, 0)) > 15, `${s} is readable on screen`);
  }
});

test('in a two-tone logo only the dark part is lifted; the brand colour and white stay', async () => {
  for (const s of await ids('parts')) assert.match((await look(s)).filter, /^url\(/, s);
  for (const s of ['#mark-red', '#svg-mark']) {
    const red = await pixelAt(logos, s, 0.03, 0.5);
    assert.ok(red[0] > 200 && red[1] < 30 && red[2] < 40, `${s} keeps its red: ${red}`);
    const pixels = await regionPixels(logos, s, 1, 0);
    assert.ok(pixels.some((p) => p.every((c) => c > 245)), `${s} keeps its white`);
    assert.ok(pixels.filter((p) => p.every((c) => c > 195 && c < 240)).length > 40, `${s} lettering is light`);
    assert.equal(pixels.filter((p) => p.every((c) => c < 12)).length, 0, `${s} has no black left`);
  }
  const navy = await regionPixels(logos, '#navy-red', 1, 0);
  assert.ok(navy.filter((p) => p[2] > 180 && p[2] > p[0] + 30).length > 40, 'navy lettering is a light blue');
  const maroon = await pixelAt(logos, '#maroon-mark', 0.1, 0.5);
  assert.ok(Math.abs(maroon[0] - 153) < 8 && maroon[1] < 12 && maroon[2] < 12, `a deep red mark stays: ${maroon}`);
});

test('a wordmark standing apart from its emblem is lifted alone', async () => {
  const pixels = await regionPixels(logos, '#beside', 1, 0);
  const yellow = await pixelAt(logos, '#beside', 0.13, 0.12);
  assert.ok(yellow[0] > 240 && yellow[1] > 190 && yellow[2] < 40, `the emblem keeps its yellow: ${yellow}`);
  const figure = await pixelAt(logos, '#beside', 30 / 230, 0.5);
  assert.ok(figure.every((c) => c < 12), `and the dark figure in it: ${figure}`);
  assert.ok(pixels.filter((p) => p.every((c) => c > 195 && c < 240)).length > 40, 'the lettering is light');
});

test('deep red lettering beside a light colour is lifted, and the colour stays', async () => {
  const gold = await pixelAt(logos, '#deep-red', 0.1, 0.5);
  assert.ok(Math.abs(gold[0] - 222) < 8 && Math.abs(gold[1] - 178) < 8 && Math.abs(gold[2] - 70) < 8, `gold: ${gold}`);
  const pixels = await regionPixels(logos, '#deep-red', 1, 0);
  const pink = pixels.filter((p) => p[0] > 200 && p[1] > 60 && p[1] < 165 && Math.abs(p[1] - p[2]) < 20);
  assert.ok(pink.length > 25, `the red is light: ${pink.length}`);
  assert.equal(pixels.filter((p) => p[0] > 130 && p[0] < 170 && p[1] < 12 && p[2] < 12).length, 0, 'no maroon left');
});

test('a flat logo on a white matte loses the white, its dark ink is lifted, and warm colours stay', async () => {
  for (const s of await ids('matte')) {
    assert.match((await look(s)).filter, /^url\(/, s);
    const pixels = await regionPixels(logos, s, 1, 0);
    assert.equal(pixels.filter((p) => p.every((c) => c > 235)).length, 0, `${s} has no white left`);
    assert.ok(bright(pixels) > 15, `${s} is readable on screen`);
    const corner = await pixelAt(logos, s, 0.98, 0.05);
    assert.ok(corner.every((c) => c < 60), `${s} shows the page: ${corner}`);
  }
  const red = await pixelAt(logos, '#matte-logo', 0.1, 0.5);
  assert.ok(red[0] > 200 && red[1] < 40 && red[2] < 50, `the red stays: ${red}`);
});

test('a logo on white with a light cold colour is only dimmed', async () => {
  for (const s of await ids('dimmed')) {
    assert.equal((await look(s)).filter, 'brightness(0.84)', s);
    const corner = await pixelAt(logos, s, 0.98, 0.05);
    assert.ok(corner.every((c) => c > 205 && c < 222), `${s}: ${corner}`);
  }
});

test('QR codes and barcodes are never inverted or dimmed, and stay scannable on the dark page', async () => {
  for (const s of await ids('codes')) assert.equal((await look(s)).filter, 'none', s);
  for (const s of ['#qr-clear', '#qr-tiny', '#matrix-clear', '#ean-clear']) {
    assert.equal((await look(s)).ground, 'rgb(255, 255, 255)', `${s} gets a white ground`);
  }
  for (const s of ['#qr-white', '#ean-white']) assert.deepEqual(await look(s), UNTOUCHED, s);
  for (const s of ['#qr-clear', '#qr-tiny', '#qr-white']) assert.deepEqual(await decodeCode(s), [QR_TEXT], s);
  for (const s of ['#ean-clear', '#ean-white']) assert.deepEqual(await decodeCode(s), [EAN_TEXT], s);
});

test('a code that turns up again keeps its white ground, and a lab() plate that stayed light counts', async () => {
  await logos.evaluate(() => {
    const twin = document.getElementById('qr-clear').cloneNode();
    twin.id = 'qr-again';
    const plate = document.createElement('span');
    plate.setAttribute('style', 'display:inline-block;background-color:lab(95 0 0) !important');
    const img = document.createElement('img');
    Object.assign(img, { id: 'on-lab', src: 'img/wide-black.png?lab' });
    plate.append(img);
    document.getElementById('codes').append(twin, plate);
  });
  await sleep(800);
  for (const s of ['#qr-clear', '#qr-again']) assert.equal((await look(s)).ground, 'rgb(255, 255, 255)', s);
  assert.equal((await look('#on-lab')).filter, 'none');
  await logos.evaluate(() => document.querySelector('#on-lab').parentElement.remove());
});

test('photos, products, charts, screenshots, signature scans, shadows and colour art are left alone', async () => {
  for (const s of await ids('alone')) assert.deepEqual(await look(s), UNTOUCHED, s);
});

test('lazy placeholders, <picture>, twins, late and resized images are told apart', async () => {
  const filter = async (s) => (await look(s)).filter;
  assert.match(await filter('#lazy-logo'), /^invert/);
  assert.equal(await filter('#lazy-photo'), 'none', 'same placeholder src, different picture');
  assert.match(await filter('#in-picture'), /^invert/);
  assert.equal(await filter('#other-source'), 'none', 'the source shows another file');
  assert.equal(await filter('#twin-light'), 'none');
  assert.equal(await filter('#twin-dark'), 'none', 'one rule serves both, and one is on white');
  assert.equal(await filter('#shrinks'), 'none');
  await logos.evaluate(() => {
    document.getElementById('later').style.display = '';
    Object.assign(document.getElementById('shrinks'), { width: 300, height: 45 });
  });
  await sleep(600);
  assert.match(await filter('#later'), /^invert/);
  assert.match(await filter('#shrinks'), /^invert/);
});

test('turning off leaves no image filtered or backed', async () => {
  await dusk.scheme(logos, 'light');
  await settled(logos, 'off');
  const changed = await logos.$$eval('img', (all) => all.filter((i) => {
    const s = getComputedStyle(i);
    return s.filter !== 'none' || s.backgroundColor !== 'rgba(0, 0, 0, 0)' || s.boxShadow !== 'none';
  }).map((i) => i.id));
  assert.deepEqual(changed, []);
  await logos.close();
});

test('the icon scan never forces a layout', async () => {
  const tab = await dusk.browser.newPage();
  await dusk.scheme(tab, 'dark');
  await tab.tracing.start({
    categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.stack'],
  });
  await tab.goto(`${dusk.site.url}/logos-busy.html`);
  await tab.waitForFunction(() => document.images.length === 120 &&
    [...document.images].every((i) => getComputedStyle(i).filter !== 'none'), { timeout: 15000 });
  const { traceEvents } = JSON.parse(Buffer.from(await tab.tracing.stop()).toString());
  const layouts = traceEvents.filter((e) => e.name === 'Layout' && e.args?.beginData);
  const forced = layouts.filter((e) => e.args.beginData.stackTrace?.some((f) => f.url.endsWith('/surfaces/images.js')));
  assert.ok(layouts.length > 0, 'the trace saw layouts');
  assert.equal(forced.length, 0, `${forced.length} layouts forced by images.js`);
  await tab.close();
});
