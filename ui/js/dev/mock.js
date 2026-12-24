// Nur für die Vorschau im Browser (ohne Tauri): ahmt den Rust-Kern mit
// erfundenen Beispieldaten nach. In der App wird diese Datei nie geladen.
// ?login  → mit dem Anmeldebildschirm starten
// ?still  → keine simulierten eingehenden Nachrichten
// ?lang=xx → mit dieser Sprache starten
// ?call → kurz nach dem Start ruft Mara an

import { language, t } from '../i18n.js';
import { setMediaProxy } from '../util.js';
import { createVoiceMock, voiceInfo, voiceMember } from './mock-voice.js';
import { adminHandlers } from './mock-admin.js';
import { matches, messageHandlers } from './mock-messages.js';
import { accountHandlers } from './mock-account.js';

window.__RF_MOCK__ = true;

const VERSION = '1.2.0';
const params = new URLSearchParams(location.search);
// ?lang=de → Sprache der Vorschau vorgeben (z. B. von der Website aus)
const LANG = params.get('lang');
// Beispieldaten auf Deutsch, wenn die Oberfläche Deutsch ist – sonst auf Englisch
const L = (de, en) => ((LANG || language()) === 'de' ? de : en);
const EPOCH = 1420070400000n;
let seq = 0;
const sf = (msAgo = 0) => (((BigInt(Date.now() - Math.round(msAgo)) - EPOCH) << 22n) | BigInt(seq++ % 4096)).toString();
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

// ------------------------------------------------------------------- Daten
const user = (id, username, global_name, bot = false) => ({ id, username, global_name, avatar: null, discriminator: '0', bot });
const ME = user('100000000000000001', 'rostfan', L('Du', 'You'));
const MARA = user('100000000000000002', 'mara.k', 'Mara');
const JONAS = user('100000000000000003', 'jonas_dev', 'Jonas');
const BOT = user('100000000000000004', 'rostbot', null, true);
const LEA = user('100000000000000005', 'lea', 'Lea');
const KAI = user('100000000000000006', 'kai.r', 'Kai');
const KATRIN = user('100000000000000007', 'katrin', 'Katrin');
const BEN = user('100000000000000008', 'ben.b', 'Ben');
const SPAM = user('100000000000000009', 'gewinn.4u', null);
// Nicht befreundet: Nachrichtenanfragen und eine Freundschaftseinladung
const NORA = user('100000000000000010', 'nora.dev', 'Nora');
const CRYPTO = user('100000000000000011', 'krypto.gewinn', null);
const TOM = user('100000000000000012', 'tom.h', 'Tom');
const COLORS = { [MARA.id]: 0x69db7c, [JONAS.id]: 0x4dabf7, [BOT.id]: 0xffa94d };
const ROLES = { '200000000000000001': { name: 'Moderation', color: 0x4dabf7 } };
const PEOPLE = [ME, MARA, JONAS, BOT, LEA, KAI, KATRIN, BEN, SPAM, NORA, CRYPTO, TOM];
const PROFILES = {
  [MARA.id]: { bio: L('Rust, Kaffee und Linux. **Immer** neugierig. 🦀', 'Rust, coffee and Linux. **Always** curious. 🦀'), pronouns: L('sie/ihr', 'she/her'), accent: 0x69db7c, connections: [{ kind: 'github', id: '1', name: 'mara-k', verified: true }, { kind: 'spotify', id: 'mara', name: 'Mara K.', verified: false }], roles: [{ name: 'Moderation', color: 0x4dabf7 }, { name: L('Mitglied', 'Member'), color: null }] },
  [JONAS.id]: { bio: L('Baut Dinge mit `tokio`.', 'Builds things with `tokio`.'), pronouns: null, accent: 0x4dabf7, roles: [{ name: L('Mitglied', 'Member'), color: null }] },
  [BOT.id]: { bio: L('Ich zähle Stimmen.', 'I count votes.'), roles: [] },
};

const G1 = '300000000000000001';
const G2 = '300000000000000002';
const G3 = '300000000000000003';
// Zwei Server in einem Ordner (am Ende der Leiste, zugeklappt)
const G4 = '300000000000000004';
const G5 = '300000000000000005';

// Rechte wie GuildCan aus dem Rust-Kern
const CAN_MEMBER = { manage_guild: false, manage_channels: false, kick: false, ban: false, moderate: false, manage_roles: false, manage_nicknames: false, change_nickname: true, invite: true, expressions: false, webhooks: false, audit_log: false, events: false, manage_events: false, administrate: false };
const CAN_MOD = { ...CAN_MEMBER, manage_channels: true, kick: true, ban: true, moderate: true, manage_roles: true, manage_nicknames: true, expressions: true, webhooks: true, audit_log: true, events: true, manage_events: true, administrate: true };
const CAN_OWNER = { ...CAN_MOD, manage_guild: true };
let guilds = [
  { id: G1, name: L('Rostschmiede', 'Rust Workshop'), icon: null, unread: true, mentions: 2, muted: false, unavailable: false, owner: false, nick: null, can: CAN_MOD, events: 2, event_live: false, onboarding: true, community: true, premium_tier: 1 },
  { id: G2, name: L('Linux-Café', 'Linux Café'), icon: null, unread: true, mentions: 0, muted: false, unavailable: false, owner: false, nick: null, can: CAN_MEMBER },
  { id: G3, name: L('Datenschutz-Ecke', 'Privacy Corner'), icon: null, unread: false, mentions: 0, muted: true, unavailable: false, owner: true, nick: null, can: CAN_OWNER },
  { id: G4, name: L('Spieleabend', 'Game Night'), icon: null, unread: true, mentions: 1, muted: false, unavailable: false, owner: false, nick: null, can: CAN_MEMBER },
  { id: G5, name: L('Musikecke', 'Music Corner'), icon: null, unread: true, mentions: 0, muted: false, unavailable: false, owner: false, nick: null, can: CAN_MEMBER },
];
let folders = [{ id: '7301', name: L('Freizeit', 'Free time'), color: 0x2f9e44, guild_ids: [G4, G5] }];

const chan = (id, name, kind, parent_id, extra = {}) => {
  const c = {
    id, name, kind, parent_id, topic: null, nsfw: false, can_send: true, can_attach: true, can_react: true,
    can_manage_messages: false, can_pin: false, unread: false, mentions: 0, muted: false, slowmode: 0,
    can_create_threads: kind === 0 || kind === 15, can_use_commands: [0, 5, 10, 11, 12].includes(kind),
    can_invite: kind !== 4, can_manage: false, can_voice_message: true, ...extra,
  };
  // Umfragen: wo man schreiben darf (wie SEND_POLLS bei Discord meist erlaubt)
  if (!('can_poll' in extra)) c.can_poll = c.can_send && [0, 5, 10, 11, 12].includes(kind);
  return c;
};

/** Kanal mit Bildern, Ton und besonderen Nachrichten */
const C_MEDIA = '400000000000000104';
// Threads und ein Forum in der Rostschmiede
const C_ALLG = '400000000000000011';
const FORUM = '400000000000000025';
const TAGS = [
  { id: '460000000000000001', name: L('Frage', 'Question'), emoji: '❓', emoji_id: null },
  { id: '460000000000000002', name: L('Gelöst', 'Solved'), emoji: '✅', emoji_id: null },
  { id: '460000000000000003', name: 'Rust', emoji: '🦀', emoji_id: null },
];
const threadView = (id, name, parent, th = {}, extra = {}) => ({
  ...chan(id, name, 11, parent, { can_create_threads: false, can_pin: true, ...extra }),
  thread: {
    archived: false, locked: false, joined: false, owner_id: '100000000000000002', message_count: 3, member_count: 2,
    applied_tags: [], pinned: false, last_message_id: sf(45 * MIN), ...th,
  },
});
const THREADS = [
  threadView('450000000000000001', L('Treffen am Samstag', 'Saturday meetup'), C_ALLG, { joined: true, owner_id: '100000000000000005', message_count: 4, member_count: 3, last_message_id: sf(12 * MIN) }, { unread: true }),
  threadView('450000000000000002', L('Embedded-Rust-Tipps', 'Embedded Rust tips'), C_ALLG, { message_count: 7, last_message_id: sf(3 * HOUR) }),
  threadView('450000000000000003', L('Feedback zu 0.3', 'Feedback on 0.3'), C_ALLG, { archived: true, message_count: 12, last_message_id: sf(9 * DAY) }),
  threadView('450000000000000010', L('Bitte zuerst lesen', 'Please read first'), FORUM, { pinned: true, locked: true, message_count: 1, last_message_id: sf(20 * DAY) }, { can_send: false }),
  threadView('450000000000000011', L('Lifetimes verstehen?', 'Understanding lifetimes?'), FORUM, { joined: true, applied_tags: [TAGS[0].id, TAGS[2].id], message_count: 5, owner_id: '100000000000000003', last_message_id: sf(25 * MIN) }),
  threadView('450000000000000012', L('Tauri ruckelt unter Wayland', 'Tauri stutters on Wayland'), FORUM, { applied_tags: [TAGS[0].id], message_count: 2, owner_id: '100000000000000005', last_message_id: sf(2 * HOUR) }),
  threadView('450000000000000013', L('cargo build hängt', 'cargo build hangs'), FORUM, { applied_tags: [TAGS[1].id], message_count: 9, last_message_id: sf(DAY) }),
];
const STARTERS = {
  '450000000000000010': L('Ein Beitrag pro Frage, bitte mit Code und Fehlermeldung. Danke! 🙏', 'One post per question, please include code and the error message. Thanks! 🙏'),
  '450000000000000011': L('Ich verstehe nicht, wann ich `\'a` brauche und wann der Compiler es selbst herausfindet.', "I don't get when I need `\'a` and when the compiler figures it out by itself."),
  '450000000000000012': L('Unter GNOME mit Wayland ruckelt das Scrollen. Unter X11 nicht. Ideen?', 'Scrolling stutters on GNOME with Wayland, but not on X11. Any ideas?'),
  '450000000000000013': L('Lag am Sperr-Ordner von cargo – gelöscht, jetzt geht es.', "It was cargo's lock directory – deleted it, works now."),
};

const channels = {
  [G1]: [
    chan('400000000000000001', L('regeln', 'rules'), 0, null, { can_send: false, can_react: false, topic: L('Bitte lesen, bevor du loslegst.', 'Please read before you get started.') }),
    chan('400000000000000010', L('Allgemein', 'General'), 4, null),
    chan('400000000000000011', L('allgemein', 'general'), 0, '400000000000000010', { unread: true, mentions: 2, can_pin: true, topic: L('Alles rund um **Rust** – sei nett! Fragen gerne in <#400000000000000021>.', 'All things **Rust** – be nice! Questions go in <#400000000000000021>.') }),
    THREADS[0],
    THREADS[1],
    chan('400000000000000012', L('ankündigungen', 'announcements'), 5, '400000000000000010', { can_send: false }),
    chan('400000000000000013', 'off-topic', 0, '400000000000000010', { unread: true }),
    chan('400000000000000020', L('Projekte', 'Projects'), 4, null),
    chan('400000000000000021', L('hilfe', 'help'), 0, '400000000000000020', { topic: L('Kompilerfehler? Her damit.', 'Compiler errors? Bring them on.') }),
    chan('400000000000000022', 'showcase', 0, '400000000000000020', { muted: true, unread: true }),
    chan(FORUM, L('fragen', 'questions'), 15, '400000000000000020', {
      can_send: false, can_attach: false,
      topic: L('Eine Frage pro Beitrag. Markiere gelöste Fragen mit „Gelöst“.', 'One question per post. Tag solved questions with “Solved”.'),
      tags: TAGS,
    }),
    THREADS[4],
    chan('400000000000000030', L('Sprachkanäle', 'Voice channels'), 4, null),
    chan('400000000000000031', 'Lounge', 2, '400000000000000030', {
      voice_info: voiceInfo({ can_mute: true, can_deafen: true, can_move: true, can_set_status: true }),
      voice: [voiceMember(MARA, { muted: true }), voiceMember(JONAS, { stream: true })],
    }),
    chan('400000000000000032', L('Werkbank', 'Workbench'), 2, '400000000000000030', {
      voice_info: voiceInfo({ limit: 5, status: L('Pair-Programming', 'Pair programming'), can_mute: true, can_deafen: true, can_move: true, can_set_status: true }),
      voice: [voiceMember(LEA, { video: true })],
    }),
    chan('400000000000000033', L('Vorstand', 'Board'), 2, '400000000000000030', { voice_info: voiceInfo({ can_connect: false }) }),
    chan('400000000000000034', L('Bühne', 'Stage'), 13, '400000000000000030', {
      voice_info: voiceInfo({ stage: L('Fragerunde zu Rostfrei', 'Rostfrei Q&A'), can_request: true, can_soundboard: false }),
      voice: [voiceMember(KATRIN), voiceMember(BEN, { suppressed: true, muted: true, hand: true }), voiceMember(TOM, { suppressed: true, muted: true })],
    }),
  ],
  [G2]: [
    chan('400000000000000101', L('willkommen', 'welcome'), 0, null),
    chan('400000000000000102', 'distros', 0, null, { unread: true }),
    chan('400000000000000103', 'dotfiles', 0, null, { can_poll: false }),
    chan(C_MEDIA, L('medien', 'media'), 0, null),
    chan('400000000000000105', L('ab-18', 'adults-only'), 0, null, { nsfw: true }),
  ],
  [G4]: [
    chan('400000000000000301', L('treffpunkt', 'lobby'), 0, null, { unread: true, mentions: 1 }),
  ],
  [G5]: [
    chan('400000000000000401', L('empfehlungen', 'recommendations'), 0, null, { unread: true }),
  ],
  [G3]: [
    chan('400000000000000201', L('allgemein', 'general'), 0, null),
    chan('400000000000000202', L('werkzeuge', 'tools'), 0, null),
    chan('400000000000000203', L('neuigkeiten', 'news'), 5, null, { can_manage_messages: true }),
  ],
};

// Moderation und Kanalverwaltung: in der Rostschmiede (Moderator) und der Datenschutz-Ecke (Besitz)
for (const gid of [G1, G3]) for (const c of channels[gid]) if (!c.thread) c.can_manage = true;

let dms = [
  { id: '500000000000000001', kind: 1, name: 'Mara', icon: null, recipients: [MARA], last_message_id: sf(5 * MIN), unread: true, mentions: 1, muted: false, owner: false },
  { id: '500000000000000003', kind: 3, name: L('Wochenende 🏕️', 'Weekend 🏕️'), icon: null, recipients: [MARA, JONAS, LEA], last_message_id: sf(3 * HOUR), unread: false, mentions: 0, muted: false, owner: true },
  { id: '500000000000000002', kind: 1, name: 'Jonas', icon: null, recipients: [JONAS], last_message_id: sf(2 * DAY), unread: false, mentions: 0, muted: false, owner: false },
  // Nachrichtenanfragen (eine davon als Spam eingestuft)
  { id: '500000000000000004', kind: 1, name: 'Nora', icon: null, recipients: [NORA], last_message_id: sf(40 * MIN), unread: true, mentions: 0, muted: false, owner: false, request: true },
  { id: '500000000000000005', kind: 1, name: 'krypto.gewinn', icon: null, recipients: [CRYPTO], last_message_id: sf(9 * HOUR), unread: true, mentions: 0, muted: false, owner: false, request: true, spam: true },
];
const REQUEST_MESSAGES = {
  '500000000000000004': () => [
    msg('500000000000000004', NORA, L('Hallo! Wir haben uns beim Rust-Treffen letzte Woche unterhalten 👋', 'Hi! We talked at the Rust meetup last week 👋'), 42 * MIN),
    msg('500000000000000004', NORA, L('Du wolltest mir doch den Link zu deinem Discord-Client schicken?', 'You wanted to send me the link to your Discord client?'), 40 * MIN),
  ],
  '500000000000000005': () => [
    msg('500000000000000005', CRYPTO, L('GLÜCKWUNSCH!!! Du hast 500 € in Krypto gewonnen, klick hier um es abzuholen 💰💰', 'CONGRATULATIONS!!! You won $500 in crypto, click here to claim it 💰💰'), 9 * HOUR),
  ],
};
/** Zuletzt gelesen je Kanal (für „Neue Nachrichten“), sobald einmal gefragt */
const readMarks = {};
/** Private Notizen */
const notes = { [JONAS.id]: L('Hilft gern bei async-Fragen.', 'Happy to help with async questions.') };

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

const CHATTER = L([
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
], [
  'Anyone have experience with `tokio::select!` and cancellation?',
  'I finally understood the borrow checker yesterday. I think. 😅',
  'Quick question: `Arc<Mutex<T>>` or channels?',
  'Channels, almost always. Less stress.',
  'New release is out, the changelog is long.',
  'Clippy gave me 40 warnings today.',
  "Who's coming to the meetup on Saturday?",
  "Me! I'll bring cake 🍰",
  'Runs really smoothly on my Pixel now.',
  'Is `cargo-nextest` worth it?',
  'Yes, the output is much clearer.',
  'Does anyone know a good intro to embedded Rust?',
]);

const store = new Map();

function buildMessages(channelId) {
  if (channelId === C_MEDIA) return messageMock.mediaChannel(channelId);
  const people = [MARA, JONAS, LEA, ME];
  const list = [];
  const count = channelId === '400000000000000011' ? 130 : 24;
  for (let i = count; i > 12; i--) {
    const author = people[(i * 7) % people.length];
    list.push(msg(channelId, author, CHATTER[(i * 5) % CHATTER.length], i * 37 * MIN));
    // eine alte Nachricht, die erst beim Springen nachgeladen wird
    if (channelId === '400000000000000011' && i === 126) {
      list.push(msg(channelId, LEA, L('Erinnerung: Der Schlüssel für den Werkraum liegt beim Hausmeister 🔑', 'Reminder: the key for the workshop is with the caretaker 🔑'), i * 37 * MIN - MIN));
    }
  }
  if (channelId !== '400000000000000011') {
    for (let i = 12; i > 0; i--) {
      const author = people[(i * 3) % people.length];
      list.push(msg(channelId, author, CHATTER[(i * 11) % CHATTER.length], i * 9 * MIN));
    }
    // #off-topic: Systemnachricht „Thread gestartet“
    if (channelId === '400000000000000013') {
      list.push(msg(channelId, LEA, L('Treffen am Samstag', 'Saturday meetup'), 8 * MIN, { type: 18, message_reference: { channel_id: '450000000000000001', guild_id: G1 } }));
      // Einladungen: ein neuer Server, ein bekannter und eine ungültige
      list.push(msg(channelId, JONAS, L('Kommt mit zum Tauri-Treff: https://discord.gg/tauri-treff', 'Join us at the Tauri meetup: https://discord.gg/tauri-treff'), 6 * MIN));
      list.push(msg(channelId, MARA, L('Und hier das Linux-Café: discord.gg/linuxcafe – der alte Link discord.gg/abgelaufen geht nicht mehr.', 'And here is the Linux Café: discord.gg/linuxcafe – the old link discord.gg/expired no longer works.'), 5 * MIN));
    }
    // #werkzeuge: Nachrichten eines Bots mit Knöpfen, Menü und neuen Komponenten
    if (channelId === C_TOOLS) list.push(...botMessages(channelId));
    // Gruppe „Wochenende“: Einladung in eine andere Gruppe und eine Freundschaftseinladung
    if (channelId === '500000000000000003') {
      list.push(msg(channelId, LEA, L('Wer kommt mit zum Grillabend? https://discord.gg/grillabend', 'Who is coming to the barbecue? https://discord.gg/grillabend'), 7 * MIN));
      list.push(msg(channelId, JONAS, L('Tom will euch auch adden: discord.gg/tom-h', 'Tom wants to add you too: discord.gg/tom-h'), 6 * MIN, {
        reactions: [{ emoji: { id: null, name: '👍' }, count: 3, me: false, count_details: { normal: 3, burst: 0 } }],
      }));
    }
    // #distros: offene Umfrage mit Mehrfachauswahl (noch nicht abgestimmt)
    if (channelId === '400000000000000102') {
      list.push(msg(channelId, LEA, '', 2 * MIN, {
        poll: {
          question: { text: L('Welche Distribution nutzt ihr?', 'Which distribution do you use?') },
          answers: [
            { answer_id: 1, poll_media: { text: 'Debian', emoji: { name: '🌀' } } },
            { answer_id: 2, poll_media: { text: 'Fedora' } },
            { answer_id: 3, poll_media: { text: 'Arch' } },
            { answer_id: 4, poll_media: { text: 'NixOS', emoji: { name: '❄️' } } },
          ],
          allow_multiselect: true,
          results: { is_finalized: false, answer_counts: [{ id: 1, count: 5, me_voted: false }, { id: 2, count: 3, me_voted: false }, { id: 3, count: 4, me_voted: false }, { id: 4, count: 1, me_voted: false }] },
          expiry: iso(-3 * DAY),
        },
      }));
    }
    return list;
  }
  // Schaukasten im Kanal #allgemein
  list.push(msg(channelId, LEA, '', 6 * HOUR, { type: 7 }));
  const question = msg(channelId, MARA, L('Wie bekomme ich eigentlich den Startbildschirm schneller hin?', 'How do I get the start screen to load faster?'), 70 * MIN, {
    thread: { id: '450000000000000002', name: L('Embedded-Rust-Tipps', 'Embedded Rust tips'), message_count: 7, thread_metadata: { archived: false } },
  });
  list.push(question);
  list.push(msg(channelId, JONAS, L('**Fett**, *kursiv*, __unterstrichen__, ~~durchgestrichen~~ und `Code`.\nDazu ||ein Spoiler|| und eine Erwähnung von <@100000000000000002>.', '**Bold**, *italic*, __underline__, ~~strikethrough~~ and `code`.\nPlus ||a spoiler|| and a mention of <@100000000000000002>.'), 65 * MIN, {
    rf_mention_names: { [MARA.id]: MARA.global_name },
  }));
  list.push(msg(channelId, JONAS, L('```rust\nfn main() {\n    println!("Hallo, Rostfrei!");\n}\n```', '```rust\nfn main() {\n    println!("Hello, Rostfrei!");\n}\n```'), 64 * MIN, { pinned: true }));
  list.push(msg(channelId, JONAS, L('> Zitate gehen auch\n> über mehrere Zeilen\n\n# Überschrift\n- Punkt eins\n- Punkt zwei\n-# kleiner Hinweistext', '> Quotes work too\n> across several lines\n\n# Heading\n- Point one\n- Point two\n-# small subtext'), 63 * MIN));
  list.push(msg(channelId, MARA, L('Doku: https://doc.rust-lang.org/book/ und [maskierter Link](https://example.org/sehr/lang) – Treffen <t:1767283200:F>', 'Docs: https://doc.rust-lang.org/book/ and [masked link](https://example.org/very/long) – meetup <t:1767283200:F>'), 50 * MIN, {
    pinned: true,
    embeds: [{
      type: 'rich', url: 'https://doc.rust-lang.org/book/', title: 'The Rust Programming Language', color: 0xe8590c,
      provider: { name: 'doc.rust-lang.org' },
      description: L('Das offizielle Buch – kostenlos online. **Markdown** in Beschreibungen klappt auch.', 'The official book – free online. **Markdown** in descriptions works too.'),
      thumbnail: { url: THUMB, proxy_url: THUMB, width: 80, height: 80 },
      fields: [{ name: L('Kapitel', 'Chapters'), value: '21', inline: true }, { name: L('Sprache', 'Language'), value: L('Englisch', 'English'), inline: true }],
      footer: { text: L('Vorschau', 'Preview') },
    }],
  }));
  list.push(msg(channelId, LEA, L('Sonnenuntergang von gestern 🌅', "Yesterday's sunset 🌅"), 40 * MIN, {
    attachments: [{ id: '1', filename: L('sonnenuntergang.svg', 'sunset.svg'), content_type: 'image/svg+xml', size: 48211, width: 640, height: 360, url: IMG, proxy_url: IMG }],
    reactions: [{ emoji: { id: null, name: '😍' }, count: 3, me: true }, { emoji: { id: null, name: '🔥' }, count: 1, me: false }],
  }));
  list.push(msg(channelId, LEA, '', 39 * MIN, {
    attachments: [{ id: '2', filename: L('protokoll.pdf', 'minutes.pdf'), content_type: 'application/pdf', size: 1834221, url: 'https://cdn.discordapp.com/attachments/1/2/protokoll.pdf', proxy_url: 'https://media.discordapp.net/attachments/1/2/protokoll.pdf' }],
  }));
  list.push(msg(channelId, ME, L('Mit Rostfrei startet das jetzt in unter einer Sekunde 🚀', 'With Rostfrei it now starts in under a second 🚀'), 30 * MIN, {
    type: 19,
    message_reference: { message_id: question.id, channel_id: channelId },
    referenced_message: question,
  }));
  list.push(msg(channelId, BOT, '', 20 * MIN, {
    poll: {
      question: { text: L('Wann treffen wir uns?', 'When shall we meet?') },
      answers: [{ answer_id: 1, poll_media: { text: L('Samstag', 'Saturday') } }, { answer_id: 2, poll_media: { text: L('Sonntag', 'Sunday'), emoji: { name: '☀️' } } }],
      results: { answer_counts: [{ id: 1, count: 4, me_voted: true }, { id: 2, count: 2, me_voted: false }] },
      expiry: iso(-DAY),
    },
  }));
  list.push(msg(channelId, MARA, '', 15 * MIN, { message_snapshots: [{ message: { content: L('Weitergeleitet aus einem anderen Kanal: Nicht vergessen, Backups zu machen!', "Forwarded from another channel: Don't forget to make backups!") } }] }));
  list.push(msg(channelId, JONAS, L('<@100000000000000001> kannst du dir das mal ansehen? <@&200000000000000001>', '<@100000000000000001> could you take a look at this? <@&200000000000000001>'), 6 * MIN, {
    rf_mentions_me: true,
    rf_mention_names: { [ME.id]: ME.global_name },
    rf_roles: ROLES,
    edited_timestamp: iso(5 * MIN),
  }));
  list.push(msg(channelId, MARA, '🦀🦀🦀', 4 * MIN));
  return list;
}

// ------------------------------------------------------------ Apps und Bots
const C_TOOLS = '400000000000000202';
const APP = { id: BOT.id, name: 'Rostbot', icon: null, bot_id: BOT.id };
const TRANSLATOR = { id: '600000000000000001', name: L('Übersetzer', 'Translator'), icon: null, bot_id: '600000000000000002' };
const CITIES = ['Berlin', 'Bern', 'Bremen', 'Hamburg', 'München', 'Wien', 'Zürich', 'Köln', 'Leipzig', 'Dresden'];
const ROLE_LIST = [
  { id: '200000000000000001', name: 'Moderation', color: 0x4dabf7 },
  { id: '200000000000000002', name: L('Mitglied', 'Member'), color: null },
  { id: '200000000000000003', name: 'Rust', color: 0xe8590c },
];
const command = (id, name, description, options = [], extra = {}) => ({ id, application_id: APP.id, version: '700000000000000001', type: 1, name, description, options, ...extra });
const GUILD_COMMANDS = [
  command('700000000000000010', L('wetter', 'weather'), L('Zeigt das Wetter für einen Ort', 'Shows the weather for a place'), [
    { type: 3, name: L('ort', 'place'), description: L('Stadt', 'City'), required: true, autocomplete: true },
    { type: 3, name: L('einheit', 'unit'), description: L('Temperatur in', 'Temperature in'), choices: [{ name: 'Celsius', value: 'c' }, { name: 'Fahrenheit', value: 'f' }] },
    { type: 5, name: L('morgen', 'tomorrow'), description: L('Vorhersage für morgen', "Tomorrow's forecast") },
  ]),
  command('700000000000000011', L('werkzeug', 'tool'), L('Werkzeuge finden', 'Find tools'), [
    { type: 1, name: L('suchen', 'search'), description: L('Nach einem Werkzeug suchen', 'Search for a tool'), options: [{ type: 3, name: 'name', description: L('Name des Werkzeugs', 'Name of the tool'), required: true, max_length: 40 }] },
    { type: 1, name: L('zufall', 'random'), description: L('Ein zufälliges Werkzeug', 'A random tool') },
  ]),
  command('700000000000000012', 'feedback', L('Schick uns Rückmeldung', 'Send us feedback')),
  command('700000000000000013', L('würfeln', 'roll'), L('Würfelt eine Zahl', 'Rolls a number'), [
    { type: 4, name: L('seiten', 'sides'), description: L('Seiten des Würfels', 'Sides of the die'), required: true, min_value: 2, max_value: 100 },
    { type: 6, name: L('für', 'for'), description: L('Für wen gewürfelt wird', 'Who the roll is for') },
    { type: 8, name: L('rolle', 'role'), description: L('Rolle erwähnen', 'Role to mention') },
  ]),
  command('700000000000000014', L('kaputt', 'broken'), L('Antwortet nie richtig (zum Testen)', 'Never answers properly (for testing)')),
  { ...command('700000000000000015', L('Zusammenfassen', 'Summarize'), ''), type: 3 },
];
const USER_COMMANDS = [
  { id: '700000000000000020', application_id: TRANSLATOR.id, version: '700000000000000002', type: 1, name: L('übersetzen', 'translate'), description: L('Text übersetzen', 'Translate text'), contexts: [0, 1, 2], options: [{ type: 3, name: 'text', description: 'Text', required: true }] },
  { id: '700000000000000021', application_id: TRANSLATOR.id, version: '700000000000000002', type: 3, name: L('Übersetzen', 'Translate'), description: '', contexts: [0, 1, 2] },
];

function botMessages(channelId) {
  return [
    msg(channelId, BOT, L('**Abstimmung:** Welche Sprache nutzt ihr am liebsten für Werkzeuge?', '**Vote:** Which language do you prefer for tools?'), 30 * MIN, {
      application_id: APP.id,
      components: [
        { type: 1, components: [
          { type: 2, style: 1, label: 'Rust', custom_id: 'vote:rust', emoji: { name: '🦀' } },
          { type: 2, style: 2, label: 'Go', custom_id: 'vote:go' },
          { type: 2, style: 3, label: 'Python', custom_id: 'vote:py' },
          { type: 2, style: 4, label: L('Kaputt', 'Broken'), custom_id: 'vote:fail' },
          { type: 2, style: 5, label: L('Mehr erfahren', 'Learn more'), url: 'https://example.org/werkzeuge' },
        ] },
        { type: 1, components: [
          { type: 3, custom_id: 'tools', placeholder: L('Lieblingswerkzeuge wählen', 'Pick favourite tools'), min_values: 1, max_values: 2, options: [
            { label: 'ripgrep', value: 'rg', description: L('Schnell suchen', 'Fast search'), emoji: { name: '🔎' } },
            { label: 'fd', value: 'fd', description: L('Dateien finden', 'Find files') },
            { label: 'bat', value: 'bat', description: L('cat mit Farben', 'cat with colours') },
          ] },
        ] },
      ],
    }),
    msg(channelId, BOT, '', 20 * MIN, {
      application_id: APP.id,
      flags: 1 << 15,
      components: [{
        type: 17, accent_color: 0xe8590c, components: [
          { type: 10, content: L('## Werkzeug der Woche\nJede Woche stellen wir ein Werkzeug vor.', '## Tool of the week\nEvery week we present one tool.') },
          { type: 9, components: [{ type: 10, content: L('**ripgrep** durchsucht Ordner rasend schnell und beachtet `.gitignore`.', '**ripgrep** searches folders blazingly fast and respects `.gitignore`.') }],
            accessory: { type: 11, media: { url: THUMB, proxy_url: THUMB, width: 80, height: 80 }, description: 'ripgrep' } },
          { type: 14, divider: true, spacing: 1 },
          { type: 12, items: [{ media: { url: IMG, proxy_url: IMG, width: 640, height: 360, content_type: 'image/svg+xml' }, description: L('Bildschirmfoto', 'Screenshot') }] },
          { type: 1, components: [{ type: 2, style: 2, label: L('Rückmeldung geben', 'Give feedback'), custom_id: 'feedback' }] },
        ],
      }],
    }),
  ];
}

const FEEDBACK_MODAL = () => ({
  id: sf(), custom_id: 'feedback_form', title: L('Rückmeldung', 'Feedback'),
  application: { id: APP.id, name: APP.name, icon: null },
  components: [
    { type: 10, id: 1, content: L('Danke, dass du dir Zeit nimmst!', 'Thanks for taking the time!') },
    { type: 1, components: [{ type: 4, custom_id: 'title', style: 1, label: L('Betreff', 'Subject'), min_length: 3, max_length: 60, required: true }] },
    { type: 18, id: 3, label: L('Nachricht', 'Message'), description: L('Was können wir besser machen?', 'What can we improve?'), component: { type: 4, custom_id: 'text', style: 2, required: false, max_length: 1000 } },
    { type: 18, id: 4, label: L('Bereich', 'Area'), component: { type: 3, custom_id: 'area', options: [{ label: L('Befehle', 'Commands'), value: 'cmd' }, { label: L('Abstimmungen', 'Votes'), value: 'vote' }] } },
    { type: 18, id: 5, label: L('Antwort per DM', 'Reply by DM'), component: { type: 23, custom_id: 'dm', default: false } },
  ],
});

/** Antwort einer App, sichtbar nur für mich (wird nicht gespeichert). */
function ephemeral(channelId, content, extra = {}) {
  emit('rf:message_create', msg(channelId, BOT, content, 0, { flags: 64, application_id: APP.id, guild_id: guildOf(channelId) || undefined, ...extra }), 350);
}

function interactionOk(nonce, delay = 250) {
  emit('rf:interaction', { kind: 'create', id: sf(), nonce }, delay - 100);
  emit('rf:interaction', { kind: 'success', id: sf(), nonce }, delay);
}

function commandIndexFor(channelId) {
  const gid = guildOf(channelId);
  const commands = [...USER_COMMANDS];
  const applications = [TRANSLATOR];
  if (gid === G3) {
    commands.unshift(...GUILD_COMMANDS);
    applications.unshift(APP);
  }
  commands.sort((a, b) => a.name.localeCompare(b.name));
  return { applications, commands };
}

function threadMessages(view) {
  const owner = PEOPLE.find((u) => u.id === view.thread.owner_id) || MARA;
  const list = [msg(view.id, owner, STARTERS[view.id] || L('Lasst uns das hier besprechen.', "Let's discuss this here."), 3 * HOUR)];
  const replies = [[JONAS, L('Gute Idee!', 'Good idea!')], [LEA, L('Bin dabei 👍', "I'm in 👍")], [MARA, L('Dann bis später.', 'See you later then.')]];
  replies.slice(0, Math.max(0, Math.min(3, view.thread.message_count - 1))).forEach(([u, text], i) => list.push(msg(view.id, u, text, (40 - i * 10) * MIN)));
  return list;
}

function starterOf(view) {
  const list = channelMessages(view.id);
  return list.length ? list[0] : null;
}

function channelMessages(id) {
  if (!store.has(id)) {
    const view = THREADS.find((v) => v.id === id);
    store.set(id, view ? threadMessages(view) : REQUEST_MESSAGES[id] ? REQUEST_MESSAGES[id]() : buildMessages(id));
  }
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
// ------------------------------------------------------------ Server-Emoji
// Eigene kleine Bilder statt Anfragen an Discord (die IDs gibt es dort nicht).
const svg = (body) => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${body}</svg>`);
const EMOJI_IMAGES = {
  '500000000000000001': svg('<rect x="2" y="2" width="28" height="28" rx="8" fill="#e8590c"/><path d="M11 24V8h6a5 5 0 0 1 0 10h-6m6 0 5 6" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>'),
  '500000000000000002': svg('<ellipse cx="16" cy="19" rx="13" ry="8" fill="#f76707"/><circle cx="12" cy="11" r="3" fill="#fff"/><circle cx="20" cy="11" r="3" fill="#fff"/><circle cx="12" cy="11" r="1.4" fill="#000"/><circle cx="20" cy="11" r="1.4" fill="#000"/><path d="M3 15 1 9M29 15l2-6" stroke="#f76707" stroke-width="3" stroke-linecap="round"/>'),
  '500000000000000003': svg('<ellipse cx="16" cy="17" rx="10" ry="13" fill="#212529"/><ellipse cx="16" cy="20" rx="6.5" ry="9" fill="#f8f9fa"/><circle cx="13" cy="10" r="1.6" fill="#fff"/><circle cx="19" cy="10" r="1.6" fill="#fff"/><path d="M13.5 13h5l-2.5 3z" fill="#fab005"/>'),
  '500000000000000004': svg('<circle cx="16" cy="16" r="14" fill="#be4bdb"/><text x="16" y="21" font-size="13" text-anchor="middle" fill="#fff" font-family="sans-serif">GIF</text>'),
};
const STICKER_IMAGES = {
  '810000000000000001': svg('<circle cx="16" cy="16" r="14" fill="#e8590c"/><path d="M9 18q7 8 14 0" fill="none" stroke="#fff" stroke-width="2.5" stroke-linecap="round"/><circle cx="12" cy="12" r="2" fill="#fff"/><circle cx="20" cy="12" r="2" fill="#fff"/>'),
  '810000000000000002': svg('<rect x="3" y="6" width="26" height="20" rx="6" fill="#4dabf7"/><text x="16" y="21" font-size="11" text-anchor="middle" fill="#fff" font-family="sans-serif">OK!</text>'),
  '820000000000000001': svg('<circle cx="16" cy="16" r="14" fill="#7048e8"/><path d="M8 20q8-12 16 0" fill="none" stroke="#fff" stroke-width="2.5"/>'),
};
setMediaProxy((url) => {
  const m = /^https:\/\/cdn\.discordapp\.com\/emojis\/(\d+)\./.exec(url);
  if (m && EMOJI_IMAGES[m[1]]) return EMOJI_IMAGES[m[1]];
  const st = /\/stickers\/(\d+)\./.exec(url);
  return st && STICKER_IMAGES[st[1]] ? STICKER_IMAGES[st[1]] : url;
});
const emojiSets = () => [
  { guild_id: G1, guild_name: L('Rostschmiede', 'Rust Workshop'), guild_icon: null, emojis: [
    { id: '500000000000000001', name: 'rost', animated: false, available: true },
    { id: '500000000000000002', name: 'ferris', animated: false, available: true },
    { id: '500000000000000004', name: 'party_crab', animated: true, available: true },
    { id: '500000000000000005', name: 'boost_only', animated: false, available: false },
  ] },
  { guild_id: G2, guild_name: L('Linux-Café', 'Linux Café'), guild_icon: null, emojis: [
    { id: '500000000000000003', name: 'tux', animated: false, available: true },
  ] },
];

// Mitglieder, die erst die Suche über das Gateway findet
const MORE_MEMBERS = [
  { user_id: '100000000000000006', name: 'Kai', username: 'kai.r', color: null, avatar: null },
  { user_id: '100000000000000007', name: 'Katrin', username: 'katrin', color: 0x69db7c, avatar: null },
];

// Freunde, Anfragen und Blockierte (wie FriendView aus dem Rust-Kern)
const friend = (u, kind, status = 'offline', activity = null) => ({ user: u, kind, nickname: null, status, activity, since: iso(30 * DAY) });
let friends = [
  friend(MARA, 1, 'online', { kind: 4, name: '', text: L('Rust lernen', 'Learning Rust'), emoji: '🦀' }),
  friend(JONAS, 1, 'idle', { kind: 0, name: 'Factorio', text: null, emoji: null }),
  friend(BEN, 1, 'dnd', { kind: 2, name: 'Spotify', text: L('Konzentrationsmusik', 'Focus music'), emoji: null }),
  friend(LEA, 1),
  friend(KAI, 3),
  friend(KATRIN, 4),
  friend(SPAM, 2),
];

// Mitgliederliste: Rollen-Gruppe, online, offline – bei der Rostschmiede mit
// vielen erfundenen Mitgliedern, damit das abschnittsweise Laden greift.
const ML_EXTRA = Array.from({ length: 236 }, (_, i) => user(String(200000000000000000n + BigInt(i + 1)), `mitglied${i + 1}`, `${L('Mitglied', 'Member')} ${i + 1}`));
PEOPLE.push(...ML_EXTRA);
const mlMember = (u, status, extra = {}) => ({
  member: {
    user_id: u.id, name: u.global_name || u.username, username: u.username, color: COLORS[u.id] ?? null, avatar: null,
    user_avatar: u.avatar, bot: u.bot, owner: false, status, activity: null, ...extra,
  },
});
function memberItems(guildId) {
  const mods = [mlMember(MARA, 'online', { owner: guildId === G1, activity: { kind: 4, name: '', text: L('Rust lernen', 'Learning Rust'), emoji: '🦀' } })];
  const online = [
    mlMember(BEN, 'dnd', { activity: { kind: 2, name: 'Spotify', text: null, emoji: null } }),
    mlMember(ME, 'online'),
    mlMember(JONAS, 'idle', { activity: { kind: 0, name: 'Factorio', text: null, emoji: null } }),
    mlMember(BOT, 'online', { activity: { kind: 3, name: L('/hilfe', '/help'), text: null, emoji: null } }),
  ];
  const offline = [LEA, KAI, KATRIN, ...(guildId === G1 ? ML_EXTRA : ML_EXTRA.slice(0, 6))].map((u) => mlMember(u, 'offline'));
  const groups = [['200000000000000001', 'Moderation', mods], ['online', null, online], ['offline', null, offline]];
  const items = [];
  for (const [id, name, list] of groups) {
    items.push({ group: { id, name, count: list.length } }, ...list);
  }
  return { items, members: mods.length + online.length + offline.length, online: mods.length + online.length };
}
let memberList = null;
function memberListView(ready) {
  const { guildId, channelId, ranges } = memberList;
  const { items, members, online } = memberItems(guildId);
  const inRange = (i) => ranges.some(([a, b]) => i >= a && i <= b);
  return {
    guild_id: guildId, channel_id: channelId, ready, member_count: ready ? members : 0, online_count: ready ? online : 0,
    total: ready ? items.length : 0,
    rows: ready ? items.map((it, index) => ({ index, ...it })).filter((r) => inRange(r.index)) : [],
  };
}

/** Thread in die Kanalliste der Rostschmiede einsortieren (wie der Rust-Kern) und melden. */
function putThread(v) {
  const list = channels[G1];
  const i = list.findIndex((c) => c.id === v.id);
  if (i >= 0) list[i] = v;
  else if (v.thread.joined && !v.thread.archived) {
    let at = list.findIndex((c) => c.id === v.parent_id) + 1;
    while (at > 0 && at < list.length && list[at].thread) at += 1;
    list.splice(at || list.length, 0, v);
  }
  emit('rf:channels', { guild_id: G1, channels: list }, 120);
}

function friendsChanged() {
  emit('rf:friends', friends.map((f) => ({ ...f })), 150);
}

function emit(event, payload, delay = 0) {
  setTimeout(() => {
    // Wie bei Tauri: jeder Empfänger bekommt eine Kopie
    const copy = payload === undefined || payload === null ? payload : JSON.parse(JSON.stringify(payload));
    for (const fn of listeners.get(event) || []) fn({ event, payload: copy });
  }, delay);
}

// ?sealed=wait|locked|none|missing|failed: … – der Schlüssel zum gespeicherten Login fehlt
const sealed = params.get('sealed');
let loggedIn = !params.has('login') && !sealed;
let status = { state: loggedIn ? 'connected' : 'logged_out', detail: null };
if (sealed) status = sealed === 'wait' ? { state: 'unlocking', detail: null } : { state: 'sealed', detail: sealed };
// ?protect=off|lost|locked|none|busy|failed: … – warum der Login nicht verschlüsselt gespeichert ist
let unprotected = params.get('protect');
// Wie gleich nach dem Update: ein paar Sekunden später ist er es doch
if (unprotected === 'busy') setTimeout(() => { if (unprotected === 'busy') unprotected = null; }, 3000);
const protection = () => {
  const [why, ...rest] = (unprotected || '').split(': ');
  return { on: !why, why: why || null, detail: rest.join(': ') || null };
};
const SETTINGS_KEY = 'rf.vorschau.settings';
let settings = {
  theme: 'dark', accent: '#e8590c', themeAuto: false, themeLight: 'light', accentLight: '#e8590c', themeDark: 'dark', accentDark: '#e8590c', designs: [],
  background: 'none', backgroundDim: 0.35, backgroundBlur: 0, panelOpacity: 0.6,
  fontFamily: 'system', fontName: '', fontScale: 1, compact: false, avatarShape: 'round', customCss: '', appIcon: 'rost',
  sendTyping: false, spellCheck: true, status: 'auto', autoIdle: true, cleanFiles: true, cleanLinks: true, translateTo: 'auto', proxyMode: 'off', proxyUrl: '',
  nsfwGuilds: [], developerMode: false, notifyMentionsOnly: false, startHidden: false, closeToTray: false, checkUpdates: false,
  notifications: true, notificationContent: true, backgroundConnection: false, loadMedia: true, showEmbeds: true, confirmLinks: true,
  language: LANG || 'auto', locale: 'en-US', buildNumber: null,
  voiceInput: '', voiceOutput: '', voiceInputVolume: 1, voiceOutputVolume: 1, voiceMode: 'auto', voiceThreshold: -45, voicePushKey: 'ControlRight', voicePushGlobal: false,
  voiceNoise: 'standard', voiceEcho: true, voiceAutoGain: true, voiceSounds: true, voiceRing: true, voiceJoinMuted: false,
  voiceClickJoin: params.get('platform') !== 'android', voiceCamera: '', voiceCameraQuality: 'medium', voiceShareQuality: 'medium', voiceMirror: true, voiceUsers: {},
  // Vorschau: Einstellungen überleben ein Neuladen des Tabs
  ...JSON.parse(sessionStorage.getItem(SETTINGS_KEY) || '{}'),
};
let activeChannel = null;
let appLock = -1;
const searchWarm = new Set();

let customStatus = null;
const account = { premium_type: 0, nsfw_allowed: true, mfa_enabled: false, email: 'du@example.org', verified: true, phone: null, session: 'c2l0enVuZw==' };
const snapshot = () => ({ me: ME, account, custom_status: customStatus && (!customStatus.expires_at || customStatus.expires_at > Date.now()) ? customStatus : null, guilds, folders, dms });
// Gebannte Nutzer (Vorschau): nur in der Rostschmiede
const bans = {
  [G1]: [
    { user: user('100000000000000091', 'spam.bot.3000', 'Gratis Nitro'), reason: L('Spam mit Phishing-Links', 'Spam with phishing links') },
    { user: user('100000000000000092', 'troll42', null), reason: null },
    { user: user('100000000000000093', 'werbung_xy', 'Werbung XY'), reason: L('Werbung in allen Kanälen', 'Advertising in every channel') },
  ],
};

// ------------------------------------------------- Verwaltung (Vorschau)
const SNAP = () => emit('rf:snapshot', snapshot(), 120);
const INVITES = {
  'tauri-treff': { code: 'tauri-treff', guild_id: '300000000000000006', guild_name: L('Tauri-Treff', 'Tauri Meetup'), guild_icon: null, guild_description: null, channel_id: '400000000000000501', channel_name: L('willkommen', 'welcome'), kind: 0, inviter: 'Jonas', members: 1280, online: 312, expires_at: null, joined: false, verification: true },
  grillabend: { code: 'grillabend', guild_id: null, guild_name: null, guild_icon: null, guild_description: null, channel_id: '500000000000000006', channel_name: L('Grillabend 🔥', 'Barbecue 🔥'), channel_icon: null, kind: 1, inviter: 'Lea', inviter_id: LEA.id, inviter_avatar: null, recipients: ['Lea', 'Kai', 'Ben'], members: 3, online: null, expires_at: null, verification: false, joined: false },
  'tom-h': { code: 'tom-h', guild_id: null, guild_name: null, guild_icon: null, guild_description: null, channel_id: null, channel_name: null, channel_icon: null, kind: 2, inviter: 'Tom', inviter_id: TOM.id, inviter_avatar: null, recipients: [], members: null, online: null, expires_at: null, verification: false, joined: false },
  linuxcafe: { code: 'linuxcafe', guild_id: G2, guild_name: L('Linux-Café', 'Linux Café'), guild_icon: null, guild_description: null, channel_id: '400000000000000101', channel_name: L('willkommen', 'welcome'), kind: 0, inviter: 'Mara', members: 87, online: 21, expires_at: null, joined: true },
};
const notify = {
  [G1]: { muted: false, mute_end: null, level: 1, suppress_everyone: false, suppress_roles: false, channels: { '400000000000000022': { muted: true, mute_end: null, level: 3 } } },
  [G3]: { muted: true, mute_end: null, level: 1, suppress_everyone: false, suppress_roles: false, channels: {} },
};
const notifyOf = (gid) => notify[gid] || (notify[gid] = { muted: false, mute_end: null, level: 1, suppress_everyone: false, suppress_roles: false, channels: {} });
const GUILD_STICKERS = { [G1]: [
  { id: '810000000000000001', name: L('grinsen', 'grin'), format_type: 1, available: true },
  { id: '810000000000000002', name: 'okay', format_type: 1, available: true },
] };
const STICKER_PACKS = [{ id: '830000000000000001', name: 'Wumpus', stickers: [
  { id: '820000000000000001', name: L('winken', 'wave'), format_type: 1, available: true },
  { id: '820000000000000002', name: L('schlafen', 'sleep'), format_type: 3, available: true },
] }];
const MOD_ROLES = [
  { id: '200000000000000003', name: 'Admin', color: 0xff6b6b, position: 9 },
  { id: '200000000000000001', name: 'Moderation', color: 0x4dabf7, position: 5 },
  { id: '200000000000000002', name: L('Mitglied', 'Member'), color: null, position: 2 },
  { id: '200000000000000004', name: 'Rostbot', color: 0xffa94d, position: 1, managed: true },
];
const memberRoles = { [MARA.id]: ['200000000000000001', '200000000000000002'], [JONAS.id]: ['200000000000000002'] };
const timeouts = {};
let mentionList = null;

function refreshGuild(gid) {
  const g = guilds.find((x) => x.id === gid);
  const list = channels[gid] || [];
  if (g) {
    g.unread = list.some((c) => c.unread && !c.muted);
    g.mentions = list.reduce((n, c) => n + (c.mentions || 0), 0);
    g.muted = notifyOf(gid).muted;
  }
  for (const c of list) {
    const o = notifyOf(gid).channels[c.id];
    c.muted = !!(g && g.muted) || !!(o && o.muted) || !!(c.parent_id && notifyOf(gid).channels[c.parent_id]?.muted);
  }
  emit('rf:channels', { guild_id: gid, channels: list }, 100);
  SNAP();
}

function mockMentions() {
  if (!mentionList) {
    mentionList = [
      msg('400000000000000011', MARA, L('<@100000000000000001> schaust du dir meinen PR an?', '<@100000000000000001> could you look at my PR?'), 20 * MIN, { guild_id: G1, mentions: [ME], rf_mention_names: { [ME.id]: ME.global_name }, rf_mentions_me: true }),
      msg('500000000000000001', MARA, L('Bist du heute Abend dabei?', 'Are you in tonight?'), 2 * HOUR, { rf_mentions_me: true }),
      msg('400000000000000301', KAI, L('@everyone Spieleabend ist verschoben!', '@everyone game night has moved!'), 5 * HOUR, { guild_id: G4, mention_everyone: true, rf_mentions_me: true }),
    ];
  }
  return mentionList;
}

/** Ordner speichern wie der Rust-Kern (Reihenfolge und Ordner aus der Liste). */
function applyFolders(list) {
  const order = [];
  const next = [];
  const seen = new Set();
  for (const e of list) {
    const ids = e.guild_ids.filter((g) => guilds.some((x) => x.id === g) && !seen.has(g));
    ids.forEach((g) => seen.add(g));
    if (!ids.length) continue;
    order.push(...ids);
    if (e.id != null) next.push({ id: /^\d+$/.test(String(e.id)) ? String(e.id) : String(1000 + Math.floor(Math.random() * 1e9)), name: e.name ? String(e.name).trim().slice(0, 100) : null, color: e.color ?? null, guild_ids: ids });
  }
  const missing = guilds.filter((g) => !seen.has(g.id)).map((g) => g.id);
  guilds = [...missing, ...order].map((id) => guilds.find((g) => g.id === id));
  folders = next;
}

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

const voiceMock = createVoiceMock({
  L, emit, fail, t, me: ME, people: { MARA, JONAS, LEA }, channels, dms: () => dms, guilds: () => guilds,
  settings: () => settings, patchSettings: (patch) => { settings = { ...settings, ...patch }; },
});
if (params.has('call')) setTimeout(() => loggedIn && voiceMock.incoming('500000000000000001'), 1500);

// Neuer Kanal am Ende seiner Kategorie
function addChannel(gid, { name, type = 0, parent_id: parentId = null, topic = null }) {
  const list = channels[gid] || (channels[gid] = []);
  const text = [0, 5, 15].includes(type);
  const c = chan(sf(), text ? name.trim().toLowerCase().replace(/\s+/g, '-') : name.trim(), type, type === 4 ? null : parentId, {
    can_manage: true, topic, ...(type === 2 || type === 13 ? { voice_info: voiceInfo({}), voice: [] } : {}),
  });
  if (type === 4 || !parentId) list.push(c);
  else {
    let at = list.findIndex((x) => x.id === parentId) + 1;
    while (at > 0 && at < list.length && list[at].parent_id === parentId) at += 1;
    list.splice(at || list.length, 0, c);
  }
  return { id: c.id, name: c.name, type };
}

/** Reihenfolge wie im Rust-Kern: ohne Kategorie zuerst, dann jede Kategorie mit ihren Kanälen. */
function sortChannels(gid) {
  const list = channels[gid];
  const at = new Map(list.map((c, i) => [c.id, c.position ?? i]));
  const voiceKind = (c) => c.kind === 2 || c.kind === 13;
  const order = (a, b) => voiceKind(a) - voiceKind(b) || at.get(a.id) - at.get(b.id);
  const threads = list.filter((c) => c.thread);
  const under = (id) => list.filter((c) => !c.thread && c.kind !== 4 && (c.parent_id || null) === id).sort(order).flatMap((c) => [c, ...threads.filter((x) => x.parent_id === c.id)]);
  channels[gid] = [...under(null), ...list.filter((c) => c.kind === 4).sort(order).flatMap((k) => [k, ...under(k.id)])];
}

const messageMock = messageHandlers({
  L, msg, emit, fail, people: { ME, MARA, JONAS, LEA, SPAM },
  find: (channelId, messageId) => channelMessages(channelId).find((m) => m.id === messageId),
});

const accountMock = accountHandlers({
  version: VERSION,
  L, fail, emit, me: ME, account, snapshot: () => SNAP(), dms: () => dms,
  friends: () => friends, setFriends: (list) => { friends = list; friendsChanged(); },
  newFriend: (id) => friend(PEOPLE.find((u) => u.id === id) || user(id, 'unbekannt', null), 0),
  logout: () => handlers.logout(),
  mfa: (fn) => Object.assign(fn, { guarded: true }),
});
const adminMock = adminHandlers({
  extra: { ...messageMock.extra, ...accountMock.extra },
  guilds: () => guilds, channels, people: PEOPLE, me: ME, sf, emit, snapshot: () => SNAP(), fail: (m) => Promise.reject(m), addChannel, sortChannels,
  addGuild(name) {
    const g = { id: sf(), name, icon: null, unread: false, mentions: 0, muted: false, unavailable: false, owner: true, nick: null, can: CAN_OWNER };
    guilds.push(g);
    channels[g.id] = [];
    addChannel(g.id, { name: L('allgemein', 'general') });
    SNAP();
    return { id: g.id, name };
  },
  removeGuild(id) { guilds = guilds.filter((g) => g.id !== id); SNAP(); },
  countEvents(gid, list) {
    const g = guilds.find((x) => x.id === gid);
    g.events = list.filter((e) => e.status < 3).length;
    g.event_live = list.some((e) => e.status === 2);
    SNAP();
  },
});

const handlers = {
  ...voiceMock.handlers,
  ...adminMock,
  ...messageMock.handlers,
  ...accountMock.handlers,
  bootstrap: () => ({ platform: params.get('platform') || 'linux', version: `${VERSION}-${L('vorschau', 'preview')}`, loggedIn, status, settings, snapshot: loggedIn ? snapshot() : null }),
  login_token: ({ token }) => {
    const value = String(token || '').trim();
    if (value.length < 50 || value.length > 200) return fail(t('core.auth.badLength'));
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
  unlock_session: () => {
    setStatus('unlocking');
    setTimeout(connect, 900);
    return null;
  },
  login_protection: () => new Promise((resolve) => setTimeout(() => resolve(protection()), 60)),
  protect_login: ({ on }) => new Promise((resolve, reject) => setTimeout(() => {
    if (!on && params.has('stuck')) {
      reject(t('core.vault.locked'));
      return;
    }
    if (!on) unprotected = 'off';
    else if (['off', 'lost', 'locked', 'busy'].includes(unprotected)) unprotected = null;
    resolve(protection());
  }, 300)),
  get_snapshot: () => (loggedIn ? snapshot() : null),
  get_channels: ({ guildId }) => channels[guildId] || [],
  get_switch_index: () => guilds.flatMap((g) => {
    const list = channels[g.id] || [];
    const names = new Map(list.map((c) => [c.id, c.name]));
    return list
      .filter((c) => [0, 2, 5, 13, 15, 16].includes(c.kind) || (c.thread && c.thread.joined))
      .map((c) => ({ id: c.id, name: c.name, kind: c.kind, guild_id: g.id, parent: names.get(c.parent_id) || null, unread: c.unread, mentions: c.mentions, muted: c.muted, favorite: !!c.favorite }));
  }),
  set_custom_status: ({ text, emoji, emojiId, expiresIn }) => {
    const clean = (text || '').replace(/[\u0000-\u001f]/g, ' ').trim();
    if ([...clean].length > 128) return fail(L('Der Status-Text ist zu lang (höchstens 128 Zeichen).', 'The status text is too long (128 characters at most).'));
    const name = (emoji || '').trim() || null;
    if (!clean && !name) {
      customStatus = null;
      return new Promise((resolve) => setTimeout(() => resolve(null), 120));
    }
    if (expiresIn != null && (expiresIn < 60 || expiresIn > 604800)) return fail(L('Ungültige Eingabe.', 'Invalid input.'));
    customStatus = { text: clean || null, emoji_name: name, emoji_id: emojiId || null, expires_at: expiresIn ? Date.now() + expiresIn * 1000 : null };
    return new Promise((resolve) => setTimeout(() => resolve({ ...customStatus }), 120));
  },
  set_active_channel: ({ channelId }) => { activeChannel = channelId; return null; },
  set_app_visible: () => null,
  user_active: () => null,
  set_frame: () => null,
  app_lock: () => appLock,
  // Unter Android fragt das System; hier klappt es immer.
  set_app_lock: ({ minutes }) => {
    setTimeout(() => { appLock = minutes; window.dispatchEvent(new Event('rf-lock')); }, 250);
    return null;
  },
  fetch_messages: ({ channelId, before, after, around }) => {
    const all = channelMessages(channelId);
    let page;
    if (around) {
      const i = all.findIndex((m) => m.id === around);
      page = i === -1 ? [] : all.slice(Math.max(0, i - 25), i + 25);
    } else if (after) {
      page = all.filter((m) => cmp(m.id, after) > 0).slice(0, 50);
    } else {
      page = (before ? all.filter((m) => cmp(m.id, before) < 0) : all).slice(-50);
    }
    // Kopien (wie nach echter Serialisierung über die IPC-Brücke), neueste zuerst wie bei Discord
    return JSON.parse(JSON.stringify(page.reverse()));
  },
  send_message: async ({ channelId, content, nonce, replyTo, files, stickerIds, poll, options = {} }) => {
    if (poll) {
      if (!poll.question.trim()) return fail(L('Bitte gib eine Frage mit höchstens 300 Zeichen ein.', 'Please enter a question with up to 300 characters.'));
      if (poll.answers.filter((a) => a.text.trim()).length < 2) return fail(L('Eine Umfrage braucht 2 bis 10 Antworten.', 'A poll needs 2 to 10 answers.'));
    }
    if (/!fehler/.test(content)) return fail(L('Simulierter Fehler: Nachricht konnte nicht gesendet werden.', 'Simulated error: the message could not be sent.'));
    if (files) await messageMock.upload(nonce, files);
    const all = channelMessages(channelId);
    const ref = replyTo ? all.find((m) => m.id === replyTo) : null;
    const note = options.voice;
    // wie Discord: erwähnte Nutzer mitliefern
    const mentions = [...content.matchAll(/<@!?(\d+)>/g)].map(([, id]) => PEOPLE.find((u) => u.id === id)
      || MORE_MEMBERS.filter((x) => x.user_id === id).map((x) => user(x.user_id, x.username, x.name))[0]).filter(Boolean);
    const m = msg(channelId, ME, content, 0, {
      nonce,
      mentions,
      type: ref ? 19 : 0,
      flags: (note ? 1 << 13 : 0) | (options.silent ? 1 << 12 : 0),
      message_reference: ref ? { message_id: ref.id, channel_id: channelId } : undefined,
      referenced_message: ref || undefined,
      attachments: (files || []).map((f, i) => ({
        id: String(i), filename: f.spoiler ? `SPOILER_${f.name}` : f.name, size: Math.round((f.data || '').length * 0.75) || 1200, content_type: f.mime, ...(note ? { duration_secs: note.duration, waveform: note.waveform } : {}),
        url: 'https://cdn.discordapp.com/attachments/0/0/' + encodeURIComponent(f.name),
        description: f.description || undefined, flags: f.spoiler ? 8 : 0,
      })),
      sticker_items: (stickerIds || []).map((id) => [...Object.values(GUILD_STICKERS).flat(), ...STICKER_PACKS.flatMap((p) => p.stickers)].find((x) => x.id === id)).filter(Boolean)
        .map((x) => ({ id: x.id, name: x.name, format_type: x.format_type })),
      poll: poll ? {
        question: { text: poll.question.trim() },
        answers: poll.answers.filter((a) => a.text.trim()).map((a, i) => ({ answer_id: i + 1, poll_media: { text: a.text.trim() } })),
        allow_multiselect: !!poll.multiselect,
        expiry: new Date(Date.now() + poll.duration * 3600_000).toISOString(),
        results: { is_finalized: false, answer_counts: [] },
      } : undefined,
    });
    all.push(m);
    emit('rf:message_create', { ...m }, 150 + Math.random() * 300);
    return new Promise((resolve) => setTimeout(() => resolve({ ...m }), 200 + Math.random() * 300));
  },
  edit_message: ({ channelId, messageId, content }) => {
    const m = channelMessages(channelId).find((x) => x.id === messageId);
    if (!m) return fail(L('Unbekannte Nachricht', 'Unknown message'));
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
    delete readMarks[channelId];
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
  read_marker: ({ channelId }) => {
    const gid = guildOf(channelId);
    const c = gid ? channels[gid].find((x) => x.id === channelId) : dms.find((x) => x.id === channelId);
    if (!c || !(c.unread || c.mentions)) return null;
    if (!readMarks[channelId]) {
      const list = channelMessages(channelId);
      const k = Math.max(c.mentions || 0, c.request ? list.length : 3);
      readMarks[channelId] = list.length > k ? list[list.length - 1 - k].id : (list.length ? (BigInt(list[0].id) - 1n).toString() : null);
    }
    return readMarks[channelId];
  },
  mark_unread: ({ channelId, messageId, mentions }) => {
    readMarks[channelId] = (BigInt(messageId) - 1n).toString();
    const gid = guildOf(channelId);
    if (gid) {
      const c = channels[gid].find((x) => x.id === channelId);
      c.unread = true;
      c.mentions = mentions;
      const g = guilds.find((x) => x.id === gid);
      g.unread = channels[gid].some((x) => x.unread && !x.muted);
      g.mentions = channels[gid].reduce((n, x) => n + x.mentions, 0);
      emit('rf:unread', { channel_id: channelId, guild_id: gid, unread: true, mentions, guild_unread: g.unread, guild_mentions: g.mentions }, 60);
    } else {
      const dm = dms.find((x) => x.id === channelId);
      if (dm) {
        dm.unread = true;
        dm.mentions = mentions;
      }
      emit('rf:unread', { channel_id: channelId, guild_id: null, unread: true, mentions, guild_unread: true, guild_mentions: dms.reduce((n, d) => n + (d.request ? 0 : d.mentions), 0) }, 60);
    }
    return new Promise((resolve) => setTimeout(() => resolve(null), 80));
  },
  reaction_users: ({ channelId, messageId, emoji, burst, after }) => {
    const m = channelMessages(channelId).find((x) => x.id === messageId);
    const r = m && (m.reactions || []).find((x) => (x.emoji.id ? `${x.emoji.name}:${x.emoji.id}` : x.emoji.name) === emoji);
    if (!r) return { users: [], more: false };
    const pool = [MARA, JONAS, LEA, KAI, BEN, KATRIN, ...ML_EXTRA].filter((u) => u.id !== ME.id);
    const normal = burst ? 0 : (r.count_details ? r.count_details.normal : r.count);
    const all = [...(r.me ? [ME] : []), ...pool].slice(0, burst ? (r.count_details ? r.count_details.burst : 0) : normal);
    const start = after ? all.findIndex((u) => u.id === after) + 1 : 0;
    const page = all.slice(start, start + 100);
    const nameIn = guildOf(channelId) ? (u) => (MORE_MEMBERS.find((x) => x.user_id === u.id) || {}).name : () => null;
    return new Promise((resolve) => setTimeout(() => resolve({
      users: page.map((u) => ({ user: u, name: nameIn(u) || u.global_name || u.username })),
      more: start + 100 < all.length,
    }), 180));
  },
  set_reaction: ({ channelId, messageId, emoji, add }) => {
    const [name, id] = emoji.includes(':') ? emoji.split(':') : [emoji, null];
    emit('rf:reaction', { channel_id: channelId, message_id: messageId, emoji: { id, name }, add, me: true }, 120);
    return null;
  },
  vote_poll: ({ channelId, messageId, answerIds }) => {
    const m = channelMessages(channelId).find((x) => x.id === messageId);
    if (!m || !m.poll) return fail(L('Unbekannte Nachricht', 'Unknown message'));
    m.poll.results = m.poll.results || { is_finalized: false, answer_counts: [] };
    const counts = m.poll.results.answer_counts;
    const vote = (id, add) => emit('rf:poll_vote', { channel_id: channelId, message_id: messageId, answer_id: id, add, me: true }, 150);
    for (const c of counts) {
      if (c.me_voted && !answerIds.includes(c.id)) {
        c.me_voted = false;
        c.count -= 1;
        vote(c.id, false);
      }
    }
    for (const id of answerIds) {
      let c = counts.find((x) => x.id === id);
      if (!c) {
        c = { id, count: 0, me_voted: false };
        counts.push(c);
      }
      if (!c.me_voted) {
        c.me_voted = true;
        c.count += 1;
        vote(id, true);
      }
    }
    return new Promise((resolve) => setTimeout(() => resolve(null), 120));
  },
  get_pins: ({ channelId }) => new Promise((resolve) => setTimeout(() => resolve(JSON.parse(JSON.stringify(
    channelMessages(channelId).filter((m) => m.pinned).reverse()))), 200)),
  set_pinned: ({ channelId, messageId, pinned }) => {
    const all = channelMessages(channelId);
    const m = all.find((x) => x.id === messageId);
    if (!m) return fail(L('Unbekannte Nachricht', 'Unknown message'));
    m.pinned = pinned;
    emit('rf:message_update', { ...m }, 80);
    emit('rf:pins_update', { channel_id: channelId }, 100);
    if (pinned) {
      const sys = msg(channelId, ME, '', 0, { type: 6, message_reference: { message_id: messageId, channel_id: channelId } });
      all.push(sys);
      emit('rf:message_create', { ...sys }, 120);
    }
    return new Promise((resolve) => setTimeout(() => resolve(null), 60));
  },
  search_messages: ({ guildId, channelId, content, filters = {}, offset }) => {
    const q = String(content || '').trim().toLowerCase();
    const f = filters || {};
    if (!q && !f.author_id && !f.mentions && !(f.has || []).length && !f.after && !f.before && !f.pinned) return fail(t('core.error.searchEmpty'));
    // Der Chat mit Jonas tut beim ersten Mal so, als baue Discord noch den Index
    if (channelId === '500000000000000002' && !searchWarm.has(channelId)) {
      searchWarm.add(channelId);
      return { total: 0, messages: [], indexing: true, retry_after: 0.4 };
    }
    const ids = guildId && !channelId ? channels[guildId].filter((c) => c.kind === 0 || c.kind === 5).map((c) => c.id) : [channelId];
    const hits = ids.flatMap((id) => channelMessages(id)).filter((m) => matches(m, q, f)).sort((a, b) => (f.sort === 'old' ? cmp(a.id, b.id) : cmp(b.id, a.id)));
    const page = hits.slice(offset || 0, (offset || 0) + 25);
    return new Promise((resolve) => setTimeout(() => resolve({ total: hits.length, messages: JSON.parse(JSON.stringify(page)), indexing: false, retry_after: 0 }), 250));
  },
  get_emojis: () => ({ premium: false, sets: emojiSets() }),
  search_members: ({ guildId, query }) => {
    const q = String(query || '').toLowerCase();
    const display = (u) => ({ user_id: u.id, name: u.global_name || u.username, username: u.username, color: COLORS[u.id] || null, avatar: null });
    const local = PEOPLE.map(display)
      .filter((m) => m.name.toLowerCase().startsWith(q) || m.username.toLowerCase().startsWith(q));
    const more = MORE_MEMBERS.filter((m) => m.name.toLowerCase().startsWith(q) || m.username.toLowerCase().startsWith(q));
    if (q && more.length) emit('rf:members', { guild_id: guildId, members: more }, 250);
    return local;
  },
  get_profile: ({ userId, guildId }) => {
    const u = PEOPLE.find((x) => x.id === userId);
    if (!u) return fail(L('Unbekannter Nutzer', 'Unknown user'));
    const extra = PROFILES[userId] || {};
    const mutual = guilds.filter((g) => u.id !== ME.id && (u.id === MARA.id || g.id !== G3) && g.id !== G4 && g.id !== G5).map((g) => ({ id: g.id, name: g.name, icon: null }));
    return new Promise((resolve) => setTimeout(() => resolve({
      id: u.id, username: u.username, global_name: u.global_name, avatar: null, banner: null,
      accent_color: extra.accent ?? null, bot: u.bot, bio: extra.bio || null, pronouns: extra.pronouns || null,
      nick: null, guild_avatar: null, color: guildId ? (COLORS[u.id] ?? null) : null,
      roles: guildId ? (extra.roles || []) : [], mutual_guilds: mutual, partial: false,
      badges: [], connections: extra.connections || [], joined_at: guildId ? iso(400 * DAY) : null,
      mutual_friends: u.id === ME.id ? [] : friends.filter((f) => f.kind === 1 && f.user.id !== u.id).map((f) => f.user),
      status: (friends.find((f) => f.user.id === u.id && f.kind === 1) || {}).status || null,
      activity: (friends.find((f) => f.user.id === u.id && f.kind === 1) || {}).activity || null,
    }), 250));
  },
  open_dm: ({ userId }) => {
    const u = PEOPLE.find((x) => x.id === userId);
    if (!u) return fail(L('Unbekannter Nutzer', 'Unknown user'));
    let dm = dms.find((d) => d.kind === 1 && d.recipients[0].id === userId);
    if (!dm) {
      dm = { id: sf(), kind: 1, name: u.global_name || u.username, icon: null, recipients: [u], last_message_id: null, unread: false, mentions: 0, muted: false };
      dms.unshift(dm);
      store.set(dm.id, []);
      emit('rf:snapshot', snapshot(), 60);
    }
    return new Promise((resolve) => setTimeout(() => resolve(dm.id), 100));
  },
  send_typing: () => null,
  get_settings: () => settings,
  set_language: () => null,
  save_settings: ({ settings: s }) => {
    if (s.proxyMode === 'custom' && !/^((socks5h?|socks|http):\/\/)?[\w.-]+:\d{1,5}$/.test(s.proxyUrl || '')) return fail(t('core.proxy.invalid'));
    settings = { ...s };
    sessionStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    return null;
  },
  save_text: ({ name, text }) => {
    // Im Browser wirklich speichern
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    return { name, path: `/vorschau/${name}` };
  },
  set_app_icon: ({ icon, png }) => {
    console.info('[Vorschau] App-Icon:', icon, png ? `(${png.length} Zeichen Base64)` : '');
    return { window: true, launcher: icon !== 'custom', pending: false, shortcut: false };
  },
  request_notification_permission: () => 'granted',
  get_friends: () => friends.map((f) => ({ ...f })),
  accept_friend: ({ userId }) => {
    const f = friends.find((x) => x.user.id === userId && x.kind === 3);
    if (!f) return fail(L('Keine offene Anfrage', 'No pending request'));
    return new Promise((resolve) => setTimeout(() => {
      friends = friends.map((x) => (x === f ? { ...x, kind: 1, status: 'online', since: iso(0) } : x));
      friendsChanged();
      resolve(null);
    }, 200));
  },
  remove_friend: ({ userId }) => new Promise((resolve) => setTimeout(() => {
    friends = friends.filter((x) => x.user.id !== userId);
    friendsChanged();
    resolve(null);
  }, 200)),
  add_friend: ({ username }) => {
    const name = String(username || '').trim().replace(/^@/, '').toLowerCase();
    if (!/^[a-z0-9_.]{2,32}$/.test(name)) return fail(t('core.error.badUsername'));
    if (name === ME.username) return fail(L('Du kannst dir selbst keine Anfrage schicken.', 'You cannot send yourself a friend request.'));
    const known = friends.find((x) => x.user.username === name);
    if (known && known.kind === 1) return fail('You are already friends with that user.');
    if (name === 'niemand' || name === 'nobody') return fail(t('core.error.unknownUsername'));
    return new Promise((resolve) => setTimeout(() => {
      if (!known) {
        const u = PEOPLE.find((x) => x.username === name) || user(sf(), name, null);
        friends = [...friends, friend(u, 4)];
      } else if (known.kind === 3) {
        friends = friends.map((x) => (x === known ? { ...x, kind: 1, status: 'online' } : x));
      }
      friendsChanged();
      resolve(null);
    }, 300));
  },
  search_threads: ({ channelId, archived, offset, filter }) => {
    const f = filter || {};
    const all = THREADS.filter((v) => v.parent_id === channelId && !!v.thread.archived === !!archived
      && (!f.name || v.name.toLowerCase().includes(f.name.toLowerCase())) && (!(f.tags || []).length || f.tags.some((x) => v.thread.applied_tags.includes(x))));
    if (f.sort === 'creation_time') all.sort((a, b) => cmp(b.id, a.id));
    const page = all.slice(offset, offset + 25);
    const firstMessages = {};
    for (const v of page) if (v.parent_id === FORUM) firstMessages[v.id] = starterOf(v);
    return new Promise((resolve) => setTimeout(() => resolve({ threads: page, first_messages: firstMessages, has_more: offset + 25 < all.length, total: all.length }), 150));
  },
  open_thread: ({ threadId }) => {
    const v = THREADS.find((x) => x.id === threadId);
    return v ? { guild_id: G1, channel: v } : fail(t('core.error.unknownChannel'));
  },
  set_thread_joined: ({ threadId, join }) => {
    const v = THREADS.find((x) => x.id === threadId);
    if (!v) return fail(t('core.error.unknownChannel'));
    v.thread = { ...v.thread, joined: !!join };
    putThread(v);
    return new Promise((resolve) => setTimeout(() => resolve(v), 120));
  },
  create_thread: ({ channelId, messageId, name }) => {
    const title = String(name || '').trim();
    if (!title) return fail(t('core.error.badThreadName'));
    const v = threadView(sf(), title.slice(0, 100), channelId, { joined: true, owner_id: ME.id, message_count: 0, member_count: 1, last_message_id: null });
    THREADS.push(v);
    store.set(v.id, []);
    if (messageId) {
      const m = channelMessages(channelId).find((x) => x.id === messageId);
      if (m) {
        m.thread = { id: v.id, name: v.name, message_count: 0, thread_metadata: { archived: false } };
        emit('rf:message_update', { ...m }, 100);
      }
    }
    putThread(v);
    return new Promise((resolve) => setTimeout(() => resolve(v), 150));
  },
  create_forum_post: ({ channelId, name, content, tags, files }) => {
    const title = String(name || '').trim();
    if (!title) return fail(t('core.error.badThreadName'));
    if (!String(content || '').trim() && !(files || []).length) return fail(t('core.error.emptyMessage'));
    const v = threadView(sf(), title.slice(0, 100), channelId, { joined: true, owner_id: ME.id, message_count: 1, member_count: 1, applied_tags: tags || [] });
    THREADS.push(v);
    store.set(v.id, [msg(v.id, ME, content, 0)]);
    putThread(v);
    return new Promise((resolve) => setTimeout(() => resolve(v), 150));
  },
  open_member_list: ({ guildId, channelId, ranges }) => {
    if (!guilds.some((g) => g.id === guildId)) return fail(t('core.error.noAccess'));
    const fresh = !memberList || memberList.channelId !== channelId;
    memberList = { guildId, channelId, ranges };
    emit('rf:member_list', memberListView(true), fresh ? 250 : 80);
    return fresh ? memberListView(false) : null;
  },
  close_member_list: () => {
    memberList = null;
    return null;
  },
  check_proxy: () => (settings.proxyMode === 'off'
    ? fail(t('core.proxy.notActive'))
    : new Promise((resolve) => setTimeout(() => resolve({ isTor: settings.proxyMode !== 'custom', ip: '185.220.101.7' }), 600))),
  command_index: ({ channelId }) => new Promise((resolve) => setTimeout(() => resolve(commandIndexFor(channelId)), 120)),
  guild_roles: () => ROLE_LIST,
  run_command: ({ channelId, applicationId, command: c, options, targetId, nonce }) => {
    const leaf = (opts) => (opts || []).reduce((o, x) => (x.options ? { ...o, sub: x.name, ...leaf(x.options) } : { ...o, [x.name]: x.value }), {});
    const values = leaf(options);
    const me = { id: sf(), type: 2, user: ME, name: c.name };
    if (c.id === '700000000000000014') {
      emit('rf:interaction', { kind: 'failure', id: sf(), nonce, reason_code: 1 }, 300);
      return null;
    }
    interactionOk(nonce);
    if (c.id === '700000000000000012') {
      emit('rf:modal', { ...FEEDBACK_MODAL(), nonce, channel_id: channelId }, 300);
      return null;
    }
    if (applicationId === TRANSLATOR.id) {
      const source = targetId ? (channelMessages(channelId).find((m) => m.id === targetId) || {}).content : values.text;
      ephemeral(channelId, `🌐 ${L('Übersetzung', 'Translation')}: _${source || '…'}_`, { author: { ...user(TRANSLATOR.bot_id, 'uebersetzer', TRANSLATOR.name, true) }, rf_name: TRANSLATOR.name, application_id: TRANSLATOR.id });
      return null;
    }
    if (c.type === 3) {
      ephemeral(channelId, L('Zusammenfassung: Es ging um Werkzeuge. 🛠️', 'Summary: it was about tools. 🛠️'));
      return null;
    }
    if (c.id === '700000000000000011') {
      const full = `${c.name} ${values.sub}`;
      ephemeral(channelId, values.sub === L('zufall', 'random') ? L('Wie wäre es mit **fd**?', 'How about **fd**?') : L(`Gefunden: **${values.name}**`, `Found: **${values.name}**`), { type: 20, interaction_metadata: { ...me, name: full }, interaction: { name: full, user: ME } });
      return null;
    }
    // Sichtbare Antwort: erst „denkt nach“, dann das Ergebnis
    const answer = msg(channelId, BOT, '', 0, { type: 20, flags: 128, application_id: APP.id, interaction_metadata: me, interaction: { name: c.name, user: ME } });
    channelMessages(channelId).push(answer);
    emit('rf:message_create', { ...answer }, 300);
    setTimeout(() => {
      if (c.id === '700000000000000013') {
        const n = 1 + Math.floor(Math.random() * Number(values[L('seiten', 'sides')] || 6));
        Object.assign(answer, { flags: 0, content: `🎲 ${n}${values[L('für', 'for')] ? ` – <@${values[L('für', 'for')]}>` : ''}`, rf_mention_names: Object.fromEntries(PEOPLE.map((u) => [u.id, u.global_name || u.username])) });
      } else {
        const place = values[L('ort', 'place')] || '?';
        Object.assign(answer, { flags: 1 << 15, components: [{ type: 17, accent_color: 0x4dabf7, components: [
          { type: 10, content: `### ${place}
${values[L('morgen', 'tomorrow')] ? L('Morgen', 'Tomorrow') : L('Heute', 'Today')}: ☀️ ${values[L('einheit', 'unit')] === 'f' ? '72 °F' : '22 °C'}` },
        ] }] });
      }
      emit('rf:message_update', { ...answer });
    }, 1100);
    return null;
  },
  command_autocomplete: ({ options, nonce }) => {
    const find = (opts) => (opts || []).flatMap((x) => (x.options ? find(x.options) : [x])).find((x) => x.focused);
    const q = String((find(options) || {}).value || '').toLowerCase();
    emit('rf:autocomplete', { nonce, choices: CITIES.filter((c) => c.toLowerCase().startsWith(q)).map((c) => ({ name: c, value: c })) }, 120);
    return null;
  },
  click_component: ({ channelId, messageId, customId, values, nonce }) => {
    const m = channelMessages(channelId).find((x) => x.id === messageId);
    if (customId === 'vote:fail') {
      emit('rf:interaction', { kind: 'failure', id: sf(), nonce, reason_code: 1 }, 400);
      return null;
    }
    interactionOk(nonce, 500);
    if (customId === 'feedback') {
      emit('rf:modal', { ...FEEDBACK_MODAL(), nonce, channel_id: channelId }, 550);
    } else if (customId.startsWith('vote:')) {
      ephemeral(channelId, L(`Danke! Deine Stimme für **${customId.slice(5)}** ist gezählt.`, `Thanks! Your vote for **${customId.slice(5)}** was counted.`));
    } else if (customId === 'tools' && m) {
      const row = m.components[1].components[0];
      for (const o of row.options) o.default = values.includes(o.value);
      Object.assign(m, { content: L(`**Abstimmung:** … zuletzt gewählt: ${values.join(', ')}`, `**Vote:** … last picked: ${values.join(', ')}`), edited_timestamp: null });
      emit('rf:message_update', JSON.parse(JSON.stringify(m)), 450);
    }
    return null;
  },
  submit_modal: ({ channelId, components, nonce }) => {
    const flat = (list) => list.flatMap((c) => (c.components ? flat(c.components) : c.component ? [c.component] : [c]));
    const fields = flat(components).filter((c) => c.custom_id);
    const subject = (fields.find((f) => f.custom_id === 'title') || {}).value || '';
    if (/fehler|error/i.test(subject)) {
      emit('rf:interaction', { kind: 'failure', id: sf(), nonce, reason_code: 2 }, 300);
      return null;
    }
    interactionOk(nonce, 300);
    ephemeral(channelId, L(`Danke für deine Rückmeldung „${subject}“!`, `Thanks for your feedback “${subject}”!`));
    return null;
  },
  // ------------------------------------------------- Verwaltung (Vorschau)
  get_invite: ({ code }) => new Promise((resolve, reject) => setTimeout(() => {
    const c = String(code).replace(/^.*\//, '');
    const inv = INVITES[c];
    if (!inv) reject(L('Unbekannte Einladung', 'Unknown Invite'));
    else {
      const joined = inv.kind === 2 ? friends.some((f) => f.kind === 1 && f.user.id === inv.inviter_id)
        : inv.kind === 1 ? dms.some((d) => d.id === inv.channel_id) : guilds.some((g) => g.id === inv.guild_id);
      resolve({ ...inv, joined });
    }
  }, 150)),
  join_invite: ({ code }) => {
    const inv = INVITES[String(code).replace(/^.*\//, '')];
    if (!inv) return fail(L('Unbekannte Einladung', 'Unknown Invite'));
    if (inv.kind === 2) {
      // Freundschaftseinladung: sofort befreundet
      if (!friends.some((f) => f.user.id === inv.inviter_id && f.kind === 1)) {
        friends = friends.filter((f) => f.user.id !== inv.inviter_id).concat(friend(TOM, 1, 'online'));
        friendsChanged();
      }
      return new Promise((resolve) => setTimeout(() => resolve({ guildId: null, channelId: null, verification: false, kind: 2 }), 200));
    }
    if (inv.kind === 1) {
      if (!dms.some((d) => d.id === inv.channel_id)) {
        dms.unshift({ id: inv.channel_id, kind: 3, name: inv.channel_name, icon: null, recipients: [LEA, KAI, BEN], last_message_id: sf(), unread: false, mentions: 0, muted: false, owner: false });
        store.set(inv.channel_id, [msg(inv.channel_id, LEA, L('Samstag ab 18 Uhr bei mir im Garten 🔥', 'Saturday from 6 pm in my garden 🔥'), 20 * MIN)]);
        emit('rf:snapshot', snapshot(), 20);
      }
      return new Promise((resolve) => setTimeout(() => resolve({ guildId: null, channelId: inv.channel_id, verification: false, kind: 1 }), 120));
    }
    if (!guilds.some((g) => g.id === inv.guild_id)) {
      // Der Tauri-Treff verlangt erst die Regeln: bis dahin nur mitlesen
      const pending = !!inv.verification;
      const lock = pending ? { can_send: false, can_attach: false, can_react: false, can_poll: false, can_create_threads: false, can_use_commands: false } : {};
      guilds.unshift({ id: inv.guild_id, name: inv.guild_name, icon: null, unread: false, mentions: 0, muted: false, unavailable: false, owner: false, nick: null, can: CAN_MEMBER, pending });
      channels[inv.guild_id] = [chan(inv.channel_id, inv.channel_name, 0, null, lock), chan('400000000000000502', 'tauri', 0, null, lock)];
      SNAP();
    }
    return new Promise((resolve) => setTimeout(() => resolve({ guildId: inv.guild_id, channelId: inv.channel_id, verification: !!inv.verification, kind: 0 }), 200));
  },
  create_invite: ({ guildId }) => (guilds.find((g) => g.id === guildId)?.can.invite ? 'https://discord.gg/rostdemo' : fail(t('core.error.noInvitePermission'))),
  leave_guild: ({ guildId }) => {
    const g = guilds.find((x) => x.id === guildId);
    if (!g) return null;
    if (g.owner) return fail(t('core.error.ownerMustTransfer'));
    guilds = guilds.filter((x) => x.id !== guildId);
    folders = folders.map((f) => ({ ...f, guild_ids: f.guild_ids.filter((id) => id !== guildId) })).filter((f) => f.guild_ids.length);
    SNAP();
    return null;
  },
  get_notify: ({ guildId }) => JSON.parse(JSON.stringify(guildId === '@me'
    ? { muted: false, mute_end: null, level: 0, suppress_everyone: false, suppress_roles: false, channels: Object.fromEntries(dms.filter((d) => d.muted).map((d) => [d.id, { muted: true, mute_end: null, level: 3 }])) }
    : notifyOf(guildId))),
  set_notify: ({ guildId, change }) => {
    const end = change.muted && change.duration > 0 ? new Date(Date.now() + change.duration * 1000).toISOString() : null;
    if (guildId === '@me') {
      const dm = dms.find((d) => d.id === change.channelId);
      if (dm && change.muted != null) dm.muted = change.muted;
      SNAP();
      return handlers.get_notify({ guildId });
    }
    const n = notifyOf(guildId);
    if (change.channelId) {
      const o = n.channels[change.channelId] || (n.channels[change.channelId] = { muted: false, mute_end: null, level: 3 });
      if (change.muted != null) Object.assign(o, { muted: change.muted, mute_end: change.muted ? end : null });
      if (change.level != null) o.level = change.level;
    } else {
      if (change.muted != null) Object.assign(n, { muted: change.muted, mute_end: change.muted ? end : null });
      if (change.level != null) n.level = change.level;
      if (change.suppressEveryone != null) n.suppress_everyone = change.suppressEveryone;
      if (change.suppressRoles != null) n.suppress_roles = change.suppressRoles;
    }
    refreshGuild(guildId);
    return JSON.parse(JSON.stringify(n));
  },
  set_favorite: ({ guildId, channelId, on }) => {
    const c = guildId === '@me' ? dms.find((d) => d.id === channelId) : (channels[guildId] || []).find((x) => x.id === channelId);
    if (!c) return fail(L('Ungültige Eingabe.', 'Invalid input.'));
    c.favorite = on;
    if (guildId === '@me') SNAP();
    else refreshGuild(guildId);
    return null;
  },
  mark_read: ({ guildId, channelId }) => {
    if (guildId) {
      for (const c of channels[guildId] || []) Object.assign(c, { unread: false, mentions: 0 });
      refreshGuild(guildId);
    } else if (channelId) {
      const gid = guildOf(channelId);
      if (gid) {
        for (const c of channels[gid]) if (c.id === channelId || c.parent_id === channelId) Object.assign(c, { unread: false, mentions: 0 });
        refreshGuild(gid);
      } else {
        const dm = dms.find((d) => d.id === channelId);
        if (dm) Object.assign(dm, { unread: false, mentions: 0 });
        SNAP();
      }
    }
    return null;
  },
  get_mentions: ({ before, guildId, everyone }) => new Promise((resolve) => setTimeout(() => {
    let list = mockMentions();
    if (guildId) list = list.filter((m) => m.guild_id === guildId);
    if (!everyone) list = list.filter((m) => !m.mention_everyone);
    if (before) list = list.filter((m) => cmp(m.id, before) < 0);
    resolve(JSON.parse(JSON.stringify(list.slice(0, 25))));
  }, 120)),
  delete_mention: ({ messageId }) => {
    mentionList = mockMentions().filter((m) => m.id !== messageId);
    return null;
  },
  block_user: ({ userId }) => {
    const u = PEOPLE.find((x) => x.id === userId) || user(userId, 'unbekannt', null);
    friends = friends.filter((f) => f.user.id !== userId);
    friends.push(friend(u, 2));
    friendsChanged();
    return null;
  },
  set_friend_nickname: ({ userId, nickname }) => {
    const f = friends.find((x) => x.user.id === userId && x.kind === 1);
    if (f) f.nickname = String(nickname || '').trim() || null;
    friendsChanged();
    return null;
  },
  create_group: ({ userIds }) => {
    if (userIds.length < 2 || userIds.length > 9) return fail(t('core.error.groupSize'));
    const members = userIds.map((id) => PEOPLE.find((u) => u.id === id)).filter(Boolean);
    const id = sf();
    dms.unshift({ id, kind: 3, name: members.map((u) => u.global_name || u.username).join(', '), icon: null, recipients: members, last_message_id: id, unread: false, mentions: 0, muted: false, owner: true });
    SNAP();
    return id;
  },
  rename_group: ({ channelId, name }) => {
    const dm = dms.find((d) => d.id === channelId);
    if (dm) dm.name = String(name).trim() || dm.recipients.map((u) => u.global_name || u.username).join(', ');
    SNAP();
    return null;
  },
  add_group_member: ({ channelId, userId }) => {
    const dm = dms.find((d) => d.id === channelId);
    const u = PEOPLE.find((x) => x.id === userId);
    if (dm && u && !dm.recipients.some((r) => r.id === userId)) dm.recipients.push(u);
    SNAP();
    return null;
  },
  remove_group_member: ({ channelId, userId }) => {
    const dm = dms.find((d) => d.id === channelId);
    if (dm) dm.recipients = dm.recipients.filter((r) => r.id !== userId);
    SNAP();
    return null;
  },
  close_dm: ({ channelId }) => {
    dms = dms.filter((d) => d.id !== channelId);
    SNAP();
    return null;
  },
  accept_message_request: ({ channelId }) => {
    const dm = dms.find((d) => d.id === channelId && d.request);
    if (!dm) return fail(t('core.error.unknownChannel'));
    return new Promise((resolve) => setTimeout(() => {
      dm.request = false;
      dm.spam = false;
      emit('rf:snapshot', snapshot(), 0);
      resolve(null);
    }, 150));
  },
  reject_message_request: ({ channelId }) => {
    if (!dms.some((d) => d.id === channelId && d.request)) return fail(t('core.error.unknownChannel'));
    return new Promise((resolve) => setTimeout(() => {
      dms = dms.filter((d) => d.id !== channelId);
      emit('rf:snapshot', snapshot(), 0);
      resolve(null);
    }, 150));
  },
  get_member_verification: ({ guildId }) => {
    const g = guilds.find((x) => x.id === guildId);
    return new Promise((resolve) => setTimeout(() => resolve({
      description: L('Willkommen beim **Tauri-Treff**! Bitte lies dir kurz unsere Regeln durch.', 'Welcome to the **Tauri Meetup**! Please take a moment to read our rules.'),
      fields: [{
        kind: 'TERMS', label: L('Lies die Regeln und stimme ihnen zu', 'Read and agree to the rules'), description: null, required: true, placeholder: null, choices: [],
        values: [
          L('Sei freundlich und respektvoll.', 'Be kind and respectful.'),
          L('Kein Spam und keine Werbung.', 'No spam and no advertising.'),
          L('Fragen gehören nach **#hilfe**, Projekte nach **#zeigen**.', 'Questions go in **#help**, projects in **#showcase**.'),
          L('Teile keine privaten Daten anderer.', "Don't share other people's private data."),
        ],
      }],
      manual: false,
      supported: true,
      guild_name: g ? g.name : null,
    }), 200));
  },
  submit_member_verification: ({ guildId, answers }) => {
    if (!Array.isArray(answers) || answers[0] !== true) return fail(t('core.error.rulesNotAccepted'));
    const g = guilds.find((x) => x.id === guildId);
    return new Promise((resolve) => setTimeout(() => {
      if (g && g.pending) {
        g.pending = false;
        for (const c of channels[guildId] || []) Object.assign(c, { can_send: true, can_attach: true, can_react: true, can_poll: true, can_create_threads: true, can_use_commands: true });
        emit('rf:snapshot', snapshot(), 0);
        emit('rf:channels', { guild_id: guildId, channels: channels[guildId] }, 10);
      }
      resolve(true);
    }, 250));
  },
  get_note: ({ userId }) => new Promise((resolve) => setTimeout(() => resolve(notes[userId] || null), 120)),
  set_note: ({ userId, note }) => {
    const text = String(note || '').trim();
    if ([...text].length > 256) return fail(t('core.error.noteTooLong'));
    if (text) notes[userId] = text;
    else delete notes[userId];
    return new Promise((resolve) => setTimeout(() => resolve(text || null), 120));
  },
  update_profile: ({ change }) => {
    if (change.globalName != null) ME.global_name = String(change.globalName).trim() || null;
    if (change.removeAvatar) ME.avatar = null;
    const p = PROFILES[ME.id] || (PROFILES[ME.id] = { roles: [] });
    if (change.bio != null) p.bio = String(change.bio).trim();
    if (change.pronouns != null) p.pronouns = String(change.pronouns).trim();
    SNAP();
    return null;
  },
  set_guild_nick: ({ guildId, nick }) => {
    const g = guilds.find((x) => x.id === guildId);
    if (g) g.nick = String(nick).trim() || null;
    SNAP();
    return null;
  },
  save_folders: ({ folders: list }) => {
    applyFolders(list);
    SNAP();
    return null;
  },
  forward_message: ({ channelId, messageId, targets, comment }) => {
    const src = channelMessages(channelId).find((m) => m.id === messageId);
    if (!src) return fail(L('Unbekannte Nachricht', 'Unknown message'));
    for (const target of targets) {
      const fw = msg(target, ME, '', 0, { message_reference: { type: 1, channel_id: channelId, message_id: messageId }, message_snapshots: [{ message: { content: src.content, attachments: src.attachments, embeds: src.embeds, timestamp: src.timestamp } }] });
      channelMessages(target).push(fw);
      emit('rf:message_create', { ...fw }, 150);
      if (comment) {
        const c = msg(target, ME, comment, 0);
        channelMessages(target).push(c);
        emit('rf:message_create', { ...c }, 200);
      }
    }
    return targets.length;
  },
  get_stickers: ({ channelId }) => ({
    premium: false,
    guilds: Object.entries(GUILD_STICKERS).map(([gid, stickers]) => ({ guild_id: gid, guild_name: guilds.find((g) => g.id === gid)?.name || '', guild_icon: null, stickers, usable: guildOf(channelId) === gid })),
  }),
  sticker_packs: () => new Promise((resolve) => setTimeout(() => resolve(JSON.parse(JSON.stringify(STICKER_PACKS))), 150)),
  get_moderation: ({ guildId, userId }) => {
    const g = guilds.find((x) => x.id === guildId);
    const can = (g && g.can) || {};
    const isMe = userId === ME.id;
    const above = !isMe && userId !== BOT.id;
    const mine = memberRoles[userId] || [];
    return {
      kick: can.kick && above, ban: can.ban && above, timeout: can.moderate && above, roles: can.manage_roles,
      nick: isMe ? can.change_nickname : can.manage_nicknames && above,
      timeout_until: timeouts[userId] || null, current_nick: null,
      role_list: MOD_ROLES.map((r) => ({ id: r.id, name: r.name, color: r.color, assigned: mine.includes(r.id), editable: !!can.manage_roles && !r.managed && r.position < 5 })),
    };
  },
  kick_member: () => new Promise((resolve) => setTimeout(() => resolve(null), 150)),
  ban_member: () => new Promise((resolve) => setTimeout(() => resolve(null), 150)),
  get_bans: ({ guildId }) => {
    const g = guilds.find((x) => x.id === guildId);
    if (!g || !g.can.ban) return fail(L('Dafür fehlt dir die Berechtigung.', "You don't have permission for this."));
    return new Promise((resolve) => setTimeout(() => resolve(JSON.parse(JSON.stringify(bans[guildId] || []))), 200));
  },
  unban_member: ({ guildId, userId }) => {
    bans[guildId] = (bans[guildId] || []).filter((b) => b.user.id !== userId);
    return new Promise((resolve) => setTimeout(() => resolve(null), 150));
  },
  timeout_member: ({ userId, seconds }) => {
    timeouts[userId] = seconds ? new Date(Date.now() + seconds * 1000).toISOString() : null;
    return null;
  },
  set_member_nick: () => null,
  set_member_role: ({ userId, roleId, add }) => {
    const list = memberRoles[userId] || (memberRoles[userId] = []);
    memberRoles[userId] = add ? [...new Set([...list, roleId])] : list.filter((r) => r !== roleId);
    return null;
  },
  delete_channel: ({ channelId }) => {
    const gid = guildOf(channelId);
    if (gid) {
      channels[gid] = channels[gid].filter((c) => c.id !== channelId).map((c) => (c.parent_id === channelId ? { ...c, parent_id: null } : c));
      emit('rf:channels', { guild_id: gid, channels: channels[gid] }, 100);
    }
    return null;
  },
  open_external: ({ url }) => {
    console.info('[Vorschau] Würde im Browser öffnen:', url);
    return null;
  },
};

window.__TAURI__ = {
  core: {
    Channel: class { onmessage = () => {}; },
    // wie Tauri unter Linux
    convertFileSrc: (path, protocol = 'asset') => `${protocol}://localhost/${encodeURIComponent(path)}`,
    invoke(cmd, args = {}) {
      const fn = handlers[cmd];
      if (!fn) return Promise.reject(`Unbekannter Befehl ${cmd}`);
      try {
        // Wie bei Tauri: eine Kopie (JSON), nie dieselben Objekte
        return Promise.resolve(fn(args)).then((r) => (r === undefined || r === null || r instanceof Blob ? r : JSON.parse(JSON.stringify(r))));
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
  const lines = L(['Klingt gut!', 'Gleich wieder da.', 'Hat jemand den Link noch?', 'Haha, genau 😄', 'Ich teste das heute Abend.'],
    ['Sounds good!', 'Back in a minute.', 'Does anyone still have the link?', 'Haha, exactly 😄', "I'll test it tonight."]);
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
