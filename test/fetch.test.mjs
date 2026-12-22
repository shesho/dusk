// The worker fetches cross-origin stylesheets and icons that content scripts cannot read, and they end up in the
// page's DOM. Three local servers stand for the public internet, the user's network and the user's machine:
// Chrome is told which address space each port is in, and *.example names are resolved to them.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import { CHROME, EXTENSION, settled, sleep, shutdown } from './lib/harness.mjs';

const hits = [];
const servers = [];
let pub, lan, own, silent, secure; // ports
let browser, worker;
let served = 0; // numbers the responses of /numbered.css

function handle(request, response) {
  const port = request.socket.localPort;
  const { cookie, origin } = request.headers;
  hits.push({ port, method: request.method, url: request.url, cookie, origin });
  // a service on this machine that hangs up on methods it does not know
  if (port === silent && request.method === 'HEAD') return request.socket.destroy();
  const url = new URL(request.url, 'http://x');
  const send = (type, body, headers = {}) => {
    response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', ...headers });
    response.end(body);
  };
  switch (url.pathname) {
    case '/redirect':
      response.writeHead(302, { location: url.searchParams.get('to') });
      return response.end();
    case '/sheet.css':
      return send(url.searchParams.get('type') || 'text/css; charset=utf-8', `.box { background: #ffffff } /* ${port} */`);
    case '/numbered.css': // may be kept for a year, and no two responses are alike
      return send('text/css', `.n${++served} {}`, { 'cache-control': 'max-age=31536000' });
    case '/cors.css':
      return send('text/css', '.box { background: #ffffff }', { 'access-control-allow-origin': '*' });
    case '/cookie':
      return send('text/plain', 'ok', { 'set-cookie': 'id=1; Path=/' });
    case '/declared.css': // says it is too big; the body never needs to arrive
      response.writeHead(200, { 'content-type': 'text/css', 'content-length': 5 * 1024 * 1024 });
      return response.write('a{}');
    case '/chunked.css':
      response.writeHead(200, { 'content-type': 'text/css' });
      for (let i = 0; i < 5; i++) response.write(' '.repeat(1024 * 1024));
      return response.end();
    case '/big.png':
      return send('image/png', Buffer.alloc(5 * 1024 * 1024));
    case '/page.html':
      return send('text/html', `<!doctype html><link rel="stylesheet" href="${url.searchParams.get('css')}">
        <body style="background:#fff"><div class="box">text</div></body>`);
    default:
      return send('text/plain', 'ok');
  }
}

const listen = () =>
  new Promise((resolve) => {
    const server = http.createServer(handle);
    servers.push(server);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });

// The same network server over https, with a certificate made for the run.
async function listenSecurely() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dusk-cert-'));
  const [key, cert] = [path.join(dir, 'key.pem'), path.join(dir, 'cert.pem')];
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=intranet.example',
    '-keyout', key, '-out', cert], { stdio: 'ignore' });
  const server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, handle);
  fs.rmSync(dir, { recursive: true });
  servers.push(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server.address().port;
}

async function launch(extraArgs) {
  const instance = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    pipe: true,
    enableExtensions: [EXTENSION],
    args: extraArgs,
  });
  const target = await instance.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('/background/sw.js'));
  const sw = await target.worker();
  for (let i = 0; !(await sw.evaluate(() => !!globalThis.duskWorker).catch(() => false)); i++) {
    if (i > 100) throw new Error('the worker never started');
    await sleep(100);
  }
  return { instance, sw };
}

before(async () => {
  [pub, lan, own, silent] = [await listen(), await listen(), await listen(), await listen()];
  secure = await listenSecurely();
  ({ instance: browser, sw: worker } = await launch([
    '--host-resolver-rules=MAP *.example 127.0.0.1',
    `--ip-address-space-overrides=127.0.0.1:${pub}=public,127.0.0.1:${lan}=local,127.0.0.1:${secure}=local`,
    '--ignore-certificate-errors',
  ]));
});
after(async () => {
  await shutdown(browser);
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
});

const PUBLIC = () => `http://page.example:${pub}`;
const sheet = (host, port) => `http://${host}:${port}/sheet.css`;
const redirect = (from, to) => `${from}/redirect?to=${encodeURIComponent(to)}`;

// Calls the worker's handler as if a content script of a page at `origin` had sent the message.
const ask = (url, { origin = PUBLIC(), kind = 'css', sender, sw = worker } = {}) =>
  sw.evaluate(
    (message, from) => fetchResource(message, from).catch((e) => ({ ok: false, error: String(e.message || e) })),
    { url, kind },
    sender || { tab: { id: 1 }, origin, url: origin + '/' },
  );
const gets = (port) => hits.filter((h) => h.port === port && h.method === 'GET').map((h) => h.url);

async function refused(url, options, why) {
  hits.length = 0;
  const reply = await ask(url, options);
  assert.equal(reply.ok, false, `${url} must be refused`);
  if (why) assert.match(reply.error, why, url);
  return reply;
}

test('a public page gets public stylesheets, through redirects too', async () => {
  const direct = await ask(sheet('cdn.example', pub));
  assert.equal(direct.ok, true, direct.error);
  assert.match(direct.text, /background/);
  const moved = await ask(redirect(PUBLIC(), sheet('cdn.example', pub)));
  assert.equal(moved.ok, true, moved.error);
  assert.equal(moved.url, sheet('cdn.example', pub), 'the final URL, for resolving what the sheet refers to');
});

test('a redirect never takes a public page inside: nothing is even requested there', async () => {
  for (const to of [
    sheet('127.0.0.1', own),
    sheet('localhost', own),
    sheet('rebind.example', own), // a public name that resolves to this machine
    sheet('rebind.example', lan),
  ]) {
    await refused(redirect(PUBLIC(), to));
    assert.deepEqual([...gets(own), ...gets(lan)], [], to);
  }
  // Public, then inside, then public again: the middle hop counts.
  await refused(redirect(PUBLIC(), redirect(`http://127.0.0.1:${own}`, sheet('cdn.example', pub))));
  assert.deepEqual(gets(own), []);
});

test('a public name that resolves to the user network or machine is refused', async () => {
  for (const port of [own, lan]) {
    await refused(sheet('rebind.example', port), {}, /private address/);
    assert.deepEqual(gets(port), [], 'only a HEAD probe may arrive');
  }
});

test('a server inside that drops HEAD requests is not read either', async () => {
  await refused(sheet('rebind.example', silent), {}, /private address/);
  assert.deepEqual(gets(silent), []);
  await refused(sheet('rebind.example', silent), { origin: 'http://192.168.1.1' }, /private address/);
  assert.deepEqual(gets(silent), []);
});

test('a page on a private network does not reach this machine under a name either', async () => {
  const router = 'http://192.168.1.1';
  await refused(sheet('rebind.example', own), { origin: router }, /private address/);
  assert.deepEqual(gets(own), []);
  const beside = await ask(sheet('static.example', lan), { origin: router });
  assert.equal(beside.ok, true, beside.error);
});

test('every way of writing a private address is refused to a public page, before any request', async () => {
  const hosts = [
    '127.0.0.1', '127.1', '0x7f000001', '2130706433', '017700000001', '0.0.0.0', 'localhost', 'localhost.', 'localhost..',
    'LocalHost', 'a.localhost', '%6c%6f%63%61%6c%68%6f%73%74',
    '[::1]', '[::]', '[::ffff:127.0.0.1]', '[::ffff:192.168.0.1]', '[::127.0.0.1]', '[64:ff9b::7f00:1]', '[2002:7f00:1::]',
    '[fd00::1]', '[fc00::1]', '[fe80::1]', '[fec0::1]', '[ff02::1]',
    '10.1', '192.168.1.1', '0xc0a80101', '172.16.0.1', '169.254.169.254', '100.64.0.1', '198.18.0.1', '224.0.0.1',
    '255.255.255.255', 'router', 'nas.lan', 'printer.local', 'db.internal', 'box.home.arpa',
  ];
  for (const host of hosts) {
    await refused(`http://${host}:${own}/sheet.css`, {}, /private address/);
    assert.deepEqual(hits, [], host);
  }
  for (const url of ['ftp://cdn.example/a.css', 'data:text/css,a{}', 'file:///etc/hosts', 'chrome-extension://x/a.css']) {
    await refused(url, {}, /not http/);
  }
  const spaces = await worker.evaluate((list) => list.map((h) => spaceOf(h)), [
    'example.com', '8.8.8.8', '172.32.0.1', '192.169.0.1', '[2606:4700::1111]', '[2a00:1450::1]',
  ]);
  assert.deepEqual(spaces, [0, 0, 0, 0, 0, 0], 'public addresses stay public');
});

test('a page inside reaches its own space and further out, never further in', async () => {
  const machine = `http://localhost:${own}`;
  assert.equal((await ask(sheet('127.0.0.1', own), { origin: machine })).ok, true);
  assert.equal((await ask(redirect(machine, sheet('127.0.0.1', own)), { origin: machine })).ok, true);
  const router = 'http://192.168.1.1';
  assert.equal((await ask(sheet('cdn.example', pub), { origin: router })).ok, true);
  await refused(sheet('127.0.0.1', own), { origin: router }, /private address/);
  await refused(redirect(PUBLIC(), sheet('127.0.0.1', own)), { origin: router });
  assert.deepEqual(gets(own), []);
});

// Its certificate is what says that the name is the intranet's own.
test('an https intranet under a public-looking name still gets its own stylesheets', async () => {
  const origin = `https://intranet.example:${secure}`;
  const reply = await ask(sheet('static.example', lan), { origin });
  assert.equal(reply.ok, true, reply.error);
  await refused(sheet('static.example', own), { origin }, /private address/);
});

// Over http anyone can point their own name inside once their page has loaded.
test('an http name that now resolves inside reads nothing there', async () => {
  for (const port of [own, lan]) {
    await refused(sheet('rebind.example', port), { origin: `http://rebind.example:${port}` }, /private address/);
    assert.deepEqual(gets(port), [], 'only a HEAD probe may arrive');
  }
});

test('only tabs are served, and an opaque origin gets the public rules', async () => {
  const url = sheet('cdn.example', pub);
  await refused(url, { sender: { origin: PUBLIC(), url: PUBLIC() } });
  assert.deepEqual(hits, []);
  for (const from of [{ origin: 'null', url: 'data:text/html,x' }, { url: 'about:blank' }]) {
    await refused(sheet('127.0.0.1', own), { sender: { tab: { id: 1 }, ...from } }, /private address/);
    assert.equal((await ask(url, { sender: { tab: { id: 1 }, ...from } })).ok, true);
  }
});

// A copy kept from one site would be handed to the next one, or from a private window to a normal one.
test('nothing the worker fetches is kept for the next page', async () => {
  const url = `http://cdn.example:${pub}/numbered.css`;
  const one = await ask(url, { origin: `http://one.example:${pub}` });
  const two = await ask(url, { origin: `http://two.example:${pub}` });
  assert.equal(one.ok && two.ok, true, one.error || two.error);
  assert.notEqual(two.text, one.text);
});

test('neither the page nor the worker sends a cookie along', async () => {
  await worker.evaluate(() => duskWorker.apply({ mode: 'on', sites: {} }));
  const cdn = `http://cdn.page.example:${pub}`; // the same site as the page, so SameSite keeps nothing back
  const page = await browser.newPage();
  await page.goto(`${cdn}/cookie`);
  hits.length = 0;
  await page.goto(`${PUBLIC()}/page.html?css=${encodeURIComponent(`${cdn}/cors.css`)}`, { waitUntil: 'load' });
  await settled(page, 'on');
  await sleep(500);
  assert.equal((await ask(`${cdn}/sheet.css`)).ok, true);
  await page.close();
  const got = (path) => hits.filter((h) => h.url === path && h.method === 'GET');
  // the page's own <link> has no Origin header; Dusk's anonymous fetch of the same sheet has one
  const linked = got('/cors.css').filter((h) => !h.origin), again = got('/cors.css').filter((h) => h.origin);
  assert.equal(linked[0]?.cookie, 'id=1', 'the cookie is there to be sent');
  assert.ok(again.length, 'the page fetched the sheet again');
  assert.ok(got('/sheet.css').length, 'the worker fetched');
  assert.deepEqual([...again, ...got('/sheet.css')].map((h) => h.cookie).filter(Boolean), []);
});

test('type and size limits', async () => {
  const base = `http://cdn.example:${pub}`;
  for (const type of ['text/html', 'text/plain', 'text/css-not', 'application/json']) {
    await refused(`${base}/sheet.css?type=${encodeURIComponent(type)}`, {}, /unexpected type/);
  }
  await refused(`${base}/sheet.css`, { kind: 'image' }, /unexpected type/);
  const started = Date.now();
  await refused(`${base}/declared.css`, {}, /too large/);
  assert.ok(Date.now() - started < 2000, 'refused from the header, without waiting for the body');
  await refused(`${base}/chunked.css`, {}, /too large/);
  await refused(`${base}/big.png`, { kind: 'image' }, /too large/);
  for (const kind of ['constructor', '__proto__', 'script', undefined]) {
    await refused(`${base}/sheet.css`, { kind: kind ?? null }, /bad request/);
    assert.deepEqual(hits, []);
  }
});

// Enterprise policy and flags can turn Chrome's address checks off; the option is then silently ignored.
test('with address checks off, public stylesheets still arrive and a redirect never goes inside', async () => {
  const { instance, sw } = await launch([
    '--host-resolver-rules=MAP *.example 127.0.0.1',
    `--ip-address-space-overrides=127.0.0.1:${pub}=public`,
    '--disable-features=LocalNetworkAccessChecks',
  ]);
  try {
    const direct = await ask(sheet('cdn.example', pub), { sw });
    assert.equal(direct.ok, true, direct.error);
    for (const to of [sheet('127.0.0.1', own), sheet('rebind.example', own)]) {
      await refused(redirect(PUBLIC(), to), { sw });
      assert.deepEqual(gets(own), [], to);
    }
  } finally {
    await shutdown(instance);
  }
});

test('a real public page has its cross-origin stylesheet themed, and nothing from inside', async () => {
  await worker.evaluate(() => duskWorker.apply({ mode: 'on', sites: {} }));
  const boxAfter = async (css) => {
    const page = await browser.newPage();
    await page.goto(`${PUBLIC()}/page.html?css=${encodeURIComponent(css)}`, { waitUntil: 'load' });
    await settled(page, 'on');
    await sleep(500);
    const colour = await page.$eval('.box', (e) => getComputedStyle(e).backgroundColor);
    const mirrored = await page.$$eval('style', (all) => all.some((s) => s.textContent.includes('.box')));
    await page.close();
    return { colour, mirrored };
  };
  const own_ = await boxAfter(sheet('cdn.example', pub));
  assert.equal(own_.mirrored, true);
  assert.notEqual(own_.colour, 'rgb(255, 255, 255)');
  hits.length = 0;
  const inward = await boxAfter(redirect(`http://cdn.example:${pub}`, sheet('rebind.example', own)));
  assert.equal(inward.mirrored, false);
});

test('behind a proxy, public stylesheets still arrive and redirects are not followed', async () => {
  const seen = [];
  const proxy = http.createServer((request, response) => {
    seen.push(request.url);
    if (request.url.includes('/redirect')) {
      response.writeHead(302, { location: 'http://cdn.example/sheet.css' });
      return response.end();
    }
    response.writeHead(200, { 'content-type': 'text/css' });
    response.end('.box{}');
  });
  servers.push(proxy);
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  const { instance, sw } = await launch([`--proxy-server=http://127.0.0.1:${proxy.address().port}`]);
  try {
    const origin = 'http://page.example';
    const reply = await ask('http://cdn.example/sheet.css', { origin, sw });
    assert.equal(reply.ok, true, reply.error);
    seen.length = 0;
    assert.equal((await ask('http://cdn.example/redirect', { origin, sw })).ok, false);
    assert.ok(!seen.some((u) => u.endsWith('/sheet.css')), 'not followed');
  } finally {
    await shutdown(instance);
  }
});
