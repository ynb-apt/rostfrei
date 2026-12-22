// Tastenkürzel am Computer: eine Liste für Auswertung und Übersicht (Strg+/).

import { h } from '../util.js';
import { t } from '../i18n.js';
import { modal } from './overlay.js';

/**
 * [Kennung, Beschriftung, Kürzel …]; bei Paaren steht das zweite für „weiter“.
 * Ohne Kennung ist es nur Anzeige: Das wertet das Eingabefeld bzw. voice.js aus.
 */
const GROUPS = [
  ['shortcuts.group.go', [
    ['switcher', 'switcher.title', 'Ctrl+K'],
    ['channel', 'shortcuts.channel', 'Alt+ArrowUp', 'Alt+ArrowDown'],
    ['unread', 'shortcuts.unread', 'Alt+Shift+ArrowUp', 'Alt+Shift+ArrowDown'],
    ['server', 'shortcuts.server', 'Ctrl+Alt+ArrowUp', 'Ctrl+Alt+ArrowDown'],
    ['inbox', 'inbox.title', 'Ctrl+I'],
    ['settings', 'settings.title', 'Ctrl+,'],
    ['help', 'shortcuts.help', 'Ctrl+/'],
  ]],
  ['shortcuts.group.chat', [
    ['search', 'search.title', 'Ctrl+F'],
    ['pins', 'pins.title', 'Ctrl+P'],
    ['members', 'members.toggle', 'Ctrl+U'],
    ['emoji', 'chat.emoji', 'Ctrl+E'],
    ['upload', 'chat.attach', 'Ctrl+Shift+U'],
    ['read', 'notify.markRead', 'Escape'],
    ['readServer', 'shortcuts.readServer', 'Shift+Escape'],
  ]],
  ['shortcuts.group.write', [
    [null, 'shortcuts.edit', 'ArrowUp'],
    [null, 'shortcuts.newline', 'Shift+Enter'],
    [null, 'shortcuts.bold', 'Ctrl+B'],
    [null, 'shortcuts.italic', 'Ctrl+I'],
    [null, 'shortcuts.underline', 'Ctrl+U'],
  ]],
  ['settings.tab.voice', [
    [null, 'voice.mute', 'Ctrl+Shift+M'],
    [null, 'voice.deafen', 'Ctrl+Shift+D'],
    ['answer', 'voice.accept', 'Ctrl+Enter'],
  ]],
];

/** Kürzel, die ohne Wirkung dem Browser überlassen bleiben */
const SOFT = new Set(['read', 'readServer', 'answer']);

const ACTIONS = new Map([['F1', { id: 'help', step: 0 }]]);
for (const [, rows] of GROUPS) {
  for (const [id, , ...keys] of rows) if (id) keys.forEach((k, i) => ACTIONS.set(k, { id, step: keys.length > 1 ? (i ? 1 : -1) : 0 }));
}

function combo(e) {
  let key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
  // „/“ liegt je nach Tastatur auf Umschalt+7
  const shift = e.shiftKey && key !== '/';
  if (key === ' ') key = 'Space';
  return [e.ctrlKey || e.metaKey ? 'Ctrl' : '', e.altKey ? 'Alt' : '', shift ? 'Shift' : '', key].filter(Boolean).join('+');
}

/** actions: { [Kennung]: (step) => … }, ready(): läuft die Oberfläche? */
export function initShortcuts({ ready, actions }) {
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.isComposing || !e.key || !ready()) return;
    const hit = ACTIONS.get(combo(e));
    if (!hit || !actions[hit.id]) return;
    // Über offenen Fenstern gelten nur Kürzel, die selbst eins öffnen oder annehmen
    const covered = document.getElementById('overlay-root').childElementCount > 0;
    if (covered && !['switcher', 'answer'].includes(hit.id)) return;
    if (e.repeat && !hit.step) return;
    if (actions[hit.id](hit.step) !== false || !SOFT.has(hit.id)) e.preventDefault();
  });
}

const NAMES = { Ctrl: 'shortcuts.key.ctrl', Shift: 'shortcuts.key.shift', Escape: 'shortcuts.key.escape', Enter: 'shortcuts.key.enter' };
const SIGNS = { ArrowUp: '↑', ArrowDown: '↓' };
const keyNames = (text) => text.split('+').map((k) => h('kbd', { text: NAMES[k] ? t(NAMES[k]) : SIGNS[k] || k }));

export function shortcutsDialog() {
  modal({
    title: t('shortcuts.title'),
    wide: true,
    body: h('div.shortcuts', null, GROUPS.map(([title, rows]) => h('section', null, h('h3', { text: t(title) }),
      h('dl', null, rows.map(([, label, ...keys]) => h('div', null, h('dt', { text: t(label) }),
        h('dd', null, keys.map((k) => h('span', null, keyNames(k)))))))))),
  });
}
