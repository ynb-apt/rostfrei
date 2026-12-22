// Servereinstellungen: Audit-Log – wer hat wann was geändert.

import { h, avatarEl, userAvatarUrl, colorHex, formatShort, snowflakeDate } from '../util.js';
import { icon } from '../icons.js';
import { selectInput, durationText } from './form.js';
import { permissionNames } from './permissions.js';
import { pickMember } from './pickers.js';
import { errorText } from '../api.js';
import { t, tn } from '../i18n.js';

const PAGE = 50;

// Anlegen, ändern, löschen: [Gegenstand, Nummern]
const OBJECTS = [
  ['guild', [null, 1, null]], ['channel', [10, 11, 12]], ['overwrite', [13, 14, 15]], ['role', [30, 31, 32]], ['invite', [40, 41, 42]],
  ['webhook', [50, 51, 52]], ['emoji', [60, 61, 62]], ['integration', [80, 81, 82]], ['stage', [83, 84, 85]], ['sticker', [90, 91, 92]],
  ['event', [100, 101, 102]], ['thread', [110, 111, 112]], ['command', [null, 121, null]], ['sound', [130, 131, 132]], ['automodRule', [140, 141, 142]],
  ['onboarding', [163, 164, 165]], ['voiceStatus', [null, 192, 193]],
];
const VERBS = ['created', 'updated', 'deleted'];
const SPECIAL = {
  20: 'kick', 21: 'prune', 22: 'ban', 23: 'unban', 24: 'member', 25: 'memberRoles', 26: 'move', 27: 'disconnect', 28: 'botAdded',
  72: 'messageDeleted', 73: 'messagesDeleted', 74: 'pinned', 75: 'unpinned', 143: 'blocked', 144: 'flagged', 145: 'timedOut', 146: 'quarantined',
};
const ACTIONS = new Map([
  ...OBJECTS.flatMap(([name, ids]) => ids.map((id, i) => [id, { name, verb: VERBS[i] }]).filter(([id]) => id)),
  ...Object.entries(SPECIAL).map(([id, name]) => [Number(id), { name, verb: null }]),
]);
const USER_TARGET = new Set([20, 22, 23, 24, 25, 28, 72, 74, 75, 143, 144, 145, 146]);

const objectName = (name) => t(`audit.${name}`);
function actionName(type) {
  const a = ACTIONS.get(type);
  if (!a) return `#${type}`;
  return a.verb ? t('audit.did', { what: objectName(a.name), action: t(`audit.${a.verb}`) }) : objectName(a.name);
}
function actionIcon(type) {
  const a = ACTIONS.get(type);
  if (a && a.verb) return { created: 'plus', updated: 'pencil', deleted: 'trash' }[a.verb];
  return { 20: 'door', 22: 'gavel', 23: 'undo', 28: 'bot', 72: 'trash', 73: 'trash', 74: 'pin', 75: 'pin' }[type] || 'shield';
}

/** Bekannte Felder mit übersetztem Namen, alle anderen heißen wie bei Discord. */
const LABELS = {
  name: 'channel.name', topic: 'channel.topic', nsfw: 'channel.nsfw', rate_limit_per_user: 'channel.slowmode', color: 'folder.color', hoist: 'role.hoist',
  mentionable: 'role.mentionable', permissions: 'role.permissions', allow: 'perm.allow', deny: 'perm.deny', nick: 'manage.nickname', description: 'form.description',
  bitrate: 'channel.bitrate', user_limit: 'channel.userLimit', communication_disabled_until: 'mod.timeout', max_age: 'invite.expires', max_uses: 'invite.maxUses',
  channel_id: 'audit.channel', verification_level: 'safety.verification', location: 'events.location', tags: 'form.emoji', volume: 'voice.volume',
};

export function auditPage(ctx, admin) {
  const list = h('div.audit-list');
  const more = h('button.btn.block', { type: 'button', hidden: true, text: t('search.more') });
  const users = new Map();
  let member = null;
  let before = null;
  let seq = 0;

  const options = [...ACTIONS.keys()].map((id) => [id, actionName(id)]).sort((a, b) => a[1].localeCompare(b[1]));
  const action = selectInput([['', t('audit.all')], ...options], '');
  action.setAttribute('aria-label', t('audit.all'));
  const who = h('button.btn.small', { type: 'button', onClick: async () => {
    if (member) member = null;
    else member = await pickMember(admin.guild.id, t('audit.by'));
    drawWho();
    load(true);
  } });
  const drawWho = () => who.replaceChildren(icon(member ? 'x' : 'user'), member ? member.name : t('audit.by'));
  drawWho();
  action.addEventListener('change', () => load(true));
  more.addEventListener('click', () => load(false));

  const roleName = (id) => (admin.view.roles.find((r) => r.id === id) || {}).name;
  const channelName = (id) => { const c = admin.view.channels.find((x) => x.id === id); return c ? (c.kind === 0 || c.kind === 5 ? `#${c.name}` : c.name) : null; };
  const userName = (id) => { const u = users.get(id); return u ? u.global_name || u.username : null; };

  function targetOf(e) {
    if (USER_TARGET.has(e.action_type)) return userName(e.target_id);
    const opt = e.options || {};
    if (e.action_type >= 13 && e.action_type <= 15) return `${channelName(e.target_id) || ''} · ${opt.type === '1' ? userName(opt.id) || '' : opt.role_name || roleName(opt.id) || ''}`;
    const named = (e.changes || []).find((c) => ['name', 'code', 'title', 'topic'].includes(c.key));
    return channelName(e.target_id) || roleName(e.target_id) || channelName(opt.channel_id)
      || (named && String(named.new_value ?? named.old_value ?? '')) || null;
  }

  function valueText(key, v) {
    if (v === null || v === undefined || v === '') return '–';
    if (typeof v === 'boolean') return v ? '✓' : '✕';
    if (Array.isArray(v)) return v.map((x) => (x && typeof x === 'object' ? x.name || x.id || JSON.stringify(x) : String(x))).join(', ') || '–';
    if (typeof v === 'object') return JSON.stringify(v);
    if (['permissions', 'allow', 'deny'].includes(key)) {
      const names = permissionNames(BigInt(v));
      return names.length ? names.join(', ') : '–';
    }
    if (key === 'color') return v ? colorHex(v) : '–';
    if (['rate_limit_per_user', 'afk_timeout', 'max_age', 'duration_seconds'].includes(key)) return durationText(Number(v));
    if (key.endsWith('channel_id') || key === 'parent_id') return channelName(String(v)) || String(v);
    if (key.endsWith('_until') || key.endsWith('_at') || key.endsWith('_time')) { const d = new Date(v); return Number.isNaN(d.getTime()) ? String(v) : formatShort(d); }
    return String(v);
  }

  /** Bei Rechten nur, was dazukam oder wegfiel. */
  function changeRow(c) {
    const label = c.key === '$add' ? '+' : c.key === '$remove' ? '−' : LABELS[c.key] ? t(LABELS[c.key]) : c.key.replace(/_/g, ' ');
    if (['permissions', 'allow', 'deny'].includes(c.key)) {
      const [old, now] = [BigInt(c.old_value || 0), BigInt(c.new_value || 0)];
      const plus = permissionNames(now & ~old).map((n) => `+ ${n}`);
      const minus = permissionNames(old & ~now).map((n) => `− ${n}`);
      return h('li', null, h('b', { text: label }), ' ', [...plus, ...minus].join(', ') || '–');
    }
    const [old, now] = [c.old_value, c.new_value].map((v) => valueText(c.key, v));
    return h('li', null, h('b', { text: label }), ' ', c.old_value === undefined ? now : c.new_value === undefined ? old : `${old} → ${now}`);
  }

  function row(e) {
    const user = users.get(e.user_id);
    const name = userName(e.user_id) || t('common.unknown');
    const target = targetOf(e);
    const opt = e.options || {};
    const details = [
      ...(e.changes || []).filter((c) => !/hash$|^id$|^guild_id$|^type$/.test(c.key)).slice(0, 25).map(changeRow),
      opt.count ? h('li', { text: tn('audit.count', Number(opt.count)) }) : null,
      opt.auto_moderation_rule_name ? h('li', { text: opt.auto_moderation_rule_name }) : null,
    ].filter(Boolean);
    const head = [h('span.audit-icon', null, icon(actionIcon(e.action_type))), avatarEl(userAvatarUrl(user, 32), name, e.user_id, 'xs'),
      h('span.row-name', null, h('span', null, h('b', { text: name }), ` · ${actionName(e.action_type)}`, target ? [' · ', h('b', { text: target })] : null),
        h('small', { text: [formatShort(snowflakeDate(e.id)), e.reason ? t('bans.reason', { reason: e.reason }) : null].filter(Boolean).join(' · ') }))];
    return details.length
      ? h('details.audit-entry', { dataset: { id: e.id } }, h('summary', null, head), h('ul', null, details))
      : h('div.audit-entry.plain', { dataset: { id: e.id } }, head);
  }

  async function load(reset) {
    const mine = ++seq;
    if (reset) {
      before = null;
      list.replaceChildren(h('div.panel-empty', null, h('span.spinner')));
    }
    more.disabled = true;
    try {
      const r = await admin.ask('auditLog', { query: { limit: PAGE, ...(before ? { before } : {}), ...(member ? { user_id: member.id } : {}), ...(action.value ? { action_type: Number(action.value) } : {}) } });
      if (mine !== seq) return;
      for (const u of r.users || []) users.set(u.id, u);
      const entries = r.audit_log_entries || [];
      if (reset) list.replaceChildren();
      list.append(...entries.map(row));
      if (!list.children.length) list.append(h('div.list-empty', { text: t('audit.none') }));
      before = entries.length ? entries[entries.length - 1].id : before;
      more.hidden = entries.length < PAGE;
    } catch (err) {
      if (mine === seq) list.replaceChildren(h('div.list-empty.error', { text: errorText(err) }));
    }
    more.disabled = false;
  }
  load(true);
  return h('div', null, h('div.audit-filters', null, who, action), list, more);
}
