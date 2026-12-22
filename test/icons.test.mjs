// Icons drawn as `background-image`: which are redrawn, and what happens to the rules that name them.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { start, settled, styleOf, regionPixels, sleep } from './lib/harness.mjs';

let dusk, page;
const open = async (query = '') => {
  const p = await dusk.open('/icons.html' + query, { height: 1100 });
  await sleep(1200);
  return p;
};
before(async () => {
  dusk = await start();
  page = await open();
});
after(async () => dusk?.close());
beforeEach(() => dusk.settings());

const picture = (p, selector) => styleOf(p, selector, 'background-image');
const count = async (p, selector, want) => (await regionPixels(p, selector, 1, 0)).filter(want).length;
const bright = (p) => p.slice(0, 3).every((v) => v > 140);
const offOn = async (p, between) => {
  await dusk.settings({ mode: 'off' });
  await settled(p, 'off');
  await between?.();
  await dusk.settings();
  await settled(p, 'on');
  await sleep(1200);
};

test('a disc with a white mark on it stays as drawn', async () => {
  assert.doesNotMatch(await picture(page, '#disc'), /data:/);
});

test('vector icons keep their size: one of a wide strip, and one with a shape only', async () => {
  for (const s of ['#vector', '#shape']) {
    assert.match(await picture(page, s), /data:image\/svg/);
    const ink = await count(page, s, bright);
    assert.ok(ink > 60 && ink < 400, `${s}: ${ink}`);
  }
});

test('a moving icon keeps moving', async () => {
  assert.doesNotMatch(await picture(page, '#moving'), /data:/);
});

test('a url() without quotes beside a variable is found', async () => {
  assert.ok(await count(page, '#bare', bright) > 200);
});

test('an icon over a photo stays dark though the same file is lifted elsewhere', async () => {
  assert.doesNotMatch(await picture(page, '#arrow'), /data:/);
});

test('one declaration in many different style attributes is lifted for all of them', async () => {
  assert.equal(await page.$$eval('.n', (all) => all.filter((el) => getComputedStyle(el).backgroundImage.includes('data:')).length), 14);
});

test('where data: pictures are refused, icons in style attributes come back too', async () => {
  const p = await open(`?csp=${encodeURIComponent('img-src http:')}`);
  // (Chrome may show a copy it has already loaded: what counts is that there is an icon)
  for (const s of ['.n', '.n:last-child', '#bare']) {
    assert.ok(await count(p, s, (c) => bright(c) || c.slice(0, 3).every((v) => v < 25)) > 200, s);
  }
  await p.close();
});

test('icons of a copied sheet are lifted again after it is moved, and after off and on', async () => {
  const p = await open();
  assert.match(await picture(p, '#copied'), /data:/);
  await p.evaluate(() => document.querySelector('link').after(document.createElement('meta')));
  await sleep(1000);
  assert.match(await picture(p, '#copied'), /data:/);
  await offOn(p);
  assert.match(await picture(p, '#copied'), /data:/);
  await p.close();
});

const rule = () => [...document.styleSheets[0].cssRules].find((r) => r.selectorText === '.later');
const show = (p) => p.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<i style="background-image:url(/img/icon-navy.png)"></i><i id="later" class="later"></i>'));
for (const parked of [false, true]) {
  test(`a picture the page writes into its rule ${parked ? 'while Dusk is off ' : ''}is not overwritten`, async () => {
    const p = await open();
    const change = () => p.evaluate(`(${rule})().style.backgroundImage = 'url(/img/icon-color.png)'`);
    if (parked) await offOn(p, change);
    else await change();
    await show(p);
    await sleep(1200);
    assert.match(await picture(p, '#later'), /icon-color/);
    await dusk.settings({ mode: 'off' });
    await settled(p, 'off');
    assert.match(await picture(p, '#later'), /icon-color/);
    await p.close();
  });
}

test('icons of a view that opens are lifted at once on a large page: known names elsewhere, and shown a moment later', async () => {
  const p = await open();
  await p.evaluate(() => {
    document.head.insertAdjacentHTML('beforeend', `<style>
      .star { width: 20px; height: 20px; background: url(/img/icon-dark.png?list) }
      .mail .star { background-image: url(/img/icon-dark.png?mail) }
      .reply::before { content: ""; display: block; width: 20px; height: 20px; background: url(/img/icon-dark.png?reply) }</style>
      `);
    document.body.insertAdjacentHTML('beforeend', '<div class="list">' + '<p><i class="star"></i></p>'.repeat(5000) + '</div>');
  });
  await sleep(2500);
  // a round over all of it has just been made, so that the next one is far off
  await p.evaluate(() => document.body.classList.add('a'));
  await sleep(1500);
  await p.evaluate(() => document.body.classList.add('b'));
  const took = await p.evaluate(() => new Promise((resolve) => {
    document.body.insertAdjacentHTML('afterbegin', '<div class="mail"><i class="star"></i><div id="actions" style="display:none"><span class="reply"></span></div></div>');
    setTimeout(() => { document.getElementById('actions').style.display = ''; }, 150);
    const begun = performance.now(), out = {};
    const frame = () => {
      const now = performance.now() - begun;
      if (getComputedStyle(document.querySelector('.mail .star')).backgroundImage.includes('data:')) out.star ??= now;
      if (getComputedStyle(document.querySelector('.reply'), '::before').backgroundImage.includes('data:')) out.reply ??= now;
      if (out.star && out.reply || now > 8000) resolve([out.star ?? 9999, out.reply ?? 9999].map(Math.round));
      else setTimeout(frame, 20);
    };
    frame();
  }));
  assert.ok(Math.max(...took) < 1200, took.join(' and ') + ' ms');
  await p.close();
});
