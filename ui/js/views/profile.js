// Profilkarte: Klick auf Name, Avatar oder Erwähnung. Zeigt sofort, was bekannt ist,
// und lädt Banner, Bio, Rollen und gemeinsame Server über den Rust-Kern nach.

import { h, avatarEl, userAvatarUrl, bannerUrl, guildIconUrl, colorHex, copyText, settingsRef } from '../util.js';
import { icon } from '../icons.js';
import { popover, toast } from './overlay.js';
import { renderMarkdown } from '../markdown.js';
import { store } from '../store.js';
import { api, errorText } from '../api.js';
import { t } from '../i18n.js';
import { moderationMenu, canModerate, blockUser } from './manage.js';

const MAX_GUILDS = 6;

/**
 * user: bekannte Daten ({ id, username, global_name, avatar, bot }), guildId: aktueller Server oder null.
 * onOpenDm(userId), onMention(user) – fehlt onMention, gibt es keinen „Erwähnen“-Knopf.
 */
export function openProfile({ user, guildId = null, anchor = null, onOpenDm, onMention, openChannel }) {
  if (!user || !/^\d{1,20}$/.test(String(user.id))) return null;
  let profile = null;
  let failed = false;
  // Beim Schließen (Klick daneben, Escape, Knopf) die Notiz noch speichern
  const { close, el, reposition } = popover({ anchor, label: t('profile.title'), className: 'profile-card', onClose: () => saveNote() });

  // Private Notiz (nur für dich sichtbar); speichert beim Verlassen des Felds
  let savedNote = null;
  let noteLoaded = false;
  const noteEl = h('textarea.pf-note', {
    rows: '1', maxlength: '256', placeholder: t('profile.notePlaceholder'), 'aria-label': t('profile.note'),
    disabled: true, spellcheck: 'true',
  });
  const growNote = () => {
    noteEl.style.height = 'auto';
    noteEl.style.height = `${Math.min(noteEl.scrollHeight, 120)}px`;
  };
  async function saveNote() {
    if (!noteLoaded) return;
    const text = noteEl.value.trim();
    if (text === (savedNote || '')) return;
    try {
      savedNote = await api.setNote(user.id, text);
    } catch (err) {
      toast(errorText(err), 'error');
    }
  }
  noteEl.addEventListener('input', growNote);
  noteEl.addEventListener('blur', saveNote);
  noteEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      noteEl.blur();
    }
  });
  api.getNote(user.id).then((n) => {
    savedNote = n || null;
    noteLoaded = true;
    noteEl.disabled = false;
    if (document.activeElement !== noteEl) noteEl.value = savedNote || '';
    requestAnimationFrame(growNote);
  }).catch(() => {
    noteEl.placeholder = t('profile.noteFailed');
  });

  function section(title, ...content) {
    return h('div.pf-section', null, h('h4', { text: title }), ...content);
  }

  function render() {
    const p = profile || { id: user.id, username: user.username, global_name: user.global_name, avatar: user.avatar, bot: !!user.bot, roles: [], mutual_guilds: [] };
    const member = guildId ? store.member(guildId, p.id) : null;
    const name = p.nick || (member && member.name) || p.global_name || p.username || t('common.unknown');
    const color = p.color != null ? p.color : (member && member.color != null ? member.color : null);
    const avatarUrl = userAvatarUrl({ id: p.id, avatar: p.avatar }, 128, guildId, p.guild_avatar || (member && member.avatar) || null);
    const banner = settingsRef.loadMedia !== false ? bannerUrl(p.id, p.banner) : null;
    const isMe = !!store.me && store.me.id === p.id;
    const ctx = {
      mentionNames: {},
      roles: {},
      meId: store.me ? store.me.id : null,
      channelName: (id) => (store.channel(id) || {}).name || null,
      openChannel,
    };

    const roles = (p.roles || []).map((r) => h('span.role-chip', null,
      h('i', { style: r.color ? { background: colorHex(r.color) } : null }),
      h('span', { text: r.name })));
    const guilds = (p.mutual_guilds || []).slice(0, MAX_GUILDS).map((g) => h('span.pf-guild', { title: g.name },
      avatarEl(guildIconUrl(g, 32), g.name, g.id, 'xs'),
      h('span', { text: g.name })));
    const more = Math.max(0, (p.mutual_guilds || []).length - MAX_GUILDS);

    const actions = [];
    if (!isMe && onOpenDm && !p.bot) {
      actions.push(h('button.btn.primary', { type: 'button', onClick: () => { close(); onOpenDm(p.id); } }, icon('send'), t('profile.message')));
    }
    if (onMention) {
      actions.push(h('button.btn', { type: 'button', onClick: () => { close(); onMention({ id: p.id, username: p.username, name }); } }, icon('at'), t('profile.mention')));
    }
    actions.push(h('button.btn.ghost.icon-only', {
      type: 'button', title: t('profile.copyId'), 'aria-label': t('profile.copyId'),
      onClick: async () => { if (await copyText(p.id)) toast(t('profile.idCopied')); },
    }, icon('copy')));
    if (guildId && canModerate(guildId)) {
      const modBtn = h('button.btn.ghost.icon-only', {
        type: 'button', title: t('mod.title'), 'aria-label': t('mod.title'),
        onClick: () => moderationMenu(guildId, { id: p.id, username: p.username, global_name: name }, modBtn, close),
      }, icon('shield'));
      actions.push(modBtn);
    }
    const blocked = (store.friends || []).some((f) => f.user.id === p.id && f.kind === 2);
    if (!isMe && !blocked) {
      actions.push(h('button.btn.ghost.icon-only', {
        type: 'button', title: t('friends.block'), 'aria-label': t('friends.block'),
        onClick: () => { close(); blockUser({ id: p.id, username: p.username, global_name: name }); },
      }, icon('slash')));
    }

    el.replaceChildren(
      h('div.pf-banner', { style: p.accent_color != null ? { background: colorHex(p.accent_color) } : null },
        banner ? h('img', { src: banner, alt: '', decoding: 'async' }) : null),
      h('div.pf-head', null, avatarEl(avatarUrl, name, p.id, 'pf')),
      h('div.pf-body', null,
        h('h3.pf-name', { text: name, style: color ? { color: colorHex(color) } : null }),
        h('div.pf-user', null,
          p.username ? h('span', { text: p.username }) : null,
          p.bot ? h('span.tag', { text: t('messages.tagBot') }) : null,
          p.pronouns ? h('span.pf-pronouns', { text: p.pronouns }) : null),
        p.bio ? section(t('profile.about'), h('div.pf-bio', null, renderMarkdown(p.bio, ctx))) : null,
        roles.length ? section(t('profile.roles'), h('div.pf-roles', null, roles)) : null,
        guilds.length ? section(t('profile.mutualGuilds'), h('div.pf-guilds', null, guilds, more ? h('span.pf-more', { text: `+${more}` }) : null)) : null,
        section(t('profile.note'), noteEl),
        !profile && !failed ? h('div.pf-loading', null, h('span.spinner')) : null,
        failed ? h('p.hint', { text: t('profile.partial') }) : null),
      h('div.pf-actions', null, actions));
    reposition();
  }

  render();
  api.getProfile(user.id, guildId).then((p) => {
    profile = p;
    failed = !!p.partial;
    if (el.isConnected) render();
  }).catch(() => {
    failed = true;
    if (el.isConnected) render();
  });
  return close;
}

/** Direktnachricht öffnen (oder anlegen); liefert die Kanal-ID. */
export async function openDirectMessage(userId) {
  try {
    return await api.openDm(userId);
  } catch (err) {
    toast(t('profile.dmFailed', { error: errorText(err) }), 'error');
    return null;
  }
}
