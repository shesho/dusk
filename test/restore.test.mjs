// Turning Dusk off restores the page exactly, editors never receive our colours, and copy and print see originals.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { start, settled, snapshot, sleep } from './lib/harness.mjs';

let dusk;
before(async () => (dusk = await start()));
after(async () => dusk?.close());
beforeEach(async () => dusk.settings());

function assertSame(actual, expected, what) {
  for (const key of ['computed', 'sheets']) {
    assert.equal(actual[key].length, expected[key].length, `${what}: number of ${key}`);
    const at = expected[key].findIndex((v, i) => v !== actual[key][i]);
    assert.equal(at, -1, `${what}: ${key}[${at}]\n  was ${expected[key][at]}\n  now ${actual[key][at]}`);
  }
  assert.equal(actual.html, expected.html, `${what}: markup`);
}

const PAGES = ['basic', 'gmail', 'substack', 'airline', 'sources', 'docs', 'images'];

for (const name of PAGES) {
  test(`restores ${name}.html exactly, after a live switch on and off`, async () => {
    await dusk.settings({ mode: 'off' });
    const page = await dusk.open(`/${name}.html`, { wait: false });
    await sleep(600);
    const original = await snapshot(page);

    await dusk.settings();
    await settled(page, 'on');
    await sleep(300);
    assert.notDeepEqual((await snapshot(page)).computed, original.computed, 'the page was themed');

    await dusk.settings({ mode: 'off' });
    await settled(page, 'off');
    assertSame(await snapshot(page), original, name);
    await page.close();
  });
}

test('restores exactly when the system flips back to light, including content added while dark', async () => {
  const light = await dusk.open('/sources.html', { scheme: 'light' });
  await light.evaluate(() => window.addLate());
  await sleep(300);
  const original = await snapshot(light);
  await light.close();

  const page = await dusk.open('/sources.html');
  await page.evaluate(() => window.addLate());
  await sleep(500);
  await dusk.scheme(page, 'light');
  await settled(page, 'off');
  const restored = await snapshot(page);
  // The CDN port is the same within a run, so the two loads are comparable.
  assertSame(restored, original, 'late content');
  await page.close();
});

// Watches for any change to the page's markup other than the one attribute on <html>.
const watchMarkup = (page) =>
  page.evaluateOnNewDocument(() => {
    window.changes = [];
    const start = () => {
      new MutationObserver((records) => {
        for (const r of records) {
          if (r.type === 'attributes') {
            if (r.target === document.documentElement && r.attributeName === 'data-dusk') continue;
            window.changes.push(`${r.target.nodeName}@${r.attributeName}`);
          } else {
            for (const node of r.addedNodes) {
              // the one allowed node: a mirror style next to a cross-origin stylesheet link
              if (node.nodeName === 'STYLE' && node.previousElementSibling?.nodeName === 'LINK') continue;
              if (document.body && document.body.contains(node)) window.changes.push(`${r.target.nodeName}+${node.nodeName}`);
            }
          }
        }
      }).observe(document.body, { subtree: true, childList: true, attributes: true });
    };
    addEventListener('DOMContentLoaded', start, { once: true });
  });

for (const name of ['gmail', 'substack', 'basic']) {
  test(`${name}.html: no inline style or attribute of the page is modified`, async () => {
    const page = await dusk.open(`/${name}.html`, { before: watchMarkup });
    await sleep(500);
    assert.deepEqual(await page.evaluate(() => window.changes), []);
    await dusk.scheme(page, 'light');
    await settled(page, 'off');
    await dusk.scheme(page, 'dark');
    await settled(page, 'on');
    assert.deepEqual(await page.evaluate(() => window.changes), [], 'nor on live switches');
    await page.close();
  });
}

// The same edits with and without Dusk must produce the same markup, or our colours would be saved or sent.
async function edit(page) {
  const caretAt = (selector, atEnd) =>
    page.evaluate((s, end) => {
      const el = document.querySelector(s);
      el.closest('[contenteditable]').focus();
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(!end);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    }, selector, atEnd);
  const results = {};
  const editor = () => page.$eval('#editor', (e) => e.innerHTML);
  const hasGmail = !!(await page.$('#pasted'));
  const [a, b] = hasGmail ? ['#pasted', '#highlight'] : ['#colored span', '#bq'];

  await caretAt(a, true);
  await page.keyboard.type(' and more');
  await page.keyboard.press('Enter');
  await page.keyboard.type('a new line');
  results.typed = await editor();
  await caretAt(b, false);
  await page.keyboard.press('Backspace'); // joins blocks: Chrome writes styles of its own here
  results.joined = await editor();
  await page.evaluate(() => {
    document.execCommand('selectAll');
    document.execCommand('bold');
  });
  results.bold = await editor();
  return results;
}

for (const name of ['gmail', 'substack']) {
  test(`${name}.html: editing leaves the same markup with Dusk on as with Dusk off`, async () => {
    await dusk.settings({ mode: 'off' });
    const plain = await dusk.open(`/${name}.html`, { wait: false });
    await sleep(400);
    const expected = await edit(plain);
    await plain.close();

    await dusk.settings();
    const themed = await dusk.open(`/${name}.html`);
    const actual = await edit(themed);
    for (const step of Object.keys(expected)) assert.equal(actual[step], expected[step], step);
    await themed.close();
  });
}

const readColors = () =>
  ['#pasted', '#highlight', '#quoted', '#sig-table', '#plain'].map((s) => {
    const style = getComputedStyle(document.querySelector(s));
    return `${style.color} ${style.backgroundColor}`;
  });

test('copy, cut and drag see the original colours, then the theme returns', async () => {
  await dusk.settings({ mode: 'off' });
  const plain = await dusk.open('/gmail.html', { wait: false });
  await sleep(400);
  const original = await plain.evaluate(readColors);
  await plain.close();

  await dusk.settings();
  const page = await dusk.open('/gmail.html');
  const themed = await page.evaluate(readColors);
  assert.notDeepEqual(themed, original);
  for (const type of ['copy', 'cut', 'dragstart']) {
    // A synthetic event: the user's clipboard is never written.
    const during = await page.evaluate((t, read) => {
      let seen;
      addEventListener(t, () => (seen = new Function(`return (${read})()`)()), { once: true });
      const event = t === 'dragstart' ? new DragEvent(t, { bubbles: true }) : new ClipboardEvent(t, { bubbles: true });
      document.querySelector('#editor').dispatchEvent(event);
      return seen;
    }, type, readColors.toString());
    assert.deepEqual(during, original, type);
    await sleep(100);
    assert.deepEqual(await page.evaluate(readColors), themed, `themed again after ${type}`);
  }
  await page.close();
});

test('print sees the original page', async () => {
  const page = await dusk.open('/gmail.html');
  const themed = await page.evaluate(readColors);
  const bodyColor = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.evaluate(() => dispatchEvent(new Event('beforeprint')));
  assert.equal(await bodyColor(), 'rgb(246, 248, 252)');
  await page.evaluate(() => dispatchEvent(new Event('afterprint')));
  await sleep(100);
  assert.deepEqual(await page.evaluate(readColors), themed);
  await page.close();
});
