// README: what Dusk fetches from other servers, it fetches without cookies.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { start, sleep } from './lib/harness.mjs';

// The page and the other server are two ports of localhost: the same site, so that SameSite would not hide the cookie.
const hits = [];
const servers = [];
let dusk, page_, other;

function handle(request, response) {
  hits.push({ url: request.url, cookie: request.headers.cookie || '', origin: request.headers.origin || '' });
  const send = (type, body, headers = {}) => {
    response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', ...headers });
    response.end(body);
  };
  if (request.url === '/login') return send('text/html', 'in', { 'set-cookie': 'sid=secret; Path=/' });
  if (request.url === '/page.html') {
    return send('text/html', `<!doctype html><link rel="stylesheet" href="${other}/readable.css">
      <link rel="stylesheet" href="${other}/opaque.css"><body>text</body>`);
  }
  const cors = request.url === '/readable.css' ? { 'access-control-allow-origin': '*' } : {};
  send('text/css', 'body { background: #fff }', cors);
}

const listen = () =>
  new Promise((resolve) => {
    const server = http.createServer(handle);
    servers.push(server);
    server.listen(0, '127.0.0.1', () => resolve(`http://localhost:${server.address().port}`));
  });

before(async () => {
  [page_, other] = [await listen(), await listen()];
  dusk = await start();
});
after(async () => {
  await dusk?.close();
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
});

const requests = async (url, origin) => {
  for (let i = 0; i < 100; i++) {
    const found = hits.filter((h) => h.url === url && h.origin === origin);
    if (found.length) return found;
    await sleep(50);
  }
  assert.fail(`${url} was never requested with origin "${origin}": ${JSON.stringify(hits)}`);
};

test('neither the page-side fetch nor the worker sends a cookie', async () => {
  const login = await dusk.open(other + '/login', { wait: false });
  await login.close();

  const page = await dusk.open(page_ + '/page.html', { expect: 'on' });
  // The page's own <link> carries no Origin and may well carry the cookie: it shows that there is one to send.
  assert.equal((await requests('/readable.css', ''))[0].cookie, 'sid=secret');
  for (const hit of await requests('/readable.css', page_)) assert.equal(hit.cookie, '', 'the page-side fetch');

  const reply = await (await dusk.worker()).evaluate(
    (url, origin) => fetchResource({ url, kind: 'css' }, { tab: { id: 1 }, origin, url: origin + '/' }),
    other + '/worker.css', page_);
  assert.equal(reply.ok, true);
  const worker = hits.filter((h) => h.url === '/worker.css');
  assert.ok(worker.length, 'the worker asked the server');
  for (const hit of worker) assert.equal(hit.cookie, '', 'the worker');
  await page.close();
});
