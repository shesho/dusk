// What sits on a surface follows it: cases from live pages, each reduced to a generic one.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { start, styleOf, colorOf, sleep } from './lib/harness.mjs';
import { luminance, contrast, hue, parse as parseColor } from './lib/color.mjs';

let dusk, page;
before(async () => {
  dusk = await start();
  page = await dusk.open('/surfaces.html', { height: 900 });
  await sleep(300);
});
after(async () => dusk?.close());
beforeEach(async () => dusk.settings());

const bg = selector => colorOf(page, selector);
const fg = selector => colorOf(page, selector, 'color');
const fill = selector => colorOf(page, selector, 'fill');
const light = color => luminance(color) > 0.4;
const dark = color => luminance(color) < 0.05;
const show = (...colors) => colors.map(c => c.map(v => Math.round(v * 100) / 100).join(',')).join(' on ');
const readable = (text, surface, what, ratio = 4.5) =>
  assert.ok(contrast(text, surface) >= ratio, `${what}: ${show(text, surface)} is ${contrast(text, surface).toFixed(2)}:1`);

test('a selector that begins with body is not the body: its brand surface stays', async () => {
  assert.equal(await styleOf(page, '#strip', 'background-color'), 'rgb(246, 163, 19)');
  assert.match(await styleOf(page, '#notched', 'background-image'), /rgb\(246, 163, 19\)/);
});

test('a shape stretched over a card is darkened like a surface, from a sheet or an attribute', async () => {
  for (const [shape, text] of [['#styled-shape', '#styled-text'], ['#attr-shape', '#attr-text']]) {
    const surface = await fill(shape);
    assert.ok(luminance(surface) < 0.2, `${shape} ${show(surface)}`);
    readable(await fg(text), surface, text);
  }
  assert.ok(light(await fill('#plain-icon path')), 'an icon is still lifted');
});

test('a white control stays white on a brand surface when its white is a variable declared elsewhere', async () => {
  assert.ok(light(await bg('#token-white')), show(await bg('#token-white')));
  readable(await fg('#token-white'), await bg('#token-white'), 'the control');
  const stops = (await styleOf(page, '#sweep', 'background-image')).match(/(rgb|oklab|color)\([^()]*\)/g);
  assert.equal(stops.length, 2);
  assert.ok(stops.every(s => light(parseColor(s))), 'the gradient drawn over it stays with it: ' + stops);
  assert.ok(dark(await bg('#token-panel')), 'a panel that is no control still goes dark');
  assert.ok(dark(await bg('#light-panel')));
  readable(await fg('#light-panel'), await bg('#light-panel'), 'panel on the page');
});

test('a variable set white in a style attribute goes dark, whatever the fallback where it is used', async () => {
  assert.ok(dark(await bg('#card')), show(await bg('#card')));
  readable(await fg('#card'), await bg('#card'), 'card');
  assert.ok(luminance(await bg('#card-unset')) < 0.05, 'the fallback stays dark');
  readable(await fg('#card-unset'), await bg('#card-unset'), 'card without the variable');
});

test('a masked icon that another rule turns white stays white', async () => {
  assert.ok(light(await bg('#masked')), show(await bg('#masked')));
});

test('a pure black surface is lifted like any dark one, and the text on it follows', async () => {
  const surface = await bg('#pitch');
  assert.ok(surface[0] > 0 && dark(surface), show(surface));
  readable(await fg('#pitch'), surface, 'grey on black', 3);
});

test('small white decorations and dots are ink, not surfaces', async () => {
  assert.ok(light(await colorOf(page, '#tag', 'background-color', '::after')), 'the dot on a red tag');
  const [dot, bar] = [await bg('#dot'), await bg('#bar')];
  assert.ok(dark(bar));
  assert.ok(contrast(dot, bar) >= 2.5, `bullet: ${show(dot, bar)}`);
  assert.ok(light(await bg('#active')), 'the active bullet, coloured by a rule that does not say its size');
  assert.ok(dark(await bg('#check')), 'a tiny box with a border is a control and goes dark');
});

test('a light layer drawn by a pseudo-element stays with the text on it in a dark section', async () => {
  const layer = await colorOf(page, '#layered', 'background-color', '::before');
  readable(await fg('#layered'), layer, 'text on the layer');
});

test('an inline !important background that stays keeps its text, whatever page rules declare !important', async () => {
  const paint = await colorOf(page, '#box', '-webkit-text-fill-color');
  readable(paint, await bg('#box'), 'forced box');
});

test('dark text on a mid-tone brand surface stays readable', async () => {
  readable(await fg('#teal-link'), await bg('#teal'), 'teal bar');
});

test('a saturated red icon drawn with currentColor stays red', async () => {
  const [r, g, b] = await fill('#play');
  assert.ok(r > 240 && g < 40 && b < 80, `${r},${g},${b}`);
});

test('cyan and green surfaces darken under white text: they are not yellow', async () => {
  readable(await fg('#cyan'), await bg('#cyan'), 'cyan', 3);
  assert.ok(light(await fg('#green')), show(await fg('#green')));
  assert.ok(hue(await bg('#cyan')).c > 0.07, 'still cyan');
  assert.ok(light(await fg('#cyan')), show(await fg('#cyan')));
});

test('a mint so bright that only dark ink reads on it stays, and its text stays dark', async () => {
  assert.equal(await styleOf(page, '#mint', 'background-color'), 'rgb(45, 220, 142)');
  readable(await fg('#mint-text'), await bg('#mint'), 'mint');
});

test('a yellow surface whose link inherits its colour gets dark ink, and a bright lime stays like a yellow', async () => {
  assert.equal(await styleOf(page, '#banner-link', 'background-color'), 'rgb(242, 209, 35)');
  readable(await fg('#banner-link'), await bg('#banner-link'), 'banner');
  assert.equal(await styleOf(page, '#lime', 'background-color'), 'rgb(178, 242, 30)');
  readable(await fg('#lime'), await bg('#lime'), 'lime');
});

test('a variable a build step left unreplaced somewhere does not leave backgrounds white', async () => {
  assert.ok(dark(await bg('#heart')), show(await bg('#heart')));
  readable(await fg('#heart'), await bg('#heart'), 'heart');
});

test('a white control that inherits its colour from a dark surface gets dark ink', async () => {
  assert.ok(light(await bg('#count')));
  readable(await fg('#count'), await bg('#count'), 'count');
});

test('a borderless text area does not turn into a grey band', async () => {
  assert.equal(await styleOf(page, '#area', 'background-color'), 'rgb(30, 30, 30)');
});

test('a constructed sheet: the background beside an unserializable border is still themed', async () => {
  assert.ok(dark(await bg('#built')), show(await bg('#built')));
});

test('a dark badge with white marks keeps its own ground', async () => {
  assert.ok(dark(await fill('#badge-ground')), show(await fill('#badge-ground')));
  assert.ok(light(await fill('#badge-mark')));
});

test('the copy of a sheet Chrome will not show changes no layout', async () => {
  const tab = await dusk.open('/mirror.html');
  await sleep(500);
  for (const id of ['#removed', '#unknown', '#fallback']) {
    assert.equal(await styleOf(tab, id, 'border-bottom-width'), '0px', id);
  }
  assert.equal(await styleOf(tab, '#kept', 'border-bottom-width'), '2px');
  assert.ok(luminance(await colorOf(tab, '#kept', 'border-bottom-color')) < 0.5, 'and is themed');
  await tab.close();
});

test('a tint that cannot be read stays with its text in a section that stays', async () => {
  for (const id of ['#tint-mix', '#tint-relative', '#tint-attribute']) readable(await fg(id), await bg(id), id);
});

test('a nested state rule is a variant only of the component it is nested in', async () => {
  await page.hover('#nested-row');
  assert.ok(luminance(await bg('#nested-row')) < 0.2, show(await bg('#nested-row')));
  for (const id of ['#listed', '#inner']) {
    await page.hover(id);
    assert.equal(await styleOf(page, id, 'background-color'), 'rgb(29, 78, 216)', id);
  }
  await page.mouse.move(0, 0);
  assert.ok(luminance(await bg('#restated')) < 0.2, `a rule without a state: ${show(await bg('#restated'))}`);
});

test('a divider drawn as a thin filled box is a line, as visible as on the light page', async () => {
  const ground = await bg('#lines');
  assert.ok(dark(ground), show(ground));
  const over = ([r, g, b, a = 1]) => [r, g, b].map((v, i) => v * a + ground[i] * (1 - a));
  for (const s of ['#line-hr', '#line-solid', '#line-black', '#line-upright', '#line-thick', '#line-attribute']) {
    const line = over(await bg(s));
    assert.ok(luminance(line) > luminance(ground) && contrast(line, ground) >= 1.2, `${s}: ${show(line, ground)}`);
  }
  const stops = (await styleOf(page, '#line-faded', 'background-image')).match(/(rgb|color|oklab)[^()]*\([^()]*\)/g).map(parseColor);
  for (const stop of stops) assert.ok(contrast(stop, ground) >= 1.2, `gradient: ${show(stop, ground)}`);
  const bar = await colorOf(page, '#line-tab', 'background-color', '::after');
  assert.ok(contrast(bar, ground) >= 3, `the bar under an active tab: ${show(bar, ground)}`);
  const ring = over(parseColor((await styleOf(page, '#line-ring', 'box-shadow')).match(/(rgba?|color|oklab)\([^()]*\)/)[0]));
  assert.ok(contrast(ring, ground) >= 1.5, `the outline of a field drawn as a shadow: ${show(ring, ground)}`);
  assert.ok(dark(await bg('#line-grown')), 'a box that only starts out 1px high is a surface');
  const kept = await bg('#line-kept');
  assert.ok(kept.slice(0, 3).every(v => Math.abs(v - 68) < 1), `a line on a surface that stays is left as designed: ${show(kept)}`);
});

test('layers of a background go dark together when one is a gradient held in a variable', async () => {
  const image = await styleOf(page, '#layers', 'background-image');
  const stops = image.match(/(rgba?|color|oklab)\([^()]*\)/g).map(parseColor).filter(c => c[3] !== 0);
  assert.ok(stops.length >= 3, image);
  for (const stop of stops) assert.ok(luminance(stop) < 0.2, show(stop));
  readable(await fg('#layers'), stops[0], 'text on the layers');
});

test('turning off restores every one of these', async () => {
  await dusk.settings({ mode: 'off' });
  await sleep(500);
  assert.equal(await styleOf(page, '#box', 'background-color'), 'rgb(246, 246, 246)');
  assert.equal(await styleOf(page, '#styled-shape', 'fill'), 'rgb(160, 214, 226)');
  assert.equal(await styleOf(page, '#masked', 'background-color'), 'rgb(255, 255, 255)');
  assert.equal(await styleOf(page, '#count', 'color'), 'rgb(34, 34, 34)');
  assert.equal(await styleOf(page, '#built', 'background-color'), 'rgb(255, 255, 255)');
  assert.equal(await styleOf(page, '#line-hr', 'background-color'), 'rgba(0, 0, 0, 0.1)');
});
