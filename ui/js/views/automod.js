// Servereinstellungen: AutoMod-Regeln.

import { h } from '../util.js';
import { icon } from '../icons.js';
import { confirmDialog, menu, toast } from './overlay.js';
import { field, textInput, selectInput, checkRow, guard, durationText } from './form.js';
import { group, savePage, backHead, diffOf, switchRow } from './pages.js';
import { chipField, roleItem, channelItem } from './pickers.js';
import { t } from '../i18n.js';

const KEYWORD = 1;
const SPAM = 3;
const PRESET = 4;
const MENTIONS = 5;
const PROFILE = 6;
const TYPES = { [KEYWORD]: 'keyword', [SPAM]: 'spam', [PRESET]: 'preset', [MENTIONS]: 'mentions', [PROFILE]: 'profile' };
/** So viele Regeln je Art erlaubt Discord. */
const LIMITS = { [KEYWORD]: 6, [SPAM]: 1, [PRESET]: 1, [MENTIONS]: 1, [PROFILE]: 1 };
const TIMEOUTS = [60, 300, 600, 3600, 86400, 604800];

const BLOCK = 1;
const ALERT = 2;
const TIMEOUT = 3;
const QUARANTINE = 4;

const typeName = (type) => t(`automod.${TYPES[type] || 'keyword'}`);
const fresh = (type) => ({
  id: null, name: typeName(type), event_type: type === PROFILE ? 2 : 1, trigger_type: type, enabled: true, exempt_roles: [], exempt_channels: [],
  trigger_metadata: type === MENTIONS ? { mention_total_limit: 20 } : type === PRESET ? { presets: [1, 2, 3] } : {},
  actions: [{ type: type === PROFILE ? QUARANTINE : BLOCK, metadata: {} }],
});

export async function automodPage(ctx, admin) {
  const rules = await admin.ask('automodRules');
  const open = (rule) => ctx.show((c) => rulePage(c, admin, rule));
  const free = Object.keys(TYPES).map(Number).filter((type) => rules.filter((r) => r.trigger_type === type).length < LIMITS[type]);
  return h('div', null,
    h('div.page-head', null, h('p.hint', { text: t('automod.intro') }),
      free.length ? h('button.btn.primary.small', {
        type: 'button',
        onClick: (e) => menu({ anchor: e.currentTarget, items: free.map((type) => ({ label: typeName(type), action: () => open(fresh(type)) })) }),
      }, icon('plus'), t('automod.create')) : null),
    h('div.admin-list', null, rules.length ? rules.map((r) => h('div.admin-row', { dataset: { id: r.id } },
      h('button.row-main', { type: 'button', onClick: () => open(r) }, icon('shield'), h('span.row-name', null, r.name, h('small', { text: typeName(r.trigger_type) }))),
      switchRow('', null, r.enabled, async (enabled) => { Object.assign(r, await admin.ask('updateAutomodRule', { ids: { rule: r.id }, body: { enabled } })); }).row))
      : h('div.list-empty', { text: t('automod.none') })));
}

/** Wörter aus einem Textfeld: durch Kommas oder Zeilen getrennt. */
const words = (el) => [...new Set(el.value.split(/[,\n]/).map((w) => w.trim()).filter(Boolean))];
const lines = (el) => el.value.split('\n').map((w) => w.trim()).filter(Boolean);
const area = (value, rows = 3) => {
  const el = h('textarea.field', { rows: String(rows), spellcheck: 'false' });
  el.value = value;
  return el;
};

function rulePage(ctx, admin, rule) {
  const type = rule.trigger_type;
  const meta = rule.trigger_metadata || {};
  const back = () => ctx.go('automod');
  const action = (kind) => (rule.actions || []).find((a) => a.type === kind);
  const name = textInput(rule.name, { max: 100 });
  const parts = [field(t('channel.name'), name)];

  const byWords = type === KEYWORD || type === PROFILE;
  const keywords = byWords ? area((meta.keyword_filter || []).join(', '), 4) : null;
  const regex = byWords ? area((meta.regex_patterns || []).join('\n'), 2) : null;
  const allow = byWords || type === PRESET ? area((meta.allow_list || []).join(', '), 2) : null;
  const presets = type === PRESET ? [[1, 'profanity'], [2, 'sexual'], [3, 'slurs']].map(([id, key]) => ({ id, ...checkRow(t(`automod.${key}`), (meta.presets || []).includes(id)) })) : [];
  const limit = type === MENTIONS ? h('input.field', { type: 'number', min: '1', max: '50', value: String(meta.mention_total_limit || 20) }) : null;
  const raid = type === MENTIONS ? checkRow(t('automod.raid'), meta.mention_raid_protection_enabled) : null;
  if (keywords) parts.push(field(t('automod.words'), keywords, t('automod.wordsHint')), field(t('automod.regex'), regex));
  if (presets.length) parts.push(h('div', null, presets.map((p) => p.row)));
  if (allow) parts.push(field(t('automod.allow'), allow));
  if (limit) parts.push(field(t('automod.limit'), limit), raid.row);

  // Was bei einem Treffer passiert
  const block = checkRow(t(type === PROFILE ? 'automod.quarantine' : 'automod.block'), action(BLOCK) || action(QUARANTINE));
  const custom = type === PROFILE ? null : textInput(((action(BLOCK) || {}).metadata || {}).custom_message, { max: 150, placeholder: t('automod.customMessage') });
  const alert = checkRow(t('automod.alert'), action(ALERT));
  const channels = admin.view.channels.filter((c) => c.kind === 0);
  const alertChannel = selectInput(channels.map((c) => [c.id, `#${c.name}`]), ((action(ALERT) || {}).metadata || {}).channel_id);
  const timeout = type === KEYWORD || type === MENTIONS ? checkRow(t('mod.timeout'), action(TIMEOUT)) : null;
  const seconds = ((action(TIMEOUT) || {}).metadata || {}).duration_seconds || 60;
  const duration = timeout ? selectInput([...new Set([...TIMEOUTS, seconds])].sort((a, b) => a - b).map((s) => [s, durationText(s)]), seconds) : null;
  const follow = () => {
    if (custom) custom.hidden = !block.input.checked;
    alertChannel.hidden = !alert.input.checked;
    if (timeout) duration.hidden = !timeout.input.checked;
  };
  for (const c of [block, alert, timeout]) if (c) c.input.addEventListener('change', follow);
  follow();

  const roles = new Set(rule.exempt_roles || []);
  const exempt = new Set(rule.exempt_channels || []);

  const metadata = () => ({
    ...(keywords ? { keyword_filter: words(keywords), regex_patterns: lines(regex) } : {}),
    ...(allow ? { allow_list: words(allow) } : {}),
    ...(presets.length ? { presets: presets.filter((p) => p.input.checked).map((p) => p.id) } : {}),
    ...(limit ? { mention_total_limit: Number(limit.value) || 20, mention_raid_protection_enabled: raid.input.checked } : {}),
  });
  const actions = () => [
    block.input.checked ? { type: type === PROFILE ? QUARANTINE : BLOCK, metadata: custom && custom.value.trim() ? { custom_message: custom.value.trim() } : {} } : null,
    alert.input.checked && alertChannel.value ? { type: ALERT, metadata: { channel_id: alertChannel.value } } : null,
    timeout && timeout.input.checked ? { type: TIMEOUT, metadata: { duration_seconds: Number(duration.value) } } : null,
  ].filter(Boolean);
  // Ausgangswerte in derselben Form, damit nur echte Änderungen zählen
  const before = { meta: metadata(), actions: actions(), roles: [...roles], exempt: [...exempt] };

  const page = savePage(ctx, {
    okText: t('server.saved'),
    content: [...parts,
      group(t('automod.actions'), block.row, custom, alert.row, alertChannel, timeout && timeout.row, duration),
      chipField({ label: t('automod.exemptRoles'), title: t('automod.exemptRoles'), max: 20, selected: roles, items: () => admin.view.roles.filter((r) => r.id !== admin.guild.id).map(roleItem) }),
      type === PROFILE ? null : chipField({ label: t('automod.exemptChannels'), title: t('automod.exemptChannels'), max: 50, selected: exempt, items: () => admin.view.channels.map(channelItem) })],
    changes: () => {
      const all = { name: name.value.trim(), event_type: rule.event_type, trigger_type: type, trigger_metadata: metadata(), actions: actions(), enabled: true, exempt_roles: [...roles], exempt_channels: [...exempt] };
      if (!rule.id) return all;
      return diffOf([['name', all.name, rule.name], ['trigger_metadata', all.trigger_metadata, before.meta], ['actions', all.actions, before.actions],
        ['exempt_roles', all.exempt_roles, before.roles], ['exempt_channels', all.exempt_channels, before.exempt]]);
    },
    save: async (body) => {
      if (body.actions && !body.actions.length) throw new Error(t('automod.needAction'));
      if (rule.id) await admin.ask('updateAutomodRule', { ids: { rule: rule.id }, body });
      else await admin.ask('createAutomodRule', { body });
      return true;
    },
    after: back,
  });
  if (!rule.id) page.querySelector('.save-bar').hidden = false;
  return h('div', null, backHead(ctx, rule.name, back), h('p.hint', { text: typeName(type) }), page,
    rule.id ? h('div.danger-zone', null, h('button.btn.danger.small', {
      type: 'button',
      onClick: async () => {
        if (!(await confirmDialog({ title: t('form.deleteTitle', { name: rule.name }), text: t('form.deleteText'), confirmLabel: t('common.delete'), danger: true }))) return;
        if (await guard(() => admin.ask('deleteAutomodRule', { ids: { rule: rule.id } }).then(() => true))) {
          toast(t('channel.deleted'));
          ctx.setUnsaved(() => false);
          back();
        }
      },
    }, icon('trash'), t('common.delete'))) : null);
}
