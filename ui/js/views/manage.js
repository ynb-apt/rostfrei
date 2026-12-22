// Verwaltung: Menüs für Server, Ordner, Kanäle und Direktnachrichten,
// Benachrichtigungen, Erwähnungen, Gruppen, eigenes Profil, Weiterleiten,
// Sticker, Moderation sowie Kanal- und Server-Einstellungen.

import { h, avatarEl, userAvatarUrl, guildIconUrl, stickerUrl, copyText, colorHex, fileToBase64, formatFull } from '../util.js';
import { icon, channelIcon } from '../icons.js';
import { modal, confirmDialog, menu, toast, popover } from './overlay.js';
import { renderPreview } from './messages.js';
import { joinDialog } from './invites.js';
import { store } from '../store.js';
import { api, errorText } from '../api.js';
import { t, tn } from '../i18n.js';

const MUTE_TIMES = [900, 3600, 10800, 28800, 86400, -1];
const INVITE_AGES = [1800, 3600, 21600, 43200, 86400, 604800, 0];
const INVITE_USES = [0, 1, 5, 10, 25, 50, 100];
const TIMEOUTS = [60, 300, 600, 3600, 86400, 604800];
const BAN_DELETE = [0, 3600, 21600, 43200, 86400, 259200, 604800];
const SLOWMODES = [0, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 21600];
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

/** Dauer in Sekunden als kurzer Text („15 Minuten“, „1 Woche“). */
function durationText(s) {
  if (s < 0) return t('time.forever');
  if (s === 0) return t('time.never');
  if (s < 60) return tn('time.seconds', s);
  if (s < 3600) return tn('time.minutes', s / 60);
  if (s < 86400) return tn('time.hours', s / 3600);
  if (s % 604800 === 0) return tn('time.weeks', s / 604800);
  return tn('time.days', s / 86400);
}

function endText(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : formatFull(d);
}

let formSeq = 0;

/**
 * Dialog mit Formular; onSubmit() darf werfen (Meldung erscheint im Dialog)
 * und false liefern, damit der Dialog offen bleibt.
 */
export function formDialog({ title, intro = null, fields, submitLabel = t('common.save'), danger = false, wide = false, onSubmit }) {
  const id = `rf-form-${++formSeq}`;
  const error = h('p.form-error', { role: 'alert', hidden: true });
  const form = h('form.form-dialog', { id, onSubmit: (e) => { e.preventDefault(); run(); } },
    intro ? h('p', { text: intro }) : null, fields, error);
  let submitBtn;
  const dlg = modal({
    title,
    wide,
    body: form,
    footer: ({ close }) => [
      h('button.btn.ghost', { type: 'button', text: t('common.cancel'), onClick: () => close() }),
      submitBtn = h(`button.btn.${danger ? 'danger' : 'primary'}`, { type: 'submit', form: id, text: submitLabel }),
    ],
  });
  async function run() {
    if (submitBtn.disabled) return;
    submitBtn.disabled = true;
    error.hidden = true;
    try {
      const keep = await onSubmit();
      if (keep !== false) dlg.close();
    } catch (err) {
      error.textContent = errorText(err);
      error.hidden = false;
    } finally {
      submitBtn.disabled = false;
    }
  }
  setTimeout(() => form.querySelector('input:not([type=hidden]):not([type=checkbox]):not([type=radio]), textarea, select')?.focus(), 30);
  return dlg;
}

export function field(label, control, hint = null) {
  return h('label.form-label', null, h('span', { text: label }), control, hint ? h('small.hint', { text: hint }) : null);
}

function textInput(value, { max = 100, placeholder = '' } = {}) {
  return h('input.field', { type: 'text', value: value || '', maxlength: String(max), placeholder, autocomplete: 'off' });
}

function selectInput(options, value) {
  return h('select.field', null, options.map(([v, text]) => h('option', { value: String(v), text, selected: String(v) === String(value) })));
}

export function checkRow(label, checked, hint = null) {
  const input = h('input', { type: 'checkbox', checked: !!checked });
  const row = h('label.check-row', null, input, h('span', null, h('b', { text: label }), hint ? h('small', { text: hint }) : null));
  return { row, input };
}

function reasonField() {
  const input = h('textarea.field', { rows: '2', maxlength: '512', placeholder: t('mod.reasonPlaceholder') });
  return { el: field(t('mod.reason'), input), value: () => input.value.trim() || null };
}

async function guard(fn, okText = null) {
  try {
    const r = await fn();
    if (okText) toast(okText);
    return r;
  } catch (err) {
    toast(errorText(err), 'error', 6000);
    return undefined;
  }
}

const guildName = (gid) => (store.guild(gid) || {}).name || '';

/** Bild aus einer Datei: quadratisch zuschneiden, höchstens 512 px (GIFs bleiben, wie sie sind). */
async function imageDataUrl(file) {
  if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) throw new Error(t('editprofile.badImage'));
  if (file.type === 'image/gif') {
    if (file.size > 8 * 1024 * 1024) throw new Error(t('editprofile.tooLarge'));
    return `data:image/gif;base64,${await fileToBase64(file)}`;
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error(t('editprofile.badImage')));
      i.src = url;
    });
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    if (!side) throw new Error(t('editprofile.badImage'));
    const size = Math.min(512, side);
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    canvas.getContext('2d').drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size);
    return canvas.toDataURL('image/png');
  } finally {
    URL.revokeObjectURL(url);
  }
}

function pickImage() {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp', hidden: true });
    input.addEventListener('change', () => {
      resolve(input.files && input.files[0] ? input.files[0] : null);
      input.remove();
    });
    // Abbrechen im Dateidialog
    input.addEventListener('cancel', () => {
      resolve(null);
      input.remove();
    });
    document.body.append(input);
    input.click();
  });
}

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
      can.manage_guild ? { icon: 'sliders', label: t('server.title'), action: () => guildSettingsDialog(guild) } : null,
      can.manage_channels ? { icon: 'plus', label: t('channel.create'), action: () => createChannelDialog(guild) } : null,
      can.ban ? { icon: 'gavel', label: t('bans.title'), action: () => bansDialog(guild) } : null,
      { icon: 'folder', label: t('folder.moveTo'), action: () => moveToFolderMenu(guild.id, anchor) },
      inFolder ? { icon: 'x', label: t('folder.removeFrom'), action: () => removeFromFolder(guild.id) } : null,
      canStep('guild', guild.id, -1) ? { icon: 'up', label: t('folder.moveUp'), action: () => moveStep('guild', guild.id, -1) } : null,
      canStep('guild', guild.id, 1) ? { icon: 'down', label: t('folder.moveDown'), action: () => moveStep('guild', guild.id, 1) } : null,
      { icon: 'copy', label: t('manage.copyId'), action: async () => { if (await copyText(guild.id)) toast(t('manage.idCopied')); } },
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

export function channelMenu(c, anchor) {
  const guild = store.guild(c.guildId);
  if (!guild) return;
  const can = guild.can || {};
  if (c.kind === 4) {
    const items = [
      can.manage_channels ? { icon: 'plus', label: t('channel.create'), action: () => createChannelDialog(guild, c.id) } : null,
      c.can_manage ? { icon: 'pencil', label: t('channel.editCategory'), action: () => editChannelDialog(c) } : null,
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
      overrideMuted
        ? { icon: 'bell', label: t('notify.unmuteChannel'), action: () => setMuted(guild.id, c.id, false, null, `#${c.name}`) }
        : { icon: 'bellOff', label: t('notify.muteChannel'), action: () => muteMenu(anchor, guild.id, c.id, `#${c.name}`) },
      c.thread ? null : { icon: 'bell', label: t('notify.settings'), action: () => notifyDialog(guild.id, c) },
      c.can_invite ? { icon: 'userPlus', label: t('invite.invite'), action: () => inviteDialog(guild.id, c.id) } : null,
      c.can_manage && !c.thread ? { icon: 'pencil', label: t('channel.edit'), action: () => editChannelDialog(c) } : null,
      { icon: 'external', label: t('chat.copyLink'), action: async () => { if (await copyText(channelLink(c))) toast(t('chat.linkCopied')); } },
      c.can_manage && !c.thread ? { icon: 'trash', label: t('channel.delete'), danger: true, action: () => deleteChannel(c) } : null,
    ],
  });
}

function editChannelDialog(c) {
  const name = textInput(c.name, { max: 100 });
  const fields = [field(t('channel.name'), name)];
  const hasTopic = [0, 5, 15].includes(c.kind);
  const topic = hasTopic ? h('textarea.field', { rows: '3', maxlength: c.kind === 15 ? '4096' : '1024' }) : null;
  if (topic) {
    topic.value = c.topic || '';
    fields.push(field(t('channel.topic'), topic));
  }
  const slow = [0, 15].includes(c.kind) ? selectInput(SLOWMODES.map((s) => [s, s ? durationText(s) : t('channel.slowOff')]), c.slowmode || 0) : null;
  if (slow) fields.push(field(t('channel.slowmode'), slow, t('channel.slowHint')));
  const nsfw = c.kind !== 4 ? checkRow(t('channel.nsfw'), c.nsfw, t('channel.nsfwHint')) : null;
  if (nsfw) fields.push(nsfw.row);
  return formDialog({
    title: c.kind === 4 ? t('channel.editCategory') : t('channel.editTitle', { name: c.name }),
    fields,
    onSubmit: async () => {
      const change = {};
      if (name.value.trim() !== c.name) change.name = name.value;
      if (topic && topic.value.trim() !== (c.topic || '')) change.topic = topic.value;
      if (slow && Number(slow.value) !== (c.slowmode || 0)) change.slowmode = Number(slow.value);
      if (nsfw && nsfw.input.checked !== !!c.nsfw) change.nsfw = nsfw.input.checked;
      if (!Object.keys(change).length) return true;
      await api.editChannel(c.id, change);
      toast(t('channel.saved'));
      return true;
    },
  });
}

function createChannelDialog(guild, parentId = null) {
  const name = textInput('', { max: 100, placeholder: t('channel.namePlaceholder') });
  const kinds = [[0, t('channel.kindText')], [2, t('channel.kindVoice')], [4, t('channel.kindCategory')]];
  let kind = 0;
  const radios = h('div.radio-list', { role: 'radiogroup', 'aria-label': t('channel.kind') }, kinds.map(([v, text]) => {
    const input = h('input', { type: 'radio', name: 'rf-kind', value: String(v), checked: v === 0 });
    input.addEventListener('change', () => { kind = v; parentRow.hidden = v === 4; });
    return h('label.check-row', null, input, channelIcon(v === 4 ? 0 : v), h('span', null, h('b', { text })));
  }));
  const categories = (store.channels.get(guild.id) || []).filter((c) => c.kind === 4);
  const parent = selectInput([['', t('channel.noCategory')], ...categories.map((c) => [c.id, c.name])], parentId || '');
  const parentRow = field(t('channel.category'), parent);
  return formDialog({
    title: t('channel.createTitle', { name: guild.name }),
    fields: [h('div.form-label', null, h('span', { text: t('channel.kind') }), radios), field(t('channel.name'), name), parentRow],
    submitLabel: t('channel.createButton'),
    onSubmit: async () => {
      const id = await api.createChannel(guild.id, name.value, kind, kind === 4 ? null : parent.value || null);
      toast(t('channel.created'));
      if (kind === 0 && id) ctx.openChannel(id);
      return true;
    },
  });
}

async function deleteChannel(c) {
  const ok = await confirmDialog({
    title: c.kind === 4 ? t('channel.deleteCategory') : t('channel.deleteTitle', { name: c.name }),
    text: t(c.kind === 4 ? 'channel.deleteCategoryText' : 'channel.deleteText', { name: c.name }),
    confirmLabel: t('common.delete'),
    danger: true,
  });
  if (ok) await guard(() => api.deleteChannel(c.id), t('channel.deleted'));
}

function guildSettingsDialog(guild) {
  const name = textInput(guild.name, { max: 100 });
  let iconData = null;
  let removeIcon = false;
  const preview = h('div.icon-preview');
  function renderPreview() {
    const url = removeIcon ? null : iconData || guildIconUrl(guild, 96);
    preview.replaceChildren(avatarEl(url, guild.name, guild.id, 'lg'),
      h('div.icon-actions', null,
        h('button.btn.small', { type: 'button', onClick: async () => {
          const file = await pickImage();
          if (!file) return;
          try {
            iconData = await imageDataUrl(file);
            removeIcon = false;
            renderPreview();
          } catch (err) {
            toast(errorText(err), 'error');
          }
        } }, icon('image'), t('server.changeIcon')),
        (guild.icon && !removeIcon) || iconData ? h('button.btn.ghost.small', { type: 'button', text: t('server.removeIcon'), onClick: () => { iconData = null; removeIcon = !!guild.icon; renderPreview(); } }) : null));
  }
  renderPreview();
  return formDialog({
    title: t('server.title'),
    fields: [preview, field(t('server.name'), name)],
    onSubmit: async () => {
      const change = {};
      if (name.value.trim() !== guild.name) change.name = name.value;
      if (iconData) change.icon = iconData;
      else if (removeIcon) change.removeIcon = true;
      if (!Object.keys(change).length) return true;
      await api.editGuild(guild.id, change);
      toast(t('server.saved'));
      return true;
    },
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
      dm.muted
        ? { icon: 'bell', label: t('notify.unmuteDm'), action: () => setMuted('@me', dm.id, false, null, dm.name) }
        : { icon: 'bellOff', label: t('notify.muteDm'), action: () => muteMenu(anchor, '@me', dm.id, dm.name) },
      group ? { icon: 'pencil', label: t('group.rename'), action: () => renameGroupDialog(dm) } : null,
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

function renameGroupDialog(dm) {
  const input = textInput(dm.name, { max: 100 });
  return formDialog({
    title: t('group.renameTitle'),
    fields: [field(t('group.name'), input)],
    onSubmit: () => api.renameGroup(dm.id, input.value),
  });
}

function removeMemberDialog(dm) {
  const list = h('div.pick-list');
  const dlg = modal({ title: t('group.removeMember'), body: list });
  for (const u of dm.recipients) {
    const name = u.global_name || u.username;
    list.append(h('div.pick-row', null,
      avatarEl(userAvatarUrl(u, 32), name, u.id, 'xs'),
      h('span.pick-name', { text: name }),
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

// ------------------------------------------------------------ Erwähnungen

/** Posteingang: Erwähnungen der letzten sieben Tage. */
export function showMentions(anchor) {
  const { close, el, reposition } = popover({ anchor, label: t('mentions.title'), className: 'list-card.mentions-card', placement: 'vertical' });
  const list = h('div.panel-list', { 'aria-live': 'polite' });
  const opts = { everyone: true, roles: true, guildId: null };
  const more = h('button.btn.block', { type: 'button', hidden: true, text: t('mentions.more'), onClick: () => load(false) });
  let last = null;
  let seq = 0;

  const toggle = (key, label) => {
    const b = h(`button.chip${opts[key] ? '.on' : ''}`, { type: 'button', 'aria-pressed': String(opts[key]), text: label });
    b.addEventListener('click', () => {
      opts[key] = !opts[key];
      b.classList.toggle('on', opts[key]);
      b.setAttribute('aria-pressed', String(opts[key]));
      load(true);
    });
    return b;
  };
  const scope = h('select.field.narrow', { 'aria-label': t('mentions.scope') },
    h('option', { value: '', text: t('mentions.allServers') }),
    store.guilds.map((g) => h('option', { value: g.id, text: g.name })));
  scope.addEventListener('change', () => { opts.guildId = scope.value || null; load(true); });

  el.append(
    h('div.panel-head', null, icon('inbox'), h('h3', { text: t('mentions.title') }),
      h('button.icon-btn', { type: 'button', title: t('common.close'), 'aria-label': t('common.close'), onClick: () => close() }, icon('x'))),
    h('div.mentions-filters', null, toggle('everyone', t('mentions.everyone')), toggle('roles', t('mentions.roles')), scope),
    list, more);

  function label(m) {
    const c = store.channel(m.channel_id);
    if (!c) return null;
    if (c.isDm) return c.name;
    const g = store.guild(c.guildId);
    return g ? `${c.name} · ${g.name}` : c.name;
  }

  async function load(fresh) {
    const mine = ++seq;
    if (fresh) {
      last = null;
      list.replaceChildren(h('div.panel-empty', null, h('span.spinner')));
      more.hidden = true;
    }
    more.disabled = true;
    let msgs;
    try {
      msgs = await api.getMentions(last, opts.guildId, opts.roles, opts.everyone);
    } catch (err) {
      if (mine !== seq) return;
      list.replaceChildren(h('div.panel-empty', null, h('p', { text: errorText(err) }),
        h('button.btn', { type: 'button', text: t('common.retry'), onClick: () => load(true) })));
      reposition();
      return;
    }
    if (mine !== seq || !el.isConnected) return;
    if (fresh) list.replaceChildren();
    if (!msgs.length && !list.children.length) {
      list.append(h('div.panel-empty', null, icon('inbox'), h('p', { text: t('mentions.empty') })));
    }
    for (const m of msgs) {
      const c = store.channel(m.channel_id);
      const row = renderPreview(m, {
        guildId: c && !c.isDm ? c.guildId : (m.guild_id || null),
        channelLabel: label(m),
        onJump: (msg) => { close(); ctx.jumpTo(msg.id, msg.channel_id); },
        extra: h('button.icon-btn', {
          type: 'button', title: t('mentions.dismiss'), 'aria-label': t('mentions.dismiss'),
          onClick: async (e) => {
            e.currentTarget.disabled = true;
            if (await guard(() => api.deleteMention(m.id).then(() => true))) row.remove();
            if (!list.children.length) list.append(h('div.panel-empty', null, icon('inbox'), h('p', { text: t('mentions.empty') })));
          },
        }, icon('check')),
      });
      list.append(row);
    }
    last = msgs.length ? msgs[msgs.length - 1].id : last;
    more.hidden = msgs.length < 25;
    more.disabled = false;
    reposition();
  }

  load(true);
  return close;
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

/** Ziele zum Weiterleiten: Direktnachrichten und Textkanäle, in denen man schreiben darf. */
async function forwardTargets() {
  const out = store.dms.filter((d) => !d.request).map((d) => ({ id: d.id, name: d.name, sub: d.kind === 3 ? t('forward.group') : t('forward.dm'), dm: d, guild: null }));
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
      if ((TEXT_KINDS.has(c.kind) || (c.thread && c.thread.joined)) && c.can_send) out.push({ id: c.id, name: c.name, sub: g.name, kind: c.kind, guild: g });
    }
  }
  return out;
}

export async function forwardDialog(m) {
  const filter = h('input.field', { type: 'search', placeholder: t('forward.search'), 'aria-label': t('forward.search') });
  const list = h('div.pick-list', null, h('div.panel-empty', null, h('span.spinner')));
  const comment = h('input.field', { type: 'text', maxlength: '2000', placeholder: t('forward.comment'), 'aria-label': t('forward.comment') });
  const chosen = new Set();
  let targets = [];
  let send;

  function render() {
    const q = filter.value.trim().toLowerCase();
    const rows = targets.filter((x) => !q || x.name.toLowerCase().includes(q) || (x.sub || '').toLowerCase().includes(q)).slice(0, 200);
    list.replaceChildren(...(rows.length ? rows.map((x) => {
      const input = h('input', { type: 'checkbox', checked: chosen.has(x.id), disabled: !chosen.has(x.id) && chosen.size >= 5 });
      input.addEventListener('change', () => {
        if (input.checked) chosen.add(x.id);
        else chosen.delete(x.id);
        render();
      });
      const pic = x.dm
        ? avatarEl(x.dm.kind === 3 ? null : userAvatarUrl(x.dm.recipients[0] || {}, 32), x.name, x.id, 'xs')
        : h('span.pick-icon', null, channelIcon(x.kind));
      return h('label.pick-row', null, input, pic, h('span.pick-name', null, x.name, x.sub ? h('small', { text: x.sub }) : null));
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
          await api.forwardMessage(m.channel_id, m.id, [...chosen], comment.value.trim() || null);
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
  targets = await forwardTargets();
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
export function bansDialog(guild) {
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
  const dlg = modal({
    title: t('bans.titleIn', { server: guild.name }),
    body: h('div.picker-form', null, filter, list, countEl),
    footer: ({ close }) => [h('button.btn.ghost', { type: 'button', text: t('common.close'), onClick: () => close() })],
  });
  setTimeout(() => filter.focus(), 30);
  api.getBans(guild.id).then((list_) => {
    bans = (list_ || []).slice().sort((a, b) => banCollator.compare(nameOf(a.user), nameOf(b.user)));
    if (dlg.card.isConnected) render();
  }).catch((err) => {
    if (dlg.card.isConnected) list.replaceChildren(h('div.list-empty.error', { text: errorText(err) }));
  });
  return dlg;
}

export { joinDialog };
