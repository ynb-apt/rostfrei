#!/usr/bin/env node
// Checks the translation files (ui/locales/*.json and site/i18n/*.json).
//
// Errors (exit code 1):
//   - invalid JSON or values that are not strings
//   - keys that do not exist in English (typos, removed texts)
//   - placeholders ({name}) that differ from the English text
//   - plural forms the language does not have (Intl.PluralRules)
//   - keys used in the code (t('…'), tn('…'), tr("…"), …) that are missing in English
//   - languages listed in ui/js/i18n.js without an app file, or files that are not listed
// Notes only: missing translations (English is shown instead), unused keys and languages
// without a website page yet.
//
// Usage: node tools/i18n-check.mjs [--strict]   (--strict: missing translations are errors)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const strict = process.argv.includes('--strict');
const PLURAL = /\.(zero|one|two|few|many|other)$/;
const errors = [];
const notes = [];

const rel = (file) => path.relative(root, file);

function load(file) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    errors.push(`${rel(file)}: ${err.message}`);
    return {};
  }
  for (const [key, value] of Object.entries(data)) {
    if (typeof value !== 'string') errors.push(`${rel(file)}: ${key} is not a string`);
  }
  return data;
}

const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(', ');

function walk(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, exts, out);
    else if (exts.some((ext) => p.endsWith(ext))) out.push(p);
  }
  return out;
}

/** Compares every language of one set (directory) with its English reference. */
function checkSet(dir, languages, { optionalFiles = false } = {}) {
  const en = load(path.join(dir, 'en.json'));
  // A plural group is a key with an English “.other” form (typing.one/two/… are plain keys)
  const pluralBases = new Set(Object.keys(en).filter((k) => k.endsWith('.other')).map((k) => k.replace(PLURAL, '')));
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
  for (const code of languages) {
    if (files.includes(code)) continue;
    if (optionalFiles) notes.push(`${rel(dir)}/${code}.json is missing (no page in this language yet)`);
    else errors.push(`${rel(dir)}/${code}.json is missing (the language is listed in ui/js/i18n.js)`);
  }
  for (const code of files) {
    if (!languages.includes(code)) errors.push(`${rel(dir)}/${code}.json: language not listed in ui/js/i18n.js (LANGUAGES)`);
  }

  for (const code of files) {
    const data = code === 'en' ? en : load(path.join(dir, `${code}.json`));
    const name = `${rel(dir)}/${code}.json`;
    let categories;
    try {
      categories = new Set(new Intl.PluralRules(code).resolvedOptions().pluralCategories);
    } catch {
      errors.push(`${name}: “${code}” is not a valid language code`);
      continue;
    }
    for (const [key, text] of Object.entries(data)) {
      const base = key.replace(PLURAL, '');
      if (PLURAL.test(key) && pluralBases.has(base)) {
        const category = key.match(PLURAL)[1];
        if (!categories.has(category)) {
          errors.push(`${name}: ${key} – this language has no plural form “${category}” (it has: ${[...categories].join(', ')})`);
        }
        const ref = en[`${base}.other`];
        if (text && ref !== undefined && placeholders(text) !== placeholders(ref)) {
          errors.push(`${name}: ${key} – placeholders {${placeholders(text)}}, English has {${placeholders(ref)}}`);
        }
        continue;
      }
      if (!(key in en)) {
        errors.push(`${name}: unknown key ${key}`);
        continue;
      }
      if (text !== '' && placeholders(text) !== placeholders(en[key])) {
        errors.push(`${name}: ${key} – placeholders {${placeholders(text)}}, English has {${placeholders(en[key])}}`);
      }
    }
    if (code === 'en') continue;
    let missing = 0;
    for (const key of Object.keys(en)) {
      if (PLURAL.test(key) && pluralBases.has(key.replace(PLURAL, ''))) continue;
      if (!data[key]) missing++;
    }
    for (const base of pluralBases) if (!data[`${base}.other`]) missing++;
    if (missing) (strict ? errors : notes).push(`${name}: ${missing} texts not translated yet (English is shown)`);
  }
  return en;
}

// ------------------------------------------------------------ App (ui/locales)

const i18nSource = fs.readFileSync(path.join(root, 'ui/js/i18n.js'), 'utf8');
const listBlock = i18nSource.slice(i18nSource.indexOf('export const LANGUAGES'), i18nSource.indexOf('];', i18nSource.indexOf('export const LANGUAGES')));
const languages = [...listBlock.matchAll(/\[\s*'([A-Za-z-]+)',/g)].map((m) => m[1]);
if (!languages.includes('en')) errors.push('ui/js/i18n.js: LANGUAGES must contain en');

const en = checkSet(path.join(root, 'ui/locales'), languages);
const enKeys = Object.keys(en);
const prefixes = new Set(enKeys.map((k) => k.split('.')[0]));
const exists = (key) => key in en || `${key}.other` in en;

const used = new Set();
const dynamicPrefixes = new Set();
for (const file of walk(path.join(root, 'ui/js'), ['.js'])) {
  if (file.includes(`${path.sep}dev${path.sep}`)) continue;
  const source = fs.readFileSync(file, 'utf8');
  // Every quoted literal that looks like a key: t('a.b'), t(x ? 'a.b' : 'a.c'), tn('a.b', n), …
  for (const m of source.matchAll(/'([a-z]+(?:\.[A-Za-z0-9_]+)+)'/g)) {
    const key = m[1];
    if (!prefixes.has(key.split('.')[0]) || /\.(js|css|svg|png|json|html)$/.test(key)) continue;
    used.add(key);
    if (!exists(key)) errors.push(`${rel(file)}: key “${key}” is missing in ui/locales/en.json`);
  }
  // Literal calls are checked even if no key with this prefix exists yet
  for (const m of source.matchAll(/\btn?\(\s*'([a-z]+(?:\.[A-Za-z0-9_]+)+)'/g)) {
    if (!prefixes.has(m[1].split('.')[0]) && !exists(m[1])) errors.push(`${rel(file)}: key “${m[1]}” is missing in ui/locales/en.json`);
  }
  // Keys built at runtime: t(`theme.${id}`), t(`voice.noise_${v}`) – all keys with this prefix count as used
  for (const m of source.matchAll(/`([a-z]+\.[A-Za-z0-9_.]*)\$\{/g)) dynamicPrefixes.add(m[1]);
}
for (const file of [...walk(path.join(root, 'crates'), ['.rs']), ...walk(path.join(root, 'src-tauri/src'), ['.rs'])]) {
  const source = fs.readFileSync(file, 'utf8');
  // Every literal counts: tr("core.a.b"), tr(if x { "core.a.b" } else { "core.a.c" }), …
  for (const m of source.matchAll(/"(core\.[A-Za-z0-9_.-]+)"/g)) {
    used.add(m[1]);
    if (!(m[1] in en) && !/^core\.(does-not-exist|empty)$/.test(m[1])) errors.push(`${rel(file)}: key “${m[1]}” is missing in ui/locales/en.json`);
  }
}
const isPluralForm = (k) => PLURAL.test(k) && `${k.replace(PLURAL, '')}.other` in en;
const unused = enKeys.filter((k) => !used.has(k) && !(isPluralForm(k) && used.has(k.replace(PLURAL, ''))) && ![...dynamicPrefixes].some((p) => k.startsWith(p)));
if (unused.length) notes.push(`ui/locales/en.json: possibly unused keys: ${unused.join(', ')}`);

// ------------------------------------------------------- Website (site/i18n)

const siteDir = path.join(root, 'site/i18n');
if (fs.existsSync(siteDir)) checkSet(siteDir, languages, { optionalFiles: true });

// ----------------------------------------------------------------- Result

for (const note of notes) console.log(`note: ${note}`);
for (const error of errors) console.error(`error: ${error}`);
console.log(errors.length ? `\n${errors.length} error(s).` : `\nTranslations OK (${languages.length} languages, ${enKeys.length} texts).`);
process.exit(errors.length ? 1 : 0);
