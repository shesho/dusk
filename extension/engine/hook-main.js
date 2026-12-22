// MAIN world. CSSOM calls and attachShadow leave no mutation record, so announce them to the engine.
(() => {
  const installed = Symbol.for('dusk.hook');
  if (CSSStyleSheet.prototype[installed]) return;
  Object.defineProperty(CSSStyleSheet.prototype, installed, { value: true });

  // captured now, so that later page patches cannot break or observe the announcement
  const dispatch = EventTarget.prototype.dispatchEvent;
  const Event_ = Event, microtask = queueMicrotask.bind(window), doc = document;
  const CustomEvent_ = CustomEvent;
  let queued = false;
  const announce = () => {
    queued = false;
    dispatch.call(doc, new Event_('dusk:cssom'));
  };
  const ping = () => {
    if (queued) return;
    queued = true;
    microtask(announce); // still before the next paint
  };

  // a shadow root's adopted sheets are its own business: the announcement is made on the root
  const waiting = new WeakSet();
  const has = waiting.has.bind(waiting), add = waiting.add.bind(waiting), remove = waiting.delete.bind(waiting);
  const pingRoot = root => {
    if (has(root)) return;
    add(root);
    microtask(() => {
      remove(root);
      dispatch.call(root, new Event_('dusk:adopted'));
    });
  };

  function wrap(proto, name, after, key) {
    const descriptor = proto && Object.getOwnPropertyDescriptor(proto, name);
    if (!descriptor?.configurable) return;
    key ||= descriptor.set ? 'set' : 'value';
    const original = descriptor[key];
    // method shorthand: keeps the name, and is not constructible, like the native one
    const replacement = {
      [name](...args) {
        const result = Reflect.apply(original, this, args);
        try { after(this, result); } catch { /* never break the page */ }
        return result;
      },
    }[name];
    Object.defineProperty(replacement, 'length', { value: original.length });
    Object.defineProperty(proto, name, { ...descriptor, [key]: replacement });
  }

  // execCommand edits markup using computed styles: the engine steps aside for its duration
  const exec = Object.getOwnPropertyDescriptor(Document.prototype, 'execCommand');
  if (exec?.configurable) {
    const replacement = {
      execCommand(...args) {
        dispatch.call(this, new CustomEvent_('dusk:edit-begin', { detail: String(args[0]) }));
        try { return Reflect.apply(exec.value, this, args); }
        finally { dispatch.call(this, new Event_('dusk:edit-end')); }
      },
    }.execCommand;
    Object.defineProperty(replacement, 'length', { value: exec.value.length });
    Object.defineProperty(Document.prototype, 'execCommand', { ...exec, value: replacement });
  }

  // Editors read colours back to fill pickers and copy formats, and would save ours. Where the answer is one of Dusk's,
  // give what the page says, as Dusk notes it beside what it rewrites: the text colour in --dusk-o, the background in
  // --dusk-bg. No originals need restoring for that.
  const query = Object.getOwnPropertyDescriptor(Document.prototype, 'queryCommandValue');
  const computed = getComputedStyle.bind(window);
  const THEMED = /^(oklab|oklch|color)\(/;
  function authored(doc, command) {
    const node = doc.getSelection()?.anchorNode;
    let el = node?.nodeType === 1 ? node : node?.parentElement;
    if (!el) return null;
    if (command === 'forecolor') return computed(el).getPropertyValue('--dusk-o') || null;
    for (; el; el = el.parentElement) {
      const style = computed(el);
      const noted = style.getPropertyValue('--dusk-bg');
      if (style.backgroundColor !== 'rgba(0, 0, 0, 0)' && noted && noted !== 'rgba(1, 2, 3, 0)') {
        return THEMED.test(noted) ? null : noted;
      }
    }
    return 'rgb(255, 255, 255)'; // nothing painted: the page's white
  }
  if (query?.configurable) {
    const replacement = {
      queryCommandValue(...args) {
        const value = Reflect.apply(query.value, this, args);
        try {
          const command = String(args[0]).toLowerCase();
          if (/^(forecolor|backcolor|hilitecolor)$/.test(command) && THEMED.test(value)) return authored(this, command) ?? value;
        } catch { /* never break the page */ }
        return value;
      },
    }.queryCommandValue;
    Object.defineProperty(replacement, 'length', { value: query.value.length });
    Object.defineProperty(Document.prototype, 'queryCommandValue', { ...query, value: replacement });
  }

  for (const name of ['insertRule', 'deleteRule', 'replaceSync', 'addRule', 'removeRule']) wrap(CSSStyleSheet.prototype, name, ping);
  wrap(CSSStyleSheet.prototype, 'replace', (_, promise) => promise.then(ping, () => {}));
  wrap(CSSGroupingRule.prototype, 'insertRule', ping);
  wrap(StyleSheet.prototype, 'disabled', ping); // the copy of a sheet Dusk cannot read has to follow
  // push() and splice() on the adopted array never reach the setter, so reading the array counts too
  for (const [proto, told] of [[Document.prototype, ping], [ShadowRoot.prototype, pingRoot]]) {
    wrap(proto, 'adoptedStyleSheets', told);
    wrap(proto, 'adoptedStyleSheets', told, 'get');
  }
  // synchronous; the listener looks inside the root in a microtask
  wrap(Element.prototype, 'attachShadow', host =>
    dispatch.call(host, new Event_('dusk:shadow', { bubbles: true, composed: true })));
})();
