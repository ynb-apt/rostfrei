// Threads und Forenbeiträge verwalten: umbenennen, schließen, sperren,
// anheften, Tags, löschen.

import { api } from '../api.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { checkRow, durationText, field, formDialog, guard, selectInput, textInput } from './form.js';
import { chipField } from './pickers.js';
import { emojiUrl, h } from '../util.js';
import { deleteChannel } from './channeladmin.js';

const ARCHIVE = [60, 1440, 4320, 10080];
const SLOW = [0, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 21600];
const PINNED = 1 << 1;
const PRIVATE = 12;

const isOwner = (c) => !!(c.thread && store.me && c.thread.owner_id === store.me.id);
const isForumPost = (c) => { const p = store.channel(c.parent_id); return !!p && (p.kind === 15 || p.kind === 16); };

/** Änderung an einem Thread speichern; Discord schickt den neuen Stand als Ereignis. */
const change = (c, body, okText = null) => guard(() => api.request('updateThread', { ids: { channel: c.id }, body }).then(() => true), okText);

/** Menüeinträge für einen Thread, je nach Rechten */
export function threadItems(c) {
  const mod = c.can_manage;
  const mine = isOwner(c);
  const { archived, locked, pinned } = c.thread;
  return [
    mod || mine ? { icon: 'pencil', label: t('threads.edit'), action: () => threadDialog(c) } : null,
    mod || (mine && !locked) ? {
      icon: archived ? 'undo' : 'check', label: t(archived ? 'threads.reopen' : 'threads.close'),
      action: () => change(c, { archived: !archived }, t(archived ? 'threads.reopened' : 'threads.closed')),
    } : null,
    mod ? { icon: locked ? 'lockOpen' : 'lock', label: t(locked ? 'threads.unlock' : 'threads.lock'), action: () => change(c, archived ? { archived: false, locked: !locked } : { locked: !locked }) } : null,
    mod && isForumPost(c) ? { icon: 'pin', label: t(pinned ? 'pins.unpin' : 'pins.pin'), action: () => change(c, { flags: pinned ? 0 : PINNED }) } : null,
    mod ? { icon: 'trash', label: t('threads.delete'), danger: true, action: () => deleteChannel(c) } : null,
  ];
}

async function threadDialog(c) {
  const raw = await guard(() => api.request('channel', { ids: { channel: c.id } }));
  if (!raw) return;
  const mod = c.can_manage;
  const meta = raw.thread_metadata || {};
  const name = textInput(raw.name, { max: 100 });
  const hide = selectInput(ARCHIVE.map((m) => [m, durationText(m * 60)]), meta.auto_archive_duration || 4320);
  const slowNow = raw.rate_limit_per_user || 0;
  const slow = selectInput([...new Set([...SLOW, slowNow])].sort((a, b) => a - b).map((s) => [s, s ? durationText(s) : t('channel.slowOff')]), slowNow);
  const invitable = checkRow(t('threads.invitable'), meta.invitable !== false);
  const parent = store.channel(c.parent_id);
  const tags = new Set(raw.applied_tags || []);
  const forumTags = (parent && parent.tags) || [];
  formDialog({
    title: t('threads.edit'),
    submitLabel: t('common.save'),
    fields: [
      field(t('threads.name'), name),
      forumTags.length ? chipField({
        label: t('forum.tags'), title: t('forum.tags'), selected: tags, max: 5,
        items: () => forumTags.map((x) => ({ id: x.id, name: x.name, mark: () => (x.emoji_id ? h('img.tag-emoji', { src: emojiUrl(x.emoji_id, false, 32), alt: '' }) : x.emoji ? h('span.tag-emoji', { text: x.emoji }) : null) })),
      }) : null,
      field(t('channel.archive'), hide),
      mod ? field(t('channel.slowmode'), slow) : null,
      raw.type === PRIVATE && (mod || isOwner(c)) ? invitable.row : null,
    ],
    onSubmit: async () => {
      const body = {};
      if (name.value.trim() !== raw.name) body.name = name.value;
      if (Number(hide.value) !== meta.auto_archive_duration) body.auto_archive_duration = Number(hide.value);
      if (mod && Number(slow.value) !== slowNow) body.rate_limit_per_user = Number(slow.value);
      if (raw.type === PRIVATE && invitable.input.checked !== (meta.invitable !== false)) body.invitable = invitable.input.checked;
      if ([...tags].sort().join() !== [...(raw.applied_tags || [])].sort().join()) body.applied_tags = [...tags];
      if (!Object.keys(body).length) return;
      // Ein geschlossener Thread muss zum Ändern offen sein
      if (meta.archived) body.archived = false;
      await api.request('updateThread', { ids: { channel: c.id }, body });
    },
  });
}
