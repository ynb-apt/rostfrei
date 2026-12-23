// Zentraler Zustand der Oberfläche + einfacher Ereignisbus.

const listeners = new Map();

export function on(event, fn) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(fn);
  return () => listeners.get(event).delete(fn);
}

export function emit(event, data) {
  for (const fn of listeners.get(event) || []) {
    try {
      fn(data);
    } catch (err) {
      console.error(`Fehler bei ${event}:`, err);
    }
  }
}

export function loadJson(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v ? JSON.parse(v) : fallback;
  } catch {
    return fallback;
  }
}

export function saveJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* Speicher voll oder deaktiviert */
  }
}

export const MAX_MESSAGES = 400;
/** Dateien je Nachricht (Vorgabe von Discord) */
export const MAX_FILES = 10;

export const store = {
  platform: 'linux',
  version: '0.0.0',
  settings: {},
  status: { state: 'logged_out', detail: null },

  me: null,
  /** { premium_type, nsfw_allowed, mfa_enabled } */
  account: {},
  /** Eigener Status-Text { text, emoji_name, emoji_id, expires_at } oder null */
  customStatus: null,
  /** Seit einer Weile keine Eingabe: Andere sehen „abwesend“ */
  away: false,
  guilds: [],
  /** Server-Ordner der Leiste: { id, name, color, guild_ids } */
  folders: [],
  dms: [],
  /** guildId → ChannelView[] */
  channels: new Map(),
  /** Aktuelle Auswahl: guildId ist '@me' für Direktnachrichten */
  view: { guildId: '@me', channelId: null },
  /** channelId → { list: [] (alt → neu), hasMore, loading, loaded } */
  messages: new Map(),
  /** guildId → Map(userId → {name, color, avatar}) */
  members: new Map(),
  /** channelId → Map(userId → {name, until}) */
  typing: new Map(),
  /** Freunde, Anfragen und Blockierte (FriendView aus dem Rust-Kern) */
  friends: [],
  /** Gemerkte Nachrichten { id: Zeitpunkt der Erinnerung|null }, wie viele fällig sind und wie viele nur auf diesem Gerät stehen */
  saved: { messages: {}, due: 0, local: 0 },
  /** Andere Konten auf diesem Gerät { id, username, global_name, avatar } */
  accounts: [],

  collapsed: new Set(loadJson('rf.collapsed', [])),
  lastChannel: loadJson('rf.lastChannel', {}),
  lastGuild: loadJson('rf.lastGuild', '@me'),

  toggleCollapsed(categoryId) {
    if (this.collapsed.has(categoryId)) this.collapsed.delete(categoryId);
    else this.collapsed.add(categoryId);
    saveJson('rf.collapsed', [...this.collapsed]);
  },

  rememberGuild(guildId) {
    this.lastGuild = guildId;
    saveJson('rf.lastGuild', guildId);
  },

  rememberChannel(guildId, channelId) {
    this.lastChannel[guildId] = channelId;
    saveJson('rf.lastChannel', this.lastChannel);
    this.lastGuild = guildId;
    saveJson('rf.lastGuild', guildId);
  },

  guild(id) {
    return this.guilds.find((g) => g.id === id) || null;
  },

  /** Größte Datei (Bytes), die Konto oder Server erlauben */
  uploadLimit(guildId = null) {
    const guild = guildId && this.guild(guildId);
    const nitro = { 1: 50, 2: 1024, 3: 50 }[this.account.premium_type] || 20;
    const boost = { 2: 50, 3: 100 }[guild ? guild.premium_tier : 0] || 20;
    return Math.max(nitro, boost) * 1024 * 1024;
  },

  dm(id) {
    return this.dms.find((d) => d.id === id) || null;
  },

  /** Status eines Freundes (online, idle, dnd, offline) – sonst null. */
  presenceOf(userId) {
    const f = this.friends.find((x) => x.user.id === userId && x.kind === 1);
    return f ? f.status : null;
  },

  /** Kanal (Server oder DM) nach ID suchen. */
  channel(id) {
    for (const [guildId, list] of this.channels) {
      const c = list.find((x) => x.id === id);
      if (c) return { ...c, guildId };
    }
    const dm = this.dm(id);
    return dm ? { ...dm, guildId: '@me', isDm: true } : null;
  },

  channelState(channelId) {
    let s = this.messages.get(channelId);
    if (!s) {
      s = { list: [], hasMore: true, loading: false, loaded: false };
      this.messages.set(channelId, s);
    }
    return s;
  },

  member(guildId, userId) {
    return this.members.get(guildId)?.get(userId) || null;
  },

  reset() {
    this.me = null;
    this.customStatus = null;
    this.away = false;
    this.guilds = [];
    this.folders = [];
    this.dms = [];
    this.channels.clear();
    this.messages.clear();
    this.members.clear();
    this.typing.clear();
    this.view = { guildId: '@me', channelId: null };
  },
};
