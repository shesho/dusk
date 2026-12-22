// Generated logos, mattes, codes and look-alikes for images.test.mjs.
import { encode } from '../lib/png.mjs';

const CLEAR = [0, 0, 0, 0];
const WHITE = [255, 255, 255, 255];
const BLACK = [0, 0, 0, 255];
const NAVY = [10, 42, 107, 255];
const RED = [219, 0, 17, 255];
const BLUE = [20, 110, 230, 255];
const YELLOW = [255, 203, 5, 255];
const GREY = [119, 119, 119, 255];

// Deterministic grain, -amount..amount.
const grain = (x, y, amount) => (((Math.imul(x * 374761393 + y * 668265263, 1274126177) >>> 17) % (2 * amount + 1)) - amount);
const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
const shade = (r, g, b, a = 255) => [clamp(r), clamp(g), clamp(b), a];

// 3x3 supersampling: anti-aliased edges, as real artwork has.
const smooth = (width, height, paint) =>
  encode(width, height, (x, y) => {
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 0;
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        const c = paint(x + (i + 0.5) / 3, y + (j + 0.5) / 3);
        r += c[0] * c[3];
        g += c[1] * c[3];
        b += c[2] * c[3];
        a += c[3];
      }
    }
    return a ? [clamp(r / a), clamp(g / a), clamp(b / a), clamp(a / 9)] : CLEAR;
  });

// Bold lettering: a row of rings and stems `size` tall from (left, top). True on ink.
const lettering = (x, y, left, top, size, letters) => {
  const cell = size * 0.8;
  const i = Math.floor((x - left) / cell);
  if (i < 0 || i >= letters || y < top || y >= top + size) return false;
  const u = x - left - i * cell;
  const v = y - top;
  const stroke = size * 0.2;
  if (i % 3 === 0) {
    const d = Math.hypot((u - size * 0.32) / 0.66, v - size / 2);
    return d < size / 2 && d > size / 2 - stroke;
  }
  if (i % 3 === 1) return u < stroke || (u < size * 0.62 && (v < stroke || Math.abs(v - size / 2) < stroke / 2));
  return u < stroke || (u >= size * 0.42 && u < size * 0.42 + stroke) || Math.abs(v - size / 2) < stroke / 2 && u < size * 0.6;
};

const wordmark = (width, height, colour, ground = CLEAR) => {
  const size = Math.round(height * 0.56);
  const letters = Math.floor((width - 12) / (size * 0.8));
  return smooth(width, height, (x, y) => (lettering(x, y, 6, height * 0.22, size, letters) ? colour : ground));
};

// A coloured mark followed by lettering.
const lockup = (width, height, mark, ink, ground = CLEAR, inner = null) => {
  const size = Math.round(height * 0.55);
  const left = height + 8;
  const letters = Math.floor((width - left - 4) / (size * 0.8));
  return smooth(width, height, (x, y) => {
    if (inner && x > height * 0.3 && x < height * 0.7 && y > height * 0.3 && y < height * 0.7) return inner;
    if (x > 3 && x < height - 3 && y > 3 && y < height - 3) return mark;
    return lettering(x, y, left, height * 0.22, size, letters) ? ink : ground;
  });
};

// --- QR, version 1-L, byte mode (up to 17 bytes) ------------------------------------------------

export const QR_TEXT = 'DUSK-QR-12345';

function qrModules(text) {
  const bits = [];
  const push = (value, length) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >> i) & 1);
  };
  push(4, 4);
  push(text.length, 8);
  for (const c of text) push(c.charCodeAt(0), 8);
  push(0, Math.min(4, 152 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let i = 0; data.length < 19; i++) data.push(i % 2 ? 0x11 : 0xec);

  // Reed-Solomon, 7 check bytes, GF(256) with 0x11d.
  const multiply = (a, b) => {
    let product = 0;
    for (let i = 7; i >= 0; i--) {
      product = (product << 1) ^ ((product >> 7) * 0x11d);
      if ((b >> i) & 1) product ^= a;
    }
    return product;
  };
  let generator = [1];
  for (let i = 0, root = 1; i < 7; i++, root = multiply(root, 2)) {
    generator = [...generator, 0].map((c, k) => c ^ (k ? multiply(generator[k - 1], root) : 0));
  }
  const check = new Array(7).fill(0);
  for (const byte of data) {
    const factor = byte ^ check.shift();
    check.push(0);
    for (let i = 0; i < 7; i++) check[i] ^= multiply(generator[i + 1], factor);
  }

  const n = 21;
  const grid = Array.from({ length: n }, () => new Array(n).fill(null));
  const set = (x, y, v) => (grid[y][x] = v ? 1 : 0);
  for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]]) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        if (cx + dx >= 0 && cy + dy >= 0 && cx + dx < n && cy + dy < n) set(cx + dx, cy + dy, d !== 2 && d !== 4);
      }
    }
  }
  for (let i = 8; i < n - 8; i++) {
    set(i, 6, i % 2 === 0);
    set(6, i, i % 2 === 0);
  }
  const format = 0x77c4; // level L, mask 0
  const bit = (i) => (format >> i) & 1;
  for (let i = 0; i <= 5; i++) set(8, i, bit(i));
  set(8, 7, bit(6));
  set(8, 8, bit(7));
  set(7, 8, bit(8));
  for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) set(n - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) set(8, n - 15 + i, bit(i));
  set(8, n - 8, 1);

  const stream = [...data, ...check];
  let at = 0;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < n; v++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const y = (right + 1) & 2 ? v : n - 1 - v;
        if (grid[y][x] !== null) continue;
        const value = at < stream.length * 8 ? (stream[at >> 3] >> (7 - (at & 7))) & 1 : 0;
        at++;
        set(x, y, value ^ ((x + y) % 2 === 0));
      }
    }
  }
  return grid;
}

const qr = (scale, ground, quiet = 2) => {
  const grid = qrModules(QR_TEXT);
  const side = (21 + 2 * quiet) * scale;
  return encode(side, side, (x, y) => (grid[Math.floor(y / scale) - quiet]?.[Math.floor(x / scale) - quiet] ? BLACK : ground));
};

// --- EAN-13 -------------------------------------------------------------------------------------

export const EAN_TEXT = '4006381333931';

function eanBars(digits) {
  const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
  const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
  const right = (d) => [...L[d]].map((c) => (c === '1' ? '0' : '1')).join('');
  const g = (d) => [...right(d)].reverse().join('');
  const d = [...digits].map(Number);
  const left = d.slice(1, 7).map((v, i) => (PARITY[d[0]][i] === 'L' ? L[v] : g(v))).join('');
  return `101${left}01010${d.slice(7).map(right).join('')}101`;
}

const ean = (scale, height, ground) => {
  const bars = eanBars(EAN_TEXT);
  return encode((bars.length + 20) * scale, height, (x, y) =>
    y >= 4 && y < height - 4 && bars[Math.floor(x / scale) - 10] === '1' ? BLACK : ground);
};

// A square matrix code without finder patterns: solid left and bottom edges, half the other modules inked.
const matrix = (ground) =>
  encode(112, 112, (x, y) => {
    const i = Math.floor(x / 4) - 2;
    const j = Math.floor(y / 4) - 2;
    if (i < 0 || j < 0 || i > 23 || j > 23) return ground;
    const on = i === 0 || j === 23 || (j === 0 && i % 2 === 0) || (i === 23 && j % 2 === 1) || grain(i, j, 1) > 0 || grain(j, i + 7, 1) > 0;
    return on ? BLACK : ground;
  });

// A round seal: rings and lettering round the edge around a coloured tick.
const seal = smooth(120, 120, (x, y) => {
  const d = Math.hypot(x - 60, y - 60);
  const angle = Math.atan2(y - 60, x - 60);
  if (Math.abs(d - 57) < 2 || Math.abs(d - 38) < 1.5) return BLACK;
  if (d > 43 && d < 53 && Math.floor((angle + 4) * 14) % 2) return BLACK;
  if (Math.abs(y - 60 - Math.abs(x - 52) * 0.9) < 6 && Math.abs(x - 62) < 22) return [0, 150, 60, 255];
  return CLEAR;
});

// An emblem of concentric rings: as busy and as inked as a matrix code, but on no grid.
const rings = smooth(96, 96, (x, y) => {
  const d = Math.hypot(x - 48, y - 48);
  return d > 7 && d < 47 && (d - 7) % 5 < 2.4 ? BLACK : CLEAR;
});

// A square crest: three lines of dark lettering, taller than a wordmark.
const crest = smooth(153, 150, (x, y) =>
  [20, 60, 100].some((top) => lettering(x, y, 8, top, 30, 6)) ? BLACK : CLEAR);

// A small partner logo: slanted lettering so fine that it is nearly all edge, with the light fringe that resampling
// and compression leave.
const small = encode(128, 26, (x, y) => {
  let hits = 0;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      const py = y + (j + 0.5) / 3;
      if (lettering(x + (i + 0.5) / 3 + 0.3 * (py - 13), py, 4, 6, 12, 11)) hits++;
    }
  }
  const v = 20 + (9 - hits) * 9;
  return hits ? [v, v, v + 10, clamp((hits * 255) / 9)] : CLEAR;
});

// A yellow emblem with a dark figure in it, and a dark wordmark well apart.
const beside = smooth(230, 60, (x, y) => {
  const d = Math.hypot(x - 30, y - 30);
  if (d < 28) return d < 22 && (Math.abs(x - 30) < 3 || (Math.abs(x - 30) > 6 && Math.floor(y / 5) % 2 === 0)) ? BLACK : YELLOW;
  return lettering(x, y, 72, 15, 30, 6) ? BLACK : CLEAR;
});

// A wordmark of upright letters: row after row is the same run of stems, as in a barcode, but far fewer.
const stems = encode(300, 48, (x, y) => {
  const u = (x - 10) % 41;
  if (x < 10 || x >= 297 || y < 4 || y >= 44) return CLEAR;
  return u < 7 || (u >= 22 && u < 29) || (u < 29 && y >= 21 && y < 27) ? BLACK : CLEAR;
});

// --- look-alikes --------------------------------------------------------------------------------

// A shaded product (a dark bottle shape) on the given ground.
const product = (ground, drop = 0) =>
  smooth(160, 110, (x, row) => {
    const y = row - drop;
    const body = (x > 56 && x < 104 && y > 32 && y < 102) || (x > 70 && x < 90 && y > 10 && y <= 32);
    if (!body) return ground;
    const light = 90 * Math.exp(-(((x - 70) / 9) ** 2)) + 25 * (1 - y / 110);
    return shade(14 + light, 16 + light, 22 + light * 1.1);
  });

// Dark clothes and hair, a lit face, sensor grain.
const portrait = (ground) =>
  encode(96, 96, (x, y) => {
    if (ground && Math.hypot(x - 47.5, y - 47.5) > 47) return ground;
    const face = Math.hypot((x - 48) / 0.8, y - 40) < 22;
    const tone = face ? 190 - Math.hypot(x - 42, y - 34) * 2.2 : 24 + y / 5 + x / 12;
    return shade(tone + grain(x, y, 9), tone * (face ? 0.78 : 1) + grain(y, x, 9), tone * (face ? 0.66 : 1.15) + grain(x, x + y, 9));
  });

// Night street, no highlights.
const night = encode(120, 80, (x, y) => {
  if (Math.hypot(x - 59.5, (y - 39.5) * 1.5) > 59) return CLEAR;
  const tone = 30 + 28 * Math.sin(x / 9) * Math.cos(y / 7) + grain(x, y, 7);
  return shade(tone, tone + grain(y, x, 5), tone * 1.3);
});

const lineChart = (ground) =>
  encode(300, 110, (x, y) => {
    if ((x === 20 && y > 8 && y < 96) || (y === 95 && x >= 20 && x < 290)) return [60, 60, 60, 255];
    if (x > 20 && x < 290 && y % 22 === 7 && y < 90) return [226, 226, 226, 255];
    const a = 55 + 28 * Math.sin(x / 23);
    const b = 60 + 20 * Math.cos(x / 31);
    if (x > 22 && x < 286 && Math.abs(y - a) < 1.2) return BLUE;
    if (x > 22 && x < 286 && Math.abs(y - b) < 1.2) return [230, 110, 20, 255];
    return ground;
  });

const barChart = encode(220, 100, (x, y) => {
  if (y >= 88 && y < 90 && x >= 8 && x < 212) return [80, 80, 80, 255];
  const i = Math.floor((x - 14) / 28);
  if (i >= 0 && i < 7 && (x - 14) % 28 < 18 && y < 88 && y >= 88 - [30, 52, 41, 70, 60, 75, 48][i]) return BLUE;
  return WHITE;
});

// A window: white page, grey panels, small text lines, a button.
const screenshotPicture = encode(300, 120, (x, y) => {
  if (x > 8 && x < 292 && y > 6 && y < 24) return [232, 234, 237, 255];
  if (x > 8 && x < 78 && y > 30 && y < 114) return [241, 243, 244, 255];
  if (x > 228 && x < 286 && y > 94 && y < 110) return BLUE;
  if (x > 90 && x < 280 && y > 34 && y < 88 && y % 10 < 7 && (x * 7 + y) % 5 < 2 && x % 37 < 31) return [50, 50, 56, 255];
  return WHITE;
});

// Pen strokes, about 1.5 px.
const signature = (ground) =>
  smooth(200, 64, (x, y) => {
    for (let t = 0; t < 1; t += 0.0025) {
      const px = 14 + 170 * t + 11 * Math.sin(t * 41);
      const py = 33 + 17 * Math.sin(t * 29) * (1 - t * 0.5) + 4 * Math.sin(t * 7);
      if (Math.abs(x - px) < 1.6 && Math.abs(y - py) < 1.6 && Math.hypot(x - px, y - py) < 0.9) return [20, 24, 50, 255];
    }
    return ground;
  });

// Black fading to nothing, and a soft round shadow.
const scrim = encode(400, 100, (x, y) => [0, 0, 0, clamp(y * 2.4)]);
const shadow = encode(200, 60, (x, y) => [0, 0, 0, clamp(150 - 160 * Math.hypot((x - 100) / 100, (y - 30) / 30))]);

// Dark transparent art with smooth shading.
const shaded = encode(400, 120, (x, y) =>
  Math.hypot((x - 200) / 190, (y - 60) / 55) < 1 ? shade(x / 5, 20 + y / 3, 60 + (x + y) / 9) : CLEAR);

const badge = (box, ink) =>
  smooth(180, 48, (x, y) => {
    if (x < 10 || x > 170 || y < 4 || y > 44) return CLEAR;
    return lettering(x, y, 26, 12, 24, 6) ? ink : box;
  });

// Coloured lettering with a black outline.
const outlined = smooth(200, 56, (x, y) => {
  const inside = (dx, dy) => lettering(x + dx, y + dy, 10, 10, 36, 6);
  if (inside(0, 0)) return YELLOW;
  return [[3, 0], [-3, 0], [0, 3], [0, -3], [2, 2], [-2, -2], [2, -2], [-2, 2]].some(([dx, dy]) => inside(dx, dy)) ? BLACK : CLEAR;
});

export const LOGOS = {
  // to be lifted whole
  'wide.png': wordmark(300, 45, NAVY),
  'wide-black.png': wordmark(230, 51, BLACK),
  'tall.png': wordmark(300, 109, [20, 20, 30, 255]),
  'half-grey.png': lockup(190, 45, NAVY, GREY),
  'grey-icon.png': smooth(24, 24, (x, y) => (Math.abs(Math.hypot(x - 12, y - 12) - 8) < 1.5 ? GREY : CLEAR)),
  'grey-icon-dim.png': smooth(24, 24, (x, y) => (y % 8 > 2 && y % 8 < 5 && x > 3 && x < 21 ? [100, 104, 110, 255] : CLEAR)),
  'thin-icon.png': smooth(48, 48, (x, y) => (Math.abs(Math.hypot(x - 24, y - 24) - 17) < 1 ? BLACK : CLEAR)),
  'signature-clear.png': signature(CLEAR),
  // only the dark part to be lifted
  'mark-red.png': lockup(170, 40, RED, BLACK, CLEAR, WHITE),
  'navy-red.png': lockup(240, 48, RED, NAVY),
  // navy lettering beside a brand colour drawn as a gradient, resampled: slightly noisy
  'gradient-mark.png': smooth(278, 48, (x, y) => {
    if (x < 90) return lettering(x, y, 4, 8, 32, 3) ? shade(28 + grain(x, y, 3), 54 + grain(y, x, 3), 128 + grain(x, x + y, 3)) : CLEAR;
    return lettering(x, y, 100, 14, 22, 9) ? shade(0, 100 + (x - 100) * 0.45, 165 + (x - 100) * 0.3) : CLEAR;
  }),
  'maroon-mark.png': lockup(240, 48, [153, 0, 0, 255], NAVY),
  'rings.png': rings,
  'stems.png': stems,
  'crest.png': crest,
  'small.png': small,
  'beside.png': beside,
  // deep red lettering after a gold mark: the red goes light with it
  'deep-red.png': lockup(200, 44, [222, 178, 70, 255], [153, 0, 0, 255]),
  // to be left alone
  'brand.png': lockup(200, 48, RED, BLUE),
  'light.png': wordmark(260, 40, [240, 240, 240, 255]),
  'knockout.png': badge([16, 16, 20, 255], WHITE),
  'pill.png': badge(YELLOW, BLACK),
  'outlined.png': outlined,
  'product-clear.png': product(CLEAR),
  'product-white.png': product(WHITE),
  'product-edge.png': product(WHITE, 20),
  'portrait-clear.png': portrait(CLEAR),
  'portrait-white.png': portrait(WHITE),
  'night.png': night,
  'chart-clear.png': lineChart(CLEAR),
  'chart-white.png': lineChart(WHITE),
  'bars.png': barChart,
  'screen.png': screenshotPicture,
  'signature-white.png': signature(WHITE),
  'scrim.png': scrim,
  'shadow.png': shadow,
  'shaded.png': shaded,
  // opaque, on white: the white goes
  'matte.png': lockup(286, 78, RED, NAVY, WHITE),
  'matte-head.png': wordmark(240, 48, BLACK, WHITE),
  // artwork that reaches the edge
  'matte-bleed.png': smooth(204, 74, (x, y) => {
    if (x < 70 && (y < 74 * 0.3 ? x > 30 : x < 24 || x > 46)) return y < 74 * 0.3 && x > 46 ? RED : BLUE;
    return lettering(x, y, 84, 20, 30, 5) ? NAVY : WHITE;
  }),
  // a light cold colour would turn dark: to be dimmed only
  'matte-pale.png': lockup(286, 78, [120, 225, 250, 255], NAVY, WHITE),
  'matte-fine.png': wordmark(200, 30, BLACK, WHITE),
  // codes
  'qr-clear.png': qr(4, CLEAR),
  'qr-white.png': qr(4, WHITE),
  'qr-tiny.png': qr(2, CLEAR, 1),
  'matrix-clear.png': matrix(CLEAR),
  'seal.png': seal,
  'ean-clear.png': ean(2, 80, CLEAR),
  'ean-white.png': ean(2, 80, WHITE),
};
