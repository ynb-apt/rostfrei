// „Wer hat reagiert“: Liste der Reagierenden je Emoji; Moderation kann einzelne
// Reaktionen oder alle mit einem Emoji entfernen.

import { h, avatarEl, userAvatarUrl, emojiUrl } from '../util.js';
import { icon } from '../icons.js';
import { modal, toast } from './overlay.js';
import { store } from '../store.js';
import { api, errorText } from '../api.js';
import { openProfile } from './profile.js';
import { t, tn } from '../i18n.js';

const keyOf = (e) => (e.id ? `${e.name}:${e.id}` : e.name);

function emojiEl(e) {
  if (e.id && store.settings.loadMedia !== false) return h('img.emoji', { src: emojiUrl(e.id, e.animated), alt: `:${e.name}:`, loading: 'lazy' });
  return h('span.uemoji', { text: e.id ? `:${e.name}:` : e.name });
}

/** Dialog mit Reitern je Emoji; `emoji` wählt den Anfangsreiter, `canManage` erlaubt das Entfernen. */
export function showReactions(m, { guildId = null, emoji = null, onOpenDm = null, canManage = false } = {}) {
  const list = (m.reactions || []).filter((r) => r.emoji && r.count);
  if (!list.length) return null;
  const start = Math.max(0, emoji ? list.findIndex((r) => keyOf(r.emoji) === keyOf(emoji)) : 0);
  /** key → { users: [{ user, name, burst }], more: { normal, burst }, loading } */
  const cache = new Map();
  const counts = new Map(list.map((r) => [r, r.count]));
  let current = null;

  const tabs = h('div.react-tabs', { role: 'tablist', 'aria-label': t('reactions.title') });
  const body = h('div.pick-list.react-list', { role: 'tabpanel', 'aria-live': 'polite' });
  const buttons = list.map((r, i) => h('button.react-tab', {
    type: 'button', role: 'tab', 'aria-selected': 'false', title: r.emoji.id ? `:${r.emoji.name}:` : r.emoji.name,
    onClick: () => select(i),
    onKeydown: (e) => {
      const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      const next = (i + step + list.length) % list.length;
      select(next);
      buttons[next].focus();
    },
  }, emojiEl(r.emoji), h('span', { text: String(r.count) })));
  tabs.append(...buttons);

  async function load(r, more = false) {
    const key = keyOf(r.emoji);
    let entry = cache.get(key);
    if (!entry) {
      entry = { users: [], more: { normal: true, burst: !!(r.count_details && r.count_details.burst) }, loading: false, error: null };
      cache.set(key, entry);
    }
    if (entry.loading || (more && !entry.more.normal && !entry.more.burst)) return;
    entry.loading = true;
    entry.error = null;
    render();
    try {
      // Erst normale Reaktionen, dann Super-Reaktionen
      const burst = !entry.more.normal;
      const own = entry.users.filter((u) => !!u.burst === burst);
      const after = own.length ? own[own.length - 1].user.id : null;
      const page = await api.reactionUsers(m.channel_id, m.id, key, burst, after);
      const seen = new Set(entry.users.map((u) => u.user.id));
      for (const u of page.users) if (!seen.has(u.user.id)) entry.users.push({ ...u, burst });
      if (burst) entry.more.burst = page.more;
      else entry.more.normal = page.more;
    } catch (err) {
      entry.error = errorText(err);
    } finally {
      entry.loading = false;
    }
    if (current === r) render();
  }

  /** Eine Reaktion (u) oder alle mit diesem Emoji (u = null) entfernen */
  async function remove(r, u, btn) {
    const ids = { channel: m.channel_id, message: m.id, emoji_key: keyOf(r.emoji) };
    btn.disabled = true;
    try {
      if (!u) await api.request('clearReaction', { ids });
      else if (store.me && store.me.id === u.user.id && !u.burst) await api.setReaction(m.channel_id, m.id, ids.emoji_key, false);
      else await api.request(u.burst ? 'removeBurst' : 'removeReaction', { ids: { ...ids, user: u.user.id } });
    } catch (err) {
      btn.disabled = false;
      toast(errorText(err), 'error');
      return;
    }
    const entry = cache.get(ids.emoji_key);
    counts.set(r, u ? Math.max(0, counts.get(r) - 1) : 0);
    entry.users = u ? entry.users.filter((x) => x !== u) : [];
    if (!u) entry.more = { normal: false, burst: false };
    const at = list.indexOf(r);
    buttons[at].lastChild.textContent = String(counts.get(r));
    if (counts.get(r)) render();
    else {
      buttons[at].hidden = true;
      const left = list.findIndex((x) => counts.get(x));
      if (left === -1) dlg.close();
      else select(left);
    }
  }

  function render() {
    if (!current) return;
    const entry = cache.get(keyOf(current.emoji));
    if (!entry) return;
    const rows = entry.users.map((u) => {
      const name = u.name || u.user.global_name || u.user.username;
      const open = h('button.pick-row.react-row', {
        type: 'button',
        onClick: (e) => openProfile({
          user: u.user,
          guildId,
          anchor: e.currentTarget,
          onOpenDm: onOpenDm ? (id) => { dlg.close(); onOpenDm(id); } : null,
        }),
      },
      avatarEl(userAvatarUrl(u.user, 32), name, u.user.id, 'xs'),
      h('span.pick-name', null, name, h('small', { text: `@${u.user.username}` })),
      u.burst ? h('small.react-super', { text: t('reactions.super') }) : null);
      if (!canManage && !(store.me && store.me.id === u.user.id)) return open;
      const label = t('reactions.remove', { name });
      return h('div.react-line', null, open,
        h('button.icon-btn', { type: 'button', title: label, 'aria-label': label, onClick: (e) => remove(current, u, e.currentTarget) }, icon('x')));
    });
    if (entry.loading) rows.push(h('div.panel-empty', null, h('span.spinner')));
    else if (entry.error) rows.push(h('div.list-empty.error', { text: entry.error }));
    else if (entry.more.normal || entry.more.burst) {
      rows.push(h('button.btn.small.ghost.react-more', { type: 'button', text: t('reactions.more'), onClick: () => load(current, true) }));
    } else if (!rows.length) rows.push(h('div.list-empty', { text: t('reactions.none') }));
    if (canManage && entry.users.length) {
      rows.push(h('button.btn.small.ghost.react-more.danger-text', { type: 'button', text: t('reactions.clearOne'), onClick: (e) => remove(current, null, e.currentTarget) }));
    }
    body.replaceChildren(...rows);
  }

  function select(i) {
    current = list[i];
    buttons.forEach((b, j) => {
      b.setAttribute('aria-selected', String(j === i));
      b.tabIndex = j === i ? 0 : -1;
    });
    const entry = cache.get(keyOf(current.emoji));
    if (!entry) load(current);
    else render();
  }

  const total = list.reduce((n, r) => n + r.count, 0);
  const dlg = modal({
    title: t('reactions.title'),
    body: h('div.react-dialog', null, tabs, body, h('small.hint', { text: tn('reactions.total', total) })),
  });
  select(start);
  return dlg;
}
