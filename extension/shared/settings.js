// Settings model, shared by the worker, content scripts and popup. Pure except load() and save().
// Stored in storage.sync as `mode` and one `site:<host>` item per site: a single item holds only 8 KB.
(() => {
  if (globalThis.DuskSettings) return;

  const MODES = ['auto', 'on', 'off'];
  const DEFAULTS = Object.freeze({ mode: 'auto', sites: Object.freeze({}) });

  const normalize = (raw) => {
    const sites = {};
    for (const [host, mode] of Object.entries(raw?.sites || {})) {
      if (host && MODES.includes(mode)) sites[host] = mode;
    }
    return { mode: MODES.includes(raw?.mode) ? raw.mode : DEFAULTS.mode, sites };
  };

  const isIP = (host) => host.startsWith('[') || /^\d+\.\d+\.\d+\.\d+$/.test(host);
  // IP literals and localhost have no subdomains.
  const isExact = (host) => isIP(host) || host === 'localhost';

  const SITE = 'site:';

  const load = async () => {
    const stored = await chrome.storage.sync.get(null);
    const sites = {};
    for (const [key, mode] of Object.entries(stored)) {
      if (key.startsWith(SITE)) sites[key.slice(SITE.length)] = mode;
    }
    return normalize({ mode: stored.mode, sites });
  };

  // `mode` and/or `sites`; `sites` is the complete set of entries.
  const save = async ({ mode, sites }) => {
    const patch = mode ? { mode } : {};
    if (sites) {
      const stored = await chrome.storage.sync.get(null);
      const gone = Object.keys(stored).filter((key) => key.startsWith(SITE) && !Object.hasOwn(sites, key.slice(SITE.length)));
      for (const [host, value] of Object.entries(sites)) {
        if (stored[SITE + host] !== value) patch[SITE + host] = value;
      }
      if (gone.length) await chrome.storage.sync.remove(gone);
    }
    if (Object.keys(patch).length) await chrome.storage.sync.set(patch);
  };

  const isChange = (changes) => Object.keys(changes).some((key) => key === 'mode' || key.startsWith(SITE));

  const hostOf = (url) => {
    try {
      const u = new URL(url);
      return u.protocol === 'http:' || u.protocol === 'https:' ? u.hostname : '';
    } catch {
      return '';
    }
  };

  // Is `host` a strict subdomain that an entry for `parent` covers?
  const covers = (parent, host) => !isExact(parent) && !isIP(host) && host.endsWith('.' + parent);

  const effective = (settings, host) => {
    const sites = settings.sites || {};
    let site = null;
    if (host) {
      if (Object.hasOwn(sites, host)) site = host;
      else {
        for (const entry of Object.keys(sites)) {
          if (covers(entry, host) && (!site || entry.length > site.length)) site = entry;
        }
      }
    }
    return { mode: site ? sites[site] : settings.mode, site };
  };

  const patterns = (host) => [isExact(host) ? `*://${host}/*` : `*://*.${host}/*`];

  const files = (mode, siteOn) => ({
    css: [mode === 'on' ? 'content/veil-on.css' : 'content/veil-auto.css', 'content/base.css', 'surfaces/pdf.css'],
    js: [
      ...(mode === 'on' ? ['content/flag-on.js'] : []),
      ...(siteOn ? ['content/flag-site.js'] : []),
      'shared/color.js',
      'shared/settings.js',
      'engine/values.js',
      'engine/sheets.js',
      'engine/inline.js',
      'engine/engine.js',
      'surfaces/images.js',
      'surfaces/sprites.js',
      'surfaces/media.js',
      'content/detect.js',
      'content/controller.js',
    ],
  });

  // Chrome injects a given path into only one world of a frame, and color.js is already listed for the
  // isolated world, so the MAIN world loads a copy under a second path (a test keeps the two identical).
  const canvasFiles = () => ['surfaces/canvas-color.js', 'surfaces/canvas.js'];

  const registrations = (settings) => {
    const out = [];
    const entries = Object.entries(settings.sites || {});
    const common = { runAt: 'document_start', allFrames: true, matchOriginAsFallback: true };

    const pair = (suffix, mode, siteOn, matches, excluded) => {
      const scope = { ...common, matches, ...(excluded.length ? { excludeMatches: excluded } : {}) };
      out.push({ id: `dusk:iso:${suffix}`, world: 'ISOLATED', ...files(mode, siteOn), ...scope });
      out.push({ id: `dusk:main:${suffix}`, world: 'MAIN', js: ['engine/hook-main.js'], ...scope });
    };

    if (settings.mode !== 'off') {
      pair('default', settings.mode, false, ['<all_urls>'], entries.flatMap(([host]) => patterns(host)));
    }
    for (const [host, mode] of entries) {
      if (mode === 'off') continue;
      const below = entries.filter(([other]) => covers(host, other)).flatMap(([other]) => patterns(other));
      pair(`site:${host}`, mode, mode === 'on', patterns(host), below);
    }
    if (effective(settings, 'docs.google.com').mode !== 'off') {
      out.push({
        id: 'dusk:canvas',
        world: 'MAIN',
        js: canvasFiles(),
        matches: ['https://docs.google.com/*'],
        runAt: 'document_start',
        allFrames: true,
        matchOriginAsFallback: false,
      });
    }
    return out;
  };

  // The keyboard command: flip this site between dark-capable and off.
  const toggle = (settings, host) => {
    const sites = { ...settings.sites };
    const next = { mode: settings.mode, sites };
    if (!host) return next;
    if (effective(next, host).mode !== 'off') {
      sites[host] = 'off';
    } else if (next.mode !== 'off') {
      // Drop whichever entries keep this host off (its own, or a parent's).
      for (let e = effective(next, host); e.site && e.mode === 'off'; e = effective(next, host)) delete sites[e.site];
    } else {
      sites[host] = 'on';
    }
    return next;
  };

  globalThis.DuskSettings = { DEFAULTS, load, save, isChange, hostOf, effective, files, canvasFiles, registrations, toggle };
})();
