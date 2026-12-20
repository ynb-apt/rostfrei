// Eigener Status-Text: Emoji, Text und wann er wieder verschwindet.

import { h, emojiUrl, formatFull } from '../util.js';
import { icon } from '../icons.js';
import { modal, toast } from './overlay.js';
import { openEmojiPicker } from './emojipicker.js';
import { store } from '../store.js';
import { api, errorText } from '../api.js';
import { t, tn } from '../i18n.js';

/** Höchstlänge laut Discord */
const MAX_TEXT = 128;

/** Sekunden bis Mitternacht (Ortszeit), mindestens eine Minute. */
function untilMidnight() {
  const now = new Date();
  const end = new Date(now);
  end.setHours(24, 0, 0, 0);
  return Math.max(60, Math.round((end - now) / 1000));
}

/** Emoji eines Status-Texts als Element (Server-Emojis als Bild, ohne Medien als :name:). */
export function statusEmojiEl(cs) {
  if (!cs || !cs.emoji_name) return null;
  if (cs.emoji_id) {
    return store.settings.loadMedia !== false
      ? h('img.status-emoji', { src: emojiUrl(cs.emoji_id, false, 32), alt: `:${cs.emoji_name}:`, draggable: 'false' })
      : h('span.status-emoji', { text: `:${cs.emoji_name}:` });
  }
  return h('span.status-emoji', { text: cs.emoji_name });
}

/** Status-Text als Zeile (Emoji und Text). */
export function statusLineEl(cs) {
  return h('span.status-line', { title: (cs && cs.text) || '' }, statusEmojiEl(cs), cs && cs.text ? h('span.status-text', { text: cs.text }) : null);
}

/** Löscht den Status-Text. */
export async function clearCustomStatus(onDone = () => {}) {
  try {
    await api.setCustomStatus(null, null, null, null);
    store.customStatus = null;
    onDone();
    toast(t('customstatus.cleared'));
  } catch (err) {
    toast(errorText(err), 'error');
  }
}

/** Dialog zum Festlegen oder Ändern; onDone() nach dem Speichern. */
export function customStatusDialog(onDone = () => {}) {
  const cs = store.customStatus;
  // Gewähltes Emoji: { char } oder { id, name, animated }
  let emoji = null;
  if (cs && cs.emoji_name) emoji = cs.emoji_id ? { id: cs.emoji_id, name: cs.emoji_name, animated: false } : { char: cs.emoji_name };

  const input = h('input.field', {
    type: 'text', maxlength: String(MAX_TEXT), value: (cs && cs.text) || '', autocomplete: 'off',
    placeholder: t('customstatus.placeholder'), 'aria-label': t('customstatus.text'),
  });
  const emojiBtn = h('button.icon-btn.status-emoji-btn', { type: 'button', title: t('customstatus.emoji'), 'aria-label': t('customstatus.emoji') });
  const clearBtn = h('button.icon-btn.status-clear', { type: 'button', title: t('customstatus.clearInput'), 'aria-label': t('customstatus.clearInput') }, icon('x'));
  const counter = h('small.hint.status-count');

  // Wann der Status verschwindet
  const options = [
    ['today', t('customstatus.today')],
    ['14400', tn('time.hours', 4)],
    ['3600', tn('time.hours', 1)],
    ['1800', tn('time.minutes', 30)],
    ['never', t('customstatus.dontClear')],
  ];
  const keep = cs && cs.expires_at && cs.expires_at - Date.now() > 60_000;
  if (keep) options.unshift(['keep', t('customstatus.until', { time: formatFull(new Date(cs.expires_at)) })]);
  const preset = keep ? 'keep' : cs && !cs.expires_at ? 'never' : 'today';
  const select = h('select.field', { 'aria-label': t('customstatus.clearAfter') },
    options.map(([v, text]) => h('option', { value: v, text, selected: v === preset })));

  function renderEmoji() {
    if (emoji && emoji.id) {
      emojiBtn.replaceChildren(store.settings.loadMedia !== false
        ? h('img', { src: emojiUrl(emoji.id, emoji.animated, 48), alt: `:${emoji.name}:` })
        : h('span', { text: `:${emoji.name}:` }));
    } else if (emoji) {
      emojiBtn.replaceChildren(h('span', { text: emoji.char }));
    } else {
      emojiBtn.replaceChildren(icon('smile'));
    }
    const empty = !input.value.trim() && !emoji;
    clearBtn.hidden = empty;
    counter.textContent = `${[...input.value].length}/${MAX_TEXT}`;
  }
  emojiBtn.addEventListener('click', () => openEmojiPicker({
    anchor: emojiBtn,
    label: t('customstatus.emoji'),
    onPick: (e) => {
      emoji = e.id ? { id: e.id, name: e.name, animated: !!e.animated } : { char: e.char };
      renderEmoji();
      input.focus();
    },
  }));
  clearBtn.addEventListener('click', () => {
    emoji = null;
    input.value = '';
    renderEmoji();
    input.focus();
  });
  input.addEventListener('input', renderEmoji);

  const error = h('p.form-error', { role: 'alert', hidden: true });
  let saveBtn;
  async function save() {
    if (saveBtn.disabled) return;
    const text = input.value.trim();
    const name = emoji ? (emoji.id ? emoji.name : emoji.char) : null;
    let expiresIn = null;
    if (text || name) {
      const v = select.value;
      if (v === 'today') expiresIn = untilMidnight();
      else if (v === 'keep') expiresIn = Math.max(60, Math.round((cs.expires_at - Date.now()) / 1000));
      else if (v !== 'never') expiresIn = Number(v);
    }
    saveBtn.disabled = true;
    error.hidden = true;
    try {
      const result = await api.setCustomStatus(text || null, name, emoji && emoji.id ? emoji.id : null, expiresIn);
      store.customStatus = result || null;
      dlg.close();
      onDone();
    } catch (err) {
      error.textContent = errorText(err);
      error.hidden = false;
    } finally {
      saveBtn.disabled = false;
    }
  }

  const form = h('form.form-dialog.status-form', { onSubmit: (e) => { e.preventDefault(); save(); } },
    h('label.form-label', null, h('span', { text: t('customstatus.text') }),
      h('div.status-input', null, emojiBtn, input, clearBtn), counter),
    h('label.form-label', null, h('span', { text: t('customstatus.clearAfter') }), select),
    error);
  const dlg = modal({
    title: cs ? t('customstatus.edit') : t('customstatus.set'),
    body: form,
    footer: ({ close }) => [
      h('button.btn.ghost', { type: 'button', text: t('common.cancel'), onClick: () => close() }),
      saveBtn = h('button.btn.primary', { type: 'button', text: t('common.save'), onClick: () => save() }),
    ],
  });
  renderEmoji();
  setTimeout(() => input.focus(), 30);
  return dlg;
}
