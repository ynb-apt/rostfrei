// Rostfrei – Einstiegspunkt der Oberfläche.

import { api, listen, errorText } from './api.js';
import { t, setLanguage, cachedLanguagePref, coreStrings, discordLocale, resolveLanguage } from './i18n.js';
import { store, emit } from './store.js';
import { h, settingsRef, isNarrow, debounce, compareIds, setMediaProxy } from './util.js';
import { renderLogin } from './views/login.js';
import { createSidebar } from './views/sidebar.js';
import { createChat } from './views/chat.js';
import { createFriends } from './views/friends.js';
import { createMemberList, memberTarget } from './views/memberlist.js';
import { addThreads, askThreadName, createForum, isForum, isThread, newPostDialog, showThreadBrowser } from './views/threads.js';
import { plainPreview } from './markdown.js';
import * as interactions from './interactions.js';
import { openSettings } from './views/settings.js';
import { openDirectMessage } from './views/profile.js';
import { applyAppearance, applyCachedLook } from './appearance.js';
import { toast, confirmDialog, clearOverlays, handlePopState } from './views/overlay.js';
import { initManage } from './views/manage.js';
import { initSwitcher, toggleSwitcher } from './views/switcher.js';
import { setInviteHandlers, inviteCode, joinDialog } from './views/invites.js';

const root = document.getElementById('root');
const TEXT_KINDS = new Set([0, 5]);
const isTextual = (c) => TEXT_KINDS.has(c.kind);
/** Kanäle, die sich öffnen lassen: Text, Threads und Foren */
const isOpenable = (c) => isTextual(c) || isThread(c) || isForum(c);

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
    onOpenFriends: () => showFriends(),
  });
  const chat = createChat({
    onBack: () => chatBack(),
    openChannel: (id) => openChannelById(id),
    openLink: (url) => openLink(url, false),
    openDm: (userId) => openDm(userId),
    isFocused: () => document.hasFocus(),
    toggleMembers: () => toggleMembers(),
    openThread: (id) => openThread(id),
    openThreads: (channel) => showThreadBrowser(channel, {
      onOpen: (view) => openThreadView(view),
      onCreate: (ch) => createThreadFlow(ch, null),
    }),
    createThread: (channel, message) => createThreadFlow(channel, message),
    setThreadJoined: (channel, join) => setThreadJoined(channel, join),
  });
  const friends = createFriends({
    onBack: () => closeChatScreen(true),
    openDm: (userId) => openDm(userId),
  });
  const forum = createForum({
    onBack: () => closeChatScreen(true),
    openPost: (view) => openForumPost(view),
    newPost: (f) => newPostDialog(f, (view) => openThreadView(view)),
  });
  const memberList = createMemberList({
    onClose: () => (WIDE.matches ? toggleMembers() : closeMemberDrawer()),
    showProfile: (user, anchor, guildId) => chat.showProfile(user, anchor, guildId),
  });
  const app = h('div.app', null, sidebar.rail, sidebar.sidebar, chat.el, friends.el, forum.el, memberList.el, memberList.backdrop);
  shell = { app, sidebar, chat, friends, forum, memberList };
  initManage({
    selectGuild: (gid) => selectGuild(gid),
    selectChannel: (cid) => selectChannel(cid),
    openChannel: (id) => openWhenKnown(id),
    jumpTo: (id, cid) => shell && shell.chat.jumpTo(id, cid),
    openDm: (userId) => openDm(userId),
  });
  setInviteHandlers({ openGuild: (gid, cid) => openGuildAfterJoin(gid, cid), openDm: (cid) => openDmAfterJoin(cid) });
  initSwitcher({
    selectGuild: (gid) => {
      clearOverlays();
      return selectGuild(gid);
    },
    openChannel: (cid, gid) => switchTo(cid, gid),
  });
  drawerOpen = false;
  root.replaceChildren(app);
  sidebar.render();
  chat.setStatus(store.status);
  chat.showEmpty(store.me ? null : t('chat.connecting'));
}

function applySnapshot(snapshot) {
  if (!snapshot) return;
  store.me = snapshot.me;
  store.customStatus = snapshot.custom_status || null;
  store.guilds = snapshot.guilds;
  store.folders = Array.isArray(snapshot.folders) ? snapshot.folders : [];
  store.dms = snapshot.dms;
  // Kanallisten von Servern, in denen du nicht mehr bist, verwerfen
  for (const gid of [...store.channels.keys()]) if (!store.guild(gid)) store.channels.delete(gid);
  if (!shell) return;
  if (store.view.guildId !== '@me' && !store.guild(store.view.guildId)) store.view.guildId = '@me';
  shell.sidebar.render();
  if (!restored) {
    restored = true;
    loadFriends();
    if (!shell.chat.channelId) shell.chat.showEmpty();
    const last = store.lastGuild;
    selectGuild(last && (last === '@me' || store.guild(last)) ? last : '@me');
  } else {
    shell.chat.refreshChannel();
    closeIfGone();
    shell.memberList.refresh();
  }
}

/** Nach dem Beitritt zu einer Gruppe: warten, bis sie in der Liste steht, dann öffnen. */
async function openDmAfterJoin(cid) {
  for (let i = 0; i < 20 && !store.dm(cid); i++) {
    if (i === 10) applySnapshot(await api.getSnapshot().catch(() => null));
    await new Promise((r) => setTimeout(r, 150));
  }
  if (!shell || !store.dm(cid)) return;
  clearOverlays();
  await switchTo(cid, '@me');
}

/** Nach dem Beitreten: warten, bis Discord den Server schickt, dann öffnen. */
async function openGuildAfterJoin(gid, cid) {
  for (let i = 0; i < 40 && !store.guild(gid); i++) {
    if (i % 10 === 9) applySnapshot(await api.getSnapshot().catch(() => null));
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!store.guild(gid) || !shell) {
    toast(t('invite.notYet'));
    return;
  }
  clearOverlays();
  await selectGuild(gid);
  if (cid && store.channel(cid) && store.view.guildId === gid) await selectChannel(cid);
}

/** Der offene Kanal ist weg (Server verlassen, Kanal gelöscht, Sichtrecht entzogen): Chat schließen. */
function closeIfGone() {
  if (shell && store.view.forum && !store.channel(shell.forum.forumId)) {
    // Forum gelöscht oder nicht mehr sichtbar
    setPane('chat');
    shell.chat.showEmpty(t('chat.channelGone'));
    store.view.channelId = null;
    document.title = 'Rostfrei';
    if (shell.app.classList.contains('chat-open')) closeChatScreen(true);
    shell.sidebar.updateList();
    return;
  }
  const cid = shell && shell.chat.channelId;
  if (!cid || store.channel(cid)) return;
  if (store.view.channelId === cid) store.view.channelId = null;
  shell.chat.showEmpty(t('chat.channelGone'));
  document.title = 'Rostfrei';
  api.setActiveChannel(null).catch(() => {});
  closeMemberDrawer();
  syncMemberList();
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
  if (gid !== '@me') hideFriends();
  shell.sidebar.updateRail();
  shell.sidebar.renderList();
  if (gid === '@me') {
    if (isNarrow()) return;
    const last = store.lastChannel['@me'];
    // Wie bei Discord: ohne zuletzt offene Unterhaltung die Freundesliste
    if (last && last !== 'friends' && store.dm(last)) selectChannel(last);
    else showFriends();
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
  const target = channels.find((c) => c.id === last && isOpenable(c)) || channels.find(isTextual);
  if (target) selectChannel(target.id);
  else {
    shell.chat.showEmpty(t('chat.noTextChannels'));
    syncMemberList();
  }
}

/** Freundesliste im Hauptbereich zeigen (statt des Chats). */
function showFriends() {
  if (!shell) return;
  if (store.view.guildId !== '@me') {
    store.view.guildId = '@me';
    store.rememberGuild('@me');
    shell.sidebar.updateRail();
    shell.sidebar.renderList();
  }
  store.view.channelId = null;
  store.rememberChannel('@me', 'friends');
  api.setActiveChannel(null).catch(() => {});
  // Den bisherigen Kanal schließen: ein verdeckter Chat soll nichts als gelesen markieren
  shell.chat.showEmpty();
  setPane('friends');
  shell.friends.show();
  shell.sidebar.updateList();
  syncMemberList();
  document.title = `${t('friends.title')} – Rostfrei`;
  if (isNarrow()) openChatScreen();
}

/** Hauptbereich: Chat, Freundesliste oder Forum. */
function setPane(name) {
  store.view.friends = name === 'friends';
  store.view.forum = name === 'forum';
  shell.chat.el.hidden = name !== 'chat';
  shell.friends.el.hidden = name !== 'friends';
  shell.forum.el.hidden = name !== 'forum';
}

function hideFriends() {
  if (!shell || (!store.view.friends && !store.view.forum)) return;
  setPane('chat');
}

/** Forum im Hauptbereich zeigen. */
function showForum(c) {
  showSelection(c);
  api.setActiveChannel(null).catch(() => {});
  shell.chat.showEmpty();
  setPane('forum');
  shell.forum.open(c);
  document.title = `${c.name} – Rostfrei`;
  if (isNarrow()) openChatScreen();
  if (drawerOpen) closeMemberDrawer();
  syncMemberList();
  return Promise.resolve();
}

// Handy: Ein Beitrag, der aus dem Forum geöffnet wurde, bekommt einen eigenen
// Verlaufseintrag – Zurück (Knopf oder Android-Taste) führt dann ins Forum.
let postFrom = null;

function openForumPost(view) {
  const from = shell.forum.forumId;
  const p = openThreadView(view);
  if (isNarrow() && from && !postFrom) {
    postFrom = from;
    history.pushState({ rf: 'post' }, '');
  }
  return p;
}

/** Aus dem Beitrag zurück ins Forum, wenn der Verlaufseintrag gerade entfernt wurde. */
function backToForum() {
  if (!postFrom) return false;
  const id = postFrom;
  postFrom = null;
  if (store.channel(id)) selectChannel(id);
  else closeChatScreen(false);
  return true;
}

function chatBack() {
  if (postFrom && history.state && history.state.rf === 'post') {
    history.back();
    return;
  }
  postFrom = null;
  closeChatScreen(true);
}

// ------------------------------------------------------------- Threads

/** Thread öffnen – lädt ihn, falls er noch unbekannt ist (Link, Erwähnung, Karte). */
async function openThread(id) {
  if (!store.channel(id)) {
    try {
      const { guild_id: gid, channel } = await api.openThread(id);
      if (!store.channels.has(gid)) store.channels.set(gid, await api.getChannels(gid));
      else addThreads(gid, [channel]);
    } catch (err) {
      toast(errorText(err), 'error');
      return;
    }
  }
  if (!store.channel(id)) return;
  clearOverlays();
  await selectChannel(id);
}

/** Thread aus Übersicht oder Forum öffnen (die Ansicht ist schon geladen). */
function openThreadView(view) {
  const parent = store.channel(view.parent_id);
  if (parent) addThreads(parent.guildId, [view]);
  if (store.view.guildId === (parent && parent.guildId)) shell.sidebar.renderList();
  return selectChannel(view.id);
}

async function createThreadFlow(channel, message) {
  const initial = message && message.content ? plainPreview(message.content, {}, 60) : '';
  const name = await askThreadName({ title: t(message ? 'threads.createFrom' : 'threads.new'), initial });
  if (!name) return;
  try {
    const view = await api.createThread(channel.id, message ? message.id : null, name);
    addThreads(channel.guildId, [view]);
    shell.sidebar.renderList();
    await selectChannel(view.id);
  } catch (err) {
    toast(errorText(err), 'error');
  }
}

async function setThreadJoined(channel, join) {
  try {
    const view = await api.setThreadJoined(channel.id, join);
    addThreads(channel.guildId, [view]);
    shell.sidebar.renderList();
    shell.chat.refreshChannel();
  } catch (err) {
    toast(errorText(err), 'error');
  }
}

async function loadFriends() {
  try {
    applyFriends(await api.getFriends());
  } catch {
    /* kommt mit dem nächsten rf:friends */
  }
}

function applyFriends(list) {
  store.friends = Array.isArray(list) ? list : [];
  if (!shell) return;
  shell.friends.update();
  shell.memberList.refresh();
  shell.sidebar.updateRail();
  // Statuspunkte in der DM-Liste
  if (store.view.guildId === '@me') shell.sidebar.renderList();
}

/** Neuen Kanal in der Seitenleiste zeigen. Threads stehen dort nur, solange sie
 *  offen oder beigetreten sind – dann muss die Liste neu gezeichnet werden. */
function showSelection(c) {
  const prev = store.channel(store.view.channelId);
  const guildChanged = c.guildId !== store.view.guildId;
  store.view.guildId = c.guildId;
  store.view.channelId = c.id;
  store.rememberChannel(c.guildId, c.id);
  shell.sidebar.updateRail();
  if (guildChanged || c.thread || (prev && prev.thread)) shell.sidebar.renderList();
  else shell.sidebar.updateList();
}

function selectChannel(cid) {
  const c = store.channel(cid);
  if (!c || !shell) return Promise.resolve();
  if (isForum(c)) return showForum(c);
  hideFriends();
  showSelection(c);
  api.setActiveChannel(cid).catch(() => {});
  document.title = `${c.isDm ? '@' : '#'}${c.name} – Rostfrei`;
  if (isNarrow()) openChatScreen();
  const opened = shell.chat.open(cid);
  if (drawerOpen) closeMemberDrawer();
  syncMemberList();
  return opened;
}

// ------------------------------------------------------ Mitgliederliste
// Breit: eigene Spalte (an/aus wird gemerkt). Schmal: Schublade bzw. eigene Seite.
const WIDE = window.matchMedia('(min-width: 1101px)');
const MEMBERS_KEY = 'rf.membersOpen';
let drawerOpen = false;
let skipPop = false;

function membersWanted() {
  return localStorage.getItem(MEMBERS_KEY) !== '0';
}

function syncMemberList() {
  if (!shell) return;
  const target = store.view.friends || store.view.forum ? null : memberTarget(store.channel(shell.chat.channelId));
  const wide = WIDE.matches;
  const show = !!target && (wide ? membersWanted() : drawerOpen);
  shell.chat.setMembersButton(!!target, show);
  if (show) shell.memberList.open(target, !wide);
  else shell.memberList.close();
  shell.app.classList.toggle('members-open', show && wide);
}

function toggleMembers() {
  if (WIDE.matches) {
    localStorage.setItem(MEMBERS_KEY, membersWanted() ? '0' : '1');
  } else if (drawerOpen) {
    closeMemberDrawer();
    return;
  } else {
    drawerOpen = true;
    history.pushState({ rf: 'members' }, '');
  }
  syncMemberList();
}

/** Schublade schließen; `fromPop`: die Zurück-Geste hat das schon erledigt. */
function closeMemberDrawer(fromPop = false) {
  if (!drawerOpen) return false;
  drawerOpen = false;
  if (!fromPop && history.state && history.state.rf === 'members') {
    skipPop = true;
    history.back();
  }
  syncMemberList();
  return true;
}

WIDE.addEventListener('change', () => {
  if (WIDE.matches) closeMemberDrawer();
  syncMemberList();
});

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

/** Gerade angelegten Kanal oder Gruppe öffnen – die Meldung des Kerns kann kurz nach der Antwort kommen. */
async function openWhenKnown(id) {
  for (let i = 0; i < 15 && !store.channel(id); i++) {
    if (i === 4) applySnapshot(await api.getSnapshot().catch(() => null));
    await new Promise((r) => setTimeout(r, 150));
  }
  if (!store.channel(id) || !shell) return;
  clearOverlays();
  await selectChannel(id);
}

/** Schnellwechsler: Kanal öffnen; die Kanalliste eines noch nicht besuchten Servers erst laden. */
async function switchTo(cid, gid) {
  if (!shell) return;
  if (!store.channel(cid) && gid !== '@me' && store.guild(gid)) {
    try {
      store.channels.set(gid, await api.getChannels(gid));
    } catch (err) {
      toast(errorText(err), 'error');
      return;
    }
  }
  if (!shell) return;
  clearOverlays(); // z. B. die Einstellungen unter dem Schnellwechsler
  if (gid !== '@me') store.rememberGuild(gid);
  if (store.channel(cid)) await selectChannel(cid);
  else await openChannelById(cid);
}

async function openChannelById(id) {
  if (store.channel(id)) {
    clearOverlays(); // z. B. Kanal-Link im Fenster mit dem Kanalthema
    return selectChannel(id);
  }
  // Vielleicht ein Thread, der noch nicht geladen ist
  try {
    const { guild_id: gid, channel } = await api.openThread(id);
    if (!store.channels.has(gid)) store.channels.set(gid, await api.getChannels(gid));
    else addThreads(gid, [channel]);
    if (store.channel(id)) {
      clearOverlays();
      return selectChannel(id);
    }
  } catch {
    /* kein Thread oder kein Zugriff */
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
  if (viaButton && postFrom && history.state && history.state.rf === 'post') {
    // Beitrag aus dem Forum: beide Einträge (Beitrag und Chat) verlassen
    postFrom = null;
    history.go(-2);
    return;
  }
  if (viaButton && history.state && history.state.rf === 'chat') {
    history.back();
    return;
  }
  shell.app.classList.remove('chat-open');
  document.title = 'Rostfrei';
  api.setActiveChannel(null).catch(() => {});
}

window.addEventListener('popstate', () => {
  if (skipPop) {
    skipPop = false;
    return;
  }
  if (handlePopState()) return;
  if (closeMemberDrawer(true)) return;
  if (backToForum()) return;
  closeChatScreen(false);
});

// --------------------------------------------------------------------- Links

const DISCORD_LINK = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/channels\/(@me|\d{1,20})\/(\d{1,20})(?:\/(\d{1,20}))?\/?$/i;

async function openLink(url, masked) {
  // Einladungen in Rostfrei öffnen statt im Browser
  const invite = /^(?:https?:\/\/)?(?:www\.|canary\.|ptb\.)?(?:discord\.gg|discord(?:app)?\.com\/invite)\//i.test(url) ? inviteCode(url) : null;
  if (invite && shell) {
    joinDialog(invite);
    return undefined;
  }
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
// Beim Entladen (z. B. Neuladen nach Sprachwechsel) keine Aufrufe mehr an den Kern schicken
let unloading = false;
window.addEventListener('pagehide', () => { unloading = true; });
document.addEventListener('visibilitychange', () => {
  // Nur auf dem Handy nötig: Dort meldet das Fenster keinen Fokuswechsel (siehe set_app_visible)
  if (store.platform === 'android' && !unloading) api.setAppVisible(!document.hidden).catch(() => {});
  if (!document.hidden && shell) shell.chat.maybeAck();
});

// Strg+K (macOS: ⌘K): Schnellwechsler – auch aus dem Eingabefeld heraus
document.addEventListener('keydown', (e) => {
  if ((e.key || '').toLowerCase() !== 'k' || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.isComposing) return;
  if (screen !== 'app' || !shell || !store.me) return;
  e.preventDefault();
  toggleSwitcher();
});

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
      shell.forum.refresh();
      closeIfGone();
    }),
    listen('rf:unread', onUnread),
    listen('rf:members', ({ guild_id: gid, members }) => shell && shell.chat.onMembers(gid, members)),
    listen('rf:friends', applyFriends),
    listen('rf:member_list', (view) => shell && shell.memberList.update(view)),
    listen('rf:ready', () => shell && shell.memberList.resubscribe()),
    listen('rf:presence', ({ custom_status: cs }) => {
      store.customStatus = cs || null;
      if (shell) shell.sidebar.renderUserbar();
    }),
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
    listen('rf:interaction', interactions.onInteractionEvent),
    listen('rf:modal', interactions.onModal),
    listen('rf:autocomplete', interactions.onAutocomplete),
    listen('rf:command_index', interactions.onIndexUpdate),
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
