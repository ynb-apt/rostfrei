// Einladungen: Links erkennen, Karten unter Nachrichten, Beitreten per Dialog.

import { h, avatarEl, guildIconUrl, groupIconUrl, userAvatarUrl } from '../util.js';
import { icon } from '../icons.js';
import { modal, toast } from './overlay.js';
import { store } from '../store.js';
import { api, errorText } from '../api.js';
import { t, tn } from '../i18n.js';
import { rulesDialog } from './rules.js';
import { createServerLink } from './createserver.js';

const CODE = /^[A-Za-z0-9-]{2,32}$/;
const LINK = /(?:^|[\s<(])(?:https?:\/\/)?(?:www\.|canary\.|ptb\.)?(?:discord\.gg|discord(?:app)?\.com\/invite)\/([A-Za-z0-9-]{2,32})(?=$|[\s>)?#/.,!])/gi;
const CACHE_MS = 5 * 60 * 1000;

/** code → { at, promise } */
const cache = new Map();
let handlers = { openGuild: () => {}, openDm: () => {} };

/** openGuild(guildId, channelId) – nach dem Beitreten oder für schon bekannte Server;
 *  openDm(channelId) – Gruppe nach dem Beitreten öffnen */
export function setInviteHandlers(next) {
  handlers = { ...handlers, ...next };
}

/** Einladungscode aus einem Link (oder null). */
export function inviteCode(url) {
  const m = /^(?:https?:\/\/)?(?:www\.|canary\.|ptb\.)?(?:discord\.gg|discord(?:app)?\.com\/invite)\/([A-Za-z0-9-]{2,32})\/?(?:[?#].*)?$/i.exec(String(url).trim());
  if (m) return m[1];
  const bare = String(url).trim();
  return CODE.test(bare) ? bare : null;
}

/** Einladungen in einem Text, höchstens drei, ohne Doppelte. */
export function findInvites(text) {
  const out = [];
  if (!text) return out;
  LINK.lastIndex = 0;
  let m;
  while ((m = LINK.exec(text)) && out.length < 3) {
    if (!out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

function load(code, fresh = false) {
  const hit = cache.get(code);
  if (hit && !fresh && Date.now() - hit.at < CACHE_MS) return hit.promise;
  const promise = api.getInvite(code);
  cache.set(code, { at: Date.now(), promise });
  promise.catch(() => {
    // Fehler nicht lange merken (z. B. Netz weg)
    setTimeout(() => { if (cache.get(code)?.promise === promise) cache.delete(code); }, 30000);
  });
  return promise;
}

function inviteName(inv) {
  if (inv.kind === 2) return inv.inviter || t('common.unknown');
  if (inv.kind === 1) return inv.channel_name || (inv.recipients || []).join(', ') || t('invite.unnamedGroup');
  return inv.guild_name || inv.channel_name || t('invite.unknownServer');
}

function inviteBody(inv) {
  const name = inviteName(inv);
  const counts = [];
  if (inv.kind !== 2) {
    if (inv.online != null) counts.push(h('span.inv-count', null, h('i.inv-dot.online'), tn('invite.online', inv.online)));
    if (inv.members != null) counts.push(h('span.inv-count', null, h('i.inv-dot'), tn('invite.members', inv.members)));
  }
  let icon = null;
  let seed = inv.guild_id || inv.code;
  if (inv.kind === 2 && inv.inviter_id) {
    icon = userAvatarUrl({ id: inv.inviter_id, avatar: inv.inviter_avatar }, 96);
    seed = inv.inviter_id;
  } else if (inv.kind === 1 && inv.channel_id) {
    icon = inv.channel_icon ? groupIconUrl({ id: inv.channel_id, icon: inv.channel_icon }, 96) : null;
    seed = inv.channel_id;
  } else if (inv.guild_id) {
    icon = guildIconUrl({ id: inv.guild_id, icon: inv.guild_icon }, 96);
  }
  const people = inv.kind === 1 && inv.channel_name && (inv.recipients || []).length
    ? h('small.inv-people', { text: inv.recipients.join(', ') }) : null;
  return h('div.inv-main', null,
    avatarEl(store.settings.loadMedia !== false ? icon : null, name, seed, 'inv'),
    h('div.inv-text', null,
      h('b.inv-name', { text: name }),
      people,
      counts.length ? h('div.inv-counts', null, counts) : null));
}

/** Server-, Gruppen- und Freundschaftseinladungen lassen sich annehmen. */
const joinable = (inv) => (inv.kind === 2 ? !!inv.inviter_id : inv.kind === 1 ? !!inv.channel_id : !!inv.guild_id);

/** Schon dabei: Mitglied, in der Gruppe oder befreundet. */
function already(inv) {
  if (inv.kind === 2) return inv.joined || (store.friends || []).some((f) => f.kind === 1 && f.user.id === inv.inviter_id);
  if (inv.kind === 1) return inv.joined || !!store.dm(inv.channel_id);
  return inv.joined || !!(inv.guild_id && store.guild(inv.guild_id));
}

function actionLabel(inv) {
  if (inv.kind === 2) return t(already(inv) ? 'invite.friends' : 'invite.addFriend');
  if (inv.kind === 1) return t(already(inv) ? 'invite.open' : 'invite.joinGroup');
  return t(already(inv) ? 'invite.open' : 'invite.join');
}

function openKnown(inv) {
  if (inv.kind === 1) handlers.openDm(inv.channel_id);
  else if (inv.kind === 0) handlers.openGuild(inv.guild_id, inv.channel_id);
}

function cardTitleKey(inv) {
  if (inv.kind === 1) return 'invite.cardTitleGroup';
  if (inv.kind === 2) return 'invite.cardTitleFriend';
  return 'invite.cardTitle';
}

async function joinAndOpen(code, button, inv = null) {
  if (button) button.disabled = true;
  try {
    const res = await api.joinInvite(code);
    cache.delete(code);
    if (res.kind === 2) {
      toast(t('invite.friendAdded', { name: inv ? inviteName(inv) : '' }));
      return true;
    }
    if (res.kind === 1) {
      toast(t('invite.groupJoined'));
      if (res.channelId) await handlers.openDm(res.channelId);
      return true;
    }
    if (res.verification && res.guildId) {
      // Erst die Regeln, danach den Server öffnen (vorher schickt Discord ihn oft gar nicht)
      const gid = res.guildId;
      rulesDialog(gid, { inviteCode: code, guildName: inv ? inv.guild_name : null, onClose: () => handlers.openGuild(gid, res.channelId) });
      return true;
    }
    toast(t('invite.joined'));
    if (res.guildId) await handlers.openGuild(res.guildId, res.channelId);
    return true;
  } catch (err) {
    toast(errorText(err), 'error', 7000);
    return false;
  } finally {
    if (button) button.disabled = false;
  }
}

/** Karte unter einer Nachricht; lädt die Einladung selbst nach. */
export function inviteCard(code) {
  const card = h('div.invite-card', { dataset: { code } },
    h('div.inv-label', { text: t('invite.cardTitle') }),
    h('div.inv-main', null, h('span.spinner')));
  load(code).then((inv) => {
    const done = already(inv);
    const action = !joinable(inv) ? null : done
      ? h('button.btn.small', { type: 'button', text: actionLabel(inv), disabled: inv.kind === 2, onClick: () => openKnown(inv) })
      : h('button.btn.primary.small', { type: 'button', text: actionLabel(inv), onClick: (e) => joinAndOpen(code, e.currentTarget, inv) });
    card.replaceChildren(h('div.inv-label', { text: t(cardTitleKey(inv)) }),
      h('div.inv-row', null, inviteBody(inv), action));
  }).catch(() => {
    card.classList.add('invalid');
    card.replaceChildren(h('div.inv-label', { text: t('invite.cardTitle') }),
      h('div.inv-row', null, h('div.inv-main', null, h('span.inv-bad', null, icon('warn')), h('div.inv-text', null,
        h('b.inv-name', { text: t('invite.invalid') }), h('small', { text: t('invite.invalidHint') })))));
  });
  return card;
}

/** Dialog „Server beitreten“ – mit Link/Code oder leer zum Eingeben. */
export function joinDialog(initial = '') {
  const input = h('input.field', {
    type: 'text', value: initial, placeholder: 'https://discord.gg/…', 'aria-label': t('invite.linkLabel'),
    autocomplete: 'off', spellcheck: 'false', maxlength: '200',
  });
  const preview = h('div.inv-preview', { 'aria-live': 'polite' });
  const error = h('p.form-error', { role: 'alert', hidden: true });
  let current = null;
  let seq = 0;
  let joinBtn;

  async function check() {
    const code = inviteCode(input.value);
    current = null;
    error.hidden = true;
    joinBtn.disabled = true;
    if (!code) {
      preview.replaceChildren();
      if (input.value.trim()) {
        error.textContent = t('invite.badLink');
        error.hidden = false;
      }
      return;
    }
    const mine = ++seq;
    preview.replaceChildren(h('span.spinner'));
    try {
      const inv = await load(code);
      if (mine !== seq) return;
      current = { code, inv };
      const known = already(inv);
      const knownKey = inv.kind === 2 ? 'invite.alreadyFriends' : inv.kind === 1 ? 'invite.inGroup' : 'invite.alreadyMember';
      preview.replaceChildren(h('div.invite-card.big', null,
        h('div.inv-label', { text: t(cardTitleKey(inv)) }),
        inviteBody(inv),
        inv.inviter && inv.kind !== 2 ? h('p.hint', { text: t('invite.invitedBy', { name: inv.inviter }) }) : null,
        inv.verification && !known ? h('p.hint', { text: t('invite.rulesHint') }) : null,
        known ? h('p.hint', { text: t(knownKey) }) : null));
      joinBtn.textContent = actionLabel(inv);
      joinBtn.disabled = !joinable(inv) || (known && inv.kind === 2);
    } catch (err) {
      if (mine !== seq) return;
      preview.replaceChildren();
      error.textContent = errorText(err);
      error.hidden = false;
    }
  }

  let timer = null;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(check, 400);
  });

  const dlg = modal({
    title: t('invite.joinTitle'),
    onClose: () => clearTimeout(timer),
    body: () => h('form.form-dialog', { id: 'rf-join-form', onSubmit: (e) => { e.preventDefault(); submit(); } },
      h('p', { text: t('invite.joinIntro') }),
      h('label.form-label', null, h('span', { text: t('invite.linkLabel') }), input),
      preview, error, initial ? null : createServerLink(() => dlg.close()),
      h('p.hint', { text: t('invite.captchaNote') })),
    footer: ({ close }) => [
      h('button.btn.ghost', { type: 'button', text: t('common.cancel'), onClick: () => close() }),
      joinBtn = h('button.btn.primary', { type: 'submit', form: 'rf-join-form', disabled: true, text: t('invite.join') }),
    ],
  });

  async function submit() {
    if (!current || joinBtn.disabled) return;
    const { code, inv } = current;
    if (!joinable(inv)) return;
    if (already(inv)) {
      dlg.close();
      openKnown(inv);
      return;
    }
    if (await joinAndOpen(code, joinBtn, inv)) dlg.close();
  }

  setTimeout(() => input.focus(), 30);
  if (initial) check();
  return dlg;
}
