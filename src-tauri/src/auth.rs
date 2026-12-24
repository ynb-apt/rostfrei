//! An- und Abmelden.

use std::sync::atomic::Ordering;
use std::sync::Mutex;

use rostfrei_core::i18n::{tr, trf};
use rostfrei_core::{ClientInfo, Error};
use rostfrei_vault::Problem;
use tauri::async_runtime::JoinHandle;
use tauri::{AppHandle, Manager};
use tokio::sync::Semaphore;

use crate::events::{set_status, start_gateway};
use crate::state::{lock, AppState, Settings, TokenOrigin};
use crate::storage::{self, StoredSession};
use crate::vault;

/// Wartet auf den Schlüssel zur gespeicherten Anmeldung.
static WAITING: Mutex<Option<JoinHandle<()>>> = Mutex::new(None);
/// Geschlossen, sobald das Fenster da ist
static WINDOW: Semaphore = Semaphore::const_new(0);

/// Bereinigt einen eingefügten Token (Anführungszeichen, Leerzeichen).
pub fn normalize_token(raw: &str) -> Result<String, String> {
    let token = raw.trim().trim_matches(|c| c == '"' || c == '\'').trim();
    if token.len() < 50 || token.len() > 200 {
        return Err(tr("core.auth.badLength"));
    }
    if token.starts_with("Bot ") || token.starts_with("Bearer ") {
        return Err(tr("core.auth.unsupported"));
    }
    if !token
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return Err(tr("core.auth.badChars"));
    }
    Ok(token.to_string())
}

/// Prüft den Token bei Discord, speichert ihn und verbindet das Gateway.
///
/// `browser` ist die Kennung des Browsers, in dem man sich gerade angemeldet
/// hat. Rostfrei benutzt sie für die ganze Sitzung, schon für die erste
/// Anfrage: Discord beendet eine Sitzung sofort, wenn sie kurz nach der
/// Anmeldung von einem scheinbar anderen Gerät oder Browser kommt.
pub async fn login_with_token(
    app: &AppHandle,
    raw: &str,
    origin: TokenOrigin,
    browser: Option<ClientInfo>,
) -> Result<(), String> {
    let token = normalize_token(raw)?;
    stop_waiting(app).await;
    let state = app.state::<AppState>();
    let info = identity_for_login(&state, browser).await;
    use_identity(&state, info.clone());
    state.http.set_token(Some(token.clone()));
    let user = match state.http.current_user().await {
        Ok(user) => user,
        Err(Error::Unauthorized) => {
            state.http.set_token(None);
            return Err(tr("core.auth.rejected"));
        }
        Err(e) => {
            state.http.set_token(None);
            return Err(e.to_string());
        }
    };
    vault::prepare(app).await;
    storage::save_session(
        app,
        StoredSession {
            token: token.clone(),
            origin,
            client: Some(info),
        },
    )
    .map_err(|e| trf("core.auth.saveFailed", &[("detail", &e)]))?;
    *lock(&state.origin) = Some(origin);
    start_gateway(app, token);
    if let Some(id) = user["id"].as_str() {
        crate::accounts::signed_in(app, id).await;
    }
    vault::protect_later(app);
    Ok(())
}

/// Discord hat einen neuen Token ausgestellt (Kennwort oder Anmeldung geändert):
/// speichern und die Verbindung damit neu aufbauen – der alte gilt nicht mehr.
pub fn replace_token(app: &AppHandle, raw: &str) -> Result<(), String> {
    let token = normalize_token(raw)?;
    let state = app.state::<AppState>();
    if state.http.token().as_deref() == Some(token.as_str()) {
        return Ok(());
    }
    let origin = lock(&state.origin).unwrap_or(TokenOrigin::Manual);
    let client = Some(lock(&state.client).clone());
    storage::save_session(app, StoredSession { token: token.clone(), origin, client })
        .map_err(|e| trf("core.auth.saveFailed", &[("detail", &e)]))?;
    state.http.set_token(Some(token.clone()));
    start_gateway(app, token);
    Ok(())
}

/// Die Oberfläche ist geladen, ihr Fenster also zu sehen.
pub fn window_ready() {
    WINDOW.close();
}

/// Beim Start: gespeicherte Sitzung ohne Wartezeit wiederaufnehmen. Ist sie
/// verschlüsselt, holt Rostfrei nebenher den Schlüssel vom System; das kann
/// dauern, wenn es dafür erst nach einem Passwort fragt.
pub fn resume_stored_session(app: &AppHandle) {
    let Some(stored) = storage::load_session(app) else {
        vault::protect_later(app); // für die beiseitegelegten Konten
        return set_status(app, "logged_out", None);
    };
    if let Some(session) = vault::peek(&stored) {
        return resume(app, session);
    }
    set_status(app, "unlocking", None);
    let app = app.clone();
    let task = tauri::async_runtime::spawn(async move {
        let mut session = vault::unlock(&stored, false).await;
        if matches!(session, Err(Problem::Locked)) {
            // Zu früh gefragt, läge das Passwortfenster des Systems unter dem von Rostfrei
            let _ = WINDOW.acquire().await;
            session = vault::unlock(&stored, true).await;
        }
        let why = match session {
            Ok(session) => return resume(&app, session),
            Err(Problem::Missing) => {
                vault::lost();
                "missing".into()
            }
            Err(Problem::Locked) => "locked".into(),
            Err(Problem::Unsupported) => "none".into(),
            Err(Problem::Failed(e)) => format!("failed: {e}"),
        };
        log::warn!("Gespeicherte Anmeldung nicht zu öffnen: {why}");
        set_status(&app, "sealed", Some(why));
    });
    *lock(&WAITING) = Some(task);
}

/// Wer sich neu anmeldet, wartet nicht länger auf den Schlüssel: Sonst käme der alte Login mitten hinein.
pub async fn stop_waiting(app: &AppHandle) {
    let task = lock(&WAITING).take();
    if let Some(task) = task {
        task.abort();
        let _ = task.await;
    }
    if lock(&app.state::<AppState>().status).state == "unlocking" {
        set_status(app, "sealed", Some("locked".into()));
    }
}

/// Es gibt einen gespeicherten Login, aber sein Schlüssel fehlt noch.
pub fn is_sealed(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    let status = lock(&state.status);
    status.state == "unlocking" || (status.state == "sealed" && status.detail.as_deref() != Some("missing"))
}

/// Verbindet mit einer gespeicherten Sitzung – mit derselben Kennung wie bei
/// der Anmeldung.
fn resume(app: &AppHandle, stored: StoredSession) {
    let state = app.state::<AppState>();
    let settings = lock(&state.settings).clone();
    // Sitzungen bis 0.3.0 haben keine gespeicherte Kennung.
    let mut info = stored
        .client
        .unwrap_or_else(|| ClientInfo::new(&settings.locale, None));
    apply_settings(&mut info, &settings);
    use_identity(&state, info);
    state.http.set_token(Some(stored.token.clone()));
    *lock(&state.origin) = Some(stored.origin);
    start_gateway(app, stored.token);
    vault::protect_later(app);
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
    crate::saved::keep_only(app, &crate::accounts::known(app));
    Ok(())
}

pub fn logout_local(app: &AppHandle, reason: Option<String>) {
    disconnect(app);
    storage::clear_session(app);
    vault::tidy(app);
    set_status(app, "logged_out", reason);
}

/// Trennt die Verbindung und vergisst alles zum Konto außer dem gespeicherten Zugang.
pub fn disconnect(app: &AppHandle) {
    crate::voice::leave_on_logout(app);
    crate::notify::clear(app);
    crate::saved::clear(app);
    crate::recording::discard(app);
    app.state::<crate::files::Files>().reset();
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
    let settings = lock(&state.settings).clone();
    use_identity(&state, ClientInfo::new(&settings.locale, settings.build_number));
    crate::background::sync(app);
    #[cfg(desktop)]
    crate::desktop::refresh(app);
}

/// Kennung für eine neue Sitzung: die des Browsers, in dem man sich angemeldet
/// hat, sonst die Standardkennung mit der Build-Nummer des aktuellen Web-Clients.
async fn identity_for_login(state: &AppState, browser: Option<ClientInfo>) -> ClientInfo {
    let settings = lock(&state.settings).clone();
    let mut info = match browser {
        Some(info) => info,
        None => {
            let mut info = ClientInfo::new(&settings.locale, None);
            if settings.build_number.is_none() {
                if let Some(build) = state.http.web_build_number().await {
                    info.build_number = build;
                }
            }
            info
        }
    };
    apply_settings(&mut info, &settings);
    info
}

/// Sprache und eine eventuell fest eingestellte Build-Nummer übernehmen.
pub fn apply_settings(info: &mut ClientInfo, settings: &Settings) {
    info.set_locale(&settings.locale);
    if let Some(build) = settings.build_number {
        info.build_number = build;
    }
}

fn use_identity(state: &AppState, info: ClientInfo) {
    state.http.set_client_info(&info);
    *lock(&state.client) = info;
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
