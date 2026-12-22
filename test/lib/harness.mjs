// Drives the installed Chrome, headless, with a throwaway profile and the unpacked extension.
import puppeteer from 'puppeteer-core';
import { fileURLToPath } from 'node:url';
import { decode } from './png.mjs';
import { serve } from './server.mjs';
import { over, parse, contrast } from './color.mjs';

// DUSK_EXTENSION points the tests at another build of the extension (a scratch copy with a change to try).
export const EXTENSION = process.env.DUSK_EXTENSION || fileURLToPath(new URL('../../extension', import.meta.url));
// Where the installed Chrome is on this platform, unless CHROME_PATH says otherwise.
export const CHROME = process.env.CHROME_PATH || (await puppeteer.executablePath('chrome'));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launch({ extension = true } = {}) {
  // No userDataDir: puppeteer makes a temporary profile and removes it on close.
  return puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    pipe: true,
    enableExtensions: extension ? [EXTENSION] : false,
  });
}

// Closes a browser for good. A Chrome helper can outlive it holding the control pipe open, which would keep the test
// process alive until it times out; a browser that does not answer is killed (only the one launched here).
export async function shutdown(browser) {
  if (!browser) return;
  const child = browser.process();
  let cap;
  await Promise.race([browser.close().catch(() => {}), new Promise((resolve) => (cap = setTimeout(resolve, 5000)))]);
  clearTimeout(cap);
  child?.kill('SIGKILL');
  for (const pipe of child?.stdio || []) pipe?.destroy();
}

export async function start() {
  const site = await serve();
  const browser = await launch().catch((error) => {
    site.close();
    throw error;
  });

  const workerTarget = () =>
    browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('/background/sw.js'), { timeout: 15000 });
  const worker = async () => (await workerTarget()).worker();

  const dusk = {
    browser,
    site,
    worker,
    async extensionId() {
      return new URL((await workerTarget()).url()).host;
    },
    // Writes settings; resolves when registrations and open tabs have caught up.
    async settings({ mode = 'auto', sites = {} } = {}) {
      const w = await worker();
      await w.evaluate((s) => globalThis.duskWorker.apply(s), { mode, sites });
    },
    async open(url, { scheme = 'dark', width = 1000, height = 700, before, wait = true, expect } = {}) {
      const page = await browser.newPage();
      await page.setViewport({ width, height });
      await dusk.scheme(page, scheme);
      await before?.(page);
      await page.goto(url.startsWith('http') ? url : site.url + url, { waitUntil: 'load' });
      if (wait) await settled(page, expect);
      return page;
    },
    scheme: (page, value) => page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value }]),
    async close() {
      await shutdown(browser);
      site.close();
    },
  };

  // Ready once the worker has registered and accepts settings.
  try {
    for (let i = 0; ; i++) {
      const ready = await (await worker()).evaluate(() => !!globalThis.duskWorker).catch(() => false);
      if (ready) break;
      if (i > 100) throw new Error('the worker never exposed duskWorker');
      await sleep(100);
    }
    await dusk.settings();
  } catch (error) {
    await dusk.close();
    throw error;
  }
  return dusk;
}

export const state = (page) => page.evaluate(() => document.documentElement.getAttribute('data-dusk'));

// Waits for the controller's decision (or a given token), then for paint and late mirrors.
export async function settled(page, expect) {
  await page.waitForFunction(
    (want) => {
      const tokens = (document.documentElement.getAttribute('data-dusk') || '').split(' ');
      if (tokens.includes('hold') || tokens.includes('raw')) return false;
      return want ? tokens.includes(want) : ['on', 'off', 'dark'].some((t) => tokens.includes(t));
    },
    { polling: 50, timeout: 8000 },
    expect || null,
  );
  await sleep(250);
}

export async function screenshot(page) {
  await page.bringToFront();
  return decode(await page.screenshot({ captureBeyondViewport: false }));
}

// The pixel at a fraction (fx, fy) of an element's box, as painted.
export async function pixelAt(page, selector, fx = 0.5, fy = 0.5) {
  const at = await page.$eval(selector, (el, x, y) => {
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    return [r.left + r.width * x, r.top + r.height * y];
  }, fx, fy);
  return (await screenshot(page)).pixel(at[0], at[1]);
}

// Every pixel inside an element's box (stepped), for comparing pictures.
export async function regionPixels(page, selector, step = 3, inset = 2) {
  const box = await page.$eval(selector, (el) => {
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  });
  const image = await screenshot(page);
  const out = [];
  for (let y = box.y + inset; y < box.y + box.h - inset; y += step) {
    for (let x = box.x + inset; x < box.x + box.w - inset; x += step) out.push(image.pixel(x, y));
  }
  return out;
}

export const styleOf = (page, selector, property, pseudo) =>
  page.$eval(selector, (el, p, ps) => getComputedStyle(el, ps || null).getPropertyValue(p), property, pseudo);

export const colorOf = async (page, selector, property = 'background-color', pseudo) =>
  parse(await styleOf(page, selector, property, pseudo));

// --- in-page collectors ------------------------------------------------------------------------

// Every element with text (or a form field), its colour and the backgrounds behind it.
export const textColors = (page) =>
  page.evaluate(() => {
    const out = [];
    const walk = (root) => {
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) walk(el.shadowRoot);
        if (/^(STYLE|SCRIPT|TITLE|OPTION|NOSCRIPT|HEAD|META|LINK)$/.test(el.tagName)) continue;
        const field = /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && !/^(checkbox|radio|range|color|hidden)$/.test(el.type);
        if (!field && ![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
        const box = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        if (!box.width || !box.height || style.visibility === 'hidden' || el.disabled) continue;
        const stack = [];
        let picture = false;
        for (let n = el; n; n = n.parentElement || n.getRootNode().host) {
          const s = getComputedStyle(n);
          if (s.backgroundImage !== 'none') picture = true;
          if (picture) break;
          stack.push(s.backgroundColor);
        }
        out.push({
          label: `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''} "${(el.value || el.textContent).trim().slice(0, 30)}"`,
          color: style.color,
          stack,
          picture,
        });
      }
    };
    walk(document);
    return out;
  });

// Contrast of each collected text against what is behind it; null where a picture makes it unknowable.
export function contrasts(items, canvas = [255, 255, 255, 1]) {
  return items.map(({ label, color, stack, picture }) => {
    const opaque = stack.findIndex((c) => (parse(c)[3] ?? 1) >= 0.999);
    if (picture && opaque < 0) return { label, ratio: null };
    let background = canvas;
    for (const layer of stack.slice(0, opaque < 0 ? stack.length : opaque + 1).reverse()) background = over(layer, background);
    return { label, ratio: contrast(over(color, background), background) };
  });
}

// Everything that must come back unchanged: computed colours, style sheet text and markup.
export const snapshot = (page) =>
  page.evaluate(() => {
    const props = ['color', 'background-color', 'background-image', 'border-top-color', 'border-right-color',
      'border-bottom-color', 'border-left-color', 'outline-color', 'box-shadow', 'text-shadow', 'fill', 'stroke',
      'caret-color', 'color-scheme', 'filter', 'text-decoration-color'];
    const computed = [];
    const sheets = [];
    const walk = (root) => {
      for (const sheet of [...root.styleSheets, ...root.adoptedStyleSheets]) {
        try {
          sheets.push([...sheet.cssRules].map((r) => r.cssText).join('\n'));
        } catch {
          sheets.push('unreadable ' + sheet.href);
        }
      }
      for (const el of root.querySelectorAll('*')) {
        const name = el.tagName + (el.id ? '#' + el.id : '');
        for (const pseudo of [null, '::before', '::after', '::placeholder']) {
          if (pseudo === '::placeholder' && !el.placeholder) continue;
          const style = getComputedStyle(el, pseudo);
          if (pseudo && pseudo !== '::placeholder' && style.content === 'none') continue;
          computed.push(`${name}${pseudo || ''} ${props.map((p) => style.getPropertyValue(p)).join('|')}`);
        }
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(document);
    return {
      computed,
      sheets,
      html: document.documentElement.outerHTML.replace(/ data-dusk="[^"]*"/, ''),
    };
  });
