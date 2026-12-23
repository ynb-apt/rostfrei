//! Linux: StatusNotifierItem (KDE, GNOME mit Erweiterung, …), Zähler nach dem
//! Unity-Protokoll (KDE, Dash to Dock), Autostart nach XDG und ein eigener Name
//! am Sitzungsbus.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Duration;
use std::{env, fs, io};

use gtk::gdk::prelude::DisplayExtManual;
use gtk::prelude::{GtkWindowExt, WidgetExt};
use ksni::menu::StandardItem;
use ksni::{Category, MenuItem, ToolTip, TrayMethods};
use tauri::{AppHandle, Manager, WebviewWindow};
use zbus::fdo::RequestNameFlags;
use zbus::zvariant::Value;

use super::{picture, run, show_window, tray_changed, Action, Look, AUTOSTART};

// ------------------------------------------------------------ Nur einmal

/// Entwicklungsversionen laufen neben der installierten.
const NAME: &str = if cfg!(debug_assertions) { "dev.rostfrei.client.debug" } else { "dev.rostfrei.client" };
const PATH: &str = "/dev/rostfrei/client";
const INTERFACE: &str = "dev.rostfrei.client.Window";

static BUS: OnceLock<zbus::blocking::Connection> = OnceLock::new();
static APP: OnceLock<AppHandle> = OnceLock::new();

struct Window;

#[zbus::interface(name = "dev.rostfrei.client.Window")]
impl Window {
    /// Ein zweiter Start: das laufende Fenster zeigen.
    fn show(&self, token: String) {
        if let Some(app) = APP.get() {
            show_window(app, Some(token));
        }
    }
}

/// Verbindung zum Sitzungsbus, falls es einen gibt.
pub fn session_bus() -> Option<&'static zbus::blocking::Connection> {
    BUS.get()
}

/// `false`: Rostfrei läuft schon und zeigt jetzt sein Fenster.
pub fn claim() -> bool {
    match try_claim() {
        Ok(first) => first,
        Err(e) => {
            // Ohne Sitzungsbus oder wenn das laufende Programm nicht antwortet
            log::warn!("Nicht geprüft, ob Rostfrei schon läuft: {e}");
            true
        }
    }
}

fn try_claim() -> zbus::Result<bool> {
    let bus = zbus::blocking::connection::Builder::session()?
        .serve_at(PATH, Window)?
        .method_timeout(Duration::from_secs(3))
        .build()?;
    match bus.request_name_with_flags(NAME, RequestNameFlags::DoNotQueue.into()) {
        Ok(_) => {
            let _ = BUS.set(bus);
            Ok(true)
        }
        Err(zbus::Error::NameTaken) => {
            // Wer schon läuft, muss sich beim Anmelden nicht zeigen
            if !env::args().any(|a| a == AUTOSTART) {
                let token = ["XDG_ACTIVATION_TOKEN", "DESKTOP_STARTUP_ID"].iter().find_map(|k| env::var(k).ok());
                bus.call_method(Some(NAME), PATH, Some(INTERFACE), "Show", &(token.unwrap_or_default(),))?;
            }
            Ok(false)
        }
        Err(e) => Err(e),
    }
}

/// Fenster nach vorn. Unter Wayland geht das nur mit dem Token, das der Klick mitbringt.
pub fn raise(window: &WebviewWindow, token: Option<String>) {
    let target = window.clone();
    let done = window.run_on_main_thread(move || {
        let Ok(window) = target.gtk_window() else { return };
        if !window.is_active() && ignores_tokens(&WidgetExt::display(&window)) {
            // Neu geöffnet kommt es auch so nach vorn
            window.hide();
        }
        if let Some(token) = token {
            window.set_startup_id(&token);
        }
        // Nach einem versteckten Start ist auch der Inhalt noch nie gezeigt worden
        window.show_all();
        window.deiconify();
        window.present();
    });
    if let Err(e) = done {
        log::warn!("Fenster nicht gezeigt: {e}");
    }
}

/// GTK vor 3.24.35 (Ubuntu 22.04, AppImage) versteht das Token nur unter GNOME.
fn ignores_tokens(display: &gtk::gdk::Display) -> bool {
    let gnome = env::var("XDG_CURRENT_DESKTOP").is_ok_and(|d| d.contains("GNOME"));
    display.backend().is_wayland() && !gnome && gtk::check_version(3, 24, 35).is_some()
}

// --------------------------------------------------------------- Symbol

struct Symbol {
    app: AppHandle,
    look: Look,
    icons: Vec<ksni::Icon>,
}

/// Übliche Größen; die Leiste nimmt die passende.
fn icons(app: &AppHandle, look: &Look) -> Vec<ksni::Icon> {
    let Some(source) = crate::app_icon::current(app, &look.icon) else { return Vec::new() };
    [22, 32, 48, 64]
        .map(|size| {
            let mut data = picture(&source, size, look.count > 0);
            for p in data.chunks_exact_mut(4) {
                p.rotate_right(1);
            }
            ksni::Icon { width: size as i32, height: size as i32, data }
        })
        .into()
}

impl ksni::Tray for Symbol {
    fn id(&self) -> String {
        "rostfrei".into()
    }

    fn category(&self) -> Category {
        Category::Communications
    }

    fn title(&self) -> String {
        "Rostfrei".into()
    }

    fn icon_pixmap(&self) -> Vec<ksni::Icon> {
        self.icons.clone()
    }

    fn tool_tip(&self) -> ToolTip {
        ToolTip { title: self.look.title(), ..Default::default() }
    }

    fn activate(&mut self, _x: i32, _y: i32) {
        run(&self.app, Action::Open, ksni::current_xdg_activation_token());
    }

    fn menu(&self) -> Vec<MenuItem<Self>> {
        let item = |(action, label): &(Action, String)| {
            let action = *action;
            let icon = match action {
                Action::Open => "",
                Action::Mute => "microphone-sensitivity-muted",
                Action::HangUp => "call-stop",
                Action::Quit => "application-exit",
            };
            StandardItem {
                label: label.replace('_', "__"),
                icon_name: icon.into(),
                activate: Box::new(move |tray: &mut Self| run(&tray.app, action, ksni::current_xdg_activation_token())),
                ..Default::default()
            }
            .into()
        };
        let mut items: Vec<_> = self.look.menu.iter().map(item).collect();
        items.insert(items.len().saturating_sub(1), MenuItem::Separator);
        items
    }

    fn watcher_online(&self) {
        tray_changed(&self.app, true);
    }

    fn watcher_offline(&self, _reason: ksni::OfflineReason) -> bool {
        tray_changed(&self.app, false);
        true
    }
}

pub struct Tray {
    handle: Option<ksni::Handle<Symbol>>,
}

impl Tray {
    pub async fn new(app: &AppHandle, look: Look) -> Self {
        let _ = APP.set(app.clone());
        // `spawn` meldet eine fehlende Leiste über `watcher_offline`
        app.state::<super::Desktop>().tray.store(true, std::sync::atomic::Ordering::SeqCst);
        let symbol = Symbol { icons: icons(app, &look), app: app.clone(), look };
        let handle = match symbol.assume_sni_available(true).spawn().await {
            Ok(handle) => Some(handle),
            Err(e) => {
                log::info!("Kein Symbol in der Leiste: {e}");
                tray_changed(app, false);
                None
            }
        };
        let tray = Self { handle };
        tray.count(0).await;
        tray
    }

    pub async fn update(&mut self, app: &AppHandle, look: Look) {
        self.count(look.count).await;
        if let Some(handle) = &self.handle {
            let icons = icons(app, &look);
            handle
                .update(|symbol| {
                    symbol.look = look;
                    symbol.icons = icons;
                })
                .await;
        }
    }

    /// Zahl am Programmsymbol in der Taskleiste.
    async fn count(&self, count: u32) {
        let Some(bus) = BUS.get() else { return };
        let state: HashMap<&str, Value> =
            HashMap::from([("count", Value::from(i64::from(count))), ("count-visible", Value::from(count > 0))]);
        let entry = ("application://Rostfrei.desktop", state);
        if let Err(e) = bus.inner().emit_signal(None::<&str>, PATH, "com.canonical.Unity.LauncherEntry", "Update", &entry).await {
            log::debug!("Zähler nicht gemeldet: {e}");
        }
    }
}

// ------------------------------------------------------------- Autostart

fn autostart_file() -> Option<PathBuf> {
    let config = env::var_os("XDG_CONFIG_HOME").map(PathBuf::from).filter(|p| p.is_absolute());
    let config = config.or_else(|| env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))?;
    Some(config.join("autostart/Rostfrei.desktop"))
}

pub fn autostart() -> bool {
    // Manche Systemeinstellungen schalten mit `Hidden=true` ab, statt zu löschen
    autostart_file().and_then(|p| fs::read_to_string(p).ok()).is_some_and(|s| !s.lines().any(|l| l.trim() == "Hidden=true"))
}

pub fn set_autostart(on: bool) -> io::Result<()> {
    let path = autostart_file().ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))?;
    if !on {
        return match fs::remove_file(&path) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        };
    }
    // Ein AppImage läuft aus einem Ordner, den es beim nächsten Start nicht mehr gibt
    let program = match env::var_os("APPIMAGE") {
        Some(image) => PathBuf::from(image),
        None => env::current_exe()?,
    };
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    fs::write(&path, autostart_entry(&program.to_string_lossy()))
}

fn autostart_entry(program: &str) -> String {
    // Anführungszeichen und Sonderzeichen nach der „Desktop Entry Specification“
    let mut exec = String::with_capacity(program.len() + 8);
    for c in program.chars() {
        match c {
            '"' | '`' | '$' => exec.extend(['\\', '\\', c]),
            '\\' => exec.push_str("\\\\\\\\"),
            '%' => exec.push_str("%%"),
            c => exec.push(c),
        }
    }
    format!("[Desktop Entry]\nType=Application\nName=Rostfrei\nExec=\"{exec}\" {AUTOSTART}\nIcon=rostfrei\nTerminal=false\nX-GNOME-Autostart-enabled=true\n")
}

// ------------------------------------------------------- Rechtschreibung

/// WebKitGTK prüft nur, wenn man es darum bittet: mit den Wörterbüchern des Systems
/// für seine Sprachen und Englisch. Fehlende überspringt es.
pub fn check_spelling(window: &WebviewWindow) {
    let _ = window.with_webview(|w| {
        use webkit2gtk::{WebContextExt, WebViewExt};
        let Some(context) = w.inner().context() else { return };
        let names = gtk::glib::language_names();
        let mut languages: Vec<&str> = names.iter().map(|n| n.as_str()).filter(|n| !n.contains(['.', '@']) && *n != "C").collect();
        languages.push("en_US");
        context.set_spell_checking_languages(&languages);
        context.set_spell_checking_enabled(true);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn autostart_entries_are_quoted() {
        let line = |p: &str| autostart_entry(p).lines().find(|l| l.starts_with("Exec=")).unwrap().to_string();
        assert_eq!(line("/usr/bin/rostfrei"), "Exec=\"/usr/bin/rostfrei\" --autostart");
        assert_eq!(line("/home/a b/50%/Rost$frei.AppImage"), "Exec=\"/home/a b/50%%/Rost\\\\$frei.AppImage\" --autostart");
    }
}
