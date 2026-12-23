// Constructs that a tour of well-known sites showed going wrong, each reduced to what makes it general.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { start, sleep, state, settled, styleOf, colorOf, snapshot } from './lib/harness.mjs';
import { parse as parseColor, contrast, luminance, over } from './lib/color.mjs';

let dusk;
let page;
before(async () => {
  dusk = await start();
  page = await dusk.open('/web.html');
  await sleep(500);
});
after(() => dusk?.close());

const CANVAS = [30, 30, 30, 1];
const show = (color) => color.map((v) => Math.round(v * 100) / 100).join(',');
const bg = (id) => colorOf(page, id);
const ink = (id) => colorOf(page, id, 'color');
const dark = (c, what) => assert.ok(c[3] > .9 && luminance(c) < .1, `${what} is dark: ${show(c)}`);
const colours = (value) => value.match(/(rgba?|color|oklab)\([^()]*\)/g).map(parseColor);
async function readable(id) {
  const ground = await bg(id);
  dark(ground, id);
  assert.ok(contrast(await ink(id), ground) >= 4.5, `${id}: ${show(await ink(id))} on ${show(ground)}`);
}

test('a variable that is a gradient in another theme still darkens where it is a colour', () => readable('#nav-bar'));

test('gradients go dark through several variables and beside a fallback', async () => {
  for (const id of ['#chained', '#with-fallback']) {
    const image = await styleOf(page, id, 'background-image');
    assert.notEqual(image, 'none');
    for (const stop of colours(image)) dark(stop, id);
  }
});

test('a scoped brand colour is not replaced by the root\'s', async () => {
  const [r, g, b] = await bg('#forest');
  assert.ok(g > r + 10 && g > b + 30, show(await bg('#forest')));
});

test('a white variable goes dark although its fallback would stay', () => readable('#two'));

test('a yellow declared after its use gets dark ink', async () => {
  assert.ok(contrast(await ink('#late'), await bg('#late')) >= 7, show(await ink('#late')));
});

test('near-black buttons are raised whichever way their colour is given', async () => {
  const literal = await bg('#literal');
  for (const id of ['#near-black', '#near-fallback']) assert.ok(Math.abs(luminance(await bg(id)) - luminance(literal)) < .005, `${id}: ${show(await bg(id))}`);
});

test('a faint black tint sets its box apart', async () => {
  for (const id of ['#track', '#track-variable']) {
    const tint = await bg(id);
    assert.ok(tint[3] < .1 && luminance(over(tint, CANVAS)) > luminance(CANVAS) * 1.2, `${id}: ${show(tint)}`);
  }
});

test('outline rings held in variables or channels show', async () => {
  for (const [id, least] of [['#ring-variable', 2], ['#ring-channels', 1.3]]) {
    const ring = over(colours(await styleOf(page, id, 'box-shadow'))[0], CANVAS);
    assert.ok(contrast(ring, CANVAS) >= least, `${id}: ${show(ring)}`);
  }
});

test('all: unset clears what the cleared background said', async () => {
  assert.ok(contrast(await ink('#unset'), CANVAS) >= 4.5, show(await ink('#unset')));
});

test('bars under tabs show when size and colour are declared apart, or are 4px thick', async () => {
  assert.ok(contrast(await colorOf(page, '#tab', 'background-color', '::after'), CANVAS) >= 2);
  assert.ok(contrast(await bg('#indicator'), CANVAS) >= 2);
});

test('text over a layer that stays keeps its colour', async () => {
  assert.deepEqual((await ink('#cell')).slice(0, 3).map(Math.round), [105, 48, 0]);
});

test('an arrow drawn with borders matches its box', async () => {
  const arrow = await colorOf(page, '#arrow', 'border-bottom-color', '::after');
  assert.ok(contrast(arrow, await bg('#arrow')) < 1.05, show(arrow));
});

test('a thick page-coloured frame goes with the page, a hard shadow with its box', async () => {
  dark(await colorOf(page, '#framed', 'border-top-color'), 'frame');
  assert.deepEqual(colours(await styleOf(page, '#marked', 'box-shadow'))[0].slice(0, 3).map(Math.round), [255, 219, 0]);
});

test('a vivid gradient under white text is kept whole', async () => {
  const stops = colours(await styleOf(page, '#hero', 'background-image'));
  assert.deepEqual(stops.at(-1).slice(0, 3).map(Math.round), [168, 228, 255]);
});

test('text inherited from a surface that stays is mapped on one that does not', () => readable('#current'));

test('a mask named in a style attribute makes an icon', async () => {
  assert.ok(contrast(await bg('#mask'), CANVAS) >= 4.5, show(await bg('#mask')));
});

test('a stretched shape in the text colour is a surface', async () => {
  dark(await colorOf(page, '#corner', 'fill'), 'corner');
});

test('a dark wordmark in a data: background is lifted', async () => {
  const image = await styleOf(page, '#wordmark', 'background-image');
  assert.ok(!image.includes('3d3d3d'), image);
});

test('colour swatches keep their colour, larger boxes do not', async () => {
  assert.deepEqual((await bg('#swatch')).slice(0, 3).map(Math.round), [244, 198, 207]);
  assert.deepEqual((await bg('#swatch-white')).slice(0, 3).map(Math.round), [255, 255, 255]);
  dark(await bg('#card'), 'card');
});

test('SVG: panels, plates and two-tone marks keep their contrast', async () => {
  const fill = (selector) => colorOf(page, selector, 'fill');
  assert.ok(contrast(await fill('#panel rect:first-child'), await fill('#panel rect:last-child')) >= 4.5, 'panel');
  assert.ok(contrast(await fill('#badge path:first-child'), await fill('#badge path:last-child')) >= 7, 'badge');
  assert.ok(contrast(await fill('#cube path:first-child'), await fill('#cube path:last-child')) >= 4.5, 'cube');
  assert.ok(contrast(await fill('#masthead path:last-child'), CANVAS) >= 4.5, 'masthead');
});

test('shadow roots have the same defaults as the page', async () => {
  const [button, path] = await page.$eval('#host', (host) => ['button', 'path'].map((s, i) =>
    getComputedStyle(host.shadowRoot.querySelector(s))[i ? 'fill' : 'backgroundColor']));
  assert.ok(contrast(parseColor(button), CANVAS) > 1.35, button);
  assert.ok(contrast(parseColor(path), CANVAS) >= 4.5, path);
});

test('turning off restores all of it', async () => {
  await dusk.settings({ mode: 'off' });
  const off = await dusk.open('/web.html', { wait: false });
  await sleep(300);
  await page.bringToFront();
  await sleep(300);
  assert.deepEqual(await snapshot(page), await snapshot(off));
  await off.close();
  await dusk.settings();
});

// --- pages served from here, with sheets of another origin -----------------------------------------

async function serving(files, run) {
  const server = http.createServer(async (request, response) => {
    const [type, body, delay] = files[request.url] || [];
    if (delay) await sleep(delay);
    response.writeHead(type ? 200 : 404, { 'content-type': type || 'text/plain' });
    response.end(body);
  }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.on('listening', resolve));
  const { port } = server.address();
  const other = `http://localhost:${port}`;
  for (const url of Object.keys(files)) files[url][1] = files[url][1].replaceAll('{{OTHER}}', other);
  try { await run(`http://127.0.0.1:${port}`); } finally { server.close(); }
}
const html = (body) => ['text/html', `<!doctype html><meta charset="utf-8">${body}`];
const css = (text, delay) => ['text/css', text, delay];

test('an @import without a space is followed, one further down is not', () => serving({
  '/': html('<link rel="stylesheet" href="{{OTHER}}/m.css"><div id="box">text</div><div id="card">card</div>'),
  '/m.css': css('@charset "utf-8";/* min */@import/**/"site.css"; #x{margin:0} @import "gone.css"; @import "slow.css"; #card{background:#fff;color:#111}'),
  '/site.css': css('#box{background:#fff;color:#111;padding:20px}'),
  '/slow.css': css('p{margin:0}', 2500),
}, async (base) => {
  const other = await dusk.open(base + '/', { expect: 'on' });
  await sleep(1000);
  assert.match(await state(other), /\bon\b/);
  for (const id of ['#box', '#card']) dark(await colorOf(other, id), id);
  await other.close();
}));

test('a copied sheet keeps its colours beside shorthands that cannot be serialized', () => serving({
  '/': html('<style>:root{--e1:#fff;--fg:#1a1a1a;--sp:4px;--w:1px}</style><link rel="stylesheet" href="{{OTHER}}/x.css"><span id="a">a</span><span id="b">b</span>'),
  '/x.css': css('#a{padding:var(--sp);padding-left:8px;background:var(--e1);color:var(--fg)} #b{border:1px solid var(--e1);border-left:0;background:var(--e1);color:var(--fg)}'),
}, async (base) => {
  const other = await dusk.open(base + '/', { expect: 'on' });
  await sleep(500);
  for (const id of ['#a', '#b']) {
    dark(await colorOf(other, id), id);
    assert.ok(contrast(await colorOf(other, id, 'color'), await colorOf(other, id)) >= 4.5);
  }
  await other.close();
}));

test('a page background is not judged by a declaration that applies elsewhere', () => serving({
  '/': html('<style>.tooltip{--page:#6b4d64}:root{--page:#fff}body{background-color:var(--page);color:#222}</style><p>text</p>'),
  '/unset': html('<style>.video{--page:#0b1b3f}body{background-color:var(--page);color:#000}</style><p>text</p>'),
}, async (base) => {
  for (const path of ['/', '/unset']) {
    const other = await dusk.open(base + path, { expect: 'on' });
    const ground = over(await colorOf(other, 'body'), await colorOf(other, 'html'));
    assert.ok(luminance(ground) < .1 && contrast(await colorOf(other, 'p', 'color'), CANVAS) >= 4.5, `${path}: ${show(ground)}`);
    await other.close();
  }
}));

test('a page that clears its own background is one even colour', () => serving({
  '/': html('<style>html,body{background:transparent;margin:0}main{background:#fff;width:500px;margin:0 auto;height:600px}</style><main>column</main>'),
}, async (base) => {
  const other = await dusk.open(base + '/', { expect: 'on' });
  assert.ok(contrast(await colorOf(other, 'html'), await colorOf(other, 'main')) < 1.03, await styleOf(other, 'html', 'background-color'));
  await other.close();
}));

test('light boxes on a dark page background have readable text', () => serving({
  '/': html('<style>html,body{margin:0;color:#232333}body{background:#39394d}main{background:#fff;height:1500px}</style><main>inherited text</main>'),
}, async (base) => {
  const other = await dusk.open(base + '/', { expect: 'on' });
  assert.ok(contrast(await colorOf(other, 'main', 'color'), await colorOf(other, 'main')) >= 4.5);
  await other.close();
}));

test('a light column between dark margins is themed', () => serving({
  '/': html('<style>body{background:#333;margin:0}main{background:#f2f2f2;color:#333;width:62%;margin-left:5%;min-height:1400px}</style><main><h1>Article</h1><p>Text</p></main>'),
}, async (base) => {
  const other = await dusk.open(base + '/', { expect: 'on' });
  dark(await colorOf(other, 'main'), 'column');
  await other.close();
}));

test('a dark theme named while sheets are being copied is noticed', () => {
  let count = 0;
  const files = {
    '/': html('<link rel="stylesheet" href="{{OTHER}}/slow.css"><style>:root{--bg:#fff;--fg:#212529}[data-theme=dark]{--bg:#212529;--fg:#dee2e6}' +
      'body{background:var(--bg);color:var(--fg)}</style><p>text</p><script>setTimeout(()=>document.documentElement.dataset.theme="dark",250)</script>'),
    '/slow.css': css('p{margin:0}'),
  };
  Object.defineProperty(files['/slow.css'], 2, { get: () => count++ ? 900 : 0 });
  return serving(files, async (base) => {
    const other = await dusk.open(base + '/', { wait: false });
    await settled(other, 'dark');
    await other.close();
  });
});

test('text on a sticky header whose ground is a layer beside it stays readable over a picture', () => serving({
  '/': html('<style>body{margin:0;background:#fff;color:#111}header{position:sticky;top:0;z-index:2;height:50px}.ground{position:absolute;inset:0;background:#fff}' +
    'nav{position:relative;padding:12px}img{display:block;width:100%;height:900px}</style><header><div class="ground"></div><nav><a id="link" style="color:#000">Section</a></nav></header>' +
    '<p>text</p><img src="/light.svg"><h2 id="over" style="margin-top:-200px;position:relative;height:40px">Over the picture</h2><div style="height:2000px"></div>'),
  '/light.svg': ['image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900"><rect width="1200" height="900" fill="#d8e4c8"/><circle cx="400" cy="300" r="200" fill="#e8c090"/></svg>'],
}, async (base) => {
  const other = await dusk.open(base + '/', { expect: 'on' });
  await other.evaluate(() => scrollTo(0, 300));
  await sleep(1500);
  assert.ok(contrast(await colorOf(other, '#link', 'color'), CANVAS) >= 4.5, show(await colorOf(other, '#link', 'color')));
  assert.ok(luminance(await colorOf(other, '#over', 'color')) < .1, 'text right on the picture keeps its colour');
  await other.close();
}));

test('a dark hero does not make a page dark whose white body lies on a black root', () => serving({
  '/': html('<style>html{background:#000}body{margin:0;background:#fff;color:#1b1b1b}.hero{height:75vh;background:#000;color:#fff}main{height:3000px;background:#fff}</style>' +
    '<div class="hero">Hero</div><main><h2>Featured</h2></main>'),
}, async (base) => {
  const other = await dusk.open(base + '/', { expect: 'on' });
  dark(await colorOf(other, 'main'), 'main');
  await other.close();
}));
