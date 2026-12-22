// Requirement 2: no white flash. Every frame Chrome presents during a navigation is checked.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, sleep } from './lib/harness.mjs';
import { decode } from './lib/png.mjs';

let dusk;
before(async () => (dusk = await start()));
after(async () => dusk?.close());

// Records the frames from just before the navigation until well after load.
async function frames(path, { scheme = 'dark', linger = 900 } = {}) {
  const page = await dusk.open('/start.html', { scheme, wait: false });
  await sleep(400);
  await page.bringToFront();
  const cdp = await page.createCDPSession();
  const captured = [];
  cdp.on('Page.screencastFrame', (frame) => {
    captured.push(decode(Buffer.from(frame.data, 'base64')));
    cdp.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
  await sleep(200);
  await page.goto(dusk.site.url + path, { waitUntil: 'load' });
  await sleep(linger);
  await cdp.send('Page.stopScreencast');
  await page.close();
  return captured;
}

// Share of a frame that is close to white.
function white(image) {
  let hits = 0;
  let total = 0;
  for (let y = 4; y < image.height; y += 8) {
    for (let x = 4; x < image.width; x += 8) {
      total++;
      if (image.pixel(x, y).every((c) => c > 200)) hits++;
    }
  }
  return hits / total;
}
const themedPanel = (image) => image.pixel(image.width / 2, image.height / 2).every((c) => c >= 24 && c <= 48);
const summary = (list) => list.map((f) => `${white(f).toFixed(2)}:${f.pixel(f.width / 2, f.height / 2).join(',')}`).join(' ');

test('control: without Dusk the same measurement does see a white page', async () => {
  await dusk.settings({ mode: 'off' });
  const seen = await frames('/flash.html');
  assert.ok(seen.some((f) => white(f) > 0.8), summary(seen));
});

for (const [name, path, linger] of [
  ['a plain page', '/flash.html'],
  ['a delayed response', '/flash.html?delay=500'],
  ['a slow render-blocking stylesheet', '/flash-slow.html'],
  ['a slow cross-origin stylesheet without CORS', '/flash-cdn.html'],
  ['a document that streams in', '/flash.html?stream=1500'],
  ['a page that stays transparent until it has loaded', '/flash-transparent.html', 2500],
  ['a page that stays invisible until it has loaded', '/flash-invisible.html', 2500],
  ['a stylesheet slower than the veil would otherwise wait for', '/flash-late.html', 5500],
  ['a dark canvas whose light content streams in later', '/flash-dark-first.html?stream=1500'],
]) {
  test(`no frame is white: ${name}`, async () => {
    await dusk.settings();
    const seen = await frames(path, { linger: linger || 1500 });
    assert.ok(seen.length > 0, 'frames were captured');
    const worst = Math.max(...seen.map(white));
    assert.ok(worst < 0.1, `a light frame was presented (${worst.toFixed(2)}): ${summary(seen)}`);
    assert.ok(themedPanel(seen.at(-1)), 'ends on the themed page: ' + summary(seen));
  });
}

test('no frame is white with global On and a light system', async () => {
  await dusk.settings({ mode: 'on' });
  const seen = await frames('/flash-slow.html', { scheme: 'light' });
  // The start page is dark by itself, so every frame of the navigation can be judged.
  assert.ok(Math.max(...seen.map(white)) < 0.1, summary(seen));
  assert.ok(themedPanel(seen.at(-1)));
});

test('under a light system Auto shows the page as it is, with no veil', async () => {
  await dusk.settings();
  const seen = await frames('/flash-slow.html', { scheme: 'light' });
  assert.ok(white(seen.at(-1)) > 0.8, summary(seen));
  const dim = seen.filter((f) => themedPanel(f));
  assert.equal(dim.length, 0, 'no dark frame: ' + summary(seen));
});

test('page transitions do not fire while the theme is applied', async () => {
  await dusk.settings();
  const page = await dusk.open('/flash.html', {
    before: (p) => p.evaluateOnNewDocument(() => {
      window.transitions = [];
      addEventListener('transitionrun', (e) => window.transitions.push(e.target.tagName + ':' + e.propertyName), true);
    }),
  });
  assert.deepEqual(await page.evaluate(() => window.transitions), []);
  await dusk.scheme(page, 'light');
  await sleep(500);
  await dusk.scheme(page, 'dark');
  await sleep(500);
  assert.deepEqual(await page.evaluate(() => window.transitions), [], 'nor on a live switch');
  await page.close();
});

// What uncovers a page on which no script ever decides. Read from the computed style, without waiting it out.
test('the veil is set to fail open: after 3s, or after 15s while waiting', async () => {
  for (const [mode, scheme] of [['auto', 'dark'], ['on', 'light']]) {
    await dusk.settings({ mode });
    const page = await dusk.open('/flash.html', { scheme, expect: 'on' });
    const veil = await page.evaluate(() => {
      const root = document.documentElement;
      const cover = () => {
        const style = getComputedStyle(root, '::after');
        return [style.animationName, style.animationDelay, style.animationFillMode];
      };
      // Read in the same task: the controller puts its mark back afterwards.
      root.removeAttribute('data-dusk');
      const undecided = cover();
      root.setAttribute('data-dusk', 'wait');
      return { undecided, waiting: cover() };
    });
    assert.deepEqual(veil.undecided, ['dusk-veil-out', '3s', 'forwards'], mode);
    assert.deepEqual(veil.waiting, ['dusk-veil-out', '15s', 'forwards'], mode);
    await page.close();
  }
});
