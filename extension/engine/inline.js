// style="" and presentational attributes: nothing on the element changes. Rules keyed on the author's own text
// are generated into Dusk's constructed sheets, so editors never save or send Dusk colours.
(() => {
  const E = globalThis.DuskEngine ||= {};
  if (E.inline) return;
  const V = E.values;
  const Color = globalThis.DuskColor;
  const SVG = 'http://www.w3.org/2000/svg';
  const SELECTOR = '[style],[bgcolor],[background],[color],[text],[link],[bordercolor],[fill],[stroke]';
  const COLORISH = /color|background|border|outline|shadow|fill|stroke|gradient|blend|mask|(?<![\w-])--[\w-]+\s*:\s*(#|(rgb|hsl|hwb|lab|lch|oklab|oklch|light-dark|var)a?\(|[a-z]{3,}\s*(;|!|$))/i;
  // the properties that reach V.plan: its ROLES, and the shorthands of them
  const COLOR_PROPERTY = /^(color|caret(-color)?|background(-color|-image)?|border(-(top|right|bottom|left|block|inline)(-(start|end))?)?(-color)?|(outline|column-rule|text-decoration|text-emphasis|-webkit-text-stroke)(-color)?|(-webkit-)?box-shadow|text-shadow|fill|stroke|-webkit-text-fill-color|scrollbar-color|color-scheme|mix-blend-mode|(-webkit-)?mask(-image)?)$/;
  const NOT_MASK = ':not(mask *, clipPath *)';
  const BACKDROP = 'svg[preserveAspectRatio="none"]'; // stretched to any shape: a surface, not an icon
  const MAX_EXACT = 1500, EXACT_BEFORE_SEGMENTS = 300, VARIANTS = 12, MAX_SEGMENTS = 120;

  let ctx, turned, shared, exact, done, exactKeys, limit, counts, segments, segmentOf, svgs, scratch;

  function start(context) {
    ctx = context;
    turned = new CSSStyleSheet(); // text on boxes that go dark on a surface that stays: turn()
    shared = new CSSStyleSheet(); // attribute and segment rules
    exact = new CSSStyleSheet(); // whole-value rules; after `shared`, so they win
    done = new Set();
    exactKeys = [];
    limit = MAX_EXACT;
    counts = new Map();
    segments = 0;
    segmentOf = new Map(); // a declaration -> [its selector, its rule or null]
    svgs = new WeakMap();
    swatches = new WeakSet();
    asked = new WeakSet();
    measured = 0;
    scratch = document.createElement('div').style;
    return [turned, shared, exact];
  }

  function stop() { ctx = turned = shared = exact = done = exactKeys = counts = segmentOf = svgs = scratch = null; }

  const quote = v => '"' + v.replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\a ').replace(/\r/g, '\\d ').replace(/\f/g, '\\c ') + '"';

  function insert(sheet, css) {
    try { sheet.insertRule(css, sheet.cssRules.length); return true; } catch { return false; }
  }

  // A rule holding text taken from the page (attribute values, custom property names). Its declarations are set one by
  // one through the CSSOM, which cannot end a declaration: nothing in them can become a rule. (Selectors are safe as
  // long as page text in them is quoted.) `declarations`: [property, value, priority]
  function declare(sheet, selector, declarations, layered) {
    const at = sheet.cssRules.length;
    if (!insert(sheet, layered ? `@layer dusk-base { ${selector} {} }` : `${selector} {}`)) return false;
    const rule = layered ? sheet.cssRules[at].cssRules[0] : sheet.cssRules[at];
    for (const [property, value, priority] of declarations) rule.style.setProperty(property, value, priority);
    return true;
  }

  // ---- entry points --------------------------------------------------------
  // roots: elements or shadow roots whose whole subtree should be looked at
  function add(roots) { process(within(roots)); }

  function within(roots) {
    const list = [];
    for (const root of roots) {
      if (root.nodeType === 1 && root.matches(SELECTOR)) list.push(root);
      for (const el of root.querySelectorAll(SELECTOR)) list.push(el);
    }
    return list;
  }

  // What needs the layout, asked while it is still clean: once Dusk has written its rules, the first question makes
  // Chrome restyle and lay out the whole page, and all that again for the rules that come after.
  function measure(roots) {
    if (!shared) return;
    for (const el of within(roots)) {
      try {
        if (el.namespaceURI === SVG) infoFor(el, true);
        else if (el.style?.length) noteSwatch(el);
      } catch { /* as in process() */ }
    }
  }

  function process(list) {
    if (!list.length || !shared) return;
    ctx.refresh();
    const found = new Set();
    // all layout reads first: inserting rules invalidates style
    for (const el of list) if (el.namespaceURI === SVG) infoFor(el);
    for (const el of list) {
      // a form's `style` is its control of that name, where it has one
      try {
        if (!el.style?.length) continue;
        define(el.style, found);
        noteSwatch(el);
      } catch { /* as below */ }
    }
    for (const el of list) {
      try { one(el); } catch { /* one odd element must not stop the pass */ }
    }
    if (found.size) E.sheets.retry([...found]);
  }

  // custom properties set in style attributes, which stylesheets may be painting with
  function define(style, found) {
    for (let i = 0; i < style.length; i++) {
      const name = style[i];
      if (!name.startsWith('--')) continue;
      const value = style.getPropertyValue(name).trim();
      if (!V.colourful(value)) continue;
      const known = ctx.version;
      ctx.define(name, value);
      if (ctx.version !== known) found.add(name);
    }
  }

  // Text colour for a yellow surface, and for links on it the light scheme's own blue. Weaker than any page rule, and
  // inert where the surface went dark after all.
  function ink(selector, value, conditions = []) {
    if (!shared) return false;
    const link = Color.follow('LinkText', '#00e');
    let css = value === null ? `:where(${selector}) { --dusk-l: 0; --dusk-d: 1; }` : `:where(${selector}) { color: ${value}; } :where(${selector}) :where(a:link) { color: ${link}; }`;
    for (const condition of conditions) css = `${condition} { ${css} }`;
    css = `@layer dusk-base { ${css} }`;
    if (done.has(css)) return true;
    if (!insert(shared, css)) return false;
    done.add(css);
    return true;
  }

  // Text on boxes that go dark on a surface that stays (sheets.js, turn). In no layer, and in a sheet without
  // any: when a sheet that has layers gets another rule, Chrome restyles every element of the page.
  function turn(css) {
    if (turned) insert(turned, `@container style(--dusk-l: 0) { ${css} }`);
  }

  function one(el) {
    const svg = el.namespaceURI === SVG;
    if (el.hasAttribute('style')) fromStyle(el, svg);
    if (svg) {
      if (el.hasAttribute('fill')) fromPaint(el, 'fill');
      if (el.hasAttribute('stroke')) fromPaint(el, 'stroke');
      return;
    }
    if (el.hasAttribute('bgcolor')) legacy(el, 'bgcolor', '', '', 'background-color', 'bg');
    if (el.hasAttribute('background')) texture(el);
    if (el.hasAttribute('bordercolor')) legacy(el, 'bordercolor', '', '', 'border-color', 'border');
    if (el.localName === 'font' && el.hasAttribute('color')) legacy(el, 'color', 'font', '', 'color', 'text');
    if (el.localName === 'body') {
      if (el.hasAttribute('text')) legacy(el, 'text', 'body', '', 'color', 'text');
      if (el.hasAttribute('link')) legacy(el, 'link', 'body', ' a:link', 'color', 'text');
    }
  }

  function legacy(el, attr, tag, suffix, prop, role) {
    const value = el.getAttribute(attr);
    const selector = `${tag}[${attr}=${quote(value)}]${suffix}`;
    if (done.has(selector)) return;
    done.add(selector);
    const color = Color.parse(value) || Color.parse('#' + value);
    if (!color || !color.a) return;
    const stays = role === 'bg' && V.kindOf(color) === 'kept';
    // yellow and amber cells keep their colour and get dark ink
    if (role === 'bg' && Color.isVividLight(color)) {
      insert(shared, `@layer dusk-base { ${selector} { color: ${Color.INK}; --dusk-l: 0; --dusk-d: 1; } }`);
      return;
    }
    const original = Color.format(color);
    const mapped = Color.format(Color.mapRgb(color, role));
    const kept = mapped === original || stays;
    const surface = role === 'bg' ? `--dusk-l: ${kept ? 0 : 1}; --dusk-d: ${kept ? 1 : 0}; --dusk-bg: ${original}; ` : '';
    const colour = (kept ? '' : `${prop}: ${role === 'bg' ? mapped : Color.follow(mapped, original)};`) +
      (prop === 'color' ? ` --dusk-o: ${original};` : '');
    if (surface || colour) insert(shared, `@layer dusk-base { ${selector} { ${surface}${colour} } }`);
  }

  // <body background="...">: a tiled paper texture, usually pale. Multiplied with the dark canvas it stays a texture.
  function texture(el) {
    const selector = `[background=${quote(el.getAttribute('background'))}]`;
    if (done.has(selector)) return;
    done.add(selector);
    insert(shared, `@layer dusk-base { ${selector} { background-blend-mode: multiply; } ` +
      `${selector}:not([bgcolor]) { background-color: ${Color.CANVAS}; --dusk-bg: transparent; } }`);
  }

  // ---- style="" ------------------------------------------------------------
  // A small empty box whose colour is given on the element itself shows that colour: a product's, a legend's, a
  // palette's. A white or grey one is so only among others of its kind (it could be a placeholder, or a knob).
  const SWATCH = { least: 13, most: 64 }, MAX_MEASURED = 300;
  let swatches = new WeakSet(), asked = new WeakSet(), measured = 0;

  function noteSwatch(el) {
    if (asked.delete(el)) return; // by measure(), just now; the next time it may have another size
    if (measured >= MAX_MEASURED || el.firstElementChild || el.namespaceURI === SVG || !el.style.backgroundColor) return;
    const color = Color.parse(el.style.backgroundColor);
    if (!color || color.a < 1 || el.textContent.trim() || done.has(el.getAttribute('style'))) return;
    const [, a, b] = Color.toOk(color);
    if (Math.hypot(a, b) < .02 && !isOneOfMany(el)) return;
    measured++;
    asked.add(el);
    const { width, height } = el.getBoundingClientRect();
    const within = v => v >= SWATCH.least && v <= SWATCH.most;
    if (within(width) && within(height) && width <= 3 * height && height <= 3 * width) swatches.add(el);
  }

  function isOneOfMany(el) {
    let up = el.parentElement;
    for (let i = 0; up && i < 3; i++, up = up.parentElement) {
      const others = [...up.querySelectorAll(`${el.localName}[style*="background"]`)].slice(0, 20);
      if (new Set(others.filter(o => !o.firstElementChild).map(o => o.style.backgroundColor)).size >= 3) return true;
    }
    return false;
  }

  const BACKGROUND = /^background(-color|-image)?$/;
  const isLight = value => {
    const color = Color.parse(value);
    return !!color && color.a >= .9 && Color.toOk(color)[0] > .6;
  };

  function changes(style, element) {
    const info = V.analyse(style, null);
    const variables = V.companions(info.vars, ctx, true).map(op => [...op.slice(0, 2), '', '']);
    if (!info.speaks) return variables;
    info.flags.element = element;
    info.flags.base = () => element.baseURI;
    const ops = V.plan(info, ctx);
    const { textClip, shape, strip, tiny, mask, blend } = info.flags;
    // what these mean for one declaration depends on the others: the block is planned whole
    const whole = textClip || shape || strip || tiny || mask || blend;
    if (info.ink) ops.push(['color', info.ink, '', '', null]);
    // an inline !important cannot be beaten (the flags are Dusk's own, whatever their priority)
    const changed = ops.filter(([p, v, priority, original]) => v !== original && (!priority || p.startsWith('--')));
    // so a light background declared that way stays, and what is on it stays as designed
    if (ops.some(([p, , priority, original]) => priority && BACKGROUND.test(p) && isLight(original))) {
      const kept = changed.filter(([p]) => !BACKGROUND.test(p) && p !== '--dusk-l' && p !== '--dusk-d' && p !== 'color');
      const own = ops.some(([p]) => p === 'color');
      const out = [...kept, ...variables, ...own ? [] : [['color', Color.INK, '', '', null]]];
      out.stays = true;
      out.whole = whole;
      return out;
    }
    const out = [...changed, ...variables];
    out.whole = whole;
    return out;
  }

  // Flags of a box that stays because of an inline !important. A page rule's own !important background declares the
  // flags of a dark surface beside itself; only an !important in a layer outranks an !important outside one.
  const pin = (sheet, selector) => insert(sheet, `@layer dusk-base { ${selector} { --dusk-l: 0 !important; --dusk-d: 1 !important; } }`);

  // ink added to a vivid surface is not the author's: it stays weak, so that the page's own colour rules beat it
  const weighted = ops => ops.map(([p, v, , , source]) => [p, v, source === null ? '' : 'important']);

  // Text declared !important in a style attribute cannot be recoloured, but what paints the glyphs can be lifted
  // from whatever that colour is.
  function liftImportant(el, text) {
    if (el.style.getPropertyPriority('color') !== 'important' || el.style.getPropertyValue('-webkit-text-fill-color')) return;
    const color = Color.parse(el.style.color);
    if (!color || !color.a || Color.format(Color.mapRgb(color, 'text')) === Color.format(color)) return;
    const fill = Color.follow(Color.wrap('currentcolor', 'text'), 'currentcolor');
    const paint = `-webkit-text-fill-color: ${fill}; text-decoration-color: ${fill};`;
    const self = `[style=${quote(text)}]`;
    insert(shared, `:where(${self} *) { ${paint} }`);
    insert(shared, `:where(${self}) { ${paint.replace(/;/g, ' !important;')} }`);
  }

  function fromStyle(el, svg) {
    const text = el.getAttribute('style');
    if (!COLORISH.test(text) || done.has(text)) return;
    done.add(text);
    liftImportant(el, text);
    let ops = changes(el.style, el);
    const swatch = swatches.has(el);
    if (swatch) ops = ops.filter(([p]) => !BACKGROUND.test(p));
    const { stays, whole } = ops;
    // inside masks and clip paths a colour is an instruction (keep, cut out), not something seen
    if (svg && (infoFor(el).mode === 'art' || el.closest('mask, clipPath'))) ops = ops.filter(([p]) => p !== 'fill' && p !== 'stroke');
    if (stays) pin(shared, `:where([style=${quote(text)}])`);
    if (!ops.length) return;

    const parts = V.split(text, ';').filter(s => {
      const name = s.slice(0, s.indexOf(':')).trim();
      if (!name.startsWith('--')) return COLOR_PROPERTY.test(name.toLowerCase());
      return ops.some(([p]) => p.startsWith('--dusk-') && p.endsWith(name.slice(1)));
    });
    for (const part of parts) counts.set(part, (counts.get(part) || 0) + 1);
    // many different values repeating the same few colour declarations (positions, sizes): match those instead. A
    // block planned whole does so only once rules pile up, as under an animation.
    const varying = parts.length &&
      (exactKeys.length >= EXACT_BEFORE_SEGMENTS || !whole && parts.every(p => counts.get(p) > VARIANTS));
    if (varying && !swatch && segmentRules(el, parts)) return;

    if (declare(exact, `:where([style=${quote(text)}])`, weighted(ops))) {
      exactKeys.push(text); // one key per rule of `exact`, in order
      if (exactKeys.length > limit) sweep();
    } else done.delete(text);
  }

  // Plans these style attributes again (more is known about the pictures they name) and rewrites the rules they have.
  function redo(elements) {
    if (!shared) return;
    const texts = new Map(elements.map(el => [el.getAttribute('style'), el]));
    const at = new Map(exactKeys.map((text, i) => [text, i]));
    const rewrite = (rule, ops) => {
      rule.style.cssText = '';
      for (const op of weighted(ops)) rule.style.setProperty(...op);
    };
    const parts = new Set();
    for (const [text, el] of texts) {
      if (!text || !done.has(text)) continue;
      let known = false;
      for (const part of V.split(text, ';')) {
        if (!segmentOf.has(part)) continue;
        known = true;
        if (parts.has(part) || !part.includes('url(')) continue;
        parts.add(part);
        const segment = segmentOf.get(part);
        scratch.cssText = part;
        const ops = changes(scratch, el);
        if (segment[1]) rewrite(segment[1], ops);
        else if (ops.length && declare(shared, segment[0], weighted(ops))) segment[1] = shared.cssRules[shared.cssRules.length - 1];
      }
      if (at.has(text)) rewrite(exact.cssRules[at.get(text)], changes(el.style, el));
      else if (!known) {
        done.delete(text);
        fromStyle(el, false);
      }
    }
  }

  // Animated values pile up: forget the rules whose value no element carries any more. The limit moves up where they
  // are all in use, so that a page with that many styles keeps every one and is not swept again and again.
  function sweep() {
    const carried = new Set();
    for (const root of E.roots()) {
      for (const el of root.querySelectorAll('[style]')) carried.add(el.getAttribute('style'));
    }
    for (let i = exactKeys.length - 1; i >= 0; i--) {
      if (carried.has(exactKeys[i])) continue;
      exact.deleteRule(i);
      done.delete(exactKeys[i]);
      exactKeys.splice(i, 1);
    }
    limit = Math.max(MAX_EXACT, Math.ceil(exactKeys.length * 1.5));
  }

  // one rule per colour declaration, matched at declaration boundaries. false = cannot cover this element
  function segmentRules(el, parts) {
    for (const part of parts) {
      const key = 'seg:' + part;
      const s = quote(part);
      const selector = `:where([style=${s}], [style^=${quote(part + ';')}], [style$=${quote('; ' + part)}], ` +
        `[style$=${quote(';' + part)}], [style*=${quote('; ' + part + ';')}], [style*=${quote(';' + part + ';')}])`;
      if (!done.has(key)) {
        if (segments >= MAX_SEGMENTS) return false;
        scratch.cssText = part;
        const ops = changes(scratch, el);
        if (ops.stays) pin(shared, selector);
        if (ops.length && !declare(shared, selector, weighted(ops))) return false;
        segmentOf.set(part, [selector, ops.length ? shared.cssRules[shared.cssRules.length - 1] : null]);
        done.add(key);
        segments++;
      }
      if (!el.matches(selector)) return false;
    }
    return true;
  }

  // ---- SVG fill / stroke ---------------------------------------------------
  // icons and logos are lifted like text, charts adapt, illustrations are left as drawn
  // A dark plate that is the ground under white marks (a store badge, a logo) reads on any page as drawn. A neutral one
  // has to be wide: a square one is an icon's own shape.
  // (cheap tests first: asking for a shape's box makes Chrome lay the page out)
  function hasOwnGround(svg) {
    const view = svg.viewBox.baseVal;
    const width = view?.width || parseFloat(svg.getAttribute('width')), height = view?.height || parseFloat(svg.getAttribute('height'));
    if (!(width >= height)) return false;
    const ground = [...svg.querySelectorAll('rect, path, polygon')].find(n => !n.closest('defs, mask, clipPath, symbol'));
    const color = ground && Color.parse(ground.getAttribute('fill') || '');
    if (!color || color.a < .9) return false;
    const [L, a, b] = Color.toOk(color);
    if (L >= .5 || Math.hypot(a, b) < .06 && width < 2 * height) return false;
    const box = ground.getBBox();
    return box.width >= .85 * width && box.height >= .85 * height &&
      [[.08, .5], [.92, .5], [.5, .1], [.5, .9]].every(([x, y]) =>
        ground.isPointInFill(new DOMPoint(box.x + box.width * x, box.y + box.height * y)));
  }

  // `early`: Dusk's rules are not in yet
  function infoFor(el, early) {
    const symbol = el.closest('symbol');
    let svg = el.closest('svg');
    while (svg?.parentElement?.closest('svg')) svg = svg.parentElement.closest('svg');
    if (symbol) return { mode: 'icon', scope: null, dark: null };
    if (!svg) return { mode: 'art', scope: 'svg', dark: null };
    let info = svgs.get(svg);
    if (info) return info;
    if (early && asked.has(svg)) return;

    const painted = [svg, ...[...svg.querySelectorAll('[fill],[stroke]')].slice(0, 200)];
    const distinct = new Set();
    let dark = null, mono = true, white = false;
    for (const node of painted) {
      for (const attr of ['fill', 'stroke']) {
        const value = node.getAttribute(attr);
        const color = value && Color.parse(value);
        if (!color || !color.a) continue;
        const [L, a, b] = Color.toOk(color);
        const neutral = Math.hypot(a, b) < .06;
        distinct.add(value);
        if (neutral && L < .5) dark = { attr, value };
        if (neutral && L > .85) white = true;
        if (!neutral || L >= .6) mono = false;
      }
    }
    // black ink given by the text colour, over white parts
    if (white && !dark && ['fill', 'stroke'].some(attr => {
      const node = painted.find(n => /^currentcolor$/i.test(n.getAttribute(attr)));
      if (node) dark = { attr, value: node.getAttribute(attr) };
      return node;
    })) {
      const style = getComputedStyle(svg);
      const ink = Color.parse(early ? style.color : style.getPropertyValue('--dusk-o'));
      if (!ink || Color.toOk(ink)[0] > .5) {
        // behind the veil Chrome's own colours are light: only a dark one is sure to be the page's. Asked again later
        if (early) return void asked.add(svg);
        dark = null;
      }
    }
    let mode = svg.querySelector('text') ? 'chart' : mono || distinct.size <= 1 ? 'icon' : null;
    if (!mode) {
      // only now does size decide: from the attributes when they are plain numbers, asking layout costs much more
      let width = +svg.getAttribute('width'), height = +svg.getAttribute('height');
      if (!(width > 0 && width <= 360 && height > 0 && height <= 80)) ({ width, height } = svg.getBoundingClientRect());
      mode = height <= 80 && width <= 360 ? 'icon' : 'art';
      if (mode === 'icon' && white && hasOwnGround(svg)) mode = 'art';
    }
    const viewBox = svg.getAttribute('viewBox'), cls = svg.getAttribute('class'), w = svg.getAttribute('width');
    const scope = viewBox ? `svg[viewBox=${quote(viewBox)}]` : cls ? `svg[class=${quote(cls)}]` : w ? `svg[width=${quote(w)}]` : 'svg';
    svgs.set(svg, info = { mode, scope, dark });
    return info;
  }

  function fromPaint(el, attr) {
    const value = el.getAttribute(attr);
    const color = Color.parse(value);
    if (!color) { if (value.startsWith('var(')) fromVariable(el, attr, value); return; }
    if (!color.a) return;
    const info = infoFor(el);
    const [L, a, b] = Color.toOk(color);
    const neutral = Math.hypot(a, b) < .06;
    const test = `[${attr}=${quote(value)}]`;

    let role = null, guard = '';
    const lettering = el.closest('text') || el.localName === 'g' && el.querySelector('text') && L < .85;
    if (el.closest('mask, clipPath')) return;
    else if (attr === 'fill' && !lettering && el.closest(BACKDROP)) return backdrop(value, color);
    else if (lettering) role = 'text';
    else if (info.mode === 'art') return;
    else if (neutral && info.mode === 'chart' && (attr === 'stroke' || L > .75)) {
      role = attr === 'stroke' ? 'border' : 'bg';
      guard = ':has(text)';
    } else if (neutral && L > .85) {
      // white detail inside a dark shape: swap it along with the shape
      if (!info.dark) return;
      role = 'bg';
      guard = `:has([${info.dark.attr}=${quote(info.dark.value)}])`;
    } else if (L < (neutral ? .65 : .5)) role = 'paint';
    if (!role) return;

    const mapped = Color.format(Color.mapRgb(color, role));
    if (mapped === Color.format(color)) return;
    let selector;
    if (lettering) selector = `:is(text${test}, tspan${test}, textPath${test}, text ${test}, g${test}:has(text))${NOT_MASK}`;
    else if (!info.scope) selector = `${test}${NOT_MASK}`;
    else selector = `${info.scope}${guard}${test}, ${info.scope}${guard} ${test}${NOT_MASK}`;
    if (done.has(selector)) return;
    done.add(selector);
    insert(shared, `@layer dusk-base { ${selector} { ${attr}: ${Color.follow(mapped, Color.format(color))}; } }`);
  }

  function backdrop(value, color) {
    const test = `[fill=${quote(value)}]`;
    const selector = `${BACKDROP}${test}, ${BACKDROP} ${test}${NOT_MASK}`;
    const mapped = Color.format(Color.mapRgb(color, 'bg'));
    if (done.has(selector) || mapped === Color.format(color)) return;
    done.add(selector);
    declare(shared, selector, [['fill', Color.follow(mapped, Color.format(color))]], true);
  }

  // fill="var(--x)": the colour is only known to CSS, so wrap it like any other var() use
  function fromVariable(el, attr, value) {
    const selector = `[${attr}=${quote(value)}]${NOT_MASK}`;
    // a paint is a colour unless the variable says it is a paint server; no computed read for this
    const name = /^var\(\s*(--[^\s,)]+)/.exec(value)?.[1];
    const stretched = attr === 'fill' && !!el.closest(BACKDROP);
    if (done.has(selector) || !stretched && infoFor(el).mode === 'art' || ctx.peek(name).startsWith('url(')) return;
    done.add(selector);
    ctx.fixed = true;
    // a pale rectangle is a panel with marks on it
    const color = el.localName === 'rect' && attr === 'fill' && Color.parse(ctx.substitute(value));
    const [L, a, b] = color ? Color.toOk(color) : [0, 0, 0];
    const paint = V.recolour(value, L > .85 && Math.hypot(a, b) < .06 ? 'bg' : 'paint', ctx);
    if (paint === null) return; // not a colour after all
    declare(shared, selector, [[attr, Color.follow(paint, value)]], true);
    if (stretched) declare(shared, `${BACKDROP} ${selector}`, [['fill', Color.follow(V.recolour(value, 'bg', ctx), value)]], true);
  }

  E.inline = {
    SELECTOR, start, measure, add, process, stop, ink, turn, redo,
    count: () => shared ? shared.cssRules.length + exact.cssRules.length : 0,
  };
})();
