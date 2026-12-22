// Settings model, shared by the worker, content scripts and popup. Pure except load() and save().
// Stored in storage.sync as `mode` and one `site:<host>` item per site: a single item holds only 8 KB.
(() => {
  if (globalThis.DuskSettings) return;

  const MODES = ['auto', 'on', 'off'];
  const DEFAULTS = Object.freeze({ mode: 'auto', sites: Object.freeze({}) });

  const normalize = (raw) => {
    const sites = {};
    for (const [host, mode] of Object.entries(raw?.sites || {})) {
      // a host no match pattern can name would keep every other site's script from being registered
      if (host && hostOf(`http://${host}`) === host && MODES.includes(mode)) sites[host] = mode;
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
      // (a URL may have a * in its host, but no match pattern can name such a site)
      return /^https?:$/.test(u.protocol) && !u.hostname.includes('*') ? u.hostname : '';
    } catch {
      return '';
    }
  };

  // Is `host` a strict subdomain that an entry for `parent` covers?
  const covers = (parent, host) => !isExact(parent) && !isIP(host) && host.endsWith('.' + parent);

  // What applies on `host`. Only Everywhere follows the system. A site either says On or Off itself, or leaves it to
  // Everywhere. Most sites have no entry; one that says "auto" leaves it to Everywhere too, whatever a parent's entry
  // says. `site`: the entry whose On or Off applies, null when Everywhere decides.
  const effective = (settings, host) => {
    const sites = settings.sites || {};
    let entry = null;
    if (host) {
      if (Object.hasOwn(sites, host)) entry = host;
      else {
        for (const other of Object.keys(sites)) {
          if (covers(other, host) && (!entry || other.length > entry.length)) entry = other;
        }
      }
    }
    const own = entry && sites[entry] !== 'auto' ? sites[entry] : null;
    return { mode: own || settings.mode, site: own ? entry : null, siteOn: own === 'on' };
  };

  const without = (settings, host) => {
    const sites = { ...settings.sites };
    delete sites[host];
    return { ...settings, sites };
  };

  // The settings with `host` set to "on", "off" or "default" (Everywhere decides). No other site's entry changes.
  const withSite = (settings, host, value) => {
    const next = without(settings, host);
    if (value !== 'default') next.sites[host] = value;
    else if (effective(next, host).site) next.sites[host] = 'auto'; // or the parent's entry would decide
    return next;
  };

  // The entry to remove so that `host` follows its parent site's again, or else its parent's own; null when no parent
  // has a say.
  const forgettable = (settings, host) => {
    const { site } = effective(without(settings, host), host);
    return site && Object.hasOwn(settings.sites, host) ? host : site;
  };

  // Writes one site's item as it is in `settings`, and leaves the others alone: they may have changed since.
  const saveSite = (settings, host) =>
    Object.hasOwn(settings.sites, host)
      ? chrome.storage.sync.set({ [SITE + host]: settings.sites[host] })
      : chrome.storage.sync.remove(SITE + host);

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
      'surfaces/backdrop.js',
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
    for (const [host, value] of entries) {
      const mode = value === 'auto' ? settings.mode : value;
      if (mode === 'off') continue;
      const below = entries.filter(([other]) => covers(host, other)).flatMap(([other]) => patterns(other));
      pair(`site:${host}`, mode, value === 'on', patterns(host), below);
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

  // The keyboard command: turn this site off, or back on. `before`: the site's own entry when the command turned it off.
  const toggle = (settings, host, before) => {
    if (effective(settings, host).mode !== 'off') return withSite(settings, host, 'off');
    const next = without(settings, host); // a parent's On, or Everywhere, may be all it takes
    const again = before ? { ...next, sites: { ...next.sites, [host]: before } } : next;
    if (effective(again, host).mode !== 'off') return again;
    return withSite(settings, host, settings.mode === 'off' ? 'on' : 'default');
  };

  globalThis.DuskSettings = {
    DEFAULTS, SITE, load, save, saveSite, isChange, hostOf, effective, without, withSite, forgettable, files, canvasFiles,
    registrations, toggle,
  };
})();
