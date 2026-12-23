// Alles, was Rostfrei mitbringt, mit Urhebern und Lizenztexten (Einstellungen → App → Über).
// Die Liste liegt der App bei und ist ohne Netz lesbar; erzeugt wird sie von tools/licenses.mjs.

import { h, isTouch } from '../util.js';
import { t, tn } from '../i18n.js';
import { modal } from './overlay.js';
import { parseLicenses, licenseName, reflow } from '../licenses.js';

const FILE = 'licenses/THIRD-PARTY.txt';
const EVERYWHERE = 3; // Linux, Windows, Android

const label = (item) => (item.version ? `${item.name} ${item.version}` : item.name);
const licenseNames = (item) => [...new Set(item.licenses.map(licenseName))].join(', ');

/** Ein Baustein: Urheber, Herkunft, Hinweise und die Lizenztexte */
function details(item, texts) {
  modal({
    title: label(item), wide: true,
    body: () => h('div.license', null,
      // Urheber und Lizenztexte bleiben im Original
      h('div', { lang: 'en' }, item.copyright.map((line) => h('p', { text: `© ${line}` }))),
      h('p', null, h('a', { href: item.homepage, text: item.homepage })),
      h('p.hint', { text: t('licenses.systems', { systems: item.systems.join(', ') }) }),
      item.comment ? [h('h3', { text: t('licenses.notes') }), h('div.license-text', { lang: 'en', text: reflow(item.comment) })] : null,
      item.licenses.map((id) => [h('h3', { text: licenseName(id) }), h('div.license-text', { lang: 'en', text: reflow(texts.get(id) || '') })])),
  });
}

export function licensesDialog() {
  const input = h('input.field', {
    type: 'search', placeholder: t('licenses.search'), 'aria-label': t('licenses.search'), autocomplete: 'off', spellcheck: 'false',
  });
  const count = h('p.hint', { role: 'status' });
  const list = h('div.license-list');
  const none = h('div.list-empty', { text: t('search.none'), hidden: true });
  let rows = [];

  function filter() {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    for (const row of rows) {
      row.el.hidden = !words.every((w) => row.text.includes(w));
      if (!row.el.hidden) shown++;
    }
    count.textContent = tn('licenses.count', shown);
    none.hidden = shown > 0;
  }

  modal({
    title: t('licenses.title'), wide: true,
    body: h('div', null, h('p.hint', { text: t('licenses.intro') }), h('div.license-search', null, input, count), list, none),
  }).card.classList.add('licenses-modal');

  fetch(FILE)
    .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then((text) => {
      const { items, texts } = parseLicenses(text);
      rows = items.map((item) => ({
        text: [label(item), licenseNames(item), item.systems.join(' '), ...item.copyright].join(' ').toLowerCase(),
        el: h('button.license-row', { type: 'button', onClick: () => details(item, texts) },
          h('span', null, h('b', { text: item.name }), item.version ? ` ${item.version}` : null),
          h('small', { text: licenseNames(item) + (item.systems.length < EVERYWHERE ? ` · ${item.systems.join(', ')}` : '') })),
      }));
      list.replaceChildren(...rows.map((row) => row.el));
      filter();
      input.addEventListener('input', filter);
      if (!isTouch() && input.isConnected) input.focus();
    })
    .catch((err) => list.replaceChildren(h('div.list-empty.error', { text: err.message })));
}
