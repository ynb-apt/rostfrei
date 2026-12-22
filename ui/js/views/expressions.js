// Servereinstellungen: Emojis, Sticker und Klänge verwalten.

import { h, emojiUrl, stickerUrl, mediaSrc, fileToBase64 } from '../util.js';
import { icon } from '../icons.js';
import { confirmDialog, toast } from './overlay.js';
import { formDialog, field, textInput, guard, imageDataUrl, pickImage, pickFile, emojiField } from './form.js';
import { group } from './pages.js';
import { errorText } from '../api.js';
import { store } from '../store.js';
import { t } from '../i18n.js';

// Plätze je Boost-Stufe
const EMOJIS = [50, 100, 150, 250];
const STICKERS = [5, 15, 30, 60];
const SOUNDS = [8, 24, 36, 48];
const MAX_SECONDS = 5.2;

const slots = (count, max) => t('expr.slots', { count, max });

/** In der Browser-Vorschau liegen die Bilder nicht bei Discord. */
const source = (x, url) => (window.__RF_MOCK__ && x.url) || url;

/** Aus dem Dateinamen ein gültiger Emoji-Name (2–32 Buchstaben, Ziffern, _). */
const cleanName = (name) => name.replace(/\.[^.]+$/, '').replace(/[^\w]+/g, '_').slice(0, 32).padEnd(2, '_');

export async function expressionsPage(ctx, admin) {
  const [emojis, stickers, sounds] = await Promise.all([
    admin.ask('emojis'), admin.ask('stickers'), admin.ask('sounds').then((r) => r.items || []),
  ]);
  const tier = admin.view.premium_tier;
  // Eigene Sachen darf ändern, wer sie hinzufügen darf; fremde nur mit dem Verwalten-Recht
  const mayEdit = (x) => admin.may(30) || (admin.may(43) && x.user && store.me && x.user.id === store.me.id);

  /** Eine Zeile mit Bild, Name und Knöpfen. */
  const row = (x, { picture, name, detail, edit, remove }) => h('div.admin-row', { dataset: { id: x.id || x.sound_id } },
    h('div.row-main.static', null, h('span.expr-pic', null, picture), h('span.row-name', null, name, detail ? h('small', { text: detail }) : null)),
    mayEdit(x) ? [
      h('button.icon-btn', { type: 'button', title: t('common.change'), 'aria-label': `${t('common.change')} ${name}`, onClick: edit }, icon('pencil')),
      h('button.icon-btn.danger', { type: 'button', title: t('common.delete'), 'aria-label': `${t('common.delete')}: ${name}`, onClick: async () => {
        if (await confirmDialog({ title: t('form.deleteTitle', { name }), text: t('form.deleteText'), confirmLabel: t('common.delete'), danger: true })
          && await guard(() => remove().then(() => true))) ctx.reload();
      } }, icon('trash')),
    ] : null);

  const section = (title, count, addLabel, onAdd, rows) => group(title,
    h('div.page-head', null, h('p.hint', { text: count }), h('button.btn.primary.small', { type: 'button', onClick: onAdd }, icon('plus'), addLabel)),
    h('div.admin-list', null, rows.length ? rows : h('div.list-empty', { text: t('expr.none') })));

  const still = emojis.filter((e) => !e.animated);
  const moving = emojis.filter((e) => e.animated);
  const emojiMax = admin.view.features.includes('MORE_EMOJI') ? Math.max(200, EMOJIS[tier]) : EMOJIS[tier];
  const emojiRow = (e) => row(e, {
    picture: h('img', { src: source(e, emojiUrl(e.id, e.animated, 48)), alt: '', loading: 'lazy' }), name: `:${e.name}:`, detail: e.user ? `@${e.user.username}` : null,
    edit: () => {
      const name = textInput(e.name, { max: 32 });
      formDialog({
        title: `:${e.name}:`, fields: [field(t('channel.name'), name)],
        onSubmit: async () => { await admin.ask('updateEmoji', { ids: { emoji: e.id }, body: { name: cleanName(name.value) } }); ctx.reload(); },
      });
    },
    remove: () => admin.ask('deleteEmoji', { ids: { emoji: e.id } }),
  });
  const addEmojis = async () => {
    const files = await pickImage(true);
    if (!files) return;
    let added = 0;
    for (const file of files) {
      try {
        const image = await imageDataUrl(file, { width: 128, fit: 'contain', maxKb: 256 });
        await admin.ask('createEmoji', { body: { name: cleanName(file.name), image } });
        added++;
      } catch (err) {
        toast(`${file.name}: ${errorText(err)}`, 'error', 6000);
      }
    }
    if (added) ctx.reload();
  };

  const stickerRow = (s) => {
    const url = source(s, stickerUrl(s));
    return row(s, {
      picture: url ? h('img', { src: url, alt: '', loading: 'lazy' }) : icon('sticker'), name: s.name, detail: s.description || null,
      edit: () => stickerDialog(ctx, admin, s),
      remove: () => admin.ask('deleteSticker', { ids: { sticker: s.id } }),
    });
  };
  const soundRow = (s) => row(s, {
    picture: h('button.icon-btn', {
      type: 'button', title: t('expr.play'), 'aria-label': `${t('expr.play')}: ${s.name}`,
      onClick: () => {
        const audio = new Audio(source(s, mediaSrc(`https://cdn.discordapp.com/soundboard-sounds/${s.sound_id}`)));
        audio.volume = Math.min(1, s.volume ?? 1);
        audio.play().catch((err) => toast(errorText(err), 'error'));
      },
    }, s.emoji_id ? h('img', { src: emojiUrl(s.emoji_id, false), alt: '' }) : s.emoji_name ? h('span', { text: s.emoji_name }) : icon('play')),
    name: s.name, detail: s.user ? `@${s.user.username}` : null,
    edit: () => soundDialog(ctx, admin, s),
    remove: () => admin.ask('deleteSound', { ids: { sound: s.sound_id } }),
  });

  return h('div', null,
    section(t('expr.emojis'), `${slots(still.length, emojiMax)} · ${t('expr.animated')}: ${slots(moving.length, emojiMax)}`, t('expr.addEmojis'), addEmojis, emojis.map(emojiRow)),
    section(t('sticker.title'), slots(stickers.length, STICKERS[tier]), t('expr.addSticker'), () => stickerDialog(ctx, admin), stickers.map(stickerRow)),
    section(t('soundboard.title'), slots(sounds.length, SOUNDS[tier]), t('expr.addSound'), () => soundDialog(ctx, admin), sounds.map(soundRow)));
}

/** Zeile zum Wählen einer Datei; read(file) prüft sie und liefert die data:-URL. */
function fileField(label, accept, read, onName) {
  let data = null;
  const name = h('span.hint', { text: t('expr.noFile') });
  const el = field(label, h('div.inline', null, h('button.btn.small', { type: 'button', onClick: async () => {
    const file = await pickFile(accept);
    if (!file) return;
    await guard(async () => {
      data = await read(file);
      name.textContent = file.name;
      onName(cleanName(file.name).replace(/_/g, ' ').trim());
    });
  } }, icon('upload'), t('expr.chooseFile')), name));
  return { el, value: () => data };
}

function stickerDialog(ctx, admin, s = null) {
  const name = textInput(s && s.name, { max: 30 });
  const description = textInput(s && s.description, { max: 100 });
  // Discord schlägt den Sticker bei diesem Emoji vor
  const tags = textInput(s && s.tags, { max: 200, placeholder: '😀' });
  const file = s ? null : fileField(t('sticker.title'), 'image/png,image/apng,image/gif', async (f) => {
    if (f.size > 512 * 1024) throw new Error(t('core.error.badSticker'));
    // Animierte PNGs und passende Bilder gehen unverändert hinaus, alles andere wird eingepasst
    const bytes = new Uint8Array(await f.arrayBuffer());
    const animated = f.type === 'image/gif' || new TextDecoder('latin1').decode(bytes.subarray(0, 4096)).includes('acTL');
    return animated ? `data:${f.type};base64,${await fileToBase64(f)}` : imageDataUrl(f, { width: 320, fit: 'contain', pad: true, maxKb: 512 });
  }, (n) => { if (!name.value) name.value = n.slice(0, 30); });
  return formDialog({
    title: s ? s.name : t('expr.addSticker'),
    fields: [file && file.el, field(t('channel.name'), name), field(t('form.description'), description), field(t('form.emoji'), tags)],
    onSubmit: async () => {
      if (file && !file.value()) throw new Error(t('expr.noFile'));
      const body = { name: name.value, description: description.value, tags: tags.value.trim() || name.value };
      if (s) await admin.ask('updateSticker', { ids: { sticker: s.id }, body });
      else await admin.ask('createSticker', { body: { ...body, file: file.value() } });
      ctx.reload();
    },
  });
}

/** Klang prüfen: Art an den ersten Bytes, Länge über ein Audio-Element. */
async function readSound(file) {
  const bytes = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const head = String.fromCharCode(...bytes);
  const mime = head === 'OggS' ? 'audio/ogg' : head.startsWith('ID3') || (bytes[0] === 0xff && bytes[1] >= 0xe0) ? 'audio/mpeg' : null;
  if (!mime || file.size > 512 * 1024) throw new Error(t('core.error.badSound'));
  const url = URL.createObjectURL(new Blob([file], { type: mime }));
  try {
    const seconds = await new Promise((resolve, reject) => {
      const audio = new Audio();
      audio.onloadedmetadata = () => resolve(audio.duration);
      audio.onerror = () => reject(new Error(t('core.error.badSound')));
      audio.src = url;
    });
    if (Number.isFinite(seconds) && seconds > MAX_SECONDS) throw new Error(t('expr.soundTooLong'));
  } finally {
    URL.revokeObjectURL(url);
  }
  return `data:${mime};base64,${await fileToBase64(file)}`;
}

function soundDialog(ctx, admin, s = null) {
  const name = textInput(s && s.name, { max: 32 });
  const volume = h('input', { type: 'range', min: '0', max: '1', step: '0.05', value: String(s ? s.volume ?? 1 : 1) });
  const emoji = emojiField({ id: s && s.emoji_id, name: s && s.emoji_name, guildId: admin.guild.id });
  const file = s ? null : fileField(t('audit.sound'), 'audio/mpeg,audio/ogg,.mp3,.ogg', readSound, (n) => { if (!name.value) name.value = n; });
  return formDialog({
    title: s ? s.name : t('expr.addSound'),
    fields: [file && file.el, field(t('channel.name'), name), h('div.form-label', null, h('span', { text: t('form.emoji') }), emoji.el), field(t('voice.volume'), volume)],
    onSubmit: async () => {
      if (file && !file.value()) throw new Error(t('expr.noFile'));
      const body = { name: name.value, volume: Number(volume.value), ...emoji.value() };
      if (s) await admin.ask('updateSound', { ids: { sound: s.sound_id }, body });
      else await admin.ask('createSound', { body: { ...body, sound: file.value() } });
      ctx.reload();
    },
  });
}
