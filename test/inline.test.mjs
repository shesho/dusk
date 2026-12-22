// Colours written in style attributes.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { start, colorOf, sleep } from './lib/harness.mjs';
import { luminance, contrast } from './lib/color.mjs';

let dusk;
before(async () => (dusk = await start()));
after(async () => dusk?.close());
beforeEach(async () => dusk.settings());

const COLOURS = ['color', 'background-color', 'background-image', 'border-top-color', 'border-bottom-color',
  'border-left-color', 'mix-blend-mode', 'column-rule-color', '-webkit-text-stroke-color', 'text-emphasis-color', '--dusk-l'];

test('the thirteenth element of a list looks like the first', async () => {
  const page = await dusk.open('/inline.html');
  for (const kind of ['clip', 'dot', 'strip', 'arrow', 'mask', 'multiply', 'logical', 'rule']) {
    const all = await page.$$eval(`.${kind}`, (list, properties) =>
      list.map((el) => properties.map((p) => `${p}: ${getComputedStyle(el).getPropertyValue(p)}`)), COLOURS);
    assert.equal(all.length, 16);
    all.forEach((found, i) => assert.deepEqual(found, all[0], `${kind} number ${i + 1}`));
  }
  assert.ok(luminance(await colorOf(page, '.dot')) > 0.4, 'a dot is lifted like ink');
  assert.ok(luminance(await colorOf(page, '.logical', 'border-left-color')) > 0.05, 'a logical border is lifted');
  await page.close();
});

test('a small element moved through its style attribute does not get a rule for every step', async () => {
  const page = await dusk.open('/inline.html');
  const worker = await dusk.worker();
  const rules = () => worker.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url });
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => DuskEngine.inline.count() });
    return result;
  }, `${dusk.site.url}/inline.html`);
  const before = await rules();
  await page.evaluate(async () => {
    const dot = document.getElementById('moving');
    for (let i = 0; i < 600; i++) {
      dot.setAttribute('style', `width: 8px; height: 8px; background: #222; margin-left: ${i / 10}px`);
      await new Promise((r) => setTimeout(r));
    }
  });
  await sleep(200);
  const added = (await rules()) - before;
  assert.ok(added < 350, `${added} rules added`);
  await page.close();
});

test('a tint passed in as a custom property is darkened under its text', async () => {
  const page = await dusk.open('/inline.html');
  for (const selector of ['#mixed', '#either']) {
    const [text, surface] = [await colorOf(page, selector, 'color'), await colorOf(page, selector)];
    assert.ok(contrast(text, surface) >= 4.5, `${selector} ${text} on ${surface}`);
  }
  await page.close();
});

test('a form control named style does not stop the other style attributes', async () => {
  const page = await dusk.open('/inline-form.html');
  assert.ok(luminance(await colorOf(page, '#box')) < 0.05, String(await colorOf(page, '#box')));
  await page.close();
});
