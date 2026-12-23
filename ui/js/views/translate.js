// Nachrichten übersetzen: der Block unter der Nachricht und die Auswahl in den Einstellungen.
//
// Gerechnet wird im Rust-Kern (src-tauri/src/translate.rs), auf diesem Gerät. Fehlt ein
// Sprachpaket, fragt der Block, bevor er es lädt.

import { api, errorText } from '../api.js';
import { h, formatBytes } from '../util.js';
import { icon } from '../icons.js';
import { store } from '../store.js';
import { t, tNodes, language } from '../i18n.js';
import { renderMarkdown, isEmojiOnly } from '../markdown.js';
import { guard } from './form.js';
import { markdownContext } from './messages.js';

/** Unsere Sprachcodes, wo sie von denen der Modelle abweichen */
const CODES = { 'pt-BR': 'pt', 'zh-CN': 'zh-Hans', 'zh-TW': 'zh-Hant' };
/** Ab so vielen Zeichen gilt die erkannte Sprache auch als Tipp für kurze Nachrichten derselben Person. */
const TELLING = 60;

/** Offene Übersetzungen: Nachrichten-ID → { el, head, body, source, from, … } */
const blocks = new Map();
/** In welcher Sprache jemand zuletzt schrieb: Nutzer-ID → Code */
const spoken = new Map();
/** Laufende Downloads: Kennung → Anzeige */
const loading = new Map();
let languages = null;

export const targetLanguage = () => {
  const own = store.settings.translateTo;
  return own && own !== 'auto' ? own : CODES[language()] || language();
};

/** Belarussisch, Bosnisch und Uigurisch kennt die WebView von Android nur als Kürzel. */
const UNNAMED = ['be', 'bs', 'ug'];
let names = { language: null, format: null };
/** „Französisch“, in der Sprache der Oberfläche */
export function nameOf(code) {
  if (names.language !== language()) names = { language: language(), format: new Intl.DisplayNames([language()], { type: 'language' }) };
  const known = names.format.of(code) || code;
  const name = known === code && UNNAMED.includes(code) ? t(`translate.name.${code}`) : known;
  return name.charAt(0).toLocaleUpperCase(language()) + name.slice(1);
}

/** → { languages: [Code], installed: [{ name: 'fr-en', size }] } */
async function loadLanguages() {
  languages = await api.translateLanguages();
  return languages;
}

export function onPackProgress({ id, received, total }) {
  const shown = loading.get(id);
  if (!shown) return;
  shown.bar.max = total;
  shown.bar.value = received;
  shown.note.textContent = t('download.progress', { done: formatBytes(received), total: formatBytes(total) });
}

/**
 * Was sich an einer Nachricht übersetzen lässt: ihr Text, sonst der weitergeleitete oder der von Einbettungen.
 * `owner`: Nachricht mit den Namen zu den Erwähnungen; `place`: worunter die Übersetzung steht
 */
function sourceOf(m) {
  if (m.type === 21 && m.referenced_message) return sourceOf(m.referenced_message);
  const has = (text) => !!text && !!text.trim();
  if (has(m.content)) return { text: m.content, owner: m, place: 'content' };
  const inner = (m.message_snapshots || []).map((s) => s.message || {}).find((o) => has(o.content));
  if (inner) return { text: inner.content, owner: inner, place: 'forwarded' };
  const text = (m.embeds || []).filter((e) => e.type === 'rich').map((e) => [e.title && `**${e.title}**`, e.description].filter(Boolean).join('\n')).join('\n\n');
  return { text, owner: m, place: 'embeds' };
}

export function canTranslate(m) {
  const { text } = sourceOf(m);
  const words = text.replace(/<[^\s>]+>|https?:\/\/\S+/g, '');
  return /\p{L}{2}|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(words) && !isEmojiOnly(text);
}

export const isTranslated = (m) => blocks.has(m.id);

/** → { el, place } für die Darstellung der Nachricht; null, wenn sie nicht übersetzt ist */
export function translationOf(m) {
  const block = blocks.get(m.id);
  if (!block) return null;
  const { text, place } = sourceOf(m);
  if (block.source === text) return { el: block.el, place };
  hideTranslation(m.id); // inzwischen bearbeitet
  return null;
}

export function hideTranslation(id) {
  const block = blocks.get(id);
  if (!block) return;
  blocks.delete(id);
  if (block.download) api.cancelDownload(block.download).catch(() => {});
  block.el.remove();
}

/** Beim Wechsel von Konto oder Sprache */
export function forgetTranslations() {
  for (const id of [...blocks.keys()]) hideTranslation(id);
  spoken.clear();
}

/**
 * Übersetzt eine Nachricht. Den Block dafür holt sich die Darstellung mit translationOf().
 * `list`: die geladenen Nachrichten des Kanals; `opts`: { openChannel, guildId } für Links im Text
 */
export function translateMessage(m, list, opts) {
  hideTranslation(m.id);
  const { text, owner } = sourceOf(m);
  const author = m.webhook_id || !m.author ? null : m.author.id;
  const at = list.indexOf(m);
  // Eine kurze Nachricht verrät ihre Sprache kaum, mehrere zusammen schon
  const near = author ? list.slice(Math.max(0, at - 40), at + 20).filter((o) => o !== m && o.content && o.author && o.author.id === author) : [];
  const head = h('div.translation-head');
  const body = h('div', { 'aria-live': 'polite' });
  const block = {
    id: m.id, el: h('div.translation', null, head, body), head, body, source: text, author,
    nearby: near.slice(-6).map((o) => o.content).join('\n').slice(0, 1500),
    context: markdownContext(owner, opts), from: null, run: 0, download: null, waiting: false,
  };
  blocks.set(m.id, block);
  run(block);
}

async function run(block, from = null) {
  const mine = ++block.run;
  const current = () => mine === block.run && blocks.get(block.id) === block;
  block.from = from;
  block.waiting = false;
  draw(block, h('p.hint', null, h('span.spinner'), t('translate.busy')));
  try {
    const { from: found, text, missing } = await api.translateText({
      text: block.source, to: targetLanguage(), from, nearby: block.nearby, last: (block.author && spoken.get(block.author)) || null,
    });
    if (!current()) return;
    block.from = found;
    if (found && block.author && (from || block.source.length >= TELLING)) spoken.set(block.author, found);
    if (!found) draw(block, h('p.hint', { text: t('translate.unknown') }));
    else if (missing.length) askForPacks(block, missing);
    else if (text === null) draw(block, h('p.hint', { text: t('translate.same', { language: nameOf(found) }) }));
    else draw(block, h('div.content', null, renderMarkdown(text, block.context)), true);
  } catch (err) {
    if (current()) failed(block, err, () => run(block, from));
  }
}

const failed = (block, err, again) => draw(block, [
  h('p.form-error', { text: errorText(err) }),
  h('button.btn.small', { type: 'button', text: t('common.retry'), onClick: again }),
]);

/** `done`: Es steht eine Übersetzung da. */
function draw(block, content, done = false) {
  const { el, head, body } = block;
  head.replaceChildren(
    icon('translate'),
    h('span', null, tNodes(done ? 'translate.from' : 'translate.language', { language: sourceSelect(block) })),
    h('button.icon-btn', { type: 'button', title: t('translate.hide'), 'aria-label': t('translate.hide'), onClick: () => hideTranslation(block.id) }, icon('x')));
  body.replaceChildren(...[content].flat());
  // Unter der letzten Nachricht verschwände der Block sonst hinter dem Eingabefeld
  requestAnimationFrame(() => {
    const view = el.closest('.messages');
    if (view && el.getBoundingClientRect().top < view.getBoundingClientRect().bottom && el.getBoundingClientRect().top > view.getBoundingClientRect().top) el.scrollIntoView({ block: 'nearest' });
  });
}

/** Sprache der Nachricht. Rostfrei hat sie nur erraten, darum lässt sie sich ändern. */
function sourceSelect(block) {
  const select = h('select.translation-source', { 'aria-label': t('translate.source'), onChange: () => run(block, select.value) });
  const fill = ({ languages: all, installed }) => {
    const ready = new Set(installed.map((p) => p.name.replace(/-en$/, '')));
    const option = (code) => h('option', { value: code, text: nameOf(code), selected: code === block.from });
    const sorted = (list) => list.map((code) => [nameOf(code), code]).sort((a, b) => a[0].localeCompare(b[0], language())).map(([, code]) => option(code));
    const usual = all.filter((code) => ready.has(code) || code === 'en' || code === block.from);
    select.replaceChildren(
      ...(block.from ? [] : [h('option', { value: '', text: t('translate.choose'), disabled: true, selected: true })]),
      ...sorted(usual), h('hr'), ...sorted(all.filter((code) => !usual.includes(code))));
  };
  if (languages) fill(languages);
  else {
    select.append(h('option', { text: block.from ? nameOf(block.from) : '…' }));
    loadLanguages().then(fill, () => {});
  }
  return select;
}

// ------------------------------------------------------------ Sprachpakete

const totalSize = (packs) => packs.reduce((sum, p) => sum + p.size, 0);

function askForPacks(block, missing) {
  block.waiting = true;
  draw(block, [
    h('p.hint', { text: t('translate.needsPack', { from: nameOf(block.from), to: nameOf(targetLanguage()) }) }),
    h('button.btn.primary.small', { type: 'button', text: t('translate.load', { size: formatBytes(totalSize(missing)) }), onClick: () => fetchFor(block, missing) }),
  ]);
}

async function fetchFor(block, missing) {
  const id = `p${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const bar = h('progress', { max: 1, value: 0 });
  const note = h('small', { text: t('download.starting') });
  loading.set(id, { bar, note });
  block.download = id;
  block.waiting = false;
  draw(block, h('div.upload-progress', null, bar, note,
    h('button.icon-btn', { type: 'button', title: t('common.cancel'), 'aria-label': t('common.cancel'), onClick: () => api.cancelDownload(id) }, icon('x'))));
  let error = null;
  try {
    await api.fetchPacks(id, missing.map((p) => p.name));
    languages = null;
  } catch (err) {
    error = err;
  }
  loading.delete(id);
  block.download = null;
  const shown = blocks.get(block.id) === block;
  if (!error) {
    if (shown) run(block, block.from);
    for (const other of blocks.values()) if (other.waiting) run(other, other.from);
  } else if (shown) {
    if (errorText(error)) failed(block, error, () => fetchFor(block, missing));
    else askForPacks(block, missing); // selbst abgebrochen
  }
}

// ----------------------------------------------------------- Einstellungen

/** „Französisch → Englisch“ */
const packName = (name) => (name.endsWith('-en') ? [name.slice(0, -3), 'en'] : ['en', name.slice(3)]).map(nameOf).join(' → ');

/** Gruppe im Bereich „Sprache“ der Einstellungen */
export function translateGroup({ group, row, get, set }) {
  const select = h('select.field.narrow', { 'aria-label': t('translate.to'), onChange: () => set('translateTo', select.value) },
    h('option', { value: 'auto', text: t('translate.likeApp', { language: nameOf(CODES[language()] || language()) }) }));
  const list = h('div.pack-list');

  async function show() {
    const { languages: all, installed } = await loadLanguages();
    const choices = all.map((code) => [nameOf(code), code]).sort((a, b) => a[0].localeCompare(b[0], language()));
    select.replaceChildren(select.firstChild, ...choices.map(([name, code]) => h('option', { value: code, text: name })));
    select.value = get('translateTo') || 'auto';
    if (select.selectedIndex < 0) select.value = 'auto';
    list.replaceChildren(...installed.map(({ name, size }) => h('div.pack-row', null,
      h('span', { text: packName(name) }), h('small', { text: formatBytes(size) }),
      h('button.icon-btn', { type: 'button', title: t('common.delete'), 'aria-label': `${t('common.delete')}: ${packName(name)}`, onClick: () => guard(() => api.removePack(name).then(show)) }, icon('trash')))));
    if (!installed.length) list.append(h('small', { text: t('translate.noPacks') }));
  }

  guard(show);
  return group(t('translate.title'),
    h('p.hint', { text: t('translate.about') }),
    row(t('translate.to'), null, select),
    h('div.setting', null, h('div.label', null, h('b', { text: t('translate.packs') }), list)));
}
