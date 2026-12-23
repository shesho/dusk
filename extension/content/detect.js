// Is the page already dark? Looks only at what the page itself paints: exactly while Dusk is not applying (or inside
// DuskEngine.withOriginals), and from what Dusk noted beside the backgrounds it rewrote while it is.
(() => {
  if (globalThis.DuskDetect) return;

  const XS = [0.04, 0.27, 0.5, 0.73, 0.96];
  const YS = [0.2, 0.45, 0.7, 0.93];
  const COLUMN = [4, 5, 6, 7, 8, 9, 10, 11]; // looks at XS[1] and XS[2]
  const OPAQUE = 0.9;
  const LIGHTENS = 0.2; // luminance from which a translucent layer lightens what is behind it
  const DARK_LUMINANCE = 0.12; // about #616161
  const GLASS = 0.25; // up to here translucent panels may be glass on a dark page: the text on them tells
  const FEW_WORDS = 40; // characters: what a veil over the page says ("Loading...")
  const MAJORITY = 0.6;
  const CHROME_DARK_CANVAS = { r: 18, g: 18, b: 18, a: 1 };
  const WHITE = { r: 255, g: 255, b: 255, a: 1 };
  const THEME_NAME = /theme|color-?mode|color-?scheme|appearance|^data-mode$|^dark$/i;
  const THEME_WORD = /dark|light|night|theme|mode/i;
  const INERT_TAGS = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'NOSCRIPT', 'TEMPLATE']);

  const UNSET = 'rgba(1, 2, 3, 0)'; // --dusk-bg where nothing is noted (base.css)
  const CLEAR = 'rgba(0, 0, 0, 0)';
  const COLOR = /#[\da-f]+\b|(?:rgba?|hsla?|hwb|oklab|oklch|lab|lch|color)\([^()]*\)|\b[a-z]+\b/gi;

  // Any CSS colour Chrome understands read back as sRGB; through a canvas, which is slow, only for the rare ones.
  let context;
  const colors = new Map();
  const rgba = (css) => {
    let c = globalThis.DuskColor.parse(css) || colors.get(css);
    if (c) return c;
    if (!context) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      context = canvas.getContext('2d', { willReadFrequently: true });
    }
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = 'transparent';
    context.fillStyle = css;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
    c = { r, g, b, a: a / 255 };
    if (colors.size > 500) colors.clear();
    colors.set(css, c);
    return c;
  };

  const luminance = ({ r, g, b }) => {
    const lin = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  };

  // The background the page itself gives an element. While Dusk is applying, its rules note it (values.js); it never
  // paints where the page paints nothing, so an empty computed value needs no note.
  const authored = (el, style) => {
    let { backgroundColor: color, backgroundImage: image } = style;
    if (color !== CLEAR) {
      const noted = style.getPropertyValue('--dusk-bg');
      if (noted && noted !== UNSET) color = noted;
      else if (globalThis.DuskBackdrop?.greys(el)) color = CLEAR; // that grey is Dusk's
    }
    if (image !== 'none') image = style.getPropertyValue('--dusk-bi').trim() || image;
    return { color, image };
  };

  // What an element's own background shows: a colour whose `a` counts the opacity of what it is in, and whether it
  // hides what is behind it.
  const layerOf = (el) => {
    const style = getComputedStyle(el);
    const background = authored(el, style);
    let color = rgba(background.color);
    const { image } = background;
    if (image !== 'none' && !image.includes('url(')) {
      const stops = (image.match(COLOR) || []).map(globalThis.DuskColor.parse).filter(Boolean);
      const weight = stops.reduce((sum, s) => sum + s.a, 0);
      if (weight / (stops.length || 1) >= OPAQUE) {
        const mean = (k) => stops.reduce((sum, s) => sum + s[k] * s.a, 0) / weight;
        color = { r: mean('r'), g: mean('g'), b: mean('b'), a: 1 };
      } else if (!color.a && stops.length && stops.every((s) => s.a >= 0.5)) {
        const mean = (k) => stops.reduce((sum, s) => sum + s[k], 0) / stops.length;
        color = { r: mean('r'), g: mean('g'), b: mean('b'), a: mean('a') }; // glass
      }
    }
    let { a } = color;
    let solid = a >= OPAQUE;
    if (!a) return { color, solid };
    for (let node = el; node; node = node.parentElement) {
      if (node !== el && node === document.documentElement) break;
      const opacity = +getComputedStyle(node).opacity;
      a *= opacity;
      if (opacity < OPAQUE) solid = false;
    }
    // only part of such a layer shows, or not in its own colour
    if (!solid && (style.mixBlendMode !== 'normal' || style.maskImage !== 'none')) a = 0;
    return { color: { ...color, a }, solid, flows: /^(static|relative)$/.test(style.position) };
  };

  // Dark text on it, or light? As the page wrote it.
  const inkIsLight = (el) => {
    const style = getComputedStyle(el);
    const tokens = (document.documentElement.getAttribute('data-dusk') || '').split(/\s+/);
    const noted = tokens.includes('on') && !tokens.includes('raw') && style.getPropertyValue('--dusk-o');
    return luminance(rgba(noted || style.color)) > 0.4;
  };

  // A light veil laid over the whole page while something loads.
  const isVeil = (el) => {
    const box = el.getBoundingClientRect();
    return box.width >= innerWidth * 0.9 && box.height >= innerHeight * 0.9 && el.textContent.trim().length < FEW_WORDS;
  };

  // The colour an element shows by itself, or null when it does not decide the point.
  const paint = (el) => {
    const { color, solid } = layerOf(el);
    return solid ? { ...color, a: 1 } : null;
  };

  const shadowOf = (el) => globalThis.chrome?.dom?.openOrClosedShadowRoot?.(el) || el.shadowRoot;

  // Elements under a point, topmost first, looking inside shadow roots.
  const stack = (scope, x, y, depth = 0) =>
    scope.elementsFromPoint(x, y).flatMap((el) => {
      if (depth > 0 && el.getRootNode() !== scope) return [];
      const inner = depth < 4 && el instanceof HTMLElement ? shadowOf(el) : null;
      return inner ? [...stack(inner, x, y, depth + 1), el] : [el];
    });

  const usedSchemeIsDark = () => {
    const style = getComputedStyle(document.documentElement);
    let value = style.getPropertyValue('--dusk-cs').trim() || style.colorScheme;
    if (value === 'normal') value = document.querySelector('meta[name="color-scheme" i]')?.content || '';
    return /\bdark\b/.test(value) && (!/\blight\b/.test(value) || matchMedia('(prefers-color-scheme: dark)').matches);
  };

  const own = (el) => {
    if (!el) return { bare: true, color: null };
    const background = authored(el, getComputedStyle(el));
    return { bare: rgba(background.color).a === 0 && background.image === 'none', color: paint(el) };
  };

  const run = () => {
    const root = document.documentElement;
    const html = own(root);
    const body = own(document.body);
    const bare = html.bare && body.bare;
    // The body's background only reaches the whole canvas when html has none.
    const canvas = html.color || (html.bare && body.color) || (usedSchemeIsDark() ? CHROME_DARK_CANVAS : WHITE);
    const canvasDark = luminance(canvas) < DARK_LUMINANCE;
    // the noted scheme too: under Dusk light-dark() and system colours compute the same whichever the page asks for
    const seen = [canvas, getComputedStyle(root).getPropertyValue('--dusk-cs')];
    if (!innerWidth || !innerHeight) return { dark: canvasDark, firm: false, bare, seen: JSON.stringify(seen) };

    const height = Math.max(root.scrollHeight, innerHeight);
    // what the page's sections lie on: a body as tall as the page, whatever colour is behind it
    const ground = body.color && document.body.getBoundingClientRect().height >= 0.9 * height ? body.color : canvas;
    const groundDark = luminance(ground) < DARK_LUMINANCE;
    const painted = new Map();
    let dark = 0;
    let firmDark = 0; // points where something of the page's hides the canvas
    let firmLight = 0;
    let column = 0; // light points of the second and third columns, on something as tall as the window
    const looks = [];
    for (const x of XS) for (const y of YS) looks.push(stack(document, x * innerWidth, y * innerHeight).filter((el) => el !== root));
    const top = looks[0][0];
    const veil = top && [top, top.parentElement, top.parentElement?.parentElement].find((el) => el && el !== document.body && el !== root &&
      looks.every((all) => all[0] && el.contains(all[0])) && !layerOf(el).solid && layerOf(el).color.a > 0 && isVeil(el));
    for (const all of looks) {
      let hit = null;
      let color = canvas;
      // Translucent light panels make a page light even over a dark colour (a mail client over a wallpaper, whose
      // fallback is dark). A translucent dark layer is looked through: it is as likely to dim a light page for a
      // while (the backdrop of a dialog). Unless it is on such a panel and part of the page's flow.
      const panels = [];
      for (const el of all) {
        if (el === veil) continue;
        if (!painted.has(el)) painted.set(el, layerOf(el));
        const layer = painted.get(el);
        if (layer.solid) {
          hit = el;
          color = { ...layer.color, a: 1 };
          break;
        }
        if (layer.color.a > 0) panels.push({ ...layer.color, light: luminance(layer.color) >= LIGHTENS, flows: layer.flows });
      }
      let lit = false;
      for (const panel of panels.reverse()) {
        if (!panel.light && !(lit && panel.flows)) continue;
        lit = true;
        color = over(panel, color);
      }
      seen.push(color);
      const bright = luminance(color);
      const isDark = bright < DARK_LUMINANCE || lit && bright < GLASS && inkIsLight(all[0]);
      if (hit && hit !== document.body) isDark ? firmDark++ : firmLight++;
      if (hit && !isDark && COLUMN.includes(looks.indexOf(all)) && hit.getBoundingClientRect().height >= innerHeight) column++;
      if (!isDark) continue;
      // A dark section (a hero, a footer) on a light page is not a dark page.
      if (hit && !groundDark && hit.getBoundingClientRect().height < 0.6 * height) continue;
      dark++;
    }
    // `seen`: tells apart one look of the page from another
    // `firm`: decided by what is on the page, not by a canvas that may be showing only while a view is on its way
    const enough = MAJORITY * looks.length;
    // a light column down the middle of dark margins is what is read
    const isDark = dark >= enough && column < 7;
    return { dark: isDark, firm: (isDark ? firmDark : firmLight) >= enough, bare, seen: JSON.stringify(seen) };
  };

  // What is behind an element's text, as painted now; null where a picture makes that unknowable.
  const behind = (el) => {
    const layers = [];
    for (let node = el; node; node = node.parentElement || node.getRootNode().host) {
      const { backgroundColor, backgroundImage } = getComputedStyle(node);
      if (backgroundImage !== 'none') return null;
      const color = rgba(backgroundColor);
      if (color.a > 0) layers.push(color);
      if (color.a >= OPAQUE) break;
    }
    let base = usedSchemeIsDark() ? CHROME_DARK_CANVAS : WHITE;
    for (const layer of layers.reverse()) base = over(layer, base);
    return base;
  };

  const over = (top, under) => {
    const mix = (k) => top[k] * top.a + under[k] * (1 - top.a);
    return { r: mix('r'), g: mix('g'), b: mix('b'), a: 1 };
  };

  // While Dusk is applying: is there text that can barely be told from what is behind it (contrast under 2, in a
  // tenth or more of what is looked at)? Asked when a sheet could not be read.
  const washedOut = () => {
    if (!document.body) return false;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const seen = new Set();
    let bad = 0;
    for (let node, visited = 0; seen.size < 200 && visited < 3000 && (node = walker.nextNode()); visited++) {
      const el = node.parentElement;
      if (!el || seen.has(el) || !/\S/.test(node.data) || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      const box = el.getBoundingClientRect();
      if (box.width < 2 || box.height < 2 || box.right <= 0) continue; // text kept for screen readers
      const background = behind(el);
      if (!background) continue;
      seen.add(el);
      const ink = luminance(over(rgba(getComputedStyle(el).color), background));
      const paper = luminance(background);
      if ((Math.max(ink, paper) + 0.05) / (Math.min(ink, paper) + 0.05) < 2) bad++;
    }
    return bad > 0 && bad >= seen.size * 0.1;
  };

  // Calls onMaybeChanged after changes that could switch the page's theme: debounced, at most once
  // a second. While it keeps returning false the interval backs off, unless a theme attribute moves.
  const watch = (onMaybeChanged) => {
    const MIN = 1000;
    const MAX = 30000;
    let interval = MIN;
    let last = performance.now();
    let timer = 0;
    let due = 0;
    let stopped = false;
    let themeNamed = false; // something called after a theme has changed

    const look = () => {
      timer = 0;
      if (stopped) return;
      // what is on the page now is a picture of it
      if (document.activeViewTransition) {
        clearTimeout(timer);
        due = performance.now() + 100;
        timer = setTimeout(fire, 100);
        return;
      }
      last = performance.now();
      const named = themeNamed;
      themeNamed = false;
      interval = onMaybeChanged(named) ? MIN : Math.min(interval * 2, MAX);
    };
    // Just after a frame, style and layout are clean, and looking costs next to nothing.
    const fire = () => (document.hidden ? look() : requestAnimationFrame(() => setTimeout(look)));
    const schedule = (themed) => {
      if (themed) {
        interval = MIN;
        themeNamed = true;
      }
      const at = Math.max(performance.now() + 100, last + interval);
      if (timer && due <= at) return;
      clearTimeout(timer);
      due = at;
      timer = setTimeout(fire, at - performance.now());
    };

    const words = (value) => (value || '').split(/\s+/).filter((w) => THEME_WORD.test(w)).sort().join(' ');
    const observer = new MutationObserver((records) => {
      let relevant = false;
      let themed = false;
      for (const r of records) {
        if (r.type === 'attributes') {
          const name = r.attributeName;
          const value = r.target.getAttribute(name);
          const named = THEME_NAME.test(name);
          if (value === r.oldValue || !(named || name === 'class' || name === 'style')) continue;
          relevant = true;
          themed ||= named || (name === 'class' && words(value) !== words(r.oldValue));
        } else {
          const nodes = [...r.addedNodes, ...r.removedNodes];
          if (!nodes.some((n) => n.nodeType === 1 && !INERT_TAGS.has(n.tagName))) continue;
          relevant = true;
          if (nodes.includes(document.body)) observeAll();
        }
      }
      if (relevant) schedule(themed);
    });
    const observeAll = () => {
      const attributes = { attributes: true, attributeOldValue: true };
      observer.observe(document.documentElement, { ...attributes, childList: true });
      if (document.body) observer.observe(document.body, { ...attributes, childList: true });
    };
    observeAll();
    // Going to another view of the page usually changes only what is deep inside it, which is not observed: look a few
    // times while the view arrives, however long the interval has grown.
    const arrivals = [];
    const onEntry = ({ navigationType }) => {
      if (navigationType !== 'push' && navigationType !== 'traverse') return;
      arrivals.splice(0).forEach(clearTimeout);
      interval = MIN;
      for (const ms of [100, 500, 1500, 4000]) arrivals.push(setTimeout(fire, ms));
    };
    globalThis.navigation?.addEventListener('currententrychange', onEntry);
    return () => {
      stopped = true;
      globalThis.navigation?.removeEventListener('currententrychange', onEntry);
      arrivals.forEach(clearTimeout);
      observer.disconnect();
      clearTimeout(timer);
    };
  };

  globalThis.DuskDetect = { run, watch, washedOut };
})();
