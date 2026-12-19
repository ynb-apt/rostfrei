// Server-Leiste, Kanalliste, Direktnachrichten und Nutzerleiste.
// Ungelesen-Änderungen werden direkt an den vorhandenen Elementen
// aktualisiert, statt alles neu aufzubauen.

import { h, clear, avatarEl, userAvatarUrl, guildIconUrl, groupIconUrl, firstGrapheme, PRESENCES } from '../util.js';
import { logoUrl } from '../appearance.js';
import { icon, channelIcon } from '../icons.js';
import { store } from '../store.js';
import { plainPreview } from '../markdown.js';
import { menu } from './overlay.js';
import { avatarWithStatus, incomingCount } from './friends.js';
import { t, tn } from '../i18n.js';

// Text, Ankündigungen und Foren lassen sich öffnen (Threads eigens)
const OPENABLE = new Set([0, 5, 15, 16]);
const topicCtx = { channelName: (id) => (store.channel(id) || {}).name || null };

const OPEN_FOLDERS_KEY = 'rf.openFolders';

/** Aufgeklappte Ordner (nur auf diesem Gerät, wie bei Discord) */
function openFolders() {
  try {
    const list = JSON.parse(localStorage.getItem(OPEN_FOLDERS_KEY) || '[]');
    return new Set(Array.isArray(list) ? list.filter((x) => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function saveOpenFolders(set) {
  try {
    localStorage.setItem(OPEN_FOLDERS_KEY, JSON.stringify([...set].slice(-200)));
  } catch {
    /* Speicher voll – egal */
  }
}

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

export function createSidebar({ onSelectGuild, onSelectChannel, onOpenSettings, onSetStatus, onOpenFriends }) {
  const rail = h('nav.rail', { 'aria-label': t('sidebar.servers') });
  const title = h('div.title');
  const list = h('div.channel-list');
  const userbar = h('div.userbar');
  const sidebar = h('aside.sidebar', null, h('div.sidebar-head', null, title), list, userbar);

  /** id → Element der Server-Leiste ('@me' für Direktnachrichten) */
  const railEls = new Map();
  /** Ordner-ID → { el, guildIds, open } */
  const folderEls = new Map();
  /** Kanal-ID → Element der aktuellen Liste */
  const listEls = new Map();

  // ------------------------------------------------------------ Server-Leiste
  function renderRail() {
    const top = rail.scrollTop;
    clear(rail);
    railEls.clear();
    folderEls.clear();
    rail.append(railItem('@me', t('sidebar.dms'), h('img.app-logo', { src: logoUrl(), alt: '' }), 'home'));
    rail.append(h('div.rail-sep'));
    // Server in Ordnern stehen zusammen an der Stelle ihres Ordners
    const folderOf = new Map();
    for (const f of store.folders) for (const gid of f.guild_ids) if (!folderOf.has(gid)) folderOf.set(gid, f);
    const open = openFolders();
    const done = new Set();
    for (const g of store.guilds) {
      const f = folderOf.get(g.id);
      if (!f) {
        rail.append(guildItem(g));
      } else if (!done.has(f.id)) {
        done.add(f.id);
        rail.append(folderItem(f, open.has(f.id)));
      }
    }
    updateRail();
    rail.scrollTop = top;
  }

  function guildIcon(g) {
    const url = guildIconUrl(g);
    return url && store.settings.loadMedia !== false
      ? h('img', { src: url, alt: '', loading: 'lazy' })
      : guildInitials(g.name);
  }

  function guildItem(g) {
    return railItem(g.id, g.name, guildIcon(g), g.unavailable ? 'unavailable' : null);
  }

  function folderItem(f, isOpen) {
    const guilds = f.guild_ids.map((id) => store.guild(id)).filter(Boolean);
    const name = f.name || guilds.map((g) => g.name).join(', ');
    const label = t('sidebar.folder', { name });
    const content = isOpen
      ? icon('folder')
      : h('span.folder-grid', null, guilds.slice(0, 4).map((g) => h('span.folder-mini', null, guildIcon(g))));
    const head = h('div.folder-head', null,
      h('span.rail-pill'),
      h('button', {
        type: 'button', title: name, 'aria-label': label, 'aria-expanded': String(isOpen),
        onClick: () => toggleFolder(f.id),
      }, content));
    const el = h(`div.rail-folder${isOpen ? '.open' : ''}`, { dataset: { folder: f.id }, role: 'group', 'aria-label': label }, head);
    if (Number.isInteger(f.color)) el.style.setProperty('--folder-color', `#${f.color.toString(16).padStart(6, '0')}`);
    if (isOpen) el.append(...guilds.map(guildItem));
    folderEls.set(f.id, { el, guildIds: guilds.map((g) => g.id), open: isOpen });
    return el;
  }

  function toggleFolder(id) {
    const open = openFolders();
    if (open.has(id)) open.delete(id);
    else open.add(id);
    saveOpenFolders(open);
    renderRail();
    rail.querySelector(`.rail-folder[data-folder="${CSS.escape(id)}"] .folder-head button`)?.focus();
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
      // Wie bei Discord: offene Freundschaftsanfragen zählen mit
      const mentions = store.dms.reduce((n, d) => n + (d.muted ? 0 : d.mentions || 0), 0) + incomingCount();
      home.classList.toggle('active', active === '@me');
      home.classList.toggle('unread', store.dms.some((d) => d.unread && !d.muted));
      home.querySelector('button').setAttribute('aria-current', active === '@me' ? 'page' : 'false');
      setBadge(home, mentions);
    }
    // Zugeklappte Ordner zeigen, was in ihren Servern los ist
    for (const { el, guildIds, open } of folderEls.values()) {
      const head = el.querySelector('.folder-head');
      const guilds = open ? [] : guildIds.map((id) => store.guild(id)).filter(Boolean);
      head.classList.toggle('active', guilds.some((g) => g.id === active));
      head.classList.toggle('unread', guilds.some((g) => g.unread && !g.muted));
      setBadge(head, guilds.reduce((n, g) => n + (g.mentions || 0), 0));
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
  let renderedGuild = null;

  function renderList() {
    const gid = store.view.guildId;
    // Gleicher Server neu gezeichnet: die Scrollposition bleibt
    const keepTop = gid === renderedGuild ? list.scrollTop : 0;
    renderedGuild = gid;
    clear(list);
    listEls.clear();
    fillList(gid);
    list.scrollTop = keepTop;
  }

  function fillList(gid) {
    if (gid === '@me') {
      title.textContent = t('sidebar.dms');
      if (store.me) list.append(friendsItem());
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
      if (c.thread) {
        // Threads unter ihrem Kanal: nur beigetretene, offene – und der gerade gezeigte
        const active = store.view.channelId === c.id;
        if (!active && !(c.thread.joined && !c.thread.archived)) continue;
        if (collapsed && !active && !c.mentions && !(c.unread && !c.muted)) continue;
        list.append(threadItem(c));
        continue;
      }
      // In eingeklappten Kategorien nur aktive oder ungelesene Kanäle zeigen
      const hidden = collapsed && c.parent_id === categoryId && store.view.channelId !== c.id
        && !c.mentions && !(c.unread && !c.muted);
      if (!hidden) list.append(channelItem(c));
    }
    updateList();
  }

  function threadItem(c) {
    const el = h(`button.chan.thread-item${c.muted ? '.muted' : ''}`, {
      type: 'button',
      title: c.name,
      onClick: () => onSelectChannel(c.id),
    }, h('span.thread-branch', { 'aria-hidden': 'true' }), h('span.name', { text: c.name }));
    listEls.set(c.id, el);
    return el;
  }

  function channelItem(c) {
    const textual = OPENABLE.has(c.kind);
    const el = h(`button.chan${textual ? '' : '.disabled'}${c.muted ? '.muted' : ''}`, {
      type: 'button',
      title: textual ? (c.topic ? `${c.name} – ${plainPreview(c.topic, topicCtx, 200)}` : c.name) : t('sidebar.voiceUnsupported'),
      'aria-disabled': textual ? null : 'true',
      onClick: () => { if (textual) onSelectChannel(c.id); },
    },
      channelIcon(c.kind),
      h('span.name', { text: c.name }),
      c.nsfw ? h('span.tag', { text: '18+' }) : null);
    listEls.set(c.id, el);
    return el;
  }

  function friendsItem() {
    const el = h('button.chan.friends-item', { type: 'button', onClick: () => onOpenFriends && onOpenFriends() },
      icon('people'), h('span.name', { text: t('friends.title') }));
    listEls.set('friends', el);
    return el;
  }

  function dmItem(dm) {
    const first = dm.recipients[0];
    let avatar;
    if (dm.kind === 3) avatar = avatarEl(groupIconUrl(dm), dm.name, dm.id);
    else if (first) avatar = avatarWithStatus(first, dm.name, store.presenceOf(first.id));
    else avatar = avatarEl(null, dm.name, dm.id);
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
    const friendsEl = listEls.get('friends');
    if (friendsEl && gid === '@me') {
      const on = !!store.view.friends;
      friendsEl.classList.toggle('active', on);
      friendsEl.setAttribute('aria-current', on ? 'page' : 'false');
      setBadge(friendsEl, incomingCount());
    }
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
