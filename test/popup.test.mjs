// The popup: shows what is happening on the page, and changes it.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { start, settled, state, sleep } from './lib/harness.mjs';
import { luminance } from './lib/color.mjs';

let dusk;
before(async () => (dusk = await start()));
after(async () => dusk?.close());
beforeEach(async () => dusk.settings());

async function popupFor(page, scheme = 'dark') {
  const worker = await dusk.worker();
  const tabs = await worker.evaluate(async () => (await chrome.tabs.query({})).map((t) => ({ id: t.id, url: t.url })));
  const tab = tabs.findLast((t) => t.url === page.url());
  const popup = await dusk.browser.newPage();
  await popup.setViewport({ width: 320, height: 480 });
  await dusk.scheme(popup, scheme);
  await popup.goto(`chrome-extension://${await dusk.extensionId()}/popup/popup.html?tabId=${tab.id}`);
  await popup.waitForFunction(() => document.querySelector('#status').textContent.trim(), { polling: 50 });
  return popup;
}
const status = (popup) => popup.$eval('#status', (e) => e.textContent);
const checked = (popup, group) => popup.$$eval(`#${group} [aria-checked="true"]`, (b) => b.map((x) => x.dataset.mode));
const waitStatus = (popup, text) =>
  popup.waitForFunction((t) => document.querySelector('#status').textContent === t, { polling: 50, timeout: 5000 }, text);

test('says what is happening on a light page, an already dark one, and under a light system', async () => {
  const light = await dusk.open('/basic.html');
  let popup = await popupFor(light);
  assert.equal(await status(popup), 'Dark on this page');
  assert.deepEqual(await checked(popup, 'global'), ['auto']);
  await popup.close();

  const dark = await dusk.open('/dark.html');
  popup = await popupFor(dark);
  assert.equal(await status(popup), 'Already dark, left alone');
  await popup.close();

  await light.bringToFront(); // hidden tabs get media changes only when shown
  await dusk.scheme(light, 'light');
  await settled(light, 'off');
  popup = await popupFor(light, 'light');
  assert.equal(await status(popup), 'Light, like your system');
  for (const p of [popup, light, dark]) await p.close();
});

test('turning this site off and on again from the popup changes the page live', async () => {
  const page = await dusk.open('/basic.html');
  const popup = await popupFor(page);
  await popup.bringToFront();
  await popup.click('#site [data-mode="off"]');
  await waitStatus(popup, 'Dusk is off for this site');
  await settled(page, 'off');
  assert.deepEqual(await checked(popup, 'site'), ['off']);
  await popup.click('#site [data-mode="auto"]');
  await settled(page, 'on');
  await waitStatus(popup, 'Dark on this page');
  await popup.close();
  await page.close();
});

test('the keyboard alone can change the setting', async () => {
  const page = await dusk.open('/basic.html');
  const popup = await popupFor(page);
  await popup.bringToFront();
  await popup.focus('#global [aria-checked="true"]');
  await popup.keyboard.press('ArrowLeft'); // Auto wraps to Off
  await settled(page, 'off');
  assert.deepEqual(await checked(popup, 'global'), ['off']);
  await popup.keyboard.press('ArrowRight');
  await settled(page, 'on');
  assert.deepEqual(await checked(popup, 'global'), ['auto']);
  await popup.close();
  await page.close();
});

test('the popup itself is light or dark with the system', async () => {
  const page = await dusk.open('/basic.html');
  for (const [scheme, expected] of [['light', (l) => l > 0.6], ['dark', (l) => l < 0.05]]) {
    const popup = await popupFor(page, scheme);
    const background = await popup.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const root = await popup.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
    const painted = [background, root].find((c) => !/, 0\)$/.test(c));
    assert.ok(expected(luminance(painted)), `${scheme}: ${painted}`);
    await popup.close();
  }
  await sleep(100);
  assert.ok(await state(page));
  await page.close();
});
