// Nachrichtensuche mit Filtern: von wem, wo, womit, wann.

import { api, errorText } from '../api.js';
import { formatDate, h } from '../util.js';
import { icon } from '../icons.js';
import { store } from '../store.js';
import { t, tn } from '../i18n.js';
import { menu, modal } from './overlay.js';
import { renderPreview } from './messages.js';
import { channelItem, pickMember, pickOne } from './pickers.js';

const PAGE = 25;
const HAS = ['image', 'video', 'file', 'link', 'embed', 'sound', 'sticker', 'poll', 'snapshot'];
const SEARCHABLE = new Set([0, 2, 5, 13, 15, 16]);

/** Mitternacht eines Datums („2026-12-24“) in Ortszeit → Millisekunden */
const dayStart = (text, plusDays = 0) => {
  const [y, m, d] = text.split('-').map(Number);
  return new Date(y, m - 1, d + plusDays).getTime();
};

/**
 * Suche in einem Server oder einer Direktnachricht. onJump(m) springt zur
 * Nachricht; start: { from?: { id, name }, text? } füllt die Filter vor.
 */
export function showSearch({ channel, onJump, start = {} }) {
  const guild = channel.isDm ? null : store.guild(channel.guildId);
  const f = { from: start.from || null, mentions: null, channel: null, has: new Set(), after: '', before: '', pinned: false, sort: 'new' };
  const input = h('input.field', {
    type: 'search', placeholder: t('search.placeholder'), 'aria-label': t('search.placeholder'),
    maxlength: '512', enterkeyhint: 'search', autocomplete: 'off', value: start.text || '',
  });
  const chips = h('div.search-filters', { role: 'group', 'aria-label': t('search.filters') });
  const status = h('div.search-status', { role: 'status' });
  const results = h('div.panel-list.search-results');
  const more = h('button.btn.block', { type: 'button', hidden: true, text: t('search.more'), onClick: () => run(false) });
  const sort = h('select.field.narrow', { 'aria-label': t('search.sort') },
    ['new', 'old', 'relevant'].map((id) => h('option', { value: id, text: t(`search.sort.${id}`) })));
  sort.addEventListener('change', () => { f.sort = sort.value; rerun(); });

  let offset = 0;
  let query = null;
  let busy = false;
  let retries = 0;
  let timer = null;
  let closed = false;
  let seq = 0;

  const dialog = modal({
    title: guild ? t('search.titleServer', { name: guild.name }) : t('search.titleDm', { name: channel.name }),
    wide: true,
    onClose: () => { closed = true; clearTimeout(timer); },
    body: () => h('div.search', null,
      h('form.search-form', { onSubmit: (e) => { e.preventDefault(); run(true); } },
        h('div.search-row', null, input, h('button.btn.primary', { type: 'submit' }, icon('search'), t('search.go'))),
        chips),
      status, results, more),
  });
  dialog.card.classList.add('search-modal');
  setTimeout(() => input.focus(), 30);

  // -------------------------------------------------------------- Filter
  /** Wer in einer Direktnachricht schreibt: ich und die anderen. */
  const dmPeople = () => [store.me, ...(channel.recipients || [])].filter(Boolean)
    .map((u) => ({ id: u.id, name: u.global_name || u.username }));
  const pickPerson = (title) => (guild ? pickMember(guild.id, title) : pickOne({ title, placeholder: t('pick.member'), items: dmPeople() }));

  /** Marke: ohne Wert nur der Name, mit Wert „Name: Wert ×“. */
  function chip(key, label, value, open, clear) {
    const el = h(`button.chip.filter${value ? '.on' : ''}`, { type: 'button', dataset: { filter: key }, 'aria-pressed': String(!!value), onClick: () => open(el) },
      value ? null : icon('plus'), h('span', { text: value ? t('search.filterValue', { name: label, value }) : label }));
    if (!value) return el;
    return h('span.chip-group', null, el, h('button.chip-clear', {
      type: 'button', title: t('common.remove'), 'aria-label': `${t('common.remove')}: ${label}`, onClick: () => { clear(); rerun(); },
    }, icon('x')));
  }

  function hasMenu(anchor) {
    menu({
      anchor, align: 'start',
      items: HAS.map((id) => ({ icon: f.has.has(id) ? 'check' : null, label: t(`search.has.${id}`), action: () => { if (!f.has.delete(id)) f.has.add(id); rerun(); } })),
    });
  }

  function dateDialog() {
    const after = h('input.field', { type: 'date', value: f.after });
    const before = h('input.field', { type: 'date', value: f.before });
    modal({
      title: t('search.when'),
      body: h('div.form-stack', null,
        h('label.form-label', null, h('span', { text: t('search.after') }), after),
        h('label.form-label', null, h('span', { text: t('search.before') }), before)),
      footer: ({ close }) => [
        h('button.btn.ghost', { type: 'button', text: t('common.cancel'), onClick: () => close() }),
        h('button.btn.primary', { type: 'button', text: t('common.ok'), onClick: () => {
          f.after = after.value;
          f.before = before.value;
          close();
          rerun();
        } }),
      ],
    });
  }

  function renderChips() {
    const when = f.after || f.before
      ? [f.after, f.before].map((d) => (d ? formatDate(new Date(dayStart(d))) : '…')).join(' – ') : null;
    chips.replaceChildren(...[
      chip('from', t('search.from'), f.from && f.from.name, async () => { const p = await pickPerson(t('search.from')); if (p) { f.from = p; rerun(); } }, () => { f.from = null; }),
      guild ? chip('in', t('search.in'), f.channel && f.channel.name, async () => {
        const items = (store.channels.get(guild.id) || []).filter((c) => c.thread || SEARCHABLE.has(c.kind)).map(channelItem);
        const c = await pickOne({ title: t('search.in'), placeholder: t('search.go'), items });
        if (c) { f.channel = c; rerun(); }
      }, () => { f.channel = null; }) : null,
      chip('has', t('search.hasLabel'), [...f.has].map((id) => t(`search.has.${id}`)).join(', '), hasMenu, () => f.has.clear()),
      chip('when', t('search.when'), when, dateDialog, () => { f.after = ''; f.before = ''; }),
      chip('mentions', t('search.mentions'), f.mentions && f.mentions.name, async () => { const p = await pickPerson(t('search.mentions')); if (p) { f.mentions = p; rerun(); } }, () => { f.mentions = null; }),
      h(`button.chip.filter${f.pinned ? '.on' : ''}`, { type: 'button', dataset: { filter: 'pinned' }, 'aria-pressed': String(f.pinned), onClick: () => { f.pinned = !f.pinned; rerun(); } }, h('span', { text: t('pins.title') })),
      sort,
    ].filter(Boolean));
  }

  const filtered = () => !!(f.from || f.mentions || f.channel || f.has.size || f.after || f.before || f.pinned);

  /** Nach einer Änderung der Filter: neu zeichnen und – wenn es etwas zu suchen gibt – neu suchen. */
  function rerun() {
    renderChips();
    if (query || filtered() || input.value.trim()) run(true);
  }

  function filters() {
    return {
      author_id: f.from ? f.from.id : null,
      mentions: f.mentions ? f.mentions.id : null,
      has: [...f.has],
      after: f.after ? dayStart(f.after) : null,
      before: f.before ? dayStart(f.before, 1) : null,
      pinned: f.pinned || null,
      sort: f.sort,
    };
  }

  // ------------------------------------------------------------ Ergebnisse
  const channelName = (id) => {
    if (!guild || id === channel.id) return null;
    const c = store.channel(id);
    return c ? c.name : null;
  };

  async function run(fresh) {
    if (busy && !fresh) return;
    const mine = ++seq;
    if (fresh) {
      const text = input.value.trim();
      offset = 0;
      retries = 0;
      clearTimeout(timer);
      if (!text && !filtered()) {
        query = null;
        results.replaceChildren();
        more.hidden = true;
        status.textContent = t('search.enterTerm');
        return;
      }
      query = { text, scope: guild ? { guildId: guild.id, channelId: f.channel ? f.channel.id : null } : { channelId: channel.id }, filters: filters() };
      results.replaceChildren();
      status.replaceChildren(h('span.spinner'));
    }
    busy = true;
    more.disabled = true;
    let res;
    try {
      res = await api.searchMessages(query.scope, query.text, query.filters, offset);
    } catch (err) {
      if (mine !== seq) return;
      busy = false;
      more.disabled = false;
      status.textContent = t('search.failed', { error: errorText(err) });
      return;
    }
    if (mine !== seq || closed) return;
    busy = false;
    more.disabled = false;
    if (res.indexing) {
      // Discord baut den Index für diesen Server/Chat erst auf: kurz warten und erneut fragen
      status.textContent = t('search.indexing');
      if (retries++ < 5) timer = setTimeout(() => run(false), Math.round((res.retry_after || 2) * 1000));
      return;
    }
    const total = res.total || 0;
    for (const m of res.messages || []) {
      results.append(renderPreview(m, {
        guildId: guild ? guild.id : null,
        channelLabel: channelName(m.channel_id),
        onJump: (msg) => { dialog.close(); onJump(msg); },
      }));
    }
    offset += PAGE;
    status.textContent = total ? tn('search.count', total) : t('search.none');
    more.hidden = !(total > offset && (res.messages || []).length);
  }

  renderChips();
  if (start.from || start.text) run(true);
  return dialog;
}
