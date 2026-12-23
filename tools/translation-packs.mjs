// Sprachpakete für das Übersetzen auf dem Gerät: Mozillas Modelle aus Firefox (MPL-2.0).
//
//   node tools/translation-packs.mjs list          erneuert src-tauri/src/translate/packs.json
//   node tools/translation-packs.mjs fetch <Ordner> [de-en …]
//                                                  baut die Pakete aus dieser Liste
//
// Mozilla bittet darum, nicht jede fremde App von Firefox' Servern laden zu lassen. Darum liegen
// die Pakete als eigene Vorabversion bei den Rostfrei-Veröffentlichungen
// (.github/workflows/translations.yml). Ein Paket sind Mozillas .zst-Dateien, unverändert
// hintereinander – das ist wieder eine gültige .zst-Datei. Größe und Prüfsumme jeder einzelnen
// stehen in der Liste; die App prüft sie vor dem Auspacken.

import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const LIST = join(dirname(fileURLToPath(import.meta.url)), '../src-tauri/src/translate/packs.json');
const RECORDS = 'https://firefox.settings.services.mozilla.com/v1/buckets/main/collections/translations-models-v2/records';
const FILES = 'https://firefox-settings-attachments.cdn.mozilla.net/';
/** Reihenfolge im Paket */
const KINDS = ['model', 'vocab', 'srcvocab', 'trgvocab', 'lex'];

async function get(url) {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${url}: ${answer.status}`);
  return answer;
}

/** Neuere Fassung zuerst; bei gleicher das kleinere Modell – die App rechnet ohne Grafikkarte. */
function better(a, b) {
  return b.version.localeCompare(a.version, 'en', { numeric: true }) || a.attachment.size - b.attachment.size;
}

/** Je Richtung die beste fertige Fassung: { 'de-en': { model: record, … } } */
function choose(records) {
  const usable = records.filter((r) => /^\d+(\.\d+)*$/.test(r.version) && !/channel/.test(r.filter_expression || ''));
  const packs = {};
  const names = [...new Set(usable.map((r) => `${r.sourceLanguage}-${r.targetLanguage}`))].sort();
  for (const name of names) {
    const all = usable.filter((r) => `${r.sourceLanguage}-${r.targetLanguage}` === name);
    const model = all.filter((r) => r.fileType === 'model').sort(better)[0];
    if (!model) continue;
    const same = all.filter((r) => r.version === model.version && (r.filter_expression || '') === (model.filter_expression || ''));
    const files = Object.fromEntries(KINDS.map((kind) => [kind, same.find((r) => r.fileType === kind)]).filter(([, r]) => r));
    const complete = files.lex && (files.vocab || (files.srcvocab && files.trgvocab));
    if (!complete) throw new Error(`${name} ${model.version} ist unvollständig: ${Object.keys(files)}`);
    packs[name] = files;
  }
  return packs;
}

async function records(from) {
  return JSON.parse(from ? await readFile(from, 'utf8') : await (await get(RECORDS)).text()).data;
}

async function list(from) {
  const packs = choose(await records(from));
  const lines = Object.entries(packs).map(([name, files]) => {
    const parts = Object.entries(files).map(([kind, r]) => [kind, r.attachment.size, r.decompressedSize, r.attachment.hash]);
    return `${JSON.stringify(name)}:${JSON.stringify(parts)}`;
  });
  await writeFile(LIST, `{\n${lines.join(',\n')}\n}\n`);
  const total = Object.values(packs).flatMap((f) => Object.values(f)).reduce((n, r) => n + r.attachment.size, 0);
  console.log(`${lines.length} Pakete, zusammen ${Math.round(total / 1e6)} MB`);
}

async function build(folder, only) {
  const packs = JSON.parse(await readFile(LIST, 'utf8'));
  const known = new Map((await records()).map((r) => [r.attachment.hash, r.attachment.location]));
  await mkdir(folder, { recursive: true });
  for (const [name, parts] of Object.entries(packs)) {
    if (only.length && !only.includes(name)) continue;
    const data = [];
    for (const [kind, size, , hash] of parts) {
      const location = known.get(hash);
      if (!location) throw new Error(`${name}: Mozilla bietet ${kind} ${hash} nicht mehr an – Liste erneuern`);
      const bytes = Buffer.from(await (await get(FILES + location)).arrayBuffer());
      const sum = createHash('sha256').update(bytes).digest('hex');
      if (bytes.length !== size || sum !== hash) throw new Error(`${name}: ${kind} ist beschädigt`);
      data.push(bytes);
    }
    await writeFile(join(folder, `${name}.zst`), Buffer.concat(data));
    console.log(name);
  }
}

const [command, ...args] = process.argv.slice(2);
if (command === 'list') await list(args[0]);
else if (command === 'fetch' && args[0]) await build(args[0], args.slice(1));
else {
  console.error('node tools/translation-packs.mjs list | fetch <Ordner> [Paket …]');
  process.exit(2);
}
