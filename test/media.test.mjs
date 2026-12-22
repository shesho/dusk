// Text the page lays over a light picture keeps its own colours; so do tints on blending layers and the other things
// declarations alone get wrong: fades, icons cut by a mask or drawn as SVG backgrounds.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, settled, styleOf, colorOf, pixelAt, regionPixels, snapshot, sleep } from './lib/harness.mjs';
import { luminance, parse } from './lib/color.mjs';

let dusk;
let page;
before(async () => {
  dusk = await start();
  page = await dusk.open('/media.html', { height: 1600 });
  await page.waitForFunction(() => document.querySelector('#on-video').getAnimations().length > 0, { timeout: 8000 });
  await sleep(600);
});
after(async () => dusk?.close());

const inShadow = () => document.querySelector('#host').shadowRoot.querySelector('#on-shadow');
const lum = async (selector, property = 'color') => luminance(await colorOf(page, selector, property));
const inked = async (selector) => (await lum(selector)) < 0.1;
const lifted = async (selector) => (await lum(selector)) > 0.4;

test('dark text over a light image, background, canvas or video keeps its own colour', async () => {
  for (const s of ['#inherits', '#own', '#on-tile', '#on-canvas', '#on-video', '#on-ribbon']) {
    assert.ok(await inked(s), `${s} ${await styleOf(page, s, 'color')}`);
  }
  assert.ok((await lum('#outline')) < 0.2, 'a link keeps its blue');
  const shadow = await page.evaluate(`getComputedStyle((${inShadow})()).color`);
  assert.ok(luminance(parse(shadow)) < 0.1, `in a shadow root: ${shadow}`);
});

test('a picture from another origin is read through the worker', async () => {
  await page.waitForFunction(() => document.querySelector('#on-cross').getAnimations().length > 0, { timeout: 8000 });
  assert.ok(await inked('#on-cross'));
});

test('a lifted image over a light picture goes back to its own dark ink', async () => {
  assert.equal(await styleOf(page, '#heading', 'filter'), 'none');
});

test('light text over a dark photo stays, and so does text that is not over a light picture', async () => {
  assert.equal(await styleOf(page, '#on-dark', 'color'), 'rgb(255, 255, 255)');
  assert.equal(await styleOf(page, '#light-words', 'color'), 'rgb(255, 255, 255)');
  for (const s of ['#under-ribbon', '#on-panel', '#beside']) assert.ok(await lifted(s), `${s} ${await styleOf(page, s, 'color')}`);
});

test('pictures and page content are not touched', async () => {
  assert.equal(await styleOf(page, '#light > img', 'filter'), 'none');
  assert.deepEqual((await pixelAt(page, '#light > img', 0.9, 0.9)).map((v) => v > 230), [true, true, true]);
  assert.equal(await page.$eval('#inherits', (el) => el.getAttribute('style')), null);
});

test('a tint on a blending layer keeps its own channels, so the mix keeps its hue', async () => {
  const tint = parse(await styleOf(page, '#tint', 'color'));
  assert.ok(tint[0] < 20 && tint[2] > 200, `${tint}`);
  // the solid insides of the letters (anti-aliased edges lean green, here as with the light scheme)
  const ink = (await regionPixels(page, '#under', 1, 0)).filter((p) => Math.max(...p) > 90);
  const blue = ink.filter(([, g, b]) => b > g + 20).length;
  assert.ok(ink.length > 100 && blue > ink.length * 0.7, `${blue} of ${ink.length} pixels are blue-grey`);
});

test('a fade to the page colour fades to the dark page', async () => {
  for (const [s, pseudo] of [['#fade', '::after'], ['#fade-plain', null]]) {
    const image = await styleOf(page, s, 'background-image', pseudo);
    assert.match(image, /gradient/, s);
    assert.doesNotMatch(image, /rgb\(255, 255, 255\)\)$/, s);
  }
});

test('an icon cut by a mask rule is inked even where another rule gives its colour', async () => {
  assert.ok(await lifted('#shape'), '#shape');
  assert.ok((await lum('#shape', 'background-color')) > 0.35, await styleOf(page, '#shape', 'background-color'));
});

test('black-ink SVG backgrounds are lifted, not coloured ones, and not on a surface that stays', async () => {
  for (const s of ['#svg-icon', '#svg-default']) {
    const centre = await pixelAt(page, s);
    assert.ok(centre.every((v) => v > 150), `${s} ${centre}`);
  }
  assert.ok((await pixelAt(page, '#svg-yellow')).every((v) => v < 60), 'dark on yellow');
  assert.ok((await pixelAt(page, '#svg-color', 0.2, 0.2)).every((v) => v < 60), 'two-tone art as drawn');
});

test('text far down is looked at when it comes near, and flags follow the picture', async () => {
  assert.equal(await page.$eval('#on-far', (el) => el.getAnimations().length), 0);
  await page.evaluate(() => document.querySelector('#on-far').scrollIntoView());
  await page.waitForFunction(() => document.querySelector('#on-far').getAnimations().length > 0, { timeout: 8000 });
  assert.ok(await inked('#on-far'));
  await page.evaluate(() => (document.querySelector('#far > img').src = '/img/scene-dark.png'));
  await page.waitForFunction(() => !document.querySelector('#on-far').getAnimations().length, { timeout: 8000 });
  assert.ok(await lifted('#on-far'));
});

test('copying sees the originals, and turning off restores exactly', async () => {
  await dusk.settings({ mode: 'off' });
  const fresh = await dusk.open('/media.html', { height: 1600, wait: false });
  await sleep(800);
  // (the video's frames are not part of the comparison)
  const before = await snapshot(fresh);
  await dusk.settings();
  await settled(fresh, 'on');
  await fresh.waitForFunction(() => document.querySelector('#inherits').getAnimations().length > 0, { timeout: 8000 });
  const during = await fresh.evaluate(() => {
    let seen;
    addEventListener('copy', () => (seen = getComputedStyle(document.querySelector('#under-ribbon')).color), { once: true });
    document.dispatchEvent(new ClipboardEvent('copy', { bubbles: true }));
    return seen;
  });
  assert.equal(during, 'rgb(29, 29, 31)');
  await sleep(100);
  await dusk.settings({ mode: 'off' });
  await settled(fresh, 'off');
  assert.equal(await fresh.evaluate(() => document.getAnimations().length), 0);
  assert.deepEqual(await snapshot(fresh), before);
  await fresh.close();
  await dusk.settings();
});

test('a picture given by nested CSS is found', async () => {
  const other = await dusk.open('/basic.html');
  await other.evaluate(() => {
    const picture = 'background-image: url(/img/scene-light.png); background-size: cover';
    document.head.appendChild(document.createElement('style')).textContent = `
      .wrap { & .by-amp { ${picture} } .bare { ${picture} } & > .child { @media (min-width: 1px) { ${picture} } } }
      .media { @media (min-width: 1px) { ${picture} } }
      .nest h2 { color: #222; height: 60px; margin: 0 }`;
    document.body.insertAdjacentHTML('afterbegin', `<div class="wrap nest"><div class="by-amp"><h2>amp</h2></div>
      <div class="bare"><h2>bare</h2></div><div class="child"><h2>child</h2></div></div>
      <div class="media nest"><h2>media</h2></div>`);
  });
  await sleep(1500);
  const colours = await other.$$eval('.nest h2', (all) => all.map((h) => [h.textContent, getComputedStyle(h).color]));
  for (const [name, colour] of colours) assert.ok(luminance(parse(colour)) < 0.1, `${name}: ${colour}`);
  await other.close();
});
