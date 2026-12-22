//! Nur in Entwicklungsversionen: Statt Discord antwortet auf Wunsch ein
//! nachgebauter Server auf demselben Rechner,
//! `ROSTFREI_TEST_SERVER=http://127.0.0.1:PORT`. Andere Adressen gelten nicht –
//! ein Token kann so nie woanders landen. Veröffentlichte Versionen kennen
//! diesen Schalter gar nicht.

#[cfg(debug_assertions)]
fn port() -> Option<u16> {
    static PORT: std::sync::OnceLock<Option<u16>> = std::sync::OnceLock::new();
    *PORT.get_or_init(|| parse(&std::env::var("ROSTFREI_TEST_SERVER").ok()?))
}

#[cfg(debug_assertions)]
fn parse(address: &str) -> Option<u16> {
    address.strip_prefix("http://127.0.0.1:")?.parse().ok().filter(|p| *p != 0)
}

/// `(REST, Gateway)` des Testservers
#[cfg(debug_assertions)]
pub fn addresses() -> Option<(&'static str, &'static str)> {
    static ADDRESSES: std::sync::OnceLock<Option<(String, String)>> = std::sync::OnceLock::new();
    ADDRESSES
        .get_or_init(|| port().map(|p| (format!("http://127.0.0.1:{p}/api/v9"), format!("ws://127.0.0.1:{p}"))))
        .as_ref()
        .map(|(rest, gateway)| (rest.as_str(), gateway.as_str()))
}

#[cfg(not(debug_assertions))]
pub const fn addresses() -> Option<(&'static str, &'static str)> {
    None
}

/// Bilder und Dateien liefert dann ebenfalls der Testserver, unter `/cdn`.
pub fn media(url: reqwest::Url) -> reqwest::Url {
    addresses()
        .and_then(|(rest, _)| rest.strip_suffix("/api/v9"))
        .and_then(|host| reqwest::Url::parse(&format!("{host}/cdn{}?{}", url.path(), url.query().unwrap_or_default())).ok())
        .unwrap_or(url)
}

#[cfg(all(test, debug_assertions))]
mod tests {
    use super::*;

    #[test]
    fn only_this_computer() {
        assert_eq!(parse("http://127.0.0.1:8123"), Some(8123));
        for bad in ["http://127.0.0.1:0", "http://127.0.0.1:80/x", "https://127.0.0.1:80", "http://127.0.0.1.evil.example:80", "http://localhost:80", ""] {
            assert_eq!(parse(bad), None, "{bad}");
        }
    }
}
