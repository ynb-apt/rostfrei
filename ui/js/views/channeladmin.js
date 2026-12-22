// Kanäle verwalten: Einstellungen, Rechte, Einladungen, Webhooks, anlegen,
// duplizieren und verschieben.

import { h, avatarEl } from '../util.js';
import { icon, channelIcon } from '../icons.js';
import { confirmDialog, toast } from './overlay.js';
import { formDialog, field, textInput, selectInput, checkRow, guard, durationText, emojiField } from './form.js';
import { pagesDialog, savePage, diffOf, switchRow, changed } from './pages.js';
import { pickOne, pickMember, roleDot, roleItem } from './pickers.js';
import { overwritePermissions, has, bit, MANAGE_ROLES, MANAGE_CHANNELS, VIEW_CHANNEL, CONNECT } from './permissions.js';
import { loadAdmin, inviteList, webhookList } from './serveradmin.js';
import { store } from '../store.js';
import { api } from '../api.js';
import { t } from '../i18n.js';

const FORUMS = [15, 16];
const VOICES = [2, 13];
const SLOWMODES = [0, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 21600];
/** Minuten ohne neue Nachricht, bis ein Thread verschwindet */
const ARCHIVE = [60, 1440, 4320, 10080];
/** Höchste Tonqualität in kbit/s je Boost-Stufe */
const BITRATES = [96, 128, 256, 384];
const REQUIRE_TAG = 1 << 4;
const MAX_TAGS = 20;

const isVoice = (c) => VOICES.includes(c.kind);
const slowSelect = (value) => selectInput([...new Set([...SLOWMODES, value || 0])].sort((a, b) => a - b).map((s) => [s, s ? durationText(s) : t('channel.slowOff')]), value || 0);

export async function openChannelSettings(c, start = null) {
  const guild = store.guild(c.guildId);
  const admin = guild && await guard(() => loadAdmin(guild));
  if (!admin) return null;
  const own = () => admin.view.channels.find((x) => x.id === c.id);
  if (!own()) {
    toast(t('core.error.unknownChannel'), 'error');
    return null;
  }
  const rights = BigInt(own().permissions);
  const page = (id, allowed, label, build) => (allowed ? { id, label, build: (ctx) => build(ctx, admin, own()) } : null);
  const pages = [
    page('overview', has(rights, MANAGE_CHANNELS), t('server.overview'), overviewPage),
    page('permissions', has(rights, MANAGE_ROLES), t('role.permissions'), permissionsPage),
    page('invites', c.kind !== 4 && has(rights, MANAGE_CHANNELS), t('server.invites'), invitesPage),
    page('webhooks', c.kind !== 4 && has(rights, 29), 'Webhooks', webhooksPage),
  ].filter(Boolean);
  if (!pages.length) return null;
  return pagesDialog({ title: c.kind === 4 || isVoice(c) ? c.name : t('channel.editTitle', { name: c.name }), pages, start });
}

// ------------------------------------------------------------- Übersicht

async function overviewPage(ctx, admin, own) {
  const raw = await api.request('channel', { ids: { channel: own.id } });
  const { kind } = own;
  const forum = FORUMS.includes(kind);
  const text = kind === 0 || kind === 5;
  const voice = isVoice(own);
  const rows = []; // [Feld, neuer Wert, alter Wert] – als Funktionen, damit immer der aktuelle Stand zählt
  const parts = [];
  const add = (key, control, now, old, el) => {
    rows.push(() => [key, now(control), old]);
    parts.push(el);
  };

  const name = textInput(raw.name, { max: 100 });
  add('name', name, (e) => e.value.trim(), raw.name, field(t('channel.name'), name));

  if (text || forum) {
    const topic = h('textarea.field', { rows: '3', maxlength: forum ? '4096' : '1024' });
    topic.value = raw.topic || '';
    add('topic', topic, (e) => e.value.trim() || null, raw.topic, field(t('channel.topic'), topic));
  }
  if (kind !== 4) {
    const parents = admin.view.channels.filter((x) => x.kind === 4).map((x) => [x.id, x.name]);
    const parent = selectInput([['', t('channel.noCategory')], ...parents], raw.parent_id || '');
    add('parent_id', parent, (e) => e.value || null, raw.parent_id, field(t('channel.category'), parent));
  }
  if (kind === 0 || forum || voice) {
    const slow = slowSelect(raw.rate_limit_per_user);
    add('rate_limit_per_user', slow, (e) => Number(e.value), raw.rate_limit_per_user || 0, field(t('channel.slowmode'), slow, t('channel.slowHint')));
  }
  if (forum) {
    const slow = slowSelect(raw.default_thread_rate_limit_per_user);
    add('default_thread_rate_limit_per_user', slow, (e) => Number(e.value), raw.default_thread_rate_limit_per_user || 0, field(t('channel.postSlowmode'), slow));
  }
  if (text || forum) {
    const hide = selectInput(ARCHIVE.map((m) => [m, durationText(m * 60)]), raw.default_auto_archive_duration || 4320);
    add('default_auto_archive_duration', hide, (e) => Number(e.value), raw.default_auto_archive_duration || 4320, field(t('channel.archive'), hide));
  }
  if (voice) {
    const max = kind === 13 ? 64 : BITRATES[admin.view.premium_tier] || 96;
    const now = Math.round((raw.bitrate || 64000) / 1000);
    const label = h('span.value', { text: `${now} kbit/s` });
    const rate = h('input', { type: 'range', min: '8', max: String(Math.max(max, now)), step: '1', value: String(now) });
    rate.addEventListener('input', () => { label.textContent = `${rate.value} kbit/s`; });
    add('bitrate', rate, (e) => Number(e.value) * 1000, now * 1000, field(t('channel.bitrate'), h('div.range-row', null, rate, label)));
    const limit = h('input.field', { type: 'number', min: '0', max: kind === 13 ? '10000' : '99', value: String(raw.user_limit || 0) });
    add('user_limit', limit, (e) => Math.max(0, Number(e.value) || 0), raw.user_limit || 0, field(t('channel.userLimit'), limit, t('channel.userLimitHint')));
    const regions = await admin.ask('regions').catch(() => []);
    const region = selectInput([['', t('presence.auto')], ...regions.filter((r) => !r.deprecated || r.id === raw.rtc_region).map((r) => [r.id, r.name])], raw.rtc_region || '');
    add('rtc_region', region, (e) => e.value || null, raw.rtc_region, field(t('channel.region'), region));
  }
  if (forum) {
    const tags = tagEditor(raw.available_tags || [], admin.guild.id);
    add('available_tags', tags, (e) => e.value(), tags.before, tags.el);
    const need = checkRow(t('channel.requireTag'), (raw.flags || 0) & REQUIRE_TAG);
    add('flags', need.input, (e) => (e.checked ? (raw.flags || 0) | REQUIRE_TAG : (raw.flags || 0) & ~REQUIRE_TAG), raw.flags || 0, need.row);
    const old = raw.default_reaction_emoji || {};
    const start = { emoji_id: old.emoji_id || null, emoji_name: old.emoji_name || null };
    const reaction = emojiField({ id: start.emoji_id, name: start.emoji_name, guildId: admin.guild.id });
    add('default_reaction_emoji', reaction, (e) => { const v = e.value(); return v.emoji_id || v.emoji_name ? v : null; }, start.emoji_id || start.emoji_name ? start : null,
      h('div.form-label', null, h('span', { text: t('channel.defaultReaction') }), reaction.el));
    const sort = selectInput([[0, t('channel.sortActivity')], [1, t('channel.sortCreated')]], raw.default_sort_order || 0);
    add('default_sort_order', sort, (e) => Number(e.value), raw.default_sort_order || 0, field(t('channel.sort'), sort));
  }
  if (text && (kind === 5 || admin.view.features.includes('NEWS') || admin.view.features.includes('COMMUNITY'))) {
    const news = checkRow(t('channel.announcement'), kind === 5, t('channel.announcementHint'));
    add('type', news.input, (e) => (e.checked ? 5 : 0), kind, news.row);
  }
  if (kind !== 4) {
    const nsfw = checkRow(t('channel.nsfw'), raw.nsfw, t('channel.nsfwHint'));
    add('nsfw', nsfw.input, (e) => e.checked, !!raw.nsfw, nsfw.row);
  }

  return h('div', null,
    savePage(ctx, {
      okText: t('channel.saved'),
      content: parts,
      changes: () => diffOf(rows.map((r) => r())),
      save: async (body) => {
        const next = await api.request('updateChannel', { ids: { channel: own.id }, body });
        Object.assign(own, { name: next.name, kind: next.type, parent_id: next.parent_id || null });
        return true;
      },
    }),
    h('div.danger-zone', null, h('button.btn.danger.small', {
      type: 'button',
      onClick: async () => { if (await deleteChannel({ ...own, guildId: admin.guild.id })) { ctx.setUnsaved(() => false); ctx.dlg.close(); } },
    }, icon('trash'), t(kind === 4 ? 'channel.deleteCategory' : 'channel.delete'))));
}

/** Tags eines Forums: Emoji, Name und ob nur Moderatoren sie vergeben. */
function tagEditor(tags, guildId) {
  const list = h('div.tag-list');
  const add = h('button.btn.small', { type: 'button', onClick: () => { row({}); update(); list.lastElementChild.querySelector('input').focus(); } }, icon('plus'), t('channel.addTag'));
  const el = h('div.form-label', null, h('span', { text: t('forum.tags') }), list, h('div', null, add));
  let rows = [];
  const update = () => { add.disabled = rows.length >= MAX_TAGS; };
  function row(tag) {
    const emoji = emojiField({ id: tag.emoji_id, name: tag.emoji_name, guildId });
    const name = textInput(tag.name, { max: 20, placeholder: t('channel.name') });
    const mods = h('input', { type: 'checkbox', checked: !!tag.moderated });
    const entry = { read: () => ({ ...(tag.id ? { id: tag.id } : {}), name: name.value.trim(), moderated: mods.checked, ...emoji.value() }) };
    rows.push(entry);
    const line = h('div.tag-row', null, emoji.el, name, h('label', { title: t('channel.tagModerated') }, mods, icon('shield')),
      h('button.icon-btn.danger', { type: 'button', title: t('common.remove'), 'aria-label': t('common.remove'), onClick: () => {
        rows = rows.filter((x) => x !== entry);
        line.remove();
        update();
        changed(list);
      } }, icon('x')));
    emoji.el.lastElementChild.remove(); // „Entfernen“ braucht hier zu viel Platz
    list.append(line);
  }
  tags.forEach(row);
  update();
  const value = () => rows.map((r) => r.read()).filter((r) => r.name);
  return { el, value, before: value() };
}

// ------------------------------------------------------------- Rechte

const key = (o) => `${o.id}:${o.allow}:${o.deny}`;
const sameRights = (a, b) => a.length === b.length && a.map(key).sort().join() === b.map(key).sort().join();
const closed = (o) => o && has(BigInt(o.deny), VIEW_CHANNEL);
const asBody = (o) => ({ id: o.id, type: o.kind, allow: String(o.allow), deny: String(o.deny) });

function permissionsPage(ctx, admin, own, chosen = null) {
  const gid = admin.guild.id;
  const everyone = own.overwrites.find((o) => o.id === gid) || { id: gid, kind: 0, allow: '0', deny: '0' };
  const roleOf = (o) => admin.view.roles.find((r) => r.id === o.id);
  const nameOf = (o) => (o.id === gid ? '@everyone' : o.kind === 0 ? (roleOf(o) || {}).name : o.name) || t('common.unknown');
  const parent = own.parent_id && admin.view.channels.find((c) => c.id === own.parent_id);
  const redraw = (id) => ctx.show((c) => permissionsPage(c, admin, own, id));

  const put = async (o) => {
    await api.request('setOverwrite', { ids: { channel: own.id, overwrite: o.id }, body: asBody(o) });
    own.overwrites = [...own.overwrites.filter((x) => x.id !== o.id), o];
  };
  const add = async (o) => {
    if (own.overwrites.some((x) => x.id === o.id)) return redraw(o.id);
    if (await guard(() => put(o).then(() => true))) redraw(o.id);
    return undefined;
  };

  // Mit wem der Kanal geteilt ist: @everyone zuerst, dann Rollen nach Rang, dann Mitglieder
  const rank = (o) => (o.id === gid ? -1 : o.kind === 1 ? 1e6 : admin.view.roles.findIndex((r) => r.id === o.id));
  const entries = [everyone, ...own.overwrites.filter((o) => o.id !== gid)].sort((a, b) => rank(a) - rank(b));
  const current = entries.find((o) => o.id === chosen) || entries[0];
  const people = h('div.overwrite-list', { role: 'tablist' }, entries.map((o) => h(`button${o === current ? '.on' : ''}`, {
    type: 'button', role: 'tab', 'aria-selected': String(o === current), onClick: async () => { if (await ctx.mayLeave()) redraw(o.id); },
  }, o.kind === 1 ? avatarEl(null, nameOf(o), o.id, 'xs') : roleDot(roleOf(o)), h('span', { text: nameOf(o) }))));

  const editor = overwritePermissions({
    allow: BigInt(current.allow), deny: BigInt(current.deny), kind: own.kind, locked: false,
    // Vergeben darf man nur, was man selbst hat
    mine: BigInt(admin.view.permissions) | BigInt(own.permissions),
  });
  const page = savePage(ctx, {
    okText: t('channel.saved'),
    content: editor.el,
    changes: () => {
      const v = editor.value();
      return diffOf([['allow', v.allow.toString(), current.allow], ['deny', v.deny.toString(), current.deny]]);
    },
    save: async (body) => { await put({ ...current, ...body }); return true; },
    after: () => redraw(current.id),
  });

  const shut = isVoice(own) ? bit(VIEW_CHANNEL) | bit(CONNECT) : bit(VIEW_CHANNEL);
  return h('div', null,
    switchRow(t('channel.private'), t('channel.privateHint'), closed(everyone), async (on) => {
      const [allow, deny] = [BigInt(everyone.allow), BigInt(everyone.deny)];
      await put({ ...everyone, allow: (on ? allow & ~shut : allow).toString(), deny: (on ? deny | shut : deny & ~shut).toString() });
      redraw(gid);
    }).row,
    parent ? h('div.sync-row', null, h('span.hint', { text: t(sameRights(own.overwrites, parent.overwrites) ? 'channel.synced' : 'channel.notSynced', { name: parent.name }) }),
      sameRights(own.overwrites, parent.overwrites) ? null : h('button.btn.small', { type: 'button', text: t('channel.sync'), onClick: async () => {
        const ok = await guard(() => api.request('updateChannel', { ids: { channel: own.id }, body: { permission_overwrites: parent.overwrites.map(asBody) } }).then(() => true));
        if (!ok) return;
        own.overwrites = parent.overwrites.map((o) => ({ ...o }));
        redraw(null);
      } })) : null,
    people,
    h('div.inline.pad', null,
      h('button.btn.small', { type: 'button', onClick: async () => {
        const r = await pickOne({ title: t('channel.addRole'), placeholder: t('search.go'), items: admin.view.roles.filter((x) => !own.overwrites.some((o) => o.id === x.id)).map(roleItem) });
        if (r) add({ id: r.id, kind: 0, allow: closed(everyone) ? shut.toString() : '0', deny: '0' });
      } }, icon('plus'), t('channel.addRole')),
      h('button.btn.small', { type: 'button', onClick: async () => {
        const m = await pickMember(gid, t('channel.addMember'));
        if (m) add({ id: m.id, kind: 1, name: m.name, allow: closed(everyone) ? shut.toString() : '0', deny: '0' });
      } }, icon('userPlus'), t('channel.addMember')),
      current.id === gid || !own.overwrites.includes(current) ? null : h('button.btn.ghost.small', { type: 'button', text: t('chat.removeFile', { name: nameOf(current) }), onClick: async () => {
        if (await guard(() => api.request('deleteOverwrite', { ids: { channel: own.id, overwrite: current.id } }).then(() => true))) {
          own.overwrites = own.overwrites.filter((o) => o !== current);
          redraw(null);
        }
      } })),
    page);
}

// ------------------------------------------------- Einladungen, Webhooks

const invitesPage = async (ctx, admin, own) => inviteList(await api.request('channelInvites', { ids: { channel: own.id } }));
const webhooksPage = async (ctx, admin, own) => webhookList(await api.request('channelWebhooks', { ids: { channel: own.id } }), admin, ctx.reload, own.id);

// ------------------------------------------- Anlegen, kopieren, löschen

export async function createChannelDialog(guild, parentId = null, openChannel = () => {}) {
  const community = guild.community;
  const kinds = [[0, 'channel.kindText'], [2, 'channel.kindVoice'], ...(community ? [[5, 'channel.announcement'], [15, 'channel.kindForum'], [13, 'audit.stage']] : []), [4, 'channel.kindCategory']];
  const name = textInput('', { max: 100, placeholder: t('channel.namePlaceholder') });
  let kind = 0;
  const radios = h('div.radio-list', { role: 'radiogroup', 'aria-label': t('channel.kind') }, kinds.map(([v, label]) => {
    const input = h('input', { type: 'radio', name: 'rf-kind', value: String(v), checked: v === 0 });
    input.addEventListener('change', () => { kind = v; parentRow.hidden = v === 4; });
    return h('label.check-row', null, input, v === 4 ? icon('folder') : channelIcon(v), h('span', null, h('b', { text: t(label) })));
  }));
  const categories = (store.channels.get(guild.id) || []).filter((c) => c.kind === 4);
  const parent = selectInput([['', t('channel.noCategory')], ...categories.map((c) => [c.id, c.name])], parentId || '');
  const parentRow = field(t('channel.category'), parent);
  const secret = checkRow(t('channel.private'), false, t('channel.privateHint'));
  return formDialog({
    title: t('channel.createTitle', { name: guild.name }),
    fields: [h('div.form-label', null, h('span', { text: t('channel.kind') }), radios), field(t('channel.name'), name), parentRow, (guild.can || {}).manage_roles ? secret.row : null],
    submitLabel: t('channel.createButton'),
    onSubmit: async () => {
      const shut = (VOICES.includes(kind) ? bit(VIEW_CHANNEL) | bit(CONNECT) : bit(VIEW_CHANNEL)).toString();
      const made = await api.request('createChannel', { ids: { guild: guild.id }, body: {
        name: name.value, type: kind, ...(kind === 4 || !parent.value ? {} : { parent_id: parent.value }),
        // Privat: für alle zu, nur man selbst kommt hinein
        ...(secret.input.checked ? { permission_overwrites: [{ id: guild.id, type: 0, allow: '0', deny: shut }, { id: store.me.id, type: 1, allow: shut, deny: '0' }] } : {}),
      } });
      toast(t('channel.created'));
      if (kind === 0 && made.id) openChannel(made.id);
    },
  });
}

/** Neuer Kanal mit denselben Einstellungen und Rechten. */
export async function cloneChannel(c) {
  const raw = await guard(() => api.request('channel', { ids: { channel: c.id } }));
  if (!raw) return;
  const name = textInput(raw.name, { max: 100 });
  formDialog({
    title: t('channel.clone'),
    intro: t('channel.cloneIntro', { name: c.name }),
    fields: [field(t('channel.name'), name)],
    submitLabel: t('channel.createButton'),
    onSubmit: async () => {
      const body = { name: name.value, type: raw.type };
      for (const k of ['topic', 'nsfw', 'rate_limit_per_user', 'bitrate', 'user_limit', 'parent_id', 'rtc_region', 'default_auto_archive_duration', 'default_thread_rate_limit_per_user', 'default_sort_order']) {
        if (raw[k] !== undefined && raw[k] !== null && raw[k] !== '') body[k] = raw[k];
      }
      body.permission_overwrites = (raw.permission_overwrites || []).map((o) => ({ id: o.id, type: Number(o.type), allow: String(o.allow), deny: String(o.deny) }));
      await api.request('createChannel', { ids: { guild: c.guildId }, body });
      toast(t('channel.created'));
    },
  });
}

export async function deleteChannel(c) {
  const ok = await confirmDialog({
    title: c.kind === 4 ? t('channel.deleteCategory') : t('channel.deleteTitle', { name: c.name }),
    text: t(c.kind === 4 ? 'channel.deleteCategoryText' : 'channel.deleteText', { name: c.name }),
    confirmLabel: t('common.delete'),
    danger: true,
  });
  return ok && !!(await guard(() => api.deleteChannel(c.id).then(() => true), t('channel.deleted')));
}

// ------------------------------------------------------------- Verschieben

/** Discord sortiert Sprach- und Textkanäle einer Kategorie getrennt. */
const lane = (c) => (c.kind === 4 ? 'category' : isVoice(c) ? 'voice' : 'text');
const siblings = (channels, c, parentId = c.parent_id) => channels.filter((x) => lane(x) === lane(c) && (c.kind === 4 || (x.parent_id || null) === (parentId || null)));

/** Neue Reihenfolge an Discord melden – nur Kanäle, deren Platz sich ändert. */
async function saveOrder(guildId, order, moved, parentId) {
  const body = order.map((c, position) => ({ c, position })).filter(({ c, position }) => c.position !== position || (c === moved && parentId !== undefined))
    .map(({ c, position }) => ({ id: c.id, position, ...(c === moved && parentId !== undefined ? { parent_id: parentId } : {}) }));
  if (body.length) await guard(() => api.request('orderChannels', { ids: { guild: guildId }, body }));
}

/** Einen Platz nach oben (-1) oder unten (1): Funktion, die das erledigt, oder null am Rand. */
export function stepChannel(guildId, channels, id, by) {
  const c = channels.find((x) => x.id === id);
  const order = c ? siblings(channels, c) : [];
  const i = order.indexOf(c);
  if (i < 0 || !order[i + by]) return null;
  return async () => {
    // Die Kanalliste zeigt nur sichtbare Kanäle; gezählt wird mit allen
    const all = (await api.adminView(guildId)).channels;
    const me = all.find((x) => x.id === id);
    const list = siblings(all, me);
    const target = list.findIndex((x) => x.id === order[i + by].id);
    list.splice(list.indexOf(me), 1);
    list.splice(target, 0, me);
    await saveOrder(guildId, list, me);
  };
}

/** Ziehen und Ablegen: vor/nach einem Kanal oder in eine Kategorie. */
export async function dropChannel(guildId, id, targetId, zone) {
  const all = (await api.adminView(guildId)).channels;
  const me = all.find((x) => x.id === id);
  const target = all.find((x) => x.id === targetId);
  if (!me || !target || me === target) return;
  if (me.kind !== 4 && target.kind === 4) {
    const list = siblings(all, me, target.id).filter((x) => x !== me);
    await saveOrder(guildId, [me, ...list], me, target.id);
    return;
  }
  if (lane(me) !== lane(target)) {
    // Text neben Sprache: nur die Kategorie wechselt
    if (me.kind !== 4 && target.kind !== 4 && (me.parent_id || null) !== (target.parent_id || null)) {
      await saveOrder(guildId, [...siblings(all, me, target.parent_id).filter((x) => x !== me), me], me, target.parent_id || null);
    }
    return;
  }
  const list = siblings(all, me, target.parent_id).filter((x) => x !== me);
  list.splice(list.indexOf(target) + (zone === 'after' ? 1 : 0), 0, me);
  await saveOrder(guildId, list, me, (me.parent_id || null) === (target.parent_id || null) ? undefined : target.parent_id || null);
}
