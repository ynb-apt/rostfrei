// Chat-Ansicht: Kopfzeile, Nachrichtenliste und Eingabefeld.

import { fileLabel, tidyFile, tidyText } from '../clean.js';
import {
  h, clear, avatarEl, userAvatarUrl, groupIconUrl, makeNonce, compareIds, formatDay, isSameDay,
  isTouch, debounce, copyText, formatBytes, roleText, emojiUrl, appIconUrl,
  snowflakeDate, formatClock, formatTimestamp,
} from '../util.js';
import { logoUrl } from '../appearance.js';
import { icon, channelIcon } from '../icons.js';
import { api, errorText } from '../api.js';
import { emit, store, MAX_FILES, MAX_MESSAGES } from '../store.js';
import { getDraft, setDraft } from '../drafts.js';
import { renderMessage, messageDate, canGroup, isSystem, authorName, markdownContext } from './messages.js';
import { renderMarkdown, plainPreview } from '../markdown.js';
import { menu, modal, confirmDialog, copyIdItem, toast, popover } from './overlay.js';
import { openProfile } from './profile.js';
import { showPins } from './panels.js';
import { showSearch } from './search.js';
import { openViewer } from './viewer.js';
import { saveFile } from './download.js';
import { stopPlayback } from './player.js';
import { createRecorder } from './recorder.js';
import { remindMenu, savedState, toggleSaved } from './remind.js';
import { canTranslate, hideTranslation, isTranslated, translateMessage, translationOf } from './translate.js';
import { reportDialog } from './report.js';
import { followDialog } from './follow.js';
import { openEmojiPicker } from './emojipicker.js';
import { createAutocomplete } from './autocomplete.js';
import { openAppModal } from './components.js';
import { flattenCommands, searchCommands, contextCommands, createCommandForm } from './commands.js';
import * as interactions from '../interactions.js';
import { blockUser, channelMenu, forwardDialog, openStickerPicker } from './manage.js';
import { formDialog, field } from './form.js';
import { pollDialog } from './poll.js';
import { showReactions } from './reactions.js';
import { requestBar } from './requests.js';
import { pendingBar } from './rules.js';
import { createCallView, createCallStrip, hasIncoming, startCall } from './call.js';
import { inCall, isIn } from '../voice.js';
import { canSendCamera } from '../video.js';
import { loadEmoji, searchEmoji, searchCustom, serverEmoji, exactEmoji, emojiKey, rememberEmoji, toned } from '../emoji.js';
import { t, tn, tNodes } from '../i18n.js';

const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🎉'];
const MB = 1024 * 1024;
const TYPING_MS = 10_000;
const PAGE = 50;
const EPHEMERAL = 1 << 6;
const CROSSPOSTED = 1 << 0;
const NO_EMBEDS = 1 << 2;
const VOICE_MESSAGE = 1 << 13;
/** „@silent“ am Anfang: senden, ohne jemanden zu benachrichtigen */
const SILENT = /^@silent\s+/i;

/** Vereinigt zwei Nachrichtenlisten (b gewinnt), sortiert nach ID. */
function mergeLists(a, b) {
  const byId = new Map();
  for (const m of a) byId.set(m.id, m);
  for (const m of b) byId.set(m.id, m);
  // Lokale Platzhalter entfernen, deren echte Nachricht schon da ist
  const nonces = new Set();
  for (const m of byId.values()) if (!m.pending && !m.failed && m.nonce) nonces.add(String(m.nonce));
  return [...byId.values()]
    .filter((m) => !(m.pending && nonces.has(String(m.nonce))))
    .sort((x, y) => compareIds(x.id, y.id));
}

function insertSorted(list, m) {
  let i = list.length;
  while (i > 0 && compareIds(list[i - 1].id, m.id) > 0) i--;
  list.splice(i, 0, m);
  return i;
}

export function createChat(app) {
  // app: { onBack(), openChannel(id), openLink(url), openDm(userId), isFocused() }
  /** Text neben dem Anruf zeigen? In Direktnachrichten ja, in Sprachkanälen erst auf Wunsch. */
  const callChat = { dm: true, voice: false };
  let channelId = null;
  let channel = null;
  let stick = true;
  let mode = null; // {type: 'reply'|'edit', message, draft?}
  let files = [];
  let recorder = null;
  /** Aufgeklappte Nachrichten blockierter Personen */
  let revealed = new Set();
  let lastTypingSent = 0;
  let typingTimer = null;
  let status = store.status;
  let nodeCache = new WeakMap();
  let lastLongPress = 0;
  const nodes = new Map();
  const lastAcked = new Map();
  /** Linie „Neue Nachrichten“: { cid, id (zuletzt gelesen), placed, acked } */
  let unreadMark = null;
  /** Kanal, der gerade als ungelesen markiert wurde – bis zum Wechsel nicht wieder gelesen setzen */
  let holdAck = null;

  // ---------------------------------------------------------------- Gerüst
  const titleEl = h('div.title');
  const topicEl = h('div.topic', { role: 'button', tabindex: '0', title: t('chat.showTopic'), onClick: showTopic });
  const backBtn = h('button.icon-btn.back', { type: 'button', title: t('common.back'), 'aria-label': t('common.back'), onClick: () => app.onBack() }, icon('back'));
  const searchBtn = h('button.icon-btn', { type: 'button', title: t('search.title'), 'aria-label': t('search.title'), onClick: () => openSearch() }, icon('search'));
  const pinsBtn = h('button.icon-btn', { type: 'button', title: t('pins.title'), 'aria-label': t('pins.title'), onClick: () => openPins() }, icon('pin'));
  const threadsBtn = h('button.icon-btn.threads-btn', {
    type: 'button', title: t('threads.title'), 'aria-label': t('threads.title'), hidden: true,
    onClick: () => channel && app.openThreads && app.openThreads(channel),
  }, icon('thread'));
  const joinBtn = h('button.btn.small.ghost.join-btn', {
    type: 'button', hidden: true,
    onClick: async () => {
      if (!channel || !channel.thread || !app.setThreadJoined) return;
      joinBtn.disabled = true;
      try {
        await app.setThreadJoined(channel, !channel.thread.joined);
      } finally {
        joinBtn.disabled = false;
      }
    },
  });
  const membersBtn = h('button.icon-btn.members-btn', {
    type: 'button',
    title: t('members.toggle'),
    'aria-label': t('members.toggle'),
    'aria-pressed': 'false',
    hidden: true,
    onClick: () => app.toggleMembers && app.toggleMembers(),
  }, icon('people'));
  const moreBtn = h('button.icon-btn.thread-more', {
    type: 'button', title: t('chat.moreActions'), 'aria-label': t('chat.moreActions'), hidden: true, onClick: () => channel && channelMenu(channel, moreBtn),
  }, icon('dots'));
  const callBtn = h('button.icon-btn.start-call', {
    type: 'button', title: t('voice.startCall'), 'aria-label': t('voice.startCall'), hidden: true, onClick: () => channel && startCall(channel.id),
  }, icon('phone'));
  const videoBtn = h('button.icon-btn.start-video', {
    type: 'button', title: t('voice.startVideo'), 'aria-label': t('voice.startVideo'), hidden: true, onClick: () => channel && startCall(channel.id, { video: true }),
  }, icon('video'));
  const head = h('header.chat-head', null, backBtn, titleEl, topicEl, h('div.head-actions', null, joinBtn, callBtn, videoBtn, threadsBtn, searchBtn, pinsBtn, membersBtn, moreBtn));
  const banner = h('div.conn-banner', { hidden: true, role: 'status' });
  const inner = h('div.messages-inner');
  const scroller = h('div.messages', { tabindex: '-1' }, inner);
  const newPill = h('button.new-pill', {
    type: 'button',
    hidden: true,
    onClick: () => { stick = true; scrollToBottom(); newPill.hidden = true; maybeAck(); },
  }, icon('down'), t('chat.newMessages'));
  // Ältere Nachrichten angezeigt (nach einem Sprung): zurück zu den neuesten
  const presentPill = h('button.new-pill.present', {
    type: 'button',
    hidden: true,
    onClick: () => jumpToPresent(),
  }, icon('down'), t('chat.jumpToPresent'));
  // Neue Nachrichten oberhalb der Ansicht: Hinweis mit Sprung und „Als gelesen markieren“
  const unreadText = h('span.unread-bar-text');
  const unreadBar = h('div.unread-bar', { hidden: true, role: 'status' },
    h('button.unread-bar-jump', { type: 'button', onClick: () => jumpToUnread() }, unreadText, h('b', { text: t('chat.jumpToUnread') })),
    h('button.unread-bar-read', { type: 'button', text: t('notify.markRead'), onClick: () => markChannelRead() }));
  const listWrap = h('div.messages-wrap', null, unreadBar, scroller, newPill, presentPill);
  const typingEl = h('div.typing', { 'aria-live': 'polite' });
  const composerEl = h('div.composer');
  const emptyText = h('p', { text: t('chat.pickChannel') });
  const emptyEl = h('div.empty-chat', null, h('div', null, h('img.app-logo', { src: logoUrl(), alt: '' }), emptyText));
  // Anruf im offenen Kanal (oben bzw. links) und Hinweis auf einen Anruf anderswo
  const callView = createCallView({
    showProfile: (user, anchor, gid) => showProfile(user, anchor, gid),
    chatVisible: () => callChat[channel && channel.isDm ? 'dm' : 'voice'],
    toggleChat: () => {
      const key = channel && channel.isDm ? 'dm' : 'voice';
      callChat[key] = !callChat[key];
      renderCall();
      if (callChat[key]) {
        scrollToBottom();
        maybeAck();
        if (!isTouch()) focusComposer();
      }
    },
  });
  const callStrip = createCallStrip({ openChannel: (id, gid) => app.openCall(id, gid) });
  const gateEl = h('div.nsfw-gate', { hidden: true });
  const mainEl = h('div.chat-main', null, callView.el, h('div.chat-text', null, listWrap, composerEl, gateEl));
  const el = h('section.chat', null, head, banner, callStrip.el, mainEl, emptyEl);

  // Eingabe
  const textarea = h('textarea', { rows: 1, 'aria-label': t('chat.messageLabel'), spellcheck: 'true', autocapitalize: 'sentences' });
  const fileInput = h('input', { type: 'file', multiple: true, hidden: true });
  // Datei anhängen – wo Umfragen gehen, ein Menü mit beidem
  const attachBtn = h('button.icon-btn.attach-btn', { type: 'button', onClick: () => attachClick() });
  const emojiBtn = h('button.icon-btn', { type: 'button', title: t('chat.emoji'), 'aria-label': t('chat.emoji'), onClick: () => composerEmoji() }, icon('smile'));
  const stickerBtn = h('button.icon-btn.sticker-btn', {
    type: 'button', title: t('sticker.title'), 'aria-label': t('sticker.title'),
    onClick: () => openStickerPicker({ anchor: stickerBtn, channelId, onPick: (s) => sendSticker(s) }),
  }, icon('sticker'));
  const sendBtn = h('button.icon-btn.send', { type: 'button', title: t('chat.send'), 'aria-label': t('chat.send'), disabled: true, onClick: () => (cmdForm ? cmdForm.run() : submit()) }, icon('send'));
  const micBtn = h('button.icon-btn.mic-btn', { type: 'button', title: t('recorder.start'), 'aria-label': t('recorder.start'), hidden: true, onClick: () => startRecording() }, icon('mic'));
  const barEl = h('div.composer-bar', { hidden: true });
  const filesEl = h('div.composer-files', { hidden: true });
  const counterEl = h('div.composer-hint', { hidden: true });
  const rowEl = h('div.composer-row', null, attachBtn, textarea, stickerBtn, emojiBtn, micBtn, sendBtn);
  const box = h('div.composer-box', null, barEl, filesEl, rowEl, fileInput);
  const toolbar = h('div.msg-actions');

  showEmpty();

  // ------------------------------------------------------------ Rechte
  const guildId = () => (channel && !channel.isDm ? channel.guildId : null);
  const canSend = () => !!channel && (channel.isDm ? !channel.request : channel.can_send);
  const canAttach = () => !!channel && (channel.isDm || channel.can_attach);
  const canRecord = () => canSend() && canAttach() && (channel.isDm || channel.can_voice_message !== false);
  const uploadLimit = () => store.uploadLimit(guildId());
  const textLimit = () => (store.account.premium_type === 2 ? 4000 : 2000);
  const canPoll = () => canSend() && (channel.isDm || !!channel.can_poll);
  const canReact = () => !!channel && (channel.isDm ? !channel.request : channel.can_react);
  const canManage = () => !!channel && !channel.isDm && channel.can_manage_messages;
  const canPin = () => !!channel && (channel.isDm || !!channel.can_pin);
  const TEXT_KINDS = [0, 1, 2, 3, 5, 10, 11, 12, 13];
  /** Steht der Text gerade hinter dem Anruf? Dann nichts als gelesen markieren. */
  const textHidden = () => el.classList.contains('call-only');
  let pinsPanel = null;
  let holdNewerUntil = 0;
  let lastScrollTop = 0;
  const isOwn = (m) => !!(m.author && store.me && m.author.id === store.me.id);
  const myName = () => (store.me ? store.me.global_name || store.me.username : t('common.me'));

  // ---------------------------------------------------- Kanal öffnen
  function showEmpty(text) {
    saveDraft();
    channelId = null;
    channel = null;
    mainEl.hidden = true;
    renderCall();
    head.hidden = true;
    listWrap.hidden = true;
    composerEl.hidden = true;
    emptyEl.hidden = false;
    emptyText.textContent = text || t('chat.pickChannel');
    clear(inner);
    nodes.clear();
  }

  function open(cid) {
    const c = store.channel(cid);
    if (!c) return Promise.resolve();
    if (cid === channelId) {
      channel = c;
      renderHeader();
      return Promise.resolve();
    }
    saveDraft();
    stopRecording();
    stopPlayback();
    trimPrevious();
    ac.close();
    exitCommand();
    channelId = cid;
    channel = c;
    mode = null;
    files = [];
    stick = true;
    revealed = new Set();
    nodeCache = new WeakMap();
    nodes.clear();
    newPill.hidden = true;
    unreadMark = null;
    holdAck = null;
    unreadBar.hidden = true;
    if (c.unread || c.mentions) {
      // Lesestand vor dem Gelesen-Markieren holen (für die Linie „Neue Nachrichten“)
      api.readMarker(cid).then((id) => {
        if (channelId !== cid || !id || unreadMark) return;
        unreadMark = { cid, id, placed: false, acked: false };
        if (store.channelState(cid).loaded) {
          renderAll();
          placeAtMarker();
        }
      }).catch(() => {});
    }
    head.hidden = false;
    listWrap.hidden = false;
    composerEl.hidden = false;
    mainEl.hidden = false;
    emptyEl.hidden = true;
    callView.show(channel);
    renderCall();
    renderHeader();
    const draft = getDraft(cid);
    textarea.value = draft ? draft.text : '';
    if (draft) tokens.set(cid, new Map(draft.tokens));
    renderComposer();
    renderTyping();
    if (renderGate()) {
      clear(inner);
      return Promise.resolve();
    }
    if (!isTouch() && !textHidden()) focusComposer();
    const st = store.channelState(cid);
    if (st.hasNewer) resetState(st);
    presentPill.hidden = true;
    if (st.loaded) {
      renderAll();
      scrollToBottom();
      maybeAck();
      return st.stale ? refreshLatest(cid) : Promise.resolve();
    }
    inner.replaceChildren(h('div.loading-row', null, h('span.spinner')));
    return loadInitial(cid);
  }

  // ------------------------------------------------------ Altersabfrage
  const isAdult = (c) => !c.isDm && (c.nsfw || (!!c.thread && !!(store.channel(c.parent_id) || {}).nsfw));

  /** Altersbeschränkter Kanal: erst fragen (einmal je Server). true = noch gesperrt */
  function renderGate() {
    const closed = !!channel && isAdult(channel) && !(store.settings.nsfwGuilds || []).includes(channel.guildId);
    gateEl.hidden = !closed;
    gateEl.parentElement.classList.toggle('gated', closed);
    if (!closed) return false;
    const { guildId: gid, id } = channel;
    const allowed = store.account.nsfw_allowed !== false;
    gateEl.replaceChildren(icon('warn'), h('h2', { text: t('nsfw.title') }), h('p', { text: t(allowed ? 'nsfw.text' : 'nsfw.refused') }),
      h('div.nsfw-actions', null,
        h('button.btn', { type: 'button', text: t('common.back'), onClick: () => app.leaveChannel() }),
        allowed ? h('button.btn.primary', { type: 'button', text: t('nsfw.enter'), onClick: () => {
          emit('patch-settings', { nsfwGuilds: [...new Set([...(store.settings.nsfwGuilds || []), gid])] });
          renderGate();
          if (channelId === id) loadInitial(id);
        } }) : null));
    return true;
  }

  /** Ausschnitt vergessen – der Kanal lädt beim nächsten Öffnen die neuesten Nachrichten. */
  function resetState(st) {
    st.list = [];
    st.loaded = false;
    st.hasMore = true;
    st.hasNewer = false;
    st.stale = false;
  }

  function trimPrevious() {
    if (!channelId) return;
    const st = store.messages.get(channelId);
    if (st && st.hasNewer) {
      resetState(st);
      return;
    }
    if (st && st.list.length > 100) {
      st.list.splice(0, st.list.length - 100);
      st.hasMore = true;
    }
  }

  async function loadInitial(cid) {
    const st = store.channelState(cid);
    if (st.loading) return;
    st.loading = true;
    try {
      const batch = (await api.fetchMessages(cid)).reverse();
      st.list = mergeLists(st.list, batch);
      st.hasMore = batch.length >= PAGE;
      st.loaded = true;
      st.stale = false;
    } catch (err) {
      if (cid === channelId) {
        inner.replaceChildren(h('div.loading-row', null,
          h('p', { text: t('chat.loadFailed', { error: errorText(err) }) }),
          h('button.btn', { type: 'button', text: t('common.retry'), onClick: () => loadInitial(cid) })));
      }
      return;
    } finally {
      st.loading = false;
    }
    if (cid !== channelId) return;
    renderAll();
    scrollToBottom();
    placeAtMarker();
    fillViewport();
    maybeAck();
  }

  async function loadOlder() {
    const cid = channelId;
    if (!cid) return;
    const st = store.channelState(cid);
    if (!st.loaded || st.loading || !st.hasMore) return;
    const oldest = st.list.find((m) => !m.pending && !m.failed);
    if (!oldest) return;
    st.loading = true;
    const loader = inner.querySelector('.older');
    if (loader) loader.replaceChildren(h('span.spinner'));
    let batch;
    try {
      batch = (await api.fetchMessages(cid, { before: oldest.id })).reverse();
    } catch (err) {
      toast(t('chat.loadOlderFailed', { error: errorText(err) }), 'error');
      if (loader) loader.replaceChildren();
      return;
    } finally {
      st.loading = false;
    }
    st.hasMore = batch.length >= PAGE;
    st.list = mergeLists(batch, st.list);
    if (cid !== channelId) return;
    renderAll();
    fillViewport();
  }

  /** Nach einer Unterbrechung: neueste Nachrichten nachladen und zusammenführen. */
  async function refreshLatest(cid) {
    const st = store.channelState(cid);
    if (st.loading) return;
    if (st.hasNewer) {
      st.stale = false;
      return;
    }
    st.loading = true;
    try {
      const batch = (await api.fetchMessages(cid)).reverse();
      const known = st.list.filter((m) => !m.pending && !m.failed);
      const newest = known.length ? known[known.length - 1].id : null;
      const overlaps = !newest || batch.length < PAGE || (batch.length && compareIds(batch[0].id, newest) <= 0);
      if (overlaps) {
        st.list = mergeLists(st.list, batch);
      } else {
        st.list = mergeLists(st.list.filter((m) => m.pending || m.failed), batch);
        st.hasMore = true;
      }
      st.stale = false;
    } catch {
      return;
    } finally {
      st.loading = false;
    }
    if (cid === channelId) {
      renderAll();
      maybeAck();
    }
  }

  function fillViewport() {
    if (!channelId) return;
    const st = store.channelState(channelId);
    if (st.hasMore && !st.loading && scroller.scrollHeight <= scroller.clientHeight + 200) loadOlder();
  }

  // ------------------------------------------------------------- Kopfzeile
  /** Anruf im Kanal: Kacheln zeigen und Platz aufteilen. */
  function renderCall() {
    const shown = channel ? callView.update() : (callView.show(null), false);
    const withText = !shown || callView.chatVisible();
    el.classList.toggle('has-call', shown);
    el.classList.toggle('call-only', shown && !withText);
    el.classList.toggle('call-voice', shown && !!channel && !channel.isDm);
    callStrip.render(channelId);
    const first = channel && channel.isDm ? channel.recipients[0] : null;
    const callable = !!first && !channel.request && !(channel.kind === 1 && first.bot) && !isIn(channel.id);
    callBtn.hidden = !callable;
    videoBtn.hidden = !callable || !canSendCamera();
  }

  function renderHeader() {
    clear(titleEl);
    topicEl.textContent = '';
    topicEl.hidden = true;
    if (!channel) return;
    const textual = channel.isDm || TEXT_KINDS.includes(channel.kind);
    searchBtn.hidden = !textual;
    pinsBtn.hidden = !textual;
    threadsBtn.hidden = channel.isDm || !(channel.kind === 0 || channel.kind === 5) || !app.openThreads;
    joinBtn.hidden = !channel.thread;
    moreBtn.hidden = !channel.thread;
    if (channel.thread) {
      const label = t(channel.thread.joined ? 'threads.leave' : 'threads.join');
      joinBtn.replaceChildren(icon(channel.thread.joined ? 'logout' : 'join'), h('span', { text: label }));
      joinBtn.title = label;
      joinBtn.setAttribute('aria-label', label);
    }
    if (channel.isDm) {
      const first = channel.recipients[0];
      titleEl.append(
        channel.kind === 3
          ? avatarEl(groupIconUrl(channel, 32), channel.name, channel.id)
          : avatarEl(userAvatarUrl(first, 32), channel.name, first ? first.id : channel.id),
        h('span', { text: channel.name }));
      if (channel.kind === 3) {
        topicEl.textContent = tn('sidebar.members', channel.recipients.length + 1);
        topicEl.hidden = false;
      }
    } else if (channel.thread) {
      // Thread: Kopf zeigt den Kanal bzw. das Forum, zu dem er gehört
      titleEl.append(channelIcon(channel.kind), h('span', { text: channel.name }));
      const parent = store.channel(channel.parent_id);
      if (parent) {
        topicEl.textContent = t('threads.inChannel', { name: parent.name });
        topicEl.title = t('threads.backTo', { name: parent.name });
        topicEl.hidden = false;
      }
    } else {
      titleEl.append(channelIcon(channel.kind), h('span', { text: channel.name }));
      topicEl.title = t('chat.showTopic');
      if (channel.topic) {
        topicEl.textContent = plainPreview(channel.topic, markdownContext({}), 300);
        topicEl.hidden = false;
      }
    }
  }

  function showTopic() {
    if (channel && channel.thread) {
      app.openChannel(channel.parent_id);
      return;
    }
    if (!channel || !channel.topic) return;
    modal({
      title: `#${channel.name}`,
      body: () => h('div.content', null, renderMarkdown(channel.topic, markdownContext({}, { openChannel: app.openChannel }))),
    });
  }

  function setStatus(next) {
    const prev = status ? status.state : null;
    status = next;
    const s = next.state;
    const show = s === 'reconnecting' || s === 'offline' || (s === 'connecting' && !!next.detail);
    banner.hidden = !show;
    banner.classList.toggle('offline', s === 'offline');
    if (show) {
      const detail = next.detail;
      const text = s === 'offline'
        ? (detail ? t('status.offlineDetail', { detail }) : t('status.offline'))
        : s === 'reconnecting'
          ? (detail ? t('status.reconnectingBannerDetail', { detail }) : t('status.reconnectingBanner'))
          : t('status.connectingDetail', { detail });
      banner.replaceChildren(icon(s === 'offline' ? 'warn' : 'wifi'), h('span', { text }));
    }
    if ((prev === 'reconnecting' || prev === 'offline') && s === 'connected') {
      for (const st of store.messages.values()) st.stale = true;
      if (channelId && store.channelState(channelId).loaded) refreshLatest(channelId);
    }
  }

  /** Nach rf:channels / rf:snapshot: Rechte und Namen aktualisieren. */
  function refreshChannel() {
    if (!channelId) return;
    const c = store.channel(channelId);
    if (!c) return;
    const changed = !channel || c.can_send !== channel.can_send || c.can_attach !== channel.can_attach
      || c.can_voice_message !== channel.can_voice_message || c.can_react !== channel.can_react || c.can_manage_messages !== channel.can_manage_messages || c.can_poll !== channel.can_poll
      || (!!c.thread && !!channel.thread && c.thread.archived !== channel.thread.archived)
      || !!c.request !== !!channel.request
      || (!c.isDm && !!(store.guild(c.guildId) || {}).pending !== !!composerEl.querySelector('.pending-bar'));
    const gate = !channel || c.nsfw !== channel.nsfw;
    channel = c;
    callView.show(channel);
    renderCall();
    renderHeader();
    if (gate && !gateEl.hidden !== renderGate()) {
      if (gateEl.hidden) loadInitial(channelId);
      else clear(inner);
    }
    if (changed) {
      renderComposer();
      nodeCache = new WeakMap();
      renderAll();
    }
  }

  // ---------------------------------------------------------- Nachrichten
  function opts(grouped) {
    return {
      guildId: guildId(),
      grouped,
      canReact: canReact(),
      openChannel: (id) => app.openChannel(id),
      onReact: (m, emoji, add) => react(m, emoji, add),
      onVote: (m, answerIds) => vote(m, answerIds),
      onJumpTo: (id, cid) => jumpTo(id, cid),
      onCancelUpload: (m) => { m.cancelled = true; api.cancelUpload(m.nonce).catch(() => {}); },
      onRetry: (m) => retry(m),
      onDiscard: (m) => discard(m),
      onOpenThread: app.openThread ? (id) => app.openThread(id) : null,
      onComponent: (m, c, values) => interactions.clickComponent(m, c, values),
      componentState: (id) => interactions.messageState(id),
      pickSources,
      onDismiss: (m) => onMessageDelete(m.channel_id, [m.id]),
      translation: translationOf,
      onReactors: (m, emoji) => showReactions(m, { guildId: guildId(), emoji, onOpenDm: (id) => app.openDm(id), canManage: !!(channel && channel.can_manage_messages) }),
    };
  }

  function buildNode(m, prev) {
    const grouped = !!prev && canGroup(prev, m);
    const cached = nodeCache.get(m);
    if (cached && cached.grouped === grouped) return cached.node;
    const node = renderMessage(m, opts(grouped));
    nodeCache.set(m, { node, grouped });
    return node;
  }

  function chatStart() {
    const c = channel;
    if (!c) return h('div');
    if (c.isDm) {
      const first = c.recipients[0];
      return h('div.chat-start', null,
        c.kind === 3 ? avatarEl(groupIconUrl(c, 128), c.name, c.id) : avatarEl(userAvatarUrl(first, 128), c.name, first ? first.id : c.id),
        h('h2', { text: c.name }),
        h('p', { text: c.kind === 3 ? t('chat.groupStart') : t('chat.dmStart', { name: c.name }) }));
    }
    if (c.thread) {
      const parent = store.channel(c.parent_id);
      return h('div.chat-start', null,
        h('div.big', null, channelIcon(c.kind)),
        h('h2', { text: c.name }),
        h('p', { text: parent ? t('threads.start', { name: parent.name }) : t('threads.startPlain') }));
    }
    return h('div.chat-start', null,
      h('div.big', null, channelIcon(c.kind)),
      h('h2', { text: t('chat.welcome', { name: c.name }) }),
      h('p', { text: t('chat.channelStart', { name: c.name }) }));
  }

  function renderAll() {
    if (!channelId) return;
    const st = store.channelState(channelId);
    const anchor = stick ? null : captureAnchor();
    const frag = document.createDocumentFragment();
    frag.append(st.hasMore ? h('div.loading-row.older', null, st.loading ? h('span.spinner') : null) : chatStart());
    nodes.clear();
    let prev = null;
    const mark = unreadMark && unreadMark.cid === channelId ? unreadMark.id : null;
    let marked = false;
    const hiddenPeople = hiddenAuthors();
    let run = null;
    let last = null;
    for (const m of st.list) {
      const date = messageDate(m);
      if (!last || !isSameDay(last, date)) {
        frag.append(h('div.day-divider', { text: formatDay(date) }));
        run = null;
      }
      // Erst ab dem Zuletzt-Gelesenen (fängt der Ausschnitt später an, zeigt die Leiste oben den Weg)
      if (mark && !marked && !m.pending && !m.failed && compareIds(m.id, mark) > 0) {
        marked = true;
        run = null;
        if (last || !st.hasMore) frag.append(h('div.unread-divider', { role: 'separator', 'aria-label': t('chat.newMessages') }, h('span', { text: t('chat.unreadDivider') })));
      }
      last = date;
      if (m.author && hiddenPeople.has(m.author.id) && !revealed.has(m.id)) {
        // Blockiert oder ignoriert: aufeinanderfolgende Nachrichten zu einer Zeile zusammenfassen
        if (!run) run = hiddenRun(frag);
        run.add(m.id);
        prev = null;
        continue;
      }
      run = null;
      const node = buildNode(m, prev);
      nodes.set(m.id, node);
      frag.append(node);
      prev = m;
    }
    inner.replaceChildren(frag);
    if (stick) scrollToBottom();
    else if (anchor) restoreAnchor(anchor);
    updateUnreadBar();
  }

  /** Blockierte und ignorierte Personen */
  const hiddenAuthors = () => new Set(store.friends.filter((f) => f.kind === 2 || f.ignored).map((f) => f.user.id));

  /** Zeile „3 ausgeblendete Nachrichten“; ein Klick zeigt sie. */
  function hiddenRun(frag) {
    const ids = [];
    const btn = h('button.hidden-run', { type: 'button', onClick: () => { ids.forEach((id) => revealed.add(id)); renderAll(); } });
    frag.append(btn);
    return {
      add(id) {
        ids.push(id);
        btn.replaceChildren(icon('eyeOff'), h('span', { text: tn('chat.hiddenMessages', ids.length) }), h('b', { text: t('chat.showHidden') }));
      },
    };
  }

  // ------------------------------------------------------- Neue Nachrichten
  /** Beim ersten Anzeigen: Ist mehr Neues da, als auf den Bildschirm passt, oben an der Linie beginnen. */
  function placeAtMarker() {
    if (!unreadMark || unreadMark.placed || unreadMark.cid !== channelId) return;
    unreadMark.placed = true;
    const line = inner.querySelector('.unread-divider');
    if (line) {
      const top = line.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      if (top < 0) {
        stick = false;
        scroller.scrollTop += top - 8;
      }
    }
    updateUnreadBar();
  }

  function updateUnreadBar() {
    const mark = unreadMark && unreadMark.cid === channelId && !unreadMark.acked ? unreadMark : null;
    let show = false;
    if (mark) {
      const line = inner.querySelector('.unread-divider');
      const st = store.channelState(channelId);
      const after = st.list.some((m) => !m.pending && compareIds(m.id, mark.id) > 0);
      show = line ? line.getBoundingClientRect().bottom < scroller.getBoundingClientRect().top + 4 : after;
    }
    if (show) {
      const date = snowflakeDate(mark.id);
      const time = isSameDay(date, new Date()) ? formatClock(date) : formatTimestamp(date, 'f');
      unreadText.textContent = t('chat.unreadSince', { time });
    }
    unreadBar.hidden = !show;
  }

  /** Zur Linie springen; liegt sie vor dem Geladenen, die Nachrichten danach holen. */
  async function jumpToUnread() {
    const cid = channelId;
    const mark = unreadMark;
    if (!cid || !mark) return;
    const line = inner.querySelector('.unread-divider');
    if (line) {
      stick = false;
      line.scrollIntoView({ block: 'start', behavior: 'smooth' });
      return;
    }
    const st = store.channelState(cid);
    let batch;
    try {
      batch = await api.fetchMessages(cid, { after: mark.id });
    } catch (err) {
      toast(t('search.jumpFailed', { error: errorText(err) }), 'error');
      return;
    }
    if (cid !== channelId || !batch.length) return;
    batch.sort((a, b) => compareIds(a.id, b.id));
    if (batch.length < PAGE) {
      st.list = mergeLists(st.list, batch);
    } else {
      st.list = batch;
      st.hasNewer = true;
    }
    st.hasMore = true;
    st.loaded = true;
    stick = false;
    holdNewerUntil = Date.now() + 1000;
    renderAll();
    presentPill.hidden = !st.hasNewer;
    const fresh = inner.querySelector('.unread-divider');
    if (fresh) fresh.scrollIntoView({ block: 'start' });
    updateUnreadBar();
    setTimeout(() => maybeLoadNewer(), 1100);
  }

  function lastReadable(list) {
    for (let i = list.length - 1; i >= 0; i--) {
      if (!list[i].pending && !list[i].failed && !(list[i].flags & EPHEMERAL)) return list[i];
    }
    return null;
  }

  /** „Als gelesen markieren“ in der Leiste. */
  function markChannelRead() {
    const cid = channelId;
    if (!cid) return;
    holdAck = null;
    if (unreadMark) unreadMark.acked = true;
    unreadBar.hidden = true;
    const st = store.channelState(cid);
    if (st.hasNewer) {
      api.markRead({ channelId: cid }).catch((err) => toast(errorText(err), 'error'));
      return;
    }
    const last = lastReadable(st.list);
    if (!last) return;
    lastAcked.set(cid, last.id);
    api.ack(cid, last.id).catch(() => lastAcked.delete(cid));
  }

  /** Ab dieser Nachricht ungelesen (wie Alt+Klick im offiziellen Client). */
  async function markUnreadFrom(m) {
    const cid = m.channel_id;
    const st = store.channelState(cid);
    const i = st.list.indexOf(m);
    if (i === -1 || m.pending || m.failed) return;
    // Erwähnungen ab hier zählen – Discord rechnet sie dabei nicht selbst nach
    const mentions = st.list.slice(i).filter((x) => x.rf_mentions_me && !isOwn(x)).length;
    // Schon vorher anhalten: Discords Bestätigung löst sonst gleich wieder „gelesen“ aus
    if (cid === channelId) holdAck = cid;
    try {
      await api.markUnread(cid, m.id, mentions);
    } catch (err) {
      if (holdAck === cid) holdAck = null;
      toast(errorText(err), 'error');
      return;
    }
    lastAcked.delete(cid);
    if (cid !== channelId) return;
    holdAck = cid;
    unreadMark = { cid, id: (BigInt(m.id) - 1n).toString(), placed: true, acked: false };
    renderAll();
  }

  function appendLast(m) {
    if (m.author && hiddenAuthors().has(m.author.id)) {
      renderAll();
      return;
    }
    const st = store.channelState(channelId);
    const prev = st.list.length > 1 ? st.list[st.list.length - 2] : null;
    const date = messageDate(m);
    if (!prev || !isSameDay(messageDate(prev), date)) inner.append(h('div.day-divider', { text: formatDay(date) }));
    const node = buildNode(m, prev);
    nodes.set(m.id, node);
    inner.append(node);
    if (stick) scrollToBottom();
  }

  function rerender(m) {
    const old = nodes.get(m.id);
    if (!old) return;
    const st = store.channelState(channelId);
    const i = st.list.indexOf(m);
    if (i === -1) return;
    const anchor = stick ? null : captureAnchor();
    nodeCache.delete(m);
    const node = buildNode(m, i > 0 ? st.list[i - 1] : null);
    if (toolbar.parentNode === old) node.append(toolbar);
    old.replaceWith(node);
    nodes.set(m.id, node);
    if (stick) scrollToBottom();
    else if (anchor) restoreAnchor(anchor);
  }

  function captureAnchor() {
    const top = scroller.getBoundingClientRect().top;
    for (const [id, node] of nodes) {
      const r = node.getBoundingClientRect();
      if (r.bottom > top) return { id, offset: r.top - top };
    }
    return null;
  }

  function restoreAnchor(a) {
    const node = nodes.get(a.id);
    if (!node) return;
    const top = scroller.getBoundingClientRect().top;
    scroller.scrollTop += node.getBoundingClientRect().top - top - a.offset;
  }

  function scrollToBottom() {
    scroller.scrollTop = scroller.scrollHeight;
  }

  function findMessage(id) {
    if (!channelId) return null;
    return store.channelState(channelId).list.find((m) => m.id === id) || null;
  }

  function trimIfNeeded(cid) {
    const st = store.channelState(cid);
    if (st.list.length <= MAX_MESSAGES + 50) return;
    if (cid === channelId && !stick) return;
    st.list.splice(0, st.list.length - MAX_MESSAGES);
    st.hasMore = true;
    if (cid === channelId) renderAll();
  }

  // ----------------------------------------------------- Gateway-Ereignisse
  function onMessageCreate(m) {
    const cid = m.channel_id;
    const typing = store.typing.get(cid);
    if (typing && m.author && typing.delete(m.author.id) && cid === channelId) renderTyping();

    const st = store.messages.get(cid);
    if (!st || (!st.loaded && !st.loading)) return;
    // Ältere Nachrichten angezeigt: Neues kommt beim Sprung zur Gegenwart
    if (st.hasNewer) return;
    if (m.nonce) {
      const local = st.list.find((x) => x.pending && String(x.nonce) === String(m.nonce));
      if (local) {
        replaceLocal(cid, local, m);
        return;
      }
    }
    if (st.list.some((x) => x.id === m.id)) return;
    const index = insertSorted(st.list, m);
    if (cid !== channelId || !st.loaded) return;
    if (index === st.list.length - 1) appendLast(m);
    else renderAll();
    if (!stick && !isOwn(m)) newPill.hidden = false;
    trimIfNeeded(cid);
    maybeAck();
  }

  function replaceLocal(cid, local, real) {
    const st = store.channelState(cid);
    const i = st.list.indexOf(local);
    if (i === -1) return;
    if (st.list.some((x) => x !== local && x.id === real.id)) st.list.splice(i, 1);
    else st.list[i] = real;
    st.list.sort((a, b) => compareIds(a.id, b.id));
    if (cid !== channelId) return;
    const old = nodes.get(local.id);
    if (old && st.list[i] === real) {
      nodes.delete(local.id);
      nodes.set(real.id, old);
      rerender(real);
    } else {
      renderAll();
    }
  }

  function onMessageUpdate(u) {
    const st = store.messages.get(u.channel_id);
    if (!st) return;
    const m = st.list.find((x) => x.id === u.id);
    if (!m) return;
    Object.assign(m, u);
    nodeCache.delete(m);
    if (u.channel_id === channelId) rerender(m);
  }

  function onMessageDelete(cid, ids) {
    const st = store.messages.get(cid);
    if (!st) return;
    const gone = new Set(ids);
    ids.forEach(hideTranslation);
    const before = st.list.length;
    st.list = st.list.filter((m) => !gone.has(m.id));
    if (mode && gone.has(mode.message.id)) cancelMode();
    if (st.list.length !== before && cid === channelId) renderAll();
  }

  function sameEmoji(a, b) {
    return a.id ? a.id === b.id : !b.id && a.name === b.name;
  }

  function onReaction({ channel_id: cid, message_id: mid, emoji, add, me }) {
    const st = store.messages.get(cid);
    const m = st && st.list.find((x) => x.id === mid);
    if (!m || !emoji) return;
    m.reactions = m.reactions || [];
    let r = m.reactions.find((x) => x.emoji && sameEmoji(x.emoji, emoji));
    if (add) {
      if (!r) {
        r = { emoji, count: 0, me: false };
        m.reactions.push(r);
      }
      if (me && r.me) return;
      r.count += 1;
      if (me) r.me = true;
    } else {
      if (!r || (me && !r.me)) return;
      r.count = Math.max(0, r.count - 1);
      if (me) r.me = false;
      if (!r.count) m.reactions = m.reactions.filter((x) => x !== r);
    }
    nodeCache.delete(m);
    if (cid === channelId) rerender(m);
  }

  // ------------------------------------------------------------- Umfragen

  /** Zählt eine Stimme; false, wenn sie schon gezählt ist (eigene Stimme kommt zweimal an). */
  function applyVote(m, answerId, add, me) {
    const p = m.poll;
    p.results = p.results || { is_finalized: false, answer_counts: [] };
    p.results.answer_counts = p.results.answer_counts || [];
    let c = p.results.answer_counts.find((x) => Number(x.id) === answerId);
    if (add) {
      if (!c) {
        c = { id: answerId, count: 0, me_voted: false };
        p.results.answer_counts.push(c);
      }
      if (me && c.me_voted) return false;
      c.count += 1;
      if (me) c.me_voted = true;
    } else {
      if (!c || (me && !c.me_voted)) return false;
      c.count = Math.max(0, c.count - 1);
      if (me) c.me_voted = false;
    }
    return true;
  }

  async function vote(m, answerIds) {
    try {
      await api.votePoll(m.channel_id, m.id, answerIds);
    } catch (err) {
      toast(t('chat.voteFailed', { error: errorText(err) }), 'error');
      throw err;
    }
    // Sofort anzeigen; die Bestätigung über das Gateway wird dann nicht doppelt gezählt
    const before = (m.poll.results && m.poll.results.answer_counts || []).filter((c) => c.me_voted).map((c) => Number(c.id));
    for (const id of before) if (!answerIds.includes(id)) applyVote(m, id, false, true);
    for (const id of answerIds) if (!before.includes(id)) applyVote(m, id, true, true);
    nodeCache.delete(m);
    if (m.channel_id === channelId) rerender(m);
  }

  function onPollVote({ channel_id: cid, message_id: mid, answer_id: aid, add, me }) {
    const st = store.messages.get(cid);
    const m = st && st.list.find((x) => x.id === mid);
    if (!m || !m.poll || !Number.isInteger(Number(aid))) return;
    if (!applyVote(m, Number(aid), add, me)) return;
    nodeCache.delete(m);
    if (cid === channelId) rerender(m);
  }

  function onReactionClear(d) {
    const st = store.messages.get(d.channel_id);
    const m = st && st.list.find((x) => x.id === d.message_id);
    if (!m) return;
    m.reactions = d.emoji ? (m.reactions || []).filter((r) => !(r.emoji && sameEmoji(r.emoji, d.emoji))) : [];
    nodeCache.delete(m);
    if (d.channel_id === channelId) rerender(m);
  }

  function onMembers(gid, members) {
    let map = store.members.get(gid);
    if (!map) {
      map = new Map();
      store.members.set(gid, map);
    }
    for (const mem of members) map.set(mem.user_id, mem);
    if (guildId() !== gid) return;
    ac.refresh('@');
    for (const mem of members) {
      if (!/^\d{1,20}$/.test(mem.user_id)) continue;
      for (const a of inner.querySelectorAll(`.author[data-uid="${mem.user_id}"]`)) {
        a.textContent = mem.name;
        a.style.color = mem.color ? roleText(mem.color) : '';
      }
    }
  }

  function onTyping({ channel_id: cid, user_id: uid, name }) {
    let map = store.typing.get(cid);
    if (!map) {
      map = new Map();
      store.typing.set(cid, map);
    }
    map.set(uid, { name, until: Date.now() + TYPING_MS });
    if (cid === channelId) renderTyping();
    if (!typingTimer) {
      typingTimer = setInterval(() => {
        const now = Date.now();
        let any = false;
        for (const [c, m] of store.typing) {
          for (const [u, t] of m) if (t.until <= now) m.delete(u);
          if (m.size) any = true;
          else store.typing.delete(c);
        }
        renderTyping();
        if (!any) {
          clearInterval(typingTimer);
          typingTimer = null;
        }
      }, 1000);
    }
  }

  function renderTyping() {
    const map = channelId ? store.typing.get(channelId) : null;
    const names = map ? [...map.values()].map((x) => x.name) : [];
    if (!names.length) {
      clear(typingEl);
      return;
    }
    let text;
    if (names.length === 1) text = t('typing.one', { a: names[0] });
    else if (names.length === 2) text = t('typing.two', { a: names[0], b: names[1] });
    else if (names.length === 3) text = t('typing.three', { a: names[0], b: names[1], c: names[2] });
    else text = t('typing.many');
    typingEl.replaceChildren(h('span.dots', null, h('i'), h('i'), h('i')), h('span', { text }));
  }

  // --------------------------------------------------------- Gelesen-Status
  const ackSoon = debounce(() => {
    const cid = channelId;
    if (!cid || !stick || document.hidden || !app.isFocused() || holdAck === cid) return;
    const c = store.channel(cid);
    if (!c || (!c.unread && !c.mentions)) return;
    const list = store.channelState(cid).list;
    let last = null;
    for (let i = list.length - 1; i >= 0; i--) {
      // Nur-für-mich-Antworten von Apps gibt es auf Discords Servern nicht
      if (!list[i].pending && !list[i].failed && !(list[i].flags & EPHEMERAL)) {
        last = list[i];
        break;
      }
    }
    if (!last || lastAcked.get(cid) === last.id) return;
    lastAcked.set(cid, last.id);
    if (unreadMark && unreadMark.cid === cid) {
      unreadMark.acked = true;
      unreadBar.hidden = true;
    }
    api.ack(cid, last.id).catch(() => lastAcked.delete(cid));
  }, 700);

  function maybeAck() {
    if (channelId && !textHidden() && stick && !store.channelState(channelId).hasNewer) ackSoon();
  }

  // -------------------------------------------------------------- Aktionen
  async function react(m, emoji, add) {
    const key = emoji.id ? `${emoji.name}:${emoji.id}` : emoji.name;
    try {
      await api.setReaction(m.channel_id, m.id, key, add);
    } catch (err) {
      toast(errorText(err), 'error');
    }
  }

  function hasMyReaction(m, emoji) {
    return (m.reactions || []).some((r) => r.me && r.emoji
      && (emoji.id ? r.emoji.id === emoji.id : !r.emoji.id && r.emoji.name === emoji.name));
  }

  /** Emoji-Auswahl für eine Reaktion; ein schon gesetztes Emoji wird wieder entfernt. */
  function reactionPicker(m, anchor) {
    const node = nodes.get(m.id);
    if (node) node.classList.add('menu-open');
    openEmojiPicker({
      anchor,
      guildId: guildId(),
      label: t('chat.addReaction'),
      onPick: (e) => {
        const emoji = e.id ? { id: e.id, name: e.name, animated: e.animated } : { name: e.char };
        react(m, emoji, !hasMyReaction(m, emoji));
      },
      onClose: () => { if (node) node.classList.remove('menu-open'); },
    });
  }

  /** Emoji ins Eingabefeld: Unicode direkt, Server-Emoji als „:name:“ (gesendet als <:name:id>). */
  function composerEmoji() {
    if (!canSend()) return;
    openEmojiPicker({
      anchor: emojiBtn,
      guildId: guildId(),
      onPick: (e) => {
        if (e.id) {
          const text = `:${e.name}:`;
          addToken(text, { wire: `<${e.animated ? 'a' : ''}:${e.name}:${e.id}>` });
          insertAtCursor(`${text} `);
        } else {
          insertAtCursor(e.char, { pad: false });
        }
      },
    });
  }

  function messageLink(m) {
    return `https://discord.com/channels/${guildId() || '@me'}/${m.channel_id}/${m.id}`;
  }

  function openMenu(m, anchor) {
    const node = nodes.get(m.id);
    const items = [];
    if (m.failed) {
      items.push({ label: t('messages.retry'), icon: 'send', action: () => retry(m) });
      items.push({ label: t('messages.discard'), icon: 'trash', danger: true, action: () => discard(m) });
    } else if (!m.pending) {
      if (canReact() && !isSystem(m)) items.push({ label: t('chat.addReaction'), icon: 'smile', action: () => reactionPicker(m, anchor) });
      if (canSend() && !isSystem(m)) items.push({ label: t('chat.reply'), icon: 'reply', action: () => startReply(m) });
      if (canEdit(m)) items.push({ label: t('chat.edit'), icon: 'pencil', action: () => startEdit(m) });
      if ((m.reactions || []).length) items.push({ label: t('reactions.view'), icon: 'people', action: () => showReactions(m, { guildId: guildId(), onOpenDm: (id) => app.openDm(id), canManage: !!(channel && channel.can_manage_messages) }) });
      if (!(m.flags & EPHEMERAL)) {
        items.push({ label: t('chat.markUnread'), icon: 'eye', action: () => markUnreadFrom(m) });
        if (!isSystem(m)) {
          items.push({ label: t(savedState(m.id) === undefined ? 'saved.add' : 'saved.remove'), icon: 'bookmark', action: () => toggleSaved(m) });
          items.push({ label: t(savedState(m.id) ? 'saved.change' : 'saved.remind'), icon: 'clock', action: () => remindMenu(m, anchor) });
        }
      }
      if (isTranslated(m)) items.push({ label: t('translate.hide'), icon: 'translate', action: () => hideTranslation(m.id) });
      else if (!isSystem(m) && canTranslate(m)) items.push({ label: t('translate.action'), icon: 'translate', action: () => translate(m) });
      if (m.content) items.push({ label: t('chat.copyText'), icon: 'copy', action: async () => { if (await copyText(m.content)) toast(t('chat.textCopied')); } });
      items.push({ label: t('chat.copyLink'), icon: 'external', action: async () => { if (await copyText(messageLink(m))) toast(t('chat.linkCopied')); } });
      if (!isSystem(m) && !(m.flags & EPHEMERAL)) items.push({ label: t('forward.title'), icon: 'forward', action: () => forwardDialog(m) });
      if (canPin() && !isSystem(m)) {
        items.push({ label: t(m.pinned ? 'pins.unpin' : 'pins.pin'), icon: 'pin', action: () => setPinned(m, !m.pinned).catch(() => {}) });
      }
      if (channel && channel.kind === 5 && m.type === 0 && !(m.flags & CROSSPOSTED) && canSend() && (isOwn(m) || canManage())) {
        items.push({ label: t('announce.publish'), icon: 'megaphone', action: () => publish(m) });
      }
      if ((isOwn(m) || canManage()) && !isSystem(m) && ((m.embeds || []).length || (m.flags & NO_EMBEDS))) {
        items.push({ label: t(m.flags & NO_EMBEDS ? 'chat.showEmbeds' : 'chat.hideEmbeds'), icon: 'image', action: () => toggleEmbeds(m) });
      }
      if (canManage() && (m.reactions || []).length) items.push({ label: t('reactions.clear'), icon: 'x', action: () => clearReactions(m) });
      if (m.thread && m.thread.id && app.openThread) {
        items.push({ label: t('threads.open'), icon: 'thread', action: () => app.openThread(m.thread.id) });
      } else if (channel && channel.can_create_threads && !channel.thread && !isSystem(m) && app.createThread) {
        items.push({ label: t('threads.create'), icon: 'thread', action: () => app.createThread(channel, m) });
      }
      if (canUseCommands() && !isSystem(m) && !(m.flags & EPHEMERAL)) {
        // Noch nicht geladen: anzeigen, die Liste lädt dann
        const known = interactions.cachedIndex(channel);
        if (!known || contextCommands(known, 3).length) items.push({ label: t('apps.title'), icon: 'bot', action: () => appsMenu(m, anchor) });
      }
      if (store.settings.developerMode) items.push(copyIdItem(m.id));
      if (!isOwn(m) && !isSystem(m) && !(m.flags & EPHEMERAL) && !m.webhook_id) items.push({ label: t('report.message'), icon: 'flag', danger: true, action: () => report(m) });
      if ((isOwn(m) || canManage()) && !(m.flags & EPHEMERAL)) items.push({ label: t('common.delete'), icon: 'trash', danger: true, action: () => deleteMsg(m) });
    }
    if (!items.length) return;
    if (node) node.classList.add('menu-open');
    menu({
      anchor,
      items,
      quick: canReact() && !m.pending && !m.failed && !isSystem(m) ? QUICK_REACTIONS : null,
      onQuick: (em) => react(m, { name: em }, !hasMyReaction(m, { name: em })),
      onClose: () => { if (node) node.classList.remove('menu-open'); },
    });
  }

  function translate(m) {
    translateMessage(m, store.channelState(m.channel_id).list, { openChannel: app.openChannel, guildId: guildId() });
    rerender(m);
  }

  /** Bearbeiten geht nur bei eigenen Nachrichten mit Text – nicht bei Sprachnachrichten und Umfragen. */
  const canEdit = (m) => isOwn(m) && !isSystem(m) && !(m.flags & VOICE_MESSAGE) && !m.poll && !(m.message_snapshots || []).length;

  async function attempt(run, okText = null) {
    try {
      const r = await run();
      if (okText) toast(okText);
      return r;
    } catch (err) {
      toast(errorText(err), 'error');
      return null;
    }
  }

  const ids = (m) => ({ channel: m.channel_id, message: m.id });

  /** Ankündigung an alle Server schicken, die dem Kanal folgen. */
  async function publish(m) {
    const ok = await confirmDialog({ title: t('announce.publish'), text: t('announce.publishText'), confirmLabel: t('announce.publish') });
    if (ok) await attempt(() => api.request('crosspost', { ids: ids(m) }), t('announce.published'));
  }

  async function toggleEmbeds(m) {
    const updated = await attempt(() => api.request('messageFlags', { ids: ids(m), body: { flags: (m.flags || 0) ^ NO_EMBEDS } }));
    if (updated && updated.id) onMessageUpdate({ id: updated.id, channel_id: updated.channel_id, flags: updated.flags, embeds: updated.embeds || [] });
  }

  async function clearReactions(m) {
    const ok = await confirmDialog({ title: t('reactions.clear'), text: t('reactions.clearText'), confirmLabel: t('common.remove'), danger: true });
    if (ok) await attempt(() => api.request('clearReactions', { ids: ids(m) }));
  }

  function report(m) {
    reportDialog({
      kind: 'Message', title: t('report.message'), preview: m,
      ids: { channel_id: m.channel_id, message_id: m.id, ...(guildId() ? { guild_id: guildId() } : {}) },
      onBlock: () => blockUser(m.author),
    });
  }

  async function deleteMsg(m) {
    const ok = await confirmDialog({
      title: t('chat.deleteTitle'),
      text: t('chat.deleteConfirm'),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!ok) return false;
    try {
      await api.deleteMessage(m.channel_id, m.id);
      onMessageDelete(m.channel_id, [m.id]);
      return true;
    } catch (err) {
      toast(errorText(err), 'error');
      return false;
    }
  }

  /** Zu einer Nachricht springen – lädt bei Bedarf die Nachrichten um sie herum. */
  async function jumpTo(id, targetChannel = channelId) {
    if (targetChannel && targetChannel !== channelId) {
      await app.openChannel(targetChannel);
      if (channelId !== targetChannel) return;
    }
    const cid = channelId;
    if (!cid) return;
    revealed.add(id);
    if (!nodes.get(id) && store.channelState(cid).list.some((m) => m.id === id)) renderAll();
    if (!nodes.get(id)) {
      const st = store.channelState(cid);
      let batch;
      try {
        batch = await api.fetchMessages(cid, { around: id });
      } catch (err) {
        toast(t('search.jumpFailed', { error: errorText(err) }), 'error');
        return;
      }
      if (cid !== channelId) return;
      batch.sort((a, b) => compareIds(a.id, b.id));
      if (!batch.some((m) => m.id === id)) {
        toast(t('chat.messageGone'));
        return;
      }
      const loaded = st.list.filter((m) => !m.pending && !m.failed);
      // Überschneidet sich der Ausschnitt mit dem Geladenen, wird er einfach eingefügt
      const overlaps = loaded.length > 0
        && compareIds(batch[0].id, loaded[loaded.length - 1].id) <= 0
        && compareIds(batch[batch.length - 1].id, loaded[0].id) >= 0;
      if (overlaps) {
        st.list = mergeLists(batch, st.list);
      } else {
        st.list = batch;
        st.hasNewer = true;
      }
      st.hasMore = true;
      st.loaded = true;
      stick = false;
      // Während des Sprungs nichts nachladen (die Ansicht steht kurz am Ende des neuen Ausschnitts)
      holdNewerUntil = Date.now() + 1000;
      renderAll();
      presentPill.hidden = !st.hasNewer;
      const fresh = nodes.get(id);
      if (fresh) fresh.scrollIntoView({ block: 'center' });
      // steht die Nachricht nah am Ende des Ausschnitts, danach gleich Neueres holen
      setTimeout(() => maybeLoadNewer(), 1100);
    }
    const node = nodes.get(id);
    if (!node) return;
    stick = false;
    holdNewerUntil = Date.now() + 1000;
    node.scrollIntoView({ block: 'center', behavior: 'smooth' });
    node.classList.remove('highlight');
    void node.offsetWidth;
    node.classList.add('highlight');
  }

  /** Nach einem Sprung: neuere Nachrichten nachladen, bis die Gegenwart erreicht ist. */
  async function loadNewer() {
    const cid = channelId;
    if (!cid) return;
    const st = store.channelState(cid);
    if (!st.hasNewer || st.loading) return;
    const known = st.list.filter((m) => !m.pending && !m.failed);
    const newest = known[known.length - 1];
    if (!newest) return;
    st.loading = true;
    let batch;
    try {
      batch = await api.fetchMessages(cid, { after: newest.id });
    } catch (err) {
      toast(t('chat.loadOlderFailed', { error: errorText(err) }), 'error');
      return;
    } finally {
      st.loading = false;
    }
    if (cid !== channelId || !st.hasNewer) return;
    batch.sort((a, b) => compareIds(a.id, b.id));
    st.list = mergeLists(st.list, batch);
    if (batch.length < PAGE) {
      st.hasNewer = false;
      presentPill.hidden = true;
    }
    // oben kürzen, damit der Ausschnitt nicht unbegrenzt wächst
    if (st.list.length > MAX_MESSAGES + 50) {
      st.list.splice(0, st.list.length - MAX_MESSAGES);
      st.hasMore = true;
    }
    // Position halten (sonst lädt das Ende sofort den nächsten Schwung)
    stick = false;
    renderAll();
    if (!st.hasNewer) maybeAck();
  }

  async function jumpToPresent() {
    const cid = channelId;
    if (!cid) return;
    const st = store.channelState(cid);
    presentPill.hidden = true;
    newPill.hidden = true;
    stick = true;
    if (st.hasNewer) {
      resetState(st);
      inner.replaceChildren(h('div.loading-row', null, h('span.spinner')));
      await loadInitial(cid);
    } else {
      scrollToBottom();
      maybeAck();
    }
  }

  function maybeLoadNewer() {
    if (!channelId || Date.now() < holdNewerUntil || !store.channelState(channelId).hasNewer) return;
    const dist = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    if (dist < 400) loadNewer();
  }

  // ------------------------------------------------- Angepinnt und Suche
  async function setPinned(m, pinned) {
    try {
      await api.setPinned(m.channel_id, m.id, pinned);
    } catch (err) {
      toast(t(pinned ? 'pins.pinFailed' : 'pins.unpinFailed', { error: errorText(err) }), 'error');
      throw err;
    }
    m.pinned = pinned;
    nodeCache.delete(m);
    if (m.channel_id === channelId) rerender(m);
    toast(t(pinned ? 'pins.pinned' : 'pins.unpinned'));
  }

  function openPins() {
    if (!channel) return;
    if (pinsPanel && pinsPanel.isOpen()) {
      pinsPanel.close();
      return;
    }
    pinsPanel = showPins({
      channel,
      anchor: pinsBtn,
      canPin: canPin(),
      onJump: (m) => jumpTo(m.id, m.channel_id),
      onUnpin: (m) => setPinned(findMessage(m.id) || m, false),
    });
  }

  function onPinsUpdate({ channel_id: cid }) {
    if (pinsPanel && pinsPanel.isOpen() && pinsPanel.channelId === cid) pinsPanel.reload();
  }

  function openSearch() {
    if (!channel) return;
    showSearch({ channel, onJump: (m) => jumpTo(m.id, m.channel_id) });
  }

  // ------------------------------------------------------------- Eingabe
  function renderComposer() {
    composerEl.replaceChildren(typingEl);
    if (!channel) return;
    // Nachrichtenanfrage: erst annehmen oder ablehnen
    if (channel.isDm && channel.request) {
      exitCommand();
      composerEl.append(requestBar(channel));
      return;
    }
    // Serverregeln noch nicht akzeptiert: nur mitlesen
    const pendingGuild = !channel.isDm ? store.guild(channel.guildId) : null;
    if (pendingGuild && pendingGuild.pending) {
      exitCommand();
      composerEl.append(pendingBar(pendingGuild));
      return;
    }
    if (!canSend()) {
      exitCommand();
      const locked = channel.thread && channel.thread.locked;
      const news = channel.kind === 5;
      composerEl.append(h('div.composer-locked', null, icon(news ? 'megaphone' : 'lock'),
        h('span', { text: t(news ? 'announce.hint' : locked ? 'threads.locked' : channel.isDm ? 'chat.cannotSendDm' : 'chat.cannotSend') }),
        news ? h('button.btn.small', { type: 'button', text: t('announce.follow'), onClick: () => followDialog(channel) }) : null));
      return;
    }
    textarea.placeholder = channel.thread && channel.thread.archived
      ? t('threads.placeholderArchived', { name: channel.name })
      : t(channel.isDm ? 'chat.placeholderDm' : 'chat.placeholder', { name: channel.name });
    renderAttach();
    composerEl.append(box, counterEl);
    renderBar();
    renderFiles();
    updateSendState();
    requestAnimationFrame(autosize);
  }

  function renderBar() {
    if (!mode) {
      barEl.hidden = true;
      clear(barEl);
      return;
    }
    barEl.hidden = false;
    const close = h('button.icon-btn', { type: 'button', title: t('common.cancel'), 'aria-label': t('common.cancel'), onClick: () => cancelMode() }, icon('x'));
    if (mode.type === 'reply') {
      const target = mode;
      const ping = isOwn(target.message) ? null : h(`button.ping-toggle${target.ping ? '.on' : ''}`, {
        type: 'button', 'aria-pressed': String(target.ping), title: t(target.ping ? 'chat.pingOff' : 'chat.pingOn'), 'aria-label': t(target.ping ? 'chat.pingOff' : 'chat.pingOn'),
        onClick: () => { target.ping = !target.ping; renderBar(); focusComposer(); },
      }, icon(target.ping ? 'bell' : 'bellOff'));
      barEl.replaceChildren(...[icon('reply'), h('span', null, tNodes('chat.replyingTo', { name: h('b', { text: authorName(mode.message, guildId()) }) })), ping, close].filter(Boolean));
    } else {
      barEl.replaceChildren(icon('pencil'), h('span', { text: t(isTouch() ? 'chat.editing' : 'chat.editingEsc') }), close);
    }
  }

  /** Bildbeschreibung (Alt-Text) für eine angehängte Datei. */
  function altTextDialog(f) {
    const input = h('textarea.field', { rows: '3', maxlength: '1024', placeholder: t('upload.altPlaceholder') });
    input.value = f.description || '';
    formDialog({
      title: t('upload.altTitle'),
      intro: t('upload.altIntro'),
      fields: [field(t('upload.altLabel'), input, t('upload.altHint'))],
      onSubmit: () => {
        f.description = input.value.trim() || null;
        renderFiles();
      },
    });
  }

  function renderFiles() {
    filesEl.hidden = !files.length;
    filesEl.replaceChildren(...files.map((f, i) => h(`div.file-chip${f.spoiler ? '.spoiler-on' : ''}`, { title: `${f.name} (${formatBytes(f.size)})` },
      f.preview ? h('img.chip-pic', { src: f.preview, alt: '' }) : icon('file'),
      fileLabel(f),
      f.spoiler ? h('small.chip-tag', { text: t('upload.spoilerTag') }) : null,
      /^(image|video)\//.test(f.mime) ? h(`button.chip-btn.alt-btn${f.description ? '.on' : ''}`, {
        type: 'button',
        title: f.description ? t('upload.altEdit', { text: f.description }) : t('upload.altAdd'),
        'aria-label': f.description ? t('upload.altEdit', { text: f.description }) : t('upload.altAdd'),
        text: t('upload.altShort'),
        onClick: () => altTextDialog(f),
      }) : null,
      h('button.icon-btn', {
        type: 'button',
        title: t('upload.spoiler'),
        'aria-label': t('upload.spoilerFor', { name: f.name }),
        'aria-pressed': String(!!f.spoiler),
        onClick: () => { f.spoiler = !f.spoiler; renderFiles(); },
      }, icon(f.spoiler ? 'eyeOff' : 'eye')),
      h('button.icon-btn', {
        type: 'button',
        title: t('common.remove'),
        'aria-label': t('chat.removeFile', { name: f.name }),
        onClick: () => { URL.revokeObjectURL(f.preview); files.splice(i, 1); renderFiles(); updateSendState(); },
      }, icon('x')))));
  }

  function addFiles(list) {
    if (!list.length) return;
    if (!canAttach()) {
      toast(t('chat.noUploads'), 'error');
      return;
    }
    for (const file of list) {
      if (files.length >= MAX_FILES) {
        toast(tn('chat.tooManyFiles', MAX_FILES), 'error');
        break;
      }
      const total = files.reduce((n, f) => n + f.size, 0) + file.size;
      if (file.size > uploadLimit() || total > 1024 * MB) {
        toast(t('chat.fileTooBig', { name: file.name, max: formatBytes(uploadLimit()) }), 'error');
        continue;
      }
      const mime = file.type || 'application/octet-stream';
      files.push(tidyFile({ file, name: file.name || 'datei', size: file.size, mime, preview: /^image\/(png|jpeg|gif|webp|avif)$/.test(mime) ? URL.createObjectURL(file) : null }, renderFiles));
    }
    renderFiles();
    updateSendState();
    focusComposer();
  }

  function updateSendState() {
    if (cmdForm) {
      sendBtn.disabled = false;
      counterEl.hidden = true;
      return;
    }
    const len = textarea.value.length;
    const empty = !(textarea.value.trim() || files.length || (mode && mode.type === 'edit'));
    sendBtn.disabled = empty;
    // Leeres Feld: Aufnahmeknopf statt eines toten Senden-Knopfs
    micBtn.hidden = !empty || !canRecord();
    sendBtn.hidden = !micBtn.hidden;
    const max = textLimit();
    counterEl.hidden = len < max - 100;
    if (len >= max - 100) counterEl.textContent = t(len > max ? 'chat.charCountFile' : 'chat.charCountOf', { count: len, max });
  }

  function autosize() {
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(textarea.scrollHeight + 2, Math.round(window.innerHeight * 0.4))}px`;
  }

  function focusComposer(atEnd = false) {
    if (!canSend()) return;
    textarea.focus({ preventScroll: true });
    if (atEnd) textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }

  function saveDraft() {
    if (!channelId) return;
    const text = (mode && mode.type === 'edit' ? mode.draft : textarea.value) || '';
    setDraft(channelId, text, [...(tokens.get(channelId) || [])].filter(([token]) => text.includes(token)));
  }

  function startReply(m) {
    if (mode && mode.type === 'edit') textarea.value = mode.draft || '';
    mode = { type: 'reply', message: m, ping: !isOwn(m) };
    renderBar();
    updateSendState();
    focusComposer();
  }

  function startEdit(m) {
    const draft = mode && mode.type === 'edit' ? mode.draft : textarea.value;
    mode = { type: 'edit', message: m, draft };
    textarea.value = m.content || '';
    autosize();
    renderBar();
    updateSendState();
    focusComposer(true);
  }

  function cancelMode() {
    if (mode && mode.type === 'edit') textarea.value = mode.draft || '';
    mode = null;
    renderBar();
    autosize();
    updateSendState();
  }

  // ------------------------------------------------ Erwähnungen im Eingabefeld
  // Angezeigt wird „@name“, gesendet „<@id>“ (aus Profilkarte und Autovervollständigung).
  const tokens = new Map(); // Kanal → Map(„@name“ → { wire, id, name })

  function addToken(token, info) {
    if (!channelId) return;
    if (!tokens.has(channelId)) tokens.set(channelId, new Map());
    tokens.get(channelId).set(token, info);
  }

  function encodeTokens(cid, text) {
    const map = tokens.get(cid);
    if (!map || !map.size) return { text, names: {} };
    const names = {};
    const list = [...map.keys()].sort((a, b) => b.length - a.length).map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const re = new RegExp(`(^|[\\s(\\[{"'„“«])(${list.join('|')})(?![\\p{L}\\p{N}_-])`, 'gu');
    const out = text.replace(re, (_, pre, tok) => {
      const info = map.get(tok);
      if (info.id && info.name) names[info.id] = info.name;
      return pre + info.wire;
    });
    return { text: out, names };
  }

  /** Text an der Schreibmarke einfügen (mit Leerzeichen davor, falls nötig). */
  function insertAtCursor(text, { pad: padding = true } = {}) {
    if (!canSend()) return;
    const v = textarea.value;
    const start = textarea.selectionStart ?? v.length;
    const end = textarea.selectionEnd ?? v.length;
    const before = v.slice(0, start);
    const pad = padding && before && !/\s$/.test(before) ? ' ' : '';
    textarea.value = before + pad + text + v.slice(end);
    const pos = (before + pad + text).length;
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(pos, pos);
    autosize();
    updateSendState();
    saveDraft();
  }

  function insertMention(user) {
    const token = `@${user.username}`;
    addToken(token, { wire: `<@${user.id}>`, id: user.id, name: user.name || user.username });
    insertAtCursor(`${token} `);
  }

  // ------------------------------------------------ Autovervollständigung
  let emojiCache = { data: null, custom: null, gid: undefined };

  function memberItem(id, name, username, avatarUrl) {
    const handle = username || name;
    return {
      key: `u${id}`,
      label: name,
      sub: username && username !== name ? username : '',
      icon: avatarEl(avatarUrl, name, id, 'sm'),
      text: `@${handle}`,
      token: { wire: `<@${id}>`, id, name },
    };
  }

  async function findMembers(query) {
    const q = query.toLowerCase();
    const matches = (...names) => !q || names.some((n) => n && n.toLowerCase().startsWith(q));
    const found = new Map();
    const add = (id, item) => {
      if (id && !found.has(id) && !(store.me && id === store.me.id)) found.set(id, item);
    };
    if (!channel) return [];
    if (channel.isDm) {
      for (const u of channel.recipients || []) {
        const name = u.global_name || u.username;
        if (matches(name, u.username)) add(u.id, memberItem(u.id, name, u.username, userAvatarUrl(u, 32)));
      }
      return [...found.values()];
    }
    const gid = guildId();
    const cid = channelId;
    // Wer zuletzt im Kanal geschrieben hat, zuerst
    const list = store.channelState(cid).list;
    for (let i = list.length - 1; i >= 0 && found.size < 8; i--) {
      const a = list[i].author;
      if (!a || found.has(a.id) || isSystem(list[i]) || list[i].webhook_id) continue;
      const mem = store.member(gid, a.id);
      const name = (mem && mem.name) || a.global_name || a.username;
      if (matches(name, a.username, a.global_name)) add(a.id, memberItem(a.id, name, a.username, userAvatarUrl(a, 32)));
    }
    if (!q) return [...found.values()];
    const known = await api.searchMembers(gid, query).catch(() => []);
    if (cid !== channelId) return [];
    for (const mem of known || []) {
      add(mem.user_id, memberItem(mem.user_id, mem.name, mem.username, mem.avatar ? userAvatarUrl({ id: mem.user_id }, 32, gid, mem.avatar) : null));
    }
    // per rf:members nachgereichte Mitglieder
    for (const [uid, mem] of store.members.get(gid) || []) {
      if (found.size >= 8) break;
      if (mem.username !== undefined && matches(mem.name, mem.username)) {
        add(uid, memberItem(uid, mem.name, mem.username, mem.avatar ? userAvatarUrl({ id: uid }, 32, gid, mem.avatar) : null));
      }
    }
    return [...found.values()];
  }

  function findChannels(query) {
    const gid = guildId();
    if (!gid) return [];
    const q = query.toLowerCase();
    const all = store.channels.get(gid) || [];
    const categories = new Map(all.filter((c) => c.kind === 4).map((c) => [c.id, c.name]));
    return all
      .filter((c) => c.kind !== 4 && c.name.toLowerCase().includes(q))
      .sort((a, b) => Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q)))
      .map((c) => ({
        key: `c${c.id}`,
        label: c.name,
        sub: categories.get(c.parent_id) || '',
        icon: channelIcon(c.kind),
        text: `#${c.name}`,
        token: { wire: `<#${c.id}>` },
      }));
  }

  function unicodeItem(e) {
    const char = toned(e);
    return { key: e.char, emoji: true, label: `:${e.short}:`, icon: h('span.ac-emoji', { text: char }), text: char };
  }

  function customItem(e) {
    const text = `:${e.name}:`;
    return {
      key: emojiKey(e),
      emoji: true,
      label: text,
      icon: h('img.ac-emoji', { src: emojiUrl(e.id, e.animated, 32), alt: '' }),
      text,
      token: { wire: `<${e.animated ? 'a' : ''}:${e.name}:${e.id}>` },
    };
  }

  async function findEmoji(query) {
    const gid = guildId();
    const [data, custom] = await Promise.all([loadEmoji(), serverEmoji(gid)]);
    emojiCache = { data, custom, gid };
    const items = searchCustom(custom.all, query, 4).map(customItem);
    for (const e of searchEmoji(data.all, query, 8)) items.push(unicodeItem(e));
    return items;
  }

  function exactEmojiItem(name) {
    if (!emojiCache.data) {
      loadEmoji().then((data) => { emojiCache.data = data; });
      return null;
    }
    if (emojiCache.custom && emojiCache.gid === guildId()) {
      const c = emojiCache.custom.all.find((e) => e.name === name);
      if (c) return customItem(c);
    }
    const u = exactEmoji(emojiCache.data.all, name);
    return u ? unicodeItem(u) : null;
  }

  // ------------------------------------------------ Apps und Befehle
  let cmdForm = null;
  const rolesCache = new Map();

  function canUseCommands() {
    return !!channel && canSend() && (channel.isDm || !!channel.can_use_commands);
  }

  function appIconEl(app) {
    return avatarEl(appIconUrl(app, 64), (app && app.name) || '?', (app && app.id) || '0', 'sm');
  }

  /** Quellen für Auswahllisten (Befehlsoptionen, Auswahlmenüs, Formulare). */
  const pickSources = {
    async users(query) {
      const items = (await findMembers(query)).map((it) => ({ value: it.token.id, label: it.label, sub: it.sub, icon: it.icon }));
      const me = store.me;
      const q = query.toLowerCase();
      if (me && !items.some((it) => it.value === me.id)
        && (!q || [me.global_name, me.username].some((n) => n && n.toLowerCase().startsWith(q)))) {
        items.push({ value: me.id, label: me.global_name || me.username, sub: me.username, icon: avatarEl(userAvatarUrl(me, 32), me.username, me.id, 'sm') });
      }
      return items;
    },
    async roles() {
      const gid = guildId();
      if (!gid) return [];
      if (!rolesCache.has(gid)) rolesCache.set(gid, api.guildRoles(gid).catch(() => []));
      return (await rolesCache.get(gid)).map((r) => ({ value: r.id, label: r.name, color: r.color, role: true, icon: icon('at') }));
    },
    channels(types) {
      const gid = guildId();
      if (!gid) return [];
      const all = store.channels.get(gid) || [];
      const categories = new Map(all.filter((c) => c.kind === 4).map((c) => [c.id, c.name]));
      const wanted = Array.isArray(types) && types.length ? new Set(types) : null;
      return all
        .filter((c) => (wanted ? wanted.has(c.kind) : c.kind !== 4))
        .map((c) => ({ value: c.id, label: c.name, sub: categories.get(c.parent_id) || '', icon: channelIcon(c.kind) }));
    },
  };

  async function findCommands(query) {
    if (!canUseCommands() || mode) return [];
    const c = channel;
    let index;
    try {
      index = await interactions.commandIndex(c);
    } catch {
      return [];
    }
    if (c !== channel) return [];
    return searchCommands(flattenCommands(index), query).map((e) => ({
      key: e.key,
      label: `/${e.display}`,
      sub: [e.description, e.app.name].filter(Boolean).join(' · '),
      icon: appIconEl(e.app),
      text: '',
      command: e,
    }));
  }

  /** Formular für einen gewählten Slash-Befehl im Eingabebereich. */
  function enterCommand(e) {
    exitCommand();
    const cid = channelId;
    const applicationId = e.command.application_id;
    const form = createCommandForm({
      entry: e,
      sources: pickSources,
      appIcon: appIconEl(e.app),
      autocomplete: (options) => interactions.autocomplete({ channelId: cid, applicationId, command: e.command, options }),
      onRun: async ({ options, files: uploads }) => {
        // Wie beim Senden: zu den neuesten Nachrichten, damit die Antwort zu sehen ist
        if (cid === channelId && store.channelState(cid).hasNewer) await jumpToPresent();
        if (cid === channelId) {
          stick = true;
          scrollToBottom();
        }
        const r = await interactions.runCommand({ channelId: cid, applicationId, command: e.command, options, files: uploads });
        if (r.ok && cmdForm === form) exitCommand(true);
        return r;
      },
      onCancel: () => exitCommand(true),
    });
    cmdForm = form;
    box.classList.add('cmd-mode');
    box.insertBefore(form.el, box.querySelector('.composer-row'));
    updateSendState();
    form.focus();
  }

  function exitCommand(focus = false) {
    if (!cmdForm) return;
    cmdForm.el.remove();
    cmdForm = null;
    box.classList.remove('cmd-mode');
    updateSendState();
    if (focus) focusComposer();
  }

  /** Nachrichtenbefehle der Apps („Apps“ im Nachrichtenmenü). */
  async function appsMenu(m, anchor) {
    const c = channel;
    const cid = channelId;
    const pop = popover({ anchor, label: t('apps.title'), className: 'picker', placement: 'vertical' });
    const list = h('div.pick-list', null, h('div.pick-empty', null, h('span.spinner.sm')));
    pop.el.append(h('div.pick-head', null, h('b', { text: t('apps.title') })), list);
    pop.reposition();
    let index;
    try {
      index = await interactions.commandIndex(c);
    } catch (err) {
      list.replaceChildren(h('div.pick-empty', { text: errorText(err) }));
      pop.reposition();
      return;
    }
    const cmds = contextCommands(index, 3);
    if (!cmds.length) {
      list.replaceChildren(h('div.pick-empty', { text: t('apps.noMessageCommands') }));
      pop.reposition();
      return;
    }
    list.replaceChildren(...cmds.map((x) => h('button.pick-row', {
      type: 'button',
      onClick: async () => {
        pop.close();
        const r = await interactions.runCommand({ channelId: cid, applicationId: x.command.application_id, command: x.command, options: [], targetId: m.id });
        if (!r.ok) toast(r.error || t('apps.failed'), 'error');
      },
    }, appIconEl(x.app), h('span.pick-text', null, h('span.pick-label', { text: x.display }), x.app.name ? h('small', { text: x.app.name }) : null))));
    pop.reposition();
    list.querySelector('.pick-row')?.focus();
  }

  interactions.onStateChange((cid, mid) => {
    if (cid !== channelId) return;
    const m = findMessage(mid);
    if (m) rerender(m);
  });

  interactions.setModalHandler((data, { channelId: cid, applicationId }) => {
    openAppModal(data, {
      sources: pickSources,
      markdown: markdownContext({}, opts(false)),
      appIcon: appIconEl({ id: applicationId, ...(data.application || {}) }),
      submit: (components, uploads) => interactions.submitModal({ channelId: cid, applicationId, modal: data, components, files: uploads }),
    });
  });

  const ac = createAutocomplete({
    textarea,
    host: box,
    sources: {
      '/': { title: () => t('apps.commands'), min: 0, find: findCommands, startOnly: true },
      '@': { title: () => t('ac.members'), min: 0, find: findMembers },
      '#': { title: () => t('ac.channels'), min: 0, find: findChannels },
      ':': { title: () => t('ac.emoji'), min: 2, find: findEmoji, exact: exactEmojiItem },
    },
    onInsert: (item) => {
      if (item.command) {
        textarea.value = '';
        enterCommand(item.command);
        return;
      }
      if (item.token) addToken(item.text, item.token);
      if (item.emoji) rememberEmoji(item.key);
      autosize();
      updateSendState();
      saveDraft();
    },
  });

  /** Profilkarte für Name, Avatar oder Erwähnung; true, wenn eine geöffnet wurde. */
  function showProfileFor(target) {
    let user = null;
    const mention = target.closest('.mention[data-uid]');
    const head = target.closest('.msg-head .author, .msg > .avatar, .reply-ref .avatar, .reply-ref .rname');
    if (mention) {
      const node = mention.closest('.msg');
      const m = node && findMessage(node.dataset.id);
      const id = mention.dataset.uid;
      const known = (m && (m.mentions || []).find((u) => u.id === id)) || (store.me && store.me.id === id ? store.me : null);
      user = known || { id, username: null, global_name: mention.textContent.replace(/^@/, ''), avatar: null };
    } else if (head) {
      const node = head.closest('.msg');
      const m = node && findMessage(node.dataset.id);
      const src = head.closest('.reply-ref') ? m && m.referenced_message : m;
      if (!src || !src.author || src.webhook_id) return false;
      user = src.author;
    }
    if (!user) return false;
    openProfile({
      user,
      guildId: guildId(),
      anchor: mention || head,
      onOpenDm: (id) => app.openDm(id),
      onMention: canSend() ? (u) => insertMention(u) : null,
      openChannel: (id) => app.openChannel(id),
    });
    return true;
  }

  /** Profilkarte für jemanden öffnen (z. B. aus der Mitgliederliste) */
  function showProfile(user, anchor, gid = null) {
    openProfile({
      user,
      guildId: gid,
      anchor,
      onOpenDm: (id) => app.openDm(id),
      onMention: canSend() && (!gid || gid === guildId()) ? (u) => insertMention(u) : null,
      openChannel: (id) => app.openChannel(id),
    });
  }

  async function submit() {
    if (!channelId || !canSend()) return;
    ac.close();
    const text = tidyText(textarea.value.trim());
    if (mode && mode.type === 'edit') {
      const target = mode.message;
      if (!text) {
        if (await deleteMsg(target)) cancelMode();
        return;
      }
      cancelMode();
      if (text === target.content) return;
      try {
        const updated = await api.editMessage(target.channel_id, target.id, encodeTokens(target.channel_id, text).text);
        onMessageUpdate(updated);
      } catch (err) {
        toast(errorText(err), 'error');
      }
      return;
    }
    if (!text && !files.length) return;
    const silent = SILENT.test(`${text} `);
    const encoded = encodeTokens(channelId, silent ? `${text} `.replace(SILENT, '').trim() : text);
    if (!encoded.text && !files.length) return;
    let attachments = files;
    if (encoded.text.length > textLimit()) {
      // Zu lang für eine Nachricht: als Textdatei anbieten (wie im offiziellen Client)
      if (!canAttach() || files.length >= MAX_FILES) {
        toast(t('core.error.messageTooLong'), 'error');
        return;
      }
      const ok = await confirmDialog({ title: t('chat.longTitle'), text: t('chat.longText', { max: textLimit() }), confirmLabel: t('chat.longSend') });
      if (!ok || !channelId) return;
      const file = new File([encoded.text], 'message.txt', { type: 'text/plain' });
      attachments = [...files, { file, name: file.name, size: file.size, mime: file.type }];
      encoded.text = '';
    }
    if (store.channelState(channelId).hasNewer) await jumpToPresent();
    if (!channelId) return;
    const reply = mode && mode.type === 'reply' ? mode.message : null;
    const extra = { silent, ping: !reply || mode.ping };
    files = [];
    mode = null;
    textarea.value = '';
    setDraft(channelId, '');
    tokens.delete(channelId);
    lastTypingSent = 0;
    renderBar();
    renderFiles();
    autosize();
    updateSendState();
    send(channelId, encoded.text, reply, attachments, encoded.names, [], extra);
  }

  /** Sticker sofort senden (als Antwort, wenn gerade geantwortet wird). */
  function renderAttach() {
    const more = canPoll();
    const label = more ? t('chat.addContent') : t('chat.attach');
    attachBtn.hidden = !canAttach() && !more;
    attachBtn.title = label;
    attachBtn.setAttribute('aria-label', label);
    attachBtn.setAttribute('aria-haspopup', more ? 'menu' : 'false');
    attachBtn.replaceChildren(icon(more ? 'plus' : 'clip'));
  }

  function attachClick() {
    if (!canPoll()) {
      if (canAttach()) fileInput.click();
      return;
    }
    menu({
      anchor: attachBtn,
      align: 'start',
      items: [
        canAttach() ? { icon: 'clip', label: t('chat.uploadFile'), action: () => fileInput.click() } : null,
        { icon: 'poll', label: t('poll.create'), action: () => createPoll() },
      ],
    });
  }

  function createPoll() {
    if (!channelId || !canPoll()) return;
    const cid = channelId;
    pollDialog(async (poll) => {
      if (store.channelState(cid).hasNewer && cid === channelId) await jumpToPresent();
      const msg = await api.sendMessage(cid, '', makeNonce(), null, null, null, poll);
      const st = store.channelState(cid);
      if (!st.list.some((x) => x.id === msg.id)) onMessageCreate(msg);
      if (cid === channelId) {
        stick = true;
        scrollToBottom();
      }
    });
  }

  async function sendSticker(sticker) {
    if (!channelId || !canSend() || (mode && mode.type === 'edit')) return;
    if (store.channelState(channelId).hasNewer) await jumpToPresent();
    if (!channelId) return;
    const { reply, ping } = takeReply();
    send(channelId, '', reply, [], {}, [sticker], { ping });
  }

  /** Antwort-Modus beenden und mitnehmen. */
  function takeReply() {
    if (!mode || mode.type !== 'reply') return { reply: null, ping: true };
    const { message: reply, ping } = mode;
    mode = null;
    renderBar();
    return { reply, ping };
  }

  // ----------------------------------------------------- Sprachnachricht
  function startRecording() {
    if (recorder || !canRecord()) return;
    if (inCall()) {
      toast(t('recorder.inCall'));
      return;
    }
    stopPlayback();
    const cid = channelId;
    recorder = createRecorder({
      closed: () => {
        if (!recorder) return;
        recorder.el.replaceWith(rowEl);
        recorder = null;
        updateSendState();
        if (!isTouch()) focusComposer();
      },
      send: async (rec) => {
        if (store.channelState(cid).hasNewer && cid === channelId) await jumpToPresent();
        const { reply, ping } = takeReply();
        const file = { name: 'voice-message.ogg', mime: 'audio/ogg', data: rec.data, size: Math.round(rec.data.length * 0.75) };
        send(cid, '', reply, [file], {}, [], { ping, voice: { duration: rec.duration, waveform: rec.waveform } });
      },
    });
    ac.close();
    rowEl.replaceWith(recorder.el);
  }

  const stopRecording = () => { if (recorder) recorder.cancel(); };

  /** extra: { silent, ping, voice: { duration, waveform } } */
  async function send(cid, content, reply, attachments, mentionNames = {}, stickers = [], extra = {}) {
    const nonce = makeNonce();
    const note = extra.voice;
    const local = {
      id: nonce,
      nonce,
      channel_id: cid,
      type: reply ? 19 : 0,
      author: store.me,
      content,
      timestamp: new Date().toISOString(),
      flags: note ? VOICE_MESSAGE : 0,
      attachments: attachments.map((f) => ({
        id: f.name, filename: f.spoiler ? `SPOILER_${f.name}` : f.name, size: f.size, local: true, content_type: f.mime,
        local_url: note ? `data:audio/ogg;base64,${f.data}` : f.preview || null, ...(note ? { duration_secs: note.duration, waveform: note.waveform } : {}),
      })),
      embeds: [],
      mentions: [],
      reactions: [],
      message_reference: reply ? { message_id: reply.id, channel_id: cid } : undefined,
      referenced_message: reply || undefined,
      rf_name: myName(),
      rf_color: null,
      rf_mention_names: mentionNames,
      rf_mentions_me: false,
      sticker_items: stickers.map((x) => ({ id: x.id, name: x.name, format_type: x.format_type })),
      pending: true,
      _send: { content, reply, attachments, mentionNames, stickers, extra },
    };
    const st = store.channelState(cid);
    insertSorted(st.list, local);
    if (cid === channelId) {
      // Wer schreibt, hat gelesen: Linie weg, Gelesen-Markieren wieder an
      if (unreadMark && unreadMark.cid === cid) {
        unreadMark = null;
        holdAck = null;
        unreadBar.hidden = true;
        const line = inner.querySelector('.unread-divider');
        if (line) line.remove();
      }
      stick = true;
      if (st.list[st.list.length - 1] === local) appendLast(local);
      else renderAll();
      scrollToBottom();
    }
    try {
      const payload = [];
      for (const f of attachments) {
        await f.ready;
        if (local.cancelled) throw 'cancelled'; // eslint-disable-line no-throw-literal
        payload.push({
          name: f.name, mime: f.mime, description: f.description || null, spoiler: !!f.spoiler,
          ...(f.data ? { data: f.data } : { upload: await api.stageFile(f.file) }),
        });
      }
      const msg = await api.sendMessage(cid, content, nonce, reply ? reply.id : null, payload.length ? payload : null, stickers.length ? stickers.map((x) => x.id) : null, null,
        { silent: !!extra.silent, ping: extra.ping !== false, voice: note || null });
      const still = st.list.includes(local);
      if (still) replaceLocal(cid, local, msg);
      else if (!st.list.some((x) => x.id === msg.id)) onMessageCreate(msg);
    } catch (err) {
      if (err === 'cancelled') {
        discard(local);
        takeBack(cid, local._send);
        return;
      }
      local.pending = false;
      local.failed = true;
      local.error = errorText(err);
      nodeCache.delete(local);
      if (cid === channelId) rerender(local);
    }
  }

  /** Abgebrochener Upload: Text und Dateien zurück ins (leere) Eingabefeld */
  function takeBack(cid, { content, reply, attachments, mentionNames, extra }) {
    if (cid !== channelId || extra.voice || files.length || textarea.value || mode) return;
    const names = Object.entries(mentionNames);
    textarea.value = content.replace(/<@(\d+)>/g, (raw, id) => {
      const known = names.find(([key]) => key === id);
      if (!known) return raw;
      const token = `@${known[1]}`;
      addToken(token, { wire: raw, id, name: known[1] });
      return token;
    });
    files.push(...attachments);
    if (reply) startReply(reply);
    renderFiles();
    autosize();
    updateSendState();
    saveDraft();
  }

  function retry(m) {
    const { content, reply, attachments, mentionNames, stickers, extra } = m._send || {};
    discard(m);
    send(m.channel_id, content || '', reply || null, attachments || [], mentionNames || {}, stickers || [], extra);
  }

  function discard(m) {
    const st = store.channelState(m.channel_id);
    st.list = st.list.filter((x) => x !== m);
    if (m.channel_id === channelId) renderAll();
  }

  /** Fortschritt eines Uploads (rf:upload) in der wartenden Nachricht zeigen. */
  function onUpload({ nonce, sent, total }) {
    const node = nodes.get(nonce);
    const bar = node && node.querySelector('.upload-progress progress');
    if (!bar) return;
    bar.max = total;
    bar.value = sent;
    bar.nextElementSibling.textContent = `${formatBytes(sent)} / ${formatBytes(total)}`;
  }

  function lastOwnMessage() {
    if (!channelId) return null;
    const list = store.channelState(channelId).list;
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i];
      if (!m.pending && !m.failed && canEdit(m)) return m;
    }
    return null;
  }

  // ------------------------------------------------------------ Ereignisse
  /** Markierten Text einrahmen bzw. den Rahmen wieder entfernen (Strg+B, I, U …). */
  function wrap(mark) {
    const { selectionStart: a, selectionEnd: b, value } = textarea;
    const inner_ = value.slice(a, b);
    const n = mark.length;
    if (value.slice(a - n, a) === mark && value.slice(b, b + n) === mark) {
      textarea.setRangeText(inner_, a - n, b + n, 'select');
    } else {
      textarea.setRangeText(`${mark}${inner_}${mark}`, a, b, 'end');
      textarea.setSelectionRange(a + n, b + n);
    }
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  }
  const FORMAT_KEYS = { b: '**', i: '*', u: '__' };

  textarea.addEventListener('keydown', (e) => {
    if (ac.handleKey(e)) return;
    const mark = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey ? FORMAT_KEYS[(e.key || '').toLowerCase()] : null;
    // Strg+I und Strg+U haben ohne markierten Text eine andere Aufgabe (shortcuts.js)
    if (mark && (mark === '**' || textarea.selectionStart !== textarea.selectionEnd)) {
      e.preventDefault();
      wrap(mark);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !isTouch()) {
      // Strg+Eingabe nimmt einen eingehenden Anruf an (shortcuts.js)
      if ((e.ctrlKey || e.metaKey) && hasIncoming()) return;
      e.preventDefault();
      submit();
    } else if (e.key === 'Escape' && mode) {
      e.preventDefault();
      e.stopPropagation();
      cancelMode();
    } else if (e.key === 'ArrowUp' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !textarea.value && !mode) {
      const own = lastOwnMessage();
      if (own) {
        e.preventDefault();
        startEdit(own);
      }
    }
  });

  textarea.addEventListener('focus', () => { textarea.spellcheck = store.settings.spellCheck !== false; });
  textarea.addEventListener('input', () => {
    autosize();
    updateSendState();
    ac.update();
    saveDraft();
    if (store.settings.sendTyping && channelId && textarea.value.trim() && !(mode && mode.type === 'edit')
      && Date.now() - lastTypingSent > 8000) {
      lastTypingSent = Date.now();
      api.sendTyping(channelId).catch(() => {});
    }
  });

  textarea.addEventListener('paste', (e) => {
    const pasted = e.clipboardData ? [...e.clipboardData.files] : [];
    if (pasted.length) {
      e.preventDefault();
      addFiles(pasted);
    }
  });

  fileInput.addEventListener('change', () => {
    addFiles([...fileInput.files]);
    fileInput.value = '';
  });

  el.addEventListener('dragover', (e) => {
    if (channel && e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault();
  });
  el.addEventListener('drop', (e) => {
    if (!channel || !e.dataTransfer || !e.dataTransfer.files.length) return;
    e.preventDefault();
    addFiles([...e.dataTransfer.files]);
  });

  scroller.addEventListener('scroll', () => {
    const dist = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    stick = dist < 48;
    if (stick) {
      newPill.hidden = true;
      maybeAck();
    }
    if (!unreadBar.hidden || (unreadMark && !unreadMark.acked)) updateUnreadBar();
    if (scroller.scrollTop < 400) loadOlder();
    // Neueres nur nachladen, wenn jemand nach unten scrollt
    if (scroller.scrollTop > lastScrollTop) maybeLoadNewer();
    lastScrollTop = scroller.scrollTop;
  }, { passive: true });
  // Ganz unten gibt es keine scroll-Ereignisse mehr: Rad/Wischen trotzdem auswerten
  scroller.addEventListener('wheel', (e) => { if (e.deltaY > 0) maybeLoadNewer(); }, { passive: true });
  scroller.addEventListener('touchend', () => maybeLoadNewer(), { passive: true });

  const ro = new ResizeObserver(() => { if (stick && channelId) scrollToBottom(); });
  ro.observe(inner);
  ro.observe(scroller);

  function viewerItem(el) {
    const node = el.closest('.msg[data-id]');
    const m = node && findMessage(node.dataset.id);
    const { full, original, name, thumb } = el.dataset;
    const img = el.querySelector('img');
    return {
      src: full, thumb, original: original || (full.startsWith('https:') ? full : null), name,
      alt: img && img.alt !== name ? img.alt : '', author: m ? authorName(m, guildId()) : null, date: m ? messageDate(m) : null,
    };
  }

  // Klicks in Nachrichten: Spoiler, Bilder, Downloads, Code kopieren
  inner.addEventListener('click', (e) => {
    // Alt+Klick: ab hier ungelesen (wie im offiziellen Client)
    if (e.altKey && !e.target.closest('a, button, input, textarea')) {
      const node = e.target.closest('.msg[data-id]');
      const m = node && findMessage(node.dataset.id);
      if (m) {
        e.preventDefault();
        markUnreadFrom(m);
        return;
      }
    }
    if (showProfileFor(e.target)) {
      e.preventDefault();
      return;
    }
    const spoiler = e.target.closest('.spoiler');
    if (spoiler && !spoiler.classList.contains('revealed')) {
      spoiler.classList.add('revealed');
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const copy = e.target.closest('.copy[data-copy]');
    if (copy) {
      copyText(copy.dataset.copy).then((ok) => ok && toast(t('chat.codeCopied')));
      return;
    }
    const media = e.target.closest('button.media');
    if (media) {
      if (media.classList.contains('spoilered')) {
        media.classList.remove('spoilered');
        return;
      }
      if (media.dataset.full) {
        // Alle geladenen Bilder des Kanals lassen sich durchblättern
        const all = [...inner.querySelectorAll('button.media[data-full]:not(.spoilered)')];
        openViewer(all.map(viewerItem), all.indexOf(media), {
          // über main.js: fragt mit Tor nach, weil der Browser außerhalb von Tor lädt
          onOpenExternal: (url) => app.openLink(url),
        });
      }
      return;
    }
    const save = e.target.closest('a[data-download]');
    if (save) {
      e.preventDefault();
      e.stopPropagation();
      saveFile(save.getAttribute('href'), save.dataset.download);
    }
  });

  // Desktop: Aktionsleiste beim Überfahren (eine geteilte Leiste statt hunderter)
  inner.addEventListener('mouseover', (e) => {
    if (isTouch()) return;
    const node = e.target.closest('.msg');
    if (!node || toolbar.parentNode === node) return;
    const m = findMessage(node.dataset.id);
    if (!m || m.pending || isSystem(m)) {
      toolbar.remove();
      return;
    }
    const btn = (name, title, action) => h('button.icon-btn', {
      type: 'button', title, 'aria-label': title,
      onClick: (ev) => { ev.stopPropagation(); action(ev.currentTarget); },
    }, icon(name));
    toolbar.replaceChildren(...[
      !m.failed && canReact() ? btn('smile', t('chat.addReaction'), (b) => reactionPicker(m, b)) : null,
      !m.failed && canSend() ? btn('reply', t('chat.reply'), () => startReply(m)) : null,
      !m.failed && canEdit(m) ? btn('pencil', t('chat.edit'), () => startEdit(m)) : null,
      btn('dots', t('chat.moreActions'), (b) => openMenu(m, b)),
    ].filter(Boolean));
    node.append(toolbar);
  });

  // Rechtsklick / langes Drücken: Kontextmenü
  inner.addEventListener('contextmenu', (e) => {
    const node = e.target.closest('.msg');
    if (!node) return;
    if (String(window.getSelection() || '').trim()) return;
    const m = findMessage(node.dataset.id);
    if (!m || isSystem(m)) return;
    e.preventDefault();
    cancelPress();
    if (Date.now() - lastLongPress < 800) return;
    lastLongPress = isTouch() ? Date.now() : 0;
    const x = e.clientX;
    const y = e.clientY;
    openMenu(m, isTouch() ? null : { getBoundingClientRect: () => ({ left: x, right: x, top: y, bottom: y }) });
  });

  let press = null;
  let pressOpened = false; // Menü per langem Drücken geöffnet, Finger liegt noch auf
  inner.addEventListener('touchstart', (e) => {
    pressOpened = false;
    const node = e.target.closest('.msg');
    if (!node || e.touches.length !== 1 || e.target.closest('a, button, video, audio, .spoiler:not(.revealed)')) return;
    const t = e.touches[0];
    press = {
      x: t.clientX,
      y: t.clientY,
      timer: setTimeout(() => {
        press = null;
        const m = findMessage(node.dataset.id);
        if (!m || isSystem(m)) return;
        lastLongPress = Date.now();
        pressOpened = true;
        if (navigator.vibrate) navigator.vibrate(12);
        openMenu(m, null);
      }, 450),
    };
  }, { passive: true });
  const cancelPress = () => {
    if (press) clearTimeout(press.timer);
    press = null;
  };
  inner.addEventListener('touchmove', (e) => {
    if (!press) return;
    const t = e.touches[0];
    if (Math.abs(t.clientX - press.x) > 10 || Math.abs(t.clientY - press.y) > 10) cancelPress();
  }, { passive: true });
  inner.addEventListener('touchend', (e) => {
    cancelPress();
    // Ist die Systemverzögerung für „Berühren und halten“ länger als unsere, wertet der
    // Browser das Loslassen als Tippen. Der nachgebildete Mausklick würde das gerade
    // geöffnete Menü sofort wieder schließen.
    if (pressOpened && e.cancelable) e.preventDefault();
    pressOpened = false;
  });
  inner.addEventListener('touchcancel', () => {
    cancelPress();
    pressOpened = false;
  });

  return {
    el,
    open,
    showEmpty,
    refreshChannel,
    setStatus,
    onMessageCreate,
    onMessageUpdate,
    onMessageDelete,
    onReaction,
    onReactionClear,
    onPollVote,
    onPinsUpdate,
    onUpload,
    onMembers,
    onTyping,
    maybeAck,
    jumpTo,
    /** Knopf für die Mitgliederliste: sichtbar? gedrückt? */
    setMembersButton(visible, pressed) {
      membersBtn.hidden = !visible;
      membersBtn.setAttribute('aria-pressed', String(!!pressed));
      membersBtn.classList.toggle('on', !!pressed);
    },
    showProfile,
    /** Aktion über ein Tastenkürzel, soweit hier möglich */
    command(id) {
      if (!channel || !gateEl.hidden) return;
      if (id === 'read' && !textHidden()) {
        markChannelRead();
        jumpToPresent();
      } else if (id === 'search') openSearch();
      else if (id === 'pins' && !pinsBtn.hidden) openPins();
      else if (id === 'members' && !membersBtn.hidden) app.toggleMembers();
      else if (id === 'emoji' && canSend()) emojiBtn.click();
      else if (id === 'upload' && canSend() && canAttach()) fileInput.click();
    },
    /** Aus einer anderen App Geteiltes ins Eingabefeld legen (share.js); gesendet wird von Hand. */
    receive(text, list) {
      if (cmdForm) exitCommand();
      if (mode) cancelMode();
      if (text) {
        focusComposer(true);
        insertAtCursor(textarea.value.trim() ? `\n${text}` : text, { pad: false });
      }
      addFiles(list);
    },
    /** Anruf oder Klingeln hat sich geändert */
    onVoice: renderCall,
    rerenderAll() {
      nodeCache = new WeakMap();
      renderHeader();
      renderAll();
    },
    get channelId() {
      return channelId;
    },
  };
}
