// What Dusk spares the browser, and that sparing it changes nothing seen.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { start, settled, colorOf, sleep } from './lib/harness.mjs';
import { luminance } from './lib/color.mjs';

let dusk;
let servers; // the page's own, and another origin with its style sheets
let files = {}; // path -> [type, body, headers, delay]
let requests = [];
const url = (i) => `http://${i ? '127.0.0.1' : 'localhost'}:${servers[i].address().port}`;
before(async () => {
  dusk = await start();
  servers = [0, 1].map(() => createServer(async (request, response) => {
    const [type, body, headers = {}, delay = 0] = files[request.url] || [];
    requests.push([request.url, request.headers['sec-fetch-mode']]);
    if (!type) return response.writeHead(404).end();
    if (delay) await sleep(delay);
    response.writeHead(200, { 'content-type': type, ...headers }).end(body);
  }));
  await Promise.all(servers.map((server) => new Promise((resolve) => server.listen(0, resolve))));
});
after(async () => {
  servers?.forEach((server) => (server.closeAllConnections(), server.close()));
  await dusk?.close();
});
let opened = [];
afterEach(async () => {
  for (const page of opened.splice(0)) await page.close();
});
const open = async (html, options) => {
  files['/'] = ['text/html', `<!doctype html><title>t</title>${html}`];
  const page = await dusk.open(url(0) + '/', options);
  opened.push(page);
  return page;
};

test('restyling the page is no slower after a switch or a copy', async (t) => {
  await dusk.settings();
  const names = ['a', 'b', 'c', 'd'];
  const rules = Array.from({ length: 400 }, (_, i) => names.map((n) =>
    `.${n}${i} { color: rgb(${i % 200}, 20, 60); background-color: #fff; border: 1px solid #ddd; padding: ${i % 7}px }`).join('')).join('');
  const rows = Array.from({ length: 6000 }, (_, i) => `<div class="${names.map((n) => n + (i % 40)).join(' ')}"><span>${i}</span></div>`).join('');
  const page = await open(`<style>${rules}</style>${rows}`, { expect: 'on' });
  await page.bringToFront();
  const cdp = await page.createCDPSession();
  await cdp.send('Performance.enable');
  const styling = async () => (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'RecalcStyleDuration').value * 1000;
  const cost = async () => {
    const from = await styling();
    await page.evaluate(() => {
      for (let i = 0; i < 12; i++) {
        document.body.style.letterSpacing = `${i % 2}px`;
        void document.body.offsetHeight;
      }
    });
    return (await styling()) - from;
  };
  await cost();
  const first = await cost();
  await dusk.settings({ mode: 'off' });
  await settled(page, 'off');
  await dusk.settings();
  await settled(page, 'on');
  await cost();
  const switched = await cost();
  await page.evaluate(() => {
    getSelection().selectAllChildren(document.body.firstElementChild);
    document.execCommand('copy');
  });
  await settled(page, 'on');
  await cost();
  const copied = await cost();
  t.diagnostic(`${[first, switched, copied].map(Math.round).join(', ')} ms`);
  assert.ok(Math.max(switched, copied) < first * 1.6, `${first} ms, then ${switched} and ${copied}`);
});

test('copying from a field leaves the page alone; copying from the page restores it', async () => {
  await dusk.settings();
  const page = await open('<body style="background:#fff;color:#222"><p>text</p><input value="link"><textarea>more</textarea>', { expect: 'on' });
  const marks = (selector) => page.evaluate(async (s) => {
    const seen = [];
    const observer = new MutationObserver(() => seen.push(document.documentElement.getAttribute('data-dusk')));
    observer.observe(document.documentElement, { attributeFilter: ['data-dusk'] });
    const el = document.querySelector(s);
    if (el.select) el.select();
    else getSelection().selectAllChildren(el);
    document.execCommand('copy');
    await new Promise((resolve) => setTimeout(resolve, 100));
    observer.disconnect();
    return seen.length;
  }, selector);
  assert.equal(await marks('input'), 0);
  assert.equal(await marks('textarea'), 0);
  assert.ok(await marks('p') > 0);
});

test("the page's own style sheets stay in the browser's cache", async () => {
  await dusk.settings();
  // one answer per origin that asks: the copy Dusk fetches must not push out the page's
  files['/vary.css'] = ['text/css', 'p { color: #222; background: #fff }',
    { 'cache-control': 'max-age=3600', vary: 'Origin', 'access-control-allow-origin': '*' }];
  const html = `<link rel="stylesheet" href="${url(1)}/vary.css"><p>text</p>`;
  await open(html, { expect: 'on' });
  await sleep(500);
  requests = [];
  const again = await open(html, { expect: 'on' });
  await sleep(300);
  // (Dusk's own request comes first, so the page's needed none; what follows it puts the page's answer back)
  assert.equal(requests.find(([path]) => path === '/vary.css')?.[1] ?? 'cors', 'cors', JSON.stringify(requests));
  assert.ok(luminance(await colorOf(again, 'p')) < 0.05);
  // what may not be stored is not asked for a third time
  files['/fresh.css'] = ['text/css', 'p { color: #222 }', { 'cache-control': 'no-store', 'access-control-allow-origin': '*' }];
  requests = [];
  await open(`<link rel="stylesheet" href="${url(1)}/fresh.css"><p>text</p>`, { expect: 'on' });
  await sleep(500);
  assert.equal(requests.filter(([path]) => path === '/fresh.css').length, 2);
});

test('copies of style sheets that are in show as soon as the veil lifts, whatever is still on its way', async () => {
  await dusk.settings();
  const cors = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
  for (let i = 0; i < 5; i++) files[`/s${i}.css`] = ['text/css', `:root { --c${i}: #fff } .s${i} { background: var(--c${i}); color: #222 }`, cors];
  let asked = 0;
  // the page gets it at once, Dusk's copy takes longer than the veil waits
  Object.defineProperty(files, '/slow.css', { configurable: true, get: () => ['text/css', '.slow { background: #fff }', cors, asked++ ? 4000 : 0] });
  const links = ['s0', 's1', 's2', 's3', 's4', 'slow'].map((n) => `<link rel="stylesheet" href="${url(1)}/${n}.css">`).join('');
  const page = await open(`${links}${[0, 1, 2, 3, 4].map((i) => `<p class="s${i}">text</p>`).join('')}<p class="slow">text</p><script>
    new MutationObserver(() => {
      if (!window.first && /\\bon\\b/.test(document.documentElement.dataset.dusk)) {
        first = [...document.querySelectorAll('p')].map((p) => getComputedStyle(p).backgroundColor);
      }
    }).observe(document.documentElement, { attributeFilter: ['data-dusk'] });</script>`, { expect: 'on' });
  const first = await page.evaluate(() => window.first);
  assert.ok(first, 'the veil lifted');
  for (let i = 0; i < 5; i++) assert.notEqual(first[i], 'rgb(255, 255, 255)', `sheet ${i}: ${first.join(' ')}`);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.slow')).backgroundColor !== 'rgb(255, 255, 255)', { timeout: 6000 });
  delete files['/slow.css'];
});

test('a colour swatch in a closed panel is known for one when the panel opens', async () => {
  await dusk.settings();
  const page = await open(`<body style="background:#fff"><div id="panel" style="display:none">
    <i style="display:block;width:30px;height:30px;background-color:#ffe0b0"></i></div>`, { expect: 'on' });
  await page.evaluate(() => {
    document.querySelector('#panel').style.display = '';
    document.querySelector('i').style.backgroundColor = '#ffd0d8';
  });
  await sleep(400);
  assert.deepEqual((await colorOf(page, 'i')).slice(0, 3), [255, 208, 216]);
});

test('a rule that gains a colour while Dusk is off is themed when it is back', async () => {
  await dusk.settings();
  const page = await open('<style>body { background: #fff } .box { margin: 4px }</style><p class="box">text</p>', { expect: 'on' });
  await dusk.settings({ mode: 'off' });
  await settled(page, 'off');
  await page.evaluate(() => (document.styleSheets[0].cssRules[1].style.backgroundColor = '#fff'));
  await dusk.settings();
  await settled(page, 'on');
  assert.ok(luminance(await colorOf(page, '.box')) < 0.05);
});

test('icons told apart only by their place in a list are lifted without a wait, on layers too', async () => {
  await dusk.settings();
  for (let i = 0; i < 4; i++) {
    files[`/i${i}.svg`] = ['image/svg+xml', `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><path fill="#111" d="M${2 + i} 2h12v14h-12z"/></svg>`];
  }
  const page = await open(`<style>body { background: #fff } .icon { width: 20px; height: 20px }
    ${[0, 1, 2].map((i) => `li:nth-child(${i + 1}) .icon { background: url(/i${i}.svg) }`).join('')}
    [data-layer]::before { content: ''; display: block; width: 20px; height: 20px; background: url(/i3.svg) }</style>
    <ul>${'<li><div class="icon"></div></li>'.repeat(3)}</ul><b data-layer="x"></b>`, { expect: 'on' });
  await page.waitForFunction(() => [...document.querySelectorAll('.icon')].every((el) => /data:|blob:/.test(getComputedStyle(el).backgroundImage)) &&
    /data:|blob:/.test(getComputedStyle(document.querySelector('b'), '::before').backgroundImage), { timeout: 5000 });
});
