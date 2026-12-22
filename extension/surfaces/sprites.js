// Dusk: icons a style sheet puts in place of a box (`content: url(...)`), often one long strip of icons behind small
// windows. No attribute names the picture, so the rule that shows it is found through the engine and gets a filter in
// a Dusk-owned sheet, weaker than any filter of the page's. The filter changes dark ink only and leaves what it has
// already lifted alone, so a rule may also reach boxes that show something else.
(() => {
  'use strict';
  if (globalThis.DuskSprites) return;
  const { ACTIVE, DARK, GREY, KEEP, LIFT_PARTS, LIFT_GREY, classes, isFlat, isCode, analyseFetched, turn, spend } =
    globalThis.DuskImages.tools;

  const MAX_WIDTH = 480, MAX_HEIGHT = 128; // the part that shows: an icon or a logo, not a picture
  const MIN_SIDE = 4;
  const MAX_ELEMENTS = 60; // looked at per rule and look
  const MAX_AREA = 16e6; // natural px
  const TILE = 512, TILES = 6;
  const PSEUDO = /::?(before|after)$/i;
  // on a surface that stays light the icon stays dark (values.js); without if() they are left as drawn
  const onDark = (filter) => `if(style(--dusk-l: 0): none; else: ${filter})`;
  const CAN_IF = CSS.supports('filter', onDark('none'));
  const FILTERS = { parts: onDark(LIFT_PARTS), grey: onDark(LIFT_GREY) };

  const verdicts = new Map(); // URL -> Promise<'parts' | 'grey' | 'none' | 'picture'>, kept across stop/start
  let run = null;
  let known = { rules: new Map(), settled: new Set() }; // what rules show, kept for when Dusk is switched back on

  // Pieces of the picture at its own size: shrunk to a sample, the icons of a strip would melt into each other.
  // undefined when the canvas would be tainted.
  function judge(source, width, height) {
    if (!(width > 0 && height > 0) || width * height > MAX_AREA) return 'picture';
    const w = Math.min(width, TILE), h = Math.min(height, TILE);
    const across = Math.ceil(width / w), down = Math.ceil(height / h);
    const count = Math.min(TILES, across * down);
    const canvas = document.createElement('canvas'); // never attached to the page
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const share = [0, 0, 0, 0, 0];
    let clear = 0, total = 0;
    for (let i = 0; i < count; i++) {
      const tile = Math.floor((i * across * down) / count);
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(source, -Math.min((tile % across) * w, width - w), -Math.min(Math.floor(tile / across) * h, height - h), width, height);
      let data;
      try {
        ({ data } = ctx.getImageData(0, 0, w, h));
      } catch {
        return undefined;
      }
      const cls = classes(data);
      total += cls.length;
      for (let p = 0; p < cls.length; p++) {
        if (data[p * 4 + 3] < 32) clear++;
        else share[cls[p]]++;
      }
      const ink = cls.map((c) => (c === DARK || c === GREY ? c : 0));
      if (!isFlat(data, ink, w) || count === 1 && isCode(data, w, h)) return 'picture';
    }
    if (clear < total * 0.3) return 'picture';
    const [, dark, grey, keep, red] = share;
    const solid = dark + grey + keep + red || 1;
    if (dark + grey < solid * 0.05) return 'none';
    return keep + red <= solid * 0.03 ? 'grey' : 'parts';
  }

  function verdict(url) {
    let result = verdicts.get(url);
    if (!result) {
      result = (async () => {
        const image = new Image();
        image.src = url;
        await image.decode();
        await turn();
        const { naturalWidth: width, naturalHeight: height } = image;
        return spend(() => judge(image, width, height)) ?? await analyseFetched(url, 0, 0, judge) ?? 'picture';
      })().catch(() => 'picture');
      if (verdicts.size >= 300) verdicts.clear();
      verdicts.set(url, result);
    }
    return result;
  }

  // The picture's window: the box, cut by what clips it.
  function shows(el) {
    let { left, top, right, bottom } = el.getBoundingClientRect();
    for (let n = el.parentElement, i = 0; n && i < 3; n = n.parentElement, i++) {
      if (getComputedStyle(n).overflowX === 'visible') continue;
      const r = n.getBoundingClientRect();
      left = Math.max(left, r.left);
      top = Math.max(top, r.top);
      right = Math.min(right, r.right);
      bottom = Math.min(bottom, r.bottom);
    }
    return [right - left, bottom - top];
  }

  // The pictures a rule shows now, as far as boxes with an icon's size go; null when one is a larger picture.
  function shown(selector, roots) {
    const urls = new Set();
    let left = MAX_ELEMENTS;
    // (a list can name boxes and layers of theirs)
    for (const one of globalThis.DuskEngine.values.split(selector, ',')) {
      const pseudo = PSEUDO.exec(one)?.[1];
      const host = pseudo ? one.replace(PSEUDO, '') || '*' : one;
      for (const root of roots) {
        let found;
        try {
          found = root.querySelectorAll(/[\s>+~]$/.test(host) ? host + '*' : host);
        } catch {
          continue; // a selector only its own sheet can read
        }
        for (const el of found) {
          if (!left) return urls;
          const { content } = getComputedStyle(el, pseudo ? `::${pseudo}` : null);
          const url = /^url\("((?:[^"\\]|\\.)*)"\)/.exec(content)?.[1];
          if (!url) continue;
          const [width, height] = shows(el);
          if (width < MIN_SIDE || height < MIN_SIDE) continue;
          left--;
          if (width > MAX_WIDTH || height > MAX_HEIGHT) return null;
          urls.add(url.replace(/\\(.)/g, '$1'));
        }
      }
    }
    return urls;
  }

  function look(mine) {
    const tokens = (document.documentElement.getAttribute('data-dusk') || '').split(/\s+/);
    if (!tokens.includes('on') || tokens.includes('raw')) {
      if (mine.waits++ < 40) schedule(mine, 100);
      return;
    }
    mine.waits = 0;
    const started = performance.now();
    const engine = globalThis.DuskEngine;
    const roots = engine.roots();
    for (const selector of engine.contents()) {
      if (mine.settled.has(selector)) continue;
      const urls = shown(selector, roots);
      if (urls && !urls.size) continue; // nothing of it on the page yet
      mine.settled.add(selector);
      if (!urls) continue;
      Promise.all([...urls].map(verdict)).then((kinds) => {
        if (kinds.includes('picture')) return;
        const kind = kinds.includes('parts') ? 'parts' : kinds.includes('grey') ? 'grey' : null;
        if (!kind) return;
        mine.rules.set(selector, kind);
        // rules decided together are written together
        if (run === mine && !mine.writing) mine.writing = setTimeout(() => {
          mine.writing = 0;
          if (run === mine) write(mine);
        });
      });
    }
    mine.next = performance.now() + Math.max(250, 25 * (performance.now() - started));
  }

  function write(mine) {
    let css = '';
    for (const [selector, kind] of mine.rules) {
      const scoped = globalThis.DuskEngine.values.split(selector, ',').map((one) => `${ACTIVE} :is(${one.replace(PSEUDO, '') || '*'})${PSEUDO.test(one) ? `::${PSEUDO.exec(one)[1]}` : ''}`);
      css += `${scoped.join(',')}{filter:${FILTERS[kind]}}\n`;
    }
    mine.sheet.replace(`@layer dusk-base{\n${css}}`);
  }

  function schedule(mine, delay = 60) {
    if (mine.timer) return;
    mine.timer = setTimeout(() => {
      mine.timer = 0;
      if (run === mine) look(mine);
    }, Math.max(delay, mine.next - performance.now()));
  }

  globalThis.DuskSprites = {
    start() {
      const engine = globalThis.DuskEngine;
      if (run || !engine || !CAN_IF) return;
      const mine = (run = {
        rules: known.rules, settled: known.settled, writing: 0, timer: 0, waits: 0, next: 0, sheet: engine.addSheet('sprites'), unsubscribe: null,
      });
      if (mine.rules.size) write(mine);
      mine.unsubscribe = engine.onElements(() => run === mine && schedule(mine));
      engine.settled().then(() => run === mine && schedule(mine));
    },
    stop() {
      if (!run) return;
      clearTimeout(run.timer);
      clearTimeout(run.writing);
      run.unsubscribe();
      run.sheet.replace('');
      run = null;
    },
  };
})();
