// Pages that bring dark values of their own in light-dark(): under Dusk these compute, and are not mapped a second time.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, styleOf, colorOf, sleep } from './lib/harness.mjs';
import { luminance, contrast, parse } from './lib/color.mjs';

let dusk, page;
before(async () => {
  dusk = await start();
  page = await dusk.open('/scheme-pairs.html');
  await sleep(300);
});
after(async () => dusk?.close());

const near = (actual, expected, what) => actual.forEach((v, i) =>
  assert.ok(Math.abs(v - (expected[i] ?? 1)) <= (i === 3 ? .02 : 2), `${what}: ${actual} is not ${expected}`));
const over = ([r, g, b, a = 1], ground) => [r, g, b].map((v, i) => v * a + ground[i] * (1 - a));

test('surfaces, outlines, bars and icons take the dark values the page gives', async () => {
  near(await colorOf(page, 'body'), [0, 0, 0], 'page');
  near(await colorOf(page, '#card'), [27, 31, 35], 'card');
  for (const s of ['#field', '#field-short']) near(await colorOf(page, s, 'border-top-color'), [255, 255, 255, .75], s);
  near(parse((await styleOf(page, '#ring', 'box-shadow')).match(/[a-z]+\([^()]*\)/)[0]), [255, 255, 255, .75], 'outline drawn as a shadow');
  near(await colorOf(page, '#tab', 'background-color', '::after'), [255, 255, 255], 'the bar under the active tab');
  near(await colorOf(page, '#icon', 'fill'), [255, 255, 255, .6], 'icon');
  near(await colorOf(page, '#icon-attribute', 'fill'), [255, 255, 255, .6], 'icon coloured by an attribute');
});

test('a variable that is a pair in one place and a plain colour in another is told apart by the cascade', async () => {
  near(await colorOf(page, '#paired'), [113, 183, 251], 'button');
  near(await colorOf(page, '#paired', 'color'), [0, 0, 0, .9], 'its text');
  near(await colorOf(page, '#fallback'), [113, 183, 251], 'a pair as the fallback of a variable set elsewhere');
  const surface = await colorOf(page, '#plain');
  assert.ok(luminance(surface) < .05, `plain button: ${surface}`);
  assert.ok(contrast(await colorOf(page, '#plain', 'color'), surface) >= 4.5);
  const edge = await colorOf(page, '#edge-plain', 'border-top-color');
  assert.ok(luminance(edge) < .2, `a plain border is mapped: ${edge}`);
});

test('plain colours beside the pairs are mapped as on any page', async () => {
  const card = await colorOf(page, '#card');
  assert.ok(contrast(await colorOf(page, '#literal-text', 'color'), card) >= 4.5);
  const literal = await colorOf(page, '#literal');
  assert.ok(luminance(literal) < .05 && contrast(await colorOf(page, '#literal', 'color'), literal) >= 4.5);
});

test('a plain colour given later to a variable that was a pair everywhere is mapped', async () => {
  await page.evaluate(() => {
    const style = document.createElement('style');
    style.textContent = '#card { --surface: #fff; }';
    document.head.append(style);
  });
  await sleep(500);
  const card = await colorOf(page, '#card');
  assert.ok(luminance(card) < .05, `card: ${card}`);
  await page.evaluate(() => document.head.lastElementChild.remove());
  await sleep(500);
  near(await colorOf(page, '#card'), [27, 31, 35], 'card again');
});

test('a sheet of another origin that the page cannot read takes its pairs along', async () => {
  const other = await dusk.open('/scheme-pairs-cdn.html');
  await sleep(500);
  near(await colorOf(other, '#field', 'border-top-color'), [255, 255, 255, .75], 'outline');
  near(await colorOf(other, '#paired'), [113, 183, 251], 'button');
  near(await colorOf(other, '#paired', 'color'), [0, 0, 0, .9], 'its text');
  const plain = await colorOf(other, '#plain');
  assert.ok(luminance(plain) < .05 && contrast(await colorOf(other, '#plain', 'color'), plain) >= 4.5, `plain button: ${plain}`);
  await other.close();
});

test('turning off restores the light values', async () => {
  await dusk.settings({ mode: 'off' });
  await sleep(500);
  near(await colorOf(page, '#card'), [255, 255, 255], 'card');
  near(await colorOf(page, '#field', 'border-top-color'), [0, 0, 0, .75], 'field');
  near(await colorOf(page, '#paired'), [10, 102, 194], 'button');
  assert.ok(!(await page.evaluate(() => [...document.styleSheets].some(s => [...s.cssRules].some(r => r.cssText.includes('--dusk-'))))));
});
