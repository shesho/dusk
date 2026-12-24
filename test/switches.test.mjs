// Colours that reach a rule through many variables, or through a pair of switches such as Lightning CSS writes for
// light-dark(): `var(--light, #fff)var(--dark, #000)`, where all but one of the variables are empty.
import test, { before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { start, colorOf } from './lib/harness.mjs';
import http from 'node:http';

let dusk, server, html = '', css = '', opened = [];
before(async () => {
  dusk = await start();
  server = http.createServer((request, response) => {
    const sheet = request.url.endsWith('.css');
    const text = request.url === '/a.css' ? css : LATE;
    response.writeHead(200, { 'content-type': sheet ? 'text/css' : 'text/html' }).end(sheet ? text : html);
  });
  await new Promise((resolve) => server.listen(0, resolve));
});
after(async () => {
  server?.closeAllConnections();
  server?.close();
  await dusk?.close();
});
afterEach(async () => {
  for (const page of opened.splice(0)) await page.close();
});
const LATE = ':root { --bg: var(--pale); --pale: #cedeee; --line: #b9c8d6 }';
const FILL = '<p>Words on the page, dark on white as the page wants them.</p>'.repeat(5);
const open = async (body) => {
  html = `<!doctype html><title>t</title><body style="background:#fff;color:#111">${body}${FILL}`;
  const page = await dusk.open(`http://127.0.0.1:${server.address().port}/`, { expect: 'on' });
  opened.push(page);
  return page;
};
// lightness, 0 to 1, of what a property computes to
const lightness = (page, selector, prop = 'background-color') => page.evaluate((selector, prop) => {
  const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  canvas.fillStyle = getComputedStyle(document.querySelector(selector)).getPropertyValue(prop);
  canvas.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
  return a ? (r * .2126 + g * .7152 + b * .0722) / 255 : null;
}, selector, prop);
const dark = async (page, ...selectors) => {
  for (const selector of selectors) {
    const back = await lightness(page, selector), text = await lightness(page, selector, 'color');
    assert.ok(back !== null && back < .35, `${selector} background ${back}`);
    assert.ok(text > .55, `${selector} text ${text}`);
  }
};

const SWITCHES = `:root { --light: initial; --dark: ; } .night { --light: ; --dark: initial; }`;

test('one colour out of a pair of switches is a colour, in a variable or on its own', async () => {
  const page = await open(`<style>${SWITCHES}
    .fig { --paper: var(--light,var(--ground,var(--ivory)))var(--dark,var(--slate)); --tint: var(--light,var(--green))var(--dark,color-mix(in srgb, var(--green) 18%, var(--paper))) }
    .fig { --line: var(--light, #ddd) var(--dark, #333); --ink: var(--light,#222)var(--dark,#eee) }
    :root { --ivory: #faf9f5; --slate: #1f1e1d; --green: #ced6bf }
    a { --paper: unset; --tint: unset }
    .a { background: var(--paper) } .b { background: var(--tint) } .c { background-color: var(--paper); color: var(--ink) }
    .d { background: var(--light,#fff)var(--dark,#000); color: var(--light,#222)var(--dark,#eee) }
    .e { background-color: var(--light,#fff) var(--dark,#000); border: 1px solid var(--line) }
    </style><div class="fig"><div class="a">a</div><div class="b">b</div><div class="c">c</div><div class="d">d</div><div class="e">e</div></div>
    <div class="fig night" style="color:#eee"><div class="a" id="na">a</div><div class="d" id="nd">d</div></div>`);
  await dark(page, '.a', '.b', '.c', '.d', '.e', '#na', '#nd');
  assert.ok(await lightness(page, '.e', 'border-top-color') < .5);
});

test('what a surface behind switches is, light, yellow or a gradient, is known as it is without them', async () => {
  const page = await open(`<style>${SWITCHES}
    :root { --amber: var(--light,#ffd814)var(--dark,#443300); --plain-amber: #ffd814; --white: var(--light,#fff)var(--dark,#111) }
    :root { --fade: var(--light,linear-gradient(#fff,#eef))var(--dark,#000) } .flat { --fade: #fff }
    .y { background: var(--amber) } .p { background: var(--plain-amber) }
    .g { background: var(--fade) }
    </style><div class="y">y</div><div class="p">p</div><div class="g">g</div>`);
  const rounded = async (...what) => (await colorOf(page, ...what)).map((v) => Math.round(v));
  assert.deepEqual(await rounded('.y', 'background-color'), await rounded('.p', 'background-color'));
  assert.deepEqual(await rounded('.y', 'color'), await rounded('.p', 'color'));
  const image = await page.$eval('.g', (el) => getComputedStyle(el).backgroundImage);
  assert.match(image, /gradient/);
  assert.doesNotMatch(image, /rgb\(255, 255, 255\)/);
});

test('switches in a sheet that cannot be read work in its copy', async () => {
  css = `${SWITCHES} :root { --paper: var(--light,#faf9f5)var(--dark,#111) } .a { background: var(--paper) } .d { background: var(--light,#fff)var(--dark,#000) }`;
  const page = await open(`<link rel="stylesheet" href="http://localhost:${server.address().port}/a.css"><div class="a">a</div><div class="d">d</div>`);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.a')).backgroundColor !== 'rgb(250, 249, 245)', { timeout: 5000 });
  await dark(page, '.a', '.d');
});

test('a copy made before its variables were declared is written again', async () => {
  css = '.a { background: var(--bg) } .c { border: 1px solid; border-color: var(--line) } .z { background: var(--never) }';
  const local = `http://localhost:${server.address().port}`;
  const page = await open(`<link rel="stylesheet" href="${local}/a.css"><style id="own">@import "${local}/a.css";</style><div class="a">a</div><div class="c">c</div><div class="z">z</div>`);
  await page.waitForSelector('[data-dusk-mirror]');
  const edge = () => lightness(page, '.c', 'border-top-color');
  for (const only of [false, true]) { // the link's copy, then the import's
    await page.evaluate((only, href) => {
      document.querySelector('#late')?.remove();
      if (only) document.querySelector('link').remove();
      const link = Object.assign(document.createElement('link'), { id: 'late', rel: 'stylesheet', href });
      document.head.append(link);
      return new Promise((resolve) => { link.onload = resolve; });
    }, only, `${local}/late.css`);
    await page.waitForFunction(() => /oklab/.test(getComputedStyle(document.querySelector('.a')).backgroundColor), { timeout: 5000 });
    await dark(page, '.a');
    assert.ok(await edge() < .5, `border ${await edge()}`);
  }
});

test('a colour a dozen variables away is a colour, also where they name each other', async () => {
  const chain = Array.from({ length: 14 }, (_, i) => `--c${i}: var(--c${i + 1});`).join('');
  const page = await open(`<style>:root { ${chain} --c14: #fff }
    :root { --bg: var(--web, var(--one)); --web: #cedeee; --one: rgb(var(--ch)); --ch: 255 255 255; --hover: var(--bg) }
    .elevated { --bg: var(--two) } .x:hover { --bg: var(--hover); --hover: var(--two) } .y { --two: var(--bg); --one: var(--hover) }
    :root { --two: #fffdf9 } .again { --web: var(--footer, var(--web)) }
    .far { background: var(--c0) } .loop { background: var(--bg) } .loop2 { background: var(--hover) } .loop3 { background: var(--two) }
    </style><div class="far">1</div><div class="loop">2</div><div class="loop2">3</div><div class="loop3">4</div>`);
  await dark(page, '.far', '.loop', '.loop2', '.loop3');
});

test('variables that never end, or are something else, do no harm', async () => {
  const chain = Array.from({ length: 3000 }, (_, i) => `--n${i}: var(--n${i + 1});`).join('');
  const page = await open(`<style>:root { ${chain} --n3000: #fff; --a: var(--b); --b: var(--a) }
    :root { --size: var(--light,10px)var(--dark,20px); --two: var(--p,red) var(--q,blue) }
    .n { background: var(--n0) } .l { background: var(--a, #fff) } .s { width: var(--size); background: var(--size) }
    .ok { background: #fff } </style><div class="n">n</div><div class="l">l</div><div class="s">s</div><div class="ok">ok</div>`);
  await dark(page, '.ok');
});
