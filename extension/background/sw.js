// Service worker: compiles settings into content script registrations, keeps open tabs in step,
// relays frame state, and fetches the few cross-origin resources content scripts cannot read.
'use strict';
importScripts('../shared/settings.js');

const TAB_TIMEOUT_MS = 3000;
const TAB_TURN_MS = 500; // after this the next tab in the background gets its turn
const TABS_AT_ONCE = 4;

let chain = Promise.resolve();
const serial = (fn) => (chain = chain.then(fn).catch((e) => console.warn('Dusk:', e)));

async function register(settings) {
  const old = await chrome.scripting.getRegisteredContentScripts();
  const ids = old.map((s) => s.id).filter((id) => id.startsWith('dusk:'));
  if (ids.length) await chrome.scripting.unregisterContentScripts({ ids });
  const scripts = DuskSettings.registrations(settings);
  if (!scripts.length) return;
  try {
    await chrome.scripting.registerContentScripts(scripts);
  } catch (error) {
    // One bad entry (a host that is not a valid match pattern) must not take the others down.
    console.warn('Dusk: registering one by one after', error.message);
    for (const script of scripts) {
      await chrome.scripting.registerContentScripts([script]).catch((e) => console.warn('Dusk:', script.id, e.message));
    }
  }
}

const withTimeout = (promise, ms) => Promise.race([promise, new Promise((resolve) => setTimeout(resolve, ms))]);
const ignore = () => {};

// Frames of a tab that have no Dusk controller yet, e.g. loaded while Dusk was off there.
// (injectImmediately: a frame that never finishes loading would hold up all the others)
async function inject(tabId, host) {
  const probe = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    injectImmediately: true,
    func: () => {
      if (globalThis.DuskController) return false;
      globalThis.__duskLate = true; // read settings instead of trusting registration flags
      return true;
    },
  });
  const frameIds = probe.filter((r) => r.result).map((r) => r.frameId);
  // A sleeping tab answers long after it was asked: go by what is set now.
  const { mode, siteOn } = DuskSettings.effective(await DuskSettings.load(), host);
  if (mode === 'off') return;
  // The canvas script does nothing the second time, so it need not know which frames already have it.
  if (host === 'docs.google.com') {
    const target = { tabId, allFrames: true };
    await chrome.scripting.executeScript({ target, world: 'MAIN', injectImmediately: true, files: DuskSettings.canvasFiles() }).catch(ignore);
  }
  if (!frameIds.length) return;
  const { css, js } = DuskSettings.files(mode, siteOn);
  // One frame at a time, so a frame that went away does not cancel the rest.
  await Promise.all(
    frameIds.map(async (frameId) => {
      const target = { tabId, frameIds: [frameId] };
      // Each step on its own: a missing stylesheet must not keep the scripts out.
      await chrome.scripting.insertCSS({ target, files: css.filter((f) => !f.includes('veil')) }).catch(ignore);
      await chrome.scripting.executeScript({ target, world: 'MAIN', injectImmediately: true, files: ['engine/hook-main.js'] }).catch(ignore);
      await chrome.scripting.executeScript({ target, injectImmediately: true, files: js }).catch(ignore);
    })
  );
}

async function refreshTab(tab, settings) {
  const host = DuskSettings.hostOf(tab.url);
  // Every frame that already runs Dusk re-reads the settings. A sleeping tab does so when it wakes.
  await chrome.tabs.sendMessage(tab.id, { type: 'dusk:refresh' }).catch(ignore);
  // Nothing is ever injected into an "off" page.
  if (DuskSettings.effective(settings, host).mode !== 'off') await inject(tab.id, host);
}

// The tabs on screen first. The others follow a few at a time, the last used first: all at once they would slow down
// the page being looked at, and the next switch. `current`: false once there is a newer run, which sees to every tab
// itself.
async function refreshTabs(settings, current) {
  const tabs = (await chrome.tabs.query({})).filter((tab) => tab.id >= 0 && !tab.discarded);
  // Restricted pages reject, and sleeping ones do not answer until they wake; neither may hold up the rest.
  const refresh = (tab) => withTimeout(refreshTab(tab, settings).catch(ignore), TAB_TIMEOUT_MS);
  if (!current()) return;
  await Promise.all(tabs.filter((tab) => tab.active).map(refresh));
  const hidden = tabs.filter((tab) => !tab.active).sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  const started = [];
  const work = async () => {
    while (hidden.length && current()) {
      const done = refresh(hidden.shift());
      started.push(done);
      await withTimeout(done, TAB_TURN_MS);
    }
  };
  await Promise.all(Array.from({ length: TABS_AT_ONCE }, work));
  await Promise.all(started);
}

// Only the registrations are changed one run at a time. A change of settings never waits for tabs to follow the one
// before: a single sleeping tab would make every further switch seconds late.
// Calls made before a queued run starts share it. Resolves once the tabs have caught up, or had their time.
let queued = null;
let latest = null;
const sync = () => {
  if (queued) return queued;
  const registered = serial(async () => {
    queued = null;
    const settings = await DuskSettings.load();
    await register(settings);
    return settings;
  });
  const run = registered.then(async (settings) => {
    if (settings) await refreshTabs(settings, () => latest === run).catch(ignore);
    if (latest !== run) await latest;
  });
  return (queued = latest = run);
};

// Site settings saved before they had an item each.
async function migrate() {
  const { sites } = await chrome.storage.sync.get('sites');
  if (!sites) return;
  const settings = await DuskSettings.load();
  // In one write (Chrome allows 120 a minute), leaving out what has been set since.
  const older = Object.entries(sites).filter(([host]) => !Object.hasOwn(settings.sites, host));
  await chrome.storage.sync.set(Object.fromEntries(older.map(([host, mode]) => [DuskSettings.SITE + host, mode])));
  await chrome.storage.sync.remove('sites');
}

chrome.runtime.onInstalled.addListener(() => migrate().catch(console.warn).then(sync));
chrome.runtime.onStartup.addListener(sync);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && DuskSettings.isChange(changes)) sync();
});

// One at a time: a second press must see what the first one wrote.
let toggling = Promise.resolve();
const inTurn = (fn) => (toggling = toggling.catch(ignore).then(fn));
const toggleSite = (tab) => inTurn(() => toggleNow(tab));

const BEFORE = 'before:';
// Any other choice for the site since then counts instead.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'sync') return;
  const stale = Object.keys(changes)
    .filter((key) => key.startsWith(DuskSettings.SITE) && changes[key].newValue !== 'off')
    .map((key) => BEFORE + key.slice(DuskSettings.SITE.length));
  if (stale.length) inTurn(() => chrome.storage.session.remove(stale)).catch(ignore);
});

async function toggleNow(tab) {
  if (!tab) [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const host = DuskSettings.hostOf(tab?.url);
  // Per-site settings are synced to the user's account: nothing about a private window goes there.
  if (!host || tab.incognito) return;
  const settings = await DuskSettings.load();
  // The entry the command replaces is remembered until the browser closes, so that pressing twice changes nothing.
  const key = BEFORE + host;
  const { [key]: before } = await chrome.storage.session.get(key);
  const next = DuskSettings.toggle(settings, host, before);
  const own = settings.sites[host];
  if (next.sites[host] === 'off' && own) await chrome.storage.session.set({ [key]: own });
  await DuskSettings.saveSite(next, host);
}

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'toggle-site') toggleSite(tab).catch((e) => console.warn('Dusk:', e));
});

// --- dusk:fetch ---------------------------------------------------------------------------------
// What a content script gets from here ends up in the page's DOM, so through the worker a page reaches no
// further into the user's network than it is itself: 0 public, 1 private network, 2 this machine.

const LIMITS = {
  css: { type: /^text\/css\s*($|[;,])/i, bytes: 4 * 1024 * 1024 },
  image: { type: /^image\/[\w.+-]+\s*($|[;,])/i, bytes: 4 * 1024 * 1024 },
};

// The space a host names. `host` as URL.hostname serialises it: every numeric IPv4 form is already dotted.
function spaceOf(host) {
  host = host.toLowerCase().replace(/\.+$/, '');
  if (host.startsWith('[')) {
    const ip = host.slice(1, -1);
    if (ip === '::' || ip === '::1' || /^::ffff:(7f[0-9a-f]{2}|0):/.test(ip)) return 2;
    // Public is global unicast (2000::/3) that carries no IPv4 address (6to4, Teredo). Everything else, including
    // IPv4-mapped and NAT64 forms, link-local, unique local and multicast, is not.
    const head = parseInt(ip.split(':')[0] || '0', 16);
    return head >= 0x2000 && head < 0x4000 && head !== 0x2002 && !/^2001:(0?:|db8:)/.test(ip) ? 0 : 1;
  }
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.\d+$/.exec(host);
  if (v4) {
    const [a, b, c] = v4.slice(1).map(Number);
    if (a === 0 || a === 127) return 2;
    return a === 10 || a >= 224 ||
      (a === 100 && b >= 64 && b < 128) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b < 32) ||
      (a === 192 && (b === 168 || (b === 0 && c === 0))) ||
      (a === 198 && (b === 18 || b === 19))
      ? 1 : 0;
  }
  if (/^(.*\.)?localhost$|^localhost\.localdomain$/.test(host)) return 2;
  return !host.includes('.') || /\.(local|localdomain|internal|intranet|lan|home|corp|home\.arpa|test|invalid)$/.test(host) ? 1 : 0;
}

// A fetch for a page that is public (space 0) or on the private network (1): never read from further in than that.
// Given a targetAddressSpace, Chrome compares the address it reached, on every redirect hop (so names that resolve
// inwards count), and sends no request on a mismatch. It cannot tell for a proxied connection, where it refuses every
// declaration, and with its address checks off it ignores them. So redirects are followed only once it has been seen
// to check, and a request goes out undeclared only when a proxy is the one explanation left.
async function fetchWithin(url, origin, space, init) {
  const declared = (targetAddressSpace, more) => fetch(url, { ...init, ...more, targetAddressSpace });
  for (const targetAddressSpace of space ? ['local', 'public'] : ['public']) {
    try {
      return await declared(targetAddressSpace, { redirect: 'error' });
    } catch (error) {
      if (init.signal.aborted) throw error;
    }
  }
  const head = { method: 'HEAD', redirect: 'manual' };
  const answers = (target, targetAddressSpace) =>
    fetch(target, { ...init, ...head, targetAddressSpace }).then(() => true, () => false);
  const [outside, loopback, local] = await Promise.all(['public', 'loopback', 'local'].map((to) => answers(url, to)));
  if (!outside && !loopback && !local) {
    // Through a proxy. A server that merely drops HEAD does not answer the plain one either.
    if (await answers(url, undefined)) return fetch(url, { ...init, redirect: 'error' });
  } else if (space) {
    // From the private network redirects are not followed: one could lead to this machine.
  } else if (outside) {
    // Public and nothing else: Chrome is checking, and what failed was the redirect.
    if (!loopback && !local) return declared('public');
    return declared('public', { redirect: 'error' });
  } else if (origin.startsWith('https:')) {
    // Inside. An intranet under a public-looking name may still read its own network: its certificate ties the name
    // to it, where an http page could have been served from outside and its name pointed inside since.
    for (const [to, there] of [['loopback', loopback], ['local', local]]) {
      if (there && (await answers(origin, to))) return declared(to, { redirect: 'error' });
    }
  }
  throw new Error('private address, or unreachable');
}

function toBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

async function readCapped(response, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > max) throw new Error('too large');
    chunks.push(chunk);
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

async function fetchResource({ url, kind }, sender) {
  if (!Object.hasOwn(LIMITS, kind) || typeof url !== 'string') throw new Error('bad request');
  if (!sender.tab) throw new Error('not a content script');
  const limit = LIMITS[kind];
  // Sandboxed, data: and file: documents have no origin to go by and get the public rules.
  const origin = sender.origin && sender.origin !== 'null' ? sender.origin : sender.url;
  let space = 0;
  try {
    const { hostname } = new URL(origin);
    if (hostname) space = spaceOf(hostname);
  } catch {}
  const check = (target) => {
    const u = new URL(target);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('not http');
    if (spaceOf(u.hostname) > space) throw new Error('private address');
  };

  check(url);
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 5000);
  try {
    // Nothing is kept: the worker's HTTP cache is one for all sites, private windows included.
    const init = { credentials: 'omit', cache: 'no-store', signal: abort.signal };
    // From this machine anything goes.
    const response = await (space === 2 ? fetch(url, init) : fetchWithin(url, origin, space, init));
    check(response.url);
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const type = response.headers.get('content-type') || '';
    if (!limit.type.test(type)) throw new Error('unexpected type ' + type);
    if (Number(response.headers.get('content-length')) > limit.bytes) throw new Error('too large');
    const bytes = await readCapped(response, limit.bytes);
    if (kind === 'image') return { ok: true, dataUrl: `data:${type.split(/[;,]/)[0]};base64,${toBase64(bytes)}` };
    let decoder;
    try {
      decoder = new TextDecoder(type.match(/charset="?([\w-]+)/i)?.[1] || 'utf-8');
    } catch {
      decoder = new TextDecoder();
    }
    return { ok: true, text: decoder.decode(bytes), url: response.url };
  } finally {
    clearTimeout(timer);
    abort.abort(); // drop a body we rejected before reading
  }
}

// --- messages -----------------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  switch (message?.type) {
    case 'dusk:fetch':
      fetchResource(message, sender).then(reply, (e) => reply({ ok: false, error: String(e.message || e) }));
      return true;
    case 'dusk:top-query':
      if (!sender.tab) return;
      chrome.tabs
        .sendMessage(sender.tab.id, { type: 'dusk:get-state' }, { frameId: 0 })
        .then((state) => reply(state || { state: 'off' }), () => reply({ state: 'off' }));
      return true;
    case 'dusk:state':
      if (sender.tab && sender.frameId === 0) {
        const { state, reason, host } = message;
        chrome.tabs.sendMessage(sender.tab.id, { type: 'dusk:top-state', state, reason, host }).catch(ignore);
      }
  }
});

// Test hook.
globalThis.duskWorker = {
  // Writes settings and resolves once registrations and open tabs reflect them.
  async apply(partial) {
    await DuskSettings.save(partial);
    await sync();
  },
  toggleSite,
};
