// Übersetzungen der Oberfläche.
//
// Die Texte stehen in ui/locales/<sprache>.json: flache Schlüssel,
// Platzhalter in geschweiften Klammern ({name}). Englisch (en.json) ist die
// Referenz – fehlt ein Text in einer Sprache (oder ist er leer), erscheint
// der englische.
//
// Mehrzahl: Schlüssel mit den Endungen .zero/.one/.two/.few/.many/.other nach
// Intl.PluralRules der Sprache; fehlt die passende Form, gilt .other.
// Schlüssel mit „core.“ sind Meldungen des Rust-Kerns: Die Oberfläche reicht
// sie per set_language an den Kern weiter.
//
// Neue Sprache: siehe docs/TRANSLATING.md.

/** Unterstützte Sprachen, jeweils mit dem Namen in der eigenen Sprache. */
export const LANGUAGES = [
  ['en', 'English'],
  ['de', 'Deutsch'],
  ['es', 'Español'],
  ['fr', 'Français'],
  ['it', 'Italiano'],
  ['pt-BR', 'Português (Brasil)'],
  ['nl', 'Nederlands'],
  ['pl', 'Polski'],
  ['tr', 'Türkçe'],
  ['ru', 'Русский'],
  ['uk', 'Українська'],
  ['id', 'Bahasa Indonesia'],
  ['vi', 'Tiếng Việt'],
  ['ja', '日本語'],
  ['ko', '한국어'],
  ['zh-CN', '简体中文'],
  ['zh-TW', '繁體中文'],
];

const CODES = LANGUAGES.map(([code]) => code);
const STORAGE_KEY = 'rf-language';
/** Discords eigene Sprachcodes, wo sie von unseren abweichen. */
const DISCORD_LOCALES = { en: 'en-US', es: 'es-ES' };

let current = 'en';
let dict = {};
let english = {};
let plural = new Intl.PluralRules('en');
const englishPlural = plural;
const cache = new Map();
const formats = new Map();

export const language = () => current;
export const languageName = (code) => (LANGUAGES.find(([c]) => c === code) || [code, code])[1];
export const discordLocale = (code = current) => DISCORD_LOCALES[code] || code;

/** Sprache zu einer Einstellung bestimmen: ein Code oder 'auto' (Systemsprache, sonst Englisch). */
export function resolveLanguage(pref, wanted) {
  if (pref && pref !== 'auto' && CODES.includes(pref)) return pref;
  const list = wanted || (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language]);
  for (const raw of list) {
    const tag = String(raw || '').replace(/_/g, '-').toLowerCase();
    if (!tag) continue;
    const exact = CODES.find((c) => c.toLowerCase() === tag);
    if (exact) return exact;
    const [base, ...rest] = tag.split('-');
    if (base === 'zh') return rest.some((p) => ['tw', 'hk', 'mo', 'hant'].includes(p)) ? 'zh-TW' : 'zh-CN';
    const loose = CODES.find((c) => c.split('-')[0].toLowerCase() === base);
    if (loose) return loose;
  }
  return 'en';
}

function loadLocale(code) {
  if (!cache.has(code)) {
    const request = fetch(`locales/${code}.json`)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .catch((err) => {
        cache.delete(code);
        throw err;
      });
    cache.set(code, request);
  }
  return cache.get(code);
}

/** Lädt die Sprache zur Einstellung ('auto' oder ein Code) und gibt ihren Code zurück. */
export async function setLanguage(pref = 'auto') {
  let code = resolveLanguage(pref);
  try {
    english = await loadLocale('en');
  } catch (err) {
    console.error('Englische Texte nicht ladbar:', err);
  }
  try {
    dict = code === 'en' ? english : await loadLocale(code);
  } catch (err) {
    console.warn(`Sprache ${code} nicht ladbar, nehme Englisch:`, err);
    code = 'en';
    dict = english;
  }
  current = code;
  plural = new Intl.PluralRules(code);
  formats.clear();
  try {
    localStorage.setItem(STORAGE_KEY, pref || 'auto');
  } catch {
    /* ohne localStorage startet die nächste Sitzung kurz mit der Systemsprache */
  }
  document.documentElement.lang = code;
  return code;
}

/** Zuletzt gewählte Spracheinstellung – damit schon der Start in der richtigen Sprache erscheint. */
export function cachedLanguagePref() {
  try {
    return localStorage.getItem(STORAGE_KEY) || 'auto';
  } catch {
    return 'auto';
  }
}

const own = (table, key) => {
  const text = table[key];
  return typeof text === 'string' && text !== '' ? text : undefined;
};

function fill(text, params) {
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (match, name) =>
    (Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match));
}

function missing(key) {
  console.warn(`Fehlender Text: ${key}`);
  return key;
}

/** Übersetzter Text; params füllt die Platzhalter. */
export function t(key, params) {
  const text = own(dict, key) ?? own(english, key);
  return text === undefined ? missing(key) : fill(text, params);
}

/** Text in der passenden Mehrzahlform; {count} wird zur formatierten Zahl. */
export function tn(key, count, params) {
  const text = own(dict, `${key}.${plural.select(count)}`) ?? own(dict, `${key}.other`)
    ?? own(english, `${key}.${englishPlural.select(count)}`) ?? own(english, `${key}.other`);
  return text === undefined ? missing(key) : fill(text, { count: formatNumber(count), ...params });
}

/**
 * Wie t(), setzt aber Elemente für Platzhalter ein (z. B. einen fett
 * gedruckten Namen) – die Reihenfolge bestimmt die Übersetzung.
 */
export function tNodes(key, nodes) {
  const text = t(key);
  const out = [];
  let last = 0;
  text.replace(/\{(\w+)\}/g, (match, name, offset) => {
    if (offset > last) out.push(text.slice(last, offset));
    out.push(Object.prototype.hasOwnProperty.call(nodes, name) ? nodes[name] : match);
    last = offset + match.length;
    return match;
  });
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Texte für Meldungen des Rust-Kerns (Schlüssel core.*), Englisch als Rückfall. */
export function coreStrings() {
  const out = {};
  for (const table of [english, dict]) {
    for (const [key, text] of Object.entries(table)) {
      if (key.startsWith('core.') && typeof text === 'string' && text !== '') out[key] = text;
    }
  }
  return out;
}

// ------------------------------------------------------------ Formatierung

function cached(kind, options, make) {
  const id = kind + JSON.stringify(options);
  let format = formats.get(id);
  if (!format) {
    format = make();
    formats.set(id, format);
  }
  return format;
}

/** Datums-/Zeitformat der aktuellen Sprache (zwischengespeichert). */
export const dateFormat = (options) => cached('d', options, () => new Intl.DateTimeFormat(current, options));
export const relativeFormat = () => cached('r', null, () => new Intl.RelativeTimeFormat(current, { numeric: 'auto' }));
export const formatNumber = (n, options) => cached('n', options || null, () => new Intl.NumberFormat(current, options)).format(n);
export const formatPercent = (v) => formatNumber(v, { style: 'percent', maximumFractionDigits: 0 });
