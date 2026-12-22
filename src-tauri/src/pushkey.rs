//! Push-to-Talk auch dann, wenn Rostfrei nicht im Vordergrund ist (auf Wunsch).
//!
//! Gehört wird auf die Taste nur während eines Anrufs. Unter Linux teilt das
//! Desktop-Portal sie zu – man wählt sie dort, und Rostfrei erfährt nur, wann sie
//! gedrückt ist. Windows wird nach genau dieser einen Taste gefragt. Im eigenen
//! Fenster wertet weiterhin die Oberfläche die Taste aus (`voice.js`).

use rostfrei_core::i18n::tr;
use tauri::{AppHandle, Manager};
use tokio::sync::Mutex;

use crate::state::{lock, AppState};

#[cfg(target_os = "linux")]
#[path = "pushkey/linux.rs"]
mod system;
#[cfg(windows)]
#[path = "pushkey/windows.rs"]
mod system;

/// Taste, auf die gerade gehört wird; ohne [`system::Key`] hat es nicht geklappt.
static HELD: Mutex<Option<(String, Option<system::Key>)>> = Mutex::const_new(None);

/// Auf welche Taste zu hören ist (unter Linux leer: das weiß nur das Portal).
fn wanted(app: &AppHandle) -> Option<String> {
    if !crate::voice::in_call(app) {
        return None;
    }
    let state = app.state::<AppState>();
    let s = lock(&state.settings);
    let on = s.voice_mode == "push" && s.voice_push_global;
    on.then(|| if cfg!(windows) { s.voice_push_key.clone() } else { String::new() })
}

/// Nach jeder Änderung am Anruf oder an den Einstellungen (läuft nebenher).
pub fn sync(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut held = HELD.lock().await;
        let wanted = wanted(&app);
        if held.as_ref().map(|(code, _)| code) == wanted.as_ref() {
            return;
        }
        if let Some((_, Some(key))) = held.take() {
            key.release().await;
            crate::voice::set_key(&app, false);
        }
        if let Some(code) = wanted {
            let key = system::Key::hold(&app, &code).await;
            *held = Some((code, key.map(|(key, _)| key).map_err(|e| log::warn!("Systemweite Taste: {e}")).ok()));
        }
    });
}

/// Beim Einschalten: Klappt es hier? Unter Linux fragt das System dabei nach der
/// Taste; liefert deren Namen, soweit bekannt.
#[tauri::command]
pub async fn try_push_key(app: AppHandle) -> Result<String, String> {
    let held = HELD.lock().await;
    if matches!(*held, Some((_, Some(_)))) {
        return Ok(String::new());
    }
    let code = lock(&app.state::<AppState>().settings).voice_push_key.clone();
    let (key, name) = system::Key::hold(&app, &code).await.map_err(|e| {
        log::warn!("Systemweite Taste: {e}");
        tr("core.voice.noGlobalKey")
    })?;
    key.release().await;
    Ok(name)
}
