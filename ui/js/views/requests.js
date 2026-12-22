// Nachrichtenanfragen: Direktnachrichten von Leuten, mit denen du nicht befreundet bist.
// Annehmen macht daraus eine normale Unterhaltung, Ablehnen lässt sie verschwinden
// (die Person erfährt davon nichts).

import { h, avatarEl, userAvatarUrl, snowflakeDate, formatMessageTime } from '../util.js';
import { icon } from '../icons.js';
import { modal, confirmDialog, toast } from './overlay.js';
import { store } from '../store.js';
import { api, errorText } from '../api.js';
import { t, tn } from '../i18n.js';

/** Offene Anfragen, Spam zuletzt. */
export function messageRequests() {
  return store.dms.filter((d) => d.request).sort((a, b) => Number(!!a.spam) - Number(!!b.spam));
}

export async function acceptRequest(dm) {
  try {
    await api.acceptMessageRequest(dm.id);
    toast(t('requests.accepted', { name: dm.name }));
    return true;
  } catch (err) {
    toast(errorText(err), 'error');
    return false;
  }
}

export async function rejectRequest(dm) {
  const ok = await confirmDialog({
    title: t('requests.rejectTitle'),
    text: t('requests.rejectText', { name: dm.name }),
    confirmLabel: t('requests.reject'),
    danger: true,
  });
  if (!ok) return false;
  try {
    await api.rejectMessageRequest(dm.id);
    toast(t('requests.rejected'));
    return true;
  } catch (err) {
    toast(errorText(err), 'error');
    return false;
  }
}

function avatarOf(dm, size = 40) {
  const first = dm.recipients[0];
  return avatarEl(first ? userAvatarUrl(first, size) : null, dm.name, first ? first.id : dm.id, 'xs');
}

/** Liste aller Anfragen; `onOpen(channelId)` zeigt eine Unterhaltung an. */
export function requestsDialog({ onOpen }) {
  const list = h('div.pick-list.request-list', { 'aria-live': 'polite' });
  // Erledigte gleich ausblenden – die neue Liste von Discord kommt erst etwas später
  const handled = new Set();
  let dlg = null;

  function render() {
    const all = messageRequests().filter((dm) => !handled.has(dm.id));
    if (!all.length) {
      list.replaceChildren(h('div.list-empty', { text: t('requests.none') }));
      return;
    }
    list.replaceChildren(...all.map((dm) => {
      const when = dm.last_message_id ? formatMessageTime(snowflakeDate(dm.last_message_id)) : null;
      const busy = (btn, fn) => async () => {
        btn.disabled = true;
        const done = await fn(dm);
        btn.disabled = false;
        if (!done) return;
        handled.add(dm.id);
        if (dlg.card.isConnected) render();
      };
      const accept = h('button.btn.small.primary', { type: 'button', text: t('requests.accept') });
      const reject = h('button.btn.small.ghost', { type: 'button', text: t('requests.reject') });
      accept.addEventListener('click', busy(accept, acceptRequest));
      reject.addEventListener('click', busy(reject, rejectRequest));
      return h('div.pick-row.request-row', null,
        h('button.request-open', {
          type: 'button',
          title: t('requests.view'),
          onClick: () => { dlg.close(); onOpen(dm.id); },
        },
        avatarOf(dm),
        h('span.pick-name', null, dm.name,
          dm.spam ? h('small.request-spam', null, icon('warn'), t('requests.spam')) : null,
          when ? h('small', { text: when }) : null)),
        h('span.request-actions', null, reject, accept));
    }));
  }

  dlg = modal({
    title: t('requests.title'),
    body: h('div.picker-form', null, h('p.hint', { text: t('requests.intro') }), list),
  });
  render();
  return dlg;
}

/** Leiste statt des Eingabefelds, solange die Anfrage offen ist. */
export function requestBar(dm) {
  const accept = h('button.btn.primary', { type: 'button', text: t('requests.accept') });
  const reject = h('button.btn.ghost', { type: 'button', text: t('requests.reject') });
  accept.addEventListener('click', async () => {
    accept.disabled = true;
    if (!(await acceptRequest(dm))) accept.disabled = false;
  });
  reject.addEventListener('click', async () => {
    reject.disabled = true;
    if (!(await rejectRequest(dm))) reject.disabled = false;
  });
  return h('div.request-bar', { role: 'region', 'aria-label': t('requests.title') },
    h('div.request-bar-text', null,
      h('b', { text: t('requests.barTitle', { name: dm.name }) }),
      h('span', { text: dm.spam ? t('requests.barSpam') : t('requests.barText') })),
    h('div.request-bar-actions', null, reject, accept));
}

/** Eintrag „Nachrichtenanfragen“ für die Seitenleiste. */
export function requestsCount() {
  return store.dms.filter((d) => d.request && !d.spam).length;
}

export const requestsLabel = (n) => tn('requests.count', n);
