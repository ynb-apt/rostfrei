//! Wie sich der Client gegenüber Discord ausweist.
//!
//! Rostfrei tritt wie der offizielle Web-Client in einem Chrome-Browser auf,
//! sendet aber nur die Pflichtfelder – keine Launch-IDs, Heartbeat-Session-IDs,
//! Referrer oder sonstige Tracking-Werte.

use base64::Engine as _;
use serde_json::{json, Value};

/// Build-Nummer des Web-Clients. Kann in den Einstellungen überschrieben werden.
pub const DEFAULT_BUILD_NUMBER: u64 = 420_000;
const CHROME_MAJOR: u32 = 138;

#[derive(Debug, Clone)]
pub struct ClientInfo {
    pub os: String,
    pub os_version: String,
    pub user_agent: String,
    pub browser_version: String,
    /// Discord-Sprachcode, z. B. `de` oder `en-US`.
    pub locale: String,
    pub build_number: u64,
}

impl ClientInfo {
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
        Self {
            os: os.into(),
            os_version: os_version.into(),
            user_agent,
            browser_version,
            locale: if locale.is_empty() { "en-US".into() } else { locale.into() },
            build_number: build_number.unwrap_or(DEFAULT_BUILD_NUMBER),
        }
    }

    /// Browser-Locale im BCP-47-Format (`de` → `de-DE`).
    pub fn system_locale(&self) -> String {
        match self.locale.as_str() {
            "de" => "de-DE".into(),
            "fr" => "fr-FR".into(),
            "ja" => "ja-JP".into(),
            "ko" => "ko-KR".into(),
            "uk" => "uk-UA".into(),
            "vi" => "vi-VN".into(),
            "es-ES" | "en-US" | "en-GB" => self.locale.clone(),
            other if other.contains('-') => other.into(),
            other => format!("{other}-{}", other.to_uppercase()),
        }
    }

    pub fn accept_language(&self) -> String {
        format!("{},{};q=0.9,en;q=0.8", self.system_locale(), self.locale)
    }

    /// Die „Client Properties“, die Discord bei Identify und als
    /// `X-Super-Properties`-Header erwartet.
    pub fn properties(&self) -> Value {
        json!({
            "os": self.os,
            "browser": "Chrome",
            "device": "",
            "system_locale": self.system_locale(),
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
        })
    }

    pub fn super_properties(&self) -> String {
        base64::engine::general_purpose::STANDARD.encode(self.properties().to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn super_properties_roundtrip() {
        let info = ClientInfo::new("de", Some(1234));
        let raw = base64::engine::general_purpose::STANDARD
            .decode(info.super_properties())
            .unwrap();
        let v: Value = serde_json::from_slice(&raw).unwrap();
        assert_eq!(v["client_build_number"], 1234);
        assert_eq!(v["system_locale"], "de-DE");
        assert_eq!(v["browser"], "Chrome");
        // Keine Tracking-Felder
        assert!(v.get("client_launch_id").is_none());
        assert!(v.get("client_heartbeat_session_id").is_none());
    }
}
