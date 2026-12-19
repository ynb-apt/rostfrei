// Autovervollständigung im Eingabefeld: /Befehle, @Mitglieder, #Kanäle und :Emoji:.
//
// sources[trigger] = {
//   title,                 // Überschrift der Liste
//   min,                   // Mindestlänge der Suche
//   find(query) → items | Promise<items>,
//   exact?(name) → item,   // nur „:“: „:name:“ fertig getippt → sofort ersetzen
//   startOnly?,            // nur am Anfang der Nachricht (Slash-Befehle)
// }
// item = { key, label, sub?, icon?: Node, text, token?: { wire, id?, name? } }

import { h } from '../util.js';

const MAX_ITEMS = 8;
// Auslöser nur am Wortanfang (wie bei den Erwähnungs-Tokens)
const TRIGGER_RE = /(^|[\s(\[{"'„“«])([@#:])([^\s@#:<>`]{0,32})$/u;
// Slash-Befehle: „/“ ganz am Anfang, danach höchstens ein Wort
const SLASH_RE = /^\/([^\s/]{0,32})$/u;
const CLOSED_EMOJI_RE = /(^|[\s(\[{"'„“«]):([\w+-]{2,32}):$/u;

export function createAutocomplete({ textarea, host, sources, onInsert }) {
  const listEl = h('div.ac-list', { role: 'listbox', id: 'rf-autocomplete', hidden: true });
  host.prepend(listEl);
  let state = null; // { trigger, start, query, items, index }
  let seq = 0;

  function close() {
    if (!state && listEl.hidden) return;
    state = null;
    seq++;
    listEl.hidden = true;
    listEl.replaceChildren();
    textarea.removeAttribute('aria-activedescendant');
    textarea.setAttribute('aria-expanded', 'false');
  }

  function render() {
    if (!state || !state.items.length) {
      listEl.hidden = true;
      textarea.setAttribute('aria-expanded', 'false');
      return;
    }
    const src = sources[state.trigger];
    listEl.replaceChildren(
      h('div.ac-head', { text: src.title(state.query) }),
      ...state.items.map((it, i) => h(`div.ac-item${i === state.index ? '.on' : ''}`, {
        role: 'option',
        id: `rf-ac-${i}`,
        'aria-selected': String(i === state.index),
        // Fokus im Eingabefeld lassen
        onMousedown: (e) => e.preventDefault(),
        onClick: () => accept(i),
        onMousemove: () => select(i),
      }, it.icon ? h('span.ac-icon', null, it.icon) : null,
      h('span.ac-label', { text: it.label }),
      it.sub ? h('span.ac-sub', { text: it.sub }) : null)),
    );
    listEl.hidden = false;
    textarea.setAttribute('aria-expanded', 'true');
    textarea.setAttribute('aria-activedescendant', `rf-ac-${state.index}`);
  }

  function select(i) {
    if (!state || i === state.index) return;
    state.index = i;
    for (const [j, node] of [...listEl.querySelectorAll('.ac-item')].entries()) {
      node.classList.toggle('on', j === i);
      node.setAttribute('aria-selected', String(j === i));
    }
    textarea.setAttribute('aria-activedescendant', `rf-ac-${i}`);
    const on = listEl.querySelector('.ac-item.on');
    if (on) on.scrollIntoView({ block: 'nearest' });
  }

  /** Text zwischen Auslöser und Schreibmarke durch den Eintrag ersetzen. */
  function replaceRange(start, end, item, space = true) {
    const v = textarea.value;
    const after = v.slice(end);
    const insert = item.text + (space && !after.startsWith(' ') ? ' ' : '');
    textarea.value = v.slice(0, start) + insert + after;
    const pos = start + insert.length;
    textarea.setSelectionRange(pos, pos);
    onInsert(item);
  }

  function accept(i = state ? state.index : 0) {
    if (!state || !state.items[i]) return false;
    const item = state.items[i];
    const end = textarea.selectionStart;
    const { start } = state;
    close();
    replaceRange(start, end, item);
    textarea.focus({ preventScroll: true });
    return true;
  }

  /** Nach jeder Eingabe oder Bewegung der Schreibmarke aufrufen. */
  function update() {
    const pos = textarea.selectionStart;
    if (pos !== textarea.selectionEnd || document.activeElement !== textarea) return close();
    const before = textarea.value.slice(0, pos);

    // „:name:“ fertig getippt → gleich ersetzen
    const closed = CLOSED_EMOJI_RE.exec(before);
    if (closed && sources[':'] && sources[':'].exact) {
      const item = sources[':'].exact(closed[2]);
      if (item) {
        close();
        replaceRange(pos - closed[2].length - 2, pos, item, false);
        return;
      }
    }

    const slash = sources['/'] && textarea.value.indexOf('\n') === -1 ? SLASH_RE.exec(before) : null;
    const m = slash ? [slash[0], '', '/', slash[1]] : TRIGGER_RE.exec(before);
    const src = m && sources[m[2]];
    if (!src || m[3].length < (src.min || 0)) return close();
    const trigger = m[2];
    const query = m[3];
    const start = pos - query.length - 1;
    if (src.startOnly && start !== 0) return close();
    if (state && state.trigger === trigger && state.query === query && state.start === start) return;
    const prevKey = state && state.trigger === trigger && state.items[state.index] ? state.items[state.index].key : null;
    state = { trigger, query, start, items: state && state.trigger === trigger ? state.items : [], index: 0 };
    const mine = ++seq;
    Promise.resolve(src.find(query)).then((items) => {
      if (mine !== seq || !state) return;
      state.items = (items || []).slice(0, MAX_ITEMS);
      // Auswahl behalten, wenn der Eintrag noch da ist
      const keep = prevKey ? state.items.findIndex((it) => it.key === prevKey) : -1;
      state.index = keep >= 0 ? keep : 0;
      render();
    }).catch(() => {});
  }

  /** Erneut suchen (z. B. wenn neue Mitglieder angekommen sind). */
  function refresh(trigger) {
    if (!state || (trigger && state.trigger !== trigger)) return;
    state.query = null;
    update();
  }

  /** Tasten abfangen, solange die Liste offen ist. true = erledigt. */
  function handleKey(e) {
    if (!state || listEl.hidden || e.isComposing) return false;
    const n = state.items.length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      select((state.index + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
    } else if ((e.key === 'Enter' && !e.shiftKey) || (e.key === 'Tab' && !e.shiftKey)) {
      accept();
    } else if (e.key === 'Escape') {
      close();
    } else {
      return false;
    }
    e.preventDefault();
    e.stopPropagation();
    return true;
  }

  textarea.setAttribute('aria-autocomplete', 'list');
  textarea.setAttribute('aria-controls', 'rf-autocomplete');
  textarea.setAttribute('aria-expanded', 'false');
  textarea.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== textarea) close(); }, 120));
  textarea.addEventListener('click', update);
  textarea.addEventListener('keyup', (e) => {
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) update();
  });

  return { update, close, refresh, handleKey, isOpen: () => !!state && !listEl.hidden };
}
