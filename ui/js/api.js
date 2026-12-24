// Brücke zum Rust-Kern. Die Oberfläche selbst macht keine Netzwerkanfragen
// (bis auf Bilder von Discords CDN, per CSP eingeschränkt – mit Proxy/Tor
// laufen auch die über den Rust-Kern).

import { t as tr } from './i18n.js';
import { fileToBase64 } from './util.js';

/** Dateien gehen in Stücken von 1 MiB an den Rust-Kern. */
const CHUNK = 1024 * 1024;

function tauri() {
  const t = window.__TAURI__;
  if (!t) throw new Error('Tauri API not available');
  return t;
}

const invoke = (cmd, args) => tauri().core.invoke(cmd, args);

let askMfa = null;

/** fn({ ticket, methods }) → true, sobald die zweite Bestätigung erteilt ist */
export const setMfaHandler = (fn) => { askMfa = fn; };

/** Wie invoke – verlangt Discord eine zweite Bestätigung, wird gefragt und der Schritt wiederholt. */
async function guarded(cmd, args) {
  try {
    return await invoke(cmd, args);
  } catch (err) {
    const text = typeof err === 'string' ? err : '';
    if (!askMfa || !text.startsWith('mfa:') || !(await askMfa(JSON.parse(text.slice(4))))) throw err;
    return invoke(cmd, args);
  }
}

export function listen(event, handler) {
  return tauri().event.listen(event, (e) => {
    try {
      handler(e.payload);
    } catch (err) {
      console.error(`Fehler in Ereignis ${event}:`, err);
    }
  });
}

export const api = {
  bootstrap: () => invoke('bootstrap'),
  loginToken: (token) => invoke('login_token', { token }),
  startWebLogin: () => invoke('start_web_login'),
  logout: () => invoke('logout'),
  /** Noch einmal nach dem Schlüssel zum gespeicherten Login fragen */
  unlockSession: () => invoke('unlock_session'),
  /** Ist der Login verschlüsselt gespeichert? { on, why, detail } */
  loginProtection: () => invoke('login_protection'),
  protectLogin: (on) => invoke('protect_login', { on }),
  /** Andere Konten auf diesem Gerät → [{ id, username, global_name, avatar }] */
  listAccounts: () => invoke('list_accounts'),
  /** Aktives Konto beiseitelegen (ohne es abzumelden) und die Anmeldung zeigen */
  parkAccount: () => invoke('park_account'),
  switchAccount: (id) => invoke('switch_account', { id }),
  forgetAccount: (id) => invoke('forget_account', { id }),
  /** Angeklickte Mitteilung → { channel_id, guild_id, message_id } oder null */
  takeOpenRequest: () => invoke('take_open_request'),
  /** Gemerkte Nachrichten und Erinnerungen → { messages: { id: Zeitpunkt|null }, due, local } */
  savedState: () => invoke('saved_state'),
  /** → [{ channel_id, message_id, saved_at, due_at, message, local }]; fresh: vorher Discord fragen */
  savedList: (fresh) => invoke('saved_list', { fresh }),
  saveMessage: (channelId, messageId, dueAt, message) => invoke('save_message', { channelId, messageId, dueAt, message }),
  unsaveMessage: (channelId, messageId) => invoke('unsave_message', { channelId, messageId }),
  finishReminder: (channelId, messageId) => invoke('finish_reminder', { channelId, messageId }),
  /** Computer: { tray, autostart } */
  desktopState: () => invoke('desktop_state'),
  setAutostart: (on) => invoke('set_autostart', { on }),
  /** → { version, url }; fragt GitHub */
  latestRelease: () => invoke('latest_release'),
  getSnapshot: () => invoke('get_snapshot'),
  getChannels: (guildId) => invoke('get_channels', { guildId }),
  /** Kanäle aller Server für den Schnellwechsler (ohne Abos) */
  getSwitchIndex: () => invoke('get_switch_index'),
  setActiveChannel: (channelId) => invoke('set_active_channel', { channelId }),
  setAppVisible: (visible) => invoke('set_app_visible', { visible }),
  /** Es tut sich etwas: nicht (mehr) abwesend */
  userActive: () => invoke('user_active'),
  /** page: { before } | { after } | { around } – ohne: die neuesten */
  fetchMessages: (channelId, page = {}) => invoke('fetch_messages', {
    channelId, before: page.before || null, after: page.after || null, around: page.around || null,
  }),
  /**
   * files: [{ name, mime, description, spoiler, upload (aus stageFile) | data (Base64) }]
   * options: { silent, ping (Antwort erwähnt), voice: { duration, waveform } }
   */
  sendMessage: (channelId, content, nonce, replyTo = null, files = null, stickerIds = null, poll = null, options = {}) =>
    invoke('send_message', { channelId, content, nonce, replyTo, files, stickerIds, poll, options }),
  /** Datei in Stücken an den Rust-Kern geben → Kennung für sendMessage */
  async stageFile(file) {
    let id = null;
    let at = 0;
    do {
      const part = file.slice(at, at + CHUNK);
      id = await invoke('stage_chunk', { id, data: await fileToBase64(part) });
      at += CHUNK;
    } while (at < file.size);
    return id;
  },
  cancelUpload: (nonce) => invoke('cancel_transfer', { id: nonce }),
  recordStart: () => invoke('record_start'),
  /** → { data (Base64, OGG), duration, waveform } oder null (verworfen) */
  recordStop: (keep) => invoke('record_stop', { keep }),
  /** Datei von Discord im Ordner „Downloads“ speichern → { name, path } */
  download: (id, url, name) => invoke('download', { id, url, name }),
  cancelDownload: (id) => invoke('cancel_transfer', { id }),
  /** → { languages: [Code], installed: [{ name: 'fr-en', size }] } */
  translateLanguages: () => invoke('translate_languages'),
  /** { text, to, from?, nearby?, last? } → { from, text, missing: [{ name, size }] } */
  translateText: (args) => invoke('translate_text', args),
  /** Fortschritt meldet 'rf:packs'; abbrechen mit cancelDownload(id) */
  fetchPacks: (id, names) => invoke('fetch_packs', { id, names }),
  removePack: (name) => invoke('remove_pack', { name }),
  showDownload: (path) => invoke('show_download', { path }),
  /** Text als Datei im Ordner „Downloads“ → { name, path } */
  saveText: (name, text) => invoke('save_text', { name, text }),
  /** Ton oder Video als Ganzes laden (wo die WebView es nicht selbst kann) → Blob */
  fetchMedia: async (url) => toBlob(await invoke('fetch_media', { url })),
  /** Android, „Teilen“ aus anderen Apps → { text, files: [{ name, mime, size, readable }] } oder null */
  takeShared: () => invoke('take_shared'),
  /** Inhalt einer geteilten Datei ab `at`, ein Stück → Blob */
  readShared: async (file, at) => toBlob(await invoke('read_shared', { file, at })),
  dropShared: () => invoke('drop_shared'),
  editMessage: (channelId, messageId, content) => invoke('edit_message', { channelId, messageId, content }),
  deleteMessage: (channelId, messageId) => invoke('delete_message', { channelId, messageId }),
  ack: (channelId, messageId) => invoke('ack_message', { channelId, messageId }),
  setReaction: (channelId, messageId, emoji, add) => invoke('set_reaction', { channelId, messageId, emoji, add }),
  /** Bis wohin gelesen war (ID oder null) – vor dem Gelesen-Markieren abfragen */
  readMarker: (channelId) => invoke('read_marker', { channelId }),
  /** Ab dieser Nachricht ungelesen; mentions: Erwähnungen ab hier */
  markUnread: (channelId, messageId, mentions) => invoke('mark_unread', { channelId, messageId, mentions }),
  /** → { users: [{ user, name }], more } */
  reactionUsers: (channelId, messageId, emoji, burst = false, after = null) => invoke('reaction_users', { channelId, messageId, emoji, burst, after }),
  sendTyping: (channelId) => invoke('send_typing', { channelId }),
  getSettings: () => invoke('get_settings'),
  /** Texte für Meldungen des Rust-Kerns in der gewählten Sprache (Schlüssel core.*) */
  setLanguage: (strings) => invoke('set_language', { strings }),
  saveSettings: (settings) => invoke('save_settings', { settings }),
  requestNotificationPermission: () => invoke('request_notification_permission'),
  openExternal: (url) => invoke('open_external', { url }),
  /** icon: Variante oder 'custom'; png: neues eigenes Bild als Base64 */
  setAppIcon: (icon, png = null) => invoke('set_app_icon', { icon, png }),
  /** Nur Android: Ist das System dunkel? */
  systemDark: () => invoke('system_dark'),
  /** App-Sperre (Android) → Minuten im Hintergrund bis zur Sperre; -1 = aus, -2 = Handy ohne Bildschirmsperre */
  appLock: () => invoke('app_lock'),
  /** Das Handy fragt nach Fingerabdruck oder PIN, danach kommt das Ereignis `rf-lock`. */
  setAppLock: (minutes, title) => invoke('set_app_lock', { minutes, title }),
  /** Farbe um die Oberfläche herum: Fenster (Desktop) oder Systemleisten (Android) */
  setFrame: (color, light) => invoke('set_frame', { color, light }),
  checkProxy: () => invoke('check_proxy'),
  /** scope: { guildId, channelId? } für Server, { channelId } für Direktnachrichten */
  searchMessages: (scope, content, filters = {}, offset = 0) => invoke('search_messages', {
    guildId: scope.guildId || null, channelId: scope.channelId || null, content, filters, offset,
  }),
  getPins: (channelId) => invoke('get_pins', { channelId }),
  setPinned: (channelId, messageId, pinned) => invoke('set_pinned', { channelId, messageId, pinned }),
  getProfile: (userId, guildId = null) => invoke('get_profile', { userId, guildId }),
  openDm: (userId) => invoke('open_dm', { userId }),
  getEmojis: () => invoke('get_emojis'),
  searchMembers: (guildId, query) => invoke('search_members', { guildId, query }),
  votePoll: (channelId, messageId, answerIds) => invoke('vote_poll', { channelId, messageId, answerIds }),
  getFriends: () => invoke('get_friends'),
  acceptFriend: (userId) => invoke('accept_friend', { userId }),
  /** Freund entfernen, Anfrage ablehnen/zurückziehen, Blockierung aufheben */
  removeFriend: (userId) => invoke('remove_friend', { userId }),
  addFriend: (username) => invoke('add_friend', { username }),
  /** ranges: Abschnitte à 100 Einträge, z. B. [[0, 99], [100, 199]] */
  openMemberList: (guildId, channelId, ranges) => invoke('open_member_list', { guildId, channelId, ranges }),
  closeMemberList: () => invoke('close_member_list'),
  // ---------------------------------------------------------------- Anrufe
  voiceState: () => invoke('voice_state'),
  getCalls: () => invoke('get_calls'),
  /** ring: bei den anderen klingeln lassen; codecs: { decode, encode } */
  voiceJoin: (channelId, ring, codecs) => invoke('voice_join', { channelId, ring, decode: codecs.decode, encode: codecs.encode }),
  voiceLeave: () => invoke('voice_leave'),
  /** { muted } oder { deafened } */
  voiceMute: (change) => invoke('voice_mute', { muted: null, deafened: null, ...change }),
  voiceKey: (down) => invoke('voice_key', { down }),
  /** Computer: systemweite Sprechtaste ausprobieren; liefert ihren Namen, wenn das System ihn verrät */
  tryPushKey: () => invoke('try_push_key'),
  /** → neue Einstellungen */
  voiceUserVolume: (userId, stream, volume, muted) => invoke('voice_user_volume', { userId, stream, volume, muted }),
  voiceDevices: () => invoke('voice_devices'),
  voiceSoundSources: () => invoke('voice_sound_sources'),
  voiceCheck: (meter, test) => invoke('voice_check', { meter, test }),
  voiceStopRinging: (channelId, userIds = null) => invoke('voice_stop_ringing', { channelId, userIds }),
  voiceRing: (channelId, userIds = null) => invoke('voice_ring', { channelId, userIds }),
  voiceCode: (userId) => invoke('voice_code', { userId }),
  /** action: { mute: bool } | { deafen: bool } | { move: Kanal-ID oder null } */
  voiceModerate: (guildId, userId, action) => invoke('voice_moderate', { guildId, userId, action }),
  stageVoice: (action, userId = null) => invoke('stage_voice', { action, userId }),
  stageTopic: (channelId, topic, running) => invoke('stage_topic', { channelId, topic, running }),
  setVoiceStatus: (channelId, status) => invoke('set_voice_status', { channelId, status }),
  getSounds: (guildId) => invoke('get_sounds', { guildId }),
  playSound: (channelId, soundId, sourceGuildId = null) => invoke('play_sound', { channelId, soundId, sourceGuildId }),
  /** picture: { width, height, fps, bitrate } oder null (aus) */
  voiceCamera: (picture) => invoke('voice_camera', { picture }),
  streamShare: (picture, sound = null) => invoke('stream_share', { picture, sound }),
  streamWatch: (userId, watch) => invoke('stream_watch', { userId, watch }),
  voiceFrames: (onFrame) => {
    const channel = new (tauri().core.Channel)();
    channel.onmessage = onFrame;
    return invoke('voice_frames', { channel });
  },
  voiceFramesDone: (count) => invoke('voice_frames_done', { count }),
  voiceWants: (link, wants) => invoke('voice_wants', { link, wants }),
  voiceKeyframe: (link, ssrc) => invoke('voice_keyframe', { link, ssrc }),
  /** bytes: Kopf und kodiertes Bild (siehe voice_frame in voice.rs) */
  voiceFrame: (bytes) => invoke('voice_frame', bytes),
  /** Aktive oder archivierte Threads eines Kanals bzw. Beiträge eines Forums */
  searchThreads: (channelId, archived = false, offset = 0, filter = null) => invoke('search_threads', { channelId, archived, offset, filter }),
  /** → { guild_id, channel } */
  openThread: (threadId) => invoke('open_thread', { threadId }),
  setThreadJoined: (threadId, join) => invoke('set_thread_joined', { threadId, join }),
  /** messageId: Thread zu dieser Nachricht; ohne: neuer Thread im Kanal */
  createThread: (channelId, messageId, name) => invoke('create_thread', { channelId, messageId, name }),
  createForumPost: (channelId, name, content, tags = [], files = []) => invoke('create_forum_post', { channelId, name, content, tags, files }),
  // Apps und Bots
  commandIndex: (channelId) => invoke('command_index', { channelId }),
  guildRoles: (guildId) => invoke('guild_roles', { guildId }),
  runCommand: (channelId, applicationId, command, options, targetId, files, nonce) => invoke('run_command', { channelId, applicationId, command, options, targetId, files, nonce }),
  commandAutocomplete: (channelId, applicationId, command, options, nonce) => invoke('command_autocomplete', { channelId, applicationId, command, options, nonce }),
  clickComponent: (channelId, messageId, messageFlags, applicationId, componentType, customId, values, nonce) => invoke('click_component', { channelId, messageId, messageFlags, applicationId, componentType, customId, values, nonce }),
  submitModal: (channelId, applicationId, modalId, customId, components, files, nonce) => invoke('submit_modal', { channelId, applicationId, modalId, customId, components, files, nonce }),
  // Einladungen und Server
  getInvite: (code) => invoke('get_invite', { code }),
  /** → { guildId, channelId, verification, kind } */
  joinInvite: (code) => invoke('join_invite', { code }),
  /** Serverregeln → { description, fields, manual, supported, guild_name } */
  getMemberVerification: (guildId, inviteCode = null) => invoke('get_member_verification', { guildId, inviteCode }),
  /** answers je Feld: true (Regeln), Text oder Index → true = sofort drin, false = wird geprüft */
  submitMemberVerification: (guildId, answers, inviteCode = null) => invoke('submit_member_verification', { guildId, answers, inviteCode }),
  /** → Link; channelId optional (sonst ein passender Kanal) */
  createInvite: (guildId, channelId, maxAge, maxUses) => invoke('create_invite', { guildId, channelId, maxAge, maxUses }),
  leaveGuild: (guildId) => invoke('leave_guild', { guildId }),
  // Benachrichtigungen ('@me' = Direktnachrichten)
  getNotify: (guildId) => invoke('get_notify', { guildId }),
  /** change: { channelId?, muted?, duration?, level?, suppressEveryone?, suppressRoles? } */
  setNotify: (guildId, change) => invoke('set_notify', { guildId, change }),
  /** guildId: Server oder '@me' */
  setFavorite: (guildId, channelId, on) => invoke('set_favorite', { guildId, channelId, on }),
  markRead: ({ guildId = null, channelId = null }) => invoke('mark_read', { guildId, channelId }),
  getMentions: (before = null, guildId = null, roles = true, everyone = true) => invoke('get_mentions', { before, guildId, roles, everyone }),
  deleteMention: (messageId) => invoke('delete_mention', { messageId }),
  // Freunde und Gruppen
  blockUser: (userId) => invoke('block_user', { userId }),
  setFriendNickname: (userId, nickname) => invoke('set_friend_nickname', { userId, nickname }),
  createGroup: (userIds) => invoke('create_group', { userIds }),
  renameGroup: (channelId, name) => invoke('rename_group', { channelId, name }),
  addGroupMember: (channelId, userId) => invoke('add_group_member', { channelId, userId }),
  removeGroupMember: (channelId, userId) => invoke('remove_group_member', { channelId, userId }),
  /** Direktnachricht schließen oder Gruppe verlassen */
  closeDm: (channelId) => invoke('close_dm', { channelId }),
  acceptMessageRequest: (channelId) => invoke('accept_message_request', { channelId }),
  rejectMessageRequest: (channelId) => invoke('reject_message_request', { channelId }),
  /** Private Notiz zu einem Nutzer (null = keine) */
  getNote: (userId) => invoke('get_note', { userId }),
  /** Leer löscht die Notiz; → gespeicherte Notiz oder null */
  setNote: (userId, note) => invoke('set_note', { userId, note }),
  // Profil und Ordner
  /** change: { globalName?, avatar? (data-URL), removeAvatar?, bio?, pronouns? } */
  updateProfile: (change) => invoke('update_profile', { change }),
  setGuildNick: (guildId, nick) => invoke('set_guild_nick', { guildId, nick }),
  /** folders: [{ id, name, color, guild_ids }] – id null bei einzelnen Servern */
  saveFolders: (folders) => invoke('save_folders', { folders }),
  // Weiterleiten und Sticker
  forwardMessage: (channelId, messageId, targets, comment = null) => invoke('forward_message', { channelId, messageId, targets, comment }),
  getStickers: (channelId) => invoke('get_stickers', { channelId }),
  stickerPacks: () => invoke('sticker_packs'),
  // Moderation und Einstellungen
  getModeration: (guildId, userId) => invoke('get_moderation', { guildId, userId }),
  kickMember: (guildId, userId, reason = null) => invoke('kick_member', { guildId, userId, reason }),
  banMember: (guildId, userId, deleteSeconds, reason = null) => invoke('ban_member', { guildId, userId, deleteSeconds, reason }),
  getBans: (guildId) => invoke('get_bans', { guildId }),
  unbanMember: (guildId, userId, reason = null) => invoke('unban_member', { guildId, userId, reason }),
  /** Ohne Text und Emoji: löschen; emoji: Unicode oder Name eines Server-Emojis (mit emojiId); expiresIn in Sekunden oder null */
  setCustomStatus: (text, emoji, emojiId, expiresIn) => invoke('set_custom_status', { text, emoji, emojiId, expiresIn }),
  /** seconds null hebt den Timeout auf */
  timeoutMember: (guildId, userId, seconds, reason = null) => invoke('timeout_member', { guildId, userId, seconds, reason }),
  setMemberNick: (guildId, userId, nick) => invoke('set_member_nick', { guildId, userId, nick }),
  setMemberRole: (guildId, userId, roleId, add) => invoke('set_member_role', { guildId, userId, roleId, add }),
  deleteChannel: (channelId) => invoke('delete_channel', { channelId }),
  // Serververwaltung: Rollen, Kanäle und Rechte; request() kennt die Namen aus catalog.rs
  adminView: (guildId) => invoke('admin_view', { guildId }),
  /** Namen zu Nutzer-IDs; unbekannte kommen als Ereignis 'members' nach */
  resolveMembers: (guildId, userIds) => invoke('resolve_members', { guildId, userIds }),
  /** args: { ids: { guild, role, … }, query?, body?, reason? } → Antwort von Discord */
  request: (name, args = {}) => guarded('request', { name, args }),
  /** kind: 'totp' | 'sms' | 'backup' | 'password' */
  confirmMfa: (ticket, kind, data) => invoke('confirm_mfa', { ticket, kind, data }),
  sendMfaSms: (ticket) => invoke('send_mfa_sms', { ticket }),
};

const toBlob = (raw) => (raw instanceof Blob ? raw : new Blob([raw instanceof ArrayBuffer ? raw : new Uint8Array(raw)]));

/** Fehlermeldung aus einem abgelehnten invoke() lesbar machen. */
export function errorText(err) {
  if (!err) return tr('error.unknown');
  if (err === 'cancelled') return ''; // selbst abgebrochen
  if (typeof err === 'string') return err.startsWith('mfa:') ? tr('core.error.mfaNeeded') : err;
  return err.message || String(err);
}
