// Requirement 4: pages that are already dark are left alone.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { start, settled, snapshot, state, colorOf, sleep } from './lib/harness.mjs';
import { luminance } from './lib/color.mjs';

let dusk;
before(async () => (dusk = await start()));
after(async () => dusk?.close());
beforeEach(async () => dusk.settings());

for (const name of ['dark', 'dark-scheme']) {
  test(`${name}.html is left alone`, async () => {
    const light = await dusk.open(`/${name}.html`, { scheme: 'light' });
    // Same system scheme for both reads: compare with Dusk off under a dark system.
    await dusk.settings({ mode: 'off' });
    const plain = await dusk.open(`/${name}.html`, { wait: false });
    await sleep(400);
    const original = await snapshot(plain);
    await dusk.settings();

    const page = await dusk.open(`/${name}.html`);
    assert.match(await state(page), /\bdark\b/);
    const themed = await snapshot(page);
    assert.deepEqual(themed.computed, original.computed);
    assert.deepEqual(themed.sheets, original.sheets);
    for (const p of [light, plain, page]) await p.close();
  });
}

test('a dark hero on a light page is not a dark page', async () => {
  const page = await dusk.open('/dark-hero.html');
  assert.match(await state(page), /\bon\b/);
  assert.ok(luminance(await colorOf(page, '#card')) < 0.03, 'light content became dark');
  assert.ok(luminance(await colorOf(page, '#hero')) < 0.02, 'the hero stays dark');
  assert.ok(luminance(await colorOf(page, '#hero-title', 'color')) > 0.6);
  await page.close();
});

test('site On themes a page even if it looks dark', async () => {
  await dusk.settings({ sites: { localhost: 'on' } });
  const page = await dusk.open('/dark.html');
  assert.match(await state(page), /\bon\b/);
  assert.ok(luminance(await colorOf(page, '#chip')) < 0.05, 'the light chip is darkened');
  await page.close();
});

test('a page that switches to its own dark theme is released, and taken back when it switches off', async () => {
  const page = await dusk.open('/basic.html');
  await page.evaluate(() => {
    const style = document.createElement('style');
    style.textContent = 'html.night, html.night body { background: #101216; color: #e6e6e6 }';
    document.head.append(style);
  });
  await sleep(1200);
  await page.evaluate(() => document.documentElement.classList.add('night'));
  await settled(page, 'dark');
  assert.deepEqual(await colorOf(page, 'body'), [16, 18, 22, 1], "the page's own colour, untouched");
  await sleep(1200);
  await page.evaluate(() => document.documentElement.classList.remove('night'));
  await settled(page, 'on');
  assert.ok(luminance(await colorOf(page, '#card')) < 0.03);
  await page.close();
});

test('an app shell that mounts a dark UI after load is detected', async () => {
  const page = await dusk.open('/dark-scheme.html', { scheme: 'light' });
  await page.close();
  const spa = await dusk.open('/frame.html');
  await sleep(1200);
  await spa.evaluate(() => {
    document.body.innerHTML = '<div style="position:fixed;inset:0;background:#0d1117;color:#eee">app</div>';
  });
  await settled(spa, 'dark');
  await spa.close();
});

test('a theme chosen by color-scheme alone is told apart, and a light page stays themed', async () => {
  const page = await dusk.open('/light-dark.html');
  await page.bringToFront();
  assert.match(await state(page), /\bon\b/);
  // changes that send the watcher looking: the look says dark, the originals say light
  await page.evaluate(() => document.body.classList.add('loaded'));
  await sleep(1500);
  assert.match(await state(page), /\bon\b/);
  await page.evaluate(() => document.documentElement.classList.add('night'));
  await settled(page, 'dark');
  await page.close();
});
