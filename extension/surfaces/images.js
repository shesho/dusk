// Dusk: keep logos and icons readable on the dark page. Dark ink on a transparent ground is lifted (only the
// dark part when the rest is a brand colour or light), a flat logo on a white matte is dimmed a little, and a
// transparent QR code or barcode gets a white ground. Photos and everything doubtful are left alone. Images are
// never touched: the rules come from a Dusk-owned stylesheet keyed on the src and srcset attributes.
(() => {
  'use strict';
  if (globalThis.DuskImages) return;

  const MAX_WIDTH = 480; // rendered CSS px: icons, logos and headings set as images, not pictures
  const MAX_HEIGHT = 128;
  const MAX_SQUARE = 200; // a crest or partner logo in a square box
  const MIN_SIDE = 8;
  const MIN_PLATE = 2000; // rendered px^2: a smaller white tile (a flag, a favicon) does not glare
  const MAX_AREA = 4e6; // natural px; anything larger is a picture (a vector's natural size says nothing)
  const SVG_URL = /\.svg([?#]|$)|^data:image\/svg/i;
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
  const RULES = {
    lift: `filter:${LIFT}`,
    parts: `filter:${LIFT_PARTS}`,
    deep: `filter:${LIFT_DEEP}`,
    matte: 'filter:brightness(.84)',
    code: 'background-color:#fff;box-shadow:0 0 0 6px #fff', // inverted codes do not scan
  };
  // a kind is a name above, or the rectangle to lift
  const ruleOf = (kind) => (typeof kind === 'string' ? RULES[kind] : `filter:${liftRegion(kind)}`);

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
  function hasFinders(at, width, height) {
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
    const matches = (runs) => {
      const unit = (runs[0] + runs[1] + runs[2] + runs[3] + runs[4]) / 7;
      return runs.every((n, i) => Math.abs(n - (i === 2 ? 3 : 1) * unit) <= (i === 2 ? 1.5 : 0.6) * unit);
    };
    // runs through (x, y), walking down the column
    const column = (x, y) => {
      const runs = [0, 0, 0, 0, 0];
      for (const step of [-1, 1]) {
        let j = step < 0 ? y : y + 1;
        for (let k = 2; k >= 0 && k <= 4; k += step) {
          const ink = k % 2 === 0;
          while (j >= 0 && j < height && !!at(x, j) === ink) {
            runs[k]++;
            j += step;
          }
        }
      }
      return runs.every((n) => n > 0) && matches(runs);
    };
    for (let y = 0; y < height; y++) {
      const starts = [0];
      for (let x = 1; x < width; x++) if (at(x, y) !== at(x - 1, y)) starts.push(x);
      starts.push(width);
      for (let i = 0; i + 5 < starts.length; i++) {
        if (!at(starts[i], y)) continue;
        const runs = [0, 1, 2, 3, 4].map((k) => starts[i + k + 1] - starts[i + k]);
        if (!matches(runs)) continue;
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
  function lines(at, length, count) {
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
      for (let i = 0; i < length; i++) {
        const ink = at(i, j);
        any |= ink;
        dots += ink;
        if (ink !== (i ? at(i - 1, j) : 0)) {
          n++;
          boundaries[i]++;
        }
        if (j && ink !== at(i, j - 1)) differs++;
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
    const at = (x, y) => ink[y * width + x];
    const rows = lines(at, width, height);
    const columns = lines((y, x) => at(x, y), height, width);
    const ratio = columns.span / (rows.span || 1);
    // other matrix codes: square, busy both ways, about half ink and, unlike a seal or an emblem, on a grid
    const dense = rows.mean >= 9 && columns.mean >= 9 && ratio > 0.8 && ratio < 1.25 &&
      rows.ink >= rows.span * columns.span * 0.33 && rows.grid && columns.grid;
    return rows.barred || columns.barred || dense || hasFinders(at, width, height);
  }

  // Dark or mid-grey ink on a transparent ground.
  function transparentKind(data, width, height, reach) {
    let inked = 0;
    let solid = 0;
    let weight = 0;
    const share = [0, 0, 0, 0, 0];
    const cls = classes(data);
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
    if (isChart((x, y) => cls[y * width + x] > 0, width, height)) return null;
    if (flat && standsAlone(sorted, width, height, reach)) return 'parts';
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

  // A long thin straight line: a chart's axis or gridline. `at(i, j)` is true on ink, i runs along the line.
  function hasRule(at, length, count) {
    const longest = (j) => {
      let best = 0;
      let from = 0;
      for (let i = 0, n = 0; i < length; i++) {
        n = at(i, j) ? n + 1 : 0;
        if (n > best) {
          best = n;
          from = i - n + 1;
        }
      }
      return [from, best];
    };
    const empty = (j, from, n) => {
      let inked = 0;
      for (let i = from; j >= 0 && j < count && i < from + n; i++) inked += at(i, j) ? 1 : 0;
      return inked <= n * 0.75;
    };
    for (let j = 0; j < count; j++) {
      const [from, n] = longest(j);
      // thin: open a few pixels to both sides, unlike the edge of a filled box
      if (n >= 64 && n >= length * 0.7 && empty(j - 4, from, n) && empty(j + 4, from, n)) return true;
    }
    return false;
  }

  const isChart = (at, width, height) => hasRule(at, width, height) || hasRule((y, x) => at(x, y), height, width);

  // An opaque logo or heading on plain white. Strict on purpose: a border of pure white, mostly white, bold
  // strokes in a few flat colours. Photos, shaded products, charts, screenshots, line drawings and signatures fail.
  function isMatte(data, width, height) {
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
    if (edgeWhite < edge * 0.97) return false;
    let whites = 0;
    let ink = 0;
    let flat = 0;
    const body = new Uint8Array(width * height); // ink inside a stroke
    for (let y = 1; y < height - 1; y++) {
      for (let p = y * width + 1; p < (y + 1) * width - 1; p++) {
        if (white(p)) whites++;
        else if (Math.min(data[p * 4], data[p * 4 + 1], data[p * 4 + 2]) < 215) {
          ink++;
          if (difference(data, p, p - 1) <= 10 && difference(data, p, p + 1) <= 10 &&
              difference(data, p, p - width) <= 10 && difference(data, p, p + width) <= 10) {
            body[p] = 1;
            flat++;
          }
        }
      }
    }
    const inner = (width - 2) * (height - 2);
    return whites >= inner * 0.5 && ink >= inner * 0.03 && flat >= ink * 0.3 &&
      concentration(data, body) >= 0.85 && !isCode(data, width, height) &&
      !isChart((x, y) => !white(y * width + x), width, height);
  }

  function classify(data, width, height, reach) {
    let clear = 0;
    let translucent = 0;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 32) clear++;
      if (data[i] < 250) translucent++;
    }
    const count = width * height;
    if (clear >= count * 0.08) return transparentKind(data, width, height, reach);
    return translucent <= count * 0.005 && isMatte(data, width, height) ? 'matte' : null;
  }

  // ---- pixels --------------------------------------------------------------

  // The kind of an image or bitmap; undefined when the canvas would be tainted.
  function analyse(source, width, height) {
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
    return classify(data, canvas.width, canvas.height, 2 * Math.max(1, Math.floor(scale)));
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
    const binary = atob(body);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const bitmap = await createImageBitmap(new Blob([bytes], { type: head.slice(5).split(';')[0] }));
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

  function verdict(img, url) {
    let result = verdicts.get(url);
    if (!result) {
      const width = img.naturalWidth;
      const height = img.naturalHeight;
      result = (async () => {
        const vector = SVG_URL.test(url);
        if (!vector && width * height > MAX_AREA) return null;
        // decode off the main thread; SVG stays as it is, to be drawn at the size it is sampled at
        const bitmap = vector ? null : await createImageBitmap(img).catch(() => null);
        await turn();
        const kind = spend(() => analyse(bitmap || img, width, height));
        bitmap?.close();
        return kind === undefined ? analyseFetched(url, width, height) : kind;
      })().catch(() => null);
      if (verdicts.size >= 1000) verdicts.clear();
      verdicts.set(url, result);
    }
    return result;
  }

  // ---- the page ------------------------------------------------------------

  // True when the image sits on a picture, or on something that stayed light enough for dark ink to read better on
  // it than lifted ink would (a mid-tone brand surface included), where it reads as it is. The thresholds lie just
  // above where darkened surfaces stop (OKLab lightness .58).
  function onLightBackdrop(el) {
    for (let node = el; node; node = node.parentElement || node.getRootNode().host) {
      const style = getComputedStyle(node);
      if (style.backgroundImage.includes('url(')) return true;
      // a gradient paints over the colour
      const colors = style.backgroundImage.match(/(?:rgba?|(?:ok)?lab|(?:ok)?lch|color)\([^()]*\)/g) || [];
      const light = [...colors, style.backgroundColor].map(lightness).find((value) => value !== null);
      if (light !== undefined) return light;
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
      if (width < MIN_SIDE || height < MIN_SIDE || !fits) continue;
      mine.sizes.unobserve(img);
      const selector = selectorOf(img);
      if (!selector || !ready(img)) continue;
      verdict(img, img.currentSrc).then((kind) => {
        if (!kind || run !== mine || (kind === 'matte' && width * height < MIN_PLATE)) return;
        mine.queue.push([img, selector, kind, width / height]);
        schedule(mine, 30);
      });
    }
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
      // a code already has the white ground we gave it, so look behind that
      const ground = known && kind === 'code' ? img.parentElement || img.getRootNode().host : img;
      if (onLightBackdrop(ground)) {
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
    // The engine drops the :root prefix in the copy it gives to shadow roots.
    for (const [selector, kind] of mine.rules) css += `${ACTIVE} ${selector}{${ruleOf(kind)}}\n`;
    mine.sheet.replace(css);
    globalThis.DuskMedia?.poke(); // a lifted image may lie over a light picture
  }

  globalThis.DuskImages = {
    // for surfaces/sprites.js
    tools: { ACTIVE, DARK, GREY, KEEP, RED, LIFT_PARTS, LIFT_GREY, classes, isFlat, isCode, analyseFetched, turn, spend },
    // whether a filter of ours recolours this image
    lifted(img) {
      const kind = run?.rules.size && run.rules.get(selectorOf(img));
      return !!kind && kind !== 'code';
    },
    start() {
      const engine = globalThis.DuskEngine;
      if (run || !engine) return;
      const abort = new AbortController();
      const mine = (run = {
        abort, signal: abort.signal, rules: new Map(), blocked: new Set(), doubted: new WeakSet(), doubts: [], queue: [], timer: 0, waits: 0,
        listening: new WeakSet(), sizes: null, sheet: engine.addSheet('images'), unsubscribe: null,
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
