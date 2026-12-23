// Pictures that are hard to tell from logos: product photos, small icons, large transparent artwork, filled plates.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, settled, pixelAt, regionPixels, sleep } from './lib/harness.mjs';
import { IMAGES } from './lib/images.mjs';
import { encode } from './lib/png.mjs';

const CLEAR = [0, 0, 0, 0];
const WHITE = [255, 255, 255, 255];
const BLACK = [0, 0, 0, 255];
const grain = (x, y) => ((Math.imul(x * 374761393 + y * 668265263, 1274126177) >>> 17) % 7) - 3;
const box = (x, y, left, top, width, height) => x >= left && x < left + width && y >= top && y < top + height;

// A studio shot of a dark instrument on white: flat enough to pass for artwork, but for its grain.
IMAGES['pictures-product.png'] = encode(220, 220, (x, y) => {
  const body = ((x - 110) / 42) ** 2 + ((y - 155) / 52) ** 2 < 1;
  if (!body && !box(x, y, 103, 15, 14, 100) && !box(x, y, 98, 8, 24, 30)) return WHITE;
  const v = 22 + grain(x, y);
  return [v, v, v, 255];
});
// Black lettering on transparency.
IMAGES['pictures-strokes.png'] = encode(200, 80, (x, y) =>
  y > 20 && y < 60 && x > 10 && x < 190 && x % 30 < 18 && (x % 30 < 6 || y < 28 || y > 52) ? BLACK : CLEAR);
IMAGES['pictures-wordmark.png'] = encode(500, 75, (x, y) =>
  y > 15 && y < 60 && x > 10 && x < 490 && x % 40 < 26 && (x % 40 < 9 || y < 25 || y > 50) ? BLACK : CLEAR);
IMAGES['pictures-tile.png'] = encode(60, 60, (x, y) => (box(x, y, 12, 12, 36, 36) ? [219, 0, 17, 255] : WHITE));
// Pastel boxes joined by black lines, with black captions beside them.
IMAGES['pictures-diagram.png'] = encode(850, 520, (x, y) => {
  for (const left of [60, 360, 660]) if (box(x, y, left, 200, 130, 120)) return [252, 220, 195, 255];
  if (box(x, y, 190, 258, 170, 3) || box(x, y, 490, 258, 170, 3) || box(x, y, 424, 90, 3, 110)) return BLACK;
  for (const top of [40, 400, 440]) {
    if (box(x, y, 60, top, 600, 18) && x % 16 < 10 && (x % 16 < 3 || (y - top) % 8 < 3)) return BLACK;
  }
  return CLEAR;
});
const shoe = (x, y) => ((x - 200) / 170) ** 2 + ((y - 220) / 90) ** 2 < 1;
IMAGES['pictures-cutout.png'] = encode(400, 400, (x, y) => {
  if (!shoe(x, y)) return CLEAR;
  const v = 30 + grain(x, y) + (y >> 4);
  return [v, v, v, 255];
});
IMAGES['pictures-pale.png'] = encode(400, 400, (x, y) =>
  shoe(x, y) ? [200 + grain(x, y), 185, 165, 255] : CLEAR);
// A light drawing with a black outline reads on any ground.
IMAGES['pictures-outlined.png'] = encode(400, 400, (x, y) => {
  const d = Math.hypot(x - 200, y - 200);
  return d < 150 ? [250, 200, 90, 255] : d < 154 ? BLACK : CLEAR;
});
// A blue flag with yellow marks beside grey lettering.
IMAGES['pictures-flag.png'] = encode(201, 56, (x, y) => {
  if (x < 84) {
    const mark = Math.hypot(x - 42, y - 28);
    return mark > 16 && mark < 22 && Math.atan2(y - 28, x - 42) * 4 % 1.6 > 0.8 ? [255, 204, 0, 255] : [0, 51, 153, 255];
  }
  return y > 14 && y < 42 && x > 96 && x < 196 && x % 18 < 11 && (x % 18 < 4 || y < 19 || y > 37)
    ? [78, 82, 90, 255] : CLEAR;
});

let dusk;
let page;
before(async () => {
  dusk = await start();
  const tab = await dusk.browser.newPage();
  const jpeg = await tab.evaluate(() => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 60, height: 60 });
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 60, 60);
    ctx.strokeStyle = '#111';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(30, 30, 18, 0, 7);
    ctx.moveTo(30, 16);
    ctx.lineTo(30, 44);
    ctx.stroke();
    return canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
  });
  IMAGES['pictures-icon.jpg'] = Buffer.from(jpeg, 'base64');
  await tab.close();
  page = await dusk.open('/pictures.html', { width: 900, height: 900 });
  await sleep(2000);
});
after(async () => dusk?.close());

const look = (selector) =>
  page.$eval(selector, (e) => {
    const s = getComputedStyle(e);
    return { filter: s.filter, ground: s.backgroundColor, shadow: s.boxShadow };
  });
const UNTOUCHED = { filter: 'none', ground: 'rgba(0, 0, 0, 0)', shadow: 'none' };
const PLATE = 'rgb(221, 221, 221)';

test('a product photo on white is not taken for a logo', async () => {
  assert.deepEqual(await look('#product'), UNTOUCHED);
});

test('a small black and white icon on white loses its tile; a small coloured tile stays', async () => {
  assert.match((await look('#icon')).filter, /^url\(/);
  assert.ok((await pixelAt(page, '#icon', 0.08, 0.08)).every((c) => c < 60), 'the white is gone');
  assert.deepEqual(await look('#tile'), UNTOUCHED);
});

test('a lifted picture does not have its own background and border lifted with it', async () => {
  const found = await look('#boxed');
  assert.match(found.filter, /^invert/);
  assert.equal(found.ground, 'rgba(0, 0, 0, 0)');
  const ground = await pixelAt(page, '#boxed', 0.5, 0.08);
  assert.ok(ground.every((c) => c < 60), `the ground is dark: ${ground}`);
});

test('a vector logo on white with a gradient is dimmed', async () => {
  assert.equal((await look('#vector')).filter, 'brightness(0.84)');
});

test('a wordmark wider than a logo usually is gets lifted', async () => {
  assert.match((await look('#wide')).filter, /^invert/);
});

test('large transparent pictures whose dark parts would be lost get a light plate, never a filter', async () => {
  for (const s of ['#diagram', '#cutout']) {
    const found = await look(s);
    assert.equal(found.ground, PLATE, s);
    assert.equal(found.filter, 'none', s);
  }
  for (const s of ['#pale', '#outlined']) assert.deepEqual(await look(s), UNTOUCHED, s);
});

test('artwork on a ground the page made dark itself stays as drawn', async () => {
  for (const s of ['#on-dark', '#cutout-on-dark']) assert.deepEqual(await look(s), UNTOUCHED, s);
});

test('a filled flag keeps its colours while the lettering beside it is lifted', async () => {
  assert.match((await look('#flag')).filter, /^url\(/);
  const flag = await pixelAt(page, '#flag', 0.05, 0.1);
  assert.ok(flag[0] < 20 && Math.abs(flag[1] - 51) < 10 && Math.abs(flag[2] - 153) < 10, `still blue: ${flag}`);
  const lettering = await regionPixels(page, '#flag', 1, 0);
  assert.ok(lettering.filter((p) => p.every((c) => c > 140) && p[2] - p[0] < 40).length > 30, 'the lettering is light');
});

test('turning off leaves every picture as it was', async () => {
  await dusk.scheme(page, 'light');
  await settled(page, 'off');
  for (const s of ['#icon', '#vector', '#wide', '#diagram', '#cutout', '#flag']) {
    assert.deepEqual(await look(s), UNTOUCHED, s);
  }
  assert.equal((await look('#boxed')).ground, 'rgb(255, 255, 255)');
});
