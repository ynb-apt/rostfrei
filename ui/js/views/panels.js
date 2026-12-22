// Angepinnte Nachrichten.

import { h } from '../util.js';
import { icon } from '../icons.js';
import { popover, toast } from './overlay.js';
import { renderPreview } from './messages.js';
import { api, errorText } from '../api.js';
import { t } from '../i18n.js';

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

/** Hinweis, wenn ein Sprung nicht klappt. */
export function jumpFailed(err) {
  toast(t('search.jumpFailed', { error: errorText(err) }), 'error');
}
