// Kleine Helfer: DOM-Aufbau ohne innerHTML, Discord-CDN-Adressen, Formate.

import { t, dateFormat, relativeFormat, formatNumber } from './i18n.js';

/**
 * Baut ein Element. `h('div.a.b', {onClick, text, style}, ...kinder)`
 * Texte werden immer als Textknoten eingefügt – nie als HTML.
 */
export function h(tag, props, ...children) {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (classes.length) el.className = classes.join(' ');
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = el.className ? `${el.className} ${v}` : v;
      else if (k === 'style') Object.assign(el.style, v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected') el[k] = v;
      else if (k === 'src' || k === 'poster') el.setAttribute(k, mediaSrc(String(v)));
      // Adressen stammen oft aus Nachrichten: Links führen nur zu Webseiten
      else if (k === 'href' && !/^https?:\/\//i.test(v)) continue;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  append(el, children);
  return el;
}

export function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export const $ = (sel, root = document) => root.querySelector(sel);

// ------------------------------------------------- Medien über den Rust-Kern

let mediaProxy = null;

/** Eigener Status: auto = der bei Discord gespeicherte */
export const PRESENCES = ['auto', 'online', 'idle', 'dnd', 'invisible'];

/**
 * Mit Proxy (Tor) lädt Rostfrei Bilder und Videos selbst (Protokoll rfmedia),
 * damit sie nicht direkt aus der WebView an Tor vorbei geladen werden.
 */
export function setMediaProxy(fn) {
  mediaProxy = fn;
}

/** Adresse für src/poster: im Proxy-Modus über den Rust-Kern. */
export function mediaSrc(url) {
  if (!mediaProxy || typeof url !== 'string' || !url.startsWith('https://')) return url;
  return mediaProxy(url);
}

// ---------------------------------------------------------------- Discord-CDN

/** Link auf einen Kanal oder eine Nachricht: [, Server oder @me, Kanal, Nachricht] */
export const DISCORD_LINK = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/channels\/(@me|\d{1,20})\/(\d{1,20})(?:\/(\d{1,20}))?\/?$/i;

const CDN = 'https://cdn.discordapp.com';
const MEDIA = 'https://media.discordapp.net';

export function userAvatarUrl(user, size = 64, guildId = null, guildAvatar = null) {
  if (!user) return null;
  if (guildId && guildAvatar) return `${CDN}/guilds/${guildId}/users/${user.id}/avatars/${guildAvatar}.webp?size=${size}`;
  if (user.avatar) return `${CDN}/avatars/${user.id}/${user.avatar}.webp?size=${size}`;
  return null;
}

export function bannerUrl(userId, hash, size = 600) {
  if (!hash || !/^(a_)?[0-9a-f]{32}$/.test(hash) || !/^\d{1,20}$/.test(String(userId))) return null;
  return `${CDN}/banners/${userId}/${hash}.${hash.startsWith('a_') ? 'gif' : 'webp'}?size=${size}`;
}

export function appIconUrl(app, size = 64) {
  if (!app || !app.icon || !/^(a_)?[0-9a-f]{32}$/.test(app.icon) || !/^\d{1,20}$/.test(String(app.id))) return null;
  return `${CDN}/app-icons/${app.id}/${app.icon}.webp?size=${size}`;
}

export const badgeUrl = (hash) => `${CDN}/badge-icons/${hash}.png`;

export function guildIconUrl(guild, size = 96) {
  return guild.icon ? `${CDN}/icons/${guild.id}/${guild.icon}.webp?size=${size}` : null;
}

export function groupIconUrl(dm, size = 64) {
  return dm.icon ? `${CDN}/channel-icons/${dm.id}/${dm.icon}.webp?size=${size}` : null;
}

export function emojiUrl(id, animated, size = 48) {
  return `${CDN}/emojis/${id}.${animated ? 'gif' : 'webp'}?size=${size}&quality=lossless`;
}

export function stickerUrl(sticker) {
  if (sticker.format_type === 3) return null; // Lottie
  const ext = sticker.format_type === 4 ? 'gif' : 'png';
  return `${MEDIA}/stickers/${sticker.id}.${ext}?size=160`;
}

/** Nur Medien über Discords eigene Server laden – keine Drittanbieter-Anfragen. */
export function safeMediaUrl(obj) {
  if (!obj) return null;
  for (const u of [obj.proxy_url, obj.url]) {
    if (typeof u === 'string' && /^https:\/\/([a-z0-9-]+\.)?(discordapp\.net|discordapp\.com)\//i.test(u)) return u;
    // Nur in der Browser-Vorschau (dev/mock.js): eingebettete Testbilder
    if (window.__RF_MOCK__ && typeof u === 'string' && u.startsWith('data:image/')) return u;
  }
  return null;
}

export function withParams(url, params) {
  const sep = url.includes('?') ? '&' : '?';
  return url + sep + new URLSearchParams(params).toString();
}

// ---------------------------------------------------------------- Avatare

function hashString(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

let segmenter = null;

/** Erstes sichtbares Zeichen (Graphem) – zerlegt keine Emoji wie 👨‍👩‍👧 oder 🇩🇪. */
export function firstGrapheme(text) {
  const s = String(text || '');
  if (!s) return '';
  if (typeof Intl !== 'undefined' && Intl.Segmenter) {
    segmenter = segmenter || new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    const first = segmenter.segment(s)[Symbol.iterator]().next();
    return first.done ? '' : first.value.segment;
  }
  return [...s][0] || '';
}

/** Initialen aus Buchstaben und Ziffern; Emoji und Satzzeichen werden übergangen. */
function initials(name) {
  const text = String(name || '').trim();
  const words = text.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  let chars;
  if (words.length > 1) chars = [...words[0]][0] + [...words[1]][0];
  else if (words.length === 1) chars = [...words[0]].slice(0, 2).join('');
  else chars = firstGrapheme(text) || '?';
  return words.length ? [...chars.toUpperCase()].slice(0, 2).join('') : chars;
}

/** Avatar-Element; ohne Bild werden Initialen lokal gezeichnet (keine CDN-Anfrage). */
export function avatarEl(url, name, seed, cls = '') {
  if (url && settingsRef.loadMedia !== false) {
    return h(`img.avatar${cls ? '.' + cls : ''}`, { src: url, alt: '', loading: 'lazy', decoding: 'async' });
  }
  const hue = hashString(String(seed || name)) % 360;
  return h(`span.avatar${cls ? '.' + cls : ''}`, {
    style: { background: `hsl(${hue} 45% 42%)` },
    'aria-hidden': 'true',
    text: initials(name),
  });
}

/** Wird von main.js gesetzt, damit Helfer die Einstellungen kennen. */
export const settingsRef = {};

// ---------------------------------------------------------------- Zeit

const DISCORD_EPOCH = 1420070400000n;

export function snowflakeDate(id) {
  try {
    return new Date(Number((BigInt(id) >> 22n) + DISCORD_EPOCH));
  } catch {
    return new Date();
  }
}

export function makeNonce() {
  const ms = BigInt(Date.now()) - DISCORD_EPOCH;
  return ((ms << 22n) | BigInt(Math.floor(Math.random() * 4194304))).toString();
}

export function compareIds(a, b) {
  if (a.length !== b.length) return a.length - b.length;
  return a < b ? -1 : a > b ? 1 : 0;
}

// Formate der aktuellen Sprache (i18n.js hält sie zwischengespeichert). Zeitpunkte
// stehen auch in fremden Nachrichten: Unsinnige ergeben keinen Text statt eines Fehlers.
const show = (date, options) => (Number.isNaN(date.getTime()) ? '' : dateFormat(options).format(date));

function sameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

export function formatMessageTime(date) {
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, now)) return t('time.todayAt', { time: formatClock(date) });
  if (sameDay(date, yesterday)) return t('time.yesterdayAt', { time: formatClock(date) });
  return `${formatDate(date)} ${formatClock(date)}`;
}

export const formatClock = (d) => show(d, { timeStyle: 'short' });
export const formatDay = (d) => show(d, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
export const formatFull = (d) => show(d, { dateStyle: 'full', timeStyle: 'short' });
/** Kurz für Listen: 22.12.2026, 14:00 bzw. nur das Datum */
export const formatShort = (d) => show(d, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
export const formatDate = (d) => show(d, { day: '2-digit', month: '2-digit', year: 'numeric' });
export const isSameDay = sameDay;
/** Zeitpunkt für <input type="datetime-local"> (Ortszeit, ohne Sekunden) */
export const localValue = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

export function formatRelative(date) {
  const diff = (date.getTime() - Date.now()) / 1000;
  if (Number.isNaN(diff)) return '';
  const units = [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60], ['second', 1]];
  for (const [unit, secs] of units) {
    if (Math.abs(diff) >= secs || unit === 'second') return relativeFormat().format(Math.round(diff / secs), unit);
  }
  return '';
}

export function formatTimestamp(date, style) {
  const opts = {
    t: { timeStyle: 'short' },
    T: { timeStyle: 'medium' },
    d: { day: '2-digit', month: '2-digit', year: 'numeric' },
    D: { day: 'numeric', month: 'long', year: 'numeric' },
    f: { dateStyle: 'long', timeStyle: 'short' },
    F: { dateStyle: 'full', timeStyle: 'short' },
  };
  if (style === 'R') return formatRelative(date);
  return show(date, opts[style] || opts.f);
}

export function formatBytes(n) {
  if (!Number.isFinite(n)) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${formatNumber(n, { maximumFractionDigits: i === 0 ? 0 : 1 })} ${units[i]}`;
}

export function colorHex(int) {
  return '#' + (int >>> 0).toString(16).padStart(6, '0').slice(-6);
}

const canLimit = CSS.supports('color', 'oklab(from red min(l, .5) a b)');

/** Rollenfarbe als Schriftfarbe: Helle Designs begrenzen mit `--role-max` die Helligkeit, sonst wäre z. B. Gelb kaum zu lesen. */
export const roleText = (int) => (canLimit ? `oklab(from ${colorHex(int)} min(l, var(--role-max)) a b)` : colorHex(int));

export function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

export function isTouch() {
  return window.matchMedia('(pointer: coarse)').matches;
}

export function isNarrow() {
  return window.matchMedia('(max-width: 760px)').matches;
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = h('textarea', { style: { position: 'fixed', opacity: '0' } });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

export function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = String(reader.result);
      resolve(s.slice(s.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}
