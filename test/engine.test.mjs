// Cases that broke on live sites.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { start, settled, styleOf, colorOf, sleep } from './lib/harness.mjs';
import { luminance, contrast } from './lib/color.mjs';

let dusk;
before(async () => (dusk = await start()));
after(async () => dusk?.close());
beforeEach(async () => dusk.settings());

const PROPERTIES = ['border-top-style', 'border-top-width', 'border-top-color', 'border-bottom-style', 'border-left-color',
  'background-color', 'background-repeat', 'padding-top', 'padding-left'];
const read = async (page, selector) => Promise.all(PROPERTIES.map((p) => styleOf(page, selector, p)));
const dark = async (page, selector) => luminance(await colorOf(page, selector)) < 0.05;

async function open() {
  const page = await dusk.open('/hard.html');
  await sleep(400); // the mirror of the cross-origin sheet
  return page;
}

test('a shorthand Chrome cannot serialize survives theming, copying and turning off', async () => {
  await dusk.settings({ mode: 'off' });
  const page = await dusk.open('/hard.html', { wait: false });
  await sleep(500);
  const original = await read(page, '#lossy');

  await dusk.settings();
  await settled(page, 'on');
  const layout = (values) => values.filter((_, i) => !PROPERTIES[i].includes('color'));
  assert.deepEqual(layout(await read(page, '#lossy')), layout(original));
  for (const property of ['text-decoration-color', '-webkit-text-stroke-color']) {
    assert.ok(luminance(await colorOf(page, '#lossy', property)) > 0.4, `${property} from the source`);
  }

  await page.evaluate(() => document.dispatchEvent(new ClipboardEvent('copy', { bubbles: true })));
  await sleep(100);
  assert.deepEqual(layout(await read(page, '#lossy')), layout(original), 'after a copy');

  await dusk.settings({ mode: 'off' });
  await settled(page, 'off');
  assert.deepEqual(await read(page, '#lossy'), original);
  await page.close();
});

test('a mirrored sheet does not let earlier rules beat later ones', async () => {
  const page = await open();
  assert.ok(await dark(page, '#kept'), 'mirrored');
  assert.equal(await styleOf(page, '#kept', 'margin-left'), '30px');
  assert.equal(await styleOf(page, '#shown', 'display'), 'block');
  await page.close();
});

test('a variable that is `none` elsewhere is still themed where it holds a colour', async () => {
  const page = await open();
  assert.ok(await dark(page, '#nav'), await styleOf(page, '#nav', 'background-color'));
  await page.close();
});

test('yellow and amber surfaces stay, with dark text on them', async () => {
  const page = await open();
  for (const selector of ['#amber', '#fallback', '#cell']) {
    const background = await colorOf(page, selector);
    const text = await colorOf(page, selector, 'color');
    assert.ok(luminance(background) > 0.4, `${selector} background ${background}`);
    assert.ok(contrast(text, background) >= 4.5, `${selector} ${text} on ${background}`);
  }
  assert.match(await styleOf(page, '#gradient', 'background-image'), /rgb\(241, 201, 51\)/);
  assert.equal(await styleOf(page, '#gradient', 'color'), 'rgb(7, 53, 144)');
  assert.ok(await dark(page, '#pale'), 'a pale tint is still darkened');
  const [mark, ink] = [await colorOf(page, '#mark'), await colorOf(page, '#mark', 'color')];
  assert.ok(contrast(ink, mark) >= 4.5, `inline highlight ${ink} on ${mark}`);
  // a child with its own colour is lightened, so its yellow parent has to go dark
  const [behind, child] = [await colorOf(page, '#parent'), await colorOf(page, '.own', 'color')];
  assert.ok(contrast(child, behind) >= 3, `child ${child} on ${behind}`);
  await page.close();
});

test('colours inside an SVG mask are left alone, and a page texture is darkened', async () => {
  const page = await open();
  assert.equal(await styleOf(page, '#cut', 'fill'), 'rgb(0, 0, 0)');
  assert.equal(await styleOf(page, 'body', 'background-blend-mode'), 'multiply');
  assert.ok(await dark(page, 'body'));
  await page.close();
});

test('stepping aside for a copy does not run the page\'s transitions', async () => {
  const page = await open();
  await page.bringToFront();
  await page.evaluate(() => {
    window.runs = 0;
    document.addEventListener('transitionrun', () => window.runs++);
    document.dispatchEvent(new ClipboardEvent('copy', { bubbles: true }));
  });
  await sleep(200);
  assert.equal(await page.evaluate(() => window.runs), 0);
  await page.close();
});

test('the copy of a cross-origin sheet follows the sheet being disabled by script', async () => {
  const page = await open();
  const toggle = async (disabled) => {
    await page.evaluate((v) => (document.querySelector('link[rel=stylesheet]').sheet.disabled = v), disabled);
    await sleep(100);
    return [await styleOf(page, '#kept', 'margin-left'), await styleOf(page, '#kept', 'background-color')];
  };
  const themed = await styleOf(page, '#kept', 'background-color');
  assert.deepEqual(await toggle(true), ['0px', 'rgba(0, 0, 0, 0)']);
  assert.deepEqual(await toggle(false), ['30px', themed]);
  await page.close();
});
