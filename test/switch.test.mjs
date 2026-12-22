// Switching off and back on: what Dusk found out about the page is kept in between, and must still be right after.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, settled, styleOf, colorOf, snapshot, sleep } from './lib/harness.mjs';
import { luminance } from './lib/color.mjs';

let dusk;
before(async () => (dusk = await start()));
after(async () => dusk?.close());

const off = async (page) => {
  await dusk.settings({ mode: 'off' });
  await settled(page, 'off');
};
const on = async (page) => {
  await dusk.settings();
  await settled(page, 'on');
  await sleep(600); // pictures and cross-origin copies follow
};
const prepare = async (page) => {
  const worker = await dusk.worker();
  await worker.evaluate(async () => {
    for (const tab of await chrome.tabs.query({})) await chrome.tabs.sendMessage(tab.id, { type: 'dusk:prepare' }).catch(() => {});
  });
  await sleep(500);
};

for (const name of ['airline', 'hard', 'sources', 'surface', 'mirror', 'sprites']) {
  test(`${name}: off and on again looks the same both ways, prepared or not`, async () => {
    await dusk.settings({ mode: 'off' });
    const page = await dusk.open(`/${name}.html`, { wait: false });
    await sleep(500);
    const light = await snapshot(page);
    await on(page);
    const dark = await snapshot(page);
    assert.notDeepEqual(dark, light);
    for (let i = 0; i < 2; i++) {
      await off(page);
      assert.deepEqual(await snapshot(page), light);
      await on(page);
      assert.deepEqual(await snapshot(page), dark);
    }
    await page.close();

    // light by the system, with the reading done ahead: nothing shows, and the result is the same
    await dusk.settings();
    const early = await dusk.open(`/${name}.html`, { scheme: 'light', expect: 'off' });
    await sleep(500);
    const plain = await snapshot(early);
    await prepare(early);
    assert.deepEqual(await snapshot(early), plain);
    await dusk.scheme(early, 'dark');
    await settled(early, 'on');
    await sleep(600);
    assert.deepEqual(await snapshot(early), dark);
    await early.close();
  });
}

test('what the page changed while Dusk was off is seen when it is back', async () => {
  await dusk.settings();
  const page = await dusk.open('/basic.html', { expect: 'on' });
  await page.evaluate(() => {
    const style = document.createElement('style');
    style.id = 'mine';
    style.textContent = '#one { background-color: #ffffff; color: #222222 } #two { color: #333333 } #plain { margin: 0 } #kept { color: inherit }';
    document.head.append(style);
    for (const id of ['one', 'two', 'three', 'plain', 'kept']) document.body.append(Object.assign(document.createElement('p'), { id, textContent: id }));
  });
  await sleep(300);
  await off(page);
  await page.evaluate(() => {
    const [one, two, plain, kept] = document.querySelector('#mine').sheet.cssRules;
    one.style.backgroundColor = '#cc0000';
    two.style.backgroundColor = '#fafafa'; // a property it did not have
    plain.style.backgroundColor = '#ffffff'; // a rule Dusk had no business with
    kept.style.color = '#101010';
    const late = document.createElement('style');
    late.textContent = '#three { background-color: #fff; color: #111 }';
    document.head.append(late);
  });
  await on(page);
  const [r, g, b] = await colorOf(page, '#one');
  assert.ok(r > g + 60 && r > b + 60, `the new red, not the old white: ${r},${g},${b}`);
  for (const id of ['#two', '#three', '#plain']) assert.ok(luminance(await colorOf(page, id)) < 0.05, `${id} ${await styleOf(page, id, 'background-color')}`);
  assert.ok(luminance(await colorOf(page, '#kept', 'color')) > 0.3, await styleOf(page, '#kept', 'color'));
  await off(page);
  assert.equal(await styleOf(page, '#one', 'background-color'), 'rgb(204, 0, 0)');
  assert.equal(await styleOf(page, '#two', 'background-color'), 'rgb(250, 250, 250)');
  await page.close();
});

test('nothing of Dusk is left in the page while it is off', async () => {
  await dusk.settings();
  const page = await dusk.open('/mirror.html', { expect: 'on' });
  await sleep(500);
  await off(page);
  await sleep(300);
  assert.equal(await page.evaluate(() => document.querySelectorAll('[data-dusk-mirror]').length + document.adoptedStyleSheets.length), 0);
  assert.equal(await page.evaluate(() => [...document.styleSheets].some((sheet) => {
    try {
      return [...sheet.cssRules].some((rule) => rule.cssText.includes('--dusk-'));
    } catch {
      return false;
    }
  })), false);
  await page.close();
});

test('nothing fades from one to the other, on a page opened while Dusk was off either', async () => {
  for (const mode of ['off', 'auto']) {
    await dusk.settings({ mode });
    const page = await dusk.open('/hard.html', { wait: false });
    await sleep(500);
    await page.evaluate(() => {
      window.fades = [];
      document.addEventListener('transitionrun', (event) => fades.push(event.propertyName), true);
    });
    for (let i = 0; i < 2; i++) {
      await on(page);
      await off(page);
    }
    assert.deepEqual(await page.evaluate(() => fades), []);
    await page.close();
  }
});

test('switching a large page back on takes much less than the first time', async () => {
  await dusk.settings({ mode: 'off' });
  const page = await dusk.open('/basic.html', { wait: false });
  await page.bringToFront();
  await page.evaluate(() => {
    const rules = [];
    for (let i = 0; i < 12000; i++) {
      rules.push(`.c${i} { color: rgb(${i % 250}, ${i >> 6}, 60); background: linear-gradient(#fff, rgb(${i % 250}, 250, ${i >> 6})); border: 1px solid #ddd }`);
    }
    document.head.append(Object.assign(document.createElement('style'), { textContent: rules.join('\n') }));
    // how long the page stands still
    window.gaps = [];
    let last = performance.now();
    const tick = () => {
      gaps.push(performance.now() - last);
      last = performance.now();
      requestAnimationFrame(tick);
    };
    tick();
  });
  await sleep(500);
  const cost = async () => {
    await page.evaluate(() => (gaps.length = 0));
    await on(page);
    return page.evaluate(() => Math.max(0, ...gaps));
  };
  const first = await cost();
  await off(page);
  const second = await cost();
  assert.ok(first > 100, `the page is not large enough to tell: ${first} ms`);
  assert.ok(second < first * 0.7, `${second} ms after ${first} ms`);
  await page.close();
});
