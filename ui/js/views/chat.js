// Chat-Ansicht: Kopfzeile, Nachrichtenliste und Eingabefeld.

import {
  h, clear, avatarEl, userAvatarUrl, groupIconUrl, makeNonce, compareIds, formatDay, isSameDay,
  isTouch, debounce, copyText, fileToBase64, formatBytes, colorHex,
} from '../util.js';
import { logoUrl } from '../appearance.js';
import { icon, channelIcon } from '../icons.js';
import { api, errorText } from '../api.js';
import { store, MAX_MESSAGES } from '../store.js';
import { renderMessage, messageDate, canGroup, isSystem, authorName, markdownContext } from './messages.js';
import { renderMarkdown, plainPreview } from '../markdown.js';
import { menu, modal, confirmDialog, lightbox, toast } from './overlay.js';

const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🎉'];
const MAX_UPLOAD_TOTAL = 10 * 1024 * 1024;
const MAX_FILES = 10;
const TYPING_MS = 10_000;
const PAGE = 50;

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
  // app: { onBack(), openChannel(id), isFocused() }
  let channelId = null;
  let channel = null;
  let stick = true;
  let mode = null; // {type: 'reply'|'edit', message, draft?}
  let files = [];
  let lastTypingSent = 0;
  let typingTimer = null;
  let status = store.status;
  let nodeCache = new WeakMap();
  let lastLongPress = 0;
  const nodes = new Map();
  const drafts = new Map();
  const lastAcked = new Map();

  // ---------------------------------------------------------------- Gerüst
  const titleEl = h('div.title');
  const topicEl = h('div.topic', { role: 'button', tabindex: '0', title: 'Kanalthema anzeigen', onClick: showTopic });
  const backBtn = h('button.icon-btn.back', { type: 'button', title: 'Zurück', 'aria-label': 'Zurück', onClick: () => app.onBack() }, icon('back'));
  const head = h('header.chat-head', null, backBtn, titleEl, topicEl);
  const banner = h('div.conn-banner', { hidden: true, role: 'status' });
  const inner = h('div.messages-inner');
  const scroller = h('div.messages', { tabindex: '-1' }, inner);
  const newPill = h('button.new-pill', {
    type: 'button',
    hidden: true,
    onClick: () => { stick = true; scrollToBottom(); newPill.hidden = true; maybeAck(); },
  }, icon('down'), 'Neue Nachrichten');
  const listWrap = h('div.messages-wrap', null, scroller, newPill);
  const typingEl = h('div.typing', { 'aria-live': 'polite' });
  const composerEl = h('div.composer');
  const emptyText = h('p', { text: 'Wähle einen Kanal oder eine Direktnachricht.' });
  const emptyEl = h('div.empty-chat', null, h('div', null, h('img.app-logo', { src: logoUrl(), alt: '' }), emptyText));
  const el = h('section.chat', null, head, banner, listWrap, composerEl, emptyEl);

  // Eingabe
  const textarea = h('textarea', { rows: 1, 'aria-label': 'Nachricht', spellcheck: 'true', autocapitalize: 'sentences' });
  const fileInput = h('input', { type: 'file', multiple: true, hidden: true });
  const attachBtn = h('button.icon-btn', { type: 'button', title: 'Datei anhängen', 'aria-label': 'Datei anhängen', onClick: () => fileInput.click() }, icon('clip'));
  const sendBtn = h('button.icon-btn.send', { type: 'button', title: 'Senden', 'aria-label': 'Senden', disabled: true, onClick: () => submit() }, icon('send'));
  const barEl = h('div.composer-bar', { hidden: true });
  const filesEl = h('div.composer-files', { hidden: true });
  const counterEl = h('div.composer-hint', { hidden: true });
  const box = h('div.composer-box', null, barEl, filesEl, h('div.composer-row', null, attachBtn, textarea, sendBtn), fileInput);
  const toolbar = h('div.msg-actions');

  showEmpty();

  // ------------------------------------------------------------ Rechte
  const guildId = () => (channel && !channel.isDm ? channel.guildId : null);
  const canSend = () => !!channel && (channel.isDm || channel.can_send);
  const canAttach = () => !!channel && (channel.isDm || channel.can_attach);
  const canReact = () => !!channel && (channel.isDm || channel.can_react);
  const canManage = () => !!channel && !channel.isDm && channel.can_manage_messages;
  const isOwn = (m) => !!(m.author && store.me && m.author.id === store.me.id);
  const myName = () => (store.me ? store.me.global_name || store.me.username : 'Ich');

  // ---------------------------------------------------- Kanal öffnen
  function showEmpty(text) {
    saveDraft();
    channelId = null;
    channel = null;
    head.hidden = true;
    listWrap.hidden = true;
    composerEl.hidden = true;
    emptyEl.hidden = false;
    emptyText.textContent = text || 'Wähle einen Kanal oder eine Direktnachricht.';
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
    trimPrevious();
    channelId = cid;
    channel = c;
    mode = null;
    files = [];
    stick = true;
    nodeCache = new WeakMap();
    nodes.clear();
    newPill.hidden = true;
    head.hidden = false;
    listWrap.hidden = false;
    composerEl.hidden = false;
    emptyEl.hidden = true;
    renderHeader();
    textarea.value = drafts.get(cid) || '';
    renderComposer();
    renderTyping();

    if (!isTouch()) focusComposer();
    const st = store.channelState(cid);
    if (st.loaded) {
      renderAll();
      scrollToBottom();
      maybeAck();
      return st.stale ? refreshLatest(cid) : Promise.resolve();
    }
    inner.replaceChildren(h('div.loading-row', null, h('span.spinner')));
    return loadInitial(cid);
  }

  function trimPrevious() {
    if (!channelId) return;
    const st = store.messages.get(channelId);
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
          h('p', { text: `Nachrichten konnten nicht geladen werden: ${errorText(err)}` }),
          h('button.btn', { type: 'button', text: 'Erneut versuchen', onClick: () => loadInitial(cid) })));
      }
      return;
    } finally {
      st.loading = false;
    }
    if (cid !== channelId) return;
    renderAll();
    scrollToBottom();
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
      batch = (await api.fetchMessages(cid, oldest.id)).reverse();
    } catch (err) {
      toast(`Ältere Nachrichten konnten nicht geladen werden: ${errorText(err)}`, 'error');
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
  function renderHeader() {
    clear(titleEl);
    topicEl.textContent = '';
    topicEl.hidden = true;
    if (!channel) return;
    if (channel.isDm) {
      const first = channel.recipients[0];
      titleEl.append(
        channel.kind === 3
          ? avatarEl(groupIconUrl(channel, 32), channel.name, channel.id)
          : avatarEl(userAvatarUrl(first, 32), channel.name, first ? first.id : channel.id),
        h('span', { text: channel.name }));
      if (channel.kind === 3) {
        topicEl.textContent = `${channel.recipients.length + 1} Mitglieder`;
        topicEl.hidden = false;
      }
    } else {
      titleEl.append(channelIcon(channel.kind), h('span', { text: channel.name }));
      if (channel.topic) {
        topicEl.textContent = plainPreview(channel.topic, markdownContext({}), 300);
        topicEl.hidden = false;
      }
    }
  }

  function showTopic() {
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
      const text = s === 'offline'
        ? `Offline${next.detail ? ` – ${next.detail}` : ''}`
        : s === 'reconnecting'
          ? `Verbindung unterbrochen – verbinde neu …${next.detail ? ` (${next.detail})` : ''}`
          : `Verbinde … (${next.detail})`;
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
      || c.can_react !== channel.can_react || c.can_manage_messages !== channel.can_manage_messages;
    channel = c;
    renderHeader();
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
      onJumpTo: (id) => jumpTo(id),
      onRetry: (m) => retry(m),
      onDiscard: (m) => discard(m),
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
        h('p', { text: c.kind === 3 ? 'Das ist der Anfang dieser Gruppe.' : `Das ist der Anfang deiner Direktnachrichten mit ${c.name}.` }));
    }
    return h('div.chat-start', null,
      h('div.big', null, channelIcon(c.kind)),
      h('h2', { text: `Willkommen in #${c.name}!` }),
      h('p', { text: `Das ist der Anfang des Kanals #${c.name}.` }));
  }

  function renderAll() {
    if (!channelId) return;
    const st = store.channelState(channelId);
    const anchor = stick ? null : captureAnchor();
    const frag = document.createDocumentFragment();
    frag.append(st.hasMore ? h('div.loading-row.older', null, st.loading ? h('span.spinner') : null) : chatStart());
    nodes.clear();
    let prev = null;
    for (const m of st.list) {
      const date = messageDate(m);
      if (!prev || !isSameDay(messageDate(prev), date)) frag.append(h('div.day-divider', { text: formatDay(date) }));
      const node = buildNode(m, prev);
      nodes.set(m.id, node);
      frag.append(node);
      prev = m;
    }
    inner.replaceChildren(frag);
    if (stick) scrollToBottom();
    else if (anchor) restoreAnchor(anchor);
  }

  function appendLast(m) {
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
    for (const mem of members) {
      if (!/^\d{1,20}$/.test(mem.user_id)) continue;
      for (const a of inner.querySelectorAll(`.author[data-uid="${mem.user_id}"]`)) {
        a.textContent = mem.name;
        a.style.color = mem.color ? colorHex(mem.color) : '';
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
    const names = map ? [...map.values()].map((t) => t.name) : [];
    if (!names.length) {
      clear(typingEl);
      return;
    }
    let text;
    if (names.length === 1) text = `${names[0]} tippt …`;
    else if (names.length === 2) text = `${names[0]} und ${names[1]} tippen …`;
    else if (names.length === 3) text = `${names[0]}, ${names[1]} und ${names[2]} tippen …`;
    else text = 'Mehrere Personen tippen …';
    typingEl.replaceChildren(h('span.dots', null, h('i'), h('i'), h('i')), h('span', { text }));
  }

  // --------------------------------------------------------- Gelesen-Status
  const ackSoon = debounce(() => {
    const cid = channelId;
    if (!cid || !stick || document.hidden || !app.isFocused()) return;
    const c = store.channel(cid);
    if (!c || (!c.unread && !c.mentions)) return;
    const list = store.channelState(cid).list;
    let last = null;
    for (let i = list.length - 1; i >= 0; i--) {
      if (!list[i].pending && !list[i].failed) {
        last = list[i];
        break;
      }
    }
    if (!last || lastAcked.get(cid) === last.id) return;
    lastAcked.set(cid, last.id);
    api.ack(cid, last.id).catch(() => lastAcked.delete(cid));
  }, 700);

  function maybeAck() {
    if (channelId && stick) ackSoon();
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

  function hasMyReaction(m, name) {
    return (m.reactions || []).some((r) => r.me && r.emoji && !r.emoji.id && r.emoji.name === name);
  }

  function reactMenu(m, anchor) {
    menu({
      anchor,
      quick: QUICK_REACTIONS,
      onQuick: (em) => react(m, { name: em }, !hasMyReaction(m, em)),
      items: [{ label: 'Anderes Emoji …', icon: 'smile', action: () => customReaction(m) }],
    });
  }

  function customReaction(m) {
    const input = h('input.field', { type: 'text', placeholder: 'z. B. 🦀 oder <:name:id>', maxlength: '80', autocomplete: 'off' });
    const err = h('div.login-error');
    const apply = (close) => {
      const emoji = parseEmojiInput(input.value);
      if (!emoji) {
        err.textContent = 'Das ist kein gültiges Emoji.';
        return;
      }
      close();
      react(m, emoji, true);
    };
    const dlg = modal({
      title: 'Reaktion hinzufügen',
      body: ({ close }) => {
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); apply(close); } });
        return h('div', null, h('p', { text: 'Gib ein Emoji ein oder füge es ein. Eigene Server-Emojis gehen im Format <:name:id>.' }), input, err);
      },
      footer: ({ close }) => [
        h('button.btn.ghost', { type: 'button', text: 'Abbrechen', onClick: () => close() }),
        h('button.btn.primary', { type: 'button', text: 'Reagieren', onClick: () => apply(close) }),
      ],
    });
    setTimeout(() => input.focus(), 30);
    return dlg;
  }

  function parseEmojiInput(value) {
    const s = value.trim();
    const custom = /^<?a?:?(\w{1,32}):(\d{1,20})>?$/.exec(s);
    if (custom) return { name: custom[1], id: custom[2] };
    if (!s || /\s/.test(s) || [...s].length > 10) return null;
    return /^(\p{Extended_Pictographic}|\p{Regional_Indicator}|[#*0-9]️?⃣)/u.test(s) ? { name: s } : null;
  }

  function messageLink(m) {
    return `https://discord.com/channels/${guildId() || '@me'}/${m.channel_id}/${m.id}`;
  }

  function openMenu(m, anchor) {
    const node = nodes.get(m.id);
    const items = [];
    if (m.failed) {
      items.push({ label: 'Erneut senden', icon: 'send', action: () => retry(m) });
      items.push({ label: 'Verwerfen', icon: 'trash', danger: true, action: () => discard(m) });
    } else if (!m.pending) {
      if (canSend() && !isSystem(m)) items.push({ label: 'Antworten', icon: 'reply', action: () => startReply(m) });
      if (isOwn(m) && !isSystem(m)) items.push({ label: 'Bearbeiten', icon: 'pencil', action: () => startEdit(m) });
      if (m.content) items.push({ label: 'Text kopieren', icon: 'copy', action: async () => { if (await copyText(m.content)) toast('Text kopiert'); } });
      items.push({ label: 'Link zur Nachricht kopieren', icon: 'external', action: async () => { if (await copyText(messageLink(m))) toast('Link kopiert'); } });
      if (isOwn(m) || canManage()) items.push({ label: 'Löschen', icon: 'trash', danger: true, action: () => deleteMsg(m) });
    }
    if (!items.length) return;
    if (node) node.classList.add('menu-open');
    menu({
      anchor,
      items,
      quick: canReact() && !m.pending && !m.failed && !isSystem(m) ? QUICK_REACTIONS : null,
      onQuick: (em) => react(m, { name: em }, !hasMyReaction(m, em)),
      onClose: () => { if (node) node.classList.remove('menu-open'); },
    });
  }

  async function deleteMsg(m) {
    const ok = await confirmDialog({
      title: 'Nachricht löschen',
      text: 'Möchtest du diese Nachricht wirklich löschen? Das lässt sich nicht rückgängig machen.',
      confirmLabel: 'Löschen',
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

  function jumpTo(id) {
    const node = nodes.get(id);
    if (!node) {
      toast('Diese Nachricht ist nicht geladen – scrolle nach oben, um ältere Nachrichten zu laden.');
      return;
    }
    stick = false;
    node.scrollIntoView({ block: 'center', behavior: 'smooth' });
    node.classList.remove('highlight');
    void node.offsetWidth;
    node.classList.add('highlight');
  }

  // ------------------------------------------------------------- Eingabe
  function renderComposer() {
    composerEl.replaceChildren(typingEl);
    if (!channel) return;
    if (!canSend()) {
      composerEl.append(h('div.composer-locked', null, icon('lock'),
        h('span', { text: channel.isDm ? 'Du kannst hier keine Nachrichten senden.' : 'Du hast keine Berechtigung, in diesem Kanal zu schreiben.' })));
      return;
    }
    textarea.placeholder = channel.isDm ? `Nachricht an @${channel.name}` : `Nachricht an #${channel.name}`;
    attachBtn.hidden = !canAttach();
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
    const close = h('button.icon-btn', { type: 'button', title: 'Abbrechen', 'aria-label': 'Abbrechen', onClick: () => cancelMode() }, icon('x'));
    if (mode.type === 'reply') {
      barEl.replaceChildren(icon('reply'), h('span', null, 'Antwort an ', h('b', { text: authorName(mode.message, guildId()) })), close);
    } else {
      barEl.replaceChildren(icon('pencil'), h('span', { text: isTouch() ? 'Nachricht bearbeiten' : 'Nachricht bearbeiten – Esc zum Abbrechen' }), close);
    }
  }

  function renderFiles() {
    filesEl.hidden = !files.length;
    filesEl.replaceChildren(...files.map((f, i) => h('div.file-chip', { title: `${f.name} (${formatBytes(f.size)})` },
      icon('file'),
      h('span', { text: f.name }),
      h('button.icon-btn', {
        type: 'button',
        title: 'Entfernen',
        'aria-label': `${f.name} entfernen`,
        onClick: () => { files.splice(i, 1); renderFiles(); updateSendState(); },
      }, icon('x')))));
  }

  function addFiles(list) {
    if (!list.length) return;
    if (!canAttach()) {
      toast('In diesem Kanal darfst du keine Dateien hochladen.', 'error');
      return;
    }
    for (const file of list) {
      if (files.length >= MAX_FILES) {
        toast(`Höchstens ${MAX_FILES} Dateien pro Nachricht.`, 'error');
        break;
      }
      const total = files.reduce((n, f) => n + f.size, 0) + file.size;
      if (total > MAX_UPLOAD_TOTAL) {
        toast(`„${file.name}“ ist zu groß – zusammen sind höchstens 10 MB möglich.`, 'error');
        continue;
      }
      files.push({ file, name: file.name || 'datei', size: file.size, mime: file.type || 'application/octet-stream' });
    }
    renderFiles();
    updateSendState();
    focusComposer();
  }

  function updateSendState() {
    const len = textarea.value.length;
    sendBtn.disabled = !(textarea.value.trim() || files.length || (mode && mode.type === 'edit'));
    counterEl.hidden = len < 1900;
    if (len >= 1900) counterEl.textContent = `${len} / 2000 Zeichen${len > 2000 ? ' – mehr geht nur mit Nitro' : ''}`;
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
    const text = mode && mode.type === 'edit' ? mode.draft : textarea.value;
    if (text) drafts.set(channelId, text);
    else drafts.delete(channelId);
  }

  function startReply(m) {
    if (mode && mode.type === 'edit') textarea.value = mode.draft || '';
    mode = { type: 'reply', message: m };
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

  async function submit() {
    if (!channelId || !canSend()) return;
    const text = textarea.value.trim();
    if (mode && mode.type === 'edit') {
      const target = mode.message;
      if (!text) {
        if (await deleteMsg(target)) cancelMode();
        return;
      }
      cancelMode();
      if (text === target.content) return;
      try {
        const updated = await api.editMessage(target.channel_id, target.id, text);
        onMessageUpdate(updated);
      } catch (err) {
        toast(errorText(err), 'error');
      }
      return;
    }
    if (!text && !files.length) return;
    const reply = mode && mode.type === 'reply' ? mode.message : null;
    const attachments = files;
    files = [];
    mode = null;
    textarea.value = '';
    drafts.delete(channelId);
    lastTypingSent = 0;
    renderBar();
    renderFiles();
    autosize();
    updateSendState();
    send(channelId, text, reply, attachments);
  }

  async function send(cid, content, reply, attachments) {
    const nonce = makeNonce();
    const local = {
      id: nonce,
      nonce,
      channel_id: cid,
      type: reply ? 19 : 0,
      author: store.me,
      content,
      timestamp: new Date().toISOString(),
      attachments: attachments.map((f) => ({ id: f.name, filename: f.name, size: f.size, local: true })),
      embeds: [],
      mentions: [],
      reactions: [],
      message_reference: reply ? { message_id: reply.id, channel_id: cid } : undefined,
      referenced_message: reply || undefined,
      rf_name: myName(),
      rf_color: null,
      rf_mentions_me: false,
      pending: true,
      _send: { content, reply, attachments },
    };
    const st = store.channelState(cid);
    insertSorted(st.list, local);
    if (cid === channelId) {
      stick = true;
      if (st.list[st.list.length - 1] === local) appendLast(local);
      else renderAll();
      scrollToBottom();
    }
    try {
      const payload = attachments.length
        ? await Promise.all(attachments.map(async (f) => ({ name: f.name, mime: f.mime, data: await fileToBase64(f.file) })))
        : null;
      const msg = await api.sendMessage(cid, content, nonce, reply ? reply.id : null, payload);
      const still = st.list.includes(local);
      if (still) replaceLocal(cid, local, msg);
      else if (!st.list.some((x) => x.id === msg.id)) onMessageCreate(msg);
    } catch (err) {
      local.pending = false;
      local.failed = true;
      local.error = errorText(err);
      nodeCache.delete(local);
      if (cid === channelId) rerender(local);
    }
  }

  function retry(m) {
    const { content, reply, attachments } = m._send || {};
    discard(m);
    send(m.channel_id, content || '', reply || null, attachments || []);
  }

  function discard(m) {
    const st = store.channelState(m.channel_id);
    st.list = st.list.filter((x) => x !== m);
    if (m.channel_id === channelId) renderAll();
  }

  function lastOwnMessage() {
    if (!channelId) return null;
    const list = store.channelState(channelId).list;
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i];
      if (isOwn(m) && !m.pending && !m.failed && !isSystem(m)) return m;
    }
    return null;
  }

  // ------------------------------------------------------------ Ereignisse
  textarea.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !isTouch()) {
      e.preventDefault();
      submit();
    } else if (e.key === 'Escape' && mode) {
      e.preventDefault();
      e.stopPropagation();
      cancelMode();
    } else if (e.key === 'ArrowUp' && !textarea.value && !mode) {
      const own = lastOwnMessage();
      if (own) {
        e.preventDefault();
        startEdit(own);
      }
    }
  });

  textarea.addEventListener('input', () => {
    autosize();
    updateSendState();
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
    if (scroller.scrollTop < 400) loadOlder();
  }, { passive: true });

  const ro = new ResizeObserver(() => { if (stick && channelId) scrollToBottom(); });
  ro.observe(inner);
  ro.observe(scroller);

  // Klicks in Nachrichten: Spoiler, Bilder, Code kopieren
  inner.addEventListener('click', (e) => {
    const spoiler = e.target.closest('.spoiler');
    if (spoiler && !spoiler.classList.contains('revealed')) {
      spoiler.classList.add('revealed');
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const copy = e.target.closest('.copy[data-copy]');
    if (copy) {
      copyText(copy.dataset.copy).then((ok) => ok && toast('Code kopiert'));
      return;
    }
    const media = e.target.closest('button.media');
    if (media) {
      if (media.classList.contains('spoilered')) {
        media.classList.remove('spoilered');
        return;
      }
      if (media.dataset.full) {
        lightbox(media.dataset.full, {
          originalUrl: media.dataset.original || (media.dataset.full.startsWith('https:') ? media.dataset.full : null),
          onOpenExternal: (url) => api.openExternal(url).catch((err) => toast(errorText(err), 'error')),
        });
      }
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
      !m.failed && canReact() ? btn('smile', 'Reaktion hinzufügen', (b) => reactMenu(m, b)) : null,
      !m.failed && canSend() ? btn('reply', 'Antworten', () => startReply(m)) : null,
      !m.failed && isOwn(m) ? btn('pencil', 'Bearbeiten', () => startEdit(m)) : null,
      btn('dots', 'Weitere Aktionen', (b) => openMenu(m, b)),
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
    onMembers,
    onTyping,
    maybeAck,
    jumpTo,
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
