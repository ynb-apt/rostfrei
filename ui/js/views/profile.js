// Profilkarte: Klick auf Name, Avatar oder Erwähnung. Zeigt sofort, was bekannt ist,
// und lädt Banner, Bio, Rollen, Konten und Gemeinsames über den Rust-Kern nach.

import { h, avatarEl, badgeUrl, userAvatarUrl, bannerUrl, guildIconUrl, colorHex, roleText, formatDate, settingsRef, snowflakeDate } from '../util.js';
import { icon } from '../icons.js';
import { menu, popover, toast } from './overlay.js';
import { renderMarkdown } from '../markdown.js';
import { store } from '../store.js';
import { api, errorText } from '../api.js';
import { t } from '../i18n.js';
import { moderationMenu, canModerate } from './manage.js';
import { activityText, INCOMING, personItems, relationOf } from './people.js';
import { openViewer } from './viewer.js';

const MAX_CHIPS = 6;

/** Verbundene Konten: Name des Dienstes und – wo es sie gibt – Adresse des Profils */
const SERVICES = {
  'amazon-music': ['Amazon Music'],
  battlenet: ['Battle.net'],
  bluesky: ['Bluesky', (c) => `https://bsky.app/profile/${enc(c.name)}`],
  bungie: ['Bungie.net', (c) => `https://www.bungie.net/7/en/User/Profile/254/${enc(c.id)}`],
  crunchyroll: ['Crunchyroll'],
  domain: ['Domain', (c) => (/^[a-z0-9.-]+\.[a-z0-9-]+$/i.test(c.name) ? `https://${c.name}` : null)],
  ebay: ['eBay', (c) => `https://www.ebay.com/usr/${enc(c.name)}`],
  epicgames: ['Epic Games'],
  facebook: ['Facebook'],
  github: ['GitHub', (c) => `https://github.com/${enc(c.name)}`],
  instagram: ['Instagram', (c) => `https://www.instagram.com/${enc(c.name)}/`],
  leagueoflegends: ['League of Legends'],
  mastodon: ['Mastodon', (c) => { const m = /^@?([\w.-]+)@([a-z0-9.-]+\.[a-z0-9-]+)$/i.exec(c.name); return m ? `https://${m[2]}/@${enc(m[1])}` : null; }],
  paypal: ['PayPal', (c) => `https://www.paypal.me/${enc(c.name)}`],
  playstation: ['PlayStation Network'],
  reddit: ['Reddit', (c) => `https://www.reddit.com/user/${enc(c.name)}`],
  riotgames: ['Riot Games'],
  roblox: ['Roblox', (c) => `https://www.roblox.com/users/${enc(c.id)}/profile`],
  soundcloud: ['SoundCloud', (c) => `https://soundcloud.com/${enc(c.name)}`],
  spotify: ['Spotify', (c) => `https://open.spotify.com/user/${enc(c.id)}`],
  steam: ['Steam', (c) => `https://steamcommunity.com/profiles/${enc(c.id)}`],
  tiktok: ['TikTok', (c) => `https://www.tiktok.com/@${enc(c.name)}`],
  twitch: ['Twitch', (c) => `https://www.twitch.tv/${enc(c.name)}`],
  twitter: ['X (Twitter)', (c) => `https://x.com/${enc(c.name)}`],
  xbox: ['Xbox'],
  youtube: ['YouTube', (c) => `https://www.youtube.com/channel/${enc(c.id)}`],
};
const enc = encodeURIComponent;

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
    /** Chips mit Bild; ab MAX_CHIPS klappt „+3“ den Rest auf */
    const chips = (list, build) => {
      const row = h('div.pf-guilds', null, list.slice(0, MAX_CHIPS).map(build));
      const rest = list.length - MAX_CHIPS;
      if (rest > 0) {
        row.append(h('button.pf-more', { type: 'button', text: `+${rest}`, 'aria-label': t('profile.showAll'), onClick: (e) => {
          e.currentTarget.replaceWith(...list.slice(MAX_CHIPS).map(build));
          reposition();
        } }));
      }
      return row;
    };
    const guilds = p.mutual_guilds || [];
    const friends = p.mutual_friends || [];
    const connections = p.connections || [];
    const guildChip = (g) => h('span.pf-guild', { title: g.name }, avatarEl(guildIconUrl(g, 32), g.name, g.id, 'xs'), h('span', { text: g.name }));
    const friendChip = (u) => h('button.pf-guild', { type: 'button', title: `@${u.username}`, onClick: () => {
      close();
      openProfile({ user: u, anchor, onOpenDm });
    } }, avatarEl(userAvatarUrl(u, 32), u.global_name || u.username, u.id, 'xs'), h('span', { text: u.global_name || u.username }));
    const accountChip = (c) => {
      const [service, link] = SERVICES[c.kind] || [c.kind];
      const url = link ? link(c) : null;
      const content = [h('small', { text: service }), h('span', { text: c.name }), c.verified ? icon('check') : null];
      return url ? h('a.pf-account', { href: url, title: `${service}: ${c.name}` }, content) : h('span.pf-account', { title: `${service}: ${c.name}` }, content);
    };
    const since = snowflakeDate(p.id);
    const joined = p.joined_at ? new Date(p.joined_at) : null;
    const guildName = guildId ? (store.guild(guildId) || {}).name : null;
    const mood = activityText(p.activity);

    const actions = [];
    if (!isMe && onOpenDm && !p.bot) {
      actions.push(h('button.btn.primary', { type: 'button', onClick: () => { close(); onOpenDm(p.id); } }, icon('send'), t('profile.message')));
    }
    if (onMention) {
      actions.push(h('button.btn', { type: 'button', onClick: () => { close(); onMention({ id: p.id, username: p.username, name }); } }, icon('at'), t('profile.mention')));
    }
    const rel = relationOf(p.id);
    if (!isMe && !p.bot && (!rel || !rel.kind || rel.kind === INCOMING) && p.username) {
      const label = t(rel && rel.kind === INCOMING ? 'friends.accept' : 'friends.add');
      const addBtn = h('button.btn.ghost.icon-only', { type: 'button', title: label, 'aria-label': label, onClick: async () => {
        addBtn.disabled = true;
        try {
          await (rel && rel.kind === INCOMING ? api.acceptFriend(p.id) : api.addFriend(p.username));
          if (!rel || rel.kind !== INCOMING) toast(t('friends.sent', { name }));
          addBtn.remove();
        } catch (err) {
          addBtn.disabled = false;
          toast(errorText(err), 'error');
        }
      } }, icon('userPlus'));
      actions.push(addBtn);
    }
    if (guildId && canModerate(guildId)) {
      const modBtn = h('button.btn.ghost.icon-only', {
        type: 'button', title: t('mod.title'), 'aria-label': t('mod.title'),
        onClick: () => moderationMenu(guildId, { id: p.id, username: p.username, global_name: name }, modBtn, close),
      }, icon('shield'));
      actions.push(modBtn);
    }
    const moreBtn = h('button.btn.ghost.icon-only', {
      type: 'button', title: t('friends.more'), 'aria-label': t('friends.more'),
      onClick: () => menu({ anchor: moreBtn, items: personItems({ id: p.id, username: p.username, global_name: name, bot: p.bot }, { guildId }).map((it) => ({ ...it, action: () => { close(); return it.action(); } })) }),
    }, icon('dots'));
    actions.push(moreBtn);

    el.replaceChildren(
      h('div.pf-banner', { style: p.accent_color != null ? { background: colorHex(p.accent_color) } : null },
        banner ? h('img', { src: banner, alt: '', decoding: 'async' }) : null),
      h('div.pf-head', null,
        h('span.av-wrap', null,
          avatarUrl ? h('button.pf-avatar', { type: 'button', title: t('profile.showAvatar'), 'aria-label': t('profile.showAvatar'), onClick: () => showAvatar(p, name) }, avatarEl(avatarUrl, name, p.id, 'pf')) : avatarEl(null, name, p.id, 'pf'),
          p.status ? h(`span.av-status.${p.status}`, { title: t(`presence.${p.status}`) }) : null),
        (p.badges || []).length && settingsRef.loadMedia !== false
          ? h('div.pf-badges', null, p.badges.map((b) => h('img', { src: badgeUrl(b.icon), alt: b.description, title: b.description, loading: 'lazy' }))) : null),
      h('div.pf-body', null,
        h('h3.pf-name', { text: name, style: color ? { color: roleText(color) } : null }),
        h('div.pf-user', null,
          p.username ? h('span', { text: p.username }) : null,
          p.bot ? h('span.tag', { text: t('messages.tagBot') }) : null,
          p.pronouns ? h('span.pf-pronouns', { text: p.pronouns }) : null),
        mood ? h('div.pf-mood', { text: mood }) : null,
        p.bio ? section(t('profile.about'), h('div.pf-bio', null, renderMarkdown(p.bio, ctx))) : null,
        roles.length ? section(t('profile.roles'), h('div.pf-roles', null, roles)) : null,
        connections.length ? section(t('profile.connections'), chips(connections, accountChip)) : null,
        friends.length ? section(t('profile.mutualFriends'), chips(friends, friendChip)) : null,
        guilds.length ? section(t('profile.mutualGuilds'), chips(guilds, guildChip)) : null,
        since ? section(t('profile.since'), h('div.pf-since', null,
          h('span', { text: t('profile.sinceDiscord', { date: formatDate(since) }) }),
          joined && guildName ? h('span', { text: t('profile.sinceServer', { server: guildName, date: formatDate(joined) }) }) : null)) : null,
        section(t('profile.note'), noteEl),
        !profile && !failed ? h('div.pf-loading', null, h('span.spinner')) : null,
        failed ? h('p.hint', { text: t('profile.partial') }) : null),
      h('div.pf-actions', null, actions));
    reposition();
  }

  function showAvatar(p, name) {
    const big = (hash) => userAvatarUrl({ id: p.id, avatar: hash }, 1024);
    const items = [];
    if (p.guild_avatar && guildId) items.push({ src: userAvatarUrl({ id: p.id, avatar: p.avatar }, 1024, guildId, p.guild_avatar), name: `${p.username}-server.webp`, alt: name });
    if (p.avatar) items.push({ src: big(p.avatar), name: `${p.username}.webp`, alt: name });
    if (items.length) openViewer(items.map((x) => ({ ...x, original: x.src, author: name })));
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
