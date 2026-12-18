//! Übersetzte Meldungen des Kerns.
//!
//! Die Texte stehen in den Sprachdateien der Oberfläche (`ui/locales/*.json`,
//! Schlüssel `core.*`). Englisch ist eingebaut; die Oberfläche reicht beim
//! Start und bei jedem Sprachwechsel die Texte der gewählten Sprache herein
//! ([`set_catalog`]). Fehlt ein Text, gilt der englische.

use std::collections::HashMap;
use std::fmt::Display;
use std::sync::{LazyLock, RwLock};

static ENGLISH: LazyLock<HashMap<String, String>> =
    LazyLock::new(|| core_entries(include_str!("../../../ui/locales/en.json")));
static CATALOG: RwLock<Option<HashMap<String, String>>> = RwLock::new(None);

/// Obergrenzen für Texte aus der Oberfläche
const MAX_ENTRIES: usize = 1000;
const MAX_LEN: usize = 2000;

fn core_entries(json: &str) -> HashMap<String, String> {
    let all: HashMap<String, serde_json::Value> = serde_json::from_str(json).unwrap_or_default();
    all.into_iter()
        .filter_map(|(key, value)| match value {
            serde_json::Value::String(text) if key.starts_with("core.") => Some((key, text)),
            _ => None,
        })
        .collect()
}

fn filter_catalog(strings: HashMap<String, String>) -> HashMap<String, String> {
    strings
        .into_iter()
        .filter(|(key, text)| key.starts_with("core.") && !text.is_empty() && text.len() <= MAX_LEN)
        .take(MAX_ENTRIES)
        .collect()
}

/// Übernimmt die Texte der gewählten Sprache (nur Schlüssel `core.*`).
pub fn set_catalog(strings: HashMap<String, String>) {
    let catalog = filter_catalog(strings);
    if let Ok(mut guard) = CATALOG.write() {
        *guard = Some(catalog);
    }
}

/// Text zu `key` in der gewählten Sprache, sonst Englisch, sonst der Schlüssel selbst.
pub fn tr(key: &str) -> String {
    if let Ok(guard) = CATALOG.read() {
        if let Some(text) = guard.as_ref().and_then(|catalog| catalog.get(key)) {
            return text.clone();
        }
    }
    ENGLISH.get(key).cloned().unwrap_or_else(|| key.to_string())
}

/// Wie [`tr`], füllt aber Platzhalter wie `{name}`.
pub fn trf(key: &str, args: &[(&str, &dyn Display)]) -> String {
    let mut text = tr(key);
    for (name, value) in args {
        text = text.replace(&format!("{{{name}}}"), &value.to_string());
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn english_is_built_in() {
        assert_eq!(tr("core.someone"), "Someone");
        assert!(ENGLISH.keys().all(|k| k.starts_with("core.")));
        assert!(ENGLISH.len() > 50);
    }

    #[test]
    fn placeholders_are_filled() {
        assert_eq!(trf("core.error.invalidId", &[("id", &"x1")]), "Invalid ID: x1");
        assert_eq!(trf("core.status.attempt", &[("n", &3)]), "attempt 3");
    }

    #[test]
    fn unknown_key_shows_the_key() {
        assert_eq!(tr("core.does-not-exist"), "core.does-not-exist");
    }

    #[test]
    fn only_core_texts_are_taken() {
        let input = HashMap::from([
            ("core.someone".to_string(), "Jemand".to_string()),
            ("core.empty".to_string(), String::new()),
            ("chat.send".to_string(), "Senden".to_string()),
        ]);
        let catalog = filter_catalog(input);
        assert_eq!(catalog.len(), 1);
        assert_eq!(catalog["core.someone"], "Jemand");
    }
}
