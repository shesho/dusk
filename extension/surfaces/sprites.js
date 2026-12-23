// Dusk: icons a style sheet puts in place of a box (`content: url(...)`), often one long strip of icons behind small
// windows. No attribute names the picture, so the rule that shows it is found through the engine and gets a filter in
// a Dusk-owned sheet, weaker than any filter of the page's. The filter changes dark ink only and leaves what it has
// already lifted alone, so a rule may also reach boxes that show something else.
// Icons drawn as `background-image` are found from the elements that show them. A filter would change everything else in
// the box, so there the picture itself is redrawn with its dark ink lifted, and the engine names the copy in the rule.
(() => {
  'use strict';
  if (globalThis.DuskSprites) return;
  const { ACTIVE, DARK, GREY, KEEP, LIFT_PARTS, LIFT_GREY, classes, isFlat, isCode, analyseFetched, bytesOf, turn, spend } =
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
  const redrawn = new Map(); // URL -> Promise<data: URL or null> of an icon with its ink lifted, kept likewise
  const MAX_REDRAWN = 400, MAX_ASKED = 1500, MAX_OWN = 300, MAX_PIXELS = 2e6, MAX_LENGTH = 600000, MAX_FILE = 1e6;
  const MAX_SHOWN = 300; // elements in something that changed, for all of them to be asked at once
  const SLICE = 8; // ms of asking elements what is behind them before the page gets its turn
  const STAYS = { '--dusk-l': '0' };
  const outputs = new Set(); // the copies
  const MAX_ICON = 64; // px; how large an icon may be drawn in a box larger than one
  const MIN_BOX = 4; // px; smaller ones are not seen
  const ANIMATED = /<(animate|set)\b|@keyframes|\banimation/i; // in an SVG file
  const handed = new Set(); // URLs the engine has a copy of
  let refused = false; // the page's content security policy keeps data: pictures out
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

  // ---- pictures behind boxes -------------------------------------------------

  // the picture with its dark neutral ink mapped like any graphic's; null where it is not icons
  function redraw(source, width, height, scale = 1) {
    width *= scale;
    height *= scale;
    if (!(width > 0 && height > 0) || width * height > MAX_PIXELS) return null;
    const kind = judge(source, width, height);
    if (kind === undefined) return undefined;
    if (kind !== 'grey' && kind !== 'parts') return null;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(source, 0, 0, width, height);
    const image = ctx.getImageData(0, 0, width, height);
    const { data } = image;
    // the faint pixels along an edge are the same ink: sort them as if they were solid. Those next to invisible are
    // left out: a palette can give them any colour.
    const solid = data.slice();
    for (let i = 3; i < solid.length; i += 4) solid[i] = solid[i] < 32 ? 0 : 255;
    const cls = classes(solid);
    leaveMixed(cls, data, width, height);
    const mapped = new Map();
    for (let p = 0, i = 0; p < cls.length; p++, i += 4) {
      if (cls[p] !== DARK && cls[p] !== GREY) continue;
      const key = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
      let to = mapped.get(key);
      if (!to) mapped.set(key, to = globalThis.DuskColor.mapRgb({ r: data[i], g: data[i + 1], b: data[i + 2], a: 1 }, 'paint'));
      data[i] = to.r;
      data[i + 1] = to.g;
      data[i + 2] = to.b;
    }
    if (!mapped.size) return null;
    ctx.putImageData(image, 0, 0);
    return canvas;
  }

  // Dark ink that is one piece with light or coloured parts (a disc with a white mark on it, a dark cross on a white
  // plate) needs them as they are: takes such pieces out of `cls`. Pieces, because a sheet has icons of every kind.
  function leaveMixed(cls, data, width, height) {
    const seen = new Uint8Array(cls.length);
    const reach = 3; // px of soft edge between two colours
    const ink = (c) => c === DARK || c === GREY;
    for (let first = 0; first < cls.length; first++) {
      if (seen[first] || !cls[first]) continue;
      const piece = [first];
      seen[first] = 1;
      let dark = 0, grey = 0, other = 0;
      for (let i = 0; i < piece.length; i++) {
        const p = piece[i], x = p % width;
        if (cls[p] === DARK) dark++;
        else if (cls[p] === GREY) grey++;
        else other++;
        for (const q of [x && p - 1, x < width - 1 && p + 1, p - width, p + width]) {
          if (q === false || q < 0 || q >= cls.length || q === 0 && p !== 1 && p !== width || seen[q] || !cls[q]) continue;
          seen[q] = 1;
          piece.push(q);
        }
      }
      if (!other || !dark && !grey || other < piece.length * 0.03) continue;
      const mine = dark ? DARK : GREY;
      let free = 0, touching = 0;
      for (const p of piece) {
        if (cls[p] !== mine) continue;
        const x = p % width, y = (p - x) / width;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          for (let k = 1; k <= reach; k++) {
            const nx = x + dx * k, ny = y + dy * k;
            const c = nx < 0 || ny < 0 || nx >= width || ny >= height ? 0 : cls[ny * width + nx];
            if (c && ink(c)) {
              if (c === mine) break;
              continue;
            }
            if (c) touching++;
            else free++;
            break;
          }
        }
      }
      if (touching > (free + touching) * 0.2) for (const p of piece) cls[p] = KEEP;
    }
  }

  const dataUrl = (blob) => new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.length <= MAX_LENGTH ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });

  // The file itself: only it tells whether a picture moves, and what size a vector has of its own.
  async function fileOf(url) {
    let blob;
    if (new URL(url).origin === location.origin || !/^https?:/.test(url)) blob = await (await fetch(url, { cache: 'force-cache' })).blob();
    else {
      const reply = await chrome.runtime.sendMessage({ type: 'dusk:fetch', url, kind: 'image' });
      if (!reply?.ok) return null;
      const [head, body] = reply.dataUrl.split(',', 2);
      blob = new Blob([bytesOf(body)], { type: head.slice(5).split(';')[0] });
    }
    return blob.size <= MAX_FILE ? blob : null;
  }

  const has = (bytes, name) => {
    const [a, b, c, d] = [...name].map((x) => x.charCodeAt(0));
    for (let i = 0; i < bytes.length - 3; i++) if (bytes[i] === a && bytes[i + 1] === b && bytes[i + 2] === c && bytes[i + 3] === d) return true;
    return false;
  };

  async function liftBitmap(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (/gif/.test(blob.type) || has(bytes.subarray(0, 4), 'GIF8')) return null;
    if (has(bytes.subarray(0, 4096), 'acTL') || has(bytes.subarray(0, 64), 'ANIM')) return null; // moving PNG, WebP
    const bitmap = await createImageBitmap(blob);
    try {
      await turn();
      const canvas = spend(() => redraw(bitmap, bitmap.width, bitmap.height));
      return canvas && await dataUrl(await new Promise((resolve) => canvas.toBlob(resolve)));
    } finally {
      bitmap.close();
    }
  }

  // A vector is drawn larger than it is, to stay sharp, and wrapped in one with the same size and shape of its own.
  async function liftVector(blob) {
    const text = await blob.text();
    if (ANIMATED.test(text)) return null;
    const svg = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
    if (svg.localName !== 'svg') return null;
    const absolute = (name) => {
      const value = svg.getAttribute(name);
      return value && !value.includes('%') && svg[name].baseVal.value || 0;
    };
    const own = ['width', 'height'].map(absolute), box = svg.viewBox.baseVal;
    const [width, height] = own[0] && own[1] ? own : box?.width > 0 && box.height > 0 ? [box.width, box.height] : [0, 0];
    if (!width) return null; // the size of the box it is in: nothing to go by
    // drawn at a size of our choice, whatever its own
    const scale = Math.max(1, Math.min(8, Math.ceil(192 / Math.max(width, height))));
    if (!svg.hasAttribute('viewBox')) svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('width', width);
    svg.setAttribute('height', height);
    const image = new Image();
    image.src = await dataUrl(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
    await image.decode();
    await turn();
    const canvas = spend(() => redraw(image, width, height, scale));
    const out = canvas && await dataUrl(await new Promise((resolve) => canvas.toBlob(resolve)));
    if (!out) return null;
    const size = own.map((v, i) => (v ? ` ${['width', 'height'][i]}="${v}"` : '')).join('');
    const shape = !(own[0] && own[1]) && svg.getAttribute('preserveAspectRatio');
    return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg"${size} viewBox="0 0 ${width} ${height}"` +
      `${/^[\w ]+$/.test(shape || '') ? ` preserveAspectRatio="${shape}"` : ''}>` +
      `<image width="${width}" height="${height}" preserveAspectRatio="none" href="${out}"/></svg>`)}`;
  }

  function lifted(url) {
    let result = redrawn.get(url);
    if (!result) {
      result = (async () => {
        const blob = await fileOf(url);
        if (!blob) return null;
        const out = await (/svg/.test(blob.type) ? liftVector(blob) : liftBitmap(blob));
        if (out) outputs.add(out);
        return out || null;
      })().catch(() => null);
      if (redrawn.size >= 3000) redrawn.clear();
      redrawn.set(url, result);
    }
    return result;
  }

  // Is what this box shows behind it icon sized? A small box, or a small picture drawn once in a larger one.
  function isIcon(style) {
    const outer = (size, a, b) => parseFloat(size) + (style.boxSizing === 'border-box' ? 0 : parseFloat(a) + parseFloat(b));
    const width = outer(style.width, style.paddingLeft, style.paddingRight), height = outer(style.height, style.paddingTop, style.paddingBottom);
    if (!(width >= MIN_BOX && height >= MIN_BOX)) return false; // not shown
    if (width <= MAX_WIDTH && height <= MAX_HEIGHT && width * height <= 4096) return true;
    const drawn = parseFloat(style.backgroundSize);
    return /px/.test(style.backgroundSize) && drawn <= MAX_ICON && !/(^|[ ,])repeat/.test(style.backgroundRepeat);
  }

  // Is it drawn over a photo, a poster or the like, rather than on a surface whose colour is known? There it was made to
  // be seen as it is. (What is on a wallpaper is on a dark surface: surfaces/backdrop.js has seen to that.)
  function overPicture(el) {
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    let under = el.getRootNode().elementsFromPoint(x, y);
    const at = under.indexOf(el);
    if (at >= 0) under = under.slice(at + 1);
    else for (under = []; el.parentElement || el.getRootNode().host; under.push(el)) el = el.parentElement || el.getRootNode().host;
    for (const n of under) {
      if (/^(img|video|canvas)$/.test(n.localName)) return true;
      const { backgroundImage, backgroundColor } = getComputedStyle(n);
      if (backgroundImage.includes('url(')) return !globalThis.DuskBackdrop?.has(n);
      if (/gradient\(/.test(backgroundImage) || !(globalThis.DuskColor.parse(backgroundColor)?.a < 0.5)) return false;
    }
    return false;
  }

  // Asks what the boxes that arrived or changed show behind them, a slice at a time. Only elements a rule with a picture
  // could be speaking of, going by their names, cost a computed style. Returns whether some are left.
  function findBoxes(mine) {
    const engine = globalThis.DuskEngine;
    const { picturesIn } = engine.values;
    const started = performance.now();
    for (const el of mine.fresh) {
      mine.todo.add(el);
      if (!el.firstElementChild) continue;
      for (const inner of el.querySelectorAll('*')) mine.todo.add(inner);
      mine.within.add(el);
    }
    mine.fresh.clear();
    // Elements in something whose class changed, or on which new rules may bear, are likely to show what they did: all of
    // them are asked again only now and then.
    if (engine.framed() !== mine.framed) {
      mine.framed = engine.framed();
      for (const root of engine.roots()) mine.within.add(root);
    }
    if ((mine.within.size || mine.passed.size) && !mine.again.length && started >= mine.nextWithin) {
      const inside = new Set(mine.passed);
      mine.passed.clear();
      for (const node of mine.within) if (node.isConnected && node.firstElementChild) for (const el of node.querySelectorAll('*')) inside.add(el);
      // (what is about to be asked anyway is not asked twice)
      mine.again = [...inside].filter((el) => !mine.todo.has(el)).reverse(); // taken from the end
      mine.within.clear();
      mine.spentWithin = mine.again.length ? 0 : -1; // (nothing to do: no pause before the next)
    }
    for (const known of [mine.over, mine.inline]) for (const el of known.keys()) if (!el.isConnected) known.delete(el);
    const ask = (urls, own) => {
      for (const url of urls) {
        if (mine.asked.has(url) || mine.lifted >= MAX_REDRAWN || outputs.has(url)) continue;
        if (own ? mine.owns >= MAX_OWN : mine.asked.size - mine.owns >= MAX_ASKED) continue;
        if (own) mine.owns++;
        mine.asked.add(url);
        mine.pending.add(url);
        lifted(url).then((picture) => {
          mine.pending.delete(url);
          if (run !== mine || !picture || refused) return;
          mine.lifted++;
          mine.pending.add(url); // until it is handed over
          mine.ready.set(url, picture);
          mine.handing ||= setTimeout(hand, 16, mine);
        });
      }
    };
    const until = performance.now() + SLICE;
    const first = [...mine.todo]; // before the insides of what changed
    mine.todo.clear();
    let at = 0;
    while ((at < first.length || mine.again.length) && performance.now() < until) {
      const anew = at < first.length;
      const el = anew ? first[at++] : mine.again.pop();
      if (!el.isConnected) continue;
      const names = [...el.classList].map((name) => '.' + name);
      if (el.id) names.push('#' + el.id);
      const known = names.filter((name) => engine.statePictures(name));
      const own = el.getAttribute('style')?.includes('url(');
      if (!known.length && !own && !engine.statePictures(el.localName) && !engine.statePictures('*')) continue;
      // the next row of a list has the icons of the last one; if it has others after all, the slower round finds them
      let kind = `${el.localName} ${el.id} ${el.getAttribute('class')}`;
      for (let n = el.parentElement, i = 0; n && i < 4; n = n.parentElement, i++) kind += `<${n.getAttribute('class')}`;
      if (anew && mine.kinds.has(kind) && !el.hasAttribute('style')) {
        mine.passed.add(el);
        continue;
      }
      const spoken = [...known, el.localName, '*'];
      for (const pseudo of [null, '::before', '::after']) {
        if (pseudo && !spoken.some((name) => engine.drawsOn(name, pseudo))) continue;
        const style = getComputedStyle(el, pseudo);
        if (!style.backgroundImage.includes('url(') || pseudo && style.content === 'none' || !isIcon(style)) continue;
        const image = style.backgroundImage;
        if (!anew && !pseudo && mine.shown.get(el) === image) continue;
        if (!pseudo) mine.shown.set(el, image);
        const urls = picturesIn(image, el.baseURI);
        if (!pseudo && !el.firstChild) {
          // a box with nothing else in it: its rule may speak of others elsewhere, so the box says it for itself
          const over = overPicture(el);
          if (over !== mine.over.has(el)) {
            if (over) mine.over.set(el, el.animate([STAYS, STAYS], { duration: 0, fill: 'forwards' }));
            else {
              mine.over.get(el).cancel();
              mine.over.delete(el);
            }
            mine.over.get(el)?.persist?.();
          }
          if (over) continue;
        }
        if (mine.kinds.size > 5000) mine.kinds.clear();
        mine.kinds.add(kind);
        ask(urls, own && !pseudo);
        if (own && !pseudo && urls.some((url) => mine.pending.has(url))) mine.inline.set(el, urls);
        for (const name of known) ask(engine.statePictures(name));
      }
    }
    for (; at < first.length; at++) mine.todo.add(first[at]);
    if (mine.spentWithin >= 0) {
      mine.spentWithin += performance.now() - started;
      if (!mine.again.length) {
        mine.nextWithin = performance.now() + Math.max(1000, 100 * mine.spentWithin);
        mine.spentWithin = -1;
      }
    }
    return mine.todo.size + mine.again.length > 0 || mine.passed.size > 0 && performance.now() >= mine.nextWithin;
  }

  // gives the engine the pictures that are ready
  function hand(mine) {
    mine.handing = 0;
    if (run !== mine) return;
    if (!globalThis.DuskEngine.lift(mine.ready)) {
      mine.handing = setTimeout(hand, 100, mine);
      return;
    }
    for (const url of mine.ready.keys()) handed.add(url);
    const now = [...mine.inline].filter(([el, urls]) => el.isConnected && urls.some((url) => mine.ready.has(url)));
    if (now.length) globalThis.DuskEngine.liftInline(now.map(([el]) => el));
    if (!refused) for (const url of mine.ready.keys()) mine.pending.delete(url);
    mine.ready = new Map();
  }

  // The page allows no data: pictures: its own come back.
  function onViolation(event) {
    if (event.disposition !== 'enforce' || !/^(img|default)-src/.test(event.effectiveDirective) || !event.blockedURI.startsWith('data')) return;
    if (refused) return; // one comes for each box
    refused = true;
    const mine = run;
    if (!mine) return;
    mine.ready = new Map([...handed].map((url) => [url, url]));
    if (handed.size) hand(mine);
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
    // no more boxes are asked about once data: pictures are refused: what was to be asked must not be held on to
    if (refused) {
      for (const elements of [mine.fresh, mine.todo, mine.within, mine.passed]) elements.clear();
      mine.again = [];
    }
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
    const spent = performance.now() - started;
    const more = !refused && findBoxes(mine);
    mine.next = performance.now() + (more ? 30 : Math.max(250, 25 * spent));
    if (more) schedule(mine, 30);
    else if (mine.within.size || mine.passed.size) schedule(mine, mine.nextWithin - performance.now());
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
    const now = performance.now(), due = Math.max(now + delay, mine.next);
    // the slower round may be far off: what has just arrived does not wait for it
    if (mine.timer && mine.due <= due) return;
    clearTimeout(mine.timer);
    mine.due = due;
    mine.timer = setTimeout(() => {
      mine.timer = 0;
      if (run === mine) look(mine);
    }, due - now);
  }

  globalThis.DuskSprites = {
    start() {
      const engine = globalThis.DuskEngine;
      if (run || !engine || !CAN_IF) return;
      const mine = (run = {
        rules: known.rules, settled: known.settled, writing: 0, timer: 0, due: 0, waits: 0, next: 0, sheet: engine.addSheet('sprites'), unsubscribe: null,
        // pictures behind boxes: elements to ask about, URLs asked for, copies not handed over yet
        framed: -1, fresh: new Set(), todo: new Set(), asked: new Set(), pending: new Set(), over: new Map(), ready: new Map(),
        inline: new Map(), handing: 0, lifted: 0, owns: 0,
        // the insides of what changed, asked again now and then
        within: new Set(), passed: new Set(), again: [], kinds: new Set(), shown: new WeakMap(), nextWithin: 0, spentWithin: -1,
        abort: new AbortController(), observer: null,
      });
      if (mine.rules.size) write(mine);
      const soon = () => run === mine && schedule(mine);
      const settled = () => engine.settled().then(soon);
      mine.observer = new MutationObserver((records) => {
        for (const { target } of records) {
          mine.todo.add(target);
          if (!target.firstElementChild) continue;
          mine.within.add(target);
          // a small part of the page that changed was probably just shown
          const inside = target.getElementsByTagName('*');
          if (!inside[MAX_SHOWN]) for (const el of inside) mine.todo.add(el);
        }
        soon();
      });
      const watch = (root) => mine.observer.observe(root, { subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
      watch(document);
      mine.unsubscribe = engine.onElements((nodes) => {
        if (run !== mine) return;
        for (const node of nodes) {
          mine.fresh.add(node);
          if (node.nodeType === 11) watch(node);
        }
        soon();
      });
      const options = { capture: true, signal: mine.abort.signal };
      document.addEventListener('securitypolicyviolation', onViolation, options);
      document.addEventListener('dusk:cssom', soon, options);
      document.addEventListener('load', (event) => event.target.nodeName === 'LINK' && settled(), options);
      addEventListener('resize', () => { mine.framed = -1; soon(); }, options); // other rules may apply
      settled();
    },
    stop() {
      if (!run) return;
      clearTimeout(run.timer);
      clearTimeout(run.handing);
      run.observer.disconnect();
      run.abort.abort();
      for (const animation of run.over.values()) animation.cancel();
      clearTimeout(run.writing);
      run.unsubscribe();
      run.sheet.replace('');
      run = null;
    },
  };
})();
