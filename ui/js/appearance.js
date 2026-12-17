// Aussehen: Designs, Farben, Hintergrund, Schrift, Avatare und eigenes CSS.
// Alles wird als CSS-Variablen per CSSOM gesetzt (erlaubt unter der strikten
// CSP); Bilder und Schriften kommen aus dem lokalen Speicher (assets.js).

import { getAsset, putAsset, deleteAsset, assetBlob } from './assets.js';

// ------------------------------------------------------------------ Vorlagen

/** Eingebaute Designs: `builtin` = Farben stehen in app.css, sonst berechnet. */
export const THEMES = [
  { id: 'dark', name: 'Rost', builtin: true, accent: '#e8590c', preview: ['#131110', '#1a1716', '#211d1b', '#eee8e3'] },
  { id: 'light', name: 'Hell', builtin: true, light: true, accent: '#e8590c', preview: ['#e6e0da', '#f1ece7', '#fbf9f7', '#1f1a17'] },
  { id: 'amoled', name: 'AMOLED', builtin: true, accent: '#e8590c', preview: ['#000000', '#000000', '#000000', '#ece6e1'] },
  { id: 'forest', name: 'Wald', base: '#16231e', text: '#e1eee7', accent: '#2fb37f' },
  { id: 'midnight', name: 'Mitternacht', base: '#171b2d', text: '#e2e6f6', accent: '#5c7cfa' },
  { id: 'fjord', name: 'Fjord', base: '#272d38', text: '#e5e9f0', accent: '#81b8d0' },
  { id: 'lavender', name: 'Lavendel', base: '#201a2b', text: '#ece6f7', accent: '#b197fc' },
  { id: 'sepia', name: 'Sepia', base: '#f4ecdb', text: '#3b2f22', accent: '#b5621b', light: true },
  { id: 'custom', name: 'Eigenes' },
];

/** Muss zu tools/icon-variants.py und src-tauri/src/app_icon.rs passen. */
export const ICON_VARIANTS = [
  ['rost', 'Rost'], ['wald', 'Wald'], ['ozean', 'Ozean'], ['lavendel', 'Lavendel'],
  ['kirsche', 'Kirsche'], ['gold', 'Gold'], ['nacht', 'Nacht'], ['hell', 'Hell'],
];

const SYSTEM_FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", Ubuntu, Cantarell, sans-serif';
const FONT_STACKS = {
  system: SYSTEM_FONT,
  serif: '"Noto Serif", "Source Serif 4", "DejaVu Serif", Georgia, Cambria, "Times New Roman", serif',
  mono: 'ui-monospace, "JetBrains Mono", "Cascadia Code", "Fira Code", "DejaVu Sans Mono", Menlo, Consolas, monospace',
  readable: '"Atkinson Hyperlegible Next", "Atkinson Hyperlegible", Verdana, "DejaVu Sans", "Noto Sans", Tahoma, sans-serif',
  rounded: 'Nunito, "Varela Round", Quicksand, Comfortaa, "Arial Rounded MT Bold", ui-rounded, ' + SYSTEM_FONT,
};

export const FONT_CHOICES = [
  ['system', 'System'], ['serif', 'Serifen'], ['mono', 'Monospace'], ['readable', 'Gut lesbar'],
  ['rounded', 'Abgerundet'], ['installed', 'Installierte Schrift …'], ['file', 'Aus Datei …'],
];

const CUSTOM_FONT = 'Rostfrei Eigene Schrift';
const MAX_CSS = 100000;

export const APPEARANCE_DEFAULTS = {
  theme: 'dark', accent: '#e8590c', customBase: '#1f2430', customText: '#e6e9ef',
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

/** Vollständige Farbpalette aus Grund- und Textfarbe. */
function makePalette(base, text, light) {
  if (light) {
    return {
      '--bg-0': mix(base, '#000000', 0.085), '--bg-1': mix(base, '#000000', 0.04), '--bg-2': base,
      '--bg-3': mix(base, '#000000', 0.065), '--bg-4': mix(base, '#000000', 0.11), '--line': mix(base, '#000000', 0.135),
      '--text': text, '--text-2': mix(text, base, 0.3), '--text-3': mix(text, base, 0.5),
      '--danger': '#d1242f', '--ok': '#1a7f37', '--warn': '#9a6700',
      '--code-bg': mix(base, '#000000', 0.04), '--shadow': '0 8px 30px rgba(0, 0, 0, .16)',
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

function themeColors(t, s) {
  const custom = t.id === 'custom';
  const base = custom ? hexOr(s.customBase, APPEARANCE_DEFAULTS.customBase) : t.base;
  const text = custom ? hexOr(s.customText, APPEARANCE_DEFAULTS.customText) : t.text;
  const light = custom ? luminance(base) > 0.4 : !!t.light;
  return { base, text, light };
}

/** Farben für die kleine Vorschau eines Designs: [Leiste, Seitenleiste, Chat, Text], Akzent. */
export function themePreview(t, s) {
  if (t.builtin) return { colors: t.preview, accent: t.accent };
  const { base, text, light } = themeColors(t, s);
  const p = makePalette(base, text, light);
  return { colors: [p['--bg-0'], p['--bg-1'], p['--bg-2'], p['--text']], accent: t.accent || hexOr(s.accent, '#e8590c') };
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
  if (file.size > 15 * 1024 * 1024) throw new Error('Die Schriftdatei ist zu groß (höchstens 15 MB).');
  try {
    await useFontData(await file.arrayBuffer());
  } catch {
    throw new Error('Diese Datei ist keine lesbare Schrift (TTF, OTF, WOFF oder WOFF2).');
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
    throw new Error('Dieses Bild kann Rostfrei nicht lesen.');
  }
  return { source: img, width: img.naturalWidth, height: img.naturalHeight, done: () => URL.revokeObjectURL(url) };
}

/** `fit`: verkleinern, Seitenverhältnis bleibt; `cover`: auf w × h zuschneiden. */
async function drawImage(file, w, h, mode) {
  const img = await decodeImage(file);
  try {
    if (!img.width || !img.height) throw new Error('Dieses Bild ist leer.');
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
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Das Bild konnte nicht umgewandelt werden.'))), type, quality);
  });
}

/** Quadratisches PNG (512 px) für ein eigenes App-Icon. */
export async function iconFromFile(file) {
  return canvasBlob(await drawImage(file, 512, 512, 'cover'), 'image/png');
}

// ------------------------------------------------------------ Stylesheets

const canAdopt = () => 'adoptedStyleSheets' in document && typeof CSSStyleSheet.prototype.replaceSync === 'function';

let lookSheet = null;

/**
 * Ziel für die Design-Variablen: eine eigene `:root`-Regel, die nach app.css, aber vor dem
 * eigenen CSS liegt – so kann eigenes CSS jede Variable überschreiben. Gesetzt wird über
 * CSSOM (setProperty), damit Werte keine Regeln einschleusen können.
 */
function lookStyle() {
  if (!lookSheet) {
    if (!canAdopt()) return document.documentElement.style;
    lookSheet = new CSSStyleSheet();
    lookSheet.replaceSync(':root {}');
    document.adoptedStyleSheets = [lookSheet, ...document.adoptedStyleSheets];
  }
  return lookSheet.cssRules[0].style;
}

// --------------------------------------------------------------- Eigenes CSS

let userSheet = null;

function applyCustomCss(css) {
  const text = typeof css === 'string' ? css.slice(0, MAX_CSS) : '';
  if (!userSheet) {
    if (!text) return;
    if (!canAdopt()) {
      console.warn('Eigenes CSS wird von dieser WebView nicht unterstützt.');
      return;
    }
    userSheet = new CSSStyleSheet();
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, userSheet];
  }
  try {
    userSheet.replaceSync(text);
  } catch (err) {
    console.warn('Eigenes CSS fehlerhaft:', err);
  }
}

// ------------------------------------------------------------------ Anwenden

/** Berechnet alles, was sich synchron setzen lässt (auch für den Schnellstart). */
export function computeLook(s) {
  const t = THEMES.find((x) => x.id === s.theme) || THEMES[0];
  const vars = {};
  let light = !!t.light;
  let theme = t.id;
  if (!t.builtin) {
    const c = themeColors(t, s);
    light = c.light;
    theme = light ? 'light' : 'dark';
    Object.assign(vars, makePalette(c.base, c.text, light));
  }
  const accent = hexOr(s.accent, t.accent || '#e8590c');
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
  const logo = ICON_VARIANTS.some(([v]) => v === s.appIcon) ? `img/icons/${s.appIcon}.svg` : 'img/logo.svg';
  return { theme, scheme: light ? 'light' : 'dark', vars, bg, compact: !!s.compact, logo };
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
    const look = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    if (look && look.vars) applyLook(look);
  } catch {
    /* kein oder kaputter Zwischenspeicher */
  }
}

export function applyAppearance(s) {
  const look = computeLook(s);
  applyLook(look);
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(look));
  } catch {
    /* Speicher voll */
  }
  applyCustomCss(s.customCss);
  if (look.bg === 'image') loadBackground();
  if (s.fontFamily === 'file') loadStoredFont();
}

// ------------------------------------------------------- Teilen (Export/Import)

const DESIGN_KEYS = {
  theme: 'string', accent: 'string', customBase: 'string', customText: 'string', background: 'string',
  backgroundDim: 'number', backgroundBlur: 'number', panelOpacity: 'number', fontFamily: 'string',
  fontName: 'string', fontScale: 'number', compact: 'boolean', avatarShape: 'string', customCss: 'string',
};

/** Design als Text zum Weitergeben – ohne Bilder und Schriftdateien. */
export function exportDesign(s) {
  const out = { format: 'rostfrei-design', version: 1 };
  for (const key of Object.keys(DESIGN_KEYS)) out[key] = s[key];
  if (out.background === 'image') out.background = 'gradient';
  if (out.fontFamily === 'file') {
    out.fontFamily = 'system';
    out.fontName = '';
  }
  return JSON.stringify(out, null, 2);
}

/** Liest ein exportiertes Design; liefert nur bekannte Darstellungs-Einstellungen. */
export function importDesign(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('Das ist kein gültiges Design (kein JSON).');
  }
  if (!data || data.format !== 'rostfrei-design') throw new Error('Das ist kein Rostfrei-Design.');
  const out = {};
  for (const [key, type] of Object.entries(DESIGN_KEYS)) {
    if (typeof data[key] === type) out[key] = data[key];
  }
  if (out.background === 'image') delete out.background;
  if (out.fontFamily === 'file') delete out.fontFamily;
  if (typeof out.customCss === 'string' && out.customCss.length > MAX_CSS) delete out.customCss;
  return out;
}
