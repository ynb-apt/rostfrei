// Formularbausteine für alle Dialoge: Felder, Auswahl, Bilddateien, Fehlermeldungen.

import { h, avatarEl, emojiUrl, fileToBase64 } from '../util.js';
import { icon } from '../icons.js';
import { modal, toast } from './overlay.js';
import { openEmojiPicker } from './emojipicker.js';
import { api, errorText } from '../api.js';
import { t, tn } from '../i18n.js';

/** Dauer in Sekunden als kurzer Text („15 Minuten“, „1 Woche“). */
export function durationText(s) {
  if (s < 0) return t('time.forever');
  if (s === 0) return t('time.never');
  if (s < 60) return tn('time.seconds', s);
  if (s < 3600) return tn('time.minutes', s / 60);
  if (s < 86400) return tn('time.hours', s / 3600);
  if (s % 604800 === 0) return tn('time.weeks', s / 604800);
  return tn('time.days', s / 86400);
}

let formSeq = 0;

/**
 * Dialog mit Formular; onSubmit() darf werfen (Meldung erscheint im Dialog)
 * und false liefern, damit der Dialog offen bleibt.
 */
export function formDialog({ title, intro = null, fields, submitLabel = t('common.save'), danger = false, wide = false, onSubmit, onClose }) {
  const id = `rf-form-${++formSeq}`;
  const error = h('p.form-error', { role: 'alert', hidden: true });
  const form = h('form.form-dialog', { id, onSubmit: (e) => { e.preventDefault(); run(); } },
    intro ? h('p', { text: intro }) : null, fields, error);
  let submitBtn;
  const dlg = modal({
    title,
    wide,
    onClose,
    body: form,
    footer: ({ close }) => [
      h('button.btn.ghost', { type: 'button', text: t('common.cancel'), onClick: () => close() }),
      submitBtn = h(`button.btn.${danger ? 'danger' : 'primary'}`, { type: 'submit', form: id, text: submitLabel }),
    ],
  });
  async function run() {
    if (submitBtn.disabled) return;
    submitBtn.disabled = true;
    error.hidden = true;
    try {
      const keep = await onSubmit();
      if (keep !== false) dlg.close();
    } catch (err) {
      error.textContent = errorText(err);
      error.hidden = false;
    } finally {
      submitBtn.disabled = false;
    }
  }
  setTimeout(() => form.querySelector('input:not([type=hidden]):not([type=checkbox]):not([type=radio]), textarea, select')?.focus(), 30);
  return dlg;
}

export function field(label, control, hint = null) {
  return h('label.form-label', null, h('span', { text: label }), control, hint ? h('small.hint', { text: hint }) : null);
}

export function textInput(value, { max = 100, placeholder = '' } = {}) {
  return h('input.field', { type: 'text', value: value || '', maxlength: String(max), placeholder, autocomplete: 'off' });
}

export function selectInput(options, value) {
  return h('select.field', null, options.map(([v, text]) => h('option', { value: String(v), text, selected: String(v) === String(value) })));
}

export function checkRow(label, checked, hint = null) {
  const input = h('input', { type: 'checkbox', checked: !!checked });
  const row = h('label.check-row', null, input, h('span', null, h('b', { text: label }), hint ? h('small', { text: hint }) : null));
  return { row, input };
}

export function reasonField() {
  const input = h('textarea.field', { rows: '2', maxlength: '512', placeholder: t('mod.reasonPlaceholder') });
  return { el: field(t('mod.reason'), input), value: () => input.value.trim() || null };
}

export async function guard(fn, okText = null) {
  try {
    const r = await fn();
    if (okText) toast(okText);
    return r;
  } catch (err) {
    toast(errorText(err), 'error', 6000);
    return undefined;
  }
}

/** Fragt unter Android nach der Erlaubnis für Benachrichtigungen; false: abgelehnt. */
export async function allowNotifications() {
  try {
    const result = await api.requestNotificationPermission();
    if (String(result).startsWith('denied')) {
      toast(t('settings.notify.denied'), 'error', 6000);
      return false;
    }
  } catch {
    /* Desktop ohne Rückfrage */
  }
  return true;
}

const BLOB_KB = 1024;

function loadImage(file) {
  const url = URL.createObjectURL(file);
  return new Promise((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error(t('editprofile.badImage')));
    i.src = url;
  }).finally(() => URL.revokeObjectURL(url));
}

/**
 * Bild aus einer Datei als data:-URL, höchstens width × height Pixel.
 * fit 'cover' schneidet auf das Seitenverhältnis zu, 'contain' behält das ganze Bild
 * (mit pad auf voller Fläche). GIFs bleiben, wie sie sind, bis maxKb.
 */
export async function imageDataUrl(file, { width = 512, height = width, fit = 'cover', pad = false, maxKb = 8192 } = {}) {
  if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) throw new Error(t('editprofile.badImage'));
  if (file.type === 'image/gif') {
    if (file.size > maxKb * BLOB_KB) throw new Error(t('form.tooLarge', { max: maxKb }));
    return `data:image/gif;base64,${await fileToBase64(file)}`;
  }
  const img = await loadImage(file);
  const [iw, ih] = [img.naturalWidth, img.naturalHeight];
  if (!iw || !ih) throw new Error(t('editprofile.badImage'));
  const canvas = document.createElement('canvas');
  const draw = canvas.getContext('2d');
  if (fit === 'cover') {
    const crop = Math.min(iw / width, ih / height);
    const scale = Math.min(1, 1 / crop);
    canvas.width = Math.round(crop * width * scale);
    canvas.height = Math.round(crop * height * scale);
    draw.drawImage(img, (iw - crop * width) / 2, (ih - crop * height) / 2, crop * width, crop * height, 0, 0, canvas.width, canvas.height);
  } else {
    const scale = Math.min(1, width / iw, height / ih);
    const [w, hh] = [Math.max(1, Math.round(iw * scale)), Math.max(1, Math.round(ih * scale))];
    canvas.width = pad ? width : w;
    canvas.height = pad ? height : hh;
    draw.drawImage(img, (canvas.width - w) / 2, (canvas.height - hh) / 2, w, hh);
  }
  const url = canvas.toDataURL('image/png');
  if (url.length * 0.75 > maxKb * BLOB_KB) throw new Error(t('form.tooLarge', { max: maxKb }));
  return url;
}

export function pickImage(multiple = false) {
  return pickFile('image/png,image/jpeg,image/gif,image/webp', multiple);
}

/** Datei auswählen → File, bei multiple → File[]; null, wenn abgebrochen. */
export function pickFile(accept, multiple = false) {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept, multiple, hidden: true });
    input.addEventListener('change', () => {
      const files = [...(input.files || [])];
      resolve(files.length ? (multiple ? files : files[0]) : null);
      input.remove();
    });
    // Abbrechen im Dateidialog
    input.addEventListener('cancel', () => {
      resolve(null);
      input.remove();
    });
    document.body.append(input);
    input.click();
  });
}

/**
 * Bild ändern oder entfernen. value(): undefined = unverändert, null = entfernt,
 * sonst die data:-URL. Meldet Änderungen als change-Ereignis.
 */
export function imageField({ url, name, seed, options = {}, wide = false }) {
  let value;
  const el = h('div.icon-preview');
  const set = (v) => {
    value = v;
    render();
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  function render() {
    const now = value === undefined ? url : value;
    const picture = wide
      ? h('div.wide-preview', null, now ? h('img', { src: now, alt: '' }) : icon('image'))
      : avatarEl(now, name, seed, 'lg');
    el.replaceChildren(picture, h('div.icon-actions', null,
      h('button.btn.small', { type: 'button', onClick: async () => {
        const file = await pickImage();
        if (file) await guard(async () => set(await imageDataUrl(file, options)));
      } }, icon('image'), t('server.changeIcon')),
      now ? h('button.btn.ghost.small', { type: 'button', text: t('server.removeIcon'), onClick: () => set(url ? null : undefined) }) : null));
  }
  render();
  return { el, value: () => value };
}

/** Knopf, der ein Emoji auswählt. value(): { emoji_id, emoji_name } (beides null: keins). */
export function emojiField({ id = null, name = null, guildId = null }) {
  let now = { emoji_id: id || null, emoji_name: name || null };
  const btn = h('button.icon-btn.status-emoji-btn', { type: 'button', title: t('emoji.title'), 'aria-label': t('emoji.title') });
  function render() {
    btn.replaceChildren(now.emoji_id ? h('img', { src: emojiUrl(now.emoji_id, false), alt: '' }) : now.emoji_name ? h('span', { text: now.emoji_name }) : icon('smile'));
  }
  const set = (next) => {
    now = next;
    render();
    btn.dispatchEvent(new Event('change', { bubbles: true }));
  };
  btn.addEventListener('click', () => openEmojiPicker({
    anchor: btn, guildId, onPick: (e) => set(e.id ? { emoji_id: e.id, emoji_name: null } : { emoji_id: null, emoji_name: e.char }),
  }));
  render();
  const el = h('div.inline', null, btn, h('button.btn.ghost.small', { type: 'button', text: t('common.remove'), onClick: () => set({ emoji_id: null, emoji_name: null }) }));
  return { el, value: () => now };
}
