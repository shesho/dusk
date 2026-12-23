// Pictures repeated over a box (paper, gradient strips, header bars, dotted rules) are the box's colour, and go dark
// with the rest. Pictures to look at, and boxes that stay as designed, keep theirs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, settled, colorOf, styleOf, screenshot, pixelAt, regionPixels, snapshot, sleep } from './lib/harness.mjs';
import { luminance, contrast } from './lib/color.mjs';
import { encode } from './lib/png.mjs';

let dusk, page;
before(async () => {
  dusk = await start();
  page = await dusk.open('/tiles.html', { height: 900 });
  await sleep(1000);
});
after(async () => dusk?.close());

const blend = (p, s) => styleOf(p, s, 'background-blend-mode');
const readable = async (p, selector) => {
  const ground = await pixelAt(p, selector, 0.95, 0.3);
  assert.ok(luminance(ground) < 0.05, `${selector} ${ground}`);
  assert.ok(contrast((await colorOf(p, selector, 'color')).slice(0, 3), ground) > 4.5, `${selector} text`);
};
const open = async (kind, run) => {
  const p = await dusk.open(`/tiles.html?kind=${kind}`);
  try {
    await sleep(900);
    await run(p);
  } finally {
    await p.close();
  }
};

test('textures, strips, header bars and dotted rules go dark, and their text can be read', async () => {
  for (const s of ['#paper', '#strip', '#rule', '#th', '#tab', '#inline']) await readable(page, s);
});

test('a tile in a shadow root goes dark', async () => {
  assert.equal(await page.$eval('#host', (el) => getComputedStyle(el.shadowRoot.querySelector('div')).backgroundBlendMode), 'multiply');
});

test('a tile that a class brings later goes dark', async () => {
  await page.$eval('#later', (el) => el.classList.add('on'));
  await sleep(500);
  await readable(page, '#later');
  await page.$eval('#later', (el) => el.classList.remove('on'));
  await sleep(500);
  assert.equal(await blend(page, '#later'), 'normal');
});

test('where the surface stays, the tile stays', async () => {
  assert.equal(await blend(page, '#kept'), 'normal');
  assert.ok(luminance(await pixelAt(page, '#kept', 0.95, 0.3)) > 0.8);
});

test('a picture with something on it, one drawn once and an icon box are left alone', async () => {
  for (const s of ['#photo', '#once', '#icon']) assert.equal(await blend(page, s), 'normal', s);
});

test('turning off restores exactly', async () => {
  await dusk.settings({ mode: 'off' });
  const fresh = await dusk.open('/tiles.html', { wait: false, height: 900 });
  await sleep(500);
  const original = await snapshot(fresh);
  await dusk.settings();
  await settled(fresh, 'on');
  await sleep(800);
  assert.equal(await blend(fresh, '#paper'), 'multiply');
  await dusk.settings({ mode: 'off' });
  await settled(fresh, 'off');
  assert.deepEqual(await snapshot(fresh), original);
  assert.equal(await blend(fresh, '#paper'), 'normal');
  assert.equal(await fresh.evaluate(() => document.getAnimations().length), 0);
  await fresh.close();
  await dusk.settings();
});

test('a paper texture behind the page lands on the canvas grey', () => open('body', async (p) => {
  const at = (await screenshot(p)).pixel(990, 690);
  assert.ok(at.slice(0, 3).every((v) => v >= 22 && v <= 34), at.join());
}));

test('a pale pattern behind everything lands on the canvas grey', () => open('wall', async (p) => {
  const at = (await screenshot(p)).pixel(990, 690);
  assert.ok(at.slice(0, 3).every((v) => v >= 22 && v <= 34), at.join());
}));

test('a logo in the corner of a short page is no wallpaper', () => open('logo', async (p) => {
  assert.equal(await blend(p, 'body'), 'normal');
  assert.ok(luminance((await screenshot(p)).pixel(500, 600)) < 0.02);
}));

test('a fade along the top of a short page leaves the page its own colour', () => open('fade', async (p) => {
  const shot = await screenshot(p);
  for (const y of [100, 600]) assert.ok(luminance(shot.pixel(990, y)) < 0.03, shot.pixel(990, y).join());
}));

test('text on a picture still on its way can be read; a photo is let go once it has arrived', () => open('slow', async (p) => {
  assert.equal(await blend(p, '#paper'), 'multiply');
  assert.equal(await blend(p, '#photo'), 'multiply');
  assert.ok(luminance((await colorOf(p, '#paper')).slice(0, 3)) < 0.03);
  await sleep(3500);
  assert.equal(await blend(p, '#photo'), 'normal');
  await readable(p, '#paper');
}));

test('a page full of tiles is dark soon', () => open('many', async (p) => {
  await p.waitForFunction(() => [...document.querySelectorAll('.row')].every((el) => getComputedStyle(el).backgroundBlendMode === 'multiply'),
    { timeout: 8000, polling: 200 });
}));

// a palette can give its invisible pixels any colour
test('lettering drawn as a background is lifted though its invisible pixels are light', async () => {
  const letters = (x, y) => y > 6 && y < 20 && x > 8 && x < 128 && x % 12 < 6;
  const url = `data:image/png;base64,${encode(137, 26, (x, y) => (letters(x, y) ? [26, 23, 27, 255] : [244, 247, 239, 2])).toString('base64')}`;
  await page.evaluate((url) => {
    const logo = document.createElement('div');
    logo.id = 'logo';
    logo.style.cssText = `width:137px;height:26px;background:url(${url}) no-repeat`;
    document.body.prepend(logo);
  }, url);
  await sleep(1500);
  assert.ok((await regionPixels(page, '#logo', 1, 0)).filter((px) => px.slice(0, 3).every((v) => v > 140)).length > 200);
});
