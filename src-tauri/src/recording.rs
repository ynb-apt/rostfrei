//! Sprachnachrichten aufnehmen: Mikrofon öffnen, Pegel melden, OGG liefern.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use base64::Engine as _;
use rostfrei_core::i18n::tr;
use rostfrei_voice::recorder::Recorder;
use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Manager};

use crate::events::emit;
use crate::state::{lock, AppState};

type CmdResult<T> = Result<T, String>;

/// Ohne neuen Ton gilt das Mikrofon nach dieser Zeit als verschwunden.
const SILENT_FOR: Duration = Duration::from_secs(4);

#[derive(Default)]
pub struct Recording {
    /// Laufende Nummer und Aufnahme
    current: Mutex<Option<(u64, Recorder)>>,
    counter: AtomicU64,
}

#[derive(Serialize)]
pub struct Note {
    /// OGG/Opus, Base64
    data: String,
    duration: f32,
    /// Lautstärke-Verlauf, Base64
    waveform: String,
}

/// Verwirft eine laufende Aufnahme und gibt das Mikrofon frei.
pub fn discard(app: &AppHandle) {
    let old = lock(&app.state::<Recording>().current).take();
    if old.is_some() {
        // Geräte schließen kann kurz dauern
        tauri::async_runtime::spawn_blocking(move || drop(old));
    }
}

/// Startet die Aufnahme; Pegel und Länge kommen als `rf:record`.
#[tauri::command]
pub async fn record_start(app: AppHandle) -> CmdResult<()> {
    if crate::voice::in_call(&app) {
        return Err(tr("core.voice.recordInCall"));
    }
    if !crate::voice_android::ask_microphone(&app).await {
        return Err(tr("core.voice.noMicrophone"));
    }
    discard(&app);
    let settings = crate::voice::audio_settings(&lock(&app.state::<AppState>().settings));
    let handle = app.clone();
    let recorder = tauri::async_runtime::spawn_blocking(move || {
        let on_level = Box::new(move |level: f32, seconds: f32| emit(&handle, "rf:record", json!({ "level": level, "seconds": seconds })));
        Recorder::start(settings.input.as_deref(), settings.processing, on_level)
    })
    .await
    .map_err(|e| e.to_string())??;
    let recording = app.state::<Recording>();
    let id = recording.counter.fetch_add(1, Ordering::Relaxed) + 1;
    *lock(&recording.current) = Some((id, recorder));
    tauri::async_runtime::spawn(watch(app.clone(), id));
    Ok(())
}

/// Bemerkt, wenn das Mikrofon während der Aufnahme verschwindet.
async fn watch(app: AppHandle, id: u64) {
    loop {
        tokio::time::sleep(Duration::from_secs(1)).await;
        let quiet = match &*lock(&app.state::<Recording>().current) {
            Some((current, r)) if *current == id => r.last_sound().elapsed(),
            _ => return,
        };
        if quiet > SILENT_FOR {
            discard(&app);
            emit(&app, "rf:record", json!({ "error": tr("core.voice.noMicrophone") }));
            return;
        }
    }
}

/// Beendet die Aufnahme; ohne `keep` wird sie verworfen.
#[tauri::command]
pub async fn record_stop(app: AppHandle, keep: bool) -> CmdResult<Option<Note>> {
    let Some((_, recorder)) = lock(&app.state::<Recording>().current).take() else { return Ok(None) };
    let done = tauri::async_runtime::spawn_blocking(move || recorder.finish()).await.map_err(|e| e.to_string())?;
    let encode = |bytes: &[u8]| base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(done.filter(|_| keep).map(|r| Note { data: encode(&r.ogg), duration: r.seconds, waveform: encode(&r.waveform) }))
}
