// Emoji-Daten: Unicode-Emoji (lazy geladen), Discord-Kurznamen, Server-Emoji, zuletzt benutzte.

import { api } from './api.js';

const RECENT_KEY = 'rf.recentEmoji';
const TONE_KEY = 'rf.skinTone';
const MAX_RECENT = 32;
const LIGHT = '\u{1F3FB}';
/** Hautfarben-Modifikatoren; 0 = ohne (gelb) */
export const SKIN_TONES = ['', '\u{1F3FB}', '\u{1F3FC}', '\u{1F3FD}', '\u{1F3FE}', '\u{1F3FF}'];

/** Discord-Kurznamen der häufigsten Emoji (zusätzlich zu den englischen Unicode-Namen). */
const ALIASES = {
  '👍': ['thumbsup', '+1', 'like'], '👎': ['thumbsdown', '-1'], '😂': ['joy', 'lol'], '❤️': ['heart'], '🔥': ['fire'],
  '😭': ['sob'], '🙏': ['pray'], '😅': ['sweat_smile'], '🤔': ['thinking'], '👀': ['eyes'], '🎉': ['tada'],
  '😊': ['blush'], '😍': ['heart_eyes'], '🙂': ['slight_smile'], '😉': ['wink'], '😎': ['sunglasses'], '💯': ['100'],
  '✅': ['white_check_mark'], '❌': ['x'], '🦀': ['crab', 'rust'], '🚀': ['rocket'], '😄': ['smile'], '😃': ['smiley'],
  '😁': ['grin'], '😆': ['laughing'], '🤣': ['rofl'], '😢': ['cry'], '😡': ['rage'], '😮': ['open_mouth', 'wow'],
  '🤷': ['shrug'], '🤦': ['facepalm'], '💀': ['skull'], '👋': ['wave'], '👏': ['clap'], '💪': ['muscle'],
  '🙌': ['raised_hands'], '✨': ['sparkles'], '⭐': ['star'], '🍰': ['cake'], '☕': ['coffee'], '🍕': ['pizza'],
  '🐧': ['penguin', 'linux'], '🐱': ['cat'], '🐶': ['dog'], '😴': ['sleeping'], '🙃': ['upside_down'], '😇': ['innocent'],
  '🥳': ['partying_face'], '😬': ['grimacing'], '🙄': ['rolling_eyes'], '😱': ['scream'], '🤯': ['exploding_head'],
  '😏': ['smirk'], '🤝': ['handshake'], '👌': ['ok_hand'], '✌️': ['v'], '🤞': ['fingers_crossed'], '💔': ['broken_heart'],
  '💜': ['purple_heart'], '💙': ['blue_heart'], '💚': ['green_heart'], '🧡': ['orange_heart'], '💛': ['yellow_heart'],
  '🖤': ['black_heart'], '🤍': ['white_heart'], '⚠️': ['warning'], '❓': ['question'], '❗': ['exclamation'],
  '🐛': ['bug'], '💡': ['bulb', 'idea'], '🔒': ['lock'], '🔑': ['key'], '📌': ['pushpin', 'pin'], '🎮': ['video_game'],
};

let loading = null;

/**
 * Lädt die Emoji-Liste einmal und liefert { groups, all }:
 * groups: [{ id, items: [entry] }], entry: { char, name, short, aliases, group, light }
 * (light: Variante mit heller Haut, falls es Hautfarben gibt)
 */
export function loadEmoji() {
  if (!loading) {
    loading = import('./emoji-data.js').then(({ EMOJI_GROUPS, EMOJI_TONES }) => {
      const all = [];
      const groups = EMOJI_GROUPS.map((g) => ({
        id: g.id,
        items: g.items.map((line) => {
          const space = line.indexOf(' ');
          const char = line.slice(0, space);
          const name = line.slice(space + 1);
          const aliases = ALIASES[char] || [];
          const entry = { char, name, aliases, short: aliases[0] || name.replace(/[\s-]+/g, '_'), group: g.id, light: EMOJI_TONES[char] || null };
          all.push(entry);
          return entry;
        }),
      }));
      return { groups, all };
    });
  }
  return loading;
}

/** Gewählte Hautfarbe (0–5) */
export function skinTone() {
  try {
    const n = Number(localStorage.getItem(TONE_KEY));
    return Number.isInteger(n) && n > 0 && n < SKIN_TONES.length ? n : 0;
  } catch {
    return 0;
  }
}

export function setSkinTone(n) {
  try {
    if (n > 0 && n < SKIN_TONES.length) localStorage.setItem(TONE_KEY, String(n));
    else localStorage.removeItem(TONE_KEY);
  } catch {
    /* Speicher voll – egal */
  }
}

/** Zeichen eines Emoji in der Hautfarbe (falls es welche gibt) */
export function toned(entry, tone = skinTone()) {
  return tone && entry.light ? entry.light.replaceAll(LIGHT, SKIN_TONES[tone]) : entry.char;
}

/** Passt ein Emoji zu einer Suche? 0 = nein, kleiner = besser */
function score(entry, q) {
  if (entry.aliases.includes(q)) return 1;
  if (entry.aliases.some((a) => a.startsWith(q))) return 2;
  const words = entry.name.split(/[\s-]+/);
  if (entry.name === q || entry.short === q) return 1;
  if (words.some((w) => w.startsWith(q))) return 3 + words.findIndex((w) => w.startsWith(q)) * 0.1;
  // Treffer mitten im Wort erst ab 4 Zeichen (sonst zu viel Rauschen, z. B. „thu“ → lithuania)
  if (q.length >= 4 && (entry.name.includes(q) || entry.short.includes(q))) return 6;
  return 0;
}

/** Unicode-Emoji passend zur Suche (englische Namen und Discord-Kurznamen). */
export function searchEmoji(all, query, limit = 60) {
  const q = query.trim().toLowerCase().replace(/^:|:$/g, '').replace(/_/g, ' ');
  if (!q) return [];
  const qs = q.replace(/\s+/g, '_');
  const out = [];
  for (const e of all) {
    const s = Math.min(...[score(e, q), score(e, qs)].map((x) => x || 99));
    if (s < 99) out.push([s, e]);
  }
  return out.sort((a, b) => a[0] - b[0]).slice(0, limit).map((x) => x[1]);
}

/** Eigene Server-Emoji passend zur Suche. */
export function searchCustom(list, query, limit = 30) {
  const q = query.trim().toLowerCase().replace(/^:|:$/g, '');
  if (!q) return [];
  return list
    .filter((e) => e.name.toLowerCase().includes(q))
    .sort((a, b) => Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q)))
    .slice(0, limit);
}

/** Emoji mit genau diesem Kurznamen (für „:name:“ beim Tippen). */
export function exactEmoji(all, name) {
  const n = name.toLowerCase();
  return all.find((e) => e.aliases.includes(n)) || all.find((e) => e.short === n) || null;
}

// ------------------------------------------------------------ Server-Emoji
let serverCache = null;

/**
 * Server-Emoji, die im Kanal benutzt werden dürfen: ohne Nitro nur die des aktuellen
 * Servers und nicht animiert, mit Nitro alle verfügbaren. Liefert { sets, all }.
 */
export async function serverEmoji(guildId) {
  if (!serverCache || Date.now() - serverCache.at > 60_000) {
    const data = await api.getEmojis().catch(() => null);
    serverCache = { at: Date.now(), data: data && Array.isArray(data.sets) ? data : { premium: false, sets: [] } };
  }
  const { premium, sets } = serverCache.data;
  const usable = sets
    .filter((s) => premium || s.guild_id === guildId)
    .map((s) => ({
      ...s,
      emojis: s.emojis
        .filter((e) => e.available !== false && (premium || !e.animated))
        .map((e) => ({ ...e, guild_id: s.guild_id })),
    }))
    .filter((s) => s.emojis.length)
    .sort((a, b) => Number(b.guild_id === guildId) - Number(a.guild_id === guildId));
  return { sets: usable, all: usable.flatMap((s) => s.emojis) };
}

/** Für Tests: Zwischenspeicher leeren */
export function forgetServerEmoji() {
  serverCache = null;
}

/** Eingefügtes Emoji erkennen: Unicode-Zeichen oder „<:name:id>“ / „<a:name:id>“ / „name:id“. */
export function parseEmojiText(value) {
  const s = value.trim();
  const custom = /^<?(?:(a):|:)?(\w{1,32}):(\d{1,20})>?$/.exec(s);
  if (custom) return { id: custom[3], name: custom[2], animated: !!custom[1] };
  if (!s || /\s/.test(s) || [...s].length > 10) return null;
  return /^(\p{Extended_Pictographic}|\p{Regional_Indicator}|[#*0-9]\uFE0F?\u20E3)/u.test(s) ? { char: s } : null;
}

/** Zuletzt benutzte Emoji: Unicode-Zeichen oder „name:id“ / „a:name:id“ für Server-Emoji. */
export function recentEmoji() {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string').slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}

export function rememberEmoji(key) {
  const list = [key, ...recentEmoji().filter((x) => x !== key)].slice(0, MAX_RECENT);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    /* Speicher voll – egal */
  }
}

/** Schlüssel für „zuletzt benutzt“ */
export function emojiKey(e) {
  return e.id ? `${e.animated ? 'a:' : ''}${e.name}:${e.id}` : e.char || e.name;
}

/** „a:name:id“ / „name:id“ / Unicode → { id, name, animated } oder { char } */
export function parseKey(key) {
  const m = /^(a:)?(\w{1,32}):(\d{1,20})$/.exec(key);
  return m ? { id: m[3], name: m[2], animated: !!m[1] } : { char: key };
}
