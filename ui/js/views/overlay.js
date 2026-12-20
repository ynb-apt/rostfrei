// Dialoge, Menüs, Bildansicht und Hinweise.

import { h, clear, isTouch, isNarrow } from '../util.js';
import { icon } from '../icons.js';
import { t } from '../i18n.js';

const root = () => document.getElementById('overlay-root');
let escHandlers = [];

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && escHandlers.length) {
    e.preventDefault();
    escHandlers[escHandlers.length - 1]();
  }
});

// Auf schmalen Bildschirmen (Android) bekommt jedes Overlay einen eigenen
// History-Eintrag: Die Zurück-Geste schließt dann das Overlay statt der App.
let skipPops = 0;
// Einträge geschlossener Overlays, die noch zurückgenommen werden. Öffnet direkt
// danach ein neues Overlay (Menü → Dialog), übernimmt es den Eintrag – sonst
// liefe das asynchrone history.back() erst nach dessen pushState und nähme ihm
// den Eintrag weg (ein späteres Zurück verließe dann die Seite).
let spare = 0;
let flushQueued = false;

function flushSpare() {
  flushQueued = false;
  if (spare <= 0) return;
  const n = spare;
  spare = 0;
  skipPops++; // history.go(-n) löst genau ein popstate aus
  history.go(-n);
}

function mount(el, onClose) {
  const tracked = isNarrow();
  if (tracked) {
    if (spare > 0) spare--;
    else history.pushState({ rf: 'overlay' }, '');
  }
  let closed = false;
  const close = (fromPop = false) => {
    if (closed) return;
    closed = true;
    el.remove();
    escHandlers = escHandlers.filter((f) => f !== close);
    if (tracked && fromPop !== true) {
      spare++;
      if (!flushQueued) {
        flushQueued = true;
        setTimeout(flushSpare, 0);
      }
    }
    if (onClose) onClose();
  };
  escHandlers.push(close);
  root().append(el);
  return close;
}

/** Für `popstate`: true, wenn das Ereignis zu einem Overlay gehörte. */
export function handlePopState() {
  if (skipPops > 0) {
    skipPops--;
    return true;
  }
  if (escHandlers.length) {
    escHandlers[escHandlers.length - 1](true);
    return true;
  }
  return false;
}

export function hasOverlay() {
  return escHandlers.length > 0;
}

export function closeTopOverlay() {
  if (escHandlers.length) escHandlers[escHandlers.length - 1]();
}

/** Modaler Dialog. `build(close)` liefert den Inhalt. */
export function modal({ title, wide = false, body, footer, onClose }) {
  let close;
  const card = h(`div.modal${wide ? '.wide' : ''}`, { role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div.modal-head', null,
      h('h2', { text: title }),
      h('button.icon-btn', { title: t('common.close'), type: 'button', onClick: () => close() }, icon('x'))),
  );
  const overlay = h('div.overlay', {
    onMousedown: (e) => { if (e.target === overlay) close(); },
  }, card);
  close = mount(overlay, onClose);
  const api = { close, card };
  const bodyEl = h('div.modal-body');
  const content = typeof body === 'function' ? body(api) : body;
  if (content) bodyEl.append(content);
  card.append(bodyEl);
  if (footer) {
    const foot = typeof footer === 'function' ? footer(api) : footer;
    card.append(h('div.modal-foot', null, foot));
  }
  return api;
}

export function confirmDialog({ title, text, detail, confirmLabel = t('common.ok'), danger = false }) {
  return new Promise((resolve) => {
    let result = false;
    modal({
      title,
      onClose: () => resolve(result),
      body: () => h('div', null, text ? h('p', { text }) : null, detail ? h('div.url-box', { text: detail }) : null),
      footer: ({ close }) => [
        h('button.btn.ghost', { type: 'button', text: t('common.cancel'), onClick: () => close() }),
        h(`button.btn.${danger ? 'danger' : 'primary'}`, {
          type: 'button',
          text: confirmLabel,
          onClick: () => { result = true; close(); },
        }),
      ],
    });
  });
}

/**
 * Eigener Inhalt neben einem Element (Desktop) oder als Bottom-Sheet (Touch, schmal).
 * Liefert { close, el, reposition } – el ist der Inhaltsbehälter, reposition() nach Größenänderung.
 */
export function popover({ anchor = null, label = '', className = '', placement = 'side', onClose }) {
  const el = h(`div.pop-card${className ? '.' + className : ''}`, { role: 'dialog', 'aria-label': label });
  let close;
  let reposition = () => {};
  if (isTouch() || isNarrow() || !anchor) {
    const overlay = h('div.overlay.sheet', { onMousedown: (e) => { if (e.target === overlay) close(); } },
      h('div.menu.sheet-card', null, el));
    close = mount(overlay, onClose);
  } else {
    const pop = h('div.popover.card-popover', null, el);
    const shield = h('div', {
      style: { position: 'fixed', inset: '0', zIndex: '59' },
      onMousedown: () => close(),
      onContextmenu: (e) => { e.preventDefault(); close(); },
    });
    close = mount(h('div', null, shield, pop), onClose);
    reposition = () => {
      const r = anchor.getBoundingClientRect();
      const pw = pop.offsetWidth;
      const ph = pop.offsetHeight;
      if (placement === 'vertical') {
        // über dem Element (sonst darunter), rechtsbündig
        let top = r.top - ph - 6;
        if (top < 8) top = Math.min(r.bottom + 6, window.innerHeight - ph - 8);
        const left = Math.min(Math.max(8, r.right - pw), window.innerWidth - pw - 8);
        pop.style.left = `${Math.max(8, left)}px`;
        pop.style.top = `${Math.max(8, top)}px`;
        return;
      }
      // rechts neben dem Element, sonst links davon; senkrecht im Fenster halten
      let left = r.right + 8;
      if (left + pw > window.innerWidth - 8) left = r.left - pw - 8;
      if (left < 8) left = Math.min(Math.max(8, r.left), window.innerWidth - pw - 8);
      const top = Math.min(Math.max(8, r.top - 8), Math.max(8, window.innerHeight - ph - 8));
      pop.style.left = `${Math.max(8, left)}px`;
      pop.style.top = `${top}px`;
    };
  }
  return { close, el, reposition: () => reposition() };
}

/**
 * Kontextmenü: auf Touch-Geräten als Bottom-Sheet, sonst als Popover.
 * items: [{label, icon, danger, action} | {separator: true}], quick: [emoji] + onQuick
 */
export function menu({ items, quick = null, onQuick = null, anchor = null, align = 'end', onClose }) {
  const list = h('div', null,
    quick && quick.length ? h('div.quick', null, quick.map((em) =>
      h('button', { type: 'button', text: em, title: t('chat.reactWith', { emoji: em }), onClick: () => { close(); onQuick(em); } }))) : null,
    items.filter(Boolean).map((it) => (it.separator
      ? h('hr.menu-sep')
      : h(`button.menu-item${it.danger ? '.danger' : ''}`, { type: 'button', onClick: () => { close(); it.action(); } },
        it.icon ? icon(it.icon) : null, it.label))),
  );
  let close;
  if (isTouch() || !anchor) {
    const overlay = h('div.overlay.sheet', { onMousedown: (e) => { if (e.target === overlay) close(); } },
      h('div.menu', null, list));
    close = mount(overlay, onClose);
  } else {
    const pop = h('div.popover', null, list);
    const shield = h('div', {
      style: { position: 'fixed', inset: '0', zIndex: '59' },
      onMousedown: () => close(),
      onContextmenu: (e) => { e.preventDefault(); close(); },
    });
    const wrap = h('div', null, shield, pop);
    close = mount(wrap, onClose);
    const r = anchor.getBoundingClientRect();
    const pw = pop.offsetWidth;
    const ph = pop.offsetHeight;
    // end: rechte Kante am Anker; start: linke Kante am Anker (Kontextmenüs, Titel der Seitenleiste)
    let left = Math.min(align === 'start' ? r.left : r.right - pw, window.innerWidth - pw - 8);
    let top = r.bottom + 4;
    if (top + ph > window.innerHeight - 8) top = Math.max(8, r.top - ph - 4);
    pop.style.left = `${Math.max(8, left)}px`;
    pop.style.top = `${top}px`;
  }
  return close;
}

export function lightbox(src, { originalUrl, onOpenExternal } = {}) {
  let close;
  const img = h('img', { src, alt: '' });
  const overlay = h('div.overlay.lightbox', { onClick: (e) => { if (e.target === overlay || e.target === img) close(); } },
    img,
    h('div.lb-actions', null,
      originalUrl && onOpenExternal ? h('button.icon-btn', {
        type: 'button', title: t('link.openInBrowser'),
        onClick: (e) => { e.stopPropagation(); onOpenExternal(originalUrl); },
      }, icon('external')) : null,
      h('button.icon-btn', { type: 'button', title: t('common.close'), onClick: () => close() }, icon('x'))));
  close = mount(overlay);
  return close;
}

export function toast(text, type = 'info', ms = 4000) {
  const el = h(`div.toast${type === 'error' ? '.error' : ''}`, { text });
  document.getElementById('toast-root').append(el);
  setTimeout(() => el.remove(), ms);
}

export function clearOverlays() {
  while (escHandlers.length) escHandlers[escHandlers.length - 1]();
  clear(root());
}
