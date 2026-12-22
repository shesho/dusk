// Shows the tab's state and writes settings; the worker does everything else.
(async () => {
  const $ = (selector) => document.querySelector(selector);
  const { load, save: store, saveSite, hostOf, effective, without, withSite, forgettable } = DuskSettings;

  const override = Number(new URLSearchParams(location.search).get('tabId'));
  const tab = override ? await chrome.tabs.get(override) : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  const url = tab?.url || '';
  const host = hostOf(url);
  const isFile = url.startsWith('file:');
  // Site settings are synced to the user's account, so none are written from a private window.
  const canSetSite = !!host && !tab.incognito;

  let settings = await load();
  let page; // the top frame's State, null when nothing answers, undefined until it has been asked
  let waiting = false; // settings changed: scripts may be on their way to a page that has none

  const getState = () =>
    chrome.tabs.sendMessage(tab.id, { type: 'dusk:get-state' }, { frameId: 0 }).then(
      (state) => state || null,
      () => null
    );

  // null while the page has yet to follow a change of settings: what was said before stands until it does
  const statusText = () => {
    const { mode, site } = effective(settings, host);
    const offText = site ? `Dusk is off for ${site === host ? 'this site' : site}` : 'Dusk is off';
    if (!page) {
      if (page === undefined) return null;
      if (mode === 'off' && (host || isFile)) return offText;
      return waiting === 'long' ? 'Waiting for the page' : waiting ? null : "Dusk can't run on this page";
    }
    if (page.state === 'on') return 'Dark on this page';
    if (page.state === 'dark') return 'Already dark, left alone';
    if (page.reason === 'unreadable') return "Left as drawn: a style sheet can't be read";
    if (page.reason === 'system-light') return mode === 'auto' ? 'Light, like your system' : null;
    if (page.reason === 'settings') return mode === 'off' ? offText : null;
    return "Dusk couldn't darken this page";
  };

  const select = (group, mode) => {
    for (const button of group.children) {
      const checked = button.dataset.mode === mode;
      button.setAttribute('aria-checked', checked);
      button.tabIndex = checked && !button.disabled ? 0 : -1;
    }
  };

  const NAMES = { auto: 'Auto', on: 'On', off: 'Off' };
  const EVERYWHERE = {
    auto: 'Dark when your system is dark',
    on: 'Always dark, except on sites set to Off',
    off: 'Not dark, except on sites set to On',
  };

  // The line is read out when it changes, so it is written only then.
  const say = (text) => {
    if (text !== null && $('#status').textContent !== text) $('#status').textContent = text;
  };

  const render = () => {
    const { mode, site } = effective(settings, host);
    say(statusText());
    select($('#global'), settings.mode);
    $('#global-note').textContent = EVERYWHERE[settings.mode];

    const group = $('#site');
    for (const button of group.children) button.disabled = !canSetSite;
    select(group, host ? (site ? mode : 'default') : null);
    group.classList.toggle('inherited', !!site && site !== host);
    $('#host').textContent = host || (isFile ? 'Local file' : '');
    $('#host').title = host;
    $('#note').textContent = !host
      ? isFile ? 'Files follow Everywhere' : 'No site settings here'
      : tab.incognito ? "Can't be changed in a private window"
      : !site ? `Follows Everywhere: ${NAMES[mode]}`
      : site === host ? `${NAMES[mode]} here, whatever Everywhere says`
      : `Set for ${site}`;
    $('#note').title = $('#note').textContent;
    const gone = canSetSite && forgettable(settings, host);
    $('#reset').hidden = !gone;
    $('#reset').title = !gone ? ''
      : gone === host ? `Follow the setting for ${effective(without(settings, host), host).site} again`
      : `Forget the setting for ${gone}`;
  };

  let reads = 0;
  const update = async () => {
    const mine = ++reads;
    const state = await getState();
    if (mine !== reads) return;
    page = state;
    render();
  };

  const save = async (next, write) => {
    settings = next;
    waiting = true;
    render();
    try {
      await write();
    } catch (error) {
      settings = await load();
      waiting = false;
      render();
      say("Couldn't save that setting");
      console.warn(error);
    }
  };

  const choose = (group, mode) => {
    if (group.id === 'global') return save({ ...settings, mode }, () => store({ mode }));
    const next = withSite(settings, host, mode);
    save(next, () => saveSite(next, host));
  };

  for (const group of document.querySelectorAll('.segmented')) {
    group.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-mode]');
      if (button) choose(group, button.dataset.mode);
    });
    group.addEventListener('keydown', (event) => {
      const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
      if (!step) return;
      event.preventDefault();
      const buttons = [...group.children];
      const next = buttons[(buttons.indexOf(event.target) + step + buttons.length) % buttons.length];
      next.focus();
      next.click();
    });
  }

  // One step at a time: a double click, or a key held down, would remove the parent's setting too.
  $('#reset').addEventListener('keydown', (event) => event.repeat && event.preventDefault());
  $('#reset').addEventListener('click', (event) => {
    if (event.detail > 1) return;
    const gone = forgettable(settings, host);
    const next = without(settings, gone);
    save(next, () => saveSite(next, gone));
    // the button may be gone now
    if ($('#reset').hidden) $('#site [aria-checked="true"]').focus();
  });

  // The page reports each change; settings changes (ours, or the keyboard command) are read again.
  chrome.runtime.onMessage.addListener((message, sender) => {
    if (message?.type === 'dusk:state' && sender.tab?.id === tab.id && sender.frameId === 0) {
      reads++;
      page = message;
      render();
    }
  });
  let followed = 0;
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area !== 'sync') return;
    settings = await load();
    const mine = ++followed;
    waiting = true;
    render();
    // Give the worker a moment to tell the page; a state that does not change sends nothing. A page that is still
    // loading or busy gets its scripts late.
    for (const delay of [400, 600, 1000, 2000, 4000]) {
      await new Promise((resolve) => setTimeout(resolve, delay));
      if (mine !== followed) return;
      await update();
      if (page || effective(settings, host).mode === 'off') break;
      if (delay > 400) waiting = 'long';
      render();
    }
    if (mine !== followed) return;
    waiting = false;
    render();
  });
  // The tab went to another site: everything here is about the one before.
  chrome.tabs.onUpdated.addListener((id, change, { url: next = '' }) => {
    if (id === tab.id && (hostOf(next) !== host || next.startsWith('file:') !== isFile)) location.reload();
  });

  const commands = await chrome.commands.getAll();
  const shortcut = commands.find((c) => c.name === 'toggle-site')?.shortcut;
  if (shortcut && canSetSite) {
    $('#shortcut kbd').textContent = shortcut;
    $('#shortcut').hidden = false;
  }

  $('#status').textContent = ''; // until the page answers
  render();
  await update();
  // so that a switch to dark, if one follows, is quick on a large page
  if (page?.state === 'off') chrome.tabs.sendMessage(tab.id, { type: 'dusk:prepare' }).catch(() => {});
})();
