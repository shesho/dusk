// A change of settings with other tabs open: one that does not answer must not hold up the page being looked at, and
// has to be right once it is back.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { start, settled, state, sleep } from './lib/harness.mjs';

let dusk;
let stuck; // a server that never answers
before(async () => {
  dusk = await start();
  stuck = createServer(() => {}).listen(0, '127.0.0.1');
});
after(async () => {
  stuck?.closeAllConnections();
  stuck?.close();
  await dusk?.close();
});
let opened = [];
afterEach(async () => {
  for (const page of opened.splice(0)) await page.close();
});

const open = async (url, options) => {
  const page = await dusk.open(url, { scheme: 'light', ...options });
  opened.push(page);
  return page;
};

// What the popup does: write the setting, wait for nobody.
const choose = async (mode) => (await dusk.worker()).evaluate((m) => DuskSettings.save({ mode: m }), mode);

const lifecycle = async (page, value) => {
  const cdp = await page.createCDPSession();
  await cdp.send('Page.setWebLifecycleState', { state: value });
  await cdp.detach();
};

// Switches back and forth before three seconds are over; how long each switch took to show on `page`.
async function switches(page, count = 6, gap = 700) {
  await page.bringToFront();
  await page.evaluate(() => {
    window.seen = [];
    new MutationObserver(() => {
      const tokens = document.documentElement.getAttribute('data-dusk').split(' ');
      const now = tokens.find((t) => t === 'on' || t === 'off');
      if (now && !tokens.includes('hold') && seen.at(-1)?.[0] !== now) seen.push([now, Date.now()]);
    }).observe(document.documentElement, { attributeFilter: ['data-dusk'] });
  });
  const sent = [];
  for (let i = 0; i < count; i++) {
    sent.push(Date.now());
    await choose(i % 2 ? 'auto' : 'on');
    await sleep(gap);
  }
  const seen = await page.evaluate(() => seen);
  assert.deepEqual(seen.map(([now]) => now), sent.map((_, i) => (i % 2 ? 'off' : 'on')), 'every switch shows');
  return seen.map(([, at], i) => at - sent[i]);
}

const quick = (t, times) => {
  t.diagnostic(`${times.join(', ')} ms`);
  assert.ok(Math.max(...times) < 600, `${times.join(', ')} ms`);
};

test('a sleeping tab does not delay the next switch, and wakes up to the last one', async (t) => {
  await dusk.settings();
  const asleep = await open('/basic.html', { expect: 'off' });
  await lifecycle(asleep, 'frozen');
  const page = await open('/basic.html', { expect: 'off' });
  quick(t, await switches(page, 5)); // ends on "on"
  await lifecycle(asleep, 'active');
  await settled(asleep, 'on');
});

test('a tab with a dialog open does not delay the next switch', async (t) => {
  await dusk.settings();
  const asking = await open('/basic.html', { expect: 'off' });
  const dialog = new Promise((resolve) => asking.once('dialog', resolve));
  asking.evaluate(() => alert('?')).catch(() => {});
  const shown = await dialog;
  const page = await open('/basic.html', { expect: 'off' });
  quick(t, await switches(page));
  await shown.accept();
  await settled(asking, 'off');
});

test('a frame that never loads does not delay the next switch', async (t) => {
  await dusk.settings();
  const waiting = await open('/basic.html', { expect: 'off' });
  await waiting.evaluate((src) => {
    document.body.append(Object.assign(document.createElement('iframe'), { src }));
  }, `http://127.0.0.1:${stuck.address().port}/`);
  const page = await open('/basic.html', { expect: 'off' });
  quick(t, await switches(page));
});

for (const last of ['off', 'on']) {
  test(`a tab without Dusk that slept through the switches: ${last} when it wakes`, async () => {
    await dusk.settings({ mode: 'off' });
    const asleep = await open('/basic.html', { wait: false });
    await lifecycle(asleep, 'frozen');
    const page = await open('/basic.html', { wait: false });
    await page.bringToFront();
    for (const mode of ['on', 'off', 'on', ...(last === 'off' ? ['off'] : [])]) {
      await choose(mode);
      await sleep(300);
    }
    await settled(page, last);
    await lifecycle(asleep, 'active');
    if (last === 'on') return settled(asleep, 'on');
    await sleep(1000);
    assert.equal(await state(asleep), null, 'nothing is put into a page while Dusk is off');
  });
}

test('every tab follows, however many there are and however fast the switches', async () => {
  await dusk.settings();
  const pages = [];
  for (let i = 0; i < 12; i++) pages.push(await open('/basic.html', { expect: 'off' }));
  for (const mode of ['on', 'auto', 'on', 'auto', 'on']) {
    await choose(mode);
    await sleep(40);
  }
  for (const page of pages) await settled(page, 'on');
});
