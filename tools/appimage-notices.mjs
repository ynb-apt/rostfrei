#!/usr/bin/env node
// Lizenzhinweise zu den Ubuntu-Bibliotheken im AppImage. Läuft beim Bau auf GitHub
// (.github/workflows/build.yml) auf dem System, aus dem die Bibliotheken stammen.
//
//   node tools/appimage-notices.mjs prepare <konfig.json> <paket …>
//        trägt in die Tauri-Konfiguration ein, was ins AppImage gehört; genannt werden die
//        zum Bauen installierten Pakete
//   node tools/appimage-notices.mjs check <ordner>
//        prüft das ausgepackte AppImage: Zu jeder Datei liegen Hinweis und Herkunft bei
//
// Holt linuxdeploy eine Bibliothek, legt es den Hinweis des Pakets selbst dazu. Nicht so bei
// allem, was erst zur Laufzeit geladen wird (Module von GStreamer, GIO, GTK …). Außerdem fehlen
// von Haus aus die Lizenztexte, auf die viele Hinweise verweisen, und woher der Quellcode kommt.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const LICENSES = '/usr/share/common-licenses';
const DOC = '/usr/share/doc';
const SOURCES = `${DOC}/rostfrei/SOURCES.txt`;
const LISTS = '/var/lib/dpkg/info';

const LIBRARY = /\.so(\.[\d.]+)?$/;
/** Ordner, die Tauris Skripte kopieren, und eine Bibliothek, die Tauri selbst mitnimmt */
const MODULE = /^\/usr\/(lib\/[^/]+\/(gstreamer-1\.0|gio\/modules|girepository-1\.0|gdk-pixbuf-2\.0|gtk-3\.0|enchant-2|webkit2gtk-4\.1)|share\/glib-2\.0\/schemas)\/.*\.|\/libayatana-appindicator3\./;
/** Aus dem Quellcode von Rostfrei und Tauri; ihre Hinweise stehen in der Lizenzliste der App */
const OWN = /^(bin\/rostfrei|share\/(applications|icons)\/.*|.*\/libgst(rostfreih264|tauriasset)\.so)$/;
/** Beim Bau erzeugt */
const GENERATED = /(\.cache|\/gschemas\.compiled)$/;

const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 28 });

/** Alle installierten Pakete: Name → { name, version, source, sourceVersion, files() } */
function installedPackages() {
  const lists = new Map(fs.readdirSync(LISTS).filter((f) => f.endsWith('.list')).map((f) => [f.replace(/(:.*)?\.list$/, ''), path.join(LISTS, f)]));
  const packages = new Map();
  const text = run('dpkg-query', '-W', '-f', '${Package}\\t${Version}\\t${source:Package}\\t${source:Version}\\t${db:Status-Abbrev}\\n');
  for (const line of text.split('\n')) {
    const [name, version, source, sourceVersion, status = ''] = line.split('\t');
    if (!status.startsWith('ii') || !lists.has(name)) continue;
    packages.set(name, { name, version, source, sourceVersion, files: () => fs.readFileSync(lists.get(name), 'utf8').split('\n') });
  }
  return packages;
}

/** Die genannten Pakete und alles, wovon sie abhängen */
function closure(roots) {
  const text = run('apt-cache', 'depends', '--recurse', '--installed', '--no-recommends', '--no-suggests', '--no-conflicts',
    '--no-breaks', '--no-replaces', '--no-enhances', ...roots);
  return new Set(text.split('\n').filter((l) => /^[a-z0-9]/.test(l)).map((name) => name.replace(/:.*/, '')));
}

function prepare(config, roots) {
  if (!config || !roots.length) throw new Error('Aufruf: prepare <konfig.json> <paket …>');
  const stage = path.join(path.dirname(path.resolve(config)), 'notices');
  const files = {};
  const add = (target, content) => {
    const file = path.join(stage, target);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    files[target] = file;
  };

  const needed = closure(roots);
  const listed = [];
  for (const p of installedPackages().values()) {
    const all = p.files();
    const modules = !p.name.endsWith('-dev') && all.some((f) => MODULE.test(f));
    const notice = `${DOC}/${p.name}/copyright`;
    if (modules && fs.existsSync(notice)) add(notice, fs.readFileSync(notice));
    if (modules || (needed.has(p.name) && !p.name.endsWith('-dev') && all.some((f) => LIBRARY.test(f)))) listed.push(p);
  }
  const notices = Object.keys(files).length;
  for (const name of fs.readdirSync(LICENSES)) add(`${LICENSES}/${name}`, fs.readFileSync(`${LICENSES}/${name}`));

  const system = /^PRETTY_NAME="?([^"\n]*)/m.exec(fs.readFileSync('/etc/os-release', 'utf8'))[1];
  const rows = listed.sort((a, b) => (a.name < b.name ? -1 : 1))
    .map((p) => [p.name, p.version, p.source, p.sourceVersion, `https://launchpad.net/ubuntu/+source/${p.source}/${p.sourceVersion}`].join('\t'));
  add(SOURCES, `Source code of the libraries in this AppImage

The libraries come from these packages of ${system}. Ubuntu keeps the source
code of every version; the last column leads there. Some of the packages are only
listed because others depend on them. The notice of each package is in
usr/share/doc/<package>/copyright. How the AppImage is built:
https://github.com/ynb-apt/rostfrei/blob/main/.github/workflows/build.yml

package\tversion\tsource package\tsource version\tsource code
${rows.join('\n')}
`);

  const json = fs.existsSync(config) ? JSON.parse(fs.readFileSync(config, 'utf8')) : {};
  let at = json;
  for (const key of ['bundle', 'linux', 'appimage', 'files']) at = at[key] ??= {};
  Object.assign(at, files);
  fs.writeFileSync(config, JSON.stringify(json, null, 2));
  console.log(`${listed.length} Pakete, dazu ${notices} Hinweise zu Modulen`);
}

/** Dateien unterhalb eines Ordners, relativ dazu; Verweise zählen nicht, denn ihr Ziel liegt daneben */
function walk(dir, sub = '') {
  return fs.readdirSync(path.join(dir, sub), { withFileTypes: true }).flatMap((e) => {
    const file = path.posix.join(sub, e.name);
    return e.isDirectory() ? walk(dir, file) : e.isFile() ? [file] : [];
  });
}

function check(dir) {
  const inside = (file) => path.join(dir, file);
  const problems = [];
  for (const file of [SOURCES, `${DOC}/rostfrei/copyright`, `${DOC}/openh264/copyright`, ...fs.readdirSync(LICENSES).map((n) => `${LICENSES}/${n}`)]) {
    if (!fs.existsSync(inside(file))) problems.push(`${file.slice(1)} fehlt`);
  }
  if (problems.length) return problems;

  const packages = installedPackages();
  const listed = new Set(fs.readFileSync(inside(SOURCES), 'utf8').split('\n').map((l) => l.split('\t')).filter((r) => r.length === 5).map((r) => `${r[2]} ${r[3]}`));
  const noticed = new Set(fs.readdirSync(inside(DOC)).filter((name) => fs.existsSync(inside(`${DOC}/${name}/copyright`))).map((name) => packages.get(name)?.source));

  const files = walk(inside('usr')).filter((f) => !/^share\/(doc|common-licenses)\//.test(f) && !OWN.test(f) && !GENERATED.test(f));
  const owners = new Map(files.map((f) => [path.basename(f), []]));
  for (const p of packages.values()) for (const f of p.files()) owners.get(path.basename(f))?.push(p);

  // Verglichen wird das Quellpaket: Pakete daraus haben dieselben Urheber und Lizenzen
  const used = new Set();
  for (const [file, from] of owners) {
    const names = from.map((p) => p.name).join(', ');
    const known = from.filter((p) => listed.has(`${p.source} ${p.sourceVersion}`));
    known.forEach((p) => used.add(p.source));
    if (!from.length) problems.push(`${file}: gehört zu keinem Paket`);
    else if (!known.length) problems.push(`${file}: ${names} steht nicht in SOURCES.txt`);
    else if (!known.some((p) => noticed.has(p.source))) problems.push(`${file}: Der Hinweis zu ${names} fehlt`);
  }
  if (!problems.length) console.log(`AppImage: ${files.length} Dateien aus ${used.size} Quellpaketen, zu allen liegen Hinweis und Herkunft bei.`);
  return problems;
}

const [mode, target, ...rest] = process.argv.slice(2);
try {
  if (mode === 'prepare') prepare(target, rest);
  else if (mode === 'check' && target) {
    const problems = check(target);
    if (problems.length) throw new Error(`Im AppImage fehlen Lizenzhinweise:\n  ${problems.join('\n  ')}`);
  } else throw new Error('Aufruf: node tools/appimage-notices.mjs prepare|check …');
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
