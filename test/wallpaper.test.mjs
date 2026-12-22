// An application over a wallpaper, built like a mail client: it is a light page whatever its fallback colour, it stays
// themed from one view to the next, the wallpaper goes dark, and icons drawn as background pictures can be seen.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { start, settled, state, styleOf, colorOf, regionPixels, screenshot, snapshot, sleep } from './lib/harness.mjs';
import { luminance, contrast } from './lib/color.mjs';

let dusk, page;
const LIFTED = ['#file', '#cdn', '#strip', '#labelled', '#star'];
const image = (p, selector) => styleOf(p, selector, 'background-image', selector === '#star' ? '::before' : undefined);
const lifted = async (p, selectors = LIFTED) => {
  for (const s of selectors) {
    await p.waitForFunction((q, pseudo) => getComputedStyle(document.querySelector(q), pseudo).backgroundImage.includes('data:image/png'),
      { timeout: 8000 }, s, s === '#star' ? '::before' : null);
  }
};
before(async () => {
  dusk = await start();
  page = await dusk.open('/wallpaper.html', { width: 1200, height: 800 });
  await lifted(page);
  await sleep(400);
});
after(async () => dusk?.close());
beforeEach(() => dusk.settings());

const bright = (p) => p.slice(0, 3).every((v) => v > 140);
const count = async (p, selector, want) => (await regionPixels(p, selector, 1, 0)).filter(want).length;

test('light panels over a dark fallback colour are a light page', async () => {
  assert.match(await state(page), /\bon\b/);
});

test('every frame stays dark while views open and close', async () => {
  for (const hash of ['#mail', '#inbox', '#mail', '#inbox']) {
    const seen = await page.evaluate((to) => new Promise((resolve) => {
      const out = new Set(), begun = performance.now();
      addEventListener('hashchange', () => {
        const frame = () => {
          const view = document.querySelector('#view > *');
          out.add(document.documentElement.dataset.dusk + ' ' + getComputedStyle(view).backgroundColor);
          if (performance.now() - begun < 1300) requestAnimationFrame(frame);
          else resolve([...out]);
        };
        requestAnimationFrame(frame);
      }, { once: true });
      location.hash = to;
    }), hash);
    assert.equal(seen.length, 1, seen.join(' / '));
    assert.match(seen[0], /^on /);
    assert.ok(luminance(await colorOf(page, '#view > *')) < 0.03);
  }
});

test('the wallpaper is dark, keeps its hue, and light text on it can be read', async () => {
  const shot = await screenshot(page);
  const [r, g, b] = shot.pixel(195, 700);
  assert.ok(luminance([r, g, b]) < 0.09, [r, g, b].join());
  assert.ok(b > r, 'still blue');
  assert.ok(contrast([255, 255, 255], [r, g, b]) > 7);
});

test('icon files, sheets of icons and layers are lifted, from this origin and another', async () => {
  for (const s of LIFTED) assert.ok(await count(page, s, bright) > 40, s);
});

test('text beside an icon in the same box is untouched, and coloured and light icons keep their pictures', async () => {
  assert.equal(await styleOf(page, '#labelled', 'filter'), 'none');
  assert.doesNotMatch(await image(page, '#colour'), /data:/);
  assert.doesNotMatch(await image(page, '#nav-icon'), /data:/);
  const blue = ([r, g, b]) => Math.abs(r - 66) < 12 && Math.abs(g - 133) < 12 && Math.abs(b - 244) < 12;
  assert.ok(await count(page, '#strip-blue', blue) > 60);
});

test('on a surface that stays light the icon stays dark', async () => {
  assert.doesNotMatch(await image(page, '#on-yellow'), /data:/);
});

test('the picture an icon has under the pointer is lifted before it is needed', async () => {
  await page.hover('#hover');
  assert.match(await image(page, '#hover'), /data:image\/png/);
  await page.mouse.move(0, 0);
});

test('masked icons coloured in a style attribute are ink, light or dark', async () => {
  for (const s of ['#tag-white', '#tag-dark', '#tag-light']) assert.ok(luminance(await colorOf(page, s)) > 0.4, s);
});

test('the markup is untouched, and turning off restores exactly', async () => {
  await dusk.settings({ mode: 'off' });
  const fresh = await dusk.open('/wallpaper.html', { wait: false });
  await sleep(500);
  const original = await snapshot(fresh);
  await dusk.settings();
  await settled(fresh, 'on');
  await lifted(fresh);
  await dusk.settings({ mode: 'off' });
  await settled(fresh, 'off');
  assert.deepEqual(await snapshot(fresh), original);
  assert.equal(await fresh.evaluate(() => document.getAnimations().length), 0);
  await fresh.close();
});

test('where the page allows no data: pictures its own icons stay', async () => {
  const strict = await dusk.open(`/wallpaper.html?csp=${encodeURIComponent('img-src http:')}`);
  await sleep(1500);
  assert.doesNotMatch(await image(strict, '#file'), /data:/);
  assert.ok(await count(strict, '#on-yellow', (p) => p.slice(0, 3).every((v) => v < 90)) > 40);
  await strict.close();
});

test('where data: pictures are refused, elements that come and go are not kept', async () => {
  const strict = await dusk.open(`/wallpaper.html?csp=${encodeURIComponent('img-src http:')}`);
  await sleep(1500);
  const cdp = await strict.createCDPSession();
  const nodes = async () => {
    for (let i = 0; i < 2; i++) {
      await cdp.send('HeapProfiler.collectGarbage');
      await sleep(200);
    }
    return (await strict.metrics()).Nodes;
  };
  const before = await nodes();
  for (let i = 0; i < 5; i++) {
    await strict.evaluate(() => { document.getElementById('view').innerHTML = '<p class="row">row</p>'.repeat(1000); });
    await sleep(300);
  }
  const after = await nodes();
  assert.ok(after - before < 2500, `${before} nodes, then ${after}`);
  await strict.close();
});

const ground = async (kind, run) => {
  const p = await dusk.open(`/grounds.html?kind=${kind}`);
  await sleep(900);
  try {
    await run(p);
  } finally {
    await p.close();
  }
};

for (const kind of ['wallpaper', 'body', 'layer']) {
  test(`a picture behind everything goes dark, and dark text on it goes light (${kind})`, () => ground(kind, async (p) => {
    const at = (await screenshot(p)).pixel(990, 690);
    assert.ok(luminance(at) < 0.09, at.join());
    assert.ok(contrast((await colorOf(p, '#over', 'color')).slice(0, 3), at) > 4.5);
  }));
}

for (const kind of ['hero', 'lightbox', 'snap', 'parallax']) {
  test(`a picture to look at stays as it is (${kind})`, () => ground(kind, async (p) => {
    assert.ok(luminance((await screenshot(p)).pixel(980, 650)) > 0.4);
  }));
}

test('a dark logo straight on a darkened wallpaper is lifted', () => ground('body', async (p) => {
  await p.waitForFunction(() => getComputedStyle(document.querySelector('#logo')).filter !== 'none', { timeout: 4000 });
}));

test('a photo with a fade under its caption stays as it is', () => ground('caption', async (p) => {
  assert.equal(await styleOf(p, '#picture', 'background-blend-mode'), 'normal');
}));

test('where the page insists on its background, text on it stays dark', () => ground('important', async (p) => {
  const at = (await screenshot(p)).pixel(990, 690);
  assert.ok(contrast((await colorOf(p, '#over', 'color')).slice(0, 3), at) > 4.5);
}));

test('a wallpaper that does not load leaves no grey', () => ground('missing', async (p) => {
  assert.ok(luminance((await screenshot(p)).pixel(990, 690)) < 0.03);
}));

test('one wallpaper fades into another, and both are dark', () => ground('fading', async (p) => {
  await p.evaluate(() => { document.getElementById('next').style.opacity = 1; });
  await sleep(600);
  assert.ok(luminance((await screenshot(p)).pixel(990, 690)) < 0.09);
}));

test('the ground of the page stays dark when the page grows', () => ground('growing', async (p) => {
  assert.ok(luminance((await screenshot(p)).pixel(990, 20)) < 0.09);
  await p.evaluate(() => { document.getElementById('card').innerHTML = '<p>Words</p>'.repeat(60); });
  await sleep(600);
  assert.ok(luminance((await screenshot(p)).pixel(990, 20)) < 0.09);
}));

test('rows that come and go are not kept', () => ground('wallpaper', async (p) => {
  const swap = () => p.evaluate(() => {
    document.getElementById('card').innerHTML = '<i style="display:block;width:20px;height:20px;background:url(/img/photo.png)"></i>'.repeat(100);
  });
  for (let i = 0; i < 12; i++) {
    await swap();
    await sleep(120);
  }
  await sleep(800);
  const cdp = await p.createCDPSession();
  await cdp.send('HeapProfiler.collectGarbage');
  await sleep(200);
  await cdp.send('HeapProfiler.collectGarbage');
  assert.ok((await p.metrics()).Nodes < 600);
}));

test('a dark wallpaper is left alone', () => ground('dark', async (p) => {
  assert.match(await state(p), /\bon\b/);
  assert.equal(await styleOf(p, '#picture', 'background-blend-mode'), 'normal');
}));

test('dark glass over a dark picture is a dark page', () => ground('glass', async (p) => {
  assert.match(await state(p), /\bdark\b/);
}));

test('a light view in a dark application is themed soon after going there', async () => {
  const p = await dusk.open('/dark.html');
  await sleep(4000); // the watcher has slowed down
  await p.evaluate(() => document.body.append(globalThis.host = document.createElement('div')));
  await sleep(3500);
  const took = await p.evaluate(() => new Promise((resolve) => {
    history.pushState(null, '', '#light');
    globalThis.host.innerHTML = '<div style="position:fixed;inset:0;background:#fff;color:#222">light</div>';
    const begun = performance.now();
    const frame = () => (/\bon\b/.test(document.documentElement.dataset.dusk) || performance.now() - begun > 4000
      ? resolve(performance.now() - begun) : requestAnimationFrame(frame));
    frame();
  }));
  assert.ok(took < 400, `${Math.round(took)} ms`);
  await p.close();
});
