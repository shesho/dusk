// DuskEngine: runs the sheet and inline passes, keeps them current, and can step aside (copy, print, sampling).
(() => {
  const E = globalThis.DuskEngine ||= {};
  if (E.start) return;
  const Color = globalThis.DuskColor;
  const { sheets, inline } = E;
  const HTML = 'http://www.w3.org/1999/xhtml';
  const MIRROR = 'data-dusk-mirror';
  const HOSTS = /^(article|aside|blockquote|body|div|footer|h[1-6]|header|main|nav|p|section|span)$/;
  const SCOPE = /:root\[data-dusk~=(["']?)on\1\]:not\(\[data-dusk~=(["']?)raw\2\]\)\s*/g;
  const ATTRIBUTES = ['style', 'bgcolor', 'background', 'color', 'text', 'link', 'bordercolor', 'fill', 'stroke',
    'src', 'srcset', 'href', 'media', 'disabled', 'rel', 'type'];
  const OBSERVE = { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRIBUTES };

  // base.css does not reach into shadow roots
  const SHADOW_BASE = `@layer dusk-base {
  :where(a:any-link) {
    --dusk-o: #0000ee;
  }
  :where(input, select, textarea, button, dialog, [popover], mark) {
    --dusk-o: #000;
  }
  svg:not([fill]):not([fill] svg) {
    fill: var(--dusk-f, color-mix(in oklab, #e6e6e6 calc(var(--dusk-l, 1) * 100%), #000));
  }
  svg:not([fill]) :is(mask, clipPath):not([fill]) {
    fill: #000;
  }
  :where(dialog, [popover]) {
    background-color: #242424;
    color: #ddd;
    --dusk-l: 1;
    --dusk-d: 0;
    --dusk-bg: #fff;
  }
  :where(input, select, textarea, button) {
    --dusk-l: 1;
    --dusk-bg: #fff;
  }
  :where(textarea) {
    background-color: #1e1e1e;
  }
  :where(svg[preserveAspectRatio="none"]) {
    --dusk-s: 1;
  }
  :where(svg[preserveAspectRatio="none"] [fill="currentColor" i]) {
    fill: color-mix(in oklab, oklab(from currentcolor max(.18, min(l, 1.396 - l * 1.2)) a b / alpha) calc(var(--dusk-l, 1) * 100%), currentcolor);
  }
  :where(button, [role="button"], input[type="button"],
    input[type="submit"], input[type="reset"], a:not(:has(> div, > p, > ul, > ol, > h1, > h2, > h3, > h4, > table))) {
    --dusk-c: 1;
    --dusk-r: initial;
  }
  @layer turn {
    @supports (color: if(style(--x: 0): red; else: red)) {
      @container style(--dusk-l: 0) {
        :where([style*="background"], [bgcolor], input, select, textarea, button) {
          --dusk-t: if(style(--dusk-l: 1): oklab(from var(--dusk-o) max(l, .94 - l * .35 - clamp(0, min((hypot(a, b) - .18) * 1.5, l - .55), .08))
            calc(a * clamp(.5, (l - .1) * 2, 1)) calc(b * clamp(.5, (l - .1) * 2, 1)) / alpha); else: currentcolor);
        }
        :where([style*="background"], [bgcolor]) {
          color: if(style(--dusk-l: 1): var(--dusk-t); else: revert-layer);
        }
      }
    }
  }
  }`;

  let running = false, shadowBase, roots, observer, inlineSheets, named, own, subscribers, listeners, promise;
  let sweeping = 0, styleLeft = false, unread = 0, onUnread = null;
  let rawListeners = new Set();
  let rawDepth = 0, held = [], copying = false, printing = false, editing = false, ms = 0;

  const timed = fn => (...args) => {
    const t = performance.now();
    try { return fn(...args); }
    catch (error) { console.debug('Dusk:', error); }
    finally { ms += performance.now() - t; }
  };

  // ---- shadow roots and our own sheets -------------------------------------
  function shadowOf(el) {
    if (el.shadowRoot) return el.shadowRoot;
    // closed roots: only ask for elements that can host one
    if (el.namespaceURI !== HTML || !(el.localName.includes('-') || HOSTS.test(el.localName))) return null;
    try { return globalThis.chrome?.dom?.openOrClosedShadowRoot(el) || null; } catch { return null; }
  }

  // adds every not-yet-known shadow root under (and on) `node` to `found`
  function discover(node, found) {
    const visit = el => {
      const root = shadowOf(el);
      if (!root) return;
      if (!roots.has(root)) {
        addRoot(root);
        found.push(root);
      } else if (!adopt(root)) return; // moving to another document and back empties the adopted sheets
      root.querySelectorAll('*').forEach(visit);
    };
    if (node.nodeType === 1) visit(node);
    node.querySelectorAll('*').forEach(visit);
    return found;
  }

  function addRoot(root) {
    roots.add(root);
    observer.observe(root, OBSERVE);
    // not through listen(): that list would keep every shadow root ever seen alive
    root.addEventListener('load', onLoad, true);
    root.addEventListener('dusk:shadow', onShadow, true);
    root.addEventListener('dusk:adopted', onAdopted, true);
    adopt(root);
  }

  // Shadow roots and rewritten rules of elements that have left the page are let go, or a page that keeps building
  // and dropping components would grow without end. One that comes back is found again like a new one.
  function sweepSoon() {
    sweeping ||= setTimeout(sweep, 1000);
  }
  const sweep = timed(() => {
    sweeping = 0;
    if (!running) return;
    if (rawDepth) return sweepSoon();
    let left = styleLeft;
    styleLeft = false;
    for (const root of roots) {
      if (root === document || root.host.isConnected) continue;
      roots.delete(root);
      left = true;
    }
    if (left) sheets.prune(); // walks every rewritten rule: not for any node that goes
  });

  function ownSheets(root) {
    const variant = root === document ? 'doc' : 'shadow';
    return [...root === document ? [] : [shadowBase], ...inlineSheets, ...[...named.values()].map(entry => entry[variant])];
  }

  // keep ours last; a page that reassigns adoptedStyleSheets drops or reorders them. true: they had to be put back
  function adopt(root) {
    const current = root.adoptedStyleSheets;
    if (!current) return;
    const mine = ownSheets(root);
    const offset = current.length - mine.length;
    if (offset >= 0 && mine.every((sheet, i) => current[offset + i] === sheet)) return;
    root.adoptedStyleSheets = [...[...current].filter(sheet => !own.has(sheet)), ...mine];
    return true;
  }
  const adoptAll = () => roots.forEach(adopt);

  function listen(target, type, fn) {
    target.addEventListener(type, fn, true);
    listeners.push([target, type, fn]);
  }

  // ---- reacting ------------------------------------------------------------
  // sheets that arrived or changed with these <style>/<link> elements, and those of these shadow roots
  const update = (nodes, shadows = []) => sheets.update([
    ...[...nodes].map(node => node.sheet),
    ...shadows.flatMap(root => [...root.styleSheets || [], ...root.adoptedStyleSheets || []]),
  ].filter(Boolean));

  const scan = () => sheets.scan(roots);

  function notify(changed) {
    if (!changed.length) return;
    for (const fn of subscribers) {
      try { fn(changed); } catch (error) { console.debug('Dusk:', error); }
    }
  }

  const isStyle = node => node.nodeName === 'STYLE' || node.nodeName === 'LINK' || node.nodeName === 'style';
  function stylesIn(node, into) {
    if (isStyle(node)) into.add(node);
    else if (node.firstElementChild) for (const el of node.querySelectorAll('style,link')) into.add(el);
  }

  const onMutations = timed(records => {
    if (!running) return;
    const added = [], restyled = new Set(), sources = [], styles = new Set(), removed = new Set();
    let dropped = false, rewritten = false; // rewritten: a style element's own content changed
    for (const record of records) {
      const { target } = record;
      if (record.type === 'childList') {
        for (const node of record.addedNodes) {
          if (node.nodeType !== 1 || node.hasAttribute(MIRROR)) continue;
          added.push(node);
          stylesIn(node, styles);
        }
        for (const node of record.removedNodes) {
          if (node.nodeType !== 1) continue;
          dropped = true;
          stylesIn(node, removed);
        }
        if (isStyle(target) && !target.hasAttribute(MIRROR)) {
          styles.add(target);
          rewritten = true;
        }
      } else if (record.type === 'characterData') {
        if (target.parentNode && isStyle(target.parentNode)) {
          styles.add(target.parentNode);
          rewritten = true;
        }
      } else if (record.attributeName === 'src' || record.attributeName === 'srcset') sources.push(target);
      else if (isStyle(target)) styles.add(target);
      else if (record.attributeName !== 'href') restyled.add(target);
    }

    const connected = added.filter(node => node.isConnected);
    const found = [];
    for (const node of connected) discover(node, found);
    // only what is new: a page of components would otherwise pay for every root each time one appears
    if (found.length || styles.size || removed.size) update(styles, found); // removals: mirrors have to follow
    if (connected.length || found.length) inline.add([...connected, ...found]);
    if (restyled.size) inline.process([...restyled].filter(el => el.isConnected && el.matches(inline.SELECTOR)));
    notify([...connected, ...found, ...sources]);
    styleLeft ||= rewritten || removed.size > 0;
    if (rewritten || dropped) sweepSoon();
  });

  const onLoad = timed(event => {
    if (running && isStyle(event.target)) update([event.target]);
  });

  const onCssom = timed(() => {
    if (!running) return;
    scan();
    adoptAll();
  });

  // a shadow root's adoptedStyleSheets were assigned or read: nothing outside it has to be looked at
  const onAdopted = timed(event => {
    const root = event.target;
    if (!running || !roots.has(root)) return;
    update([], [root]);
    adopt(root);
    notify([root]); // for the surfaces: its new rules may draw pictures
  });

  // the root is still empty when attachShadow returns; look once the caller is done
  function onShadow(event) {
    const host = event.composedPath()[0];
    queueMicrotask(timed(() => {
      if (!running || host?.nodeType !== 1) return;
      const found = discover(host, []);
      if (!found.length) return;
      if (!host.isConnected) sweepSoon();
      update([], found);
      inline.add(found);
      notify(found);
    }));
  }

  // ---- raw: originals back for a moment ------------------------------------
  const tokens = () => (document.documentElement.getAttribute('data-dusk') || '').split(/\s+/).filter(Boolean);

  const tellRaw = raw => {
    for (const fn of rawListeners) {
      try { fn(raw); } catch (error) { console.debug('Dusk:', error); }
    }
  };

  function enterRaw() {
    if (rawDepth++) return;
    tellRaw(true);
    // no attribute at all means the veil is up: nothing token-scoped is active, and adding tokens would drop it
    const now = tokens();
    held = document.documentElement.hasAttribute('data-dusk') ? ['raw', 'hold'].filter(t => !now.includes(t)) : [];
    if (held.length) document.documentElement.setAttribute('data-dusk', [...now, ...held].join(' '));
    sheets.setRaw(true);
    for (const sheet of own) sheet.disabled = true;
  }

  function flush() {
    getComputedStyle(document.documentElement).color;
    document.body?.offsetHeight;
  }

  // takes off a token that enterRaw added
  function lift(token) {
    if (held.includes(token)) document.documentElement.setAttribute('data-dusk', tokens().filter(t => t !== token).join(' '));
  }

  function leaveRaw() {
    if (!rawDepth || --rawDepth) return;
    sheets.setRaw(false);
    for (const sheet of own) sheet.disabled = false;
    // the dark scheme has to be computed while transitions are still held, or the page's own ones run
    lift('raw');
    flush();
    lift('hold');
    held = [];
    tellRaw(false);
    scan(); // anything added meanwhile
  }

  const onCopy = timed(event => {
    if (!running || copying) return;
    // what is copied from a field is plain text ("Copy link" buttons go through one too)
    if (/^(copy|cut)$/.test(event?.type) && /^(input|textarea)$/i.test(event.composedPath()[0]?.nodeName)) return;
    copying = true;
    enterRaw();
    const run = promise;
    // a task, not a microtask: the default action has to happen first
    setTimeout(() => {
      if (!running || promise !== run) return;
      copying = false;
      leaveRaw();
    });
  });
  // When Chrome edits rich text it writes computed colours into the markup (joining blocks, formatting), and the
  // page would save or send ours. Those edits run against the originals; ordinary typing is left alone.
  const beginEdit = timed(() => {
    if (!running || editing) return;
    editing = true;
    enterRaw();
  });
  const endEdit = timed(() => {
    if (!running || !editing) return;
    editing = false;
    leaveRaw();
  });

  // Which edits can make Chrome write colours into markup, measured edit by edit with the originals left off
  // (test/editing.test.mjs): joining blocks, taking content out of a list or a quote, emptying styled text, pasting.
  // Typing, Enter within text, bold and the like, undo and redo write none, and are spared the cost of restoring.
  const NO_STYLES = /^(history|insertLineBreak|insertHorizontalRule|insertLink|format(Bold|Italic|Underline|StrikeThrough|Superscript|Subscript|Justify|Indent|SetBlockTextDirection|SetInlineTextDirection))/;
  const ALWAYS = /^(format|insertFrom|insertReplacement|insertOrderedList|insertUnorderedList)/;
  let segmenter; // made when first needed: making one takes several milliseconds, on every page

  function mayRewriteStyles(type, selection) {
    if (NO_STYLES.test(type)) return false;
    if (ALWAYS.test(type)) return true;
    const { anchorNode: node, anchorOffset: at, isCollapsed } = selection;
    if (!isCollapsed) {
      // replacing part of one run of text joins nothing and empties nothing
      const { startContainer, startOffset, endContainer, endOffset } = selection.getRangeAt(0);
      return startContainer !== endContainer || startContainer.nodeType !== 3 ||
        startOffset === 0 && endOffset === startContainer.length;
    }
    if (type === 'insertParagraph') { // Enter on an empty line of a list or a quote moves the line out of it
      const el = node?.nodeType === 1 ? node : node?.parentElement;
      return !!el && !el.textContent.trim() && !!el.closest('li, ul, ol, blockquote');
    }
    if (!type.startsWith('delete')) return false; // typing at a caret
    if (node?.nodeType !== 3) return true;
    const forward = type.endsWith('Forward');
    // inside a run of text that keeps something is harmless; at its edges blocks and styled runs merge
    if (type === 'deleteContentBackward' || type === 'deleteContentForward') {
      // (one character can be many code units: an emoji, a letter with its accents)
      return (forward ? at >= node.length : at === 0) ||
        node.length <= 32 && [...(segmenter ||= new Intl.Segmenter()).segment(node.data)].length <= 1;
    }
    if (type === 'deleteWordBackward') return !/\S\s+\S+\s*$/.test(node.data.slice(0, at));
    if (type === 'deleteWordForward') return !/^\s*\S+\s+\S/.test(node.data.slice(at));
    return true; // lines
  }

  // After a deletion Chrome remembers the style of what went, and compares it with what is there when the next text
  // goes in: that text has to meet the originals too, or it gets a wrapper the page would not have had.
  let styled = null; // the caret after such a deletion: [node, offset]
  let deleting = null; // the selection a deletion in progress acts on

  function onBeforeInput(event) {
    const target = event.composedPath()[0];
    if (!target?.isContentEditable) return;
    const selection = target.getRootNode().getSelection?.() || getSelection();
    const type = event.inputType;
    const pending = !!styled && type.startsWith('insert') && selection.isCollapsed &&
      selection.anchorNode === styled[0] && selection.anchorOffset === styled[1];
    styled = deleting = null;
    if (!pending && !mayRewriteStyles(type, selection)) return;
    beginEdit();
    if (type.startsWith('delete')) deleting = selection;
    setTimeout(endEdit); // for pages that cancel the edit, so that no `input` follows
  }

  // Noted here, not on a timer: the next keystroke can be dispatched before any timer runs.
  function onInput() {
    if (deleting?.isCollapsed) styled = [deleting.anchorNode, deleting.anchorOffset];
    deleting = null;
    endEdit();
  }

  // document.execCommand, announced by the MAIN-world hook (it fires no beforeinput)
  const AS_INPUT = { inserttext: 'insertText', insertparagraph: 'insertParagraph', delete: 'deleteContentBackward',
    forwarddelete: 'deleteContentForward' };
  const PLAIN_COMMANDS = /^(undo|redo|bold|italic|underline|strikethrough|superscript|subscript|justify\w+|indent|inserthorizontalrule|insertlinebreak|createlink|unlink)$/;
  function onCommand(event) {
    const command = String(event.detail).toLowerCase();
    if (/^(copy|selectall|stylewithcss|usecss|defaultparagraphseparator|autourldetect|enable)/.test(command)) return;
    if (PLAIN_COMMANDS.test(command)) return;
    const selection = getSelection();
    const node = selection?.anchorNode;
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    if (!el?.isContentEditable && document.designMode !== 'on') return;
    if (!node || mayRewriteStyles(AS_INPUT[command] || 'format', selection)) beginEdit();
  }

  // ---- dragging ------------------------------------------------------------
  // Chrome puts a dragged selection into the drag data, computed colours and all, before it dispatches dragstart:
  // right after the mouse move that starts the drag. So that move restores, as a copy does.
  const DRAG_FROM = 2, DRAG_PAST = 5; // px of movement; Chrome starts a text drag at 3
  let press = null;

  function onMouseDown(event) {
    press = null;
    if (event.button !== 0) return;
    const selection = event.composedPath()[0]?.getRootNode?.().getSelection?.() || getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return;
    const { clientX: x, clientY: y } = event;
    const over = [...selection.getRangeAt(0).getClientRects()].some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
    if (over) press = { x: event.screenX, y: event.screenY };
  }

  function onMouseMove(event) {
    if (!press || !(event.buttons & 1)) return;
    const moved = Math.max(Math.abs(event.screenX - press.x), Math.abs(event.screenY - press.y));
    if (moved < DRAG_FROM) return;
    if (moved >= DRAG_PAST) press = null;
    onCopy();
  }

  const onBeforePrint = timed(() => {
    if (!running || printing) return;
    printing = true;
    enterRaw();
  });
  const onAfterPrint = timed(() => {
    if (!running || !printing) return;
    printing = false;
    leaveRaw();
  });

  // ---- public --------------------------------------------------------------
  function applyTint() {
    const meta = document.querySelector('meta[name="theme-color" i]');
    const color = meta && Color.parse(meta.content);
    const [, a, b] = color ? Color.toOk(color) : [0, 0, 0];
    const chroma = Math.hypot(a, b);
    if (chroma > .04) Color.setTint(a / chroma * .006, b / chroma * .006);
    else Color.setTint(0, 0);
  }

  let tinted = '';
  const tintKey = () => document.querySelector('meta[name="theme-color" i]')?.content || '';

  const begin = timed(() => {
    applyTint();
    if (tinted !== tintKey()) sheets.stop(); // what was kept was worked out for another tint
    tinted = tintKey();
    const kept = sheets.start({
      isOwn: sheet => own.has(sheet),
      onMirror: () => running && adoptAll(),
      onFail: () => {
        unread++;
        onUnread?.();
      },
    });
    shadowBase = new CSSStyleSheet();
    shadowBase.replaceSync(SHADOW_BASE);
    own.add(shadowBase);
    inlineSheets = inline.start(sheets.context());
    inlineSheets.forEach(sheet => own.add(sheet));
    observer = new MutationObserver(onMutations);
    observer.observe(document, OBSERVE);
    listen(document, 'load', onLoad);
    listen(document, 'dusk:shadow', onShadow);
    listen(document, 'dusk:cssom', onCssom);
    listen(window, 'copy', onCopy);
    listen(window, 'cut', onCopy);
    listen(window, 'dragstart', onCopy);
    listen(window, 'mousedown', onMouseDown);
    listen(window, 'mousemove', onMouseMove);
    listen(window, 'beforeinput', onBeforeInput);
    listen(window, 'input', onInput);
    listen(document, 'dusk:edit-begin', onCommand);
    listen(document, 'dusk:edit-end', endEdit);
    listen(window, 'beforeprint', onBeforePrint);
    listen(window, 'afterprint', onAfterPrint);
    const top = document.documentElement;
    if (top) inline.measure([top]);
    if (top) discover(top, []);
    if (kept) sheets.resume();
    scan();
    if (top) inline.add([top, ...[...roots].filter(r => r !== document)]);
    adoptAll();
  });

  E.start = () => {
    if (running) return promise;
    running = true;
    rawDepth = 0;
    held = [];
    copying = printing = editing = false;
    press = styled = deleting = null;
    styleLeft = false;
    ms = unread = 0;
    onUnread = null;
    roots = new Set([document]);
    named = new Map();
    own = new Set();
    subscribers = new Set();
    rawListeners = new Set();
    listeners = [];
    inlineSheets = [];
    begin();
    promise = sheets.settled();
    return promise;
  };

  // `keep`: the page may be themed again soon
  E.stop = (keep = false) => {
    if (!running) return keep || sheets.stop();
    running = false;
    observer?.disconnect();
    clearTimeout(sweeping);
    sweeping = 0;
    onUnread = null;
    for (const [target, type, fn] of listeners) target.removeEventListener(type, fn, true);
    for (const root of roots) {
      root.removeEventListener('load', onLoad, true);
      root.removeEventListener('dusk:shadow', onShadow, true);
      root.removeEventListener('dusk:adopted', onAdopted, true);
    }
    if (keep) sheets.park();
    else sheets.stop();
    inline.stop();
    if (rawDepth) { rawDepth = 0; lift('raw'); lift('hold'); held = []; }
    for (const root of roots) {
      const current = root.adoptedStyleSheets;
      if (current) root.adoptedStyleSheets = [...current].filter(sheet => !own.has(sheet));
    }
    // a root that was let go may still hold ours: empty, they say nothing if it comes back
    for (const sheet of own) sheet.replaceSync('');
    roots = named = own = subscribers = listeners = observer = inlineSheets = promise = null;
  };

  // The page may be about to be themed (the popup is open): do the slow reading now, without changing anything.
  E.prepare = () => {
    if (running) return;
    applyTint();
    if (tinted !== tintKey()) sheets.stop();
    tinted = tintKey();
    return sheets.prepare().catch(error => console.debug('Dusk:', error));
  };

  E.withOriginals = fn => {
    if (!running) return fn();
    timed(enterRaw)();
    try { return fn(); }
    finally { timed(leaveRaw)(); }
  };

  // text is written for the document; inside shadow roots :root cannot match, so the scope prefix is dropped there
  // (those sheets are disabled whenever originals are wanted)
  E.addSheet = name => {
    if (!running) return { replace() {} };
    let entry = named.get(name);
    if (!entry) {
      named.set(name, entry = { doc: new CSSStyleSheet(), shadow: new CSSStyleSheet() });
      own.add(entry.doc).add(entry.shadow);
      if (rawDepth) entry.doc.disabled = entry.shadow.disabled = true;
      adoptAll();
    }
    return {
      replace(cssText) {
        entry.doc.replaceSync(cssText);
        entry.shadow.replaceSync(cssText.replace(SCOPE, ''));
      },
    };
  };

  E.onElements = fn => {
    if (!running) return () => {};
    subscribers.add(fn);
    const current = subscribers;
    try { fn([document.documentElement, ...[...roots].filter(r => r !== document)]); }
    catch (error) { console.debug('Dusk:', error); }
    return () => current.delete(fn);
  };

  // style sheets that could be neither read nor copied; `fn` is told of each later one
  E.unreadable = () => running ? unread : 0;
  E.onUnreadable = fn => { onUnread = fn; };

  // resolves once the sheets being fetched are in
  E.pending = () => running && sheets.pending();
  // the copies made so far go into the page: the veil is about to be lifted
  E.deliver = () => running && sheets.deliver();
  E.settled = () => running ? sheets.settled() : Promise.resolve();
  // for what looks at the page after the sheets have been rewritten (surfaces/media.js)
  E.roots = () => running ? [...roots] : [];
  E.shadowOf = el => running ? shadowOf(el) : null;
  E.pictures = () => running ? [...sheets.pictures()] : [];
  E.contents = () => running ? sheets.contents() : [];
  // how many rules with a picture behind a box have been seen
  E.framed = () => running ? sheets.framed() : 0;
  // the pictures rules give elements of this name (.class, #id, tag) in some states; null where no rule draws one
  E.statePictures = name => running ? sheets.statePictures(name) : null;
  E.drawsOn = (name, layer) => running && sheets.drawsOn(name, layer);
  // `lifted`: Map of URL -> the picture to show instead (itself: the page's own again). false = not now, try again
  E.lift = lifted => {
    if (!running) return false;
    const { lifted: all } = sheets.context();
    for (const [url, picture] of lifted) all.set(url, picture);
    return sheets.relift([...lifted.keys()]);
  };
  // the same for pictures named in style attributes
  E.liftInline = elements => { if (running) inline.redo(elements); };
  E.onRaw = fn => {
    const current = rawListeners;
    current.add(fn);
    return () => current.delete(fn);
  };

  E.stats = () => {
    let count = 0;
    if (running) {
      for (const root of roots) {
        count += root.styleSheets?.length || 0;
        for (const sheet of root.adoptedStyleSheets || []) if (!own.has(sheet)) count++;
      }
    }
    const s = sheets.stats();
    return { sheets: count, rules: s.rules, rewritten: s.rewritten, mirrors: s.mirrors, slices: s.slices, inlineRules: inline.count(), ms };
  };
})();
