// Servereinstellungen: Übersicht, Sicherheit, Mitglieder, Einladungen und
// Verknüpfungen. Rollen, Emojis, AutoMod und Audit-Log haben eigene Dateien.

import { h, avatarEl, userAvatarUrl, guildIconUrl, copyText, formatShort, formatDate } from '../util.js';
import { icon } from '../icons.js';
import { confirmDialog, toast } from './overlay.js';
import { formDialog, field, textInput, selectInput, checkRow, reasonField, guard, durationText, imageField } from './form.js';
import { pagesDialog, savePage, diffOf, group, switchRow } from './pages.js';
import { pickMember, chipField, roleItem } from './pickers.js';
import { has, MANAGE_GUILD, MANAGE_ROLES } from './permissions.js';
import { rolesPage } from './roles.js';
import { expressionsPage } from './expressions.js';
import { automodPage } from './automod.js';
import { auditPage } from './auditlog.js';
import { bansPanel, moderationMenu, inviteDialog } from './manage.js';
import { api, errorText } from '../api.js';
import { t, tn } from '../i18n.js';

const AFK_TIMES = [60, 300, 900, 1800, 3600];
const MEMBERS = 50;
const link = (code) => `https://discord.gg/${code}`;

/** Gemeinsamer Stand aller Seiten: Server, Rechte, Rollen, Kanäle und Anfragen dazu. */
export async function loadAdmin(guild) {
  const admin = {
    guild,
    view: await api.adminView(guild.id),
    /** Anfrage aus dem Katalog; der Server steht schon drin */
    ask: (name, { ids = {}, ...rest } = {}) => api.request(name, { ids: { guild: guild.id, ...ids }, ...rest }),
    may: (n) => has(BigInt(admin.view.permissions), n),
    load: async () => { admin.view = Object.assign(admin.view, await api.adminView(guild.id)); },
    /** Antwort von Discord in die Rollenliste übernehmen */
    putRole(raw) {
      const role = {
        id: raw.id, name: raw.name, color: raw.color || 0, hoist: !!raw.hoist, mentionable: !!raw.mentionable, managed: !!raw.managed,
        position: raw.position, permissions: String(raw.permissions), icon: raw.icon || null, unicode_emoji: raw.unicode_emoji || null,
      };
      const { roles } = admin.view;
      const i = roles.findIndex((r) => r.id === role.id);
      if (i >= 0) roles[i] = role;
      else {
        const at = roles.findIndex((r) => r.id === guild.id || r.position < role.position);
        roles.splice(at < 0 ? roles.length : at, 0, role);
      }
      return role;
    },
  };
  return admin;
}

export async function openServerSettings(guild, start = null) {
  const admin = await guard(() => loadAdmin(guild));
  if (!admin) return null;
  const page = (id, allowed, label, build) => (allowed ? { id, label, build: (ctx) => build(ctx, admin) } : null);
  const manage = admin.may(MANAGE_GUILD);
  const pages = [
    page('overview', manage, t('server.overview'), overviewPage),
    page('roles', admin.may(MANAGE_ROLES), t('mod.roles'), rolesPage),
    page('expressions', admin.may(30) || admin.may(43), t('server.expressions'), expressionsPage),
    page('safety', manage, t('server.safety'), safetyPage),
    page('automod', manage, t('server.automod'), automodPage),
    page('audit', admin.may(7), t('server.audit'), auditPage),
    page('members', manage, t('members.title'), membersPage),
    page('bans', admin.may(2), t('bans.title'), (ctx, a) => bansPanel(a.guild)),
    page('invites', manage, t('server.invites'), invitesPage),
    page('integrations', manage || admin.may(29), t('server.integrations'), integrationsPage),
  ].filter(Boolean);
  if (!pages.length) {
    toast(t('core.error.missingPermission'), 'error');
    return null;
  }
  return pagesDialog({ title: `${t('server.title')} – ${guild.name}`, pages, start });
}

// ------------------------------------------------------------- Übersicht

// Discord speichert, was *nicht* gemeldet werden soll
const SYSTEM_FLAGS = [[0, 'server.sysJoin'], [3, 'server.sysReply'], [1, 'server.sysBoost'], [2, 'server.sysTips']];

async function overviewPage(ctx, admin) {
  const g = await admin.ask('guild');
  const community = g.features.includes('COMMUNITY');
  const picture = imageField({ url: guildIconUrl({ id: g.id, icon: g.icon }, 128), name: g.name, seed: g.id });
  const name = textInput(g.name, { max: 100 });
  const description = community ? h('textarea.field', { rows: '2', maxlength: '300' }) : null;
  if (description) description.value = g.description || '';

  const channels = (kinds) => admin.view.channels.filter((c) => kinds.includes(c.kind)).map((c) => [c.id, c.kind === 0 ? `#${c.name}` : c.name]);
  const none = ['', t('server.noChannel')];
  const afk = selectInput([none, ...channels([2])], g.afk_channel_id || '');
  const afkTime = selectInput(AFK_TIMES.map((s) => [s, durationText(s)]), g.afk_timeout);
  const system = selectInput([none, ...channels([0])], g.system_channel_id || '');
  const flags = SYSTEM_FLAGS.map(([n, key]) => ({ n, ...checkRow(t(key), !((g.system_channel_flags >> n) & 1)) }));
  const notify = selectInput([[0, t('notify.all')], [1, t('notify.mentions')]], g.default_message_notifications);
  const flagValue = () => flags.reduce((v, f) => (f.input.checked ? v & ~(1 << f.n) : v | (1 << f.n)), g.system_channel_flags || 0);

  const page = savePage(ctx, {
    content: [picture.el, field(t('server.name'), name),
      description ? field(t('form.description'), description) : null,
      field(t('server.afkChannel'), afk), field(t('server.afkTimeout'), afkTime),
      field(t('server.systemChannel'), system), h('div', null, flags.map((f) => f.row)),
      field(t('server.defaultNotify'), notify)],
    changes: () => diffOf([
      ['name', name.value.trim(), g.name], ['icon', picture.value()],
      ['description', description ? description.value.trim() || null : undefined, g.description],
      ['afk_channel_id', afk.value || null, g.afk_channel_id], ['afk_timeout', Number(afkTime.value), g.afk_timeout],
      ['system_channel_id', system.value || null, g.system_channel_id], ['system_channel_flags', flagValue(), g.system_channel_flags || 0],
      ['default_message_notifications', Number(notify.value), g.default_message_notifications],
    ]),
    save: (body) => admin.ask('updateGuild', { body }).then(() => true),
  });
  return h('div', null, page, await templateBox(ctx, admin),
    admin.view.owner ? h('div.danger-zone', null,
      h('button.btn.small', { type: 'button', onClick: () => transferDialog(ctx, admin) }, icon('crown'), t('server.transfer')),
      h('button.btn.danger.small', { type: 'button', onClick: () => deleteDialog(ctx, admin) }, icon('trash'), t('server.delete'))) : null);
}

/** Vorlage: Link, mit dem andere einen Server mit denselben Kanälen und Rollen anlegen. */
async function templateBox(ctx, admin) {
  const [tpl] = await admin.ask('templates').catch(() => []);
  const run = (name, args = {}) => guard(async () => { await admin.ask(name, args); ctx.reload(); });
  const url = tpl && `https://discord.new/${tpl.code}`;
  return group(t('server.template'), h('p.hint', { text: t('server.templateHint') }), tpl
    ? [h('div.url-box', { text: url }), h('div.inline.pad', null,
      h('button.btn.small', { type: 'button', onClick: () => copyLink(url) }, icon('copy'), t('invite.copy')),
      tpl.is_dirty === false ? null : h('button.btn.small', { type: 'button', text: t('server.templateSync'), onClick: () => run('syncTemplate', { ids: { code: tpl.code } }) }),
      h('button.btn.ghost.small', { type: 'button', text: t('common.delete'), onClick: () => run('deleteTemplate', { ids: { code: tpl.code } }) }))]
    : h('button.btn.small', { type: 'button', text: t('invite.create'), onClick: () => run('createTemplate', { body: { name: admin.guild.name } }) }));
}

async function copyLink(url) {
  if (await copyText(url)) toast(t('chat.linkCopied'));
}

async function transferDialog(ctx, admin) {
  const m = await pickMember(admin.guild.id, t('server.transfer'));
  if (!m) return;
  const code = textInput('', { max: 20 });
  formDialog({
    title: t('server.transferTitle', { server: admin.guild.name, name: m.name }),
    intro: t('server.transferText', { name: m.name }),
    danger: true,
    submitLabel: t('server.transfer'),
    // Ohne Zwei-Faktor-Anmeldung verlangt Discord einen Code aus einer E-Mail
    fields: [field(t('server.ownerCode'), code, t('server.ownerCodeHint')),
      h('button.btn.small', { type: 'button', text: t('mfa.sendCode'), onClick: () => guard(() => admin.ask('ownerCode'), t('mfa.codeSent')) })],
    onSubmit: async () => {
      await admin.ask('updateGuild', { body: { owner_id: m.id, ...(code.value.trim() ? { code: code.value.trim() } : {}) } });
      ctx.dlg.close();
    },
  });
}

function deleteDialog(ctx, admin) {
  const { name } = admin.guild;
  const input = textInput('', { max: 100, placeholder: name });
  formDialog({
    title: t('form.deleteTitle', { name }),
    intro: t('server.deleteText'),
    danger: true,
    submitLabel: t('server.delete'),
    fields: [field(t('server.typeName', { name }), input)],
    onSubmit: async () => {
      if (input.value.trim() !== name.trim()) throw new Error(t('server.nameMismatch'));
      await admin.ask('deleteGuild');
      ctx.dlg.close();
    },
  });
}

// ------------------------------------------------------------- Sicherheit

async function safetyPage(ctx, admin) {
  const g = await admin.ask('guild');
  const community = g.features.includes('COMMUNITY');
  const level = selectInput([0, 1, 2, 3, 4].map((n) => [n, t(`safety.level${n}`)]), g.verification_level);
  const filter = selectInput([0, 1, 2].map((n) => [n, t(`safety.filter${n}`)]), g.explicit_content_filter);
  const paused = g.incidents_data && Date.parse(g.incidents_data.dms_disabled_until || '');
  const dms = selectInput([...(paused > Date.now() ? [['', t('notify.mutedUntil', { time: formatShort(new Date(paused)) })]] : []), [0, t('channel.slowOff')], ...[1, 6, 24].map((n) => [n, tn('time.hours', n)])], paused > Date.now() ? '' : 0);
  dms.classList.add('narrow');
  dms.addEventListener('change', async (e) => {
    e.stopPropagation();
    if (dms.value === '') return;
    const hours = Number(dms.value);
    await guard(() => admin.ask('setIncidents', { body: { dms_disabled_until: hours ? new Date(Date.now() + hours * 3600_000).toISOString() : null } }), t('server.saved'));
  });
  return h('div', null,
    savePage(ctx, {
      content: [field(t('safety.verification'), level, t('safety.verificationHint')), field(t('safety.filter'), filter)],
      changes: () => diffOf([['verification_level', Number(level.value), g.verification_level], ['explicit_content_filter', Number(filter.value), g.explicit_content_filter]]),
      save: (body) => admin.ask('updateGuild', { body }).then(() => true),
    }),
    h('div.group-body', null,
      admin.view.owner ? switchRow(t('safety.mfa'), t('safety.mfaHint'), g.mfa_level === 1, (on) => admin.ask('setMfaLevel', { body: { level: on ? 1 : 0 } })).row : null,
      h('div.setting', null, h('div.label', null, h('b', { text: t('safety.pauseDms') }), h('small', { text: t('safety.pauseDmsHint') })), dms),
      switchRow(t('safety.community'), t('safety.communityHint'), community, async (on) => {
        if (on) {
          communityDialog(ctx, admin, g);
          return false;
        }
        if (!(await confirmDialog({ title: t('safety.communityOff'), text: t('safety.communityOffText'), confirmLabel: t('channel.slowOff'), danger: true }))) return false;
        await admin.ask('updateGuild', { body: { features: g.features.filter((f) => f !== 'COMMUNITY') } });
        await admin.load();
        return ctx.reload();
      }).row));
}

/** Community-Server: braucht einen Regel- und einen Mitteilungskanal. */
function communityDialog(ctx, admin, g) {
  const channels = [['1', t('safety.newChannel')], ...admin.view.channels.filter((c) => c.kind === 0).map((c) => [c.id, `#${c.name}`])];
  const rules = selectInput(channels, g.rules_channel_id || '1');
  const updates = selectInput(channels, g.public_updates_channel_id || '1');
  formDialog({
    title: t('safety.community'),
    intro: t('safety.communityIntro'),
    fields: [field(t('safety.rulesChannel'), rules), field(t('safety.updatesChannel'), updates)],
    submitLabel: t('safety.enable'),
    onSubmit: async () => {
      await admin.ask('updateGuild', { body: {
        features: [...g.features, 'COMMUNITY'], rules_channel_id: rules.value, public_updates_channel_id: updates.value,
        // Das verlangt Discord von Community-Servern
        verification_level: Math.max(1, g.verification_level), explicit_content_filter: 2, default_message_notifications: 1,
      } });
      await admin.load();
      ctx.reload();
    },
  });
}

// ------------------------------------------------------------- Mitglieder

function membersPage(ctx, admin) {
  const search = h('input.field', { type: 'search', placeholder: t('pick.member'), 'aria-label': t('pick.member'), autocomplete: 'off' });
  const role = selectInput([['', t('roster.anyRole')], ...admin.view.roles.filter((r) => r.id !== admin.guild.id).map((r) => [r.id, r.name])], '');
  role.setAttribute('aria-label', t('mod.roles'));
  const count = h('small.hint');
  const list = h('div.admin-list');
  const more = h('button.btn.block', { type: 'button', hidden: true, text: t('search.more'), onClick: () => load(false) });
  let last = null;
  let shown = 0;
  let seq = 0;
  let timer = null;

  function row({ member }) {
    const u = member.user;
    const name = member.nick || u.global_name || u.username;
    const roles = (member.roles || []).map((id) => admin.view.roles.find((r) => r.id === id)).filter(Boolean).map((r) => r.name);
    return h('div.admin-row', { dataset: { id: u.id } },
      h('div.row-main.static', null, avatarEl(userAvatarUrl(u, 32), name, u.id, 'xs'),
        h('span.row-name', null, h('span', null, name, u.bot ? h('span.chip-tag', { text: ` ${t('messages.tagBot')}` }) : null),
          h('small', { text: [`@${u.username}`, t('roster.joined', { date: formatDate(new Date(member.joined_at)) }), roles.join(', ')].filter(Boolean).join(' · ') }))),
      h('button.icon-btn', { type: 'button', title: t('mod.title'), 'aria-label': `${t('mod.title')}: ${name}`, onClick: (e) => moderationMenu(admin.guild.id, u, e.currentTarget) }, icon('dots')));
  }

  async function load(reset) {
    const mine = ++seq;
    if (reset) {
      last = null;
      shown = 0;
      list.replaceChildren(h('div.panel-empty', null, h('span.spinner')));
    }
    const q = search.value.trim();
    try {
      const r = await admin.ask('searchMembers', { body: {
        limit: MEMBERS, sort: 1,
        ...(q ? { or_query: /^\d{17,20}$/.test(q) ? { user_id: { or_query: [q] } } : { usernames: { or_query: [q] } } } : {}),
        ...(role.value ? { and_query: { role_ids: { and_query: [role.value] } } } : {}),
        ...(last ? { after: last } : {}),
      } });
      if (mine !== seq || !list.isConnected) return;
      if (r.retry_after !== undefined && !r.members) {
        // Discord legt den Index gerade erst an
        list.replaceChildren(h('div.list-empty', { text: t('roster.indexing') }));
        timer = setTimeout(() => load(true), Math.max(2, r.retry_after) * 1000);
        return;
      }
      if (reset) list.replaceChildren();
      list.append(...r.members.map(row));
      shown += r.members.length;
      const end = r.members[r.members.length - 1];
      if (end) last = { user_id: end.member.user.id, guild_joined_at: Date.parse(end.member.joined_at) };
      count.textContent = tn('invite.members', r.total_result_count);
      more.hidden = shown >= r.total_result_count || !r.members.length;
      if (!list.children.length) list.append(h('div.list-empty', { text: t('search.none') }));
    } catch (err) {
      if (mine === seq) list.replaceChildren(h('div.list-empty.error', { text: errorText(err) }));
    }
  }
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => load(true), 350); });
  role.addEventListener('change', () => load(true));
  const page = h('div', null, h('div.audit-filters', null, search, role), h('div.page-head', null, count,
    admin.may(1) ? h('button.btn.small', { type: 'button', text: t('roster.prune'), onClick: () => pruneDialog(admin, () => load(true)) }) : null), list, more);
  setTimeout(() => load(true), 0);
  return page;
}

function pruneDialog(admin, done) {
  const days = selectInput([7, 14, 30].map((n) => [n, tn('time.days', n)]), 30);
  const roles = new Set();
  const count = h('p.hint', { 'aria-live': 'polite' });
  const reason = reasonField();
  const query = () => ({ days: Number(days.value), include_roles: [...roles] });
  const refresh = async () => {
    count.textContent = '…';
    try {
      count.textContent = tn('roster.pruneCount', (await admin.ask('pruneCount', { query: query() })).pruned || 0);
    } catch (err) {
      count.textContent = errorText(err);
    }
  };
  const chips = chipField({ label: t('roster.pruneRoles'), title: t('mod.roles'), selected: roles, items: () => admin.view.roles.filter((r) => r.id !== admin.guild.id && r.position < admin.view.top).map(roleItem) });
  chips.addEventListener('change', refresh);
  days.addEventListener('change', refresh);
  formDialog({
    title: t('roster.prune'),
    intro: t('roster.pruneIntro'),
    fields: [field(t('roster.inactive'), days), chips, count, reason.el],
    submitLabel: t('mod.kick'),
    danger: true,
    onSubmit: async () => {
      await admin.ask('prune', { body: { ...query(), compute_prune_count: false }, reason: reason.value() });
      done();
    },
  });
  refresh();
}

// ------------------------------------------------------------- Einladungen

/** Liste von Einladungen mit Widerrufen – für den Server oder einen Kanal. */
export function inviteList(invites, onGone) {
  return h('div.admin-list', null, invites.length ? invites.map((i) => {
    const left = i.max_age ? Date.parse(i.created_at) + i.max_age * 1000 : 0;
    const el = h('div.admin-row', { dataset: { id: i.code } },
      h('button.row-main', { type: 'button', title: t('invite.copy'), onClick: async () => { if (await copyText(link(i.code))) toast(t('invite.copied')); } },
        i.inviter ? avatarEl(userAvatarUrl(i.inviter, 32), i.inviter.username, i.inviter.id, 'xs') : icon('link'),
        h('span.row-name', null, i.code, h('small', { text: [
          i.channel ? `#${i.channel.name}` : null, i.inviter ? `@${i.inviter.username}` : null,
          i.max_uses ? `${i.uses || 0}/${i.max_uses}` : tn('invite.uses', i.uses || 0),
          left ? t('invite.until', { time: formatShort(new Date(left)) }) : t('invite.noEnd'),
        ].filter(Boolean).join(' · ') }))),
      h('button.icon-btn.danger', { type: 'button', title: t('invite.revoke'), 'aria-label': `${t('invite.revoke')}: ${i.code}`, onClick: async () => {
        if (await guard(() => api.request('deleteInvite', { ids: { code: i.code } }).then(() => true), t('invite.revoked'))) {
          el.remove();
          if (onGone) onGone(i);
        }
      } }, icon('x')));
    return el;
  }) : h('div.list-empty', { text: t('invite.none') }));
}

async function invitesPage(ctx, admin) {
  const [invites, g] = await Promise.all([admin.ask('guildInvites'), admin.ask('guild')]);
  const vanity = g.features.includes('VANITY_URL') ? await admin.ask('vanity').catch(() => null) : null;
  const code = vanity ? textInput(vanity.code, { max: 32 }) : null;
  return h('div', null,
    h('div.page-head', null, h('p.hint', { text: t('invite.listHint') }),
      h('button.btn.primary.small', { type: 'button', onClick: () => inviteDialog(admin.guild.id) }, icon('plus'), t('invite.create'))),
    switchRow(t('invite.pause'), t('invite.pauseHint'), g.features.includes('INVITES_DISABLED'), async (on) => {
      const features = g.features.filter((f) => f !== 'INVITES_DISABLED');
      const next = await admin.ask('updateGuild', { body: { features: on ? [...features, 'INVITES_DISABLED'] : features } });
      g.features = next.features || features;
      return true;
    }).row,
    vanity ? field(t('invite.vanity'), h('div.inline', null, h('span', { text: 'discord.gg/' }), code,
      h('button.btn.small', { type: 'button', text: t('common.save'), onClick: () => guard(() => admin.ask('updateVanity', { body: { code: code.value.trim() } }), t('server.saved')) }))) : null,
    inviteList(invites.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))));
}

// ------------------------------------------------- Webhooks und Bots

const webhookUrl = (w) => w.url || `https://discord.com/api/webhooks/${w.id}/${w.token}`;

/** Webhooks bearbeiten – für den Server oder einen Kanal. */
export function webhookList(webhooks, admin, reload, channelId = null) {
  const targets = admin.view.channels.filter((c) => [0, 2, 5, 13, 15].includes(c.kind));
  const nameOf = (id) => (admin.view.channels.find((c) => c.id === id) || {}).name || '';
  const edit = (w) => {
    const picture = imageField({ url: w && w.avatar ? userAvatarUrl({ id: w.id, avatar: w.avatar }, 128) : null, name: w ? w.name : 'W', seed: w ? w.id : 'w' });
    const name = textInput(w ? w.name : '', { max: 80 });
    const channel = selectInput(targets.map((c) => [c.id, `#${c.name}`]), w ? w.channel_id : channelId || (targets[0] || {}).id);
    formDialog({
      title: w ? w.name : t('webhook.create'),
      fields: [picture.el, field(t('channel.name'), name), field(t('audit.channel'), channel)],
      onSubmit: async () => {
        const avatar = picture.value();
        const body = { name: name.value, ...(avatar === undefined ? {} : { avatar }) };
        if (w) await api.request('updateWebhook', { ids: { webhook: w.id }, body: { ...body, channel_id: channel.value } });
        else await api.request('createWebhook', { ids: { channel: channel.value }, body });
        reload();
      },
    });
  };
  // Folgt ein Kanal einem anderen Server, ist das auch ein Webhook – aber ohne Adresse
  const rows = webhooks.map((w) => h('div.admin-row', { dataset: { id: w.id } },
    h('button.row-main', { type: 'button', onClick: () => edit(w) }, avatarEl(w.avatar ? userAvatarUrl({ id: w.id, avatar: w.avatar }, 32) : null, w.name || 'W', w.id, 'xs'),
      h('span.row-name', null, w.name || t('common.unknown'), h('small', { text: [`#${nameOf(w.channel_id)}`, w.type === 2 ? t('webhook.follows', { name: (w.source_guild || {}).name || '' }) : null].filter(Boolean).join(' · ') }))),
    w.type === 1 && (w.url || w.token) ? h('button.icon-btn', { type: 'button', title: t('webhook.copyUrl'), 'aria-label': `${t('webhook.copyUrl')}: ${w.name}`, onClick: () => copyLink(webhookUrl(w)) }, icon('copy')) : null,
    h('button.icon-btn.danger', { type: 'button', title: t('common.delete'), 'aria-label': `${t('common.delete')}: ${w.name}`, onClick: async () => {
      if (await confirmDialog({ title: t('form.deleteTitle', { name: w.name }), text: t('form.deleteText'), confirmLabel: t('common.delete'), danger: true })
        && await guard(() => api.request('deleteWebhook', { ids: { webhook: w.id } }).then(() => true))) reload();
    } }, icon('trash'))));
  return h('div', null,
    h('div.page-head', null, h('p.hint', { text: t('webhook.hint') }), h('button.btn.primary.small', { type: 'button', onClick: () => edit(null) }, icon('plus'), t('webhook.create'))),
    h('div.admin-list', null, rows.length ? rows : h('div.list-empty', { text: t('webhook.none') })));
}

async function integrationsPage(ctx, admin) {
  const [webhooks, apps] = await Promise.all([
    admin.may(29) ? admin.ask('guildWebhooks') : null,
    admin.may(MANAGE_GUILD) ? admin.ask('integrations') : [],
  ]);
  const remove = async (x) => {
    if (await confirmDialog({ title: t('webhook.removeApp', { name: x.name }), text: t('webhook.removeAppText'), confirmLabel: t('common.remove'), danger: true })
      && await guard(() => admin.ask('deleteIntegration', { ids: { integration: x.id } }).then(() => true))) ctx.reload();
  };
  return h('div', null,
    webhooks ? group('Webhooks', webhookList(webhooks, admin, ctx.reload)) : null,
    apps.length ? group(t('webhook.apps'), h('div.admin-list', null, apps.map((x) => {
      const bot = (x.application && x.application.bot) || x.user;
      return h('div.admin-row', { dataset: { id: x.id } },
        h('div.row-main.static', null, bot ? avatarEl(userAvatarUrl(bot, 32), x.name, bot.id, 'xs') : icon('bot'),
          h('span.row-name', null, x.name, h('small', { text: x.application && x.application.description ? x.application.description.slice(0, 120) : x.type }))),
        h('button.icon-btn.danger', { type: 'button', title: t('common.remove'), 'aria-label': `${t('common.remove')}: ${x.name}`, onClick: () => remove(x) }, icon('x')));
    }))) : null);
}
