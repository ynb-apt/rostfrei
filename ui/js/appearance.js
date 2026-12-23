// Aussehen: Designs, Farben, Hintergrund, Schrift, Avatare und eigenes CSS.
// Alles wird als CSS-Variablen per CSSOM gesetzt (erlaubt unter der strikten
// CSP); Bilder und Schriften kommen aus dem lokalen Speicher (assets.js).

import { getAsset, putAsset, deleteAsset, assetBlob } from './assets.js';
import { t, formatNumber } from './i18n.js';
import { THEMES } from './themes.js';

// ------------------------------------------------------------------ Vorlagen

/** Muss zu tools/icon-variants.py und src-tauri/src/app_icon.rs passen. Namen: icon.<id>. */
export const ICON_VARIANTS = ['rost', 'wald', 'ozean', 'lavendel', 'kirsche', 'gold', 'nacht', 'hell'];

const SYSTEM_FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", Ubuntu, Cantarell, sans-serif';
const FONT_STACKS = {
  system: SYSTEM_FONT,
  serif: '"Noto Serif", "Source Serif 4", "DejaVu Serif", Georgia, Cambria, "Times New Roman", serif',
  mono: 'ui-monospace, "JetBrains Mono", "Cascadia Code", "Fira Code", "DejaVu Sans Mono", Menlo, Consolas, monospace',
  readable: '"Atkinson Hyperlegible Next", "Atkinson Hyperlegible", Verdana, "DejaVu Sans", "Noto Sans", Tahoma, sans-serif',
  rounded: 'Nunito, "Varela Round", Quicksand, Comfortaa, "Arial Rounded MT Bold", ui-rounded, ' + SYSTEM_FONT,
};

/** Namen: font.<id> in den Sprachdateien. */
export const FONT_CHOICES = ['system', 'serif', 'mono', 'readable', 'rounded', 'installed', 'file'];

const CUSTOM_FONT = 'Rostfrei Eigene Schrift';
/** Längstes CSS in Zeichen, wie in commands.rs */
export const MAX_CSS = 100000;

export const APPEARANCE_DEFAULTS = {
  theme: 'dark', accent: '#e8590c', themeAuto: false,
  themeLight: 'light', accentLight: '#e8590c', themeDark: 'dark', accentDark: '#e8590c',
  background: 'none', backgroundDim: 0.35, backgroundBlur: 0, panelOpacity: 0.6,
  fontFamily: 'system', fontName: '', fontScale: 1, compact: false, avatarShape: 'round', customCss: '',
};

// -------------------------------------------------------------------- Farben

const HEX = /^#[0-9a-f]{6}$/i;
const hexOr = (value, fallback) => (HEX.test(value || '') ? value.toLowerCase() : fallback);
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const num = (v, fallback) => (Number.isFinite(Number(v)) && v !== '' && v != null ? Number(v) : fallback);

function rgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex(c) {
  return `#${c.map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('')}`;
}

function mix(a, b, t) {
  const x = rgb(a);
  const y = rgb(b);
  return toHex(x.map((v, i) => v + (y[i] - v) * t));
}

export function luminance(hex) {
  const [r, g, b] = rgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Schriftfarbe auf der Akzentfarbe: Weiß, solange der Kontrast für fette Schrift reicht. */
export function contrastText(hex) {
  return 1.05 / (luminance(hex) + 0.05) >= 3 ? '#fff' : '#141211';
}

/** Farbpalette aus Grund- und Textfarbe; die Farben für Quelltext stehen für dunkle Designs in app.css. */
function makePalette(base, text, light) {
  if (light) {
    return {
      '--bg-0': mix(base, '#000000', 0.085), '--bg-1': mix(base, '#000000', 0.04), '--bg-2': base,
      '--bg-3': mix(base, '#000000', 0.065), '--bg-4': mix(base, '#000000', 0.11), '--line': mix(base, '#000000', 0.135),
      '--text': text, '--text-2': mix(text, base, 0.3), '--text-3': mix(text, base, 0.5),
      '--danger': '#d1242f', '--ok': '#1a7f37', '--warn': '#9a6700', '--role-max': '.53',
      '--code-bg': mix(base, '#000000', 0.04), '--shadow': '0 8px 30px rgba(0, 0, 0, .16)',
      '--hl-s': '#2f7d43', '--hl-n': '#a35a12', '--hl-k': '#7b47b5', '--hl-a': '#8a640c', '--hl-f': '#2a6fb0', '--hl-t': '#1d7a74',
    };
  }
  return {
    '--bg-0': mix(base, '#000000', 0.42), '--bg-1': mix(base, '#000000', 0.2), '--bg-2': base,
    '--bg-3': mix(base, '#ffffff', 0.045), '--bg-4': mix(base, '#ffffff', 0.09), '--line': mix(base, '#ffffff', 0.11),
    '--text': text, '--text-2': mix(text, base, 0.28), '--text-3': mix(text, base, 0.48),
    '--danger': '#f2555a', '--ok': '#3fb950', '--warn': '#e3b341',
    '--code-bg': mix(base, '#000000', 0.3), '--shadow': '0 8px 30px rgba(0, 0, 0, .45)',
  };
}

// ------------------------------------------------------------------- Designs

/** Was ein Design neben Grund-, Text- und Akzentfarbe festlegen kann (CSS-Variablen ohne `--`). */
const SURFACES = ['bg-0', 'bg-1', 'bg-3', 'bg-4', 'line', 'code-bg'];
const COLORS = [...SURFACES, 'text-2', 'text-3', 'danger', 'ok', 'warn', 'hl-s', 'hl-n', 'hl-k', 'hl-a', 'hl-f', 'hl-t'];

const FALLBACK = { base: '#1f2430', text: '#e6e9ef', accent: '#e8590c' };

/** Eigene Designs sind an `own` zu erkennen; ihre Akzentfarbe gehört zum Design. */
export const ownThemes = (s) => (Array.isArray(s.designs) ? s.designs : []).map((d) => ({ ...d, own: true }));
export const themeName = (d) => d.name || t(`theme.${d.own ? 'custom' : d.id}`);
export const isLight = (d) => luminance(hexOr(d.base, FALLBACK.base)) > 0.4;

function themeVars(d) {
  const vars = makePalette(hexOr(d.base, FALLBACK.base), hexOr(d.text, FALLBACK.text), isLight(d));
  for (const [name, color] of Object.entries(cleanColors(d.colors))) {
    vars[`--${name}`] = color;
    if (name === 'danger' || name === 'ok') vars[`--${name}-contrast`] = contrastText(color);
  }
  return vars;
}

function cleanColors(colors) {
  const out = {};
  for (const name of COLORS) if (colors && HEX.test(colors[name] || '')) out[name] = colors[name].toLowerCase();
  return out;
}

/** Farben für die kleine Vorschau eines Designs: [Leiste, Kanalliste, Chat, Text]. */
export function themePreview(d) {
  const vars = themeVars(d);
  return ['--bg-0', '--bg-1', '--bg-2', '--text'].map((name) => vars[name]);
}

// Hell und dunkel: Mit `themeAuto` gelten themeLight/accentLight und themeDark/accentDark,
// sonst theme/accent. `slot` ist die Endung dieser Schlüssel.

const darkQuery = matchMedia('(prefers-color-scheme: dark)');
let darkSystem = null; // Android: Antwort des Systems, siehe main.js

export const systemDark = () => (darkSystem === null ? darkQuery.matches : darkSystem);

/** Ruft `onChange` auf, wenn das System zwischen Hell und Dunkel wechselt. */
export function watchSystem(onChange) {
  darkQuery.addEventListener('change', onChange);
}

export function setSystemDark(dark) {
  darkSystem = dark;
}

const activeSlot = (s) => (!s.themeAuto ? '' : systemDark() ? 'Dark' : 'Light');

/** Das Design, das gerade gilt: { design, accent, slot }. */
export function currentTheme(s, slot = activeSlot(s)) {
  const id = s[`theme${slot}`];
  const design = [...THEMES, ...ownThemes(s)].find((d) => d.id === id) || THEMES.find((d) => d.id === (slot === 'Light' ? 'light' : 'dark'));
  return { design, accent: hexOr(design.own ? design.accent : s[`accent${slot}`], hexOr(design.accent, FALLBACK.accent)), slot };
}

// Die folgenden Funktionen liefern die geänderten Einstellungen.

/** Design wählen; beim automatischen Wechsel ersetzt ein helles das helle und ein dunkles das dunkle. */
export function pickTheme(s, design) {
  const slot = !s.themeAuto ? '' : isLight(design) ? 'Light' : 'Dark';
  return { [`theme${slot}`]: design.id, [`accent${slot}`]: design.accent };
}

/** Fest oder automatisch: Was gerade zu sehen ist, bleibt; dazu kommt das passende Gegenstück. */
export function setThemeAuto(s, on) {
  const { design, accent } = currentTheme(s);
  if (!on) return { themeAuto: false, theme: design.id, accent };
  const [slot, other] = isLight(design) ? ['Light', 'Dark'] : ['Dark', 'Light'];
  const patch = { themeAuto: true, [`theme${slot}`]: design.id, [`accent${slot}`]: accent };
  if (s[`theme${slot}`] !== design.id) {
    const pair = THEMES.find((d) => d.id === (design.pair || other.toLowerCase()));
    Object.assign(patch, { [`theme${other}`]: pair.id, [`accent${other}`]: pair.accent });
  }
  return patch;
}

export function changeAccent(s, accent) {
  const { design, slot } = currentTheme(s);
  return design.own ? changeOwn(s, design.id, { accent }) : { [`accent${slot}`]: accent };
}

/** Neues eigenes Design hinzufügen und wählen. */
export function addOwn(s, { name, base, text, accent, colors, css = '' }) {
  const design = { id: `own-${Math.random().toString(36).slice(2, 10)}`, name, base, text, accent, colors: { ...colors }, css };
  return { designs: [...(s.designs || []), design], ...pickTheme(s, design) };
}

/** Eigenes Design ändern. Von Grund- und Textfarbe abgeleitete Farben werden dabei neu berechnet. */
export function changeOwn(s, id, patch) {
  return {
    designs: s.designs.map((d) => {
      if (d.id !== id) return d;
      const next = { ...d, ...patch, colors: { ...d.colors } };
      const stale = isLight(next) !== isLight(d) ? COLORS : [...(patch.base ? SURFACES : []), ...(patch.text ? ['text-2', 'text-3'] : [])];
      for (const name of stale) delete next.colors[name];
      return next;
    }),
  };
}

export function removeOwn(s, id) {
  const patch = { designs: s.designs.filter((d) => d.id !== id) };
  for (const slot of ['', 'Light', 'Dark']) {
    if (s[`theme${slot}`] !== id) continue;
    const next = THEMES.find((d) => d.id === (slot === 'Light' ? 'light' : 'dark'));
    Object.assign(patch, { [`theme${slot}`]: next.id, [`accent${slot}`]: next.accent });
  }
  return patch;
}

// --------------------------------------------------------------------- Schrift

export const cleanFontName = (name) => String(name || '').replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 80);

function fontStack(s) {
  if (s.fontFamily === 'installed') {
    const name = cleanFontName(s.fontName);
    return name ? `"${name}", ${SYSTEM_FONT}` : SYSTEM_FONT;
  }
  if (s.fontFamily === 'file') return `"${CUSTOM_FONT}", ${SYSTEM_FONT}`;
  return FONT_STACKS[s.fontFamily] || SYSTEM_FONT;
}

let fontFace = null;
let fontRequested = false;

async function useFontData(buffer) {
  const face = new FontFace(CUSTOM_FONT, buffer);
  await face.load();
  if (fontFace) document.fonts.delete(fontFace);
  document.fonts.add(face);
  fontFace = face;
}

function loadStoredFont() {
  if (fontRequested) return;
  fontRequested = true;
  getAsset('font')
    .then((asset) => asset && useFontData(asset.data))
    .catch((err) => console.warn('Gespeicherte Schrift nicht lesbar:', err));
}

/** Schriftdatei übernehmen (TTF, OTF, WOFF, WOFF2) und lokal speichern. */
export async function setFontFile(file) {
  if (file.size > 15 * 1024 * 1024) throw new Error(t('error.fontTooLarge'));
  try {
    await useFontData(await file.arrayBuffer());
  } catch {
    throw new Error(t('error.fontInvalid'));
  }
  fontRequested = true;
  await putAsset('font', file, file.name);
}

// ------------------------------------------------------------------ Hintergrund

let backgroundUrl = null;
let backgroundLoad = null;

function showBackground(blob) {
  if (backgroundUrl) URL.revokeObjectURL(backgroundUrl);
  backgroundUrl = blob ? URL.createObjectURL(blob) : null;
  lookStyle().setProperty('--app-image', backgroundUrl ? `url("${backgroundUrl}")` : 'none');
}

/** Gespeichertes Hintergrundbild einmalig laden (Promise, auch für die Einstellungen). */
export function loadBackground() {
  if (!backgroundLoad) {
    backgroundLoad = getAsset('background').then((asset) => { if (asset) showBackground(assetBlob(asset)); });
  }
  return backgroundLoad;
}

/** Adresse des aktuellen Hintergrundbilds (für die Vorschau), sonst null. */
export const backgroundImageUrl = () => backgroundUrl;

/** Bild verkleinern (höchstens 2560 px), lokal speichern und anzeigen. */
export async function setBackgroundImage(file) {
  const canvas = await drawImage(file, 2560, 2560, 'fit');
  const blob = await canvasBlob(canvas, 'image/jpeg', 0.86);
  await putAsset('background', blob, file.name);
  backgroundLoad = Promise.resolve();
  showBackground(blob);
}

export async function removeBackgroundImage() {
  await deleteAsset('background');
  backgroundLoad = Promise.resolve();
  showBackground(null);
}

// ---------------------------------------------------------------------- Bilder

async function decodeImage(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return { source: bitmap, width: bitmap.width, height: bitmap.height, done: () => bitmap.close() };
    } catch {
      /* z. B. SVG: über <img> versuchen */
    }
  }
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
  } catch {
    URL.revokeObjectURL(url);
    throw new Error(t('error.imageUnreadable'));
  }
  return { source: img, width: img.naturalWidth, height: img.naturalHeight, done: () => URL.revokeObjectURL(url) };
}

/** `fit`: verkleinern, Seitenverhältnis bleibt; `cover`: auf w × h zuschneiden. */
async function drawImage(file, w, h, mode) {
  const img = await decodeImage(file);
  try {
    if (!img.width || !img.height) throw new Error(t('error.imageEmpty'));
    let tw = w;
    let th = h;
    if (mode === 'fit') {
      const scale = Math.min(1, w / img.width, h / img.height);
      tw = Math.max(1, Math.round(img.width * scale));
      th = Math.max(1, Math.round(img.height * scale));
    }
    const canvas = document.createElement('canvas');
    canvas.width = tw;
    canvas.height = th;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    if (mode === 'cover') {
      const scale = Math.max(tw / img.width, th / img.height);
      const sw = tw / scale;
      const sh = th / scale;
      ctx.drawImage(img.source, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, 0, 0, tw, th);
    } else {
      ctx.drawImage(img.source, 0, 0, tw, th);
    }
    return canvas;
  } finally {
    img.done();
  }
}

function canvasBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error(t('error.imageConvert')))), type, quality);
  });
}

/** Quadratisches PNG (512 px) für ein eigenes App-Icon. */
export async function iconFromFile(file) {
  return canvasBlob(await drawImage(file, 512, 512, 'cover'), 'image/png');
}

// ------------------------------------------------------------ Stylesheets

// Reihenfolge: Variablen des Designs, CSS des Designs, eigenes CSS – so kann eigenes CSS alles überschreiben.
const sheets = { look: null, design: null, user: null };

function sheet(name) {
  if (!sheets[name]) {
    if (!('adoptedStyleSheets' in document) || typeof CSSStyleSheet.prototype.replaceSync !== 'function') return null;
    sheets[name] = new CSSStyleSheet();
    document.adoptedStyleSheets = Object.values(sheets).filter(Boolean);
  }
  return sheets[name];
}

/**
 * Ziel für die Design-Variablen: eine eigene `:root`-Regel. Gesetzt wird über CSSOM
 * (setProperty), damit Werte keine Regeln einschleusen können.
 */
function lookStyle() {
  const look = sheet('look');
  if (!look) return document.documentElement.style;
  if (!look.cssRules.length) look.replaceSync(':root {}');
  return look.cssRules[0].style;
}

function applyCss(name, css) {
  const text = typeof css === 'string' ? css.slice(0, MAX_CSS) : '';
  if (!text && !sheets[name]) return;
  const target = sheet(name);
  if (!target) {
    console.warn('Eigenes CSS wird von dieser WebView nicht unterstützt.');
    return;
  }
  try {
    target.replaceSync(text);
  } catch (err) {
    console.warn('Eigenes CSS fehlerhaft:', err);
  }
}

// ------------------------------------------------------------------ Anwenden

/** Berechnet alles, was sich synchron setzen lässt (auch für den Schnellstart). */
function computeLook(s, slot) {
  const { design, accent } = currentTheme(s, slot);
  const light = isLight(design);
  const vars = themeVars(design);
  vars['--accent'] = accent;
  vars['--accent-contrast'] = contrastText(accent);
  vars['--font-scale'] = String(clamp(num(s.fontScale, 1), 0.8, 1.4));
  vars['--font'] = fontStack(s);
  vars['--avatar-radius'] = { rounded: '30%', square: '6px' }[s.avatarShape] || '50%';
  const bg = ['gradient', 'image'].includes(s.background) ? s.background : null;
  if (bg) {
    vars['--panel'] = `${Math.round(clamp(num(s.panelOpacity, 0.6), 0, 1) * 100)}%`;
    vars['--bg-dim'] = String(clamp(num(s.backgroundDim, 0.35), 0, 0.9));
    const blur = Math.round(clamp(num(s.backgroundBlur, 0), 0, 30));
    vars['--bg-blur'] = `${blur}px`;
    // Filter nur bei Bedarf: spart Rechenzeit beim Zeichnen
    vars['--bg-filter'] = blur > 0 ? `blur(${blur}px)` : 'none';
    vars['--dim-rgb'] = light ? '255 255 255' : '0 0 0';
  }
  const logo = ICON_VARIANTS.includes(s.appIcon) ? `img/icons/${s.appIcon}.svg` : 'img/logo.svg';
  const scheme = light ? 'light' : 'dark';
  return { theme: design.id === 'amoled' ? 'amoled' : scheme, scheme, vars, bg, compact: !!s.compact, logo };
}

let appliedVars = [];
let logo = 'img/logo.svg';

/** Logo in der Oberfläche, passend zum gewählten App-Icon. */
export const logoUrl = () => logo;

function applyLook(look) {
  const de = document.documentElement;
  de.dataset.theme = look.theme;
  de.style.colorScheme = look.scheme;
  const style = lookStyle();
  for (const key of appliedVars) if (!(key in look.vars)) style.removeProperty(key);
  for (const [key, value] of Object.entries(look.vars)) style.setProperty(key, value);
  appliedVars = Object.keys(look.vars);
  de.style.removeProperty('--bg-2'); // aus early.js
  if (look.bg) de.dataset.bg = look.bg;
  else delete de.dataset.bg;
  document.body.classList.toggle('compact', look.compact);
  if (look.logo && look.logo !== logo) {
    logo = look.logo;
    for (const img of document.querySelectorAll('img.app-logo')) img.src = logo;
  }
}

const CACHE_KEY = 'rf.look';

/** Vor dem ersten Zeichnen: zuletzt verwendetes Aussehen ohne Wartezeit setzen. */
export function applyCachedLook() {
  try {
    const cache = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    const look = cache && cache.auto ? cache[systemDark() ? 'dark' : 'light'] : cache;
    if (look && look.vars) applyLook(look);
  } catch {
    /* kein oder kaputter Zwischenspeicher */
  }
}

/** Wendet alles an; liefert die Farben des äußersten Randes und des Chats und ob das Design hell ist. */
export function applyAppearance(s) {
  const look = computeLook(s);
  applyLook(look);
  const cache = s.themeAuto ? { auto: true, light: computeLook(s, 'Light'), dark: computeLook(s, 'Dark') } : look;
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    /* Speicher voll */
  }
  applyCss('design', currentTheme(s).design.css);
  applyCss('user', s.customCss);
  if (look.bg === 'image') loadBackground();
  if (s.fontFamily === 'file') loadStoredFont();
  return { rail: look.vars['--bg-0'], chat: look.vars['--bg-2'], light: look.scheme === 'light' };
}

/** Einstellungen, mit denen der Rust-Kern das Fenster beim nächsten Start gleich passend färbt. */
export function startColors(s) {
  const base = (slot) => themeVars(currentTheme(s, s.themeAuto ? slot : '').design)['--bg-2'];
  return { startLight: base('Light'), startDark: base('Dark') };
}

// ------------------------------------------------------- Teilen (Export/Import)

// Beschrieben in docs/anpassen.md. `theme`, `customBase` und `customText` heißen so,
// damit auch Rostfrei bis 1.0 die Dateien lesen kann.

/** Übriges Aussehen; beim Importieren nur auf Wunsch übernommen. */
const LOOK_KEYS = {
  background: 'string', backgroundDim: 'number', backgroundBlur: 'number', panelOpacity: 'number',
  fontFamily: 'string', fontName: 'string', fontScale: 'number', compact: 'boolean', avatarShape: 'string',
};

/** Name ohne Steuer- und Richtungszeichen, höchstens 40 Zeichen. */
export const cleanName = (name) => [...String(name || '').replace(/[\p{Cc}\p{Zl}\p{Zp}\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu, '').trim()].slice(0, 40).join('').trim();

/** Design als Text zum Weitergeben – ohne Bilder und Schriftdateien; `css`: weiteres CSS dazu. */
export function exportDesign(d, s, css = '') {
  const out = {
    format: 'rostfrei-design', version: 2, name: themeName(d), theme: 'custom',
    customBase: d.base, customText: d.text, accent: d.accent,
  };
  if (Object.keys(d.colors || {}).length) out.colors = d.colors;
  const styles = [d.css, css].filter((text) => text && text.trim()).join('\n\n');
  if (styles) out.customCss = styles;
  for (const key of Object.keys(LOOK_KEYS)) out[key] = s[key];
  if (out.background === 'image') out.background = 'gradient';
  if (out.fontFamily === 'file') Object.assign(out, { fontFamily: 'system', fontName: '' });
  return JSON.stringify(out, null, 2);
}

/** Liest ein Design; liefert { design, look } nur mit bekannten, geprüften Werten. */
export function importDesign(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(t('error.designNotJson'));
  }
  if (!data || data.format !== 'rostfrei-design') throw new Error(t('error.designWrongFormat'));
  // Bis 1.0 stand in `theme` auch der Name eines eingebauten Designs
  const from = THEMES.find((d) => d.id === data.theme) || { base: data.customBase, text: data.customText, colors: data.colors };
  if (!HEX.test(from.base || '') || !HEX.test(from.text || '')) throw new Error(t('error.designWrongFormat'));
  const css = typeof data.customCss === 'string' ? data.customCss.trim() : '';
  if (css.length > MAX_CSS) throw new Error(t('settings.css.tooLong', { max: formatNumber(MAX_CSS) }));
  const look = {};
  for (const [key, type] of Object.entries(LOOK_KEYS)) if (typeof data[key] === type) look[key] = data[key];
  if (look.background === 'image') delete look.background;
  if (look.fontFamily === 'file') delete look.fontFamily;
  return {
    design: {
      name: cleanName(data.name) || (from.id ? themeName(from) : t('theme.custom')),
      base: from.base.toLowerCase(), text: from.text.toLowerCase(), accent: hexOr(data.accent, from.accent || FALLBACK.accent),
      colors: cleanColors(from.colors), css,
    },
    look,
  };
}
