// A fresh install and a browser startup register the content scripts by themselves. The other tests call apply(),
// which does that itself, so this one does not use start().
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, shutdown, settled, state, sleep } from './lib/harness.mjs';
import { serve } from './lib/server.mjs';

let browser, site, worker;
before(async () => {
  site = await serve();
  browser = await launch();
  const target = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('/background/sw.js'));
  worker = await target.worker();
});
after(async () => {
  await shutdown(browser);
  site?.close();
});

// Polls until the worker has registered something, without asking it to.
async function registered() {
  for (let i = 0; i < 100; i++) {
    // (a worker that is still starting has no chrome.scripting yet)
    const count = await worker.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).length).catch(() => 0);
    if (count) return true;
    await sleep(50);
  }
  return false;
}

test('a fresh install themes a page without anything else happening', async () => {
  assert.ok(await registered(), 'registered on install');
  const page = await browser.newPage();
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  await page.goto(site.url + '/basic.html', { waitUntil: 'load' });
  await settled(page, 'on');
  assert.match(await state(page), /\bon\b/);
  await page.close();
});

test('browser startup registers again', async () => {
  assert.ok(await registered());
  await worker.evaluate(async () => {
    await chrome.scripting.unregisterContentScripts();
    chrome.runtime.onStartup.dispatch();
  });
  assert.ok(await registered(), 'registered on startup');
});
