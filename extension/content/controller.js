// Decides whether this frame is themed, drives the engine, and owns the <html data-dusk> mark.
// The top frame decides; child frames do what the top frame does.
(() => {
  if (globalThis.DuskController) return;
  globalThis.DuskController = true;
  // SVG and XML documents: the veil does not match them, and there is nothing here for us.
  if (!(document.documentElement instanceof HTMLElement)) return;

  const ATTR = 'data-dusk';
  const TAKEOVER = 'dusk:takeover';
  const OWN = new Set(['on', 'off', 'dark', 'bare', 'pdf', 'wait']); // plus 'hold' when we added it
  const isTop = window === window.top;
  const isPDF = document.contentType === 'application/pdf';
  const late = !!globalThis.__duskLate; // injected into a page that is already on screen
  const scheme = matchMedia('(prefers-color-scheme: dark)');
  const log = (error) => console.warn('Dusk:', error);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // Until settings are read, the registration's flag files say what they are.
  let config = { mode: globalThis.__duskOn ? 'on' : 'auto', siteOn: !!globalThis.__duskSiteOn };
  let state = null; // 'on' | 'off' | 'dark'
  let reason = 'ok';
  let bare = false;
  let marked = []; // our tokens as last written
  let running = false; // engine started
  let released = late; // false while the veil is up
  let generation = 0; // a newer decision cancels the one in flight
  let washed = false; // stepped back: a sheet Dusk cannot read left text unreadable
  let unwatch = null;
  let confirming = 0;
  let announce;
  const firstDecision = new Promise((resolve) => (announce = resolve));

  // --- the data-dusk mark -----------------------------------------------------------------------

  const read = () => (document.documentElement.getAttribute(ATTR) || '').split(/\s+/).filter(Boolean);

  const write = (tokens) => {
    const value = tokens.join(' ');
    const root = document.documentElement;
    if (root.getAttribute(ATTR) !== value) root.setAttribute(ATTR, value);
  };

  // Run `change` with transitions held, then flush style before lifting the hold.
  const held = (change) => {
    const added = !read().includes('hold');
    if (added) write([...read(), 'hold']);
    try {
      return change();
    } finally {
      void (document.body || document.documentElement).offsetHeight;
      if (added) write(read().filter((t) => t !== 'hold'));
    }
  };

  // Behind the veil <html> has the veil's color-scheme, which light-dark() and system colours follow: look with the
  // veil's rules off, transitions held. No frame is painted in between. The way back is flushed too (still held where
  // the veil's own rules do not do that): without that flush Chrome restyles the whole page several times slower from
  // then on.
  const unveiled = (look) => {
    const before = read();
    const flush = () => void (document.body || document.documentElement).offsetHeight;
    write(['hold']);
    try {
      return look();
    } finally {
      if (before.length) {
        write([...before, 'hold']);
        flush();
        write(before);
      } else document.documentElement.removeAttribute(ATTR);
      flush();
    }
  };

  // Put our tokens in place (lifting the veil), along with whatever `change` does to the page.
  const mark = (next, change) => {
    if (next === 'on') globalThis.DuskEngine?.deliver(); // copies of sheets held back until the veil lifts
    marked = [next, ...(isPDF ? ['pdf'] : []), ...(bare && next === 'on' ? ['bare'] : [])];
    write([...marked, ...read().filter((t) => !OWN.has(t))]);
    held(() => change?.());
    released = true;
  };

  // A page that rewrites <html>'s attributes must not bring the veil back.
  let root = document.documentElement;
  const guard = new MutationObserver(() => {
    if (!document.documentElement) return; // between document.open() and the new root
    guard.observe(document.documentElement, { attributes: true, attributeFilter: [ATTR] });
    if (document.documentElement !== root) {
      root = document.documentElement;
      reopened();
    }
    // Only a removal: answering any other rewrite could ping-pong with whoever wrote it.
    else if (marked.length && !root.hasAttribute(ATTR)) write(marked);
  });
  guard.observe(document, { childList: true });
  guard.observe(document.documentElement, { attributes: true, attributeFilter: [ATTR] });

  // --- while the veil is up -----------------------------------------------------------------------

  // Waiting for the page's own style sheets: keep the veil past its fail-open time (veil CSS).
  const hold = () => {
    if (!released) write(['wait']);
  };

  // Style sheet links whose load or error event has passed.
  const arrived = new WeakSet();
  const onArrival = (event) => event.target.nodeName === 'LINK' && arrived.add(event.target);
  // Chrome paints nothing while one of these is on its way, so there is nothing to release the page to.
  const blocked = () =>
    [...document.querySelectorAll('link[rel~="stylesheet" i][href]')].some(
      (link) => !link.sheet && !arrived.has(link) && !link.disabled && !/\balternate\b/i.test(link.rel) &&
        (!link.media || matchMedia(link.media).matches));

  // --- state ------------------------------------------------------------------------------------

  const snapshot = () => ({ state, reason, host: location.hostname });

  const send = (message) => {
    try {
      return chrome.runtime.sendMessage(message);
    } catch (error) {
      return Promise.reject(error); // the extension was reloaded or removed
    }
  };

  const setState = (next, why) => {
    const changed = next !== state || why !== reason;
    state = next;
    reason = why;
    if (!isTop) return;
    announce();
    if (changed) send({ type: 'dusk:state', ...snapshot() }).catch(() => {});
  };

  // --- applying ---------------------------------------------------------------------------------

  const stopEngine = (keep = false) => {
    if (!running) {
      if (!keep) DuskEngine.stop(); // what was kept from before, if anything
      return;
    }
    running = false;
    try {
      globalThis.DuskImages?.stop();
      globalThis.DuskSprites?.stop();
      globalThis.DuskMedia?.stop();
      globalThis.DuskBackdrop?.stop();
    } catch (error) {
      log(error);
    }
    try {
      DuskEngine.stop(keep);
    } catch (error) {
      log(error);
    }
  };

  const leave = (next, why) => {
    const same = next === state && !running && released && marked[0] === next && read().includes(next);
    setState(next, why);
    if (same) return; // e.g. another site's setting changed: a flush of the whole page for nothing
    mark(next, () => stopEngine(true));
  };

  // A style sheet that can be neither read nor copied (a file: page's own, a server too slow or too big) keeps its
  // colours, under text Dusk has recoloured. Where that leaves text unreadable, the page is left as drawn. Site mode
  // "On" insists.
  const stepBack = () => {
    if (state !== 'on' || !running || config.siteOn || !DuskEngine.unreadable()) return;
    try {
      if (!held(() => DuskDetect.washedOut())) return;
    } catch (error) {
      return log(error);
    }
    washed = true;
    generation++;
    stopWatching();
    leave('off', 'unreadable');
  };

  const enter = async () => {
    const mine = generation;
    setState('on', 'ok');
    if (isPDF || running) return mark('on');
    // On a visible page hold transitions before the first colour changes.
    const visible = released;
    if (visible) write([...read().filter((t) => t !== 'hold'), 'hold']);
    let pending;
    try {
      running = true;
      pending = DuskEngine.start();
      globalThis.DuskImages?.start();
      globalThis.DuskSprites?.start();
      globalThis.DuskMedia?.start();
      globalThis.DuskBackdrop?.start();
    } catch (error) {
      log(error);
      if (!pending) return leave('off', 'ok');
    }
    // Behind the veil, give render-blocking cross-origin sheets a moment to be mirrored. Where the page's own sheets
    // took long enough for the veil to be held, fetching them again will too (twice over without CORS).
    if (!visible) {
      const slow = document.documentElement.getAttribute(ATTR) === 'wait';
      await Promise.race([pending, sleep(slow ? Math.min(8000, performance.now() * 2.5) : 1200)]).catch(log);
    }
    if (mine !== generation) return;
    if (visible) write(read().filter((t) => t !== 'hold'));
    mark('on');
    // Failures so far are judged before this is painted, later ones as they come. While other sheets are still on
    // their way, text that cannot be read yet says nothing.
    const judgeSheets = () => {
      if (!DuskEngine.pending()) return stepBack();
      Promise.race([DuskEngine.settled(), sleep(5000)]).then(() => mine === generation && stepBack());
    };
    DuskEngine.onUnreadable(() => setTimeout(judgeSheets, 100));
    judgeSheets();
  };

  // Resolves once the page can be judged: body present, render-blocking sheets in, nothing painted.
  const ready = () =>
    new Promise((resolve) => {
      if (released && document.body) return resolve();
      let observer;
      let cap = 0;
      const started = performance.now();
      const done = () => {
        clearTimeout(cap);
        observer?.disconnect();
        resolve();
      };
      const giveUp = () => {
        if (released || !blocked() || performance.now() - started > 10000) return done();
        hold();
        cap = setTimeout(giveUp, 250);
      };
      // rAF does not run in hidden documents, and some documents never get a body.
      cap = setTimeout(giveUp, 2500);
      // A hidden document is not held back by its sheets, so they are waited for here.
      const nextFrame = () => {
        if (!document.hidden) return requestAnimationFrame(done);
        clearTimeout(cap);
        cap = setTimeout(giveUp);
      };
      if (document.body) return nextFrame();
      observer = new MutationObserver(() => {
        if (!document.body) return;
        observer.disconnect();
        nextFrame();
      });
      observer.observe(document.documentElement, { childList: true });
    });

  const stopWatching = () => {
    unwatch?.();
    unwatch = null;
    clearTimeout(confirming);
    confirming = 0;
  };

  // --- top frame --------------------------------------------------------------------------------

  const desired = () => config.mode === 'on' || (config.mode === 'auto' && scheme.matches);

  let cleared = null; // what a themed page looked like when the originals showed it was not dark after all
  const detect = () => {
    try {
      if (!running) return released ? DuskDetect.run() : unveiled(() => DuskDetect.run());
      const restored = () => DuskEngine.withOriginals(() => DuskDetect.run());
      // Behind the veil there is nothing to hold.
      if (!released) return unveiled(restored);
      // A themed page can be judged as it is, from what Dusk noted. Putting the originals back is expensive (every
      // sheet rewritten twice), so it is done only to confirm that the page has turned dark, once per look.
      const glance = DuskDetect.run();
      if (!glance.dark || glance.seen === cleared) return { dark: false, bare: glance.bare };
      const exact = held(restored);
      cleared = exact.dark ? null : glance.seen;
      return exact;
    } catch (error) {
      log(error);
      return { dark: false, bare };
    }
  };

  // Acts on a detection verdict. Returns whether anything changed.
  const judge = (verdict) => {
    if (!desired() || washed) return false; // a change to that effect is already on its way
    const bareChanged = bare !== verdict.bare;
    bare = verdict.bare;
    if (verdict.dark && !config.siteOn) {
      if (state === 'dark') return false;
      generation++;
      leave('dark', 'already-dark');
      return true;
    }
    if (state === 'on' && running) {
      if (bareChanged) mark('on');
      return bareChanged;
    }
    generation++;
    enter().catch(fail);
    return true;
  };

  // The page may have changed. Between two views it can be empty for a moment, or half faded in: unless something solid
  // on it says otherwise, or a theme was named, a second look has to agree. Longer before letting a page go: a light
  // view arriving on a page left alone is a flash, and themed a little too long a dark page hardly changes.
  const reconsider = (themed) => {
    const glance = running ? DuskDetect.run() : detect();
    if (glance.dark === (state === 'dark')) {
      clearTimeout(confirming);
      confirming = 0;
      return judge(glance);
    }
    if (glance.firm || themed) return judge(running ? detect() : glance);
    const confirm = () => {
      confirming = 0;
      if (document.activeViewTransition) confirming = setTimeout(confirm, 200);
      else judge(detect());
    };
    confirming ||= setTimeout(confirm, glance.dark ? 1500 : 450);
    return true;
  };

  const decide = async (redetect) => {
    const mine = ++generation;
    washed = false;
    if (!desired()) {
      stopWatching();
      return leave('off', config.mode === 'off' ? 'settings' : 'system-light');
    }
    await ready();
    if (mine !== generation) return;
    if (isPDF) return enter();
    // Already applying and nothing about detection changed: keep going, the watcher covers the rest.
    if (running && !redetect) await enter();
    else {
      let verdict = detect();
      // A page still streaming in may be a dark canvas whose light content has yet to arrive: look again when it is
      // all there, or after a while.
      if (verdict.dark && !config.siteOn && !released && document.readyState === 'loading') {
        hold();
        await Promise.race([new Promise((resolve) => document.addEventListener('DOMContentLoaded', resolve, { once: true })),
          sleep(5000)]);
        if (mine !== generation) return;
        verdict = detect();
      }
      bare = verdict.bare;
      // a script may name the page's theme while its sheets are being copied
      if (!config.siteOn) unwatch ||= DuskDetect.watch(reconsider);
      if (verdict.dark && !config.siteOn) leave('dark', 'already-dark');
      else await enter();
    }
    if (mine !== generation) return;
    if (config.siteOn) stopWatching();
    else if (desired()) unwatch ||= DuskDetect.watch(reconsider);
  };

  const fail = (error) => {
    log(error);
    try {
      generation++;
      stopWatching();
      leave('off', 'ok');
    } catch (again) {
      log(again);
      write(['off']); // whatever happened, the veil comes down
    }
  };

  // --- both -------------------------------------------------------------------------------------

  let query = 0;

  const follow = async (top) => {
    const mine = ++generation;
    if (top?.state !== 'on') {
      return leave(top?.state === 'dark' ? 'dark' : 'off', top?.reason || 'settings');
    }
    await ready();
    if (mine === generation) await enter();
  };

  const askTop = () => {
    const mine = ++query;
    const answer = (top) => mine === query && follow(top).catch(fail);
    return send({ type: 'dusk:top-query' }).then(answer, () => answer({ state: 'off' }));
  };

  const refresh = async () => {
    if (!isTop) return askTop();
    const { mode, siteOn } = DuskSettings.effective(await DuskSettings.load(), location.hostname);
    const redetect = config.siteOn && !siteOn;
    config = { mode, siteOn };
    await decide(redetect).catch(fail);
  };

  // After the extension is reloaded or updated this copy is orphaned: it must undo its work and go
  // quiet before the freshly injected copy judges the page.
  const retire = () => {
    if (globalThis.chrome?.runtime?.id) return; // still alive: a page cannot fake this away
    generation++;
    query++;
    guard.disconnect();
    stopWatching();
    stopEngine();
    scheme.removeEventListener('change', onScheme);
    removeEventListener('pageshow', onPageShow);
    document.removeEventListener(TAKEOVER, retire);
    document.removeEventListener('load', onArrival, true);
    document.removeEventListener('error', onArrival, true);
    document.removeEventListener('prerenderingchange', onActivated);
  };
  document.dispatchEvent(new Event(TAKEOVER));

  globalThis.chrome?.runtime?.onMessage.addListener((message, sender, reply) => {
    switch (message?.type) {
      case 'dusk:refresh':
        refresh().catch(fail).then(() => reply({ ok: true }));
        return true;
      case 'dusk:get-state':
        if (!isTop) return;
        firstDecision.then(() => reply(snapshot()));
        return true;
      case 'dusk:prepare': // the popup is open: a switch may follow
        if (state === 'off' && !isPDF) DuskEngine.prepare();
        return;
      case 'dusk:top-state':
        if (isTop) return;
        query++; // newer than any answer still on its way
        follow(message).catch(fail);
    }
  });

  const onScheme = () => (isTop ? decide().catch(fail) : askTop());
  // A page restored from the back/forward cache has missed any settings changes.
  const onPageShow = (event) => event.persisted && refresh().catch(fail);
  // A frame of a prerendered page was answered by the page then on screen: ask again once it is that page.
  const onActivated = () => !isTop && askTop();

  // Every listener this file puts on the window or the document.
  const listen = () => {
    document.addEventListener(TAKEOVER, retire);
    document.addEventListener('load', onArrival, true);
    document.addEventListener('error', onArrival, true);
    document.addEventListener('prerenderingchange', onActivated);
    addEventListener('pageshow', onPageShow);
  };

  // document.open() keeps the document, and our observers, but drops every listener on the window, the document and
  // its nodes, and starts a new <html>: start over on it, as on a new page.
  const reopened = () => {
    generation++;
    query++;
    stopWatching();
    stopEngine(); // puts the originals back
    marked = [];
    released = false;
    bare = false;
    listen();
    if (isTop) decide().catch(fail);
    else askTop();
  };

  scheme.addEventListener('change', onScheme);
  listen();

  if (!isTop) askTop();
  else if (late) refresh().catch(fail);
  else decide().catch(fail);
})();
