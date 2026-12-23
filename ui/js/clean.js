// Säubert, was das Gerät verlässt: Links ohne Verfolgung, Bilder und Videos ohne Standort.
// Beides lässt sich unter Einstellungen → Privatsphäre ausschalten.
import { cleanFile } from './clean-files.js';
import { cleanText, cleanUrl } from './clean-links.js';
import { t } from './i18n.js';
import { icon } from './icons.js';
import { store } from './store.js';
import { h } from './util.js';

const on = (key) => store.settings[key] !== false;

export const tidyText = (text) => (on('cleanLinks') ? cleanText(text) : text);
export const tidyUrl = (url) => (on('cleanLinks') ? cleanUrl(url) : url);

/** Säubert die Datei eines Anhangs { file, size }. Erst senden, wenn `ready` erfüllt ist. */
export function tidyFile(entry, changed) {
  const work = async () => {
    const clean = on('cleanFiles') && await cleanFile(entry.file);
    if (!clean) return;
    entry.file = clean.blob;
    entry.size = clean.blob.size;
    entry.removed = clean.place ? 'place' : clean.other ? 'data' : null;
    if (entry.removed) changed();
  };
  // Lässt sich eine Datei nicht lesen, geht sie unverändert hinaus
  entry.ready = work().catch(() => {});
  return entry;
}

/** Dateiname am Anhang, darunter der Hinweis, was entfernt wurde. */
export function fileLabel(entry) {
  const note = entry.removed && h('small.chip-note', { title: t('upload.removedHint') }, icon('shield'), h('span', { text: t(entry.removed === 'place' ? 'upload.placeRemoved' : 'upload.dataRemoved') }));
  return h('span', { text: entry.name }, note);
}
