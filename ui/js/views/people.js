// Gemeinsames rund um Personen: Status, Aktivität und was man mit jemandem
// machen kann (Freundschaft, Ignorieren, Blockieren, Melden).

import { api } from '../api.js';
import { h, avatarEl, userAvatarUrl } from '../util.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { confirmDialog, copyIdItem } from './overlay.js';
import { guard } from './form.js';
import { blockUser, friendNicknameDialog } from './manage.js';
import { reportDialog } from './report.js';

export const FRIEND = 1;
export const BLOCKED = 2;
export const INCOMING = 3;
export const OUTGOING = 4;

const ACTIVITY_KEYS = { 0: 'playing', 1: 'streaming', 2: 'listening', 3: 'watching', 5: 'competing' };

/** Text zu einer Aktivität: eigener Status oder „Spielt …“ usw. */
export function activityText(a) {
  if (!a) return '';
  if (a.kind === 4) return [a.emoji, a.text].filter(Boolean).join(' ');
  return t(`activity.${ACTIVITY_KEYS[a.kind] || 'playing'}`, { name: a.name });
}

/** Avatar mit Statuspunkt (online, idle, dnd, offline) – ohne Status ohne Punkt. */
export function avatarWithStatus(user, name, status, size = '', guildId = null, guildAvatar = null) {
  return h('span.av-wrap', null,
    avatarEl(userAvatarUrl(user, 64, guildId, guildAvatar), name, user.id, size),
    status ? h(`span.av-status.${status}`, { title: t(`presence.${status}`) }) : null);
}

export const relationOf = (userId) => (store.friends || []).find((f) => f.user.id === userId) || null;

export async function removeFriend(user) {
  const name = user.global_name || user.username || '';
  const ok = await confirmDialog({
    title: t('friends.removeTitle', { name }), text: t('friends.removeText', { name }), confirmLabel: t('friends.remove'), danger: true,
  });
  if (ok) await guard(() => api.removeFriend(user.id));
}

export async function unblockUser(user) {
  const name = user.global_name || user.username || '';
  const ok = await confirmDialog({
    title: t('friends.unblockTitle', { name }), text: t('friends.unblockText', { name }), confirmLabel: t('friends.unblock'),
  });
  if (ok) await guard(() => api.removeFriend(user.id));
}

/** Ignorieren ist die stille Form des Blockierens: Die andere Person merkt nichts. */
export async function setIgnored(user, ignore) {
  const name = user.global_name || user.username || '';
  if (ignore) {
    const ok = await confirmDialog({ title: t('friends.ignoreTitle', { name }), text: t('friends.ignoreText'), confirmLabel: t('friends.ignore') });
    if (!ok) return;
  }
  await guard(() => api.request(ignore ? 'ignoreUser' : 'unignoreUser', { ids: { user: user.id } }), t(ignore ? 'friends.ignoredToast' : 'friends.unignoredToast', { name }));
}

/** Menüeinträge zu einer Person; user: { id, username, global_name, bot } */
export function personItems(user, { guildId = null } = {}) {
  const isMe = !!store.me && store.me.id === user.id;
  const rel = relationOf(user.id);
  const kind = rel ? rel.kind : 0;
  const items = [];
  if (!isMe) {
    if (kind === FRIEND) {
      items.push({ icon: 'pencil', label: t('friends.nickname'), action: () => friendNicknameDialog(rel) });
      items.push({ icon: 'x', label: t('friends.remove'), action: () => removeFriend(user) });
    } else if (kind === INCOMING) {
      items.push({ icon: 'check', label: t('friends.accept'), action: () => guard(() => api.acceptFriend(user.id)) });
      items.push({ icon: 'x', label: t('friends.decline'), action: () => guard(() => api.removeFriend(user.id)) });
    } else if (kind === OUTGOING) {
      items.push({ icon: 'x', label: t('friends.cancel'), action: () => guard(() => api.removeFriend(user.id)) });
    }
    const ignored = !!(rel && rel.ignored);
    if (kind !== BLOCKED) items.push({ icon: ignored ? 'eye' : 'eyeOff', label: t(ignored ? 'friends.unignore' : 'friends.ignore'), action: () => setIgnored(user, !ignored) });
  }
  items.push(copyIdItem(user.id));
  if (!isMe) {
    items.push({ icon: 'flag', label: t('report.user'), danger: true, action: () => reportDialog({
      kind: 'User', title: t('report.user'), ids: { reported_user_id: user.id, ...(guildId ? { guild_id: guildId } : {}) }, onBlock: () => blockUser(user),
    }) });
    items.push(kind === BLOCKED
      ? { icon: 'slash', label: t('friends.unblock'), action: () => unblockUser(user) }
      : { icon: 'slash', label: t('friends.block'), danger: true, action: () => blockUser(user) });
  }
  return items;
}
