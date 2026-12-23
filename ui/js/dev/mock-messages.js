// Testdaten der Browser-Vorschau für Nachrichten: Sprachnachrichten, Bilder,
// Uploads, Downloads, Aufnahme, gemerkte Nachrichten und Meldungen.

import { t } from '../i18n.js';

const later = (value, ms = 120) => new Promise((resolve) => setTimeout(() => resolve(value), ms));
const picture = (a, b, sign, w = 640, h = 420) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 640 420" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">`
  + `<stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="640" height="420" fill="url(#g)"/>`
  + `<text x="320" y="260" font-size="150" text-anchor="middle">${sign}</text></svg>`)}`;

/** Kurzer Ton als WAV (die Vorschau hat keinen Opus-Kodierer) */
function tone(seconds) {
  const rate = 8000;
  const n = Math.round(seconds * rate);
  const v = new DataView(new ArrayBuffer(44 + n));
  const text = (at, s) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF'); v.setUint32(4, 36 + n, true); text(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true); text(36, 'data'); v.setUint32(40, n, true);
  for (let i = 0; i < n; i++) v.setUint8(44 + i, 128 + Math.round(20 * Math.sin((i / rate) * 2 * Math.PI * (330 + 60 * Math.sin(i / 2500)))));
  return new Uint8Array(v.buffer);
}
/** Nachricht zum Übersetzen und was die Vorschau daraus macht */
const FRENCH = 'Salut ! Quelqu’un a déjà essayé la **nouvelle version** ? Chez moi elle démarre deux fois plus vite. https://example.org/notes';
const FRENCH_IN = {
  de: 'Hallo! Hat jemand schon die **neue Version** ausprobiert? Bei mir startet sie doppelt so schnell. https://example.org/notes',
  en: 'Hi! Has anyone tried the **new version** yet? For me it starts twice as fast. https://example.org/notes',
};
const TRANSLATABLE = 'af ar az be bg bn bs ca cs da de el en es et eu fa fi fr gl gu he hi hr hu id is it ja kn ko lt lv ml mr ms nb nl pl pt ro ru sk sl sq sr sv ta te th tl tr ug uk ur vi zh-Hans zh-Hant'.split(' ');
const packSize = (name) => (name.endsWith('-en') ? 17_800_000 : 24_100_000);
const base64 = (bytes) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
const levels = (n) => Uint8Array.from({ length: n }, (_, i) => Math.round(40 + 190 * Math.abs(Math.sin(i * 0.7) * Math.cos(i * 0.23))));

/** env: { L, msg, people, emit, fail, find(channelId, messageId), channels, cdn } aus mock.js */
export function messageHandlers(env) {
  const { L, msg, emit, fail, people: { ME, MARA, JONAS, LEA, SPAM } } = env;
  const MIN = 60_000;
  const saved = new Map();
  const staged = new Map();
  const cancelled = new Map();
  const packs = new Set();
  // ?teilen → eine andere App hat etwas geteilt (wie Shared.kt unter Android)
  let shared = new URLSearchParams(location.search).has('teilen') ? { text: L('Schau dir das an: https://example.org/bilder?utm_source=app', 'Look at this: https://example.org/pictures?utm_source=app'), files: [
    { name: 'IMG_2041.svg', mime: 'image/svg+xml', size: 0, readable: true, bytes: new TextEncoder().encode(decodeURIComponent(picture('#4b79a1', '#283e51', '🏔️').split(',')[1])) },
  ] } : null;
  let sharedFiles = [];
  let recording = null;

  const file = (id, name, type, size, extra = {}) => ({ id, filename: name, content_type: type, size, url: `https://cdn.discordapp.com/attachments/1/${id}/${encodeURIComponent(name)}`, proxy_url: `https://media.discordapp.net/attachments/1/${id}/${encodeURIComponent(name)}`, ...extra });
  const image = (id, name, src, w = 640, h = 420, extra = {}) => ({ ...file(id, name, 'image/svg+xml', 48_000 + Number(id)), url: src, proxy_url: src, width: w, height: h, ...extra });

  /** Kanal mit allem, was Nachrichten enthalten können */
  function mediaChannel(cid) {
    const code = L(
      '```rust\n/// Begrüßt jemanden.\npub fn gruss(name: &str) -> String {\n    // höflich bleiben\n    let mal = 3;\n    format!("Hallo, {name}!").repeat(mal)\n}\n```\n```diff\n- alt\n+ neu\n```\n```ansi\n\u001b[1;31mFehler:\u001b[0m Datei fehlt\n```',
      '```rust\n/// Greets someone.\npub fn greet(name: &str) -> String {\n    // stay polite\n    let times = 3;\n    format!("Hello, {name}!").repeat(times)\n}\n```\n```diff\n- old\n+ new\n```\n```ansi\n\u001b[1;31mError:\u001b[0m file missing\n```');
    return [
      msg(cid, MARA, FRENCH, 64 * MIN),
      msg(cid, JONAS, code, 58 * MIN),
      msg(cid, LEA, L('Drei Bilder vom Wochenende:', 'Three pictures from the weekend:'), 50 * MIN, { attachments: [
        image('31', L('berge.svg', 'mountains.svg'), picture('#4b79a1', '#283e51', '🏔️'), 640, 420, { description: L('Schneebedeckte Berge im Abendlicht', 'Snow-covered mountains at dusk') }),
        image('32', L('see.svg', 'lake.svg'), picture('#36d1dc', '#5b86e5', '🛶')),
        image('33', L('hochkant.svg', 'portrait.svg'), picture('#f7971e', '#ffd200', '🌻', 420, 640), 420, 640),
      ] }),
      msg(cid, MARA, '', 44 * MIN, { flags: 1 << 13, attachments: [file('34', 'voice-message.ogg', 'audio/ogg', 24_000, { duration_secs: 6.4, waveform: base64(levels(64)) })] }),
      msg(cid, JONAS, L('Hier die Aufnahme vom Vortrag', 'Here is the recording of the talk'), 40 * MIN, { attachments: [file('35', L('vortrag.mp3', 'talk.mp3'), 'audio/mpeg', 8_420_000)] }),
      msg(cid, SPAM, L('Schnell reich werden!!!', 'Get rich quick!!!'), 36 * MIN),
      msg(cid, SPAM, L('Nur heute!!!', 'Today only!!!'), 35 * MIN),
      msg(cid, LEA, '', 30 * MIN, { type: 3, call: { participants: [LEA.id, ME.id], ended_timestamp: new Date(Date.now() - 18 * MIN).toISOString() } }),
      msg(cid, MARA, '', 26 * MIN, { message_reference: { type: 1, channel_id: '400000000000000101', message_id: '1', guild_id: '300000000000000002' }, message_snapshots: [{ message: { content: L('Weitergeleitet mit Quelle', 'Forwarded with its source'), attachments: [], timestamp: new Date(Date.now() - 90 * MIN).toISOString() } }] }),
      msg(cid, JONAS, '', 22 * MIN, { type: 24, embeds: [{ type: 'auto_moderation_message', description: L('Das ist doch Mist hier', 'What a load of rubbish'), fields: [{ name: 'rule_name', value: L('Schimpfwörter', 'Swear words') }, { name: 'channel_id', value: '400000000000000101' }, { name: 'keyword', value: L('mist', 'rubbish') }] }] }),
      msg(cid, LEA, '', 16 * MIN, { type: 27, content: L('Fragerunde', 'Q&A') }),
      msg(cid, ME, L('Die Links dazu: https://example.org', 'The links: https://example.org'), 10 * MIN, { embeds: [{ type: 'link', url: 'https://example.org', title: 'Example Domain', description: L('Eine Beispielseite', 'An example page') }] }),
    ];
  }

  /** Sendet eine Datei zum Schein mit Fortschritt; lässt sich abbrechen. */
  async function upload(nonce, files) {
    const total = files.reduce((n, f) => n + (f.upload ? staged.get(f.upload) || 0 : Math.round((f.data || '').length * 0.75)), 0);
    if (!total) return;
    const steps = Math.min(12, Math.max(2, Math.round(total / 400_000)));
    for (let i = 1; i <= steps; i++) {
      await later(null, 120);
      if (cancelled.delete(nonce)) throw 'cancelled'; // eslint-disable-line no-throw-literal
      emit('rf:upload', { nonce, sent: Math.round((total * i) / steps), total });
    }
  }

  const node = (id, header, children, extra = {}) => ({ id, key: `K${id}`, header, subheader: null, info: null, button: null, elements: [], report_type: null, children, is_multi_select_required: false, is_auto_submit: false, ...extra });
  const reportMenu = (name) => ({
    name, version: '1.0', variant: '1', language: 'en', root_node_id: 1, success_node_id: 8, fail_node_id: 9,
    nodes: {
      1: node(1, L('Worum geht es?', 'What is this about?'), [[L('Ich mag es nicht', "I don't like it"), 2], [L('Beleidigung oder Belästigung', 'Abuse or harassment'), 3], [L('Spam', 'Spam'), 4]]),
      2: node(2, L('Du kannst die Person blockieren', 'You can block this person'), [], { subheader: L('Dann siehst du ihre Nachrichten nicht mehr.', "You won't see their messages anymore."), elements: [{ type: 'block_users', name: 'block', data: {}, should_submit_data: false }], button: { type: 'done', target: null } }),
      3: node(3, L('Was trifft zu?', 'What applies?'), [], { elements: [{ type: 'breadcrumbs', name: 'path', data: {}, should_submit_data: false }, { type: 'checkbox', name: 'why', data: [['insult', L('Beleidigung', 'Insults'), null], ['threat', L('Drohung', 'Threats'), L('Jemand droht mit Gewalt', 'Someone threatens violence')]], should_submit_data: true }], is_multi_select_required: true, button: { type: 'next', target: 5 } }),
      4: node(4, L('Meldung absenden?', 'Submit report?'), [], { elements: [{ type: 'message_preview', name: 'preview', data: {}, should_submit_data: false }], button: { type: 'submit', target: null } }),
      5: node(5, L('Möchtest du noch etwas sagen?', 'Anything to add?'), [], { elements: [{ type: 'free_text', name: 'text', data: { title: L('Beschreibung', 'Description'), placeholder: '', rows: 3, character_limit: 500 }, should_submit_data: true }], button: { type: 'submit', target: null } }),
      8: node(8, L('Danke für deine Meldung', 'Thanks for your report'), [], { subheader: L('Discord prüft sie.', 'Discord will review it.'), elements: [{ type: 'block_users', name: 'block', data: {}, should_submit_data: false }] }),
      9: node(9, L('Das hat nicht geklappt', 'That did not work'), []),
    },
  });

  const change = (ids, patch) => {
    const m = env.find(ids.channel, ids.message);
    if (!m) return fail(L('Unbekannte Nachricht', 'Unknown message'));
    Object.assign(m, patch(m));
    emit('rf:message_update', { ...m }, 60);
    return { ...m };
  };
  // Gemerkt: { channel_id, message_id, saved_at, due_at, message, local, passing } wie src-tauri/src/saved.rs
  const savedView = () => ({
    messages: Object.fromEntries([...saved.values()].map((x) => [x.message_id, x.due_at])),
    due: [...saved.values()].filter((x) => x.due_at && x.due_at <= Date.now()).length,
    local: [...saved.values()].filter((x) => x.local).length,
  });
  const savedChanged = () => {
    emit('rf:saved', savedView(), 30);
    for (const { due_at: at } of saved.values()) if (at > Date.now() && at - Date.now() < 3_600_000) setTimeout(() => emit('rf:saved', savedView()), at - Date.now() + 5);
    return null;
  };
  // ?ohne-nitro → Discord führt die Liste nicht
  const local = new URLSearchParams(location.search).has('ohne-nitro');
  const extra = {
    crosspost: (ids) => change(ids, (m) => ({ flags: (m.flags || 0) | 1 })),
    messageFlags: (ids, q, body) => change(ids, (m) => ({ flags: body.flags, embeds: body.flags & 4 ? [] : m._embeds || m.embeds, _embeds: m._embeds || m.embeds })),
    clearReactions: (ids) => { change(ids, () => ({ reactions: [] })); emit('rf:reaction_clear', { channel_id: ids.channel, message_id: ids.message }, 80); return null; },
    clearReaction: (ids) => {
      const key = (r) => (r.emoji.id ? `${r.emoji.name}:${r.emoji.id}` : r.emoji.name);
      const m = env.find(ids.channel, ids.message);
      const gone = (m.reactions || []).find((r) => key(r) === ids.emoji_key);
      m.reactions = (m.reactions || []).filter((r) => r !== gone);
      emit('rf:reaction_clear', { channel_id: ids.channel, message_id: ids.message, emoji: gone && gone.emoji }, 80);
      return null;
    },
    removeReaction: (ids) => { emit('rf:reaction', { channel_id: ids.channel, message_id: ids.message, emoji: { id: null, name: ids.emoji_key }, add: false, me: false }, 80); return null; },
    ...Object.fromEntries(['Message', 'User', 'Guild', 'Event'].flatMap((kind) => [
      [`reportMenu${kind}`, () => reportMenu(kind.toLowerCase())],
      [`report${kind}`, (ids, q, body) => (body.breadcrumbs.length ? { report_id: '1' } : fail(t('core.error.badInput')))],
    ])),
  };

  const handlers = {
    stage_chunk: ({ id, data }) => {
      const key = id || `u${Math.random().toString(36).slice(2)}`;
      staged.set(key, (staged.get(key) || 0) + Math.round(data.length * 0.75));
      return key;
    },
    cancel_transfer: ({ id }) => { cancelled.set(id, true); return null; },
    async download({ id, url, name }) {
      const total = 3_400_000;
      for (let i = 1; i <= 8; i++) {
        await later(null, 110);
        if (cancelled.delete(id)) throw 'cancelled'; // eslint-disable-line no-throw-literal
        emit('rf:download', { id, received: Math.round((total * i) / 8), total });
      }
      if (/kaputt|broken/.test(url)) return fail(L('Netzwerkfehler', 'Network error'));
      return { name: name || 'datei', path: `/home/rostfan/Downloads/${name || 'datei'}` };
    },
    translate_languages: () => ({ languages: TRANSLATABLE, installed: [...packs].sort().map((name) => ({ name, size: Math.round(packSize(name) * 1.6) })) }),
    /** Errät Französisch an seinen Zeichen; alles andere gilt als Sprache der Vorschau. */
    translate_text: ({ text, to, from }) => {
      const found = from || (/[àâçéèêëîïôûùœ]|\b(je|est|une|les|vous)\b/i.test(text) ? 'fr' : /\p{L}{4}/u.test(text) ? L('de', 'en') : null);
      if (!found || found === to) return later({ from: found, text: null, missing: [] }, 60);
      const route = [found === 'en' ? null : `${found}-en`, to === 'en' ? null : `en-${to}`].filter(Boolean);
      const missing = route.filter((name) => !packs.has(name)).map((name) => ({ name, size: packSize(name) }));
      const answer = text === FRENCH ? FRENCH_IN[to] || FRENCH_IN.en : `[${found} → ${to}] ${text}`;
      return later({ from: found, text: missing.length ? null : answer, missing }, 250);
    },
    async fetch_packs({ id, names }) {
      const total = names.reduce((sum, name) => sum + packSize(name), 0);
      for (let i = 1; i <= 10; i++) {
        await later(null, 90);
        if (cancelled.delete(id)) throw 'cancelled'; // eslint-disable-line no-throw-literal
        emit('rf:packs', { id, received: Math.round((total * i) / 10), total });
      }
      names.forEach((name) => packs.add(name));
      return null;
    },
    remove_pack: ({ name }) => { packs.delete(name); return null; },
    take_shared: () => {
      if (!shared) return null;
      sharedFiles = shared.files.map((f) => f.bytes);
      const answer = { text: shared.text, files: shared.files.map(({ bytes, ...f }) => ({ ...f, size: bytes ? bytes.length : f.size })) };
      shared = null;
      return answer;
    },
    read_shared: ({ file: i, at }) => later(new Blob([sharedFiles[i].slice(at, at + 4_194_304)]), 60),
    drop_shared: () => { sharedFiles = []; return null; },
    show_download: ({ path }) => { console.info('[Vorschau] Würde zeigen:', path); return null; },
    fetch_media: () => later(new Blob([tone(6)]), 200),
    record_start: () => {
      if (recording) clearInterval(recording.timer);
      const start = Date.now();
      recording = { start, timer: setInterval(() => emit('rf:record', { level: 0.15 + 0.8 * Math.abs(Math.sin(Date.now() / 260) * Math.cos(Date.now() / 730)), seconds: (Date.now() - start) / 1000 }), 100) };
      return later(null, 80);
    },
    record_stop: ({ keep }) => {
      if (!recording) return null;
      clearInterval(recording.timer);
      const seconds = Math.max(0.3, (Date.now() - recording.start) / 1000);
      recording = null;
      return keep ? later({ data: base64(tone(Math.min(seconds, 8))), duration: seconds, waveform: base64(levels(Math.min(256, Math.ceil(seconds * 10)))) }, 60) : null;
    },
    saved_state: savedView,
    saved_list: () => later([...saved.values()].sort((a, b) => (a.due_at || Infinity) - (b.due_at || Infinity) || b.saved_at - a.saved_at), 40),
    save_message: ({ channelId, messageId, dueAt, message }) => {
      const old = saved.get(messageId);
      saved.set(messageId, {
        channel_id: channelId, message_id: messageId, saved_at: Date.now(), due_at: dueAt, local,
        message: env.find(channelId, messageId) || message, passing: !!dueAt && (!old || old.passing),
      });
      return savedChanged();
    },
    unsave_message: ({ messageId }) => { saved.delete(messageId); return savedChanged(); },
    finish_reminder: ({ messageId }) => {
      const old = saved.get(messageId);
      if (old && old.passing) saved.delete(messageId);
      else if (old) old.due_at = null;
      return savedChanged();
    },
  };
  return { handlers, extra, mediaChannel, upload };
}

/** Passt eine Nachricht zu den Filtern der Suche? */
export function matches(m, content, f = {}) {
  const has = {
    image: () => (m.attachments || []).some((a) => (a.content_type || '').startsWith('image/')),
    video: () => (m.attachments || []).some((a) => (a.content_type || '').startsWith('video/')),
    sound: () => (m.attachments || []).some((a) => (a.content_type || '').startsWith('audio/')),
    file: () => (m.attachments || []).length > 0,
    link: () => /https?:\/\//.test(m.content || ''),
    embed: () => (m.embeds || []).length > 0,
    sticker: () => (m.sticker_items || []).length > 0,
    poll: () => !!m.poll,
    snapshot: () => (m.message_snapshots || []).length > 0,
  };
  const at = new Date(m.timestamp).getTime();
  return (!content || (m.content || '').toLowerCase().includes(content))
    && (!f.author_id || m.author.id === f.author_id)
    && (!f.mentions || (m.mentions || []).some((u) => u.id === f.mentions) || (m.content || '').includes(`<@${f.mentions}>`))
    && (f.has || []).every((x) => has[x]())
    && (!f.after || at >= f.after) && (!f.before || at < f.before)
    && (!f.pinned || m.pinned);
}
