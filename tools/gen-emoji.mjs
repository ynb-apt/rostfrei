#!/usr/bin/env node
// Erzeugt ui/js/emoji-data.js aus der Unicode-Datei emoji-test.txt.
//
// Aufruf: node tools/gen-emoji.mjs [pfad/zu/emoji-test.txt]
//   Standard: /usr/share/unicode/emoji/emoji-test.txt (Debian/Ubuntu: Paket unicode-data)
//   oder https://unicode.org/Public/emoji/<version>/emoji-test.txt
//
// Übernommen werden vollständig qualifizierte Emoji bis MAX_VERSION, ohne Hautfarben-
// Varianten und ohne Bausteine (Hautfarben/Haare einzeln). Die Reihenfolge bleibt (CLDR).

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

const groups = [];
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
  if (Number(ver) > MAX_VERSION || /skin tone/.test(name)) continue;
  // Name klein und ohne Zeichen, die in :kurznamen: stören würden
  const clean = name.toLowerCase().replace(/[’'“”".!,()]/g, '').replace(/&/g, 'and').replace(/:\s*/g, ' ').trim();
  current.items.push(`${emoji} ${clean}`);
}

const total = groups.reduce((n, g) => n + g.items.length, 0);
const out = `// Unicode-Emoji für Emoji-Auswahl und :Autovervollständigung: – ${total} Emoji bis Version ${MAX_VERSION.toFixed(1)},
// ohne Hautfarben-Varianten. Erzeugt mit tools/gen-emoji.mjs aus emoji-test.txt (Unicode ${version});
// bitte nicht von Hand ändern.
//
// Daten © 2023 Unicode®, Inc. – Unicode License V3, siehe ui/licenses/UNICODE-LICENSE-V3.txt.
// Geändert: auf Emoji, Gruppe und englischen Kurznamen gekürzt.

export const EMOJI_GROUPS = ${JSON.stringify(groups.map((g) => ({ id: g.id, items: g.items })), null, 0)
  .replace(/\{"id"/g, '\n  {"id"').replace(/\]\}\]$/, ']}\n]')};
`;
fs.writeFileSync(path.join(root, 'ui/js/emoji-data.js'), out);
console.log(`ui/js/emoji-data.js: ${total} Emoji in ${groups.length} Gruppen (Quelle: Unicode ${version})`);
