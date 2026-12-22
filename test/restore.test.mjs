// Turning Dusk off restores the page exactly, editors never receive our colours, and copy and print see originals.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { start, settled, snapshot, styleOf, sleep } from './lib/harness.mjs';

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

// A page with one style element of its own, added while Dusk is on.
async function withStyle(css, html) {
  const page = await dusk.open('/basic.html');
  await page.evaluate((c, h) => {
    const style = document.head.appendChild(document.createElement('style'));
    style.id = 'mine';
    style.textContent = c;
    document.body.insertAdjacentHTML('afterbegin', h);
  }, css, html);
  await sleep(400);
  return page;
}

const copy = async (page) => {
  await page.evaluate(() => document.body.dispatchEvent(new ClipboardEvent('copy', { bubbles: true })));
  await sleep(100);
};
const ruleTexts = (page) => page.evaluate(() => [...document.querySelector('#mine').sheet.cssRules].map((r) => r.cssText));

const EDITED = `:root { --c: #ccc; --b: #fff; --x: 1 }
.col { width: 100px; border: 1px solid var(--c) }
.plain { background: #fff; color: #111 }
.panel { background: var(--b); color: #111 }
.swap { background: var(--b) }`;

test('what a page script changed in a rule survives copy, switching off and on', async () => {
  await dusk.settings({ mode: 'off' });
  const plain = await dusk.open('/basic.html', { wait: false });
  await dusk.settings();
  await plain.close();

  const page = await withStyle(EDITED, '<div class="col">a</div><div class="plain">b</div><div class="panel">c</div><div class="swap">d</div>');
  const values = () => page.evaluate(() => {
    const of = (s) => getComputedStyle(document.querySelector(s));
    return [of('.col').width, of('.plain').backgroundColor, of('.col').getPropertyValue('--x'), of('.panel').paddingTop,
      of('.panel').backgroundColor, of('.swap').backgroundColor];
  });
  await page.evaluate(() => {
    const rule = (i) => document.querySelector('#mine').sheet.cssRules[i].style;
    rule(0).setProperty('--x', '2');
    rule(1).width = '300px';
    rule(2).background = 'rgb(0, 90, 0)';
    rule(3).paddingTop = '7px';
    rule(3).backgroundColor = 'rgb(0, 0, 90)';
    document.documentElement.style.setProperty('--y', 'rgb(90, 0, 0)');
    rule(4).background = 'var(--y)';
  });
  const expected = ['300px', 'rgb(0, 90, 0)', '2', '7px', 'rgb(0, 0, 90)', 'rgb(90, 0, 0)'];
  assert.deepEqual(await values(), expected, 'as the page set them');
  await copy(page);
  assert.deepEqual(await values(), expected, 'after a copy');
  await copy(page);
  assert.deepEqual(await values(), expected, 'after another');
  await dusk.settings({ mode: 'off' });
  await settled(page, 'off');
  assert.deepEqual(await values(), expected, 'switched off');
  await dusk.settings();
  await settled(page, 'on');
  await dusk.settings({ mode: 'off' });
  await settled(page, 'off');
  assert.deepEqual(await values(), expected, 'off again');
  await page.close();
});

test('a block with a var() shorthand that no script touched comes back with its exact text', async () => {
  await dusk.settings({ mode: 'off' });
  const plain = await dusk.open('/basic.html', { wait: false });
  await plain.evaluate((css) => (document.head.appendChild(document.createElement('style')).id = 'mine',
  document.querySelector('#mine').textContent = css), EDITED);
  const expected = await ruleTexts(plain);
  await plain.close();

  await dusk.settings();
  const page = await withStyle(EDITED, '<div class="col">a</div>');
  assert.notDeepEqual(await ruleTexts(page), expected, 'themed');
  await copy(page);
  await dusk.settings({ mode: 'off' });
  await settled(page, 'off');
  assert.deepEqual(await ruleTexts(page), expected);
  await page.close();
});

test('rules inserted by script keep their indexes, and are themed and restored in place', async () => {
  const page = await dusk.open('/basic.html');
  const before = await page.evaluate(() => {
    document.body.insertAdjacentHTML('afterbegin', '<div class="card">a</div><div class="modal">m</div><div class="built">b</div>');
    const style = document.head.appendChild(document.createElement('style'));
    style.id = 'mine';
    const rules = [':root { --b: #fff; --c: #ccc }',
      '.card { background: var(--b); border: 1px solid var(--c); border-bottom: 0px }',
      '.modal { display: none }', '.temp { color: red }'];
    rules.forEach((rule, i) => style.sheet.insertRule(rule, i));
    const built = (window.built = new CSSStyleSheet());
    built.replaceSync(rules[1].replace('.card', '.built'));
    document.adoptedStyleSheets = [built];
    return [...style.sheet.cssRules, ...built.cssRules].map((r) => r.cssText);
  });
  const read = () => page.evaluate(() =>
    [...document.querySelector('#mine').sheet.cssRules, ...window.built.cssRules].map((r) => r.cssText));
  await sleep(500);
  assert.equal((await read()).length, before.length, 'no rule added');
  const colours = async () => [await styleOf(page, '.card', 'background-color'), await styleOf(page, '.built', 'background-color')];
  const themed = await colours();
  assert.ok(!themed.includes('rgb(255, 255, 255)'), themed);
  await copy(page);
  assert.deepEqual(await colours(), themed, 'themed again after a copy');

  await dusk.settings({ mode: 'off' });
  await settled(page, 'off');
  assert.deepEqual(await read(), before, 'the rules as the page wrote them');
  await dusk.settings();
  await settled(page, 'on');
  assert.deepEqual(await colours(), themed);

  await page.evaluate(() => document.querySelector('#mine').sheet.deleteRule(3));
  assert.equal(await styleOf(page, '.modal', 'display'), 'none', 'the rule the page meant was deleted');
  await page.close();
});

test('many recovered rules in a large sheet cost one walk of it, not one each', async () => {
  // The same sheet of 10000 rules, with and without 400 rules Dusk has to add a rule of its own for.
  const time = async (lossy) => {
    const recovered = (i) => (i % 25 ? '' : `.l${i} { border: 1px solid var(--c); border-bottom: 0 }\n`);
    let css = ':root { --c: #ccc }\n';
    for (let i = 0; i < 10000; i++) css += lossy && recovered(i) || `.r${i} { color: #333 }\n`;
    // nested containers, after an ordinary rule of each
    css += `@media screen { .m { color: #333 } ${lossy ? recovered(0) : ''} @supports (display: block) { ${lossy ? recovered(25) : ''} } }`;
    const page = await withStyle(css, '');
    await sleep(1500);
    const rules = await ruleTexts(page);
    const ms = await page.evaluate(async () => {
      const times = [];
      for (let i = 0; i < 3; i++) {
        const start = performance.now();
        document.body.dispatchEvent(new ClipboardEvent('copy', { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve)); // the theme is back a task later
        times.push(performance.now() - start);
      }
      return Math.min(...times);
    });
    await sleep(300);
    assert.deepEqual(await ruleTexts(page), rules, 'every rule back in its place after a copy');
    await dusk.settings({ mode: 'off' });
    await settled(page, 'off');
    assert.ok((await ruleTexts(page)).every((text) => !text.includes('--dusk') && !text.includes('oklab')), 'none left');
    await dusk.settings();
    await page.close();
    return { ms };
  };
  const plain = await time(false);
  const many = await time(true);
  assert.ok(many.ms < plain.ms * 2 + 60, `${Math.round(many.ms)} ms against ${Math.round(plain.ms)} ms without them`);
});

test('rules of a style element whose text was replaced are forgotten', async () => {
  const page = await withStyle('.a { background: #fff }', '<div class="a">a</div>');
  await page.evaluate(() => {
    const style = document.getElementById('mine');
    window.old = style.sheet.cssRules[0];
    style.textContent = '.a { background: #fefefe }';
  });
  await sleep(1500); // the sweep
  await dusk.settings({ mode: 'off' });
  await settled(page, 'off');
  // nothing is kept of the replaced sheet, so nothing is written back into it
  assert.notEqual(await page.evaluate(() => window.old.style.backgroundColor), 'rgb(255, 255, 255)');
  assert.equal(await styleOf(page, '.a', 'background-color'), 'rgb(254, 254, 254)');
  await page.close();
});
