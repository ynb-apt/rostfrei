//! Farbe des Fensters passend zum Design und (nur Android) hell oder dunkel laut System.
//! Auf dem Desktop meldet die WebView einen Wechsel selbst (`prefers-color-scheme`).

use tauri::window::Color;
use tauri::WebviewWindow;

use crate::state::Settings;

/// `#rrggbb`
fn parse(color: &str) -> Option<Color> {
    let hex = color.strip_prefix('#').filter(|hex| hex.len() == 6)?;
    let [_, r, g, b] = u32::from_str_radix(hex, 16).ok()?.to_be_bytes();
    Some(Color(r, g, b, 255))
}

/// Farben, in denen das Fenster beim Start erscheint, bis die Oberfläche gezeichnet ist:
/// für ein helles und für ein dunkles System.
pub fn start_colors(settings: &Settings) -> (Color, Color) {
    let or_default = |color: &str| parse(color).unwrap_or(Color(0x21, 0x1d, 0x1b, 255));
    (or_default(&settings.start_light), or_default(&settings.start_dark))
}

/// Gleich nach dem Anlegen des Fensters (das dabei die dunkle Farbe bekommen hat).
#[cfg(desktop)]
pub fn at_start(window: &WebviewWindow, (light, dark): (Color, Color)) {
    if light != dark && system_light(window) {
        let _ = window.set_background_color(Some(light));
    }
    // WebKit zeigt erst kurz einen leeren, schwarzen Puffer. Solange die Ansicht durchsichtig
    // ist, sieht man dort die Farbe des Fensters; `set_frame` macht sie wieder deckend.
    #[cfg(target_os = "linux")]
    let _ = window.with_webview(|w| {
        use webkit2gtk::WebViewExt;
        w.inner().set_background_color(&gtk::gdk::RGBA::new(0., 0., 0., 0.));
    });
}

#[cfg(all(desktop, not(target_os = "linux")))]
fn system_light(window: &WebviewWindow) -> bool {
    matches!(window.theme(), Ok(tauri::Theme::Light))
}

/// Dieselbe Quelle wie WebKit für `prefers-color-scheme`. Die Antwort des Portals hat tao beim
/// Anlegen des Fensters schon in die GTK-Einstellung übertragen.
#[cfg(target_os = "linux")]
fn system_light(_: &WebviewWindow) -> bool {
    use gtk::prelude::GtkSettingsExt;
    gtk::Settings::default().is_some_and(|s| {
        let dark_theme = s.gtk_theme_name().is_some_and(|name| name.to_lowercase().ends_with("-dark"));
        !s.is_gtk_application_prefer_dark_theme() && !dark_theme
    })
}

/// Farbe um die Oberfläche herum: auf dem Desktop die des Fensters (beim Vergrößern und
/// Neuladen zu sehen), auf dem Handy die hinter Status- und Navigationsleiste.
#[tauri::command]
pub async fn set_frame(window: WebviewWindow, color: String, light: bool) -> Result<(), String> {
    let color = parse(&color).ok_or_else(|| rostfrei_core::i18n::tr("core.error.badInput"))?;
    #[cfg(target_os = "android")]
    {
        use jni::objects::JValue;
        let argb = i32::from_be_bytes([color.3, color.0, color.1, color.2]);
        crate::android::call_activity(&window, move |env, activity| {
            env.call_method(activity, "setFrame", "(IZ)V", &[JValue::Int(argb), JValue::from(light)])?.v()
        })
        .await
    }
    #[cfg(desktop)]
    {
        let _ = light; // Symbole in den Leisten gibt es nur auf dem Handy
        window.set_background_color(Some(color)).map_err(|e| e.to_string())
    }
}

/// Ist das System gerade dunkel? Die Oberfläche fragt nach, weil die Activity bei einem
/// Wechsel weiterläuft und die WebView davon nicht immer erfährt.
#[cfg(target_os = "android")]
#[tauri::command]
pub async fn system_dark(window: WebviewWindow) -> Result<bool, String> {
    crate::android::call_activity(&window, |env, activity| env.call_method(activity, "systemDark", "()Z", &[])?.z()).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn farben_beim_start() {
        assert_eq!(parse("#f4ecdb"), Some(Color(0xf4, 0xec, 0xdb, 255)));
        for bad in ["", "f4ecdb", "#fff", "#f4ecdb00", "#zzzzzz", "rot"] {
            assert_eq!(parse(bad), None, "{bad}");
        }
        let settings = Settings { start_light: "#eff1f5".into(), start_dark: "kaputt".into(), ..Settings::default() };
        assert_eq!(start_colors(&settings), (Color(0xef, 0xf1, 0xf5, 255), Color(0x21, 0x1d, 0x1b, 255)));
    }
}
