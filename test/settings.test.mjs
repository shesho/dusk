// What is stored in storage.sync, and what must never be written there.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './lib/harness.mjs';

let dusk;
before(async () => (dusk = await start()));
after(async () => dusk?.close());
beforeEach(async () => dusk.settings());

const stored = async () => (await dusk.worker()).evaluate(() => chrome.storage.sync.get(null));

test('each site is an item of its own, so hundreds of them fit', async () => {
  const sites = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`a-rather-long-host-name-${i}.example.org`, 'off']));
  await dusk.settings({ sites });
  const items = await stored();
  assert.equal(Object.keys(items).filter((key) => key.startsWith('site:')).length, 400);
  await dusk.settings();
  assert.deepEqual(Object.keys(await stored()), ['mode']);
});

const toggle = (tab) =>
  dusk.worker().then((worker) => worker.evaluate((t) => globalThis.duskWorker.toggleSite(t), tab));

test('the shortcut saves a site setting, but not from a private window', async () => {
  await toggle({ url: 'https://private.example.org/x', incognito: true });
  assert.deepEqual(Object.keys(await stored()), ['mode']);
  await toggle({ url: 'https://public.example.org/x', incognito: false });
  assert.equal((await stored())['site:public.example.org'], 'off');
});

test('settings from the single-item format are carried over', async () => {
  const worker = await dusk.worker();
  const after = await worker.evaluate(async () => {
    await chrome.storage.sync.set({ sites: { 'old.example.org': 'on' } });
    await migrate();
    return chrome.storage.sync.get(null);
  });
  assert.equal(after['site:old.example.org'], 'on');
  assert.equal(after.sites, undefined);
});
