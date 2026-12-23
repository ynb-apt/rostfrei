//! Lokaler Zustand einer angemeldeten Sitzung: Server, Kanäle, Rollen,
//! Direktnachrichten, Lesestatus und Stummschaltungen.
//!
//! Aufgebaut aus dem READY-Event und laufend durch Gateway-Events
//! aktualisiert. Das Parsen ist bewusst tolerant, weil Discord je nach
//! Fähigkeiten leicht unterschiedliche Formate liefert.

use std::collections::{HashMap, HashSet};

use serde::Serialize;
use serde_json::{json, Map, Value};

use crate::i18n::tr;
use crate::member_list::{Item, MemberList};
use crate::permissions::{self, Overwrite};
use crate::snowflake;
use crate::social::{self, ActivityView, FriendView, Presence, Relationship};
use crate::threads::{self, is_thread_kind, ForumTag, ThreadMeta, ThreadView};
use crate::util::{id_field, id_of, str_field, u64_of};

mod admin;
mod notify;
pub use notify::NotifyInfo;
pub use admin::{AdminChannel, AdminRole, AdminView, EventState, OverwriteView};
mod voice;
pub use voice::{CallView, OwnVoice, VoiceInfo, VoiceMemberView, VoiceState};

// Kanaltypen
pub const GUILD_TEXT: u8 = 0;
pub const DM: u8 = 1;
pub const GUILD_VOICE: u8 = 2;
pub const GROUP_DM: u8 = 3;
pub const GUILD_CATEGORY: u8 = 4;
pub const GUILD_ANNOUNCEMENT: u8 = 5;
pub const GUILD_STAGE_VOICE: u8 = 13;
pub const GUILD_FORUM: u8 = 15;
pub const GUILD_MEDIA: u8 = 16;

/// Nachrichten-Flag: nur für mich sichtbar (Antworten von Apps)
pub const MESSAGE_EPHEMERAL: u64 = 1 << 6;
/// Nachrichten-Flag: ohne Mitteilung verschickt („@silent“)
pub const SUPPRESS_NOTIFICATIONS: u64 = 1 << 12;

const LISTED_KINDS: [u8; 7] = [
    GUILD_TEXT,
    GUILD_VOICE,
    GUILD_CATEGORY,
    GUILD_ANNOUNCEMENT,
    GUILD_STAGE_VOICE,
    GUILD_FORUM,
    GUILD_MEDIA,
];

fn is_text_kind(kind: u8) -> bool {
    matches!(kind, GUILD_TEXT | GUILD_ANNOUNCEMENT)
}

/// Kanäle mit Nachrichten: Text, Ankündigungen, Threads und der Chat von Sprachkanälen.
fn is_messageable(kind: u8) -> bool {
    is_text_kind(kind) || is_thread_kind(kind) || is_voice_kind(kind)
}

fn is_forum_kind(kind: u8) -> bool {
    matches!(kind, GUILD_FORUM | GUILD_MEDIA)
}

fn is_voice_kind(kind: u8) -> bool {
    matches!(kind, GUILD_VOICE | GUILD_STAGE_VOICE)
}

// ------------------------------------------------------------------ Modelle

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct User {
    pub id: String,
    pub username: String,
    pub global_name: Option<String>,
    pub avatar: Option<String>,
    pub discriminator: Option<String>,
    pub bot: bool,
}

impl User {
    pub fn from_value(v: &Value) -> Option<Self> {
        Some(Self {
            id: id_field(v, "id")?,
            username: v["username"].as_str().unwrap_or_default().to_string(),
            global_name: str_field(v, "global_name"),
            avatar: str_field(v, "avatar"),
            discriminator: str_field(v, "discriminator").filter(|d| d != "0" && d != "0000"),
            bot: v["bot"].as_bool().unwrap_or(false),
        })
    }

    pub fn display_name(&self) -> &str {
        self.global_name.as_deref().unwrap_or(&self.username)
    }
}

#[derive(Debug, Clone)]
pub struct Role {
    pub id: String,
    pub name: String,
    pub color: u32,
    pub position: i64,
    pub permissions: u64,
    /// Von einer App oder einem Boost verwaltet – nicht von Hand vergebbar
    pub managed: bool,
    /// In der Mitgliederliste einzeln zeigen
    pub hoist: bool,
    pub mentionable: bool,
    pub icon: Option<String>,
    pub unicode_emoji: Option<String>,
}

impl Role {
    fn from_value(v: &Value) -> Option<Self> {
        let color = v["color"]
            .as_u64()
            .filter(|c| *c != 0)
            .or_else(|| v["colors"]["primary_color"].as_u64())
            .unwrap_or(0) as u32;
        Some(Self {
            id: id_field(v, "id")?,
            name: v["name"].as_str().unwrap_or_default().to_string(),
            color,
            position: v["position"].as_i64().unwrap_or(0),
            permissions: u64_of(&v["permissions"]),
            managed: v["managed"].as_bool().unwrap_or(false),
            hoist: v["hoist"].as_bool().unwrap_or(false),
            mentionable: v["mentionable"].as_bool().unwrap_or(false),
            icon: str_field(v, "icon"),
            unicode_emoji: str_field(v, "unicode_emoji"),
        })
    }
}

#[derive(Debug, Clone)]
pub struct Channel {
    pub id: String,
    pub kind: u8,
    pub name: String,
    pub position: i64,
    pub parent_id: Option<String>,
    pub topic: Option<String>,
    pub nsfw: bool,
    pub last_message_id: u64,
    pub overwrites: Vec<Overwrite>,
    pub slowmode: u32,
    /// Sprachkanäle: Teilnehmergrenze (0 = keine), Bitrate und feste Region
    pub user_limit: u32,
    pub bitrate: u32,
    pub rtc_region: Option<String>,
    /// Nur bei Threads (Typ 10–12)
    pub thread: Option<ThreadMeta>,
    /// Nur bei Foren: verfügbare Tags
    pub tags: Vec<ForumTag>,
}

impl Channel {
    fn from_value(v: &Value) -> Option<Self> {
        let overwrites = v["permission_overwrites"]
            .as_array()
            .map(|a| {
                a.iter()
                    .filter_map(|o| {
                        let kind = match &o["type"] {
                            Value::String(s) if s == "member" => 1,
                            Value::String(_) => 0,
                            other => other.as_u64().unwrap_or(0) as u8,
                        };
                        Some(Overwrite {
                            id: id_field(o, "id")?,
                            kind,
                            allow: u64_of(&o["allow"]),
                            deny: u64_of(&o["deny"]),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        Some(Self {
            id: id_field(v, "id")?,
            kind: v["type"].as_u64().unwrap_or(0) as u8,
            name: v["name"].as_str().unwrap_or_default().to_string(),
            position: v["position"].as_i64().unwrap_or(0),
            parent_id: id_field(v, "parent_id"),
            topic: str_field(v, "topic"),
            nsfw: v["nsfw"].as_bool().unwrap_or(false),
            last_message_id: u64_of(&v["last_message_id"]),
            overwrites,
            slowmode: v["rate_limit_per_user"].as_u64().unwrap_or(0) as u32,
            user_limit: v["user_limit"].as_u64().unwrap_or(0) as u32,
            bitrate: v["bitrate"].as_u64().unwrap_or(64_000) as u32,
            rtc_region: str_field(v, "rtc_region"),
            thread: ThreadMeta::from_value(v),
            tags: threads::forum_tags(v),
        })
    }
}

#[derive(Debug, Clone, Default)]
pub struct Member {
    pub nick: Option<String>,
    pub roles: Vec<String>,
    pub avatar: Option<String>,
    /// Timeout bis (ISO 8601), nur wenn noch nicht abgelaufen
    pub timeout_until: Option<String>,
    /// Hat die Serverregeln (Mitgliedschaftsprüfung) noch nicht akzeptiert
    pub pending: bool,
}

impl Member {
    fn from_value(v: &Value) -> Self {
        Self {
            nick: str_field(v, "nick"),
            roles: v["roles"]
                .as_array()
                .map(|a| a.iter().filter_map(id_of).collect())
                .unwrap_or_default(),
            avatar: str_field(v, "avatar"),
            timeout_until: str_field(v, "communication_disabled_until").filter(|t| {
                snowflake::parse_iso8601_ms(t).is_some_and(|end| end > snowflake::now_ms())
            }),
            pending: v["pending"].as_bool().unwrap_or(false),
        }
    }
}

fn member_user_id(v: &Value) -> Option<String> {
    id_field(v, "user_id").or_else(|| id_field(&v["user"], "id"))
}

/// Eigenes Emoji eines Servers.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Emoji {
    pub id: String,
    pub name: String,
    pub animated: bool,
    /// `false`, wenn der Server die nötige Boost-Stufe verloren hat
    pub available: bool,
}

impl Emoji {
    fn from_value(v: &Value) -> Option<Self> {
        let name = str_field(v, "name")?;
        Some(Self {
            id: id_field(v, "id")?,
            name,
            animated: v["animated"].as_bool().unwrap_or(false),
            available: v["available"].as_bool().unwrap_or(true),
        })
    }

    fn list(v: &Value) -> Vec<Self> {
        v.as_array()
            .map(|a| a.iter().filter_map(Emoji::from_value).collect())
            .unwrap_or_default()
    }
}

#[derive(Debug, Clone)]
pub struct Guild {
    pub id: String,
    pub name: String,
    pub icon: Option<String>,
    pub owner_id: Option<String>,
    pub joined_at_ms: u64,
    pub roles: HashMap<String, Role>,
    pub channels: HashMap<String, Channel>,
    pub emojis: Vec<Emoji>,
    pub stickers: Vec<Sticker>,
    pub unavailable: bool,
    /// Server-Standard für Benachrichtigungen (0 alle, 1 nur Erwähnungen)
    pub default_notifications: u8,
    /// Sprachkanäle: Nutzer-ID → Status
    pub voice: HashMap<String, VoiceState>,
    /// Kennungen wie `COMMUNITY`
    pub features: Vec<String>,
    pub premium_tier: u8,
    /// Geplante und laufende Events
    pub events: HashMap<String, admin::EventState>,
}

fn features_of(v: &Value) -> Vec<String> {
    v["features"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect()
}

impl Guild {
    fn from_value(g: &Value) -> Option<Self> {
        let id = id_field(g, "id")?;
        let unavailable = g["unavailable"].as_bool().unwrap_or(false)
            || g["data_mode"].as_str() == Some("unavailable");
        // Neueres Format: Stammdaten liegen unter `properties`.
        let p = match g.get("properties") {
            Some(p) if p.is_object() => p,
            _ => g,
        };
        let roles = g["roles"]
            .as_array()
            .map(|a| {
                a.iter()
                    .filter_map(Role::from_value)
                    .map(|r| (r.id.clone(), r))
                    .collect()
            })
            .unwrap_or_default();
        // Aktive Threads stehen getrennt von den Kanälen
        let channels = g["channels"]
            .as_array()
            .into_iter()
            .flatten()
            .chain(g["threads"].as_array().into_iter().flatten())
            .filter_map(Channel::from_value)
            .map(|c| (c.id.clone(), c))
            .collect();
        Some(Self {
            name: str_field(p, "name").unwrap_or_else(|| {
                if unavailable {
                    tr("core.guild.unavailable")
                } else {
                    tr("core.guild.fallback")
                }
            }),
            icon: str_field(p, "icon"),
            owner_id: id_field(p, "owner_id"),
            joined_at_ms: g["joined_at"]
                .as_str()
                .and_then(snowflake::parse_iso8601_ms)
                .unwrap_or(0),
            roles,
            channels,
            emojis: Emoji::list(&g["emojis"]),
            stickers: Sticker::list(&g["stickers"]),
            unavailable,
            default_notifications: p["default_message_notifications"].as_u64().unwrap_or(1).min(1) as u8,
            voice: g["voice_states"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(VoiceState::from_value)
                .collect(),
            features: features_of(p),
            premium_tier: p["premium_tier"].as_u64().unwrap_or(0).min(3) as u8,
            events: admin::events_of(g),
            id,
        })
    }
}

#[derive(Debug, Clone)]
pub struct PrivateChannel {
    pub id: String,
    pub kind: u8,
    pub name: Option<String>,
    pub icon: Option<String>,
    pub recipients: Vec<String>,
    pub last_message_id: u64,
    /// Gruppen: wer sie erstellt hat (darf Mitglieder entfernen)
    pub owner_id: Option<String>,
    /// Nachrichtenanfrage von jemandem, mit dem du nicht befreundet bist
    pub request: bool,
    /// Von Discord als Spam eingestufte Anfrage
    pub spam: bool,
}

#[derive(Debug, Clone, Default)]
pub struct ReadState {
    pub last_message_id: u64,
    pub mention_count: u32,
}

#[derive(Debug, Clone, Default)]
struct NotifySettings {
    muted: bool,
    muted_channels: HashSet<String>,
    suppress_everyone: bool,
    suppress_roles: bool,
    /// `message_notifications` (0 alle, 1 Erwähnungen, 2 nichts); `None` = Server-Standard
    level: Option<u8>,
    mute_end: Option<String>,
    channels: HashMap<String, ChannelNotify>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct ChannelNotify {
    pub muted: bool,
    pub mute_end: Option<String>,
    /// 0 alle, 1 Erwähnungen, 2 nichts, 3 wie Server
    pub level: u8,
    /// Weitere Kennzeichen, etwa „Favorit“; beim Ändern bleiben die übrigen erhalten
    #[serde(skip)]
    pub flags: u64,
}

/// Kanal oder Unterhaltung ist oben angeheftet.
const OVERRIDE_FAVORITE: u64 = 1 << 11;
/// Der Kanal gehört in die eigene Kanalliste (Server mit wählbaren Kanälen).
const OVERRIDE_OPT_IN: u64 = 1 << 12;

/// Benachrichtigungen eines Servers (oder `@me` für Direktnachrichten).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct NotifyView {
    pub muted: bool,
    pub mute_end: Option<String>,
    pub level: u8,
    pub suppress_everyone: bool,
    pub suppress_roles: bool,
    pub channels: HashMap<String, ChannelNotify>,
}

/// Sticker eines Servers oder eines Standard-Pakets.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Sticker {
    pub id: String,
    pub name: String,
    /// 1 PNG, 2 APNG, 3 Lottie, 4 GIF
    pub format_type: u8,
    pub available: bool,
}

impl Sticker {
    pub fn from_value(v: &Value) -> Option<Self> {
        Some(Self {
            id: id_field(v, "id")?,
            name: str_field(v, "name").unwrap_or_default(),
            format_type: v["format_type"].as_u64().unwrap_or(1).min(255) as u8,
            available: v["available"].as_bool().unwrap_or(true),
        })
    }

    pub fn list(v: &Value) -> Vec<Self> {
        v.as_array()
            .map(|a| a.iter().filter_map(Sticker::from_value).collect())
            .unwrap_or_default()
    }
}

/// Sticker eines Servers für die Auswahl.
#[derive(Debug, Clone, Serialize)]
pub struct StickerSet {
    pub guild_id: String,
    pub guild_name: String,
    pub guild_icon: Option<String>,
    pub stickers: Vec<Sticker>,
    /// Hier benutzbar (Rechte, Nitro)
    pub usable: bool,
}

/// Was man bei einem Mitglied als Moderator tun darf.
#[derive(Debug, Clone, Serialize, Default)]
pub struct ModerationView {
    pub kick: bool,
    pub ban: bool,
    pub timeout: bool,
    pub roles: bool,
    pub nick: bool,
    pub timeout_until: Option<String>,
    pub current_nick: Option<String>,
    /// Alle Rollen außer @everyone, höchste zuerst
    pub role_list: Vec<RoleEdit>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RoleEdit {
    pub id: String,
    pub name: String,
    pub color: Option<u32>,
    pub assigned: bool,
    /// Unter der eigenen höchsten Rolle und nicht von einer App verwaltet
    pub editable: bool,
}

/// Was man auf einem Server darf (für Menüs).
#[derive(Debug, Clone, Serialize, Default, PartialEq)]
pub struct GuildCan {
    pub manage_guild: bool,
    pub manage_channels: bool,
    pub kick: bool,
    pub ban: bool,
    pub moderate: bool,
    pub manage_roles: bool,
    pub manage_nicknames: bool,
    pub change_nickname: bool,
    pub invite: bool,
    /// Emojis, Sticker und Klänge hinzufügen
    pub expressions: bool,
    pub webhooks: bool,
    pub audit_log: bool,
    /// Events erstellen
    pub events: bool,
    /// Auch fremde Events bearbeiten
    pub manage_events: bool,
    /// Mindestens ein Bereich der Servereinstellungen
    pub administrate: bool,
}

/// Eigenes Konto: was es darf und wie es gesichert ist (bleibt auf dem Gerät).
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Account {
    /// 0 ohne Nitro, 1 Classic, 2 Nitro, 3 Basic
    pub premium_type: u8,
    /// Darf altersbeschränkte Kanäle sehen; `None`, solange Discord kein Alter kennt
    pub nsfw_allowed: Option<bool>,
    pub mfa_enabled: bool,
    pub email: Option<String>,
    pub verified: bool,
    pub phone: Option<String>,
    /// Kennung dieser Anmeldung in der Liste der Sitzungen
    pub session: Option<String>,
}

impl Account {
    fn from_ready(d: &Value) -> Self {
        let mut a = Self { session: str_field(d, "auth_session_id_hash"), ..Self::default() };
        a.update(&d["user"]);
        a
    }

    /// Übernimmt, was in USER_UPDATE steht; Fehlendes bleibt.
    fn update(&mut self, user: &Value) {
        if let Some(p) = user["premium_type"].as_u64() {
            self.premium_type = p.min(3) as u8;
        }
        if let Some(b) = user["nsfw_allowed"].as_bool() {
            self.nsfw_allowed = Some(b);
        }
        if let Some(b) = user["mfa_enabled"].as_bool() {
            self.mfa_enabled = b;
        }
        if let Some(b) = user["verified"].as_bool() {
            self.verified = b;
        }
        for (key, field) in [("email", &mut self.email), ("phone", &mut self.phone)] {
            if user.get(key).is_some() {
                *field = str_field(user, key);
            }
        }
    }
}

// ------------------------------------------------------------- Ansichten

#[derive(Debug, Clone, Serialize)]
pub struct Snapshot {
    pub me: User,
    pub account: Account,
    /// Eigener Status-Text, solange er gilt
    pub custom_status: Option<CustomStatus>,
    pub guilds: Vec<GuildSummary>,
    /// Server-Ordner der Leiste (nur echte Ordner, Server in Leisten-Reihenfolge)
    pub folders: Vec<FolderView>,
    pub dms: Vec<DmView>,
}

/// Kanal im Schnellwechsler (Strg+K): alle Server, ohne die Kanallisten zu abonnieren.
#[derive(Debug, Clone, Serialize)]
pub struct SwitchChannel {
    pub id: String,
    pub name: String,
    pub kind: u8,
    pub guild_id: String,
    /// Kategorie bzw. bei Threads der Kanal, zu dem sie gehören
    pub parent: Option<String>,
    pub unread: bool,
    pub mentions: u32,
    pub muted: bool,
    pub favorite: bool,
}

/// Eigener Status-Text (Discord-Einstellung `custom_status`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CustomStatus {
    pub text: Option<String>,
    /// Unicode-Emoji
    pub emoji_name: Option<String>,
    /// Server-Emoji (dann ist `emoji_name` nur sein Name)
    pub emoji_id: Option<String>,
    /// Ablauf in Unix-ms; ohne läuft er nicht ab
    pub expires_at: Option<u64>,
}

impl CustomStatus {
    /// Aus `custom_status` der Einstellungen; leer oder `null` → keiner.
    pub fn from_settings(v: &Value) -> Option<Self> {
        let cs = Self {
            text: str_field(v, "text").map(|t| t.trim().to_string()).filter(|t| !t.is_empty()),
            emoji_name: str_field(v, "emoji_name"),
            emoji_id: id_field(v, "emoji_id"),
            expires_at: v.get("expires_at").and_then(Value::as_str).and_then(snowflake::parse_iso8601_ms),
        };
        (cs.text.is_some() || cs.emoji_name.is_some() || cs.emoji_id.is_some()).then_some(cs)
    }

    pub fn active(&self, now_ms: u64) -> bool {
        self.expires_at.is_none_or(|t| t > now_ms)
    }

    /// Für `PATCH /users/@me/settings`.
    pub fn settings_value(&self) -> Value {
        json!({
            "text": self.text,
            "emoji_name": if self.emoji_id.is_some() { Value::Null } else { json!(self.emoji_name) },
            "emoji_id": self.emoji_id,
            "expires_at": self.expires_at.map(snowflake::format_iso8601_ms),
        })
    }

    /// Aktivität für die Präsenz (Opcode 3): Typ 4, Name immer „Custom Status“.
    pub fn activity(&self) -> Value {
        let mut a = json!({ "type": 4, "name": "Custom Status", "state": self.text });
        if let Some(name) = &self.emoji_name {
            let mut emoji = json!({ "name": name });
            if let Some(id) = &self.emoji_id {
                emoji["id"] = json!(id);
            }
            a["emoji"] = emoji;
        }
        a
    }
}

/// Ordner in der Server-Leiste (aus den Discord-Einstellungen, `guild_folders`).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct FolderView {
    pub id: String,
    /// Ohne Namen zeigt Discord die Servernamen, mit Komma getrennt
    pub name: Option<String>,
    /// Farbe als 0xRRGGBB
    pub color: Option<u32>,
    pub guild_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct GuildSummary {
    pub id: String,
    pub name: String,
    pub icon: Option<String>,
    pub unread: bool,
    pub mentions: u32,
    pub muted: bool,
    pub unavailable: bool,
    pub owner: bool,
    /// Eigener Spitzname auf dem Server
    pub nick: Option<String>,
    pub can: GuildCan,
    /// Serverregeln noch nicht akzeptiert: lesen ja, schreiben nein
    pub pending: bool,
    /// Zahl der geplanten und laufenden Events; läuft gerade eines?
    pub events: usize,
    pub event_live: bool,
    /// Mitglieder wählen selbst Kanäle und Rollen
    pub onboarding: bool,
    pub community: bool,
    pub premium_tier: u8,
}

#[derive(Debug, Clone, Serialize)]
pub struct ChannelView {
    pub id: String,
    pub name: String,
    pub kind: u8,
    pub parent_id: Option<String>,
    pub topic: Option<String>,
    pub nsfw: bool,
    pub can_send: bool,
    pub can_attach: bool,
    pub can_react: bool,
    pub can_manage_messages: bool,
    pub can_pin: bool,
    /// Umfragen erstellen
    pub can_poll: bool,
    pub can_voice_message: bool,
    pub unread: bool,
    pub mentions: u32,
    pub muted: bool,
    /// Oben angeheftet
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub favorite: bool,
    pub slowmode: u32,
    /// Threads erstellen (Text) bzw. Beiträge schreiben (Forum)
    pub can_create_threads: bool,
    /// Slash-Befehle und Apps benutzen
    pub can_use_commands: bool,
    pub can_invite: bool,
    /// Kanal bearbeiten oder löschen
    pub can_manage: bool,
    /// Wer im Sprachkanal ist
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub voice: Vec<VoiceMemberView>,
    /// Nur Sprachkanäle und Bühnen
    #[serde(skip_serializing_if = "Option::is_none")]
    pub voice_info: Option<VoiceInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thread: Option<ThreadView>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<ForumTag>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DmView {
    pub id: String,
    pub kind: u8,
    pub name: String,
    pub icon: Option<String>,
    pub recipients: Vec<User>,
    pub last_message_id: String,
    pub unread: bool,
    pub mentions: u32,
    pub muted: bool,
    /// Oben angeheftet
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub favorite: bool,
    /// Gruppe, die du erstellt hast
    pub owner: bool,
    /// Nachrichtenanfrage (noch nicht angenommen)
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub request: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub spam: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct UnreadChange {
    pub channel_id: String,
    pub guild_id: Option<String>,
    pub unread: bool,
    pub mentions: u32,
    pub guild_unread: bool,
    pub guild_mentions: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct MemberDisplay {
    pub user_id: String,
    pub name: String,
    /// Eindeutiger Nutzername (für @-Erwähnungen)
    pub username: String,
    pub color: Option<u32>,
    pub avatar: Option<String>,
}

/// Emojis eines Servers für Emoji-Auswahl und Vervollständigung.
#[derive(Debug, Clone, Serialize)]
pub struct EmojiSet {
    pub guild_id: String,
    pub guild_name: String,
    pub guild_icon: Option<String>,
    pub emojis: Vec<Emoji>,
}

/// Rolle für die Anzeige im Profil.
#[derive(Debug, Clone, Serialize)]
pub struct RoleView {
    pub name: String,
    pub color: Option<u32>,
}

/// Wo ein Kanal liegt (für Befehle von Apps).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CommandPlace {
    Guild { guild_id: String, perms: u64 },
    BotDm,
    Private,
}

/// Rolle zum Auswählen (Befehlsoptionen, Auswahlmenüs von Apps).
#[derive(Debug, Clone, Serialize)]
pub struct RoleChoice {
    pub id: String,
    pub name: String,
    pub color: Option<u32>,
}

/// Server für die Anzeige (z. B. gemeinsame Server im Profil).
#[derive(Debug, Clone, Serialize)]
pub struct GuildRef {
    pub id: String,
    pub name: String,
    pub icon: Option<String>,
}

/// Was sich durch ein Gateway-Event geändert hat.
#[derive(Debug, Clone)]
pub enum Change {
    /// Server-/DM-Liste oder deren Ungelesen-Status
    Structure,
    /// Kanalliste eines Servers
    Channels(String),
    Unread(UnreadChange),
    Members {
        guild_id: String,
        members: Vec<MemberDisplay>,
    },
    Me,
    /// Freundesliste oder der Status von Freunden
    Friends,
    /// Die offene Mitgliederliste
    MemberList,
    /// Eigener Status oder Status-Text (in einem anderen Client geändert)
    Presence,
    /// Anrufe in Direktnachrichten und Gruppen
    Calls,
}

// --------------------------------------------------------------- Session

pub struct Session {
    pub me: User,
    /// Nitro: eigene Emojis überall, animierte Emojis
    pub account: Account,
    guilds: HashMap<String, Guild>,
    guild_order: Vec<String>,
    folders: Vec<FolderView>,
    private_channels: HashMap<String, PrivateChannel>,
    users: HashMap<String, User>,
    members: HashMap<String, HashMap<String, Member>>,
    read_states: HashMap<String, ReadState>,
    notify: HashMap<String, NotifySettings>,
    channel_guild: HashMap<String, String>,
    requested_members: HashSet<String>,
    relationships: HashMap<String, Relationship>,
    presences: HashMap<String, Presence>,
    member_list: Option<MemberList>,
    /// Gateway-Sitzung: Antworten auf Interaktionen gehen an sie
    gateway_session: Option<String>,
    /// In Discord gespeicherter Status (`online`, `idle`, `dnd`, `invisible`)
    settings_status: Option<String>,
    /// Nach so vielen Sekunden ohne Eingabe sollen Mitteilungen ans Handy gehen
    afk_timeout: Option<u64>,
    custom_status: Option<CustomStatus>,
    /// Anrufe in privaten Kanälen
    calls: HashMap<String, voice::Call>,
    /// Laufende Bühnen: Kanal → Thema
    stages: HashMap<String, String>,
    /// Status-Text und Beginn von Sprachkanälen
    voice_status: HashMap<String, String>,
    voice_since: HashMap<String, u64>,
}

/// Eintrag der Mitgliederliste fürs Anzeigen.
#[derive(Debug, Clone, Serialize)]
pub struct MemberListRow {
    pub index: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<MemberGroupView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub member: Option<ListMemberView>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MemberGroupView {
    /// Rollen-ID, `online` oder `offline`
    pub id: String,
    /// Name der Rolle (bei online/offline übersetzt die Oberfläche)
    pub name: Option<String>,
    pub count: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct ListMemberView {
    pub user_id: String,
    pub name: String,
    pub username: String,
    pub color: Option<u32>,
    pub avatar: Option<String>,
    pub user_avatar: Option<String>,
    pub bot: bool,
    pub owner: bool,
    pub status: String,
    pub activity: Option<ActivityView>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MemberListView {
    pub guild_id: String,
    pub channel_id: String,
    /// `false`, bis Discord die Liste geschickt hat
    pub ready: bool,
    pub member_count: u64,
    pub online_count: u64,
    pub total: usize,
    pub rows: Vec<MemberListRow>,
}

const DM_SETTINGS_KEY: &str = "@me";

fn entries(v: &Value) -> &[Value] {
    if let Some(a) = v.as_array() {
        return a;
    }
    v["entries"].as_array().map(Vec::as_slice).unwrap_or(&[])
}

impl Session {
    pub fn from_ready(d: &Value) -> Option<Self> {
        let me = User::from_value(&d["user"])?;
        let mut s = Session {
            me: me.clone(),
            account: Account::from_ready(d),
            guilds: HashMap::new(),
            guild_order: Vec::new(),
            folders: Vec::new(),
            private_channels: HashMap::new(),
            users: HashMap::new(),
            members: HashMap::new(),
            read_states: HashMap::new(),
            notify: HashMap::new(),
            channel_guild: HashMap::new(),
            requested_members: HashSet::new(),
            relationships: HashMap::new(),
            presences: HashMap::new(),
            member_list: None,
            gateway_session: d["session_id"].as_str().map(str::to_string),
            settings_status: None,
            afk_timeout: None,
            custom_status: None,
            calls: HashMap::new(),
            stages: HashMap::new(),
            voice_status: HashMap::new(),
            voice_since: HashMap::new(),
        };

        for u in d["users"].as_array().into_iter().flatten() {
            if let Some(u) = User::from_value(u) {
                s.users.insert(u.id.clone(), u);
            }
        }
        s.users.insert(me.id.clone(), me);

        let merged = d["merged_members"].as_array();
        for (i, g) in d["guilds"].as_array().into_iter().flatten().enumerate() {
            let Some(guild) = Guild::from_value(g) else { continue };
            let gid = guild.id.clone();
            s.insert_guild(guild, false);
            let mut candidates: Vec<&Value> = Vec::new();
            if let Some(list) = merged.and_then(|m| m.get(i)).and_then(Value::as_array) {
                candidates.extend(list.iter());
            }
            if let Some(list) = g["members"].as_array() {
                candidates.extend(list.iter());
            }
            for m in candidates {
                s.store_member(&gid, m);
            }
            s.store_voice_members(&gid, &g["voice_states"]);
            s.store_voice_extras(g);
        }

        s.apply_guild_order(&d["user_settings"]);
        s.apply_status_settings(&d["user_settings"]);

        for c in d["private_channels"].as_array().into_iter().flatten() {
            s.upsert_private_channel(c);
        }

        for e in entries(&d["read_state"]) {
            s.store_read_state(e);
        }

        for e in entries(&d["user_guild_settings"]) {
            s.store_notify_settings(e);
        }

        for r in d["relationships"].as_array().into_iter().flatten() {
            s.store_relationship(r);
        }
        // Status von Freunden (und Mitgliedern kleiner Server): ohne PRIORITIZED_READY_PAYLOAD
        // steht er hier in merged_presences, sonst erst in READY_SUPPLEMENTAL; ganz alt: presences.
        for p in d["presences"].as_array().into_iter().flatten() {
            s.store_presence(p);
        }
        s.store_merged_presences(&d["merged_presences"]);

        Some(s)
    }

    // ------------------------------------------------------------ Aufbau

    fn insert_guild(&mut self, guild: Guild, front: bool) {
        for cid in guild.channels.keys() {
            self.channel_guild.insert(cid.clone(), guild.id.clone());
        }
        if !self.guild_order.contains(&guild.id) {
            if front {
                self.guild_order.insert(0, guild.id.clone());
            } else {
                self.guild_order.push(guild.id.clone());
            }
        }
        self.guilds.insert(guild.id.clone(), guild);
    }

    /// `status` und `custom_status` aus (Teil-)Einstellungen; true, wenn sich etwas geändert hat.
    fn apply_status_settings(&mut self, settings: &Value) -> bool {
        let mut changed = false;
        if let Some(v) = settings.get("status") {
            let status = v.as_str().filter(|s| matches!(*s, "online" | "idle" | "dnd" | "invisible")).map(str::to_string);
            changed |= status != self.settings_status;
            self.settings_status = status;
        }
        if let Some(v) = settings.get("custom_status") {
            let cs = CustomStatus::from_settings(v);
            changed |= cs != self.custom_status;
            self.custom_status = cs;
        }
        if let Some(secs) = settings["afk_timeout"].as_u64() {
            self.afk_timeout = Some(secs);
        }
        changed
    }

    /// In Discord eingestellt (1 bis 10 Minuten): ab wann ohne Eingabe Mitteilungen ans Handy gehen.
    pub fn afk_timeout(&self) -> Option<u64> {
        self.afk_timeout
    }

    /// In Discord gespeicherter Status – für „automatisch“ beim Ändern der Präsenz.
    pub fn settings_status(&self) -> Option<&str> {
        self.settings_status.as_deref()
    }

    /// Eigener Status-Text, wenn er noch gilt.
    pub fn custom_status(&self, now_ms: u64) -> Option<&CustomStatus> {
        self.custom_status.as_ref().filter(|c| c.active(now_ms))
    }

    pub fn set_custom_status(&mut self, cs: Option<CustomStatus>) {
        self.custom_status = cs;
    }

    /// Abgelaufenen Status-Text entfernen; true, wenn einer entfernt wurde.
    pub fn expire_custom_status(&mut self, now_ms: u64) -> bool {
        if self.custom_status.as_ref().is_some_and(|c| !c.active(now_ms)) {
            self.custom_status = None;
            return true;
        }
        false
    }

    /// Aktivitäten für die Präsenz (Opcode 3): der Status-Text, falls gesetzt.
    pub fn presence_activities(&self, now_ms: u64) -> Value {
        Value::Array(self.custom_status(now_ms).map(CustomStatus::activity).into_iter().collect())
    }

    fn apply_guild_order(&mut self, settings: &Value) {
        let mut ordered: Vec<String> = Vec::new();
        if let Some(folders) = settings["guild_folders"].as_array() {
            self.folders.clear();
            for (i, f) in folders.iter().enumerate() {
                let ids: Vec<String> = f["guild_ids"].as_array().into_iter().flatten().filter_map(id_of).collect();
                ordered.extend(ids.iter().cloned());
                // id null mit einem Server: kein Ordner, nur die Stelle dieses Servers
                let id = match &f["id"] {
                    Value::Number(n) => Some(n.to_string()),
                    Value::String(s) if !s.is_empty() => Some(s.clone()),
                    _ if ids.len() > 1 => Some(format!("n{i}")),
                    _ => None,
                };
                let Some(id) = id else { continue };
                if ids.is_empty() {
                    continue;
                }
                self.folders.push(FolderView {
                    id,
                    name: str_field(f, "name").map(|n| n.trim().chars().take(100).collect::<String>()).filter(|n| !n.is_empty()),
                    color: f["color"].as_u64().filter(|c| *c <= 0xFF_FF_FF).map(|c| c as u32),
                    guild_ids: ids,
                });
            }
        } else if let Some(pos) = settings["guild_positions"].as_array() {
            ordered.extend(pos.iter().filter_map(id_of));
        }
        if ordered.is_empty() {
            return;
        }
        let mut seen = HashSet::new();
        // Server ohne Ordner-Eintrag (neu beigetreten) kommen nach oben.
        let mut result: Vec<String> = self
            .guild_order
            .iter()
            .filter(|g| !ordered.contains(g))
            .cloned()
            .collect();
        seen.extend(result.iter().cloned());
        for g in ordered {
            if self.guilds.contains_key(&g) && seen.insert(g.clone()) {
                result.push(g);
            }
        }
        self.guild_order = result;
    }

    fn store_member(&mut self, guild_id: &str, v: &Value) -> Option<String> {
        let uid = member_user_id(v)?;
        if let Some(u) = v.get("user").and_then(User::from_value) {
            self.users.insert(u.id.clone(), u);
        }
        self.members
            .entry(guild_id.to_string())
            .or_default()
            .insert(uid.clone(), Member::from_value(v));
        Some(uid)
    }

    fn upsert_private_channel(&mut self, c: &Value) -> Option<String> {
        let id = id_field(c, "id")?;
        let mut recipients = Vec::new();
        for r in c["recipients"].as_array().into_iter().flatten() {
            if let Some(u) = User::from_value(r) {
                recipients.push(u.id.clone());
                self.users.insert(u.id.clone(), u);
            }
        }
        for r in c["recipient_ids"].as_array().into_iter().flatten() {
            if let Some(rid) = id_of(r) {
                if !recipients.contains(&rid) {
                    recipients.push(rid);
                }
            }
        }
        recipients.retain(|r| *r != self.me.id);
        // Updates lassen Felder manchmal weg → Bekanntes behalten
        let prev = self.private_channels.get(&id);
        let request = c["is_message_request"].as_bool().or(prev.map(|p| p.request)).unwrap_or(false);
        let spam = c["is_spam"].as_bool().or(prev.map(|p| p.spam)).unwrap_or(false);
        let last_message_id = u64_of(&c["last_message_id"]).max(prev.map(|p| p.last_message_id).unwrap_or(0));
        let pc = PrivateChannel {
            kind: c["type"].as_u64().unwrap_or(DM as u64) as u8,
            name: str_field(c, "name"),
            icon: str_field(c, "icon"),
            recipients,
            last_message_id,
            owner_id: id_field(c, "owner_id"),
            request,
            spam,
            id: id.clone(),
        };
        self.private_channels.insert(id.clone(), pc);
        Some(id)
    }

    fn store_read_state(&mut self, e: &Value) {
        if e["read_state_type"].as_u64().unwrap_or(0) != 0 {
            return;
        }
        let Some(id) = id_field(e, "id") else { return };
        self.read_states.insert(
            id,
            ReadState {
                last_message_id: u64_of(&e["last_message_id"]),
                mention_count: e["mention_count"].as_u64().unwrap_or(0) as u32,
            },
        );
    }

    fn store_relationship(&mut self, v: &Value) -> Option<String> {
        let (id, rel, user) = Relationship::from_value(v)?;
        if let Some(u) = user {
            self.users.insert(u.id.clone(), u);
        }
        self.relationships.insert(id.clone(), rel);
        Some(id)
    }

    // ------------------------------------------------------------ Threads

    /// Speichert einen Thread (aus Gateway oder REST). Bekannte Mitgliedschaft
    /// und letzte Nachricht bleiben erhalten, wenn das Update sie nicht enthält.
    pub fn store_thread(&mut self, guild_id: &str, v: &Value) -> Option<String> {
        let mut ch = Channel::from_value(v).filter(|c| c.thread.is_some())?;
        let g = self.guilds.get_mut(guild_id)?;
        if let Some(old) = g.channels.get(&ch.id) {
            ch.last_message_id = ch.last_message_id.max(old.last_message_id);
            if let (Some(new), Some(old_t)) = (ch.thread.as_mut(), old.thread.as_ref()) {
                new.merge_from(old_t, v.get("member").is_some_and(Value::is_object));
                new.message_count = new.message_count.max(old_t.message_count);
            }
        }
        let id = ch.id.clone();
        self.channel_guild.insert(id.clone(), guild_id.to_string());
        g.channels.insert(id.clone(), ch);
        Some(id)
    }

    /// Mitgliedschaft in einem Thread setzen; liefert den Server.
    pub fn set_thread_joined(&mut self, thread_id: &str, joined: bool) -> Option<String> {
        let gid = self.channel_guild.get(thread_id)?.clone();
        let t = self.guilds.get_mut(&gid)?.channels.get_mut(thread_id)?.thread.as_mut()?;
        if t.joined != joined {
            t.joined = joined;
            if joined && t.join_ms == 0 {
                t.join_ms = snowflake::now_ms();
            }
        }
        Some(gid)
    }

    /// Server eines Threads oder Forums und ob es ein Thread ist.
    pub fn is_thread(&self, channel_id: &str) -> bool {
        self.channel_guild
            .get(channel_id)
            .and_then(|g| self.guilds.get(g)?.channels.get(channel_id))
            .is_some_and(|c| c.thread.is_some())
    }

    fn remove_channel(&mut self, cid: &str) -> Option<String> {
        let gid = self.channel_guild.remove(cid)?;
        if let Some(g) = self.guilds.get_mut(&gid) {
            g.channels.remove(cid);
        }
        Some(gid)
    }

    /// Mitglied samt Status aus einem Eintrag der Mitgliederliste speichern.
    fn store_list_member(&mut self, guild_id: &str, m: &Value) {
        if let Some(uid) = self.store_member(guild_id, m) {
            if m.get("presence").is_some() {
                self.presences.insert(uid, Presence::parse(&m["presence"]));
            }
        }
    }

    /// `merged_presences` aus READY bzw. READY_SUPPLEMENTAL: `friends` und je Server eine Liste.
    /// `true`, wenn sich bei einem Freund etwas geändert hat.
    fn store_merged_presences(&mut self, merged: &Value) -> bool {
        let mut friends = false;
        for p in merged["friends"].as_array().into_iter().flatten() {
            friends |= self.store_presence(p);
        }
        for list in merged["guilds"].as_array().into_iter().flatten() {
            for p in list.as_array().into_iter().flatten() {
                friends |= self.store_presence(p);
            }
        }
        friends
    }

    /// Speichert einen Status; `true`, wenn sich bei einem Freund etwas geändert hat.
    fn store_presence(&mut self, v: &Value) -> bool {
        let Some((id, presence)) = Presence::from_value(v) else { return false };
        // Manchmal ist der ganze Nutzer dabei (z. B. neuer Name)
        if v["user"]["username"].is_string() {
            if let Some(u) = User::from_value(&v["user"]) {
                self.users.insert(u.id.clone(), u);
            }
        }
        if self.presences.get(&id) == Some(&presence) {
            return false;
        }
        self.presences.insert(id.clone(), presence);
        self.relationships.contains_key(&id)
    }

    fn store_notify_settings(&mut self, v: &Value) -> String {
        let key = id_field(v, "guild_id").unwrap_or_else(|| DM_SETTINGS_KEY.into());
        let muted = v["muted"].as_bool().unwrap_or(false) && mute_active(&v["mute_config"]);
        let mut ns = NotifySettings {
            muted,
            suppress_everyone: v["suppress_everyone"].as_bool().unwrap_or(false),
            suppress_roles: v["suppress_roles"].as_bool().unwrap_or(false),
            level: v["message_notifications"].as_u64().filter(|l| *l <= 2).map(|l| l as u8),
            mute_end: muted.then(|| str_field(&v["mute_config"], "end_time")).flatten(),
            ..Default::default()
        };
        // Vollständig ist es eine Liste, in Änderungen auch ein Objekt (Kanal-ID → Einstellung)
        let overrides: Vec<(Option<String>, &Value)> = match &v["channel_overrides"] {
            Value::Array(a) => a.iter().map(|o| (id_field(o, "channel_id"), o)).collect(),
            Value::Object(m) => m.iter().map(|(k, o)| (id_field(o, "channel_id").or_else(|| Some(k.clone())), o)).collect(),
            _ => Vec::new(),
        };
        for (cid, o) in overrides {
            let Some(cid) = cid.filter(|c| snowflake::is_valid(c)) else { continue };
            let muted = o["muted"].as_bool().unwrap_or(false) && mute_active(&o["mute_config"]);
            if muted {
                ns.muted_channels.insert(cid.clone());
            }
            ns.channels.insert(
                cid,
                ChannelNotify {
                    muted,
                    mute_end: muted.then(|| str_field(&o["mute_config"], "end_time")).flatten(),
                    level: o["message_notifications"].as_u64().filter(|l| *l <= 3).map(|l| l as u8).unwrap_or(3),
                    flags: o["flags"].as_u64().unwrap_or(0),
                },
            );
        }
        self.notify.insert(key.clone(), ns);
        key
    }

    // ------------------------------------------------------- Berechnungen

    fn member(&self, guild_id: &str, user_id: &str) -> Option<&Member> {
        self.members.get(guild_id)?.get(user_id)
    }

    pub fn has_own_member(&self, guild_id: &str) -> bool {
        self.member(guild_id, &self.me.id).is_some()
    }

    fn channel_permissions(&self, guild: &Guild, channel: &Channel) -> u64 {
        // Threads erben die Rechte ihres Kanals
        if is_thread_kind(channel.kind) {
            return match channel.parent_id.as_ref().and_then(|p| guild.channels.get(p)) {
                Some(parent) if !is_thread_kind(parent.kind) => self.channel_permissions(guild, parent),
                _ => 0,
            };
        }
        let me = &self.me.id;
        let roles: &[String] = self
            .member(&guild.id, me)
            .map(|m| m.roles.as_slice())
            .unwrap_or(&[]);
        let base = self.guild_permissions(guild, me);
        permissions::apply_overwrites(base, &guild.id, me, roles, &channel.overwrites)
    }

    /// Rechte eines Mitglieds auf Server-Ebene (ohne Kanal-Überschreibungen).
    fn guild_permissions(&self, guild: &Guild, user_id: &str) -> u64 {
        let roles: &[String] = self
            .member(&guild.id, user_id)
            .map(|m| m.roles.as_slice())
            .unwrap_or(&[]);
        let everyone = guild.roles.get(&guild.id).map(|r| r.permissions).unwrap_or(0);
        permissions::base_permissions(
            guild.owner_id.as_deref() == Some(user_id),
            everyone,
            roles
                .iter()
                .filter_map(|r| guild.roles.get(r))
                .map(|r| r.permissions),
        )
    }

    fn can_view(&self, guild: &Guild, channel: &Channel) -> bool {
        let perms = self.channel_permissions(guild, channel);
        if perms & permissions::VIEW_CHANNEL == 0 {
            return false;
        }
        // Private Threads: nur Mitglieder und wer Threads verwalten darf
        match &channel.thread {
            Some(t) if channel.kind == threads::PRIVATE_THREAD => t.joined || perms & permissions::MANAGE_THREADS != 0,
            _ => true,
        }
    }

    fn guild_muted(&self, guild_id: &str) -> bool {
        self.notify.get(guild_id).map(|n| n.muted).unwrap_or(false)
    }

    fn channel_muted(&self, guild_id: &str, channel: &Channel) -> bool {
        if let Some(t) = &channel.thread {
            let parent = channel
                .parent_id
                .as_ref()
                .and_then(|p| self.guilds.get(guild_id)?.channels.get(p))
                .filter(|p| !is_thread_kind(p.kind));
            return t.muted || parent.is_some_and(|p| self.channel_muted(guild_id, p));
        }
        let Some(ns) = self.notify.get(guild_id) else { return false };
        ns.muted_channels.contains(&channel.id)
            || channel
                .parent_id
                .as_ref()
                .is_some_and(|p| ns.muted_channels.contains(p))
    }

    /// Ungelesen-Status eines Server-Kanals: (ungelesen, Erwähnungen).
    fn channel_unread(&self, guild: &Guild, channel: &Channel) -> (bool, u32) {
        let rs = self.read_states.get(&channel.id);
        let mentions = rs.map(|r| r.mention_count).unwrap_or(0);
        // Threads zählen nur, wenn du Mitglied bist
        if channel.thread.as_ref().is_some_and(|t| !t.joined) {
            return (false, 0);
        }
        if channel.last_message_id == 0 || !is_messageable(channel.kind) {
            return (false, mentions);
        }
        let read_up_to = match rs {
            Some(r) => r.last_message_id,
            // Thread ohne Lesestatus: gelesen bis zum Beitritt
            None if channel.thread.is_some() => match channel.thread.as_ref().map(|t| t.join_ms) {
                Some(ms) if ms > 0 => snowflake::from_unix_ms(ms),
                _ => u64::MAX,
            },
            // Ohne Lesestatus gilt alles vor dem Beitritt als gelesen.
            None if guild.joined_at_ms > 0 => snowflake::from_unix_ms(guild.joined_at_ms),
            None => u64::MAX,
        };
        (channel.last_message_id > read_up_to, mentions)
    }

    fn dm_unread(&self, pc: &PrivateChannel) -> (bool, u32) {
        let rs = self.read_states.get(&pc.id);
        let mentions = rs.map(|r| r.mention_count).unwrap_or(0);
        let unread = match rs {
            Some(r) => pc.last_message_id > r.last_message_id,
            None => mentions > 0,
        };
        (unread, mentions)
    }

    fn guild_unread(&self, guild: &Guild) -> (bool, u32) {
        let muted = self.guild_muted(&guild.id);
        let (mut unread, mut mentions) = (false, 0u32);
        for ch in guild.channels.values() {
            if !is_messageable(ch.kind) || !self.can_view(guild, ch) {
                continue;
            }
            let (u, m) = self.channel_unread(guild, ch);
            mentions += m;
            // Der Chat eines Sprachkanals macht den Server nur bei Erwähnungen auffällig
            if u && !muted && !is_voice_kind(ch.kind) && !self.channel_muted(&guild.id, ch) {
                unread = true;
            }
        }
        (unread, mentions)
    }

    fn override_flags(&self, key: &str, channel_id: &str) -> u64 {
        self.notify.get(key).and_then(|n| n.channels.get(channel_id)).map_or(0, |c| c.flags)
    }

    fn is_favorite(&self, key: &str, channel_id: &str) -> bool {
        self.override_flags(key, channel_id) & OVERRIDE_FAVORITE != 0
    }

    /// Änderung für `PATCH …/settings`, die einen Kanal oben anheftet bzw. löst.
    /// `key` = Server-ID oder `@me` (Direktnachrichten).
    pub fn favorite_body(&self, key: &str, channel_id: &str, on: bool) -> Value {
        let private = key == "@me";
        let flags = self.override_flags(if private { DM_SETTINGS_KEY } else { key }, channel_id);
        let flags = match (on, private) {
            (true, true) => flags | OVERRIDE_FAVORITE,
            (true, false) => flags | OVERRIDE_FAVORITE | OVERRIDE_OPT_IN,
            (false, _) => flags & !OVERRIDE_FAVORITE,
        };
        json!({ "channel_overrides": { channel_id: { "flags": flags } } })
    }

    fn dm_muted(&self, channel_id: &str) -> bool {
        self.notify
            .get(DM_SETTINGS_KEY)
            .is_some_and(|n| n.muted_channels.contains(channel_id))
    }

    // ----------------------------------------------------------- Ansichten

    pub fn snapshot(&self) -> Snapshot {
        let guilds = self
            .guild_order
            .iter()
            .filter_map(|id| self.guilds.get(id))
            .map(|g| {
                let (unread, mentions) = self.guild_unread(g);
                GuildSummary {
                    id: g.id.clone(),
                    name: g.name.clone(),
                    icon: g.icon.clone(),
                    unread,
                    mentions,
                    muted: self.guild_muted(&g.id),
                    unavailable: g.unavailable,
                    owner: g.owner_id.as_deref() == Some(self.me.id.as_str()),
                    nick: self.member(&g.id, &self.me.id).and_then(|m| m.nick.clone()),
                    can: self.guild_can(g),
                    pending: self.is_pending(&g.id),
                    events: g.events.len(),
                    event_live: g.events.values().any(|e| e.live),
                    onboarding: g.has_feature("GUILD_ONBOARDING"),
                    community: g.has_feature("COMMUNITY"),
                    premium_tier: g.premium_tier,
                }
            })
            .collect();

        let mut dms: Vec<&PrivateChannel> = self.private_channels.values().collect();
        dms.sort_by(|a, b| {
            b.last_message_id
                .max(snowflake_of(&b.id))
                .cmp(&a.last_message_id.max(snowflake_of(&a.id)))
        });
        let dms = dms.into_iter().map(|pc| self.dm_view(pc)).collect();

        let folders = self
            .folders
            .iter()
            .filter_map(|f| {
                let ids: Vec<String> = f.guild_ids.iter().filter(|g| self.guilds.contains_key(*g)).cloned().collect();
                (!ids.is_empty()).then(|| FolderView { guild_ids: ids, ..f.clone() })
            })
            .collect();

        Snapshot {
            me: self.me.clone(),
            account: self.account.clone(),
            custom_status: self.custom_status(snowflake::now_ms()).cloned(),
            guilds,
            folders,
            dms,
        }
    }

    fn dm_view(&self, pc: &PrivateChannel) -> DmView {
        let recipients: Vec<User> = pc
            .recipients
            .iter()
            .map(|id| {
                self.users.get(id).cloned().unwrap_or(User {
                    id: id.clone(),
                    username: tr("core.unknownUser"),
                    global_name: None,
                    avatar: None,
                    discriminator: None,
                    bot: false,
                })
            })
            .collect();
        let name = pc.name.clone().unwrap_or_else(|| {
            if recipients.is_empty() {
                tr("core.emptyGroup")
            } else {
                recipients
                    .iter()
                    .map(|u| u.display_name().to_string())
                    .collect::<Vec<_>>()
                    .join(", ")
            }
        });
        let (unread, mentions) = self.dm_unread(pc);
        DmView {
            id: pc.id.clone(),
            kind: pc.kind,
            name,
            icon: pc.icon.clone(),
            recipients,
            last_message_id: pc.last_message_id.to_string(),
            unread,
            mentions,
            muted: self.dm_muted(&pc.id),
            favorite: self.is_favorite(DM_SETTINGS_KEY, &pc.id),
            owner: pc.kind == GROUP_DM && pc.owner_id.as_deref() == Some(self.me.id.as_str()),
            request: pc.request,
            spam: pc.spam,
        }
    }

    /// Sichtbare Kanäle eines Servers in Anzeigereihenfolge
    /// (ohne Kategorie zuerst, dann Kategorien mit ihren Kanälen).
    /// Alle Kanäle, die sich öffnen lassen (Text, Ankündigungen, Foren, beigetretene Threads).
    pub fn switch_index(&self) -> Vec<SwitchChannel> {
        let mut out = Vec::new();
        for gid in &self.guild_order {
            let channels = self.guild_channels(gid);
            let names: HashMap<&str, &str> = channels.iter().map(|c| (c.id.as_str(), c.name.as_str())).collect();
            for c in &channels {
                let openable = is_text_kind(c.kind) || is_forum_kind(c.kind) || is_voice_kind(c.kind) || c.thread.as_ref().is_some_and(|t| t.joined);
                if !openable {
                    continue;
                }
                out.push(SwitchChannel {
                    id: c.id.clone(),
                    name: c.name.clone(),
                    kind: c.kind,
                    guild_id: gid.clone(),
                    parent: c.parent_id.as_deref().and_then(|p| names.get(p)).map(|n| n.to_string()),
                    unread: c.unread,
                    mentions: c.mentions,
                    muted: c.muted,
                    favorite: c.favorite,
                });
            }
        }
        out
    }

    pub fn guild_channels(&self, guild_id: &str) -> Vec<ChannelView> {
        let Some(guild) = self.guilds.get(guild_id) else { return Vec::new() };

        let mut children: HashMap<Option<&str>, Vec<&Channel>> = HashMap::new();
        // Threads stehen direkt hinter ihrem Kanal
        let mut threads_of: HashMap<&str, Vec<&Channel>> = HashMap::new();
        for ch in guild.channels.values() {
            if is_thread_kind(ch.kind) {
                if let Some(p) = ch.parent_id.as_deref() {
                    if self.can_view(guild, ch) {
                        threads_of.entry(p).or_default().push(ch);
                    }
                }
                continue;
            }
            if ch.kind == GUILD_CATEGORY || !LISTED_KINDS.contains(&ch.kind) || !self.can_view(guild, ch) {
                continue;
            }
            let parent = ch
                .parent_id
                .as_deref()
                .filter(|p| guild.channels.contains_key(*p));
            children.entry(parent).or_default().push(ch);
        }
        for list in children.values_mut() {
            list.sort_by_key(|c| (is_voice_kind(c.kind), c.position, snowflake_of(&c.id)));
        }
        for list in threads_of.values_mut() {
            list.sort_by_key(|c| snowflake_of(&c.id));
        }
        let with_threads = |out: &mut Vec<ChannelView>, ch: &Channel| {
            out.push(self.channel_view(guild, ch));
            for t in threads_of.get(ch.id.as_str()).into_iter().flatten() {
                out.push(self.channel_view(guild, t));
            }
        };

        let mut categories: Vec<&Channel> = guild
            .channels
            .values()
            .filter(|c| c.kind == GUILD_CATEGORY)
            .collect();
        categories.sort_by_key(|c| (c.position, snowflake_of(&c.id)));

        let mut out = Vec::new();
        for ch in children.get(&None).into_iter().flatten() {
            with_threads(&mut out, ch);
        }
        for cat in categories {
            if let Some(list) = children.get(&Some(cat.id.as_str())) {
                out.push(self.channel_view(guild, cat));
                for ch in list {
                    with_threads(&mut out, ch);
                }
            }
        }
        out
    }

    /// Ansicht eines einzelnen Server-Kanals oder Threads (falls sichtbar).
    pub fn guild_channel_view(&self, channel_id: &str) -> Option<ChannelView> {
        let guild = self.guilds.get(self.channel_guild.get(channel_id)?)?;
        let ch = guild.channels.get(channel_id)?;
        self.can_view(guild, ch).then(|| self.channel_view(guild, ch))
    }

    fn channel_view(&self, guild: &Guild, ch: &Channel) -> ChannelView {
        let mut perms = self.channel_permissions(guild, ch);
        // Vor dem Akzeptieren der Serverregeln: nur lesen
        if self.is_pending(&guild.id) {
            perms &= !(permissions::SEND_MESSAGES
                | permissions::SEND_MESSAGES_IN_THREADS
                | permissions::ADD_REACTIONS
                | permissions::CREATE_PUBLIC_THREADS
                | permissions::USE_APPLICATION_COMMANDS);
        }
        let (unread, mentions) = self.channel_unread(guild, ch);
        let can_send = match &ch.thread {
            // Archivierte Threads öffnet das Senden wieder – gesperrte nur für Moderation
            Some(t) => perms & permissions::SEND_MESSAGES_IN_THREADS != 0 && (!t.locked || perms & permissions::MANAGE_THREADS != 0),
            None if is_voice_kind(ch.kind) => perms & permissions::SEND_MESSAGES != 0 && perms & permissions::CONNECT != 0,
            None => is_text_kind(ch.kind) && perms & permissions::SEND_MESSAGES != 0,
        };
        let can_create_threads = if is_forum_kind(ch.kind) {
            perms & permissions::SEND_MESSAGES != 0
        } else {
            is_text_kind(ch.kind) && perms & permissions::CREATE_PUBLIC_THREADS != 0
        };
        ChannelView {
            id: ch.id.clone(),
            name: ch.name.clone(),
            kind: ch.kind,
            parent_id: ch.parent_id.clone(),
            topic: ch.topic.clone(),
            nsfw: ch.nsfw,
            can_send,
            can_attach: can_send && perms & permissions::ATTACH_FILES != 0,
            can_react: perms & permissions::ADD_REACTIONS != 0,
            can_manage_messages: perms & permissions::MANAGE_MESSAGES != 0,
            can_pin: is_messageable(ch.kind) && perms & (permissions::MANAGE_MESSAGES | permissions::PIN_MESSAGES) != 0,
            can_poll: can_send && perms & permissions::SEND_POLLS != 0,
            can_voice_message: can_send && perms & permissions::SEND_VOICE_MESSAGES != 0,
            unread,
            mentions,
            muted: self.guild_muted(&guild.id) || self.channel_muted(&guild.id, ch),
            favorite: ch.thread.is_none() && self.is_favorite(&guild.id, &ch.id),
            slowmode: ch.slowmode,
            can_create_threads,
            can_use_commands: is_messageable(ch.kind) && perms & permissions::USE_APPLICATION_COMMANDS != 0,
            can_invite: ch.thread.is_none() && ch.kind != 4 && perms & permissions::CREATE_INSTANT_INVITE != 0,
            can_manage: perms & permissions::MANAGE_CHANNELS != 0
                || (ch.thread.is_some() && perms & permissions::MANAGE_THREADS != 0),
            voice: self.voice_members(guild, &ch.id),
            voice_info: self.voice_info(ch, perms),
            thread: ch.thread.as_ref().map(|t| ThreadView::new(t, ch.last_message_id)),
            tags: ch.tags.clone(),
        }
    }

    /// Gateway-Sitzung (für Interaktionen).
    pub fn gateway_session(&self) -> Option<&str> {
        self.gateway_session.as_deref()
    }

    /// Wo ein Kanal liegt – für den Befehlsindex: Server (mit Rechten im
    /// Kanal), Direktnachricht mit einem Bot oder andere private Kanäle.
    pub fn command_place(&self, channel_id: &str) -> Option<CommandPlace> {
        if let Some(gid) = self.channel_guild.get(channel_id) {
            let guild = self.guilds.get(gid)?;
            let ch = guild.channels.get(channel_id)?;
            if !self.can_view(guild, ch) {
                return None;
            }
            return Some(CommandPlace::Guild { guild_id: gid.clone(), perms: self.channel_permissions(guild, ch) });
        }
        let pc = self.private_channels.get(channel_id)?;
        let bot = pc.kind == DM
            && pc.recipients.len() == 1
            && self.users.get(&pc.recipients[0]).is_some_and(|u| u.bot);
        Some(if bot { CommandPlace::BotDm } else { CommandPlace::Private })
    }

    /// Rollen eines Servers zum Auswählen (ohne @everyone), oberste zuerst.
    pub fn guild_roles(&self, guild_id: &str) -> Vec<RoleChoice> {
        let Some(guild) = self.guilds.get(guild_id) else { return Vec::new() };
        let mut roles: Vec<&Role> = guild.roles.values().filter(|r| r.id != guild.id).collect();
        roles.sort_by_key(|r| (std::cmp::Reverse(r.position), snowflake_of(&r.id)));
        roles
            .into_iter()
            .map(|r| RoleChoice { id: r.id.clone(), name: r.name.clone(), color: (r.color != 0).then_some(r.color) })
            .collect()
    }

    pub fn user_display_name(&self, user_id: &str) -> Option<String> {
        self.users.get(user_id).map(|u| u.display_name().to_string())
    }

    pub fn guild_of_channel(&self, channel_id: &str) -> Option<String> {
        self.channel_guild.get(channel_id).cloned()
    }

    pub fn is_known_channel(&self, channel_id: &str) -> bool {
        self.channel_guild.contains_key(channel_id) || self.private_channels.contains_key(channel_id)
    }

    // ------------------------------------------------------- Lesestatus

    fn unread_change(&self, channel_id: &str) -> Option<UnreadChange> {
        if let Some(gid) = self.channel_guild.get(channel_id) {
            let guild = self.guilds.get(gid)?;
            let ch = guild.channels.get(channel_id)?;
            let (unread, mentions) = self.channel_unread(guild, ch);
            let (guild_unread, guild_mentions) = self.guild_unread(guild);
            return Some(UnreadChange {
                channel_id: channel_id.to_string(),
                guild_id: Some(gid.clone()),
                unread,
                mentions,
                guild_unread,
                guild_mentions,
            });
        }
        let pc = self.private_channels.get(channel_id)?;
        let (unread, mentions) = self.dm_unread(pc);
        let (mut any, mut total) = (false, 0u32);
        for p in self.private_channels.values().filter(|p| !p.request) {
            let (u, m) = self.dm_unread(p);
            any |= u && !self.dm_muted(&p.id);
            total += m;
        }
        Some(UnreadChange {
            channel_id: channel_id.to_string(),
            guild_id: None,
            unread,
            mentions,
            guild_unread: any,
            guild_mentions: total,
        })
    }

    /// Bis wohin ein Kanal gelesen ist – nur wenn danach Ungelesenes kommt.
    /// Für die Linie „Neue Nachrichten“ beim Öffnen.
    pub fn read_marker(&self, channel_id: &str) -> Option<String> {
        let read_up_to = if let Some(gid) = self.channel_guild.get(channel_id) {
            let guild = self.guilds.get(gid)?;
            let ch = guild.channels.get(channel_id)?;
            if !self.channel_unread(guild, ch).0 {
                return None;
            }
            match self.read_states.get(channel_id) {
                Some(r) => r.last_message_id,
                None if guild.joined_at_ms > 0 => snowflake::from_unix_ms(guild.joined_at_ms),
                None => return None,
            }
        } else {
            let pc = self.private_channels.get(channel_id)?;
            if !self.dm_unread(pc).0 {
                return None;
            }
            self.read_states.get(channel_id)?.last_message_id
        };
        Some(read_up_to.to_string())
    }

    /// Als ungelesen markieren: Der Lesestatus darf zurückgehen.
    pub fn mark_unread(&mut self, channel_id: &str, message_id: &str, mentions: u32) -> Option<UnreadChange> {
        let id = snowflake::parse(message_id)?;
        let rs = self.read_states.entry(channel_id.to_string()).or_default();
        rs.last_message_id = id;
        rs.mention_count = mentions;
        self.unread_change(channel_id)
    }

    /// Serverregeln noch nicht akzeptiert.
    pub fn is_pending(&self, guild_id: &str) -> bool {
        self.member(guild_id, &self.me.id).is_some_and(|m| m.pending)
    }

    /// Nach dem Akzeptieren der Regeln (bevor das Gateway es bestätigt).
    pub fn clear_pending(&mut self, guild_id: &str) -> bool {
        let me = self.me.id.clone();
        match self.members.get_mut(guild_id).and_then(|m| m.get_mut(&me)) {
            Some(m) if m.pending => {
                m.pending = false;
                true
            }
            _ => false,
        }
    }

    /// Nachrichtenanfrage angenommen.
    pub fn accept_request(&mut self, channel_id: &str) -> bool {
        match self.private_channels.get_mut(channel_id) {
            Some(pc) if pc.request => {
                pc.request = false;
                pc.spam = false;
                true
            }
            _ => false,
        }
    }

    /// Nachrichtenanfrage abgelehnt: Die Unterhaltung verschwindet.
    pub fn remove_private_channel(&mut self, channel_id: &str) -> bool {
        self.private_channels.remove(channel_id).is_some()
    }

    /// Lokales Gelesen-Markieren (nach eigenem Ack oder MESSAGE_ACK).
    pub fn mark_read(&mut self, channel_id: &str, message_id: &str, mentions: u32) -> Option<UnreadChange> {
        let id = snowflake::parse(message_id)?;
        let rs = self.read_states.entry(channel_id.to_string()).or_default();
        if id >= rs.last_message_id {
            rs.last_message_id = id;
            rs.mention_count = mentions;
        }
        self.unread_change(channel_id)
    }

    /// Prüft, ob eine Nachricht den eigenen Nutzer erwähnt.
    pub fn mentions_me(&self, msg: &Value) -> bool {
        let me = &self.me.id;
        if msg["mentions"]
            .as_array()
            .is_some_and(|a| a.iter().any(|m| id_field(m, "id").as_deref() == Some(me)))
        {
            return true;
        }
        let Some(gid) = id_field(msg, "guild_id")
            .or_else(|| id_field(msg, "channel_id").and_then(|c| self.guild_of_channel(&c)))
        else {
            // Direktnachricht
            return true;
        };
        let ns = self.notify.get(&gid);
        if msg["mention_everyone"].as_bool().unwrap_or(false)
            && !ns.is_some_and(|n| n.suppress_everyone)
        {
            return true;
        }
        if let (Some(roles), Some(member)) = (msg["mention_roles"].as_array(), self.member(&gid, me)) {
            if !ns.is_some_and(|n| n.suppress_roles)
                && roles
                    .iter()
                    .filter_map(id_of)
                    .any(|r| member.roles.contains(&r))
            {
                return true;
            }
        }
        false
    }

    /// Verarbeitet MESSAGE_CREATE für Lesestatus und Benachrichtigungen.
    pub fn on_message_create(&mut self, msg: &Value) -> (Option<UnreadChange>, Option<NotifyInfo>) {
        let (Some(channel_id), Some(message_id)) = (id_field(msg, "channel_id"), id_field(msg, "id")) else {
            return (None, None);
        };
        // Nur für mich sichtbare Antworten von Apps: kein Ungelesen, keine Mitteilung
        let flags = msg["flags"].as_u64().unwrap_or(0);
        if flags & MESSAGE_EPHEMERAL != 0 {
            return (None, None);
        }
        let mid = snowflake::parse(&message_id).unwrap_or(0);
        let author_id = id_field(&msg["author"], "id").unwrap_or_default();
        let from_me = author_id == self.me.id;

        let mut known = false;
        if let Some(gid) = self.channel_guild.get(&channel_id).cloned() {
            if let Some(ch) = self.guilds.get_mut(&gid).and_then(|g| g.channels.get_mut(&channel_id)) {
                if ch.last_message_id < mid {
                    if let Some(t) = ch.thread.as_mut() {
                        t.message_count = t.message_count.saturating_add(1);
                        // Wer schreibt, ist Mitglied (Discord tritt automatisch bei)
                        if from_me {
                            t.joined = true;
                        }
                    }
                }
                ch.last_message_id = ch.last_message_id.max(mid);
                known = true;
            }
        } else if let Some(pc) = self.private_channels.get_mut(&channel_id) {
            pc.last_message_id = pc.last_message_id.max(mid);
            known = true;
        } else if msg.get("guild_id").is_none() {
            // Neue DM, deren CHANNEL_CREATE fehlt: aus der Nachricht anlegen.
            let author = msg["author"].clone();
            self.upsert_private_channel(&json!({
                "id": channel_id, "type": DM, "recipients": [author], "last_message_id": message_id
            }));
            known = true;
        }
        if !known {
            return (None, None);
        }

        // Blockierte und Ignorierte machen sich nicht bemerkbar
        let hidden = self.hides(&author_id);
        let mentioned = !from_me && !hidden && self.mentions_me(msg);
        if from_me {
            let rs = self.read_states.entry(channel_id.clone()).or_default();
            rs.last_message_id = rs.last_message_id.max(mid);
            rs.mention_count = 0;
        } else if mentioned {
            self.read_states.entry(channel_id.clone()).or_default().mention_count += 1;
        }

        // „@silent“ zählt als Erwähnung, meldet sich aber nicht
        let quiet = from_me || hidden || flags & SUPPRESS_NOTIFICATIONS != 0;
        let notify = (!quiet && self.wants_notification(&channel_id, mentioned))
            .then(|| self.notify_info(msg, &channel_id, mentioned));
        (self.unread_change(&channel_id), notify)
    }

    /// Ob Nachrichten dieser Person ausgeblendet werden (blockiert oder ignoriert).
    pub fn hides(&self, user_id: &str) -> bool {
        self.relationships.get(user_id).is_some_and(|r| r.ignored || r.kind == social::BLOCKED)
    }

    /// Ob die Einstellungen von Kanal, Kategorie und Server eine Mitteilung wollen.
    fn wants_notification(&self, channel_id: &str, mentioned: bool) -> bool {
        let Some(gid) = self.channel_guild.get(channel_id) else { return true };
        let guild = self.guilds.get(gid);
        let channel = guild.and_then(|g| g.channels.get(channel_id));
        // Ein Thread richtet sich nach seinem Kanal; ohne Beitritt zählen nur Erwähnungen
        let outside = channel.and_then(|c| c.thread.as_ref()).is_some_and(|t| !t.joined);
        let settings = self.notify.get(gid);
        let mut level = None;
        let mut at = channel;
        while let (None, Some(c)) = (level, at) {
            level = settings.and_then(|n| n.channels.get(&c.id)).map(|o| o.level).filter(|l| *l < 3);
            at = c.parent_id.as_ref().and_then(|p| guild?.channels.get(p)).filter(|p| p.id != c.id);
        }
        let level = level.or_else(|| settings.and_then(|n| n.level)).unwrap_or_else(|| guild.map_or(1, |g| g.default_notifications));
        match level {
            0 => mentioned || !outside,
            1 => mentioned,
            _ => false,
        }
    }

    /// Wann die nächste zeitlich begrenzte Stummschaltung endet (ms seit 1970).
    pub fn next_mute_end(&self) -> Option<u64> {
        let ends = self.notify.values().flat_map(|n| std::iter::once(&n.mute_end).chain(n.channels.values().map(|c| &c.mute_end)));
        ends.flatten().filter_map(|t| snowflake::parse_iso8601_ms(t)).min()
    }

    /// Hebt abgelaufene Stummschaltungen auf (Discord meldet das nicht).
    pub fn lift_mutes(&mut self, now: u64) -> Vec<Change> {
        let over = |end: &Option<String>| end.as_deref().and_then(snowflake::parse_iso8601_ms).is_some_and(|t| t <= now);
        let mut changes = Vec::new();
        for (key, n) in &mut self.notify {
            let mut lifted = over(&n.mute_end);
            if lifted {
                n.muted = false;
                n.mute_end = None;
            }
            for (id, c) in n.channels.iter_mut().filter(|(_, c)| over(&c.mute_end)) {
                c.muted = false;
                c.mute_end = None;
                n.muted_channels.remove(id);
                lifted = true;
            }
            if lifted {
                changes.push(Change::Structure);
                if key != DM_SETTINGS_KEY {
                    changes.push(Change::Channels(key.clone()));
                }
            }
        }
        changes
    }

    // --------------------------------------------------- Mitglieder/Anzeige

    pub fn member_display(&self, guild_id: &str, user_id: &str) -> Option<MemberDisplay> {
        let member = self.member(guild_id, user_id)?;
        let user = self.users.get(user_id);
        let name = member
            .nick
            .clone()
            .or_else(|| user.map(|u| u.display_name().to_string()))
            .unwrap_or_else(|| tr("core.unknownUser"));
        Some(MemberDisplay {
            user_id: user_id.to_string(),
            name,
            username: user.map(|u| u.username.clone()).unwrap_or_default(),
            color: self.role_color(guild_id, member),
            avatar: member.avatar.clone(),
        })
    }

    /// Bekannte Mitglieder eines Servers, deren Name, Spitzname oder Nutzername
    /// mit `query` beginnt (für @-Erwähnungen, ohne Netzwerk).
    pub fn find_members(&self, guild_id: &str, query: &str, limit: usize) -> Vec<MemberDisplay> {
        let q = query.to_lowercase();
        let Some(members) = self.members.get(guild_id) else { return Vec::new() };
        let mut found: Vec<MemberDisplay> = members
            .keys()
            .filter_map(|uid| self.member_display(guild_id, uid))
            .filter(|m| m.name.to_lowercase().starts_with(&q) || m.username.to_lowercase().starts_with(&q))
            .collect();
        found.sort_by_key(|m| m.name.to_lowercase());
        found.truncate(limit);
        found
    }

    /// Emojis aller Server in der Reihenfolge der Serverliste.
    pub fn emoji_sets(&self) -> Vec<EmojiSet> {
        self.guild_order
            .iter()
            .filter_map(|id| self.guilds.get(id))
            .filter(|g| !g.emojis.is_empty())
            .map(|g| EmojiSet {
                guild_id: g.id.clone(),
                guild_name: g.name.clone(),
                guild_icon: g.icon.clone(),
                emojis: g.emojis.clone(),
            })
            .collect()
    }

    /// Rollen (höchste zuerst, ohne @everyone) zu Rollen-IDs eines Servers.
    pub fn role_views(&self, guild_id: &str, role_ids: &[String]) -> Vec<RoleView> {
        let Some(guild) = self.guilds.get(guild_id) else { return Vec::new() };
        let mut roles: Vec<&Role> = role_ids
            .iter()
            .filter(|id| *id != guild_id)
            .filter_map(|id| guild.roles.get(id))
            .collect();
        roles.sort_by_key(|r| (std::cmp::Reverse(r.position), snowflake_of(&r.id)));
        roles
            .into_iter()
            .map(|r| RoleView { name: r.name.clone(), color: (r.color != 0).then_some(r.color) })
            .collect()
    }

    /// Rollen-IDs eines bekannten Mitglieds.
    pub fn member_roles(&self, guild_id: &str, user_id: &str) -> Vec<String> {
        self.member(guild_id, user_id).map(|m| m.roles.clone()).unwrap_or_default()
    }

    pub fn guild_refs(&self, ids: &[String]) -> Vec<GuildRef> {
        ids.iter()
            .filter_map(|id| self.guilds.get(id))
            .map(|g| GuildRef { id: g.id.clone(), name: g.name.clone(), icon: g.icon.clone() })
            .collect()
    }

    // ------------------------------------------------- Mitgliederliste

    /// Öffnet (oder behält) die Mitgliederliste eines Kanals. `false`, wenn
    /// der Kanal unbekannt ist oder du ihn nicht sehen darfst.
    pub fn open_member_list(&mut self, guild_id: &str, channel_id: &str) -> bool {
        let visible = self
            .guilds
            .get(guild_id)
            .and_then(|g| g.channels.get(channel_id).map(|c| (g, c)))
            .is_some_and(|(g, c)| self.can_view(g, c));
        if !visible {
            return false;
        }
        let same = self
            .member_list
            .as_ref()
            .is_some_and(|l| l.guild_id == guild_id && l.channel_id == channel_id);
        if !same {
            self.member_list = Some(MemberList::new(guild_id, channel_id));
        }
        true
    }

    /// Server und Kanal der offenen Mitgliederliste.
    pub fn member_list_target(&self) -> Option<(String, String)> {
        self.member_list.as_ref().map(|l| (l.guild_id.clone(), l.channel_id.clone()))
    }

    /// Schließt die Mitgliederliste; liefert den Server, dessen Abo endet.
    pub fn close_member_list(&mut self) -> Option<String> {
        self.member_list.take().map(|l| l.guild_id)
    }

    pub fn member_list_view(&self) -> Option<MemberListView> {
        let list = self.member_list.as_ref()?;
        let guild = self.guilds.get(&list.guild_id);
        let rows = list
            .items
            .iter()
            .enumerate()
            .filter_map(|(index, item)| match item.as_ref()? {
                Item::Group { id, count } => Some(MemberListRow {
                    index,
                    group: Some(MemberGroupView {
                        id: id.clone(),
                        name: guild.and_then(|g| g.roles.get(id)).map(|r| r.name.clone()),
                        count: *count,
                    }),
                    member: None,
                }),
                Item::Member(uid) => {
                    let md = self.member_display(&list.guild_id, uid)?;
                    let user = self.users.get(uid);
                    let presence = self.presences.get(uid);
                    Some(MemberListRow {
                        index,
                        group: None,
                        member: Some(ListMemberView {
                            user_id: md.user_id,
                            name: md.name,
                            username: md.username,
                            color: md.color,
                            avatar: md.avatar,
                            user_avatar: user.and_then(|u| u.avatar.clone()),
                            bot: user.is_some_and(|u| u.bot),
                            owner: guild.and_then(|g| g.owner_id.as_deref()) == Some(uid.as_str()),
                            status: presence.map(|p| p.status.clone()).unwrap_or_else(|| "offline".into()),
                            activity: presence.and_then(|p| p.activity.clone()),
                        }),
                    })
                }
            })
            .collect();
        Some(MemberListView {
            guild_id: list.guild_id.clone(),
            channel_id: list.channel_id.clone(),
            ready: list.list_id.is_some(),
            member_count: list.member_count,
            online_count: list.online_count,
            total: list.total_rows(),
            rows,
        })
    }

    /// Status einer Person, soweit bekannt (Freunde, sichtbare Mitglieder).
    pub fn presence(&self, user_id: &str) -> Option<&Presence> {
        self.presences.get(user_id)
    }

    /// Freunde, Anfragen und Blockierte – nach Namen sortiert.
    pub fn friends(&self) -> Vec<FriendView> {
        let mut list: Vec<FriendView> = self
            .relationships
            .iter()
            .filter(|(_, r)| r.ignored || matches!(r.kind, social::FRIEND | social::BLOCKED | social::INCOMING | social::OUTGOING))
            .filter_map(|(id, r)| {
                let user = self.users.get(id)?.clone();
                let presence = self.presences.get(id);
                Some(FriendView {
                    user,
                    // „Implizit“ (5) ist keine Beziehung
                    kind: if r.kind > social::OUTGOING { 0 } else { r.kind },
                    ignored: r.ignored,
                    nickname: r.nickname.clone(),
                    status: presence.map(|p| p.status.clone()).unwrap_or_else(|| "offline".into()),
                    activity: presence.and_then(|p| p.activity.clone()),
                    since: r.since.clone(),
                })
            })
            .collect();
        list.sort_by_cached_key(|f| (f.nickname.as_deref().unwrap_or(f.user.display_name()).to_lowercase(), f.user.id.clone()));
        list
    }

    /// Mit irgendeinem Nitro-Abo
    pub fn premium(&self) -> bool {
        self.account.premium_type > 0
    }

    pub fn user(&self, user_id: &str) -> Option<&User> {
        self.users.get(user_id)
    }

    /// Art der Beziehung (Freund, Anfrage, blockiert …), falls es eine gibt.
    pub fn relationship_kind(&self, user_id: &str) -> Option<u8> {
        self.relationships.get(user_id).map(|r| r.kind)
    }

    /// Ob du in dieser Direktnachricht oder Gruppe bist.
    pub fn has_private_channel(&self, channel_id: &str) -> bool {
        self.private_channels.contains_key(channel_id)
    }

    /// Offene Nachrichtenanfrage?
    pub fn is_message_request(&self, channel_id: &str) -> bool {
        self.private_channels.get(channel_id).is_some_and(|p| p.request)
    }

    pub fn guild_name(&self, guild_id: &str) -> Option<String> {
        self.guilds.get(guild_id).map(|g| g.name.clone())
    }

    /// Anzeigename eines Nutzers – auf Servern der Spitzname.
    pub fn name_in(&self, guild_id: Option<&str>, user: &User) -> Option<String> {
        guild_id.and_then(|g| self.member(g, &user.id)).and_then(|m| m.nick.clone())
    }

    /// Bestehende Direktnachricht (keine Gruppe) mit diesem Nutzer.
    pub fn dm_with(&self, user_id: &str) -> Option<String> {
        self.private_channels
            .values()
            .find(|pc| pc.kind == DM && pc.recipients.len() == 1 && pc.recipients[0] == user_id)
            .map(|pc| pc.id.clone())
    }

    /// Nimmt eine gerade geöffnete Direktnachricht auf (Antwort der REST-API).
    pub fn add_private_channel(&mut self, channel: &Value) -> Option<String> {
        self.upsert_private_channel(channel)
    }

    fn role_color(&self, guild_id: &str, member: &Member) -> Option<u32> {
        let guild = self.guilds.get(guild_id)?;
        member
            .roles
            .iter()
            .filter_map(|r| guild.roles.get(r))
            .filter(|r| r.color != 0)
            .max_by_key(|r| (r.position, std::cmp::Reverse(snowflake_of(&r.id))))
            .map(|r| r.color)
    }

    /// Ergänzt eine Nachricht um Anzeigedaten (`rf_*`-Felder): Anzeigename,
    /// Rollenfarbe, Namen erwähnter Rollen/Nutzer. Liefert Nutzer-IDs, deren
    /// Mitgliedsdaten noch fehlen.
    pub fn decorate_message(&mut self, msg: &mut Value) -> Vec<String> {
        let mut missing = Vec::new();
        self.decorate_inner(msg, &mut missing);
        if let Some(reference) = msg.get_mut("referenced_message") {
            if reference.is_object() {
                self.decorate_inner(reference, &mut missing);
            }
        }
        missing.sort();
        missing.dedup();
        missing
    }

    fn decorate_inner(&mut self, msg: &mut Value, missing: &mut Vec<String>) {
        let channel_id = id_field(msg, "channel_id").unwrap_or_default();
        let guild_id = id_field(msg, "guild_id").or_else(|| self.guild_of_channel(&channel_id));
        let author = User::from_value(&msg["author"]);
        let is_webhook = msg.get("webhook_id").is_some_and(|w| !w.is_null());

        if let Some(u) = &author {
            if !is_webhook {
                self.users.insert(u.id.clone(), u.clone());
            }
        }

        let mut rf = Map::new();
        if let Some(gid) = &guild_id {
            // Mitgliedsdaten aus dem Event übernehmen
            if let (Some(member), Some(u)) = (msg.get("member"), &author) {
                if member.is_object() && !is_webhook {
                    let mut m = member.clone();
                    m["user_id"] = json!(u.id);
                    self.store_member(gid, &m);
                }
            }
            for m in msg["mentions"].as_array().into_iter().flatten() {
                if let (Some(member), Some(uid)) = (m.get("member"), id_field(m, "id")) {
                    if member.is_object() {
                        let mut mm = member.clone();
                        mm["user_id"] = json!(uid);
                        self.store_member(gid, &mm);
                    }
                }
            }
        }

        if let Some(u) = &author {
            let display = guild_id
                .as_deref()
                .filter(|_| !is_webhook)
                .and_then(|g| self.member_display(g, &u.id));
            match display {
                Some(d) => {
                    rf.insert("rf_name".into(), json!(d.name));
                    rf.insert("rf_color".into(), json!(d.color));
                    rf.insert("rf_guild_avatar".into(), json!(d.avatar));
                }
                None => {
                    rf.insert("rf_name".into(), json!(u.display_name()));
                    rf.insert("rf_color".into(), Value::Null);
                    if let Some(g) = &guild_id {
                        if !is_webhook {
                            missing.push(u.id.clone());
                            let _ = g;
                        }
                    }
                }
            }
        }

        // Erwähnte Nutzer: Anzeigenamen
        let content = msg["content"].as_str().unwrap_or_default().to_string();
        let mut mention_names: Map<String, Value> = msg["mentions"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|m| {
                let u = User::from_value(m)?;
                let name = guild_id
                    .as_deref()
                    .and_then(|g| self.member_display(g, &u.id))
                    .map(|d| d.name)
                    .unwrap_or_else(|| u.display_name().to_string());
                Some((u.id.clone(), json!(name)))
            })
            .collect();
        // Erwähnungen ohne Ping stehen nur im Text: aus dem Cache auflösen
        for uid in mention_ids(&content, false) {
            if mention_names.contains_key(&uid) {
                continue;
            }
            let name = guild_id
                .as_deref()
                .and_then(|g| self.member_display(g, &uid))
                .map(|d| d.name)
                .or_else(|| self.users.get(&uid).map(|u| u.display_name().to_string()));
            if let Some(name) = name {
                mention_names.insert(uid, json!(name));
            }
        }
        rf.insert("rf_mention_names".into(), Value::Object(mention_names));

        // Erwähnte Rollen: Name + Farbe (auch Rollen, die nicht gepingt wurden)
        if let Some(guild) = guild_id.as_deref().and_then(|g| self.guilds.get(g)) {
            let roles: Map<String, Value> = msg["mention_roles"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(id_of)
                .chain(mention_ids(&content, true))
                .filter_map(|rid| {
                    let r = guild.roles.get(&rid)?;
                    Some((rid, json!({"name": r.name, "color": r.color})))
                })
                .collect();
            rf.insert("rf_roles".into(), Value::Object(roles));
        }

        rf.insert("rf_mentions_me".into(), json!(self.mentions_me(msg)));
        if let Some(obj) = msg.as_object_mut() {
            obj.extend(rf);
        }
    }

    /// Filtert Nutzer, für die noch keine Mitgliedsdaten angefragt wurden.
    pub fn take_member_requests(&mut self, guild_id: &str, user_ids: Vec<String>) -> Vec<String> {
        let mut out = Vec::new();
        for u in user_ids {
            if self.member(guild_id, &u).is_none()
                && self.requested_members.insert(format!("{guild_id}:{u}"))
            {
                out.push(u);
            }
        }
        out
    }

    // ------------------------------------------------------ Gateway-Events

    /// Wendet ein Gateway-Event an (außer MESSAGE_CREATE, siehe
    /// [`Session::on_message_create`]).
    pub fn apply(&mut self, name: &str, d: &Value) -> Vec<Change> {
        let mut changes = Vec::new();
        match name {
            "GUILD_CREATE" => {
                if let Some(guild) = Guild::from_value(d) {
                    let gid = guild.id.clone();
                    let known = self.guild_order.contains(&gid);
                    self.insert_guild(guild, !known);
                    for m in d["members"].as_array().into_iter().flatten() {
                        self.store_member(&gid, m);
                    }
                    self.store_voice_members(&gid, &d["voice_states"]);
                    self.store_voice_extras(d);
                    changes.push(Change::Structure);
                    changes.push(Change::Channels(gid));
                }
            }
            "GUILD_UPDATE" => {
                if let Some(gid) = id_field(d, "id") {
                    if let Some(g) = self.guilds.get_mut(&gid) {
                        let p = match d.get("properties") {
                            Some(p) if p.is_object() => p,
                            _ => d,
                        };
                        if let Some(n) = str_field(p, "name") {
                            g.name = n;
                        }
                        g.icon = str_field(p, "icon");
                        if let Some(o) = id_field(p, "owner_id") {
                            g.owner_id = Some(o);
                        }
                        if d["emojis"].is_array() {
                            g.emojis = Emoji::list(&d["emojis"]);
                        }
                        if d["stickers"].is_array() {
                            g.stickers = Sticker::list(&d["stickers"]);
                        }
                        if let Some(n) = p["default_message_notifications"].as_u64() {
                            g.default_notifications = n.min(1) as u8;
                        }
                        if p["features"].is_array() {
                            g.features = features_of(p);
                        }
                        if let Some(n) = p["premium_tier"].as_u64() {
                            g.premium_tier = n.min(3) as u8;
                        }
                        if let Some(roles) = d["roles"].as_array() {
                            g.roles = roles
                                .iter()
                                .filter_map(Role::from_value)
                                .map(|r| (r.id.clone(), r))
                                .collect();
                        }
                        changes.push(Change::Structure);
                        changes.push(Change::Channels(gid));
                    }
                }
            }
            "GUILD_DELETE" => {
                if let Some(gid) = id_field(d, "id") {
                    if d["unavailable"].as_bool().unwrap_or(false) {
                        if let Some(g) = self.guilds.get_mut(&gid) {
                            g.unavailable = true;
                        }
                    } else {
                        if let Some(g) = self.guilds.remove(&gid) {
                            for cid in g.channels.keys() {
                                self.channel_guild.remove(cid);
                            }
                        }
                        self.guild_order.retain(|g| *g != gid);
                        self.members.remove(&gid);
                    }
                    changes.push(Change::Structure);
                }
            }
            "CHANNEL_RECIPIENT_ADD" | "CHANNEL_RECIPIENT_REMOVE" => {
                if let (Some(cid), Some(u)) = (id_field(d, "channel_id"), User::from_value(&d["user"])) {
                    if let Some(pc) = self.private_channels.get_mut(&cid) {
                        pc.recipients.retain(|r| *r != u.id);
                        if name == "CHANNEL_RECIPIENT_ADD" && u.id != self.me.id {
                            pc.recipients.push(u.id.clone());
                        }
                        self.users.entry(u.id.clone()).or_insert(u);
                        changes.push(Change::Structure);
                    }
                }
            }
            "GUILD_SCHEDULED_EVENT_CREATE" | "GUILD_SCHEDULED_EVENT_UPDATE" | "GUILD_SCHEDULED_EVENT_DELETE" => {
                if let Some(g) = id_field(d, "guild_id").and_then(|gid| self.guilds.get_mut(&gid)) {
                    if g.apply_event(name, d) {
                        changes.push(Change::Structure);
                    }
                }
            }
            "GUILD_STICKERS_UPDATE" => {
                if let Some(g) = id_field(d, "guild_id").and_then(|gid| self.guilds.get_mut(&gid)) {
                    g.stickers = Sticker::list(&d["stickers"]);
                }
            }
            "VOICE_STATE_UPDATE" | "CALL_CREATE" | "CALL_UPDATE" | "CALL_DELETE" | "STAGE_INSTANCE_CREATE" | "STAGE_INSTANCE_UPDATE"
            | "STAGE_INSTANCE_DELETE" | "VOICE_CHANNEL_STATUS_UPDATE" | "VOICE_CHANNEL_START_TIME_UPDATE" | "CHANNEL_INFO" => {
                self.apply_voice(name, d, &mut changes);
            }
            "GUILD_EMOJIS_UPDATE" => {
                if let Some(g) = id_field(d, "guild_id").and_then(|gid| self.guilds.get_mut(&gid)) {
                    g.emojis = Emoji::list(&d["emojis"]);
                }
            }
            "GUILD_ROLE_CREATE" | "GUILD_ROLE_UPDATE" => {
                if let (Some(gid), Some(role)) = (id_field(d, "guild_id"), Role::from_value(&d["role"])) {
                    if let Some(g) = self.guilds.get_mut(&gid) {
                        g.roles.insert(role.id.clone(), role);
                        changes.push(Change::Structure);
                        changes.push(Change::Channels(gid));
                    }
                }
            }
            "GUILD_ROLE_DELETE" => {
                if let (Some(gid), Some(rid)) = (id_field(d, "guild_id"), id_field(d, "role_id")) {
                    if let Some(g) = self.guilds.get_mut(&gid) {
                        g.roles.remove(&rid);
                        changes.push(Change::Structure);
                        changes.push(Change::Channels(gid));
                    }
                }
            }
            "GUILD_MEMBER_UPDATE" | "GUILD_MEMBER_ADD" => {
                if let Some(gid) = id_field(d, "guild_id") {
                    if let Some(uid) = self.store_member(&gid, d) {
                        if uid == self.me.id {
                            changes.push(Change::Structure);
                            changes.push(Change::Channels(gid.clone()));
                        }
                        if let Some(md) = self.member_display(&gid, &uid) {
                            changes.push(Change::Members {
                                guild_id: gid,
                                members: vec![md],
                            });
                        }
                    }
                }
            }
            "GUILD_MEMBERS_CHUNK" => {
                if let Some(gid) = id_field(d, "guild_id") {
                    let mut updated = Vec::new();
                    let mut includes_me = false;
                    for m in d["members"].as_array().into_iter().flatten() {
                        if let Some(uid) = self.store_member(&gid, m) {
                            includes_me |= uid == self.me.id;
                            if let Some(md) = self.member_display(&gid, &uid) {
                                updated.push(md);
                            }
                        }
                    }
                    if includes_me {
                        changes.push(Change::Structure);
                        changes.push(Change::Channels(gid.clone()));
                    }
                    if !updated.is_empty() {
                        changes.push(Change::Members {
                            guild_id: gid,
                            members: updated,
                        });
                    }
                }
            }
            "CHANNEL_CREATE" | "CHANNEL_UPDATE" => {
                if let Some(gid) = id_field(d, "guild_id") {
                    if let (Some(ch), Some(g)) = (Channel::from_value(d), self.guilds.get_mut(&gid)) {
                        // last_message_id fehlt in Updates manchmal → beibehalten
                        let last = g.channels.get(&ch.id).map(|c| c.last_message_id).unwrap_or(0);
                        let mut ch = ch;
                        ch.last_message_id = ch.last_message_id.max(last);
                        self.channel_guild.insert(ch.id.clone(), gid.clone());
                        g.channels.insert(ch.id.clone(), ch);
                        changes.push(Change::Channels(gid));
                        changes.push(Change::Structure);
                    }
                } else if self.upsert_private_channel(d).is_some() {
                    changes.push(Change::Structure);
                }
            }
            "THREAD_CREATE" | "THREAD_UPDATE" => {
                if let Some(gid) = id_field(d, "guild_id") {
                    if self.store_thread(&gid, d).is_some() {
                        changes.push(Change::Channels(gid));
                        changes.push(Change::Structure);
                    }
                }
            }
            "THREAD_DELETE" => {
                if let Some(gid) = id_field(d, "id").and_then(|cid| self.remove_channel(&cid)) {
                    changes.push(Change::Channels(gid));
                    changes.push(Change::Structure);
                }
            }
            "THREAD_LIST_SYNC" => {
                if let Some(gid) = id_field(d, "guild_id").filter(|g| self.guilds.contains_key(g)) {
                    // Für die genannten Kanäle (ohne Angabe: alle) gilt nur noch diese
                    // Liste aktiver Threads – deine eigenen behältst du.
                    let parents: Option<HashSet<String>> =
                        d["channel_ids"].as_array().map(|a| a.iter().filter_map(id_of).collect());
                    let listed: HashSet<String> = d["threads"].as_array().into_iter().flatten().filter_map(|t| id_field(t, "id")).collect();
                    let stale: Vec<String> = self.guilds[&gid]
                        .channels
                        .values()
                        .filter(|c| {
                            // Archivierte (z. B. aus der Thread-Suche) gehören nicht zur aktiven Liste
                            c.thread.as_ref().is_some_and(|t| !t.joined && !t.archived)
                                && !listed.contains(&c.id)
                                && parents.as_ref().is_none_or(|p| c.parent_id.as_ref().is_some_and(|id| p.contains(id)))
                        })
                        .map(|c| c.id.clone())
                        .collect();
                    for cid in stale {
                        self.remove_channel(&cid);
                    }
                    for t in d["threads"].as_array().into_iter().flatten() {
                        self.store_thread(&gid, t);
                    }
                    for m in d["members"].as_array().into_iter().flatten() {
                        if let Some(tid) = id_field(m, "id") {
                            self.set_thread_joined(&tid, true);
                        }
                    }
                    changes.push(Change::Channels(gid));
                    changes.push(Change::Structure);
                }
            }
            "THREAD_MEMBER_UPDATE" => {
                // Deine Mitgliedschaft in einem Thread
                if let Some(tid) = id_field(d, "id") {
                    let muted = d["muted"].as_bool();
                    if let Some(gid) = self.set_thread_joined(&tid, true) {
                        if let (Some(m), Some(t)) = (
                            muted,
                            self.guilds.get_mut(&gid).and_then(|g| g.channels.get_mut(&tid)).and_then(|c| c.thread.as_mut()),
                        ) {
                            t.muted = m;
                        }
                        changes.push(Change::Channels(gid));
                        changes.push(Change::Structure);
                    }
                }
            }
            "THREAD_MEMBERS_UPDATE" => {
                if let Some(tid) = id_field(d, "id") {
                    let me = self.me.id.clone();
                    let added = d["added_members"].as_array().into_iter().flatten().any(|m| id_field(m, "user_id").as_deref() == Some(me.as_str()));
                    let removed = d["removed_member_ids"].as_array().into_iter().flatten().any(|id| id.as_str() == Some(me.as_str()));
                    let count = d["member_count"].as_u64();
                    let gid = self.channel_guild.get(&tid).cloned();
                    if let Some(gid) = gid {
                        if let Some(t) = self.guilds.get_mut(&gid).and_then(|g| g.channels.get_mut(&tid)).and_then(|c| c.thread.as_mut()) {
                            if let Some(n) = count {
                                t.member_count = n.min(u64::from(u32::MAX)) as u32;
                            }
                        }
                        if added || removed {
                            self.set_thread_joined(&tid, added && !removed);
                            changes.push(Change::Structure);
                        }
                        changes.push(Change::Channels(gid));
                    }
                }
            }
            "CHANNEL_DELETE" => {
                if let Some(cid) = id_field(d, "id") {
                    if let Some(gid) = self.channel_guild.remove(&cid) {
                        if let Some(g) = self.guilds.get_mut(&gid) {
                            g.channels.remove(&cid);
                        }
                        changes.push(Change::Channels(gid));
                    } else {
                        self.private_channels.remove(&cid);
                    }
                    changes.push(Change::Structure);
                }
            }
            "MESSAGE_ACK" => {
                if let (Some(cid), Some(mid)) = (id_field(d, "channel_id"), id_field(d, "message_id")) {
                    let mentions = d["mention_count"].as_u64().unwrap_or(0) as u32;
                    // `manual`: in einem Client als ungelesen markiert → darf zurückgehen
                    let change = if d["manual"].as_bool().unwrap_or(false) {
                        self.mark_unread(&cid, &mid, mentions)
                    } else {
                        self.mark_read(&cid, &mid, mentions)
                    };
                    if let Some(change) = change {
                        changes.push(Change::Unread(change));
                    }
                }
            }
            "CHANNEL_UNREAD_UPDATE" | "PASSIVE_UPDATE_V1" => {
                let gid = id_field(d, "guild_id");
                let list = d["channel_unread_updates"]
                    .as_array()
                    .or_else(|| d["channels"].as_array());
                if let (Some(gid), Some(list)) = (gid, list) {
                    if let Some(g) = self.guilds.get_mut(&gid) {
                        for u in list {
                            if let Some(ch) = id_field(u, "id").and_then(|id| g.channels.get_mut(&id)) {
                                ch.last_message_id = ch.last_message_id.max(u64_of(&u["last_message_id"]));
                            }
                        }
                        changes.push(Change::Structure);
                        changes.push(Change::Channels(gid));
                    }
                }
            }
            "USER_GUILD_SETTINGS_UPDATE" => {
                let key = self.store_notify_settings(d);
                changes.push(Change::Structure);
                if key != DM_SETTINGS_KEY {
                    changes.push(Change::Channels(key));
                }
            }
            "USER_UPDATE" => {
                if let Some(u) = User::from_value(d) {
                    if u.id == self.me.id {
                        self.account.update(d);
                        self.me = u.clone();
                        self.users.insert(u.id.clone(), u);
                        changes.push(Change::Me);
                    }
                }
            }
            "RELATIONSHIP_ADD" | "RELATIONSHIP_UPDATE" => {
                // UPDATE enthält oft nur Typ und Spitzname: Bekanntes behalten
                if let Some((id, rel, user)) = Relationship::from_value(d) {
                    if let Some(u) = user {
                        self.users.insert(u.id.clone(), u);
                    }
                    let known = self.relationships.get(&id);
                    let since = rel.since.clone().or_else(|| known.and_then(|r| r.since.clone()));
                    let ignored = d["user_ignored"].as_bool().unwrap_or(known.is_some_and(|r| r.ignored));
                    self.relationships.insert(id, Relationship { since, ignored, ..rel });
                    changes.push(Change::Friends);
                }
            }
            "RELATIONSHIP_REMOVE" => {
                if let Some(id) = id_field(d, "id").or_else(|| id_field(d, "user_id")) {
                    if self.relationships.remove(&id).is_some() {
                        changes.push(Change::Friends);
                    }
                }
            }
            "AUTH_SESSION_CHANGE" => self.account.session = str_field(d, "auth_session_id_hash"),
            "PRESENCE_UPDATE" => {
                let friend = self.store_presence(d);
                if friend {
                    changes.push(Change::Friends);
                }
                // Mitglied der offenen Liste?
                let in_list = self.member_list.as_ref().is_some_and(|l| {
                    id_field(d, "guild_id").as_deref() == Some(l.guild_id.as_str())
                        && id_field(&d["user"], "id").is_some_and(|uid| l.contains(&uid))
                });
                if in_list {
                    changes.push(Change::MemberList);
                }
            }
            "GUILD_MEMBER_LIST_UPDATE" => {
                let gid = id_field(d, "guild_id");
                if let Some(mut list) = self.member_list.take() {
                    let mut stored = Vec::new();
                    let changed = gid.as_deref() == Some(list.guild_id.as_str()) && list.apply(d, |m| stored.push(m.clone()));
                    for m in &stored {
                        self.store_list_member(&list.guild_id, m);
                    }
                    self.member_list = Some(list);
                    if changed {
                        changes.push(Change::MemberList);
                    }
                }
            }
            // Ordner/Reihenfolge im offiziellen Client geändert (Teil-Einstellungen)
            "USER_SETTINGS_UPDATE" => {
                if d.get("guild_folders").is_some() || d.get("guild_positions").is_some() {
                    self.apply_guild_order(d);
                    changes.push(Change::Structure);
                }
                if self.apply_status_settings(d) {
                    changes.push(Change::Presence);
                }
            }
            "READY_SUPPLEMENTAL" => {
                if self.store_merged_presences(&d["merged_presences"]) {
                    changes.push(Change::Friends);
                }
                let merged = d["merged_members"].as_array();
                let mut any = false;
                for (i, g) in d["guilds"].as_array().into_iter().flatten().enumerate() {
                    let Some(gid) = id_field(g, "id") else { continue };
                    if let Some(list) = merged.and_then(|m| m.get(i)).and_then(Value::as_array) {
                        for m in list {
                            any |= self.store_member(&gid, m).is_some();
                        }
                    }
                }
                if any {
                    changes.push(Change::Structure);
                }
            }
            _ => {}
        }
        changes
    }
}

// ------------------------------------------------------------ Verwaltung

impl Session {
    fn store_voice_members(&mut self, guild_id: &str, states: &Value) {
        for v in states.as_array().into_iter().flatten() {
            if let (Some(uid), true) = (id_field(v, "user_id"), v["member"].is_object()) {
                let mut m = v["member"].clone();
                m["user_id"] = json!(uid);
                self.store_member(guild_id, &m);
            }
        }
    }

    /// Höchste Rollenposition (Besitzer: ganz oben).
    fn top_position(&self, guild: &Guild, user_id: &str) -> i64 {
        if guild.owner_id.as_deref() == Some(user_id) {
            return i64::MAX;
        }
        self.member(&guild.id, user_id)
            .map(|m| m.roles.iter().filter_map(|r| guild.roles.get(r)).map(|r| r.position).max().unwrap_or(0))
            .unwrap_or(0)
    }

    /// Was du in einem Server darfst (leer, wenn unbekannt).
    pub fn can_in_guild(&self, guild_id: &str) -> GuildCan {
        self.guilds.get(guild_id).map(|g| self.guild_can(g)).unwrap_or_default()
    }

    fn guild_can(&self, guild: &Guild) -> GuildCan {
        if guild.unavailable {
            return GuildCan::default();
        }
        let p = self.guild_permissions(guild, &self.me.id);
        let has = |bit: u64| p & bit != 0;
        GuildCan {
            manage_guild: has(permissions::MANAGE_GUILD),
            manage_channels: has(permissions::MANAGE_CHANNELS),
            kick: has(permissions::KICK_MEMBERS),
            ban: has(permissions::BAN_MEMBERS),
            moderate: has(permissions::MODERATE_MEMBERS),
            manage_roles: has(permissions::MANAGE_ROLES),
            manage_nicknames: has(permissions::MANAGE_NICKNAMES),
            change_nickname: has(permissions::CHANGE_NICKNAME) || has(permissions::MANAGE_NICKNAMES),
            invite: self.invite_channel(&guild.id, None).is_some(),
            expressions: p & (permissions::CREATE_EXPRESSIONS | permissions::MANAGE_EXPRESSIONS) != 0,
            webhooks: has(permissions::MANAGE_WEBHOOKS),
            audit_log: has(permissions::VIEW_AUDIT_LOG),
            events: p & (permissions::CREATE_EVENTS | permissions::MANAGE_EVENTS) != 0,
            manage_events: has(permissions::MANAGE_EVENTS),
            administrate: Self::may_administrate(p),
        }
    }

    /// Kanal für eine neue Einladung: der gewünschte, sonst der erste sichtbare
    /// Text- oder Sprachkanal, in dem man einladen darf.
    pub fn invite_channel(&self, guild_id: &str, preferred: Option<&str>) -> Option<String> {
        let guild = self.guilds.get(guild_id)?;
        let ok = |c: &Channel| {
            c.thread.is_none()
                && matches!(c.kind, 0 | 2 | 5 | 13 | 15 | 16)
                && self.can_view(guild, c)
                && self.channel_permissions(guild, c) & permissions::CREATE_INSTANT_INVITE != 0
        };
        if let Some(c) = preferred.and_then(|id| guild.channels.get(id)).filter(|c| ok(c)) {
            return Some(c.id.clone());
        }
        let mut list: Vec<&Channel> = guild.channels.values().filter(|c| ok(c)).collect();
        // Textkanäle zuerst, dann nach Position
        list.sort_by_key(|c| (c.kind == 2 || c.kind == 13, c.position, snowflake_of(&c.id)));
        list.first().map(|c| c.id.clone())
    }

    /// Benachrichtigungen eines Servers bzw. der Direktnachrichten (`@me`).
    pub fn notify_view(&self, key: &str) -> NotifyView {
        let key = if key == "@me" { DM_SETTINGS_KEY } else { key };
        let default_level = self.guilds.get(key).map(|g| g.default_notifications).unwrap_or(0);
        match self.notify.get(key) {
            Some(n) => NotifyView {
                muted: n.muted,
                mute_end: n.mute_end.clone(),
                level: n.level.unwrap_or(default_level),
                suppress_everyone: n.suppress_everyone,
                suppress_roles: n.suppress_roles,
                channels: n.channels.clone(),
            },
            None => NotifyView {
                muted: false,
                mute_end: None,
                level: default_level,
                suppress_everyone: false,
                suppress_roles: false,
                channels: HashMap::new(),
            },
        }
    }

    /// Antwort von `PATCH …/settings` übernehmen (wie USER_GUILD_SETTINGS_UPDATE).
    pub fn apply_notify_settings(&mut self, v: &Value) -> Vec<Change> {
        self.apply("USER_GUILD_SETTINGS_UPDATE", v)
    }

    /// Ungelesene Kanäle zum Gelesen-Markieren: (Kanal, letzte Nachricht).
    /// Mit `guild_id` alle eines Servers, sonst nur `channel_id`.
    pub fn ack_targets(&self, guild_id: Option<&str>, channel_id: Option<&str>) -> Vec<(String, String)> {
        let mut out = Vec::new();
        if let Some(guild) = guild_id.and_then(|g| self.guilds.get(g)) {
            for ch in guild.channels.values() {
                if !is_messageable(ch.kind) || !self.can_view(guild, ch) {
                    continue;
                }
                let (unread, mentions) = self.channel_unread(guild, ch);
                if (unread || mentions > 0) && ch.last_message_id > 0 {
                    out.push((ch.id.clone(), ch.last_message_id.to_string()));
                }
            }
        } else if let Some(cid) = channel_id {
            if let Some(pc) = self.private_channels.get(cid) {
                if pc.last_message_id > 0 {
                    out.push((pc.id.clone(), pc.last_message_id.to_string()));
                }
            } else if let Some((guild, ch)) = self
                .channel_guild
                .get(cid)
                .and_then(|g| self.guilds.get(g))
                .and_then(|g| Some((g, g.channels.get(cid)?)))
            {
                if ch.last_message_id > 0 {
                    out.push((ch.id.clone(), ch.last_message_id.to_string()));
                }
                // Threads des Kanals gleich mit
                for t in guild.channels.values().filter(|t| t.parent_id.as_deref() == Some(cid) && t.thread.is_some()) {
                    let (unread, mentions) = self.channel_unread(guild, t);
                    if (unread || mentions > 0) && t.last_message_id > 0 {
                        out.push((t.id.clone(), t.last_message_id.to_string()));
                    }
                }
            }
        }
        out.sort();
        out
    }

    /// Nach erfolgreichem Ack: lokal als gelesen markieren.
    pub fn mark_all_read(&mut self, targets: &[(String, String)]) -> Vec<Change> {
        let mut changes = Vec::new();
        let mut guilds: Vec<String> = Vec::new();
        for (cid, mid) in targets {
            if let Some(u) = self.mark_read(cid, mid, 0) {
                if let Some(g) = &u.guild_id {
                    if !guilds.contains(g) {
                        guilds.push(g.clone());
                    }
                }
                changes.push(Change::Unread(u));
            }
        }
        changes.push(Change::Structure);
        changes.extend(guilds.into_iter().map(Change::Channels));
        changes
    }

    /// Bekanntes Mitglied (z. B. aus einem Profil) speichern.
    pub fn store_guild_member(&mut self, guild_id: &str, user_id: &str, member: &Value) {
        if member.is_object() && self.guilds.contains_key(guild_id) {
            let mut m = member.clone();
            m["user_id"] = json!(user_id);
            self.store_member(guild_id, &m);
        }
    }

    pub fn is_member_known(&self, guild_id: &str, user_id: &str) -> bool {
        self.member(guild_id, user_id).is_some()
    }

    /// Was man bei einem Mitglied als Moderator tun darf.
    pub fn moderation_view(&self, guild_id: &str, user_id: &str) -> ModerationView {
        let Some(guild) = self.guilds.get(guild_id) else { return ModerationView::default() };
        let me = self.me.id.as_str();
        let mine = self.guild_permissions(guild, me);
        let has = |bit: u64| mine & bit != 0;
        let my_top = self.top_position(guild, me);
        let is_self = user_id == me;
        let target_owner = guild.owner_id.as_deref() == Some(user_id);
        // Nur bei Mitgliedern unter der eigenen höchsten Rolle
        let above = !is_self && !target_owner && my_top > self.top_position(guild, user_id);
        let target_admin = self.guild_permissions(guild, user_id) & permissions::ADMINISTRATOR != 0;
        let member = self.member(guild_id, user_id);
        let assigned: &[String] = member.map(|m| m.roles.as_slice()).unwrap_or(&[]);
        let mut roles: Vec<&Role> = guild.roles.values().filter(|r| r.id != guild.id).collect();
        roles.sort_by_key(|r| (std::cmp::Reverse(r.position), snowflake_of(&r.id)));
        let can_roles = has(permissions::MANAGE_ROLES) && member.is_some();
        ModerationView {
            kick: has(permissions::KICK_MEMBERS) && above,
            ban: has(permissions::BAN_MEMBERS) && above,
            timeout: has(permissions::MODERATE_MEMBERS) && above && !target_admin,
            roles: can_roles,
            nick: member.is_some()
                && if is_self {
                    has(permissions::CHANGE_NICKNAME) || has(permissions::MANAGE_NICKNAMES)
                } else {
                    has(permissions::MANAGE_NICKNAMES) && above
                },
            timeout_until: member.and_then(|m| m.timeout_until.clone()),
            current_nick: member.and_then(|m| m.nick.clone()),
            role_list: roles
                .into_iter()
                .map(|r| RoleEdit {
                    id: r.id.clone(),
                    name: r.name.clone(),
                    color: (r.color != 0).then_some(r.color),
                    assigned: assigned.contains(&r.id),
                    editable: can_roles && !r.managed && r.position < my_top,
                })
                .collect(),
        }
    }

    /// Rolle lokal setzen (nach erfolgreichem PUT/DELETE, bis GUILD_MEMBER_UPDATE kommt).
    pub fn set_member_role(&mut self, guild_id: &str, user_id: &str, role_id: &str, add: bool) {
        if let Some(m) = self.members.get_mut(guild_id).and_then(|g| g.get_mut(user_id)) {
            m.roles.retain(|r| r != role_id);
            if add {
                m.roles.push(role_id.to_string());
            }
        }
    }

    /// Sticker-Sammlungen der Server für einen Kanal; der eigene Server zuerst.
    pub fn sticker_sets(&self, channel_id: &str) -> Vec<StickerSet> {
        let here = self.channel_guild.get(channel_id).cloned();
        let external = match &here {
            Some(gid) => self.guilds.get(gid).and_then(|g| Some((g, g.channels.get(channel_id)?))).is_some_and(|(g, c)| {
                let c = match &c.thread {
                    Some(_) => c.parent_id.as_ref().and_then(|p| g.channels.get(p)).unwrap_or(c),
                    None => c,
                };
                self.channel_permissions(g, c) & permissions::USE_EXTERNAL_STICKERS != 0
            }),
            None => true,
        };
        let mut order: Vec<&String> = self.guild_order.iter().collect();
        if let Some(h) = &here {
            order.retain(|g| *g != h);
            order.insert(0, h);
        }
        order
            .into_iter()
            .filter_map(|gid| self.guilds.get(gid))
            .filter(|g| !g.stickers.is_empty())
            .map(|g| {
                let own = here.as_deref() == Some(g.id.as_str());
                StickerSet {
                    guild_id: g.id.clone(),
                    guild_name: g.name.clone(),
                    guild_icon: g.icon.clone(),
                    stickers: g.stickers.clone(),
                    usable: own || (self.premium() && external),
                }
            })
            .collect()
    }

    /// Server-IDs in der Reihenfolge der Leiste (für Ordner-Änderungen).
    pub fn guild_ids(&self) -> Vec<String> {
        self.guild_order.clone()
    }

    /// Neue Ordner sofort übernehmen (USER_SETTINGS_UPDATE folgt).
    pub fn apply_folders(&mut self, body: &Value) {
        self.apply_guild_order(body);
    }

    pub fn channel_kind(&self, channel_id: &str) -> Option<u8> {
        if let Some(pc) = self.private_channels.get(channel_id) {
            return Some(pc.kind);
        }
        let gid = self.channel_guild.get(channel_id)?;
        self.guilds.get(gid)?.channels.get(channel_id).map(|c| c.kind)
    }

    pub fn is_group_owner(&self, channel_id: &str) -> bool {
        self.private_channels.get(channel_id).is_some_and(|pc| pc.owner_id.as_deref() == Some(self.me.id.as_str()))
    }
}

fn snowflake_of(id: &str) -> u64 {
    id.parse().unwrap_or(0)
}

/// IDs aus Erwähnungen im Text: `<@123>`/`<@!123>` (Nutzer) oder `<@&123>` (Rollen).
fn mention_ids(content: &str, roles: bool) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = content;
    while let Some(i) = rest.find("<@") {
        let mut after = &rest[i + 2..];
        let is_role = after.starts_with('&');
        if is_role || after.starts_with('!') {
            after = &after[1..];
        }
        let len = after.bytes().take_while(u8::is_ascii_digit).count();
        if is_role == roles && (1..=20).contains(&len) && after[len..].starts_with('>') {
            out.push(after[..len].to_string());
        }
        rest = &rest[i + 2..];
    }
    out.sort();
    out.dedup();
    out
}

fn mute_active(cfg: &Value) -> bool {
    match cfg["end_time"].as_str() {
        None => true,
        Some(t) => snowflake::parse_iso8601_ms(t)
            .map(|end| end > snowflake::now_ms())
            .unwrap_or(true),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ME: &str = "100";

    #[test]
    fn finds_mentions_in_text() {
        let text = "Hallo <@200> und <@!300>, Rolle <@&50>, kaputt <@abc> <@&> <@4";
        assert_eq!(mention_ids(text, false), vec!["200".to_string(), "300".to_string()]);
        assert_eq!(mention_ids(text, true), vec!["50".to_string()]);
        assert!(mention_ids("ohne", false).is_empty());
    }

    /// READY im neueren Format (properties, merged_members, dedupe, versioniert).
    fn ready_new() -> Value {
        json!({
            "v": 9,
            "user": {"id": ME, "username": "ich", "global_name": "Ich Selbst", "avatar": null, "discriminator": "0"},
            "session_id": "abc",
            "users": [{"id": "200", "username": "freundin", "global_name": "Freundin", "avatar": "a1", "discriminator": "0"}],
            "guilds": [{
                "id": "1", "joined_at": "2020-01-01T00:00:00+00:00",
                "properties": {"id": "1", "name": "Rust-Treff", "icon": "ic", "owner_id": "999"},
                "roles": [
                    {"id": "1", "name": "@everyone", "permissions": (1u64 << 10 | 1u64 << 11).to_string(), "position": 0, "color": 0},
                    {"id": "50", "name": "Mods", "permissions": "0", "position": 5, "color": 16711680}
                ],
                "channels": [
                    {"id": "10", "type": 4, "name": "Allgemein", "position": 0},
                    {"id": "11", "type": 0, "name": "chat", "position": 0, "parent_id": "10", "last_message_id": "5000"},
                    {"id": "12", "type": 2, "name": "Sprache", "position": 1, "parent_id": "10"},
                    {"id": "13", "type": 0, "name": "mods-only", "position": 2, "parent_id": "10",
                     "permission_overwrites": [
                        {"id": "1", "type": 0, "allow": "0", "deny": (1u64 << 10).to_string()},
                        {"id": "50", "type": 0, "allow": (1u64 << 10).to_string(), "deny": "0"}
                     ]},
                    {"id": "14", "type": 0, "name": "regeln", "position": -1, "last_message_id": "10"}
                ]
            }],
            "merged_members": [[{"user_id": ME, "roles": [], "nick": "Nicki"}]],
            "private_channels": [
                {"id": "300", "type": 1, "recipient_ids": ["200"], "last_message_id": "7000"}
            ],
            "read_state": {"version": 1, "partial": false, "entries": [
                {"id": "11", "last_message_id": "4000", "mention_count": 2},
                {"id": "300", "last_message_id": "7000", "mention_count": 0},
                {"id": "77", "read_state_type": 1, "badge_count": 3}
            ]},
            "user_guild_settings": {"version": 1, "partial": false, "entries": []}
        })
    }

    #[test]
    fn read_marker_unread_requests_and_rules() {
        let mut s = Session::from_ready(&ready_new()).unwrap();
        // Kanal 11: gelesen bis 4000, neueste 5000 → Linie nach 4000
        assert_eq!(s.read_marker("11").as_deref(), Some("4000"));
        // Direktnachricht 300 ist gelesen → keine Linie
        assert_eq!(s.read_marker("300"), None);

        // Als ungelesen markieren darf den Lesestand zurücksetzen
        let change = s.mark_unread("11", "3500", 1).expect("Änderung");
        assert!(change.unread && change.mentions == 1);
        assert_eq!(s.read_marker("11").as_deref(), Some("3500"));
        // Ein normales Ack mit älterer ID ändert nichts, ein manuelles schon
        s.apply("MESSAGE_ACK", &json!({"channel_id": "11", "message_id": "2000", "mention_count": 0}));
        assert_eq!(s.read_marker("11").as_deref(), Some("3500"));
        s.apply("MESSAGE_ACK", &json!({"channel_id": "11", "message_id": "3000", "manual": true, "mention_count": 0}));
        assert_eq!(s.read_marker("11").as_deref(), Some("3000"));
        s.apply("MESSAGE_ACK", &json!({"channel_id": "11", "message_id": "5000", "mention_count": 0}));
        assert_eq!(s.read_marker("11"), None, "gelesen");

        // Nachrichtenanfrage: stumm, zählt nicht zu „Direktnachrichten ungelesen“
        s.apply("CHANNEL_CREATE", &json!({"id": "302", "type": 1, "last_message_id": "8000", "is_message_request": true, "is_spam": false,
            "recipients": [{"id": "500", "username": "fremd", "avatar": null, "discriminator": "0"}]}));
        assert!(s.is_message_request("302"));
        let msg = json!({"id": "8100", "channel_id": "302", "content": "Hallo?", "author": {"id": "500", "username": "fremd"}});
        let (unread, notify) = s.on_message_create(&msg);
        assert!(unread.is_some_and(|u| u.unread && !u.guild_unread), "Anfragen zählen nicht mit");
        assert!(notify.is_none_or(|n| n.muted), "Anfragen melden sich nicht");
        // Updates ohne das Feld behalten die Anfrage
        s.apply("CHANNEL_UPDATE", &json!({"id": "302", "type": 1, "recipients": [{"id": "500", "username": "fremd"}]}));
        assert!(s.snapshot().dms.iter().any(|d| d.id == "302" && d.request));
        assert!(s.accept_request("302") && !s.is_message_request("302"));
        assert!(!s.accept_request("302"), "nur einmal");
        assert!(s.remove_private_channel("302") && !s.has_private_channel("302"));

        // Serverregeln offen: lesen ja, schreiben nein
        assert!(s.guild_channel_view("11").unwrap().can_send);
        s.apply("GUILD_MEMBER_UPDATE", &json!({"guild_id": "1", "user": {"id": ME, "username": "ich"}, "roles": [], "pending": true}));
        assert!(s.is_pending("1"));
        assert!(s.snapshot().guilds.iter().any(|g| g.id == "1" && g.pending));
        let view = s.guild_channel_view("11").unwrap();
        assert!(!view.can_send && !view.can_react && !view.can_attach);
        assert!(s.clear_pending("1") && !s.clear_pending("1"));
        assert!(s.guild_channel_view("11").unwrap().can_send);
    }

    #[test]
    fn apps_commands_place_roles_and_ephemeral() {
        let mut ready = ready_new();
        ready["users"].as_array_mut().unwrap().push(json!({"id": "400", "username": "wetterbot", "bot": true, "avatar": null, "discriminator": "0"}));
        ready["private_channels"].as_array_mut().unwrap().push(json!({"id": "301", "type": 1, "recipient_ids": ["400"], "last_message_id": "10"}));
        let mut s = Session::from_ready(&ready).unwrap();
        assert_eq!(s.gateway_session(), Some("abc"));

        match s.command_place("11") {
            Some(CommandPlace::Guild { guild_id, perms }) => {
                assert_eq!(guild_id, "1");
                assert_eq!(perms & permissions::USE_APPLICATION_COMMANDS, 0);
            }
            other => panic!("Server erwartet, war {other:?}"),
        }
        assert_eq!(s.command_place("13"), None, "unsichtbarer Kanal");
        assert_eq!(s.command_place("300"), Some(CommandPlace::Private));
        assert_eq!(s.command_place("301"), Some(CommandPlace::BotDm));
        assert!(!s.guild_channel_view("11").unwrap().can_use_commands);

        let roles = s.guild_roles("1");
        assert_eq!(roles.len(), 1, "ohne @everyone");
        assert_eq!((roles[0].name.as_str(), roles[0].color), ("Mods", Some(16711680)));

        // Nur für mich sichtbare Antwort: weder ungelesen noch Mitteilung
        let ephemeral = json!({"id": "9000", "channel_id": "301", "flags": 64, "content": "geheim",
            "author": {"id": "400", "username": "wetterbot", "bot": true}});
        let (unread, notify) = s.on_message_create(&ephemeral);
        assert!(unread.is_none() && notify.is_none());
        assert!(!s.snapshot().dms.iter().any(|d| d.id == "301" && d.unread));

        let mut with_perm = ready_new();
        with_perm["guilds"][0]["roles"][0]["permissions"] = json!((1u64 << 10 | 1u64 << 11 | 1u64 << 31).to_string());
        let s = Session::from_ready(&with_perm).unwrap();
        assert!(s.guild_channel_view("11").unwrap().can_use_commands);
    }

    #[test]
    fn threads_permissions_sidebar_and_sync() {
        let mut ready = ready_new();
        let threads_perm = (1u64 << 10 | 1u64 << 11 | 1u64 << 38).to_string();
        ready["guilds"][0]["roles"][0]["permissions"] = json!(threads_perm);
        ready["guilds"][0]["threads"] = json!([
            {"id": "20", "type": 11, "name": "Mein Thread", "parent_id": "11", "last_message_id": "6000", "owner_id": ME,
             "thread_metadata": {"archived": false, "locked": false}, "member": {"join_timestamp": "2026-01-01T00:00:00+00:00"}},
            {"id": "21", "type": 11, "name": "Fremder Thread", "parent_id": "11", "last_message_id": "6000", "thread_metadata": {"archived": false}},
            {"id": "22", "type": 12, "name": "Privat", "parent_id": "11", "thread_metadata": {"archived": false}},
            {"id": "23", "type": 11, "name": "Gesperrt", "parent_id": "11", "thread_metadata": {"locked": true}, "member": {}},
            {"id": "24", "type": 11, "name": "Im versteckten Kanal", "parent_id": "13", "thread_metadata": {}, "member": {}}
        ]);
        ready["read_state"]["entries"].as_array_mut().expect("Lesestatus").push(json!({"id": "20", "last_message_id": "5000", "mention_count": 0}));
        let mut s = Session::from_ready(&ready).expect("READY");
        let list = s.guild_channels("1");
        let names: Vec<&str> = list.iter().map(|c| c.name.as_str()).collect();
        // Threads direkt hinter ihrem Kanal; privat/versteckt fehlen
        let pos = names.iter().position(|n| *n == "chat").expect("chat");
        assert_eq!(&names[pos + 1..pos + 4], ["Mein Thread", "Fremder Thread", "Gesperrt"]);
        assert!(!names.contains(&"Privat") && !names.contains(&"Im versteckten Kanal"));

        let mine = s.guild_channel_view("20").expect("Thread");
        let t = mine.thread.as_ref().expect("Thread-Daten");
        assert!(t.joined && mine.can_send && !mine.can_create_threads);
        // Ungelesen nur für Threads, denen du folgst
        assert!(mine.unread);
        assert!(!s.guild_channel_view("21").expect("fremd").unread);
        assert!(!s.guild_channel_view("23").expect("gesperrt").can_send);
        assert!(s.guild_channel_view("22").is_none());

        // THREAD_LIST_SYNC für #chat: 21 fällt weg (nicht dabei, nicht beigetreten), 25 kommt
        s.apply("THREAD_LIST_SYNC", &json!({"guild_id": "1", "channel_ids": ["11"], "threads": [
            {"id": "25", "type": 11, "name": "Neu", "parent_id": "11", "guild_id": "1", "thread_metadata": {}}
        ], "members": [{"id": "25", "user_id": ME}]}));
        assert!(s.guild_channel_view("21").is_none());
        assert!(s.guild_channel_view("20").is_some(), "eigener Thread bleibt");
        assert!(s.guild_channel_view("25").and_then(|c| c.thread).is_some_and(|t| t.joined));

        // THREAD_UPDATE ohne member: Mitgliedschaft bleibt, Archiv-Status kommt an
        s.apply("THREAD_UPDATE", &json!({"id": "20", "type": 11, "guild_id": "1", "name": "Umbenannt", "parent_id": "11", "thread_metadata": {"archived": true}}));
        let v = s.guild_channel_view("20").expect("Thread");
        assert_eq!(v.name, "Umbenannt");
        assert!(v.thread.as_ref().is_some_and(|t| t.archived && t.joined));

        // Verlassen über THREAD_MEMBERS_UPDATE
        s.apply("THREAD_MEMBERS_UPDATE", &json!({"id": "25", "guild_id": "1", "member_count": 0, "removed_member_ids": [ME]}));
        assert!(s.guild_channel_view("25").and_then(|c| c.thread).is_some_and(|t| !t.joined && t.member_count == 0));
        // Wieder beitreten (THREAD_MEMBER_UPDATE)
        s.apply("THREAD_MEMBER_UPDATE", &json!({"id": "25", "guild_id": "1", "user_id": ME, "join_timestamp": "2026-01-01T00:00:00+00:00"}));
        assert!(s.guild_channel_view("25").and_then(|c| c.thread).is_some_and(|t| t.joined));
        // In einen privaten Thread geholt: Discord schickt THREAD_CREATE mit member
        s.apply("THREAD_CREATE", &json!({"id": "26", "type": 12, "guild_id": "1", "name": "Geheim", "parent_id": "11",
            "thread_metadata": {}, "member": {"join_timestamp": "2026-01-01T00:00:00+00:00"}}));
        assert!(s.guild_channel_view("26").is_some());
        // Neue Nachricht zählt mit
        s.on_message_create(&json!({"id": "9000", "channel_id": "26", "guild_id": "1", "author": {"id": "999"}, "content": "hi"}));
        assert_eq!(s.guild_channel_view("26").and_then(|c| c.thread).map(|t| t.message_count), Some(1));

        s.apply("THREAD_DELETE", &json!({"id": "26", "guild_id": "1", "parent_id": "11", "type": 12}));
        assert!(s.guild_channel_view("26").is_none() && !s.is_known_channel("26"));
    }

    #[test]
    fn forum_tags_and_posting_right() {
        let mut ready = ready_new();
        ready["guilds"][0]["channels"].as_array_mut().expect("Kanäle").push(json!({
            "id": "15", "type": 15, "name": "hilfe-forum", "position": 3, "parent_id": "10",
            "available_tags": [{"id": "100", "name": "Frage", "emoji_name": "❓"}]
        }));
        let s = Session::from_ready(&ready).expect("READY");
        let forum = s.guild_channel_view("15").expect("Forum");
        assert_eq!(forum.tags.len(), 1);
        assert!(forum.can_create_threads, "@everyone darf schreiben → Beiträge erstellen");
        assert!(!forum.can_send, "ins Forum selbst schreibt man nicht");
        let json = serde_json::to_value(&forum).expect("JSON");
        assert!(json.get("thread").is_none() && json["tags"][0]["emoji"] == "❓");
    }

    #[test]
    fn member_list_view_and_presence() {
        let mut s = Session::from_ready(&ready_new()).expect("READY");
        assert!(!s.open_member_list("1", "13"), "versteckter Kanal");
        assert!(!s.open_member_list("1", "999"), "unbekannter Kanal");
        assert!(s.open_member_list("1", "11"));
        let view = s.member_list_view().expect("Liste");
        assert!(!view.ready && view.rows.is_empty());

        let changes = s.apply("GUILD_MEMBER_LIST_UPDATE", &json!({
            "guild_id": "1", "id": "everyone", "member_count": 2, "online_count": 2,
            "groups": [{"id": "50", "count": 1}, {"id": "online", "count": 1}],
            "ops": [{"op": "SYNC", "range": [0, 99], "items": [
                {"group": {"id": "50", "count": 1}},
                {"member": {"user": {"id": "999", "username": "chefin", "global_name": "Chefin", "avatar": "av"}, "roles": ["50"], "nick": null,
                    "presence": {"status": "dnd", "activities": [{"type": 0, "name": "Factorio"}]}}},
                {"group": {"id": "online", "count": 1}},
                {"member": {"user": {"id": "201", "username": "bot", "bot": true}, "roles": [], "nick": "Helferlein", "presence": {"status": "online"}}}
            ]}]
        }));
        assert!(matches!(changes[..], [Change::MemberList]));
        let view = s.member_list_view().expect("Liste");
        assert!(view.ready);
        assert_eq!((view.total, view.rows.len()), (4, 4));
        let g = view.rows[0].group.as_ref().expect("Gruppe");
        assert_eq!((g.id.as_str(), g.name.as_deref(), g.count), ("50", Some("Mods"), 1));
        let boss = view.rows[1].member.as_ref().expect("Mitglied");
        assert_eq!((boss.name.as_str(), boss.color, boss.owner, boss.status.as_str()), ("Chefin", Some(16711680), true, "dnd"));
        assert_eq!(boss.activity.as_ref().map(|a| a.name.as_str()), Some("Factorio"));
        assert_eq!(view.rows[2].group.as_ref().and_then(|g| g.name.clone()), None);
        let bot = view.rows[3].member.as_ref().expect("Bot");
        assert_eq!((bot.name.as_str(), bot.bot, bot.owner), ("Helferlein", true, false));

        // Status eines Mitglieds der Liste ändert sich
        let changes = s.apply("PRESENCE_UPDATE", &json!({"guild_id": "1", "user": {"id": "201"}, "status": "idle", "activities": []}));
        assert!(changes.iter().any(|c| matches!(c, Change::MemberList)));
        assert_eq!(s.member_list_view().expect("Liste").rows[3].member.as_ref().map(|m| m.status.clone()).as_deref(), Some("idle"));
        // Wer nicht in der Liste steht, löst nichts aus
        assert!(s.apply("PRESENCE_UPDATE", &json!({"guild_id": "1", "user": {"id": "777"}, "status": "online"})).is_empty());

        // Gleicher Kanal: Liste bleibt; anderer Server-Event: ignoriert
        assert!(s.open_member_list("1", "11"));
        assert_eq!(s.member_list_view().expect("Liste").rows.len(), 4);
        assert!(s.apply("GUILD_MEMBER_LIST_UPDATE", &json!({"guild_id": "2", "id": "everyone", "ops": [{"op": "DELETE", "index": 0}]})).is_empty());
        assert_eq!(s.close_member_list().as_deref(), Some("1"));
        assert!(s.member_list_view().is_none());
    }

    #[test]
    fn friend_presence_already_in_ready() {
        // Ohne PRIORITIZED_READY_PAYLOAD steht der Status schon in READY (merged_presences)
        let mut ready = ready_new();
        ready["relationships"] = json!([
            {"user_id": "200", "type": 1, "nickname": null},
            {"id": "203", "type": 1, "user": {"id": "203", "username": "jonas", "global_name": "Jonas"}}
        ]);
        ready["merged_presences"] = json!({
            "friends": [{"user_id": "200", "status": "dnd", "activities": [{"type": 2, "name": "Spotify", "details": "Lied"}]}],
            "guilds": [[{"user_id": "203", "status": "online", "activities": []}]]
        });
        let s = Session::from_ready(&ready).expect("READY");
        let f = s.friends();
        let status: Vec<_> = f.iter().map(|x| (x.user.id.as_str(), x.status.as_str())).collect();
        assert!(status.contains(&("200", "dnd")) && status.contains(&("203", "online")), "{status:?}");
        assert_eq!(f.iter().find(|x| x.user.id == "200").and_then(|x| x.activity.as_ref()).map(|a| a.name.as_str()), Some("Spotify"));
    }

    #[test]
    fn friends_requests_and_presence() {
        let mut ready = ready_new();
        ready["relationships"] = json!([
            {"user_id": "200", "type": 1, "nickname": null, "since": "2026-01-01T00:00:00+00:00"},
            {"id": "201", "type": 3, "user": {"id": "201", "username": "kai", "global_name": null}},
            {"id": "202", "type": 5, "user": {"id": "202", "username": "vorschlag"}}
        ]);
        let mut s = Session::from_ready(&ready).expect("READY");
        let f = s.friends();
        assert_eq!(f.iter().map(|x| (x.user.username.as_str(), x.kind)).collect::<Vec<_>>(), [("freundin", 1), ("kai", 3)]);
        assert_eq!(f[0].status, "offline");

        let changes = s.apply("READY_SUPPLEMENTAL", &json!({"merged_presences": {"friends": [
            {"user_id": "200", "status": "idle", "activities": [{"type": 0, "name": "Factorio"}]}
        ]}, "guilds": [], "merged_members": []}));
        assert!(changes.iter().any(|c| matches!(c, Change::Friends)));
        assert_eq!(s.friends()[0].status, "idle");
        // Unveränderter Status oder Fremde: kein Update der Liste
        assert!(s.apply("PRESENCE_UPDATE", &json!({"user": {"id": "200"}, "status": "idle", "activities": [{"type": 0, "name": "Factorio"}]})).is_empty());
        assert!(s.apply("PRESENCE_UPDATE", &json!({"user": {"id": "999"}, "status": "online", "guild_id": "1"})).is_empty());

        s.apply("RELATIONSHIP_ADD", &json!({"id": "201", "type": 1, "user": {"id": "201", "username": "kai"}, "since": "2026-12-19T00:00:00+00:00"}));
        s.apply("RELATIONSHIP_UPDATE", &json!({"id": "201", "type": 1, "nickname": "Kaimann"}));
        let kai = s.friends().into_iter().find(|x| x.user.id == "201").expect("Kai");
        assert_eq!((kai.kind, kai.nickname.as_deref(), kai.since.as_deref()), (1, Some("Kaimann"), Some("2026-12-19T00:00:00+00:00")));
        assert!(matches!(s.apply("RELATIONSHIP_REMOVE", &json!({"id": "200", "type": 1}))[..], [Change::Friends]));
        assert_eq!(s.friends().len(), 1);
    }

    #[test]
    fn parses_new_ready_format() {
        let s = Session::from_ready(&ready_new()).expect("READY");
        let snap = s.snapshot();
        assert_eq!(snap.me.display_name(), "Ich Selbst");
        assert_eq!(snap.guilds.len(), 1);
        assert_eq!(snap.guilds[0].name, "Rust-Treff");
        assert!(snap.guilds[0].unread, "Kanal 11 hat neue Nachrichten");
        assert_eq!(snap.guilds[0].mentions, 2);

        assert_eq!(snap.dms.len(), 1);
        assert_eq!(snap.dms[0].name, "Freundin");
        assert!(!snap.dms[0].unread);

        let channels = s.guild_channels("1");
        let names: Vec<&str> = channels.iter().map(|c| c.name.as_str()).collect();
        // „regeln“ ohne Kategorie zuerst, „mods-only“ unsichtbar, Sprache nach Text
        assert_eq!(names, vec!["regeln", "Allgemein", "chat", "Sprache"]);
        assert!(channels[2].can_send);
        assert!(!channels[3].can_send, "Sprachkanal ist kein Textkanal");
    }

    #[test]
    fn emojis_members_roles_and_new_dms() {
        let mut ready = ready_new();
        ready["user"]["premium_type"] = json!(0);
        ready["guilds"][0]["emojis"] = json!([
            {"id": "900", "name": "ferris", "animated": false},
            {"id": "901", "name": "tanz", "animated": true, "available": false},
            {"id": "x"}
        ]);
        ready["merged_members"] = json!([[
            {"user_id": ME, "roles": ["50"], "nick": "Nicki"},
            {"user": {"id": "200", "username": "freundin", "global_name": "Freundin"}, "roles": []},
            {"user": {"id": "201", "username": "nina_k", "global_name": null}, "roles": [], "nick": "Nina"}
        ]]);
        let mut s = Session::from_ready(&ready).expect("READY");
        assert!(!s.premium());

        let sets = s.emoji_sets();
        assert_eq!(sets.len(), 1);
        assert_eq!(sets[0].guild_name, "Rust-Treff");
        let names: Vec<&str> = sets[0].emojis.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, vec!["ferris", "tanz"]);
        assert!(!sets[0].emojis[1].available);

        s.apply("GUILD_EMOJIS_UPDATE", &json!({"guild_id": "1", "emojis": [{"id": "902", "name": "neu"}]}));
        assert_eq!(s.emoji_sets()[0].emojis[0].name, "neu");

        let found: Vec<String> = s.find_members("1", "n", 10).into_iter().map(|m| m.username).collect();
        assert_eq!(found, vec!["ich".to_string(), "nina_k".to_string()], "Nicki vor Nina");
        assert_eq!(s.find_members("1", "FREUND", 10)[0].name, "Freundin");
        assert!(s.find_members("2", "a", 10).is_empty());

        let roles = s.role_views("1", &s.member_roles("1", ME));
        assert_eq!(roles.len(), 1);
        assert_eq!((roles[0].name.as_str(), roles[0].color), ("Mods", Some(16_711_680)));
        assert!(s.role_views("1", &["1".to_string()]).is_empty(), "@everyone wird nicht gezeigt");
        assert_eq!(s.guild_refs(&["1".into(), "404".into()]).len(), 1);

        let channels = s.guild_channels("1");
        assert!(channels.iter().all(|c| !c.can_pin), "ohne Recht kein Anheften");

        let id = s.add_private_channel(&json!({"id": "301", "type": 1, "recipients": [{"id": "201", "username": "nina_k"}]}));
        assert_eq!(id.as_deref(), Some("301"));
        assert!(s.snapshot().dms.iter().any(|d| d.id == "301"));

        s.apply("USER_UPDATE", &json!({"id": ME, "username": "ich", "premium_type": 2}));
        assert!(s.premium());
    }

    #[test]
    fn parses_legacy_ready_format() {
        let ready = json!({
            "user": {"id": ME, "username": "ich"},
            "guilds": [{
                "id": "1", "name": "Alt", "icon": null, "owner_id": ME,
                "roles": [{"id": "1", "permissions": 0, "position": 0}],
                "channels": [{"id": "11", "type": 0, "name": "chat", "position": 0}],
                "members": [{"user": {"id": ME, "username": "ich"}, "roles": []}]
            }],
            "private_channels": [{"id": "300", "type": 3, "name": null,
                "recipients": [{"id": "200", "username": "a"}, {"id": "201", "username": "b"}]}],
            "read_state": [],
            "user_guild_settings": [{"guild_id": "1", "muted": true, "mute_config": null, "channel_overrides": []}],
            "user_settings": {"guild_folders": [{"guild_ids": ["1"]}]}
        });
        let s = Session::from_ready(&ready).expect("READY");
        let snap = s.snapshot();
        assert_eq!(snap.guilds[0].name, "Alt");
        assert!(snap.guilds[0].muted);
        assert_eq!(snap.dms[0].name, "a, b");
        // Besitzer sieht alles, auch ohne Rechte in @everyone
        assert_eq!(s.guild_channels("1").len(), 1);
    }

    #[test]
    fn manage_views() {
        // Server 1: ich bin Moderator (Rolle 10, Position 5), Mara hat Rolle 11 (Position 2),
        // Kai ist Admin (Rolle 12, Position 9), Besitzerin ist 900.
        let ready = json!({
            "user": {"id": ME, "username": "ich"},
            "guilds": [{
                "id": "1", "name": "Eins", "owner_id": "900", "default_message_notifications": 1,
                "roles": [
                    {"id": "1", "permissions": "1025", "position": 0},
                    {"id": "10", "name": "Mod", "permissions": (1u64 << 1 | 1 << 2 | 1 << 40 | 1 << 28 | 1 << 27 | 1 << 4).to_string(), "position": 5},
                    {"id": "11", "name": "Mitglied", "permissions": "0", "position": 2},
                    {"id": "12", "name": "Admin", "permissions": "8", "position": 9},
                    {"id": "13", "name": "Bot", "permissions": "0", "position": 1, "managed": true}
                ],
                "channels": [
                    {"id": "20", "type": 0, "name": "allgemein", "position": 0, "last_message_id": "500"},
                    {"id": "21", "type": 2, "name": "Lounge", "position": 1},
                    {"id": "22", "type": 0, "name": "regeln", "position": 2, "last_message_id": "300"}
                ],
                "stickers": [{"id": "70", "name": "winken", "format_type": 1}],
                "members": [
                    {"user": {"id": ME, "username": "ich"}, "roles": ["10"]},
                    {"user": {"id": "201", "username": "mara"}, "roles": ["11"], "communication_disabled_until": "2999-01-01T00:00:00+00:00"},
                    {"user": {"id": "202", "username": "kai"}, "roles": ["12"]}
                ],
                "voice_states": [
                    {"user_id": "201", "channel_id": "21", "self_mute": true, "member": {"user": {"id": "201", "username": "mara"}, "roles": ["11"], "nick": "Mara", "communication_disabled_until": "2999-01-01T00:00:00+00:00"}}
                ]
            }],
            "private_channels": [{"id": "40", "type": 3, "owner_id": ME, "last_message_id": "600", "recipients": [{"id": "201", "username": "mara"}, {"id": "202", "username": "kai"}]}],
            "read_state": [{"id": "20", "last_message_id": "400", "mention_count": 2}, {"id": "22", "last_message_id": "300"}],
            "user_guild_settings": [{"guild_id": "1", "muted": false, "message_notifications": 0,
                "channel_overrides": [{"channel_id": "22", "muted": true, "mute_config": {"end_time": null, "selected_time_window": -1}, "message_notifications": 3}]}],
            "user_settings": {}
        });
        let mut s = Session::from_ready(&ready).expect("READY");
        let snap = s.snapshot();
        let g = &snap.guilds[0];
        assert!(!g.owner && g.can.kick && g.can.ban && g.can.moderate && g.can.manage_channels && !g.can.manage_guild);
        assert!(g.can.invite, "@everyone darf einladen (Bit 0)");
        assert!(snap.dms[0].owner);

        // Sprachkanal: Mara mit Spitzname, stumm
        let chans = s.guild_channels("1");
        let lounge = chans.iter().find(|c| c.id == "21").expect("Lounge");
        assert_eq!(lounge.voice.len(), 1);
        assert_eq!((lounge.voice[0].name.as_str(), lounge.voice[0].muted), ("Mara", true));
        assert!(lounge.can_manage && lounge.can_invite);
        let changes = s.apply("VOICE_STATE_UPDATE", &json!({"guild_id": "1", "user_id": "201", "channel_id": null}));
        assert!(matches!(changes[..], [Change::Channels(ref g)] if g == "1"));
        assert!(s.guild_channels("1").iter().all(|c| c.voice.is_empty()));
        assert!(s.apply("VOICE_STATE_UPDATE", &json!({"guild_id": "1", "user_id": "201", "channel_id": null})).is_empty());

        // Benachrichtigungen
        let n = s.notify_view("1");
        assert_eq!((n.level, n.muted), (0, false));
        assert_eq!(n.channels["22"], ChannelNotify { muted: true, mute_end: None, level: 3, flags: 0 });
        // Antwort auf PATCH (Overrides als Objekt) wird übernommen
        s.apply_notify_settings(&json!({"guild_id": "1", "muted": true, "mute_config": {"end_time": "2999-01-01T00:00:00Z"},
            "channel_overrides": {"20": {"muted": false, "message_notifications": 1}}}));
        let n = s.notify_view("1");
        assert!(n.muted && n.mute_end.as_deref() == Some("2999-01-01T00:00:00Z"));
        assert_eq!(n.channels["20"].level, 1);
        assert_eq!(s.notify_view("@me").level, 0);

        // Favoriten: Andere Kennzeichen (hier 1 << 14) bleiben beim Anheften und Lösen erhalten
        let flags = |v: &Value, id: &str| v["channel_overrides"][id]["flags"].as_u64().expect("Kennzeichen");
        assert_eq!(flags(&s.favorite_body("1", "20", true), "20"), 0b11 << 11);
        assert_eq!(flags(&s.favorite_body("@me", "40", true), "40"), 1 << 11);
        let entry = |id: &str, flags: u64| json!({"channel_id": id, "muted": false, "message_notifications": 3, "flags": flags});
        let changes = s.apply_notify_settings(&json!({"guild_id": "1", "channel_overrides": [entry("20", 0b1011 << 11)]}));
        assert!(changes.iter().any(|c| matches!(c, Change::Channels(g) if g == "1")));
        s.apply_notify_settings(&json!({"guild_id": null, "channel_overrides": [entry("40", 1 << 11)]}));
        assert!(s.guild_channels("1").iter().all(|c| c.favorite == (c.id == "20")));
        assert!(s.snapshot().dms.iter().all(|d| d.favorite == (d.id == "40")));
        assert!(s.switch_index().iter().any(|c| c.id == "20" && c.favorite));
        assert_eq!(flags(&s.favorite_body("1", "20", false), "20"), 0b1010 << 11);

        // Gelesen markieren: nur Kanal 20 ist ungelesen
        let targets = s.ack_targets(Some("1"), None);
        assert_eq!(targets, [("20".to_string(), "500".to_string())]);
        assert_eq!(s.ack_targets(None, Some("40")), [("40".to_string(), "600".to_string())]);
        s.mark_all_read(&targets);
        assert!(s.ack_targets(Some("1"), None).is_empty());

        // Moderation
        let mara = s.moderation_view("1", "201");
        assert!(mara.kick && mara.ban && mara.timeout && mara.roles && mara.nick);
        assert_eq!(mara.timeout_until.as_deref(), Some("2999-01-01T00:00:00+00:00"));
        let editable: Vec<(&str, bool)> = mara.role_list.iter().map(|r| (r.id.as_str(), r.editable)).collect();
        assert_eq!(editable, [("12", false), ("10", false), ("11", true), ("13", false)]);
        let kai = s.moderation_view("1", "202");
        assert!(!kai.kick && !kai.ban && !kai.timeout && !kai.nick);
        let owner = s.moderation_view("1", "900");
        assert!(!owner.kick && !owner.roles, "Besitzerin unbekannt und unantastbar");
        let me = s.moderation_view("1", ME);
        assert!(!me.kick && me.nick);
        s.set_member_role("1", "201", "11", false);
        assert!(!s.moderation_view("1", "201").role_list.iter().any(|r| r.assigned));

        // Sticker: eigener Server benutzbar, im DM nur mit Nitro
        assert!(s.sticker_sets("20")[0].usable);
        assert!(!s.sticker_sets("40")[0].usable);
        s.account.premium_type = 2;
        assert!(s.sticker_sets("40")[0].usable);
        assert_eq!(s.invite_channel("1", Some("21")).as_deref(), Some("21"));
        assert_eq!(s.invite_channel("1", None).as_deref(), Some("20"));

        // Gruppen: Mitglied kommt hinzu
        s.apply("CHANNEL_RECIPIENT_REMOVE", &json!({"channel_id": "40", "user": {"id": "202", "username": "kai"}}));
        assert_eq!(s.snapshot().dms[0].recipients.len(), 1);
    }

    #[test]
    fn guild_folders_in_snapshot_and_updates() {
        let guild = |id: &str, name: &str| {
            json!({"id": id, "name": name, "icon": null, "owner_id": ME, "roles": [{"id": id, "permissions": 0, "position": 0}],
                "channels": [], "members": [{"user": {"id": ME, "username": "ich"}, "roles": []}]})
        };
        let ready = json!({
            "user": {"id": ME, "username": "ich"},
            "guilds": [guild("1", "Eins"), guild("2", "Zwei"), guild("3", "Drei"), guild("4", "Vier")],
            "private_channels": [], "read_state": [], "user_guild_settings": [],
            "user_settings": {"guild_folders": [
                {"id": null, "name": null, "color": null, "guild_ids": ["3"]},
                {"id": 2_147_483_647u64, "name": " Spiele ", "color": 0x00ff_8800, "guild_ids": ["1", "9", "2"]}
            ]}
        });
        let mut s = Session::from_ready(&ready).expect("READY");
        let snap = s.snapshot();
        // Neuer Server ohne Eintrag oben, dann wie in den Ordnern
        assert_eq!(snap.guilds.iter().map(|g| g.id.as_str()).collect::<Vec<_>>(), ["4", "3", "1", "2"]);
        assert_eq!(snap.folders, [FolderView { id: "2147483647".into(), name: Some("Spiele".into()), color: Some(0xff8800), guild_ids: vec!["1".into(), "2".into()] }]);

        // Ordner im offiziellen Client geändert: zwei Server ohne Namen und Farbe
        let changes = s.apply("USER_SETTINGS_UPDATE", &json!({"guild_folders": [
            {"id": 5, "guild_ids": ["4", "3"]}, {"id": null, "guild_ids": ["1"]}, {"id": null, "guild_ids": ["2"]}
        ]}));
        assert!(changes.iter().any(|c| matches!(c, Change::Structure)));
        let snap = s.snapshot();
        assert_eq!(snap.guilds.iter().map(|g| g.id.as_str()).collect::<Vec<_>>(), ["4", "3", "1", "2"]);
        assert_eq!(snap.folders.len(), 1);
        assert_eq!((snap.folders[0].name.clone(), snap.folders[0].color), (None, None));
        // Andere Einstellungen ändern die Leiste nicht – der Status ist nur eine Präsenz-Änderung
        let changes = s.apply("USER_SETTINGS_UPDATE", &json!({"status": "idle"}));
        assert!(matches!(changes.as_slice(), [Change::Presence]));
        assert_eq!(s.settings_status(), Some("idle"));
        assert!(s.apply("USER_SETTINGS_UPDATE", &json!({"status": "idle"})).is_empty());
        assert!(s.apply("USER_SETTINGS_UPDATE", &json!({"theme": "dark"})).is_empty());
        assert_eq!(s.afk_timeout(), None);
        assert!(s.apply("USER_SETTINGS_UPDATE", &json!({"afk_timeout": 120})).is_empty());
        assert_eq!(s.afk_timeout(), Some(120));
        // Server verlassen: verschwindet auch aus dem Ordner
        s.apply("GUILD_DELETE", &json!({"id": "3"}));
        assert_eq!(s.snapshot().folders[0].guild_ids, ["4"]);
    }

    #[test]
    fn message_create_updates_unread_and_mentions() {
        let mut s = Session::from_ready(&ready_new()).unwrap();
        // Kanal 14 war gelesen (vor Beitritt), neue Nachricht mit Erwähnung
        let mut msg = json!({
            "id": "9000", "channel_id": "14", "guild_id": "1", "content": "hallo <@100>",
            "author": {"id": "200", "username": "freundin", "global_name": "Freundin"},
            "member": {"nick": "Freundi", "roles": ["50"]},
            "mentions": [{"id": ME, "username": "ich"}], "mention_roles": [], "mention_everyone": false
        });
        let missing = s.decorate_message(&mut msg);
        assert!(missing.is_empty());
        assert_eq!(msg["rf_name"], "Freundi");
        assert_eq!(msg["rf_color"], 16711680);
        assert_eq!(msg["rf_mentions_me"], true);
        assert_eq!(msg["rf_mention_names"][ME], "Nicki");

        let (change, notify) = s.on_message_create(&msg);
        let change = change.unwrap();
        assert!(change.unread);
        assert_eq!(change.mentions, 1);
        assert_eq!(change.guild_mentions, 3);
        let notify = notify.unwrap();
        assert_eq!(notify.title(), "Freundi (#regeln, Rust-Treff)");
        assert_eq!(notify.body, "hallo @Nicki");
        assert!(!notify.muted && notify.mention);
        assert_eq!(s.attention(), 3);

        let change = s.mark_read("14", "9000", 0).unwrap();
        assert!(!change.unread);
        assert_eq!(change.mentions, 0);
    }

    #[test]
    fn own_member_role_reveals_channel() {
        let mut s = Session::from_ready(&ready_new()).unwrap();
        let changes = s.apply("GUILD_MEMBER_UPDATE", &json!({
            "guild_id": "1", "user": {"id": ME, "username": "ich"}, "roles": ["50"], "nick": null
        }));
        assert!(changes.iter().any(|c| matches!(c, Change::Channels(g) if g == "1")));
        assert!(s.guild_channels("1").iter().any(|c| c.name == "mods-only"));
    }

    #[test]
    fn missing_members_are_requested_once() {
        let mut s = Session::from_ready(&ready_new()).unwrap();
        let mut msg = json!({"id": "9001", "channel_id": "11",
            "author": {"id": "555", "username": "neu"}, "mentions": [], "mention_roles": []});
        let missing = s.decorate_message(&mut msg);
        assert_eq!(missing, vec!["555".to_string()]);
        assert_eq!(msg["rf_name"], "neu");
        assert_eq!(s.take_member_requests("1", missing.clone()), vec!["555".to_string()]);
        assert!(s.take_member_requests("1", missing).is_empty());
    }

    #[test]
    fn dm_from_unknown_channel_is_created() {
        let mut s = Session::from_ready(&ready_new()).unwrap();
        let msg = json!({"id": "9100", "channel_id": "301", "content": "hi",
            "author": {"id": "201", "username": "neuling"}, "mentions": []});
        let (change, notify) = s.on_message_create(&msg);
        assert!(change.unwrap().unread);
        assert_eq!(notify.unwrap().title(), "neuling");
        assert_eq!(s.snapshot().dms[0].name, "neuling");
    }

    #[test]
    fn custom_status_from_ready_and_updates() {
        let mut s = Session::from_ready(&json!({
            "user": {"id": "1", "username": "ich"},
            "guilds": [],
            "user_settings": {"status": "dnd", "custom_status": {"text": "Lerne Rust", "emoji_name": "🦀", "expires_at": null}}
        }))
        .expect("ready");
        let now = snowflake::now_ms();
        assert_eq!(s.settings_status(), Some("dnd"));
        assert_eq!(s.snapshot().custom_status.and_then(|c| c.text).as_deref(), Some("Lerne Rust"));
        let acts = s.presence_activities(now);
        assert_eq!(acts[0]["type"], 4);
        assert_eq!(acts[0]["state"], "Lerne Rust");
        assert_eq!(acts[0]["emoji"]["name"], "🦀");
        // Abgelaufen: nicht mehr im Snapshot und nicht mehr in der Präsenz
        let changes = s.apply("USER_SETTINGS_UPDATE", &json!({"custom_status": {"text": "Weg", "expires_at": "2001-01-01T00:00:00+00:00"}}));
        assert!(matches!(changes.as_slice(), [Change::Presence]));
        assert!(s.snapshot().custom_status.is_none());
        assert_eq!(s.presence_activities(now), json!([]));
        assert!(s.expire_custom_status(now) && !s.expire_custom_status(now));
        // Gelöscht im anderen Client
        s.set_custom_status(CustomStatus::from_settings(&json!({"text": "Hallo"})));
        assert!(matches!(s.apply("USER_SETTINGS_UPDATE", &json!({"custom_status": null})).as_slice(), [Change::Presence]));
        assert!(s.custom_status(now).is_none());
    }

    #[test]
    fn switch_index_lists_openable_channels() {
        let s = Session::from_ready(&ready_new()).expect("ready");
        let index = s.switch_index();
        let ids: Vec<&str> = index.iter().map(|c| c.id.as_str()).collect();
        // Text und Sprache ja, Kategorie nein, versteckter Kanal nein
        assert_eq!(ids, ["14", "11", "12"]);
        let chat = index.iter().find(|c| c.id == "11").expect("chat");
        assert_eq!(chat.parent.as_deref(), Some("Allgemein"));
        assert_eq!(chat.guild_id, "1");
        assert!(chat.unread && chat.mentions == 2);
        assert!(index.iter().find(|c| c.id == "14").is_some_and(|c| c.parent.is_none()));
    }
}
