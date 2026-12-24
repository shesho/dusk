// Text that takes its colour from an element on a surface that stays, while its own surface goes dark.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, colorOf, sleep } from './lib/harness.mjs';
import { luminance, contrast, parse } from './lib/color.mjs';

let dusk, page;
before(async () => {
  dusk = await start();
  page = await dusk.open('/inherited-ink.html', { height: 1400 });
  await sleep(300);
});
after(async () => dusk?.close());

const bg = selector => colorOf(page, selector);
const fg = (selector, property = 'color') => colorOf(page, selector, property);
const readable = (text, surface, what) =>
  assert.ok(contrast(text, surface) >= 4.5, `${what}: ${text} on ${surface} is ${contrast(text, surface).toFixed(2)}:1`);

test('a box that goes dark on a surface that stays has readable text, however its white is given', async () => {
  assert.ok(luminance(await bg('#kept')) > .4, 'the surface around stays');
  for (const box of ['#in-link', '#white', '#variable', '#attribute', '#grey', '#reset', '#reset-variable', '#own',
    '#nested', '#conditional', '#cell']) {
    const surface = await bg(box);
    assert.ok(luminance(surface) < .1, `${box} goes dark: ${surface}`);
    readable(await fg(box), surface, box);
  }
});

test('what is further inside such a box is readable too', async () => {
  for (const [inner, box] of [['#deeper', '#white'], ['#plain-link', '#white'], ['#reset-inside', '#reset-apart-box']]) {
    readable(await fg(inner), await bg(box), inner);
  }
  assert.ok(luminance(await fg('#reset-button')) > .4, 'a button without a background that inherits its colour');
  readable(await fg('#icon', 'fill'), await bg('#grey'), 'icon in the text colour');
});

test('a shadow root on such a surface is no different', async () => {
  const [text, surface] = (await page.evaluate(() => {
    const style = getComputedStyle(document.querySelector('#host').shadowRoot.querySelector('.w'));
    return [style.color, style.backgroundColor];
  })).map(parse);
  assert.ok(luminance(surface) < .1);
  readable(text, surface, 'in the shadow root');
});

test('text that stays on the surface keeps its colour, and so does what the browser colours itself', async () => {
  readable(await fg('#on-kept'), await bg('#kept'), 'text on the surface');
  assert.ok(contrast(await fg('#kept-link'), await fg('#kept')) > 1.2, 'a link still looks like one');
  assert.ok(contrast(await fg('#font'), [0, 51, 0]) < 1.1, 'an old colour attribute still counts');
  const near = (a, b) => a.every((v, i) => Math.abs(v - (b[i] ?? 1)) < 2);
  assert.ok(near(await fg('#on-page'), await fg('body')), 'nothing changes on the page itself');
});

test('a yellow box that names no text colour keeps its dark ink inside another surface that stays', async () => {
  assert.ok(luminance(await bg('#yellow')) > .6);
  readable(await fg('#red'), await bg('#red'), 'red');
  for (const box of ['#yellow', '#yellow-variant']) readable(await fg(box), await bg(box), box);
});

test('a box that shows the surface that stays has the text of that surface', async () => {
  assert.deepEqual(await fg('#clear'), await fg('#header'));
});

test('a colour the page gives in a layer is not overruled', async () => {
  for (const box of ['#layered', '#layered-faint']) readable(await fg(box), await bg(box), box);
  const there = await fg('#layered'), here = await fg('#layered-page');
  assert.ok(there.every((v, i) => Math.abs(v - (here[i] ?? 1)) < 2), `${there} is not ${here}`);
});

test('it follows a surface that changes, and turning off restores the light colours', async () => {
  await page.evaluate(() => document.querySelector('#kept').className = 'link white');
  await sleep(300);
  readable(await fg('#on-kept'), await bg('#kept'), 'the surface went dark');
  readable(await fg('#white'), await bg('#white'), 'and what is on it');
  await page.evaluate(() => document.querySelector('#kept').className = 'kept');
  await sleep(300);
  readable(await fg('#on-kept'), await bg('#kept'), 'it stays again');
  readable(await fg('#white'), await bg('#white'), 'a box that goes dark on it');
  await dusk.settings({ mode: 'off' });
  await sleep(500);
  assert.deepEqual((await fg('#in-link')).slice(0, 3), [22, 22, 19]);
  assert.deepEqual((await bg('#in-link')).slice(0, 3), [255, 255, 255]);
});
