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
  setActiveChannel: (channelId) => invoke('set_active_channel', { channelId }),
  /** page: { before } | { after } | { around } – ohne: die neuesten */
  fetchMessages: (channelId, page = {}) => invoke('fetch_messages', {
    channelId, before: page.before || null, after: page.after || null, around: page.around || null,
  }),
  sendMessage: (channelId, content, nonce, replyTo = null, files = null) =>
    invoke('send_message', { channelId, content, nonce, replyTo, files }),
  editMessage: (channelId, messageId, content) => invoke('edit_message', { channelId, messageId, content }),
  deleteMessage: (channelId, messageId) => invoke('delete_message', { channelId, messageId }),
  ack: (channelId, messageId) => invoke('ack_message', { channelId, messageId }),
  setReaction: (channelId, messageId, emoji, add) => invoke('set_reaction', { channelId, messageId, emoji, add }),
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
};

/** Fehlermeldung aus einem abgelehnten invoke() lesbar machen. */
export function errorText(err) {
  if (!err) return tr('error.unknown');
  if (typeof err === 'string') return err;
  return err.message || String(err);
}
