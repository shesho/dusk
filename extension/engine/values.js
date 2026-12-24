// Declaration-level mapping: which properties carry colour, how to find the colours inside a value,
// and what to do with shorthands that Chrome cannot split because they contain var().
(() => {
  const E = globalThis.DuskEngine ||= {};
  if (E.values) return;
  const Color = globalThis.DuskColor;

  const ROLES = new Map(Object.entries({
    'color': 'text', '-webkit-text-fill-color': 'text', 'caret-color': 'text', '-webkit-text-stroke-color': 'text',
    'text-decoration-color': 'text', 'text-emphasis-color': 'text', 'fill': 'paint', 'stroke': 'paint',
    'background-color': 'bg', 'background-image': 'gradient',
    'border-top-color': 'border', 'border-right-color': 'border', 'border-bottom-color': 'border', 'border-left-color': 'border',
    'border-block-start-color': 'border', 'border-block-end-color': 'border',
    'border-inline-start-color': 'border', 'border-inline-end-color': 'border',
    'outline-color': 'border', 'column-rule-color': 'border',
    'box-shadow': 'box', '-webkit-box-shadow': 'box', 'text-shadow': 'textShadow',
    'scrollbar-color': 'scrollbar', 'color-scheme': 'scheme', 'mix-blend-mode': 'blend',
  }));

  // ---- tokenizing ----------------------------------------------------------
  // split at top level on `sep` (',' ';') or on whitespace (sep ' '), respecting parentheses and quotes
  function split(value, sep) {
    const out = [];
    let depth = 0, quote = '', start = 0;
    for (let i = 0; i < value.length; i++) {
      const c = value[i];
      if (c === '\\') i++;
      else if (quote) { if (c === quote) quote = ''; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === '(') depth++;
      else if (c === ')') depth--;
      else if (!depth && (sep === ' ' ? c <= ' ' : c === sep)) {
        out.push(value.slice(start, i));
        start = i + 1;
      }
    }
    out.push(value.slice(start));
    return sep === ' ' ? out.filter(Boolean) : out.map(s => s.trim());
  }

  function declarations(cssText) {
    const out = [];
    for (const part of split(cssText, ';')) {
      const i = part.indexOf(':');
      if (i < 0) continue;
      let value = part.slice(i + 1).trim();
      const important = /!\s*important$/i.test(value);
      if (important) value = value.replace(/\s*!\s*important$/i, '');
      const name = part.slice(0, i).trim();
      out.push([name.startsWith('--') ? name : name.toLowerCase(), value, important]);
    }
    return out;
  }

  // ---- custom properties ---------------------------------------------------
  const COLOR_FN = /^(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark|contrast-color)\(/i;
  const WIDE = /^(inherit|initial|unset|revert|revert-layer)$/i;
  const GRADIENT = /^(-webkit-)?(repeating-)?(linear|radial|conic)-gradient\(/i;
  const NOTHING = /^(transparent|none|inherit|initial|unset|revert|revert-layer)$/i;
  const MAX_SUBSTITUTED = 4000;
  const VAR = /var\(\s*(--[^\s,()]+)\s*(?:,((?:[^()]|\([^()]*\))*))?\)/g;

  const DEEP = 100; // variables named by variables, one after the other: design systems go through a dozen

  // [[--name, value]...] when the text is nothing but var()s with a fallback, side by side
  function abreast(text) {
    if (!/^var\(/i.test(text) || !/\)\s*var\(/i.test(text)) return null;
    const out = [], next = /\s*var\(\s*(--[^\s,()]+)\s*,/iy;
    for (let at = 0; at < text.length;) {
      next.lastIndex = at;
      const m = next.exec(text);
      if (!m) return null;
      const from = next.lastIndex;
      let depth = 1, i = from;
      for (; i < text.length && depth; i++) depth += text[i] === '(' ? 1 : text[i] === ')' ? -1 : 0;
      if (depth) return null;
      out.push([m[1], text.slice(from, i - 1).trim()]);
      at = i;
    }
    return out.length > 1 ? out : null;
  }

  const isNearBlack = (L, C) => L < .27 && C < .08;

  // lightness and chroma
  function lc(color) {
    const [L, a, b] = Color.toOk(color);
    return [L, Math.hypot(a, b)];
  }

  // The opaque colours of the gradients in an image list, when they fill their box: transparent stops may only cut
  // small notches. A gradient drawing an underline or a highlighter stripe is no surface: none.
  function stopsOf(value, ctx) {
    const out = [];
    for (const layer of split(value, ',')) {
      if (!GRADIENT.test(layer)) continue;
      for (const arg of split(layer.slice(layer.indexOf('(') + 1, layer.lastIndexOf(')')), ',')) {
        const tokens = split(arg, ' ');
        const color = tokens.map(t => ctx.literal(t)).find(Boolean);
        if (!color) continue;
        if (color.a >= .9) out.push(color);
        else if (!tokens.some(t => t.endsWith('px') && parseFloat(t) <= 32)) return [];
      }
    }
    return out;
  }

  function createContext() {
    const defs = new Map(); // --name -> Set of declared values
    let computed = null, version = 0;
    const known = new Map(), read = new Map(); // verdicts; computed values
    const OPEN = Symbol('being judged');
    const origins = new Map(); // --name -> origin(), until a variable is declared anew
    const factsBy = new Map(); // --name -> facts(), likewise

    let trail = [], looped = false; // what one verdict has gone through
    const first = name => {
      for (const value of defs.get(name) || []) if (value && !WIDE.test(value)) return value;
      return '';
    };
    const pick = value => {
      for (let i = 0, either; i < DEEP && (either = ctx.choices(value)); i++) value = either[0][1];
      return value;
    };

    const ctx = {
      get version() { return version; },
      surfaceVars: new Set(), // custom properties that backgrounds are painted with
      unsure: false, // the last plan met a var() it could not tell the meaning of
      splitMask: false, // an icon mask is declared apart from the colour it cuts out
      inks: new Map(), // class, id or tag -> subjects of the rules that make a box ink (a mask, a tiny size)
      inkVersion: 0,
      // `var(--light, #fff)var(--dark, #000)`, one colour out of several: all but one of the variables are empty at a
      // time, and the one that is `initial` lets its fallback through (what Lightning CSS makes of light-dark()).
      // -> [[--name, value]...] or null. With a space between them they may be two values: one has to be such a switch.
      choices(value) {
        const parts = abreast(value);
        if (!parts || !parts.every(([, one]) => one)) return null;
        return !/\)\s+var\(/i.test(value) ||
          parts.some(([name]) => defs.has(name) && [...defs.get(name)].every(v => !v || WIDE.test(v))) ? parts : null;
      },
      // the same switches, letting through what `say` makes of each value
      each: (choices, say) => choices.map(([name, one]) => `var(${name}, ${say(one)})`).join(''),
      // a value with every var() replaced by the first thing declared for it, to see what kind of colour it makes.
      // '' where it grows past anything a colour could be: variables that hold themselves, or each other many times
      // over, would otherwise multiply without end.
      substitute(value) {
        for (let i = 0; i < 12 && value.includes('var('); i++) {
          value = pick(value);
          let size = value.length;
          value = value.replace(VAR, (all, name, fallback) => {
            if (size > MAX_SUBSTITUTED) return '';
            const stands = pick(first(name) || fallback?.trim() || '1');
            size += stands.length - all.length;
            return stands;
          });
          if (size > MAX_SUBSTITUTED) return '';
        }
        return value;
      },
      // could this value be an image?
      mayShow(value, depth = 0) {
        if (value.includes('url(')) return true;
        if (depth > 3) return false;
        for (const [, name] of value.matchAll(VAR)) {
          for (const stands of defs.get(name) || []) if (ctx.mayShow(stands, depth + 1)) return true;
        }
        return false;
      },
      sensed: new Map(), // variable -> what may() went by, for rules planned before all its declarations were known
      // Could this value be (`fact`) a yellow, a near-black, a faint dark tint or a gradient somewhere? Where nobody has
      // declared its variable yet, the answer may change: resensed() tells. A copy, written once, has to allow for it.
      may(value, fact) {
        const choices = ctx.choices(value);
        if (choices) return choices.map(([, one]) => ctx.may(one, fact)).includes(true);
        const parts = lone(value);
        if (!parts) return !!factsOf(value)[fact];
        const known = facts(parts[0]);
        ctx.sensed.set(parts[0], known.key);
        return known[fact] || !known.count && ctx.fixed && fact !== 'image' || !!parts[1] && ctx.may(parts[1], fact);
      },
      resensed() {
        const out = [];
        for (const [name, key] of ctx.sensed) if (facts(name).key !== key) out.push(name);
        for (const name of out) ctx.sensed.delete(name);
        return out;
      },
      imageVars: new Set(), // variables that hold a gradient somewhere and that backgrounds are painted with
      // The picture part of a background that is one variable, a gradient in some places and at most a colour in others:
      // the block that declares the variable says it, mapped, in --dusk-g-name (companions()). '' where that will not do.
      imageOf(value) {
        const parts = lone(value);
        if (!parts || !ctx.may(value, 'image')) return '';
        const [name, fallback] = parts;
        if (!facts(name).plain) return '';
        let other = 'none';
        if (fallback && lone(fallback)) other = ctx.imageOf(fallback) || 'none';
        else if (fallback && split(fallback, ',').every(one => GRADIENT.test(one))) other = mapImages(fallback, 'bg', ctx);
        else if (fallback && !Color.parse(fallback) && !COLOR_FN.test(fallback) && fallback !== 'none') return '';
        ctx.imageVars.add(name);
        return `var(--dusk-g${name.slice(1)}, ${other})`;
      },
      single: name => (defs.get(name)?.size || 0) < 2,
      define(name, value) {
        let set = defs.get(name);
        if (!set) defs.set(name, set = new Set());
        value = value.trim();
        if (set.has(value) || set.size > 40) return;
        set.add(value);
        if (value.includes('light-dark(')) ctx.adaptive = true;
        read.delete(name);
        version++;
        known.clear();
        origins.clear();
        factsBy.clear();
      },
      // call once before a batch of reads. Computed values are kept until their variable is declared anew: reading
      // them again between writes would recalculate style
      refresh() { known.clear(); },
      computed(name) {
        let value = read.get(name);
        if (value === undefined) {
          computed ||= getComputedStyle(document.documentElement);
          read.set(name, value = computed.getPropertyValue(name).trim());
        }
        return value;
      },
      // the value a lone var(--name) stands for, if there is no doubt about it
      // same, from declarations alone (no style recalc)
      peek(name) {
        const set = defs.get(name);
        return set && set.size === 1 ? set.values().next().value : '';
      },
      // the text a value surely stands for, following var() and its fallback; '' when in doubt
      follow(value) {
        for (let i = 0; i < 4 && value; i++) {
          const parts = lone(value);
          if (!parts) return value;
          const [name, fallback] = parts;
          value = defs.get(name)?.size ? ctx.peek(name) : ctx.computed(name) || fallback;
        }
        return '';
      },
      literal: value => Color.parse(ctx.follow(value)),
      // the colour a surface paints: a plain colour, or a gradient of yellows and ambers. Transparent stops (notches,
      // fades) do not count, and a corner may be a shade darker.
      surface(value) {
        const text = ctx.follow(value);
        if (!GRADIENT.test(text)) return Color.parse(text);
        const stops = stopsOf(text, ctx);
        const vivid = stops.every(c => { const [L, C] = lc(c); return L > .6 && C > .1; });
        // (no stops is vacuously vivid, and has no yellow one to find)
        return vivid && stops.find(Color.isVividLight) || null;
      },
      adaptive: false, // a variable of the page holds light-dark()
      fixed: false, // what is being planned cannot be planned again
      nativeVars: new Set(), // variables that hold light-dark() in one place and a plain colour in another
      told: new Map(), // value -> its origin when share() was asked, on a page that has light-dark()
      // Who chose a colour for dark: 'page' (it is light-dark(), which computes its dark half under Dusk's color-scheme),
      // 'dusk' (it has to be mapped), 'both' (depends on where the variable is declared), '' (nobody has declared it yet)
      origin(value, depth = 0) {
        if (value.includes('light-dark(')) return alike(value) ? 'dusk' : 'page';
        if (!value.includes('var(') || depth > DEEP) return 'dusk';
        const choices = ctx.choices(value);
        if (choices) return joint(choices.map(([, one]) => ctx.origin(one, depth + 1)));
        const parts = lone(value);
        if (!parts) {
          const names = [...value.matchAll(/var\(\s*(--[^\s,()]+)/g)].map(m => nameOrigin(m[1], depth));
          return joint(names);
        }
        // (declared somewhere is not declared everywhere: the fallback may be what shows)
        return joint([nameOrigin(parts[0], depth), parts[1] ? ctx.origin(parts[1], depth + 1) : '']);
      },
      // How much of the colour as written to keep, 0 to 1, as CSS: where only the cascade knows which declaration of a
      // variable applies, that declaration says so itself, in --dusk-n-name (companions()).
      share(value) {
        const origin = ctx.origin(value);
        if (ctx.adaptive) ctx.told.set(value, origin);
        if (origin === 'page') return '1';
        const parts = lone(value);
        const open = ctx.fixed && !!parts && !nameOrigin(parts[0], 0); // it may yet turn out to be a pair
        if (!open && (origin === 'dusk' || !origin && !ctx.fixed && !ctx.adaptive)) return '0';
        const choices = ctx.choices(value);
        if (choices) return ctx.each(choices, ctx.share);
        const names = [...value.matchAll(/var\(\s*(--[^\s,()]+)/g)].map(m => m[1]);
        const name = parts ? parts[0] : names.find(n => nameOrigin(n, 0) !== 'dusk');
        ctx.nativeVars.add(name);
        return `var(--dusk-n${name.slice(1)}, ${parts?.[1] ? ctx.share(parts[1]) : 0})`;
      },
      // the values whose origin is no longer what share() went by
      retold() {
        const out = [];
        for (const [value, origin] of ctx.told) if (ctx.origin(value) !== origin) out.push(value);
        for (const value of out) ctx.told.delete(value);
        return out;
      },
      // what a value the page chose for dark comes to, or null
      darkHalf(value) {
        const both = halves(value);
        return both && !alike(value) ? both[1] : null;
      },
      lifted: new Map(), // absolute URL of an icon -> the same picture with its dark ink lifted (surfaces/sprites.js)
      branded: new Set(), // selectors of vivid components kept as designed
      resolve(name) {
        // declarations first: a computed read forces a style recalculation
        return ctx.peek(name) || ctx.computed(name);
      },
      missing: null, // a Set gathers the values asked about whose variables nobody has declared yet
      isColor(value) {
        const result = verdict(value);
        if (result === null) ctx.missing?.add(value);
        return result === true;
      },
      // has one of these turned out to be something to rewrite?
      found: values => [...values].some(value => verdict(value)), // (true or 'image')
    };
    // true: a colour wherever it says anything about colour; 'image': a picture; false: something else, or both in a way
    // that cannot be told apart; null: not declared. A variable that is a picture in one place and a colour in another
    // counts as a colour: what is made of it is void where it holds the picture.
    function verdict(value, depth = 0) {
      if (!depth) { trail = []; looped = false; }
      const result = judge(value.trim(), depth);
      // variables that name each other: only the one asked about has been seen from all sides
      if (!depth && looped) for (const name of trail) if (known.get(name) === null || known.get(name) === 'image') known.delete(name);
      return result;
    }
    function judge(value, depth) {
      if (!value) return false;
      if (depth > DEEP) return null;
      if (Color.parse(value) || COLOR_FN.test(value) || /^currentcolor$/i.test(value)) return true;
      if (split(value, ',').every(one => GRADIENT.test(one) || /^url\([^)]*\)$/i.test(one))) return 'image';
      const choices = ctx.choices(value);
      if (choices) return summed(choices.map(([, one]) => verdict(one, depth + 1)));
      const parts = lone(value);
      if (!parts) return false;
      const [name, fallback] = parts;
      let result = known.get(name);
      if (result === OPEN) { looped = true; result = null; }
      if (result === undefined) {
        known.set(name, OPEN);
        // `none` turns a shorthand off somewhere; it says nothing about what the variable holds elsewhere. Neither
        // does a value no background could use (a build tool's token left unreplaced).
        let values = [...(defs.get(name) || [])].filter(v => v && !WIDE.test(v) && v !== 'none' &&
          (v.includes('var(') || CSS.supports('background', v)));
        if (!values.length) values = [ctx.computed(name)].filter(Boolean);
        result = summed(values.map(v => verdict(v, depth + 1)));
        known.set(name, result);
        if (depth) trail.push(name);
      }
      return result === null && fallback ? verdict(fallback, depth + 1) : result;
    }
    function summed(verdicts) {
      return verdicts.includes(false) ? false : verdicts.includes(true) ? true : verdicts.includes('image') ? 'image' : null;
    }

    function factsOf(value) {
      if (split(value, ',').every(one => GRADIENT.test(one))) return { image: true, plain: true };
      const c = Color.parse(ctx.substitute(value));
      if (!c) return { plain: COLOR_FN.test(value) || value === 'none' || WIDE.test(value) };
      const [L, C] = lc(c);
      return { plain: true, ink: Color.isVividLight(c), black: c.a >= .9 && isNearBlack(L, C), tint: c.a > 0 && c.a <= .16 && L < .4 };
    }
    // what is known of everything a variable stands for, through the variables it names
    function facts(name, depth = 0) {
      let found = factsBy.get(name);
      if (found) return found;
      found = { ink: false, black: false, tint: false, image: false, plain: true, count: 0, key: '' };
      if (depth > DEEP) return found;
      factsBy.set(name, found);
      const add = one => {
        for (const fact of ['ink', 'black', 'tint', 'image']) found[fact] ||= !!one[fact];
        found.plain &&= !!one.plain;
      };
      for (const value of defs.get(name) || []) {
        if (!value) continue;
        found.count++;
        look(value);
      }
      function look(value) {
        const choices = ctx.choices(value);
        if (choices) { for (const [, one] of choices) look(one); return; }
        const parts = lone(value);
        if (!parts) { add(factsOf(value)); return; }
        add(facts(parts[0], depth + 1));
        if (parts[1]) look(parts[1]);
      }
      found.key = [found.ink, found.black, found.tint, found.image, found.plain, !!found.count].map(Number).join('');
      return found;
    }
    function halves(value) {
      const text = ctx.substitute(value);
      return /^light-dark\(.*\)$/i.test(text) ? split(text.slice(11, -1), ',').map(half => Color.parse(half)) : null;
    }
    // a pair of whites is no choice for dark
    const alike = value => !!halves(value)?.every(c => { const [L, C] = c ? lc(c) : [0, 0]; return L > .8 && C < .05 && c.a > .9; });
    const joint = origins => {
      const found = new Set(origins.filter(Boolean));
      return found.size > 1 ? 'both' : found.values().next().value || '';
    };
    function nameOrigin(name, depth) {
      let origin = origins.get(name);
      if (origin === undefined) {
        origins.set(name, ''); // (a variable that holds itself)
        const values = [...(defs.get(name) || [])].filter(v => v && !WIDE.test(v) && v !== 'none');
        // `transparent` is the same for both
        const telling = values.filter(v => v !== 'transparent');
        origin = joint(telling.map(v => ctx.origin(v, depth + 1))) || (values.length > telling.length ? 'dusk' : '');
        origins.set(name, origin);
      }
      return origin;
    }
    return ctx;
  }

  // Color.map() for a value of the page's. What the page itself chose for dark, with light-dark(), stays: it is dark
  // already, and mapping it as if it had been meant for a light page would undo it (white outlines sink).
  function recolour(value, role, ctx) {
    const mapped = ctx.choices(value) ? Color.wrap(value, role) : Color.map(value, role);
    if (mapped === null || mapped === value || !/var\(|light-dark\(/i.test(value)) return mapped;
    const share = ctx.share(value);
    return share === '0' ? mapped : share === '1' ? value : Color.mix(value, share, mapped);
  }

  // ---- composite values ----------------------------------------------------
  function mapToken(token, role, ctx) {
    if (/^var\(/i.test(token)) {
      if (ctx.isColor(token)) return recolour(token, role, ctx);
      ctx.unsure = true; // it may be defined later
      return null;
    }
    return recolour(token, role, ctx);
  }

  // `follows`: each stop goes back to what was written where --dusk-l is 0
  function mapGradient(layer, role, ctx, follows) {
    const open = layer.indexOf('(');
    const args = split(layer.slice(open + 1, layer.lastIndexOf(')')), ',').map(arg =>
      split(arg, ' ').map(t => {
        const mapped = mapToken(t, role, ctx) ?? t;
        return follows && mapped !== t ? Color.follow(mapped, t) : mapped;
      }).join(' '));
    return layer.slice(0, open + 1) + args.join(', ') + ')';
  }

  // ---- icons drawn as SVG data URLs ----------------------------------------
  // A background that is a small drawing in dark neutral ink only (a search glass, a chevron) would vanish. Its ink is
  // lifted like any graphic's, and stays as written on a surface that stays (--dusk-l: 0), which only CSS if() can
  // say inside an image. Anything with a light or coloured paint, a gradient, a mask or a picture is left alone.
  const SVG_DATA = /^url\("data:image\/svg\+xml[;,]/i;
  const CAN_IF = typeof CSS !== 'undefined' && CSS.supports('background-image', 'if(style(--x: 0): none; else: none)');
  const MAX_ICON = 64, MAX_ICON_URL = 6000;
  const icons = new Map();

  function liftIcon(layer) {
    if (!CAN_IF || !SVG_DATA.test(layer) || layer.length > MAX_ICON_URL) return null;
    let out = icons.get(layer);
    if (out === undefined) {
      try { out = redraw(layer); } catch { out = null; }
      if (icons.size > 500) icons.clear();
      icons.set(layer, out);
    }
    return out && `if(style(--dusk-l: 0): ${layer}; else: ${out})`;
  }

  function redraw(layer) {
    const url = layer.slice(5, -2).replace(/\\([0-9a-f]{1,6}) ?|\\(.)/gi, (all, hex, c) => c ?? String.fromCodePoint(parseInt(hex, 16)));
    const at = url.indexOf(',');
    const body = url.slice(at + 1);
    const text = /;base64/i.test(url.slice(0, at)) ? atob(body) : decodeURIComponent(body);
    const svg = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
    if (svg.localName !== 'svg' || svg.querySelector('image, mask, style, linearGradient, radialGradient, pattern, filter, foreignObject, parsererror')) return null;
    // icon sized: a large drawing is a picture or a shape that divides the page
    const [, , bw, bh] = (svg.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
    const width = parseFloat(svg.getAttribute('width')) || 0, height = parseFloat(svg.getAttribute('height')) || 0;
    const ratio = width && height ? width / height : bw / bh;
    if (width > MAX_ICON || height > MAX_ICON || !(ratio >= .5 && ratio <= 2)) {
      // lettering: many small shapes. A few large ones are a divider or a plate.
      if (!(width <= 480 && height <= 128 && ratio > 1)) return null;
      const shapes = [...svg.querySelectorAll('path')].reduce((n, path) => n + (path.getAttribute('d')?.match(/m/gi)?.length || 0), 0);
      if (shapes + svg.querySelectorAll('polygon, circle').length < 3 || svg.querySelector('rect')) return null;
    }
    const lifted = value => {
      const c = Color.parse(/^currentcolor$/i.test(value) ? 'black' : value);
      if (!c) return null;
      const [L, C] = lc(c);
      return L < .55 && C < .08 ? Color.format(Color.mapRgb(c, 'paint')) : null;
    };
    for (const el of [svg, ...svg.querySelectorAll('*')]) {
      if (/(fill|stroke|color)\s*:/i.test(el.getAttribute('style') || '')) return null;
      for (const name of ['fill', 'stroke', 'color']) {
        const value = el.getAttribute(name)?.trim();
        if (!value || /^(none|transparent|inherit)$/i.test(value)) continue;
        const ink = lifted(value);
        if (!ink) return null;
        el.setAttribute(name, ink);
      }
    }
    if (!svg.hasAttribute('fill')) svg.setAttribute('fill', lifted('black'));
    return `url("data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}")`;
  }

  // background-image value (comma separated layers); of url() layers only those icons are touched
  // `base()`: what relative URLs in the value start from
  function mapImages(value, role, ctx, follows, base) {
    const raster = base && ctx.lifted.size && value.includes('url(');
    if (!value.includes('gradient(') && !value.includes('data:image/svg') && !raster) return value;
    let changed = false;
    const layers = split(value, ',').map(layer => {
      if (!GRADIENT.test(layer)) {
        const icon = liftIcon(layer) || raster && liftRaster(layer, ctx, base());
        if (icon) changed = true;
        return icon || layer;
      }
      const mapped = mapGradient(layer, role, ctx, follows);
      if (mapped.replace(/\s/g, '') !== layer.replace(/\s/g, '')) changed = true;
      return mapped;
    });
    return changed ? layers.join(', ') : value;
  }

  // The pictures a value names, as absolute URLs. SVG `data:` icons are redrawn above and not counted.
  const PICTURE = /url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|((?:[^"'()\s\\]|\\.)+))\s*\)/g;
  const resolve = (url, base) => {
    try { return new URL(url.replace(/\\([0-9a-f]{1,6}) ?|\\(.)/gi, (all, hex, c) => c ?? String.fromCodePoint(parseInt(hex, 16))), base).href; } catch { return ''; }
  };
  const picturesIn = (value, base) => [...value.matchAll(PICTURE)].map(m => resolve(m[1] ?? m[2] ?? m[3], base))
    .filter(url => url && !url.startsWith('data:image/svg'));

  // an icon file or a sheet of icons, whose dark ink has been lifted
  function liftRaster(layer, ctx, base) {
    if (!CAN_IF || !layer.includes('url(')) return null;
    let found = false;
    const out = layer.replace(PICTURE, (all, double, single, bare) => {
      const lifted = ctx.lifted.get(resolve(double ?? single ?? bare, base));
      if (lifted) found = true;
      return lifted ? `url("${lifted}")` : all;
    });
    return !found ? null : `if(style(--dusk-l: 0): ${layer}; else: ${out})`;
  }

  const RING = 3;
  const zero = t => /^-?0(\.0+)?([a-z]+|%)?$/i.test(t);
  function mapShadows(value, box, ctx) {
    if (WIDE.test(value) || value === 'none') return value;
    let changed = false;
    const out = split(value, ',').map(shadow => {
      const tokens = split(shadow, ' ');
      const lengths = tokens.filter(t => /^[-+.\d]|^calc\(/i.test(t));
      // a shadow without blur is really a line (ring, divider) or, with a huge spread, a fill
      const hard = box && lengths.length >= 2 && (!lengths[2] || zero(lengths[2]));
      const fill = hard && parseFloat(lengths[3]) >= 50;
      return tokens.map(t => {
        if (lengths.includes(t) || t === 'inset') return t;
        let role = fill ? 'bg' : 'shadow';
        if (hard && !fill) {
          const c = Color.parse(t);
          if (c ? Color.toOk(c)[0] > .6 : /^var\(/i.test(t)) role = 'border';
          else if (!c && t.includes('var(')) { // rgb(var(--channels))
            const mapped = recolour(t, 'border', ctx);
            if (mapped === null || mapped === t) return t;
            changed = true;
            return Color.follow(mapped, t);
          }
          // a dark ring is the outline of a field or a button, not a shadow
          else if (c && c.a > 0 && lengths.length === 4 && zero(lengths[0]) && zero(lengths[1]) && parseFloat(lengths[3]) <= RING) {
            changed = true;
            return Color.follow(Color.map(t, 'border'), t);
          }
        }
        const mapped = mapToken(t, role, ctx);
        if (mapped === null || mapped === t) return t;
        changed = true;
        return mapped;
      }).join(' ');
    });
    return changed ? out.join(', ') : value;
  }

  // a custom property that holds a shadow, or a list of them
  const LENGTH = /^(-?[\d.]+(px|r?em)?|calc\(.*\))$/i;
  const isShadow = value => value.length < 600 && /^(inset|var\(|-?[\d.])/i.test(value) && split(value, ',').every(shadow => {
    const tokens = split(shadow, ' ');
    const lengths = tokens.filter(t => LENGTH.test(t)).length;
    return lengths >= 2 && lengths <= 4 && tokens.length > lengths && tokens.length <= lengths + 2 &&
      tokens.some(t => Color.parse(t) || COLOR_FN.test(t) || /^var\(/i.test(t));
  });

  const SVG_TEXT = /(^|[\s>+~,])(text|tspan|textPath)(?![\w-])/;
  // Modes that mix a layer with what is under it. A translucent colour on such a layer is a tint: the result depends on
  // its own channels (hard-light multiplies below half and screens above), so a lifted tint changes the hue.
  const BLENDS = /^(hard-light|soft-light|overlay|screen|lighten|color-dodge|color-burn|difference|exclusion|hue|saturation|color|luminosity|plus-lighter)$/;
  const TINTED = /^(text|paint|bg)$/;
  function isTint(value, ctx) {
    const c = Color.parse(ctx.substitute(value));
    return !!c && c.a > 0 && c.a < .9;
  }

  const gradientRole = flags => flags.textClip ? 'text' : flags.line ? 'border' : 'bg';

  // the new value for one colour longhand, or null when there is nothing to say
  function mapValue(prop, value, ctx, flags) {
    const role = ROLES.get(prop);
    if (flags.blend && TINTED.test(role) && isTint(value, ctx)) return value;
    switch (role) {
      case 'gradient': {
        if (viaImage(value, ctx, flags)) return ctx.imageOf(value);
        // background-image: var(--g) - map what the variable stands for
        const name = loneVar(value), stands = name && ctx.resolve(name);
        const target = gradientRole(flags);
        if (name && !stands) ctx.unsure = true;
        if (!stands?.includes('gradient(')) return mapImages(value, target, ctx, false, flags.base);
        const mapped = mapImages(stands, target, ctx);
        return mapped === stands ? value : mapped;
      }
      case 'box':
      case 'textShadow': {
        const parts = lone(value);
        if (!parts?.[1] || ctx.isColor(value)) return mapShadows(value, role === 'box', ctx);
        const mapped = mapShadows(parts[1], role === 'box', ctx);
        return mapped === parts[1] ? value : `var(${parts[0]}, ${mapped})`;
      }
      case 'scrollbar': {
        const t = split(value, ' ');
        if (t.length !== 2) return value;
        return `${mapToken(t[0], 'border', ctx) ?? t[0]} ${mapToken(t[1], 'bg', ctx) ?? t[1]}`;
      }
      case 'scheme': return /\b(light|normal)\b/.test(value) ? 'dark' : value;
      case 'blend': return /^(multiply|darken)$/.test(value) ? 'normal' : value;
      case 'border': return recolour(value, flags.shape ? 'bg' : 'border', ctx);
      // a box cut out by an icon mask, or a tiny one, is ink, not a surface; a very thin one is a line
      case 'bg': {
        const fill = fillRole(value, ctx, flags);
        return recolour(value, fill === 'bg' && ctx.may(value, 'tint') ? 'tint' : fill, ctx);
      }
      case 'paint': {
        if (prop === 'fill' && /^currentcolor$/i.test(value)) return Color.mix(Color.wrap(value, 'bg'), 'var(--dusk-s, 0)', value);
        // svg lettering needs the contrast of text, not of a graphic
        const mapped = recolour(value, SVG_TEXT.test(flags.rule?.selectorText || '') ? 'text' : 'paint', ctx);
        if (prop !== 'fill' || !mapped || !Color.parse(ctx.substitute(value))) return mapped;
        // a shape stretched over its box (--dusk-s, base.css) is a surface with text on it
        const surface = recolour(value, 'bg', ctx);
        return surface === mapped ? mapped : Color.mix(surface, 'var(--dusk-s, 0)', mapped);
      }
      default:
        // `color: inherit` on a control left white takes the colour of the dark page around it: ink instead
        if (prop === 'color' && INHERITS.test(value)) return Color.mix(Color.INK, 'var(--dusk-k, 0)', INHERITED);
        return recolour(value, role, ctx);
    }
  }
  // the inherited colour, or what it has to be on a box that went dark on a surface that stays (base.css)
  const INHERITED = 'var(--dusk-t, currentcolor)';
  // The text colour on a box that went dark, from what the page gave (--dusk-o): the same as any rule of the page's would
  // come to. On one that stays after all, whatever it had. ('' where CSS cannot say that)
  const TURNED = CAN_IF ? `--dusk-t: if(style(--dusk-l: 1): ${Color.map('var(--dusk-o)', 'text')}; else: currentcolor); ` +
    'color: if(style(--dusk-l: 1): var(--dusk-t); else: revert-layer);' : '';
  const INHERITS = /^(inherit|unset)$/i, PASSES = /^(inherit|unset|currentcolor)$/i;
  // --dusk-k: 1 on a surface that was left light (white control, yellow), where `color: inherit` needs ink
  const LEFT_LIGHT = 'calc(1 - var(--dusk-l, 1))';

  // ---- shorthands holding var() --------------------------------------------
  const sides = ['top', 'right', 'bottom', 'left'];
  function covers(shorthand, prop) {
    if (shorthand === 'background') return prop === 'background-color' || prop === 'background-image';
    if (shorthand === 'text-decoration') return prop === 'text-decoration-color';
    if (shorthand === 'outline' || shorthand === 'column-rule') return prop === shorthand + '-color';
    if (shorthand === '-webkit-text-stroke') return prop === '-webkit-text-stroke-color';
    if (!shorthand.startsWith('border') || !prop.startsWith('border-') || !prop.endsWith('-color')) return false;
    if (shorthand === 'border' || shorthand === 'border-color') return sides.includes(prop.slice(7, -6));
    const base = shorthand.replace(/-color$/, '');
    return prop === base + '-color' || prop.startsWith(base + '-') && shorthand !== 'border';
  }

  // [name, fallback] when the whole value is one var()
  const lone = v => {
    const m = /^var\(\s*(--[^\s,)]+)\s*(?:,([\s\S]*))?\)$/i.exec(v);
    return m && single(m.input) && [m[1], m[2]?.trim()];
  };
  const loneVar = v => lone(v)?.[0];
  function single(v) {
    let depth = 0;
    for (let i = 0; i < v.length; i++) {
      if (v[i] === '(') depth++;
      else if (v[i] === ')' && --depth === 0) return i === v.length - 1;
    }
    return false;
  }

  // `border: var(--not-set-here, 1px solid #eee)`: only the fallback can be rewritten without changing
  // what the variable does wherever it is set
  const SHORTHANDS = /^(background|border(-(top|right|bottom|left|block|inline)(-(start|end))?)?|outline|column-rule)$/;
  function mapFallback(shorthand, value, ctx, flags) {
    const parts = SHORTHANDS.test(shorthand) && !ctx.isColor(value) && lone(value);
    if (!parts || !parts[1]) return null;
    const [name, fallback] = parts;
    const role = shorthand === 'background' && !flags.line ? 'bg' : 'border';
    const inner = lone(fallback) && !ctx.isColor(fallback) ? mapFallback(shorthand, fallback, ctx, flags) : null;
    const mapped = inner || split(fallback, ',').map(layer => split(layer, ' ').map(t =>
      GRADIENT.test(t) ? mapImages(t, role, ctx) : mapToken(t, role, ctx) ?? t).join(' ')).join(', ');
    return mapped === fallback ? null : `var(${name}, ${mapped})`;
  }

  const LINE_STYLE = /^(none|hidden|solid|dashed|dotted|double|groove|ridge|inset|outset)$/i;
  const LINE_WIDTH = /^(thin|medium|thick|-?[\d.]+([a-z]+)?|calc\(.*\))$/i;

  // a background to be put together from --dusk-g-name: not where one plain declaration can be written out
  const viaImage = (value, ctx, flags) => {
    const parts = !flags.line && !flags.textClip && !flags.strip && lone(value);
    return !!parts && (!!parts[1] || !ctx.single(parts[0]) || !!loneVar(ctx.peek(parts[0]))) && !!ctx.imageOf(value);
  };

  // Among several background layers, one that is a variable holding gradients is written out: unread, it would leave
  // every layer light.
  function spelled(value, ctx) {
    return split(value, ',').map(layer => {
      const name = loneVar(layer);
      const stands = name && !ctx.isColor(layer) && ctx.resolve(name);
      return stands && split(stands, ',').every(one => GRADIENT.test(one)) ? stands : layer;
    }).join(', ');
  }

  // value of the longhand `prop` according to `shorthand: value`: [mapped, source]. null = leave it alone.
  function derive(prop, shorthand, value, ctx, flags) {
    if (shorthand === 'background' && split(value, ',').length > 1) value = spelled(value, ctx);
    const parts = lone(value);
    if (parts && shorthand === 'background' && viaImage(value, ctx, flags)) {
      if (prop === 'background-image') return [ctx.imageOf(value), value];
      if (!ctx.isColor(value)) return null;
    }
    if (parts && !ctx.isColor(value)) {
      // (what the root gives a variable declared in several places is not what it is here)
      // a mirrored sheet cannot repeat the shorthand, so where the variable is not set, its fallback gives the colour
      value = ctx.single(parts[0]) && ctx.resolve(parts[0]) || flags.mirror && parts[1];
      if (!value || loneVar(value)) return null;
    }
    const layers = split(value, ',');
    if (prop === 'background-image') {
      if (!value.includes('gradient(') && !SVG_DATA.test(value) && !(ctx.lifted.size && value.includes('url('))) return null;
      const images = layers.map(layer => split(layer, ' ').find(t => /gradient\(|^url\(|^none$/i.test(t)) || 'none');
      // an unresolved var() could be an image we would be dropping
      if (layers.some((l, i) => images[i] === 'none' && split(l, ' ').some(t => /^var\(/i.test(t) && !ctx.isColor(t)))) return null;
      const source = images.join(', ');
      const mapped = mapImages(source, gradientRole(flags), ctx, false, flags.base);
      return mapped === source && !source.includes('gradient(') && !SVG_DATA.test(source) ? null : [mapped, source];
    }
    let tokens = split(shorthand === 'background' ? layers[layers.length - 1] : value, ' ');
    if (ctx.choices(value) && ctx.isColor(value)) tokens = [value];
    let isColorToken = t => !/gradient\(/i.test(t) && ctx.isColor(t);
    // `2px solid var(--unknown)`: with width and style written out, the only var() left is the colour
    if (/^(border(-(top|right|bottom|left|block|inline)(-(start|end))?)?|outline|column-rule)$/.test(shorthand) &&
        !tokens.some(isColorToken) && tokens.some(t => LINE_STYLE.test(t)) && tokens.some(t => LINE_WIDTH.test(t)) &&
        tokens.filter(t => /^var\(/i.test(t)).length === 1) isColorToken = t => /^var\(/i.test(t);
    if (/^border(-block|-inline)?-color$/.test(shorthand)) {
      let i;
      if (shorthand === 'border-color') i = sides.indexOf(prop.slice(7, -6));
      else i = prop.includes('-end-') ? 1 : 0;
      // an unknown var() may stand for several colours
      if (tokens.length > 1 && !tokens.every(isColorToken)) return null;
      const t = tokens.length === 4 ? tokens[i] : tokens.length === 3 ? tokens[[0, 1, 2, 1][i]] : tokens[i % tokens.length];
      return isColorToken(t) ? [mapValue(prop, t, ctx, flags), t] : null;
    }
    const token = tokens.find(isColorToken);
    return token ? [mapValue(prop, token, ctx, flags), token] : null;
  }

  // ---- declaration blocks --------------------------------------------------
  const colourful = v => !!Color.parse(v) || COLOR_FN.test(v) || /^var\(/i.test(v);

  // A box of at most 12px each way is a graphic (a status or carousel dot, a part of an icon), not a surface. A border
  // makes it a small control, a rotation a tooltip's arrow, a picture something of its own.
  const TINY = 12, DOT = 16; // a round one may be larger
  const px = v => /^[\d.]+px$/.test(v) ? parseFloat(v) : /^[\d.]+r?em$/.test(v) ? parseFloat(v) * 16 : NaN;
  const lengthOf = (style, a, b) => px(style.getPropertyValue(a) || style.getPropertyValue(b));
  function isTiny(style, selector) {
    const width = lengthOf(style, 'width', 'inline-size'), height = lengthOf(style, 'height', 'block-size');
    const most = /^(50%|100%|\d{2,}px)$/.test(style.getPropertyValue('border-top-left-radius')) ? DOT : TINY;
    if (!(width > 0 && width <= most && height > 0 && height <= most)) return false;
    // (-webkit-: scrollbar parts and slider tracks give their width as their thickness)
    return !/-webkit-/.test(selector) && /^(|none|hidden)$/.test(style.getPropertyValue('border-top-style')) &&
      !style.getPropertyValue('transform').includes('rotate') && !style.getPropertyValue('rotate') &&
      !style.getPropertyValue('background-image').includes('url(');
  }

  // A divider or an indicator drawn as a filled box: an <hr>, or a box of at most 4px one way. A cell, or a box that
  // says it scrolls, grows or is padded, has such a size only as a starting point.
  const LINE = 4;
  const isHr = selector => /\bhr\b/i.test(selector) && subjects(selector).every(names => /^hr$/i.test(names[0] || ''));
  const isCell = selector => /\bt([dhr]|able)\b/i.test(selector) &&
    subjects(selector).some(names => /^(td|th|tr|table)$/i.test(names[0] || ''));
  function isLine(style, selector) {
    if (/-webkit-/.test(selector) || style.getPropertyValue('background-image').includes('url(')) return false;
    if (isHr(selector)) return true;
    const width = lengthOf(style, 'width', 'inline-size'), height = lengthOf(style, 'height', 'block-size');
    if (!(width > 0 && width <= LINE || height > 0 && height <= LINE)) return false;
    const grows = p => !/^(|0|0px|0%|auto|initial|unset)$/.test(style.getPropertyValue(p));
    return !['min-width', 'min-height', 'padding-top', 'padding-left'].some(grows) && !isCell(selector) &&
      !/auto|scroll/.test(style.getPropertyValue('overflow-y')) && !style.getPropertyValue('display').startsWith('table');
  }
  // What a fill is, by the box it is in. A line of translucent black keeps its contrast only when it turns nearly white.
  function fillRole(value, ctx, flags) {
    if (flags.mask || flags.tiny) return 'paint';
    if (!flags.line) return 'bg';
    const c = Color.parse(ctx.substitute(value));
    return c && c.a < .5 && lc(c)[0] < .5 ? 'paint' : 'border';
  }

  // a mask that draws a shape (an icon), as opposed to one that fades the edges of a box
  function cutsShape(value, style) {
    if (/^(none|initial|unset|inherit|revert|revert-layer)$/.test(value)) return false;
    return value === '' || /url\(|var\(/.test(value) ||
      style.getPropertyValue('mask-size') === 'contain' && style.getPropertyValue('mask-repeat') === 'no-repeat';
  }

  const isMask = style => /^(contain|100%( auto)?)$/.test(style.getPropertyValue('mask-size')) &&
    style.getPropertyValue('mask-repeat') === 'no-repeat';

  // A zero-sized box drawn with its borders, or one with thick transparent borders and a coloured one, is a triangle
  // (a tooltip's arrow): a surface.
  function isTriangle(style) {
    if (style.width === '0px' && style.height === '0px') return true;
    const colors = sides.map(side => style.getPropertyValue(`border-${side}-color`));
    return colors.includes('transparent') && colors.some(c => c && c !== 'transparent') &&
      sides.every(side => px(style.getPropertyValue(`border-${side}-width`)) >= 5);
  }

  // Does a ::before or ::after fill its box?
  const fillsBox = style => style.getPropertyValue('position') === 'absolute' && !style.getPropertyValue('opacity') &&
    (sides.every(side => zero(style.getPropertyValue(side))) ||
      ['width', 'height'].every(p => style.getPropertyValue(p) === '100%'));

  // the shorthands a colour can get lost in
  const COLOURED = /^(background|outline|column-rule|text-decoration|-webkit-text-stroke|border(-(top|right|bottom|left|block|inline)(-(start|end))?)?(-color)?)$/;

  // Could analyse() find anything in this block? Most rules of a page only lay things out.
  const SIZES = /^(width|height|inline-size|block-size)$/;
  function speaks(style, rule) {
    let sized = false;
    for (let i = 0; i < style.length; i++) {
      const p = style[i];
      if (ROLES.has(p) || p.startsWith('--') || p === 'content' || p === 'all' || p.includes('mask-')) return true;
      sized ||= SIZES.test(p);
    }
    return sized && isLayer(rule.selectorText); // (it may be a line)
  }

  // Reads a CSSStyleDeclaration once. `define` collects custom properties.
  // (a property newly looked at here has to be named in speaks() too)
  function analyse(style, ctx, selector = '') {
    const props = [], pending = [], vars = [], shadows = [];
    const flags = { textClip: false, shape: false, mask: false, strip: false, tiny: false, line: false, blend: false, picture: false, content: '',
      base: null,
      reset: '', thin: '', covers: false };
    for (let i = 0; i < style.length; i++) {
      const p = style[i];
      if (p.charCodeAt(0) === 45 && p.charCodeAt(1) === 45) {
        if (p.startsWith('--dusk-')) continue;
        const value = style.getPropertyValue(p).trim();
        ctx?.define(p, value);
        if (colourful(value) || GRADIENT.test(value)) vars.push([p, value, style.getPropertyPriority(p)]);
        else if (isShadow(value)) shadows.push([p, value, style.getPropertyPriority(p)]);
        continue;
      }
      if (p === 'all') flags.reset = style.getPropertyPriority(p) || 'yes';
      // the picture may be named elsewhere, in a style attribute
      if (p === 'mask-size' && !style.getPropertyValue('mask-image')) flags.mask ||= isMask(style);
      if (p === 'mask-image' || p === '-webkit-mask-image') flags.mask ||= cutsShape(style.getPropertyValue(p), style);
      // an image the sheet puts in place of a box (surfaces/sprites.js); most `content` is a string
      if (p === 'content') {
        const shown = style.getPropertyValue(p);
        if (/url\(|var\(/.test(shown)) flags.content = shown;
      }
      if (!ROLES.has(p)) continue;
      const v = style.getPropertyValue(p);
      (v === '' ? pending : props).push([p, v, style.getPropertyPriority(p)]);
    }
    if (props.length || pending.length) {
      const clip = style.getPropertyValue('-webkit-background-clip') || style.getPropertyValue('background-clip');
      flags.textClip = !!clip && clip.includes('text');
      // a background image sized to a part of the box (an underline)
      flags.strip = !/^($|auto|cover|initial|100%( 100%)?($|,))/.test(style.getPropertyValue('background-size'));
      // zero-sized boxes drawn with borders (tooltip arrows) are surfaces
      flags.shape = isTriangle(style);
      flags.tiny = isTiny(style, selector);
      flags.line = !flags.tiny && !flags.shape && isLine(style, selector);
      flags.blend = BLENDS.test(style.getPropertyValue('mix-blend-mode'));
    }
    if (isLayer(selector)) {
      // the size and the colour of a bar are often declared in different rules
      const sized = ['width', 'height', 'inline-size', 'block-size'].some(p => style.getPropertyValue(p));
      if (sized) flags.thin = !isTiny(style, selector) && isLine(style, selector) ? '1' : '0';
      flags.covers = fillsBox(style);
    }
    let text = pending.length ? style.cssText : '';
    // a picture behind the box (not an SVG data icon)
    const image = pending.some(([p]) => p === 'background-image') ? text : style.getPropertyValue('background-image');
    flags.picture = image.includes('url(') && !image.includes('data:image/svg');
    // Chrome cannot serialize a var() shorthand that a later longhand partly overrides (`border: 1px solid var(--c);
    // border-bottom: 0`): the text comes out with empty declarations. Writing it back would destroy them. Those
    // longhands are `lossy`: only the source text says what they hold.
    let lossy = null;
    if (text && declarations(text).some(([name, value]) => !value && !name.startsWith('--'))) {
      lossy = pending.splice(0);
      text = '';
    }
    const speaks = !!(props.length || pending.length || shadows.length || flags.mask || flags.reset || flags.thin);
    return { props, pending, vars, shadows, flags, text, lossy, speaks };
  }

  // -> [prop, mapped, priority, original, source]; every mapped colour longhand, changed or not, and what the block
  // says about its surface. info.ink is the text colour the surface needs where no rule gives it one.
  function plan(info, ctx) {
    info.fills = null;
    ctx.unsure = false;
    ctx.fixed = !!(info.flags.fixed || info.flags.element);
    info.ink = null;
    info.turns = false;
    info.under = false;
    const ops = [];
    for (const [p, v, prio] of info.props) {
      const mapped = mapValue(p, v, ctx, info.flags);
      ops.push([p, mapped ?? v, prio, v]);
      if (p === 'color-scheme') ops.push(['--dusk-cs', v, prio, '']);
    }
    if (info.pending.length) {
      const shorthands = declarations(info.text).filter(([, v]) => v.includes('var('));
      const rewritten = [];
      for (const [name, value, important] of info.flags.mirror ? [] : shorthands) {
        if (name === 'background' && viaImage(value, ctx, info.flags)) continue;
        const mapped = mapFallback(name, value, ctx, info.flags);
        if (!mapped) continue;
        rewritten.push(name);
        ops.push([name, mapped, important ? 'important' : '', '', value]);
      }
      for (const [p, , prio] of info.pending) {
        let found;
        for (const d of shorthands) if (covers(d[0], p)) found = d;
        if (!found || rewritten.includes(found[0])) continue;
        const derived = derive(p, found[0], found[1], ctx, info.flags);
        if (derived && derived[0] !== null) ops.push([p, derived[0], prio, '', derived[1]]);
      }
    }
    const brand = keepBrand(ops, ctx, info.flags, info);
    if (!brand) keepContrast(ops);
    follow(ops);
    for (const [name, value, prio] of info.shadows) ops.push([name, mapShadows(value, true, ctx), prio, value]);
    if (info.flags.reset) {
      // `all` says nothing about custom properties: the box would keep the flags of the background it cleared
      const priority = info.flags.reset === 'important' ? 'important' : '';
      for (const name of ['--dusk-l', '--dusk-d', '--dusk-k']) ops.push([name, 'inherit', priority, '']);
    }
    if (info.flags.thin) ops.push(['--dusk-h', info.flags.thin, '', ''], ['--dusk-mx', info.flags.thin === '1' ? 'none' : 'initial', '', '']);
    surface(ops, info, ctx, brand);
    info.unsure = ctx.unsure;
    return ops;
  }

  // ---- surfaces ------------------------------------------------------------
  // Colours are mapped for a surface that goes dark. Where the surface behind stays as designed (a yellow header, a
  // brand button, a dark footer) text and borders should stay as designed too, in every descendant. So each
  // background says which it is, in two inherited custom properties that the cascade resolves like the background:
  //   --dusk-l  1: colours on this surface are mapped; 0: they stay as written
  //   --dusk-d  1: this is, or is on, a surface that stays
  // A background that is a variable cannot be judged where it is used (a button gets its colours from its variant), so
  // the block that declares the variable says it too, in --dusk-l-name and --dusk-d-name (and --dusk-i-name: it needs
  // ink). A white control (--dusk-c, from base.css) on a surface that stays is left white; any other white surface
  // resets --dusk-d (--dusk-r is 0, except on controls, where it is unset and the flag is inherited).
  const WHITE_LIFT = 'calc(1 - var(--dusk-d, 0) * var(--dusk-c, 0))';
  // [--dusk-l, --dusk-d]; null leaves the property alone
  const KINDS = {
    lit: ['1', '0'], kept: ['0', '1'], ink: ['0', '1'], white: [WHITE_LIFT, 'var(--dusk-r, inherit)'],
    clear: ['inherit', null],
  };
  // Is the subject of a selector (its last compound) the root element or the body? `body.theme .title` is not.
  const ROOT = /^(html|body|:root)(?![\w-])/i;
  const PSEUDO = /::?(before|after)$/i;
  function isRoot(selector) {
    // most selectors name none of them, and splitting every selector of a page is not free
    return /html|body|:root/i.test(selector || '') && split(selector, ',').every(one => {
      const compound = split(one, ' ').pop()?.split(/[>+~]/).pop() || '';
      return ROOT.test(compound) && !/::|:(before|after)\b/i.test(compound);
    });
  }
  // What the subjects of a selector list are known by: tags, classes and ids of each last compound.
  function subjects(selector) {
    return split(selector || '', ',').map(one => {
      const compound = (split(one, ' ').pop()?.split(/[>+~]/).pop() || '')
        .replace(/\[[^\]]*\]|::?[\w-]+(\([^)]*\))?/g, '');
      return compound.match(/[.#]?(\\.|[\w-])+/g) || [];
    });
  }
  function noteInk(ctx, selector) {
    for (let names of subjects(selector)) {
      // `i.icon` is known by its class: a rule for `.icon` alone speaks of the same boxes
      if (names.some(n => /^[.#]/.test(n))) names = names.filter(n => /^[.#]/.test(n));
      if (!names.length) continue;
      const list = ctx.inks.get(names[0]) || [];
      if (list.some(other => other.join() === names.join())) continue;
      ctx.inks.set(names[0], [...list, names]);
      ctx.inkVersion++;
    }
  }

  // A fill of a box that another rule makes ink: that box carries --dusk-m, and there the colour is `ink` instead.
  // `fill`: { op, ink, subjects, mask }; `mask`: any icon mask declared apart counts, whoever it is for.
  const isInk = (fill, ctx) => fill.mask && ctx.splitMask || fill.subjects.some(names =>
    names.some(name => ctx.inks.get(name)?.some(ink => ink.every(n => names.includes(n)))));
  const inked = ({ op, ink }) => [op[0], Color.mix(ink, 'var(--dusk-m, 0)', op[1]), op[2], op[3]];
  // (no selector says which box a style attribute is on, so there the box itself always decides)
  function inkFill(fill, info, ctx) {
    if (info.flags.element || isInk(fill, ctx)) fill.op[1] = inked(fill)[1];
    else (info.fills ||= []).push(fill); // worth looking again when more such boxes are known
  }

  // every selector of the list draws a ::before or ::after layer
  const isLayer = selector => /before|after/i.test(selector || '') && split(selector, ',').every(one => PSEUDO.test(one));
  const PAINTS_NOTHING = /^(transparent|none|initial|unset)$/i;

  // `vividStays`: yellows are kept (as they are when behind a variable); a literal one not kept by keepBrand goes dark
  function kindOf(c, vividStays) {
    if (c.a < .5) return 'clear';
    if (vividStays && Color.isVividLight(c)) return 'ink';
    const [L, C] = lc(c);
    if (L > .93 && C < .03 && c.a >= .9) return 'white';
    // A mid-tone brand colour that the curve would barely darken stays: darkening it a little while lifting the dark
    // text on it loses far more contrast than it gains.
    const drop = L - lc(Color.mapRgb(c, 'bg'))[0];
    // (a near-black one is lifted, a negative drop: not a surface that stays)
    return Math.abs(drop) < .02 || C > .07 && drop > 0 && drop < .1 ? 'kept' : 'lit';
  }

  // A surface the page made dark itself: plain colours on it were chosen for its light half, so they are mapped.
  const darkKind = c => c.a < .5 ? 'clear' : 'lit';

  // [--dusk-l, --dusk-d, ink share] for a background colour as written, or null when it cannot be told
  function flagsFor(source, ctx, root) {
    if (NOTHING.test(source)) return [...KINDS.clear, '0'];
    // Light boxes on a page that is dark itself go dark, with the text they inherit from it: that is mapped too (light
    // text stays light). Which declaration of a variable applies to the page cannot be told here either.
    if (root) return [...KINDS.lit, '0', '0'];
    const parts = lone(source);
    if (parts) {
      const [name, fallback] = parts;
      const id = name.slice(1);
      ctx.surfaceVars.add(name);
      // A white variable (--dusk-w-name) depends on who uses it: a control on a surface that stays is left white. A
      // custom property is substituted where it is declared, so that is worked out here. Without --dusk-w-name these
      // are invalid, and the registered --dusk-l and --dusk-d (base.css) inherit.
      const other = fallback && flagsFor(fallback, ctx);
      const whiteAs = w => [`calc(1 - ${w} * var(--dusk-d, 0) * var(--dusk-c, 0))`, `calc(var(--dusk-r) * ${w})`];
      let l, d;
      if (other && (/^[01]$/.test(other[0]) || other[0].startsWith('var('))) {
        // the fallback speaks only while the variable is unset: a white definition has --dusk-w-name and no flags
        const w = `var(--dusk-w${id}, 0)`;
        [l, d] = [`calc((1 - ${w}) * ${other[0]} + ${w})`, `calc((1 - ${w}) * ${other[1]})`];
      } else [l, d] = whiteAs(other && other[0] !== 'inherit' ? `var(--dusk-w${id}, 1)` : `var(--dusk-w${id})`);
      const i = other ? other[2] : '0';
      return [`var(--dusk-l${id}, ${l})`, `var(--dusk-d${id}, ${d || 'inherit'})`,
        i !== '0' || ctx.may(`var(${name})`, 'ink') ? `var(--dusk-i${id}, ${i})` : '0',
        `calc((1 - var(--dusk-l, 1)) * var(--dusk-w${id}))`];
    }
    const choices = ctx.choices(source);
    if (choices) {
      const all = choices.map(([name, one]) => [name, flagsFor(one, ctx)]);
      if (!all.every(([, flags]) => flags)) return null;
      return [0, 1, 2, 3].map(i => all.every(([, flags]) => !flags[i] || flags[i] === '0') ? all[0][1][i] :
        all.map(([name, flags]) => `var(${name}, ${flags[i] ?? '0'})`).join(''));
    }
    const own = ctx.darkHalf(source);
    if (own) return [...KINDS[darkKind(own)], '0', darkKind(own) === 'clear' ? null : '0'];
    const c = Color.parse(ctx.substitute(source));
    if (!c) return null;
    // only a yellow made of variables is kept by the flags alone
    const kind = kindOf(c, source.includes('var('));
    return [...KINDS[kind], kind === 'ink' ? '(1 - var(--dusk-l, 1))' : '0',
      kind === 'white' || kind === 'ink' ? LEFT_LIGHT : kind === 'clear' ? null : '0'];
  }

  // text, borders and paints follow the surface they are on. --dusk-o records the text colour the page itself gives, to
  // be inherited like it, for text found over a light picture (surfaces/media.js).
  function follow(ops) {
    const own = ops.find(op => op[0] === 'color');
    const said = own && (own[4] ?? own[3]);
    if (said && !INHERITS.test(said) && !/^currentcolor$/i.test(said)) ops.push(['--dusk-o', said, own[2], '']);
    else if (said && INHERITS.test(said)) ops.push(['--dusk-o', 'inherit', own[2], '']);
    for (const op of ops) {
      const role = ROLES.get(op[0]);
      if (role !== 'text' && role !== 'paint' && role !== 'border' || op[4] === null) continue;
      const from = op[4] ?? op[3];
      if (op[1] && op[1] !== from && !INHERITS.test(from)) op[1] = Color.follow(op[1], from);
    }
  }

  // what the backgrounds of one block mean, for itself and for what is on it
  function surface(ops, info, ctx, brand) {
    const { flags } = info;
    let color, image;
    const extra = [];
    for (const op of ops) {
      if (op[0] === 'background-color') color = op;
      else if (op[0] === 'background-image') image = op;
      // an svg without a fill of its own inherits this one rather than the default from base.css
      else if (op[0] === 'fill' && op[1] && !op[1].startsWith('url(')) extra.push(['--dusk-f', op[1], op[2], '']);
    }
    // keyframes and page rules are not surfaces; neither is gradient text or a border triangle
    const isBox = (flags.element || flags.rule && flags.rule.keyText === undefined) && !flags.textClip && !flags.shape;
    const ink = flags.mask || flags.tiny;
    if (ink) {
      extra.push(['--dusk-m', '1', '', ''], ['--dusk-mx', 'none', '', '']);
      noteInk(ctx, flags.rule?.selectorText);
      if (flags.mask && !color?.[1] && !ctx.splitMask) {
        ctx.splitMask = true;
        ctx.inkVersion++;
      }
    }
    if (isBox) {
      const selector = flags.rule?.selectorText || '';
      const root = isRoot(selector);
      // A ::before or ::after layer goes with what it decorates: on a surface that stays (a light card drawn that way
      // in a dark section, a white dot on a red badge) it stays too, like the text beside it.
      const layer = isLayer(selector);
      const source = op => op && (op[4] || op[3]);
      const from = source(color);
      let found = null;
      const composed = !!image && image[1]?.startsWith('var(--dusk-g');
      const stops = image && !composed && !flags.strip ? stopsOf(ctx.follow(source(image)), ctx) : [];
      if (brand) found = ['0', '1', '0', brand === 'ink' ? LEFT_LIGHT : '0'];
      else if (ink || flags.line) found = null; // nothing lies on a line: it goes with the surface behind it
      else if (stops.length) {
        const kept = stops.every(c => kindOf(c, false) === 'kept');
        found = [...KINDS[kept ? 'kept' : 'lit'], '0'];
      } else if (from || composed) found = flagsFor(from || source(image), ctx, root);
      if (layer && found?.[0] !== '0') found = null;
      // a colour that stays, painted by a layer under the whole box: what is in the box is on it
      if (layer && found && flags.covers) {
        const c = Color.parse(ctx.substitute(from || ''));
        info.under = !!c && c.a >= .9 && lc(c)[1] > .07;
      }

      // the background follows its own flag, so that it never disagrees with the text on it
      if (color && color[1] && from) {
        if (ink || layer || flags.line && !brand) {
          if (color[1] !== from) color[1] = Color.follow(color[1], from);
          // its size may be that of a line, declared elsewhere
          if (layer && !ink && !flags.line && !flags.thin) {
            const line = recolour(from, 'border', ctx);
            if (line && line !== from) color[1] = Color.mix(Color.follow(line, from), 'var(--dusk-h, 0)', color[1]);
            // and a line goes with what is behind it (--dusk-mx, as below)
            if (found) found = found.map((v, i) => i < 2 && v && v !== 'inherit' ? `var(--dusk-mx, ${v})` : v);
          }
        } else {
          // (a root is written like the others: hook-main.js knows Dusk's colours by it)
          if ((root || !found || found[0] !== '1') && color[1] !== from) color[1] = Color.follow(color[1], from);
          if (!root) {
            // A dark fill that a mask rule elsewhere may cut into an icon says nothing about the surface there: with
            // --dusk-mx (an ink box) the flags are invalid, so the box inherits them from the surface behind.
            // So it is with any fill in a style attribute, whose mask is always declared elsewhere.
            if (found && (flags.element || isDarkFill(from, ctx))) {
              found = found.map((v, i) => i < 2 && v && v !== 'inherit' ? `var(--dusk-mx, ${v})` : v);
            }
            dark(color, from, info, ctx, selector);
            light(color, from, info, ctx, selector);
          }
        }
      }
      // A gradient follows the flag too: a white button drawn with one over its white fill must not go dark alone.
      if (image && !composed && !ink && (layer || flags.line || found && found[0] !== '1') && image[1] !== source(image)) {
        image[1] = mapImages(source(image), gradientRole(flags), ctx, true, flags.base);
      }
      if (found?.[0] === '0' && !layer) gutters(ops, flags);
      if (found) {
        const priority = (stops.length ? image : color || image)?.[2] || '';
        if (found[0] !== null) extra.push(['--dusk-l', found[0], priority, '']);
        if (found[1] !== null) extra.push(['--dusk-d', found[1], priority, '']);
        if (found[3]) extra.push(['--dusk-k', found[3], priority, '']);
        const written = ops.some(op => op[0] === 'color') || info.pending.some(([p]) => p === 'color');
        const share = brand === 'ink' ? '(1 - var(--dusk-l, 1))' : found[2];
        // currentcolor in `color` is the inherited colour: where the surface went dark after all, nothing changes
        if (share !== '0' && !written) info.ink = Color.mix(Color.INK, share, 'currentcolor');
        // it may go dark on a surface that stays: the text it inherits was meant for that one (sheets.js, turn)
        const text = ops.find(op => op[0] === 'color');
        info.turns = !root && !layer && !ink && found[0] !== '0' && found[0] !== 'inherit' && (text ? INHERITS.test(text[3]) : !written);
        // `color: inherit` where a dark surface follows a kept one: the inherited colour was left for the other
        const passed = !root && !ink && found[0] !== '0' && found[0] !== 'inherit' && ops.find(op => op[0] === 'color');
        if (passed && PASSES.test(passed[3]) && passed[1]) {
          passed[1] = Color.mix(Color.map('var(--dusk-o)', 'text'), 'var(--dusk-l, 1)', passed[1]);
        }
      }
    }
    // What the page itself paints here, so that it can be judged while Dusk is applying (base.css, detect.js).
    // 'initial': it cannot be told from this block.
    if (!flags.rule || flags.rule.keyText === undefined) {
      const whole = ops.find(op => op[0] === 'background');
      for (const [property, longhand, op] of [['--dusk-bg', 'background-color', color], ['--dusk-bi', 'background-image', image]]) {
        const own = op || whole;
        const declared = own || info.pending.find(d => d[0] === longhand) || info.lossy?.find(d => d[0] === longhand);
        if (!declared) continue;
        const from = own && (own[4] || own[3]) || 'initial';
        // Where a block clears the background, the computed value says so itself: detect.js looks there first.
        if (own && PAINTS_NOTHING.test(from)) continue;
        // of a picture only its being there matters, and data: URLs are long
        extra.push([property, from.includes('url(') ? 'url()' : from, declared[2], '']);
      }
    }
    ops.push(...extra);
  }

  // A thick white border around a colour that stays is a gap in the page's colour, not part of the design.
  function gutters(ops, flags) {
    for (const op of ops) {
      if (ROLES.get(op[0]) !== 'border' || !op[0].startsWith('border-')) continue;
      const c = Color.parse(op[3]);
      if (!c || c.a < 1 || !(px(flags.rule?.style.getPropertyValue(op[0].replace('color', 'width')) || '') >= 3)) continue;
      const [L, C] = lc(c);
      if (L > .95 && C < .03) op[1] = Color.map(op[3], 'border');
    }
  }

  // How far a fill is a near-black one, 0 to 1, as CSS
  const blackness = value => {
    const parts = lone(value);
    if (parts) return `var(--dusk-b${parts[0].slice(1)}, ${parts[1] ? blackness(parts[1]) : 0})`;
    const c = Color.parse(value);
    return c && c.a >= .9 && isNearBlack(...lc(c)) ? '1' : '0';
  };
  const RAISED = '#3a3a3a';

  // A dark fill can also be ink (an icon mask or a dot declared elsewhere): mapped like a graphic there. A near-black
  // control would sink into the canvas.
  function isDarkFill(from, ctx) {
    const c = Color.parse(ctx.substitute(from));
    return !!c && c.a >= .9 && lc(c)[0] < .5;
  }

  function dark(op, from, info, ctx, selector) {
    const c = Color.parse(from);
    // behind a variable the block that declares it knows (--dusk-b-name)
    if (!c && lone(from) && op[1] !== from && ctx.may(from, 'black')) {
      op[1] = Color.mix(RAISED, `calc(var(--dusk-c, 0) * ${blackness(from)})`, op[1]);
    }
    if (!isDarkFill(from, ctx)) return;
    if (!c) {
      const ink = recolour(from, 'paint', ctx);
      if (ink && ink !== from) inkFill({ op, ink: Color.follow(ink, from), subjects: subjects(selector), mask: true }, info, ctx);
      return;
    }
    const [L, C] = lc(c);
    if (isNearBlack(L, C)) op[1] = Color.mix(RAISED, 'var(--dusk-c, 0)', op[1]);
    const ink = Color.format(Color.mapRgb(c, 'paint'));
    if (ink !== Color.format(c)) {
      inkFill({ op, ink: Color.follow(ink, from), subjects: subjects(selector), mask: true }, info, ctx);
    }
  }

  // And a white fill can be the ink of an icon or a dot whose box is declared elsewhere (a scrolled header turning its
  // masked icons white): there it stays white.
  function light(op, from, info, ctx, selector) {
    const c = Color.parse(ctx.substitute(from));
    if (!c || c.a < .5) return;
    const [L, C] = lc(c);
    if (L < .8 || C > .05) return;
    if (op[1] !== from) inkFill({ op, ink: from, subjects: subjects(selector), mask: false }, info, ctx);
  }

  // [--dusk-l-name, --dusk-d-name, --dusk-w-name]: a white one is judged where it is used (flagsFor)
  const asVariable = kind => kind === 'white' ? ['initial', 'initial', '1'] :
    kind === 'clear' || !kind ? ['initial', 'initial', 'initial'] : [...KINDS[kind], 'initial'];

  // what the custom properties of a block mean as backgrounds; `all`: whether or not one is known to be used as such
  function companions(vars, ctx, all) {
    const ops = [];
    for (const [name, value, priority] of vars) {
      const id = name.slice(1);
      if (ctx.nativeVars.has(name) || all && (ctx.adaptive || value.includes('light-dark('))) {
        ops.push([`--dusk-n${id}`, ctx.share(value), priority, '']);
      }
      if (ctx.imageVars.has(name) || all && (GRADIENT.test(value) || ctx.may(`var(${name})`, 'image'))) {
        ops.push([`--dusk-g${id}`, imageIn(value, ctx), priority, '']);
      }
      if (!all && !ctx.surfaceVars.has(name)) continue;
      meanings(value, ctx).forEach((v, i) => ops.push([`--dusk-${'ldiwb'[i]}${id}`, v, priority, '']));
    }
    return ops;
  }

  function imageIn(value, ctx) {
    const choices = ctx.choices(value);
    if (choices) return ctx.each(choices, one => imageIn(one, ctx));
    const parts = lone(value);
    if (!parts) return GRADIENT.test(value) ? mapImages(value, 'bg', ctx) : 'none';
    ctx.imageVars.add(parts[0]);
    return ctx.imageOf(value) || `var(--dusk-g${parts[0].slice(1)}, none)`;
  }

  // what --dusk-l-, d-, i-, w- and b-name say for a variable that holds `value`
  function meanings(value, ctx) {
    const choices = ctx.choices(value);
    if (choices) {
      const all = choices.map(([name, one]) => [name, meanings(one, ctx)]);
      return all[0][1].map((_, i) => all.map(([name, one]) => `var(${name}, ${one[i]})`).join(''));
    }
    const parts = lone(value);
    let found;
    if (parts) {
      const [other, fallback] = parts;
      const c = fallback && Color.parse(fallback);
      const kind = c && kindOf(c, true);
      const [l, d, w] = asVariable(kind);
      ctx.surfaceVars.add(other);
      const to = other.slice(1);
      found = [`var(--dusk-l${to}, ${l})`, `var(--dusk-d${to}, ${d})`, `var(--dusk-i${to}, ${kind === 'ink' ? 1 : 0})`,
        `var(--dusk-w${to}, ${w})`, blackness(value)];
    } else if (GRADIENT.test(value)) {
      const stops = stopsOf(value, ctx);
      const kept = stops.length && stops.every(c => kindOf(c, false) === 'kept');
      found = [...KINDS[kept ? 'kept' : 'lit'], '0', 'initial', '0'];
    } else {
      const own = ctx.darkHalf(value);
      const c = own || Color.parse(ctx.substitute(value));
      const kind = own ? darkKind(own) : c ? kindOf(c, true) : 'clear';
      const [l, d, w] = asVariable(kind);
      found = [l, d, kind === 'ink' ? '1' : '0', w, own ? '0' : blackness(ctx.substitute(value))];
    }
    return found;
  }

  // A vivid background set together with its text colour is a branded component (orange "Search", yellow
  // "Buy"): darkening it would lose the brand and, with dark text, turn it muddy. It stays as designed, and so
  // do its :hover and similar variants. Yellow and amber surfaces stay even when the text colour is set
  // elsewhere. -> false, 'kept', or 'ink' for a yellow that names no text colour
  const STATES = /:(hover|focus-visible|focus-within|focus|active|visited|disabled)\b/g;

  // A nested selector with each `&` replaced by what it stands for, to tell components apart: a name, not to match with.
  function unnested(rule) {
    let selector = rule?.selectorText || '';
    for (let up = rule?.parentRule; up && selector.includes('&'); up = up.parentRule) {
      const outer = up.selectorText;
      if (outer) selector = selector.replaceAll('&', () => outer);
    }
    return selector;
  }

  // A gradient from a vivid colour that stays to a light one that would not: mapped stop by stop it breaks in the
  // middle. Under light text it is a picture of its own and stays whole.
  function spans(surfaces, ctx) {
    const image = surfaces.find(op => op[0] === 'background-image');
    const stops = image ? stopsOf(ctx.follow(image[4] || image[3]), ctx) : [];
    return stops.some(c => kindOf(c, false) === 'kept' && lc(c)[1] > .1) && stops.some(c => kindOf(c, false) !== 'kept');
  }

  function keepBrand(ops, ctx, flags, info) {
    let fg, back;
    const surfaces = [];
    for (const op of ops) {
      if (op[0] === 'color') fg = op;
      else if (/^background(-color|-image)?$/.test(op[0]) && !(flags.strip && op[0] === 'background-image')) surfaces.push(op);
    }
    for (const op of surfaces) {
      back ||= ctx.surface(op[4] || op[3]);
    }
    if (!back?.a && fg && spans(surfaces, ctx) && lc(ctx.literal(fg[4] || fg[3]) || { r: 0, g: 0, b: 0 })[0] > .85) {
      for (const op of [fg, ...surfaces]) op[1] = op[3];
      return 'kept';
    }
    if (flags.mask || !back || back.a < 1) return false;
    const [L, a, b] = Color.toOk(back);
    const chroma = Math.hypot(a, b);
    if (chroma <= .1) return false;
    const selector = flags.rule?.selectorText || '';
    if (isRoot(selector)) return false;
    const name = unnested(flags.rule), base = name.replace(STATES, '');
    let keep = false;
    // A text colour that could not be read from a var() shorthand block still counts as one.
    const bright = Color.isVividLight(back) && (!!fg || !info.pending.some(([p]) => p === 'color'));
    if (fg) {
      const front = ctx.literal(fg[4] || fg[3]);
      // text of unknown colour: only a surface that certainly needs dark ink is kept
      if (!front) keep = bright;
      else {
        const lightness = Color.toOk(front)[0];
        keep = lightness > .85 || lightness < .45 && chroma > .12 && L > .65;
      }
      if (keep && base) ctx.branded.add(base);
    } else keep = base !== name && ctx.branded.has(base);
    const ink = !fg && !keep && bright;
    if (!keep && !ink) return false;
    for (const op of [fg, ...surfaces]) if (op) op[1] = op[3];
    // a hard shadow in the same colour widens the surface (a highlighted line of text)
    for (const op of ops) {
      if (ROLES.get(op[0]) === 'box' && surfaces.some(b => Color.parse(b[3]) && op[3].includes(b[3]))) op[1] = op[3];
    }
    return ink ? 'ink' : 'kept';
  }

  // text and background declared together: what was readable stays readable
  function keepContrast(ops) {
    let fg, bg;
    for (const op of ops) {
      if (op[0] === 'color') fg = op;
      else if (op[0] === 'background-color') bg = op;
    }
    if (!fg || !bg) return;
    const f0 = Color.parse(fg[3]), b0 = Color.parse(bg[3]), f1 = Color.parse(fg[1]), b1 = Color.parse(bg[1]);
    if (!f0 || !b0 || !f1 || !b1 || b0.a < 1 || f0.a < 1) return;
    const want = Math.min(4.5, Color.contrast(f0, b0));
    if (want < 4.5 || Color.contrast(f1, b1) >= want) return;
    const [L, a, b] = Color.toOk(f1);
    const up = Color.contrast(b1, { r: 255, g: 255, b: 255 }) >= Color.contrast(b1, { r: 0, g: 0, b: 0 });
    for (let k = 1; k <= 8; k++) {
      const c = Color.fromOk(L + ((up ? 1 : 0) - L) * k / 8, a * (1 - k / 8), b * (1 - k / 8), 1);
      if (Color.contrast(c, b1) >= want || k === 8) { fg[1] = Color.format(c); return; }
    }
  }

  E.values = { recolour, picturesIn, subjects, mapImages, ROLES, colourful, split, declarations, createContext, analyse, speaks, plan, companions, covers, kindOf, isInk, inked, TURNED };
})();
