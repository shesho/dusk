// Dusk: Google Docs and Sheets paint on <canvas>. Runs in the MAIN world after shared/color.js.
// Colours are mapped by role at draw time and the context property is put back after each call.
// drawImage and putImageData are not touched, so pictures are drawn as they are.
(() => {
  'use strict';
  const color = globalThis.DuskColor;
  delete globalThis.DuskColor; // the page must not see it
  const protos = [globalThis.CanvasRenderingContext2D, globalThis.OffscreenCanvasRenderingContext2D]
    .filter(Boolean).map((C) => C.prototype);
  const installed = Symbol.for('dusk.canvas');
  if (!color || !protos.length || protos[0][installed]) return;

  let seenAttr;
  let seenActive = false;
  const isActive = () => {
    const attr = document.documentElement?.getAttribute('data-dusk') ?? null;
    if (attr !== seenAttr) {
      seenAttr = attr;
      const tokens = attr ? attr.split(/\s+/) : [];
      seenActive = tokens.includes('on') && !tokens.includes('raw');
    }
    return seenActive;
  };

  const cache = new Map(); // 'role|style' -> mapped colour, or null to leave as is
  const mapped = (style, role) => {
    const key = role + '|' + style;
    let out = cache.get(key);
    if (out === undefined) {
      out = color.map(style, role);
      if (out === style) out = null;
      if (cache.size > 4000) cache.clear();
      cache.set(key, out);
    }
    return out;
  };

  const linear = (v) => (v <= 10.31 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  const luminances = new Map();
  const luminance = (style) => {
    let out = luminances.get(style);
    if (out === undefined) {
      const c = color.parse(style);
      out = c ? 0.2126 * linear(c.r) + 0.7152 * linear(c.g) + 0.0722 * linear(c.b) : 1;
      if (luminances.size > 4000) luminances.clear();
      luminances.set(style, out);
    }
    return out;
  };

  // A dark mark is ink, not a surface: mapped as a background it would vanish into the dark page.
  const rectRole = (style, args) => {
    const w = Math.abs(args[2]);
    const h = Math.abs(args[3]);
    if (Math.min(w, h) <= 2) return 'border'; // underlines, rules, gridlines
    return Math.max(w, h) <= 12 && luminance(style) < 0.18 ? 'text' : 'bg'; // square bullets
  };

  const wrap = (proto, name, property, roleOf) => {
    const original = proto[name];
    if (!original) return;
    proto[name] = {
      [name](...args) {
        // Blend modes (selection and highlight overlays) already work on a dark canvas with the page's own colour.
        if (!isActive() || this.globalCompositeOperation !== 'source-over') return original.apply(this, args);
        const style = this[property];
        const next = typeof style === 'string' ? mapped(style, roleOf(style, args)) : null; // gradients, patterns
        if (next === null) return original.apply(this, args);
        this[property] = next;
        try {
          return original.apply(this, args);
        } finally {
          this[property] = style;
        }
      },
    }[name];
  };

  for (const proto of protos) {
    proto[installed] = true;
    wrap(proto, 'fillRect', 'fillStyle', rectRole);
    wrap(proto, 'fill', 'fillStyle', (style) => (luminance(style) < 0.03 ? 'text' : 'bg'));
    wrap(proto, 'fillText', 'fillStyle', () => 'text');
    wrap(proto, 'strokeText', 'strokeStyle', () => 'text');
    wrap(proto, 'stroke', 'strokeStyle', () => 'border');
    wrap(proto, 'strokeRect', 'strokeStyle', () => 'border');
  }

  // Pixels already painted keep their colours, so ask the app to paint again. "contextrestored" is how a canvas
  // asks for that, and the only request view-only Docs answers; other apps paint again on focus or resize.
  const repaint = () => {
    for (const canvas of document.querySelectorAll('canvas')) canvas.dispatchEvent(new Event('contextrestored'));
    dispatchEvent(new Event('resize'));
    dispatchEvent(new Event('focus'));
  };
  let painted = false;
  let printing = false;
  let again = 0;
  addEventListener('beforeprint', () => (printing = true), true);
  addEventListener('afterprint', () => (printing = false), true);
  const sync = () => {
    // Originals restored for a moment (copy, an edit) are no reason to paint again; for paper they are.
    const tokens = document.documentElement?.getAttribute('data-dusk')?.split(/\s+/) || [];
    const active = tokens.includes('on') && !(printing && tokens.includes('raw'));
    if (active === painted) return;
    painted = active;
    repaint();
    // An app that is still starting may have drawn already but not be listening yet: ask again later.
    clearTimeout(again);
    again = setTimeout(repaint, 1500);
    if (document.readyState !== 'complete') addEventListener('load', () => setTimeout(repaint, 500), { once: true });
  };
  // the document, not its root: document.open() brings a new one
  new MutationObserver(sync).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-dusk'] });
  sync(); // the page may already be on, with something drawn before this script ran
})();
