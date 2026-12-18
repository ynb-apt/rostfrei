//! Wie sich der Client gegenüber Discord ausweist.
//!
//! Rostfrei tritt wie der offizielle Web-Client auf. Nach einer Anmeldung über
//! die Discord-Loginseite übernimmt es die Kennung genau des Browsers, in dem
//! man sich angemeldet hat (Betriebssystem, Browser, User-Agent, Build-Nummer):
//! Discord beendet eine Sitzung sofort, wenn sie kurz nach der Anmeldung von
//! einem scheinbar anderen Gerät benutzt wird. Gesendet werden nur diese
//! Pflichtfelder – keine Launch-IDs, Heartbeat-Session-IDs, Referrer oder
//! sonstige Tracking-Werte.

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// Build-Nummer des Web-Clients (Stand Dezember 2026), falls keine aktuellere
/// bekannt ist. Kann in den Einstellungen überschrieben werden.
pub const DEFAULT_BUILD_NUMBER: u64 = 698_700;
const CHROME_MAJOR: u32 = 138;
/// Höchstlängen für Werte, die von der Loginseite übernommen werden.
const MAX_FIELD: usize = 100;
const MAX_USER_AGENT: usize = 512;
const MAX_SUPER_PROPERTIES: usize = 8192;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ClientInfo {
    pub os: String,
    pub os_version: String,
    pub browser: String,
    pub device: String,
    pub user_agent: String,
    pub browser_version: String,
    /// Sprache des Browsers im BCP-47-Format, z. B. `de-DE`. Bleibt beim
    /// Sprachwechsel in Rostfrei gleich – wie bei einem echten Browser.
    pub system_locale: String,
    /// Nur gesetzt, wenn die Loginseite das Feld selbst gesendet hat.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_client_mods: Option<bool>,
    /// Discord-Sprachcode, z. B. `de` oder `en-US`; folgt der Oberflächensprache.
    pub locale: String,
    pub build_number: u64,
}

impl Default for ClientInfo {
    fn default() -> Self {
        Self::new("en-US", None)
    }
}

impl ClientInfo {
    /// Standardkennung (Chrome unter Linux bzw. Windows) – für von Hand
    /// eingefügte Token, deren Browser Rostfrei nicht kennt.
    pub fn new(locale: &str, build_number: Option<u64>) -> Self {
        let (os, os_version, platform) = if cfg!(target_os = "windows") {
            ("Windows", "10", "Windows NT 10.0; Win64; x64")
        } else {
            ("Linux", "", "X11; Linux x86_64")
        };
        let browser_version = format!("{CHROME_MAJOR}.0.0.0");
        let user_agent = format!(
            "Mozilla/5.0 ({platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{browser_version} Safari/537.36"
        );
        let locale = discord_locale(locale);
        Self {
            os: os.into(),
            os_version: os_version.into(),
            browser: "Chrome".into(),
            device: String::new(),
            user_agent,
            browser_version,
            system_locale: system_locale_for(&locale),
            has_client_mods: None,
            locale,
            build_number: build_number.unwrap_or(DEFAULT_BUILD_NUMBER),
        }
    }

    /// Kennung des Browsers, in dem man sich gerade angemeldet hat.
    ///
    /// `super_properties` ist der `X-Super-Properties`-Wert der Discord-Seite
    /// (Base64-JSON), `user_agent` deren `navigator.userAgent` und
    /// `build_number` die Build-Nummer der geladenen Seite. Übernommen werden
    /// nur bekannte Felder mit unauffälligen Werten. `None`, wenn Pflichtangaben
    /// fehlen oder ungültig sind.
    pub fn from_login(
        super_properties: &str,
        user_agent: Option<&str>,
        build_number: Option<u64>,
        locale: &str,
    ) -> Option<Self> {
        let props: Value = serde_json::from_slice(&decode_base64(super_properties)?).ok()?;
        let text = |key: &str, max: usize| {
            props
                .get(key)
                .and_then(Value::as_str)
                .filter(|s| is_clean(s, max))
                .map(str::to_owned)
        };
        let required = |key: &str| text(key, MAX_FIELD).filter(|s| !s.is_empty());
        let user_agent = text("browser_user_agent", MAX_USER_AGENT)
            .or_else(|| user_agent.filter(|s| is_clean(s, MAX_USER_AGENT)).map(str::to_owned))
            .filter(|s| !s.is_empty())?;
        let page_build = match props.get("client_build_number") {
            Some(Value::Number(n)) => n.as_u64(),
            Some(Value::String(s)) => s.parse().ok(),
            _ => None,
        };
        let locale = discord_locale(locale);
        Some(Self {
            os: required("os")?,
            os_version: text("os_version", MAX_FIELD).unwrap_or_default(),
            browser: required("browser")?,
            device: text("device", MAX_FIELD).unwrap_or_default(),
            browser_version: required("browser_version")?,
            system_locale: required("system_locale").unwrap_or_else(|| system_locale_for(&locale)),
            has_client_mods: props.get("has_client_mods").and_then(Value::as_bool),
            user_agent,
            locale,
            build_number: build_number
                .or(page_build)
                .filter(|&b| b > 0)
                .unwrap_or(DEFAULT_BUILD_NUMBER),
        })
    }

    /// Discords Sprachcode wechseln (die Browser-Sprache bleibt).
    pub fn set_locale(&mut self, locale: &str) {
        self.locale = discord_locale(locale);
    }

    /// `de-DE` → `de-DE,de;q=0.9,en;q=0.8`, `en-US` → `en-US,en;q=0.9`.
    pub fn accept_language(&self) -> String {
        let system = self.system_locale.as_str();
        if system.is_empty() {
            return "en-US,en;q=0.9".into();
        }
        let primary = system.split('-').next().unwrap_or(system);
        let mut parts = vec![system.to_string()];
        if primary != system {
            parts.push(format!("{primary};q=0.9"));
        }
        if primary != "en" {
            parts.push(format!("en;q={}", if parts.len() > 1 { "0.8" } else { "0.9" }));
        }
        parts.join(",")
    }

    /// Die „Client Properties“, die Discord bei Identify und als
    /// `X-Super-Properties`-Header erwartet.
    pub fn properties(&self) -> Value {
        let mut props = json!({
            "os": self.os,
            "browser": self.browser,
            "device": self.device,
            "system_locale": self.system_locale,
            "browser_user_agent": self.user_agent,
            "browser_version": self.browser_version,
            "os_version": self.os_version,
            "referrer": "",
            "referring_domain": "",
            "referrer_current": "",
            "referring_domain_current": "",
            "release_channel": "stable",
            "client_build_number": self.build_number,
            "client_event_source": null
        });
        if let Some(mods) = self.has_client_mods {
            props["has_client_mods"] = Value::Bool(mods);
        }
        props
    }

    pub fn super_properties(&self) -> String {
        base64::engine::general_purpose::STANDARD.encode(self.properties().to_string())
    }
}

fn discord_locale(locale: &str) -> String {
    if locale.is_empty() {
        "en-US".into()
    } else {
        locale.into()
    }
}

/// Browser-Locale im BCP-47-Format (`de` → `de-DE`).
fn system_locale_for(locale: &str) -> String {
    match locale {
        "de" => "de-DE".into(),
        "fr" => "fr-FR".into(),
        "ja" => "ja-JP".into(),
        "ko" => "ko-KR".into(),
        "uk" => "uk-UA".into(),
        "vi" => "vi-VN".into(),
        "es-ES" | "en-US" | "en-GB" => locale.into(),
        other if other.contains('-') => other.into(),
        other => format!("{other}-{}", other.to_uppercase()),
    }
}

/// Nur sichtbare ASCII-Zeichen (taugt so auch als HTTP-Header) und nicht zu lang.
fn is_clean(value: &str, max: usize) -> bool {
    value.len() <= max && value.bytes().all(|b| (0x20..=0x7e).contains(&b))
}

fn decode_base64(value: &str) -> Option<Vec<u8>> {
    use base64::engine::general_purpose::{STANDARD, STANDARD_NO_PAD, URL_SAFE, URL_SAFE_NO_PAD};
    let value = value.trim();
    if value.is_empty() || value.len() > MAX_SUPER_PROPERTIES {
        return None;
    }
    [STANDARD, STANDARD_NO_PAD, URL_SAFE, URL_SAFE_NO_PAD]
        .iter()
        .find_map(|engine| engine.decode(value).ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn decode(info: &ClientInfo) -> Value {
        let raw = base64::engine::general_purpose::STANDARD
            .decode(info.super_properties())
            .unwrap();
        serde_json::from_slice(&raw).unwrap()
    }

    /// So meldet sich die Discord-Seite in einer Android-WebView (gekürzt).
    fn page_properties() -> String {
        let props = json!({
            "os": "Android",
            "browser": "Android Chrome",
            "device": "",
            "system_locale": "de-DE",
            "has_client_mods": false,
            "browser_user_agent": "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/160.0.0.0 Mobile Safari/537.36",
            "browser_version": "160.0.0.0",
            "os_version": "10",
            "referrer": "",
            "release_channel": "stable",
            "client_build_number": 698700,
            "client_event_source": null,
            "client_launch_id": "11111111-2222-3333-4444-555555555555",
            "launch_signature": "66666666-7777-8888-9999-000000000000",
            "client_heartbeat_session_id": "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
            "client_app_state": "focused"
        });
        base64::engine::general_purpose::STANDARD.encode(props.to_string())
    }

    #[test]
    fn super_properties_roundtrip() {
        let info = ClientInfo::new("de", Some(1234));
        let v = decode(&info);
        assert_eq!(v["client_build_number"], 1234);
        assert_eq!(v["system_locale"], "de-DE");
        assert_eq!(v["browser"], "Chrome");
        // Keine Tracking-Felder
        assert!(v.get("client_launch_id").is_none());
        assert!(v.get("client_heartbeat_session_id").is_none());
        assert!(v.get("has_client_mods").is_none());
    }

    #[test]
    fn takes_identity_of_login_browser() {
        let info = ClientInfo::from_login(&page_properties(), None, None, "de").unwrap();
        assert_eq!(info.os, "Android");
        assert_eq!(info.browser, "Android Chrome");
        assert_eq!(info.browser_version, "160.0.0.0");
        assert_eq!(info.os_version, "10");
        assert!(info.user_agent.contains("Android 10"));
        assert_eq!(info.build_number, 698_700);
        assert_eq!(info.locale, "de");

        let v = decode(&info);
        assert_eq!(v["os"], "Android");
        assert_eq!(v["browser_user_agent"], info.user_agent);
        assert_eq!(v["has_client_mods"], false);
        // Launch-, Heartbeat- und App-Zustands-Werte werden nicht übernommen.
        for key in ["client_launch_id", "launch_signature", "client_heartbeat_session_id", "client_app_state"] {
            assert!(v.get(key).is_none(), "{key}");
        }
    }

    #[test]
    fn build_number_of_page_wins() {
        let info = ClientInfo::from_login(&page_properties(), None, Some(700_001), "de").unwrap();
        assert_eq!(info.build_number, 700_001);
        // Ohne Angabe: Standardwert statt 0
        let props = base64::engine::general_purpose::STANDARD.encode(
            json!({"os": "Linux", "browser": "Firefox", "browser_version": "140.0", "browser_user_agent": "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0"}).to_string(),
        );
        assert_eq!(ClientInfo::from_login(&props, None, None, "de").unwrap().build_number, DEFAULT_BUILD_NUMBER);
    }

    #[test]
    fn user_agent_from_page_when_missing_in_properties() {
        let props = base64::engine::general_purpose::STANDARD
            .encode(json!({"os": "Linux", "browser": "Safari", "browser_version": "18.0"}).to_string());
        let ua = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
        let info = ClientInfo::from_login(&props, Some(ua), None, "fr").unwrap();
        assert_eq!(info.user_agent, ua);
        assert_eq!(info.system_locale, "fr-FR");
        assert!(ClientInfo::from_login(&props, None, None, "fr").is_none());
    }

    #[test]
    fn rejects_invalid_login_identity() {
        let encode = |v: Value| base64::engine::general_purpose::STANDARD.encode(v.to_string());
        let ua = "Mozilla/5.0 (Linux; Android 10; K)";
        // kein Base64 / kein JSON
        assert!(ClientInfo::from_login("%%%", Some(ua), None, "de").is_none());
        assert!(ClientInfo::from_login(&base64::engine::general_purpose::STANDARD.encode("kein json"), Some(ua), None, "de").is_none());
        // Pflichtfelder fehlen oder sind leer
        assert!(ClientInfo::from_login(&encode(json!({"browser": "Chrome", "browser_version": "1"})), Some(ua), None, "de").is_none());
        assert!(ClientInfo::from_login(&encode(json!({"os": "", "browser": "Chrome", "browser_version": "1"})), Some(ua), None, "de").is_none());
        // Steuerzeichen (z. B. Header-Injektion) und zu lange Werte
        assert!(ClientInfo::from_login(&encode(json!({"os": "Linux\r\nX-Evil: 1", "browser": "Chrome", "browser_version": "1"})), Some(ua), None, "de").is_none());
        assert!(ClientInfo::from_login(&encode(json!({"os": "x".repeat(500), "browser": "Chrome", "browser_version": "1"})), Some(ua), None, "de").is_none());
        assert!(ClientInfo::from_login(&encode(json!({"os": "Linux", "browser": "Chrome", "browser_version": "1"})), Some("UA\nmit Umbruch"), None, "de").is_none());
        // Falsche Typen
        assert!(ClientInfo::from_login(&encode(json!({"os": 1, "browser": "Chrome", "browser_version": "1"})), Some(ua), None, "de").is_none());
    }

    #[test]
    fn language_change_keeps_browser_language() {
        let mut info = ClientInfo::from_login(&page_properties(), None, None, "de").unwrap();
        info.set_locale("ja");
        assert_eq!(info.locale, "ja");
        assert_eq!(info.system_locale, "de-DE");
        assert_eq!(info.accept_language(), "de-DE,de;q=0.9,en;q=0.8");

        let mut default = ClientInfo::new("en-US", None);
        assert_eq!(default.accept_language(), "en-US,en;q=0.9");
        default.set_locale("");
        assert_eq!(default.locale, "en-US");
    }

    #[test]
    fn storable() {
        let info = ClientInfo::from_login(&page_properties(), None, None, "de").unwrap();
        let json = serde_json::to_string(&info).unwrap();
        assert_eq!(serde_json::from_str::<ClientInfo>(&json).unwrap(), info);
        // Fehlende Felder (ältere Datei) werden ergänzt.
        let partial: ClientInfo = serde_json::from_str(r#"{"os":"Android","browser":"Android Chrome"}"#).unwrap();
        assert_eq!(partial.os, "Android");
        assert_eq!(partial.build_number, DEFAULT_BUILD_NUMBER);
    }
}
