// Dusk: keep logos and icons readable on the dark page. Dark ink on a transparent ground is lifted (only the
// dark part when the rest is a brand colour or light), a flat logo on a white matte loses the white and is lifted (or
// is dimmed a little, when that is in doubt), a transparent QR code or barcode gets a white ground, and a large
// transparent picture whose dark parts would be lost gets a light one. Photos and everything doubtful are left alone.
// Images are never touched: the rules come from a Dusk-owned stylesheet keyed on the src and srcset attributes.
(() => {
  'use strict';
  if (globalThis.DuskImages) return;

  const MAX_WIDTH = 480; // rendered CSS px: icons, logos and headings set as images, not pictures
  const MAX_HEIGHT = 128;
  const MAX_SQUARE = 200; // a crest or partner logo in a square box
  const MAX_WIDE = 560; // a wordmark at least four times as wide as tall, up to this and MAX_TALL
  const MAX_TALL = 160;
  const PHOTO_SIDE = 48; // a squarish shaded picture on white, at least this large, may be a product photo
  const PLATE_SIDE = 100; // a transparent picture with sides and area (rendered px^2) of at least these may get
  const PLATE_AREA = 60000; // a light plate; smaller ones are headings and artwork to leave be
  const MAX_PLATE_LOOKS = 60; // large pictures read for it, per page
  const MIN_SIDE = 8;
  const MIN_PLATE = 2000; // rendered px^2: a smaller white tile (a flag, a favicon) does not glare
  const MAX_AREA = 4e6; // natural px; anything larger is a picture (a vector's natural size says nothing)
  const SVG_URL = /\.svg([?#]|$)|^data:image\/svg/i;
  const JPEG = /\.jpe?g([?#]|$)|^data:image\/jpe?g/i;
  const MAX_SRC = 16000;
  const MAX_RULES = 300;
  const MAX_SAMPLE = 640; // longest side analysed; narrow bars and QR modules must survive
  const MIN_SAMPLE = 96; // tiny icons are enlarged by a whole factor
  const SLICE = 8; // ms of pixel work before yielding
  const ACTIVE = ':root[data-dusk~="on"]:not([data-dusk~="raw"])';

  // Black becomes #e0e0e0, navy a light blue, mid grey a lighter grey.
  const LIFT = 'invert(.8) brightness(1.1) hue-rotate(180deg)';
  // The same lift applied only to pixels under about 0.1 relative luminance, counting red for more (and green
  // for less), so that a deep brand red stays as it is.
  const MATRIX = '-.66 0 0 0 .88 0 -.66 0 0 .88 0 0 -.66 0 .88 0 0 0 1 0';
  const filterUrl = (attributes, primitives) => `url("data:image/svg+xml,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg">' +
    `<filter id="f" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB"${attributes}>` +
    primitives + '</filter></svg>')}#f")`;
  // `weights`: how much each linear channel counts towards "dark"
  const liftDark = (weights, cut = 'slope="-40" intercept="4.6"') => filterUrl('',
    `<feColorMatrix values="${MATRIX}"/>` +
    '<feColorMatrix type="hueRotate" values="180" result="lifted"/>' +
    `<feColorMatrix in="SourceGraphic" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 ${weights} 0 0" color-interpolation-filters="linearRGB"/>` +
    `<feComponentTransfer result="mask"><feFuncA type="linear" ${cut}/></feComponentTransfer>` +
    '<feComposite in="lifted" in2="mask" operator="in"/>' +
    '<feComposite in2="SourceGraphic" operator="atop"/>');
  // The lift inside one rectangle of the picture only (fractions of its box).
  const liftRegion = ([x, y, width, height]) => {
    const region = ` x="${x}" y="${y}" width="${width}" height="${height}"`;
    return filterUrl(' primitiveUnits="objectBoundingBox"',
      `<feColorMatrix in="SourceGraphic" values="${MATRIX}"${region}/>` +
      `<feColorMatrix type="hueRotate" values="180"${region}/>` +
      '<feComposite in2="SourceGraphic" operator="atop" x="0" y="0" width="1" height="1"/>');
  };
  // Red counts for more (and green for less) than in luminance, so that a deep brand red stays as it is...
  const LIFT_PARTS = liftDark('.51 .42 .07');
  // ...unless it is the lettering itself, beside something light: then plain luminance takes it along.
  const LIFT_DEEP = liftDark('.2126 .7152 .0722');
  // The same up to mid grey, for pictures without any colour.
  const LIFT_GREY = liftDark('.2126 .7152 .0722', 'slope="-20" intercept="4.9"');
  // A logo on opaque white: the white becomes transparent and the ink is lifted, except warm colours (red, orange,
  // yellow: red well above blue), which read as they are and would turn pink or brown.
  const UNMATTE = filterUrl('',
    `<feColorMatrix values="${MATRIX}"/>` +
    '<feColorMatrix type="hueRotate" values="180" result="lifted"/>' +
    '<feColorMatrix in="SourceGraphic" values="1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 8 0 -8 0 -4.96" result="warm"/>' +
    '<feMerge result="ink"><feMergeNode in="lifted"/><feMergeNode in="warm"/></feMerge>' +
    '<feColorMatrix in="SourceGraphic" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 -.55 -.55 -1.1 0 2.156" result="cover"/>' +
    '<feComposite in="ink" in2="cover" operator="in"/>');
  // a filter repaints the box's own background and border too, so they go
  const BARE = ';background-color:transparent!important;border-color:transparent!important';
  const RULES = {
    lift: `filter:${LIFT}${BARE}`,
    parts: `filter:${LIFT_PARTS}${BARE}`,
    deep: `filter:${LIFT_DEEP}${BARE}`,
    unmatte: `filter:${UNMATTE}${BARE}`,
    plate: 'background-color:#ddd!important;box-shadow:0 0 0 6px #ddd',
    matte: 'filter:brightness(.84)',
    code: 'background-color:#fff;box-shadow:0 0 0 6px #fff', // inverted codes do not scan
  };
  // a kind is a name above, or the rectangle to lift
  const ruleOf = (kind) => (typeof kind === 'string' ? RULES[kind] : `filter:${liftRegion(kind)}${BARE}`);
  const backed = (kind) => kind === 'code' || kind === 'plate'; // given a ground, not recoloured

  const verdicts = new Map(); // resolved URL -> Promise<kind or null>, kept across stop/start
  let run = null;

  const linear = (v) => (v <= 10.31 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  const LINEAR = Float32Array.from({ length: 256 }, (_, v) => linear(v));
  const luminance = (r, g, b) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);

  // ---- what kind of picture is this? ---------------------------------------

  const DARK = 1; // unreadable on the dark canvas
  const GREY = 2; // neutral mid grey, dim on it
  const KEEP = 3; // brand colours and light ink, which read as they are
  const RED = 4; // deep red: lifted with a dark logo, but kept when it is the colour beside dark lettering

  // Solid pixels sorted into these classes; 0 is the ground.
  function classes(data) {
    const out = new Uint8Array(data.length / 4);
    for (let p = 0, i = 0; p < out.length; p++, i += 4) {
      if (data[i + 3] < 128) continue;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const l = 0.2126 * LINEAR[r] + 0.7152 * LINEAR[g] + 0.0722 * LINEAR[b];
      if (l < 0.1) out[p] = 0.51 * LINEAR[r] + 0.42 * LINEAR[g] + 0.07 * LINEAR[b] < 0.1 ? DARK : RED;
      else if (l < 0.22 && Math.max(r, g, b) - Math.min(r, g, b) <= 40) out[p] = GREY;
      else out[p] = KEEP;
    }
    return out;
  }

  // Share of the counted colours that fall in the six commonest (5 bits per channel).
  function concentration(data, counted) {
    const bins = new Map();
    let total = 0;
    for (let p = 0; p < counted.length; p++) {
      if (!counted[p]) continue;
      const i = p * 4;
      const key = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
      bins.set(key, (bins.get(key) || 0) + 1);
      total++;
    }
    const top = [...bins.values()].sort((a, b) => b - a).slice(0, 6);
    return total ? top.reduce((sum, n) => sum + n, 0) / total : 0;
  }

  const difference = (data, p, q) => Math.max(
    Math.abs(data[p * 4] - data[q * 4]),
    Math.abs(data[p * 4 + 1] - data[q * 4 + 1]),
    Math.abs(data[p * 4 + 2] - data[q * 4 + 2]));

  // Flat artwork: few colours, and neighbours are either the same or clearly different. Shading, gradients
  // and photographic grain show up as small steps. Small anti-aliased lettering has such steps all along its edges
  // and little else, so where the strokes are thin only their insides are asked.
  function isFlat(data, cls, width) {
    // on the ground or on a sharp step
    const edge = (p) => [p % width ? p - 1 : -1, (p + 1) % width ? p + 1 : -1, p - width, p + width]
      .some((q) => q < 0 || q >= cls.length || !cls[q] || difference(data, p, q) > 32);
    const edges = new Uint8Array(cls.length);
    let ink = 0;
    let inner = 0;
    for (let p = 0; p < cls.length; p++) {
      if (!cls[p]) continue;
      ink++;
      if (!(edges[p] = edge(p) ? 1 : 0)) inner++;
    }
    let pairs = 0;
    let soft = 0;
    let inside = 0;
    let softInside = 0;
    for (let p = 0; p < cls.length; p++) {
      if (!cls[p]) continue;
      for (const q of [(p + 1) % width ? p + 1 : -1, p + width]) {
        if (q < 0 || !cls[q]) continue;
        const d = difference(data, p, q);
        const step = d > 8 && d <= 32;
        pairs++;
        if (step) soft++;
        if (edges[p] || edges[q]) continue;
        inside++;
        if (step) softInside++;
      }
    }
    const thin = ink < 2000 && inner <= ink * 0.35 && softInside <= inside * 0.12;
    return (soft <= pairs * 0.12 || thin) && concentration(data, cls) >= 0.8;
  }

  // The dark ink must stand on the transparent ground by itself: lifting it where it frames or carries light
  // or coloured shapes (a badge with knocked-out letters, text on a pill) would erase them.
  function standsAlone(cls, width, height, reach) {
    const steps = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    const edges = { [DARK]: [0, 0], [KEEP]: [0, 0] }; // [against the ground, against the other]
    for (let p = 0; p < cls.length; p++) {
      const mine = cls[p];
      if (mine !== DARK && mine !== KEEP) continue;
      const x = p % width;
      const y = (p - x) / width;
      for (const [dx, dy] of steps) {
        for (let k = 1; k <= reach; k++) {
          const nx = x + dx * k;
          const ny = y + dy * k;
          const other = nx < 0 || ny < 0 || nx >= width || ny >= height ? 0 : cls[ny * width + nx];
          if (!other) edges[mine][0]++;
          else if (other === (mine === DARK ? KEEP : DARK)) edges[mine][1]++;
          else continue;
          break;
        }
      }
    }
    const share = ([ground, other]) => other / (ground + other || 1);
    return share(edges[DARK]) <= 0.2 && share(edges[KEEP]) <= 0.35;
  }

  // Three QR finder patterns (1:1:3:1:1 both ways) of one size, at the corners of a right isosceles triangle.
  function hasFinders(mask, width, height) {
    const found = [];
    const square = (a, b, c) => {
      const [ux, uy, vx, vy] = [b[0] - a[0], b[1] - a[1], c[0] - a[0], c[1] - a[1]];
      const u = Math.hypot(ux, uy);
      const v = Math.hypot(vx, vy);
      return u >= a[2] * 1.7 && Math.abs(u - v) <= u * 0.12 && Math.abs(ux * vx + uy * vy) <= u * v * 0.12;
    };
    const isQr = (last) => {
      const like = found.filter(([, , size]) => Math.abs(size - last[2]) <= last[2] * 0.25);
      return like.some((a) => like.some((b) => like.some((c) => a !== b && a !== c && b !== c && square(a, b, c))));
    };
    const matches = (a, b, c, d, e) => {
      const unit = (a + b + c + d + e) / 7;
      const near = 0.6 * unit;
      return Math.abs(a - unit) <= near && Math.abs(b - unit) <= near && Math.abs(c - 3 * unit) <= 1.5 * unit &&
        Math.abs(d - unit) <= near && Math.abs(e - unit) <= near;
    };
    // runs through (x, y), walking down the column
    const column = (x, y) => {
      const runs = [0, 0, 0, 0, 0];
      for (const step of [-1, 1]) {
        let j = step < 0 ? y : y + 1;
        for (let k = 2; k >= 0 && k <= 4; k += step) {
          const ink = k % 2 === 0 ? 1 : 0;
          while (j >= 0 && j < height && mask[j * width + x] === ink) {
            runs[k]++;
            j += step;
          }
        }
      }
      return runs.every((n) => n > 0) && matches(...runs);
    };
    const starts = new Int32Array(width + 1); // where the runs of a row begin, and its end
    for (let y = 0; y < height; y++) {
      let count = 1;
      for (let p = y * width + 1, x = 1; x < width; x++, p++) if (mask[p] !== mask[p - 1]) starts[count++] = x;
      starts[count++] = width;
      // ink and ground take turns, so every other run is ink
      for (let i = mask[y * width] ? 0 : 1; i + 5 < count; i += 2) {
        if (!matches(starts[i + 1] - starts[i], starts[i + 2] - starts[i + 1], starts[i + 3] - starts[i + 2],
          starts[i + 4] - starts[i + 3], starts[i + 5] - starts[i + 4])) continue;
        const x = (starts[i + 2] + starts[i + 3]) >> 1;
        const size = starts[i + 5] - starts[i];
        if (found.some(([fx, fy]) => Math.abs(fx - x) < size && Math.abs(fy - y) < size)) continue;
        if (!column(x, y)) continue;
        found.push([x, y, size]);
        if (found.length > 40 || isQr(found.at(-1))) return found.length <= 40;
      }
    }
    return false;
  }

  // Ink/ground changes along every line that has ink, and how many busy lines repeat the one before (bars).
  // A line has `length` pixels `along` apart; the next line starts `across` further on.
  function lines(mask, length, count, along, across) {
    const boundaries = new Int32Array(length); // at each position, how many lines change between ink and ground
    let inked = 0;
    let changes = 0;
    let repeats = 0;
    let first = -1;
    let last = -1;
    let dots = 0;
    for (let j = 0; j < count; j++) {
      let n = 0;
      let differs = 0;
      let any = 0;
      let before = 0;
      for (let i = 0, p = j * across; i < length; i++, p += along) {
        const ink = mask[p];
        any |= ink;
        dots += ink;
        if (ink !== before) {
          n++;
          boundaries[i]++;
          before = ink;
        }
        if (j && ink !== mask[p - across]) differs++;
      }
      if (!any) continue;
      if (first < 0) first = j;
      last = j;
      inked++;
      changes += n;
      // (a barcode has thirty bars or so; the stems of a seven-letter wordmark reach half that)
      if (j && n >= 40 && differs <= length * 0.02) repeats++;
    }
    // Modules sit on a grid, so most positions never see a change. Curves, slants and lettering spread them out.
    const used = boundaries.findIndex((n) => n > 0);
    const upTo = length - 1 - [...boundaries].reverse().findIndex((n) => n > 0);
    let quiet = 0;
    for (let i = used; used >= 0 && i <= upTo; i++) quiet += boundaries[i] <= count * 0.02 ? 1 : 0;
    return {
      grid: used >= 0 && quiet >= (upTo - used) * 0.4,
      barred: repeats >= 8 && repeats >= inked * 0.4,
      mean: inked ? changes / inked : 0,
      span: last - first + 1,
      ink: dots,
    };
  }

  // QR, other square matrix codes and linear barcodes.
  function isCode(data, width, height) {
    const ink = new Uint8Array(width * height);
    for (let p = 0; p < ink.length; p++) {
      const i = p * 4;
      const l = 0.2126 * LINEAR[data[i]] + 0.7152 * LINEAR[data[i + 1]] + 0.0722 * LINEAR[data[i + 2]];
      ink[p] = data[i + 3] >= 128 && l < 0.2 ? 1 : 0;
    }
    const rows = lines(ink, width, height, 1, width);
    const columns = lines(ink, height, width, width, 1);
    const ratio = columns.span / (rows.span || 1);
    // other matrix codes: square, busy both ways, about half ink and, unlike a seal or an emblem, on a grid
    const dense = rows.mean >= 9 && columns.mean >= 9 && ratio > 0.8 && ratio < 1.25 &&
      rows.ink >= rows.span * columns.span * 0.33 && rows.grid && columns.grid;
    return rows.barred || columns.barred || dense || hasFinders(ink, width, height);
  }

  // A large solid area of a saturated dark colour with other colours on it (a flag, a filled emblem) is not
  // lettering: its pixels count as a colour to keep. True when there was one.
  function keepPlates(data, cls, width, height) {
    const todo = new Uint8Array(cls.length);
    let count = 0;
    for (let p = 0; p < cls.length; p++) {
      if (cls[p] !== DARK) continue;
      const i = p * 4;
      const chroma = Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]);
      if (chroma >= 80) count += todo[p] = 1;
    }
    const side = Math.max(8, Math.min(width, height) * 0.4);
    let found = false;
    for (let start = 0; count >= side * side * 0.7 && start < cls.length; start++) {
      if (!todo[start]) continue;
      todo[start] = 0;
      const area = [start];
      let [left, right, top, bottom] = [width, 0, height, 0];
      for (let k = 0; k < area.length; k++) {
        const p = area[k];
        const x = p % width;
        const y = (p - x) / width;
        [left, right, top, bottom] = [Math.min(left, x), Math.max(right, x), Math.min(top, y), Math.max(bottom, y)];
        for (const q of [x ? p - 1 : -1, x < width - 1 ? p + 1 : -1, p - width, p + width]) {
          if (todo[q] !== 1) continue;
          todo[q] = 0;
          area.push(q);
        }
      }
      const box = (right - left + 1) * (bottom - top + 1);
      if (right - left + 1 < side || bottom - top + 1 < side || area.length < box * 0.7) continue;
      let marks = 0;
      for (let y = top; y <= bottom; y++) {
        for (let x = left; x <= right; x++) marks += cls[y * width + x] === KEEP ? 1 : 0;
      }
      if (marks < box * 0.01) continue;
      for (const p of area) cls[p] = KEEP;
      found = true;
    }
    return found;
  }

  // A large picture on a transparent ground with dark parts that have nothing light or coloured near them: 'plate'
  // when many of those are thin (the lines and labels of a diagram) or they are much of the picture (a dark cut-out).
  function plateKind(data, width, height) {
    // hairlines of a picture shown smaller than it is are half transparent
    for (let i = 3; i < data.length; i += 4) if (data[i] >= 64) data[i] = 255;
    const cls = classes(data);
    let clear = 0;
    let ink = 0;
    for (let p = 0; p < cls.length; p++) {
      if (data[p * 4 + 3] < 32) clear++;
      if (cls[p]) ink++;
    }
    if (clear < cls.length * 0.2) return null;
    // columns, then rows: what lies within three pixels of a light or coloured one
    const column = new Uint8Array(cls.length);
    for (let p = 0; p < cls.length; p++) {
      if (cls[p] !== KEEP) continue;
      for (let k = -3; k <= 3; k++) column[p + k * width] = 1;
    }
    // the ground within a few pixels, going `step` by `step`
    const open = (p, step) => {
      for (let k = 1; k <= 5; k++) if (!cls[p + k * step]) return true;
      return false;
    };
    let lost = 0;
    let thin = 0;
    for (let p = 0; p < cls.length; p++) {
      if (cls[p] !== DARK) continue;
      const x = p % width;
      let near = 0;
      for (let q = p - Math.min(3, x); !near && q <= p + Math.min(3, width - 1 - x); q++) near = column[q];
      if (near) continue;
      lost++;
      if (open(p, 1) && open(p, -1) || open(p, width) && open(p, -width)) thin++;
    }
    return thin >= cls.length * 0.01 && thin >= ink * 0.03 || lost >= ink * 0.4 ? 'plate' : null;
  }

  // Dark or mid-grey ink on a transparent ground.
  function transparentKind(data, width, height, reach) {
    let inked = 0;
    let solid = 0;
    let weight = 0;
    const share = [0, 0, 0, 0, 0];
    const cls = classes(data);
    const plated = keepPlates(data, cls, width, height);
    for (let p = 0; p < cls.length; p++) {
      const a = data[p * 4 + 3];
      if (a < 32) continue;
      inked++;
      weight += a;
      if (a >= 200) solid++;
      share[cls[p]] += a;
    }
    // shadows, scrims and watermarks are mostly half-transparent
    if (weight < cls.length * 255 * 0.02 || solid < inked * 0.25) return null;
    const solidWeight = share[DARK] + share[GREY] + share[KEEP] + share[RED] || 1;
    const dark = share[DARK] / solidWeight;
    // Deep red lettering beside something light (a gold word, a pale mark) is as unreadable as black would be
    if (dark < 0.12 && share[KEEP] > solidWeight * 0.03 && share[RED] >= solidWeight * 0.25) {
      const ink = cls.map((c) => (c === RED ? DARK : c));
      return isFlat(data, ink.map((c) => (c === KEEP ? 0 : c)), width) && standsAlone(ink, width, height, reach)
        ? 'deep' : null;
    }
    // beside dark lettering, a deep red is a brand colour like any other
    const sorted = dark >= 0.12 ? cls.map((c) => (c === RED ? KEEP : c)) : cls;
    const keep = (share[KEEP] + (dark >= 0.12 ? share[RED] : 0)) / solidWeight;
    if (keep > 0.03 && dark < 0.12) return null;
    if (isCode(data, width, height)) return keep <= 0.25 ? 'code' : null;
    // only what would be lifted has to be flat: a brand colour beside it may well be a gradient
    const whole = keep <= 0.03;
    const flat = isFlat(data, sorted.map((c) => (c === KEEP ? 0 : c)), width);
    if (whole) return flat ? 'lift' : null;
    if (isChart(cls, width, height)) return null;
    // the pixel filter would take the plate along: only a side standing apart from it can be lifted
    if (flat && !plated && standsAlone(sorted, width, height, reach)) return 'parts';
    return standingApart(data, sorted, width, height);
  }

  // A wordmark beside (or under) an emblem, with clear space between: where one side of such a gap holds only dark
  // ink, and a good part of it (the emblem may be mostly black itself), that side alone is lifted and the emblem stays
  // as drawn. Returns the side as fractions
  // [x, y, width, height] of the picture, or null.
  function standingApart(data, cls, width, height) {
    let dark = 0;
    for (const c of cls) if (c === DARK) dark++;
    for (const [length, breadth, index] of [[width, height, (i, j) => j * width + i], [height, width, (i, j) => i * width + j]]) {
      const tally = [];
      for (let i = 0; i < length; i++) {
        let ink = 0;
        let own = 0;
        let other = 0;
        for (let j = 0; j < breadth; j++) {
          const p = index(i, j);
          if (data[p * 4 + 3] >= 32) ink++;
          if (cls[p] === DARK) own++;
          else if (cls[p] === KEEP) other++;
        }
        tally.push({ ink, own, other });
      }
      for (const fromEnd of [true, false]) {
        const order = fromEnd ? [...tally.keys()].reverse() : [...tally.keys()];
        let own = 0;
        let other = 0;
        let cut = -1; // the widest side so far: up to the farthest gap before the colours begin
        for (const i of order) {
          own += tally[i].own;
          other += tally[i].other;
          if (other > (own + other) * 0.03 && other > 4) break;
          if (!tally[i].ink && own >= dark * 0.35) cut = i;
        }
        if (cut < 0) continue;
        const from = fromEnd ? cut : 0;
        const to = fromEnd ? length : cut + 1;
        const horizontal = length === width;
        const inside = cls.map((c, p) => {
          const i = horizontal ? p % width : (p - (p % width)) / width;
          return i >= from && i < to && c !== KEEP ? c : 0;
        });
        if (!isFlat(data, inside, width)) continue;
        const round = (v) => Math.round(v * 1000) / 1000;
        const span = [round(from / length), round((to - from) / length)];
        return horizontal ? [span[0], 0, span[1], 1] : [0, span[0], 1, span[1]];
      }
    }
    return null;
  }

  // A long thin straight line: a chart's axis or gridline. `mask` is not 0 on ink; the lines are laid out as in lines().
  function hasRule(mask, length, count, along, across) {
    const enough = Math.max(64, length * 0.7);
    const middle = length >> 1; // a run that long always crosses it
    const empty = (j, from, n) => {
      if (j < 0 || j >= count) return true;
      let inked = 0;
      for (let i = from, p = j * across + from * along; i < from + n; i++, p += along) if (mask[p]) inked++;
      return inked <= n * 0.75;
    };
    for (let j = 0; length >= enough && j < count; j++) {
      const line = j * across;
      if (!mask[line + middle * along]) continue;
      let from = middle;
      let to = middle + 1;
      while (from > 0 && mask[line + (from - 1) * along]) from--;
      while (to < length && mask[line + to * along]) to++;
      const n = to - from;
      // thin: open a few pixels to both sides, unlike the edge of a filled box
      if (n >= enough && empty(j - 4, from, n) && empty(j + 4, from, n)) return true;
    }
    return false;
  }

  const isChart = (mask, width, height) =>
    hasRule(mask, width, height, 1, width) || hasRule(mask, height, width, width, 1);

  // An opaque logo or heading on plain white. Drawn artwork is solid colour with sharp edges; a photograph or a shaded
  // product has soft steps in between, and many more colours where it is solid. Charts, codes, screenshots and drawings
  // without any solid stroke fail too. 'unmatte' when that is beyond doubt, and then the artwork may reach the edge;
  // 'matte' when only dimming is safe. A vector is no photograph, so one on a white border is dimmed whatever its
  // shading. ' shaded' marks artwork whose solid areas are not one exact colour, which a photograph could be too;
  // ' ink' marks nothing but black on white.
  function matteKind(data, width, height, vector) {
    const white = (p) => data[p * 4] >= 244 && data[p * 4 + 1] >= 244 && data[p * 4 + 2] >= 244;
    // the border first: most photos end here
    let edge = 0;
    let edgeWhite = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x += y && y < height - 1 ? Math.max(1, width - 1) : 1) {
        edge++;
        if (white(y * width + x)) edgeWhite++;
      }
    }
    if (edgeWhite < edge * 0.6) return null;
    const row = width * 4;
    const colours = new Uint32Array(4096); // of solid pixels, 4 bits per channel
    let whites = 0;
    let ink = 0;
    let sharp = 0;
    let soft = 0;
    let solid = 0;
    let pale = 0; // light greys and cold colours, which the lift would make dark
    let exact = 0; // solid pixels equal to their neighbours
    let neutral = true;
    let black = true;
    for (let y = 1; y < height - 1; y++) {
      for (let i = y * row + 4; i < (y + 1) * row - 4; i += 4) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const least = Math.min(r, g, b);
        if (least >= 244) {
          whites++;
          continue;
        }
        if (least < 215) ink++;
        const most = Math.max(r, g, b);
        neutral &&= most - least <= 32;
        let step = 0; // the largest difference among the pixel and its four neighbours
        for (let k = i; k < i + 3; k++) {
          const low = Math.min(data[k], data[k - 4], data[k + 4], data[k - row], data[k + row]);
          const high = Math.max(data[k], data[k - 4], data[k + 4], data[k - row], data[k + row]);
          if (high - low > step) step = high - low;
        }
        if (step > 48) sharp++;
        else if (step > 12 || least >= 215) soft++;
        else {
          solid++;
          if (!step) exact++;
          black &&= most <= 100;
          colours[((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)]++;
          if (r - b < 180 && luminance(r, g, b) > 0.35) pale++;
        }
      }
    }
    const inner = (width - 2) * (height - 2);
    const dim = vector && edgeWhite >= edge * 0.97 && whites >= inner * 0.4 && ink >= inner * 0.03 &&
      solid >= inner * 0.03;
    if (!dim && (whites < inner * 0.4 || ink < inner * 0.03 || solid < 12 || soft > sharp * 1.2)) return null;
    const few = colours.sort().subarray(-5).reduce((sum, n) => sum + n, 0) / solid;
    const sure = few >= 0.9 && soft <= sharp * 0.95 && pale <= solid * 0.03;
    if (!sure && !dim && !(few >= 0.8 && soft <= sharp * 1.2 && edgeWhite >= edge * 0.97)) return null;
    const drawn = new Uint8Array(width * height);
    for (let p = 0; p < drawn.length; p++) drawn[p] = white(p) ? 0 : 1;
    if (isChart(drawn, width, height) || isCode(data, width, height)) return null;
    const shaded = !vector && exact < solid * 0.9;
    return (sure ? 'unmatte' : 'matte') + (shaded ? ' shaded' : '') + (neutral && black ? ' ink' : '');
  }

  function classify(data, width, height, reach, vector) {
    let clear = 0;
    let translucent = 0;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 32) clear++;
      if (data[i] >= 250) continue;
      // a vector sized in millimetres ends part way through its last row and column
      const p = i >> 2;
      const x = p % width;
      if (!vector || x && x < width - 1 && p >= width && p < data.length / 4 - width) translucent++;
    }
    const count = width * height;
    if (clear >= count * 0.08) return transparentKind(data, width, height, reach);
    return translucent <= count * 0.005 ? matteKind(data, width, height, vector) : null;
  }

  // ---- pixels --------------------------------------------------------------

  // The kind of an image or bitmap; undefined when the canvas would be tainted.
  function analyse(source, width, height, judge = classify, vector = false) {
    const long = Math.max(width, height, 1);
    const scale = long > MAX_SAMPLE ? MAX_SAMPLE / long : Math.max(1, Math.floor(MIN_SAMPLE / long));
    const canvas = document.createElement('canvas'); // never attached to the page
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = scale < 1;
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    let data;
    try {
      data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    } catch {
      return undefined;
    }
    return judge(data, canvas.width, canvas.height, 2 * Math.max(1, Math.floor(scale)), vector);
  }

  // Chrome before 140 has no fromBase64.
  function bytesOf(base64) {
    if (Uint8Array.fromBase64) return Uint8Array.fromBase64(base64);
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  // Cross-origin images: the worker fetches the bytes (no credentials, size capped).
  async function analyseFetched(url, width, height, judge = analyse) {
    if (!/^https?:/.test(url) || !globalThis.chrome?.runtime) return null;
    const reply = await chrome.runtime.sendMessage({ type: 'dusk:fetch', url, kind: 'image' });
    if (!reply?.ok) return null;
    const [head, body] = reply.dataUrl.split(',', 2);
    if (head.includes('svg')) {
      const image = new Image();
      image.src = reply.dataUrl;
      await image.decode();
      await turn();
      return spend(() => judge(image, width || image.naturalWidth, height || image.naturalHeight));
    }
    const bitmap = await createImageBitmap(new Blob([bytesOf(body)], { type: head.slice(5).split(';')[0] }));
    try {
      await turn();
      return spend(() => judge(bitmap, bitmap.width, bitmap.height));
    } finally {
      bitmap.close();
    }
  }

  // Many images arrive at once: take turns, and give the page a task between slices.
  let queue = Promise.resolve();
  let spent = 0;
  const turn = () => (queue = queue.then(() => spent > SLICE && new Promise((resolve) => setTimeout(() => {
    spent = 0;
    resolve();
  }))));
  function spend(work) {
    const started = performance.now();
    try {
      return work();
    } finally {
      spent += performance.now() - started;
    }
  }

  // From another origin and without CORS, a picture taints any canvas: known before it is decoded for nothing.
  const foreign = (img, url) => /^https?:/.test(url) && img.crossOrigin === null && new URL(url).origin !== globalThis.origin;

  function verdict(img, url, judge = classify) {
    const key = judge === classify ? url : `plate ${url}`;
    let result = verdicts.get(key);
    if (!result) {
      const width = img.naturalWidth;
      const height = img.naturalHeight;
      result = (async () => {
        const vector = SVG_URL.test(url);
        if (!vector && width * height > MAX_AREA) return null;
        const read = (source, w, h) => analyse(source, w, h, judge, vector);
        if (foreign(img, url)) return analyseFetched(url, width, height, read);
        // decode off the main thread; SVG stays as it is, to be drawn at the size it is sampled at
        const bitmap = vector ? null : await createImageBitmap(img).catch(() => null);
        await turn();
        const kind = spend(() => read(bitmap || img, width, height));
        bitmap?.close();
        return kind === undefined ? analyseFetched(url, width, height, read) : kind;
      })().catch(() => null);
      if (verdicts.size >= 1000) verdicts.clear();
      verdicts.set(key, result);
    }
    return result;
  }

  // ---- the page ------------------------------------------------------------

  // True when the image sits on a picture, on a surface the page itself made dark, or on something that stayed light
  // enough for dark ink to read better on it than lifted ink would (a mid-tone brand surface included), where it reads
  // as it is. The thresholds lie just above where darkened surfaces stop (OKLab lightness .58).
  function onLightBackdrop(el) {
    for (let node = el; node; node = node.parentElement || node.getRootNode().host) {
      const style = getComputedStyle(node);
      // a wallpaper Dusk darkened is a dark ground
      if (style.backgroundImage.includes('url(')) return !(globalThis.DuskBackdrop?.light(node) < 1);
      // a gradient paints over the colour
      const colors = style.backgroundImage.match(/(?:rgba?|(?:ok)?lab|(?:ok)?lch|color)\([^()]*\)/g) || [];
      const light = [...colors, style.backgroundColor].map(lightness).find((value) => value !== null);
      // one that was dark as designed stays (--dusk-d), and what was drawn for it reads as it is
      if (light !== undefined) return light || style.getPropertyValue('--dusk-d').trim() === '1';
    }
    return false;
  }

  // null for a colour too faint to decide anything
  function lightness(color) {
    const n = (color.replace(/^color\([\w-]+/, '').match(/-?[\d.]+(e-?\d+)?/g) || []).map(Number);
    if ((n[3] ?? 1) < 0.5) return null;
    if (color.startsWith('rgb')) return luminance(n[0], n[1], n[2]) > 0.22;
    if (color.startsWith('okl')) return n[0] > 0.6;
    if (color.startsWith('l')) return n[0] > 54; // lab, lch
    return luminance(n[0] * 255, n[1] * 255, n[2] * 255) > 0.22;
  }

  // The picture covers the element's box, all but exactly, so fractions of the box are fractions of the picture.
  // `shape`: width over height of the box.
  function fills(img, shape) {
    const s = getComputedStyle(img);
    return (s.objectFit === 'fill' || Math.abs((shape * img.naturalHeight) / img.naturalWidth - 1) < 0.03) && [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft,
      s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth].every((v) => parseFloat(v) === 0);
  }

  const quoted = (value) => `"${value.replace(/["\\\n\r\f]/g, (c) => `\\${c.charCodeAt(0).toString(16)} `)}"`;

  // The selector for this image and its twins; null when it cannot be named.
  function selectorOf(img) {
    const src = img.getAttribute('src');
    const srcset = img.getAttribute('srcset');
    if (!src || src.length > MAX_SRC || srcset?.length > MAX_SRC) return null;
    // lazy loaders share one placeholder src, so srcset is part of the name
    const target = `img[src=${quoted(src)}]${srcset === null ? ':not([srcset])' : `[srcset=${quoted(srcset)}]`}`;
    const parent = img.parentElement;
    if (parent?.localName !== 'picture') return `${target}:not(picture > *)`;
    // inside <picture> the sources choose the file, so they are part of the name too
    const sources = [...parent.children].filter((e) => e.localName === 'source')
      .map((e) => e.getAttribute('srcset') || '');
    if (sources.join('').length > MAX_SRC) return null;
    const has = sources.map((value) => `:has(> source[srcset=${quoted(value)}])`).join('');
    return `picture${has || ':not(:has(> source))'} > ${target}`;
  }

  // Loaded, and showing what its attributes now say.
  function ready(img) {
    if (!img.complete || !img.naturalWidth) return false;
    if (img.hasAttribute('srcset') || img.parentElement?.localName === 'picture') return true;
    try {
      return new URL(img.getAttribute('src'), img.baseURI).href === img.currentSrc;
    } catch {
      return false;
    }
  }

  // No layout reads here: the rendered size comes from the ResizeObserver, after the browser's own layout.
  function consider(img) {
    const mine = run;
    if (!mine || !img.getAttribute('src')) return;
    if (!mine.listening.has(img)) {
      mine.listening.add(img);
      img.addEventListener('load', () => consider(img), { signal: mine.signal });
    }
    if (!ready(img)) return;
    mine.sizes.unobserve(img); // observing afresh reports the size again
    mine.sizes.observe(img);
  }

  function onSizes(mine, entries) {
    for (const { target: img, contentRect: { width, height } } of entries) {
      // too big or not shown: stay, a later size may qualify
      const fits = width <= MAX_WIDTH && height <= MAX_HEIGHT || width <= MAX_SQUARE && height <= MAX_SQUARE;
      const wide = !fits && width <= MAX_WIDE && height <= MAX_TALL && width >= height * 4;
      if (width < MIN_SIDE || height < MIN_SIDE) continue;
      if (!fits && !wide) {
        lookForPlate(mine, img, width, height);
        continue;
      }
      if (!wide) mine.sizes.unobserve(img); // a plate is for larger sizes only, and this one may yet grow
      else if (mine.looked.get(img) === img.currentSrc) continue;
      const selector = selectorOf(img);
      if (!selector || !ready(img)) continue;
      verdict(img, img.currentSrc).then((found) => {
        const kind = found && run === mine && ruleFor(found, img, width, height, wide);
        if (kind) add(mine, img, selector, kind, width / height);
        else if (!found && run === mine && wide) lookForPlate(mine, img, width, height);
      });
    }
  }

  // The rule for a verdict at this size, or null.
  function ruleFor(found, img, width, height, wide) {
    if (typeof found !== 'string') return found;
    const [name, ...traits] = found.split(' ');
    if (!/matte$/.test(name)) return name;
    if (wide) return null; // a banner on white may be anything
    const squarish = Math.max(width, height) < Math.min(width, height) * 2;
    // black and white in a file no larger than an icon's is taken for one
    const icon = traits.includes('ink') && Math.max(img.naturalWidth, img.naturalHeight) <= 96;
    if (!icon && traits.includes('shaded') && squarish && Math.min(width, height) >= PHOTO_SIDE) return null;
    // a small white tile stays, unless it is surely an icon
    if (width * height >= MIN_PLATE) return name;
    return icon && name === 'unmatte' ? name : null;
  }

  // JPEG has no transparency, so those are not even read.
  function lookForPlate(mine, img, width, height) {
    const url = img.currentSrc;
    if (Math.min(width, height) < PLATE_SIDE || width * height < PLATE_AREA || mine.looked.get(img) === url || JPEG.test(url)) return;
    const selector = selectorOf(img);
    if (!selector || !ready(img)) return;
    mine.looked.set(img, url);
    if (!mine.pictures.has(url)) {
      if (mine.pictures.size >= MAX_PLATE_LOOKS) return;
      mine.pictures.add(url);
    }
    verdict(img, url, plateKind).then((kind) => {
      if (kind && run === mine) add(mine, img, selector, kind, width / height);
    });
  }

  function add(mine, img, selector, kind, shape) {
    mine.queue.push([img, selector, kind, shape]);
    schedule(mine, 30);
  }

  function schedule(mine, delay) {
    if (mine.timer) return;
    mine.timer = setTimeout(() => {
      mine.timer = 0;
      flush(mine);
    }, delay);
  }

  // A sheet still on its way may yet darken what a picture was found on: look once more when the page is loaded and
  // its sheets are in.
  function doubt(mine, img, selector) {
    if (mine.doubted.has(img)) return;
    mine.doubted.add(img);
    mine.doubts.push([img, selector]);
    if (mine.doubts.length > 1) return;
    const loaded = document.readyState === 'complete' ? null
      : new Promise((resolve) => addEventListener('load', resolve, { once: true, signal: mine.signal }));
    Promise.all([loaded, globalThis.DuskEngine.settled?.()]).then(() => setTimeout(() => {
      if (run !== mine) return;
      for (const [again, name] of mine.doubts.splice(0)) {
        mine.blocked.delete(name);
        if (again.isConnected) consider(again);
      }
    }, 300));
  }

  // Backdrops can only be judged once the page is themed.
  function flush(mine) {
    if (run !== mine) return;
    const tokens = (document.documentElement.getAttribute('data-dusk') || '').split(/\s+/);
    if (!tokens.includes('on') || tokens.includes('raw')) {
      if (mine.waits++ < 40) schedule(mine, 100);
      return;
    }
    mine.waits = 0;
    let changed = false;
    for (const [img, selector, kind, shape] of mine.queue.splice(0)) {
      if (selectorOf(img) !== selector) continue;
      if (mine.blocked.has(selector)) {
        doubt(mine, img, selector);
        continue;
      }
      const known = mine.rules.has(selector);
      if (!known && (mine.rules.size >= MAX_RULES || getComputedStyle(img).filter !== 'none')) continue; // the page's filter wins
      if (!known && typeof kind !== 'string' && !fills(img, shape)) continue;
      // a code or plate already has the ground we gave it, so look behind that
      const behind = img.parentElement || img.getRootNode().host;
      // a filter takes the image's own background away, so what lies behind that has to be dark too
      const own = !known && !backed(kind) && lightness(getComputedStyle(img).backgroundColor) !== null;
      if (onLightBackdrop(known && backed(kind) ? behind : img) || own && onLightBackdrop(behind)) {
        // one rule serves every copy, so a copy on a light ground rules it out
        mine.blocked.add(selector);
        changed = mine.rules.delete(selector) || changed;
        doubt(mine, img, selector);
      } else if (!known) {
        mine.rules.set(selector, kind);
        changed = true;
      }
    }
    if (!changed) return;
    let css = '';
    // Images of one kind share a rule: a filter is long. The engine drops the :root prefix in the copy it gives to
    // shadow roots.
    const shared = new Map();
    for (const [selector, kind] of mine.rules) {
      const key = String(kind);
      if (!shared.has(key)) shared.set(key, [kind, []]);
      shared.get(key)[1].push(`${ACTIVE} ${selector}`);
    }
    for (const [kind, selectors] of shared.values()) css += `${selectors.join(',')}{${ruleOf(kind)}}\n`;
    mine.sheet.replace(css);
    globalThis.DuskMedia?.poke(); // a lifted image may lie over a light picture
  }

  globalThis.DuskImages = {
    // for surfaces/sprites.js
    tools: { ACTIVE, DARK, GREY, KEEP, RED, LIFT_PARTS, LIFT_GREY, classes, isFlat, isCode, analyseFetched, bytesOf, turn, spend },
    // whether a filter of ours recolours this image
    lifted(img) {
      const kind = run?.rules.size && run.rules.get(selectorOf(img));
      return !!kind && !backed(kind);
    },
    foreign, // for surfaces/media.js
    start() {
      const engine = globalThis.DuskEngine;
      if (run || !engine) return;
      const abort = new AbortController();
      const mine = (run = {
        abort, signal: abort.signal, rules: new Map(), blocked: new Set(), doubted: new WeakSet(), doubts: [], queue: [], timer: 0, waits: 0,
        listening: new WeakSet(), looked: new WeakMap(), pictures: new Set(), sizes: null, sheet: engine.addSheet('images'),
        unsubscribe: null,
      });
      mine.sizes = new ResizeObserver((entries) => onSizes(mine, entries));
      mine.unsubscribe = engine.onElements((roots) => {
        if (run !== mine) return;
        for (const root of roots) {
          if (root.localName === 'img') consider(root);
          else for (const img of root.querySelectorAll?.('img') || []) consider(img);
        }
      });
    },
    stop() {
      if (!run) return;
      const { abort, sheet, sizes, unsubscribe, timer } = run;
      run = null;
      abort.abort();
      sizes.disconnect();
      clearTimeout(timer);
      unsubscribe?.();
      sheet.replace('');
    },
  };
})();
