// Discords Rechte: Name, Bit und in welchen Kanalarten sie gelten.
// Die Zahlen haben mehr als 53 Bit – gerechnet wird deshalb mit BigInt.

import { h } from '../util.js';
import { icon } from '../icons.js';
import { t } from '../i18n.js';
import { group, switchRow, changed } from './pages.js';

export const ADMINISTRATOR = 3;
export const MANAGE_CHANNELS = 4;
export const MANAGE_GUILD = 5;
export const VIEW_CHANNEL = 10;
export const CONNECT = 20;
export const MANAGE_ROLES = 28;

// T = Text, V = Sprache, S = Bühne; leer: gilt nur für den ganzen Server
const GROUPS = [
  ['audit.guild', [['viewChannels', 10, 'TVS'], ['manageChannels', 4, 'TVS'], ['manageRoles', 28, 'TVS'], ['createExpressions', 43, ''],
    ['manageExpressions', 30, ''], ['viewAuditLog', 7, ''], ['viewInsights', 19, ''], ['manageWebhooks', 29, 'TVS'], ['manageServer', 5, '']]],
  ['members.title', [['createInvite', 0, 'TVS'], ['changeNickname', 26, ''], ['manageNicknames', 27, ''], ['kick', 1, ''], ['ban', 2, ''], ['timeout', 40, '']]],
  ['perm.groupText', [['sendMessages', 11, 'TVS'], ['sendInThreads', 38, 'T'], ['createThreads', 35, 'T'], ['createPrivateThreads', 36, 'T'],
    ['embedLinks', 14, 'TVS'], ['attachFiles', 15, 'TVS'], ['addReactions', 6, 'TVS'], ['externalEmojis', 18, 'TVS'], ['externalStickers', 37, 'TVS'],
    ['mentionEveryone', 17, 'TVS'], ['manageMessages', 13, 'TVS'], ['pinMessages', 51, 'T'], ['bypassSlowmode', 52, 'TVS'], ['manageThreads', 34, 'T'],
    ['readHistory', 16, 'TVS'], ['sendTts', 12, 'TVS'], ['sendVoiceMessages', 46, 'TVS'], ['createPolls', 49, 'TVS']]],
  ['perm.groupVoice', [['connect', 20, 'VS'], ['speak', 21, 'V'], ['video', 9, 'VS'], ['soundboard', 42, 'V'], ['externalSounds', 45, 'V'], ['voiceActivity', 25, 'V'],
    ['prioritySpeaker', 8, 'V'], ['muteMembers', 22, 'VS'], ['deafenMembers', 23, 'V'], ['moveMembers', 24, 'VS'], ['voiceStatus', 48, 'V'], ['requestToSpeak', 32, 'S']]],
  ['webhook.apps', [['useCommands', 31, 'TVS'], ['useActivities', 39, 'TV'], ['externalApps', 50, 'TVS']]],
  ['events.title', [['createEvents', 44, 'VS'], ['manageEvents', 33, 'VS']]],
  ['perm.groupAdmin', [['administrator', ADMINISTRATOR, '']]],
];

export const bit = (n) => 1n << BigInt(n);
export const has = (set, n) => (set & bit(n)) !== 0n;

/** Rechte, die in einem Kanal dieser Art gelten (Kategorien: alle). */
function scopeOf(kind) {
  if (kind === 4) return 'TVS';
  if (kind === 2) return 'V';
  return kind === 13 ? 'S' : 'T';
}

/** Namen aller Rechte, die in der Zahl gesetzt sind. */
export const permissionNames = (set) => GROUPS.flatMap(([, perms]) => perms).filter(([, n]) => has(set, n)).map(([key]) => t(`perm.${key}`));

function filterable(render) {
  const input = h('input.field', { type: 'search', placeholder: t('perm.search'), 'aria-label': t('perm.search'), autocomplete: 'off' });
  // Das Suchfeld ist keine Änderung an den Rechten
  for (const ev of ['input', 'change']) input.addEventListener(ev, (e) => { e.stopPropagation(); if (ev === 'input') draw(); });
  const list = h('div.perm-list');
  function draw() {
    const q = input.value.trim().toLowerCase();
    const groups = GROUPS.map(([name, perms]) => {
      const rows = perms.filter(([key]) => !q || t(`perm.${key}`).toLowerCase().includes(q)).map(render).filter(Boolean);
      return rows.length ? group(t(name), rows) : null;
    }).filter(Boolean);
    list.replaceChildren(...(groups.length ? groups : [h('div.list-empty', { text: t('search.none') })]));
  }
  draw();
  return { el: h('div.perm-editor', null, input, list), draw };
}

/** Schalter für alle Rechte einer Rolle. mine: Rechte, die man selbst hat und vergeben darf. */
export function rolePermissions(value, mine, locked) {
  let now = value;
  const editor = filterable(([key, n]) => switchRow(
    t(`perm.${key}`),
    key === 'administrator' ? t('perm.administratorHint') : null,
    has(now, n),
    (on) => {
      now = on ? now | bit(n) : now & ~bit(n);
      changed(editor.el);
    },
    locked || !has(mine, n),
  ).row);
  return { el: editor.el, value: () => now };
}

/** Erlauben, Standard oder verbieten – für eine Rolle oder ein Mitglied in einem Kanal. */
export function overwritePermissions({ allow, deny, kind, mine, locked }) {
  const scope = scopeOf(kind);
  const now = { allow, deny };
  const editor = filterable(([key, n, scopes]) => {
    if (![...scope].some((s) => scopes.includes(s))) return null;
    const state = has(now.allow, n) ? 'allow' : has(now.deny, n) ? 'deny' : 'inherit';
    const label = t(`perm.${key}`);
    const set = (next) => {
      now.allow = next === 'allow' ? now.allow | bit(n) : now.allow & ~bit(n);
      now.deny = next === 'deny' ? now.deny | bit(n) : now.deny & ~bit(n);
      editor.draw();
      changed(editor.el);
    };
    return h('div.setting', null,
      h('div.label', null, h('b', { text: label })),
      h('div.tristate', { role: 'radiogroup', 'aria-label': label }, [['deny', 'x'], ['inherit', 'slash'], ['allow', 'check']].map(([name, sign]) => h(`button.${name}${state === name ? '.on' : ''}`, {
        type: 'button', role: 'radio', 'aria-checked': String(state === name), 'aria-label': t(`perm.${name}`), title: t(`perm.${name}`),
        disabled: locked || !has(mine, n), onClick: () => set(name),
      }, icon(sign)))));
  });
  return { el: editor.el, value: () => ({ ...now }) };
}
