//! Eigene Präsenz: Status und Status-Text ans Gateway senden, den Status-Text
//! in Discord speichern und ihn nach Ablauf wieder entfernen.

use std::sync::Mutex;
use std::time::Duration;

use rostfrei_core::manage;
use rostfrei_core::session::CustomStatus;
use rostfrei_core::snowflake;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, State};

use crate::events::emit;
use crate::state::{lock, AppState};

type CmdResult<T> = Result<T, String>;

/// Zuletzt gesendete Präsenz (Status, Aktivitäten). Gleiches wird nicht noch einmal
/// gesendet – sonst hielte Rostfrei gegen einen Statuswechsel auf einem anderen Gerät.
static LAST_SENT: Mutex<Option<(String, Value)>> = Mutex::new(None);

fn last_sent() -> std::sync::MutexGuard<'static, Option<(String, Value)>> {
    LAST_SENT.lock().unwrap_or_else(|e| e.into_inner())
}

/// Status für Opcode 3: der gewählte, bei „automatisch“ der in Discord gespeicherte.
pub fn current_status(state: &AppState) -> String {
    let setting = lock(&state.settings).status.clone();
    if matches!(setting.as_str(), "online" | "idle" | "dnd" | "invisible") {
        return setting;
    }
    lock(&state.session)
        .as_ref()
        .and_then(|s| s.settings_status().map(str::to_string))
        .unwrap_or_else(|| "online".to_string())
}

/// Präsenz senden (Status und Status-Text), wenn sie sich geändert hat, und den
/// Ablauf des Status-Texts planen.
pub fn push(app: &AppHandle) {
    let state = app.state::<AppState>();
    let status = current_status(&state);
    let now = snowflake::now_ms();
    let (activities, expires_at) = match lock(&state.session).as_ref() {
        Some(s) => (s.presence_activities(now), s.custom_status(now).and_then(|c| c.expires_at)),
        // Vor READY nichts senden: IDENTIFY trägt den Status schon
        None => return,
    };
    let next = (status, activities);
    let changed = last_sent().as_ref() != Some(&next);
    if changed {
        if let Some(gw) = lock(&state.gateway).as_ref() {
            gw.set_presence(&next.0, next.1.clone());
            *last_sent() = Some(next);
        }
    }
    if let Some(at) = expires_at {
        schedule_expiry(app, at);
    }
}

/// Nach READY: Ein gesetzter Status-Text kommt nicht von allein in die neue Sitzung.
pub fn after_ready(app: &AppHandle) {
    // Neue Sitzung: Sie kennt nur den Status aus IDENTIFY
    *last_sent() = None;
    let state = app.state::<AppState>();
    let active = lock(&state.session).as_ref().is_some_and(|s| s.custom_status(snowflake::now_ms()).is_some());
    if active {
        push(app);
    }
}

/// Status oder Status-Text wurde in einem anderen Client geändert (läuft nebenher,
/// damit nie eine Sperre doppelt genommen wird).
pub fn changed_elsewhere(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        notify_ui(&app);
        push(&app);
    });
}

fn notify_ui(app: &AppHandle) {
    let state = app.state::<AppState>();
    let cs = lock(&state.session).as_ref().and_then(|s| s.custom_status(snowflake::now_ms()).cloned());
    emit(app, "rf:presence", json!({ "custom_status": cs }));
}

fn schedule_expiry(app: &AppHandle, at: u64) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let wait = at.saturating_sub(snowflake::now_ms()) + 500;
        tokio::time::sleep(Duration::from_millis(wait)).await;
        let state = app.state::<AppState>();
        let expired = lock(&state.session).as_mut().is_some_and(|s| s.expire_custom_status(snowflake::now_ms()));
        if expired {
            notify_ui(&app);
            push(&app);
        }
    });
}

/// Status-Text setzen oder (ohne Text und Emoji) löschen; `expires_in` in Sekunden.
#[tauri::command]
pub async fn set_custom_status(
    app: AppHandle,
    state: State<'_, AppState>,
    text: Option<String>,
    emoji: Option<String>,
    emoji_id: Option<String>,
    expires_in: Option<u64>,
) -> CmdResult<Option<CustomStatus>> {
    let cs = manage::custom_status(text.as_deref(), emoji.as_deref(), emoji_id.as_deref(), expires_in, snowflake::now_ms())
        .map_err(|e| e.to_string())?;
    let value = cs.as_ref().map(CustomStatus::settings_value).unwrap_or(Value::Null);
    state.http.set_custom_status(value).await.map_err(|e| e.to_string())?;
    if let Some(s) = lock(&state.session).as_mut() {
        s.set_custom_status(cs.clone());
    }
    push(&app);
    Ok(cs)
}
