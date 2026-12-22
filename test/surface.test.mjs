// Colours depend on the surface behind them: what stays as designed keeps its text, borders and icons as designed.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { start, settled, styleOf, colorOf, snapshot, sleep } from './lib/harness.mjs';
import { luminance, contrast, hue } from './lib/color.mjs';

let dusk, page;
before(async () => {
  dusk = await start();
  page = await dusk.open('/surface.html');
  await sleep(300);
});
after(async () => dusk?.close());
beforeEach(async () => dusk.settings());

const bg = selector => colorOf(page, selector);
const fg = selector => colorOf(page, selector, 'color');
const fill = selector => colorOf(page, selector + ' path', 'fill');
const light = color => luminance(color) > 0.4;
const dark = color => luminance(color) < 0.05;
const show = (...colors) => colors.map(c => c.map(v => Math.round(v * 100) / 100).join(',')).join(' on ');
const readable = async (selector, behind = selector) => {
  const [text, surface] = [await fg(selector), await bg(behind)];
  assert.ok(contrast(text, surface) >= 4.5, `${selector}: ${show(text, surface)}`);
};

test('text and links with their own dark colour stay dark on a yellow surface', async () => {
  assert.ok(light(await bg('#bar')));
  for (const selector of ['#bar-link', '#bar-text', '#bar-default']) await readable(selector, '#bar');
  assert.ok(dark(await bg('#bar-card')), 'a white card inside still goes dark');
  await readable('#card-link', '#bar-card');
});

test('a button coloured by variant variables keeps its yellow and its dark text', async () => {
  assert.ok(light(await bg('#var-yellow')), show(await bg('#var-yellow')));
  await readable('#var-yellow');
  await readable('#var-blue');
  assert.ok(hue(await bg('#var-blue')).c > 0.15, 'still blue');
  assert.ok(light(await colorOf(page, '#var-blue', 'border-top-color')), 'its white border stays');
  assert.ok(light(await fg('#var-none')), 'the variant-less button is lifted');
});

test('a class name does not decide what a surface is', async () => {
  assert.ok(light(await bg('#named')), show(await bg('#named')));
});

test('a yellow gradient with a notch or a darker corner stays, from a sheet or a style attribute', async () => {
  for (const selector of ['#notch', '#notch-inline']) {
    const image = await styleOf(page, selector, 'background-image');
    assert.match(image, /rgb\(246, 163, 19\)/, selector);
  }
});

test('a box cut out by an icon mask is ink and is lifted', async () => {
  for (const selector of ['#mask-same', '#mask-split']) {
    assert.ok(luminance(await bg(selector)) > 0.2, `${selector} ${show(await bg(selector))}`);
  }
});

test('gradient stops defined after the rule was read are still mapped', async () => {
  await page.evaluate(() => window.defineLate());
  await sleep(300);
  const image = await styleOf(page, '#late', 'background-image');
  assert.doesNotMatch(image, /rgb\(255, 255, 255\)|rgb\(247, 248, 248\)/, image);
});

test('a variable set only in a style attribute is known to shorthands', async () => {
  const edge = await colorOf(page, '#inline-var', 'border-top-color');
  assert.ok(luminance(edge) < 0.15, show(edge));
});

test('!important colours in style attributes do not leave unreadable text', async () => {
  for (const selector of ['#important', '#important-child']) {
    const paint = await colorOf(page, selector, '-webkit-text-fill-color');
    assert.ok(light(paint), `${selector} is painted ${show(paint)}`);
  }
  await readable('#important-box');
});

test('a white outline stays white on a surface that stays, and a white gutter does not turn grey', async () => {
  const outline = await colorOf(page, '#outline', 'border-top-color');
  assert.ok(light(outline), show(outline));
  const gutter = await colorOf(page, '#gutter', 'border-left-color');
  assert.ok(luminance(gutter) < 0.02, show(gutter));
});

test('a white control on a dark section stays white, a white card there goes dark', async () => {
  for (const selector of ['#pill', '#pill-button']) {
    assert.ok(light(await bg(selector)), `${selector} ${show(await bg(selector))}`);
    await readable(selector);
    assert.ok(light(await colorOf(page, selector, 'border-top-color')), `${selector} border`);
  }
  assert.ok(dark(await bg('#hero-card')));
  await readable('#hero-card');
  assert.ok(dark(await bg('#card-pill')), 'inside the white card it goes dark');
  assert.ok(dark(await bg('#lone-pill')), 'on the light page it goes dark');
  await readable('#lone-pill');
});

test('a default-black svg is lifted as a neutral, stays black on yellow, and takes a fill it inherits', async () => {
  const logo = await fill('#black-logo');
  assert.ok(light(logo) && hue(logo).c < 0.03, `black logo in a link: ${show(logo)}`);
  assert.ok(dark(await fill('#bar-logo')), show(await fill('#bar-logo')));
  const inherited = await fill('#inherits');
  assert.ok(inherited[1] > inherited[0] && hue(inherited).c > 0.08, show(inherited));
});

test('a brand red graphic stays red', async () => {
  const red = await fill('#red-logo');
  assert.ok(red[1] < 60 && red[2] < 60, show(red));
  const navy = await fill('#navy-logo');
  assert.ok(contrast(navy, [30, 30, 30, 1]) >= 6, `a dark one is lifted all the way: ${show(navy)}`);
});

test('a near-black button is raised from the canvas; a near-black footer is not', async () => {
  assert.ok(contrast(await bg('#black-button'), [30, 30, 30, 1]) > 1.35, show(await bg('#black-button')));
  await readable('#black-button');
  assert.ok(luminance(await bg('#black-footer')) < 0.01);
});

test('underline and highlighter gradients are not surfaces', async () => {
  for (const selector of ['#underline', '#marker']) {
    assert.ok(luminance(await fg(selector)) > 0.2, `${selector} ${show(await fg(selector))}`);
  }
});

test('a dark !important background keeps light text, and svg lettering keeps the contrast of text', async () => {
  const [text, surface] = [await fg('#important-dark span'), await bg('#important-dark')];
  assert.ok(contrast(text, surface) >= 4.5, show(text, surface));
  const label = await colorOf(page, '#chart-label', 'fill');
  assert.ok(contrast(label, [30, 30, 30, 1]) >= 4.5, show(label));
});

test('shorthands Chrome cannot serialise are themed, and everything restores exactly', async () => {
  await dusk.settings({ mode: 'off' });
  const fresh = await dusk.open('/surface.html', { wait: false });
  await sleep(500);
  const original = await snapshot(fresh);
  await dusk.settings();
  await settled(fresh, 'on');
  await sleep(300);
  for (const selector of ['#fade', '#fade-linked']) {
    const image = await styleOf(fresh, selector, 'background-image');
    assert.doesNotMatch(image, /rgb\(2(55|38), 2(55|38), 2(55|38)\)/, `${selector} ${image}`);
  }
  assert.equal(await styleOf(fresh, '#fade', 'background-repeat'), 'no-repeat');
  assert.equal(await styleOf(fresh, '#fade-linked', 'background-repeat'), 'repeat-x');
  await dusk.settings({ mode: 'off' });
  await settled(fresh, 'off');
  const restored = await snapshot(fresh);
  assert.deepEqual(restored.computed, original.computed);
  assert.deepEqual(restored.sheets, original.sheets);
  assert.equal(restored.html, original.html);
  await fresh.close();
});
