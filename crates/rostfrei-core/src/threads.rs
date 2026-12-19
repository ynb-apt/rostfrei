//! Threads und Forenbeiträge: Zusatzdaten zu Kanälen der Typen 10–12 und
//! Tags von Foren (Typ 15/16).

use serde::Serialize;
use serde_json::Value;

use crate::snowflake;
use crate::util::{id_field, id_of, str_field};

// Kanaltypen
pub const ANNOUNCEMENT_THREAD: u8 = 10;
pub const PUBLIC_THREAD: u8 = 11;
pub const PRIVATE_THREAD: u8 = 12;

pub fn is_thread_kind(kind: u8) -> bool {
    matches!(kind, ANNOUNCEMENT_THREAD | PUBLIC_THREAD | PRIVATE_THREAD)
}

/// Kanal-Flag: im Forum angeheftet
const FLAG_PINNED: u64 = 1 << 1;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct ThreadMeta {
    pub archived: bool,
    pub locked: bool,
    /// Bist du Mitglied des Threads? (dann steht er in der Seitenleiste)
    pub joined: bool,
    pub muted: bool,
    pub join_ms: u64,
    pub owner_id: Option<String>,
    pub message_count: u32,
    pub member_count: u32,
    pub applied_tags: Vec<String>,
    pub pinned: bool,
    /// Zeitpunkt der letzten Archiv-Änderung bzw. Erstellung
    pub activity_ms: u64,
}

impl ThreadMeta {
    /// Liest die Thread-Felder eines Kanalobjekts; `None`, wenn es keiner ist.
    pub fn from_value(v: &Value) -> Option<Self> {
        let kind = u8::try_from(v["type"].as_u64()?).ok()?;
        if !is_thread_kind(kind) {
            return None;
        }
        let meta = &v["thread_metadata"];
        let member = v.get("member").filter(|m| m.is_object());
        let ts = |key: &str| meta[key].as_str().and_then(snowflake::parse_iso8601_ms).unwrap_or(0);
        Some(Self {
            archived: meta["archived"].as_bool().unwrap_or(false),
            locked: meta["locked"].as_bool().unwrap_or(false),
            joined: member.is_some(),
            muted: member.is_some_and(|m| m["muted"].as_bool().unwrap_or(false)),
            join_ms: member
                .and_then(|m| m["join_timestamp"].as_str())
                .and_then(snowflake::parse_iso8601_ms)
                .unwrap_or(0),
            owner_id: id_field(v, "owner_id"),
            message_count: v["message_count"].as_u64().unwrap_or(0).min(u64::from(u32::MAX)) as u32,
            member_count: v["member_count"].as_u64().unwrap_or(0).min(u64::from(u32::MAX)) as u32,
            applied_tags: v["applied_tags"]
                .as_array()
                .map(|a| a.iter().filter_map(id_of).take(10).collect())
                .unwrap_or_default(),
            pinned: v["flags"].as_u64().unwrap_or(0) & FLAG_PINNED != 0,
            activity_ms: ts("archive_timestamp").max(ts("create_timestamp")),
        })
    }

    /// Ein Update ohne `member`-Feld (THREAD_UPDATE) hebt die Mitgliedschaft nicht auf.
    pub fn merge_from(&mut self, old: &ThreadMeta, has_member: bool) {
        if !has_member {
            self.joined = old.joined;
            self.muted = old.muted;
            self.join_ms = old.join_ms;
        }
    }
}

/// Tag eines Forums.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ForumTag {
    pub id: String,
    pub name: String,
    /// Unicode-Emoji oder `None`
    pub emoji: Option<String>,
    /// ID eines Server-Emojis
    pub emoji_id: Option<String>,
}

pub fn forum_tags(v: &Value) -> Vec<ForumTag> {
    v["available_tags"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|t| {
                    Some(ForumTag {
                        id: id_field(t, "id")?,
                        name: str_field(t, "name").unwrap_or_default(),
                        emoji: str_field(t, "emoji_name").filter(|e| !e.is_empty()),
                        emoji_id: id_field(t, "emoji_id"),
                    })
                })
                .take(20)
                .collect()
        })
        .unwrap_or_default()
}

/// Thread-Daten für die Oberfläche.
#[derive(Debug, Clone, Serialize)]
pub struct ThreadView {
    pub archived: bool,
    pub locked: bool,
    pub joined: bool,
    pub owner_id: Option<String>,
    pub message_count: u32,
    pub member_count: u32,
    pub applied_tags: Vec<String>,
    pub pinned: bool,
    /// Letzte Nachricht (für „aktiv vor …“); sonst die Erstellung
    pub last_message_id: Option<String>,
}

impl ThreadView {
    pub fn new(t: &ThreadMeta, last_message_id: u64) -> Self {
        Self {
            last_message_id: (last_message_id > 0).then(|| last_message_id.to_string()),
            ..Self::from(t)
        }
    }
}

impl From<&ThreadMeta> for ThreadView {
    fn from(t: &ThreadMeta) -> Self {
        Self {
            archived: t.archived,
            locked: t.locked,
            joined: t.joined,
            owner_id: t.owner_id.clone(),
            message_count: t.message_count,
            member_count: t.member_count,
            applied_tags: t.applied_tags.clone(),
            pinned: t.pinned,
            last_message_id: None,
        }
    }
}

/// Prüft einen Thread- oder Beitragstitel (1–100 Zeichen).
pub fn clean_name(name: &str) -> Option<String> {
    let name: String = name.trim().chars().filter(|c| !c.is_control()).collect();
    let len = name.chars().count();
    (1..=100).contains(&len).then_some(name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_thread_fields() {
        let t = ThreadMeta::from_value(&json!({
            "id": "5", "type": 11, "owner_id": "7", "message_count": 12, "member_count": 3, "flags": 2,
            "applied_tags": ["100", "101"],
            "thread_metadata": {"archived": false, "locked": true, "create_timestamp": "2026-12-01T10:00:00+00:00"},
            "member": {"join_timestamp": "2026-12-02T10:00:00+00:00", "muted": true}
        }))
        .expect("Thread");
        assert!(t.locked && t.joined && t.muted && t.pinned && !t.archived);
        assert_eq!((t.message_count, t.member_count, t.owner_id.as_deref()), (12, 3, Some("7")));
        assert_eq!(t.applied_tags, ["100", "101"]);
        assert!(t.join_ms > t.activity_ms && t.activity_ms > 0);
        assert!(ThreadMeta::from_value(&json!({"id": "5", "type": 0})).is_none());

        let mut update = ThreadMeta::from_value(&json!({"type": 11, "thread_metadata": {"archived": true}})).expect("Update");
        update.merge_from(&t, false);
        assert!(update.archived && update.joined && update.muted);
    }

    #[test]
    fn tags_and_names() {
        let tags = forum_tags(&json!({"available_tags": [
            {"id": "1", "name": "Hilfe", "emoji_name": "🆘", "emoji_id": null},
            {"id": "2", "name": "Gelöst", "emoji_name": null, "emoji_id": "99"},
            {"name": "ohne ID"}
        ]}));
        assert_eq!(tags.len(), 2);
        assert_eq!((tags[0].emoji.as_deref(), tags[1].emoji_id.as_deref()), (Some("🆘"), Some("99")));
        assert_eq!(clean_name("  Neuer Thread\n "), Some("Neuer Thread".into()));
        assert_eq!(clean_name("   "), None);
        assert_eq!(clean_name(&"x".repeat(101)), None);
    }
}
