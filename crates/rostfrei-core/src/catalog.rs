//! Katalog der Anfragen für Serververwaltung und Konto.
//!
//! Jede Zeile beschreibt eine Anfrage an Discord: Name, Weg, Felder und erlaubte
//! Werte. Die Oberfläche nennt nur den Namen und die Werte. Was hier nicht steht –
//! ein anderer Weg, ein unbekanntes Feld, ein unzulässiger Wert – geht nie hinaus.

use base64::Engine as _;
use reqwest::Method;
use serde::Deserialize;
use serde_json::{Map, Value};

use crate::error::{Error, Result};
use crate::i18n::{tr, trf};
use crate::manage::{audit_reason, check_image_data_url, valid_invite_code};
use crate::snowflake;
use crate::util::encode_path_segment;

/// Größte Klangdatei fürs Soundboard (Discord: 512 KiB) und größter Sticker (512 KiB).
const MAX_SOUND: usize = 512 * 1024;
const MAX_STICKER: usize = 512 * 1024;

/// Was ein Feld enthalten darf.
#[derive(Debug, Clone, Copy)]
enum Rule {
    /// Text mit mindestens und höchstens so vielen Zeichen (ohne Ränder)
    Text(usize, usize),
    /// Höchstens so viele Zeichen; leer oder `null` löscht den Wert
    TextOrNull(usize),
    /// Bild als data:-URL
    Image,
    ImageOrNull,
    /// Klang als data:-URL
    Sound,
    Id,
    IdOrNull,
    /// Höchstens so viele IDs
    Ids(usize),
    Int(i64, i64),
    IntOrNull(i64, i64),
    OneOf(&'static [i64]),
    /// Zahlen aus einem Bereich, höchstens so viele
    Ints(i64, i64, usize),
    Bool,
    /// Zwischen 0 und 1
    Share,
    /// Rechte: 64-Bit-Zahl als Text
    Bits,
    /// Zeitpunkt nach ISO 8601
    Time,
    TimeOrNull,
    /// Höchstens so viele Texte mit höchstens so vielen Zeichen
    Words(usize, usize),
    /// Kennungen wie `COMMUNITY`
    Names,
    /// Einladungs- oder Vorlagencode, auch als Link
    Code,
    /// Zuordnung ID → Zeitpunkt in Millisekunden
    Times,
    /// Kennwort oder Code: unverändert, auch mit Leerzeichen am Rand
    Secret(usize, usize),
    /// Antworten eines Meldeformulars: Feld → Text oder Liste von Texten
    Answers,
    Object(Fields),
    ObjectOrNull(Fields),
    List(usize, Fields),
}

use Rule::*;

type Fields = &'static [(&'static str, Rule)];

#[derive(Debug, Clone, Copy)]
enum Body {
    None,
    /// Leeres Objekt mitschicken
    Empty,
    Object(Fields),
    List(usize, Fields),
    /// Formular mit einer Datei (`file` als data:-URL)
    Form(Fields),
}

#[derive(Debug, Clone, Copy)]
enum Verb {
    Get,
    Post,
    Patch,
    Put,
    Delete,
}

struct Entry {
    name: &'static str,
    verb: Verb,
    /// `{guild}`, `{channel}` … werden durch geprüfte IDs ersetzt
    path: &'static str,
    query: Fields,
    body: Body,
}

const fn get(name: &'static str, path: &'static str, query: Fields) -> Entry {
    Entry { name, verb: Verb::Get, path, query, body: Body::None }
}
const fn post(name: &'static str, path: &'static str, body: Body) -> Entry {
    Entry { name, verb: Verb::Post, path, query: &[], body }
}
const fn patch(name: &'static str, path: &'static str, body: Body) -> Entry {
    Entry { name, verb: Verb::Patch, path, query: &[], body }
}
const fn put(name: &'static str, path: &'static str, body: Body) -> Entry {
    Entry { name, verb: Verb::Put, path, query: &[], body }
}
const fn delete(name: &'static str, path: &'static str) -> Entry {
    Entry { name, verb: Verb::Delete, path, query: &[], body: Body::None }
}

const EVERY: Rule = Int(0, i64::MAX);

const GUILD: Fields = &[
    ("name", Text(2, 100)),
    ("icon", ImageOrNull),
    ("banner", ImageOrNull),
    ("splash", ImageOrNull),
    ("description", TextOrNull(300)),
    ("afk_channel_id", IdOrNull),
    ("afk_timeout", OneOf(&[60, 300, 900, 1800, 3600])),
    ("system_channel_id", IdOrNull),
    ("system_channel_flags", EVERY),
    ("rules_channel_id", IdOrNull),
    ("public_updates_channel_id", IdOrNull),
    ("safety_alerts_channel_id", IdOrNull),
    ("verification_level", Int(0, 4)),
    ("default_message_notifications", Int(0, 1)),
    ("explicit_content_filter", Int(0, 2)),
    ("features", Names),
    ("preferred_locale", Text(2, 10)),
    ("premium_progress_bar_enabled", Bool),
    ("owner_id", Id),
    ("code", Text(1, 20)),
];
const NEW_GUILD: Fields = &[("name", Text(2, 100)), ("icon", ImageOrNull), ("guild_template_code", Code)];
const ROLE: Fields = &[
    ("name", Text(1, 100)),
    ("color", Int(0, 0xFF_FF_FF)),
    ("hoist", Bool),
    ("mentionable", Bool),
    ("icon", ImageOrNull),
    ("unicode_emoji", TextOrNull(32)),
    ("permissions", Bits),
];
const ORDER: Fields = &[("id", Id), ("position", Int(0, 1000))];
const CHANNEL_ORDER: Fields = &[("id", Id), ("position", Int(0, 5000)), ("parent_id", IdOrNull), ("lock_permissions", Bool)];
const OVERWRITE: Fields = &[("id", Id), ("type", Int(0, 1)), ("allow", Bits), ("deny", Bits)];
const EMOJI_REF: Fields = &[("emoji_id", IdOrNull), ("emoji_name", TextOrNull(32))];
const TAG: Fields =
    &[("id", Id), ("name", Text(1, 50)), ("moderated", Bool), ("emoji_id", IdOrNull), ("emoji_name", TextOrNull(32))];
const CHANNEL: Fields = &[
    ("name", Text(1, 100)),
    ("type", OneOf(&[0, 2, 4, 5, 13, 15, 16])),
    ("position", Int(0, 5000)),
    ("topic", TextOrNull(4096)),
    ("nsfw", Bool),
    ("rate_limit_per_user", Int(0, 21_600)),
    ("bitrate", Int(8000, 384_000)),
    ("user_limit", Int(0, 10_000)),
    ("parent_id", IdOrNull),
    ("rtc_region", TextOrNull(40)),
    ("video_quality_mode", Int(1, 2)),
    ("default_auto_archive_duration", OneOf(ARCHIVE)),
    ("default_thread_rate_limit_per_user", Int(0, 21_600)),
    ("flags", EVERY),
    ("available_tags", List(20, TAG)),
    ("default_reaction_emoji", ObjectOrNull(EMOJI_REF)),
    ("default_forum_layout", Int(0, 2)),
    ("default_sort_order", IntOrNull(0, 1)),
    ("permission_overwrites", List(500, OVERWRITE)),
];
/// Minuten, nach denen ein Thread ohne neue Nachrichten verschwindet
const ARCHIVE: &[i64] = &[60, 1440, 4320, 10_080];
const THREAD: Fields = &[
    ("name", Text(1, 100)),
    ("archived", Bool),
    ("locked", Bool),
    ("invitable", Bool),
    ("auto_archive_duration", OneOf(ARCHIVE)),
    ("rate_limit_per_user", Int(0, 21_600)),
    ("flags", EVERY),
    ("applied_tags", Ids(5)),
];
const WEBHOOK: Fields = &[("name", Text(1, 80)), ("avatar", ImageOrNull), ("channel_id", Id)];
const SOUND: Fields =
    &[("name", Text(2, 32)), ("sound", Sound), ("volume", Share), ("emoji_id", IdOrNull), ("emoji_name", TextOrNull(32))];
const STICKER: Fields = &[("name", Text(2, 30)), ("description", TextOrNull(100)), ("tags", Text(1, 200))];
const TRIGGER: Fields = &[
    ("keyword_filter", Words(1000, 60)),
    ("regex_patterns", Words(10, 260)),
    ("presets", Ints(1, 3, 3)),
    ("allow_list", Words(1000, 60)),
    ("mention_total_limit", Int(0, 50)),
    ("mention_raid_protection_enabled", Bool),
];
const ACTION: Fields = &[
    ("type", Int(1, 4)),
    (
        "metadata",
        Object(&[("channel_id", Id), ("duration_seconds", Int(1, 2_419_200)), ("custom_message", TextOrNull(150))]),
    ),
];
const AUTOMOD: Fields = &[
    ("name", Text(1, 100)),
    ("event_type", Int(1, 2)),
    ("trigger_type", Int(1, 7)),
    ("trigger_metadata", Object(TRIGGER)),
    ("actions", List(5, ACTION)),
    ("enabled", Bool),
    ("exempt_roles", Ids(20)),
    ("exempt_channels", Ids(50)),
];
const RECURRENCE: Fields = &[
    ("start", Time),
    ("frequency", Int(0, 3)),
    ("interval", Int(1, 2)),
    ("by_weekday", Ints(0, 6, 7)),
    ("by_n_weekday", List(1, &[("n", Int(1, 5)), ("day", Int(0, 6))])),
    ("by_month", Ints(1, 12, 1)),
    ("by_month_day", Ints(1, 31, 1)),
];
const EVENT: Fields = &[
    ("name", Text(1, 100)),
    ("description", TextOrNull(1000)),
    ("image", ImageOrNull),
    ("scheduled_start_time", Time),
    ("scheduled_end_time", TimeOrNull),
    ("privacy_level", OneOf(&[2])),
    ("entity_type", Int(1, 3)),
    ("channel_id", IdOrNull),
    ("entity_metadata", ObjectOrNull(&[("location", Text(1, 100))])),
    ("status", Int(1, 4)),
    ("recurrence_rule", ObjectOrNull(RECURRENCE)),
];
const MEMBER_SEARCH: Fields = &[
    ("limit", Int(1, 100)),
    ("sort", Int(1, 4)),
    ("or_query", Object(&[("usernames", Object(&[("or_query", Words(10, 100))])), ("user_id", Object(&[("or_query", Ids(10))]))])),
    ("and_query", Object(&[("role_ids", Object(&[("and_query", Ids(10))]))])),
    ("after", Object(&[("user_id", Id), ("guild_joined_at", EVERY)])),
];
const PRUNE: Fields = &[("days", Int(1, 30)), ("include_roles", Ids(50))];
const PRUNE_NOW: Fields = &[("days", Int(1, 30)), ("include_roles", Ids(50)), ("compute_prune_count", Bool)];
const RESPONSES: Fields =
    &[("onboarding_responses", Ids(750)), ("onboarding_prompts_seen", Times), ("onboarding_responses_seen", Times)];

const REPORT: Fields = &[
    ("version", Text(1, 20)),
    ("variant", Text(1, 256)),
    ("name", Text(1, 100)),
    ("language", Text(2, 10)),
    ("breadcrumbs", Ints(0, i64::MAX, 100)),
    ("elements", Answers),
    ("channel_id", Id),
    ("message_id", Id),
    ("guild_id", Id),
    ("reported_user_id", Id),
    ("guild_scheduled_event_id", Id),
];
const PRIVACY: Fields = &[
    ("default_guilds_restricted", Bool),
    ("restricted_guilds", Ids(300)),
    ("explicit_content_filter", Int(0, 2)),
    ("friend_source_flags", Object(&[("all", Bool), ("mutual_friends", Bool), ("mutual_guilds", Bool)])),
    ("friend_discovery_flags", Int(0, 6)),
    ("show_current_game", Bool),
];
/// Nur mit Kennwort änderbar; Profilangaben haben eigene Wege.
const LOGIN: Fields = &[
    ("username", Text(2, 32)),
    ("email", Text(3, 254)),
    ("email_token", Secret(1, 2000)),
    ("password", Secret(1, 128)),
    ("new_password", Secret(8, 72)),
];
const PASSWORD: Fields = &[("password", Secret(1, 128))];

/// Bei diesen Anfragen liefert Discord einen neuen Token mit.
const NEW_TOKEN: [&str; 3] = ["updateLogin", "enableTotp", "disableTotp"];

const CATALOG: &[Entry] = &[
    // ------------------------------------------------------------ Server
    get("guild", "/guilds/{guild}", &[]),
    post("createGuild", "/guilds", Body::Object(NEW_GUILD)),
    patch("updateGuild", "/guilds/{guild}", Body::Object(GUILD)),
    delete("deleteGuild", "/guilds/{guild}"),
    post("setMfaLevel", "/guilds/{guild}/mfa", Body::Object(&[("level", Int(0, 1))])),
    put("ownerCode", "/guilds/{guild}/pincode", Body::None),
    put(
        "setIncidents",
        "/guilds/{guild}/incident-actions",
        Body::Object(&[("invites_disabled_until", TimeOrNull), ("dms_disabled_until", TimeOrNull)]),
    ),
    get("vanity", "/guilds/{guild}/vanity-url", &[]),
    patch("updateVanity", "/guilds/{guild}/vanity-url", Body::Object(&[("code", Code)])),
    get("regions", "/guilds/{guild}/regions", &[]),
    get("template", "/guilds/templates/{code}", &[]),
    get("templates", "/guilds/{guild}/templates", &[]),
    post("createTemplate", "/guilds/{guild}/templates", Body::Object(&[("name", Text(1, 100)), ("description", TextOrNull(120))])),
    put("syncTemplate", "/guilds/{guild}/templates/{code}", Body::None),
    delete("deleteTemplate", "/guilds/{guild}/templates/{code}"),
    // ------------------------------------------------------------ Rollen
    get("roleCounts", "/guilds/{guild}/roles/member-counts", &[]),
    get("roleMembers", "/guilds/{guild}/roles/{role}/member-ids", &[]),
    patch("addRoleMembers", "/guilds/{guild}/roles/{role}/members", Body::Object(&[("member_ids", Ids(30))])),
    post("createRole", "/guilds/{guild}/roles", Body::Object(ROLE)),
    patch("updateRole", "/guilds/{guild}/roles/{role}", Body::Object(ROLE)),
    delete("deleteRole", "/guilds/{guild}/roles/{role}"),
    patch("orderRoles", "/guilds/{guild}/roles", Body::List(250, ORDER)),
    // -------------------------------------------------------- Mitglieder
    post("searchMembers", "/guilds/{guild}/members-search", Body::Object(MEMBER_SEARCH)),
    get("pruneCount", "/guilds/{guild}/prune", PRUNE),
    post("prune", "/guilds/{guild}/prune", Body::Object(PRUNE_NOW)),
    // --------------------------------------------- Emojis, Sticker, Klänge
    get("emojis", "/guilds/{guild}/emojis", &[]),
    post("createEmoji", "/guilds/{guild}/emojis", Body::Object(&[("name", Text(2, 32)), ("image", Image), ("roles", Ids(100))])),
    patch("updateEmoji", "/guilds/{guild}/emojis/{emoji}", Body::Object(&[("name", Text(2, 32)), ("roles", Ids(100))])),
    delete("deleteEmoji", "/guilds/{guild}/emojis/{emoji}"),
    get("stickers", "/guilds/{guild}/stickers", &[]),
    post("createSticker", "/guilds/{guild}/stickers", Body::Form(STICKER)),
    patch("updateSticker", "/guilds/{guild}/stickers/{sticker}", Body::Object(STICKER)),
    delete("deleteSticker", "/guilds/{guild}/stickers/{sticker}"),
    get("sounds", "/guilds/{guild}/soundboard-sounds", &[]),
    post("createSound", "/guilds/{guild}/soundboard-sounds", Body::Object(SOUND)),
    patch("updateSound", "/guilds/{guild}/soundboard-sounds/{sound}", Body::Object(SOUND)),
    delete("deleteSound", "/guilds/{guild}/soundboard-sounds/{sound}"),
    // ------------------------------------------------ AutoMod, Audit-Log
    get("automodRules", "/guilds/{guild}/auto-moderation/rules", &[]),
    post("createAutomodRule", "/guilds/{guild}/auto-moderation/rules", Body::Object(AUTOMOD)),
    patch("updateAutomodRule", "/guilds/{guild}/auto-moderation/rules/{rule}", Body::Object(AUTOMOD)),
    delete("deleteAutomodRule", "/guilds/{guild}/auto-moderation/rules/{rule}"),
    get(
        "auditLog",
        "/guilds/{guild}/audit-logs",
        &[("before", Id), ("user_id", Id), ("target_id", Id), ("action_type", Int(1, 999)), ("limit", Int(1, 100))],
    ),
    // --------------------------- Einladungen, Webhooks und Verknüpfungen
    get("guildInvites", "/guilds/{guild}/invites", &[]),
    get("channelInvites", "/channels/{channel}/invites", &[]),
    delete("deleteInvite", "/invites/{code}"),
    get("guildWebhooks", "/guilds/{guild}/webhooks", &[]),
    get("channelWebhooks", "/channels/{channel}/webhooks", &[]),
    post("createWebhook", "/channels/{channel}/webhooks", Body::Object(WEBHOOK)),
    patch("updateWebhook", "/webhooks/{webhook}", Body::Object(WEBHOOK)),
    delete("deleteWebhook", "/webhooks/{webhook}"),
    get("integrations", "/guilds/{guild}/integrations", &[]),
    delete("deleteIntegration", "/guilds/{guild}/integrations/{integration}"),
    // ------------------------------------------------------------ Kanäle
    get("channel", "/channels/{channel}", &[]),
    post("createChannel", "/guilds/{guild}/channels", Body::Object(CHANNEL)),
    patch("updateChannel", "/channels/{channel}", Body::Object(CHANNEL)),
    patch("updateThread", "/channels/{channel}", Body::Object(THREAD)),
    patch("orderChannels", "/guilds/{guild}/channels", Body::List(500, CHANNEL_ORDER)),
    put("setOverwrite", "/channels/{channel}/permissions/{overwrite}", Body::Object(OVERWRITE)),
    delete("deleteOverwrite", "/channels/{channel}/permissions/{overwrite}"),
    post("followChannel", "/channels/{channel}/followers", Body::Object(&[("webhook_channel_id", Id)])),
    // ------------------------------------------------------------ Events
    get("events", "/guilds/{guild}/scheduled-events", &[("with_user_count", Bool)]),
    get("myEvents", "/users/@me/scheduled-events", &[("guild_ids", Id)]),
    post("createEvent", "/guilds/{guild}/scheduled-events", Body::Object(EVENT)),
    patch("updateEvent", "/guilds/{guild}/scheduled-events/{event}", Body::Object(EVENT)),
    delete("deleteEvent", "/guilds/{guild}/scheduled-events/{event}"),
    put("joinEvent", "/guilds/{guild}/scheduled-events/{event}/users/@me", Body::Empty),
    delete("leaveEvent", "/guilds/{guild}/scheduled-events/{event}/users/@me"),
    get("eventUsers", "/guilds/{guild}/scheduled-events/{event}/users", &[("limit", Int(1, 100))]),
    // ------------------------------------------------- Kanäle & Rollen wählen
    get("onboarding", "/guilds/{guild}/onboarding", &[]),
    put("saveOnboarding", "/guilds/{guild}/onboarding-responses", Body::Object(RESPONSES)),
    // ------------------------------------------------------- Nachrichten
    post("crosspost", "/channels/{channel}/messages/{message}/crosspost", Body::None),
    patch("messageFlags", "/channels/{channel}/messages/{message}", Body::Object(&[("flags", EVERY)])),
    delete("clearReactions", "/channels/{channel}/messages/{message}/reactions"),
    delete("clearReaction", "/channels/{channel}/messages/{message}/reactions/{emoji_key}"),
    delete("removeReaction", "/channels/{channel}/messages/{message}/reactions/{emoji_key}/0/{user}"),
    delete("removeBurst", "/channels/{channel}/messages/{message}/reactions/{emoji_key}/1/{user}"),
    get("savedMessages", "/users/@me/saved-messages", &[]),
    put("saveMessage", "/users/@me/saved-messages/{channel}/{message}", Body::Empty),
    delete("unsaveMessage", "/users/@me/saved-messages/{channel}/{message}"),
    // ------------------------------------------------------------ Melden
    get("reportMenuMessage", "/reporting/menu/message", &[]),
    get("reportMenuUser", "/reporting/menu/user", &[]),
    get("reportMenuGuild", "/reporting/menu/guild", &[]),
    get("reportMenuEvent", "/reporting/menu/guild_scheduled_event", &[]),
    post("reportMessage", "/reporting/message", Body::Object(REPORT)),
    post("reportUser", "/reporting/user", Body::Object(REPORT)),
    post("reportGuild", "/reporting/guild", Body::Object(REPORT)),
    post("reportEvent", "/reporting/guild_scheduled_event", Body::Object(REPORT)),
    // -------------------------------------------------- Personen, Gruppen
    put("ignoreUser", "/users/@me/relationships/{user}/ignore", Body::None),
    delete("unignoreUser", "/users/@me/relationships/{user}/ignore"),
    patch("updateGroup", "/channels/{channel}", Body::Object(&[("name", TextOrNull(100)), ("icon", ImageOrNull), ("owner", Id)])),
    // ------------------------------------------------------------- Konto
    get("sessions", "/auth/sessions", &[]),
    post("logoutSessions", "/auth/sessions/logout", Body::Object(&[("session_id_hashes", Words(64, 200))])),
    get("privacy", "/users/@me/settings", &[]),
    patch("updatePrivacy", "/users/@me/settings", Body::Object(PRIVACY)),
    get("consent", "/users/@me/consent", &[]),
    post("updateConsent", "/users/@me/consent", Body::Object(&[("grant", Words(2, 40)), ("revoke", Words(2, 40))])),
    patch("updateLogin", "/users/@me", Body::Object(LOGIN)),
    put("startEmailChange", "/users/@me/email", Body::None),
    post("checkEmailCode", "/users/@me/email/verify-code", Body::Object(&[("code", Secret(4, 20))])),
    post("resendVerification", "/auth/verify/resend", Body::None),
    post(
        "enableTotp",
        "/users/@me/mfa/totp/enable",
        Body::Object(&[("password", Secret(1, 128)), ("secret", Secret(16, 64)), ("code", Secret(6, 8))]),
    ),
    post("disableTotp", "/users/@me/mfa/totp/disable", Body::Empty),
    post("startBackupCodes", "/auth/verify/view-backup-codes-challenge", Body::Object(PASSWORD)),
    post(
        "backupCodes",
        "/users/@me/mfa/codes-verification",
        Body::Object(&[("key", Secret(4, 64)), ("nonce", Secret(1, 400)), ("regenerate", Bool)]),
    ),
    post("disableAccount", "/users/@me/disable", Body::Object(PASSWORD)),
    post("deleteAccount", "/users/@me/delete", Body::Object(PASSWORD)),
];

/// Was die Oberfläche schickt.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct Args {
    #[serde(default)]
    pub ids: Map<String, Value>,
    #[serde(default)]
    pub query: Map<String, Value>,
    #[serde(default)]
    pub body: Value,
    /// Grund fürs Audit-Log
    pub reason: Option<String>,
}

/// Eine geprüfte Anfrage.
#[derive(Debug, Clone, PartialEq)]
pub struct Call {
    pub method: Method,
    pub path: String,
    pub body: Payload,
    /// Schon für den Kopf der Anfrage kodiert
    pub reason: Option<String>,
    /// Die Antwort enthält einen neuen Token, der die Oberfläche nichts angeht
    pub new_token: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Payload {
    None,
    Json(Value),
    Form { fields: Vec<(String, String)>, mime: String, file_name: String, file: Vec<u8> },
}

fn bad() -> Error {
    Error::Invalid(tr("core.error.badInput"))
}

/// Baut die Anfrage `name` aus den Werten der Oberfläche.
pub fn call(name: &str, args: &Args) -> Result<Call> {
    let entry = CATALOG.iter().find(|e| e.name == name).ok_or_else(bad)?;
    let mut path = String::with_capacity(entry.path.len() + 40);
    for part in entry.path.split_inclusive(['{', '}']) {
        match part.strip_suffix('}') {
            Some(key) => path.push_str(&path_value(key, args.ids.get(key))?),
            None => path.push_str(part.trim_end_matches('{')),
        }
    }
    let mut query = String::new();
    for (key, value) in &args.query {
        let text = match field(entry.query, key, value)? {
            Value::Null => continue,
            Value::Array(list) if list.is_empty() => continue,
            Value::Array(list) => list.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(","),
            Value::String(s) => s,
            other => other.to_string(),
        };
        query.push(if query.is_empty() { '?' } else { '&' });
        query.push_str(&format!("{key}={}", encode_path_segment(&text)));
    }
    path.push_str(&query);

    let body = match entry.body {
        Body::None => Payload::None,
        Body::Empty => Payload::Json(Value::Object(Map::new())),
        Body::Object(fields) => {
            let v = object(fields, &args.body)?;
            if v.as_object().is_some_and(Map::is_empty) {
                return Err(bad());
            }
            Payload::Json(v)
        }
        Body::List(max, fields) => Payload::Json(list(max, fields, &args.body)?),
        Body::Form(fields) => form(fields, &args.body)?,
    };
    Ok(Call {
        method: match entry.verb {
            Verb::Get => Method::GET,
            Verb::Post => Method::POST,
            Verb::Patch => Method::PATCH,
            Verb::Put => Method::PUT,
            Verb::Delete => Method::DELETE,
        },
        path,
        body,
        reason: audit_reason(args.reason.as_deref())?,
        new_token: NEW_TOKEN.contains(&name),
    })
}

fn path_value(key: &str, value: Option<&Value>) -> Result<String> {
    let text = value.and_then(Value::as_str).ok_or_else(bad)?;
    match key {
        "code" => valid_invite_code(text).then(|| text.to_string()),
        // Unicode-Emoji oder `name:id`, als ein Pfadstück kodiert
        "emoji_key" => (!matches!(text, "" | "." | "..") && text.len() <= 100).then(|| encode_path_segment(text)),
        _ => snowflake::is_valid(text).then(|| text.to_string()),
    }
    .ok_or_else(bad)
}

fn field(fields: Fields, key: &str, value: &Value) -> Result<Value> {
    let (_, rule) = fields.iter().find(|(name, _)| *name == key).ok_or_else(bad)?;
    check(*rule, value)
}

fn object(fields: Fields, value: &Value) -> Result<Value> {
    let map = value.as_object().ok_or_else(bad)?;
    map.iter().map(|(k, v)| Ok((k.clone(), field(fields, k, v)?))).collect::<Result<Map<_, _>>>().map(Value::Object)
}

fn list(max: usize, fields: Fields, value: &Value) -> Result<Value> {
    let items = value.as_array().filter(|a| a.len() <= max).ok_or_else(bad)?;
    items.iter().map(|v| object(fields, v)).collect::<Result<Vec<_>>>().map(Value::Array)
}

fn text(value: &Value, min: usize, max: usize) -> Result<String> {
    let t = value.as_str().ok_or_else(bad)?.trim();
    if !(min..=max).contains(&t.chars().count()) {
        return Err(Error::Invalid(if min == 0 {
            trf("core.error.textMax", &[("max", &max)])
        } else {
            trf("core.error.textRange", &[("min", &min), ("max", &max)])
        }));
    }
    Ok(t.to_string())
}

fn number(value: &Value, min: i64, max: i64) -> Result<Value> {
    value.as_i64().filter(|n| (min..=max).contains(n)).map(Value::from).ok_or_else(bad)
}

/// Inhalt einer data:-URL: (Medientyp, Bytes)
fn data_url(url: &str, max: usize) -> Option<(String, Vec<u8>)> {
    let (mime, data) = url.strip_prefix("data:")?.split_once(";base64,")?;
    if data.len() > max / 3 * 4 + 4 {
        return None;
    }
    let bytes = base64::engine::general_purpose::STANDARD.decode(data).ok()?;
    Some((mime.to_string(), bytes))
}

fn check(rule: Rule, v: &Value) -> Result<Value> {
    let id = |v: &Value| v.as_str().filter(|s| snowflake::is_valid(s)).map(Value::from);
    match rule {
        Text(min, max) => text(v, min, max).map(Value::from),
        TextOrNull(_) if v.is_null() => Ok(Value::Null),
        TextOrNull(max) => text(v, 0, max).map(|t| if t.is_empty() { Value::Null } else { t.into() }),
        ImageOrNull | IdOrNull | IntOrNull(..) | TimeOrNull | ObjectOrNull(_) if v.is_null() => Ok(Value::Null),
        Image | ImageOrNull => {
            check_image_data_url(v.as_str().ok_or_else(bad)?)?;
            Ok(v.clone())
        }
        Sound => {
            let ok = data_url(v.as_str().unwrap_or_default(), MAX_SOUND)
                .is_some_and(|(mime, _)| matches!(mime.as_str(), "audio/mpeg" | "audio/ogg"));
            if ok {
                Ok(v.clone())
            } else {
                Err(Error::Invalid(tr("core.error.badSound")))
            }
        }
        Id | IdOrNull => id(v).ok_or_else(bad),
        Ids(max) => {
            let a = v.as_array().filter(|a| a.len() <= max).ok_or_else(bad)?;
            a.iter().map(|x| id(x).ok_or_else(bad)).collect::<Result<Vec<_>>>().map(Value::Array)
        }
        Int(min, max) | IntOrNull(min, max) => number(v, min, max),
        OneOf(allowed) => v.as_i64().filter(|n| allowed.contains(n)).map(Value::from).ok_or_else(bad),
        Ints(min, max, count) => {
            let a = v.as_array().filter(|a| a.len() <= count).ok_or_else(bad)?;
            a.iter().map(|x| number(x, min, max)).collect::<Result<Vec<_>>>().map(Value::Array)
        }
        Bool => v.as_bool().map(Value::from).ok_or_else(bad),
        Share => v.as_f64().filter(|n| (0.0..=1.0).contains(n)).map(Value::from).ok_or_else(bad),
        Bits => v.as_str().filter(|s| s.parse::<u64>().is_ok()).map(Value::from).ok_or_else(bad),
        Time | TimeOrNull => v.as_str().filter(|s| snowflake::parse_iso8601_ms(s).is_some()).map(Value::from).ok_or_else(bad),
        Words(count, len) => {
            let a = v.as_array().filter(|a| a.len() <= count).ok_or_else(bad)?;
            a.iter().map(|x| text(x, 1, len).map(Value::from)).collect::<Result<Vec<_>>>().map(Value::Array)
        }
        Names => {
            let name = |x: &Value| {
                x.as_str().is_some_and(|s| (1..=80).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_'))
            };
            let ok = v.as_array().is_some_and(|a| a.len() <= 200 && a.iter().all(name));
            ok.then(|| v.clone()).ok_or_else(bad)
        }
        Code => v.as_str().filter(|s| valid_invite_code(s)).map(Value::from).ok_or_else(bad),
        Times => {
            let ok = v.as_object().is_some_and(|m| m.len() <= 1000 && m.iter().all(|(k, t)| snowflake::is_valid(k) && t.as_u64().is_some()));
            ok.then(|| v.clone()).ok_or_else(bad)
        }
        Secret(min, max) => v.as_str().filter(|s| (min..=max).contains(&s.chars().count())).map(Value::from).ok_or_else(bad),
        Answers => {
            let short = |x: &Value| x.as_str().is_some_and(|s| s.chars().count() <= 2000);
            let answer = |x: &Value| short(x) || x.as_array().is_some_and(|a| a.len() <= 100 && a.iter().all(short));
            let ok = v.as_object().is_some_and(|m| m.len() <= 50 && m.iter().all(|(k, a)| k.len() <= 200 && answer(a)));
            ok.then(|| v.clone()).ok_or_else(bad)
        }
        Object(fields) | ObjectOrNull(fields) => object(fields, v),
        List(max, fields) => list(max, fields, v),
    }
}

/// Sticker hochladen: Textfelder und eine Bilddatei.
fn form(fields: Fields, value: &Value) -> Result<Payload> {
    let mut rest = value.clone();
    let file = rest.as_object_mut().and_then(|m| m.remove("file")).ok_or_else(bad)?;
    let (mime, file) = data_url(file.as_str().unwrap_or_default(), MAX_STICKER)
        .filter(|(mime, bytes)| matches!(mime.as_str(), "image/png" | "image/apng" | "image/gif") && bytes.len() <= MAX_STICKER)
        .ok_or_else(|| Error::Invalid(tr("core.error.badSticker")))?;
    let checked = object(fields, &rest)?;
    let fields = checked
        .as_object()
        .into_iter()
        .flatten()
        .map(|(k, v)| (k.clone(), v.as_str().unwrap_or_default().to_string()))
        .collect();
    let file_name = format!("sticker.{}", if mime == "image/gif" { "gif" } else { "png" });
    Ok(Payload::Form { fields, mime, file_name, file })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const G: &str = "300000000000000001";

    fn args(v: Value) -> Args {
        serde_json::from_value(v).unwrap()
    }

    #[test]
    fn names_are_unique_and_paths_well_formed() {
        for (i, e) in CATALOG.iter().enumerate() {
            assert!(CATALOG[..i].iter().all(|o| o.name != e.name), "{} doppelt", e.name);
            assert!(e.path.starts_with('/') && e.path.matches('{').count() == e.path.matches('}').count(), "{}", e.path);
            assert!(!e.path.contains("//") && !e.path.ends_with('/'), "{}", e.path);
        }
    }

    #[test]
    fn builds_path_query_and_reason() {
        let c = call("auditLog", &args(json!({"ids": {"guild": G}, "query": {"action_type": 22, "limit": 50, "user_id": "2"}}))).unwrap();
        assert_eq!(c.method, Method::GET);
        let (path, query) = c.path.split_once('?').unwrap();
        assert_eq!(path, format!("/guilds/{G}/audit-logs"));
        let mut parts: Vec<&str> = query.split('&').collect();
        parts.sort_unstable();
        assert_eq!(parts, ["action_type=22", "limit=50", "user_id=2"]);
        assert_eq!(c.body, Payload::None);

        let c = call("deleteRole", &args(json!({"ids": {"guild": G, "role": "5"}, "reason": " Aufräumen "}))).unwrap();
        assert_eq!((c.method, c.path.as_str()), (Method::DELETE, "/guilds/300000000000000001/roles/5"));
        assert_eq!(c.reason.as_deref(), Some("Aufr%C3%A4umen"));

        let c = call("pruneCount", &args(json!({"ids": {"guild": G}, "query": {"days": 7, "include_roles": ["5", "6"]}}))).unwrap();
        assert!(c.path.contains("include_roles=5%2C6"), "{}", c.path);
        let c = call("pruneCount", &args(json!({"ids": {"guild": G}, "query": {"days": 7, "include_roles": []}}))).unwrap();
        assert!(c.path.ends_with("prune?days=7"), "{}", c.path);
        assert_eq!(call("joinEvent", &args(json!({"ids": {"guild": G, "event": "9"}}))).unwrap().body, Payload::Json(json!({})));
    }

    #[test]
    fn refuses_everything_else() {
        let refused = |name: &str, v: Value| assert!(call(name, &args(v.clone())).is_err(), "{name} {v}");
        refused("loginAsAdmin", json!({}));
        // IDs
        refused("guild", json!({}));
        refused("guild", json!({"ids": {"guild": "../users/@me"}}));
        refused("deleteInvite", json!({"ids": {"code": "a/b"}}));
        // Unbekannte Felder und falsche Werte
        refused("updateGuild", json!({"ids": {"guild": G}, "body": {"nsfw_level": 1}}));
        refused("updateGuild", json!({"ids": {"guild": G}, "body": {}}));
        refused("updateGuild", json!({"ids": {"guild": G}, "body": {"afk_timeout": 61}}));
        refused("updateGuild", json!({"ids": {"guild": G}, "body": {"features": ["community"]}}));
        refused("updateGuild", json!({"ids": {"guild": G}, "body": {"icon": "https://example.org/x.png"}}));
        refused("updateRole", json!({"ids": {"guild": G, "role": "5"}, "body": {"permissions": 8}}));
        refused("updateRole", json!({"ids": {"guild": G, "role": "5"}, "body": {"permissions": "-1"}}));
        refused("updateRole", json!({"ids": {"guild": G, "role": "5"}, "body": {"name": "  "}}));
        refused("auditLog", json!({"ids": {"guild": G}, "query": {"token": "x"}}));
        refused("createSound", json!({"ids": {"guild": G}, "body": {"name": "Hupe", "sound": "data:text/html;base64,PGI+"}}));
        refused("orderRoles", json!({"ids": {"guild": G}, "body": {"id": "5"}}));
    }

    #[test]
    fn bodies_are_cleaned() {
        let body = |name: &str, ids: Value, body: Value| match call(name, &args(json!({"ids": ids, "body": body}))).unwrap().body {
            Payload::Json(v) => v,
            other => panic!("{other:?}"),
        };
        let guild = json!({"guild": G});
        assert_eq!(
            body("updateGuild", guild.clone(), json!({"name": " Werkstatt ", "description": " ", "afk_channel_id": null, "afk_timeout": 300, "features": ["COMMUNITY"]})),
            json!({"name": "Werkstatt", "description": null, "afk_channel_id": null, "afk_timeout": 300, "features": ["COMMUNITY"]})
        );
        let rule = json!({
            "name": "Schimpfwörter", "event_type": 1, "trigger_type": 1, "enabled": true,
            "trigger_metadata": {"keyword_filter": [" mist "], "allow_list": []},
            "actions": [{"type": 1, "metadata": {"custom_message": ""}}, {"type": 2, "metadata": {"channel_id": "7"}}],
        });
        let out = body("createAutomodRule", guild.clone(), rule);
        assert_eq!(out["trigger_metadata"], json!({"keyword_filter": ["mist"], "allow_list": []}));
        assert_eq!(out["actions"][0], json!({"type": 1, "metadata": {"custom_message": null}}));
        assert_eq!(
            body("orderChannels", guild.clone(), json!([{"id": "7", "position": 2, "parent_id": null}])),
            json!([{"id": "7", "position": 2, "parent_id": null}])
        );
        let event = json!({
            "name": "Treffen", "entity_type": 3, "privacy_level": 2, "entity_metadata": {"location": "Park"},
            "scheduled_start_time": "2030-01-01T18:00:00.000Z", "scheduled_end_time": "2030-01-01T20:00:00.000Z",
            "recurrence_rule": {"start": "2030-01-01T18:00:00.000Z", "frequency": 2, "interval": 1, "by_weekday": [1]},
        });
        assert_eq!(body("createEvent", guild, event.clone()), event);
    }

    #[test]
    fn messages_reports_and_account() {
        let m = json!({"channel": "7", "message": "8", "emoji_key": "👍", "user": "2"});
        let path = |name: &str| call(name, &args(json!({"ids": m}))).unwrap().path;
        assert_eq!(path("clearReaction"), "/channels/7/messages/8/reactions/%F0%9F%91%8D");
        assert_eq!(path("removeReaction"), "/channels/7/messages/8/reactions/%F0%9F%91%8D/0/2");
        let own = args(json!({"ids": {"channel": "7", "message": "8", "emoji_key": "a/../b:9"}}));
        assert_eq!(call("clearReaction", &own).unwrap().path, "/channels/7/messages/8/reactions/a%2F..%2Fb:9");
        assert!(call("clearReaction", &args(json!({"ids": {"channel": "7", "message": "8", "emoji_key": ".."}}))).is_err());

        let report = json!({"body": {"version": "1.0", "variant": "3", "name": "message", "language": "de", "breadcrumbs": [3, 7],
            "elements": {"why": ["a", "b"], "text": "Beispiel"}, "channel_id": "7", "message_id": "8"}});
        assert!(call("reportMessage", &args(report)).is_ok());
        assert!(call("reportMessage", &args(json!({"body": {"elements": {"x": {"y": 1}}}}))).is_err());

        // Kennwörter bleiben, wie sie sind; der neue Token wird markiert
        let c = call("updateLogin", &args(json!({"body": {"username": " mara ", "password": " geheim "}}))).unwrap();
        assert_eq!(c.body, Payload::Json(json!({"username": "mara", "password": " geheim "})));
        assert!(c.new_token && !call("sessions", &args(json!({}))).unwrap().new_token);
        assert!(call("updateLogin", &args(json!({"body": {"new_password": "kurz"}}))).is_err());
        assert!(call("updateLogin", &args(json!({"body": {"flags": 1}}))).is_err());
    }

    #[test]
    fn sticker_becomes_a_form() {
        let png = base64::engine::general_purpose::STANDARD.encode([0x89, b'P', b'N', b'G']);
        let v = json!({"ids": {"guild": G}, "body": {"name": "Katze", "tags": "cat", "description": "", "file": format!("data:image/png;base64,{png}")}});
        match call("createSticker", &args(v)).unwrap().body {
            Payload::Form { fields, mime, file_name, file } => {
                assert_eq!(file, [0x89, b'P', b'N', b'G']);
                assert_eq!((mime.as_str(), file_name.as_str()), ("image/png", "sticker.png"));
                assert!(fields.contains(&("description".into(), String::new())) && fields.contains(&("name".into(), "Katze".into())));
            }
            other => panic!("{other:?}"),
        }
        assert!(call("createSticker", &args(json!({"ids": {"guild": G}, "body": {"name": "Katze", "tags": "cat"}}))).is_err());
        assert!(data_url("data:image/png;base64,####", 100).is_none());
    }
}
