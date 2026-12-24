#!/usr/bin/env node
// Paket für crates.io: node tools/crates-io.mjs <leerer Zielordner> [Stand]
//
// Im Repository besteht Rostfrei aus vier Crates und der Oberfläche (ui/), die sich über Pfade finden.
// Auf crates.io müsste jedes Crate ein eigenes Paket sein. Damit dort nur eines steht, legt dieses
// Skript alles zusammen: Die drei Bausteine werden Module der App, ihre Abhängigkeiten eine Liste, und
// übrig bleibt ein reines Programm ohne Bibliothek. Der Name `rostfrei` gehört dort einem anderen
// Projekt.
//
// Genommen wird der veröffentlichte Stand (Tag der Version aus Cargo.toml), wenn kein anderer angegeben
// ist. Passt eine Ersetzung nicht genau, bricht das Skript ab. Es lädt nichts hoch: Den Befehl dafür
// nennt es am Ende.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NAME = 'rostfrei-discord';
const ABOUT = 'Rostfrei – a fast, privacy-friendly and unofficial Discord client for the desktop';
const HOMEPAGE = 'https://ynb-apt.github.io/rostfrei/';
const KEYWORDS = ['discord', 'chat', 'client', 'privacy', 'rostfrei'];
const CATEGORIES = ['network-programming'];
const PARTS = ['core', 'vault', 'voice'];

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = process.argv[2] && path.resolve(process.argv[2]);
if (!out || (fs.existsSync(out) && fs.readdirSync(out).length)) {
  console.error('Aufruf: node tools/crates-io.mjs <leerer Zielordner> [Stand]');
  process.exit(1);
}
const version = /^version = "([^"]+)"$/m.exec(fs.readFileSync(path.join(root, 'Cargo.toml'), 'utf8'))[1];
const state = process.argv[3] || `v${version}`;

const cargo = (cwd, ...args) => execFileSync('cargo', ['metadata', '--format-version', '1', '--offline', ...args],
  { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 1 << 28 });
const read = (file) => fs.readFileSync(path.join(out, file), 'utf8');
const write = (file, text) => fs.writeFileSync(path.join(out, file), text);
/** Ersetzt genau `count` Stellen */
function edit(file, ...changes) {
  let text = read(file);
  for (const [from, to, count = 1] of changes) {
    const found = text.split(from).length - 1;
    if (found !== count) throw new Error(`${file}: „${from}“ steht ${found}-mal darin, erwartet: ${count}`);
    text = text.replaceAll(from, () => to);
  }
  write(file, text);
}

// ---- Dateien: nur Eingechecktes, ohne Android-Projekt, Tests und Beispiele der Bausteine ----

const source = fs.mkdtempSync(path.join(os.tmpdir(), 'rostfrei-'));
process.on('exit', () => fs.rmSync(source, { recursive: true, force: true }));
const tar = execFileSync('git', ['archive', '--format=tar', state, '--', 'Cargo.toml', 'Cargo.lock', 'LICENSE', 'crates', 'src-tauri', 'ui',
  ':!src-tauri/gen', ':!src-tauri/icons/android', ':!src-tauri/icons/ios'], { cwd: root, maxBuffer: 1 << 28 });
execFileSync('tar', ['-x', '-C', source], { input: tar });

fs.mkdirSync(out, { recursive: true });
const take = (from, to = path.basename(from)) => fs.cpSync(path.join(source, from), path.join(out, to), { recursive: true });
for (const file of ['src', 'icons', 'capabilities', 'tauri.conf.json']) take(`src-tauri/${file}`);
take('ui');
take('LICENSE');
fs.copyFileSync(path.join(root, 'tools/crates-io/build.rs'), path.join(out, 'build.rs'));
write('README.md', fs.readFileSync(path.join(root, 'tools/crates-io/README.md'), 'utf8').replaceAll('{version}', version));

// ---- Quelltext: aus Crates werden Module, aus der Bibliothek das Programm ----

for (const part of PARTS) {
  take(`crates/rostfrei-${part}/src`, `src/rostfrei_${part}`);
  fs.renameSync(path.join(out, `src/rostfrei_${part}/lib.rs`), path.join(out, `src/rostfrei_${part}/mod.rs`));
}
edit('src/rostfrei_core/i18n.rs', ['"../../../ui/locales/en.json"', '"../../ui/locales/en.json"']);
edit('tauri.conf.json', ['"../ui"', '"ui"'], ['"../ui/licenses/', '"ui/licenses/', 2]);

const own = PARTS.join('|');
const sources = fs.readdirSync(path.join(out, 'src'), { recursive: true }).filter((f) => f.endsWith('.rs')).map((f) => `src/${f.replaceAll('\\', '/')}`);
for (const file of sources) {
  const part = new RegExp(`^src/(rostfrei_(?:${own}))/`).exec(file)?.[1];
  let text = read(file);
  if (part) text = text.replace(/\bcrate::/g, `crate::${part}::`);
  text = text.replace(new RegExp(`(?<!crate::)\\brostfrei_(${own})::`, 'g'), 'crate::rostfrei_$1::');
  if (new RegExp(`(?<!crate::)\\brostfrei_(${own})\\b`).test(text)) throw new Error(`${file}: Verweis auf einen Baustein, den das Skript nicht kennt`);
  write(file, text);
}

// Die App nutzt nicht alles, was die Bausteine anbieten
const modules = PARTS.map((part) => `#[allow(dead_code, unused_imports)]\nmod rostfrei_${part};\n`).join('');
edit('src/main.rs', ['fn main() {\n    rostfrei_lib::run()\n}\n', `${read('src/lib.rs')}\n// Im Repository eigene Crates\n${modules}\nfn main() {\n    run()\n}\n`]);
fs.rmSync(path.join(out, 'src/lib.rs'));

// ---- Cargo.toml: die Abhängigkeiten aller vier Crates in einer Liste ----

const crates = JSON.parse(cargo(source, '--no-deps')).packages;
const app = crates.find((p) => p.name === 'rostfrei');
if (app.version !== version) throw new Error(`${state} ist nicht Version ${version}`);
if (crates.map((p) => p.name).sort().join() !== ['rostfrei', ...PARTS.map((p) => `rostfrei-${p}`)].sort().join()) throw new Error('andere Crates als erwartet');
if (crates.some((p) => Object.keys(p.features).length)) throw new Error('Eigene Features kann das Skript noch nicht zusammenlegen');

const code = sources.filter((f) => f !== 'src/lib.rs').map(read).join('\n');
const sections = {};
for (const d of crates.flatMap((p) => p.dependencies)) {
  if (d.path) continue;
  if (d.source !== 'registry+https://github.com/rust-lang/crates.io-index' || d.rename || d.optional) throw new Error(`${d.name}: Angaben, die das Skript nicht kennt`);
  // Was nur die weggelassenen Tests brauchen, bleibt auch weg
  if (d.kind === 'dev' && !new RegExp(`\\b${d.name.replaceAll('-', '_')}\\b`).test(code)) continue;
  const section = `${d.target ? `target.'${d.target}'.` : ''}${d.kind ? `${d.kind}-` : ''}dependencies`;
  const dep = (sections[section] ||= {})[d.name] ||= { req: new Set(), features: new Set(), defaults: false };
  dep.req.add(d.req);
  d.features.forEach((f) => dep.features.add(f));
  dep.defaults ||= d.uses_default_features;
}
// Setzt sonst Tauris Befehlszeile: Die Oberfläche steckt im Programm
sections.dependencies.tauri.features.add('custom-protocol');

const list = (items) => `[${[...items].map((x) => JSON.stringify(x)).join(', ')}]`;
write('Cargo.toml', `[package]
name = "${NAME}"
version = "${version}"
edition = "${app.edition}"
rust-version = "${app.rust_version}"
description = "${ABOUT}"
license = "${app.license}"
repository = "${app.repository}"
homepage = "${HOMEPAGE}"
keywords = ${list(KEYWORDS)}
categories = ${list(CATEGORIES)}
readme = "README.md"
autobins = false

[[bin]]
name = "rostfrei"
path = "src/main.rs"

${Object.entries(sections).sort(([a], [b]) => a.localeCompare(b)).map(([section, deps]) => `[${section}]\n${Object.entries(deps).sort(([a], [b]) => a.localeCompare(b)).map(([name, d]) =>
  `${name} = { version = "${[...d.req].sort().join(', ')}"${d.defaults ? '' : ', default-features = false'}${d.features.size ? `, features = ${list([...d.features].sort())}` : ''} }\n`).join('')}`).join('\n')}
${/^\[profile\.release\]\n(?:.+\n)+/m.exec(fs.readFileSync(path.join(source, 'Cargo.toml'), 'utf8'))[0]}`);

// ---- Cargo.lock: dieselben Versionen wie in den fertigen Paketen ----

const released = fs.readFileSync(path.join(source, 'Cargo.lock'), 'utf8');
write('Cargo.lock', released.replace(new RegExp(`^\\[\\[package\\]\\]\\nname = "rostfrei-(${own})"\\n(?:.+\\n)+\\n`, 'gm'), '')
  .replace(new RegExp(`^ "rostfrei-(${own})",\\n`, 'gm'), '').replace('\nname = "rostfrei"\n', `\nname = "${NAME}"\n`));
cargo(out);
const locked = (text) => text.split('[[package]]\n').slice(1).map((p) => ({ name: /^name = "(.+)"/m.exec(p)[1], key: p.split('dependencies = [')[0].trim() }));
const before = new Set(locked(released).map((p) => p.key));
const after = locked(read('Cargo.lock')).filter((p) => p.name !== NAME);
const other = after.filter((p) => !before.has(p.key)).map((p) => p.name);
if (other.length) throw new Error(`Cargo.lock: andere Versionen als im Repository: ${other.join(', ')}`);

console.log(`${NAME} ${version} (Stand ${state}) liegt bereit: ${out}
${after.length} fremde Crates in denselben Versionen wie im Repository

Hochladen (lässt sich nicht rückgängig machen):
  cargo publish --locked --manifest-path ${path.join(out, 'Cargo.toml')}`);
