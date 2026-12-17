//! Tolerantes Auslesen von JSON-Feldern: Discord liefert IDs mal als String,
//! mal als Zahl, und das Format einzelner Objekte unterscheidet sich je nach
//! Gateway-Fähigkeiten.

use serde_json::Value;

/// ID als String, egal ob als String oder Zahl geliefert.
pub(crate) fn id_of(v: &Value) -> Option<String> {
    match v {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

pub(crate) fn id_field(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(id_of)
}

/// Snowflake/Zahl als u64 (0, wenn nicht vorhanden).
pub(crate) fn u64_of(v: &Value) -> u64 {
    match v {
        Value::String(s) => s.parse().unwrap_or(0),
        Value::Number(n) => n.as_u64().unwrap_or(0),
        _ => 0,
    }
}

pub(crate) fn str_field(v: &Value, key: &str) -> Option<String> {
    v.get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

/// Prozent-Kodierung für einen URL-Pfadabschnitt (z. B. Emoji in Reaktionen).
pub(crate) fn encode_path_segment(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3);
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b':' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn ids_are_tolerant() {
        assert_eq!(id_of(&json!("123")), Some("123".into()));
        assert_eq!(id_of(&json!(123)), Some("123".into()));
        assert_eq!(id_of(&json!(null)), None);
        assert_eq!(u64_of(&json!("42")), 42);
        assert_eq!(u64_of(&json!(null)), 0);
    }

    #[test]
    fn path_encoding() {
        assert_eq!(encode_path_segment("👍"), "%F0%9F%91%8D");
        assert_eq!(encode_path_segment("blob:123"), "blob:123");
        assert_eq!(encode_path_segment("a/b"), "a%2Fb");
    }
}
