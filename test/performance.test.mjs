// Performance budget: little scripting on a typical page, and nothing while idle.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, settled, sleep } from './lib/harness.mjs';

let dusk;
before(async () => (dusk = await start()));
after(async () => dusk?.close());

// Evaluates in the extension's isolated world of a page.
async function isolated(page, expression) {
  const cdp = await page.createCDPSession();
  const contexts = [];
  cdp.on('Runtime.executionContextCreated', (e) => contexts.push(e.context));
  await cdp.send('Runtime.enable');
  const context = contexts.find((c) => c.auxData?.type === 'isolated' && c.name === 'Dusk');
  const { result } = await cdp.send('Runtime.evaluate', { contextId: context.id, expression, returnByValue: true });
  await cdp.detach();
  return result.value;
}

for (const [name, budget] of [['airline', 50], ['gmail', 50], ['big', 250]]) {
  test(`${name}.html: engine scripting stays within ${budget} ms`, async (t) => {
    const page = await dusk.open(`/${name}.html`);
    await sleep(500);
    const stats = await isolated(page, 'DuskEngine.stats()');
    t.diagnostic(`${name}: ${JSON.stringify(stats)}`);
    assert.ok(stats.ms <= budget, `${stats.ms.toFixed(1)} ms`);
    await page.close();
  });
}

for (const name of ['airline', 'gmail', 'sources', 'images', 'media']) {
  test(`${name}.html: idle means idle`, async (t) => {
    const page = await dusk.open(`/${name}.html`);
    await sleep(1500);
    await page.bringToFront();
    const cdp = await page.createCDPSession();
    await cdp.send('Performance.enable');
    const read = async () => {
      const { metrics } = await cdp.send('Performance.getMetrics');
      return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
    };
    const a = await read();
    await sleep(2000);
    const b = await read();
    const script = (b.ScriptDuration - a.ScriptDuration) * 1000;
    const styles = b.RecalcStyleCount - a.RecalcStyleCount;
    t.diagnostic(`${name}: ${script.toFixed(2)} ms script, ${styles} style recalcs in 2 s`);
    assert.ok(script < 5, `${script} ms of script while idle`);
    assert.ok(styles < 5, `${styles} style recalcs while idle`);
    await page.close();
  });
}

test('a burst of mutations is handled without long blocking', async (t) => {
  await dusk.settings();
  const page = await dusk.open('/airline.html');
  await settled(page, 'on');
  const elapsed = await page.evaluate(async () => {
    const start = performance.now();
    for (let i = 0; i < 100; i++) {
      const div = document.createElement('div');
      div.className = 'flight';
      div.innerHTML = `<span style="color:#${(100000 + i).toString()}">row</span>`;
      document.querySelector('.results').append(div);
      await new Promise((r) => setTimeout(r));
    }
    return performance.now() - start;
  });
  t.diagnostic(`100 inserted rows: ${elapsed.toFixed(0)} ms`);
  assert.ok(elapsed < 2000);
  await page.close();
});

// Counts of what Chrome did while `work` ran in the page.
async function counted(page, work) {
  const cdp = await page.createCDPSession();
  await cdp.send('Performance.enable');
  const read = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  const a = await read();
  await page.evaluate(work);
  const b = await read();
  await cdp.detach();
  return { recalcs: b.RecalcStyleCount - a.RecalcStyleCount, layouts: b.LayoutCount - a.LayoutCount };
}

test('looking again at a themed page leaves its colours in place', async () => {
  const page = await dusk.open('/recheck.html', { expect: 'on' });
  await page.bringToFront();
  await page.evaluate(() => {
    window.marks = [];
    new MutationObserver((records) => marks.push(...records.map((r) => r.oldValue)))
      .observe(document.documentElement, { attributeFilter: ['data-dusk'], attributeOldValue: true });
    // what live pages keep doing: elements arriving in <body>, classes changing on it
    setTimeout(() => document.body.append(document.createElement('div')), 100);
    setTimeout(() => document.body.classList.add('loaded'), 1400);
  });
  await sleep(2800);
  assert.deepEqual(await page.evaluate(() => marks), [], 'the originals were put back to look at the page');
  // and it still notices the page turning dark, and light again
  await page.evaluate(() => document.documentElement.classList.add('night'));
  await settled(page, 'dark');
  await sleep(1200);
  await page.evaluate(() => document.documentElement.classList.remove('night'));
  await settled(page, 'on');
  await page.close();
});

test('style sheets that keep arriving do not each force a style recalculation', async () => {
  const page = await dusk.open('/recheck.html', { expect: 'on' });
  const { recalcs } = await counted(page, async () => {
    for (let i = 0; i < 40; i++) {
      const style = document.createElement('style');
      // a variable no sheet declares: only the computed value can say what it holds
      style.textContent = `.late${i} { background-color: var(--from-elsewhere, #eee); }`;
      document.head.append(style);
      await null; // let observers run, without a frame
    }
  });
  assert.ok(recalcs < 10, `${recalcs} style recalcs for 40 sheets`);
  await page.close();
});

test('icons that keep arriving do not each force a layout', async () => {
  const page = await dusk.open('/recheck.html', { expect: 'on' });
  const { layouts } = await counted(page, async () => {
    for (let i = 0; i < 40; i++) {
      document.querySelector('#icons').insertAdjacentHTML('beforeend',
        `<svg viewBox="0 0 16 ${16 + i}"><path fill="#222" d="M0 0h16v16H0z"/></svg>`);
      await null;
    }
  });
  assert.ok(layouts < 10, `${layouts} layouts for 40 icons`);
  await page.close();
});

test('a large cross-origin sheet is rewritten a slice at a time', async (t) => {
  const page = await dusk.open('/huge.html', { expect: 'on' });
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.last')).backgroundColor !== 'rgb(250, 250, 250)');
  const stats = await isolated(page, 'DuskEngine.stats()');
  t.diagnostic(`${stats.slices} slices`);
  assert.ok(stats.slices > 1, `${stats.slices} slices`);
  await page.close();
});
