// Server-Leiste, Kanalliste, Direktnachrichten und Nutzerleiste.
// Ungelesen-Änderungen werden direkt an den vorhandenen Elementen
// aktualisiert, statt alles neu aufzubauen.

import { h, clear, avatarEl, userAvatarUrl, guildIconUrl, groupIconUrl, firstGrapheme, isTouch, PRESENCES } from '../util.js';
import { logoUrl } from '../appearance.js';
import { icon, channelIcon } from '../icons.js';
import { showInbox } from './inbox.js';
import { store } from '../store.js';
import { hasDraft } from '../drafts.js';
import { plainPreview } from '../markdown.js';
import { menu, toast } from './overlay.js';
import { incomingCount } from './friends.js';
import { avatarWithStatus } from './people.js';
import { guildMenu, folderMenu, channelMenu, dmMenu, joinDialog, moveInRail, friendPicker, showEvents } from './manage.js';
import { dropChannel } from './channeladmin.js';
import { customStatusDialog, clearCustomStatus, statusLineEl } from './status.js';
import { toggleSwitcher } from './switcher.js';
import { messageRequests, requestsDialog, requestsCount, requestsLabel } from './requests.js';
import { createVoicePanel, muteButtons, voiceMemberMenu } from './call.js';
import { voice, isIn, isVoiceKind, userVolume } from '../voice.js';
import { errorText } from '../api.js';
import { t, tn } from '../i18n.js';

// Text, Ankündigungen, Sprache, Bühnen und Foren lassen sich öffnen (Threads eigens)
const OPENABLE = new Set([0, 2, 5, 13, 15, 16]);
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

const pointAnchor = (x, y) => ({ getBoundingClientRect: () => ({ left: x, right: x, top: y, bottom: y }) });

/**
 * Kontextmenüs per Rechtsklick und langem Drücken für alle Elemente mit
 * data-menu in `container`; open(el, anchor) – anchor null auf Touch-Geräten.
 */
function bindMenus(container, open) {
  let timer = null;
  // Zeitpunkt des letzten langen Drückens: Android schickt danach oft noch ein contextmenu
  let fired = 0;
  let pressOpened = false;
  let start = null;
  container.addEventListener('contextmenu', (e) => {
    const el = e.target.closest('[data-menu]');
    if (!el || !container.contains(el)) return;
    e.preventDefault();
    if (Date.now() - fired < 800) return;
    open(el, isTouch() ? null : pointAnchor(e.clientX, e.clientY));
  });
  container.addEventListener('touchstart', (e) => {
    const el = e.target.closest('[data-menu]');
    clearTimeout(timer);
    if (!el || e.touches.length !== 1) return;
    start = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    pressOpened = false;
    timer = setTimeout(() => {
      timer = null;
      fired = Date.now();
      pressOpened = true;
      if (navigator.vibrate) navigator.vibrate(12);
      open(el, null);
    }, 550);
  }, { passive: true });
  container.addEventListener('touchmove', (e) => {
    if (!timer || !start) return;
    const t0 = e.touches[0];
    if (Math.abs(t0.clientX - start.x) > 10 || Math.abs(t0.clientY - start.y) > 10) {
      clearTimeout(timer);
      timer = null;
    }
  }, { passive: true });
  container.addEventListener('touchend', (e) => {
    clearTimeout(timer);
    timer = null;
    // Sonst wertet der Browser das Loslassen als Tippen, und der nachgebildete
    // Mausklick schließt das gerade geöffnete Menü sofort wieder.
    if (pressOpened && e.cancelable) e.preventDefault();
    pressOpened = false;
  });
  container.addEventListener('touchcancel', () => {
    clearTimeout(timer);
    timer = null;
    pressOpened = false;
  });
  // Nach langem Drücken kein Klick hinterher
  container.addEventListener('click', (e) => {
    if (Date.now() - fired < 700 && e.target.closest('[data-menu]')) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);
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

/** Stift an Kanälen, in denen noch eine angefangene Nachricht wartet */
function setDraftMark(el, on) {
  const mark = el.querySelector(':scope > .draft-mark');
  if (!on) {
    if (mark) mark.remove();
  } else if (!mark) {
    el.querySelector(':scope > .name').after(h('span.draft-mark', { title: t('sidebar.draft'), role: 'img', 'aria-label': t('sidebar.draft') }, icon('pencil')));
  }
}

export function createSidebar({ onSelectGuild, onSelectChannel, onOpenSettings, onSetStatus, onOpenFriends, onOpenCall, onSwitchAccount, showProfile }) {
  const rail = h('nav.rail', { 'aria-label': t('sidebar.servers') });
  const titleText = h('span.title-text');
  const title = h('button.title', {
    type: 'button',
    onClick: () => {
      const g = store.guild(store.view.guildId);
      if (g) guildMenu(g, title);
    },
  }, titleText, icon('chevron', 'title-chev'));
  const headActions = h('div.head-actions');
  const list = h('div.channel-list');
  const userbar = h('div.userbar');
  const voicePanel = createVoicePanel({ openChannel: onOpenCall });
  const sidebar = h('aside.sidebar', null, h('div.sidebar-head', null, title, headActions), list, voicePanel, userbar);

  // Kontextmenüs: Server, Ordner, Kanäle, Direktnachrichten
  bindMenus(rail, (el, anchor) => {
    const { menu: kind, id } = el.dataset;
    if (kind === 'guild') {
      const g = store.guild(id);
      if (g && !g.unavailable) guildMenu(g, anchor || null);
    } else if (kind === 'folder') {
      const f = store.folders.find((x) => x.id === id);
      if (f) folderMenu(f, anchor || null);
    }
  });
  bindMenus(list, (el, anchor) => {
    const { menu: kind, id } = el.dataset;
    if (kind === 'dm') {
      const dm = store.dm(id);
      if (dm) dmMenu(dm, anchor);
    } else if (kind === 'channel') {
      const c = store.channel(id);
      if (c) channelMenu(c, anchor);
    } else if (kind === 'voice') {
      openVoiceMember(id, anchor);
    }
  });

  /** Menü einer Person im Sprachkanal; key: „Kanal:Person“ */
  function openVoiceMember(key, anchor) {
    const [cid, uid] = key.split(':');
    const c = store.channel(cid);
    const m = c && (c.voice || []).find((x) => x.user_id === uid);
    if (m) voiceMemberMenu(c, m, anchor, { showProfile });
  }

  // Ziehen und Ablegen in der Server-Leiste (Maus)
  let dragSrc = null;
  const dropClasses = ['drop-before', 'drop-after', 'drop-merge'];
  const clearDrop = () => rail.querySelectorAll('.drop-before, .drop-after, .drop-merge').forEach((x) => x.classList.remove(...dropClasses));
  const dropTarget = (e) => {
    const el = e.target.closest('[data-menu]');
    if (!el || !rail.contains(el) || !dragSrc) return null;
    const r = el.getBoundingClientRect();
    const y = (e.clientY - r.top) / r.height;
    let zone;
    if (dragSrc.type === 'folder') zone = y < 0.5 ? 'before' : 'after';
    else zone = y < 0.3 ? 'before' : (y > 0.7 ? 'after' : 'merge');
    // In einen Ordner hinein nur über seinen Kopf; Ordner nicht in Ordner
    if (dragSrc.type === 'folder' && el.closest('.rail-folder.open') && el.dataset.menu === 'guild') return null;
    return { el, zone, target: { type: el.dataset.menu, id: el.dataset.id } };
  };
  rail.addEventListener('dragstart', (e) => {
    const el = e.target.closest('[data-menu]');
    if (!el) return;
    dragSrc = { type: el.dataset.menu, id: el.dataset.id };
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/plain', ''); } catch { /* egal */ }
    el.classList.add('dragging');
  });
  rail.addEventListener('dragover', (e) => {
    const d = dropTarget(e);
    clearDrop();
    if (!d || (d.target.type === dragSrc.type && d.target.id === dragSrc.id)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    d.el.classList.add(`drop-${d.zone}`);
  });
  rail.addEventListener('dragleave', (e) => { if (!rail.contains(e.relatedTarget)) clearDrop(); });
  rail.addEventListener('drop', (e) => {
    const d = dropTarget(e);
    clearDrop();
    if (!d) return;
    e.preventDefault();
    const src = dragSrc;
    dragSrc = null;
    moveInRail(src, d.target, d.zone);
  });
  rail.addEventListener('dragend', () => {
    clearDrop();
    rail.querySelectorAll('.dragging').forEach((x) => x.classList.remove('dragging'));
    dragSrc = null;
  });

  // Kanäle mit der Maus umsortieren (wer Kanäle verwalten darf)
  let dragChannel = null;
  const mayDrag = () => !isTouch() && ((store.guild(store.view.guildId) || {}).can || {}).manage_channels;
  const clearChannelDrop = () => list.querySelectorAll('.drop-before, .drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
  const channelDrop = (e) => {
    const el = dragChannel && e.target.closest('[data-menu="channel"]:not(.thread-item, .fav)');
    if (!el || el.dataset.id === dragChannel) return null;
    const r = el.getBoundingClientRect();
    return { el, zone: e.clientY < r.top + r.height / 2 && !el.matches('.category') ? 'before' : 'after' };
  };
  list.addEventListener('dragstart', (e) => {
    const el = e.target.closest('[data-menu="channel"]:not(.thread-item)');
    if (!el || !mayDrag()) return;
    dragChannel = el.dataset.id;
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/plain', ''); } catch { /* egal */ }
  });
  list.addEventListener('dragover', (e) => {
    const d = channelDrop(e);
    clearChannelDrop();
    if (!d) return;
    e.preventDefault();
    d.el.classList.add(`drop-${d.zone}`);
  });
  list.addEventListener('drop', (e) => {
    const d = channelDrop(e);
    clearChannelDrop();
    if (!d) return;
    e.preventDefault();
    const src = dragChannel;
    dragChannel = null;
    dropChannel(store.view.guildId, src, d.el.dataset.id, d.zone).catch((err) => toast(errorText(err), 'error'));
  });
  list.addEventListener('dragend', () => { clearChannelDrop(); dragChannel = null; });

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
    rail.append(h('div.rail-item.rail-add', null,
      h('span.rail-pill'),
      h('button', { type: 'button', title: t('invite.joinTitle'), 'aria-label': t('invite.joinTitle'), onClick: () => joinDialog() }, icon('plus'))));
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
    const item = railItem(g.id, g.name, guildIcon(g), g.unavailable ? 'unavailable' : null);
    item.dataset.menu = 'guild';
    item.dataset.id = g.id;
    if (!isTouch()) item.querySelector('button').draggable = true;
    return item;
  }

  function folderItem(f, isOpen) {
    const guilds = f.guild_ids.map((id) => store.guild(id)).filter(Boolean);
    const name = f.name || guilds.map((g) => g.name).join(', ');
    const label = t('sidebar.folder', { name });
    const content = isOpen
      ? icon('folder')
      : h('span.folder-grid', null, guilds.slice(0, 4).map((g) => h('span.folder-mini', null, guildIcon(g))));
    const head = h('div.folder-head', { dataset: { menu: 'folder', id: f.id } },
      h('span.rail-pill'),
      h('button', {
        type: 'button', title: name, 'aria-label': label, 'aria-expanded': String(isOpen),
        draggable: isTouch() ? null : 'true',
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
      // Nachrichtenanfragen zählen nicht mit (die stehen gesammelt in der Liste)
      const dms = store.dms.filter((d) => !d.request);
      const mentions = dms.reduce((n, d) => n + (d.muted ? 0 : d.mentions || 0), 0) + incomingCount();
      home.classList.toggle('active', active === '@me');
      home.classList.toggle('unread', dms.some((d) => d.unread && !d.muted));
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

  /** Zahl der fälligen Erinnerungen am Posteingang */
  function markInbox(btn = headActions.querySelector('.inbox-btn')) {
    if (!btn) return;
    const { due } = store.saved;
    const label = due ? `${t('inbox.title')} – ${tn('saved.dueCount', due)}` : t('inbox.title');
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.querySelector('.badge')?.remove();
    if (due) btn.append(h('span.badge', { text: due > 99 ? '99+' : String(due) }));
  }

  function fillList(gid) {
    const inbox = h('button.icon-btn.inbox-btn', { type: 'button', onClick: (e) => showInbox(e.currentTarget) }, icon('inbox'));
    markInbox(inbox);
    const switchLabel = store.platform === 'android' ? t('switcher.title') : t('switcher.withKey', { key: t('switcher.key') });
    const finder = h('button.icon-btn.switch-btn', { type: 'button', title: switchLabel, 'aria-label': switchLabel, 'aria-keyshortcuts': 'Control+K', onClick: () => toggleSwitcher() }, icon('search'));
    if (gid === '@me') {
      titleText.textContent = t('sidebar.dms');
      title.disabled = true;
      title.classList.remove('menu');
      headActions.replaceChildren(
        finder,
        h('button.icon-btn', { type: 'button', title: t('group.newTitle'), 'aria-label': t('group.newTitle'), onClick: () => friendPicker() }, icon('plus')),
        inbox);
      if (store.me) list.append(friendsItem());
      if (store.me && messageRequests().length) list.append(requestsItem());
      const dms = store.dms.filter((d) => !d.request || d.id === store.view.channelId);
      if (!store.me) list.append(h('div.list-empty', null, h('span.spinner')));
      else if (!dms.length) list.append(h('div.list-empty', { text: t('sidebar.noDms') }));
      const favorites = dms.filter((d) => d.favorite);
      if (favorites.length) {
        const closed = favoritesHead(gid);
        for (const dm of favorites) if (!closed || dm.id === store.view.channelId || dm.unread || dm.mentions) list.append(dmItem(dm));
        list.append(h('div.category.static', { text: t('sidebar.dms') }));
      }
      for (const dm of dms) if (!dm.favorite) list.append(dmItem(dm));
      updateList();
      return;
    }
    const guild = store.guild(gid);
    titleText.textContent = guild ? guild.name : '';
    title.disabled = !guild || guild.unavailable;
    title.classList.toggle('menu', !title.disabled);
    title.setAttribute('aria-label', guild ? t('manage.serverMenu', { name: guild.name }) : '');
    headActions.replaceChildren(finder, inbox);
    const channels = store.channels.get(gid);
    if (!channels) {
      list.append(h('div.list-empty', null, h('span.spinner')));
      return;
    }
    if (guild && guild.events) {
      list.append(h(`button.chan.events-item${guild.event_live ? '.live' : ''}`, { type: 'button', onClick: () => showEvents(guild) },
        icon('calendar'), h('span.name', { text: guild.event_live ? t('events.live') : tn('events.count', guild.events) })));
    }
    if (!channels.length) {
      list.append(h('div.list-empty', { text: t('sidebar.noChannels') }));
      return;
    }
    // In zugeklappten Bereichen nur aktive oder ungelesene Kanäle zeigen
    const quiet = (c) => store.view.channelId !== c.id && !c.mentions && !(c.unread && !c.muted) && !(c.voice && c.voice.length);
    const add = (c) => {
      list.append(channelItem(c));
      if (c.voice && c.voice.length) list.append(voiceMembers(gid, c));
    };
    // Favoriten stehen oben statt in ihrer Kategorie, Sprachkanäle zuletzt
    const favorites = channels.filter((c) => c.favorite).sort((a, b) => isVoiceKind(a) - isVoiceKind(b));
    if (favorites.length) {
      const closed = favoritesHead(gid);
      for (const c of favorites) {
        if (!(closed && quiet(c))) add(c);
        for (const thread of channels) if (thread.thread && thread.parent_id === c.id && showThread(thread, closed)) list.append(threadItem(thread));
      }
      if (channels.some((c) => !c.favorite && !c.parent_id && c.kind !== 4)) list.append(h('div.category.static', { text: t('favorites.others') }));
    }
    const moved = new Set(favorites.map((c) => c.id));
    let collapsed = false;
    let categoryId = null;
    for (const c of channels) {
      if (moved.has(c.id) || (c.thread && moved.has(c.parent_id))) continue;
      if (c.kind === 4) {
        // Alle Kanäle der Kategorie sind Favoriten
        if (!channels.some((x) => x.parent_id === c.id && !x.favorite)) continue;
        categoryId = c.id;
        collapsed = store.collapsed.has(c.id);
        list.append(h(`button.category${collapsed ? '.collapsed' : ''}`, {
          type: 'button',
          draggable: mayDrag() ? 'true' : null,
          dataset: { menu: 'channel', id: c.id },
          'aria-expanded': String(!collapsed),
          onClick: () => { store.toggleCollapsed(c.id); renderList(); },
        }, icon('chevron'), h('span', { text: c.name })));
        continue;
      }
      if (c.thread) {
        if (showThread(c, collapsed)) list.append(threadItem(c));
        continue;
      }
      if (!(collapsed && c.parent_id === categoryId && quiet(c))) add(c);
    }
    updateList();
    updateSpeaking();
  }

  /** Threads unter ihrem Kanal: nur beigetretene, offene – und der gerade gezeigte */
  function showThread(c, collapsed) {
    if (store.view.channelId === c.id) return true;
    return c.thread.joined && !c.thread.archived && (!collapsed || !!c.mentions || (c.unread && !c.muted));
  }

  /** Überschrift der Favoriten; liefert, ob sie zugeklappt sind. */
  function favoritesHead(gid) {
    const key = `fav:${gid}`;
    const closed = store.collapsed.has(key);
    list.append(h(`button.category.favorites${closed ? '.collapsed' : ''}`, {
      type: 'button', 'aria-expanded': String(!closed), onClick: () => { store.toggleCollapsed(key); renderList(); },
    }, icon('chevron'), h('span', { text: t('favorites.title') })));
    return closed;
  }

  function threadItem(c) {
    const el = h(`button.chan.thread-item${c.muted ? '.muted' : ''}`, {
      type: 'button',
      dataset: { menu: 'channel', id: c.id },
      title: c.name,
      onClick: () => onSelectChannel(c.id),
    }, h('span.thread-branch', { 'aria-hidden': 'true' }), h('span.name', { text: c.name }));
    listEls.set(c.id, el);
    return el;
  }

  function channelItem(c) {
    const openable = OPENABLE.has(c.kind);
    const info = isVoiceKind(c) ? c.voice_info || {} : null;
    const status = info && (info.stage || info.status);
    const locked = info && !info.can_connect;
    const el = h(`button.chan${openable ? '' : '.disabled'}${c.muted ? '.muted' : ''}${info ? '.voice' : ''}${c.favorite ? '.fav' : ''}`, {
      type: 'button',
      draggable: mayDrag() && !c.favorite ? 'true' : null,
      dataset: { menu: 'channel', id: c.id },
      title: locked ? t('voice.lockedChannel', { name: c.name }) : (status ? `${c.name} – ${status}` : (c.topic ? `${c.name} – ${plainPreview(c.topic, topicCtx, 200)}` : c.name)),
      'aria-disabled': openable ? null : 'true',
      onClick: () => { if (openable) onSelectChannel(c.id, { join: true }); },
    },
      locked ? icon('lock') : channelIcon(c.kind),
      h('span.name', null, c.name, status ? h('span.sub', { text: status }) : null),
      info && info.limit ? h('span.limit', { text: `${(c.voice || []).length}/${info.limit}` }) : null,
      c.nsfw ? h('span.tag', { text: '18+' }) : null);
    listEls.set(c.id, el);
    return el;
  }

  /** Wer im Sprachkanal ist; ein Klick öffnet Lautstärke, Profil und Moderation. */
  function voiceMembers(gid, c) {
    return h('div.voice-members', { role: 'group', 'aria-label': tn('sidebar.voiceConnected', c.voice.length, { name: c.name }) },
      c.voice.map((v) => h(`button.voice-member${isIn(c.id) && userVolume(v.user_id).muted ? '.silenced' : ''}`, {
        type: 'button',
        dataset: { menu: 'voice', id: `${c.id}:${v.user_id}` },
        onClick: (e) => openVoiceMember(`${c.id}:${v.user_id}`, isTouch() ? null : e.currentTarget),
      },
        avatarEl(userAvatarUrl({ id: v.user_id, avatar: v.avatar }, 32, gid, v.guild_avatar), v.name, v.user_id, 'xs'),
        h('span.name', { text: v.name }),
        h('span.voice-flags', null,
          v.hand ? h('span', { title: t('stage.wantsToSpeak'), 'aria-label': t('stage.wantsToSpeak'), role: 'img' }, icon('hand')) : null,
          v.stream ? h('span.live', { text: t('sidebar.live'), title: t('sidebar.streaming') }) : null,
          v.video ? h('span', { title: t('sidebar.camera'), 'aria-label': t('sidebar.camera'), role: 'img' }, icon('video')) : null,
          v.muted ? h('span', { title: t('sidebar.voiceMuted'), 'aria-label': t('sidebar.voiceMuted'), role: 'img' }, icon('micOff')) : null,
          v.deafened ? h('span', { title: t('sidebar.voiceDeafened'), 'aria-label': t('sidebar.voiceDeafened'), role: 'img' }, icon('headOff')) : null))));
  }

  /** Ring um alle, die im eigenen Kanal gerade zu hören sind. */
  function updateSpeaking() {
    list.querySelectorAll('.voice-member').forEach((el) => {
      const [cid, uid] = el.dataset.id.split(':');
      el.classList.toggle('speaking', isIn(cid) && voice.speaking.has(uid));
    });
  }

  function friendsItem() {
    const el = h('button.chan.friends-item', { type: 'button', onClick: () => onOpenFriends && onOpenFriends() },
      icon('people'), h('span.name', { text: t('friends.title') }));
    listEls.set('friends', el);
    return el;
  }

  function requestsItem() {
    const el = h('button.chan.friends-item.requests-item', {
      type: 'button',
      onClick: () => requestsDialog({ onOpen: (id) => onSelectChannel(id) }),
    }, icon('message'), h('span.name', { text: t('requests.title') }));
    listEls.set('requests', el);
    return el;
  }

  function dmItem(dm) {
    const first = dm.recipients[0];
    let avatar;
    if (dm.kind === 3) avatar = avatarEl(groupIconUrl(dm), dm.name, dm.id);
    else if (first) avatar = avatarWithStatus(first, dm.name, store.presenceOf(first.id));
    else avatar = avatarEl(null, dm.name, dm.id);
    const sub = dm.kind === 3 ? tn('sidebar.members', dm.recipients.length + 1) : (first && first.bot ? t('messages.tagBot') : null);
    const el = h(`button.chan.dm-item${dm.muted ? '.muted' : ''}`, { type: 'button', dataset: { menu: 'dm', id: dm.id }, onClick: () => onSelectChannel(dm.id) },
      avatar,
      h('span.name', null, dm.name, sub ? h('span.sub', { text: sub }) : null),
      voice.calls.has(dm.id) ? h('span.in-call', { title: t('voice.running'), role: 'img', 'aria-label': t('voice.running') }, icon('phone')) : null);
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
    const requestsEl = listEls.get('requests');
    if (requestsEl && gid === '@me') {
      setBadge(requestsEl, requestsCount());
      requestsEl.setAttribute('aria-label', `${t('requests.title')} (${requestsLabel(messageRequests().length)})`);
    }
    for (const c of source) {
      const el = listEls.get(c.id);
      if (!el) continue;
      const active = store.view.channelId === c.id;
      el.classList.toggle('active', active);
      el.classList.toggle('unread', !!c.unread && !c.muted);
      el.setAttribute('aria-current', active ? 'page' : 'false');
      setDraftMark(el, !active && hasDraft(c.id));
      setBadge(el, c.mentions || 0);
    }
  }

  // -------------------------------------------------------------- Nutzerleiste
  function renderUserbar() {
    const me = store.me;
    const state = store.status.state;
    const name = me ? (me.global_name || me.username) : '…';
    const presence = PRESENCES.includes(store.settings.status) ? store.settings.status : 'auto';
    const shown = store.away ? 'idle' : presence;
    const cs = state === 'connected' ? store.customStatus : null;
    // Verbunden: Status-Text bzw. gewählter Status; sonst der Verbindungszustand
    const dot = state === 'connected' && shown !== 'auto' ? h(`span.presence.${shown}`) : h(`span.dot.${state}`);
    const line = cs
      ? [dot, statusLineEl(cs)]
      : [dot, h('span.status-text', { text: state === 'connected' && shown !== 'auto' ? t(`presence.${shown}`) : t(`status.${state}`) })];
    const statusItems = state === 'connected' ? [
      { separator: true },
      { icon: 'smile', label: store.customStatus ? t('customstatus.edit') : t('customstatus.set'), action: () => customStatusDialog(() => renderUserbar()) },
      store.customStatus ? { icon: 'x', label: t('customstatus.clear'), action: () => clearCustomStatus(() => renderUserbar()) } : null,
    ] : [];
    const others = store.accounts.length ? [{ separator: true }, ...store.accounts.map((a) => ({
      label: [avatarEl(userAvatarUrl(a, 32), a.global_name || a.username, a.id, 'xs'), a.global_name || a.username],
      action: () => onSwitchAccount(a.id),
    }))] : [];
    const who = h('button.who', {
      type: 'button',
      title: t('presence.change'),
      'aria-label': `${name} – ${t('presence.change')}`,
      onClick: () => menu({
        anchor: who,
        items: [
          ...PRESENCES.map((p) => ({
            label: [h(`span.presence.${p}`), t(`presence.${p}`), p === presence ? icon('check') : null],
            action: () => onSetStatus && onSetStatus(p),
          })),
          ...statusItems,
          ...others,
        ],
      }),
    },
    avatarEl(me ? userAvatarUrl(me, 64) : null, name, me ? me.id : 'x', 'sm'),
    h('span.who-text', null, h('b', { text: name }), h('small', null, line)));
    const viaProxy = store.settings.proxyMode && store.settings.proxyMode !== 'off';
    userbar.replaceChildren(...[
      who,
      ...(me ? muteButtons(true) : []),
      viaProxy ? h('span.tor-badge', { title: t('presence.viaProxy'), role: 'img', 'aria-label': t('presence.viaProxy') }, icon('shield')) : null,
      h('button.icon-btn', { type: 'button', title: t('settings.title'), 'aria-label': t('settings.title'), onClick: onOpenSettings }, icon('sliders')),
    ].filter(Boolean));
  }

  function render() {
    renderRail();
    renderList();
    renderUserbar();
  }

  /** Server wie in der Leiste, auch die aus zugeklappten Ordnern */
  function guildOrder() {
    const folderOf = new Map(store.folders.flatMap((f) => f.guild_ids.map((id) => [id, f])));
    const order = new Set(['@me']);
    for (const g of store.guilds) for (const id of folderOf.get(g.id)?.guild_ids || [g.id]) if (store.guild(id)) order.add(id);
    return [...order];
  }

  return {
    rail, sidebar, render, renderRail, updateRail, renderList, updateList, updateSpeaking, renderUserbar, guildOrder, markInbox,
    /** Sichtbare Kanäle bzw. Unterhaltungen in ihrer Reihenfolge */
    channelOrder: () => [...listEls.keys()],
    openInbox: () => showInbox(headActions.lastElementChild),
  };
}

function guildInitials(name) {
  const words = name.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  const text = words.length ? words.slice(0, 3).map((w) => [...w][0]).join('') : firstGrapheme(name) || '?';
  return h('span', { text });
}
