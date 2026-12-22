//! Verwaltung: Einladungen, Benachrichtigungen, Server-Ordner, Profil,
//! Moderation und Kanal-/Server-Einstellungen – Prüfungen und Aufbau der
//! Anfragen, ohne Netzwerk (das macht [`crate::Http`]).

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::{Error, Result};
use crate::i18n::tr;
use crate::session::{CustomStatus, User};
use crate::snowflake;
use crate::util::{id_field, str_field};

/// Text auf höchstens `max` Zeichen prüfen (ohne Ränder); leer → `None`.
/// `message` liefert die Fehlermeldung, wenn er zu lang ist.
pub fn clean_text(text: &str, max: usize, message: fn() -> String) -> Result<Option<String>> {
    let t = text.trim();
    if t.chars().count() > max {
        return Err(Error::Invalid(message()));
    }
    Ok((!t.is_empty()).then(|| t.to_string()))
}

// ------------------------------------------------------------ Einladungen

/// Einladungscode aus einem Link oder dem Code selbst:
/// `discord.gg/abc`, `https://discord.com/invite/abc`, `discordapp.com/invite/abc`, `abc`.
pub fn parse_invite(input: &str) -> Option<String> {
    let s = input.trim().trim_end_matches('/');
    let lower = s.to_ascii_lowercase();
    let rest = lower
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .trim_start_matches("www.")
        .trim_start_matches("canary.")
        .trim_start_matches("ptb.");
    let code_start = if rest.starts_with("discord.gg/") {
        Some(s.len() - rest.len() + "discord.gg/".len())
    } else {
        ["discord.com/invite/", "discordapp.com/invite/"]
            .iter()
            .find(|p| rest.starts_with(*p))
            .map(|p| s.len() - rest.len() + p.len())
    };
    let code = match code_start {
        Some(i) => &s[i..],
        None if !s.contains('/') && !s.contains('.') => s,
        None => return None,
    };
    // ?event=… oder #… abschneiden
    let code = code.split(['?', '#']).next().unwrap_or_default();
    valid_invite_code(code).then(|| code.to_string())
}

pub fn valid_invite_code(code: &str) -> bool {
    (2..=32).contains(&code.len()) && code.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// Einladungslinks in einer Nachricht (höchstens drei, ohne Doppelte).
pub fn find_invites(content: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for word in content.split(|c: char| c.is_whitespace() || c == '<' || c == '>' || c == '(' || c == ')') {
        let lower = word.to_ascii_lowercase();
        if !(lower.contains("discord.gg/") || lower.contains("discord.com/invite/") || lower.contains("discordapp.com/invite/")) {
            continue;
        }
        let start = lower.find("discord").unwrap_or(0);
        if let Some(code) = parse_invite(&word[start..]) {
            if !out.contains(&code) {
                out.push(code);
            }
        }
        if out.len() == 3 {
            break;
        }
    }
    out
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct InviteView {
    pub code: String,
    pub guild_id: Option<String>,
    pub guild_name: Option<String>,
    pub guild_icon: Option<String>,
    pub guild_description: Option<String>,
    pub channel_id: Option<String>,
    pub channel_name: Option<String>,
    /// Gruppenbild (Gruppeneinladung)
    pub channel_icon: Option<String>,
    /// 0 = Server, 1 = Gruppenchat, 2 = Freundschaftseinladung
    pub kind: u8,
    pub inviter: Option<String>,
    pub inviter_id: Option<String>,
    pub inviter_avatar: Option<String>,
    /// Gruppeneinladung: Namen der Mitglieder (soweit Discord sie mitschickt)
    pub recipients: Vec<String>,
    pub members: Option<u64>,
    pub online: Option<u64>,
    pub expires_at: Option<String>,
    /// Der Server verlangt, erst seine Regeln zu bestätigen
    pub verification: bool,
    /// Schon Mitglied, in der Gruppe oder befreundet (aus der Sitzung)
    pub joined: bool,
}

impl InviteView {
    pub fn from_value(v: &Value) -> Option<Self> {
        let code = str_field(v, "code").filter(|c| valid_invite_code(c))?;
        let g = &v["guild"];
        let c = &v["channel"];
        let inviter = &v["inviter"];
        Some(Self {
            code,
            guild_id: id_field(g, "id").or_else(|| id_field(v, "guild_id")),
            guild_name: str_field(g, "name"),
            guild_icon: str_field(g, "icon"),
            guild_description: str_field(g, "description"),
            channel_id: id_field(c, "id"),
            channel_name: str_field(c, "name"),
            channel_icon: str_field(c, "icon"),
            kind: v["type"].as_u64().unwrap_or(0).min(2) as u8,
            inviter: str_field(inviter, "global_name").or_else(|| str_field(inviter, "username")),
            inviter_id: id_field(inviter, "id"),
            inviter_avatar: str_field(inviter, "avatar"),
            recipients: c["recipients"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|r| str_field(r, "global_name").or_else(|| str_field(r, "username")))
                .take(10)
                .collect(),
            members: v["approximate_member_count"].as_u64(),
            online: v["approximate_presence_count"].as_u64(),
            expires_at: str_field(v, "expires_at"),
            verification: g["features"]
                .as_array()
                .is_some_and(|f| f.iter().any(|x| x.as_str() == Some("MEMBER_VERIFICATION_GATE_ENABLED"))),
            joined: false,
        })
    }
}

/// Gültigkeit einer neuen Einladung: 30 min, 1 h, 6 h, 12 h, 1 Tag, 7 Tage oder nie (0).
pub const INVITE_AGES: [u32; 7] = [1800, 3600, 21_600, 43_200, 86_400, 604_800, 0];
/// Höchstzahl der Benutzungen: unbegrenzt (0), 1, 5, 10, 25, 50, 100.
pub const INVITE_USES: [u32; 7] = [0, 1, 5, 10, 25, 50, 100];

pub fn invite_body(max_age: u32, max_uses: u32) -> Result<Value> {
    if !INVITE_AGES.contains(&max_age) || !INVITE_USES.contains(&max_uses) {
        return Err(Error::Invalid(tr("core.error.badInput")));
    }
    Ok(json!({ "max_age": max_age, "max_uses": max_uses, "temporary": false, "flags": 0 }))
}

// ------------------------------------------------------- Benachrichtigungen

/// Stummschalt-Dauern in Sekunden; `-1` = bis ich es wieder einschalte.
pub const MUTE_DURATIONS: [i64; 6] = [900, 3600, 10_800, 28_800, 86_400, -1];

/// `mute_config` für eine Dauer (Sekunden, `-1` = unbegrenzt).
pub fn mute_config(seconds: i64) -> Result<Value> {
    if !MUTE_DURATIONS.contains(&seconds) {
        return Err(Error::Invalid(tr("core.error.badInput")));
    }
    let end = (seconds > 0).then(|| snowflake::format_iso8601_ms(snowflake::now_ms() + seconds as u64 * 1000));
    Ok(json!({ "selected_time_window": seconds, "end_time": end }))
}

/// Was in `PATCH /users/@me/guilds/{id}/settings` geändert werden soll.
#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NotifyChange {
    /// Bestimmter Kanal (sonst der ganze Server)
    pub channel_id: Option<String>,
    /// Stummschalten (mit Dauer in Sekunden) oder Stummschaltung aufheben
    pub muted: Option<bool>,
    pub duration: Option<i64>,
    /// 0 = alle Nachrichten, 1 = nur Erwähnungen, 2 = nichts, 3 = wie Server (nur Kanäle)
    pub level: Option<u8>,
    pub suppress_everyone: Option<bool>,
    pub suppress_roles: Option<bool>,
}

impl NotifyChange {
    pub fn body(&self) -> Result<Value> {
        let mut target = json!({});
        if let Some(m) = self.muted {
            target["muted"] = json!(m);
            target["mute_config"] = if m { mute_config(self.duration.unwrap_or(-1))? } else { Value::Null };
        }
        if let Some(level) = self.level {
            let max = if self.channel_id.is_some() { 3 } else { 2 };
            if level > max {
                return Err(Error::Invalid(tr("core.error.badInput")));
            }
            target["message_notifications"] = json!(level);
        }
        match &self.channel_id {
            Some(cid) => {
                if !snowflake::is_valid(cid) || self.suppress_everyone.is_some() || self.suppress_roles.is_some() {
                    return Err(Error::Invalid(tr("core.error.badInput")));
                }
                if target.as_object().is_some_and(|o| o.is_empty()) {
                    return Err(Error::Invalid(tr("core.error.badInput")));
                }
                Ok(json!({ "channel_overrides": { cid.as_str(): target } }))
            }
            None => {
                if let Some(v) = self.suppress_everyone {
                    target["suppress_everyone"] = json!(v);
                }
                if let Some(v) = self.suppress_roles {
                    target["suppress_roles"] = json!(v);
                }
                if target.as_object().is_some_and(|o| o.is_empty()) {
                    return Err(Error::Invalid(tr("core.error.badInput")));
                }
                Ok(target)
            }
        }
    }
}

// ------------------------------------------------------------ Server-Ordner

/// Ein Eintrag der Leiste, wie ihn die Oberfläche schickt: Ordner (mit `id`)
/// oder ein einzelner Server (`id` leer, genau ein Server).
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct FolderEdit {
    pub id: Option<String>,
    pub name: Option<String>,
    pub color: Option<u32>,
    pub guild_ids: Vec<String>,
}

/// Baut `guild_folders` für `PATCH /users/@me/settings`. Jeder bekannte Server
/// muss genau einmal vorkommen (fehlende werden oben ergänzt).
pub fn folders_body(edits: &[FolderEdit], known: &[String]) -> Result<Value> {
    let mut seen: Vec<&str> = Vec::new();
    let mut out = Vec::new();
    // Neue Ordner (und alte ohne ID) bekommen eine freie Zufallszahl wie bei Discord
    let mut used: Vec<u64> = edits.iter().filter_map(|e| e.id.as_deref()?.parse().ok()).collect();
    for e in edits {
        let ids: Vec<&String> = e.guild_ids.iter().filter(|g| known.contains(g)).collect();
        for g in &ids {
            if seen.contains(&g.as_str()) {
                return Err(Error::Invalid(tr("core.error.badInput")));
            }
            seen.push(g.as_str());
        }
        if ids.is_empty() {
            continue;
        }
        match &e.id {
            None => {
                if ids.len() != 1 {
                    return Err(Error::Invalid(tr("core.error.badInput")));
                }
                out.push(json!({ "id": null, "name": null, "color": null, "guild_ids": ids }));
            }
            Some(id) => {
                // Ordner-IDs sind Zahlen (Discord: zufällig, < 2^32)
                let num: u64 = match id.parse() {
                    Ok(n) if n <= u64::from(u32::MAX) => n,
                    _ => loop {
                        let n = u64::from(fastrand::u32(1..i32::MAX as u32));
                        if !used.contains(&n) {
                            used.push(n);
                            break n;
                        }
                    },
                };
                let name = match &e.name {
                    Some(n) => clean_text(n, 100, || tr("core.error.folderName"))?,
                    None => None,
                };
                if e.color.is_some_and(|c| c > 0xFF_FF_FF) {
                    return Err(Error::Invalid(tr("core.error.badInput")));
                }
                out.push(json!({ "id": num, "name": name, "color": e.color, "guild_ids": ids }));
            }
        }
    }
    let missing: Vec<Value> = known
        .iter()
        .filter(|g| !seen.contains(&g.as_str()))
        .map(|g| json!({ "id": null, "name": null, "color": null, "guild_ids": [g] }))
        .collect();
    let all: Vec<Value> = missing.into_iter().chain(out).collect();
    Ok(json!({ "guild_folders": all }))
}

// ------------------------------------------------------------------ Profil

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProfileChange {
    /// Anzeigename (leer = Benutzername anzeigen)
    pub global_name: Option<String>,
    /// Neues Bild als data:-URL; `remove_avatar` entfernt es
    pub avatar: Option<String>,
    #[serde(default)]
    pub remove_avatar: bool,
    pub bio: Option<String>,
    pub pronouns: Option<String>,
}

/// Größte Bilddatei (data:-URL) für Avatare und Server-Symbole.
pub const MAX_IMAGE_DATA_URL: usize = 11 * 1024 * 1024;

pub fn check_image_data_url(url: &str) -> Result<()> {
    let ok = ["data:image/png;base64,", "data:image/jpeg;base64,", "data:image/gif;base64,", "data:image/webp;base64,"]
        .iter()
        .any(|p| url.starts_with(p));
    if !ok || url.len() > MAX_IMAGE_DATA_URL {
        return Err(Error::Invalid(tr("core.error.badImage")));
    }
    Ok(())
}

impl ProfileChange {
    /// (Body für `/users/@me`, Body für `/users/@me/profile`) – leere Teile entfallen.
    pub fn bodies(&self) -> Result<(Option<Value>, Option<Value>)> {
        let mut user = json!({});
        if let Some(n) = &self.global_name {
            user["global_name"] = json!(clean_text(n, 32, || tr("core.error.displayName"))?);
        }
        if self.remove_avatar {
            user["avatar"] = Value::Null;
        } else if let Some(a) = &self.avatar {
            check_image_data_url(a)?;
            user["avatar"] = json!(a);
        }
        let mut profile = json!({});
        if let Some(b) = &self.bio {
            profile["bio"] = json!(clean_text(b, 190, || tr("core.error.bioTooLong"))?.unwrap_or_default());
        }
        if let Some(p) = &self.pronouns {
            profile["pronouns"] = json!(clean_text(p, 40, || tr("core.error.pronounsTooLong"))?.unwrap_or_default());
        }
        let some = |v: Value| v.as_object().is_some_and(|o| !o.is_empty()).then_some(v);
        Ok((some(user), some(profile)))
    }
}

/// Server-Spitzname: höchstens 32 Zeichen; leer entfernt ihn.
pub fn nick_body(nick: &str) -> Result<Value> {
    Ok(json!({ "nick": clean_text(nick, 32, || tr("core.error.nickTooLong"))? }))
}

// --------------------------------------------------------------- Moderation

/// Timeout-Dauern in Sekunden (60 s bis 1 Woche); höchstens 28 Tage erlaubt Discord.
pub const TIMEOUT_DURATIONS: [u64; 6] = [60, 300, 600, 3600, 86_400, 604_800];
/// Nachrichten beim Bannen löschen: keine, 1 h, 6 h, 12 h, 24 h, 3 Tage, 7 Tage.
pub const BAN_DELETE: [u64; 7] = [0, 3600, 21_600, 43_200, 86_400, 259_200, 604_800];

pub fn timeout_body(seconds: Option<u64>) -> Result<Value> {
    let until = match seconds {
        None => Value::Null,
        Some(s) if TIMEOUT_DURATIONS.contains(&s) => json!(snowflake::format_iso8601_ms(snowflake::now_ms() + s * 1000)),
        Some(_) => return Err(Error::Invalid(tr("core.error.badInput"))),
    };
    Ok(json!({ "communication_disabled_until": until }))
}

pub fn ban_body(delete_seconds: u64) -> Result<Value> {
    if !BAN_DELETE.contains(&delete_seconds) {
        return Err(Error::Invalid(tr("core.error.badInput")));
    }
    Ok(json!({ "delete_message_seconds": delete_seconds }))
}

/// Grund fürs Audit-Log (Header, URL-kodiert, höchstens 512 Zeichen).
pub fn audit_reason(reason: Option<&str>) -> Result<Option<String>> {
    let Some(r) = reason else { return Ok(None) };
    let Some(r) = clean_text(r, 512, || tr("core.error.reasonTooLong"))? else { return Ok(None) };
    Ok(Some(url_encode(&r)))
}

fn url_encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

// ------------------------------------------------------ Kanäle und Server

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ChannelChange {
    pub name: Option<String>,
    pub topic: Option<String>,
    pub slowmode: Option<u32>,
    pub nsfw: Option<bool>,
}

/// Langsamer Modus: aus, 5 s, 10 s, 15 s, 30 s, 1 min, 2 min, 5 min, 10 min, 15 min, 30 min, 1 h, 2 h, 6 h.
pub const SLOWMODES: [u32; 14] = [0, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 21_600];

/// Kanalname wie Discord: Text- und Forenkanäle klein, Leerzeichen → `-`.
pub fn channel_name(name: &str, kind: u8) -> Result<String> {
    let n = name.trim();
    let n = if matches!(kind, 0 | 5 | 15 | 16) {
        n.to_lowercase().split_whitespace().collect::<Vec<_>>().join("-")
    } else {
        n.to_string()
    };
    let len = n.chars().count();
    if !(1..=100).contains(&len) {
        return Err(Error::Invalid(tr("core.error.channelName")));
    }
    Ok(n)
}

impl ChannelChange {
    pub fn body(&self, kind: u8) -> Result<Value> {
        let mut b = json!({});
        if let Some(n) = &self.name {
            b["name"] = json!(channel_name(n, kind)?);
        }
        if let Some(t) = &self.topic {
            b["topic"] = json!(clean_text(t, if kind == 15 { 4096 } else { 1024 }, || tr("core.error.topicTooLong"))?);
        }
        if let Some(s) = self.slowmode {
            if !SLOWMODES.contains(&s) {
                return Err(Error::Invalid(tr("core.error.badInput")));
            }
            b["rate_limit_per_user"] = json!(s);
        }
        if let Some(v) = self.nsfw {
            b["nsfw"] = json!(v);
        }
        if b.as_object().is_some_and(|o| o.is_empty()) {
            return Err(Error::Invalid(tr("core.error.badInput")));
        }
        Ok(b)
    }
}

/// Neuer Kanal: Text (0), Sprache (2), Kategorie (4), Ankündigung (5) oder Forum (15).
pub fn create_channel_body(name: &str, kind: u8, parent_id: Option<&str>) -> Result<Value> {
    if !matches!(kind, 0 | 2 | 4 | 5 | 15) {
        return Err(Error::Invalid(tr("core.error.badInput")));
    }
    let mut b = json!({ "name": channel_name(name, kind)?, "type": kind });
    if let Some(p) = parent_id {
        if kind == 4 || !snowflake::is_valid(p) {
            return Err(Error::Invalid(tr("core.error.badInput")));
        }
        b["parent_id"] = json!(p);
    }
    Ok(b)
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GuildChange {
    pub name: Option<String>,
    pub icon: Option<String>,
    #[serde(default)]
    pub remove_icon: bool,
}

impl GuildChange {
    pub fn body(&self) -> Result<Value> {
        let mut b = json!({});
        if let Some(n) = &self.name {
            let n = n.trim();
            if !(2..=100).contains(&n.chars().count()) {
                return Err(Error::Invalid(tr("core.error.guildName")));
            }
            b["name"] = json!(n);
        }
        if self.remove_icon {
            b["icon"] = Value::Null;
        } else if let Some(i) = &self.icon {
            check_image_data_url(i)?;
            b["icon"] = json!(i);
        }
        if b.as_object().is_some_and(|o| o.is_empty()) {
            return Err(Error::Invalid(tr("core.error.badInput")));
        }
        Ok(b)
    }
}

// --------------------------------------------------------- Gruppen-DMs

/// Neue Gruppe: 2–9 andere Personen (Discord: höchstens 10 mit dir).
pub fn group_body(user_ids: &[String]) -> Result<Value> {
    let mut ids: Vec<&String> = Vec::new();
    for id in user_ids {
        if !snowflake::is_valid(id) {
            return Err(Error::Invalid(tr("core.error.badInput")));
        }
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    if !(2..=9).contains(&ids.len()) {
        return Err(Error::Invalid(tr("core.error.groupSize")));
    }
    Ok(json!({ "recipients": ids }))
}


// ------------------------------------------------------------- Status-Text

/// Status-Text: höchstens 128 Zeichen (Discord).
pub const STATUS_TEXT_MAX: usize = 128;
/// Längste Ablaufzeit eines Status-Texts in Sekunden (eine Woche).
pub const STATUS_EXPIRY_MAX: u64 = 604_800;

/// Unicode-Emoji für Status oder Umfrage: kurz, keine Buchstaben, Ziffern,
/// Leer- oder Steuerzeichen und nichts, was nach Markdown oder Erwähnung aussieht.
pub fn clean_emoji(emoji: &str) -> Result<Option<String>> {
    let e = emoji.trim();
    if e.is_empty() {
        return Ok(None);
    }
    let bad = |c: char| c.is_ascii() && c != '#' && c != '*' && !c.is_ascii_digit() || c.is_whitespace() || c.is_control();
    if e.len() > 64 || e.chars().count() > 16 || e.chars().any(bad) || e.is_ascii() {
        return Err(Error::Invalid(tr("core.error.invalidEmoji")));
    }
    Ok(Some(e.to_string()))
}

/// Neuer Status-Text; ohne Text und Emoji wird er gelöscht (`None`).
/// `emoji` ist ein Unicode-Emoji oder mit `emoji_id` der Name eines Server-Emojis (Nitro).
/// `expires_in` in Sekunden (60 s bis 1 Woche), ohne läuft er nicht ab.
pub fn custom_status(
    text: Option<&str>,
    emoji: Option<&str>,
    emoji_id: Option<&str>,
    expires_in: Option<u64>,
    now_ms: u64,
) -> Result<Option<CustomStatus>> {
    // Zeilenumbrüche gibt es im Status nicht
    let text: Option<String> = text.map(|t| t.chars().map(|c| if c.is_control() { ' ' } else { c }).collect());
    let text = match text {
        Some(t) => clean_text(&t, STATUS_TEXT_MAX, || tr("core.error.statusTooLong"))?,
        None => None,
    };
    let (emoji_name, emoji_id) = match (emoji, emoji_id.filter(|id| !id.is_empty())) {
        (Some(name), Some(id)) => {
            let name_ok = (2..=32).contains(&name.len()) && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
            if !name_ok || !snowflake::is_valid(id) {
                return Err(Error::Invalid(tr("core.error.invalidEmoji")));
            }
            (Some(name.to_string()), Some(id.to_string()))
        }
        (Some(e), None) => (clean_emoji(e)?, None),
        (None, Some(_)) => return Err(Error::Invalid(tr("core.error.invalidEmoji"))),
        (None, None) => (None, None),
    };
    if text.is_none() && emoji_name.is_none() {
        return Ok(None);
    }
    let expires_at = match expires_in {
        None => None,
        Some(s) if (60..=STATUS_EXPIRY_MAX).contains(&s) => Some(now_ms + s * 1000),
        Some(_) => return Err(Error::Invalid(tr("core.error.badInput"))),
    };
    Ok(Some(CustomStatus { text, emoji_name, emoji_id, expires_at }))
}

// ---------------------------------------------------------------- Umfragen

/// Laufzeiten, die Discord anbietet (Stunden): 1 h, 4 h, 8 h, 1 Tag, 3 Tage, 1 Woche, 2 Wochen.
pub const POLL_DURATIONS: [u32; 7] = [1, 4, 8, 24, 72, 168, 336];
pub const POLL_QUESTION_MAX: usize = 300;
pub const POLL_ANSWER_MAX: usize = 55;
pub const POLL_ANSWERS_MAX: usize = 10;

#[derive(Debug, Clone, Deserialize)]
pub struct PollAnswer {
    pub text: String,
    #[serde(default)]
    pub emoji: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PollDraft {
    pub question: String,
    pub answers: Vec<PollAnswer>,
    pub duration: u32,
    #[serde(default)]
    pub multiselect: bool,
}

/// Prüft eine neue Umfrage und baut das `poll`-Objekt der Nachricht.
pub fn poll_body(draft: &PollDraft) -> Result<Value> {
    let question = clean_text(&draft.question, POLL_QUESTION_MAX, || tr("core.error.pollQuestion"))?
        .ok_or_else(|| Error::Invalid(tr("core.error.pollQuestion")))?;
    let mut answers = Vec::new();
    for a in &draft.answers {
        let Some(text) = clean_text(&a.text, POLL_ANSWER_MAX, || tr("core.error.pollAnswer"))? else { continue };
        let mut media = json!({ "text": text });
        if let Some(e) = a.emoji.as_deref().map(clean_emoji).transpose()?.flatten() {
            media["emoji"] = json!({ "name": e });
        }
        answers.push(json!({ "poll_media": media }));
    }
    if !(2..=POLL_ANSWERS_MAX).contains(&answers.len()) {
        return Err(Error::Invalid(tr("core.error.pollAnswers")));
    }
    if !POLL_DURATIONS.contains(&draft.duration) {
        return Err(Error::Invalid(tr("core.error.badInput")));
    }
    Ok(json!({
        "question": { "text": question },
        "answers": answers,
        "duration": draft.duration,
        "allow_multiselect": draft.multiselect,
        "layout_type": 1,
    }))
}

// ------------------------------------------------------------- Bannliste

#[derive(Debug, Clone, Serialize)]
pub struct BanView {
    pub user: User,
    pub reason: Option<String>,
}

/// Antwort von `GET /guilds/{id}/bans`.
pub fn ban_views(v: &Value) -> Vec<BanView> {
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|b| {
            Some(BanView {
                user: User::from_value(&b["user"])?,
                reason: str_field(b, "reason").map(|r| r.trim().to_string()).filter(|r| !r.is_empty()),
            })
        })
        .collect()
}

// ------------------------------------------------- Serverregeln (Prüfung)

/// Ein Feld der Mitgliedschaftsprüfung.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct VerificationField {
    /// `TERMS`, `TEXT_INPUT`, `PARAGRAPH` oder `MULTIPLE_CHOICE`
    pub kind: String,
    pub label: String,
    pub description: Option<String>,
    /// Bei `TERMS`: die Regeln
    pub values: Vec<String>,
    /// Bei `MULTIPLE_CHOICE`: die Antworten
    pub choices: Vec<String>,
    pub required: bool,
    pub placeholder: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct VerificationForm {
    pub description: Option<String>,
    pub fields: Vec<VerificationField>,
    /// Andere Felder als Regeln prüft der Server von Hand (Anfrage statt sofort drin)
    pub manual: bool,
}

const VERIFY_KINDS: [&str; 4] = ["TERMS", "TEXT_INPUT", "PARAGRAPH", "MULTIPLE_CHOICE"];

fn str_list(v: &Value) -> Vec<String> {
    v.as_array().into_iter().flatten().filter_map(|x| x.as_str().map(str::to_string)).collect()
}

/// Antwort von `GET /guilds/{id}/member-verification` fürs Anzeigen.
pub fn verification_form(v: &Value) -> VerificationForm {
    let fields: Vec<VerificationField> = v["form_fields"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|f| VerificationField {
            kind: f["field_type"].as_str().unwrap_or_default().to_string(),
            label: str_field(f, "label").unwrap_or_default(),
            description: str_field(f, "description").filter(|d| !d.trim().is_empty()),
            values: str_list(&f["values"]),
            choices: str_list(&f["choices"]),
            required: f["required"].as_bool().unwrap_or(true),
            placeholder: str_field(f, "placeholder"),
        })
        .collect();
    VerificationForm {
        description: str_field(v, "description").filter(|d| !d.trim().is_empty()),
        manual: fields.iter().any(|f| f.kind != "TERMS"),
        fields,
    }
}

/// Körper für `PUT /guilds/{id}/requests/@me`: alle Felder des Formulars,
/// jeweils mit Antwort (`answers` in derselben Reihenfolge wie die Felder).
pub fn verification_body(form: &Value, answers: &[Value]) -> Result<Value> {
    let fields = form["form_fields"].as_array().cloned().unwrap_or_default();
    if fields.len() != answers.len() {
        return Err(Error::Invalid(tr("core.error.badInput")));
    }
    let mut out = Vec::new();
    for (f, a) in fields.into_iter().zip(answers) {
        let kind = f["field_type"].as_str().unwrap_or_default();
        let required = f["required"].as_bool().unwrap_or(true);
        let response = match kind {
            "TERMS" => match a.as_bool() {
                Some(true) => json!(true),
                _ if required => return Err(Error::Invalid(tr("core.error.rulesNotAccepted"))),
                _ => Value::Null,
            },
            "TEXT_INPUT" | "PARAGRAPH" => {
                let max = if kind == "TEXT_INPUT" { 150 } else { 1000 };
                let text = a.as_str().unwrap_or_default().trim();
                if text.chars().count() > max {
                    return Err(Error::Invalid(tr("core.error.answerTooLong")));
                }
                if text.is_empty() {
                    if required {
                        return Err(Error::Invalid(tr("core.error.answerMissing")));
                    }
                    Value::Null
                } else {
                    json!(text)
                }
            }
            "MULTIPLE_CHOICE" => {
                let n = f["choices"].as_array().map_or(0, Vec::len) as u64;
                match a.as_u64() {
                    Some(i) if i < n => json!(i),
                    None if !required && a.is_null() => Value::Null,
                    _ => return Err(Error::Invalid(tr("core.error.answerMissing"))),
                }
            }
            // Unbekannte Felder (z. B. das alte VERIFICATION) gehen hier nicht
            _ if required => return Err(Error::Other(tr("core.error.rulesUnsupported"))),
            _ => Value::Null,
        };
        let mut field = f.clone();
        if !response.is_null() {
            field["response"] = response;
        }
        out.push(field);
    }
    Ok(json!({ "version": form["version"].clone(), "form_fields": out }))
}

/// Ob Rostfrei das Formular ausfüllen kann (nur bekannte Feldarten).
pub fn verification_supported(form: &VerificationForm) -> bool {
    form.fields.iter().all(|f| VERIFY_KINDS.contains(&f.kind.as_str()) || !f.required)
}

// -------------------------------------------------------------- Notizen

/// Höchstlänge einer Notiz.
pub const NOTE_MAX: usize = 256;

/// Notiz bereinigen; leer = löschen.
pub fn clean_note(text: &str) -> Result<Option<String>> {
    let t = text.trim();
    if t.chars().count() > NOTE_MAX {
        return Err(Error::Invalid(tr("core.error.noteTooLong")));
    }
    Ok((!t.is_empty()).then(|| t.chars().map(|c| if c.is_control() && c != '\n' { ' ' } else { c }).collect()))
}

// --------------------------------------------------------- Reaktionsliste

/// Jemand, der mit einem Emoji reagiert hat.
#[derive(Debug, Clone, Serialize)]
pub struct Reactor {
    pub user: User,
    /// Anzeigename (auf Servern der Spitzname)
    pub name: String,
}

/// Antwort von `GET …/reactions/{emoji}`; `name_of` liefert Spitznamen.
pub fn reactors(v: &Value, name_of: impl Fn(&User) -> Option<String>) -> Vec<Reactor> {
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(User::from_value)
        .map(|u| Reactor { name: name_of(&u).unwrap_or_else(|| u.display_name().to_string()), user: u })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn custom_status_checks() {
        let now = 1_000_000;
        let cs = custom_status(Some("  Kaffee\npause "), Some("☕"), None, Some(1800), now).expect("ok").expect("set");
        assert_eq!(cs.text.as_deref(), Some("Kaffee pause"));
        assert_eq!(cs.emoji_name.as_deref(), Some("☕"));
        assert_eq!(cs.expires_at, Some(now + 1_800_000));
        assert!(cs.active(now) && !cs.active(now + 1_800_000));
        assert_eq!(cs.activity()["type"], 4);
        assert_eq!(cs.activity()["name"], "Custom Status");
        assert_eq!(cs.activity()["emoji"]["name"], "☕");
        assert!(cs.settings_value()["expires_at"].as_str().is_some_and(|t| t.ends_with('Z')));
        // Nur Emoji, ohne Ablauf
        let e = custom_status(Some("  "), Some("🎮"), None, None, now).expect("ok").expect("set");
        assert!(e.text.is_none() && e.expires_at.is_none() && e.activity()["state"].is_null());
        // Leer: löschen
        assert!(custom_status(Some(""), Some(""), None, Some(60), now).expect("ok").is_none());
        assert!(custom_status(None, None, None, None, now).expect("ok").is_none());
        // Zu lang, falsches Emoji, falsche Dauer
        assert!(custom_status(Some(&"x".repeat(129)), None, None, None, now).is_err());
        assert!(custom_status(Some(&"ä".repeat(128)), None, None, None, now).is_ok());
        assert!(custom_status(None, Some("abc"), None, None, now).is_err());
        assert!(custom_status(None, Some("<:x:1>"), None, None, now).is_err());
        assert!(custom_status(Some("a"), None, None, Some(30), now).is_err());
        assert!(custom_status(Some("a"), None, None, Some(STATUS_EXPIRY_MAX + 1), now).is_err());
        // Server-Emoji (Nitro): Name und ID
        let c = custom_status(None, Some("party_blob"), Some("123456"), None, now).expect("ok").expect("set");
        assert_eq!((c.emoji_name.as_deref(), c.emoji_id.as_deref()), (Some("party_blob"), Some("123456")));
        assert!(custom_status(None, Some("party blob"), Some("123456"), None, now).is_err());
        assert!(custom_status(None, Some("blob"), Some("12a"), None, now).is_err());
        assert!(custom_status(None, None, Some("123456"), None, now).is_err());
    }

    #[test]
    fn emoji_checks() {
        for ok in ["😀", "👍🏽", "👨‍👩‍👧", "🇩🇪", "1️⃣", "#️⃣", "❤️"] {
            assert!(clean_emoji(ok).expect(ok).is_some(), "{ok}");
        }
        for bad in ["a", "1", "#", ":)", "😀 😀", "@everyone", "😀\u{7}"] {
            assert!(clean_emoji(bad).is_err(), "{bad}");
        }
        assert!(clean_emoji(" ").expect("leer").is_none());
    }

    #[test]
    fn custom_status_from_settings() {
        let v = json!({"text": "Hi", "emoji_name": null, "emoji_id": "123", "expires_at": "2030-01-01T00:00:00+00:00"});
        let cs = CustomStatus::from_settings(&v).expect("set");
        assert_eq!(cs.emoji_id.as_deref(), Some("123"));
        assert!(cs.expires_at.is_some());
        assert!(CustomStatus::from_settings(&Value::Null).is_none());
        assert!(CustomStatus::from_settings(&json!({"text": " "})).is_none());
        // Server-Emoji: nur die ID geht an die Einstellungen
        let with_name = CustomStatus { emoji_name: Some("blob".into()), ..cs };
        assert!(with_name.settings_value()["emoji_name"].is_null());
        assert_eq!(with_name.activity()["emoji"]["id"], "123");
    }

    #[test]
    fn poll_checks() {
        let answer = |t: &str| PollAnswer { text: t.into(), emoji: None };
        let mut draft = PollDraft {
            question: " Pizza? ".into(),
            answers: vec![answer("Ja"), answer("  "), PollAnswer { text: "Nein".into(), emoji: Some("🍕".into()) }],
            duration: 24,
            multiselect: true,
        };
        let p = poll_body(&draft).expect("ok");
        assert_eq!(p["question"]["text"], "Pizza?");
        assert_eq!(p["answers"].as_array().map(Vec::len), Some(2));
        assert_eq!(p["answers"][1]["poll_media"]["emoji"]["name"], "🍕");
        assert_eq!(p["duration"], 24);
        assert_eq!(p["allow_multiselect"], true);
        assert_eq!(p["layout_type"], 1);
        draft.duration = 5;
        assert!(poll_body(&draft).is_err());
        draft.duration = 1;
        draft.answers.truncate(1);
        assert!(poll_body(&draft).is_err());
        draft.answers = (0..11).map(|i| answer(&format!("A{i}"))).collect();
        assert!(poll_body(&draft).is_err());
        draft.answers = vec![answer("a"), answer(&"b".repeat(56))];
        assert!(poll_body(&draft).is_err());
        draft.answers = vec![answer("a"), answer("b")];
        draft.question = "x".repeat(301);
        assert!(poll_body(&draft).is_err());
        draft.question = "  ".into();
        assert!(poll_body(&draft).is_err());
    }

    #[test]
    fn bans_from_api() {
        let v = json!([
            {"user": {"id": "5", "username": "troll"}, "reason": "Spam"},
            {"user": {"id": "6", "username": "x"}, "reason": "  "},
            {"user": {}, "reason": "kaputt"}
        ]);
        let bans = ban_views(&v);
        assert_eq!(bans.len(), 2);
        assert_eq!(bans[0].reason.as_deref(), Some("Spam"));
        assert!(bans[1].reason.is_none());
    }

    #[test]
    fn invite_codes_from_links() {
        assert_eq!(parse_invite("https://discord.gg/rust-lang").as_deref(), Some("rust-lang"));
        assert_eq!(parse_invite("discord.com/invite/AbC123?event=1").as_deref(), Some("AbC123"));
        assert_eq!(parse_invite("https://discordapp.com/invite/xyz/").as_deref(), Some("xyz"));
        assert_eq!(parse_invite("https://canary.discord.com/invite/Q1").as_deref(), Some("Q1"));
        assert_eq!(parse_invite("  AbCdEf  ").as_deref(), Some("AbCdEf"));
        assert_eq!(parse_invite("https://example.org/invite/abc"), None);
        assert_eq!(parse_invite("discord.gg/../../x"), None);
        assert_eq!(parse_invite("a"), None);
        assert_eq!(
            find_invites("komm rein: https://discord.gg/abc und <https://discord.com/invite/abc> oder discord.gg/zweiter!"),
            ["abc"]
        );
        assert_eq!(find_invites("(discord.gg/eins) discord.gg/zwei"), ["eins", "zwei"]);
    }

    #[test]
    fn invite_view_and_body() {
        let v = json!({"code": "abc", "type": 0, "guild": {"id": "1", "name": "Rust", "icon": null},
            "channel": {"id": "2", "name": "allgemein"}, "inviter": {"username": "mara"},
            "approximate_member_count": 120, "approximate_presence_count": 30});
        let i = InviteView::from_value(&v).expect("Einladung");
        assert_eq!((i.guild_name.as_deref(), i.members, i.inviter.as_deref()), (Some("Rust"), Some(120), Some("mara")));
        assert!(!i.verification);
        assert!(InviteView::from_value(&json!({"code": "../x"})).is_none());
        // Gruppe und Freundschaftseinladung
        let group = InviteView::from_value(&json!({"code": "grp", "type": 1, "guild": null,
            "channel": {"id": "9", "name": "Wochenende", "icon": "abc", "recipients": [{"id": "5", "username": "lea"}, {"id": "6", "username": "kai", "global_name": "Kai"}]},
            "inviter": {"id": "5", "username": "lea", "avatar": "av"}})).expect("Gruppe");
        assert_eq!((group.kind, group.channel_id.as_deref(), group.recipients.clone()), (1, Some("9"), vec!["lea".to_string(), "Kai".to_string()]));
        assert_eq!((group.inviter_id.as_deref(), group.inviter_avatar.as_deref()), (Some("5"), Some("av")));
        let friend = InviteView::from_value(&json!({"code": "frd", "type": 2, "channel": null, "inviter": {"id": "7", "username": "ben"}})).expect("Freund");
        assert_eq!((friend.kind, friend.guild_id, friend.inviter.as_deref()), (2, None, Some("ben")));
        let gated = InviteView::from_value(&json!({"code": "rules", "type": 0, "guild": {"id": "1", "name": "R", "features": ["COMMUNITY", "MEMBER_VERIFICATION_GATE_ENABLED"]}})).expect("Regeln");
        assert!(gated.verification);
        assert_eq!(invite_body(86_400, 0).expect("ok")["max_age"], 86_400);
        assert!(invite_body(5, 0).is_err());
    }

    #[test]
    fn notify_bodies() {
        let mute = NotifyChange { muted: Some(true), duration: Some(3600), ..Default::default() };
        let b = mute.body().expect("ok");
        assert_eq!(b["muted"], true);
        assert_eq!(b["mute_config"]["selected_time_window"], 3600);
        assert!(b["mute_config"]["end_time"].as_str().is_some_and(|t| t.ends_with('Z')));
        let forever = NotifyChange { muted: Some(true), duration: Some(-1), ..Default::default() }.body().expect("ok");
        assert!(forever["mute_config"]["end_time"].is_null());
        let unmute = NotifyChange { muted: Some(false), ..Default::default() }.body().expect("ok");
        assert!(unmute["mute_config"].is_null());
        let ch = NotifyChange { channel_id: Some("123".into()), level: Some(3), ..Default::default() }.body().expect("ok");
        assert_eq!(ch["channel_overrides"]["123"]["message_notifications"], 3);
        assert!(NotifyChange { level: Some(3), ..Default::default() }.body().is_err());
        assert!(NotifyChange { muted: Some(true), duration: Some(7), ..Default::default() }.body().is_err());
        assert!(NotifyChange::default().body().is_err());
        let s = NotifyChange { suppress_everyone: Some(true), ..Default::default() }.body().expect("ok");
        assert_eq!(s, json!({"suppress_everyone": true}));
    }

    #[test]
    fn folder_bodies() {
        let known: Vec<String> = ["1", "2", "3", "4"].iter().map(|s| s.to_string()).collect();
        let edits = vec![
            FolderEdit { id: None, name: None, color: None, guild_ids: vec!["3".into()] },
            FolderEdit { id: Some("77".into()), name: Some(" Spiele ".into()), color: Some(0xff0000), guild_ids: vec!["1".into(), "2".into(), "9".into()] },
        ];
        let b = folders_body(&edits, &known).expect("ok");
        let f = b["guild_folders"].as_array().expect("Liste");
        // Fehlender Server 4 oben, dann wie geschickt
        assert_eq!(f[0]["guild_ids"], json!(["4"]));
        assert_eq!(f[1]["guild_ids"], json!(["3"]));
        assert_eq!(f[2], json!({"id": 77, "name": "Spiele", "color": 0xff0000, "guild_ids": ["1", "2"]}));
        let dup = vec![FolderEdit { id: None, name: None, color: None, guild_ids: vec!["1".into()] }; 2];
        assert!(folders_body(&dup, &known).is_err());
        let two = vec![FolderEdit { id: None, name: None, color: None, guild_ids: vec!["1".into(), "2".into()] }];
        assert!(folders_body(&two, &known).is_err());
        // Neuer Ordner: Zufalls-ID
        let fresh = vec![FolderEdit { id: Some("neu".into()), name: None, color: None, guild_ids: vec!["1".into(), "2".into()] }];
        let b = folders_body(&fresh, &known).expect("ok");
        assert!(b["guild_folders"][2]["id"].as_u64().is_some_and(|n| n > 0 && n < 1 << 31));
        let color = vec![FolderEdit { id: Some("5".into()), name: None, color: Some(0x1000000), guild_ids: vec!["1".into()] }];
        assert!(folders_body(&color, &known).is_err());
    }

    #[test]
    fn profile_and_moderation_bodies() {
        let p = ProfileChange { global_name: Some("  Rosti ".into()), bio: Some("Hallo".into()), ..Default::default() };
        let (user, profile) = p.bodies().expect("ok");
        assert_eq!(user, Some(json!({"global_name": "Rosti"})));
        assert_eq!(profile, Some(json!({"bio": "Hallo"})));
        let clear = ProfileChange { global_name: Some(" ".into()), remove_avatar: true, ..Default::default() };
        assert_eq!(clear.bodies().expect("ok").0, Some(json!({"global_name": null, "avatar": null})));
        assert!(ProfileChange { avatar: Some("data:text/html;base64,AA".into()), ..Default::default() }.bodies().is_err());
        assert!(ProfileChange { bio: Some("x".repeat(191)), ..Default::default() }.bodies().is_err());
        assert_eq!(ProfileChange::default().bodies().expect("ok"), (None, None));
        assert_eq!(nick_body("").expect("ok"), json!({"nick": null}));
        assert!(nick_body(&"n".repeat(33)).is_err());
        assert!(timeout_body(Some(3600)).expect("ok")["communication_disabled_until"].is_string());
        assert!(timeout_body(None).expect("ok")["communication_disabled_until"].is_null());
        assert!(timeout_body(Some(42)).is_err());
        assert!(ban_body(7).is_err());
        assert_eq!(audit_reason(Some("Spam & Werbung")).expect("ok").as_deref(), Some("Spam%20%26%20Werbung"));
        assert_eq!(audit_reason(Some("  ")).expect("ok"), None);
    }

    #[test]
    fn channel_guild_group_bodies() {
        assert_eq!(channel_name(" Neue Ideen ", 0).expect("ok"), "neue-ideen");
        assert_eq!(channel_name("Lounge 1", 2).expect("ok"), "Lounge 1");
        assert!(channel_name("  ", 0).is_err());
        let c = ChannelChange { topic: Some("".into()), slowmode: Some(30), ..Default::default() }.body(0).expect("ok");
        assert_eq!(c, json!({"topic": null, "rate_limit_per_user": 30}));
        assert!(ChannelChange { slowmode: Some(31), ..Default::default() }.body(0).is_err());
        assert_eq!(create_channel_body("Info", 4, None).expect("ok"), json!({"name": "Info", "type": 4}));
        assert!(create_channel_body("x", 4, Some("1")).is_err());
        assert!(create_channel_body("x", 3, None).is_err());
        assert!(GuildChange { name: Some("x".into()), ..Default::default() }.body().is_err());
        assert_eq!(GuildChange { remove_icon: true, ..Default::default() }.body().expect("ok"), json!({"icon": null}));
        assert!(group_body(&["1".into()]).is_err());
        assert_eq!(group_body(&["1".into(), "2".into(), "1".into()]).expect("ok"), json!({"recipients": ["1", "2"]}));
    }

    #[test]
    fn verification_forms() {
        let raw = json!({"version": "2026-01-01T00:00:00.000000+00:00", "description": "Willkommen!",
            "form_fields": [
                {"field_type": "TERMS", "label": "Regeln lesen", "values": ["Sei nett", "Kein Spam"], "required": true},
                {"field_type": "TEXT_INPUT", "label": "Woher kennst du uns?", "required": false},
                {"field_type": "MULTIPLE_CHOICE", "label": "Erfahrung", "choices": ["Neu", "Profi"], "required": true}
            ]});
        let form = verification_form(&raw);
        assert_eq!(form.fields.len(), 3);
        assert_eq!(form.fields[0].values, vec!["Sei nett", "Kein Spam"]);
        assert!(form.manual && verification_supported(&form));
        let body = verification_body(&raw, &[json!(true), json!("  Freunde "), json!(1)]).expect("ok");
        assert_eq!(body["version"], raw["version"]);
        let f = body["form_fields"].as_array().expect("Felder");
        assert_eq!((f[0]["response"].clone(), f[1]["response"].clone(), f[2]["response"].clone()), (json!(true), json!("Freunde"), json!(1)));
        // Optionales Feld leer: ohne Antwort
        let body = verification_body(&raw, &[json!(true), json!(""), json!(0)]).expect("ok");
        assert!(body["form_fields"][1].get("response").is_none());
        assert!(verification_body(&raw, &[json!(false), json!(""), json!(0)]).is_err());
        assert!(verification_body(&raw, &[json!(true), json!(""), json!(5)]).is_err());
        assert!(verification_body(&raw, &[json!(true), json!("x".repeat(151)), json!(0)]).is_err());
        assert!(verification_body(&raw, &[json!(true)]).is_err());
        // Nur Regeln: kein Fall für die Freigabe von Hand
        let terms = json!({"form_fields": [{"field_type": "TERMS", "label": "R", "values": ["a"], "required": true}]});
        assert!(!verification_form(&terms).manual);
        let old = json!({"form_fields": [{"field_type": "VERIFICATION", "label": "E-Mail", "required": true}]});
        assert!(!verification_supported(&verification_form(&old)));
        assert!(verification_body(&old, &[json!(true)]).is_err());
    }

    #[test]
    fn notes_and_reactors() {
        assert_eq!(clean_note("  ").expect("ok"), None);
        assert_eq!(clean_note(" Kennt Rust gut\nTrifft man im Forum ").expect("ok").as_deref(), Some("Kennt Rust gut\nTrifft man im Forum"));
        assert!(clean_note(&"ä".repeat(257)).is_err());
        assert!(clean_note(&"ä".repeat(256)).is_ok());
        let v = json!([{"id": "1", "username": "mara", "global_name": "Mara"}, {"id": "2", "username": "ben"}, {"bad": true}]);
        let list = reactors(&v, |u| (u.id == "2").then(|| "Benni".to_string()));
        assert_eq!(list.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(), ["Mara", "Benni"]);
    }
}
