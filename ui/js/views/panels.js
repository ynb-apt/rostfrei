// Angepinnte Nachrichten und Nachrichtensuche.

import { h } from '../util.js';
import { icon } from '../icons.js';
import { popover, modal, toast } from './overlay.js';
import { renderPreview } from './messages.js';
import { store } from '../store.js';
import { api, errorText } from '../api.js';
import { t, tn } from '../i18n.js';

const SEARCH_PAGE = 25;

// ---------------------------------------------------------------- Angepinnt

/**
 * Liste der angepinnten Nachrichten eines Kanals.
 * channel: Kanal aus dem Store; onJump(m); canPin: darf lösen; onUnpin(m) → Promise
 * Liefert { close, reload } – reload() z. B. bei rf:pins_update.
 */
export function showPins({ channel, anchor, onJump, canPin, onUnpin }) {
  const guildId = channel.isDm ? null : channel.guildId;
  const list = h('div.panel-list', { 'aria-live': 'polite' });
  const { close, el, reposition } = popover({ anchor, label: t('pins.title'), className: 'list-card' });
  el.append(
    h('div.panel-head', null, icon('pin'), h('h3', { text: t('pins.title') }),
      h('button.icon-btn', { type: 'button', title: t('common.close'), 'aria-label': t('common.close'), onClick: () => close() }, icon('x'))),
    list);
  let seq = 0;

  async function reload() {
    const mine = ++seq;
    if (!list.firstChild) list.replaceChildren(h('div.panel-empty', null, h('span.spinner')));
    reposition();
    let pins;
    try {
      pins = await api.getPins(channel.id);
    } catch (err) {
      if (mine !== seq) return;
      list.replaceChildren(h('div.panel-empty', null, h('p', { text: t('pins.failed', { error: errorText(err) }) }),
        h('button.btn', { type: 'button', text: t('common.retry'), onClick: () => { list.replaceChildren(); reload(); } })));
      reposition();
      return;
    }
    if (mine !== seq || !el.isConnected) return;
    if (!pins.length) {
      list.replaceChildren(h('div.panel-empty', null, icon('pin'), h('p', { text: t('pins.empty') })));
    } else {
      list.replaceChildren(...pins.map((m) => renderPreview(m, {
        guildId,
        onJump: (msg) => { close(); onJump(msg); },
        extra: canPin ? h('button.icon-btn', {
          type: 'button', title: t('pins.unpin'), 'aria-label': t('pins.unpin'),
          onClick: async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true;
            try {
              await onUnpin(m);
              reload();
            } catch {
              btn.disabled = false;
            }
          },
        }, icon('x')) : null,
      })));
    }
    reposition();
  }

  reload();
  return { close, reload, channelId: channel.id, isOpen: () => el.isConnected };
}

// ------------------------------------------------------------------- Suche

/**
 * Suche in einem Server (optional nur im aktuellen Kanal) oder einer Direktnachricht.
 * onJump(m) springt zur Nachricht (auch in einem anderen Kanal).
 */
export function showSearch({ channel, onJump }) {
  const guild = channel.isDm ? null : store.guild(channel.guildId);
  const input = h('input.field', {
    type: 'search', placeholder: t('search.placeholder'), 'aria-label': t('search.placeholder'),
    maxlength: '512', enterkeyhint: 'search', autocomplete: 'off',
  });
  const scope = guild ? h('select.field.search-scope', { 'aria-label': t('search.scope') },
    h('option', { value: 'guild', text: t('search.wholeServer', { name: guild.name }) }),
    h('option', { value: 'channel', text: `#${channel.name}` })) : null;
  const status = h('div.search-status', { role: 'status' });
  const results = h('div.panel-list.search-results');
  const more = h('button.btn.block', { type: 'button', hidden: true, text: t('search.more'), onClick: () => run(false) });

  let offset = 0;
  let total = 0;
  let query = '';
  let busy = false;
  let retries = 0;
  let timer = null;
  let closed = false;

  const dialog = modal({
    title: guild ? t('search.titleServer', { name: guild.name }) : t('search.titleDm', { name: channel.name }),
    wide: true,
    onClose: () => { closed = true; clearTimeout(timer); },
    body: () => h('div.search', null,
      h('form.search-form', { onSubmit: (e) => { e.preventDefault(); run(true); } },
        h('div.search-row', null, input, h('button.btn.primary', { type: 'submit' }, icon('search'), t('search.go'))),
        scope),
      status, results, more),
  });
  dialog.card.classList.add('search-modal');
  setTimeout(() => input.focus(), 30);

  const channelName = (id) => {
    if (!guild || id === channel.id) return null;
    const c = store.channel(id);
    return c ? c.name : null;
  };

  async function run(fresh) {
    if (busy) return;
    if (fresh) {
      query = input.value.trim();
      offset = 0;
      retries = 0;
      clearTimeout(timer);
    }
    if (!query) {
      status.textContent = t('search.enterTerm');
      return;
    }
    busy = true;
    more.disabled = true;
    if (fresh) {
      results.replaceChildren();
      status.replaceChildren(h('span.spinner'));
    }
    let res;
    try {
      const target = guild
        ? { guildId: guild.id, channelId: scope && scope.value === 'channel' ? channel.id : null }
        : { channelId: channel.id };
      res = await api.searchMessages(target, query, null, offset);
    } catch (err) {
      busy = false;
      more.disabled = false;
      status.textContent = t('search.failed', { error: errorText(err) });
      return;
    }
    busy = false;
    more.disabled = false;
    if (closed) return;
    if (res.indexing) {
      // Discord baut den Index für diesen Server/Chat erst auf: kurz warten und erneut fragen
      status.textContent = t('search.indexing');
      if (retries++ < 5) timer = setTimeout(() => run(false), Math.round((res.retry_after || 2) * 1000));
      return;
    }
    total = res.total || 0;
    for (const m of res.messages || []) {
      results.append(renderPreview(m, {
        guildId: guild ? guild.id : null,
        channelLabel: channelName(m.channel_id),
        onJump: (msg) => { dialog.close(); onJump(msg); },
      }));
    }
    offset += SEARCH_PAGE;
    status.textContent = total ? tn('search.count', total) : t('search.none');
    more.hidden = !(total > offset && (res.messages || []).length);
  }

  return dialog;
}

/** Hinweis, wenn ein Sprung nicht klappt. */
export function jumpFailed(err) {
  toast(t('search.jumpFailed', { error: errorText(err) }), 'error');
}
