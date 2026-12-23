#!/usr/bin/env node
// Builds the website (GitHub Pages) into _site/:
//   - one page per language from site/index.html and site/i18n/<code>.json
//     (English at the root, the others under /<code>/),
//   - the browser demo under /demo/ (the app interface from ui/ with made-up sample data),
//   - sitemap.xml.
// No dependencies; Node.js 18 or newer.
//
// Usage: node tools/build-site.mjs [output directory]   (default: _site)
// Preview: python3 -m http.server 8080 -d _site   →   http://localhost:8080

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.argv[2] || path.join(root, '_site'));
const SITE_URL = 'https://ynb-apt.github.io/rostfrei/';
const REPO = 'https://github.com/ynb-apt/rostfrei';
// Themes with a screenshot; their names and the total number come from the app
const PICKS = [
  'dark', 'light', 'amoled', 'forest', 'midnight', 'fjord', 'lavender', 'sepia',
  'mocha', 'latte', 'dracula', 'nord', 'gruvbox', 'tokyo-night', 'rose-pine', 'everforest',
];
const { THEMES } = await import(`data:text/javascript,${encodeURIComponent(fs.readFileSync(path.join(root, 'ui/js/themes.js'), 'utf8'))}`);

const readJson = (file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const exists = (file) => fs.existsSync(path.join(root, file));
const esc = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fill = (text, params = {}) => text.replace(/\{(\w+)\}/g, (m, name) => (name in params ? params[name] : m));

// Languages and their native names come from the app (ui/js/i18n.js)
const i18nSource = fs.readFileSync(path.join(root, 'ui/js/i18n.js'), 'utf8');
const start = i18nSource.indexOf('export const LANGUAGES');
const LANGUAGES = [...i18nSource.slice(start, i18nSource.indexOf('];', start)).matchAll(/\[\s*'([A-Za-z-]+)',\s*'([^']+)'\s*\]/g)]
  .map((m) => ({ code: m[1], name: m[2] }))
  .filter(({ code }) => exists(`site/i18n/${code}.json`));
const dirOf = (code) => (code === 'en' ? '' : `${code.toLowerCase()}/`);

const english = readJson('site/i18n/en.json');
const appEnglish = readJson('ui/locales/en.json');
const template = fs.readFileSync(path.join(root, 'site/index.html'), 'utf8').replace(/<!--[\s\S]*?-->\n/, '');

const svg = (body, box = 24) => `<svg viewBox="0 0 ${box} ${box}" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const ICONS = {
  globe: svg('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z"/>'),
  chevron: svg('<path d="M6 9l6 6 6-6"/>'),
  heart: svg('<path d="M12 20.5 4.4 13a4.9 4.9 0 0 1 7-7l.6.6.6-.6a4.9 4.9 0 0 1 7 7z"/>'),
  download: svg('<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14"/>'),
  play: svg('<circle cx="12" cy="12" r="9"/><path d="M10 8.6v6.8l5.4-3.4z"/>'),
  monitor: svg('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8.5 20h7M12 16v4"/>'),
  phone: svg('<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18h2"/>'),
  shield: svg('<path d="M12 3 5 6v5.5c0 4.3 2.9 7.9 7 9.5 4.1-1.6 7-5.2 7-9.5V6z"/><path d="m9 12 2.2 2.2L15.5 10"/>'),
  bolt: svg('<path d="M13 2.5 5 13.5h6l-1 8 8-11h-6z"/>'),
  lock: svg('<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5v-3a4 4 0 0 1 8 0v3"/>'),
  palette: svg('<path d="M12 3a9 9 0 1 0 0 18c1.4 0 2-1 2-2 0-1.5-1.2-2-1.2-3.2 0-1 .8-1.8 1.8-1.8H17a4 4 0 0 0 4-4c0-3.9-4-7-9-7z"/><circle cx="7.5" cy="11" r="1.1"/><circle cx="10.5" cy="7.2" r="1.1"/><circle cx="15" cy="7.8" r="1.1"/>'),
  devices: svg('<rect x="2.5" y="4" width="14" height="10" rx="1.5"/><path d="M6 18h7"/><rect x="16" y="9" width="5.5" height="11" rx="1.5"/>'),
  code: svg('<path d="m8 7-5 5 5 5M16 7l5 5-5 5M13.5 4l-3 16"/>'),
  'eye-off': svg('<path d="M3 3l18 18"/><path d="M10.6 5.1Q11.3 5 12 5c5 0 8.5 4.5 9.5 7a13 13 0 0 1-2.6 3.6M6.4 6.4C4.4 7.7 3 9.8 2.5 12c1 2.5 4.5 7 9.5 7 1.8 0 3.4-.6 4.7-1.4"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>'),
  server: svg('<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>'),
  image: svg('<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="9.5" r="1.8"/><path d="m21 15.5-5-5L5 20"/>'),
  keyboard: svg('<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6.5 10h.01M10 10h.01M13.5 10h.01M17 10h.01M7.5 14h9"/>'),
  link: svg('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>'),
  layers: svg('<path d="m12 3 9 4.5-9 4.5-9-4.5z"/><path d="m3 12 9 4.5 9-4.5"/><path d="m3 16.5 9 4.5 9-4.5"/>'),
  key: svg('<circle cx="8" cy="15" r="4"/><path d="m10.8 12.2 8.7-8.7M16.5 6.5 19 9M14 9l2 2"/>'),
  info: svg('<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>'),
  translate: svg('<path d="M3.5 6h10M8.5 3.5V6M11.5 6c-.9 4-3.6 7-7.5 8.6M6 9.2c1.2 2.2 3 3.9 5.4 4.9M12 20.5l4.3-10.5 4.3 10.5M13.5 17h5.6"/>'),
  clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  sparkle: svg('<path d="M10 4.5 11.9 9.6 17 11.5l-5.1 1.9L10 18.5l-1.9-5.1L3 11.5l5.1-1.9zM18 3.5v4M16 5.5h4M18.5 16v4M16.5 18h4"/>'),
  star: svg('<path d="M12 3.8l2.5 5.2 5.7.8-4.1 4 1 5.7L12 16.8l-5.1 2.7 1-5.7-4.1-4 5.7-.8z"/>'),
  share: svg('<circle cx="17.5" cy="5.5" r="2.7"/><circle cx="6.5" cy="12" r="2.7"/><circle cx="17.5" cy="18.5" r="2.7"/><path d="m8.9 10.6 6.2-3.7M8.9 13.4l6.2 3.7"/>'),
  github: '<svg viewBox="0 0 16 16" width="24" height="24" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg>',
};

const problems = [];

function page({ code, name }) {
  const dict = readJson(`site/i18n/${code}.json`);
  const app = exists(`ui/locales/${code}.json`) ? readJson(`ui/locales/${code}.json`) : {};
  const text = (key, params) => {
    const value = dict[key] || english[key];
    if (value === undefined) {
      problems.push(`site/index.html: unknown key “${key}” (missing in site/i18n/en.json)`);
      return key;
    }
    return fill(value, params);
  };
  const rootPath = code === 'en' ? '' : '../';
  const href = (c) => rootPath + dirOf(c) || './';
  const link = (lang, attrs = '') => `<a href="${href(lang.code)}" hreflang="${lang.code}" lang="${lang.code}" data-lang="${lang.code}"${lang.code === code ? ' aria-current="page"' : ''}${attrs}>${esc(lang.name)}</a>`;
  const shot = exists(`site/img/desktop-${code}.webp`) ? code : 'en';
  const themeShot = exists(`site/img/theme-dark-${code}.webp`) ? code : 'en';
  const themeName = (id) => THEMES.find((d) => d.id === id).name || app[`theme.${id}`] || appEnglish[`theme.${id}`];
  const themeAlt = (id) => esc(text('shot.theme', { theme: themeName(id) }));

  const special = {
    lang: code,
    isroot: code === 'en' ? '1' : '0',
    codes: LANGUAGES.map((l) => l.code).join(' '),
    root: rootPath,
    home: href(code),
    siteurl: SITE_URL,
    canonical: SITE_URL + dirOf(code),
    oglocale: code.replace('-', '_'),
    alternates: [...LANGUAGES.map((l) => `  <link rel="alternate" hreflang="${l.code}" href="${SITE_URL}${dirOf(l.code)}">`),
      `  <link rel="alternate" hreflang="x-default" href="${SITE_URL}">`].join('\n'),
    langname: esc(name),
    langmenu: LANGUAGES.map((l) => `<li>${link(l)}</li>`).join(''),
    langchips: LANGUAGES.map((l) => `<li>${link(l)}</li>`).join(''),
    shot,
    themeshot: themeShot,
    demo: `${rootPath}demo/?lang=${encodeURIComponent(code)}`,
    repo: REPO,
    buildlink: code === 'de' ? `${REPO}/blob/main/README.de.md#bauen` : `${REPO}#building`,
    themepicks: PICKS.map((id, i) => `<button type="button" role="radio" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-src="${rootPath}img/theme-${id}-${themeShot}.webp" data-alt="${themeAlt(id)}"><span class="sw sw-${id}"></span>${esc(themeName(id))}</button>`).join(''),
    themeimg: `<img src="${rootPath}img/theme-${PICKS[0]}-${themeShot}.webp" width="1100" height="690" alt="${themeAlt(PICKS[0])}" loading="lazy">`,
  };
  return template.replace(/\{\{(@?)([\w.:-]+)\}\}/g, (match, at, key) => {
    if (!at) return esc(text(key, { themes: THEMES.length }));
    if (key.startsWith('icon:')) {
      const icon = ICONS[key.slice(5)];
      if (!icon) problems.push(`site/index.html: unknown icon “${key.slice(5)}”`);
      return icon || '';
    }
    if (!(key in special)) problems.push(`site/index.html: unknown placeholder “{{@${key}}}”`);
    return special[key] ?? '';
  });
}

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(src, dst);
    else fs.copyFileSync(src, dst);
  }
}

// ------------------------------------------------------------------ Build
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

for (const lang of LANGUAGES) {
  const dir = path.join(out, dirOf(lang.code));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), page(lang));
}
for (const file of ['style.css', 'site.js']) fs.copyFileSync(path.join(root, 'site', file), path.join(out, file));
copyDir(path.join(root, 'site/img'), path.join(out, 'img'));
fs.copyFileSync(path.join(root, 'assets/icon.svg'), path.join(out, 'img/icon.svg'));

// Demo: the real interface with sample data – never connects to Discord, loads nothing from elsewhere
const demo = path.join(out, 'demo');
copyDir(path.join(root, 'ui'), demo);
const notes = Object.fromEntries(LANGUAGES.map(({ code }) => {
  const dict = readJson(`site/i18n/${code}.json`);
  return [code, [dict['demo.note'] || english['demo.note'], dict['demo.back'] || english['demo.back'], dirOf(code)]];
}));
fs.writeFileSync(path.join(demo, 'demo.js'), `// Hinweis-Leiste der Demo (von tools/build-site.mjs erzeugt)
(() => {
  const NOTES = ${JSON.stringify(notes)};
  const bar = document.createElement('div');
  bar.className = 'rf-demo';
  bar.setAttribute('role', 'note');
  const text = document.createElement('span');
  const back = document.createElement('a');
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '×';
  close.addEventListener('click', () => bar.remove());
  bar.append(text, back, close);
  const update = () => {
    const [note, label, dir] = NOTES[document.documentElement.lang] || NOTES.en;
    text.textContent = note;
    back.textContent = label;
    back.href = '../' + dir;
    close.setAttribute('aria-label', '✕');
  };
  new MutationObserver(update).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  update();
  document.addEventListener('DOMContentLoaded', () => document.body.append(bar));
})();
`);
fs.writeFileSync(path.join(demo, 'demo.css'), `.rf-demo {
  position: fixed; z-index: 2147483000; top: 8px; left: 50%; transform: translateX(-50%); width: max-content; max-width: calc(100vw - 16px);
  display: flex; align-items: center; gap: 10px; padding: 6px 6px 6px 14px; border-radius: 999px;
  background: rgba(20, 16, 14, .92); color: #f4efea; border: 1px solid rgba(247, 103, 7, .55); box-shadow: 0 8px 24px rgba(0, 0, 0, .45);
  font: 500 12.5px/1.35 system-ui, sans-serif; backdrop-filter: blur(8px);
}
.rf-demo a { color: #ff9a4d; font-weight: 700; white-space: nowrap; }
.rf-demo button { border: 0; background: rgba(255, 255, 255, .1); color: inherit; width: 24px; height: 24px; border-radius: 50%; cursor: pointer; font-size: 15px; line-height: 1; flex: none; }
/* Am Desktop mittig über dem Chat (neben Server- und Kanalliste) */
@media (min-width: 761px) { .rf-demo { left: calc(50% + 162px); max-width: calc(100vw - 340px); } }
@media (max-width: 600px) { .rf-demo { top: auto; bottom: calc(76px + env(safe-area-inset-bottom)); border-radius: 14px; } }
`);
const demoIndex = path.join(demo, 'index.html');
let html = fs.readFileSync(demoIndex, 'utf8');
const csp = "default-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'";
html = html
  .replace('<meta charset="utf-8">', `<meta charset="utf-8">\n  <meta http-equiv="Content-Security-Policy" content="${csp}">\n  <meta name="robots" content="noindex">`)
  .replace('</head>', '  <link rel="stylesheet" href="demo.css">\n  <script src="demo.js"></script>\n</head>');
if (!html.includes('demo.js') || !html.includes('Content-Security-Policy')) problems.push('demo: could not inject the note into ui/index.html');
fs.writeFileSync(demoIndex, html);

// Sitemap
fs.writeFileSync(path.join(out, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${LANGUAGES.map(({ code }) => `  <url>
    <loc>${SITE_URL}${dirOf(code)}</loc>
${LANGUAGES.map((l) => `    <xhtml:link rel="alternate" hreflang="${l.code}" href="${SITE_URL}${dirOf(l.code)}"/>`).join('\n')}
  </url>`).join('\n')}
</urlset>
`);

if (problems.length) {
  for (const problem of [...new Set(problems)]) console.error(`error: ${problem}`);
  process.exit(1);
}
console.log(`Website built in ${path.relative(process.cwd(), out) || '.'}: ${LANGUAGES.length} languages (${LANGUAGES.map((l) => l.code).join(', ')}) and the demo.`);
