/* Wires config, providers, filters and the chat log together. */
(function () {
  const cfg = WC.config;
  const log = document.getElementById('log');
  const root = document.documentElement;

  // ---- Look ----
  root.style.setProperty('--font-size', cfg.font_size + 'px');
  root.style.setProperty('--bg-alpha', String(cfg.bg));
  const frame = document.getElementById('frame');
  frame.style.opacity = String(Math.min(1, Math.max(0, cfg.opacity)));
  if (cfg.width > 0) frame.style.width = cfg.width + 'px';
  if (cfg.height > 0) frame.style.height = cfg.height + 'px';
  if (cfg.font) root.style.setProperty('--font', `"${cfg.font}", "Arial Narrow", "Roboto Condensed", Arial, sans-serif`);
  if (cfg.tab) document.getElementById('tab-label').textContent = cfg.tab;
  else document.getElementById('tab').classList.add('hidden');

  const hasYouTube = !!(cfg.youtube_key && (cfg.youtube_video || cfg.youtube_channel));
  const platformCount = (cfg.twitchChannels.length ? 1 : 0) + (hasYouTube ? 1 : 0);
  // The demo (and the config preview, which drops the key) counts YouTube as configured without a key
  const shownCount = cfg.demo ? (cfg.twitchChannels.length ? 1 : 0) + (cfg.youtube_video || cfg.youtube_channel ? 1 : 0) : platformCount;
  WC.showPlatform = cfg.platform_icon === 'auto' ? shownCount > 1 : ['1', 'true', 'yes'].includes(String(cfg.platform_icon));

  // ---- Filters ----
  function isHidden(m) {
    if (m.kind === 'status') return false;
    if (m.isEvent && !cfg.events) return true;
    const u = m.user || {};
    const names = [u.login, u.name].filter(Boolean).map(s => s.toLowerCase());
    if (names.some(n => cfg.hiddenUsers.has(n))) return true;
    if (cfg.hide_commands && /^\s*!/.test(m.text || '')) return true;
    return false;
  }

  // ---- Log ----
  /** "!s hola" -> "hola" for commands listed in show_commands (e.g. TTS). Returns true if stripped. */
  function stripShownCommand(m) {
    const match = /^\s*!(\S+)\s*/.exec(m.text || '');
    if (!match || !cfg.shownCommands.has(match[1].toLowerCase())) return false;
    const prefix = match[0];
    m.text = m.text.slice(prefix.length);
    const first = m.fragments && m.fragments[0];
    if (first && first.type === 'text' && first.text.startsWith(prefix)) {
      first.text = first.text.slice(prefix.length);
    }
    m.fragments = (m.fragments || []).filter(f => f.type !== 'text' || f.text);
    return true;
  }

  // ---- Recent messages survive reloads ----
  // Phone streaming apps reload the page when the device rotates, which used to wipe the chat.
  // Raw messages (before filters) are kept in localStorage per source and replayed on load.
  const store = (function () {
    const maxAge = (cfg.fade > 0 ? Math.min(cfg.fade, cfg.restore) : cfg.restore) * 1000;
    const key = 'wc:log:' + [cfg.twitchChannels.join(','), cfg.youtube_video, cfg.youtube_channel].join('|');
    let ls = null;
    try { ls = !cfg.demo && maxAge > 0 ? window.localStorage : null; } catch (e) { /* blocked (file://, privacy) */ }
    let entries = []; // [{ t: receivedAt ms, m: raw message }]
    let timer = null;

    const fresh = (e) => Date.now() - e.t < maxAge;
    function save() {
      clearTimeout(timer); timer = null;
      entries = entries.filter(fresh).slice(-200);
      try { ls.setItem(key, JSON.stringify(entries)); } catch (e) { /* quota or blocked */ }
    }
    function saveSoon() { if (!timer) timer = setTimeout(save, 300); }

    if (ls) {
      try { entries = (JSON.parse(ls.getItem(key)) || []).filter(e => e && e.m && fresh(e)); } catch (e) { entries = []; }
      window.addEventListener('pagehide', () => timer && save());
    }

    return {
      /** Messages from before the reload, oldest first. */
      saved: entries.slice(),
      push(m, t) {
        if (!ls || m.kind === 'status') return;
        entries.push({ t, m: JSON.parse(JSON.stringify(m)) });
        saveSoon();
      },
      remove(test) {
        if (!ls) return;
        const before = entries.length;
        entries = entries.filter(e => !test(e.m));
        if (entries.length !== before) saveSoon();
      },
    };
  })();

  /**
   * Shows a message. Restored messages pass `restored: { t, before }`: when they were received
   * (so they fade on time) and the element to insert them above.
   */
  // Display names of recent chatters, so ban/timeout notices can name them (Twitch only sends the login)
  const names = new Map(); // 'platform:userId' -> name
  function rememberName(m) {
    if (!m.user || !m.user.id || !m.user.name) return;
    const key = m.platform + ':' + m.user.id;
    names.delete(key);
    names.set(key, m.user.name);
    if (names.size > 500) names.delete(names.keys().next().value);
  }

  function add(m, restored) {
    const t = restored ? restored.t : Date.now();
    if (!restored) store.push(m, t);
    rememberName(m);
    if (stripShownCommand(m) && !m.fragments.length) return; // bare "!s"
    if (isHidden(m)) return;
    const el = WC.render(m);
    log.insertBefore(el, restored ? restored.before : null);
    while (log.children.length > cfg.max) log.firstElementChild.remove();
    if (cfg.fade > 0) {
      setTimeout(() => {
        el.classList.add('fade');
        setTimeout(() => el.remove(), 2100);
      }, Math.max(0, cfg.fade * 1000 - (Date.now() - t)));
    }
  }

  /** Puts back the messages saved before a reload, above anything that arrived meanwhile. */
  function restore() {
    const saved = store.saved;
    if (!saved.length) return;
    const before = log.firstElementChild; // null = log is empty, append
    const seen = new Set([...log.children].map(el => el.dataset.msgid).filter(Boolean));
    for (const { t, m } of saved) {
      if (m.id && seen.has(m.platform + ':' + m.id)) continue;
      add(m, { t, before });
    }
  }

  /** Removes deleted messages / a timed out or banned user's lines (fading out), and shows the mod notice. */
  function clear({ platform, userId, msgId, login, name, action, duration }) {
    let sel;
    if (msgId) sel = `[data-msgid="${CSS.escape(platform + ':' + msgId)}"]`;
    else if (userId) sel = `[data-user="${CSS.escape(platform + ':' + userId)}"]`;
    else sel = `.msg[data-msgid^="${CSS.escape(platform + ':')}"]`;
    log.querySelectorAll(sel).forEach(el => {
      if (el.classList.contains('removed')) return;
      el.classList.add('removed');
      setTimeout(() => el.remove(), 700);
    });
    store.remove(m => m.platform === platform &&
      (msgId ? m.id === msgId : userId ? !!m.user && m.user.id === userId : true));

    // "Ana has been silenced for 10 minutes." like a WoW system message
    if (!cfg.mod_notices || !userId || (action !== 'timeout' && action !== 'ban')) return;
    const shown = name || names.get(platform + ':' + userId) || login;
    if (!shown) return;
    if ([shown, login].filter(Boolean).some(n => cfg.hiddenUsers.has(n.toLowerCase()))) return; // hidden bots stay silent
    const text = action === 'timeout' && duration > 0
      ? WC.text('timeout', { name: shown, time: WC.duration(duration) })
      : WC.text('ban', { name: shown });
    add({
      id: `${action}-${userId}-${Date.now()}`, platform, kind: 'system', text,
      fragments: [{ type: 'text', text }], emoteScopes: [],
    });
  }

  function status(text) {
    console.log('[status]', text);
    // Status lines are only shown briefly so they don't clutter the stream
    const el = WC.render({ kind: 'status', fragments: [{ type: 'text', text }] });
    log.append(el);
    setTimeout(() => { el.classList.add('fade'); setTimeout(() => el.remove(), 2100); }, 5000);
  }

  WC.addMessage = (m) => add(m);
  WC.clearMessages = clear;
  const handlers = { onMessage: (m) => add(m), onClear: clear, onStatus: status, onRoom: (id) => WC.Emotes.loadTwitch(id) };

  // ---- Start ----
  const globalEmotes = WC.Emotes.loadGlobal();
  globalEmotes.then(() => {
    if (cfg.demo) WC.Demo((m) => add(m));
  });

  // Restore once the emotes the saved messages use are loaded (at most ~3s), so 7TV/BTTV/FFZ words show as images
  if (store.saved.length) {
    const scopes = new Set(store.saved.flatMap(e => e.m.emoteScopes || []));
    const loads = [...scopes].map(s => s.startsWith('tw:') ? WC.Emotes.loadTwitch(s.slice(3))
      : s.startsWith('yt:') ? WC.Emotes.loadYouTube(s.slice(3)) : null).filter(Boolean);
    const timeout = new Promise(r => setTimeout(r, 3000));
    Promise.race([Promise.all([globalEmotes, ...loads]), timeout]).then(restore, restore);
  }

  if (cfg.twitchChannels.length) new WC.TwitchChat(cfg.twitchChannels, handlers);

  if (hasYouTube) {
    new WC.YouTubeChat({
      key: cfg.youtube_key,
      videoId: cfg.youtube_video,
      channelId: cfg.youtube_channel,
      interval: Math.max(2, cfg.youtube_interval),
    }, handlers);
  }

  if (!platformCount && !cfg.demo) {
    status('No chat source configured. Add ?twitch=yourchannel to the URL (or open config.html).');
  }
})();
