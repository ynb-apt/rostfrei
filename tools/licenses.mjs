#!/usr/bin/env node
// Lizenzliste: alles, was mit Rostfrei ausgeliefert wird, mit Urhebern und Lizenztexten.
//
//   node tools/licenses.mjs           schreibt ui/licenses/THIRD-PARTY.txt
//   node tools/licenses.mjs check     schreibt nichts und meldet, ob die Datei noch stimmt
//   … | node tools/licenses.mjs gradle
//                                     prüft die Android-Bibliotheken aus „gradlew :app:dependencies“
//
// Nach jeder Änderung an Cargo.lock neu erzeugen; der Bau auf GitHub prüft das nach.
//
// Die Crates kommen aus Cargo.lock und bringen ihre Lizenzdateien im Quelltext mit. Mitgezählt
// werden auch Makros, denn was sie erzeugen, landet im Programm – nicht aber, was nur beim Bauen
// oder Testen gebraucht wird. Übernommenen Code nennen manche Crates nur im Quelltext; auch diese
// Kommentare werden gelesen. Alles Übrige steht von Hand in tools/licenses/components.txt.
//
// Gleiche Lizenztexte stehen nur einmal in der Liste. Was gleich ist, regeln die „Matching
// Guidelines“ von SPDX: Groß- und Kleinschreibung, Satzzeichen, Umbrüche und Aufzählungszeichen
// zählen nicht. Weggelassen wird nur der Text einer Lizenz, die zur Wahl steht und nicht gewählt
// ist; jeder andere Hinweis bleibt erhalten.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { paragraphs, parseLicenses } from '../ui/js/licenses.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIST = path.join(root, 'ui/licenses/THIRD-PARTY.txt');
const EXTRA = path.join(root, 'tools/licenses');

/** Woraus die Pakete bestehen: Crate mit allem, was es zur Laufzeit braucht */
const SHIPPED = [
  { system: 'Linux', manifest: 'Cargo.toml', crate: 'rostfrei', target: 'x86_64-unknown-linux-gnu' },
  { system: 'Windows', manifest: 'Cargo.toml', crate: 'rostfrei', target: 'x86_64-pc-windows-msvc' },
  { system: 'Android', manifest: 'Cargo.toml', crate: 'rostfrei', target: 'aarch64-linux-android' },
  // Den eigenen Baustein für H.264 hat nur das AppImage …
  { system: 'AppImage', manifest: 'tools/h264/Cargo.toml', crate: 'rostfrei-h264', target: 'x86_64-unknown-linux-gnu' },
  // … Tauris Baustein (gst-plugin-tauri) auch das .deb. Er besteht aus diesem Crate und dessen Unterbau.
  { system: 'Linux', manifest: 'tools/h264/Cargo.toml', crate: 'gstreamer-base', target: 'x86_64-unknown-linux-gnu' },
];
const SYSTEMS = ['Linux', 'Windows', 'Android', 'AppImage'];

/**
 * Lizenzen, die zur GPL-3.0 von Rostfrei passen; stehen mehrere zur Wahl, gilt die erste.
 * Fehlt hier eine, bricht das Skript ab: Dann erst nachsehen, ob sie passt.
 */
const ACCEPTED = ['MIT', 'MIT-0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', '0BSD', 'Zlib', 'Unicode-3.0', 'BlueOak-1.0.0',
  'Apache-2.0', 'Apache-2.0 WITH LLVM-exception', 'BSL-1.0', 'CC0-1.0', 'Unlicense', 'CDLA-Permissive-2.0', 'MPL-2.0'];

/** Quelltext, der manchen Crates beiliegt, in Rostfrei aber nicht übersetzt wird */
const UNUSED = {
  fxtranslate: /^vendor$/, // C++-Rechenkerne, nur mit „gemmology“
  'libdbus-sys': /^vendor$/, // nur mit „vendored“, sonst gilt die Bibliothek des Systems
  'openh264-sys2': /\/(mips|loongarch|asmdefs_mmi\.h|msa_macros\.h|loongson_intrinsics\.h)$/, // andere Prozessoren
};

/**
 * Crates ohne Lizenztext: Die Urheber stehen in der Lizenzdatei ihres Repositorys (nachgesehen am
 * 23. Dezember 2026). Was hier fehlt, bekommt die Angaben aus Cargo.toml.
 */
const FROM_REPOSITORY = {
  'Snazzah/davey': ['2025-present Snazzah'],
  'OpenByteDev/dlopen2': ['2017 Szymon Wieloch', '2019 Ahmed Masud <ahmed.masud@saf.ai>', '2022 OpenByte <development.openbyte@gmail.com>'],
  'openmls/openmls': ['2020 OpenMLS Authors'],
  'wravery/webview2-rs': ['2021 Bill Avery'],
  'greyblake/whatlang-rs': ['2017 Sergey Potapov <blake131313@gmail.com>', '2014 Titus Wormer <tituswormer@gmail.com>',
    '2008 Kent S Johnson', '2006 Jacob R Rideout <kde@jacobrideout.net>', '2004 Maciej Ceglowski'],
};

// ---------------------------------------------------------------- Lizenztexte erkennen

/** Woran ein Text zu erkennen ist und wo sein Wortlaut endet (ohne Ende: am Schluss der Datei).
 *  Ein Leerzeichen steht für jeden Zwischenraum, denn jede Datei ist anders umbrochen. */
const KINDS = [
  { id: 'Apache-2.0', start: /Apache License Version 2\.0, January 2004/i, end: /any such warranty or additional liability\.( END OF TERMS AND CONDITIONS)?/i },
  { id: 'MPL-2.0', start: /Mozilla Public License,? Version 2\.0 (=+ )?1\. Definitions/i },
  { id: 'Unicode-3.0', start: /NOTICE TO USER: Carefully read the following legal agreement\./, end: /authorization of the copyright holder\./, needs: /UNICODE LICENSE V3/ },
  { id: 'CDLA-Permissive-2.0', start: /(# )?Community Data License Agreement/i },
  { id: 'BSL-1.0', start: /Boost Software License - Version 1\.0/i, end: /DEALINGS IN THE SOFTWARE\./ },
  { id: 'Unlicense', start: /This is free and unencumbered software/i, end: /<?https?:\/\/unlicense\.org\/?>?/ },
  { id: 'CC0-1.0', start: /(Creative Commons Legal Code )?CC0 1\.0 Universal/i },
  { id: 'BlueOak-1.0.0', start: /(# )?Blue Oak Model License Version 1\.0\.0/i },
  { id: 'MIT', start: /Permission is hereby granted, free of charge, to any person obtaining a copy of this software/i, end: /DEALINGS IN THE SOFTWARE\.?/i },
  { id: 'BSD-3-Clause', start: /Redistribution and use in source and binary forms/i, end: /POSSIBILITY OF SUCH DAMAGE\.?/i, has: /endorse or promote/i },
  { id: 'BSD-2-Clause', start: /Redistribution and use in source and binary forms/i, end: /POSSIBILITY OF SUCH DAMAGE\.?/i },
  { id: 'ISC', start: /Permission to use, copy, modify, and(\/or)? distribute this software/i, end: /PERFORMANCE OF THIS SOFTWARE\.?/i, has: /provided that the above/i },
  { id: '0BSD', start: /Permission to use, copy, modify, and(\/or)? distribute this software/i, end: /PERFORMANCE OF THIS SOFTWARE\.?/i },
  { id: 'Zlib', start: /This software is provided 'as-is', without any express or implied/i, end: /removed or altered from any source distribution\.?/i },
  { id: 'W3C-20150513', start: /By obtaining and\/or copying this work, you \(the licensee\) agree/i, end: /will at all times remain with copyright holders\./i },
].map((k) => Object.fromEntries(Object.entries(k).map(([name, v]) => [name, v instanceof RegExp ? new RegExp(v.source.replace(/ /g, '\\s+'), v.flags) : v])));

/** Überschriften und Trennlinien, die zum Wortlaut einer Lizenz gehören */
const TITLE = /^([\s=#*_/-]*|-{3,}.*-{3,}|\(?(the )?(mit|isc|bsd|apache|zlib|boost|unicode)( software)?( license)?( v3| \((mit|isc)\))?\)?:?|license|copyright and permission notice|creative commons legal code)$/i;
/** Der Vordruck am Ende der Apache-Lizenz */
const APPENDIX = /APPENDIX: How to apply the Apache License to your work\.[\s\S]*?(?=^\s*Copyright )/m;
const BOILERPLATE = /Licensed under the Apache License, Version 2\.0 \(the "License"\);[\s\S]*?limitations under the License\.?/;
const COPYRIGHT = /^(copyright\b|\(c\)|©)/i;
const TEMPLATE = /[[{<](yyyy|year|name)|20XX/i;

/** Vergleichsform nach den „Matching Guidelines“ */
const words = (text) => text.toLowerCase().replace(/https?:/g, '').replace(/copyright owner/g, 'copyright holder')
  .replace(/[^a-z0-9]+/g, ' ').replace(/(^| )([a-d]|[1-4]|i{1,3})(?= )/g, '').replace(/ +/g, ' ').trim();

/** „Copyright (c) 2014 Alex Crichton“ → „2014 Alex Crichton“ */
const holder = (line) => line.replace(/^(copyright\b|\(c\)|©|[\s:,])+/i, '').replace(/[`[\]]/g, '').trim();

/** Kommentarzeichen und gemeinsamen Einzug entfernen */
function clean(text) {
  let lines = text.replace(/^\uFEFF/, '').replace(/\r/g, '').split('\n').map((l) => l.replace(/\t/g, '    ').trimEnd());
  const filled = lines.filter(Boolean);
  if (filled.length && filled.every((l) => l.startsWith('//'))) lines = lines.map((l) => l.replace(/^\/\/ ?/, ''));
  const indent = Math.min(...lines.filter(Boolean).map((l) => /^ */.exec(l)[0].length));
  return lines.map((l) => l.slice(indent)).join('\n').trim();
}

/** Vorspann einer Lizenz: Urheber und was sonst noch dort steht */
function splitHead(head) {
  const holders = [];
  const other = [];
  let open = false; // Die vorige Zeile gehört zu einer Aufzählung von Urhebern
  for (const raw of head.split('\n')) {
    const line = raw.trim();
    if (!line || TITLE.test(line)) {
      open = false;
    } else if (COPYRIGHT.test(line)) {
      if (!TEMPLATE.test(line)) holders.push(holder(line));
      open = true;
    } else if (/^all rights reserved\.?$/i.test(line) && holders.length) {
      holders.push(`${holders.pop().replace(/\.$/, '')}. All rights reserved.`);
    } else if (open && (/^\s{4}/.test(raw) || /,$/.test(holders.at(-1)))) {
      holders.push(`${holders.pop()} ${line}`);
    } else {
      other.push(line);
      open = false;
    }
  }
  return { holders, other: other.join('\n') };
}

/** Zerlegt eine Lizenzdatei in Art, Urheber, Wortlaut und das, was sonst noch darin steht. */
function dissect(text) {
  const found = KINDS.map((k) => ({ k, at: text.search(k.start) }))
    .filter(({ k, at }) => at >= 0 && (!k.needs || k.needs.test(text)))
    .sort((a, b) => a.at - b.at || KINDS.indexOf(a.k) - KINDS.indexOf(b.k));
  for (const { k, at } of found) {
    const rest = text.slice(at);
    const end = k.end ? k.end.exec(rest) : null;
    if (k.end && !end) continue;
    const body = (end ? rest.slice(0, end.index + end[0].length) : rest).trim();
    if (k.has && !k.has.test(body)) continue;
    const head = splitHead(text.slice(0, at));
    let tail = end ? rest.slice(end.index + end[0].length) : '';
    if (k.id === 'Apache-2.0') {
      tail = tail.replace(APPENDIX, '').replace(BOILERPLATE, '');
      const own = splitHead(tail);
      if (own.holders.length && !own.other) { head.holders.push(...own.holders); tail = ''; }
      if (/^\s*Copyright [[{]/.test(tail)) tail = tail.replace(/^\s*Copyright [[{].*$/m, '');
    }
    tail = tail.replace(/^\s*(SPDX-License-Identifier:.*|-{3,}.*-{3,})$/gm, '').replace(/^[\s=*#_—-]+|[\s=*#_—-]+$/g, '');
    return { kind: k.id, holders: head.holders, body, more: [head.other, tail].filter(Boolean).join('\n\n') };
  }
  return { kind: null, holders: [], body: '', more: text };
}

// ---------------------------------------------------------------- Lizenzangabe aus Cargo.toml

/** „(MIT OR Apache-2.0) AND Unicode-3.0“ → [[MIT, Unicode-3.0], [Apache-2.0, Unicode-3.0]] */
function alternatives(expression) {
  const tokens = expression.replace(/\//g, ' OR ').match(/[()]|[^\s()]+/g);
  let i = 0;
  const is = (word) => tokens[i]?.toUpperCase() === word;
  function atom() {
    if (tokens[i] === '(') {
      i++;
      const inside = or();
      i++;
      return inside;
    }
    let id = tokens[i++];
    if (is('WITH')) { id = `${id} WITH ${tokens[i + 1]}`; i += 2; }
    if (!ACCEPTED.includes(id)) throw new Error(`Lizenz „${id}“ ist neu: Prüfe, ob sie zur GPL-3.0 passt, und ergänze sie in ACCEPTED.`);
    return [[id]];
  }
  function and() {
    let out = atom();
    while (is('AND')) { i++; const next = atom(); out = out.flatMap((a) => next.map((b) => [...new Set([...a, ...b])])); }
    return out;
  }
  function or() {
    let out = and();
    while (is('OR')) { i++; out = out.concat(and()); }
    return out;
  }
  return or();
}

const rank = (ids) => Math.max(...ids.map((id) => ACCEPTED.indexOf(id)));

// ---------------------------------------------------------------- Crates einsammeln

const cargo = (...args) => execFileSync('cargo', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'inherit'] });

/** Alle ausgelieferten fremden Crates mit den Systemen, auf denen sie vorkommen */
function shippedCrates() {
  const crates = new Map();
  const metadata = new Map();
  for (const { system, manifest, crate, target } of SHIPPED) {
    if (!metadata.has(manifest)) {
      const { packages } = JSON.parse(cargo('metadata', '--locked', '--format-version', '1', '--manifest-path', manifest));
      metadata.set(manifest, new Map(packages.map((p) => [`${p.name} ${p.version}`, p])));
    }
    const tree = cargo('tree', '--locked', '--manifest-path', manifest, '-p', crate, '-e', 'normal', '--target', target, '--prefix', 'none', '--format', '{p}');
    for (const line of tree.split('\n')) {
      const m = /^(\S+) v(\S+)/.exec(line);
      if (!m) continue;
      const key = `${m[1]} ${m[2]}`;
      const info = metadata.get(manifest).get(key);
      if (!info) throw new Error(`${key}: steht nicht in „cargo metadata“`);
      if (!info.source) continue; // eigene Crates
      if (!crates.has(key)) crates.set(key, { info, systems: new Set() });
      crates.get(key).systems.add(system);
    }
  }
  return [...crates.values()];
}

const NOTICE = /^(licen[cs]e|copying|copyright|notice|unlicense|third.?party)/i;
const SOURCE = /\.(rs|c|h|cc|cpp|js|ts|py|sh|toml|json|html)$/i;
/** Ordner, die nicht ins Programm gelangen */
const NOT_SHIPPED = /^(tests?|examples?|benche?s|fuzz|docs?|target|bin|\..*)$/i;

/** Alle Lizenzdateien eines Crates, auch die von Teilen in Unterordnern */
function noticeFiles(dir, skip, sub = '') {
  const out = [];
  for (const entry of fs.readdirSync(path.join(dir, sub), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const file = path.posix.join(sub, entry.name);
    if (entry.isDirectory()) {
      if (!skip?.test(file) && !NOT_SHIPPED.test(entry.name)) out.push(...noticeFiles(dir, skip, file));
    } else if (entry.isFile() && !SOURCE.test(entry.name) && (NOTICE.test(entry.name) || /(^|\/)licen[cs]es$/i.test(sub))) {
      out.push(file);
    }
  }
  return out;
}

const CODE = /\.(rs|c|h|cc|cpp|hpp|s|asm|js|inc|in)$/i;

/** Kommentare einer Quelldatei als zusammenhängende Blöcke, ohne Kommentarzeichen */
function commentBlocks(source) {
  const blocks = [];
  let block = [];
  let inside = false; // zwischen „/*“ und „*/“
  const close = () => { if (block.some((l) => l.trim())) blocks.push(clean(block.join('\n'))); block = []; };
  for (const line of source.replace(/\r/g, '').split('\n')) {
    if (!inside && /^\s*\/\*/.test(line)) { close(); inside = true; }
    if (inside) {
      const end = line.indexOf('*/');
      block.push((end < 0 ? line : line.slice(0, end)).replace(/^\s*(\/\*+!?|\*+(?=\s|$)) ?/, ''));
      if (end >= 0) { inside = false; close(); }
      continue;
    }
    const m = /^\s*(?:\/\/[/!]*|[#;@]+(?=\s|$)) ?(.*)$/.exec(line);
    if (m) block.push(m[1]);
    else close();
  }
  close();
  return blocks;
}

/** Wo in einem Dateikopf nach dem Namen etwas anderes beginnt */
const AFTER_HOLDER = /[\s.,;]*(\b(see|licen[cs]ed|released|distributed|derived|dual|this|use of|permission|redistribution|the contents|you may|mit licen[cs]e|apache licen[cs]e|spdx)\b|https?:|\[\d\]).*$/i;

/** Urheber aus einem Kommentar: „Copyright 2016 Amanieu d'Antras. Licensed under …“ → „2016 Amanieu d'Antras“ */
function statements(text) {
  const out = [];
  // Mitten im Satz umbrochene Zeilen verbinden; was mit „Copyright“ anfängt, steht für sich
  const lines = text.replace(/([^\n])\n(?!\s*(\n|portions |copyright\b|\(c\)|©|authors?:|-))\s*/gi, '$1 ').split('\n');
  for (const line of lines) {
    if (TEMPLATE.test(line)) continue;
    const m = /(?:\bcopyright\b(?:\s*(?:\(c\)|©|:))?|\(c\)|©)\s*((?:19|20)\d\d\b.*)$/i.exec(line)
      || /\b[Cc]opyright ((?:[A-Z][a-z]+ ){1,2}[A-Z][a-z]+)\.$/.exec(line);
    if (!m) continue;
    const [name, reserved] = m[1].split(/\ball rights reserved\b/i);
    const who = holder(name).replace(AFTER_HOLDER, '').replace(/(?<!\b(inc|ltd|co|al))[\s.,;]+$/i, '').trim();
    if (/[a-z]{2}/i.test(who)) out.push(reserved === undefined ? who : `${who.replace(/\.$/, '')}. All rights reserved.`);
  }
  return out;
}

/** Hinweise auf übernommenen Code, die nur im Quelltext stehen */
function sourceNotices(dir, skip, sub = '') {
  const out = [];
  for (const entry of fs.readdirSync(path.join(dir, sub), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const file = path.posix.join(sub, entry.name);
    if (skip?.test(file)) continue;
    if (entry.isDirectory()) {
      if (!NOT_SHIPPED.test(entry.name)) out.push(...sourceNotices(dir, skip, file));
    } else if (entry.isFile() && CODE.test(entry.name) && !/^(build|tests?)\.rs$/.test(entry.name)) {
      const source = fs.readFileSync(path.join(dir, file), 'utf8');
      if (!/copyright|\(c\) ?\d{4}|©/i.test(source)) continue;
      for (const block of commentBlocks(source)) {
        if (!/copyright|\(c\) ?\d{4}|©/i.test(block)) continue;
        const part = dissect(block);
        out.push({ name: file, kind: part.kind, body: part.body, more: part.kind ? part.more : '', holders: statements(part.kind ? block.replace(part.body, '\n\n') : block) });
      }
    }
  }
  return out;
}

/** Reine Verweise auf die Lizenzwahl („… either license, at your option“) sagen nichts Neues. */
const POINTER = (text) => text.length < 500 && !/copyright|©|author|contribut|portion|deriv|sourced|includ/i.test(text);

const repository = (info) => /github\.com\/([^/]+\/[^/#?]+?)(\.git)?(\/|$)/.exec(info.repository || '')?.[1] || '';

function readCrate({ info, systems }) {
  const dir = path.dirname(info.manifest_path);
  const files = noticeFiles(dir, UNUSED[info.name]).map((name) => {
    const text = clean(fs.readFileSync(path.join(dir, name), 'utf8'));
    if (/\.spdx$/i.test(name)) {
      return { name, kind: null, body: '', more: '', holders: [...text.matchAll(/^PackageCopyrightText: *(.*)$/gm)].map((m) => m[1]) };
    }
    // „LICENSE-THIRD-PARTY“ und dergleichen sammeln fremde Hinweise: nicht zerlegen
    if (/third.?party|-rust\b/i.test(name)) return { name, kind: null, body: '', holders: [], more: text, foreign: true };
    return { name, ...dissect(text) };
  });
  return { name: info.name, version: info.version, info, systems, files, inside: sourceNotices(dir, UNUSED[info.name]) };
}

// ---------------------------------------------------------------- Liste zusammenstellen

function build() {
  const report = [];
  const crates = shippedCrates().map(readCrate);

  // Der häufigste Wortlaut jeder Lizenz ist ihr Standardtext
  const seen = new Map();
  for (const { files } of crates) {
    for (const f of files.filter((x) => x.kind)) {
      const kind = seen.get(f.kind) || seen.set(f.kind, new Map()).get(f.kind);
      const same = kind.get(words(f.body)) || kind.set(words(f.body), new Map()).get(words(f.body));
      same.set(f.body, (same.get(f.body) || 0) + 1);
    }
  }
  const most = (map, count) => [...map].sort((a, b) => count(b[1]) - count(a[1]) || (a[0] < b[0] ? -1 : 1))[0];
  const standard = new Map();
  for (const [kind, versions] of seen) {
    const [key, bodies] = most(versions, (m) => [...m.values()].reduce((a, b) => a + b));
    standard.set(kind, { key, body: most(bodies, (n) => n)[0] });
  }

  const texts = new Map(); // Kürzel → Wortlaut
  const items = [];

  const [header, ...fixed] = paragraphs(fs.readFileSync(path.join(EXTRA, 'components.txt'), 'utf8'));
  const own = new Map(fixed.filter((p) => !p.Files).map((p) => [p.License.split('\n')[0], p.License.slice(p.License.indexOf('\n') + 1)]));
  for (const file of fs.readdirSync(EXTRA)) {
    if (file !== 'components.txt') own.set(file.replace(/\.txt$/, ''), clean(fs.readFileSync(path.join(EXTRA, file), 'utf8')));
  }
  own.set('GPL-3.0-or-later', clean(fs.readFileSync(path.join(root, 'LICENSE'), 'utf8')));

  const use = (id) => {
    const text = own.get(id) || standard.get(id)?.body;
    if (!text) throw new Error(`Zu „${id}“ gibt es keinen Text. Lege ihn unter tools/licenses/${id}.txt ab.`);
    texts.set(id, text);
    return id;
  };

  for (const p of fixed.filter((x) => x.Files)) {
    p.License.split(' and ').forEach(use);
    delete p.Gradle;
    items.push(p);
  }

  /** Kürzel für den Wortlaut dieser Datei: Standard oder eigene Fassung */
  const versions = new Map();
  const idFor = (f, crate) => {
    const key = words(f.body);
    // Kommt eine Lizenz nur im Quelltext vor, ist dieser Wortlaut der Standard
    if (!standard.has(f.kind)) standard.set(f.kind, { key, body: f.body });
    if (standard.get(f.kind).key === key) return use(f.kind);
    const known = `${f.kind}\n${key}`;
    if (!versions.has(known)) {
      versions.set(known, `${f.kind}~${crate}`);
      texts.set(versions.get(known), f.body);
    }
    return versions.get(known);
  };

  crates.sort((a, b) => byName(a, b));
  for (const crate of crates) {
    const { name, version, info, files } = crate;
    const label = `${name} ${version}`;
    if (!info.license) throw new Error(`${label}: keine Lizenzangabe in Cargo.toml`);
    const choices = alternatives(info.license);

    // Fehlt der Lizenztext, tut es der eines Crates aus demselben Repository
    let source = files;
    let note = '';
    const has = (ids, list) => ids.every((id) => list.some((f) => f.kind === id && !f.name.includes('/')));
    if (!files.some((f) => choices.flat().includes(f.kind))) {
      const twin = crates.find((c) => c !== crate && repository(info) && repository(c.info) === repository(info)
        && choices.some((ids) => has(ids, c.files)));
      if (twin) {
        source = [...files, ...twin.files.filter((f) => f.kind)];
        note = `The crate itself comes without a license text; this one is from ${twin.name}, which is part of the same project.`;
      } else {
        note = 'The crate itself comes without a license text; this is the standard text of its license.';
      }
      report.push(`${label} (${info.license}): ohne Lizenztext, ${twin ? `übernommen von ${twin.name}` : repository(info) in FROM_REPOSITORY ? 'Urheber aus dem Repository' : 'Urheber aus Cargo.toml'}`);
    }

    const chosen = choices.map((ids) => ({ ids, there: has(ids, source) }))
      .sort((a, b) => b.there - a.there || rank(a.ids) - rank(b.ids))[0].ids;
    const offered = choices.flat();

    const licenses = [];
    const holders = [];
    const comments = [];
    const addTo = (list, values) => { for (const v of values) if (v && !list.some((x) => words(x) === words(v))) list.push(v); };

    for (const f of source) {
      const part = f.name.includes('/');
      if (f.kind && chosen.includes(f.kind) && !part) {
        addTo(licenses, [idFor(f, name)]);
        addTo(holders, f.holders);
        if (f.more) comments.push(`[${f.name}]\n\n${f.more}`);
      } else if (!part && (f.kind ? offered.includes(f.kind) : /apache/i.test(f.name) && !chosen.includes('Apache-2.0'))) {
        continue; // steht zur Wahl und ist nicht gewählt
      } else if (f.kind) {
        // Ein Teil unter eigener Lizenz
        const id = idFor(f, name);
        addTo(licenses, [id]);
        comments.push([`[${f.name}] ${id}`, f.holders.map((x) => `Copyright ${x}`).join('\n'), f.more].filter(Boolean).join('\n\n'));
      } else {
        addTo(holders, f.holders);
        if (f.more && !POINTER(f.more)) comments.push(`[${f.name}]\n\n${f.more}`);
        else if (f.more) report.push(`${label}: ${f.name} verweist nur auf die Lizenzwahl, weggelassen`);
      }
    }
    for (const id of chosen) if (!licenses.some((x) => x === id || x.startsWith(`${id}~`))) addTo(licenses, [use(id)]);

    // Keine Urheber gefunden: erst nicht gewählte und unzerlegte Texte absuchen, dann Cargo.toml
    const authors = info.authors.map((a) => a.replace(/\s*<[^>]*>/, '').trim());
    if (!holders.length) addTo(holders, FROM_REPOSITORY[repository(info)] || []);
    if (!holders.length) {
      addTo(holders, files.filter((f) => !f.foreign).flatMap((f) => [...f.holders, ...(f.kind ? [] : f.more.split('\n').map((l) => l.trim())
        .filter((l) => /^(copyright|©|\(c\))[\s:]*(\(c\)|©)?\s*([0-9]|mozilla)/i.test(l)).map(holder))]));
    }
    if (!holders.length) addTo(holders, authors);
    if (!holders.length) holders.push(`The ${name} contributors`);
    // „Copyright (c) 2015“ – wer, steht nur in Cargo.toml
    if (!/[a-z]/i.test(holders.join())) holders.splice(0, holders.length, `${holders.join(', ')} ${authors.join(', ') || `The ${name} contributors`}`);
    addFromSource(crate, { licenses, holders, comments, idFor });
    if (note) comments.unshift(note);

    items.push({
      Files: `crates/${name}-${version}/*`,
      Component: name,
      Version: version,
      Systems: '',
      systems: crate.systems,
      Homepage: `https://crates.io/crates/${name}/${version}`,
      Copyright: holders.join('\n'),
      License: licenses.sort((a, b) => chosen.includes(b.split('~')[0]) - chosen.includes(a.split('~')[0])).join(' and '),
      Comment: comments.join('\n\n'),
    });
  }

  const [self, ...others] = items;
  others.sort((a, b) => byName({ name: a.Component, version: a.Version || '' }, { name: b.Component, version: b.Version || '' }));
  for (const item of others) {
    if (!item.systems) continue;
    const { systems } = item;
    if (systems.has('Linux')) systems.delete('AppImage'); // „Linux“ schließt das AppImage ein
    item.Systems = SYSTEMS.filter((s) => systems.has(s)).join(', ');
    delete item.systems;
  }

  const out = [field(header), field(self), ...others.map(field),
    ...[...texts.keys()].sort((a, b) => (a < b ? -1 : 1)).map((id) => field({ License: `${id}\n${texts.get(id)}` }))].join('\n');
  return { text: out, report, crates: crates.length };
}

/** Ergänzt Urheber und Lizenzen, die nur in Kommentaren des Quelltexts stehen */
function addFromSource({ name, inside }, { licenses, holders, comments, idFor }) {
  const plain = (line) => new Set(words(line.replace(/\b(the|by|and|copyright|all rights reserved|present|portions)\b|<[^>]*>|\d+/gi, ' ')).split(' ').filter(Boolean));
  const known = [...holders, ...comments.flatMap((c) => c.split('\n'))].map(plain);
  const added = new Map(); // Name → { name, years }
  for (const part of inside) {
    for (const line of part.holders) {
      // Bekannt, wenn jeder der Genannten schon irgendwo steht
      const named = line.split(/, | and /).map(plain).filter((name) => name.size);
      if (named.every((name) => known.some((have) => [...name].every((w) => have.has(w))))) continue;
      const id = [...plain(line)].join(' ');
      const years = [...line.matchAll(/\b(19|20)\d\d\b/g)].map((m) => m[0]);
      const entry = added.get(id) || added.set(id, { name: line.replace(/^[\d\s,–-]+(present\b)?[\s,–-]*/i, ''), years: [] }).get(id);
      entry.years.push(...years);
    }
    // Steht der Lizenztext schon beim Crate, genügen die Namen
    if (!part.kind || licenses.some((id) => id.split('~')[0] === part.kind)) continue;
    const id = idFor(part, name);
    licenses.push(id);
    comments.push([`[${part.name}] ${id}`, part.holders.map((x) => `Copyright ${x}`).join('\n'), part.more].filter(Boolean).join('\n\n'));
  }
  for (const { name: who, years } of added.values()) {
    years.sort();
    const span = years.length ? `${years[0]}${years.at(-1) !== years[0] ? `-${years.at(-1)}` : ''} ` : '';
    holders.push(span + who);
  }
}

/** Absatz schreiben: Folgezeilen mit Leerzeichen davor, Leerzeilen als „ .“ */
function field(fields) {
  return Object.entries(fields).filter(([, value]) => value).map(([name, value]) => {
    const [first, ...rest] = value.split('\n');
    return `${name}: ${first}\n${rest.map((l) => (l.trim() ? ` ${l.trimEnd()}\n` : ' .\n')).join('')}`;
  }).join('');
}

/** Nach Namen ohne Rücksicht auf Groß- und Kleinschreibung, dann nach Version */
function byName(a, b) {
  const [x, y] = [a.name.toLowerCase(), b.name.toLowerCase()];
  if (x !== y) return x < y ? -1 : 1;
  const [v, w] = [a.version, b.version].map((s) => s.split(/[.+-]/).map(Number));
  for (let i = 0; i < 3; i++) if (v[i] !== w[i]) return (v[i] || 0) - (w[i] || 0);
  return 0;
}

// ---------------------------------------------------------------- Aufruf

/** Kennt die Liste jede Bibliothek, die Gradle in die App packt? */
function checkGradle(tree) {
  const groups = paragraphs(fs.readFileSync(path.join(EXTRA, 'components.txt'), 'utf8')).flatMap((p) => (p.Gradle ? [p.Gradle] : []));
  const libraries = new Set([...tree.matchAll(/[+\\]--- ([\w.-]+):([\w.-]+)/g)].map((m) => `${m[1]}:${m[2]}`));
  if (libraries.size < 20) throw new Error('Das ist keine Ausgabe von „gradlew :app:dependencies“.');
  const unknown = [...libraries].filter((lib) => !groups.some((g) => lib.startsWith(`${g}:`) || lib.startsWith(`${g}.`)));
  if (unknown.length) throw new Error(`Diese Bibliotheken fehlen in tools/licenses/components.txt:\n  ${unknown.sort().join('\n  ')}`);
  console.log(`Android: alle ${libraries.size} Bibliotheken stehen in der Lizenzliste.`);
}

function main(mode) {
  if (mode === 'gradle') return checkGradle(fs.readFileSync(0, 'utf8'));
  const { text, report, crates } = build();

  // Gegenprobe mit dem Leseprogramm der App: Jeder Baustein hat Urheber und Lizenztexte
  const list = parseLicenses(text);
  for (const item of list.items) {
    const label = `${item.name} ${item.version}`.trim();
    if (!item.copyright.length || !item.licenses.length || !item.systems.length || !item.homepage) throw new Error(`${label}: unvollständig`);
    for (const id of item.licenses) if (!list.texts.get(id)) throw new Error(`${label}: Der Text zu „${id}“ fehlt.`);
  }

  if (mode === 'check') {
    if (!fs.existsSync(LIST) || fs.readFileSync(LIST, 'utf8').replace(/\r/g, '') !== text) {
      throw new Error('Die Lizenzliste passt nicht mehr zu Cargo.lock oder tools/licenses/.\nErneuere sie mit: node tools/licenses.mjs');
    }
    console.log(`Die Lizenzliste stimmt: ${list.items.length} Bausteine, davon ${crates} Crates, ${list.texts.size} Lizenztexte.`);
    return;
  }
  fs.writeFileSync(LIST, text);
  for (const line of report) console.log(`  ${line}`);
  console.log(`${path.relative(root, LIST)}: ${list.items.length} Bausteine, davon ${crates} Crates, ${list.texts.size} Lizenztexte, ${Math.round(Buffer.byteLength(text) / 1024)} KiB`);
}

try {
  main(process.argv[2]);
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
