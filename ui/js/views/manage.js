// Verwaltung: Menüs für Server, Ordner, Kanäle und Direktnachrichten,
// Benachrichtigungen, Erwähnungen, Gruppen, eigenes Profil, Weiterleiten,
// Sticker, Moderation sowie Kanal- und Server-Einstellungen.

import { tidyText } from '../clean.js';
import { h, avatarEl, groupIconUrl, userAvatarUrl, guildIconUrl, stickerUrl, copyText, colorHex, formatFull } from '../util.js';
import { icon, channelIcon } from '../icons.js';
import { modal, confirmDialog, copyIdItem, menu, toast, popover } from './overlay.js';
import { formDialog, field, textInput, selectInput, checkRow, reasonField, guard, durationText, imageDataUrl, imageField, pickImage } from './form.js';
import { renderPreview } from './messages.js';
import { joinDialog } from './invites.js';
import { openServerSettings } from './serveradmin.js';
import { eventsDialog } from './events.js';
import { onboardingDialog } from './onboarding.js';
import { openChannelSettings, createChannelDialog, cloneChannel, deleteChannel, stepChannel } from './channeladmin.js';
import { threadItems } from './threadadmin.js';
import { followDialog } from './follow.js';
import { reportDialog } from './report.js';
import { store } from '../store.js';
import { api, errorText } from '../api.js';
import { t, tn } from '../i18n.js';

const MUTE_TIMES = [900, 3600, 10800, 28800, 86400, -1];
const INVITE_AGES = [1800, 3600, 21600, 43200, 86400, 604800, 0];
const INVITE_USES = [0, 1, 5, 10, 25, 50, 100];
const TIMEOUTS = [60, 300, 600, 3600, 86400, 604800];
const BAN_DELETE = [0, 3600, 21600, 43200, 86400, 259200, 604800];
const FOLDER_COLORS = [null, 0x5865f2, 0x3ba55c, 0xfaa61a, 0xed4245, 0xeb459e, 0x9b59b6, 0x1abc9c, 0xe67e22, 0x95a5a6];
const TEXT_KINDS = new Set([0, 5]);
const MAX_GROUP = 9;

let ctx = {
  selectGuild: async () => {},
  selectChannel: async () => {},
  openChannel: async () => {},
  jumpTo: async () => {},
  openDm: async () => {},
};

/** Verbindung zur App (Navigation); einmal beim Start. */
export function initManage(next) {
  ctx = { ...ctx, ...next };
}

// ------------------------------------------------------------- Bausteine

function endText(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : formatFull(d);
}

const guildName = (gid) => (store.guild(gid) || {}).name || '';

// ------------------------------------------------------------- Einladungen

export function inviteDialog(guildId, channelId = null) {
  const age = selectInput(INVITE_AGES.map((s) => [s, s ? durationText(s) : t('invite.never')]), 604800);
  const uses = selectInput(INVITE_USES.map((n) => [n, n ? tn('invite.uses', n) : t('invite.unlimited')]), 0);
  const result = h('div.invite-result', { hidden: true });
  let link = null;
  const dlg = formDialog({
    title: t('invite.createTitle', { name: guildName(guildId) }),
    intro: t('invite.createIntro'),
    fields: [field(t('invite.expires'), age), field(t('invite.maxUses'), uses), result],
    submitLabel: t('invite.create'),
    onSubmit: async () => {
      link = await api.createInvite(guildId, channelId, Number(age.value), Number(uses.value));
      result.hidden = false;
      result.replaceChildren(h('div.url-box', { text: link }),
        h('button.btn', { type: 'button', onClick: async () => { if (await copyText(link)) toast(t('invite.copied')); } }, icon('copy'), t('invite.copy')));
      if (await copyText(link)) toast(t('invite.copied'));
      return false;
    },
  });
  return dlg;
}

export async function leaveGuild(guild) {
  const ok = await confirmDialog({
    title: t('manage.leaveTitle', { name: guild.name }),
    text: t('manage.leaveText', { name: guild.name }),
    confirmLabel: t('manage.leave'),
    danger: true,
  });
  if (!ok) return;
  await guard(() => api.leaveGuild(guild.id), t('manage.left', { name: guild.name }));
}

// ------------------------------------------------------- Benachrichtigungen

/** Schnellmenü mit Stummschalt-Dauern; channel/dm optional. */
function muteMenu(anchor, guildKey, channelId, label) {
  menu({
    anchor,
    align: 'start',
    items: MUTE_TIMES.map((s) => ({
      label: s < 0 ? t('notify.untilUnmute') : t('notify.forTime', { time: durationText(s) }),
      action: () => setMuted(guildKey, channelId, true, s, label),
    })),
  });
}

async function setMuted(guildKey, channelId, muted, duration, label) {
  const change = { muted, duration: muted ? duration : null };
  if (channelId) change.channelId = channelId;
  await guard(() => api.setNotify(guildKey, change), muted ? t('notify.mutedToast', { name: label }) : t('notify.unmutedToast', { name: label }));
}

/** Benachrichtigungen eines Servers (`guildKey`) oder eines Kanals/einer DM darin. */
export async function notifyDialog(guildKey, channel = null) {
  let view = await guard(() => api.getNotify(guildKey));
  if (!view) return;
  const isDm = guildKey === '@me';
  const name = channel ? (isDm ? channel.name : `#${channel.name}`) : guildName(guildKey);
  const body = h('div.notify-form');

  const ov = () => (channel ? (view.channels || {})[channel.id] || { muted: false, mute_end: null, level: 3 } : null);

  async function change(patch) {
    const c = { ...patch };
    if (channel) c.channelId = channel.id;
    const next = await guard(() => api.setNotify(guildKey, c));
    if (next) {
      view = next;
      render();
    }
  }

  function render() {
    const o = ov();
    const muted = channel ? o.muted : view.muted;
    const end = channel ? o.mute_end : view.mute_end;
    const muteSel = selectInput([['off', t('notify.notMuted')], ...MUTE_TIMES.map((s) => [s, s < 0 ? t('notify.untilUnmute') : t('notify.forTime', { time: durationText(s) })])], muted ? '' : 'off');
    if (muted) muteSel.prepend(h('option', { value: '', text: end ? t('notify.mutedUntil', { time: endText(end) }) : t('notify.mutedForever'), selected: true }));
    muteSel.addEventListener('change', () => {
      if (muteSel.value === '') return;
      if (muteSel.value === 'off') change({ muted: false });
      else change({ muted: true, duration: Number(muteSel.value) });
    });
    const parts = [field(t('notify.mute'), muteSel, channel ? null : t('notify.muteHint'))];
    if (!isDm) {
      const levels = [[0, t('notify.all')], [1, t('notify.mentions')], [2, t('notify.nothing')]];
      if (channel) levels.unshift([3, t('notify.inherit', { level: t(['notify.all', 'notify.mentions', 'notify.nothing'][view.level] || 'notify.mentions') })]);
      const current = channel ? o.level : view.level;
      const radios = h('div.radio-list', { role: 'radiogroup', 'aria-label': t('notify.level') }, levels.map(([v, text]) => {
        const input = h('input', { type: 'radio', name: `lvl-${guildKey}`, value: String(v), checked: v === current });
        input.addEventListener('change', () => change({ level: v }));
        return h('label.check-row', null, input, h('span', null, h('b', { text })));
      }));
      parts.push(h('div.form-label', null, h('span', { text: t('notify.level') }), radios));
      if (!channel) {
        const ev = checkRow(t('notify.suppressEveryone'), view.suppress_everyone);
        ev.input.addEventListener('change', () => change({ suppressEveryone: ev.input.checked }));
        const ro = checkRow(t('notify.suppressRoles'), view.suppress_roles);
        ro.input.addEventListener('change', () => change({ suppressRoles: ro.input.checked }));
        parts.push(ev.row, ro.row);
      }
    }
    body.replaceChildren(...parts);
  }

  render();
  modal({ title: t('notify.title', { name }), body });
}

export function markRead(target, label) {
  return guard(() => api.markRead(target), t('notify.markedRead', { name: label }));
}

// ------------------------------------------------------------ Server-Menü

/** Leiste als Liste: Ordner und einzelne Server in der Reihenfolge der Leiste. */
function currentLayout() {
  const folderOf = new Map();
  for (const f of store.folders) for (const gid of f.guild_ids) if (!folderOf.has(gid)) folderOf.set(gid, f);
  const out = [];
  const done = new Set();
  for (const g of store.guilds) {
    const f = folderOf.get(g.id);
    if (!f) out.push({ id: null, name: null, color: null, guild_ids: [g.id] });
    else if (!done.has(f.id)) {
      done.add(f.id);
      out.push({ id: f.id, name: f.name ?? null, color: f.color ?? null, guild_ids: f.guild_ids.filter((id) => store.guild(id)) });
    }
  }
  return out;
}

const isFolder = (e) => e.id != null;

function saveLayout(layout) {
  const clean = layout.filter((e) => e.guild_ids.length);
  return guard(() => api.saveFolders(clean));
}

/** Server aus der Leiste nehmen; liefert [Liste, alte Stelle {entry, index}]. */
function takeGuild(layout, gid) {
  for (let i = 0; i < layout.length; i++) {
    const e = layout[i];
    const j = e.guild_ids.indexOf(gid);
    if (j < 0) continue;
    if (!isFolder(e)) {
      layout.splice(i, 1);
      return { top: i, folder: null };
    }
    e.guild_ids.splice(j, 1);
    if (!e.guild_ids.length) {
      layout.splice(i, 1);
      return { top: i, folder: null };
    }
    return { top: i, folder: e, index: j };
  }
  return { top: 0, folder: null };
}

/**
 * Ziehen und Ablegen in der Leiste. src: {type: 'guild'|'folder', id},
 * target: {type, id}, zone: 'before' | 'after' | 'merge'.
 */
export function moveInRail(src, target, zone) {
  if (src.type === target.type && src.id === target.id) return undefined;
  const layout = currentLayout();
  if (src.type === 'folder') {
    const i = layout.findIndex((e) => e.id === src.id);
    if (i < 0) return undefined;
    const [entry] = layout.splice(i, 1);
    // Ordner landen immer oben in der Leiste, neben dem Ziel bzw. dessen Ordner
    let j = target.type === 'folder'
      ? layout.findIndex((e) => e.id === target.id)
      : layout.findIndex((e) => e.guild_ids.includes(target.id));
    if (j < 0) return undefined;
    if (zone !== 'before') j += 1;
    layout.splice(j, 0, entry);
    return saveLayout(layout);
  }
  const gid = src.id;
  if (target.type === 'guild' && target.id === gid) return undefined;
  takeGuild(layout, gid);
  if (target.type === 'folder') {
    const j = layout.findIndex((e) => e.id === target.id);
    if (j < 0) return undefined;
    if (zone === 'merge') layout[j].guild_ids.push(gid);
    else layout.splice(zone === 'before' ? j : j + 1, 0, { id: null, name: null, color: null, guild_ids: [gid] });
    return saveLayout(layout);
  }
  const j = layout.findIndex((e) => e.guild_ids.includes(target.id));
  if (j < 0) return undefined;
  const entry = layout[j];
  if (isFolder(entry)) {
    const k = entry.guild_ids.indexOf(target.id);
    entry.guild_ids.splice(zone === 'before' ? k : k + 1, 0, gid);
  } else if (zone === 'merge') {
    layout[j] = { id: 'new', name: null, color: null, guild_ids: [target.id, gid] };
  } else {
    layout.splice(zone === 'before' ? j : j + 1, 0, { id: null, name: null, color: null, guild_ids: [gid] });
  }
  return saveLayout(layout);
}

/** Einen Schritt nach oben (-1) oder unten (+1) – auf Touch-Geräten statt Ziehen. */
function moveStep(kind, id, dir) {
  const layout = currentLayout();
  if (kind === 'folder') {
    const i = layout.findIndex((e) => e.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= layout.length) return undefined;
    [layout[i], layout[j]] = [layout[j], layout[i]];
    return saveLayout(layout);
  }
  const i = layout.findIndex((e) => e.guild_ids.includes(id));
  if (i < 0) return undefined;
  const e = layout[i];
  if (isFolder(e)) {
    const k = e.guild_ids.indexOf(id);
    const m = k + dir;
    if (m < 0 || m >= e.guild_ids.length) return undefined;
    [e.guild_ids[k], e.guild_ids[m]] = [e.guild_ids[m], e.guild_ids[k]];
  } else {
    const j = i + dir;
    if (j < 0 || j >= layout.length) return undefined;
    [layout[i], layout[j]] = [layout[j], layout[i]];
  }
  return saveLayout(layout);
}

function canStep(kind, id, dir) {
  const layout = currentLayout();
  if (kind === 'folder') {
    const i = layout.findIndex((e) => e.id === id);
    return i >= 0 && i + dir >= 0 && i + dir < layout.length;
  }
  const i = layout.findIndex((e) => e.guild_ids.includes(id));
  if (i < 0) return false;
  const e = layout[i];
  if (isFolder(e)) {
    const k = e.guild_ids.indexOf(id) + dir;
    return k >= 0 && k < e.guild_ids.length;
  }
  return i + dir >= 0 && i + dir < layout.length;
}

function folderLabel(f) {
  return f.name || f.guild_ids.map((id) => guildName(id)).filter(Boolean).join(', ');
}

function moveToFolderMenu(gid, anchor) {
  const layout = currentLayout();
  const folders = layout.filter((e) => isFolder(e) && !e.guild_ids.includes(gid));
  menu({
    anchor,
    align: 'start',
    items: [
      { icon: 'plus', label: t('folder.new'), action: () => folderDialog(null, gid) },
      ...folders.map((f) => ({
        icon: 'folder',
        label: folderLabel(f),
        action: () => {
          const l = currentLayout();
          takeGuild(l, gid);
          const target = l.find((e) => e.id === f.id);
          if (target) target.guild_ids.push(gid);
          return saveLayout(l);
        },
      })),
    ],
  });
}

function removeFromFolder(gid) {
  const layout = currentLayout();
  const at = takeGuild(layout, gid);
  layout.splice(at.folder ? at.top + 1 : at.top, 0, { id: null, name: null, color: null, guild_ids: [gid] });
  return saveLayout(layout);
}

/** Ordner anlegen (mit Server `gid`) oder bearbeiten. */
export function folderDialog(folder, gid = null) {
  const name = textInput(folder ? folder.name : '', { max: 100, placeholder: folder ? folderLabel(folder) : t('folder.namePlaceholder') });
  let color = folder ? folder.color ?? null : null;
  const swatches = h('div.swatches', { role: 'radiogroup', 'aria-label': t('folder.color') });
  function renderSwatches() {
    swatches.replaceChildren(...FOLDER_COLORS.map((c) => h(`button.swatch${c === color ? '.on' : ''}${c == null ? '.none' : ''}`, {
      type: 'button', role: 'radio', 'aria-checked': String(c === color),
      title: c == null ? t('folder.noColor') : colorHex(c), 'aria-label': c == null ? t('folder.noColor') : colorHex(c),
      style: c == null ? null : { background: colorHex(c) },
      onClick: () => { color = c; renderSwatches(); },
    })));
  }
  renderSwatches();
  return formDialog({
    title: folder ? t('folder.editTitle') : t('folder.newTitle'),
    fields: [field(t('folder.name'), name), h('div.form-label', null, h('span', { text: t('folder.color') }), swatches)],
    submitLabel: folder ? t('common.save') : t('folder.create'),
    onSubmit: async () => {
      const layout = currentLayout();
      if (folder) {
        const e = layout.find((x) => x.id === folder.id);
        if (!e) return;
        e.name = name.value.trim() || null;
        e.color = color;
      } else {
        const at = takeGuild(layout, gid);
        layout.splice(at.folder ? at.top + 1 : at.top, 0, { id: 'new', name: name.value.trim() || null, color, guild_ids: [gid] });
      }
      const ok = await api.saveFolders(layout.filter((e) => e.guild_ids.length));
      return ok;
    },
  });
}

async function dissolveFolder(folder) {
  const ok = await confirmDialog({
    title: t('folder.dissolveTitle'),
    text: t('folder.dissolveText', { name: folderLabel(folder) }),
    confirmLabel: t('folder.dissolve'),
  });
  if (!ok) return undefined;
  const layout = currentLayout();
  const i = layout.findIndex((e) => e.id === folder.id);
  if (i < 0) return undefined;
  const singles = layout[i].guild_ids.map((g) => ({ id: null, name: null, color: null, guild_ids: [g] }));
  layout.splice(i, 1, ...singles);
  return saveLayout(layout);
}

export function folderMenu(folder, anchor) {
  const guilds = folder.guild_ids.map((id) => store.guild(id)).filter(Boolean);
  const unread = guilds.some((g) => g.unread || g.mentions);
  menu({
    anchor,
    align: 'start',
    items: [
      unread ? { icon: 'check', label: t('notify.markRead'), action: () => markFolderRead(guilds, folderLabel(folder)) } : null,
      { icon: 'pencil', label: t('folder.edit'), action: () => folderDialog(folder) },
      canStep('folder', folder.id, -1) ? { icon: 'up', label: t('folder.moveUp'), action: () => moveStep('folder', folder.id, -1) } : null,
      canStep('folder', folder.id, 1) ? { icon: 'down', label: t('folder.moveDown'), action: () => moveStep('folder', folder.id, 1) } : null,
      { icon: 'x', label: t('folder.dissolve'), danger: true, action: () => dissolveFolder(folder) },
    ],
  });
}

async function markFolderRead(guilds, label) {
  try {
    for (const g of guilds) if (g.unread || g.mentions) await api.markRead({ guildId: g.id });
    toast(t('notify.markedRead', { name: label }));
  } catch (err) {
    toast(errorText(err), 'error');
  }
}

export const showEvents = (guild) => eventsDialog(guild, ctx.openChannel);

export function guildMenu(guild, anchor) {
  const can = guild.can || {};
  const inFolder = store.folders.some((f) => f.guild_ids.includes(guild.id));
  menu({
    anchor,
    align: 'start',
    items: [
      guild.unread || guild.mentions ? { icon: 'check', label: t('notify.markRead'), action: () => markRead({ guildId: guild.id }, guild.name) } : null,
      guild.muted
        ? { icon: 'bell', label: t('notify.unmuteServer'), action: () => setMuted(guild.id, null, false, null, guild.name) }
        : { icon: 'bellOff', label: t('notify.muteServer'), action: () => muteMenu(anchor, guild.id, null, guild.name) },
      { icon: 'bell', label: t('notify.settings'), action: () => notifyDialog(guild.id) },
      can.invite ? { icon: 'userPlus', label: t('invite.invite'), action: () => inviteDialog(guild.id, store.view.guildId === guild.id ? store.view.channelId : null) } : null,
      can.change_nickname ? { icon: 'user', label: t('manage.nickname'), action: () => guildNickDialog(guild) } : null,
      can.administrate ? { icon: 'sliders', label: t('server.title'), action: () => openServerSettings(guild) } : null,
      can.manage_channels ? { icon: 'plus', label: t('channel.create'), action: () => createChannelDialog(guild, null, ctx.openChannel) } : null,
      guild.events || can.events ? { icon: 'calendar', label: t('events.title'), action: () => showEvents(guild) } : null,
      guild.onboarding ? { icon: 'check', label: t('onboarding.title'), action: () => onboardingDialog(guild) } : null,
      { icon: 'folder', label: t('folder.moveTo'), action: () => moveToFolderMenu(guild.id, anchor) },
      inFolder ? { icon: 'x', label: t('folder.removeFrom'), action: () => removeFromFolder(guild.id) } : null,
      canStep('guild', guild.id, -1) ? { icon: 'up', label: t('folder.moveUp'), action: () => moveStep('guild', guild.id, -1) } : null,
      canStep('guild', guild.id, 1) ? { icon: 'down', label: t('folder.moveDown'), action: () => moveStep('guild', guild.id, 1) } : null,
      copyIdItem(guild.id),
      !guild.owner ? { icon: 'flag', label: t('report.server'), danger: true, action: () => reportDialog({ kind: 'Guild', title: t('report.server'), ids: { guild_id: guild.id } }) } : null,
      !guild.owner ? { icon: 'door', label: t('manage.leave'), danger: true, action: () => leaveGuild(guild) } : null,
    ],
  });
}

function guildNickDialog(guild) {
  const me = store.me || {};
  const input = textInput(guild.nick, { max: 32, placeholder: me.global_name || me.username || '' });
  return formDialog({
    title: t('manage.nicknameTitle', { name: guild.name }),
    intro: t('manage.nicknameIntro'),
    fields: [field(t('manage.nickname'), input)],
    onSubmit: () => api.setGuildNick(guild.id, input.value),
  });
}

// ------------------------------------------------------------- Kanäle

function channelLink(c) {
  return `https://discord.com/channels/${c.guildId || '@me'}/${c.id}`;
}

/** Oben anheften bzw. lösen; guildKey: Server oder '@me' */
const favoriteItem = (guildKey, c) => ({
  icon: 'star',
  label: t(c.favorite ? 'favorites.remove' : 'favorites.add'),
  action: () => guard(() => api.setFavorite(guildKey, c.id, !c.favorite)),
});

export function channelMenu(c, anchor) {
  const guild = store.guild(c.guildId);
  if (!guild) return;
  const can = guild.can || {};
  const step = (by, name, label) => {
    const run = can.manage_channels && !c.thread && stepChannel(guild.id, store.channels.get(guild.id) || [], c.id, by);
    return run ? { icon: name, label, action: run } : null;
  };
  const steps = [step(-1, 'up', t('folder.moveUp')), step(1, 'down', t('folder.moveDown'))];
  if (c.kind === 4) {
    const items = [
      can.manage_channels ? { icon: 'plus', label: t('channel.create'), action: () => createChannelDialog(guild, c.id, ctx.openChannel) } : null,
      c.can_manage ? { icon: 'pencil', label: t('channel.editCategory'), action: () => openChannelSettings(c) } : null,
      ...steps,
      c.can_manage ? { icon: 'trash', label: t('channel.deleteCategory'), danger: true, action: () => deleteChannel(c) } : null,
    ].filter(Boolean);
    // Ohne Rechte gibt es bei Kategorien nichts zu tun – dann kein leeres Menü
    if (items.length) menu({ anchor, align: 'start', items });
    return;
  }
  const own = (guild && ((store.channels.get(guild.id) || []).find((x) => x.id === c.id))) || c;
  const overrideMuted = own.muted && !guild.muted;
  menu({
    anchor,
    align: 'start',
    items: [
      own.unread || own.mentions ? { icon: 'check', label: t('notify.markRead'), action: () => markRead({ channelId: c.id }, `#${c.name}`) } : null,
      c.thread ? null : favoriteItem(guild.id, own),
      overrideMuted
        ? { icon: 'bell', label: t('notify.unmuteChannel'), action: () => setMuted(guild.id, c.id, false, null, `#${c.name}`) }
        : { icon: 'bellOff', label: t('notify.muteChannel'), action: () => muteMenu(anchor, guild.id, c.id, `#${c.name}`) },
      c.thread ? null : { icon: 'bell', label: t('notify.settings'), action: () => notifyDialog(guild.id, c) },
      c.can_invite ? { icon: 'userPlus', label: t('invite.invite'), action: () => inviteDialog(guild.id, c.id) } : null,
      c.voice_info && c.voice_info.can_set_status ? { icon: 'message', label: t('voice.setStatus'), action: () => voiceStatusDialog(c) } : null,
      c.can_manage && !c.thread ? { icon: 'pencil', label: t('channel.edit'), action: () => openChannelSettings(c) } : null,
      c.can_manage && !c.thread && can.manage_channels ? { icon: 'copy', label: t('channel.clone'), action: () => cloneChannel(c) } : null,
      ...steps,
      ...(c.thread ? threadItems(c) : []),
      c.kind === 5 ? { icon: 'megaphone', label: t('announce.follow'), action: () => followDialog(c) } : null,
      { icon: 'external', label: t('common.copyLink'), action: async () => { if (await copyText(channelLink(c))) toast(t('chat.linkCopied')); } },
      store.settings.developerMode ? copyIdItem(c.id) : null,
      c.can_manage && !c.thread ? { icon: 'trash', label: t('channel.delete'), danger: true, action: () => deleteChannel(c) } : null,
    ],
  });
}

/** Status-Text unter dem Namen eines Sprachkanals. */
function voiceStatusDialog(c) {
  const input = textInput((c.voice_info && c.voice_info.status) || '', { max: 500, placeholder: t('voice.statusPlaceholder') });
  return formDialog({
    title: t('voice.setStatus'),
    fields: [field(t('voice.status'), input)],
    onSubmit: () => api.setVoiceStatus(c.id, input.value.trim()),
  });
}

// ------------------------------------------------------ Direktnachrichten

export function dmMenu(dm, anchor) {
  const group = dm.kind === 3;
  menu({
    anchor,
    align: 'start',
    items: [
      dm.unread || dm.mentions ? { icon: 'check', label: t('notify.markRead'), action: () => markRead({ channelId: dm.id }, dm.name) } : null,
      favoriteItem('@me', dm),
      dm.muted
        ? { icon: 'bell', label: t('notify.unmuteDm'), action: () => setMuted('@me', dm.id, false, null, dm.name) }
        : { icon: 'bellOff', label: t('notify.muteDm'), action: () => muteMenu(anchor, '@me', dm.id, dm.name) },
      group ? { icon: 'pencil', label: t('group.edit'), action: () => editGroupDialog(dm) } : null,
      group && dm.recipients.length < MAX_GROUP ? { icon: 'userPlus', label: t('group.addMembers'), action: () => friendPicker({ dm }) } : null,
      group && dm.owner && dm.recipients.length ? { icon: 'people', label: t('group.removeMember'), action: () => removeMemberDialog(dm) } : null,
      group
        ? { icon: 'door', label: t('group.leave'), danger: true, action: () => closeDm(dm) }
        : { icon: 'x', label: t('group.closeDm'), action: () => closeDm(dm) },
    ],
  });
}

async function closeDm(dm) {
  if (dm.kind === 3) {
    const ok = await confirmDialog({
      title: t('group.leaveTitle', { name: dm.name }),
      text: t('group.leaveText'),
      confirmLabel: t('group.leave'),
      danger: true,
    });
    if (!ok) return;
  }
  await guard(() => api.closeDm(dm.id));
}

function editGroupDialog(dm) {
  const input = textInput(dm.name, { max: 100 });
  const picture = imageField({ url: groupIconUrl(dm, 128), name: dm.name, seed: dm.id, options: { width: 512 } });
  return formDialog({
    title: t('group.edit'),
    fields: [field(t('group.name'), input), field(t('group.icon'), picture.el)],
    onSubmit: async () => {
      if (input.value.trim() !== dm.name) await api.renameGroup(dm.id, input.value);
      if (picture.value() !== undefined) await api.request('updateGroup', { ids: { channel: dm.id }, body: { icon: picture.value() } });
    },
  });
}

async function transferGroup(dm, user, name) {
  const ok = await confirmDialog({
    title: t('server.transferTitle', { server: dm.name, name }), text: t('group.transferText', { name }), confirmLabel: t('server.transfer'), danger: true,
  });
  return ok && guard(() => api.request('updateGroup', { ids: { channel: dm.id }, body: { owner: user.id } }).then(() => true));
}

function removeMemberDialog(dm) {
  const list = h('div.pick-list');
  const dlg = modal({ title: t('group.removeMember'), body: list });
  for (const u of dm.recipients) {
    const name = u.global_name || u.username;
    list.append(h('div.pick-row', null,
      avatarEl(userAvatarUrl(u, 32), name, u.id, 'xs'),
      h('span.pick-name', { text: name }),
      h('button.icon-btn', { type: 'button', title: t('server.transfer'), 'aria-label': `${t('server.transfer')}: ${name}`, onClick: async () => {
        if (await transferGroup(dm, u, name)) dlg.close();
      } }, icon('crown')),
      h('button.btn.danger.small', { type: 'button', text: t('common.remove'), onClick: async (e) => {
        e.currentTarget.disabled = true;
        if (await guard(() => api.removeGroupMember(dm.id, u.id).then(() => true))) e.target.closest('.pick-row')?.remove();
        if (!list.children.length) dlg.close();
      } })));
  }
}

/**
 * Freunde auswählen: neue Gruppe (ohne dm) oder Mitglieder zu einer Gruppe hinzufügen.
 */
export function friendPicker({ dm = null, preselect = [] } = {}) {
  const taken = new Set(dm ? dm.recipients.map((u) => u.id) : []);
  const room = dm ? MAX_GROUP - dm.recipients.length : MAX_GROUP;
  const friends = (store.friends || []).filter((f) => f.kind === 1 && !taken.has(f.user.id));
  const chosen = new Set(preselect.filter((id) => friends.some((f) => f.user.id === id)));
  const filter = h('input.field', { type: 'search', placeholder: t('friends.filter'), 'aria-label': t('friends.filter') });
  const list = h('div.pick-list', { role: 'group', 'aria-label': t('group.friends') });
  const count = h('small.pick-count');
  let submit;

  const nameOf = (f) => f.nickname || f.user.global_name || f.user.username;
  function render() {
    const q = filter.value.trim().toLowerCase();
    const rows = friends
      .filter((f) => !q || [nameOf(f), f.user.username].some((s) => s && s.toLowerCase().includes(q)))
      .sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
    list.replaceChildren(...(rows.length ? rows.map((f) => {
      const input = h('input', { type: 'checkbox', checked: chosen.has(f.user.id), disabled: !chosen.has(f.user.id) && chosen.size >= room });
      input.addEventListener('change', () => {
        if (input.checked) chosen.add(f.user.id);
        else chosen.delete(f.user.id);
        render();
      });
      return h('label.pick-row', null, input,
        avatarEl(userAvatarUrl(f.user, 32), nameOf(f), f.user.id, 'xs'),
        h('span.pick-name', null, nameOf(f), h('small', { text: f.user.username })));
    }) : [h('div.list-empty', { text: friends.length ? t('friends.noMatch') : t('group.noFriends') })]));
    count.textContent = t('group.selected', { count: chosen.size, max: room });
    if (submit) {
      submit.disabled = dm ? !chosen.size : !chosen.size;
      submit.textContent = dm ? t('group.add') : (chosen.size === 1 ? t('group.openDm') : t('group.create'));
    }
  }
  filter.addEventListener('input', render);

  const dlg = modal({
    title: dm ? t('group.addTitle', { name: dm.name }) : t('group.newTitle'),
    body: h('div.picker-form', null, h('p', { text: dm ? t('group.addIntro') : t('group.newIntro') }), filter, count, list),
    footer: ({ close }) => [
      h('button.btn.ghost', { type: 'button', text: t('common.cancel'), onClick: () => close() }),
      submit = h('button.btn.primary', { type: 'button', disabled: true, text: t('group.create'), onClick: async () => {
        submit.disabled = true;
        const ids = [...chosen];
        try {
          if (dm) {
            for (const id of ids) await api.addGroupMember(dm.id, id);
            dlg.close();
          } else if (ids.length === 1) {
            dlg.close();
            await ctx.openDm(ids[0]);
          } else {
            const cid = await api.createGroup(ids);
            dlg.close();
            if (cid) await ctx.openChannel(cid);
          }
        } catch (err) {
          toast(errorText(err), 'error');
          submit.disabled = false;
        }
      } }),
    ],
  });
  render();
  setTimeout(() => filter.focus(), 30);
  return dlg;
}

// ------------------------------------------------------- Freunde

export function friendNicknameDialog(friend) {
  const input = textInput(friend.nickname, { max: 32, placeholder: friend.user.global_name || friend.user.username });
  return formDialog({
    title: t('friends.nicknameTitle', { name: friend.user.global_name || friend.user.username }),
    intro: t('friends.nicknameIntro'),
    fields: [field(t('friends.nickname'), input)],
    onSubmit: () => api.setFriendNickname(friend.user.id, input.value),
  });
}

export async function blockUser(user) {
  const name = user.global_name || user.username || '';
  const ok = await confirmDialog({
    title: t('friends.blockTitle', { name }),
    text: t('friends.blockText', { name }),
    confirmLabel: t('friends.block'),
    danger: true,
  });
  if (ok) await guard(() => api.blockUser(user.id), t('friends.blockedToast', { name }));
}

// ---------------------------------------------------------------- Profil

/** Bereich „Profil bearbeiten“ in den Einstellungen. */
export function profileEditor() {
  const me = store.me;
  if (!me) return h('p.hint', { text: t('settings.account.notConnected') });
  const name = textInput(me.global_name, { max: 32, placeholder: me.username });
  const pronouns = textInput('', { max: 40, placeholder: t('editprofile.pronounsPlaceholder') });
  const bio = h('textarea.field', { rows: '4', maxlength: '190', placeholder: t('editprofile.bioPlaceholder') });
  const counter = h('small.counter');
  const status = h('p.form-error', { role: 'alert', hidden: true });
  const saveBtn = h('button.btn.primary', { type: 'submit', text: t('common.save') });
  let original = { bio: '', pronouns: '' };
  let savedName = me.global_name || '';
  let avatar = null;
  let removeAvatar = false;
  const avatarBox = h('div.icon-preview');

  const updateCounter = () => { counter.textContent = `${[...bio.value].length}/190`; };
  bio.addEventListener('input', updateCounter);

  function renderAvatar() {
    const url = removeAvatar ? null : avatar || userAvatarUrl(me, 128);
    avatarBox.replaceChildren(avatarEl(url, me.global_name || me.username, me.id, 'lg'),
      h('div.icon-actions', null,
        h('button.btn.small', { type: 'button', onClick: async () => {
          const file = await pickImage();
          if (!file) return;
          try {
            avatar = await imageDataUrl(file);
            removeAvatar = false;
            renderAvatar();
          } catch (err) {
            toast(errorText(err), 'error');
          }
        } }, icon('image'), t('editprofile.changeAvatar')),
        (me.avatar && !removeAvatar) || avatar ? h('button.btn.ghost.small', { type: 'button', text: t('editprofile.removeAvatar'), onClick: () => { avatar = null; removeAvatar = !!me.avatar; renderAvatar(); } }) : null));
  }
  renderAvatar();
  updateCounter();

  let savedOnce = false;
  api.getProfile(me.id).then((p) => {
    // Kam die Antwort erst nach dem Speichern, ist sie veraltet
    if (savedOnce) return;
    original = { bio: p.bio || '', pronouns: p.pronouns || '' };
    if (!bio.value) bio.value = original.bio;
    if (!pronouns.value) pronouns.value = original.pronouns;
    updateCounter();
  }).catch(() => {});

  const form = h('form.profile-edit', {
    onSubmit: async (e) => {
      e.preventDefault();
      const change = {};
      const newName = name.value.trim();
      if (newName !== savedName) change.globalName = newName;
      if (avatar) change.avatar = avatar;
      else if (removeAvatar) change.removeAvatar = true;
      if (bio.value.trim() !== original.bio.trim()) change.bio = bio.value;
      if (pronouns.value.trim() !== original.pronouns.trim()) change.pronouns = pronouns.value;
      status.hidden = true;
      if (!Object.keys(change).length) {
        toast(t('editprofile.nothing'));
        return;
      }
      saveBtn.disabled = true;
      try {
        await api.updateProfile(change);
        savedOnce = true;
        original = { bio: change.bio ?? original.bio, pronouns: change.pronouns ?? original.pronouns };
        if (change.globalName !== undefined) savedName = newName;
        avatar = null;
        removeAvatar = false;
        toast(t('editprofile.saved'));
      } catch (err) {
        status.textContent = errorText(err);
        status.hidden = false;
      } finally {
        saveBtn.disabled = false;
      }
    },
  },
  avatarBox,
  field(t('editprofile.displayName'), name, t('editprofile.displayNameHint')),
  field(t('editprofile.pronouns'), pronouns),
  h('label.form-label', null, h('span', { text: t('editprofile.bio') }), bio, counter),
  status,
  h('div.form-actions', null, saveBtn));
  return form;
}

// ------------------------------------------------------------ Weiterleiten

/** Wohin man schreiben darf: Direktnachrichten und Textkanäle, Favoriten zuerst. `attach`: auch Dateien */
export async function chatTargets() {
  const out = store.dms.filter((d) => !d.request).map((d) => ({ id: d.id, name: d.name, sub: d.kind === 3 ? t('forward.group') : t('forward.dm'), dm: d, guild: null, attach: true, favorite: d.favorite }));
  for (const g of store.guilds) {
    if (g.unavailable) continue;
    if (!store.channels.has(g.id)) {
      try {
        store.channels.set(g.id, await api.getChannels(g.id));
      } catch {
        continue;
      }
    }
    for (const c of store.channels.get(g.id) || []) {
      if ((TEXT_KINDS.has(c.kind) || (c.thread && c.thread.joined)) && c.can_send) out.push({ id: c.id, name: c.name, sub: g.name, kind: c.kind, guild: g, attach: c.can_attach, favorite: c.favorite });
    }
  }
  return out.sort((a, b) => !!b.favorite - !!a.favorite);
}

export function filterTargets(targets, query) {
  const q = query.trim().toLowerCase();
  return targets.filter((x) => !q || x.name.toLowerCase().includes(q) || (x.sub || '').toLowerCase().includes(q)).slice(0, 200);
}

/** Bild und Name eines Ziels */
export const targetLabel = (x) => [
  x.dm ? avatarEl(x.dm.kind === 3 ? null : userAvatarUrl(x.dm.recipients[0] || {}, 32), x.name, x.id, 'xs') : h('span.pick-icon', null, channelIcon(x.kind)),
  h('span.pick-name', null, x.name, x.sub ? h('small', { text: x.sub }) : null),
];

export async function forwardDialog(m) {
  const filter = h('input.field', { type: 'search', placeholder: t('forward.search'), 'aria-label': t('forward.search') });
  const list = h('div.pick-list', null, h('div.panel-empty', null, h('span.spinner')));
  const comment = h('input.field', { type: 'text', maxlength: '2000', placeholder: t('forward.comment'), 'aria-label': t('forward.comment') });
  const chosen = new Set();
  let targets = [];
  let send;

  function render() {
    const rows = filterTargets(targets, filter.value);
    list.replaceChildren(...(rows.length ? rows.map((x) => {
      const input = h('input', { type: 'checkbox', checked: chosen.has(x.id), disabled: !chosen.has(x.id) && chosen.size >= 5 });
      input.addEventListener('change', () => {
        if (input.checked) chosen.add(x.id);
        else chosen.delete(x.id);
        render();
      });
      return h('label.pick-row', null, input, targetLabel(x));
    }) : [h('div.list-empty', { text: t('forward.none') })]));
    if (send) {
      send.disabled = !chosen.size;
      send.textContent = chosen.size > 1 ? t('forward.sendMany', { count: chosen.size }) : t('forward.send');
    }
  }
  filter.addEventListener('input', render);

  const dlg = modal({
    title: t('forward.title'),
    body: h('div.picker-form', null,
      h('div.forward-preview', null, renderPreview(m, { guildId: (store.channel(m.channel_id) || {}).guildId || null })),
      filter, list, comment),
    footer: ({ close }) => [
      h('button.btn.ghost', { type: 'button', text: t('common.cancel'), onClick: () => close() }),
      send = h('button.btn.primary', { type: 'button', disabled: true, text: t('forward.send'), onClick: async () => {
        send.disabled = true;
        try {
          await api.forwardMessage(m.channel_id, m.id, [...chosen], tidyText(comment.value.trim()) || null);
          dlg.close();
          toast(tn('forward.sent', chosen.size));
        } catch (err) {
          toast(errorText(err), 'error');
          send.disabled = false;
        }
      } }),
    ],
  });
  setTimeout(() => filter.focus(), 30);
  targets = await chatTargets();
  targets = targets.filter((x) => x.id !== m.channel_id);
  if (dlg.card.isConnected) render();
}

// ---------------------------------------------------------------- Sticker

let packs = null;

function stickerTile(s, onPick, locked) {
  const url = stickerUrl(s);
  return h(`button.sticker-tile${locked ? '.locked' : ''}`, {
    type: 'button', title: s.name, 'aria-label': s.name, disabled: locked || !s.available,
    onClick: () => onPick(s),
  }, url && store.settings.loadMedia !== false ? h('img', { src: url, alt: '', loading: 'lazy' }) : h('span.sticker-name', { text: s.name }));
}

/** Sticker-Auswahl; onPick(sticker). */
export function openStickerPicker({ anchor, channelId, onPick }) {
  const { close, el, reposition } = popover({ anchor, label: t('sticker.title'), className: 'list-card.sticker-card', placement: 'vertical' });
  const body = h('div.sticker-body', null, h('div.panel-empty', null, h('span.spinner')));
  const search = h('input.field', { type: 'search', placeholder: t('sticker.search'), 'aria-label': t('sticker.search') });
  el.append(h('div.panel-head', null, icon('sticker'), h('h3', { text: t('sticker.title') }),
    h('button.icon-btn', { type: 'button', title: t('common.close'), 'aria-label': t('common.close'), onClick: () => close() }, icon('x'))),
  h('div.sticker-search', null, search), body);
  const pick = (s) => { close(); onPick(s); };
  let sets = { premium: false, guilds: [] };

  function render() {
    const q = search.value.trim().toLowerCase();
    const match = (s) => !q || s.name.toLowerCase().includes(q);
    const sections = [];
    for (const g of sets.guilds) {
      const list = g.stickers.filter(match);
      if (!list.length) continue;
      sections.push(h('section.sticker-section', null,
        h('h4', null, avatarEl(guildIconUrl({ id: g.guild_id, icon: g.guild_icon }, 32), g.guild_name, g.guild_id, 'xs'), h('span', { text: g.guild_name }),
          g.usable ? null : h('small.sticker-lock', null, icon('lock'), t('sticker.locked'))),
        h('div.sticker-grid', null, list.map((s) => stickerTile(s, pick, !g.usable)))));
    }
    for (const p of packs || []) {
      const list = p.stickers.filter(match);
      if (!list.length) continue;
      sections.push(h('section.sticker-section', null, h('h4', null, h('span', { text: p.name })),
        h('div.sticker-grid', null, list.map((s) => stickerTile(s, pick, false)))));
    }
    body.replaceChildren(...(sections.length ? sections : [h('div.panel-empty', null, icon('sticker'), h('p', { text: q ? t('sticker.noMatch') : t('sticker.empty') }))]));
    if (packs === null) body.append(h('div.panel-empty', null, h('span.spinner')));
    reposition();
  }
  search.addEventListener('input', render);

  api.getStickers(channelId).then((s) => {
    sets = s;
    if (el.isConnected) render();
  }).catch(() => render());
  if (packs === null) {
    api.stickerPacks().then((p) => { packs = p; }).catch(() => { packs = []; }).finally(() => { if (el.isConnected) render(); });
  }
  setTimeout(() => search.focus(), 30);
  return close;
}

// ------------------------------------------------------------- Moderation

/**
 * Menüeinträge für ein Mitglied (lädt die Rechte nach). onPick() läuft vor jeder
 * Aktion – z. B. um die Profilkarte zu schließen, damit der Dialog bedienbar ist.
 */
export async function moderationMenu(guildId, user, anchor, onPick = null) {
  const view = await guard(() => api.getModeration(guildId, user.id));
  if (!view) return;
  const name = user.global_name || user.username || '';
  const items = [
    view.nick ? { icon: 'pencil', label: t('mod.nick'), action: () => memberNickDialog(guildId, user, view) } : null,
    view.roles ? { icon: 'shield', label: t('mod.roles'), action: () => rolesDialog(guildId, user, view) } : null,
    view.timeout && view.timeout_until ? { icon: 'clockOff', label: t('mod.untimeout'), action: () => guard(() => api.timeoutMember(guildId, user.id, null), t('mod.untimedOut', { name })) } : null,
    view.timeout && !view.timeout_until ? { icon: 'clock', label: t('mod.timeout'), action: () => timeoutDialog(guildId, user) } : null,
    view.kick ? { icon: 'door', label: t('mod.kick'), danger: true, action: () => kickDialog(guildId, user) } : null,
    view.ban ? { icon: 'gavel', label: t('mod.ban'), danger: true, action: () => banDialog(guildId, user) } : null,
  ].filter(Boolean).map((it) => ({ ...it, action: () => { if (onPick) onPick(); return it.action(); } }));
  if (!items.length) {
    toast(t('mod.nothing'));
    return;
  }
  menu({ anchor, items });
}

/** Darf man auf diesem Server überhaupt moderieren? (für den Knopf im Profil) */
export function canModerate(guildId) {
  const g = store.guild(guildId);
  const c = (g && g.can) || {};
  return !!(c.kick || c.ban || c.moderate || c.manage_roles || c.manage_nicknames);
}

function memberNickDialog(guildId, user, view) {
  const input = textInput(view.current_nick, { max: 32, placeholder: user.global_name || user.username });
  return formDialog({
    title: t('mod.nickTitle', { name: user.global_name || user.username }),
    fields: [field(t('manage.nickname'), input)],
    onSubmit: () => api.setMemberNick(guildId, user.id, input.value),
  });
}

function rolesDialog(guildId, user, view) {
  const list = h('div.pick-list.roles-list');
  for (const r of view.role_list) {
    const input = h('input', { type: 'checkbox', checked: r.assigned, disabled: !r.editable });
    input.addEventListener('change', async () => {
      input.disabled = true;
      const ok = await guard(() => api.setMemberRole(guildId, user.id, r.id, input.checked).then(() => true));
      if (!ok) input.checked = !input.checked;
      input.disabled = false;
    });
    list.append(h(`label.pick-row${r.editable ? '' : '.disabled'}`, { title: r.editable ? null : t('mod.roleLocked') }, input,
      h('i.role-dot', { style: r.color ? { background: colorHex(r.color) } : null }),
      h('span.pick-name', { text: r.name })));
  }
  if (!view.role_list.length) list.append(h('div.list-empty', { text: t('mod.noRoles') }));
  modal({ title: t('mod.rolesTitle', { name: user.global_name || user.username }), body: h('div', null, h('p.hint', { text: t('mod.rolesHint') }), list) });
}

function timeoutDialog(guildId, user) {
  const name = user.global_name || user.username;
  const dur = selectInput(TIMEOUTS.map((s) => [s, durationText(s)]), 600);
  const reason = reasonField();
  return formDialog({
    title: t('mod.timeoutTitle', { name }),
    intro: t('mod.timeoutIntro'),
    fields: [field(t('mod.duration'), dur), reason.el],
    submitLabel: t('mod.timeout'),
    danger: true,
    onSubmit: async () => {
      await api.timeoutMember(guildId, user.id, Number(dur.value), reason.value());
      toast(t('mod.timedOut', { name }));
    },
  });
}

function kickDialog(guildId, user) {
  const name = user.global_name || user.username;
  const reason = reasonField();
  return formDialog({
    title: t('mod.kickTitle', { name }),
    intro: t('mod.kickIntro', { name, server: guildName(guildId) }),
    fields: [reason.el],
    submitLabel: t('mod.kick'),
    danger: true,
    onSubmit: async () => {
      await api.kickMember(guildId, user.id, reason.value());
      toast(t('mod.kicked', { name }));
    },
  });
}

function banDialog(guildId, user) {
  const name = user.global_name || user.username;
  const del = selectInput(BAN_DELETE.map((s) => [s, s ? t('mod.deleteLast', { time: durationText(s) }) : t('mod.deleteNone')]), 0);
  const reason = reasonField();
  return formDialog({
    title: t('mod.banTitle', { name }),
    intro: t('mod.banIntro', { name, server: guildName(guildId) }),
    fields: [field(t('mod.deleteMessages'), del), reason.el],
    submitLabel: t('mod.ban'),
    danger: true,
    onSubmit: async () => {
      await api.banMember(guildId, user.id, Number(del.value), reason.value());
      toast(t('mod.banned', { name }));
    },
  });
}

// ------------------------------------------------------------- Bannliste

const banCollator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/** Gebannte Mitglieder eines Servers: suchen und entbannen. */
export function bansPanel(guild) {
  const filter = h('input.field', { type: 'search', placeholder: t('bans.search'), 'aria-label': t('bans.search'), autocomplete: 'off' });
  const list = h('div.pick-list.ban-list', { 'aria-live': 'polite' }, h('div.panel-empty', null, h('span.spinner')));
  const countEl = h('small.hint.ban-count');
  let bans = null;
  const nameOf = (u) => u.global_name || u.username;

  function render() {
    if (!bans) return;
    const q = filter.value.trim().toLowerCase();
    const rows = bans.filter((b) => !q || nameOf(b.user).toLowerCase().includes(q) || b.user.username.toLowerCase().includes(q)
      || b.user.id === q || (b.reason || '').toLowerCase().includes(q));
    countEl.textContent = tn('bans.count', bans.length);
    list.replaceChildren(...(rows.length ? rows.slice(0, 300).map((b) => {
      const u = b.user;
      const display = nameOf(u);
      return h('div.pick-row.ban-row', null,
        avatarEl(userAvatarUrl(u, 32), display, u.id, 'xs'),
        h('span.pick-name', null, display,
          h('small', { text: `@${u.username}` }),
          h('small.ban-reason', { text: b.reason ? t('bans.reason', { reason: b.reason }) : t('bans.noReason') })),
        h('button.btn.small', { type: 'button', text: t('bans.unban'), onClick: () => unbanDialog(b) }));
    }) : [h('div.list-empty', { text: bans.length ? t('bans.noMatch') : t('bans.none') })]));
  }

  function unbanDialog(b) {
    const name = nameOf(b.user);
    const reason = reasonField();
    formDialog({
      title: t('bans.unbanTitle', { name }),
      intro: t('bans.unbanIntro', { name, server: guild.name }),
      fields: [reason.el],
      submitLabel: t('bans.unban'),
      onSubmit: async () => {
        await api.unbanMember(guild.id, b.user.id, reason.value());
        bans = bans.filter((x) => x !== b);
        render();
        toast(t('bans.unbanned', { name }));
      },
    });
  }

  filter.addEventListener('input', render);
  const el = h('div.picker-form', null, filter, list, countEl);
  api.getBans(guild.id).then((list_) => {
    bans = (list_ || []).slice().sort((a, b) => banCollator.compare(nameOf(a.user), nameOf(b.user)));
    render();
  }).catch((err) => list.replaceChildren(h('div.list-empty.error', { text: errorText(err) })));
  return el;
}

export { joinDialog };
