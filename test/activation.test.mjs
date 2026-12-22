// Requirements 1 and 3: follow the system live; Auto / On / Off globally and per site, applied live.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { start, state, settled, colorOf, pixelAt, sleep } from './lib/harness.mjs';
import { luminance } from './lib/color.mjs';

let dusk;
before(async () => (dusk = await start()));
after(async () => dusk?.close());
beforeEach(async () => dusk.settings());

const isDark = (pixel) => pixel.every((c) => c >= 24 && c <= 48);
const isWhite = (pixel) => pixel.every((c) => c >= 250);
const paper = (page) => pixelAt(page, '#para', 0.98, 0.5);

test('follows the system setting live, without reload', async () => {
  const page = await dusk.open('/basic.html', { scheme: 'light' });
  await page.evaluate(() => (window.sameDocument = true));
  assert.ok(isWhite(await paper(page)), 'light system: white');

  await dusk.scheme(page, 'dark');
  await settled(page, 'on');
  assert.ok(isDark(await paper(page)), 'dark system: soft grey, got ' + (await paper(page)));

  await dusk.scheme(page, 'light');
  await settled(page, 'off');
  assert.ok(isWhite(await paper(page)), 'light again');
  assert.equal(await page.evaluate(() => window.sameDocument), true);
  await page.close();
});

test('global On themes under a light system, global Off leaves a dark system alone', async () => {
  await dusk.settings({ mode: 'on' });
  const on = await dusk.open('/basic.html', { scheme: 'light' });
  assert.ok(isDark(await paper(on)));

  await dusk.settings({ mode: 'off' });
  await settled(on, 'off');
  assert.ok(isWhite(await paper(on)), 'the open tab reverted live');

  const off = await dusk.open('/basic.html', { wait: false });
  await sleep(500);
  assert.equal(await state(off), null, 'nothing is injected into a new page');
  assert.equal(await off.evaluate(() => document.adoptedStyleSheets.length), 0);
  assert.ok(isWhite(await paper(off)));
  await on.close();
  await off.close();
});

test('a per-site Off covers that site only and applies to open tabs', async () => {
  const here = await dusk.open('/basic.html');
  const there = await dusk.open(dusk.site.ip + '/basic.html');
  assert.ok(isDark(await paper(here)));
  assert.ok(isDark(await paper(there)));

  await dusk.settings({ sites: { localhost: 'off' } });
  await settled(here, 'off');
  assert.ok(isWhite(await paper(here)), 'localhost reverted live');
  assert.ok(isDark(await paper(there)), '127.0.0.1 is unaffected');

  const fresh = await dusk.open('/basic.html', { wait: false });
  await sleep(500);
  assert.equal(await state(fresh), null, 'an off site gets no script at all');
  assert.ok(isWhite(await paper(fresh)));

  await dusk.settings();
  await settled(here, 'on');
  await settled(fresh, 'on');
  assert.ok(isDark(await paper(here)), 'back on live');
  assert.ok(isDark(await paper(fresh)), 'injected into a tab that had nothing');
  for (const page of [here, there, fresh]) await page.close();
});

test('a per-site On works under global Off and a light system', async () => {
  await dusk.settings({ mode: 'off', sites: { localhost: 'on' } });
  const themed = await dusk.open('/basic.html', { scheme: 'light' });
  assert.ok(isDark(await paper(themed)));
  const other = await dusk.open(dusk.site.ip + '/basic.html', { wait: false });
  await sleep(500);
  assert.ok(isWhite(await paper(other)));
  await themed.close();
  await other.close();
});

test('a site whose entry says Auto does as Everywhere does, live and on new pages', async () => {
  const sites = { localhost: 'auto' };
  await dusk.settings({ mode: 'auto', sites });
  const page = await dusk.open('/basic.html', { scheme: 'light', expect: 'off' });
  const dark = await dusk.open('/dark.html', { scheme: 'light', expect: 'off' });
  await dusk.settings({ mode: 'on', sites });
  await settled(page, 'on');
  assert.ok(isDark(await paper(page)));
  await settled(dark, 'dark'); // a site set to On would be themed all the same
  await page.reload();
  await settled(page, 'on');
  await dark.reload();
  await settled(dark, 'dark');

  await dusk.settings({ mode: 'off', sites });
  await settled(page, 'off');
  await page.reload();
  await sleep(500);
  assert.equal(await state(page), null, 'nothing is injected');
  for (const p of [page, dark]) await p.close();
});

test('frames follow the top page, same and cross origin, live', async () => {
  const page = await dusk.open('/sources.html');
  const frameColors = async () => {
    const out = [];
    for (const frame of page.frames().slice(1)) {
      out.push(await frame.evaluate(() => getComputedStyle(document.body).backgroundColor));
    }
    return out;
  };
  const dark = (await frameColors()).map((c) => luminance(c));
  assert.equal(dark.length, 2);
  assert.ok(dark.every((l) => l < 0.03), 'both frames dark: ' + dark);

  await dusk.scheme(page, 'light');
  await settled(page, 'off');
  await sleep(300);
  assert.deepEqual(await frameColors(), ['rgb(255, 255, 255)', 'rgb(255, 255, 255)']);
  await page.close();
});

test('frames follow a page that turns dark by itself', async () => {
  const page = await dusk.open('/sources.html', { expect: 'on' });
  const frames = page.frames().slice(1);
  assert.equal(frames.length, 2);
  for (const frame of frames) await settled(frame, 'on');
  await page.evaluate(() => {
    const style = document.createElement('style');
    style.textContent = '.night, .night body, .night body * { background: #111 !important; color: #eee !important }';
    document.head.append(style);
    document.documentElement.className = 'night';
  });
  await settled(page, 'dark');
  for (const frame of frames) await settled(frame, 'dark');
  await page.close();
});

test('a page restored from the back/forward cache catches up with the settings', async () => {
  const page = await dusk.open('/frame.html', { expect: 'on' });
  await page.evaluate(() => addEventListener('pageshow', (event) => (window.persisted = event.persisted)));
  await page.goto(dusk.site.url + '/flash.html', { waitUntil: 'load' });
  await settled(page, 'on');
  await dusk.settings({ mode: 'off' }); // the page in the cache hears nothing of this
  await page.goBack();
  await page.waitForFunction(() => location.pathname === '/frame.html', { polling: 50 });
  assert.equal(await page.evaluate(() => window.persisted), true,
    'Chrome did not restore the page from the back/forward cache, so this test shows nothing');
  await settled(page, 'off');
  await page.close();
});

test('backgrounds are soft grey, never pure black', async () => {
  for (const name of ['basic', 'substack', 'airline']) {
    const page = await dusk.open(`/${name}.html`);
    const background = await colorOf(page, 'body').then((c) => (c[3] ? c : colorOf(page, 'html')));
    assert.ok(background.slice(0, 3).every((v) => v >= 24 && v <= 45), `${name}: ${background}`);
    await page.close();
  }
});
