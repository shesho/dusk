// What is stored in storage.sync, and what must never be written there.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { start, sleep } from './lib/harness.mjs';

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

test('the command the manifest declares turns the site off', async () => {
  await (await dusk.worker()).evaluate(() => {
    const [name] = Object.keys(chrome.runtime.getManifest().commands);
    chrome.commands.onCommand.dispatch(name, { url: 'https://command.example.org/', incognito: false });
  });
  for (let i = 0; i < 40 && !(await stored())['site:command.example.org']; i++) await sleep(50);
  assert.equal((await stored())['site:command.example.org'], 'off');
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

test('the shortcut turns one site off and back on, whatever a parent site is set to', async () => {
  const tab = { url: 'https://mail.example.org/x', incognito: false };
  const steps = async (settings) => {
    await dusk.settings(settings);
    const out = [];
    for (let i = 0; i < 2; i++) {
      await toggle(tab);
      const { 'site:mail.example.org': own = null, 'site:example.org': parent = null } = await stored();
      out.push([own, parent]);
    }
    return out;
  };
  assert.deepEqual(await steps({ mode: 'on' }), [['off', null], [null, null]]);
  assert.deepEqual(await steps({ mode: 'off' }), [['on', null], ['off', null]]);
  assert.deepEqual(await steps({ mode: 'on', sites: { 'example.org': 'off' } }), [['auto', 'off'], ['off', 'off']]);
  assert.deepEqual(await steps({ mode: 'off', sites: { 'example.org': 'off' } }), [['on', 'off'], ['off', 'off']]);
  assert.deepEqual(await steps({ mode: 'auto', sites: { 'mail.example.org': 'on' } }), [['off', null], ['on', null]]);
  assert.deepEqual(await steps({ mode: 'auto', sites: { 'example.org': 'on', 'mail.example.org': 'auto' } }), [['off', 'on'], ['auto', 'on']]);
  assert.deepEqual(await steps({ mode: 'auto', sites: { 'example.org': 'on' } }), [['off', 'on'], [null, 'on']]);
});

test('the shortcut does not bring back what was replaced by a later choice', async () => {
  const host = 'later.example.org';
  const tab = { url: `https://${host}/`, incognito: false };
  await dusk.settings({ mode: 'auto', sites: { [host]: 'on' } });
  await toggle(tab);
  await dusk.settings({ mode: 'auto' });
  await dusk.settings({ mode: 'auto', sites: { [host]: 'off' } });
  await toggle(tab);
  assert.deepEqual(await stored(), { mode: 'auto' });
});

test('two quick presses of the shortcut both count', async () => {
  const worker = await dusk.worker();
  await worker.evaluate(() => {
    const tab = { url: 'https://quick.example.org/', incognito: false };
    return Promise.all([duskWorker.toggleSite(tab), duskWorker.toggleSite(tab)]);
  });
  assert.deepEqual(await stored(), { mode: 'auto' });
});

test('hundreds of old settings are carried over at once', async () => {
  const worker = await dusk.worker();
  const count = await worker.evaluate(async () => {
    await chrome.storage.sync.set({ sites: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`s${i}.example.org`, 'off'])) });
    await migrate();
    return Object.keys((await DuskSettings.load()).sites).length;
  });
  assert.equal(count, 200);
});

test('writing one site leaves entries that arrived meanwhile, and old settings do not overwrite newer ones', async () => {
  const worker = await dusk.worker();
  const after = await worker.evaluate(async () => {
    const seen = await DuskSettings.load();
    await chrome.storage.sync.set({ 'site:arrived.example.org': 'off', 'site:both.example.org': 'auto' });
    await DuskSettings.saveSite(DuskSettings.withSite(seen, 'mine.example.org', 'on'), 'mine.example.org');
    await chrome.storage.sync.set({ sites: { 'both.example.org': 'on', 'old.example.org': 'auto' } });
    await migrate();
    await migrate();
    return chrome.storage.sync.get(null);
  });
  assert.deepEqual(after, {
    mode: 'auto', 'site:arrived.example.org': 'off', 'site:both.example.org': 'auto',
    'site:mine.example.org': 'on', 'site:old.example.org': 'auto',
  });
});

test('no stored host can keep the other registrations out', async () => {
  await dusk.settings({ mode: 'on', sites: { 'a*b.example.org': 'off', 'a:b': 'off', 'example.org': 'off', 'docs.example.org': 'auto' } });
  const ids = await (await dusk.worker()).evaluate(async () =>
    (await chrome.scripting.getRegisteredContentScripts()).map((s) => [s.id, s.js.includes('content/flag-on.js'), s.js.includes('content/flag-site.js')]));
  const iso = Object.fromEntries(ids.filter(([id]) => id.startsWith('dusk:iso:')).map(([id, ...flags]) => [id.slice(9), flags]));
  assert.deepEqual(iso, { default: [true, false], 'site:docs.example.org': [true, false] });
});
