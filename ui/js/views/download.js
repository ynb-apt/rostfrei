// Dateien aus Nachrichten speichern: Rust lädt sie (auch über Tor) und legt sie
// in den Ordner „Downloads“.

import { api, errorText } from '../api.js';
import { formatBytes, h } from '../util.js';
import { icon } from '../icons.js';
import { t } from '../i18n.js';
import { toast } from './overlay.js';

/** Laufende Downloads: id → Anzeige */
const running = new Map();

export function onDownloadProgress({ id, received, total }) {
  const card = running.get(id);
  if (!card) return;
  card.bar.max = total || 1;
  if (total) card.bar.value = received;
  card.note.textContent = total ? t('download.progress', { done: formatBytes(received), total: formatBytes(total) }) : formatBytes(received);
}

/** Lädt eine Datei herunter und zeigt Fortschritt und Ergebnis unten rechts. */
export async function saveFile(url, name) {
  const id = `d${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const bar = h('progress', { max: 1 });
  const note = h('small', { text: t('download.starting') });
  const card = h('div.toast.download-card', { role: 'status' },
    h('div.download-text', null, h('b', { text: name || t('messages.file') }), note, bar),
    h('button.icon-btn', { type: 'button', title: t('common.cancel'), 'aria-label': t('common.cancel'), onClick: () => api.cancelDownload(id) }, icon('x')));
  running.set(id, { bar, note });
  // Kleine Dateien sind sofort da: dann gleich das Ergebnis zeigen
  const timer = setTimeout(() => document.getElementById('toast-root').append(card), 400);
  try {
    const saved = await api.download(id, url, name || null);
    done(saved);
  } catch (err) {
    const text = errorText(err);
    if (text) toast(t('download.failed', { error: text }), 'error');
  } finally {
    clearTimeout(timer);
    running.delete(id);
    card.remove();
  }
}

/** Speichert einen Text (z. B. ein Design) als Datei im Ordner „Downloads“. */
export async function saveText(name, text) {
  try {
    done(await api.saveText(name, text));
  } catch (err) {
    toast(t('download.failed', { error: errorText(err) }), 'error');
  }
}

function done(saved) {
  const el = h('div.toast.download-card', { role: 'status' },
    h('div.download-text', null, h('b', { text: saved.name }), h('small', { text: t('download.saved') })),
    h('button.link-btn', { type: 'button', text: t('download.show'), onClick: () => { api.showDownload(saved.path).catch((err) => toast(errorText(err), 'error')); el.remove(); } }));
  document.getElementById('toast-root').append(el);
  setTimeout(() => el.remove(), 7000);
}
