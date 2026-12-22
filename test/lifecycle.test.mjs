// What a page does to its documents over time: rewrites them, builds and drops components, loads in the background or
// ahead of time, and links sheets Dusk cannot read.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { start, settled, state, styleOf, sleep } from './lib/harness.mjs';

const light = 'body{background:#fff;color:#222}';
const written = `<!doctype html><style>${light}p{background:#fafafa;color:#333}</style><body contenteditable><p id=a>one</p><p id=b>two</p>`;
const PAGES = {
  '/host.html': `<!doctype html><style>${light}</style><body><p>host</p><iframe id="editor" width="400" height="200"></iframe>`,
  '/rows.html': `<!doctype html><style>${light}</style><body><div id=view></div><script>
    customElements.define('x-row', class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: 'open' })
      .innerHTML = '<style>div{background:#fff;color:#222}</style>' + '<div><span>cell</span></div>'.repeat(10); } });
    window.turns = async (n) => { for (let i = 0; i < n; i++) {
      view.replaceChildren(...Array.from({ length: 50 }, () => document.createElement('x-row')));
      await new Promise((r) => setTimeout(r, 30)); } view.replaceChildren(); };
    window.back = () => { const row = document.createElement('x-row'); view.append(row); window.gone = row; };
  </script>`,
  '/late-dark.html': '<!doctype html><link rel=stylesheet href="/dark.css"><body><p>a dark app</p>',
  '/dark.css': 'body{background:#121212;color:#eee}',
  '/first.html': `<!doctype html><style>${light}</style><body><a href="/next.html">next</a>
    <script type="speculationrules">{"prerender":[{"urls":["/next.html"],"eagerness":"immediate"}]}</script>`,
  '/next.html': '<!doctype html><style>html,body{background:#111;color:#eee}</style><body><iframe src="/frame.html"></iframe>',
  '/frame.html': `<!doctype html><style>${light}</style><body><p>inside</p>`,
  '/chain.html': `<!doctype html><style>${light}</style><body><div id=view></div><script>
    const sheets = Array.from({ length: 20 }, () => { const sheet = new CSSStyleSheet();
      sheet.replaceSync(Array.from({ length: 25 }, (_, i) => '.c' + i + '{background:#fff;color:#222}').join(''));
      return sheet; });
    // one component after another, each in a microtask of its own
    window.build = async (n) => { const from = performance.now();
      for (let i = 0; i < n; i++) { await null; const host = view.appendChild(document.createElement('div'));
        const root = host.attachShadow({ mode: 'open' }); root.adoptedStyleSheets = [sheets[i % 20]];
        root.innerHTML = '<p class=c1>cell</p>'; }
      await new Promise((r) => setTimeout(r)); return performance.now() - from; };
  </script>`,
  '/parts.html': `<!doctype html><style>${light}</style><body><div id=view></div>`,
  '/styles.html': `<!doctype html><style>${light} i{display:inline-block;width:20px}</style><body>`,
};

let dusk, server, base;
before(async () => {
  server = http.createServer(async (request, response) => {
    const path = request.url.split('?')[0];
    if (path === '/dark.css') await sleep(700);
    response.writeHead(PAGES[path] ? 200 : 404, { 'content-type': path.endsWith('.css') ? 'text/css' : 'text/html' });
    response.end(PAGES[path]);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://localhost:${server.address().port}`;
  dusk = await start();
});
after(async () => {
  await dusk?.close();
  server.closeAllConnections();
  server.close();
});
beforeEach(async () => dusk.settings());

const atEvent = (frame, event) =>
  frame.evaluate((type) => {
    dispatchEvent(new Event(type));
    const colour = getComputedStyle(document.body).backgroundColor;
    dispatchEvent(new Event(type === 'beforeprint' ? 'afterprint' : 'input'));
    return colour;
  }, event);

test('an editor frame rewritten with document.write keeps print and editing to the originals', async () => {
  const page = await dusk.open(base + '/host.html');
  await sleep(300);
  await page.evaluate((html) => {
    const doc = document.getElementById('editor').contentDocument;
    doc.open();
    doc.write(html);
    doc.close();
  }, written);
  const frame = await (await page.$('#editor')).contentFrame();
  await settled(frame, 'on');
  assert.match(await styleOf(frame, 'body', 'background-color'), /oklab\(0\.23/);
  assert.equal(await atEvent(frame, 'beforeprint'), 'rgb(255, 255, 255)', 'print');
  assert.equal(await atEvent(frame, 'copy'), 'rgb(255, 255, 255)', 'copy');
  await sleep(50);
  await frame.evaluate(() => {
    document.body.focus();
    getSelection().collapse(document.getElementById('b').firstChild, 0);
  });
  await page.keyboard.press('Backspace');
  await sleep(100);
  assert.equal(await frame.evaluate(() => document.body.innerHTML), '<p id="a">onetwo</p>');
  await page.close();
});

test('the page rewriting itself is themed afresh, with everything that goes with it', async () => {
  const page = await dusk.open(base + '/styles.html');
  await page.evaluate((html) => {
    document.open();
    document.write(html);
    document.close();
  }, written);
  await settled(page, 'on');
  assert.equal(await atEvent(page, 'beforeprint'), 'rgb(255, 255, 255)');
  await page.evaluate(() => document.styleSheets[0].insertRule('#a{background:#fff}', document.styleSheets[0].cssRules.length));
  await sleep(200);
  assert.match(await styleOf(page, '#a', 'background-color'), /oklab\(0\.23/);
  await dusk.settings({ mode: 'off' });
  await settled(page, 'off');
  assert.equal(await styleOf(page, 'body', 'background-color'), 'rgb(255, 255, 255)');
  await page.close();
});

test('components that leave the page are let go, and one that returns is themed', async () => {
  const page = await dusk.open(base + '/rows.html');
  const cdp = await page.createCDPSession();
  await cdp.send('Performance.enable');
  await page.evaluate(() => window.turns(20));
  await sleep(1500);
  await cdp.send('HeapProfiler.collectGarbage');
  const { metrics } = await cdp.send('Performance.getMetrics');
  const nodes = metrics.find((m) => m.name === 'Nodes').value;
  assert.ok(nodes < 3000, `${nodes} nodes still held, of some 30000 made`);

  await page.evaluate(() => window.back());
  await sleep(200);
  await page.evaluate(() => window.gone.remove());
  await sleep(1300);
  await page.evaluate(() => document.getElementById('view').append(window.gone));
  await sleep(200);
  const cell = () => page.$eval('x-row', (row) => getComputedStyle(row.shadowRoot.querySelector('div')).backgroundColor);
  assert.match(await cell(), /oklab\(0\.23/);
  await page.evaluate(() => window.gone.remove());
  await sleep(1300);
  await dusk.settings({ mode: 'off' });
  await settled(page, 'off');
  await page.evaluate(() => document.getElementById('view').append(window.gone));
  assert.equal(await cell(), 'rgb(255, 255, 255)', 'no colour of ours comes back with it');
  await page.close();
});

test('a dark page loading in a background tab is judged once its sheet is in', async () => {
  const cdp = await dusk.browser.target().createCDPSession();
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', background: true });
  const page = await (await dusk.browser.waitForTarget((t) => t._targetId === targetId)).page();
  await dusk.scheme(page, 'dark');
  await page.goto(base + '/late-dark.html', { waitUntil: 'load' });
  await sleep(600);
  assert.equal(await page.evaluate(() => document.hidden), true);
  assert.equal(await state(page), 'dark');
  await page.close();
});

test('frames of a prerendered page follow that page, not the one it was loaded from', async () => {
  const page = await dusk.open(base + '/first.html');
  await sleep(1500);
  await Promise.all([page.waitForNavigation(), page.click('a')]);
  await sleep(800);
  assert.ok(await page.evaluate(() => performance.getEntriesByType('navigation')[0].activationStart > 0), 'was prerendered');
  const states = await Promise.all(page.frames().map((frame) => state(frame)));
  assert.deepEqual(states, ['dark', 'dark']);
  await page.close();
});

test('where a sheet that cannot be read leaves text unreadable, the page is left as drawn', async () => {
  const page = await dusk.open('/unreadable.html', { wait: false });
  await settled(page, 'off');
  assert.equal(await styleOf(page, 'body', 'background-color'), 'rgb(255, 255, 255)');
  assert.equal(await styleOf(page, 'p', 'color'), 'rgb(0, 0, 0)');
  // site mode "On" insists
  await dusk.settings({ sites: { localhost: 'on' } });
  await settled(page, 'on');
  await sleep(800);
  assert.equal(await state(page), 'on');
  await page.close();
});

test('a sheet that cannot be read and paints nothing changes nothing', async () => {
  const page = await dusk.open('/unreadable.html?harmless');
  await sleep(1000);
  assert.equal(await state(page), 'on bare');
  await page.close();
});

test('more style values than the cap are all themed while they are on the page', async () => {
  const page = await dusk.open(base + '/styles.html');
  await page.evaluate(() => {
    for (let i = 0; i < 2500; i++) {
      const cell = document.createElement('i');
      cell.style.cssText = `width:${i % 9}px;background-color:rgb(${200 + (i % 50)},${200 + Math.floor(i / 50)},230)`;
      if (i < 40) cell.setAttribute('style', `${cell.getAttribute('style')} color:#333 !important; background: #fff !important`);
      document.body.append(cell);
    }
  });
  await sleep(1000);
  const left = await page.$$eval('i', (cells) => cells.slice(40).filter((c) => +getComputedStyle(c).backgroundColor.match(/\d+/)[0] > 150).length);
  assert.equal(left, 0);
  const pinned = await page.$$eval('i', (cells) => cells.slice(0, 40).filter((c) => getComputedStyle(c).getPropertyValue('--dusk-l') !== '0').length);
  assert.equal(pinned, 0, 'boxes held light by !important keep their flags');
  await page.close();
});

test('components that appear one after another do not each cost a pass over all of them', async () => {
  const page = await dusk.open(base + '/chain.html');
  const ms = await page.evaluate(() => window.build(1000));
  const last = await page.$eval('#view > :last-child', (host) => getComputedStyle(host.shadowRoot.querySelector('p')).backgroundColor);
  assert.match(last, /oklab\(0\.23/);
  assert.ok(ms < 1500, `${Math.round(ms)} ms for 1000 components`);
  await page.close();
});

test('what a shadow root is given is themed before paint, and survives a move to another document', async () => {
  const page = await dusk.open(base + '/parts.html');
  const seen = await page.evaluate(async () => {
    const tick = () => new Promise((r) => queueMicrotask(r));
    const colour = (el) => getComputedStyle(el).backgroundColor;
    const host = view.appendChild(document.createElement('div'));
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<style>p{background:#fff}</style><p>a</p><i>b</i><b>c</b><u style="background:#fff">d</u>';
    for (let i = 0; i < 3; i++) await tick();
    const out = { arrived: colour(root.querySelector('p')) };
    await new Promise((r) => setTimeout(r, 100));
    const sheet = (css) => { const s = new CSSStyleSheet(); s.replaceSync(css); return s; };
    const [assigned, pushed] = [sheet('i{background:#fff}'), sheet('b{background:#fff}')];
    await new Promise((r) => setTimeout(r, 100));
    root.adoptedStyleSheets = [assigned];
    for (let i = 0; i < 3; i++) await tick();
    out.assigned = colour(root.querySelector('i'));
    root.adoptedStyleSheets.push(pushed);
    for (let i = 0; i < 3; i++) await tick();
    out.pushed = colour(root.querySelector('b'));
    const other = document.implementation.createHTMLDocument();
    other.body.append(host);
    view.append(host);
    await new Promise((r) => setTimeout(r, 100));
    out.moved = colour(root.querySelector('u'));
    return out;
  });
  for (const [what, value] of Object.entries(seen)) assert.match(value, /oklab\(0\.23/, what);
  await page.close();
});
