// Pages at the edge between dark and light, and pages that are neither for a moment while a view changes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, state, sleep } from './lib/harness.mjs';

let dusk;
before(async () => { dusk = await start(); });
after(async () => dusk?.close());

const visit = async (kind, run) => {
  const page = await dusk.open(`/shapes.html?kind=${kind}`);
  await sleep(500);
  try {
    await run(page);
  } finally {
    await page.close();
  }
};
// every state the page has within `ms` of going to its next view
const states = (page, ms) => page.evaluate((ms) => new Promise((resolve) => {
  const out = [], begun = performance.now();
  const frame = () => {
    const now = document.documentElement.dataset.dusk;
    if (out.at(-1) !== now) out.push(now);
    if (performance.now() - begun < ms) requestAnimationFrame(frame);
    else resolve(out);
  };
  frame();
  window.nav();
}), ms);

test('light layers that do not make a page light', async () => {
  for (const kind of ['darkoverlight', 'blend', 'mask', 'scrimstatic', 'glass', 'thin']) {
    await visit(kind, async (page) => assert.match(await state(page), /\bdark\b/, kind));
  }
});

test('light glass written as a gradient does', () => visit('lightgrad', async (page) => assert.match(await state(page), /\bon\b/)));

for (const [kind, what] of [['vt', 'dark, view transition'], ['vtl', 'light, view transition'], ['fade', 'dark, fading in'],
  ['empty', 'light, empty while loading'], ['emptyd', 'dark, empty while loading'], ['scrim', 'dark, under a light veil']]) {
  test(`going to another view does not switch themes (${what})`, () => visit(kind, async (page) => {
    for (let i = 0; i < 2; i++) assert.equal((await states(page, 2200)).length, 1);
  }));
}

for (const kind of ['toggle', 'toggle2']) {
  test(`a page over a darkened wallpaper that turns dark itself is left alone (${kind})`, () => visit(kind, async (page) => {
    await sleep(700);
    assert.match((await states(page, 1500)).at(-1), /\bdark\b/);
  }));
}
