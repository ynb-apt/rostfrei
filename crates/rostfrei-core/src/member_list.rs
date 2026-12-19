//! Mitgliederliste eines Kanals, wie Discord sie über das Gateway pflegt
//! (GUILD_MEMBER_LIST_UPDATE).
//!
//! Die Liste ist eine flache Folge von Gruppenköpfen (Rollen, „Online“,
//! „Offline“) und Mitgliedern. Discord schickt nur die abonnierten Bereiche
//! (je 100 Einträge) und hält sie mit SYNC, INSERT, UPDATE, DELETE und
//! INVALIDATE aktuell. Unbekannte Einträge bleiben `None`.

use serde_json::Value;

use crate::util::str_field;

/// Obergrenze für Positionen – schützt vor riesigen Zuweisungen.
const MAX_INDEX: usize = 250_000;

#[derive(Debug, Clone, PartialEq)]
pub enum Item {
    Group { id: String, count: u64 },
    Member(String),
}

#[derive(Debug, Clone)]
pub struct MemberList {
    pub guild_id: String,
    pub channel_id: String,
    /// ID der Liste bei Discord; `None`, bis das erste SYNC kommt
    pub list_id: Option<String>,
    pub member_count: u64,
    pub online_count: u64,
    pub groups: Vec<(String, u64)>,
    pub items: Vec<Option<Item>>,
}

/// Ein Eintrag aus einem Update: das Element und – bei Mitgliedern – die
/// Rohdaten, damit die Sitzung Mitglied und Status speichern kann.
pub struct Parsed<'a> {
    pub item: Item,
    pub member: Option<&'a Value>,
}

pub fn parse_item(v: &Value) -> Option<Parsed<'_>> {
    if let Some(g) = v.get("group") {
        let id = str_field(g, "id")?;
        return Some(Parsed {
            item: Item::Group {
                id,
                count: g["count"].as_u64().unwrap_or(0),
            },
            member: None,
        });
    }
    let m = v.get("member")?;
    let id = str_field(&m["user"], "id").filter(|id| crate::snowflake::is_valid(id))?;
    Some(Parsed {
        item: Item::Member(id),
        member: Some(m),
    })
}

fn range_of(v: &Value) -> Option<(usize, usize)> {
    let r = v.as_array()?;
    let start = usize::try_from(r.first()?.as_u64()?).ok()?;
    let end = usize::try_from(r.get(1)?.as_u64()?).ok()?;
    (start <= end && end <= MAX_INDEX).then_some((start, end))
}

fn index_of(op: &Value) -> Option<usize> {
    usize::try_from(op["index"].as_u64()?).ok().filter(|&i| i <= MAX_INDEX)
}

impl MemberList {
    pub fn new(guild_id: &str, channel_id: &str) -> Self {
        Self {
            guild_id: guild_id.to_string(),
            channel_id: channel_id.to_string(),
            list_id: None,
            member_count: 0,
            online_count: 0,
            groups: Vec::new(),
            items: Vec::new(),
        }
    }

    /// Nimmt ein Update an, falls es zu dieser Liste gehört. Ruft `store` für
    /// jedes Mitglied auf. Liefert `true`, wenn sich etwas geändert hat.
    pub fn apply(&mut self, d: &Value, mut store: impl FnMut(&Value)) -> bool {
        let Some(id) = d["id"].as_str() else { return false };
        let ops = d["ops"].as_array().map(Vec::as_slice).unwrap_or_default();
        match &self.list_id {
            Some(current) if current == id => {}
            // Erstes SYNC nach dem Abonnieren: diese Liste gehört zum Kanal
            None if ops.iter().any(|op| op["op"].as_str() == Some("SYNC")) => {
                self.list_id = Some(id.to_string());
                self.items.clear();
            }
            _ => return false,
        }
        for op in ops {
            match op["op"].as_str() {
                Some("SYNC") => {
                    let Some((start, end)) = range_of(&op["range"]) else { continue };
                    let list = op["items"].as_array().map(Vec::as_slice).unwrap_or_default();
                    let parsed: Vec<Option<Item>> = list
                        .iter()
                        .take(end - start + 1)
                        .map(|v| {
                            parse_item(v).map(|p| {
                                if let Some(m) = p.member {
                                    store(m);
                                }
                                p.item
                            })
                        })
                        .collect();
                    let stop = start + parsed.len();
                    if self.items.len() < stop {
                        self.items.resize(stop, None);
                    }
                    for (i, item) in parsed.into_iter().enumerate() {
                        self.items[start + i] = item;
                    }
                    // Weniger Einträge als der Bereich: hier endet die Liste
                    if stop <= end && self.items.len() > stop {
                        self.items.truncate(stop);
                    }
                }
                Some("INSERT") => {
                    let (Some(i), Some(p)) = (index_of(op), parse_item(&op["item"])) else { continue };
                    if let Some(m) = p.member {
                        store(m);
                    }
                    if i <= self.items.len() {
                        self.items.insert(i, Some(p.item));
                    } else {
                        self.items.resize(i, None);
                        self.items.push(Some(p.item));
                    }
                }
                Some("UPDATE") => {
                    let (Some(i), Some(p)) = (index_of(op), parse_item(&op["item"])) else { continue };
                    if let Some(m) = p.member {
                        store(m);
                    }
                    if i < self.items.len() {
                        self.items[i] = Some(p.item);
                    }
                }
                Some("DELETE") => {
                    if let Some(i) = index_of(op).filter(|&i| i < self.items.len()) {
                        self.items.remove(i);
                    }
                }
                Some("INVALIDATE") => {
                    if let Some((start, end)) = range_of(&op["range"]) {
                        let end = end.min(self.items.len().saturating_sub(1));
                        for slot in self.items.iter_mut().take(end + 1).skip(start) {
                            *slot = None;
                        }
                    }
                }
                _ => {}
            }
        }
        if let Some(n) = d["member_count"].as_u64() {
            self.member_count = n;
        }
        if let Some(n) = d["online_count"].as_u64() {
            self.online_count = n;
        }
        if let Some(groups) = d["groups"].as_array() {
            self.groups = groups
                .iter()
                .filter_map(|g| Some((str_field(g, "id")?, g["count"].as_u64().unwrap_or(0))))
                .collect();
        }
        true
    }

    /// Zeilen insgesamt: je Gruppe ein Kopf plus ihre Mitglieder.
    pub fn total_rows(&self) -> usize {
        let from_groups: u64 = self.groups.iter().filter(|(_, n)| *n > 0).map(|(_, n)| n + 1).sum();
        usize::try_from(from_groups).unwrap_or(MAX_INDEX).min(MAX_INDEX).max(self.items.len())
    }

    pub fn contains(&self, user_id: &str) -> bool {
        self.items.iter().flatten().any(|i| matches!(i, Item::Member(id) if id == user_id))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn member(id: &str, status: &str) -> Value {
        json!({"member": {"user": {"id": id, "username": format!("u{id}")}, "roles": [], "presence": {"status": status}}})
    }

    fn ids(l: &MemberList) -> Vec<String> {
        l.items
            .iter()
            .map(|i| match i {
                Some(Item::Group { id, count }) => format!("[{id}:{count}]"),
                Some(Item::Member(id)) => id.clone(),
                None => "_".into(),
            })
            .collect()
    }

    #[test]
    fn sync_insert_update_delete() {
        let mut l = MemberList::new("1", "2");
        let mut stored = Vec::new();
        // Fremde Liste vor dem ersten SYNC: ignorieren
        assert!(!l.apply(&json!({"id": "x", "ops": [{"op": "DELETE", "index": 0}]}), |_| {}));
        let changed = l.apply(
            &json!({"id": "everyone", "member_count": 5, "online_count": 3,
                "groups": [{"id": "50", "count": 1}, {"id": "online", "count": 2}, {"id": "offline", "count": 2}],
                "ops": [{"op": "SYNC", "range": [0, 99], "items": [
                    {"group": {"id": "50", "count": 1}}, member("10", "online"),
                    {"group": {"id": "online", "count": 2}}, member("11", "idle"), member("12", "dnd"),
                    {"group": {"id": "offline", "count": 2}}, member("13", "offline"), member("14", "offline")
                ]}]}),
            |m| stored.push(m["user"]["id"].as_str().unwrap_or_default().to_string()),
        );
        assert!(changed);
        assert_eq!(stored.len(), 5);
        assert_eq!(ids(&l), ["[50:1]", "10", "[online:2]", "11", "12", "[offline:2]", "13", "14"]);
        assert_eq!((l.total_rows(), l.member_count, l.online_count), (8, 5, 3));

        // Jemand geht offline: aus „online“ löschen, bei „offline“ einfügen
        l.apply(
            &json!({"id": "everyone", "ops": [
                {"op": "DELETE", "index": 4},
                {"op": "UPDATE", "index": 2, "item": {"group": {"id": "online", "count": 1}}},
                {"op": "INSERT", "index": 5, "item": member("12", "offline")},
                {"op": "UPDATE", "index": 4, "item": {"group": {"id": "offline", "count": 3}}}
            ]}),
            |_| {},
        );
        assert_eq!(ids(&l), ["[50:1]", "10", "[online:1]", "11", "[offline:3]", "12", "13", "14"]);
        assert!(l.contains("12") && !l.contains("99"));

        // Andere Liste (z. B. vorheriger Kanal): ignorieren
        assert!(!l.apply(&json!({"id": "123", "ops": [{"op": "SYNC", "range": [0, 99], "items": []}]}), |_| {}));
        assert_eq!(l.items.len(), 8);
    }

    #[test]
    fn ranges_invalidate_and_limits() {
        let mut l = MemberList::new("1", "2");
        let items: Vec<Value> = (0..100).map(|i| member(&(1000 + i).to_string(), "online")).collect();
        l.apply(&json!({"id": "a", "groups": [{"id": "online", "count": 400}], "ops": [
            {"op": "SYNC", "range": [0, 99], "items": items},
            {"op": "SYNC", "range": [200, 299], "items": [member("5", "online")]}
        ]}), |_| {});
        assert_eq!(l.items.len(), 201);
        assert!(l.items[150].is_none() && l.items[200].is_some());
        assert_eq!(l.total_rows(), 401);
        l.apply(&json!({"id": "a", "ops": [{"op": "INVALIDATE", "range": [0, 99]}]}), |_| {});
        assert!(l.items[..100].iter().all(Option::is_none) && l.items[200].is_some());
        // Unsinnige Positionen führen zu nichts
        l.apply(&json!({"id": "a", "ops": [
            {"op": "INSERT", "index": 99_999_999, "item": member("6", "online")},
            {"op": "SYNC", "range": [5, 1], "items": []},
            {"op": "DELETE", "index": 5000}
        ]}), |_| {});
        assert_eq!(l.items.len(), 201);
    }
}
