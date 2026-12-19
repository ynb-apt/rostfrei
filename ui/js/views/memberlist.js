// Mitgliederliste rechts neben dem Chat: in Server-Kanälen von Discord
// (abschnittsweise geladen, nur sichtbare Zeilen im DOM), in Gruppen-DMs die
// Teilnehmer. Auf schmalen Bildschirmen eine Schublade bzw. eigene Seite.

import { api, errorText } from '../api.js';
import { t } from '../i18n.js';
import { icon } from '../icons.js';
import { store } from '../store.js';
import { h } from '../util.js';
import { activityText, avatarWithStatus } from './friends.js';

const ROW = 44;
const CHUNK = 100;
const OVERSCAN = 8;
const TEXT_KINDS = new Set([0, 5, 10, 11, 12]);

/** Wofür eine Mitgliederliste möglich ist: { guildId, channelId } | { dm } | null */
export function memberTarget(channel) {
  if (!channel) return null;
  if (channel.isDm) return channel.kind === 3 ? { dm: channel } : null;
  // Threads und Forenbeiträge: die Liste ihres Kanals
  if (channel.thread && channel.parent_id) return { guildId: channel.guildId, channelId: channel.parent_id };
  return TEXT_KINDS.has(channel.kind) ? { guildId: channel.guildId, channelId: channel.id } : null;
}

function ownStatus() {
  const s = store.settings && store.settings.status;
  if (s === 'invisible') return 'offline';
  return s === 'idle' || s === 'dnd' ? s : 'online';
}

export function createMemberList(app) {
  // app: { onClose(), showProfile(user, anchor, guildId) }
  let target = null;
  let rows = new Map();
  let total = 0;
  let ready = false;
  let sentKey = '';
  let rangeTimer = 0;
  let frame = 0;
  const nodes = new Map();

  const closeBtn = h('button.icon-btn.ml-close', { type: 'button', title: t('common.close'), 'aria-label': t('common.close'), onClick: () => app.onClose() }, icon('x'));
  const countEl = h('small.ml-count');
  const inner = h('div.ml-inner');
  const statusEl = h('div.ml-status', { hidden: true });
  const scroller = h('div.ml-scroll', { role: 'list', onScroll: () => schedule() }, inner, statusEl);
  const el = h('aside.member-list', { hidden: true, 'aria-label': t('members.title') },
    h('header.ml-head', null, icon('people'), h('span.ml-title', { text: t('members.title') }), countEl, closeBtn),
    scroller);
  const backdrop = h('div.ml-backdrop', { hidden: true, onClick: () => app.onClose() });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && el.classList.contains('drawer')) {
      e.stopPropagation();
      app.onClose();
    }
  });

  function sameTarget(next) {
    if (!target || !next) return false;
    if (target.dm || next.dm) return !!(target.dm && next.dm && target.dm.id === next.dm.id);
    return target.channelId === next.channelId;
  }

  function reset() {
    rows = new Map();
    total = 0;
    ready = false;
    sentKey = '';
    clearTimeout(rangeTimer);
    for (const n of nodes.values()) n.remove();
    nodes.clear();
    inner.style.height = '0px';
    countEl.textContent = '';
    statusEl.hidden = true;
    scroller.scrollTop = 0;
  }

  function open(next, drawer) {
    el.classList.toggle('drawer', !!drawer);
    backdrop.hidden = !drawer;
    const wasHidden = el.hidden;
    el.hidden = false;
    if (sameTarget(next)) {
      if (target.dm) {
        target = next;
        fillDm();
      } else if (wasHidden) {
        render();
      }
      return;
    }
    if (target && !target.dm && next.dm) api.closeMemberList().catch(() => {});
    target = next;
    reset();
    if (target.dm) fillDm();
    else {
      render();
      subscribe([[0, CHUNK - 1]]);
    }
  }

  function close() {
    if (el.hidden && !target) return;
    if (target && !target.dm) api.closeMemberList().catch(() => {});
    target = null;
    reset();
    el.hidden = true;
    backdrop.hidden = true;
  }

  function fillDm() {
    const dm = target.dm;
    const people = [...dm.recipients];
    if (store.me && !people.some((u) => u.id === store.me.id)) people.push(store.me);
    const friendOf = (id) => (store.friends || []).find((f) => f.user.id === id && f.kind === 1);
    const list = people
      .map((u) => {
        const isMe = !!store.me && u.id === store.me.id;
        const f = friendOf(u.id);
        return {
          user_id: u.id,
          name: u.global_name || u.username,
          username: u.username,
          color: null,
          avatar: null,
          user_avatar: u.avatar,
          bot: !!u.bot,
          owner: false,
          status: isMe ? ownStatus() : (f ? f.status : null),
          activity: f ? f.activity : null,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    rows = new Map([[0, { index: 0, group: { id: 'members', name: null, count: list.length } }]]);
    list.forEach((member, i) => rows.set(i + 1, { index: i + 1, member }));
    total = rows.size;
    ready = true;
    countEl.textContent = String(list.length);
    render();
  }

  // ------------------------------------------------------------- Discord
  function subscribe(ranges) {
    if (!target || target.dm) return;
    sentKey = JSON.stringify(ranges);
    const { guildId, channelId } = target;
    api.openMemberList(guildId, channelId, ranges)
      .then((view) => { if (view) update(view); })
      .catch((err) => {
        if (!target || target.channelId !== channelId) return;
        statusEl.textContent = errorText(err);
        statusEl.hidden = false;
      });
  }

  /** Sichtbare Abschnitte abonnieren: immer den ersten, dazu die sichtbaren (max. 3). */
  function wantRanges(first, last) {
    const chunks = [...new Set([0, Math.floor(first / CHUNK), Math.floor(last / CHUNK)])].sort((a, b) => a - b).slice(0, 3);
    const ranges = chunks.map((c) => [c * CHUNK, c * CHUNK + CHUNK - 1]);
    if (JSON.stringify(ranges) === sentKey) return;
    clearTimeout(rangeTimer);
    rangeTimer = setTimeout(() => subscribe(ranges), 150);
  }

  function update(view) {
    if (!target || target.dm || view.channel_id !== target.channelId) return;
    ready = view.ready;
    rows = new Map(view.rows.map((r) => [r.index, r]));
    total = view.total;
    countEl.textContent = ready ? String(view.member_count || '') : '';
    statusEl.hidden = true;
    render();
  }

  /** Neue Gateway-Sitzung: das Abo neu senden. */
  function resubscribe() {
    if (!target || target.dm || el.hidden) return;
    const ranges = sentKey ? JSON.parse(sentKey) : [[0, CHUNK - 1]];
    subscribe(ranges);
  }

  // ------------------------------------------------------------ Anzeige
  function groupName(g) {
    if (g.id === 'online') return t('members.online');
    if (g.id === 'offline') return t('members.offline');
    if (g.id === 'members') return t('members.title');
    return g.name || t('common.unknown');
  }

  function renderRow(index, row) {
    const style = { top: `${index * ROW}px` };
    if (!row) return h('div.ml-row.loading', { style, 'aria-hidden': 'true' }, h('span.ml-skel-av'), h('span.ml-skel-text'));
    if (row.group) return h('div.ml-group', { style, role: 'heading', 'aria-level': '3' }, h('span', { text: `${groupName(row.group)} – ${row.group.count}` }));
    const m = row.member;
    const guildId = target && !target.dm ? target.guildId : null;
    const user = { id: m.user_id, username: m.username, global_name: m.name, avatar: m.user_avatar, bot: m.bot };
    const sub = activityText(m.activity);
    const node = h(`button.ml-row${m.status === 'offline' ? '.offline' : ''}`, {
      type: 'button',
      style,
      role: 'listitem',
      'data-uid': m.user_id,
      onClick: () => app.showProfile(user, node, guildId),
    },
    avatarWithStatus(user, m.name, m.status, '', guildId, m.avatar),
    h('span.ml-text', null,
      h('span.ml-name', null,
        h('b', { text: m.name, style: m.color ? { color: `#${m.color.toString(16).padStart(6, '0')}` } : null }),
        m.owner ? h('span.ml-owner', { title: t('members.owner'), role: 'img', 'aria-label': t('members.owner') }, icon('crown')) : null,
        m.bot ? h('span.tag', { text: t('messages.tagBot') }) : null),
      sub ? h('small.ml-sub', { text: sub }) : null));
    return node;
  }

  function schedule() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      render();
    });
  }

  function render() {
    if (el.hidden || !target) return;
    inner.style.height = `${total * ROW}px`;
    if (!total && !ready) {
      // Noch nichts da: ein paar Platzhalter
      for (let i = 0; i < 8; i++) {
        if (!nodes.has(i)) {
          const n = renderRow(i, null);
          n.dataset.key = '';
          inner.append(n);
          nodes.set(i, n);
        }
      }
      inner.style.height = `${8 * ROW}px`;
      return;
    }
    if (ready && !total) {
      for (const n of nodes.values()) n.remove();
      nodes.clear();
      statusEl.textContent = t('members.empty');
      statusEl.hidden = false;
      return;
    }
    const top = scroller.scrollTop;
    const height = scroller.clientHeight || 600;
    const first = Math.max(0, Math.floor(top / ROW) - OVERSCAN);
    const last = Math.min(total - 1, Math.ceil((top + height) / ROW) + OVERSCAN);
    for (const [i, n] of nodes) {
      if (i < first || i > last) {
        n.remove();
        nodes.delete(i);
      }
    }
    for (let i = first; i <= last; i++) {
      const row = rows.get(i);
      const key = row ? JSON.stringify(row) : '';
      const old = nodes.get(i);
      if (old && old.dataset.key === key) continue;
      const fresh = renderRow(i, row);
      fresh.dataset.key = key;
      // Fokus behalten, wenn eine Zeile neu gezeichnet wird
      const focused = old && old.contains(document.activeElement);
      if (old) old.replaceWith(fresh);
      else inner.append(fresh);
      nodes.set(i, fresh);
      if (focused && fresh.focus) fresh.focus({ preventScroll: true });
    }
    if (!target.dm) wantRanges(Math.floor(top / ROW), Math.min(total - 1, Math.ceil((top + height) / ROW)));
  }

  return {
    el,
    backdrop,
    open,
    close,
    update,
    resubscribe,
    /** Status von Freunden in Gruppen-DMs neu zeichnen */
    refresh() {
      if (target && target.dm && !el.hidden) fillDm();
    },
    get isOpen() {
      return !el.hidden;
    },
  };
}
