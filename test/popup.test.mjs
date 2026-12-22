// The popup: shows what is happening on the page, and changes it.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { start, settled, state, sleep } from './lib/harness.mjs';
import { luminance } from './lib/color.mjs';

let dusk;
before(async () => (dusk = await start()));
after(async () => dusk?.close());
beforeEach(async () => dusk.settings());

async function popupFor(page, scheme = 'dark', url = page.url(), before) {
  const worker = await dusk.worker();
  const tabs = await worker.evaluate(async () => (await chrome.tabs.query({})).map((t) => ({ id: t.id, url: t.url })));
  const tab = tabs.findLast((t) => t.url === url);
  const popup = await dusk.browser.newPage();
  await popup.setViewport({ width: 320, height: 480 });
  await dusk.scheme(popup, scheme);
  await before?.(popup);
  await popup.goto(`chrome-extension://${await dusk.extensionId()}/popup/popup.html?tabId=${tab.id}`);
  await popup.waitForFunction(() => document.querySelector('#status').textContent.trim(), { polling: 50 });
  return popup;
}
const status = (popup) => popup.$eval('#status', (e) => e.textContent);
const note = (popup) => popup.$eval('#note', (e) => e.textContent);
const stored = async () => (await dusk.worker()).evaluate(() => chrome.storage.sync.get(null));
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
  await popup.click('#site [data-mode="default"]');
  await settled(page, 'on');
  await waitStatus(popup, 'Dark on this page');
  assert.deepEqual(await stored(), { mode: 'auto' });
  await popup.close();
  await page.close();
});

test('On and back to Default on a site leaves nothing that could beat Everywhere', async () => {
  const page = await dusk.open('/basic.html', { scheme: 'light', expect: 'off' });
  const popup = await popupFor(page, 'light');
  await popup.bringToFront();
  assert.equal(await note(popup), 'Follows Everywhere: Auto');
  await popup.click('#site [data-mode="on"]');
  await waitStatus(popup, 'Dark on this page');
  await popup.click('#site [data-mode="default"]');
  await waitStatus(popup, 'Light, like your system');
  assert.deepEqual(await stored(), { mode: 'auto' });
  await popup.evaluate(() => {
    window.said = [];
    new MutationObserver(() => said.push(document.querySelector('#status').textContent))
      .observe(document.querySelector('#status'), { childList: true });
  });
  await popup.click('#global [data-mode="on"]');
  await waitStatus(popup, 'Dark on this page');
  await settled(page, 'on');
  assert.equal(await note(popup), 'Follows Everywhere: On');
  assert.deepEqual([...new Set(await popup.evaluate(() => said))], ['Dark on this page']);
  await popup.close();
  await page.close();
});

test('an Auto entry from before reads as Default', async () => {
  await dusk.settings({ mode: 'on', sites: { localhost: 'auto' } });
  const page = await dusk.open('/basic.html', { scheme: 'light', expect: 'on' });
  const popup = await popupFor(page, 'light');
  assert.deepEqual(await checked(popup, 'site'), ['default']);
  assert.equal(await note(popup), 'Follows Everywhere: On');
  assert.equal(await popup.$eval('#reset', (e) => e.hidden), true);
  await popup.close();
  await page.close();
});

test('in a private window the site buttons are disabled and nothing about the site is stored', async () => {
  // A parent's entry, so that there would be something to reset too.
  await dusk.settings({ mode: 'auto', sites: { 'dusk.localhost': 'on' } });
  const page = await dusk.open(dusk.site.url.replace('localhost', 'a.dusk.localhost') + '/basic.html');
  // The harness cannot open a private window: the popup is told that its tab is in one.
  const popup = await popupFor(page, 'dark', page.url(), (p) =>
    p.evaluateOnNewDocument(() => {
      const get = chrome.tabs.get.bind(chrome.tabs);
      chrome.tabs.get = async (id) => ({ ...(await get(id)), incognito: true });
    }));
  await popup.bringToFront();
  assert.equal(await note(popup), "Can't be changed in a private window");
  assert.deepEqual(await popup.$$eval('#site button', (all) => all.map((b) => b.disabled)), [true, true, true]);
  assert.equal(await popup.$eval('#reset', (e) => e.hidden), true);
  await popup.click('#site [data-mode="off"]');
  await sleep(300);
  assert.deepEqual(await stored(), { mode: 'auto', 'site:dusk.localhost': 'on' });
  await popup.close();
  await page.close();
});

test('under a parent site with a setting, only this site changes, and Reset goes back up', async () => {
  const at = (host) => dusk.site.url.replace('localhost', host) + '/basic.html';
  await dusk.settings({ mode: 'on', sites: { 'dusk.localhost': 'off' } });
  const page = await dusk.open(at('a.dusk.localhost'), { scheme: 'light', wait: false });
  const popup = await popupFor(page, 'light');
  await popup.bringToFront();
  assert.equal(await note(popup), 'Set for dusk.localhost');
  assert.equal(await status(popup), 'Dusk is off for dusk.localhost');
  assert.deepEqual(await checked(popup, 'site'), ['off']);
  await popup.click('#site [data-mode="default"]');
  await settled(page, 'on');
  assert.equal(await note(popup), 'Follows Everywhere: On');
  assert.deepEqual(await stored(), { mode: 'on', 'site:dusk.localhost': 'off', 'site:a.dusk.localhost': 'auto' });
  await popup.click('#reset');
  await settled(page, 'off');
  assert.deepEqual(await stored(), { mode: 'on', 'site:dusk.localhost': 'off' });
  await popup.click('#reset');
  await settled(page, 'on');
  assert.deepEqual(await stored(), { mode: 'on' });
  assert.equal(await popup.evaluate(() => document.activeElement.dataset.mode), 'default');
  await popup.close();
  await page.close();
});

test('a double click on Reset takes one step, and long names stay inside', async () => {
  const parent = 'anotherquitelongdepartmentofthecompany.example.localhost';
  await dusk.settings({ mode: 'on', sites: { [parent]: 'off', [`a.${parent}`]: 'on' } });
  const page = await dusk.open(dusk.site.url.replace('localhost', `a.${parent}`) + '/basic.html', { expect: 'on' });
  const popup = await popupFor(page);
  await popup.bringToFront();
  await popup.focus('#reset');
  await popup.keyboard.down('Enter');
  await popup.keyboard.down('Enter'); // held: repeats
  await popup.keyboard.up('Enter');
  await waitStatus(popup, `Dusk is off for ${parent}`);
  assert.deepEqual(await stored(), { mode: 'on', [`site:${parent}`]: 'off' });
  await dusk.settings({ mode: 'on', sites: { [parent]: 'off', [`a.${parent}`]: 'on' } });
  await waitStatus(popup, 'Dark on this page');
  await popup.click('#reset', { count: 2 });
  await waitStatus(popup, `Dusk is off for ${parent}`);
  assert.deepEqual(await stored(), { mode: 'on', [`site:${parent}`]: 'off' });
  assert.ok(await popup.evaluate(() => document.body.scrollWidth <= document.body.clientWidth));
  await popup.close();
  await page.close();
});

test('never says a page cannot be themed while its scripts are on the way', async () => {
  await dusk.settings({ mode: 'off' });
  const page = await dusk.open('/basic.html', { scheme: 'light', wait: false });
  const popup = await popupFor(page, 'light');
  await popup.bringToFront();
  await popup.evaluate(() => {
    window.said = [];
    new MutationObserver(() => said.push(document.querySelector('#status').textContent))
      .observe(document.querySelector('#status'), { childList: true });
  });
  await popup.click('#global [data-mode="on"]');
  await waitStatus(popup, 'Dark on this page');
  await sleep(600);
  assert.deepEqual(await popup.evaluate(() => said), ['Dark on this page']);
  await popup.close();
  await page.close();
});

test('on a page Dusk cannot enter, the line does not go on claiming what it was', async () => {
  await dusk.settings({ mode: 'off' });
  const page = await dusk.browser.newPage();
  await page.goto('http://127.0.0.1:59321/').catch(() => {}); // nothing listens there
  await sleep(300); // until the tab says so
  const popup = await popupFor(page, 'dark', 'http://127.0.0.1:59321/'); // the page itself says chrome-error:
  await popup.bringToFront();
  assert.equal(await status(popup), 'Dusk is off');
  await popup.click('#global [data-mode="on"]');
  await popup.waitForFunction(() => document.querySelector('#status').textContent === 'Waiting for the page', { polling: 50, timeout: 3000 });
  await popup.waitForFunction(() => document.querySelector('#status').textContent === "Dusk can't run on this page", { polling: 50, timeout: 12000 });
  await popup.close();
  await page.close();
});

test('the popup follows its tab to another site', async () => {
  const page = await dusk.open('/basic.html', { expect: 'on' });
  const popup = await popupFor(page);
  await page.goto(dusk.site.ip + '/basic.html');
  await popup.waitForFunction(() => document.querySelector('#host').textContent === '127.0.0.1', { polling: 50, timeout: 5000 });
  await page.goto('chrome://version');
  await popup.waitForFunction(() => document.querySelector('#host').textContent === '', { polling: 50, timeout: 5000 });
  await waitStatus(popup, "Dusk can't run on this page");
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
