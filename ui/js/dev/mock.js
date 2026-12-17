// Nur für die Vorschau im Browser (ohne Tauri): ahmt den Rust-Kern mit
// erfundenen Beispieldaten nach. In der App wird diese Datei nie geladen.
// ?login  → mit dem Anmeldebildschirm starten
// ?still  → keine simulierten eingehenden Nachrichten

window.__RF_MOCK__ = true;

const params = new URLSearchParams(location.search);
const EPOCH = 1420070400000n;
let seq = 0;
const sf = (msAgo = 0) => (((BigInt(Date.now() - Math.round(msAgo)) - EPOCH) << 22n) | BigInt(seq++ % 4096)).toString();
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

// ------------------------------------------------------------------- Daten
const user = (id, username, global_name, bot = false) => ({ id, username, global_name, avatar: null, discriminator: '0', bot });
const ME = user('100000000000000001', 'rostfan', 'Du');
const MARA = user('100000000000000002', 'mara.k', 'Mara');
const JONAS = user('100000000000000003', 'jonas_dev', 'Jonas');
const BOT = user('100000000000000004', 'rostbot', null, true);
const LEA = user('100000000000000005', 'lea', 'Lea');
const COLORS = { [MARA.id]: 0x69db7c, [JONAS.id]: 0x4dabf7, [BOT.id]: 0xffa94d };
const ROLES = { '200000000000000001': { name: 'Moderation', color: 0x4dabf7 } };

const G1 = '300000000000000001';
const G2 = '300000000000000002';
const G3 = '300000000000000003';

const guilds = [
  { id: G1, name: 'Rostschmiede', icon: null, unread: true, mentions: 2, muted: false, unavailable: false },
  { id: G2, name: 'Linux-Café', icon: null, unread: true, mentions: 0, muted: false, unavailable: false },
  { id: G3, name: 'Datenschutz-Ecke', icon: null, unread: false, mentions: 0, muted: true, unavailable: false },
];

const chan = (id, name, kind, parent_id, extra = {}) => ({
  id, name, kind, parent_id, topic: null, nsfw: false, can_send: true, can_attach: true, can_react: true,
  can_manage_messages: false, unread: false, mentions: 0, muted: false, slowmode: 0, ...extra,
});

const channels = {
  [G1]: [
    chan('400000000000000001', 'regeln', 0, null, { can_send: false, can_react: false, topic: 'Bitte lesen, bevor du loslegst.' }),
    chan('400000000000000010', 'Allgemein', 4, null),
    chan('400000000000000011', 'allgemein', 0, '400000000000000010', { unread: true, mentions: 2, topic: 'Alles rund um **Rust** – sei nett! Fragen gerne in <#400000000000000021>.' }),
    chan('400000000000000012', 'ankündigungen', 5, '400000000000000010', { can_send: false }),
    chan('400000000000000013', 'off-topic', 0, '400000000000000010', { unread: true }),
    chan('400000000000000020', 'Projekte', 4, null),
    chan('400000000000000021', 'hilfe', 0, '400000000000000020', { topic: 'Kompilerfehler? Her damit.' }),
    chan('400000000000000022', 'showcase', 0, '400000000000000020', { muted: true, unread: true }),
    chan('400000000000000030', 'Sprachkanäle', 4, null),
    chan('400000000000000031', 'Lounge', 2, '400000000000000030'),
  ],
  [G2]: [
    chan('400000000000000101', 'willkommen', 0, null),
    chan('400000000000000102', 'distros', 0, null, { unread: true }),
    chan('400000000000000103', 'dotfiles', 0, null),
  ],
  [G3]: [
    chan('400000000000000201', 'allgemein', 0, null),
    chan('400000000000000202', 'werkzeuge', 0, null),
  ],
};

const dms = [
  { id: '500000000000000001', kind: 1, name: 'Mara', icon: null, recipients: [MARA], last_message_id: sf(5 * MIN), unread: true, mentions: 1, muted: false },
  { id: '500000000000000003', kind: 3, name: 'Wochenende 🏕️', icon: null, recipients: [MARA, JONAS, LEA], last_message_id: sf(3 * HOUR), unread: false, mentions: 0, muted: false },
  { id: '500000000000000002', kind: 1, name: 'Jonas', icon: null, recipients: [JONAS], last_message_id: sf(2 * DAY), unread: false, mentions: 0, muted: false },
];

const IMG = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">'
  + '<defs><linearGradient id="a" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f4a261"/><stop offset="1" stop-color="#e76f51"/></linearGradient></defs>'
  + '<rect width="640" height="360" fill="url(#a)"/><circle cx="470" cy="120" r="46" fill="#ffe8a3"/>'
  + '<path d="M0 300 L140 190 L260 280 L380 170 L520 290 L640 220 L640 360 L0 360Z" fill="#3d2c29"/></svg>');
const THUMB = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" rx="12" fill="#e8590c"/>'
  + '<text x="40" y="52" font-size="34" text-anchor="middle" fill="#fff" font-family="sans-serif">R</text></svg>');

function msg(channelId, author, content, msAgo, extra = {}) {
  return {
    id: sf(msAgo), channel_id: channelId, author, content, timestamp: iso(msAgo), edited_timestamp: null,
    type: 0, attachments: [], embeds: [], mentions: [], reactions: [], pinned: false,
    rf_name: author.global_name || author.username, rf_color: COLORS[author.id] ?? null,
    rf_guild_avatar: null, rf_mention_names: {}, rf_roles: {}, rf_mentions_me: false,
    ...extra,
  };
}

const CHATTER = [
  'Hat jemand Erfahrung mit `tokio::select!` und Abbruch?',
  'Ich hab gestern endlich den Borrow-Checker verstanden. Glaube ich. 😅',
  'Kurze Frage: `Arc<Mutex<T>>` oder lieber Kanäle?',
  'Kanäle, fast immer. Weniger Stress.',
  'Neues Release ist draußen, Changelog ist lang.',
  'Clippy hat mir heute 40 Warnungen geschenkt.',
  'Wer kommt zum Treffen am Samstag?',
  'Ich! Bringe Kuchen mit 🍰',
  'Läuft bei mir auf dem Pixel inzwischen richtig flott.',
  'Lohnt sich `cargo-nextest`?',
  'Ja, die Ausgabe ist viel übersichtlicher.',
  'Hat jemand einen guten Einstieg in Embedded-Rust?',
];

const store = new Map();

function buildMessages(channelId) {
  const people = [MARA, JONAS, LEA, ME];
  const list = [];
  const count = channelId === '400000000000000011' ? 130 : 24;
  for (let i = count; i > 12; i--) {
    const author = people[(i * 7) % people.length];
    list.push(msg(channelId, author, CHATTER[(i * 5) % CHATTER.length], i * 37 * MIN));
  }
  if (channelId !== '400000000000000011') {
    for (let i = 12; i > 0; i--) {
      const author = people[(i * 3) % people.length];
      list.push(msg(channelId, author, CHATTER[(i * 11) % CHATTER.length], i * 9 * MIN));
    }
    return list;
  }
  // Schaukasten im Kanal #allgemein
  list.push(msg(channelId, LEA, '', 6 * HOUR, { type: 7 }));
  const question = msg(channelId, MARA, 'Wie bekomme ich eigentlich den Startbildschirm schneller hin?', 70 * MIN);
  list.push(question);
  list.push(msg(channelId, JONAS, '**Fett**, *kursiv*, __unterstrichen__, ~~durchgestrichen~~ und `Code`.\nDazu ||ein Spoiler|| und eine Erwähnung von <@100000000000000002>.', 65 * MIN));
  list.push(msg(channelId, JONAS, '```rust\nfn main() {\n    println!("Hallo, Rostfrei!");\n}\n```', 64 * MIN));
  list.push(msg(channelId, JONAS, '> Zitate gehen auch\n> über mehrere Zeilen\n\n# Überschrift\n- Punkt eins\n- Punkt zwei\n-# kleiner Hinweistext', 63 * MIN));
  list.push(msg(channelId, MARA, 'Doku: https://doc.rust-lang.org/book/ und [maskierter Link](https://example.org/sehr/lang) – Treffen <t:1767283200:F>', 50 * MIN, {
    embeds: [{
      type: 'rich', url: 'https://doc.rust-lang.org/book/', title: 'The Rust Programming Language', color: 0xe8590c,
      provider: { name: 'doc.rust-lang.org' },
      description: 'Das offizielle Buch – kostenlos online. **Markdown** in Beschreibungen klappt auch.',
      thumbnail: { url: THUMB, proxy_url: THUMB, width: 80, height: 80 },
      fields: [{ name: 'Kapitel', value: '21', inline: true }, { name: 'Sprache', value: 'Englisch', inline: true }],
      footer: { text: 'Vorschau' },
    }],
  }));
  list.push(msg(channelId, LEA, 'Sonnenuntergang von gestern 🌅', 40 * MIN, {
    attachments: [{ id: '1', filename: 'sonnenuntergang.svg', content_type: 'image/svg+xml', size: 48211, width: 640, height: 360, url: IMG, proxy_url: IMG }],
    reactions: [{ emoji: { id: null, name: '😍' }, count: 3, me: true }, { emoji: { id: null, name: '🔥' }, count: 1, me: false }],
  }));
  list.push(msg(channelId, LEA, '', 39 * MIN, {
    attachments: [{ id: '2', filename: 'protokoll.pdf', content_type: 'application/pdf', size: 1834221, url: 'https://cdn.discordapp.com/attachments/1/2/protokoll.pdf', proxy_url: 'https://media.discordapp.net/attachments/1/2/protokoll.pdf' }],
  }));
  list.push(msg(channelId, ME, 'Mit Rostfrei startet das jetzt in unter einer Sekunde 🚀', 30 * MIN, {
    type: 19,
    message_reference: { message_id: question.id, channel_id: channelId },
    referenced_message: question,
  }));
  list.push(msg(channelId, BOT, '', 20 * MIN, {
    poll: {
      question: { text: 'Wann treffen wir uns?' },
      answers: [{ answer_id: 1, poll_media: { text: 'Samstag' } }, { answer_id: 2, poll_media: { text: 'Sonntag', emoji: { name: '☀️' } } }],
      results: { answer_counts: [{ id: 1, count: 4, me_voted: true }, { id: 2, count: 2, me_voted: false }] },
      expiry: iso(-DAY),
    },
  }));
  list.push(msg(channelId, MARA, '', 15 * MIN, { message_snapshots: [{ message: { content: 'Weitergeleitet aus einem anderen Kanal: Nicht vergessen, Backups zu machen!' } }] }));
  list.push(msg(channelId, JONAS, '<@100000000000000001> kannst du dir das mal ansehen? <@&200000000000000001>', 6 * MIN, {
    rf_mentions_me: true,
    rf_mention_names: { [ME.id]: 'Du' },
    rf_roles: ROLES,
    edited_timestamp: iso(5 * MIN),
  }));
  list.push(msg(channelId, MARA, '🦀🦀🦀', 4 * MIN));
  return list;
}

function channelMessages(id) {
  if (!store.has(id)) store.set(id, buildMessages(id));
  return store.get(id);
}

function cmp(a, b) {
  return a.length !== b.length ? a.length - b.length : (a < b ? -1 : a > b ? 1 : 0);
}

function guildOf(channelId) {
  for (const [gid, list] of Object.entries(channels)) if (list.some((c) => c.id === channelId)) return gid;
  return null;
}

// -------------------------------------------------------------- Ereignisse
const listeners = new Map();
function emit(event, payload, delay = 0) {
  setTimeout(() => {
    for (const fn of listeners.get(event) || []) fn({ event, payload });
  }, delay);
}

let loggedIn = !params.has('login');
let status = loggedIn ? { state: 'connected', detail: null } : { state: 'logged_out', detail: null };
const SETTINGS_KEY = 'rf.vorschau.settings';
let settings = {
  theme: 'dark', accent: '#e8590c', customBase: '#1f2430', customText: '#e6e9ef',
  background: 'none', backgroundDim: 0.35, backgroundBlur: 0, panelOpacity: 0.6,
  fontFamily: 'system', fontName: '', fontScale: 1, compact: false, avatarShape: 'round', customCss: '', appIcon: 'rost',
  sendTyping: false, startInvisible: false,
  notifications: true, notificationContent: true, loadMedia: true, showEmbeds: true, confirmLinks: true,
  locale: 'de', buildNumber: null,
  // Vorschau: Einstellungen überleben ein Neuladen des Tabs
  ...JSON.parse(sessionStorage.getItem(SETTINGS_KEY) || '{}'),
};
let activeChannel = null;

const snapshot = () => ({ me: ME, guilds, dms });

function setStatus(state, detail = null) {
  status = { state, detail };
  emit('rf:status', status);
}

function connect() {
  loggedIn = true;
  setStatus('connecting');
  setTimeout(() => {
    emit('rf:snapshot', snapshot());
    setStatus('connected');
  }, 700);
}

function fail(message) {
  return Promise.reject(message);
}

const handlers = {
  bootstrap: () => ({ platform: 'linux', version: '0.2.0-vorschau', loggedIn, status, settings, snapshot: loggedIn ? snapshot() : null }),
  login_token: ({ token }) => {
    const t = String(token || '').trim();
    if (t.length < 50 || t.length > 200) return fail('Das sieht nicht nach einem Discord-Token aus (falsche Länge).');
    setTimeout(connect, 400);
    return null;
  },
  start_web_login: () => {
    setTimeout(() => {
      emit('rf:web_login', { ok: true });
      connect();
    }, 1500);
    return null;
  },
  logout: () => {
    loggedIn = false;
    setStatus('logged_out');
    return null;
  },
  get_snapshot: () => (loggedIn ? snapshot() : null),
  get_channels: ({ guildId }) => channels[guildId] || [],
  set_active_channel: ({ channelId }) => { activeChannel = channelId; return null; },
  fetch_messages: ({ channelId, before }) => {
    const all = channelMessages(channelId);
    const older = before ? all.filter((m) => cmp(m.id, before) < 0) : all;
    // Kopien, wie nach echter Serialisierung über die IPC-Brücke
    return JSON.parse(JSON.stringify(older.slice(-50).reverse()));
  },
  send_message: ({ channelId, content, nonce, replyTo, files }) => {
    if (/!fehler/.test(content)) return fail('Simulierter Fehler: Nachricht konnte nicht gesendet werden.');
    const all = channelMessages(channelId);
    const ref = replyTo ? all.find((m) => m.id === replyTo) : null;
    const m = msg(channelId, ME, content, 0, {
      nonce,
      type: ref ? 19 : 0,
      message_reference: ref ? { message_id: ref.id, channel_id: channelId } : undefined,
      referenced_message: ref || undefined,
      attachments: (files || []).map((f, i) => ({ id: String(i), filename: f.name, size: Math.round(f.data.length * 0.75), content_type: f.mime, url: 'https://cdn.discordapp.com/attachments/0/0/' + encodeURIComponent(f.name) })),
    });
    all.push(m);
    emit('rf:message_create', { ...m }, 150 + Math.random() * 300);
    return new Promise((resolve) => setTimeout(() => resolve({ ...m }), 200 + Math.random() * 300));
  },
  edit_message: ({ channelId, messageId, content }) => {
    const m = channelMessages(channelId).find((x) => x.id === messageId);
    if (!m) return fail('Unbekannte Nachricht');
    Object.assign(m, { content, edited_timestamp: new Date().toISOString() });
    emit('rf:message_update', { ...m }, 100);
    return { ...m };
  },
  delete_message: ({ channelId, messageId }) => {
    const all = channelMessages(channelId);
    const i = all.findIndex((x) => x.id === messageId);
    if (i >= 0) all.splice(i, 1);
    emit('rf:message_delete', { id: messageId, channel_id: channelId }, 80);
    return null;
  },
  ack_message: ({ channelId }) => {
    const gid = guildOf(channelId);
    if (gid) {
      const c = channels[gid].find((x) => x.id === channelId);
      c.unread = false;
      c.mentions = 0;
      const g = guilds.find((x) => x.id === gid);
      g.unread = channels[gid].some((x) => x.unread && !x.muted);
      g.mentions = channels[gid].reduce((n, x) => n + x.mentions, 0);
      emit('rf:unread', { channel_id: channelId, guild_id: gid, unread: false, mentions: 0, guild_unread: g.unread, guild_mentions: g.mentions });
    } else {
      const dm = dms.find((x) => x.id === channelId);
      if (dm) {
        dm.unread = false;
        dm.mentions = 0;
      }
      emit('rf:unread', { channel_id: channelId, guild_id: null, unread: false, mentions: 0, guild_unread: false, guild_mentions: 0 });
    }
    return null;
  },
  set_reaction: ({ channelId, messageId, emoji, add }) => {
    const [name, id] = emoji.includes(':') ? emoji.split(':') : [emoji, null];
    emit('rf:reaction', { channel_id: channelId, message_id: messageId, emoji: { id, name }, add, me: true }, 120);
    return null;
  },
  send_typing: () => null,
  get_settings: () => settings,
  save_settings: ({ settings: s }) => {
    settings = { ...s };
    sessionStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    return null;
  },
  set_app_icon: ({ icon, png }) => {
    console.info('[Vorschau] App-Icon:', icon, png ? `(${png.length} Zeichen Base64)` : '');
    return { window: true, launcher: icon !== 'custom', pending: false, shortcut: false };
  },
  request_notification_permission: () => 'granted',
  open_external: ({ url }) => {
    console.info('[Vorschau] Würde im Browser öffnen:', url);
    return null;
  },
};

window.__TAURI__ = {
  core: {
    invoke(cmd, args = {}) {
      const fn = handlers[cmd];
      if (!fn) return Promise.reject(`Unbekannter Befehl ${cmd}`);
      try {
        return Promise.resolve(fn(args));
      } catch (err) {
        return Promise.reject(String(err));
      }
    },
  },
  event: {
    listen(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      return Promise.resolve(() => listeners.get(event).delete(fn));
    },
  },
};

// Simulierte Aktivität: Jemand tippt im offenen Kanal und schreibt dann.
if (!params.has('still')) {
  const lines = ['Klingt gut!', 'Gleich wieder da.', 'Hat jemand den Link noch?', 'Haha, genau 😄', 'Ich teste das heute Abend.'];
  let n = 0;
  setInterval(() => {
    if (!loggedIn || !activeChannel) return;
    const channelId = activeChannel;
    const author = n % 2 ? JONAS : MARA;
    emit('rf:typing', { channel_id: channelId, user_id: author.id, name: author.global_name });
    setTimeout(() => {
      const m = msg(channelId, author, lines[n++ % lines.length], 0, guildOf(channelId) ? { guild_id: guildOf(channelId) } : {});
      channelMessages(channelId).push(m);
      emit('rf:message_create', { ...m });
      const gid = guildOf(channelId);
      emit('rf:unread', { channel_id: channelId, guild_id: gid, unread: true, mentions: 0, guild_unread: true, guild_mentions: gid ? guilds.find((g) => g.id === gid).mentions : 0 });
    }, 2500);
  }, 14000);
}
