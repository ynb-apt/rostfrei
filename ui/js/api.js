// Brücke zum Rust-Kern. Die Oberfläche selbst macht keine Netzwerkanfragen
// (bis auf Bilder von Discords CDN, per CSP eingeschränkt – mit Proxy/Tor
// laufen auch die über den Rust-Kern).

import { t as tr } from './i18n.js';

function tauri() {
  const t = window.__TAURI__;
  if (!t) throw new Error('Tauri API not available');
  return t;
}

const invoke = (cmd, args) => tauri().core.invoke(cmd, args);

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
  getSnapshot: () => invoke('get_snapshot'),
  getChannels: (guildId) => invoke('get_channels', { guildId }),
  /** Kanäle aller Server für den Schnellwechsler (ohne Abos) */
  getSwitchIndex: () => invoke('get_switch_index'),
  setActiveChannel: (channelId) => invoke('set_active_channel', { channelId }),
  setAppVisible: (visible) => invoke('set_app_visible', { visible }),
  /** page: { before } | { after } | { around } – ohne: die neuesten */
  fetchMessages: (channelId, page = {}) => invoke('fetch_messages', {
    channelId, before: page.before || null, after: page.after || null, around: page.around || null,
  }),
  sendMessage: (channelId, content, nonce, replyTo = null, files = null, stickerIds = null, poll = null) =>
    invoke('send_message', { channelId, content, nonce, replyTo, files, stickerIds, poll }),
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
  checkProxy: () => invoke('check_proxy'),
  /** scope: { guildId, channelId? } für Server, { channelId } für Direktnachrichten */
  searchMessages: (scope, content, authorId = null, offset = 0) => invoke('search_messages', {
    guildId: scope.guildId || null, channelId: scope.channelId || null, content, authorId, offset,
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
  /** Aktive oder archivierte Threads eines Kanals bzw. Beiträge eines Forums */
  searchThreads: (channelId, archived = false, offset = 0) => invoke('search_threads', { channelId, archived, offset }),
  /** → { guild_id, channel } */
  openThread: (threadId) => invoke('open_thread', { threadId }),
  setThreadJoined: (threadId, join) => invoke('set_thread_joined', { threadId, join }),
  /** messageId: Thread zu dieser Nachricht; ohne: neuer Thread im Kanal */
  createThread: (channelId, messageId, name) => invoke('create_thread', { channelId, messageId, name }),
  createForumPost: (channelId, name, content, tags = []) => invoke('create_forum_post', { channelId, name, content, tags }),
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
  /** change: { name?, topic?, slowmode?, nsfw? } */
  editChannel: (channelId, change) => invoke('edit_channel', { channelId, change }),
  createChannel: (guildId, name, kind, parentId = null) => invoke('create_channel', { guildId, name, kind, parentId }),
  deleteChannel: (channelId) => invoke('delete_channel', { channelId }),
  /** change: { name?, icon? (data-URL), removeIcon? } */
  editGuild: (guildId, change) => invoke('edit_guild', { guildId, change }),
};

/** Fehlermeldung aus einem abgelehnten invoke() lesbar machen. */
export function errorText(err) {
  if (!err) return tr('error.unknown');
  if (typeof err === 'string') return err;
  return err.message || String(err);
}
