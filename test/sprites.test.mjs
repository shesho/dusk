// Icons a style sheet puts in place of a box (`content: url()`), and fields that lie under a label with their own words.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, settled, styleOf, regionPixels, snapshot, sleep } from './lib/harness.mjs';

let dusk;
let page;
before(async () => {
  dusk = await start();
  page = await dusk.open('/sprites.html', { height: 1000 });
  for (const s of ['#dark', '#elsewhere']) {
    await page.waitForFunction((q) => getComputedStyle(document.querySelector(q)).filter !== 'none', { timeout: 8000 }, s);
  }
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#layer'), '::before').filter !== 'none', { timeout: 8000 });
  await page.waitForFunction(() => document.querySelector('#under').getAnimations().length > 0, { timeout: 8000 });
  await sleep(300);
});
after(async () => dusk?.close());

const count = async (selector, test) => (await regionPixels(page, selector, 1, 0)).filter(test).length;
const bright = (p) => p.every((v) => v > 140);

test('icons in a strip behind a window are lifted: from a variable, from another origin, in a layer', async () => {
  for (const s of ['#w-dark', '#w-elsewhere', '#layer']) assert.ok(await count(s, bright) > 60, s);
});

test('a coloured icon of the same strip keeps its colour', async () => {
  assert.ok(await count('#w-blue', ([r, g, b]) => Math.abs(r - 66) < 12 && Math.abs(g - 133) < 12 && Math.abs(b - 244) < 12) > 60);
});

test('on a surface that stays light the icon stays dark', async () => {
  assert.equal(await styleOf(page, '#yellow', 'filter'), 'none');
  assert.ok(await count('#w-yellow', (p) => p.every((v) => v < 90)) > 60);
});

test("photos, large art, text and the page's own filters are left alone", async () => {
  for (const s of ['#photo', '#art']) assert.equal(await styleOf(page, s, 'filter'), 'none', s);
  assert.equal(await styleOf(page, '#words', 'filter', '::before'), 'none');
  assert.equal(await styleOf(page, '#filtered', 'filter'), 'opacity(0.9)');
});

const alpha = (s) => page.$eval(s, (el) => {
  const c = getComputedStyle(el).webkitTextFillColor;
  return c === 'rgba(0, 0, 0, 0)' || c === 'transparent' ? 0 : 1;
});

test('a field under a label with the same words is hidden, others are not', async () => {
  assert.equal(await alpha('#under'), 0);
  assert.equal(await alpha('#label'), 1);
  assert.equal(await alpha('#other'), 1);
  assert.equal(await alpha('#search'), 1);
});

test('a field shows its text at once while in use, and nothing is written into the page', async () => {
  assert.equal(await page.$eval('#under', (el) => {
    el.focus();
    return el.getAnimations().length;
  }), 0);
  await sleep(700);
  assert.equal(await alpha('#under'), 1);
  await page.$eval('#under', (el) => el.blur());
  await page.waitForFunction(() => document.querySelector('#under').getAnimations().length > 0, { timeout: 8000 });
  assert.equal(await page.$eval('#under', (el) => el.outerHTML), '<input id="under" value="Budget for the trip">');
});

test('turning off restores exactly', async () => {
  await dusk.settings({ mode: 'off' });
  const fresh = await dusk.open('/sprites.html', { height: 1000, wait: false });
  await sleep(500);
  const before = await snapshot(fresh);
  await dusk.settings();
  await settled(fresh, 'on');
  await fresh.waitForFunction(() => getComputedStyle(document.querySelector('#dark')).filter !== 'none' &&
    document.querySelector('#under').getAnimations().length > 0, { timeout: 8000 });
  await dusk.settings({ mode: 'off' });
  await settled(fresh, 'off');
  assert.deepEqual(await snapshot(fresh), before);
  await fresh.close();
  await dusk.settings();
});
