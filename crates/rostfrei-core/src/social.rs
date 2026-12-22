//! Freunde, Anfragen, Blockierte und der Online-Status anderer.
//!
//! Discord schickt Freundschaften in READY (`relationships`) und danach als
//! RELATIONSHIP_ADD/UPDATE/REMOVE. Den Status von Freunden liefern READY
//! (älteres Format: `presences`), READY_SUPPLEMENTAL (`merged_presences.friends`)
//! und PRESENCE_UPDATE.

use serde::Serialize;
use serde_json::Value;

use crate::session::User;
use crate::util::{id_field, str_field};

/// Art einer Beziehung, wie Discord sie nummeriert.
pub const FRIEND: u8 = 1;
pub const BLOCKED: u8 = 2;
pub const INCOMING: u8 = 3;
pub const OUTGOING: u8 = 4;

#[derive(Debug, Clone, PartialEq)]
pub struct Relationship {
    pub kind: u8,
    pub nickname: Option<String>,
    pub since: Option<String>,
    /// Nachrichten dieser Person ausblenden, ohne sie zu blockieren
    pub ignored: bool,
}

impl Relationship {
    /// Liest eine Beziehung; `user` steht im älteren Format direkt darin.
    pub fn from_value(v: &Value) -> Option<(String, Relationship, Option<User>)> {
        let id = id_field(v, "id").or_else(|| id_field(v, "user_id"))?;
        let kind = u8::try_from(v["type"].as_u64()?).ok()?;
        let user = User::from_value(&v["user"]).filter(|u| u.id == id);
        Some((
            id,
            Relationship {
                kind,
                nickname: str_field(v, "nickname"),
                since: str_field(v, "since"),
                ignored: v["user_ignored"].as_bool().unwrap_or(false),
            },
            user,
        ))
    }
}

/// Was jemand gerade tut – fürs Anzeigen aufbereitet.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ActivityView {
    /// 0 spielt, 1 streamt, 2 hört, 3 schaut, 4 eigener Status, 5 tritt an
    pub kind: u8,
    pub name: String,
    /// Eigener Status: der Text; sonst Details (z. B. ein Songtitel)
    pub text: Option<String>,
    /// Emoji des eigenen Status (nur Unicode-Emojis)
    pub emoji: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Presence {
    /// online, idle, dnd oder offline (unsichtbar erscheint als offline)
    pub status: String,
    pub activity: Option<ActivityView>,
}

impl Presence {
    pub fn from_value(v: &Value) -> Option<(String, Presence)> {
        let id = id_field(v, "user_id").or_else(|| id_field(&v["user"], "id"))?;
        Some((id, Self::parse(v)))
    }

    /// Status ohne Nutzer-ID (z. B. im Eintrag einer Mitgliederliste).
    pub fn parse(v: &Value) -> Presence {
        let status = v["status"]
            .as_str()
            .filter(|s| matches!(*s, "online" | "idle" | "dnd"))
            .unwrap_or("offline");
        Presence {
            status: status.to_string(),
            activity: pick_activity(&v["activities"]),
        }
    }
}

fn clip(text: &str, max: usize) -> String {
    let text = text.trim();
    match text.char_indices().nth(max) {
        Some((i, _)) => format!("{}…", &text[..i]),
        None => text.to_string(),
    }
}

/// Wie in Discords Listen: der eigene Status zuerst, sonst die erste Aktivität.
fn pick_activity(list: &Value) -> Option<ActivityView> {
    let list = list.as_array()?;
    if let Some(a) = list.iter().find(|a| a["type"].as_u64() == Some(4)) {
        let text = str_field(a, "state").map(|s| clip(&s, 128)).filter(|s| !s.is_empty());
        let emoji = a["emoji"]["name"]
            .as_str()
            .filter(|_| a["emoji"]["id"].is_null())
            .map(|e| clip(e, 16));
        if text.is_some() || emoji.is_some() {
            return Some(ActivityView {
                kind: 4,
                name: String::new(),
                text,
                emoji,
            });
        }
    }
    let a = list.iter().find(|a| matches!(a["type"].as_u64(), Some(0 | 1 | 2 | 3 | 5)))?;
    let name = clip(a["name"].as_str()?, 128);
    if name.is_empty() {
        return None;
    }
    Some(ActivityView {
        kind: a["type"].as_u64().unwrap_or(0) as u8,
        name,
        text: str_field(a, "details").map(|d| clip(&d, 128)).filter(|d| !d.is_empty()),
        emoji: None,
    })
}

/// Eintrag der Freundesliste.
#[derive(Debug, Clone, Serialize)]
pub struct FriendView {
    pub user: User,
    /// [`FRIEND`], [`BLOCKED`], [`INCOMING`] oder [`OUTGOING`]; 0 bei nur ignorierten Personen
    pub kind: u8,
    pub ignored: bool,
    pub nickname: Option<String>,
    pub status: String,
    pub activity: Option<ActivityView>,
    pub since: Option<String>,
}

/// Prüft einen eingegebenen Benutzernamen für eine Freundschaftsanfrage.
/// Neue Namen: 2–32 Zeichen aus a–z, 0–9, `_` und `.`; alte: `Name#1234`.
pub fn parse_friend_name(input: &str) -> Option<(String, Option<u16>)> {
    let s = input.trim().trim_start_matches('@').trim();
    if let Some((name, tag)) = s.rsplit_once('#') {
        let name = name.trim();
        let len = name.chars().count();
        if tag.len() == 4 && tag.bytes().all(|b| b.is_ascii_digit()) && (2..=32).contains(&len) {
            if name.chars().any(|c| c.is_control() || matches!(c, '@' | '#' | ':')) {
                return None;
            }
            return Some((name.to_string(), tag.parse().ok()));
        }
        return None;
    }
    let name = s.to_lowercase();
    let len = name.chars().count();
    if !(2..=32).contains(&len) || !name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '.') {
        return None;
    }
    Some((name, None))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn relationship_both_formats() {
        let (id, r, user) = Relationship::from_value(&json!({
            "id": "7", "type": 3, "nickname": null, "since": "2026-12-01T10:00:00+00:00",
            "user": {"id": "7", "username": "kai", "global_name": "Kai"}
        }))
        .expect("Beziehung");
        assert_eq!((id.as_str(), r.kind), ("7", INCOMING));
        assert_eq!(user.map(|u| u.username), Some("kai".to_string()));
        let (id, r, user) = Relationship::from_value(&json!({"user_id": "8", "type": 1})).expect("neu");
        assert_eq!((id.as_str(), r.kind, user), ("8", FRIEND, None));
        assert!(Relationship::from_value(&json!({"id": "9"})).is_none());
    }

    #[test]
    fn presence_prefers_custom_status() {
        let (id, p) = Presence::from_value(&json!({
            "user": {"id": "5"}, "status": "dnd",
            "activities": [
                {"type": 0, "name": "Factorio"},
                {"type": 4, "name": "Custom Status", "state": "Rust lernen", "emoji": {"name": "🦀", "id": null}}
            ]
        }))
        .expect("Status");
        assert_eq!(id, "5");
        assert_eq!(p.status, "dnd");
        let a = p.activity.expect("Aktivität");
        assert_eq!((a.kind, a.text.as_deref(), a.emoji.as_deref()), (4, Some("Rust lernen"), Some("🦀")));

        let p = Presence::parse(&json!({"status": "invisible", "activities": [{"type": 2, "name": "Spotify", "details": "Song"}]}));
        assert_eq!(p.status, "offline");
        let a = p.activity.expect("Aktivität");
        assert_eq!((a.kind, a.name.as_str(), a.text.as_deref()), (2, "Spotify", Some("Song")));

        // Eigenes Emoji ohne Text: nichts anzeigbares → nächste Aktivität
        let p = Presence::parse(&json!({"status": "online", "activities": [
            {"type": 4, "emoji": {"name": "rost", "id": "123"}}, {"type": 3, "name": "YouTube"}
        ]}));
        assert_eq!(p.activity.map(|a| a.kind), Some(3));
    }

    #[test]
    fn friend_names() {
        assert_eq!(parse_friend_name(" @Mara.K "), Some(("mara.k".into(), None)));
        assert_eq!(parse_friend_name("Alter Name#0420"), Some(("Alter Name".into(), Some(420))));
        assert_eq!(parse_friend_name("a"), None);
        assert_eq!(parse_friend_name("mit leerzeichen"), None);
        assert_eq!(parse_friend_name("name#12"), None);
        assert_eq!(parse_friend_name(&"x".repeat(33)), None);
    }
}
