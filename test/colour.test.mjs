// Requirements 7, 8 and 10 and the colour engine: contrast, hues, shadows, every way a stylesheet arrives.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, settled, textColors, contrasts, colorOf, styleOf, pixelAt, sleep } from './lib/harness.mjs';
import { parse, luminance, contrast, hue, hueDistance, over } from './lib/color.mjs';

let dusk;
before(async () => (dusk = await start()));
after(async () => dusk?.close());

const DARK_CANVAS = [18, 18, 18, 1];
const open = (name, options) => dusk.open(`/${name}.html`, options);

for (const name of ['basic', 'gmail', 'substack', 'airline', 'docs', 'sources']) {
  test(`${name}.html: text that met 4.5:1 still does`, async () => {
    const page = await open(name, { scheme: 'light' });
    const before = contrasts(await textColors(page));
    await dusk.scheme(page, 'dark');
    await settled(page, 'on');
    const after = contrasts(await textColors(page), DARK_CANVAS);
    assert.equal(after.length, before.length, 'same text elements');
    const lost = after
      .map((item, i) => ({ ...item, was: before[i].ratio }))
      .filter((item) => item.ratio !== null && item.was >= 4.5 && item.ratio < 4.5);
    assert.deepEqual(lost.map((l) => `${l.label}: ${l.was.toFixed(1)} -> ${l.ratio.toFixed(1)}`), []);
    // Text that was weaker than AA to begin with stays legible.
    const faint = after.filter((item) => item.ratio !== null && item.ratio < 2.5);
    assert.deepEqual(faint.map((l) => `${l.label}: ${l.ratio.toFixed(1)}`), []);
    await page.close();
  });

  test(`${name}.html: no large light surface is left`, async () => {
    const page = await open(name);
    const light = await page.evaluate(() =>
      [...document.querySelectorAll('body, body *')]
        .filter((el) => {
          const box = el.getBoundingClientRect();
          return box.width * box.height > 2000 && el.tagName !== 'CANVAS' && el.tagName !== 'IMG';
        })
        .map((el) => [el.tagName + (el.id ? '#' + el.id : '.' + el.className), getComputedStyle(el).backgroundColor]),
    );
    const bad = light.filter(([, c]) => {
      const value = parse(c);
      return value[3] > 0.5 && luminance(value) > 0.2 && hue(value).c < 0.1; // saturated brand chips may stay bright
    });
    assert.deepEqual(bad, []);
    await page.close();
  });
}

const BRAND = {
  basic: [['header', 'background-color'], ['#buy', 'background-color'], ['#purple', 'color'], ['#sale', 'background-color'],
    ['#link', 'color'], ['#green', 'color']],
  airline: [['.nav', 'background-color'], ['#search', 'background-color'], ['#price', 'color'], ['#seat-yours', 'fill'],
    ['#badge', 'color'], ['#chosen', 'background-color']],
  substack: [['.topbar .button', 'background-color'], ['#draft-link', 'color'], ['#subscribe-button', 'background-color']],
  gmail: [['.send', 'background-color'], ['#redtext', 'color'], ['#highlight', 'background-color']],
};

for (const [name, checks] of Object.entries(BRAND)) {
  test(`${name}.html: brand colours keep their hue`, async () => {
    const page = await open(name, { scheme: 'light' });
    const read = () => Promise.all(checks.map(([s, p]) => colorOf(page, s, p)));
    const before = await read();
    await dusk.scheme(page, 'dark');
    await settled(page, 'on');
    const after = await read();
    checks.forEach(([selector], i) => {
      const label = `${selector}: ${before[i].map(Math.round)} -> ${after[i].map(Math.round)}`;
      assert.ok(hueDistance(before[i], after[i]) < 20, 'hue ' + label);
      assert.ok(hue(after[i]).c > hue(before[i]).c * 0.45, 'colourfulness ' + label);
    });
    await page.close();
  });
}

test('shadows never become light', async () => {
  for (const name of ['basic', 'gmail', 'airline']) {
    const page = await open(name);
    const shadows = await page.evaluate(() =>
      [...document.querySelectorAll('body *')].flatMap((el) => {
        const style = getComputedStyle(el);
        return [style.boxShadow, style.textShadow].filter((s) => s !== 'none');
      }),
    );
    assert.ok(shadows.length > 0, name + ' has shadows');
    for (const shadow of shadows) {
      for (const [colour] of shadow.matchAll(/(rgba?|oklab|oklch|color)\([^)]*\)/g)) {
        const painted = over(parse(colour), [30, 30, 30, 1]);
        assert.ok(luminance(painted) <= 0.035, `${name}: ${shadow}`); // nothing lighter than #333
      }
    }
    await page.close();
  }
});

test('page variables are not rewritten, and variables changed by scripts keep working', async () => {
  const page = await open('basic');
  const variable = (n) => page.evaluate((v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim(), n);
  assert.equal(await variable('--surface'), '#ffffff');
  assert.equal(await variable('--channels'), '0 0% 100%');
  for (const id of ['#var-surface', '#var-channels', '#var-shorthand']) {
    assert.ok(luminance(await colorOf(page, id)) < 0.03, id);
  }
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--surface', '#ffe4e4');
    document.documentElement.style.setProperty('--channels', '120 60% 92%');
  });
  await sleep(200);
  const red = await colorOf(page, '#var-surface');
  assert.ok(luminance(red) < 0.06 && red[0] > red[1], 'pink became dark red: ' + red);
  const green = await colorOf(page, '#var-channels');
  assert.ok(luminance(green) < 0.08 && green[1] > green[0], 'pale green became dark green: ' + green);
  await page.close();
});

const SOURCES = ['cdn', 'cors', 'imported', 'inline', 'bgcolor-table'];
const LATE = ['cssom', 'adopted', 'late', 'late-inline'];

async function assertThemed(page, id) {
  const background = await colorOf(page, '#' + id);
  assert.ok(background[3] === 1 && luminance(background) < 0.03, `${id} background ${background.map(Math.round)}`);
}

test('cross-origin, imported, inline and attribute colours are themed', async () => {
  const page = await open('sources');
  await sleep(500);
  for (const id of SOURCES) await assertThemed(page, id);
  for (const id of ['cdn', 'cors', 'imported', 'inline', 'font']) {
    assert.ok(luminance(await colorOf(page, '#' + id, 'color')) > 0.4, id + ' text is light');
  }
  // The later same-origin rule still beats the cross-origin one.
  const overridden = await colorOf(page, '#overridden');
  assert.ok(luminance(overridden) < 0.08 && overridden[0] > overridden[2] + 8, 'cascade order kept: ' + overridden);
  assert.equal(await page.$eval('#inline', (e) => e.getAttribute('style')), 'background: white; color: #222');
  assert.equal(await page.$eval('#bgcolor-table', (e) => e.getAttribute('bgcolor')), '#ffffff');
  await page.close();
});

test('rules that arrive later are themed: CSSOM, adopted sheets, new style elements, new inline styles', async () => {
  const page = await open('sources');
  await page.evaluate(() => window.addLate());
  await sleep(400);
  for (const id of LATE) await assertThemed(page, id);
  await page.close();
});

test('CSSOM rules are themed before they are painted', async () => {
  const page = await open('sources');
  const seen = await page.evaluate(async () => {
    window.addLate();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    return ['cssom', 'adopted', 'late'].map((id) => getComputedStyle(document.getElementById(id)).backgroundColor);
  });
  for (const c of seen) assert.ok(luminance(c) < 0.03, 'at the first frame: ' + seen);
  await page.close();
});

test('open and closed shadow roots are themed', async () => {
  const page = await open('sources');
  const openInner = await page.evaluate(() =>
    getComputedStyle(document.getElementById('open-host').shadowRoot.getElementById('open-inner')).backgroundColor);
  assert.ok(luminance(openInner) < 0.03, openInner);
  assert.ok(luminance(await page.evaluate(() => window.closedColor())) < 0.03, 'closed root');
  const painted = await pixelAt(page, '#closed-host', 0.95, 0.5);
  assert.ok(painted.every((c) => c < 50), 'closed root pixel ' + painted);
  await page.close();
});

test('browser defaults are dark: canvas, text, links and form controls', async () => {
  const page = await open('basic');
  for (const id of ['#plain-button', '#input', '#select', '#textarea']) {
    const background = over(await colorOf(page, id), [30, 30, 30, 1]);
    assert.ok(luminance(background) < 0.18, `${id} ${background.map(Math.round)}`); // Chrome's dark button is #6b6b6b
    assert.ok(contrast(await colorOf(page, id, 'color'), background) >= 4.5, id + ' text');
  }
  assert.ok(contrast(await colorOf(page, '#ua-link', 'color'), [30, 30, 30, 1]) >= 4.5);
  assert.ok(luminance(await colorOf(page, '#svg-black path', 'fill')) > 0.3, 'default SVG fill is lifted');
  assert.ok(luminance(await colorOf(page, '#svg-attr circle', 'fill')) > 0.2, 'fill attribute is lifted');
  assert.match(await styleOf(page, 'html', 'color-scheme'), /dark/);
  await page.close();
});

test('two-tone SVG art keeps its parts apart', async () => {
  const page = await open('airline');
  const fills = await Promise.all(['#cabin', '#seat-free', '#seat-taken', '#seat-yours'].map((s) => colorOf(page, s, 'fill')));
  for (let i = 0; i < fills.length; i++) {
    for (let j = i + 1; j < fills.length; j++) {
      const difference = Math.hypot(...[0, 1, 2].map((k) => fills[i][k] - fills[j][k]));
      assert.ok(difference > 8, `parts ${i} and ${j} merged: ${fills[i].map(Math.round)} ${fills[j].map(Math.round)}`);
    }
  }
  await page.close();
});
