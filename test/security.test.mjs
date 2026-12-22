// Text the page's users control (attribute values, custom property names) reaches Dusk's sheets. It must stay text,
// and must not be able to tie up the tab.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { start, settled, sleep } from './lib/harness.mjs';

const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const cssName = (s) => [...s].map((c) => (/[a-zA-Z0-9-]/.test(c) ? c : `\\${c.codePointAt(0).toString(16)} `)).join('');

// breaks out of a declaration if written into rule text as it stands
const hostile = (via) => `var(--x)); } input { background-image: url(/leak?${via}) !important } ` +
  'body::before { content: "injected" !important } a { b: c(';
const name = '--z:1;html:has(&) input{background-image:url(/leak?name)!important}' +
  'html:has(&) body::after{content:"injected"!important}--y';
const bomb = (i) => `--a${i}: ${`var(--a${i}) `.repeat(16)}; background-color: var(--a${i})`;
const PAGES = {
  '/paint': `<svg width="20" height="20"><path d="M0 0h20v20H0z" fill="${esc(hostile('fill'))}" stroke="${esc(hostile('stroke'))}"/></svg>
    <svg preserveAspectRatio="none" width="20" height="20"><path d="M0 0h20v20H0z" fill="${esc(hostile('backdrop'))}"/></svg>`,
  '/names': `<p style="${esc(`color: #333; ${cssName(name)}: #fff`)}">a comment</p>`,
  '/bomb': `${[0, 1, 2, 3].map((i) => `<p style="${bomb(i)}">a comment</p>`).join('')}<p style="background-color: #fff">after</p>`,
};

let dusk, server, base;
const leaks = [];
before(async () => {
  server = http.createServer((request, response) => {
    if (request.url.startsWith('/leak')) leaks.push(request.url);
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(`<!doctype html><body style="background:#fff"><input value="secret">${PAGES[request.url] || ''}`);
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

for (const path of ['/paint', '/names']) {
  test(`${path}: nothing in an attribute becomes a rule`, async () => {
    leaks.length = 0;
    const page = await dusk.open(base + path);
    await sleep(500);
    const seen = await page.evaluate(() => ({
      before: getComputedStyle(document.body, '::before').content,
      after: getComputedStyle(document.body, '::after').content,
      input: getComputedStyle(document.querySelector('input')).backgroundImage,
    }));
    assert.deepEqual(seen, { before: 'none', after: 'none', input: 'none' });
    assert.deepEqual(leaks, []);
    await page.close();
  });
}

test('variables that hold themselves many times over do not tie up the page', async () => {
  const started = Date.now();
  const page = await dusk.open(base + '/bomb');
  const last = await page.$eval('p:last-of-type', (p) => getComputedStyle(p).backgroundColor);
  assert.match(last, /oklab\(0\.2/, 'themed past the bomb');
  assert.ok(Date.now() - started < 5000, `${Date.now() - started} ms`);
  await page.close();
});
