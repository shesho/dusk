// Shows the tab's state and writes settings; the worker does everything else.
(async () => {
  const $ = (selector) => document.querySelector(selector);
  const { load, save: store, hostOf, effective } = DuskSettings;

  const override = Number(new URLSearchParams(location.search).get('tabId'));
  const tab = override ? await chrome.tabs.get(override) : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  const url = tab?.url || '';
  const host = hostOf(url);
  const isFile = url.startsWith('file:');
  // Site settings are synced to the user's account, so none are written from a private window.
  const canSetSite = !!host && !tab.incognito;

  let settings = await load();
  let page = null; // the top frame's State, or null when nothing answers

  const getState = () =>
    chrome.tabs.sendMessage(tab.id, { type: 'dusk:get-state' }, { frameId: 0 }).then(
      (state) => state || null,
      () => null
    );

  const statusText = () => {
    const { mode, site } = effective(settings, host);
    const offText = site ? 'Dusk is off for this site' : 'Dusk is off';
    if (!page) return mode === 'off' && (host || isFile) ? offText : "Dusk can't run on this page";
    if (page.state === 'on') return 'Dark on this page';
    if (page.state === 'dark') return 'Already dark, left alone';
    if (page.reason === 'unreadable') return "Left as drawn: a style sheet can't be read";
    return page.reason === 'system-light' ? 'Light, like your system' : offText;
  };

  const select = (group, mode) => {
    for (const button of group.children) {
      const checked = button.dataset.mode === mode;
      button.setAttribute('aria-checked', checked);
      button.tabIndex = checked && !button.disabled ? 0 : -1;
    }
  };

  const render = () => {
    const { mode, site } = effective(settings, host);
    $('#status').textContent = statusText();
    select($('#global'), settings.mode);

    const group = $('#site');
    for (const button of group.children) button.disabled = !canSetSite;
    select(group, host ? mode : null);
    group.classList.toggle('inherited', !site);
    $('#host').textContent = host || (isFile ? 'Local file' : '');
    $('#host').title = host;
    $('#note').textContent = !host
      ? isFile ? 'Files follow Everywhere' : 'No site settings here'
      : tab.incognito ? 'Not saved from private windows'
      : !site ? 'Same as everywhere'
      : site === host ? 'Set for this site'
      : `Set for ${site}`;
    $('#note').title = $('#note').textContent;
    $('#reset').hidden = !site || !canSetSite;
    $('#reset').title = site ? `Forget the setting for ${site} and follow Everywhere` : '';
  };

  let reads = 0;
  const update = async () => {
    const mine = ++reads;
    const state = await getState();
    if (mine !== reads) return;
    page = state;
    render();
  };

  const save = async (patch) => {
    settings = { ...settings, ...patch };
    render();
    try {
      await store(patch);
    } catch (error) {
      settings = await load();
      render();
      $('#status').textContent = "Couldn't save that setting";
      console.warn(error);
    }
  };

  const choose = (group, mode) => {
    if (group.id === 'global') return save({ mode });
    save({ sites: { ...settings.sites, [host]: mode } });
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

  $('#reset').addEventListener('click', () => {
    const sites = { ...settings.sites };
    delete sites[effective(settings, host).site];
    save({ sites });
  });

  // The page reports each change; settings changes (ours, or the keyboard command) are read again.
  chrome.runtime.onMessage.addListener((message, sender) => {
    if (message?.type === 'dusk:state' && sender.tab?.id === tab.id && sender.frameId === 0) {
      reads++;
      page = message;
      render();
    }
  });
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area !== 'sync') return;
    settings = await load();
    render();
    // Give the worker a moment to tell the page; a state that does not change sends nothing.
    setTimeout(update, 400);
  });

  const commands = await chrome.commands.getAll();
  const shortcut = commands.find((c) => c.name === 'toggle-site')?.shortcut;
  if (shortcut && canSetSite) {
    $('#shortcut kbd').textContent = shortcut;
    $('#shortcut').hidden = false;
  }

  render();
  $('#status').textContent = ''; // until the page answers
  await update();
  // so that a switch to dark, if one follows, is quick on a large page
  if (page?.state === 'off') chrome.tabs.sendMessage(tab.id, { type: 'dusk:prepare' }).catch(() => {});
})();
