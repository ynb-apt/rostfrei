// „Teilen“ aus anderen Apps (Android): Man wählt einen Chat, Text und Dateien landen dort im
// Eingabefeld. Gesendet wird erst, wenn jemand auf „Senden“ tippt.

import { api, errorText } from '../api.js';
import { h, formatBytes } from '../util.js';
import { icon } from '../icons.js';
import { store, MAX_FILES } from '../store.js';
import { t, tn } from '../i18n.js';
import { modal, toast } from './overlay.js';
import { chatTargets, filterTargets, targetLabel } from './manage.js';

const ENDINGS = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'video/mp4': '.mp4', 'text/plain': '.txt', 'application/pdf': '.pdf' };

let open = null;
/** Bis dahin sind die Kopien vom vorigen Mal gelöscht. */
let dropped = Promise.resolve();

/** Dateiname; nicht jede App nennt einen. */
const nameOf = (file) => file.name || `${t('messages.file')}${ENDINGS[file.mime] || ''}`;

async function load(index, { name, mime, size }) {
  const parts = [];
  for (let at = 0; at < size;) {
    const part = await api.readShared(index, at);
    if (!part.size) throw new Error(t('share.unreadable', { name }));
    parts.push(part);
    at += part.size;
  }
  return new File(parts, name, { type: mime });
}

/** Holt Geteiltes ab und fragt nach dem Chat. `openChat(id)` öffnet ihn → { receive(text, files) } oder null */
export async function checkShared(openChat) {
  if (open) open.close();
  await dropped;
  const shared = await api.takeShared().catch(() => null);
  if (!shared) return;
  const { text } = shared;
  const files = shared.files.map((f) => ({ ...f, name: nameOf(f) }));

  const filter = h('input.field', { type: 'search', placeholder: t('forward.search'), 'aria-label': t('forward.search') });
  const list = h('div.pick-list', null, h('div.panel-empty', null, h('span.spinner')));
  let targets = [];

  function render() {
    const rows = filterTargets(targets, filter.value);
    list.replaceChildren(...(rows.length ? rows.map((x) => h('button.pick-row', { type: 'button', onClick: () => choose(x) }, targetLabel(x)))
      : [h('div.list-empty', { text: t('forward.none') })]));
  }

  async function choose(x) {
    const limit = store.uploadLimit(x.guild ? x.guild.id : null);
    filter.disabled = true;
    list.replaceChildren(h('div.panel-empty', null, h('span.spinner')));
    const ready = [];
    for (const [i, f] of files.entries()) {
      if (i >= MAX_FILES) {
        toast(tn('chat.tooManyFiles', MAX_FILES), 'error');
        break;
      }
      try {
        // Zu Großes meldet das Eingabefeld, ohne den Inhalt zu brauchen
        if (f.size > limit) ready.push(f);
        else if (f.readable) ready.push(await load(i, f));
        else toast(t('share.unreadable', { name: f.name }), 'error');
      } catch (err) {
        toast(errorText(err), 'error');
      }
    }
    if (open !== dialog) return; // inzwischen geschlossen
    dialog.close();
    const chat = await openChat(x.id);
    if (chat) chat.receive(text, ready);
  }

  const dialog = modal({
    title: t('share.title'),
    body: h('div.picker-form', null,
      h('div.share-preview', null,
        text ? h('p', { text }) : null,
        files.slice(0, 3).map((f) => h('div.share-file', null, icon('file'), h('span', { text: f.name }), h('small', { text: f.size ? formatBytes(f.size) : '' }))),
        files.length > 3 ? h('small', { text: `+ ${files.length - 3}` }) : null),
      filter, list, h('p.hint', { text: t('share.hint') })),
    onClose: () => {
      open = null;
      dropped = api.dropShared().catch(() => {});
    },
  });
  open = dialog;
  filter.addEventListener('input', render);
  targets = (await chatTargets()).filter((x) => !files.length || x.attach);
  if (open === dialog && !filter.disabled) render();
}
