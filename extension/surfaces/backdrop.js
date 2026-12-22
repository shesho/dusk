// Dusk: a light picture that is the ground of the whole window (a mail client's wallpaper, a tiled texture behind an
// application) glares around everything Dusk has darkened, and the light text on it is hard to read. It is multiplied
// with a grey until it is dark: hues and shapes stay, nothing is inverted. Only a picture that does not scroll away and
// lies behind the page's content counts: a hero, a photo and a lightbox are pictures to look at, and stay as they are.
// Everything on it is then on a surface that goes dark. Written as filling animations, like surfaces/media.js.
(() => {
  'use strict';
  if (globalThis.DuskBackdrop) return;

  const COVERS = 0.9; // of the window's width and height
  const XS = [0.04, 0.27, 0.5, 0.73, 0.96], YS = [0.08, 0.3, 0.5, 0.7, 0.92];
  const BUSY = 0.35; // share of points with something on the picture
  const MEAN = 0.05, PEAK = 0.12; // luminance to bring its average and its lightest parts to
  const ALREADY = 0.09; // average luminance that is dark enough
  const SEEN = 0.3; // opacity from which a layer over the picture is something on it, not a tint or a fade
  const OPAQUE = 0.9; // share of pixels: where it is transparent, the grey itself would show
  const GAP = 100;
  let run = null;

  const linear = (v) => (v <= 10.31 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  const gamma = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

  // How much light to leave (linear), 1 for a picture to leave alone. Until it is known it counts as light, or it would
  // flash; so does one that cannot be read.
  const UNKNOWN = 0.07;
  function measure(sample, scrim) {
    if (sample === 'missing') return 1;
    if (!sample?.data) return UNKNOWN;
    const { data } = sample;
    const values = [];
    let solid = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] >= 250) solid++;
      const [r, g, b] = [data[i], data[i + 1], data[i + 2]].map((v, k) => (scrim ? scrim[k] + v * (1 - scrim[3]) : v));
      values.push(0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b));
    }
    if (solid < values.length * OPAQUE) return 1;
    const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
    if (mean <= ALREADY) return 1;
    const peak = values.sort((a, b) => a - b)[Math.floor(values.length * 0.95)];
    return Math.min(MEAN / mean, PEAK / peak);
  }

  const parse = (css) => globalThis.DuskColor.parse(css);
  const stopsOf = (gradient) => (gradient.match(/(?:rgba?|oklab|oklch|lab|lch|color)\([^()]*\)/g) || []).map(parse).filter(Boolean);
  // What the page itself lays over the picture in the same background, on average: [r, g, b, a], colours times `a`
  function scrimOf(layers) {
    const at = layers.findIndex((layer) => layer.includes('url('));
    const out = [0, 0, 0, 0];
    for (const layer of layers.slice(0, at).reverse()) {
      const stops = stopsOf(layer);
      if (!stops.length) continue;
      const a = stops.reduce((sum, s) => sum + s.a, 0) / stops.length;
      ['r', 'g', 'b'].forEach((k, i) => { out[i] = out[i] * (1 - a) + stops.reduce((sum, s) => sum + s[k] * s.a, 0) / stops.length; });
      out[3] = out[3] * (1 - a) + a;
    }
    return out[3] ? out : null;
  }
  const paints = (color, image) => {
    if (image.includes('url(') || !((parse(color)?.a ?? 1) < SEEN)) return true;
    const stops = image === 'none' ? [] : stopsOf(image);
    return stops.length > 0 && stops.every((s) => s.a >= SEEN);
  };
  const hasText = (el) => [...el.childNodes].some((n) => n.nodeType === 3 && /\S/.test(n.data));
  const isPicture = (el) => /^(img|video|canvas|svg|picture|iframe)$/.test(el.localName);

  // Does it stay where it is while the page scrolls?
  function stays(el, style) {
    const root = document.documentElement;
    // painted still, but seen only through a box that goes: the first screen of a page, say
    if (style.backgroundAttachment.includes('fixed') && el.offsetHeight >= root.scrollHeight * 0.95) return true;
    let fixed = false;
    for (let n = el; n && n !== document.body && n !== root; n = n.parentElement || n.getRootNode().host) {
      const s = getComputedStyle(n);
      if (n !== el && (/auto|scroll/.test(s.overflowY) && n.scrollHeight > n.clientHeight * 1.05 ||
        /auto|scroll/.test(s.overflowX) && n.scrollWidth > n.clientWidth * 1.05)) return false;
      if (s.position === 'fixed') {
        fixed = true;
        break;
      }
    }
    return fixed || root.scrollHeight <= innerHeight * 1.05;
  }

  // [element, pseudo-element, style] of the grounds of the window
  function find(mine) {
    const { body, documentElement: root } = document;
    if (!body || innerWidth < 200 || innerHeight < 200) return [];
    const covers = (el) => {
      const r = el.getBoundingClientRect();
      const width = Math.min(r.right, innerWidth) - Math.max(r.left, 0), height = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
      return width >= innerWidth * COVERS && height >= innerHeight * COVERS;
    };
    const shows = (el, pseudo) => {
      const style = getComputedStyle(el, pseudo);
      return style.backgroundImage.includes('url(') && (!pseudo || style.content !== 'none') ? style : null;
    };
    const out = [];
    for (const el of [root, body]) {
      const style = shows(el);
      // (a page that grows or shrinks keeps the ground it has)
      if (style && (style.backgroundAttachment.includes('fixed') || /^repeat($|,| repeat)/.test(style.backgroundRepeat) && style.backgroundSize === 'auto' ||
        el.scrollHeight <= innerHeight * 1.05 || mine.entries.get(el)?.get('box')?.image === style.backgroundImage)) out.push([el, null, style]);
      for (const pseudo of ['::before', '::after']) {
        const layer = shows(el, pseudo);
        if (layer?.position === 'fixed' && parseInt(layer.zIndex) < 0 && parseFloat(layer.width) >= innerWidth * COVERS &&
            parseFloat(layer.height) >= innerHeight * COVERS) out.push([el, pseudo, layer]);
      }
    }
    const middle = document.elementsFromPoint(innerWidth / 2, innerHeight / 2);
    const unhit = [...body.children].slice(0, 40).filter((el) => !middle.includes(el) && getComputedStyle(el).pointerEvents === 'none');
    let stacks = null;
    const looked = new Map(); // what an element is, asked once a look: a background can be megabytes of data: URL
    const about = (n) => {
      let is = looked.get(n);
      if (!is) {
        const { backgroundImage: image, backgroundColor } = getComputedStyle(n);
        const picture = image.includes('url(');
        looked.set(n, is = { picture, whole: picture && covers(n), on: hasText(n) || isPicture(n) || paints(backgroundColor, image) });
      }
      return is;
    };
    const grounds = new Set(); // from the lowest up: one may fade into another
    for (const el of [...middle.reverse(), ...unhit]) {
      if (el === root || el === body) continue;
      const style = shows(el);
      if (!style || !covers(el) || !stays(el, style)) continue;
      if (unhit.includes(el)) {
        if (parseInt(style.zIndex) < 0) out.push([el, null, style]);
        continue;
      }
      // the page's content has to be on it, not under it
      stacks ||= XS.flatMap((x) => YS.map((y) => document.elementsFromPoint(x * innerWidth, y * innerHeight)));
      let busy = 0;
      const behind = stacks.every((stack) => {
        const at = stack.indexOf(el);
        if (at < 0) return true;
        if (stack.slice(0, at).some((n) => about(n).on && !about(n).whole)) busy++;
        return stack.slice(at + 1).every((n) => n.contains(el) || grounds.has(n) || !hasText(n) && !isPicture(n) && !about(n).picture);
      });
      if (!behind || busy < stacks.length * BUSY) continue;
      grounds.add(el);
      out.push([el, null, style]);
    }
    return out;
  }

  const HOLD = { duration: 0, fill: 'forwards' };
  function fill(el, frame, pseudoElement) {
    const animation = el.animate([frame, frame], pseudoElement ? { ...HOLD, pseudoElement } : HOLD);
    animation.persist?.();
    return animation;
  }

  function dim(mine, entry, light) {
    if (entry.light === light) return;
    entry.light = light;
    entry.animations.splice(0).forEach((a) => a.cancel());
    if (light >= 1) return;
    const { el, pseudo, layers } = entry;
    const v = Math.round(gamma(light) * 255);
    entry.animations.push(fill(el, {
      backgroundColor: `rgb(${v}, ${v}, ${v})`,
      backgroundBlendMode: layers.map((layer) => (layer.includes('url(') ? 'multiply' : 'normal')).join(', '),
    }, pseudo));
    // what is on it may be beside it in the document, so the flags go on all it is in
    for (let n = el; n; n = n.parentElement || n.getRootNode().host) entry.animations.push(fill(n, { '--dusk-l': '1', '--dusk-d': '0' }));
    if (mine.raw) entry.animations.forEach((a) => a.cancel()); // played when the originals go
    else verify(entry);
  }

  // An !important background of the page's beats an animation. The picture is then as bright as ever, and what is on it
  // is judged like text on any picture.
  function verify(entry) {
    const { el, pseudo } = entry;
    if (entry.light >= 1) return;
    const style = getComputedStyle(el, pseudo);
    if (style.backgroundBlendMode.includes('multiply') && !(parse(style.backgroundColor)?.a < 1)) return;
    entry.animations.splice(0).forEach((a) => a.cancel());
    entry.light = 1;
    entry.beaten = true;
  }

  function look(mine) {
    const tokens = (document.documentElement.getAttribute('data-dusk') || '').split(/\s+/);
    if (tokens.includes('raw')) return schedule(mine, 100);
    const started = performance.now();
    const { split, picturesIn } = globalThis.DuskEngine.values;
    const found = new Map();
    let changed = false;
    for (const [el, pseudo, style] of find(mine)) {
      const key = pseudo || 'box';
      const image = style.backgroundImage;
      if (!found.has(el)) found.set(el, new Set());
      found.get(el).add(key);
      let own = mine.entries.get(el);
      if (!own) mine.entries.set(el, own = new Map());
      let entry = own.get(key);
      if (entry?.image === image) continue;
      entry?.animations.forEach((a) => a.cancel());
      entry = { el, pseudo, image, layers: split(image, ','), animations: [], light: null };
      own.set(key, entry);
      changed = true;
      const [url] = picturesIn(image, document.baseURI);
      const known = mine.measured.get(url);
      const scrim = scrimOf(entry.layers);
      dim(mine, entry, known ? measure(known, scrim) : UNKNOWN);
      if (known !== undefined || !url) continue;
      globalThis.DuskMedia.sample(url).then((sample) => {
        mine.measured.set(url, sample);
        if (run !== mine || own.get(key) !== entry || entry.beaten) return;
        dim(mine, entry, measure(sample, scrim));
        globalThis.DuskMedia.poke();
      });
    }
    for (const [el, own] of mine.entries) {
      for (const [key, entry] of own) {
        if (found.get(el)?.has(key)) continue;
        entry.animations.forEach((a) => a.cancel());
        own.delete(key);
        changed = true;
      }
      if (!own.size) mine.entries.delete(el);
    }
    if (changed) globalThis.DuskMedia.poke();
    mine.next = performance.now() + Math.max(GAP, 25 * (performance.now() - started));
  }

  // In the frame that follows a change, before it is painted; then not again for a while.
  function schedule(mine, delay = 0) {
    if (mine.queued) return;
    mine.queued = true;
    const frame = () => {
      mine.frame = requestAnimationFrame(() => {
        mine.queued = false;
        if (run !== mine) return;
        try {
          look(mine);
        } catch (error) {
          console.debug('Dusk:', error);
        }
      });
    };
    const wait = Math.max(delay, mine.next - performance.now());
    if (wait <= 0) frame();
    else mine.timer = setTimeout(frame, wait);
  }

  globalThis.DuskBackdrop = {
    // is its background colour the grey, and not the page's? (for detect.js)
    greys: (el) => !!run && !run.raw && run.entries.get(el)?.get('box')?.light < 1,
    has: (el) => !!run?.entries.get(el)?.has('box'),
    // the share of its light a darkened picture still gives
    light: (el) => run?.entries.get(el)?.get('box')?.light ?? 1,
    start() {
      const engine = globalThis.DuskEngine;
      if (run || !engine || window !== window.top) return;
      const mine = (run = { entries: new Map(), measured: new Map(), queued: false, timer: 0, frame: 0, next: 0,
        abort: new AbortController(), observer: null, unraw: null });
      const soon = () => run === mine && schedule(mine);
      mine.observer = new MutationObserver(soon);
      mine.observer.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
      mine.observer.observe(document.documentElement, { attributes: true }); // a theme can be any attribute there
      const options = { capture: true, signal: mine.abort.signal };
      document.addEventListener('dusk:cssom', soon, options);
      document.addEventListener('load', soon, options);
      addEventListener('resize', soon, options);
      mine.unraw = engine.onRaw((raw) => {
        mine.raw = raw;
        for (const own of mine.entries.values()) for (const { animations } of own.values()) for (const a of animations) raw ? a.cancel() : a.play();
        if (!raw) for (const own of mine.entries.values()) own.forEach(verify);
      });
      soon();
    },
    stop() {
      if (!run) return;
      const mine = run;
      run = null;
      mine.abort.abort();
      mine.observer.disconnect();
      mine.unraw();
      clearTimeout(mine.timer);
      cancelAnimationFrame(mine.frame);
      for (const own of mine.entries.values()) for (const { animations } of own.values()) for (const a of animations) a.cancel();
    },
  };
})();
