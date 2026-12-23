// Dusk: a light picture that is the ground of the whole window (a mail client's wallpaper, a tiled texture behind an
// application) glares around everything Dusk has darkened, and the light text on it is hard to read. It is multiplied
// with a grey until it is dark: hues and shapes stay, nothing is inverted. Only a picture that does not scroll away and
// lies behind the page's content counts: a hero, a photo and a lightbox are pictures to look at, and stay as they are.
// Everything on it is then on a surface that goes dark. Written as filling animations, like surfaces/media.js.
// A light, flat picture repeated over a box of any size (paper, grain, a gradient strip, a dotted rule) is that box's
// colour, not a picture: it is multiplied down to the dark ground in the same way, on any element.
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
  // A surface's picture: light, no ink in it, and little between its darker and lighter parts
  const INK = 0.2, LIGHT = 0.35; // luminance: nothing darker than the one, half of it lighter than the other
  const SHOWN = 0.25; // share of pixels that paint something
  const FLAT = 2, PAPER = 1.3; // contrast across it: of a tile; of a wallpaper that is only paper
  const VIVID = 100, TINTED = 30; // spread of the channels, on average: of a tile; of paper
  const GROUND = 30; // the grey white lands on: the dark canvas
  const ICON = 64; // px; an empty box no larger shows an icon or a part of a sheet of them
  const DARK = 0.05; // luminance of a background colour a tile can be multiplied into as it is
  const MAX_TILES = 3000, SLICE = 8; // ms of looking for tiles before the page gets its turn
  let run = null;

  const linear = (v) => (v <= 10.31 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  const gamma = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

  const under = (scrim, rgb) => (scrim ? rgb.map((v, k) => scrim[k] + v * (1 - scrim[3])) : rgb);
  const lum = (r, g, b) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);

  function isSurface({ data }, flat, vivid, scrim) {
    const values = [];
    let spread = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 32) continue;
      const rgb = under(scrim, [data[i], data[i + 1], data[i + 2]]);
      values.push(lum(...rgb));
      spread += Math.max(...rgb) - Math.min(...rgb);
    }
    const n = values.length;
    if (!n || n < (data.length / 4) * SHOWN || spread / n > vivid) return false;
    values.sort((a, b) => a - b);
    const at = (share) => values[Math.floor(n * share)];
    return at(0.005) >= INK && at(0.5) > LIGHT && (at(0.95) + 0.05) / (at(0.05) + 0.05) < flat;
  }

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
      values.push(lum(...under(scrim, [data[i], data[i + 1], data[i + 2]])));
    }
    if (solid < values.length * OPAQUE) return 1;
    const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
    if (mean <= ALREADY) return 1;
    if (isSurface(sample, PAPER, TINTED, scrim)) return linear(GROUND);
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

  // Does the picture, as it is drawn, reach over the window? A logo in a corner or a fade along the top does not.
  // Until its size is known, one that may, does.
  function spans(mine, style) {
    const { split, picturesIn } = globalThis.DuskEngine.values;
    const layers = split(style.backgroundImage, ',');
    const sizes = split(style.backgroundSize, ','), repeats = split(style.backgroundRepeat, ',');
    return layers.some((layer, i) => {
      if (!layer.includes('url(')) return false;
      const size = sizes[i % sizes.length].trim(), repeat = repeats[i % repeats.length].trim();
      const x = !/^(no-repeat|repeat-y)$|^no-repeat /.test(repeat), y = !/^(no-repeat|repeat-x)$| no-repeat$/.test(repeat);
      if (x && y || size === 'cover') return true;
      const sample = mine.measured.get(picturesIn(layer, document.baseURI)[0]);
      if (!sample?.data) return !x && !y;
      const [w, h] = globalThis.DuskMedia.box({ backgroundSize: size }, innerWidth, innerHeight, sample.nw, sample.nh);
      return (x || w >= innerWidth * COVERS) && (y || h >= innerHeight * COVERS);
    });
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
      if (style && spans(mine, style) && (style.backgroundAttachment.includes('fixed') || /^repeat($|,| repeat)/.test(style.backgroundRepeat) && style.backgroundSize === 'auto' ||
        el.scrollHeight <= innerHeight * 1.05 || mine.entries.get(el)?.get('box')?.image === style.backgroundImage)) out.push([el, null, style]);
      for (const pseudo of ['::before', '::after']) {
        const layer = shows(el, pseudo);
        if (layer?.position === 'fixed' && parseInt(layer.zIndex) < 0 && parseFloat(layer.width) >= innerWidth * COVERS &&
            parseFloat(layer.height) >= innerHeight * COVERS && spans(mine, layer)) out.push([el, pseudo, layer]);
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
      if (!style || !covers(el) || !spans(mine, style) || !stays(el, style)) continue;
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
    const color = parse(style.backgroundColor);
    if (style.backgroundBlendMode.includes('multiply') && !(color?.a < 1) && !(color && lum(color.r, color.g, color.b) > 0.2)) return;
    entry.animations.splice(0).forEach((a) => a.cancel());
    entry.light = 1;
    entry.beaten = true;
  }

  // ---- tiles -----------------------------------------------------------------

  function release(mine, el) {
    mine.tiles.get(el)?.animations.forEach((a) => a.cancel());
    mine.tiles.delete(el);
  }

  // The layers of the entry that are still tiles go down to the colour of the box, or to the dark ground.
  function lay(mine, entry) {
    entry.animations.splice(0).forEach((a) => a.cancel());
    const frame = {
      backgroundBlendMode: entry.layers.map((url) => (url ? 'multiply' : 'normal')).join(', '),
      '--dusk-l': '1',
      '--dusk-d': '0',
    };
    if (entry.grey) frame.backgroundColor = `rgb(${GROUND}, ${GROUND}, ${GROUND})`;
    entry.animations.push(fill(entry.el, frame));
    if (mine.raw) entry.animations.forEach((a) => a.cancel());
    else verify(entry);
  }

  // Is this box's picture repeated, and not yet known to be a picture to look at? It goes dark at once, before it has
  // been read: text on it is being lifted.
  function tile(mine, el) {
    if (!el.isConnected || mine.entries.has(el)) return release(mine, el);
    const style = getComputedStyle(el);
    const image = style.backgroundImage;
    if (!image.includes('url(')) return release(mine, el);
    const key = `${image}\n${el.getAttribute('class')}\n${el.getAttribute('style')}`;
    if (mine.tiles.get(el)?.key === key) return;
    release(mine, el); // to see the box's own colours
    const { split, picturesIn } = globalThis.DuskEngine.values;
    const sizes = split(style.backgroundSize, ','), repeats = split(style.backgroundRepeat, ',');
    const layers = split(image, ',').map((layer, i) => {
      if (!layer.includes('url(') || repeats[i % repeats.length].trim() === 'no-repeat') return null;
      if (/cover|contain/.test(sizes[i % sizes.length])) return null;
      const [url] = picturesIn(layer, el.baseURI);
      return url && mine.verdicts.get(url) !== false ? url : null;
    });
    if (!layers.some(Boolean) || mine.tiles.size >= MAX_TILES) return;
    const { width, height } = el.getBoundingClientRect();
    if (!width || !height || width <= ICON && height <= ICON && !/\S/.test(el.textContent)) return;
    if (style.getPropertyValue('--dusk-l').trim() === '0') return; // a surface that stays keeps its picture
    const color = parse(style.backgroundColor);
    const own = color && color.a >= 1 ? lum(color.r, color.g, color.b) : 1;
    const entry = { el, key, layers, grey: own >= DARK, light: own < DARK ? own : linear(GROUND), animations: [] };
    mine.tiles.set(el, entry);
    lay(mine, entry);
    for (const url of layers) if (url && !mine.verdicts.has(url)) judge(mine, url);
  }

  function judge(mine, url) {
    mine.verdicts.set(url, undefined);
    globalThis.DuskMedia.sample(url).then((sample) => {
      // one that cannot be read stays dark
      const surface = sample !== 'missing' && (!sample?.data || isSurface(sample, FLAT, VIVID));
      mine.verdicts.set(url, surface);
      if (run !== mine || surface) return;
      for (const [el, entry] of mine.tiles) {
        if (!entry.layers.includes(url)) continue;
        entry.layers = entry.layers.map((u) => (u === url ? null : u));
        if (entry.layers.some(Boolean)) lay(mine, entry);
        else release(mine, el);
      }
      globalThis.DuskMedia.poke();
    });
  }

  // Elements that may show a picture: all of them when the rules change, or else those that arrived or changed.
  function collect(mine) {
    const engine = globalThis.DuskEngine;
    const rules = engine.pictures(), roots = engine.roots();
    if (mine.all || rules.length !== mine.rules || roots.length !== mine.roots || mine.changed.size > 300) {
      const probe = document.createDocumentFragment();
      const selectors = ['[style*="url("]', '[background]', ...rules].filter((selector) => {
        try {
          probe.querySelector(selector);
          return true;
        } catch {
          return false; // a selector only its own sheet can read
        }
      });
      Object.assign(mine, { all: false, rules: rules.length, roots: roots.length, selector: selectors.join(',') });
      for (const root of roots) for (const selector of selectors) for (const el of root.querySelectorAll(selector)) mine.todo.add(el);
    } else {
      for (const [node, deep] of mine.changed) {
        if (node.matches(mine.selector)) mine.todo.add(node);
        if (deep) for (const el of node.querySelectorAll(mine.selector)) mine.todo.add(el);
      }
    }
    mine.changed.clear();
  }

  // Returns whether some are left to look at.
  function findTiles(mine) {
    for (const el of mine.tiles.keys()) if (!el.isConnected) release(mine, el);
    collect(mine);
    const until = performance.now() + SLICE;
    for (const el of mine.todo) {
      mine.todo.delete(el);
      tile(mine, el);
      if (performance.now() > until) break;
    }
    return mine.todo.size > 0;
  }

  function changes(mine, records) {
    for (const { type, target, attributeName, addedNodes } of records) {
      if (type === 'childList') {
        for (const node of addedNodes) if (node.nodeType === 1) mine.changed.set(node, true);
      } else if (target === document.documentElement || target === document.body) {
        mine.all ||= attributeName !== 'data-dusk';
      } else {
        // a small part of the page that changed was probably just shown
        mine.changed.set(target, mine.changed.get(target) || !target.getElementsByTagName('*')[300]);
      }
    }
  }

  function look(mine) {
    const tokens = (document.documentElement.getAttribute('data-dusk') || '').split(/\s+/);
    if (tokens.includes('raw')) return schedule(mine, 100);
    const started = performance.now();
    const { split, picturesIn } = globalThis.DuskEngine.values;
    const found = new Map();
    let changed = false;
    for (const [el, pseudo, style] of window === window.top ? find(mine) : []) {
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
        schedule(mine); // its size says whether it covers the window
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
    // tiles are judged by the colours of the themed page
    const themed = tokens.includes('on');
    const count = mine.tiles.size;
    const more = themed && findTiles(mine);
    if (changed || count !== mine.tiles.size) globalThis.DuskMedia.poke();
    mine.next = performance.now() + (more ? 16 : Math.max(GAP, 25 * (performance.now() - started)));
    if (more || !themed && mine.waits++ < 40) schedule(mine, more ? 0 : GAP);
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
    greys: (el) => !!run && !run.raw && (run.entries.get(el)?.get('box')?.light < 1 || !!run.tiles.get(el)?.grey),
    has: (el) => !!(run?.entries.get(el)?.has('box') || run?.tiles.has(el)),
    // the share of its light a darkened picture still gives
    light: (el) => run?.entries.get(el)?.get('box')?.light ?? run?.tiles.get(el)?.light ?? 1,
    start() {
      const engine = globalThis.DuskEngine;
      if (run || !engine) return;
      const mine = (run = { entries: new Map(), measured: new Map(), queued: false, timer: 0, frame: 0, next: 0,
        tiles: new Map(), verdicts: new Map(), todo: new Set(), changed: new Map(), all: true, rules: 0, roots: 0, selector: '', waits: 0,
        abort: new AbortController(), observer: null, unraw: null, unsubscribe: null });
      const soon = () => run === mine && schedule(mine);
      mine.observer = new MutationObserver((records) => {
        changes(mine, records);
        soon();
      });
      const watch = (node) => mine.observer.observe(node, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
      watch(document);
      mine.observer.observe(document.documentElement, { attributes: true }); // a theme can be any attribute there
      mine.unsubscribe = engine.onElements((nodes) => {
        for (const node of nodes) if (node.nodeType === 11) watch(node);
      });
      engine.settled().then(soon);
      const options = { capture: true, signal: mine.abort.signal };
      document.addEventListener('dusk:cssom', soon, options);
      document.addEventListener('load', soon, options);
      addEventListener('resize', () => {
        mine.all = true; // other rules may apply
        soon();
      }, options);
      mine.unraw = engine.onRaw((raw) => {
        mine.raw = raw;
        for (const own of mine.entries.values()) for (const { animations } of own.values()) for (const a of animations) raw ? a.cancel() : a.play();
        for (const { animations } of mine.tiles.values()) for (const a of animations) raw ? a.cancel() : a.play();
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
      mine.unsubscribe();
      for (const el of [...mine.tiles.keys()]) release(mine, el);
      clearTimeout(mine.timer);
      cancelAnimationFrame(mine.frame);
      for (const own of mine.entries.values()) for (const { animations } of own.values()) for (const a of animations) a.cancel();
    },
  };
})();
