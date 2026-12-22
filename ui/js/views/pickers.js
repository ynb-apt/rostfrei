// Auswahldialoge für Mitglieder, Rollen und Kanäle – einzeln oder als Liste von Marken.

import { h, avatarEl, userAvatarUrl, colorHex } from '../util.js';
import { icon, channelIcon } from '../icons.js';
import { modal } from './overlay.js';
import { errorText, api } from '../api.js';
import { on } from '../store.js';
import { t } from '../i18n.js';

/** Punkt in der Farbe einer Rolle. */
export const roleDot = (role) => h('i.role-dot', { style: role && role.color ? { background: colorHex(role.color) } : null });

/** Einträge für pickOne/chipField */
export const roleItem = (r) => ({ id: r.id, name: r.name, mark: () => roleDot(r) });
export const channelItem = (c) => ({ id: c.id, name: c.name, mark: () => (c.kind === 4 ? icon('folder') : channelIcon(c.kind)) });
export const memberItem = (guildId) => (m) => ({
  id: m.user_id,
  name: m.name,
  detail: m.username ? `@${m.username}` : null,
  mark: () => avatarEl(userAvatarUrl({ id: m.user_id, avatar: null }, 32, guildId, m.avatar), m.name, m.user_id, 'xs'),
});

/**
 * Einen Eintrag auswählen. items: feste Liste oder find(text) → Liste/Promise;
 * liefert den Eintrag oder null. listen(render) meldet nachgereichte Treffer.
 */
export function pickOne({ title, placeholder, items = null, find = null, listen = null }) {
  return new Promise((resolve) => {
    let result = null;
    let seq = 0;
    const input = h('input.field', { type: 'search', placeholder, 'aria-label': placeholder, autocomplete: 'off' });
    const list = h('div.pick-list', { 'aria-live': 'polite' });
    async function render() {
      const mine = ++seq;
      const q = input.value.trim().toLowerCase();
      let found;
      try {
        found = find ? await find(q) : items.filter((x) => !q || x.name.toLowerCase().includes(q));
      } catch (err) {
        list.replaceChildren(h('div.list-empty.error', { text: errorText(err) }));
        return;
      }
      if (mine !== seq) return;
      list.replaceChildren(...(found.length ? found.slice(0, 200).map((x) => h('button.pick-row', {
        type: 'button', dataset: { id: x.id }, onClick: () => { result = x; dlg.close(); },
      }, h('span.pick-icon', null, x.mark ? x.mark() : null), h('span.pick-name', null, x.name, x.detail ? h('small', { text: x.detail }) : null)))
        : [h('div.list-empty', { text: t('search.none') })]));
    }
    input.addEventListener('input', render);
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      list.querySelector('.pick-row')?.click();
    });
    const stop = listen ? listen(render) : null;
    const dlg = modal({
      title,
      body: h('div.picker-form', null, input, list),
      onClose: () => {
        if (stop) stop();
        resolve(result);
      },
    });
    render();
    setTimeout(() => input.focus(), 30);
  });
}

/** Mitglied eines Servers suchen → { id, name } oder null. */
export function pickMember(guildId, title) {
  return pickOne({
    title,
    placeholder: t('pick.member'),
    find: async (q) => (await api.searchMembers(guildId, q)).map(memberItem(guildId)),
    // Treffer von Discord kommen nach und stehen dann im lokalen Speicher
    listen: (render) => on('members', (e) => { if (e.guildId === guildId) render(); }),
  });
}

/**
 * Mehrere Einträge als Marken. items(): alle wählbaren, selected: Set mit IDs
 * (wird verändert). Meldet Änderungen als change-Ereignis.
 */
export function chipField({ label, title, items, selected, max = 50, hint = null }) {
  const box = h('div.chips');
  const el = h('div.form-label', null, h('span', { text: label }), box, hint ? h('small.hint', { text: hint }) : null);
  const signal = () => {
    render();
    box.dispatchEvent(new Event('change', { bubbles: true }));
  };
  function render() {
    const all = items();
    box.replaceChildren(...[...selected].map((id) => {
      const x = all.find((i) => i.id === id);
      return h('span.chip.entry', null, x && x.mark ? x.mark() : null, h('span', { text: x ? x.name : t('common.unknown') }),
        h('button', { type: 'button', title: t('common.remove'), 'aria-label': `${t('common.remove')}: ${x ? x.name : id}`, onClick: () => { selected.delete(id); signal(); } }, icon('x')));
    }), ...(selected.size < max ? [h('button.chip.add', {
      type: 'button', 'aria-label': title,
      onClick: async () => {
        const pick = await pickOne({ title, placeholder: t('search.go'), items: items().filter((i) => !selected.has(i.id)) });
        if (pick) {
          selected.add(pick.id);
          signal();
        }
      },
    }, icon('plus'), t('group.add'))] : []));
  }
  render();
  return el;
}
