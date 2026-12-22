//! Android: im Hintergrund am Leben bleiben – ohne Google-Push.
//!
//! Zwei Anlässe: die Einstellung „Hintergrundverbindung“ (standardmäßig aus)
//! und ein laufender Anruf. Dann startet die MainActivity einen
//! Vordergrunddienst (`BackgroundService.kt`). Er zeigt die von Android verlangte
//! dauerhafte Mitteilung und hält den Prozess – und damit die Gateway-Verbindung
//! bzw. den Anruf des Rust-Kerns – am Leben. Auf dem Desktop gibt es nichts zu tun.

use tauri::AppHandle;

/// Dienst passend zu Einstellung, Anmeldung und Anruf umschalten (läuft nebenher).
pub fn sync(app: &AppHandle) {
    #[cfg(target_os = "android")]
    {
        let app = app.clone();
        tauri::async_runtime::spawn(async move { service::sync(&app).await });
    }
    #[cfg(not(target_os = "android"))]
    let _ = app;
}

#[cfg(target_os = "android")]
mod service {
    use jni::objects::JValue;
    use rostfrei_core::i18n::tr;
    use tauri::{AppHandle, Manager};
    use tokio::sync::Mutex;

    use crate::android::call_activity;
    use crate::state::{lock, AppState};

    /// Entspricht den Konstanten in `BackgroundService.kt`.
    const OFF: i32 = 0;
    const CONNECTION: i32 = 1;
    const CALL: i32 = 2;

    #[derive(Debug, Clone, PartialEq)]
    struct Wanted {
        kind: i32,
        camera: bool,
        since: i64,
        /// Kanalname, Titel, Text, Stumm-Knopf, Auflegen-Knopf – eine Zeile je Text
        texts: String,
    }

    /// Zuletzt gemeldeter Stand
    static DONE: Mutex<Option<Wanted>> = Mutex::const_new(None);

    fn wanted(app: &AppHandle) -> Wanted {
        let state = app.state::<AppState>();
        let (enabled, content) = {
            let s = lock(&state.settings);
            (s.background_connection, s.notification_content)
        };
        if let Some(call) = crate::voice::running(app) {
            let title = if content { call.name.replace('\n', " ") } else { "Rostfrei".into() };
            let mute = tr(if call.muted { "core.voice.unmute" } else { "core.voice.mute" });
            return Wanted {
                kind: CALL,
                camera: call.camera,
                since: call.since.and_then(|ms| i64::try_from(ms).ok()).unwrap_or(0),
                texts: [tr("core.voice.channel"), title, tr("core.voice.running"), mute, tr("core.voice.hangUp")].join("\n"),
            };
        }
        // Angemeldet = es gibt eine Gateway-Verbindung (die Sitzung kommt erst mit READY).
        let kind = if enabled && lock(&state.gateway).is_some() { CONNECTION } else { OFF };
        let texts = [tr("core.background.channel"), tr("core.background.title"), tr("core.background.text")].join("\n");
        Wanted { kind, camera: false, since: 0, texts }
    }

    pub async fn sync(app: &AppHandle) {
        // Erst mit der Sperre lesen: Folgen mehrere Aufrufe kurz aufeinander, gilt der neueste Stand.
        let mut done = DONE.lock().await;
        let next = wanted(app);
        if done.as_ref() == Some(&next) || (done.is_none() && next.kind == OFF) {
            return;
        }
        match apply(app, next.clone()).await {
            Ok(()) => *done = Some(next),
            Err(e) => log::warn!("Hintergrunddienst nicht umgeschaltet: {e}"),
        }
    }

    async fn apply(app: &AppHandle, w: Wanted) -> Result<(), String> {
        let window = app.get_webview_window("main").ok_or("kein Hauptfenster")?;
        let ok = call_activity(&window, move |env, activity| {
            let texts = env.new_string(&w.texts)?;
            env.call_method(
                activity,
                "setBackground",
                "(IZJLjava/lang/String;)Z",
                &[JValue::Int(w.kind), JValue::Bool(u8::from(w.camera)), JValue::Long(w.since), (&texts).into()],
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
}
