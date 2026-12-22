// Computed CSS colour strings -> sRGB, plus contrast and hue. Pure; the tests do not borrow the extension's maths.
const gamma = (v) => 255 * Math.min(1, Math.max(0, v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
const linear = (v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);

function oklabToRgb(L, a, b) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    gamma(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    gamma(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    gamma(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

export function toOklab([r, g, b]) {
  const [x, y, z] = [linear(r), linear(g), linear(b)];
  const l = Math.cbrt(0.4122214708 * x + 0.5363325363 * y + 0.0514459929 * z);
  const m = Math.cbrt(0.2119034982 * x + 0.6806995451 * y + 0.1073969566 * z);
  const s = Math.cbrt(0.0883024619 * x + 0.2817188376 * y + 0.6299787005 * z);
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

// Returns [r, g, b, a] with r, g, b in 0..255 and a in 0..1.
export function parse(css) {
  if (css === 'transparent') return [0, 0, 0, 0];
  const fn = css.match(/^([a-z-]+)\((.*)\)$/i);
  if (!fn) throw new Error('unparsed colour: ' + css);
  const [, name, body] = fn;
  const space = name === 'color' ? body.trim().split(/\s+/)[0] : null;
  const parts = (space ? body.trim().slice(space.length) : body)
    .split(/[\s,/]+/)
    .filter(Boolean)
    .map((p) => (p === 'none' ? 0 : p.endsWith('%') ? parseFloat(p) / 100 : Number(p)));
  if (parts.some(Number.isNaN)) throw new Error('unparsed colour: ' + css);
  const alpha = parts[3] ?? 1;
  if (name === 'rgb' || name === 'rgba') return [parts[0], parts[1], parts[2], alpha];
  if (name === 'oklab') return [...oklabToRgb(parts[0], parts[1], parts[2]), alpha];
  if (name === 'oklch') {
    const h = (parts[2] * Math.PI) / 180;
    return [...oklabToRgb(parts[0], parts[1] * Math.cos(h), parts[1] * Math.sin(h)), alpha];
  }
  if (space === 'srgb' || space === 'display-p3') return [parts[0] * 255, parts[1] * 255, parts[2] * 255, alpha];
  if (space === 'srgb-linear') return [gamma(parts[0]), gamma(parts[1]), gamma(parts[2]), alpha];
  throw new Error('unparsed colour: ' + css);
}

const rgba = (c) => (typeof c === 'string' ? parse(c) : c);

export const over = (top, bottom) => {
  const [t, b] = [rgba(top), rgba(bottom)];
  const a = t[3] ?? 1;
  return [0, 1, 2].map((i) => t[i] * a + b[i] * (1 - a)).concat(1);
};

export const luminance = (c) => {
  const [r, g, b] = rgba(c);
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
};

export const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

// Hue angle in degrees and chroma, in OKLab.
export const hue = (c) => {
  const { a, b } = toOklab(rgba(c));
  return { h: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360, c: Math.hypot(a, b) };
};

export const hueDistance = (x, y) => {
  const d = Math.abs(hue(x).h - hue(y).h) % 360;
  return d > 180 ? 360 - d : d;
};
