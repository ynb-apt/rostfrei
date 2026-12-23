// Schnellwechsler (Strg+K): Server, Kanäle und Direktnachrichten per Tastatur finden.
// Präfixe grenzen ein: # Kanäle, @ Direktnachrichten, * Server.

import { h, avatarEl, userAvatarUrl, guildIconUrl, groupIconUrl } from '../util.js';
import { channelIcon } from '../icons.js';
import { modal } from './overlay.js';
import { store } from '../store.js';
import { api } from '../api.js';
import { t } from '../i18n.js';

const MAX_ROWS = 50;
const PREFIX = { '#': 'channel', '@': 'dm', '*': 'guild' };

let nav = {
  selectGuild: async () => {},
  openChannel: async () => {},
};
let current = null;

/** Navigation der App; einmal beim Start. */
export function initSwitcher(next) {
  nav = { ...nav, ...next };
}

export function switcherOpen() {
  return !!current;
}

/** Strg+K: öffnen, beim zweiten Mal schließen. */
export function toggleSwitcher() {
  if (current) current.close();
  else openSwitcher();
}

/** Platz eines Treffers: 0 = gleich, 1 = Anfang, 2 = Wortanfang, 3 = enthalten, 4 = Buchstabenfolge; -1 = keiner. */
export function matchRank(name, q) {
  const n = name.toLocaleLowerCase();
  if (!q) return 3;
  if (n === q) return 0;
  if (n.startsWith(q)) return 1;
  const at = n.indexOf(q);
  if (at > 0) return /[\s\-_./·:]/.test(n[at - 1]) ? 2 : 3;
  let i = 0;
  for (const ch of n) {
    if (ch === q[i]) i++;
    if (i === q.length) return 4;
  }
  return -1;
}

function dmPic(dm) {
  if (dm.kind === 3) return avatarEl(groupIconUrl(dm, 32), dm.name, dm.id, 'xs');
  const u = dm.recipients[0] || { id: dm.id };
  return avatarEl(userAvatarUrl(u, 32), dm.name, u.id, 'xs');
}

function guildPic(g) {
  return avatarEl(guildIconUrl(g, 32), g.name, g.id, 'xs');
}

/** Alle Ziele: Direktnachrichten, Kanäle (aus dem Index des Kerns) und Server. */
function collect(index) {
  const guildName = new Map(store.guilds.map((g) => [g.id, g.name]));
  const items = [];
  for (const dm of store.dms) {
    items.push({
      type: 'dm', id: dm.id, name: dm.name, sub: dm.kind === 3 ? t('switcher.group') : t('switcher.dm'),
      unread: dm.unread && !dm.muted, mentions: dm.mentions || 0, favorite: dm.favorite, pic: () => dmPic(dm),
      keys: [dm.name, ...dm.recipients.map((u) => u.username)],
    });
  }
  for (const c of index) {
    const gname = guildName.get(c.guild_id);
    if (!gname) continue;
    items.push({
      type: 'channel', id: c.id, guildId: c.guild_id, name: c.name, sub: c.parent ? `${gname} · ${c.parent}` : gname,
      unread: c.unread && !c.muted, mentions: c.mentions || 0, favorite: c.favorite, pic: () => h('span.pick-icon', null, channelIcon(c.kind)),
      keys: [c.name],
    });
  }
  for (const g of store.guilds) {
    if (g.unavailable) continue;
    items.push({
      type: 'guild', id: g.id, name: g.name, sub: t('switcher.server'),
      unread: g.unread && !g.muted, mentions: g.mentions || 0, pic: () => guildPic(g), keys: [g.name],
    });
  }
  return items;
}

/** Treffer für eine Eingabe; ohne Suchbegriff zuerst Ungelesenes, dann Favoriten und die letzten Unterhaltungen. */
export function rankItems(items, query) {
  let q = query.trim();
  let only = null;
  if (PREFIX[q[0]]) {
    only = PREFIX[q[0]];
    q = q.slice(1).trim();
  }
  q = q.toLocaleLowerCase();
  const pool = only ? items.filter((x) => x.type === only) : items;
  if (!q) {
    if (only) return pool.slice(0, MAX_ROWS);
    const unread = pool.filter((x) => x.mentions || (x.unread && x.type !== 'guild'))
      .sort((a, b) => b.mentions - a.mentions);
    const rest = pool.filter((x) => (x.favorite || x.type === 'dm') && !unread.includes(x))
      .sort((a, b) => !!b.favorite - !!a.favorite);
    return [...unread, ...rest].slice(0, MAX_ROWS);
  }
  const order = { dm: 0, channel: 1, guild: 2 };
  return pool
    .map((x) => {
      const ranks = x.keys.map((k) => matchRank(k || '', q)).filter((r) => r >= 0);
      return { x, rank: ranks.length ? Math.min(...ranks) : -1 };
    })
    .filter((r) => r.rank >= 0)
    .sort((a, b) => a.rank - b.rank || b.x.mentions - a.x.mentions || order[a.x.type] - order[b.x.type]
      || a.x.name.length - b.x.name.length)
    .slice(0, MAX_ROWS)
    .map((r) => r.x);
}

export function openSwitcher() {
  if (current) return current;
  const input = h('input.field.switch-input', {
    type: 'search', autocomplete: 'off', spellcheck: 'false',
    placeholder: t('switcher.placeholder'), 'aria-label': t('switcher.placeholder'),
    role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'rf-switch-list', 'aria-autocomplete': 'list',
  });
  const list = h('div.switch-list', { id: 'rf-switch-list', role: 'listbox', 'aria-label': t('switcher.results') });
  const hint = h('p.switch-hint', { text: t('switcher.hint') });
  let items = collect([]);
  let rows = [];
  let sel = 0;

  function select(i, scroll = true) {
    if (!rows.length) return;
    sel = (i + rows.length) % rows.length;
    [...list.children].forEach((el, j) => {
      el.classList.toggle('on', j === sel);
      el.setAttribute('aria-selected', String(j === sel));
    });
    const el = list.children[sel];
    if (el) {
      input.setAttribute('aria-activedescendant', el.id);
      if (scroll) el.scrollIntoView({ block: 'nearest' });
    }
  }

  function render() {
    rows = rankItems(items, input.value);
    sel = 0;
    list.replaceChildren(...(rows.length ? rows.map((x, i) => h('div.switch-row', {
      id: `rf-switch-${i}`, role: 'option', 'aria-selected': 'false',
      onMousemove: () => { if (sel !== i) select(i, false); },
      onClick: () => choose(x),
    },
    x.pic(),
    h('span.pick-name', null, x.name, h('small', { text: x.sub })),
    x.mentions ? h('span.badge', { text: x.mentions > 99 ? '99+' : String(x.mentions) }) : x.unread ? h('span.switch-dot') : null,
    )) : [h('div.list-empty', { text: t('switcher.none') })]));
    if (rows.length) select(0);
    else input.removeAttribute('aria-activedescendant');
  }

  function choose(x) {
    dlg.close();
    if (x.type === 'guild') nav.selectGuild(x.id);
    else nav.openChannel(x.id, x.type === 'dm' ? '@me' : x.guildId);
  }

  input.addEventListener('input', render);
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)) {
      e.preventDefault();
      select(sel + 1);
    } else if (e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey)) {
      e.preventDefault();
      select(sel - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (rows[sel]) choose(rows[sel]);
    }
  });

  const dlg = modal({
    title: t('switcher.title'),
    body: h('div.switcher', null, input, list, hint),
    onClose: () => { current = null; },
  });
  dlg.card.classList.add('switcher-modal');
  current = dlg;
  render();
  setTimeout(() => input.focus(), 20);
  api.getSwitchIndex().then((index) => {
    if (current !== dlg) return;
    items = collect(Array.isArray(index) ? index : []);
    const keep = rows[sel] ? rows[sel].id : null;
    render();
    const i = rows.findIndex((x) => x.id === keep);
    if (i > 0 && !input.value.trim()) select(i);
  }).catch(() => {});
  return dlg;
}

