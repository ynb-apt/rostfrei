#!/usr/bin/env node
// Erzeugt ui/js/emoji-data.js aus der Unicode-Datei emoji-test.txt.
//
// Aufruf: node tools/gen-emoji.mjs [pfad/zu/emoji-test.txt]
//   Standard: /usr/share/unicode/emoji/emoji-test.txt (Debian/Ubuntu: Paket unicode-data)
//   oder https://unicode.org/Public/emoji/<version>/emoji-test.txt
//
// Übernommen werden vollständig qualifizierte Emoji bis MAX_VERSION, ohne Bausteine
// (Hautfarben/Haare einzeln). Die Reihenfolge bleibt (CLDR). Hautfarben stehen getrennt in
// EMOJI_TONES: Grund-Emoji → Variante mit heller Haut (🏻); die übrigen vier Töne entstehen
// durch Austauschen von 🏻 (wird unten für jede Variante geprüft).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Neuere Emoji fehlen in vielen Systemschriften noch (Kästchen statt Bild)
const MAX_VERSION = 15.0;
const GROUPS = {
  'Smileys & Emotion': 'smileys',
  'People & Body': 'people',
  'Animals & Nature': 'nature',
  'Food & Drink': 'food',
  'Travel & Places': 'travel',
  Activities: 'activities',
  Objects: 'objects',
  Symbols: 'symbols',
  Flags: 'flags',
};

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = process.argv[2] || '/usr/share/unicode/emoji/emoji-test.txt';
const text = fs.readFileSync(source, 'utf8');
const version = (/^# Version: ([\d.]+)/m.exec(text) || [])[1] || '?';

const LIGHT = '\u{1F3FB}';
const TONE_NAMES = ['light', 'medium-light', 'medium', 'medium-dark', 'dark'];
const TONE_MODS = ['\u{1F3FB}', '\u{1F3FC}', '\u{1F3FD}', '\u{1F3FE}', '\u{1F3FF}'];
const groups = [];
const byName = new Map(); // Name aus emoji-test.txt → Grund-Emoji
const variants = new Map(); // Grund-Name → { Tonname: Emoji } (nur einheitliche Hautfarbe)
let current = null;
for (const line of text.split('\n')) {
  const g = /^# group: (.+)$/.exec(line);
  if (g) {
    const id = GROUPS[g[1].trim()];
    current = id ? { id, items: [] } : null;
    if (current) groups.push(current);
    continue;
  }
  if (!current || line.startsWith('#') || !line.includes('; fully-qualified')) continue;
  const m = /#\s(\S+)\sE(\d+\.\d+)\s(.+)$/.exec(line);
  if (!m) continue;
  const [, emoji, ver, name] = m;
  if (Number(ver) > MAX_VERSION) continue;
  const tone = /^(.+): (light|medium-light|medium|medium-dark|dark) skin tone$/.exec(name);
  if (tone) {
    if (!variants.has(tone[1])) variants.set(tone[1], {});
    variants.get(tone[1])[tone[2]] = emoji;
    continue;
  }
  if (/skin tone/.test(name)) continue; // gemischte Hautfarben (z. B. Paare) gibt es nicht zur Auswahl
  byName.set(name, emoji);
  // Name klein und ohne Zeichen, die in :kurznamen: stören würden
  const clean = name.toLowerCase().replace(/[’'“”".!,()]/g, '').replace(/&/g, 'and').replace(/:\s*/g, ' ').trim();
  current.items.push(`${emoji} ${clean}`);
}

const total = groups.reduce((n, g) => n + g.items.length, 0);
const tones = {};
for (const [name, set] of variants) {
  const base = byName.get(name);
  if (!base || !set.light || !set.light.includes(LIGHT)) continue;
  TONE_NAMES.forEach((tn, i) => {
    if (set[tn] !== set.light.replaceAll(LIGHT, TONE_MODS[i])) throw new Error(`${name}: Ton ${tn} passt nicht zum Muster`);
  });
  tones[base] = set.light;
}
const toneCount = Object.keys(tones).length;
const out = `// Unicode-Emoji für Emoji-Auswahl und :Autovervollständigung: – ${total} Emoji bis Version ${MAX_VERSION.toFixed(1)},
// davon ${toneCount} mit Hautfarben. Erzeugt mit tools/gen-emoji.mjs aus emoji-test.txt (Unicode ${version});
// bitte nicht von Hand ändern.
//
// Daten © 2023 Unicode®, Inc. – Unicode License V3, siehe ui/licenses/UNICODE-LICENSE-V3.txt.
// Geändert: auf Emoji, Gruppe und englischen Kurznamen gekürzt.

export const EMOJI_GROUPS = ${JSON.stringify(groups.map((g) => ({ id: g.id, items: g.items })), null, 0)
  .replace(/\{"id"/g, '\n  {"id"').replace(/\]\}\]$/, ']}\n]')};

// Grund-Emoji → Variante mit heller Haut (🏻); andere Töne: 🏻 durch 🏼 🏽 🏾 🏿 ersetzen
export const EMOJI_TONES = ${JSON.stringify(tones)};
`;
fs.writeFileSync(path.join(root, 'ui/js/emoji-data.js'), out);
console.log(`ui/js/emoji-data.js: ${total} Emoji in ${groups.length} Gruppen, ${toneCount} mit Hautfarben (Quelle: Unicode ${version})`);
