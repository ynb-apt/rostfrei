//! Rostfrei am Computer: Symbol in der Leiste neben der Uhr, Zähler am
//! Programmsymbol, Autostart, Schließen in den Hintergrund – und nur ein
//! laufendes Programm.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use rostfrei_core::i18n::{tr, trf};
use serde::Serialize;
use tauri::image::Image;
use tauri::{AppHandle, Manager, State};
use tokio::sync::Notify;

use crate::state::{lock, AppState, Settings};

#[cfg(target_os = "linux")]
pub mod appimage;
#[cfg(target_os = "linux")]
#[path = "desktop/linux.rs"]
mod system;
#[cfg(not(target_os = "linux"))]
#[path = "desktop/windows.rs"]
mod system;

#[cfg(target_os = "linux")]
pub use system::{check_spelling, claim, session_bus};

/// Damit startet das System Rostfrei bei der Anmeldung.
pub const AUTOSTART: &str = "--autostart";
/// So lange darf die Leiste beim Anmelden oder nach einem Absturz fehlen, bis
/// ein verstecktes Fenster wieder erscheint.
const TRAY_PATIENCE: Duration = Duration::from_secs(20);

#[derive(Default)]
pub struct Desktop {
    wake: Notify,
    /// Das Symbol ist zu sehen – sonst käme man an ein verstecktes Fenster nicht mehr heran.
    tray: AtomicBool,
}

/// Was Symbol, Menü und Zähler zeigen.
#[derive(Debug, Clone, PartialEq)]
pub struct Look {
    /// Erwähnungen, Direktnachrichten und Freundschaftsanfragen
    pub count: u32,
    pub icon: String,
    pub menu: Vec<(Action, String)>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    Open,
    Mute,
    HangUp,
    Quit,
}

impl Look {
    fn now(app: &AppHandle) -> Self {
        let state = app.state::<AppState>();
        let count = lock(&state.session).as_ref().map_or(0, |s| s.attention());
        let mut menu = vec![(Action::Open, tr("core.tray.open"))];
        if let Some(muted) = crate::voice::muted(app) {
            menu.push((Action::Mute, tr(if muted { "core.voice.unmute" } else { "core.voice.mute" })));
            menu.push((Action::HangUp, tr("core.voice.hangUp")));
        }
        menu.push((Action::Quit, tr("core.tray.quit")));
        let icon = lock(&state.settings).app_icon.clone();
        Self { count, icon, menu }
    }

    pub fn title(&self) -> String {
        match self.count {
            0 => "Rostfrei".into(),
            n => format!("Rostfrei ({n})"),
        }
    }
}

/// Klick im Menü. `token` erlaubt dem Fenster unter Wayland, nach vorn zu kommen.
pub fn run(app: &AppHandle, action: Action, token: Option<String>) {
    match action {
        Action::Open => show_window(app, token),
        Action::Mute => press(app, crate::voice::MUTE),
        Action::HangUp => press(app, crate::voice::HANG_UP),
        Action::Quit => app.exit(0),
    }
}

fn press(app: &AppHandle, button: i32) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move { crate::voice::on_button(&app, button).await });
}

/// Gehört das Fenster beim Start versteckt?
pub fn starts_hidden(settings: &Settings) -> bool {
    settings.start_hidden && std::env::args().any(|a| a == AUTOSTART)
}

/// Legt das Symbol an und hält es auf dem neuesten Stand.
pub fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut shown = Look::now(&app);
        // Bis das Symbol steht, gilt es als fehlend
        tray_changed(&app, false);
        let mut tray = system::Tray::new(&app, shown.clone()).await;
        loop {
            app.state::<Desktop>().wake.notified().await;
            // Mehrere Änderungen kurz nacheinander zusammenfassen
            tokio::time::sleep(Duration::from_millis(200)).await;
            let look = Look::now(&app);
            if look != shown {
                tray.update(&app, look.clone()).await;
                shown = look;
            }
        }
    });
}

/// Zähler, Anruf, App-Icon oder Sprache haben sich vielleicht geändert.
pub fn refresh(app: &AppHandle) {
    app.state::<Desktop>().wake.notify_one();
}

/// Das Symbol ist jetzt zu sehen bzw. verschwunden.
fn tray_changed(app: &AppHandle, visible: bool) {
    app.state::<Desktop>().tray.store(visible, Ordering::SeqCst);
    if visible {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(TRAY_PATIENCE).await;
        let hidden = app.get_webview_window("main").is_some_and(|w| !w.is_visible().unwrap_or(true));
        if hidden && !app.state::<Desktop>().tray.load(Ordering::SeqCst) {
            show_window(&app, None);
        }
    });
}

/// Holt das Fenster nach vorn, auch wenn es versteckt oder minimiert ist.
pub fn show_window(app: &AppHandle, token: Option<String>) {
    if let Some(window) = app.get_webview_window("main") {
        system::raise(&window, token.filter(|t| !t.is_empty()));
    }
}

/// Beim Schließen des Fensters: `true`, wenn Rostfrei im Hintergrund weiterläuft.
pub fn keep_running(app: &AppHandle) -> bool {
    let wanted = lock(&app.state::<AppState>().settings).close_to_tray;
    if !wanted || !app.state::<Desktop>().tray.load(Ordering::SeqCst) {
        return false;
    }
    let Some(window) = app.get_webview_window("main") else { return false };
    // Ein verstecktes Fenster meldet nicht überall, dass es den Fokus verloren hat
    crate::commands::set_focused(app, false);
    window.hide().is_ok()
}

#[derive(Serialize)]
pub struct DesktopState {
    tray: bool,
    autostart: bool,
}

#[tauri::command]
pub fn desktop_state(desktop: State<'_, Desktop>) -> DesktopState {
    DesktopState { tray: desktop.tray.load(Ordering::SeqCst), autostart: system::autostart() }
}

#[tauri::command]
pub fn set_autostart(on: bool) -> Result<(), String> {
    system::set_autostart(on).map_err(|e| trf("core.tray.autostartFailed", &[("detail", &e)]))
}

// ------------------------------------------------------------------- Bilder

const DOT: [u8; 3] = [0xe0, 0x31, 0x31];

/// Das App-Icon in dieser Kantenlänge (RGBA), mit rotem Punkt, wenn etwas wartet.
fn picture(source: &Image<'_>, size: u32, dot: bool) -> Vec<u8> {
    let mut out = shrink(source.rgba(), source.width(), source.height(), size);
    if dot {
        draw_dot(&mut out, size, 0.72, 0.26);
    }
    out
}

/// Verkleinert auf `size` × `size`; jeder Punkt ist der Mittelwert seiner Fläche.
fn shrink(rgba: &[u8], width: u32, height: u32, size: u32) -> Vec<u8> {
    let mut out = Vec::with_capacity((size * size * 4) as usize);
    let range = |i: u32, full: u32| {
        let from = i * full / size;
        from..((i + 1) * full / size).max(from + 1)
    };
    for y in 0..size {
        for x in 0..size {
            let (mut color, mut alpha, mut n) = ([0u32; 3], 0u32, 0u32);
            for sy in range(y, height) {
                for sx in range(x, width) {
                    let at = ((sy * width + sx) * 4) as usize;
                    let Some(p) = rgba.get(at..at + 4) else { continue };
                    let a = u32::from(p[3]);
                    for (sum, c) in color.iter_mut().zip(p) {
                        *sum += u32::from(*c) * a;
                    }
                    alpha += a;
                    n += 1;
                }
            }
            out.extend(color.map(|c| (c / alpha.max(1)) as u8));
            out.push((alpha / n.max(1)) as u8);
        }
    }
    out
}

/// Punkt mit durchsichtigem Rand. Lage und Radius als Anteil der Kantenlänge.
fn draw_dot(rgba: &mut [u8], size: u32, center: f32, radius: f32) {
    let s = size as f32;
    for (i, p) in rgba.chunks_exact_mut(4).enumerate() {
        let (x, y) = ((i as u32 % size) as f32 + 0.5, (i as u32 / size) as f32 + 0.5);
        let distance = (x - center * s).hypot(y - center * s);
        let cover = |r: f32| (r * s - distance + 0.5).clamp(0.0, 1.0);
        let (inner, outer) = (cover(radius), cover(radius + 0.07));
        if outer <= 0.0 {
            continue;
        }
        let rest = f32::from(p[3]) / 255.0 * (1.0 - outer);
        let alpha = rest + inner;
        for (c, d) in p.iter_mut().zip(DOT) {
            *c = ((f32::from(*c) * rest + f32::from(d) * inner) / alpha.max(0.001)).round() as u8;
        }
        p[3] = (alpha * 255.0).round() as u8;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn icons_shrink_and_get_a_dot() {
        let mut big = vec![0u8; 64 * 64 * 4];
        for p in big.chunks_exact_mut(4) {
            p.copy_from_slice(&[10, 200, 30, 255]);
        }
        // Obere Hälfte durchsichtig: Ihre Farbe darf nicht einfließen
        for p in big.chunks_exact_mut(4).take(64 * 32) {
            p.copy_from_slice(&[255, 255, 255, 0]);
        }
        let image = Image::new_owned(big, 64, 64);
        let plain = picture(&image, 22, false);
        assert_eq!(plain.len(), 22 * 22 * 4);
        let at = |p: &[u8], x: usize, y: usize| <[u8; 4]>::try_from(&p[(y * 22 + x) * 4..][..4]).unwrap();
        assert_eq!(at(&plain, 5, 2)[3], 0);
        assert_eq!(at(&plain, 5, 18), [10, 200, 30, 255]);
        // Zeile 11 liegt genau auf der Grenze und behält die Farbe der sichtbaren Hälfte
        assert_eq!(at(&plain, 5, 11)[..3], [10, 200, 30]);
        let marked = picture(&image, 22, true);
        assert_eq!(at(&marked, 16, 16), [DOT[0], DOT[1], DOT[2], 255]);
        assert_eq!(at(&marked, 2, 18), at(&plain, 2, 18));
        // Durchsichtiger Rand zwischen Bild und Punkt
        assert!(at(&marked, 9, 16)[3] < 200);
    }
}
