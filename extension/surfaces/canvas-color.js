// Colour maths shared by the isolated and MAIN worlds. Pure: no DOM, no chrome.*.
// Every curve exists twice, numerically (mapRgb) and as CSS relative-colour syntax (wrap), with the same constants.
(() => {
  if (globalThis.DuskColor) return;

  const CANVAS = '#1e1e1e', TEXT = '#dddddd';
  const FAINT = .16; // alpha
  const NEUTRAL = .012; // chroma below which a surface may take the tint
  let tintA = 0, tintB = 0;

  const clamp = (lo, v, hi) => Math.min(hi, Math.max(lo, v));
  const step = v => clamp(0, v * 1000, 1); // 0/1 switch that CSS calc can express

  // ---- colour spaces -------------------------------------------------------
  const lin = c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
  const gam = c => c <= .0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - .055;

  function linToOk(r, g, b) {
    const l = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459929 * b);
    const m = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b);
    const s = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b);
    return [.2104542553 * l + .793617785 * m - .0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + .4505937099 * s,
      .0259040371 * l + .7827717662 * m - .808675766 * s];
  }
  function okToLin(L, a, b) {
    const l = (L + .3963377774 * a + .2158037573 * b) ** 3;
    const m = (L - .1055613458 * a - .0638541728 * b) ** 3;
    const s = (L - .0894841775 * a - 1.291485548 * b) ** 3;
    return [4.0767416621 * l - 3.3077115913 * m + .2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - .3413193965 * s,
      -.0041960863 * l - .7034186147 * m + 1.707614701 * s];
  }
  const toOk = c => linToOk(lin(c.r / 255), lin(c.g / 255), lin(c.b / 255));
  // Out-of-gamut results lose chroma, not lightness, so contrast is what the curve asked for.
  function fromOk(L, a, b, alpha) {
    let rgb = okToLin(L, a, b);
    const fits = v => v.every(x => x >= -.0005 && x <= 1.0005);
    if (!fits(rgb)) {
      let lo = 0, hi = 1;
      for (let i = 0; i < 12; i++) {
        const k = (lo + hi) / 2;
        if (fits(okToLin(L, a * k, b * k))) lo = k; else hi = k;
      }
      rgb = okToLin(L, a * lo, b * lo);
    }
    const [r, g, bl] = rgb.map(x => Math.round(clamp(0, gam(clamp(0, x, 1)), 1) * 255));
    return { r, g, b: bl, a: alpha };
  }

  // ---- parsing -------------------------------------------------------------
  const NAMED = ('aliceblue f0f8ff antiquewhite faebd7 aqua 00ffff aquamarine 7fffd4 azure f0ffff beige f5f5dc bisque ffe4c4 ' +
    'black 000000 blanchedalmond ffebcd blue 0000ff blueviolet 8a2be2 brown a52a2a burlywood deb887 cadetblue 5f9ea0 ' +
    'chartreuse 7fff00 chocolate d2691e coral ff7f50 cornflowerblue 6495ed cornsilk fff8dc crimson dc143c cyan 00ffff ' +
    'darkblue 00008b darkcyan 008b8b darkgoldenrod b8860b darkgray a9a9a9 darkgreen 006400 darkgrey a9a9a9 darkkhaki bdb76b ' +
    'darkmagenta 8b008b darkolivegreen 556b2f darkorange ff8c00 darkorchid 9932cc darkred 8b0000 darksalmon e9967a ' +
    'darkseagreen 8fbc8f darkslateblue 483d8b darkslategray 2f4f4f darkslategrey 2f4f4f darkturquoise 00ced1 darkviolet 9400d3 ' +
    'deeppink ff1493 deepskyblue 00bfff dimgray 696969 dimgrey 696969 dodgerblue 1e90ff firebrick b22222 floralwhite fffaf0 ' +
    'forestgreen 228b22 fuchsia ff00ff gainsboro dcdcdc ghostwhite f8f8ff gold ffd700 goldenrod daa520 gray 808080 green 008000 ' +
    'greenyellow adff2f grey 808080 honeydew f0fff0 hotpink ff69b4 indianred cd5c5c indigo 4b0082 ivory fffff0 khaki f0e68c ' +
    'lavender e6e6fa lavenderblush fff0f5 lawngreen 7cfc00 lemonchiffon fffacd lightblue add8e6 lightcoral f08080 lightcyan e0ffff ' +
    'lightgoldenrodyellow fafad2 lightgray d3d3d3 lightgreen 90ee90 lightgrey d3d3d3 lightpink ffb6c1 lightsalmon ffa07a ' +
    'lightseagreen 20b2aa lightskyblue 87cefa lightslategray 778899 lightslategrey 778899 lightsteelblue b0c4de lightyellow ffffe0 ' +
    'lime 00ff00 limegreen 32cd32 linen faf0e6 magenta ff00ff maroon 800000 mediumaquamarine 66cdaa mediumblue 0000cd ' +
    'mediumorchid ba55d3 mediumpurple 9370db mediumseagreen 3cb371 mediumslateblue 7b68ee mediumspringgreen 00fa9a ' +
    'mediumturquoise 48d1cc mediumvioletred c71585 midnightblue 191970 mintcream f5fffa mistyrose ffe4e1 moccasin ffe4b5 ' +
    'navajowhite ffdead navy 000080 oldlace fdf5e6 olive 808000 olivedrab 6b8e23 orange ffa500 orangered ff4500 orchid da70d6 ' +
    'palegoldenrod eee8aa palegreen 98fb98 paleturquoise afeeee palevioletred db7093 papayawhip ffefd5 peachpuff ffdab9 ' +
    'peru cd853f pink ffc0cb plum dda0dd powderblue b0e0e6 purple 800080 rebeccapurple 663399 red ff0000 rosybrown bc8f8f ' +
    'royalblue 4169e1 saddlebrown 8b4513 salmon fa8072 sandybrown f4a460 seagreen 2e8b57 seashell fff5ee sienna a0522d ' +
    'silver c0c0c0 skyblue 87ceeb slateblue 6a5acd slategray 708090 slategrey 708090 snow fffafa springgreen 00ff7f ' +
    'steelblue 4682b4 tan d2b48c teal 008080 thistle d8bfd8 tomato ff6347 turquoise 40e0d0 violet ee82ee wheat f5deb3 ' +
    'white ffffff whitesmoke f5f5f5 yellow ffff00 yellowgreen 9acd32').split(' ');
  const names = new Map();
  for (let i = 0; i < NAMED.length; i += 2) names.set(NAMED[i], NAMED[i + 1]);

  function hex(h) {
    if (h.length === 3 || h.length === 4) h = [...h].map(c => c + c).join('');
    if (h.length !== 6 && h.length !== 8) return null;
    const n = i => parseInt(h.slice(i, i + 2), 16);
    return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) / 255 : 1 };
  }

  const num = (t, pct = 1) => t === 'none' ? 0 : t.endsWith('%') ? parseFloat(t) / 100 * pct : Number(t);
  const hue = t => {
    if (t === 'none') return 0;
    const v = parseFloat(t);
    return t.endsWith('turn') ? v * 360 : t.endsWith('grad') ? v * .9 : t.endsWith('rad') ? v * 180 / Math.PI : v;
  };

  function hslRgb(h, s, l) {
    h = ((h % 360) + 360) % 360;
    const f = n => { const k = (n + h / 30) % 12; return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
    return [f(0), f(8), f(4)];
  }

  // CIE Lab (D50) -> linear sRGB
  function labLin(L, a, b) {
    const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200;
    const inv = f => f ** 3 > 216 / 24389 ? f ** 3 : (116 * f - 16) * 27 / 24389;
    const X = inv(fx) * .9642956764, Y = inv(fy), Z = inv(fz) * .8251046025;
    const x = .955473421 * X - .023098537 * Y + .063259309 * Z;
    const y = -.028369706 * X + 1.009995458 * Y + .021041399 * Z;
    const z = .012314002 * X - .020507697 * Y + 1.330365909 * Z;
    return [3.240969942 * x - 1.53738318 * y - .498610761 * z,
      -.969243636 * x + 1.875967502 * y + .041555057 * z,
      .05563008 * x - .203976959 * y + 1.056971514 * z];
  }

  function parseFunction(name, body) {
    const t = body.replace(/[,/]/g, ' ').trim().split(/\s+/);
    let space;
    if (name === 'color') space = t.shift();
    if (t.length < 3 || t.length > 4) return null;
    const alpha = t.length === 4 ? clamp(0, num(t[3]), 1) : 1;
    let rgb = null, linear = null;
    const polar = (C, H) => [C * Math.cos(H * Math.PI / 180), C * Math.sin(H * Math.PI / 180)];
    switch (name) {
      case 'rgb': case 'rgba':
        rgb = t.slice(0, 3).map(v => num(v, 255) / 255);
        break;
      case 'hsl': case 'hsla':
        rgb = hslRgb(hue(t[0]), clamp(0, parseFloat(t[1]) / 100 || 0, 1), clamp(0, parseFloat(t[2]) / 100 || 0, 1));
        break;
      case 'hwb': {
        const w = parseFloat(t[1]) / 100 || 0, k = parseFloat(t[2]) / 100 || 0;
        rgb = w + k >= 1 ? [w / (w + k), w / (w + k), w / (w + k)] : hslRgb(hue(t[0]), 1, .5).map(v => v * (1 - w - k) + w);
        break;
      }
      case 'oklab': linear = okToLin(num(t[0]), num(t[1], .4), num(t[2], .4)); break;
      case 'oklch': linear = okToLin(num(t[0]), ...polar(num(t[1], .4), hue(t[2]))); break;
      case 'lab': linear = labLin(num(t[0], 100), num(t[1], 125), num(t[2], 125)); break;
      case 'lch': linear = labLin(num(t[0], 100), ...polar(num(t[1], 150), hue(t[2]))); break;
      case 'color': {
        const v = t.slice(0, 3).map(x => num(x));
        if (space === 'srgb') rgb = v;
        else if (space === 'srgb-linear') linear = v;
        else if (space === 'display-p3') {
          const [r, g, b] = v.map(lin);
          linear = [1.22494018 * r - .22494018 * g, -.04205695 * r + 1.04205695 * g, -.01963755 * r - .07863605 * g + 1.0982736 * b];
        } else return null;
        break;
      }
      default: return null;
    }
    if (linear) rgb = linear.map(v => gam(clamp(0, v, 1)));
    if (!rgb.every(Number.isFinite) || !Number.isFinite(alpha)) return null;
    const [r, g, b] = rgb.map(v => Math.round(clamp(0, v, 1) * 255));
    return { r, g, b, a: alpha };
  }

  const cache = new Map();
  function parse(css) {
    if (typeof css !== 'string') return null;
    let v = cache.get(css);
    if (v !== undefined) return v;
    const s = css.trim().toLowerCase();
    v = null;
    if (s[0] === '#') { if (/^#[0-9a-f]+$/.test(s)) v = hex(s.slice(1)); }
    else if (s === 'transparent') v = { r: 0, g: 0, b: 0, a: 0 };
    else if (names.has(s)) v = hex(names.get(s));
    else {
      // literal functions only: nested functions (var, calc, from ...) are not literals
      const m = /^(rgba?|hsla?|hwb|oklab|oklch|lab|lch|color)\(([^()]*)\)$/.exec(s);
      if (m && !/\bfrom\b/.test(m[2])) v = parseFunction(m[1], m[2]);
    }
    if (cache.size > 5000) cache.clear();
    cache.set(css, v);
    return v;
  }

  // ---- curves --------------------------------------------------------------
  // Lightness moves, hue stays.
  // bg:     light surfaces go dark (white -> .235), mid and dark colours stay, vivid light colours stop at .58
  //         so that lifted text remains readable on them.
  // tint:   bg for a background colour. A faint black (a track, a pill, a hover state) sets its box apart by darkening
  //         what is under it, which nothing does on a dark page: white does there.
  // text:   lifted to at least .94 - .35 L. Very dark text also loses up to half its chroma, or navy greys
  //         would turn periwinkle. Very saturated reds and magentas, which icons draw with currentColor, are lifted up
  //         to .08 less, or they turn pink. Text that was light already is untouched.
  // paint:  graphics need less contrast than text, so saturated mid-light fills are lifted up to .2 less and a brand
  //         red stays red. Dark fills are lifted like text.
  // border: neutrals -> .30 + .35 (1 - L); vivid borders keep more of their own lightness. A white border on a
  //         light page is a gutter, not a line, so it goes to the canvas.
  // shadow: dark and vivid stay; light neutrals go dark (pure white -> canvas, so white fades still fade).
  // Surfaces and borders that are near-neutral take the theme tint.
  function mapOk(L, a, b, role) {
    const C = Math.hypot(a, b);
    let l = L, k = 1;
    if (role === 'bg' || role === 'tint') l = Math.max(.18, Math.min(L, .835 - L * .6 + Math.min(C * 1.2, .2), Math.max(.58, 1.396 - L * 1.2)));
    else if (role === 'text') {
      l = Math.max(L, .94 - L * .35 - clamp(0, Math.min((C - .18) * 1.5, L - .55), .08));
      k = clamp(.5, (L - .1) * 2, 1);
    } else if (role === 'paint') {
      l = Math.max(L, .94 - L * .35 - clamp(0, Math.min((C - .08) * 2, L - .4), .2));
      k = clamp(.5, (L - .1) * 2, 1);
    } else if (role === 'border') {
      const base = .65 - L * .35 - Math.max(0, L - .97) * 2.3;
      l = Math.min(Math.max(L, base), base + Math.min(C * 1.8, .3));
    } else if (role === 'shadow') {
      l = L + (.12 + Math.max(0, L - .94) * 1.9 - L) * step(L - .4) * step(.08 - C);
    }
    const t = role === 'bg' || role === 'tint' || role === 'border' ? step(NEUTRAL - C) : 0;
    return [l, a * k + tintA * t, b * k + tintB * t];
  }

  function mapRgb(c, role) {
    const [L, a, b] = toOk(c);
    // dark translucent scrims are already what a dark theme wants
    if (role === 'tint' && c.a <= FAINT && L < .4) return { r: 255, g: 255, b: 255, a: c.a };
    if ((role === 'bg' || role === 'tint') && c.a < .9 && L < .3) return { ...c };
    const [l, A, B] = mapOk(L, a, b, role);
    if (Math.abs(l - L) < .002 && Math.abs(A - a) < .001 && Math.abs(B - b) < .001) return { ...c };
    return fromOk(l, A, B, c.a);
  }

  // The same curves as relative colour syntax. Chrome re-parses these for every element that uses a var(), so
  // they are kept short. (oklch would be shorter still, but Chrome drops the hue of pale colours there.)
  const n = v => String(Math.round(v * 10000) / 10000);
  const DARK_CHROMA = 'clamp(.5, (l - .1) * 2, 1)';
  const BORDER = '.65 - l * .35 - max(0, l - .97) * 2.3';
  const CURVES = {
    tint: `max(.18, min(l, .835 - l * .6 + min(hypot(a, b) * 1.2, .2), max(.58, 1.396 - l * 1.2)), min(clamp(0, (.4 - l) * 1000, 1), clamp(0, (${FAINT} - alpha) * 1000 + 1, 1)))`,
    bg: 'max(.18, min(l, .835 - l * .6 + min(hypot(a, b) * 1.2, .2), max(.58, 1.396 - l * 1.2)))',
    text: 'max(l, .94 - l * .35 - clamp(0, min((hypot(a, b) - .18) * 1.5, l - .55), .08))',
    paint: 'max(l, .94 - l * .35 - clamp(0, min((hypot(a, b) - .08) * 2, l - .4), .2))',
    border: `min(max(l, ${BORDER}), ${BORDER} + min(hypot(a, b) * 1.8, .3))`,
    shadow: 'calc(l + (.12 + max(0, l - .94) * 1.9 - l) * clamp(0, (l - .4) * 1000, 1) * clamp(0, (.08 - hypot(a, b)) * 1000, 1))',
  };
  function wrap(value, role) {
    let a = 'a', b = 'b';
    if (role === 'text' || role === 'paint') {
      a = `calc(a * ${DARK_CHROMA})`;
      b = `calc(b * ${DARK_CHROMA})`;
    } else if ((tintA || tintB) && (role === 'bg' || role === 'tint' || role === 'border')) {
      const neutral = `clamp(0, (${n(NEUTRAL)} - hypot(a, b)) * 1000, 1)`;
      a = `calc(a + ${n(tintA)} * ${neutral})`;
      b = `calc(b + ${n(tintB)} * ${neutral})`;
    }
    return `oklab(from ${value} ${CURVES[role]} ${a} ${b} / alpha)`;
  }

  // `share` of the way from b to a, where share is a CSS number (a custom property that is 0 or 1)
  const mix = (a, share, b) => `color-mix(in oklab, ${a} calc(${share} * 100%), ${b})`;
  // on a surface that stays as designed (--dusk-l: 0) a colour stays as written too
  const follow = (mapped, original) => mix(mapped, 'var(--dusk-l, 1)', original);

  // Yellows, ambers and light oranges (hues from about 50 degrees), and the brightest limes, greens and mints: brand
  // surfaces that turn to mud when darkened, or so bright that only dark ink reads on them. Deeper greens, and cyan,
  // darken into themselves and often carry white.
  const isVividLight = c => {
    if (c.a < 1) return false;
    const [L, a, b] = toOk(c);
    const hue = Math.atan2(b, a) * 180 / Math.PI;
    return L > .74 && Math.hypot(a, b) > .12 && hue > 50 && hue < (L > .78 ? 170 : 118);
  };
  const INK = '#1a1a1a';

  const format = c => c.a >= 1 ? `rgb(${c.r}, ${c.g}, ${c.b})` : `rgba(${c.r}, ${c.g}, ${c.b}, ${n(c.a)})`;

  const KEEP = /^(inherit|initial|unset|revert|revert-layer|transparent|currentcolor|canvas|canvastext|linktext|visitedtext|activetext|buttonface|buttontext|buttonborder|field|fieldtext|highlight|highlighttext|selecteditem|selecteditemtext|mark|marktext|graytext|accentcolor|accentcolortext|-webkit-focus-ring-color|-webkit-link|-webkit-activelink)$/i;

  // one colour token: a single function or a single var()
  function single(v) {
    if (!/^[a-z-]+\(/i.test(v) || v[v.length - 1] !== ')') return false;
    let depth = 0;
    for (let i = 0; i < v.length; i++) {
      if (v[i] === '(') depth++;
      else if (v[i] === ')' && --depth === 0) return i === v.length - 1;
    }
    return false;
  }

  function map(value, role) {
    if (typeof value !== 'string') return null;
    const v = value.trim();
    if (KEEP.test(v)) return v;
    const c = parse(v);
    if (c) {
      if (c.a === 0) return v;
      const m = mapRgb(c, role);
      return m.r === c.r && m.g === c.g && m.b === c.b ? v : format(m);
    }
    if (single(v) && /^(var|rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark|contrast-color)\(/i.test(v)) return wrap(v, role);
    return null;
  }

  // OKLab offset given to neutral surfaces and borders
  function setTint(a, b) {
    tintA = a || 0;
    tintB = b || 0;
  }

  const luminance = c => .2126 * lin(c.r / 255) + .7152 * lin(c.g / 255) + .0722 * lin(c.b / 255);
  const contrast = (x, y) => {
    const a = luminance(x), b = luminance(y);
    return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
  };

  globalThis.DuskColor = {
    CANVAS, TEXT, parse, map, mapRgb, setTint,
    // used by the engine
    wrap, format, contrast, toOk, fromOk, isVividLight, INK, mix, follow,
  };
})();
