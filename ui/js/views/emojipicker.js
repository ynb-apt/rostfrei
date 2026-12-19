// Emoji-Auswahl für Eingabefeld und Reaktionen: Suche, zuletzt benutzte,
// Server-Emoji und alle Unicode-Emoji nach Gruppen.

import { h, emojiUrl, guildIconUrl, isTouch } from '../util.js';
import { icon } from '../icons.js';
import { popover } from './overlay.js';
import { t } from '../i18n.js';
import {
  loadEmoji, searchEmoji, searchCustom, recentEmoji, rememberEmoji, serverEmoji, parseEmojiText, emojiKey, parseKey,
  SKIN_TONES, skinTone, setSkinTone, toned,
} from '../emoji.js';

const GROUP_ICONS = {
  smileys: '😀', people: '👋', nature: '🌿', food: '🍕', travel: '🚗',
  activities: '⚽', objects: '💡', symbols: '💜', flags: '🏳️',
};
const DEFAULT_RECENT = ['👍', '❤️', '😂', '😮', '😢', '🎉', '🔥', '👀'];
const TONE_HAND = '\u270B';
const TONE_LABELS = ['toneDefault', 'toneLight', 'toneMediumLight', 'toneMedium', 'toneMediumDark', 'toneDark'];

// Die Unicode-Abschnitte werden nur einmal gebaut (knapp 1900 Knöpfe) und wiederverwendet.
let unicodeCache = null;

/** key: für „zuletzt benutzt“; char: einzufügendes Zeichen (mit Hautfarbe), falls anders */
function emojiButton(key, label, content, char = null) {
  return h('button.ep-emoji', {
    type: 'button', tabindex: '-1', 'data-key': key, title: label, 'aria-label': label, dataset: char ? { char } : undefined,
  }, content);
}

function unicodeButton(e, tone) {
  const char = toned(e, tone);
  return emojiButton(e.char, `:${e.short}:`, char, char !== e.char ? char : null);
}

function customButton(e) {
  return emojiButton(emojiKey(e), `:${e.name}:`,
    h('img', { src: emojiUrl(e.id, e.animated, 48), alt: '', loading: 'lazy', draggable: 'false' }));
}

function section(id, label, buttons) {
  return h('section.ep-section', { 'data-id': id },
    h('h3.ep-head', { text: label }),
    h('div.ep-grid', { role: 'group', 'aria-label': label }, buttons));
}

function unicodeSections(groups, tone) {
  const lang = document.documentElement.lang;
  if (!unicodeCache || unicodeCache.lang !== lang || unicodeCache.tone !== tone) {
    unicodeCache = {
      lang,
      tone,
      sections: groups.map((g) => section(g.id, t(`emoji.${g.id}`), g.items.map((e) => unicodeButton(e, tone)))),
    };
  }
  for (const s of unicodeCache.sections) s.hidden = false;
  return unicodeCache.sections;
}

/**
 * Öffnet die Emoji-Auswahl.
 * onPick({ char } | { id, name, animated }) – mit Umschalt+Klick bleibt die Auswahl offen.
 */
export function openEmojiPicker({ anchor = null, guildId = null, onPick, onClose, label = t('emoji.title') }) {
  const search = h('input.field.ep-search', {
    type: 'search', placeholder: t('emoji.search'), 'aria-label': t('emoji.search'), autocomplete: 'off', spellcheck: 'false',
  });
  const tabs = h('div.ep-tabs');
  const body = h('div.ep-body');
  const resultsGrid = h('div.ep-grid', { role: 'group', 'aria-label': t('emoji.results') });
  const results = h('section.ep-section.ep-results', { hidden: true }, resultsGrid);
  const empty = h('p.ep-empty', { hidden: true, text: t('emoji.none') });
  const previewIcon = h('span.ep-big');
  const previewName = h('span.ep-name');
  const foot = h('div.ep-foot', null, previewIcon, previewName);
  const pop = popover({ anchor, label, className: 'emoji-picker', placement: 'vertical', onClose });
  let tone = skinTone();

  // Hautfarbe: Knopf neben der Suche, klappt die sechs Töne auf
  const toneBtn = h('button.ep-tone-btn', {
    type: 'button', title: t('emoji.skinTone'), 'aria-label': t('emoji.skinTone'), 'aria-expanded': 'false',
    onClick: () => toggleTones(),
  });
  const tones = h('div.ep-tones', { role: 'radiogroup', 'aria-label': t('emoji.skinTone'), hidden: true },
    SKIN_TONES.map((mod, i) => h('button.ep-tone', {
      type: 'button', role: 'radio', title: t(`emoji.${TONE_LABELS[i]}`), 'aria-label': t(`emoji.${TONE_LABELS[i]}`),
      text: TONE_HAND + mod, onClick: () => pickTone(i),
    })));
  const top = h('div.ep-top', null, search, tones, toneBtn);
  pop.el.append(top, tabs, body, foot);
  body.append(results, empty);

  let data = null;
  let custom = { sets: [], all: [] };
  let sections = [];

  function showTone() {
    toneBtn.textContent = TONE_HAND + SKIN_TONES[tone];
    [...tones.children].forEach((b, i) => b.setAttribute('aria-checked', String(i === tone)));
  }

  function toggleTones(open = tones.hidden) {
    tones.hidden = !open;
    top.classList.toggle('tones-open', open);
    toneBtn.setAttribute('aria-expanded', String(open));
    if (open) tones.children[tone].focus();
  }

  function pickTone(i) {
    toggleTones(false);
    toneBtn.focus();
    if (i === tone) return;
    tone = i;
    setSkinTone(i);
    showTone();
    if (!data) return;
    const y = body.scrollTop;
    render();
    body.scrollTop = y;
    if (search.value.trim()) runSearch();
  }

  tones.addEventListener('keydown', (e) => {
    const list = [...tones.children];
    const i = list.indexOf(document.activeElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      toggleTones(false);
      toneBtn.focus();
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      list[(i + (e.key === 'ArrowRight' ? 1 : list.length - 1)) % list.length].focus();
    }
  });
  showTone();

  // ------------------------------------------------------------ Aufbau
  function tab(id, title, content) {
    return h('button.ep-tab', {
      type: 'button', title, 'aria-label': title, 'data-id': id,
      onClick: () => {
        const s = sections.find((x) => x.dataset.id === id);
        if (s) body.scrollTop = s.offsetTop;
      },
    }, content);
  }

  function render() {
    const known = new Set(custom.all.map(emojiKey));
    let recent = recentEmoji().filter((k) => !parseKey(k).id || known.has(k));
    // bis zu einer Zeile mit beliebten Emoji auffüllen
    if (recent.length < DEFAULT_RECENT.length) recent = [...recent, ...DEFAULT_RECENT.filter((k) => !recent.includes(k))].slice(0, DEFAULT_RECENT.length);
    const byKey = new Map(custom.all.map((e) => [emojiKey(e), e]));
    const recentButtons = recent.map((k) => {
      if (byKey.has(k)) return customButton(byKey.get(k));
      const u = data.all.find((e) => e.char === k);
      return u ? unicodeButton(u, tone) : emojiButton(k, k, k);
    });
    sections = [
      section('recent', t('emoji.recent'), recentButtons),
      ...custom.sets.map((s) => section(`g${s.guild_id}`, s.guild_name, s.emojis.map(customButton))),
      ...unicodeSections(data.groups, tone),
    ];
    body.replaceChildren(results, empty, ...sections);
    tabs.replaceChildren(
      tab('recent', t('emoji.recent'), icon('clock')),
      ...custom.sets.map((s) => {
        const url = guildIconUrl({ id: s.guild_id, icon: s.guild_icon }, 48);
        return tab(`g${s.guild_id}`, s.guild_name, url
          ? h('img', { src: url, alt: '', draggable: 'false' })
          : h('span.ep-initial', { text: (s.guild_name || '?').trim().charAt(0).toUpperCase() }));
      }),
      ...data.groups.map((g) => tab(g.id, t(`emoji.${g.id}`), GROUP_ICONS[g.id] || '•')),
    );
    markTab();
    preview(sections[0].querySelector('.ep-emoji'));
    pop.reposition();
  }

  function markTab() {
    if (!sections.length || !results.hidden) return;
    const top = body.scrollTop + 8;
    let current = sections[0];
    for (const s of sections) if (s.offsetTop <= top) current = s;
    for (const b of tabs.children) b.classList.toggle('on', b.dataset.id === current.dataset.id);
  }

  // ------------------------------------------------------------- Suche
  function runSearch() {
    if (!data) return;
    const q = search.value.trim();
    if (!q) {
      results.hidden = true;
      empty.hidden = true;
      tabs.hidden = false;
      for (const s of sections) s.hidden = false;
      body.scrollTop = 0;
      markTab();
      return;
    }
    const items = [];
    const pasted = parseEmojiText(q);
    if (pasted) items.push(pasted.id ? customButton(pasted) : emojiButton(pasted.char, pasted.char, pasted.char));
    for (const e of searchCustom(custom.all, q)) items.push(customButton(e));
    for (const e of searchEmoji(data.all, q, 90)) items.push(unicodeButton(e, tone));
    resultsGrid.replaceChildren(...items);
    results.hidden = !items.length;
    empty.hidden = items.length > 0;
    tabs.hidden = true;
    for (const s of sections) s.hidden = true;
    body.scrollTop = 0;
    preview(items[0] || null);
  }

  // ------------------------------------------------------------ Auswahl
  function choose(button, keepOpen) {
    const key = button.dataset.key;
    rememberEmoji(key);
    if (!keepOpen) pop.close();
    onPick(button.dataset.char ? { char: button.dataset.char } : parseKey(key));
  }

  function preview(button) {
    if (!button) {
      previewIcon.replaceChildren();
      previewName.textContent = '';
      return;
    }
    const img = button.querySelector('img');
    previewIcon.replaceChildren(img ? h('img', { src: img.src, alt: '' }) : button.textContent);
    previewName.textContent = button.title;
  }

  const visible = () => [...body.querySelectorAll('.ep-emoji')].filter((b) => b.offsetParent !== null);

  /** Nächster Knopf in Pfeilrichtung (Zeilen nach Bildschirmlage, auch über Abschnitte hinweg). */
  function neighbour(from, key) {
    const list = visible();
    const i = list.indexOf(from);
    if (key === 'ArrowLeft') return list[i - 1] || null;
    if (key === 'ArrowRight') return list[i + 1] || null;
    const r = from.getBoundingClientRect();
    const down = key === 'ArrowDown';
    let rowTop = null;
    let best = null;
    for (let j = down ? i + 1 : i - 1; j >= 0 && j < list.length; j += down ? 1 : -1) {
      const b = list[j].getBoundingClientRect();
      if (rowTop === null) {
        if (down ? b.top > r.top + 4 : b.top < r.top - 4) rowTop = b.top;
        else continue;
      }
      if (Math.abs(b.top - rowTop) > 4) break;
      if (!best || Math.abs(b.left - r.left) < Math.abs(best.rect.left - r.left)) best = { el: list[j], rect: b };
    }
    return best ? best.el : null;
  }

  function focusButton(b) {
    if (!b) return;
    b.focus({ preventScroll: true });
    b.scrollIntoView({ block: 'nearest' });
    preview(b);
  }

  search.addEventListener('input', runSearch);
  search.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      focusButton(visible()[0]);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const first = visible()[0];
      if (first) choose(first, e.shiftKey);
    }
  });
  body.addEventListener('click', (e) => {
    const b = e.target.closest('.ep-emoji');
    if (b) choose(b, e.shiftKey && !isTouch());
  });
  body.addEventListener('mouseover', (e) => {
    const b = e.target.closest('.ep-emoji');
    if (b) preview(b);
  });
  body.addEventListener('keydown', (e) => {
    const b = e.target.closest('.ep-emoji');
    if (!b) return;
    if (e.key.startsWith('Arrow')) {
      e.preventDefault();
      const next = neighbour(b, e.key);
      if (next) focusButton(next);
      else if (e.key === 'ArrowUp') search.focus();
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && e.key !== ' ') {
      // Weitertippen landet in der Suche
      search.focus();
    }
  });
  let raf = 0;
  body.addEventListener('scroll', () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      markTab();
    });
  }, { passive: true });

  Promise.all([loadEmoji(), serverEmoji(guildId)]).then(([d, c]) => {
    data = d;
    custom = c;
    if (!pop.el.isConnected) return;
    render();
    if (search.value) runSearch();
  });
  pop.reposition();
  if (!isTouch()) setTimeout(() => search.focus(), 30);
  return pop;
}
