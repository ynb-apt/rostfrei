//! Windows (und macOS): Mitteilungen über das Plugin. Ein Klick wird gemeldet,
//! solange die Mitteilung zu sehen ist; ersetzen oder entfernen lässt sie sich nicht.

use tauri::AppHandle;
use tauri_plugin_notification::NotificationExt;

use super::{pressed, Card, Press};

pub struct Board {
    app: AppHandle,
}

impl Board {
    pub async fn new(app: &AppHandle) -> Self {
        let handle = app.clone();
        let done = app.notification().on_action(move |action| {
            let Some(notification) = action.notification() else { return };
            let Some(key) = notification.extra().get("key").and_then(|v| v.as_str()) else { return };
            if let Some(press) = Press::from_button(action.action_id()) {
                tauri::async_runtime::spawn(pressed(handle.clone(), key.to_string(), press, None));
            }
        });
        if let Err(e) = done {
            log::warn!("Klicks auf Mitteilungen werden nicht gemeldet: {e}");
        }
        Self { app: app.clone() }
    }

    pub async fn show(&mut self, card: &Card) -> Result<(), String> {
        // Jede Nachricht ist hier eine eigene Mitteilung – darum nur die neueste zeigen
        let body = card.lines.last().cloned().unwrap_or_default();
        self.app.notification().builder().title(&card.title).body(body).extra("key", &card.key).show().map_err(|e| e.to_string())
    }

    pub async fn close(&mut self, _key: &str) {}

    pub async fn close_all(&mut self) {}
}
