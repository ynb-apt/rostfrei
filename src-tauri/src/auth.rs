//! An- und Abmelden.

use std::sync::atomic::Ordering;

use rostfrei_core::Error;
use tauri::{AppHandle, Manager};

use crate::events::{set_status, start_gateway};
use crate::state::{lock, AppState, TokenOrigin};
use crate::storage::{self, StoredSession};

/// Bereinigt einen eingefügten Token (Anführungszeichen, Leerzeichen).
pub fn normalize_token(raw: &str) -> Result<String, String> {
    let token = raw.trim().trim_matches(|c| c == '"' || c == '\'').trim();
    if token.len() < 50 || token.len() > 200 {
        return Err("Das sieht nicht nach einem Discord-Token aus (falsche Länge).".into());
    }
    if token.starts_with("Bot ") || token.starts_with("Bearer ") {
        return Err("Bot- und OAuth-Tokens werden nicht unterstützt.".into());
    }
    if !token
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return Err("Der Token enthält ungültige Zeichen.".into());
    }
    Ok(token.to_string())
}

/// Prüft den Token bei Discord, speichert ihn und verbindet das Gateway.
pub async fn login_with_token(app: &AppHandle, raw: &str, origin: TokenOrigin) -> Result<(), String> {
    let token = normalize_token(raw)?;
    let state = app.state::<AppState>();
    state.http.set_token(Some(token.clone()));
    match state.http.current_user().await {
        Ok(_) => {}
        Err(Error::Unauthorized) => {
            state.http.set_token(None);
            return Err("Discord hat den Token abgelehnt. Bitte prüfe ihn noch einmal.".into());
        }
        Err(e) => {
            state.http.set_token(None);
            return Err(e.to_string());
        }
    }
    storage::save_session(
        app,
        &StoredSession {
            token: token.clone(),
            origin,
        },
    )
    .map_err(|e| format!("Token konnte nicht gespeichert werden: {e}"))?;
    *lock(&state.origin) = Some(origin);
    start_gateway(app, token);
    Ok(())
}

/// Beim Start: gespeicherte Sitzung ohne Wartezeit wiederaufnehmen.
pub fn resume_stored_session(app: &AppHandle) -> bool {
    let Some(stored) = storage::load_session(app) else { return false };
    let state = app.state::<AppState>();
    state.http.set_token(Some(stored.token.clone()));
    *lock(&state.origin) = Some(stored.origin);
    start_gateway(app, stored.token);
    true
}

pub async fn logout(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let origin = *lock(&state.origin);
    // Nur Sitzungen beenden, die Rostfrei selbst erzeugt hat – ein von Hand
    // eingefügter Token gehört evtl. zu einem offenen Browser-Tab.
    if origin == Some(TokenOrigin::Web) {
        if let Err(e) = state.http.logout().await {
            log::warn!("Serverseitiges Abmelden fehlgeschlagen: {e}");
        }
    }
    logout_local(app, None);
    Ok(())
}

pub fn logout_local(app: &AppHandle, reason: Option<String>) {
    let state = app.state::<AppState>();
    state.generation.fetch_add(1, Ordering::SeqCst);
    if let Some(gw) = lock(&state.gateway).take() {
        gw.shutdown();
    }
    *lock(&state.session) = None;
    *lock(&state.origin) = None;
    *lock(&state.active_channel) = None;
    lock(&state.subscribed_guilds).clear();
    state.http.set_token(None);
    storage::clear_session(app);
    set_status(app, "logged_out", reason);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_normalization() {
        // Ausgedachter Token, zur Laufzeit zusammengesetzt, damit Secret-Scanner
        // ihn nicht für einen echten halten.
        let t = ["MTIzNDU2Nzg5MDEyMzQ1Njc4OQ", "GaBcDe", "abcdefghijklmnopqrstuvwxyz0123456789_-AB"].join(".");
        let t = t.as_str();
        assert_eq!(normalize_token(&format!("  \"{t}\"\n")).unwrap(), t);
        assert!(normalize_token("kurz").is_err());
        assert!(normalize_token(&format!("Bot {t}")).is_err());
        assert!(normalize_token(&format!("{t}<script>")).is_err());
    }
}
