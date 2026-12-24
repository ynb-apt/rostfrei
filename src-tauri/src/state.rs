use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::{Arc, Mutex, MutexGuard};

use rostfrei_core::proxy::{TOR_BROWSER_PORT, TOR_PORT};
use rostfrei_core::{ClientInfo, GatewayHandle, Http, Proxy, Session};
use serde::{Deserialize, Serialize};
use tauri::Url;

use crate::voice::UserVolume;

/// `id` des eigenen Designs aus Rostfrei bis 1.0
const CUSTOM_DESIGN: &str = "custom";

/// Ein eigenes Design (siehe `ui/js/appearance.js`).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Design {
    pub id: String,
    pub name: String,
    pub base: String,
    pub text: String,
    pub accent: String,
    /// Einzeln festgelegte Farben, benannt wie die CSS-Variablen ohne `--`
    pub colors: BTreeMap<String, String>,
    pub css: String,
}

/// Einstellungen der Oberfläche und des Clients (in `settings.json`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    /// Design: eines aus `ui/js/themes.js` oder die `id` eines eigenen
    pub theme: String,
    pub accent: String,
    /// Wie das System zwischen den beiden folgenden Designs wechseln
    pub theme_auto: bool,
    pub theme_light: String,
    pub accent_light: String,
    pub theme_dark: String,
    pub accent_dark: String,
    /// Eigene und importierte Designs
    pub designs: Vec<Design>,
    /// Grundfarben für ein helles und ein dunkles System: So legt `theme.rs` beim nächsten Start das Fenster an
    pub start_light: String,
    pub start_dark: String,
    /// Veraltet (bis 1.0): Farben des einzigen eigenen Designs, werden beim Laden zu `designs`
    #[serde(skip_serializing)]
    pub custom_base: String,
    #[serde(skip_serializing)]
    pub custom_text: String,
    /// Hintergrund hinter den Flächen: `none`, `gradient` oder `image`
    pub background: String,
    /// Abdunkeln (bzw. Aufhellen) des Hintergrundbilds, 0–0,9
    pub background_dim: f32,
    /// Weichzeichnen des Hintergrundbilds in Pixeln
    pub background_blur: f32,
    /// Deckkraft der Flächen über Verlauf oder Bild, 0–1
    pub panel_opacity: f32,
    /// `system`, `serif`, `mono`, `readable`, `rounded`, `installed` oder `file`
    pub font_family: String,
    /// Name der installierten Schrift bzw. der importierten Schriftdatei
    pub font_name: String,
    pub font_scale: f32,
    pub compact: bool,
    /// `round`, `rounded` oder `square`
    pub avatar_shape: String,
    /// Zusätzliches CSS des Nutzers
    pub custom_css: String,
    /// App-Icon: eine Variante (`rost`, `wald`, …) oder `custom`
    pub app_icon: String,
    /// Anderen anzeigen, dass man gerade tippt
    pub send_typing: bool,
    /// Unbekannte Wörter beim Schreiben unterringeln
    pub spell_check: bool,
    /// Eigener Status: `auto` (wie in Discord eingestellt), `online`, `idle`, `dnd`, `invisible`
    pub status: String,
    /// Nach zehn Minuten ohne Eingabe „abwesend“ zeigen
    pub auto_idle: bool,
    /// Standort und andere Aufnahmedaten vor dem Senden aus Bildern und Videos entfernen
    pub clean_files: bool,
    /// Kennungen zur Verfolgung aus Links entfernen
    pub clean_links: bool,
    /// Veraltet (bis 0.3.1): wird beim Laden zu `status = invisible`
    #[serde(skip_serializing)]
    pub start_invisible: bool,
    pub notifications: bool,
    pub notification_content: bool,
    /// Nur bei Erwähnungen und Direktnachrichten, auch wenn ein Server alles melden soll
    pub notify_mentions_only: bool,
    /// Android: Verbindung im Hintergrund per Vordergrunddienst offen halten
    pub background_connection: bool,
    /// Bilder und Videos automatisch laden
    pub load_media: bool,
    pub show_embeds: bool,
    /// Vor dem Öffnen von Links mit abweichendem Text nachfragen
    pub confirm_links: bool,
    /// Server, in denen man altersbeschränkte Kanäle sehen möchte
    pub nsfw_guilds: Vec<String>,
    /// „ID kopieren“ in den Menüs
    pub developer_mode: bool,
    /// Beim automatischen Start nur das Symbol in der Leiste zeigen
    pub start_hidden: bool,
    /// Schließen lässt Rostfrei im Hintergrund weiterlaufen
    pub close_to_tray: bool,
    /// Einmal am Tag bei GitHub nach einer neuen Version sehen
    pub check_updates: bool,
    /// Sprache der Oberfläche: `auto` (Systemsprache) oder ein Code wie `de`, `pt-BR`
    pub language: String,
    /// Discords Sprachcode (folgt der Oberflächensprache), z. B. `de`, `en-US`
    pub locale: String,
    /// In welche Sprache Nachrichten übersetzt werden: `auto` (die der Oberfläche) oder ein Code wie `de`, `zh-Hans`
    pub translate_to: String,
    /// Optional: überschreibt die Build-Nummer des Web-Clients
    pub build_number: Option<u64>,
    /// Gesamter Discord-Verkehr über: `off` (direkt), `tor` (Tor-Dienst/Orbot,
    /// Port 9050), `torBrowser` (Port 9150) oder `custom` (`proxy_url`)
    pub proxy_mode: String,
    /// Eigener Proxy, z. B. `socks5://127.0.0.1:9050` oder `http://127.0.0.1:8118`
    pub proxy_url: String,
    /// Mikrofon und Lautsprecher (Kennung des Geräts, leer = Standard des Systems)
    pub voice_input: String,
    pub voice_output: String,
    /// Lautstärken, 0–2
    pub voice_input_volume: f32,
    pub voice_output_volume: f32,
    /// Wann gesendet wird: `auto` (Sprache erkennen), `level` (ab einem Pegel), `push` (Taste halten)
    pub voice_mode: String,
    /// Schwelle für `level` in dBFS
    pub voice_threshold: f32,
    /// Taste für `push` (`KeyboardEvent.code`)
    pub voice_push_key: String,
    /// … auch, wenn Rostfrei nicht im Vordergrund ist (Computer)
    pub voice_push_global: bool,
    /// Rauschunterdrückung: `off`, `standard` oder `strong`
    pub voice_noise: String,
    pub voice_echo: bool,
    pub voice_auto_gain: bool,
    /// Hinweistöne beim Kommen, Gehen und Stummschalten
    pub voice_sounds: bool,
    /// Bei eingehenden Anrufen klingeln
    pub voice_ring: bool,
    /// Anrufe und Sprachkanäle immer stumm betreten
    pub voice_join_muted: bool,
    /// Ein Klick auf einen Sprachkanal betritt ihn sofort
    pub voice_click_join: bool,
    /// Kamera (Geräte-ID der WebView; leer = Standard) und Bildgrößen
    pub voice_camera: String,
    pub voice_camera_quality: String,
    pub voice_share_quality: String,
    /// Eigenes Kamerabild gespiegelt zeigen (nur bei einem selbst)
    pub voice_mirror: bool,
    /// Lautstärke einzelner Personen, `stream:<ID>` für ihre Übertragung
    pub voice_users: HashMap<String, UserVolume>,
}

impl Settings {
    /// Übernimmt Einstellungen älterer Versionen.
    pub fn migrate(mut self) -> Self {
        if self.start_invisible {
            self.start_invisible = false;
            if self.status == "auto" {
                self.status = "invisible".into();
            }
        }
        if !matches!(self.status.as_str(), "auto" | "online" | "idle" | "dnd" | "invisible") {
            self.status = "auto".into();
        }
        let base = std::mem::take(&mut self.custom_base);
        let text = std::mem::take(&mut self.custom_text);
        // Behalten, wenn es in Gebrauch ist oder jemand die Farben angepasst hat
        let used = self.theme == CUSTOM_DESIGN || (base.as_str(), text.as_str()) != ("#1f2430", "#e6e9ef");
        if used && !base.is_empty() && !text.is_empty() && !self.designs.iter().any(|d| d.id == CUSTOM_DESIGN) {
            let accent = self.accent.clone();
            self.designs.push(Design { id: CUSTOM_DESIGN.into(), base, text, accent, ..Design::default() });
        }
        self
    }

    /// Status für IDENTIFY: `unknown` übernimmt den in Discord eingestellten.
    pub fn identify_status(&self) -> &str {
        match self.status.as_str() {
            "auto" => "unknown",
            other => other,
        }
    }

    /// Proxy laut Einstellungen. `isolation` trennt bei Tor die Tor-Kreise
    /// von denen anderer Programme.
    pub fn proxy(&self, isolation: &str) -> Result<Option<Proxy>, String> {
        match self.proxy_mode.as_str() {
            "off" | "" => Ok(None),
            "tor" => Ok(Some(Proxy::tor(TOR_PORT, isolation))),
            "torBrowser" => Ok(Some(Proxy::tor(TOR_BROWSER_PORT, isolation))),
            "custom" => Proxy::parse(&self.proxy_url).map(Some).map_err(|e| e.to_string()),
            _ => Err(rostfrei_core::i18n::tr("core.proxy.invalid")),
        }
    }

    /// Wie [`Settings::proxy`], aber nie direkt, wenn ein Proxy gewünscht ist:
    /// Bei ungültiger Angabe gilt Tor (Port 9050).
    pub fn proxy_or_tor(&self, isolation: &str) -> Option<Proxy> {
        self.proxy(isolation).unwrap_or_else(|e| {
            log::error!("Proxy-Einstellung ungültig ({e}), verwende Tor");
            Some(Proxy::tor(TOR_PORT, isolation))
        })
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: "dark".into(),
            accent: "#e8590c".into(),
            theme_auto: false,
            theme_light: "light".into(),
            accent_light: "#e8590c".into(),
            theme_dark: "dark".into(),
            accent_dark: "#e8590c".into(),
            designs: Vec::new(),
            start_light: String::new(),
            start_dark: String::new(),
            custom_base: String::new(),
            custom_text: String::new(),
            background: "none".into(),
            background_dim: 0.35,
            background_blur: 0.0,
            panel_opacity: 0.6,
            font_family: "system".into(),
            font_name: String::new(),
            font_scale: 1.0,
            compact: false,
            avatar_shape: "round".into(),
            custom_css: String::new(),
            app_icon: crate::app_icon::DEFAULT_ICON.into(),
            send_typing: false,
            spell_check: true,
            status: "auto".into(),
            auto_idle: true,
            clean_files: true,
            clean_links: true,
            start_invisible: false,
            notifications: true,
            notification_content: true,
            notify_mentions_only: false,
            background_connection: false,
            load_media: true,
            show_embeds: true,
            confirm_links: true,
            nsfw_guilds: Vec::new(),
            developer_mode: false,
            start_hidden: false,
            close_to_tray: false,
            check_updates: false,
            language: "auto".into(),
            locale: "en-US".into(),
            translate_to: "auto".into(),
            build_number: None,
            proxy_mode: "off".into(),
            proxy_url: String::new(),
            voice_input: String::new(),
            voice_output: String::new(),
            voice_input_volume: 1.0,
            voice_output_volume: 1.0,
            voice_mode: "auto".into(),
            voice_threshold: -45.0,
            voice_push_key: "ControlRight".into(),
            voice_push_global: false,
            voice_noise: "standard".into(),
            voice_echo: true,
            voice_auto_gain: true,
            voice_sounds: true,
            voice_ring: true,
            voice_join_muted: false,
            voice_click_join: cfg!(desktop),
            voice_camera: String::new(),
            voice_camera_quality: "medium".into(),
            voice_share_quality: "medium".into(),
            voice_mirror: true,
            voice_users: HashMap::new(),
        }
    }
}

/// Woher der Token stammt: Bei `Web` hat Rostfrei die Sitzung selbst
/// erzeugt und darf sie beim Abmelden serverseitig beenden.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TokenOrigin {
    Web,
    Manual,
}

#[derive(Debug, Clone, Serialize)]
pub struct Status {
    /// `logged_out`, `connecting`, `connected`, `reconnecting`, `offline`; `unlocking`, solange Rostfrei auf
    /// den Schlüssel zur gespeicherten Anmeldung wartet, `sealed`, wenn es ihn nicht bekommen hat
    pub state: String,
    pub detail: Option<String>,
}

impl Default for Status {
    fn default() -> Self {
        Self {
            state: "logged_out".into(),
            detail: None,
        }
    }
}

#[derive(Default)]
pub struct Dirty {
    pub structure: bool,
    pub guilds: HashSet<String>,
    pub friends: bool,
    pub member_list: bool,
    pub scheduled: bool,
}

pub struct AppState {
    pub http: Arc<Http>,
    /// Wie sich Rostfrei gerade gegenüber Discord ausweist (REST und Gateway).
    pub client: Mutex<ClientInfo>,
    pub session: Mutex<Option<Session>>,
    pub gateway: Mutex<Option<GatewayHandle>>,
    pub settings: Mutex<Settings>,
    pub status: Mutex<Status>,
    pub origin: Mutex<Option<TokenOrigin>>,
    pub active_channel: Mutex<Option<String>>,
    pub subscribed_guilds: Mutex<HashSet<String>>,
    pub dirty: Mutex<Dirty>,
    /// Nur Android: Adresse der App, zu der nach dem Web-Login zurückgekehrt wird.
    #[cfg_attr(desktop, allow(dead_code))]
    pub app_url: Mutex<Option<Url>>,
    /// Nur Android: Ergebnis des Web-Logins für die danach neu geladene Seite.
    #[cfg_attr(desktop, allow(dead_code))]
    pub web_login_result: Mutex<Option<serde_json::Value>>,
    pub focused: AtomicBool,
    pub web_login_active: AtomicBool,
    pub subscriptions_ok: AtomicBool,
    /// Erhöht sich bei jedem An-/Abmelden; alte Gateway-Ereignisse werden verworfen.
    pub generation: AtomicU64,
    /// Zufällig pro Start: eigene Tor-Kreise für Rostfrei
    pub tor_isolation: String,
}

impl AppState {
    pub fn new(http: Http, settings: Settings, client: ClientInfo, tor_isolation: String) -> Self {
        Self {
            http: Arc::new(http),
            client: Mutex::new(client),
            session: Mutex::new(None),
            gateway: Mutex::new(None),
            settings: Mutex::new(settings),
            status: Mutex::new(Status::default()),
            origin: Mutex::new(None),
            active_channel: Mutex::new(None),
            subscribed_guilds: Mutex::new(HashSet::new()),
            dirty: Mutex::new(Dirty::default()),
            app_url: Mutex::new(None),
            web_login_result: Mutex::new(None),
            focused: AtomicBool::new(true),
            web_login_active: AtomicBool::new(false),
            subscriptions_ok: AtomicBool::new(true),
            generation: AtomicU64::new(0),
            tor_isolation,
        }
    }

    /// Der Proxy, über den gerade alles läuft (oder `None` für direkt).
    pub fn proxy(&self) -> Option<Proxy> {
        self.http.proxy()
    }
}

/// Mutex sperren, auch wenn ein anderer Thread dabei abgestürzt ist.
pub fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn load(json: &str) -> Settings {
        serde_json::from_str::<Settings>(json).unwrap().migrate()
    }

    #[test]
    fn eigenes_design_aus_1_0_bleibt_erhalten() {
        // In Gebrauch
        let s = load(r##"{"theme": "custom", "accent": "#112233", "customBase": "#1f2430", "customText": "#e6e9ef"}"##);
        assert_eq!((s.theme.as_str(), s.designs.len()), ("custom", 1));
        let d = &s.designs[0];
        assert_eq!((d.id.as_str(), d.base.as_str(), d.text.as_str(), d.accent.as_str()), ("custom", "#1f2430", "#e6e9ef", "#112233"));

        // Angepasst, aber gerade nicht gewählt
        let s = load(r##"{"theme": "dark", "customBase": "#000011", "customText": "#e6e9ef"}"##);
        assert_eq!((s.theme.as_str(), s.designs.len()), ("dark", 1));

        // Nach dem Speichern sind die alten Felder weg: Gelöscht bleibt gelöscht
        let mut saved = serde_json::to_value(&s).unwrap();
        assert!(saved.get("customBase").is_none() && saved.get("customText").is_none());
        saved["designs"] = serde_json::json!([]);
        assert!(load(&saved.to_string()).designs.is_empty());
    }

    #[test]
    fn unveraenderte_vorgabe_ergibt_kein_eigenes_design() {
        assert!(load(r##"{"theme": "light", "customBase": "#1f2430", "customText": "#e6e9ef"}"##).designs.is_empty());
        let s = load("{}");
        assert!(s.designs.is_empty() && !s.theme_auto);
        assert_eq!((s.theme_light.as_str(), s.theme_dark.as_str()), ("light", "dark"));
    }

    #[test]
    fn eigene_designs_ueberstehen_speichern_und_laden() {
        let text = r##"{"themeAuto": true, "themeDark": "own-1", "designs": [{"id": "own-1", "name": "Neon", "base": "#101018",
            "text": "#ffffff", "accent": "#ff00ff", "colors": {"bg-0": "#000000"}, "css": ".msg { color: red }"}]}"##;
        let s = load(&serde_json::to_string(&load(text)).unwrap());
        assert!(s.theme_auto);
        assert_eq!((s.theme_dark.as_str(), s.designs[0].name.as_str(), s.designs[0].colors["bg-0"].as_str()), ("own-1", "Neon", "#000000"));
        assert_eq!(s.designs[0].css, ".msg { color: red }");
    }
}
