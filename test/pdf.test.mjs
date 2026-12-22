// Requirement 9: PDFs opened in the browser are dark, and only the paper is remapped.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, screenshot, sleep } from './lib/harness.mjs';
import { PAGE } from './fixtures/pdf.mjs';

let dusk;
let page;
let light;
let box; // where page 1 of the document is on screen

const white = (p) => p.every((c) => c > 250);

async function untilRendered() {
  for (let i = 0; i < 50; i++) {
    const image = await screenshot(page);
    for (let x = 320; x < 900; x += 4) if (white(image.pixel(x, 400))) return image;
    await sleep(200);
  }
  throw new Error('the PDF viewer never painted');
}

before(async () => {
  dusk = await start();
  page = await dusk.open('/doc.pdf', { scheme: 'light', width: 900, height: 700, wait: false });
  await untilRendered();
  await sleep(1000);
  light = await screenshot(page);
  let left = 320;
  while (!white(light.pixel(left, 400))) left++;
  let right = 899;
  while (!white(light.pixel(right, 400))) right--;
  let top = 57;
  while (!white(light.pixel(left + 2, top))) top++;
  box = { left, top, scale: (right - left + 1) / PAGE.width };
});
after(async () => dusk?.close());

// A point in PDF units (origin bottom left) on screen.
const at = (image, x, y) => image.pixel(box.left + x * box.scale, box.top + (PAGE.height - y) * box.scale);
const region = (image, x0, y0, x1, y1) => {
  const out = [];
  for (let y = y0; y <= y1; y += 0.75) for (let x = x0; x <= x1; x += 0.75) out.push(at(image, x, y));
  return out;
};
const share = (pixels, fn) => pixels.filter(fn).length / pixels.length;

let dark;

test('light scheme: the viewer is untouched', () => {
  assert.ok(white(at(light, 390, 250)));
});

test('dark scheme, live: paper becomes soft grey and ink light', async () => {
  await dusk.scheme(page, 'dark');
  await sleep(1500);
  dark = await screenshot(page);
  const paper = at(dark, 390, 250);
  assert.ok(paper.every((c) => c >= 24 && c <= 45), 'paper ' + paper);
  // dense text: no white holes, no invisible black glyphs
  const text = region(dark, 22, 250, 380, 485);
  assert.ok(share(text, (p) => p[1] > 150) > 0.04, 'text is light');
  assert.ok(share(text, (p) => p[1] < 45) > 0.55, 'the ground between the letters is dark: ' + share(text, (p) => p[1] < 45));
  assert.equal(share(region(dark, 22, 488, 380, 497), (p) => p[1] > 60), 0, 'the top margin has no light speck');
  const heading = region(dark, 22, 207, 180, 218);
  assert.ok(share(heading, (p) => p[1] > 180) > 0.08, 'black heading is light now');
  assert.equal(share(heading, (p) => p[1] < 20), 0, 'no glyph left black');
  const grey = region(dark, 22, 181, 130, 190);
  assert.ok(share(grey, (p) => p[1] > 120) > 0.08, 'grey heading is readable');
});

test('dark art stays dark with its white text, saturated colours keep their hue, highlights darken', () => {
  const inBox = at(dark, 300, 130);
  assert.deepEqual(inBox, at(light, 300, 130), 'the dark box is as drawn');
  assert.ok(share(region(dark, 252, 92, 340, 99), (p) => p[1] > 200) > 0.08, 'white text still white');
  const red = at(dark, 60, 75);
  assert.ok(red[0] > 180 && red[1] < 80 && red[2] < 80, 'red ' + red);
  const blue = at(dark, 160, 75);
  assert.ok(blue[2] > 180 && blue[0] < 80, 'blue ' + blue);
  const highlight = at(dark, 200, 148);
  assert.ok(highlight[0] < 90 && highlight[0] > highlight[2] + 20, 'dark yellow ' + highlight);
});

test('toolbar, sidebar and gutter are left as they are', () => {
  for (const [x, y] of [[150, 20], [450, 20], [870, 28], [20, 400], [280, 400], [885, 400]]) {
    assert.deepEqual(dark.pixel(x, y), light.pixel(x, y), `${x},${y}`);
  }
});

test('back to light, the document is white again', async () => {
  await dusk.scheme(page, 'light');
  await sleep(1200);
  assert.ok(white(at(await screenshot(page), 390, 250)));
});

test('site Off leaves a PDF light under a dark system', async () => {
  await dusk.settings({ sites: { localhost: 'off' } });
  await dusk.scheme(page, 'dark');
  await page.reload({ waitUntil: 'load' });
  await sleep(1500);
  await untilRendered();
  assert.ok(white(at(await screenshot(page), 390, 250)));
});
