//! Android: Verbindung im Hintergrund offen halten – ohne Google-Push.
//!
//! Ist die Einstellung an und jemand angemeldet, startet die MainActivity einen
//! Vordergrunddienst (`BackgroundService.kt`). Er zeigt die von Android verlangte
//! dauerhafte Mitteilung und hält den Prozess – und damit die Gateway-Verbindung
//! des Rust-Kerns – am Leben, sodass Benachrichtigungen auch ankommen, während
//! Rostfrei im Hintergrund ist. Auf dem Desktop gibt es nichts zu tun.

use tauri::AppHandle;

/// Dienst passend zu Einstellung und Anmeldung starten oder beenden (läuft nebenher).
pub fn sync(app: &AppHandle) {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;

        use crate::state::{lock, AppState};

        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            // Erst hier lesen: Folgen mehrere Aufrufe kurz aufeinander, gilt der neueste Stand.
            // Angemeldet = es gibt eine Gateway-Verbindung (die Sitzung kommt erst mit READY).
            let wanted = {
                let state = app.state::<AppState>();
                let enabled = lock(&state.settings).background_connection;
                enabled && lock(&state.gateway).is_some()
            };
            if let Err(e) = apply(&app, wanted).await {
                log::warn!("Hintergrundverbindung nicht umgeschaltet: {e}");
            }
        });
    }
    #[cfg(not(target_os = "android"))]
    let _ = app;
}

#[cfg(target_os = "android")]
async fn apply(app: &AppHandle, enabled: bool) -> Result<(), String> {
    use jni::objects::JValue;
    use rostfrei_core::i18n::tr;
    use tauri::Manager;

    use crate::android::call_activity;

    let window = app.get_webview_window("main").ok_or("kein Hauptfenster")?;
    let texts = [tr("core.background.channel"), tr("core.background.title"), tr("core.background.text")];
    let ok = call_activity(&window, move |env, activity| {
        let channel = env.new_string(&texts[0])?;
        let title = env.new_string(&texts[1])?;
        let text = env.new_string(&texts[2])?;
        env.call_method(
            activity,
            "setBackgroundConnection",
            "(ZLjava/lang/String;Ljava/lang/String;Ljava/lang/String;)Z",
            &[JValue::Bool(u8::from(enabled)), (&channel).into(), (&title).into(), (&text).into()],
        )?
        .z()
    })
    .await?;
    if ok {
        Ok(())
    } else {
        Err("Android hat den Dienst abgelehnt".into())
    }
}
