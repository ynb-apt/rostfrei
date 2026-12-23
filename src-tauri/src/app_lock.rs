//! App-Sperre auf dem Handy: Rostfrei öffnet sich erst nach Fingerabdruck, Gesicht oder PIN.
//! Die Arbeit macht `AppLock.kt`; hier geht nur die Einstellung hinüber.

use jni::objects::JValue;
use tauri::{AppHandle, Manager, WebviewWindow};

use rostfrei_core::i18n::tr;

use crate::android::call_activity;

/// Minuten im Hintergrund bis zur Sperre; -1 = aus, -2 = Handy ohne Bildschirmsperre
#[tauri::command]
pub async fn app_lock(window: WebviewWindow) -> Result<i32, String> {
    call_activity(&window, |env, activity| env.call_method(activity, "lockState", "()I", &[])?.i()).await
}

/// Fragt nach Fingerabdruck oder PIN, bevor sich etwas ändert. Danach (auch nach „Abbrechen“)
/// bekommt die Oberfläche das Ereignis `rf-lock`.
#[tauri::command]
pub async fn set_app_lock(window: WebviewWindow, minutes: i32, title: String) -> Result<(), String> {
    call_activity(&window, move |env, activity| {
        let title = env.new_string(title)?;
        env.call_method(activity, "changeLock", "(ILjava/lang/String;)V", &[JValue::Int(minutes), (&title).into()])?.v()
    })
    .await
}

/// Den Text auf dem Knopf braucht `AppLock.kt` beim nächsten Start, bevor Rust läuft.
pub fn texts_changed(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else { return };
    tauri::async_runtime::spawn(async move {
        let done = call_activity(&window, |env, activity| {
            let text = env.new_string(tr("core.lock.unlock"))?;
            env.call_method(activity, "setLockText", "(Ljava/lang/String;)V", &[(&text).into()])?.v()
        });
        if let Err(e) = done.await {
            log::warn!("Text der App-Sperre: {e}");
        }
    });
}
