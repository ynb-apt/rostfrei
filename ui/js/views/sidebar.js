// Server-Leiste, Kanalliste, Direktnachrichten und Nutzerleiste.
// Ungelesen-Änderungen werden direkt an den vorhandenen Elementen
// aktualisiert, statt alles neu aufzubauen.

import { h, clear, avatarEl, userAvatarUrl, guildIconUrl, groupIconUrl, firstGrapheme, PRESENCES } from '../util.js';
import { logoUrl } from '../appearance.js';
import { icon, channelIcon } from '../icons.js';
import { store } from '../store.js';
import { plainPreview } from '../markdown.js';
import { menu } from './overlay.js';
import { t, tn } from '../i18n.js';

const TEXT_KINDS = new Set([0, 5]);
const topicCtx = { channelName: (id) => (store.channel(id) || {}).name || null };

function badgeText(n) {
  return n > 99 ? '99+' : String(n);
}

function setBadge(holder, count) {
  let badge = holder.querySelector(':scope > .badge');
  if (!count) {
    if (badge) badge.remove();
    return;
  }
  if (!badge) {
    badge = h('span.badge');
    holder.append(badge);
  }
  badge.textContent = badgeText(count);
}

export function createSidebar({ onSelectGuild, onSelectChannel, onOpenSettings, onSetStatus }) {
  const rail = h('nav.rail', { 'aria-label': t('sidebar.servers') });
  const title = h('div.title');
  const list = h('div.channel-list');
  const userbar = h('div.userbar');
  const sidebar = h('aside.sidebar', null, h('div.sidebar-head', null, title), list, userbar);

  /** id → Element der Server-Leiste ('@me' für Direktnachrichten) */
  const railEls = new Map();
  /** Kanal-ID → Element der aktuellen Liste */
  const listEls = new Map();

  // ------------------------------------------------------------ Server-Leiste
  function renderRail() {
    clear(rail);
    railEls.clear();
    rail.append(railItem('@me', t('sidebar.dms'), h('img.app-logo', { src: logoUrl(), alt: '' }), 'home'));
    rail.append(h('div.rail-sep'));
    for (const g of store.guilds) {
      const url = guildIconUrl(g);
      const content = url && store.settings.loadMedia !== false
        ? h('img', { src: url, alt: '', loading: 'lazy' })
        : guildInitials(g.name);
      rail.append(railItem(g.id, g.name, content, g.unavailable ? 'unavailable' : null));
    }
    updateRail();
  }

  function railItem(id, label, content, extra) {
    const item = h(`div.rail-item${extra ? '.' + extra : ''}`, null,
      h('span.rail-pill'),
      h('button', { type: 'button', title: label, 'aria-label': label, onClick: () => onSelectGuild(id) }, content));
    railEls.set(id, item);
    return item;
  }

  function updateRail() {
    const active = store.view.guildId;
    const home = railEls.get('@me');
    if (home) {
      const mentions = store.dms.reduce((n, d) => n + (d.muted ? 0 : d.mentions || 0), 0);
      home.classList.toggle('active', active === '@me');
      home.classList.toggle('unread', store.dms.some((d) => d.unread && !d.muted));
      home.querySelector('button').setAttribute('aria-current', active === '@me' ? 'page' : 'false');
      setBadge(home, mentions);
    }
    for (const g of store.guilds) {
      const item = railEls.get(g.id);
      if (!item) continue;
      item.classList.toggle('active', active === g.id);
      item.classList.toggle('unread', !!g.unread && !g.muted);
      item.classList.toggle('muted', !!g.muted);
      item.querySelector('button').setAttribute('aria-current', active === g.id ? 'page' : 'false');
      setBadge(item, g.mentions || 0);
    }
  }

  // -------------------------------------------------------------- Kanalliste
  function renderList() {
    const gid = store.view.guildId;
    clear(list);
    listEls.clear();
    if (gid === '@me') {
      title.textContent = t('sidebar.dms');
      if (!store.me) list.append(h('div.list-empty', null, h('span.spinner')));
      else if (!store.dms.length) list.append(h('div.list-empty', { text: t('sidebar.noDms') }));
      for (const dm of store.dms) list.append(dmItem(dm));
      updateList();
      return;
    }
    const guild = store.guild(gid);
    title.textContent = guild ? guild.name : '';
    const channels = store.channels.get(gid);
    if (!channels) {
      list.append(h('div.list-empty', null, h('span.spinner')));
      return;
    }
    if (!channels.length) {
      list.append(h('div.list-empty', { text: t('sidebar.noChannels') }));
      return;
    }
    let collapsed = false;
    let categoryId = null;
    for (const c of channels) {
      if (c.kind === 4) {
        categoryId = c.id;
        collapsed = store.collapsed.has(c.id);
        list.append(h(`button.category${collapsed ? '.collapsed' : ''}`, {
          type: 'button',
          'aria-expanded': String(!collapsed),
          onClick: () => { store.toggleCollapsed(c.id); renderList(); },
        }, icon('chevron'), h('span', { text: c.name })));
        continue;
      }
      // In eingeklappten Kategorien nur aktive oder ungelesene Kanäle zeigen
      const hidden = collapsed && c.parent_id === categoryId && store.view.channelId !== c.id
        && !c.mentions && !(c.unread && !c.muted);
      if (!hidden) list.append(channelItem(c));
    }
    updateList();
  }

  function channelItem(c) {
    const textual = TEXT_KINDS.has(c.kind);
    const el = h(`button.chan${textual ? '' : '.disabled'}${c.muted ? '.muted' : ''}`, {
      type: 'button',
      title: textual ? (c.topic ? `${c.name} – ${plainPreview(c.topic, topicCtx, 200)}` : c.name) : t('sidebar.unsupportedChannel'),
      'aria-disabled': textual ? null : 'true',
      onClick: () => { if (textual) onSelectChannel(c.id); },
    },
      channelIcon(c.kind),
      h('span.name', { text: c.name }),
      c.nsfw ? h('span.tag', { text: '18+' }) : null);
    listEls.set(c.id, el);
    return el;
  }

  function dmItem(dm) {
    const first = dm.recipients[0];
    const avatar = dm.kind === 3
      ? avatarEl(groupIconUrl(dm), dm.name, dm.id)
      : avatarEl(userAvatarUrl(first, 64), dm.name, first ? first.id : dm.id);
    const sub = dm.kind === 3 ? tn('sidebar.members', dm.recipients.length + 1) : (first && first.bot ? t('messages.tagBot') : null);
    const el = h(`button.chan.dm-item${dm.muted ? '.muted' : ''}`, { type: 'button', onClick: () => onSelectChannel(dm.id) },
      avatar,
      h('span.name', null, dm.name, sub ? h('span.sub', { text: sub }) : null));
    listEls.set(dm.id, el);
    return el;
  }

  function updateList() {
    const gid = store.view.guildId;
    const source = gid === '@me' ? store.dms : (store.channels.get(gid) || []);
    for (const c of source) {
      const el = listEls.get(c.id);
      if (!el) continue;
      const active = store.view.channelId === c.id;
      el.classList.toggle('active', active);
      el.classList.toggle('unread', !!c.unread && !c.muted);
      el.setAttribute('aria-current', active ? 'page' : 'false');
      setBadge(el, c.mentions || 0);
    }
  }

  // -------------------------------------------------------------- Nutzerleiste
  function renderUserbar() {
    const me = store.me;
    const state = store.status.state;
    const name = me ? (me.global_name || me.username) : '…';
    const presence = PRESENCES.includes(store.settings.status) ? store.settings.status : 'auto';
    // Verbunden: gewählter Status; sonst der Verbindungszustand
    const line = state === 'connected' && presence !== 'auto'
      ? [h(`span.presence.${presence}`), t(`presence.${presence}`)]
      : [h(`span.dot.${state}`), t(`status.${state}`)];
    const who = h('button.who', {
      type: 'button',
      title: t('presence.change'),
      'aria-label': `${name} – ${t('presence.change')}`,
      onClick: () => menu({
        anchor: who,
        items: PRESENCES.map((p) => ({
          label: [h(`span.presence.${p}`), t(`presence.${p}`), p === presence ? icon('check') : null],
          action: () => onSetStatus && onSetStatus(p),
        })),
      }),
    },
    avatarEl(me ? userAvatarUrl(me, 64) : null, name, me ? me.id : 'x', 'sm'),
    h('span.who-text', null, h('b', { text: name }), h('small', null, line)));
    const viaProxy = store.settings.proxyMode && store.settings.proxyMode !== 'off';
    userbar.replaceChildren(...[
      who,
      viaProxy ? h('span.tor-badge', { title: t('presence.viaProxy'), role: 'img', 'aria-label': t('presence.viaProxy') }, icon('shield')) : null,
      h('button.icon-btn', { type: 'button', title: t('settings.title'), 'aria-label': t('settings.title'), onClick: onOpenSettings }, icon('sliders')),
    ].filter(Boolean));
  }

  function render() {
    renderRail();
    renderList();
    renderUserbar();
  }

  return { rail, sidebar, render, renderRail, updateRail, renderList, updateList, renderUserbar };
}

function guildInitials(name) {
  const words = name.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  const text = words.length ? words.slice(0, 3).map((w) => [...w][0]).join('') : firstGrapheme(name) || '?';
  return h('span', { text });
}
