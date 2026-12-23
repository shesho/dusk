// Dusk: text the page lays over a light picture, video, canvas or background image keeps its own colours. The colour
// engine maps text for a surface that goes dark and cannot know what is painted underneath by position; this looks.
// An occasional pass over large media near the viewport samples what is under each block of text above them. Where
// that is light (or cannot be read), the block gets the flags of a surface that stays, as a filling animation, so
// nothing in the page's DOM or style sheets changes and cancelling it restores exactly. Pictures are never touched.
(() => {
  'use strict';
  if (globalThis.DuskMedia) return;
  const Color = globalThis.DuskColor;

  const MIN_WIDTH = 120, MIN_HEIGHT = 60, MIN_AREA = 30000; // smaller pictures do not carry text
  const MAX_MEDIA = 60, MAX_VISITED = 6000, MAX_TEXTS = 500, MAX_SAMPLES = 200;
  const GRID = 96; // longest side of what is sampled
  const LIGHT = 0.2; // luminance above which the page's own dark ink reads better than lifted ink
  const ENTER = 0.8, STAY = 0.6; // share of a text on light pixels
  const GAP = 250; // ms between passes, more when a pass was slow or found nothing new
  const LIVE = 2000; // ms a frame of a video or canvas is trusted
  const UNREADABLE = 'unreadable';
  const MISSING = 'missing'; // did not load: nothing of it is seen

  const samples = new Map(); // url -> sample, UNREADABLE or 'pending'; kept across stop/start
  let run = null;

  const linear = (v) => (v <= 10.31 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  const parent = (el) => el.parentElement || el.getRootNode().host || null;
  const holds = (outer, inner) => {
    for (let n = inner; n; n = parent(n)) if (n === outer) return true;
    return false;
  };

  // ---- pixels --------------------------------------------------------------

  // {data, width, height, nw, nh} of a drawable, or null when the canvas would be tainted
  function draw(source, nw, nh) {
    if (!(nw > 0 && nh > 0)) return null;
    const scale = Math.min(1, GRID / Math.max(nw, nh));
    const canvas = document.createElement('canvas'); // never attached to the page
    canvas.width = Math.max(1, Math.round(nw * scale));
    canvas.height = Math.max(1, Math.round(nh * scale));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    try {
      ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
      return { data: ctx.getImageData(0, 0, canvas.width, canvas.height).data, width: canvas.width, height: canvas.height, nw, nh };
    } catch {
      return null;
    }
  }

  // A loaded image, decoded and shrunk off the main thread. null when it cannot be read.
  async function shrunk(image) {
    const nw = image.naturalWidth, nh = image.naturalHeight;
    const scale = Math.min(1, GRID / Math.max(nw, nh));
    const bitmap = await createImageBitmap(image, {
      resizeWidth: Math.max(1, Math.round(nw * scale)), resizeHeight: Math.max(1, Math.round(nh * scale)),
    }).catch(() => null); // (an SVG with no size of its own)
    const sample = draw(bitmap || image, bitmap?.width ?? nw, bitmap?.height ?? nh);
    bitmap?.close();
    return sample && { ...sample, nw, nh };
  }

  // A picture from another origin that the page may not read: the worker fetches it (no credentials, size capped).
  async function fetched(url) {
    if (!/^https?:/.test(url)) return UNREADABLE;
    const reply = await chrome.runtime.sendMessage({ type: 'dusk:fetch', url, kind: 'image' });
    if (!reply?.ok) return UNREADABLE;
    const [head, body] = reply.dataUrl.split(',', 2);
    const blob = new Blob([globalThis.DuskImages.tools.bytesOf(body)], { type: head.slice(5).split(';')[0] });
    if (blob.type.includes('svg')) {
      const image = new Image();
      const source = URL.createObjectURL(blob);
      try {
        image.src = source;
        await image.decode();
        return draw(image, image.naturalWidth || 300, image.naturalHeight || 150) || UNREADABLE;
      } finally {
        URL.revokeObjectURL(source);
      }
    }
    const bitmap = await createImageBitmap(blob);
    try {
      return draw(bitmap, bitmap.width, bitmap.height) || UNREADABLE;
    } finally {
      bitmap.close();
    }
  }

  // for surfaces/backdrop.js: the sample of a picture, once it is known
  const waiting = new Map(); // url -> [resolve]
  const sampled = (url) => new Promise((resolve) => {
    const known = sampleUrl(url);
    if (known) resolve(known);
    else waiting.set(url, [...(waiting.get(url) || []), resolve]);
  });

  // The sample of an image by its URL; `loaded` is that image when the page already has it. null: not known yet.
  function sampleUrl(url, loaded) {
    const known = samples.get(url);
    if (known) return known === 'pending' ? null : known;
    if (samples.size >= MAX_SAMPLES) samples.clear();
    const wait = (promise) => {
      samples.set(url, 'pending');
      promise.catch(() => UNREADABLE).then((value) => {
        samples.set(url, value);
        for (const resolve of waiting.get(url) || []) resolve(value);
        waiting.delete(url);
        if (run) schedule(run);
      });
      return null;
    };
    const read = (image) => (globalThis.DuskImages?.foreign(image, url) ? fetched(url) : shrunk(image).then((sample) => sample || fetched(url)));
    if (loaded) return wait(read(loaded));
    const image = new Image();
    return wait(new Promise((resolve, reject) => {
      image.onload = () => resolve(read(image));
      image.onerror = () => resolve(MISSING);
      image.src = url;
    }));
  }

  // a video frame or a canvas, looked at again when stale
  function sampleLive(mine, el, nw, nh) {
    const known = mine.live.get(el);
    if (known && performance.now() - known.at < LIVE) return known.value;
    let value = draw(el, nw, nh) || UNREADABLE;
    const empty = el.localName === 'canvas' && value !== UNREADABLE && value.data.every((v, i) => i % 4 !== 3 || v < 8);
    if (empty) {
      // A WebGL drawing buffer that is gone reads as empty too: what was seen before still shows.
      if (mine.drawn.has(el)) value = mine.drawn.get(el);
      else {
        // nothing drawn yet: look again a few times
        const blank = (mine.blank.get(el) || 0) + 1;
        mine.blank.set(el, blank);
        if (blank < 4) schedule(mine, 700 * blank);
        return value;
      }
    }
    if (el.localName === 'canvas') mine.drawn.set(el, value);
    mine.live.set(el, { at: performance.now(), value });
    return value;
  }

  // ---- where a point of the page falls in the picture ----------------------

  // background-position / object-position: a length, a percentage of the free space, or calc() of both
  function offset(value, free) {
    let out = 0;
    for (const [, sign, number, unit] of value.matchAll(/([+-])?\s*(-?[\d.]+)(px|%)?/g)) {
      out += (sign === '-' ? -1 : 1) * (unit === '%' ? (free * number) / 100 : Number(number));
    }
    return out;
  }

  const sized = (fit, w, h, nw, nh) => {
    if (fit === 'fill') return [w, h];
    let s = Math[fit === 'cover' ? 'max' : 'min'](w / nw, h / nh);
    if (fit === 'none') s = 1;
    if (fit === 'scale-down') s = Math.min(1, s);
    return [nw * s, nh * s];
  };

  function backgroundBox(style, w, h, nw, nh) {
    const size = style.backgroundSize.split(',')[0].trim();
    if (size === 'cover' || size === 'contain') return sized(size, w, h, nw, nh);
    const [a, b = 'auto'] = size.split(' ');
    const length = (v, of) => (v === 'auto' ? null : v.endsWith('%') ? (of * parseFloat(v)) / 100 : parseFloat(v));
    const x = length(a, w), y = length(b, h);
    return [x ?? (y === null ? nw : (y * nw) / nh), y ?? (x === null ? nh : (x * nh) / nw)];
  }

  // Returns (x, y) => luminance of the pixel there, or null where the picture paints nothing.
  function reader(media, sample) {
    const light = globalThis.DuskBackdrop?.light(media.el) ?? 1; // a wallpaper Dusk darkened
    if (sample === MISSING) return () => null;
    if (sample === UNREADABLE) return () => light;
    const { el, rect, kind, style } = media;
    const w = rect.width, h = rect.height;
    let dw, dh, left, top, tiled = [false, false];
    if (kind === 'background') {
      [dw, dh] = backgroundBox(style, w, h, sample.nw, sample.nh);
      left = offset(style.backgroundPositionX.split(',')[0], w - dw);
      top = offset(style.backgroundPositionY.split(',')[0], h - dh);
      const repeat = style.backgroundRepeat.split(',')[0];
      tiled = [!/^(no-repeat|repeat-y)| no-repeat$/.test(repeat), !/^(no-repeat|repeat-x)|^\S+ no-repeat$/.test(repeat)];
    } else {
      [dw, dh] = sized(style.objectFit, w, h, sample.nw, sample.nh);
      const [px = '50%', py = '50%'] = el.localName === 'canvas' ? [] : style.objectPosition.split(/ (?![^(]*\))/);
      left = offset(px, w - dw);
      top = offset(py, h - dh);
    }
    return (x, y) => {
      let u = (x - rect.left - left) / dw;
      let v = (y - rect.top - top) / dh;
      if (tiled[0]) u -= Math.floor(u);
      if (tiled[1]) v -= Math.floor(v);
      if (!(u >= 0 && u < 1 && v >= 0 && v < 1)) return null;
      const i = (Math.floor(v * sample.height) * sample.width + Math.floor(u * sample.width)) * 4;
      const d = sample.data;
      return d[i + 3] < 128 ? null : light * (0.2126 * linear(d[i]) + 0.7152 * linear(d[i + 1]) + 0.0722 * linear(d[i + 2]));
    };
  }

  // ---- what is near the viewport -------------------------------------------

  // The elements that may be pictures. Everything is asked once; after that only what arrived or changed, since on a
  // large page asking is the dear part of a pass. Each selector is asked alone: Chrome answers a plain one from its
  // indexes, but matches a long list against every element.
  function candidates(mine, roots) {
    const rules = globalThis.DuskEngine.pictures?.() || [];
    if (rules.length !== mine.known.rules || roots.length !== mine.known.roots || mine.changed.size > 300) {
      const probe = document.createDocumentFragment();
      const selectors = ['img', 'video', 'canvas', '[style*="url("]', ...rules].filter((selector) => {
        try {
          probe.querySelector(selector);
          return true;
        } catch {
          return false; // a selector only its own sheet can read
        }
      });
      mine.known = { rules: rules.length, roots: roots.length, selector: selectors.join(','), all: new Set() };
      for (const root of roots) {
        for (const selector of selectors) for (const el of root.querySelectorAll(selector)) mine.known.all.add(el);
      }
    } else {
      for (const [node, deep] of mine.changed) {
        if (!node.isConnected) continue;
        if (node.matches(mine.known.selector)) mine.known.all.add(node);
        if (deep) for (const el of node.querySelectorAll(mine.known.selector)) mine.known.all.add(el);
      }
    }
    mine.changed.clear();
    return mine.known.all;
  }

  function collectMedia(mine, roots, height, width) {
    const out = [];
    const all = candidates(mine, roots);
    for (const el of all) {
      if (!el.isConnected) {
        all.delete(el);
        continue;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width < MIN_WIDTH || rect.height < MIN_HEIGHT || rect.width * rect.height < MIN_AREA) continue;
      if (rect.bottom < -height / 2 || rect.top > height * 1.5 || rect.right < 0 || rect.left > width) continue;
      if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      const style = getComputedStyle(el);
      const kind = /^(img|video|canvas)$/.test(el.localName) ? el.localName : 'background';
      if (kind === 'background' && !style.backgroundImage.includes('url(')) continue;
      // a carousel's slides lie beside the box that shows them
      let { left, top, right, bottom } = rect;
      for (let n = parent(el); n && n !== document.body && n !== document.documentElement; n = parent(n)) {
        const s = getComputedStyle(n);
        if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
        const r = n.getBoundingClientRect();
        left = Math.max(left, r.left);
        top = Math.max(top, r.top);
        right = Math.min(right, r.right);
        bottom = Math.min(bottom, r.bottom);
      }
      if (right - left < 8 || bottom - top < 8) continue;
      out.push({ el, rect, kind, style, clip: { left, top, right, bottom } });
      if (out.length >= MAX_MEDIA) break;
    }
    // document order: what comes later is painted above
    return out.sort((a, b) => (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  }

  function sampleOf(mine, media) {
    const { el, kind, style } = media;
    if (kind === 'img') return el.complete && el.naturalWidth ? sampleUrl(el.currentSrc, el) : null;
    if (kind === 'canvas') return sampleLive(mine, el, el.width, el.height);
    if (kind === 'video') {
      if (el.readyState >= 2) {
        const value = sampleLive(mine, el, el.videoWidth, el.videoHeight);
        return value === UNREADABLE && el.poster ? sampleUrl(el.poster) : value;
      }
      return el.poster ? sampleUrl(el.poster) : null;
    }
    const url = /url\("((?:[^"\\]|\\.)*)"\)/.exec(style.backgroundImage)?.[1];
    return url ? sampleUrl(url.replace(/\\(.)/g, '$1')) : null;
  }

  const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

  // Elements with text of their own (and icons drawn as SVG) that lie over one of the pictures.
  function collectTexts(media) {
    const out = [];
    const span = {
      top: Math.min(...media.map((m) => m.clip.top)),
      bottom: Math.max(...media.map((m) => m.clip.bottom)),
    };
    const stack = document.body ? [document.body] : [];
    for (let visited = 0; stack.length && visited < MAX_VISITED && out.length < MAX_TEXTS; visited++) {
      const el = stack.pop();
      if (/^(script|style|noscript|template|iframe)$/.test(el.localName)) continue;
      const rect = el.getBoundingClientRect();
      // a whole branch above or below every picture (what overflows it downwards counts)
      if (el !== document.body && rect.height && (rect.top > span.bottom + 100 ||
          rect.top + Math.max(rect.height, el.scrollHeight) < span.top - 100)) continue;
      // an icon drawn as SVG, or an image whose dark ink Dusk lifted (surfaces/images.js)
      const icon = el.localName === 'svg' || el.localName === 'img' && !!globalThis.DuskImages?.lifted(el);
      let own = false;
      for (let n = el.firstChild; n && !icon && !own; n = n.nextSibling) own = n.nodeType === 3 && /\S/.test(n.data);
      if ((own && el !== document.body || icon) && rect.width && media.some((m) => m.el !== el && overlaps(rect, m.clip))) {
        out.push(el);
      }
      if (icon) continue;
      const shadow = globalThis.DuskEngine.shadowOf?.(el);
      for (const child of shadow?.children || []) stack.push(child);
      for (let child = el.lastElementChild; child; child = child.previousElementSibling) stack.push(child);
    }
    return out;
  }

  // Points along the lines of the element's own text.
  function points(el) {
    const rects = [];
    if (el.localName === 'svg' || el.localName === 'img') rects.push(el.getBoundingClientRect());
    else {
      const range = document.createRange();
      for (let n = el.firstChild; n && rects.length < 6; n = n.nextSibling) {
        if (n.nodeType !== 3 || !/\S/.test(n.data)) continue;
        range.selectNodeContents(n);
        rects.push(...range.getClientRects());
      }
    }
    return rects.slice(0, 6).filter((r) => r.width > 1 && r.height > 1)
      .flatMap((r) => [0.08, 0.36, 0.64, 0.92].map((f) => [r.left + r.width * f, r.top + r.height / 2]));
  }

  // A background of its own between the text and the picture: the text is on that, not on the picture.
  function covered(el, media, pictures, styles, at) {
    const paints = (n) => {
      let style = styles.get(n);
      if (!style) styles.set(n, style = getComputedStyle(n));
      if ((Color.parse(style.backgroundColor)?.a ?? 1) >= 0.5) return true;
      const colours = style.backgroundImage.match(/(?:rgba?|(?:ok)?lab|(?:ok)?lch|color)\([^()]*\)/g);
      return !!colours?.some((c) => (Color.parse(c)?.a ?? 0) >= 0.5);
    };
    for (let n = el; n && !holds(n, media); n = parent(n)) {
      if (pictures.has(n)) return false;
      if (paints(n)) return true;
    }
    // or one beside the text, such as the ground of a header that stays while the page scrolls under it
    const point = at.find(([x, y]) => x >= 0 && y >= 0 && x < innerWidth && y < innerHeight);
    const stack = point ? el.getRootNode().elementsFromPoint(...point) : [];
    for (let i = stack.indexOf(el) + 1; i > 0 && i < stack.length; i++) {
      if (pictures.has(stack[i]) || holds(stack[i], media)) return false;
      if (paints(stack[i]) && +styles.get(stack[i]).opacity >= 0.5) return true;
    }
    return false;
  }

  // ---- the pass ------------------------------------------------------------

  const themed = () => {
    const tokens = (document.documentElement.getAttribute('data-dusk') || '').split(/\s+/);
    return tokens.includes('on') && !tokens.includes('raw');
  };

  const HOLD = { duration: 0, fill: 'forwards' };
  const fill = (el, frame) => {
    const animation = el.animate([frame, frame], HOLD);
    animation.persist?.();
    return animation;
  };

  function unflag(mine, el) {
    for (const animation of mine.flagged.get(el) || []) animation.cancel();
    mine.flagged.delete(el);
  }

  // the colour the page gives the element (--dusk-o), where it only inherits one that was lifted
  function differs(a, b) {
    const x = Color.parse(a), y = Color.parse(b);
    return !!x && !!y && ['r', 'g', 'b'].some((k) => Math.abs(x[k] - y[k]) > 3);
  }

  // ---- a field under its own copy --------------------------------------------
  // Some pages draw a label over a field and write the field's text in the colour of the page, so that only the label
  // shows until the field is edited. On the dark page that text appears, as a second, shifted copy. It is hidden where
  // a visible element with the same words lies on the field and the page made the two contrast; never while in use.
  const words = (text) => text.replace(/\s+/g, ' ').trim();

  function twinOf(field) {
    const text = words(field.value);
    if (!text || field.matches(':focus')) return null;
    if (!field.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return null;
    const own = Color.parse(getComputedStyle(field).getPropertyValue('--dusk-o'));
    if (!own || own.a < 0.5 || Color.toOk(own)[0] < 0.9) return null;
    const box = field.getBoundingClientRect();
    if (!box.width || !box.height) return null;
    for (let around = field.parentElement, up = 0; around && up < 3; around = around.parentElement, up++) {
      let left = 40;
      for (const el of around.querySelectorAll('*')) {
        if (!left--) break;
        if (el === field || el.firstElementChild || words(el.textContent) !== text) continue;
        const r = el.getBoundingClientRect();
        const width = Math.min(r.right, box.right) - Math.max(r.left, box.left);
        const height = Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top);
        if (width < r.width * 0.6 || height < r.height * 0.6 || !(r.width > 0 && r.height > 0)) continue;
        if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        const other = Color.parse(getComputedStyle(el).getPropertyValue('--dusk-o'));
        if (other && Color.contrast(own, other) >= 3) return el;
      }
    }
    return null;
  }

  const FIELDS = 'input:not([type]), input[type="text"], input[type="search"], input[type="url"], textarea';
  function hideTwins(mine, roots) {
    const under = [];
    for (const root of roots) for (const el of [...root.querySelectorAll(FIELDS)].slice(0, 60)) if (twinOf(el)) under.push(el);
    for (const el of [...mine.hidden.keys()]) if (!under.includes(el)) reveal(mine, el);
    for (const el of under) if (!mine.hidden.has(el)) mine.hidden.set(el, [fill(el, { color: 'transparent', WebkitTextFillColor: 'transparent' })]);
  }
  function reveal(mine, el) {
    for (const animation of mine.hidden.get(el) || []) animation.cancel();
    mine.hidden.delete(el);
  }

  function pass(mine) {
    if (!themed()) {
      if (mine.waits++ < 50) schedule(mine, 100);
      return;
    }
    mine.waits = 0;
    const started = performance.now();
    const height = innerHeight, width = innerWidth;
    const roots = globalThis.DuskEngine.roots?.() || [document];
    hideTwins(mine, roots);
    const media = collectMedia(mine, roots, height, width);
    let changed = false;
    const judged = new Set();
    if (media.length) {
      const pictures = new Set(media.map((m) => m.el));
      const styles = new Map();
      const add = [];
      for (const el of collectTexts(media)) {
        if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        const at = points(el);
        if (!at.length) continue;
        let light = 0, unknown = false;
        const under = new Map(); // picture -> points it answered
        for (const [x, y] of at) {
          // later in the document is painted above
          for (let i = media.length - 1; i >= 0; i--) {
            const m = media[i];
            const c = m.clip;
            if (x < c.left || x >= c.right || y < c.top || y >= c.bottom) continue;
            if (m.read === undefined) {
              const sample = sampleOf(mine, m);
              m.read = sample && reader(m, sample);
            }
            if (!m.read) {
              unknown = true;
              break;
            }
            const value = m.read(x, y);
            if (value === null) continue;
            if (value > LIGHT) {
              light++;
              under.set(m.el, (under.get(m.el) || 0) + 1);
            }
            break;
          }
        }
        if (unknown) continue; // still on its way: leave things as they are
        judged.add(el);
        const had = mine.flagged.has(el);
        let stays = light >= at.length * (had ? STAY : ENTER);
        if (stays) {
          const picture = [...under].sort((a, b) => b[1] - a[1])[0][0];
          stays = !covered(el, picture, pictures, styles, at);
        }
        if (stays && !had) add.push(el);
        else if (!stays && had) {
          unflag(mine, el);
          changed = true;
        }
      }
      // all reads are done: write, then read the colours once and write again
      // (a lifted image goes back to its own pixels)
      for (const el of add) {
        mine.flagged.set(el, [fill(el, el.localName === 'img' ? { filter: 'none' } : { '--dusk-l': '0', '--dusk-d': '1' })]);
      }
      const inherited = [];
      for (const el of add) {
        if (el.localName === 'img') continue;
        const style = getComputedStyle(el);
        const own = style.getPropertyValue('--dusk-o');
        if (differs(style.color, own)) inherited.push([el, own]);
      }
      for (const [el, colour] of inherited) mine.flagged.get(el).push(fill(el, { color: colour }));
      changed ||= add.length > 0;
    }
    // flags whose text is gone, or near the viewport and no longer over any picture
    for (const el of [...mine.flagged.keys()]) {
      if (judged.has(el)) continue;
      const rect = el.isConnected && el.getBoundingClientRect();
      if (rect && (rect.bottom < -height / 2 || rect.top > height * 1.5)) continue;
      if (rect && media.some((m) => overlaps(rect, m.clip))) continue;
      unflag(mine, el);
      changed = true;
    }
    const spent = performance.now() - started;
    mine.stats.passes++;
    mine.stats.ms += spent;
    mine.stats.max = Math.max(mine.stats.max, spent);
    mine.idle = changed ? 1 : Math.min(8, mine.idle * 2);
    mine.next = performance.now() + Math.max(GAP, 25 * spent);
  }

  // One pass at a time, in a frame: layout is clean there, and a canvas the page draws each frame can still be read.
  function schedule(mine, delay = 60) {
    const now = performance.now();
    const due = now + Math.max(delay, mine.next - now);
    // already waiting: only a sooner wish (a scroll while backing off) moves it
    if (mine.queued && !(due < mine.due)) return;
    clearTimeout(mine.timer);
    mine.queued = true;
    mine.due = due;
    mine.timer = setTimeout(() => {
      mine.due = 0; // waiting for the frame now
      mine.frame = requestAnimationFrame(() => {
        mine.queued = false;
        if (run !== mine) return;
        try {
          pass(mine);
        } catch (error) {
          console.debug('Dusk:', error);
        }
      });
    }, due - now);
  }

  globalThis.DuskMedia = {
    stats: () => run && { ...run.stats, flagged: run.flagged.size },
    sample: sampled,
    // [width, height] a background picture is drawn at, in a box of w x h
    box: backgroundBox,
    // something else changed what may need a look
    poke() {
      if (!run) return;
      run.idle = 1;
      schedule(run);
    },
    start() {
      const engine = globalThis.DuskEngine;
      if (run || !engine) return;
      const abort = new AbortController();
      const mine = (run = {
        abort, flagged: new Map(), hidden: new Map(), live: new WeakMap(), blank: new WeakMap(), drawn: new WeakMap(), changed: new Map(), known: { rules: -1, roots: 0, selector: '', all: new Set() },
        queued: false, due: 0, timer: 0, later: [], frame: 0, stats: { passes: 0, ms: 0, max: 0 }, next: 0, idle: 1, waits: 0, observer: null, unsubscribe: null, unraw: null,
      });
      const soon = () => {
        mine.idle = 1;
        schedule(mine);
      };
      const options = { capture: true, passive: true, signal: abort.signal };
      for (const type of ['scroll', 'load', 'transitionend', 'animationend']) {
        document.addEventListener(type, soon, options);
      }
      // What comes into view often arrives or draws itself a moment later, and a video's first frames are often not what
      // it goes on to show: look again, a set number of times.
      const again = () => {
        mine.live = new WeakMap();
        soon();
      };
      const later = (...delays) => {
        mine.later.forEach(clearTimeout);
        mine.later = delays.map((ms) => setTimeout(again, ms));
      };
      document.addEventListener('scroll', () => later(1200), options);
      for (const type of ['loadeddata', 'playing']) {
        document.addEventListener(type, () => {
          soon();
          later(1500, 4000);
        }, options);
      }
      addEventListener('resize', soon, options);
      // a field in use shows its text at once
      for (const type of ['focusin', 'input']) {
        document.addEventListener(type, (event) => reveal(mine, event.composedPath()[0]), options);
      }
      document.addEventListener('focusout', soon, options);
      // a page that keeps changing without anything coming of it is looked at less and less often
      mine.observer = new MutationObserver((records) => {
        // [element -> whether what is inside it is new too]
        for (const { type, target, addedNodes } of records) {
          if (mine.changed.size > 300) break; // everything gets asked again
          if (type === 'attributes') mine.changed.set(target, mine.changed.get(target) || false);
          else for (const node of addedNodes) if (node.nodeType === 1) mine.changed.set(node, true);
        }
        schedule(mine, GAP * mine.idle);
      });
      const watch = (node) => mine.observer.observe(node, { subtree: true, childList: true, attributes: true,
        attributeFilter: ['class', 'style', 'hidden', 'src', 'open'] });
      watch(document);
      mine.unsubscribe = engine.onElements((roots) => {
        for (const root of roots) if (root.nodeType === 11) watch(root);
      });
      // copy, print and the like see the originals
      mine.unraw = engine.onRaw?.((raw) => {
        for (const animations of [...mine.flagged.values(), ...mine.hidden.values()]) for (const a of animations) raw ? a.cancel() : a.play();
      });
      schedule(mine, 0);
    },
    stop() {
      if (!run) return;
      const mine = run;
      run = null;
      mine.abort.abort();
      mine.observer.disconnect();
      mine.unsubscribe?.();
      mine.unraw?.();
      clearTimeout(mine.timer);
      mine.later.forEach(clearTimeout);
      cancelAnimationFrame(mine.frame);
      for (const el of [...mine.flagged.keys()]) unflag(mine, el);
      for (const el of [...mine.hidden.keys()]) reveal(mine, el);
    },
  };
})();
