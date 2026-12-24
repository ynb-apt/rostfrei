#!/usr/bin/env node
// Pakete für crates.io: node tools/crates-io.mjs <leerer Zielordner> [Stand]
//
// Im Repository findet die App ihre Oberfläche (ui/) und die eigenen Crates über Pfade. Auf crates.io
// muss jedes Paket alles selbst enthalten, und die Namen `rostfrei` und `rostfrei-core` gehören dort
// einem anderen Projekt. Deshalb entsteht hier eine Kopie mit eigenen Paketnamen, und zwar vom
// veröffentlichten Stand (Tag der Version aus Cargo.toml), wenn kein anderer angegeben ist. Geändert
// wird nur, was dafür nötig ist; passt eine Ersetzung nicht genau, bricht das Skript ab. Es lädt
// nichts hoch: Die Befehle dafür nennt es am Ende.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = process.argv[2] && path.resolve(process.argv[2]);
if (!out || (fs.existsSync(out) && fs.readdirSync(out).length)) {
  console.error('Aufruf: node tools/crates-io.mjs <leerer Zielordner> [Stand]');
  process.exit(1);
}

/** Eigene Crates in der Reihenfolge, in der sie hochgeladen werden: Die App braucht die anderen drei */
const PARTS = {
  'rostfrei-vault': {
    name: 'rostfrei-discord-vault', dir: 'crates/rostfrei-vault',
    about: 'Encrypted login storage for the Rostfrei Discord client; the key stays in the system\'s key store',
  },
  'rostfrei-core': {
    name: 'rostfrei-discord-core', dir: 'crates/rostfrei-core',
    about: 'Discord protocol (REST and gateway) of the unofficial Rostfrei client, without telemetry',
  },
  'rostfrei-voice': {
    name: 'rostfrei-discord-voice', dir: 'crates/rostfrei-voice',
    about: 'Voice and video calls of the Rostfrei Discord client: gateway, RTP, end-to-end encryption (DAVE) and audio',
  },
  rostfrei: {
    name: 'rostfrei-discord-client', dir: 'src-tauri',
    about: 'Rostfrei – a fast, privacy-friendly and unofficial Discord client for the desktop',
  },
};

const version = /^version = "([^"]+)"$/m.exec(fs.readFileSync(path.join(root, 'Cargo.toml'), 'utf8'))[1];
const state = process.argv[3] || `v${version}`;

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

// Nur Eingechecktes, ohne Android-Projekt, Tests und Beispiele
fs.mkdirSync(out, { recursive: true });
const tar = execFileSync('git', ['archive', '--format=tar', state, '--', 'Cargo.toml', 'Cargo.lock', 'LICENSE', 'crates', 'src-tauri', 'ui',
  ':!src-tauri/gen', ':!src-tauri/icons/android', ':!src-tauri/icons/ios', ':!crates/*/tests/*', ':!crates/*/examples/*'], { cwd: root, maxBuffer: 1 << 28 });
execFileSync('tar', ['-x', '-C', out], { input: tar });
if (!read('Cargo.toml').includes(`\nversion = "${version}"\n`)) throw new Error(`${state} ist nicht Version ${version}`);
const release = /^\[profile\.release\]\n(?:.+\n)+/m.exec(read('Cargo.toml'))[0];

for (const [old, { name, dir, about }] of Object.entries(PARTS)) {
  const app = old === 'rostfrei';
  fs.copyFileSync(path.join(out, 'LICENSE'), path.join(out, dir, 'LICENSE'));
  const manifest = read(`${dir}/Cargo.toml`);
  edit(`${dir}/Cargo.toml`,
    [`name = "${old}"\n`, `name = "${name}"\n`],
    [/^description = .*$/m.exec(manifest)[0], `description = "${about}"`],
    ['repository.workspace = true\n', ['repository.workspace = true', 'homepage = "https://ynb-apt.github.io/rostfrei/"',
      'keywords = ["discord", "chat", "client", "privacy", "rostfrei"]',
      app ? 'readme = "README.md"\nautobins = false' : 'readme = false', ''].join('\n')]);
}

// Der Kern bringt die englischen Texte mit
fs.mkdirSync(path.join(out, 'crates/rostfrei-core/locales'));
fs.copyFileSync(path.join(out, 'ui/locales/en.json'), path.join(out, 'crates/rostfrei-core/locales/en.json'));
edit('crates/rostfrei-core/src/i18n.rs', ['"../../../ui/locales/en.json"', '"../locales/en.json"']);

// Die App bringt die Oberfläche mit. `custom-protocol` setzt sonst Tauris Befehlszeile, und die
// übrigen Formen der Bibliothek braucht nur Android.
fs.renameSync(path.join(out, 'ui'), path.join(out, 'src-tauri/ui'));
edit('src-tauri/tauri.conf.json', ['"../ui"', '"ui"'], ['"../ui/licenses/', '"ui/licenses/', 2]);
edit('src-tauri/Cargo.toml',
  ['crate-type = ["staticlib", "cdylib", "rlib"]\n', 'crate-type = ["rlib"]\n\n[[bin]]\nname = "rostfrei"\npath = "src/main.rs"\n'],
  ['\ntauri = { version = "2", features = [] }\n', '\ntauri = { version = "2", features = ["custom-protocol"] }\n'],
  ...['core', 'vault', 'voice'].map((x) => [`rostfrei-${x} = { path = "../crates/rostfrei-${x}" }`,
    `rostfrei-${x} = { package = "${PARTS[`rostfrei-${x}`].name}", version = "=${version}", path = "../crates/rostfrei-${x}" }`]));
fs.appendFileSync(path.join(out, 'src-tauri/Cargo.toml'), `\n${release}`);
fs.copyFileSync(path.join(root, 'tools/crates-io/build.rs'), path.join(out, 'src-tauri/build.rs'));
fs.writeFileSync(path.join(out, 'src-tauri/README.md'), fs.readFileSync(path.join(root, 'tools/crates-io/README.md'), 'utf8').replaceAll('{version}', version));

// Dieselben Versionen wie in den fertigen Paketen: nur die eigenen Namen tauschen, Cargo sortiert neu
const released = read('Cargo.lock');
let lock = released;
for (const [old, { name }] of Object.entries(PARTS)) lock = lock.replaceAll(`"${old}"`, `"${name}"`);
write('Cargo.lock', lock);
execFileSync('cargo', ['metadata', '--format-version', '1', '--offline'], { cwd: out, stdio: ['ignore', 'ignore', 'inherit'], maxBuffer: 1 << 28 });

const versions = (text) => new Set([...text.matchAll(/^name = "([^"]+)"\nversion = "([^"]+)"$/gm)].map((m) => `${m[1]} ${m[2]}`));
const names = Object.fromEntries(Object.entries(PARTS).map(([old, { name }]) => [name, old]));
const before = versions(released);
const after = [...versions(read('Cargo.lock'))].map((x) => { const [n, v] = x.split(' '); return `${names[n] || n} ${v}`; });
if (after.length !== before.size || after.some((x) => !before.has(x))) throw new Error('Cargo.lock: andere Versionen als im Repository');

console.log(`Rostfrei ${version} (Stand ${state}) liegt für crates.io bereit: ${out}\n\nHochladen, in dieser Reihenfolge (lässt sich nicht rückgängig machen):`);
for (const { name } of Object.values(PARTS)) console.log(`  cargo publish --locked --manifest-path ${path.join(out, 'Cargo.toml')} -p ${name}`);
