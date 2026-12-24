// Rewrites colour declarations in place in every readable sheet, and mirrors the ones that are not readable.
(() => {
  const E = globalThis.DuskEngine ||= {};
  if (E.sheets) return;
  const V = E.values;
  const MIRROR = 'data-dusk-mirror';
  const MAX_CSS = 4 * 1024 * 1024;
  const MAX_AGAIN = 6; // times a copy is written again
  const SLICE = 12; // ms of rewriting a mirrored sheet before the page gets its turn

  let ctx, seen, leaves, records, queue, deferred, unresolved, mirrors, imports, fetches, isOwn, onMirror, onFail;
  let users, adaptive, toldAt, sensedAt, revisedAt, nativeSeen, imagesSeen;
  let varBlocks, fills, inkSeen, inks, turns, turned, sources, added;
  const MAX_PICTURES = 600;
  let pictures = new Set(), contents = new Map();
  let frames = 0; // how many there have been
  const MAX_FRAMES = 3000;
  let framed = [], pruneFramesAt = MAX_FRAMES, byPicture = new Map(), known = 0, boxes = new Map(); // rules with a picture behind a box
  // Reading every rule is the slow part of theming a large page. When Dusk is switched off there, what it found out is
  // kept for a while (`parked`), and switching back on only writes the colours again.
  const KEEP = 5 * 60 * 1000; // ms
  let parked = false, preparing = false, deadline = 0, cut = false, forget = 0, given = [], texts;
  let epoch = 0, raw = false, ruleCount = 0, lastVersion = 0, pruneAt = 20000, blocksSeen = 0, varsSeen = 0, slices = 0;

  // true: what was kept is used, and resume() writes it back
  function start(options) {
    clearTimeout(forget);
    if (parked && !unchanged()) stop();
    if (parked) {
      preparing = false;
      ({ isOwn, onMirror, onFail } = options);
      return true;
    }
    epoch++;
    ({ isOwn, onMirror, onFail } = options);
    ctx = V.createContext();
    seen = new WeakSet();
    pictures = new Set();
    contents = new Map();
    framed = [];
    byPicture = new Map();
    known = 0;
    boxes = new Map();
    pruneFramesAt = MAX_FRAMES;
    leaves = new WeakSet(); // style rules without nested rules: nothing to do on later passes
    records = new Map();
    queue = []; // writes, held back until everything has been read
    deferred = [];
    unresolved = [];
    users = []; // blocks that use variables, planned again if one turns out to hold light-dark()
    adaptive = false;
    toldAt = sensedAt = revisedAt = 0;
    mirrors = new Map();
    imports = []; // rules of ours inside page sheets
    fetches = new Set();
    varBlocks = []; // blocks declaring colour variables
    fills = []; // [style, fills of its block] that a rule making such a box ink would change
    inkSeen = 0;
    inks = []; // ink rules waiting, like all writes, until everything has been read
    turns = []; // boxes that may go dark on a surface that stays, not written yet
    turned = new Set(); // all of them so far
    sources = new Map(); // sheet -> its rules as parsed from its source text
    added = new WeakSet();
    blocksSeen = varsSeen = nativeSeen = imagesSeen = slices = 0;
    raw = false;
    ruleCount = 0;
    lastVersion = 0;
    given = [];
    texts = new WeakMap(); // rule -> its declarations as the page wrote them
    return false;
  }

  // ---- walking -------------------------------------------------------------
  // the full pass: CSSOM calls do not say which sheet changed
  function scan(roots) {
    update(function* () {
      for (const root of roots) {
        yield* root.styleSheets || [];
        yield* root.adoptedStyleSheets || [];
      }
    }());
  }

  // only the sheets given; also keeps mirrors in place
  function update(sheets) {
    if (raw || !records) return;
    syncMirrors();
    ctx.refresh();
    for (const sheet of sheets) visit(sheet);
    flush();
    if (records.size > pruneAt) prune();
  }

  function visit(sheet) {
    if (isOwn(sheet)) return;
    const node = sheet.ownerNode;
    if (node?.hasAttribute?.(MIRROR)) return;
    let rules;
    try { rules = sheet.cssRules; }
    catch { if (node?.nodeName === 'LINK' && !preparing) mirrorLink(node, sheet); return; }
    walk(rules, sheet);
  }

  function walk(rules, sheet) {
    for (let i = 0, n = rules.length; i < n; i++) {
      const rule = rules[i];
      if (leaves.has(rule)) continue;
      const known = seen.has(rule);
      const type = rule.type; // cheap, unlike selectorText
      if (type === 3) { // @import
        if (!rule.styleSheet) continue;
        let inner;
        try { inner = rule.styleSheet.cssRules; }
        catch { if (!known && !preparing) { seen.add(rule); mirrorImport(rule, sheet); } continue; }
        walk(inner, rule.styleSheet);
        continue;
      }
      // style rules, keyframes and the bare declarations nested inside at-rules
      const declares = type === 1 || type === 8 || type === 0 && rule.style !== undefined;
      if (!known) {
        // the slice starts at the first rule there is work on, so that each gets some done
        if (preparing && performance.now() > (deadline ||= performance.now() + SLICE)) {
          cut = true;
          return;
        }
        seen.add(rule);
        if (declares) {
          ruleCount++;
          try { process(rule); } catch { /* one odd rule must not stop the pass */ }
        }
      }
      const inner = rule.cssRules;
      if (inner && inner.length) walk(inner, sheet);
      else if (declares && seen.has(rule)) leaves.add(rule);
    }
  }

  // custom properties turned up elsewhere (style attributes): plan again only what was waiting for one of them
  function retry(names) {
    if (!records || raw) return;
    const uses = entry => {
      const text = textOf(entry);
      return names.some(name => text.includes(name));
    };
    deferred.push(...unresolved.filter(uses));
    unresolved = unresolved.filter(entry => !uses(entry));
    lastVersion = ctx.version;
    flush(false); // the new values are declarations: no need to ask for style again
  }

  const textOf = ({ info }) => info.text + [...info.props, ...info.shadows].map(p => p[1]).join(' ');

  function process(rule) {
    const style = rule.style;
    // '': nothing in it for Dusk, which is checked again rather than its text kept (unchanged())
    if (!V.speaks(style, rule)) return void texts.set(rule, '');
    texts.set(rule, style.cssText);
    const info = V.analyse(style, ctx, rule.selectorText);
    info.flags.rule = rule;
    info.flags.base = () => baseOf(rule);
    if (info.lossy && preparing) { // needs the sheet's source: when it is wanted for real
      seen.delete(rule);
      return;
    }
    notePicture(rule, info);
    if (info.vars.length) varBlocks.push({ style, vars: info.vars, node: ownerOf(style) });
    if (info.lossy) recover(rule, info);
    const entry = { rule, style, info, tries: 0 };
    noteFrame(rule, info, { ...entry, node: ownerOf(style) });
    const uses = info.pending.length || [...info.props, ...info.shadows].some(([, v]) => v.includes('var('));
    if (uses) users.push(entry);
    // shorthands with var() need the text before any write, and knowledge of all variables
    if (info.pending.length) deferred.push(entry);
    else if (info.speaks) {
      queue.push([style, planned(entry), null]);
      if (info.unsure) unresolved.push(entry);
    }
  }

  // the rule's selector with the nesting written out: '&' is the parent's, and declarations nested bare take it whole
  function resolved(rule) {
    let parent = rule.parentRule;
    while (parent && parent.selectorText === undefined) parent = parent.parentRule; // @media and the like
    if (!parent) return rule.selectorText;
    const outer = resolved(parent);
    return outer && (rule.selectorText?.replaceAll('&', () => `:is(${outer})`) ?? outer);
  }

  // rules that paint a picture behind a box: surfaces/media.js looks at what lies over such boxes
  function notePicture(rule, info) {
    let selector = rule.selectorText;
    // rules that may put an image in place of a box: surfaces/sprites.js looks at what they show
    if (info.flags.content && selector && contents.size < MAX_PICTURES && !/&|:host|::slotted|::part/.test(selector)) {
      contents.set(selector, info.flags.content);
    }
    if (!info.flags.picture || pictures.size >= MAX_PICTURES) return;
    selector = resolved(rule);
    if (selector && !/&|::|:(before|after|first-l)/.test(selector)) pictures.add(selector);
  }

  // Rules that may draw an icon behind a box, known by what their subjects are called, so that surfaces/sprites.js can
  // tell from an element's own names whether it is worth asking what it shows: a page can have thousands of them.
  function noteFrame(rule, info, entry, again) {
    const value = info.pending.some(([p]) => p === 'background-image') ? info.text : info.props.find(([p]) => p === 'background-image')?.[1];
    if (!value?.includes('url(') || !rule.selectorText || rule.selectorText.length > 5000) return;
    framed.push(Object.assign(entry, { value }));
    if (again) return;
    frames++;
    nameBoxes(entry);
    if (framed.length > pruneFramesAt) {
      reframe(isLive);
      pruneFramesAt = Math.max(MAX_FRAMES, framed.length * 2);
    }
  }

  function nameBoxes(entry) {
    const { rule } = entry;
    const state = /:(hover|focus|active|checked)/.test(rule.selectorText);
    for (const names of V.subjects(rule.selectorText)) {
      const name = (names.find(n => /^[.#]/.test(n)) || names[0] || '*').replace(/\\(.)/g, '$1');
      let box = boxes.get(name);
      if (!box) boxes.set(name, box = { states: [], urls: null, layers: new Set() });
      for (const layer of ['before', 'after']) if (rule.selectorText.includes(':' + layer)) box.layers.add('::' + layer);
      if (!state || box.states.length >= 20) continue;
      box.states.push(entry);
      box.urls = null;
    }
  }

  function baseOf(rule) {
    const sheet = rule.parentStyleSheet;
    return sheet?.href || sheet?.ownerNode?.baseURI || document.baseURI;
  }

  // the pictures an element of this name shows only in some state (under the pointer, say); null: no rule for the name
  function statePictures(name) {
    const box = boxes.get(name);
    return box ? box.urls ||= [...new Set(box.states.flatMap(({ rule, value }) => V.picturesIn(value, baseOf(rule))))] : null;
  }

  // does a rule draw a picture on this layer (::before, ::after) of elements of this name?
  const drawsOn = (name, layer) => !!boxes.get(name)?.layers.has(layer);

  // `ctx.lifted` has changed for these URLs. false = not now
  function relift(urls) {
    if (!records || raw) return false;
    for (; known < framed.length; known++) {
      const { rule, value } = framed[known];
      for (const url of V.picturesIn(value, baseOf(rule))) {
        const list = byPicture.get(url);
        if (list) list.push(framed[known]);
        else byPicture.set(url, [framed[known]]);
      }
    }
    for (const frame of new Set(urls.flatMap(url => byPicture.get(url) || []))) liftFrame(frame);
    return true;
  }

  function liftFrame(frame) {
    const { rule, value, style, info } = frame;
    if (!isLive(frame)) return;
    if (frame.ours) {
      rule.style.setProperty('background-image', V.mapImages(value, 'bg', ctx, false, () => baseOf(rule)), rule.style.getPropertyPriority('background-image'));
      return;
    }
    // the page may have written another picture into its rule since it was read
    const record = records.get(style);
    if (record?.ops.some(op => /^background/.test(op[0]) && pageChanged(style, op))) return;
    if (!record?.at.has('background-image')) {
      const pending = info.pending.some(([p]) => p === 'background-image');
      const current = style.getPropertyValue('background-image');
      if (current !== (pending ? '' : value) || pending && !record && style.cssText !== info.text) return;
    }
    let ops;
    try { ops = V.plan(info, ctx).filter(([p]) => p === 'background-image'); } catch { return; }
    write(style, ops, info.text || null);
  }

  // Rules of ours that hold copies of the page's. They are not walked like the page's own, and Chrome parses them
  // afresh each time they are put in place (`again`).
  function noteOurs(rules, node, again) {
    for (const rule of rules) {
      const value = rule.style?.getPropertyValue('background-image');
      if (value?.includes('url(') && !value.includes('if(')) {
        const frame = { rule, node, ours: true };
        noteFrame(rule, { pending: [], props: [['background-image', value]] }, frame, again);
        if (frame.value && ctx.lifted.size && !raw) liftFrame(frame);
      }
      if (rule.cssRules?.length) noteOurs(rule.cssRules, node, again);
    }
  }

  const isLive = ({ rule, node }) => !!rule.parentStyleSheet && (!node || node.isConnected && rootSheet(rule) === node.sheet);
  function rootSheet(rule) {
    let sheet = rule.parentStyleSheet;
    while (sheet?.ownerRule) sheet = sheet.ownerRule.parentStyleSheet;
    return sheet;
  }

  function planned(entry) {
    const { rule, info } = entry;
    info.flags.fixed = !entry.style; // a copy: written once
    const ops = V.plan(info, ctx);
    // (only blocks rewritten in place: a recovered rule or a mirrored one is not planned twice)
    if (info.fills && entry.style) fills.push([entry.style, info.fills]);
    if (info.turns && V.TURNED) turn(rule);
    if (info.under) placeInk(rule, null, rule.selectorText.replace(/::?(before|after)\b/gi, ''));
    if (info.ink && !placeInk(rule, info.ink)) ops.push(['color', info.ink, '', '', null]);
    return ops;
  }

  // Ink for a yellow surface goes in a rule of its own, weaker than anything the page says about colour, under the
  // same conditions. false = the rule's place cannot be repeated outside its sheet (nesting, containers)
  // `value` null: the flags of a surface that stays instead, for the box a kept layer fills
  function placeInk(rule, value, selector = rule.selectorText) {
    if (!selector || /&|:host|::|:(before|after|first-l)/.test(selector)) return false;
    const conditions = [];
    for (let p = rule.parentRule; p; p = p.parentRule) {
      const kind = p.constructor.name;
      if (kind === 'CSSMediaRule') conditions.push(`@media ${p.media.mediaText}`);
      else if (kind === 'CSSSupportsRule') conditions.push(`@supports ${p.conditionText}`);
      else if (kind !== 'CSSLayerBlockRule') return false;
    }
    const media = rule.parentStyleSheet?.media?.mediaText;
    if (media) conditions.push(`@media ${media}`);
    inks.push([selector, value, conditions]);
    return true;
  }

  // A box that goes dark on a surface that stays inherits text meant for that surface. A rule beside those that give a
  // background, asked only of the boxes they are for, works the colour out again. It has no specificity, and comes to
  // the colour the page gives, if any rule of the page's does. So it does no harm on more boxes than need it, and a
  // class stands for every rule about it, in whatever place or condition. Each box that matches costs a restyle, so a
  // background for one state only (the footnote just jumped to) is left at that.
  const TEXTLESS = /^(img|svg|hr|video|canvas|iframe|picture|input|progress|meter)$/i;
  const STATE = /:(hover|focus|active|target|checked|disabled|indeterminate|invalid|empty)/;
  const PLAIN = /^(?:[\w-]*[.#][\w-]+[ >+~]+)*[\w-]*([.#][\w-]+)$/; // `.card .title`: most of them, told at a glance
  function turn(rule) {
    let selector = rule.selectorText;
    const plain = PLAIN.exec(selector)?.[1];
    if (plain) {
      if (!turned.has(plain)) { turned.add(plain); turns.push(plain); }
      return;
    }
    for (let p = rule.parentRule; p && selector?.includes('&'); p = p.parentRule) {
      if (p.selectorText) selector = selector.replaceAll('&', () => `:is(${p.selectorText})`);
    }
    if (!selector || /::|&/.test(selector)) return;
    const all = V.split(selector, ',');
    V.subjects(selector).forEach((names, i) => {
      const known = names.find(n => /^[.#]/.test(n));
      const name = known && !STATE.test(all[i]) ? known : !TEXTLESS.test(names[0]) && all[i];
      if (!name || turned.has(name) || turned.has(known)) return;
      turned.add(name);
      turns.push(name);
    });
  }

  // (in one piece: a rule at a time would be parsed, and noticed by Chrome, a rule at a time)
  function giveTurns() {
    if (!turns.length) return;
    const css = turns.splice(0).map(name => `:where(${name}){${V.TURNED}}`).join('');
    given.push(css);
    if (!raw) E.inline.turn(css);
  }

  // plans the deferred blocks, then writes: reading computed values between writes would recalculate style.
  // `fresh`: forget the computed values read earlier
  function flush(fresh = true) {
    reconsider();
    resense();
    const retry = ctx.version !== lastVersion;
    if (deferred.length || retry && unresolved.length) {
      lastVersion = ctx.version;
      const list = retry ? deferred.concat(unresolved.splice(0)) : deferred;
      deferred = [];
      if (fresh) ctx.refresh();
      for (const entry of list) {
        let ops = [];
        try { ops = planned(entry); } catch { /* leave as is */ }
        // a variable may still be missing: look again when more are known
        const open = entry.info.unsure || entry.info.pending.some(([p]) => !ops.some(op => op[0] === p));
        if (open && ++entry.tries < 12) unresolved.push(entry);
        queue.push([entry.style, ops, entry.info.text || null]);
      }
    }
    declareSurfaces();
    for (const [style, ops, text] of queue.splice(0)) write(style, ops, text);
    if (ctx.inkVersion !== inkSeen) {
      inkSeen = ctx.inkVersion;
      fills = fills.filter(([style, list]) => {
        const now = list.filter(fill => V.isInk(fill, ctx));
        if (now.length) write(style, now.map(V.inked), null);
        return now.length < list.length;
      });
    }
    giveInks();
    giveTurns();
    revise();
  }

  // Rules planned for what was known of their variables then. (Declarations turn up in any order, and in later sheets.)
  function resense() {
    if (sensedAt === ctx.version) return;
    sensedAt = ctx.version;
    again(ctx.resensed());
  }

  // plans the rules naming one of these again
  function again(names, all) {
    if (!names.length && !all) return;
    const waiting = new Set([...deferred, ...unresolved]);
    for (const entry of users) {
      if (waiting.has(entry) || !entry.rule.parentStyleSheet) continue;
      const text = all || textOf(entry);
      if (all || names.some(name => text.includes(name))) deferred.push(entry);
    }
  }

  // light-dark() turned up, or a variable that held it everywhere now holds a plain colour somewhere, or the reverse
  function reconsider() {
    if (!ctx.adaptive || toldAt === ctx.version) return;
    toldAt = ctx.version;
    const changed = ctx.retold();
    const first = !adaptive;
    adaptive = true;
    again(changed, first);
  }

  function giveInks() {
    for (const ink of inks.splice(0)) {
      given.push(ink);
      if (!raw) E.inline.ink(...ink);
    }
  }

  // blocks that declare a variable some background is painted with say what kind of surface it makes
  function declareSurfaces() {
    let from = blocksSeen;
    const more = () => varsSeen !== ctx.surfaceVars.size || nativeSeen !== ctx.nativeVars.size || imagesSeen !== ctx.imageVars.size;
    while (more() || from < varBlocks.length) {
      if (more()) from = 0; // a variable newly used as a background, or whose declarations have to say who chose them
      varsSeen = ctx.surfaceVars.size;
      nativeSeen = ctx.nativeVars.size;
      imagesSeen = ctx.imageVars.size;
      for (; from < varBlocks.length; from++) {
        const { style, vars } = varBlocks[from];
        const ops = V.companions(vars, ctx);
        if (ops.length) queue.push([style, ops, null]);
      }
    }
    blocksSeen = from;
  }

  // ---- shorthands only the source can tell ---------------------------------
  // Where Chrome cannot serialize a var() shorthand (values.js), the sheet's source text still holds it. Parsed with
  // those shorthands renamed to custom properties, which keep their text, it gives the values back. The colours then
  // go in a rule of ours right after the page's, which is left as it is. Without source text no rule is added: a rule
  // inserted by script is found by its index, which ours would move.
  // (the names are the shorthands covers() in values.js knows: each of them can end up lossy)
  const RENAMED = /([{;]\s*)(background|border(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?(?:-color)?|outline|column-rule|text-decoration|-webkit-text-stroke)(\s*:)(?=[^;{}]*var\()/gi;

  async function parseSource(sheet) {
    const node = sheet.ownerNode;
    const text = node?.nodeName === 'LINK' ? (await fetchCss(sheet.href)).text : node?.textContent;
    const copy = new CSSStyleSheet();
    copy.replaceSync((text || '').replace(/\/\*[\s\S]*?\*\//g, '').replace(RENAMED, '$1--dusk-sh-$2$3'));
    return copy;
  }

  // the rule at the same place in the parsed source, which has no @imports and none of our rules
  function twinOf(rule, copy, places) {
    const path = [];
    for (let r = rule; r; r = r.parentRule) {
      const container = r.parentRule || r.parentStyleSheet;
      let at = places.get(container);
      if (!at) {
        const own = [...container.cssRules].filter(x => !added.has(x) && x.constructor.name !== 'CSSImportRule');
        places.set(container, at = new Map(own.map((x, i) => [x, i])));
      }
      path.unshift(at.get(r));
    }
    const twin = path.reduce((container, i) => container?.cssRules?.[i], copy);
    return twin?.selectorText === rule.selectorText ? twin : null;
  }

  // blocks are gathered per sheet, whose source is then read once
  function recover(rule, info) {
    const sheet = rule.parentStyleSheet, run = epoch;
    if (!sheet || !rule.selectorText) return;
    let wanted = sources.get(sheet);
    if (wanted) { wanted.push({ rule, info }); return; }
    sources.set(sheet, wanted = [{ rule, info }]);
    track(parseSource(sheet).then(copy => {
      if (run !== epoch) return;
      sources.delete(sheet);
      const places = new Map();
      const twins = wanted.map(item => item.rule.parentStyleSheet && twinOf(item.rule, copy, places));
      ctx.refresh();
      const made = wanted.map((item, i) => recovered(item, twins[i])).filter(Boolean);
      if (!made.length) return;
      for (const { style, ops, back } of made.filter(m => m.back)) {
        write(style, ops);
        const record = records.get(style);
        if (record) record.back = back;
      }
      const entries = made.filter(m => m.texts);
      imports.push(...entries);
      giveInks();
      if (!raw) insertOurs(entries);
      afterMirror();
    }));
  }

  // Constructed sheets and rules inserted by script have no source text. Chrome still gives back a shorthand that no
  // longhand overrides (`background` beside a lossy `border`), and that much can be rewritten.
  function readable(style) {
    return ['background', 'border-color', 'border', 'border-top', 'border-right', 'border-bottom', 'border-left', 'outline']
      .map(name => [name, style.getPropertyValue(name)]).filter(([, value]) => value.includes('var('))
      .map(([name, value]) => `${name}: ${value}${style.getPropertyPriority(name) && ' !important'};`).join(' ');
  }

  const renamedIn = style => [...style].filter(p => p.startsWith('--dusk-sh-'))
    .map(p => `${p.slice(10)}: ${style.getPropertyValue(p)}${style.getPropertyPriority(p) && ' !important'};`).join(' ');

  // The colours `rule` could not be rewritten with: a rule of ours holding them, according to its twin from the source,
  // or, without a twin, what to write into the rule itself and the shorthands to set back afterwards
  function recovered({ rule, info }, twin) {
    const text = twin ? renamedIn(twin.style) : readable(rule.style);
    if (!text) return null;
    const lossy = new Set(info.lossy.map(([p]) => p));
    const ops = planned({ rule, info: { ...info, pending: info.lossy, text } })
      .filter(([p, v]) => v && (lossy.has(p) || p.startsWith('--dusk-')));
    if (!twin) return ops.length ? { style: rule.style, ops, back: V.declarations(text) } : null;
    const body = ops.map(([p, v, priority]) => declaration(p, v, priority)).join(' ');
    return body ? { sheet: rule.parentRule || rule.parentStyleSheet, after: rule, texts: [`${rule.selectorText} { ${body} }`], inserted: [] } : null;
  }

  // ---- writing and restoring ----------------------------------------------
  // the element whose sheet holds the block; null for constructed sheets
  function ownerOf(style) {
    let sheet = style.parentRule?.parentStyleSheet;
    while (sheet && !sheet.ownerNode && sheet.ownerRule) sheet = sheet.ownerRule.parentStyleSheet;
    return sheet?.ownerNode || null;
  }

  // `text`: the block as the page wrote it, needed only where a var() shorthand had to be overridden. `left`: the block
  // as Dusk last left it, as long as nothing else has written there; without it, the block is restored piece by piece
  function write(style, ops, text = null) {
    let record = records.get(style);
    if (record) record.text ??= text;
    const held = record ? record.text : text;
    let again = restored; // written to after it was used (renew())
    const clean = !raw && held !== null && style.cssText === (record?.left ?? held);
    for (const op of ops) {
      const [prop, value, priority, original] = op;
      const earlier = record?.at.get(prop); // a :root can declare hundreds of variables: no searching the list
      if (value === original && !earlier) continue;
      if (earlier) { // planned again, knowing more
        if (earlier[1] !== value) {
          earlier[1] = value;
          if (!raw) style.setProperty(prop, value, priority);
          again = true;
        }
        continue;
      }
      if (!record) records.set(style, record = { style, text, ops: [], at: new Map(), node: ownerOf(style) });
      if (!raw) style.setProperty(prop, value, priority);
      record.ops.push(op);
      record.at.set(prop, op);
    }
    if (record) {
      if (raw) record.left = null; // reapply() notes it
      else if (clean) record.left = style.cssText;
      if (again && !raw) renew(style);
    }
  }

  // did the page overwrite our value since? (Chrome may serialize it differently from how it was written)
  function pageChanged(style, [prop, value, priority]) {
    const current = style.getPropertyValue(prop);
    if (current === value) return false;
    // gone, or part of a var() shorthand the page has set since: trying ours out would take it out of that
    if (current === '') return true;
    style.setProperty(prop, value, priority);
    if (style.getPropertyValue(prop) === current) return false;
    style.setProperty(prop, current, priority);
    return true;
  }

  // Chrome keeps what a block of declarations comes to and shares it between elements, but never again for a block
  // written to after it was used: from then on every restyling of the page takes several times longer. Giving a rule
  // its own selector makes Chrome start a new block for it; the rule and its `style` stay the same objects.
  function renew({ parentRule: rule }) {
    if (rule?.selectorText) rule.selectorText = rule.selectorText;
  }

  let restored = false; // rules of this page have been written to and set back before
  function restore() {
    restored = true;
    for (const record of records.values()) restoreBlock(record);
  }

  function restoreBlock(record) {
    const { style, text, left, ops } = record;
    if (text !== null && style.cssText === left) style.cssText = text;
    else restoreOwn(record, style, text, ops);
    renew(style);
  }

  // Takes back only what is still Dusk's: the page's scripts may have written into the block
  function restoreOwn(record, style, text, ops) {
    // `back`: shorthands of a block whose whole text cannot be written (recovered without source text)
    const ours = ops.filter(op => !pageChanged(style, op));
    if (ours.length < ops.length) { // what the page took over is left alone from now on
      record.ops = ours;
      record.at = new Map(ours.map(op => [op[0], op]));
    }
    // the var() shorthands that our longhands were written over
    const shorthands = (record.back || (text === null ? [] : V.declarations(text)))
      .filter(([name, value]) => value.includes('var(') && ours.some(op => V.covers(name, op[0])));
    // setting one back writes over all its longhands: what the others hold now is the page's
    const theirs = !shorthands.length ? [] : [...style].filter(p => !record.at.has(p))
      .map(p => [p, style.getPropertyValue(p), style.getPropertyPriority(p)]).filter(([, value]) => value);
    for (const [prop, , priority, original] of ours) style.setProperty(prop, original, priority);
    for (const [name, value, important] of shorthands) style.setProperty(name, value, important ? 'important' : '');
    for (const [prop, value, priority] of theirs) {
      if (style.getPropertyValue(prop) !== value) style.setProperty(prop, value, priority);
    }
  }

  function reapply() {
    for (const record of records.values()) {
      const { style, text, ops } = record;
      const note = !record.left && text !== null && style.cssText === text;
      for (const [prop, value, priority] of ops) style.setProperty(prop, value, priority);
      if (note) record.left = style.cssText;
      renew(style);
    }
  }

  function reframe(test) {
    framed = framed.filter(test);
    byPicture = new Map();
    known = 0;
    boxes = new Map();
    framed.forEach(nameBoxes);
  }

  // Forgets rules that left the page: deleted ones, those of an element no longer in it or given other text (Chrome
  // parses afresh, with the page's own colours, what comes back), and those of constructed sheets no root uses.
  function prune() {
    if (!records || raw) return;
    forgetGone();
    reframe(isLive);
  }

  function forgetGone() {
    const adopted = new Set(E.roots().flatMap(root => [...root.adoptedStyleSheets || []]));
    // (an element whose text was replaced has a new sheet: the old one's rules still point to the old)
    const gone = (rule, node) => !rule?.parentStyleSheet ||
      (node ? !node.isConnected || rootSheet(rule) !== node.sheet : !adopted.has(rootSheet(rule)));
    // a constructed sheet can come back as the object it was: its rules are then new ones
    const drop = (rule, node) => {
      if (!gone(rule, node)) return false;
      seen.delete(rule);
      leaves.delete(rule);
      return true;
    };
    const left = new Set();
    for (const [style, record] of records) {
      if (!drop(style.parentRule, record.node)) continue;
      if (!raw && !record.node && style.parentRule?.parentStyleSheet) restoreBlock(record);
      records.delete(style);
      left.add(style);
    }
    varBlocks = varBlocks.filter(({ style, node }) => !drop(style.parentRule, node));
    blocksSeen = varBlocks.length;
    fills = fills.filter(([style]) => !left.has(style));
    const kept = ({ style, rule }) => !style || !drop(rule, ownerOf(style));
    unresolved = unresolved.filter(kept);
    users = users.filter(kept);
    // (`sheet`: the rule or sheet that holds ours)
    imports = imports.filter(({ sheet }) => {
      const top = sheet.parentRule || sheet.parentStyleSheet ? rootSheet(sheet) : sheet;
      return !!top?.ownerNode?.isConnected || adopted.has(top);
    });
    pruneAt = Math.max(20000, records.size * 2);
  }

  // ---- cross-origin --------------------------------------------------------
  // `blocking`: whether start() should wait for it (it paints on the first frame)
  function track(promise, blocking = true) {
    const p = promise.catch(() => {});
    if (!blocking) return;
    fetches.add(p);
    p.then(() => {
      if (fetches?.delete(p)) revise(); // (not after a stop or a new start)
    });
  }

  // Many servers answer a request that names its origin, as the one below does, with `Vary: Origin`. The browser keeps
  // one answer per address: ours has then replaced the page's own, which would have to come over the network again,
  // before anything is painted, on every later visit. Asking once more the way the page does puts it back; where
  // nothing was replaced, this is answered from the cache ('force-cache': without asking whether it is still good).
  function restock(url) {
    if (!/^http/i.test(url) || new URL(url).origin === location.origin) return;
    fetch(url, { mode: 'no-cors', credentials: 'omit', cache: 'force-cache', priority: 'low' }).catch(() => {});
  }

  async function fetchCss(url) {
    if (!/^(https?|data|blob):/i.test(url)) throw new Error('scheme');
    try {
      const res = await fetch(url, { mode: 'cors', credentials: 'omit', signal: AbortSignal.timeout(5000) });
      if (res.ok && /text\/css/i.test(res.headers.get('content-type') || '')) {
        const text = await res.text();
        if (!/no-store/i.test(res.headers.get('cache-control') || '')) restock(url);
        if (text.length <= MAX_CSS) return { text, url: res.url || url };
      }
    } catch { /* no CORS: ask the worker */ }
    const reply = await globalThis.chrome?.runtime?.sendMessage?.({ type: 'dusk:fetch', url, kind: 'css' });
    if (!reply?.ok) throw new Error(reply?.error || 'unavailable');
    return { text: reply.text, url: reply.url || url };
  }

  const URLS = /url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^)\s"']*))\s*\)/gi;
  const absolutize = (text, base) => text.replace(URLS, (all, a, b, c) => {
    const u = a ?? b ?? c;
    if (!u || /^(data:|#)/i.test(u)) return all;
    try { return `url("${new URL(u, base).href.replace(/"/g, '%22')}")`; } catch { return all; }
  });

  function qualify(rules, { media, layer, supports }) {
    let text = rules.join('\n');
    if (!text) return rules;
    if (supports) text = `@supports (${supports}) {\n${text}\n}`;
    if (media) text = `@media ${media} {\n${text}\n}`;
    if (layer !== null && layer !== undefined) text = `@layer ${layer} {\n${text}\n}`;
    return supports || media || (layer !== null && layer !== undefined) ? [text] : rules;
  }

  // `@import` counts only at the head of a sheet: further down (bundlers leave them there) the browser ignores it too
  const HEAD = /\s*(?:@charset\s[^;]*;|@layer\s[^;{]*;|@import\s*(?:url\(\s*(["']?)([^"')]*)\1\s*\)|(["'])([^"']*)\3)\s*([^;]*);)/iy;
  function importsOf(text) {
    const out = [];
    HEAD.lastIndex = 0;
    for (let m; out.length < 10 && (m = HEAD.exec(text));) if (m[5] !== undefined) out.push(m);
    return out;
  }

  // Is the page still covered? It is then waiting for these very sheets.
  const veiled = () => {
    const mark = document.documentElement?.getAttribute('data-dusk') ?? null;
    return mark === null || mark.includes('wait');
  };

  // a task boundary; unlike a timer, not slowed down in background tabs. Behind the veil, ahead of the page's own tasks
  // (its scripts can keep the queue full for a second).
  const yieldTask = () => veiled() ? scheduler.postTask(() => {}, { priority: 'user-blocking' }) : new Promise(resolve => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => { port1.close(); resolve(); };
    port2.postMessage(null);
  });

  // Mirrored sheets are rewritten a slice at a time: nothing waits for them to paint but the veil, and a large one
  // would otherwise hold the page up for long.
  async function emitInSlices(rules, run, missing) {
    const out = [];
    for (let i = 0; i < rules.length;) {
      await yieldTask();
      if (run !== epoch) throw new Error('stopped');
      slices++;
      ctx.missing = missing;
      try {
        for (const end = performance.now() + SLICE; i < rules.length && performance.now() < end; i++) out.push(...emit([rules[i]]));
      } finally { ctx.missing = null; }
    }
    return out;
  }

  // What a copy was made from, and the values it left as written because their variables were not known yet.
  const origin = () => ({ sources: new Map(), missing: new Set(), again: 0 });

  // fetched stylesheet -> rule texts holding all of its colour declarations, mapped
  async function load(href, from, depth = 0) {
    const run = epoch;
    let got = from.sources.get(href);
    if (!got) from.sources.set(href, got = await fetchCss(href));
    const { text: source, url } = got;
    const text = absolutize(source.replace(/\/\*[\s\S]*?\*\//g, ''), url);
    const out = [];
    if (depth < 3) {
      for (const m of importsOf(text)) {
        let tail = m[5].trim(), layer, supports;
        const l = /^layer(?:\(([^)]*)\))?(?=\s|$)/i.exec(tail);
        if (l) { layer = l[1] || ''; tail = tail.slice(l[0].length).trim(); }
        const s = /^supports\(((?:[^()]|\([^()]*\))*)\)/i.exec(tail);
        if (s) { supports = s[1]; tail = tail.slice(s[0].length).trim(); }
        try { out.push(...qualify(await load(new URL(m[2] ?? m[4], url).href, from, depth + 1), { media: tail, layer, supports })); }
        catch { if (run === epoch) onFail(); /* the rest of the sheet still counts */ }
      }
    }
    await yieldTask(); // sheets that arrive together take turns
    if (run !== epoch) throw new Error('stopped');
    const scratch = new CSSStyleSheet();
    scratch.replaceSync(text);
    collectVariables(scratch.cssRules);
    let copy, places;
    twins.set(scratch, rule => {
      if (!copy) {
        copy = new CSSStyleSheet();
        copy.replaceSync(text.replace(RENAMED, '$1--dusk-sh-$2$3'));
        places = new Map();
      }
      return twinOf(rule, copy, places);
    });
    out.push(...await emitInSlices(scratch.cssRules, run, from.missing));
    giveInks();
    if (!depth && !from.missing.size) from.sources.clear(); // it will not be written again
    return out;
  }

  const twins = new WeakMap(); // fetched sheet -> how to find a rule of it as it was before Chrome lost its shorthands

  function collectVariables(rules) {
    for (const rule of rules) {
      const style = rule.style;
      if (style) {
        for (let i = 0; i < style.length; i++) {
          if (style[i].startsWith('--')) ctx.define(style[i], style.getPropertyValue(style[i]));
        }
      }
      if (rule.cssRules?.length) collectVariables(rule.cssRules);
    }
  }

  // A var() shorthand cannot be split apart, and repeating one that also sets widths, styles or positions would let
  // this copy beat later rules of the sheet (`border: 0`). Two kinds are safe to repeat: those that hold nothing but
  // colours, and a `background` that is only var(), where a longhand of it could not be derived (nothing else would say
  // which colour or picture it is).
  function repeats(name, value, info, ops) {
    if (!value.includes('var(')) return false;
    if (/^border(-block|-inline)?-color$/.test(name)) return true;
    if (name !== 'background' || !V.split(value, ' ').every(t => /^var\(/i.test(t))) return false;
    return info.pending.some(([p]) => V.covers(name, p) && !ops.some(op => op[0] === p));
  }

  // A declaration as rule text. Custom property names come unescaped from the CSSOM: written as they are, one could
  // hold anything, whole rules included.
  const declaration = (name, value, priority) =>
    `${name.startsWith('--') ? '--' + CSS.escape(name.slice(2)) : name}: ${value}${priority && ' !important'};`;

  // every colour declaration, changed or not: a later rule must still beat an earlier rewritten one
  function declarationsOf(rule) {
    const info = V.analyse(rule.style, null, rule.selectorText);
    if (info.lossy) {
      const twin = twins.get(rule.parentStyleSheet)?.(rule);
      info.text = twin ? renamedIn(twin.style) : readable(rule.style);
      info.pending = info.text ? info.lossy : [];
    }
    const variables = V.companions(info.vars, ctx, true);
    notePicture(rule, info);
    if (!info.speaks && !variables.length) return '';
    info.flags.rule = rule;
    info.flags.mirror = true;
    const ops = [...planned({ rule, info }), ...variables].filter(op => op[1] !== '');
    const carried = V.declarations(info.text).filter(([name, value]) => repeats(name, value, info, ops))
      .map(([name, value, important]) => declaration(name, value, important ? 'important' : ''));
    return [...carried, ...ops.map(([p, v, priority]) => declaration(p, v, priority))].join(' ');
  }

  function emit(rules) {
    const out = [];
    for (const rule of rules) {
      try {
        if (rule.selectorText !== undefined && rule.style) {
          if (rule.constructor.name === 'CSSPageRule') continue;
          const body = [declarationsOf(rule), ...(rule.cssRules?.length ? emit(rule.cssRules) : [])].filter(Boolean).join(' ');
          if (body) out.push(`${rule.selectorText} { ${body} }`);
        } else if (rule.constructor.name === 'CSSNestedDeclarations') {
          const body = declarationsOf(rule);
          if (body) out.push(body);
        } else if (rule.constructor.name === 'CSSKeyframesRule') {
          // the last @keyframes of a name replaces the earlier one, so it has to be complete
          let changed = false;
          for (const frame of rule.cssRules) {
            const info = V.analyse(frame.style, null);
            for (const [p, v, priority, original] of V.plan(info, ctx)) {
              if (v !== original) { frame.style.setProperty(p, v, priority); changed = true; }
            }
          }
          if (changed) out.push(rule.cssText);
        } else if (rule.cssRules) {
          const body = emit(rule.cssRules);
          const css = rule.cssText;
          if (body.length) out.push(`${css.slice(0, css.indexOf('{'))}{\n${body.join('\n')}\n}`);
        } else if (rule.nameList) out.push(rule.cssText); // @layer a, b;
      } catch { /* skip the rule */ }
    }
    return out;
  }

  function mirrorLink(link, sheet) {
    const href = sheet.href || link.href;
    let entry = mirrors.get(link);
    if (entry && entry.href === href) return;
    entry?.style?.remove();
    if (link.media === 'print') return;
    mirrors.set(link, entry = { href, style: null, moves: 0 });
    const run = epoch, from = origin();
    const applies = !link.disabled && !/\balternate\b/i.test(link.rel) && (!link.media || matchMedia(link.media).matches);
    track(load(href, from).then(rules => {
      if (run !== epoch || mirrors.get(link) !== entry) return;
      entry.from = from;
      entry.style = document.createElement('style');
      entry.style.setAttribute(MIRROR, '');
      entry.style.textContent = rules.join('\n');
      arrived.push([link, entry]);
      // Behind the veil all go in at once: what the next sheets ask about the page would restyle it after each.
      if (!veiled() || fetches.size < 2) deliver();
    }, () => {
      if (run === epoch && fetches.size < 2) deliver();
      if (run === epoch && applies && link.isConnected) onFail();
    }), applies);
  }

  // Sheets come in any order, and scripts add more: a copy written before a variable it uses was declared left that
  // colour alone. Once nothing is on its way, the copies that can now say more are written again.
  function revise() {
    if (!records || fetches.size || revisedAt === ctx.version) return;
    revisedAt = ctx.version;
    const redo = (entry, href, put) => {
      const { from } = entry;
      if (!from?.missing.size || from.again >= MAX_AGAIN || !ctx.found(from.missing)) return;
      const run = epoch;
      from.again++;
      from.missing = new Set();
      track(load(href, from).then(rules => {
        if (run !== epoch) return;
        put(rules);
        afterMirror();
      }));
    };
    for (const [link, entry] of mirrors) {
      redo(entry, entry.href, rules => {
        if (mirrors.get(link) !== entry || !entry.style) return;
        entry.style.textContent = rules.join('\n');
        place(link, entry);
      });
    }
    for (const entry of imports) {
      redo(entry, entry.href, rules => {
        if (!imports.includes(entry)) return;
        if (!raw) removeOurs([entry]);
        entry.texts = entry.qualified(rules);
        if (!raw) insertOurs([entry]);
      });
    }
  }

  let arrived = []; // copies ready to go in: [link, entry]
  function deliver() {
    if (!arrived.length || !records) return;
    for (const [link, entry] of arrived.splice(0)) if (mirrors.get(link) === entry) place(link, entry);
    afterMirror();
  }

  // variables defined in a mirrored sheet may unblock local rules
  function afterMirror() {
    if (!raw) flush();
    onMirror?.();
  }

  function place(link, entry) {
    const { style } = entry;
    if (parked || !style || !link.isConnected) return;
    if (link.nextSibling !== style) {
      if (entry.moves++ > 30) return; // the page keeps pushing it away
      link.after(style);
    }
    if (style.media !== link.media) style.media = link.media;
    if (style.sheet && style.sheet !== entry.sheet) {
      const again = !!entry.sheet;
      entry.sheet = style.sheet;
      noteOurs(style.sheet.cssRules, style, again);
    }
    if (style.sheet) style.sheet.disabled = raw || link.disabled || !!link.sheet?.disabled || /\balternate\b/i.test(link.rel);
  }

  function syncMirrors() {
    for (const [link, entry] of mirrors) {
      if (link.isConnected && (!entry.style || link.href === entry.href || link.sheet?.href === entry.href)) place(link, entry);
      else {
        entry.style?.remove();
        mirrors.delete(link);
      }
    }
  }

  // an unreadable @import inside a readable sheet: put the mirrored rules right after the imports
  function mirrorImport(rule, sheet) {
    const run = epoch;
    let href;
    try { href = new URL(rule.href, sheet.href || document.baseURI).href; } catch { return; }
    const from = origin();
    track(load(href, from).then(rules => {
      if (run !== epoch) return;
      const terms = { media: rule.media?.mediaText, layer: rule.layerName, supports: rule.supportsText };
      const qualified = rules => qualify(rules, terms);
      const entry = { sheet, texts: qualified(rules), inserted: [], href, from, qualified };
      imports.push(entry);
      if (!raw) insertOurs([entry]);
      afterMirror();
    }, () => {
      if (run === epoch) onFail();
    }));
  }

  function markSeen(rule) {
    seen.add(rule);
    if (rule.cssRules) for (const inner of rule.cssRules) markSeen(inner);
  }

  // the entries of each container together: a sheet of thousands of rules must not be walked once per entry
  function byContainer(entries) {
    const map = new Map();
    for (const entry of entries) {
      const list = map.get(entry.sheet);
      if (list) list.push(entry);
      else map.set(entry.sheet, [entry]);
    }
    return map;
  }

  function insertAt(entry, at) {
    const { sheet } = entry;
    for (const text of entry.texts) {
      try {
        sheet.insertRule(text, at);
        markSeen(sheet.cssRules[at]);
        added.add(sheet.cssRules[at]);
        entry.inserted.push(sheet.cssRules[at++]);
      } catch { /* invalid in this position */ }
    }
  }

  // the rules of an import go after the sheet's imports, a recovered shorthand right after its rule
  function insertOurs(entries) {
    for (const [sheet, list] of byContainer(entries)) {
      try {
        const after = new Map();
        for (const entry of list) {
          if (entry.after) { after.set(entry.after, entry); continue; }
          let at = 0;
          while (at < sheet.cssRules.length && /^CSS(Import|Namespace|LayerStatement)Rule$/.test(sheet.cssRules[at].constructor.name)) at++;
          insertAt(entry, at);
        }
        if (!after.size) continue;
        const rules = [...sheet.cssRules];
        // from the end, so that the places still to come do not move
        for (let i = rules.length - 1; i >= 0; i--) {
          const entry = after.get(rules[i]);
          if (entry) insertAt(entry, i + 1);
        }
      } catch { /* sheet went away */ }
    }
    for (const entry of entries) {
      try {
        noteOurs(entry.inserted, null, entry.noted);
        entry.noted = true;
      } catch { /* sheet went away */ }
    }
  }

  function removeOurs(entries) {
    for (const [sheet, list] of byContainer(entries)) {
      try {
        const ours = new Set(list.flatMap(entry => entry.inserted));
        for (let i = sheet.cssRules.length - 1; i >= 0; i--) {
          if (ours.has(sheet.cssRules[i])) sheet.deleteRule(i);
        }
      } catch { /* sheet went away */ }
      for (const entry of list) entry.inserted = [];
    }
  }

  // ---- lifecycle -----------------------------------------------------------
  function setRaw(on) {
    if (!records || raw === on) return;
    raw = on;
    if (on) {
      removeOurs(imports);
      restore();
    } else {
      reapply();
      insertOurs(imports);
    }
    for (const [link, entry] of mirrors) place(link, entry);
    // ours are noted afresh each time they are put back
    if (!on && framed.length > pruneFramesAt) {
      reframe(isLive);
      pruneFramesAt = Math.max(MAX_FRAMES, framed.length * 2);
    }
  }

  // Puts the originals back but keeps what is known about the page's rules. A sheet still on its way joins it (raw).
  function park() {
    if (!records || parked) return;
    setRaw(true);
    for (const { style } of mirrors.values()) style?.remove();
    parked = true;
    forget = setTimeout(stop, KEEP);
  }

  // Is every rule read before still as the page wrote it? If not, everything is read again: a variable changed in one
  // rule can matter to any other. New rules and sheets are no problem, scan() finds them.
  function unchanged() {
    const same = rules => {
      for (let i = 0, n = rules.length; i < n; i++) {
        const rule = rules[i];
        const text = texts.get(rule);
        if (text ? rule.style.cssText !== text : text === '' && V.speaks(rule.style, rule)) return false;
        if (rule.type === 3 ? !check(rule.styleSheet) : rule.cssRules?.length && !same(rule.cssRules)) return false;
      }
      return true;
    };
    const check = sheet => {
      let rules;
      try { rules = sheet?.cssRules; } catch { /* not readable: nothing was noted */ }
      return !rules || same(rules);
    };
    return [...document.styleSheets, ...document.adoptedStyleSheets].every(check);
  }

  // After start() found something kept: writes it again.
  function resume() {
    if (!parked) return;
    parked = false;
    // what the page has replaced since would otherwise be written again at every switch, more each time
    forgetGone();
    for (const entry of mirrors.values()) entry.moves = 0;
    setRaw(false);
    syncMirrors();
    reframe(isLive); // once ours are back in place
    for (const one of given) typeof one === 'string' ? E.inline.turn(one) : E.inline.ink(...one);
  }

  // Reads the page's sheets ahead of time, a slice at a time, without changing anything: the state park() leaves.
  // Only what can be read in place; nothing is fetched for a page that may never be themed.
  async function prepare() {
    if (records) return;
    start({ isOwn: () => false, onMirror: () => {}, onFail: () => {} });
    raw = parked = preparing = true;
    forget = setTimeout(stop, KEEP);
    const run = epoch;
    ctx.refresh();
    do {
      await yieldTask();
      if (run !== epoch || !preparing) return;
      deadline = 0;
      cut = false;
      for (const sheet of document.styleSheets) visit(sheet);
      for (const sheet of document.adoptedStyleSheets) visit(sheet);
    } while (cut);
    await yieldTask();
    if (run !== epoch || !preparing) return;
    flush();
    preparing = false;
  }

  function stop() {
    if (!records) return;
    epoch++;
    clearTimeout(forget);
    parked = preparing = false;
    texts = null;
    if (!raw) {
      removeOurs(imports);
      restore();
    }
    for (const { style } of mirrors.values()) style?.remove();
    arrived = [];
    records = queue = mirrors = imports = deferred = unresolved = seen = fetches = ctx = null;
    users = varBlocks = fills = inks = turns = turned = sources = added = null;
  }

  E.sheets = {
    start, scan, update, deliver, setRaw, stop, park, resume, prepare,
    retry, prune, relift, statePictures, drawsOn,
    framed: () => frames,
    pictures: () => pictures,
    contents: () => [...contents].filter(([, value]) => ctx.mayShow(value)).map(([selector]) => selector),
    pending: () => fetches?.size > 0,
    settled: async () => { while (fetches?.size) await Promise.allSettled([...fetches]); },
    context: () => ctx,
    stats: () => ({
      rules: ruleCount,
      rewritten: records?.size || 0,
      mirrors: records ? [...mirrors.values()].filter(m => m.style).length + imports.length : 0,
      slices,
    }),
  };
})();
