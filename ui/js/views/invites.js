// Einladungen: Links erkennen, Karten unter Nachrichten, Beitreten per Dialog.

import { h, avatarEl, guildIconUrl } from '../util.js';
import { icon } from '../icons.js';
import { modal, toast } from './overlay.js';
import { store } from '../store.js';
import { api, errorText } from '../api.js';
import { t, tn } from '../i18n.js';

const CODE = /^[A-Za-z0-9-]{2,32}$/;
const LINK = /(?:^|[\s<(])(?:https?:\/\/)?(?:www\.|canary\.|ptb\.)?(?:discord\.gg|discord(?:app)?\.com\/invite)\/([A-Za-z0-9-]{2,32})(?=$|[\s>)?#/.,!])/gi;
const CACHE_MS = 5 * 60 * 1000;

/** code → { at, promise } */
const cache = new Map();
let handlers = { openGuild: () => {} };

/** openGuild(guildId, channelId) – nach dem Beitreten oder für schon bekannte Server */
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

function inviteBody(inv) {
  const name = inv.guild_name || inv.channel_name || t('invite.unknownServer');
  const counts = [];
  if (inv.online != null) counts.push(h('span.inv-count', null, h('i.inv-dot.online'), tn('invite.online', inv.online)));
  if (inv.members != null) counts.push(h('span.inv-count', null, h('i.inv-dot'), tn('invite.members', inv.members)));
  const icon = inv.guild_id ? guildIconUrl({ id: inv.guild_id, icon: inv.guild_icon }, 96) : null;
  return h('div.inv-main', null,
    avatarEl(store.settings.loadMedia !== false ? icon : null, name, inv.guild_id || inv.code, 'inv'),
    h('div.inv-text', null,
      h('b.inv-name', { text: name }),
      counts.length ? h('div.inv-counts', null, counts) : null));
}

/** Nur Server-Einladungen lassen sich hier annehmen (keine Gruppen- oder Freundes-Links). */
const joinable = (inv) => inv.kind === 0 && !!inv.guild_id;

function cardTitleKey(inv) {
  if (inv.kind === 1) return 'invite.cardTitleGroup';
  if (inv.kind === 2) return 'invite.cardTitleFriend';
  return 'invite.cardTitle';
}

async function joinAndOpen(code, button) {
  if (button) button.disabled = true;
  try {
    const res = await api.joinInvite(code);
    cache.delete(code);
    if (res.verification) {
      toast(t('invite.verification'), 'info', 9000);
    } else {
      toast(t('invite.joined'));
    }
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
    const known = inv.guild_id && store.guild(inv.guild_id);
    const action = !joinable(inv) ? null : known || inv.joined
      ? h('button.btn.small', { type: 'button', text: t('invite.open'), onClick: () => handlers.openGuild(inv.guild_id, inv.channel_id) })
      : h('button.btn.primary.small', { type: 'button', text: t('invite.join'), onClick: (e) => joinAndOpen(code, e.currentTarget) });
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
      const known = inv.guild_id && store.guild(inv.guild_id);
      preview.replaceChildren(h('div.invite-card.big', null, inviteBody(inv),
        inv.inviter ? h('p.hint', { text: t('invite.invitedBy', { name: inv.inviter }) }) : null,
        known ? h('p.hint', { text: t('invite.alreadyMember') }) : null));
      joinBtn.textContent = known ? t('invite.open') : t('invite.join');
      joinBtn.disabled = !joinable(inv);
      if (!joinable(inv)) {
        error.textContent = t(inv.kind === 1 ? 'invite.groupUnsupported' : 'invite.unsupported');
        error.hidden = false;
      }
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
      preview, error,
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
    if (inv.guild_id && store.guild(inv.guild_id)) {
      dlg.close();
      handlers.openGuild(inv.guild_id, inv.channel_id);
      return;
    }
    if (await joinAndOpen(code, joinBtn)) dlg.close();
  }

  setTimeout(() => input.focus(), 30);
  if (initial) check();
  return dlg;
}
