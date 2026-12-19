// Rostfrei – Einstiegspunkt der Oberfläche.

import { api, listen, errorText } from './api.js';
import { t, setLanguage, cachedLanguagePref, coreStrings, discordLocale, resolveLanguage } from './i18n.js';
import { store, emit } from './store.js';
import { h, settingsRef, isNarrow, debounce, compareIds, setMediaProxy } from './util.js';
import { renderLogin } from './views/login.js';
import { createSidebar } from './views/sidebar.js';
import { createChat } from './views/chat.js';
import { openSettings } from './views/settings.js';
import { openDirectMessage } from './views/profile.js';
import { applyAppearance, applyCachedLook } from './appearance.js';
import { toast, confirmDialog, clearOverlays, handlePopState } from './views/overlay.js';

const root = document.getElementById('root');
const TEXT_KINDS = new Set([0, 5]);
const isTextual = (c) => TEXT_KINDS.has(c.kind);

let screen = null; // 'login' | 'app'
let loginCleanup = null;
let shell = null; // { app, sidebar, chat }
let restored = false;

// Zuletzt verwendetes Aussehen sofort setzen – kein Aufblitzen des Standarddesigns.
applyCachedLook();

// ------------------------------------------------------------ Einstellungen

function applySettings(s) {
  store.settings = { ...s };
  for (const key of Object.keys(settingsRef)) delete settingsRef[key];
  Object.assign(settingsRef, store.settings);
  applyAppearance(store.settings);
}

const proxyActive = () => !!store.settings.proxyMode && store.settings.proxyMode !== 'off';

/**
 * Mit Proxy (Tor) lädt der Rust-Kern alle Bilder und Videos. Zusätzlich darf
 * die WebView Discords Medienserver nicht mehr direkt erreichen (zweite CSP) –
 * so geht auch ein übersehenes Bild nie an Tor vorbei.
 */
function routeMedia(settings) {
  if (!settings.proxyMode || settings.proxyMode === 'off') return;
  const core = window.__TAURI__ && window.__TAURI__.core;
  if (core && typeof core.convertFileSrc === 'function') setMediaProxy((url) => core.convertFileSrc(url, 'rfmedia'));
  const meta = document.createElement('meta');
  meta.httpEquiv = 'Content-Security-Policy';
  meta.content = "img-src 'self' data: blob: rfmedia: http://rfmedia.localhost; media-src 'self' blob: rfmedia: http://rfmedia.localhost";
  document.head.prepend(meta);
}

/** Neuer Verbindungsweg: speichern (der Rust-Kern verbindet neu) und die Oberfläche neu laden. */
async function changeProxy(next) {
  try {
    await api.saveSettings(next);
  } catch (err) {
    return { error: errorText(err) };
  }
  applySettings(next);
  location.reload();
  return { ok: true };
}

function setPresence(status) {
  applySettings({ ...store.settings, status });
  api.saveSettings(store.settings).catch((err) => toast(t('settings.saveFailed', { error: errorText(err) }), 'error'));
  if (shell) shell.sidebar.renderUserbar();
}

const saveSettingsSoon = debounce(() => {
  api.saveSettings(store.settings).catch((err) => toast(t('settings.saveFailed', { error: errorText(err) }), 'error'));
}, 400);

function showSettings() {
  openSettings({
    onChange(next) {
      const prev = store.settings;
      if ((next.language || 'auto') !== (prev.language || 'auto')) {
        changeLanguage(next);
        return undefined;
      }
      if ((next.proxyMode || 'off') !== (prev.proxyMode || 'off') || (next.proxyUrl || '') !== (prev.proxyUrl || '')) {
        return changeProxy(next);
      }
      applySettings(next);
      saveSettingsSoon();
      if (shell && (prev.loadMedia !== next.loadMedia || prev.showEmbeds !== next.showEmbeds)) {
        shell.sidebar.render();
        shell.chat.rerenderAll();
      }
      if (shell && prev.status !== next.status) shell.sidebar.renderUserbar();
      return undefined;
    },
    onLogout: logout,
  });
}

/** Neue Sprache: speichern und die Oberfläche neu laden (der Rust-Kern läuft dabei weiter). */
async function changeLanguage(next) {
  const settings = { ...next, locale: discordLocale(resolveLanguage(next.language)) };
  applySettings(settings);
  try {
    await api.saveSettings(settings);
  } catch (err) {
    toast(t('settings.saveFailed', { error: errorText(err) }), 'error');
    return;
  }
  await setLanguage(settings.language);
  location.reload();
}

/** Spracheinstellung laden, dem Rust-Kern seine Texte geben und Discords Sprachcode angleichen. */
async function syncLanguage() {
  const code = await setLanguage(store.settings.language || 'auto');
  api.setLanguage(coreStrings()).catch(() => {});
  const locale = discordLocale(code);
  if (store.settings.locale !== locale) {
    applySettings({ ...store.settings, locale });
    saveSettingsSoon();
  }
}

async function logout() {
  const ok = await confirmDialog({
    title: t('account.logout'),
    text: t('account.logoutConfirm'),
    confirmLabel: t('account.logout'),
    danger: true,
  });
  if (!ok) return;
  try {
    await api.logout();
  } catch (err) {
    toast(errorText(err), 'error');
  }
}

// ----------------------------------------------------------------- Ansichten

function showLogin(message) {
  clearOverlays();
  if (loginCleanup) loginCleanup();
  shell = null;
  restored = false;
  screen = 'login';
  document.title = 'Rostfrei';
  loginCleanup = renderLogin(root, {
    message,
    language: (store.settings && store.settings.language) || 'auto',
    onLanguage: (code) => changeLanguage({ ...store.settings, language: code }),
    proxyMode: (store.settings && store.settings.proxyMode) || 'off',
    onProxy: async (mode) => {
      if (mode !== 'off' && !proxyActive()) {
        const ok = await confirmDialog({
          title: t('settings.proxy.confirmTitle'),
          text: t('settings.proxy.confirmText'),
          confirmLabel: t('settings.proxy.enable'),
        });
        if (!ok) return false;
      }
      const res = await changeProxy({ ...store.settings, proxyMode: mode });
      if (res.error) toast(res.error, 'error');
      return !res.error;
    },
  });
}

function showApp() {
  if (loginCleanup) {
    loginCleanup();
    loginCleanup = null;
  }
  screen = 'app';
  const sidebar = createSidebar({
    onSelectGuild: (gid) => selectGuild(gid),
    onSelectChannel: (cid) => selectChannel(cid),
    onOpenSettings: showSettings,
    onSetStatus: setPresence,
  });
  const chat = createChat({
    onBack: () => closeChatScreen(true),
    openChannel: (id) => openChannelById(id),
    openLink: (url) => openLink(url, false),
    openDm: (userId) => openDm(userId),
    isFocused: () => document.hasFocus(),
  });
  const app = h('div.app', null, sidebar.rail, sidebar.sidebar, chat.el);
  shell = { app, sidebar, chat };
  root.replaceChildren(app);
  sidebar.render();
  chat.setStatus(store.status);
  chat.showEmpty(store.me ? null : t('chat.connecting'));
}

function applySnapshot(snapshot) {
  if (!snapshot) return;
  store.me = snapshot.me;
  store.guilds = snapshot.guilds;
  store.dms = snapshot.dms;
  // Kanallisten von Servern, in denen du nicht mehr bist, verwerfen
  for (const gid of [...store.channels.keys()]) if (!store.guild(gid)) store.channels.delete(gid);
  if (!shell) return;
  if (store.view.guildId !== '@me' && !store.guild(store.view.guildId)) store.view.guildId = '@me';
  shell.sidebar.render();
  if (!restored) {
    restored = true;
    if (!shell.chat.channelId) shell.chat.showEmpty();
    const last = store.lastGuild;
    selectGuild(last && (last === '@me' || store.guild(last)) ? last : '@me');
  } else {
    shell.chat.refreshChannel();
    closeIfGone();
  }
}

/** Der offene Kanal ist weg (Server verlassen, Kanal gelöscht, Sichtrecht entzogen): Chat schließen. */
function closeIfGone() {
  const cid = shell && shell.chat.channelId;
  if (!cid || store.channel(cid)) return;
  if (store.view.channelId === cid) store.view.channelId = null;
  shell.chat.showEmpty(t('chat.channelGone'));
  document.title = 'Rostfrei';
  api.setActiveChannel(null).catch(() => {});
  if (shell.app.classList.contains('chat-open')) closeChatScreen(true);
  shell.sidebar.updateList();
}

const refreshSnapshot = debounce(() => {
  api.getSnapshot().then(applySnapshot).catch(() => {});
}, 300);

async function selectGuild(gid) {
  if (!shell) return;
  store.view.guildId = gid;
  store.rememberGuild(gid);
  shell.sidebar.updateRail();
  shell.sidebar.renderList();
  if (gid === '@me') {
    if (isNarrow()) return;
    const last = store.lastChannel['@me'];
    if (last && store.dm(last)) selectChannel(last);
    else if (shell.chat.channelId && !store.dm(shell.chat.channelId)) shell.chat.showEmpty();
    return;
  }
  let channels;
  try {
    channels = await api.getChannels(gid);
  } catch (err) {
    toast(errorText(err), 'error');
    return;
  }
  store.channels.set(gid, channels);
  if (!shell || store.view.guildId !== gid) return;
  shell.sidebar.renderList();
  if (isNarrow()) return;
  const last = store.lastChannel[gid];
  const target = channels.find((c) => c.id === last && isTextual(c)) || channels.find(isTextual);
  if (target) selectChannel(target.id);
  else shell.chat.showEmpty(t('chat.noTextChannels'));
}

function selectChannel(cid) {
  const c = store.channel(cid);
  if (!c || !shell) return Promise.resolve();
  if (c.guildId !== store.view.guildId) {
    store.view.guildId = c.guildId;
    shell.sidebar.renderList();
  }
  store.view.channelId = cid;
  store.rememberChannel(c.guildId, cid);
  api.setActiveChannel(cid).catch(() => {});
  shell.sidebar.updateRail();
  shell.sidebar.updateList();
  document.title = `${c.isDm ? '@' : '#'}${c.name} – Rostfrei`;
  if (isNarrow()) openChatScreen();
  return shell.chat.open(cid);
}

/** Direktnachricht mit jemandem öffnen (legt sie bei Bedarf an). */
async function openDm(userId) {
  const cid = await openDirectMessage(userId);
  if (!cid || !shell) return;
  // Der Rust-Kern meldet neue Unterhaltungen per rf:snapshot – das kann kurz nach der Antwort kommen
  if (!store.channel(cid)) applySnapshot(await api.getSnapshot().catch(() => null));
  if (!store.channel(cid)) return;
  clearOverlays();
  await selectChannel(cid);
}

async function openChannelById(id) {
  if (store.channel(id)) {
    clearOverlays(); // z. B. Kanal-Link im Fenster mit dem Kanalthema
    return selectChannel(id);
  }
  toast(t('chat.channelHidden'));
  return undefined;
}

// Mobil: Kanalliste und Chat sind getrennte Bildschirme (mit Zurück-Geste)
function openChatScreen() {
  if (!shell || shell.app.classList.contains('chat-open')) return;
  shell.app.classList.add('chat-open');
  history.pushState({ rf: 'chat' }, '');
}

function closeChatScreen(viaButton) {
  if (!shell || !shell.app.classList.contains('chat-open')) return;
  if (viaButton && history.state && history.state.rf === 'chat') {
    history.back();
    return;
  }
  shell.app.classList.remove('chat-open');
  document.title = 'Rostfrei';
  api.setActiveChannel(null).catch(() => {});
}

window.addEventListener('popstate', () => {
  if (handlePopState()) return;
  closeChatScreen(false);
});

// --------------------------------------------------------------------- Links

const DISCORD_LINK = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/channels\/(@me|\d{1,20})\/(\d{1,20})(?:\/(\d{1,20}))?\/?$/i;

async function openLink(url, masked) {
  const internal = DISCORD_LINK.exec(url);
  if (internal && shell) {
    const [, guildId, channelId, messageId] = internal;
    if (guildId !== '@me') {
      if (!store.guild(guildId)) return toast(t('chat.notInServer'));
      if (!store.channels.has(guildId)) {
        try {
          store.channels.set(guildId, await api.getChannels(guildId));
        } catch {
          /* unten behandelt */
        }
      }
    }
    if (!store.channel(channelId)) return toast(t('chat.channelHidden'));
    clearOverlays();
    await selectChannel(channelId);
    if (messageId) shell.chat.jumpTo(messageId);
    return undefined;
  }
  // Mit Tor immer nachfragen: Der Browser öffnet den Link außerhalb von Tor.
  if (proxyActive() || (masked && store.settings.confirmLinks)) {
    const ok = await confirmDialog({
      title: t('link.confirmTitle'),
      text: proxyActive() ? t('link.outsideTor') : t('link.confirmText'),
      detail: url,
      confirmLabel: t('link.openInBrowser'),
    });
    if (!ok) return undefined;
  }
  try {
    await api.openExternal(url);
  } catch (err) {
    toast(errorText(err), 'error');
  }
  return undefined;
}

function onLinkClick(e) {
  const a = e.target.closest('a[href]');
  if (!a) return;
  const href = a.getAttribute('href');
  e.preventDefault();
  if (/^https?:\/\//i.test(href)) openLink(href, !!a.dataset.masked);
}

document.addEventListener('click', onLinkClick);
document.addEventListener('auxclick', (e) => { if (e.button === 1) onLinkClick(e); });

window.addEventListener('focus', () => { if (shell) shell.chat.maybeAck(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && shell) shell.chat.maybeAck(); });

// ----------------------------------------------------------------- Ereignisse

function onStatus(status) {
  store.status = status;
  if (status.state === 'logged_out') {
    if (screen !== 'login') {
      store.reset();
      showLogin(status.detail);
    }
    return;
  }
  if (screen !== 'app') showApp();
  shell.sidebar.renderUserbar();
  shell.chat.setStatus(status);
}

function onUnread(u) {
  if (u.guild_id) {
    const list = store.channels.get(u.guild_id);
    const c = list && list.find((x) => x.id === u.channel_id);
    if (c) {
      c.unread = u.unread;
      c.mentions = u.mentions;
    }
    const g = store.guild(u.guild_id);
    if (g) {
      g.unread = u.guild_unread;
      g.mentions = u.guild_mentions;
    }
  } else {
    const dm = store.dm(u.channel_id);
    if (!dm) {
      refreshSnapshot();
      return;
    }
    dm.unread = u.unread;
    dm.mentions = u.mentions;
  }
  if (!shell) return;
  shell.sidebar.updateRail();
  if ((u.guild_id || '@me') === store.view.guildId) shell.sidebar.updateList();
  if (u.unread && u.channel_id === shell.chat.channelId) shell.chat.maybeAck();
}

function onMessageCreate(m) {
  if (!shell) return;
  shell.chat.onMessageCreate(m);
  if (m.guild_id) return;
  const dm = store.dm(m.channel_id);
  if (!dm) {
    refreshSnapshot();
    return;
  }
  dm.last_message_id = m.id;
  if (store.dms[0] !== dm) {
    store.dms.sort((a, b) => compareIds(b.last_message_id || b.id, a.last_message_id || a.id));
    if (store.view.guildId === '@me') shell.sidebar.renderList();
  }
}

async function registerEvents() {
  await Promise.all([
    listen('rf:status', onStatus),
    listen('rf:snapshot', applySnapshot),
    listen('rf:channels', ({ guild_id: gid, channels }) => {
      store.channels.set(gid, channels);
      if (!shell) return;
      if (store.view.guildId === gid) shell.sidebar.renderList();
      shell.chat.refreshChannel();
      closeIfGone();
    }),
    listen('rf:unread', onUnread),
    listen('rf:members', ({ guild_id: gid, members }) => shell && shell.chat.onMembers(gid, members)),
    listen('rf:message_create', onMessageCreate),
    listen('rf:message_update', (m) => shell && shell.chat.onMessageUpdate(m)),
    listen('rf:message_delete', ({ id, channel_id: cid }) => shell && shell.chat.onMessageDelete(cid, [id])),
    listen('rf:message_delete_bulk', ({ ids, channel_id: cid }) => shell && shell.chat.onMessageDelete(cid, ids || [])),
    listen('rf:reaction', (r) => shell && shell.chat.onReaction(r)),
    listen('rf:reaction_clear', (d) => shell && shell.chat.onReactionClear(d)),
    listen('rf:poll_vote', (v) => shell && shell.chat.onPollVote(v)),
    listen('rf:pins_update', (p) => shell && shell.chat.onPinsUpdate(p)),
    listen('rf:typing', (t) => shell && shell.chat.onTyping(t)),
    listen('rf:web_login', (result) => emit('web-login', result)),
  ]);
}

// --------------------------------------------------------------------- Start

async function main() {
  await setLanguage(cachedLanguagePref());
  if (!window.__TAURI__) {
    // Browser-Vorschau ohne Rust-Kern: Beispieldaten laden
    await import('./dev/mock.js');
  }
  await registerEvents();
  let boot;
  try {
    boot = await api.bootstrap();
  } catch (err) {
    root.replaceChildren(h('div.login', null, h('div.login-card', null,
      h('h1', { text: 'Rostfrei' }),
      h('p', { text: t('app.startFailed', { error: errorText(err) }) }))));
    return;
  }
  store.platform = boot.platform;
  store.version = boot.version;
  document.documentElement.dataset.platform = boot.platform;
  applySettings(boot.settings);
  routeMedia(boot.settings);
  await syncLanguage();
  store.status = boot.status;
  if (boot.loggedIn) {
    showApp();
    applySnapshot(boot.snapshot);
  } else {
    // Android: Fehler einer gerade beendeten Web-Anmeldung anzeigen
    const web = boot.webLogin;
    showLogin((web && web.error) || boot.status.detail);
  }
}

main();
