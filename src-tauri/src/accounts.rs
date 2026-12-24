//! Mehrere Konten auf einem Gerät. Verbunden ist immer eins; die anderen warten
//! angemeldet in `accounts.json`, geschützt wie `session.json`. Ihre Tokens
//! bleiben im Rust-Kern, die Oberfläche erfährt nur Name und Bild.

use std::sync::Mutex;

use rostfrei_core::i18n::tr;
use rostfrei_core::{ClientInfo, Http};
use rostfrei_vault::Problem;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::events::set_status;
use crate::state::{lock, AppState, TokenOrigin};
use crate::storage::{self, Home, Stored, StoredSession};
use crate::vault;

const FILE: &str = "accounts.json";

/// Lesen, ändern und schreiben immer am Stück
static LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Serialize, Deserialize)]
struct Parked {
    #[serde(flatten)]
    who: Account,
    /// Nur der Zugang ist verschlüsselt: Welche Konten es gibt, zeigt auch die Anmeldeseite.
    session: Stored,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Account {
    id: String,
    username: String,
    #[serde(default)]
    global_name: Option<String>,
    #[serde(default)]
    avatar: Option<String>,
}

fn load(app: &impl Home) -> Vec<Parked> {
    storage::load_private(app, FILE).unwrap_or_default()
}

fn save(app: &impl Home, list: &[Parked]) -> Result<(), String> {
    let done = if list.is_empty() { storage::remove(app, FILE) } else { storage::save_private(app, FILE, &list) };
    done.map_err(|e| rostfrei_core::i18n::trf("core.error.saveFile", &[("detail", &e)]))
}

/// Das verbundene Konto, so wie es beiseitegelegt würde.
fn current(app: &AppHandle) -> Option<Parked> {
    let state = app.state::<AppState>();
    let me = lock(&state.session).as_ref()?.me.clone();
    let session = StoredSession {
        token: state.http.token()?,
        origin: lock(&state.origin).unwrap_or(TokenOrigin::Manual),
        client: Some(lock(&state.client).clone()),
    };
    let who = Account { id: me.id, username: me.username, global_name: me.global_name, avatar: me.avatar };
    Some(Parked { who, session: vault::seal(session) })
}

/// Fügt das verbundene Konto hinzu (oder erneuert seinen Eintrag). Fehler, wenn
/// zwar eins angemeldet, aber noch nicht bekannt ist, wem es gehört – auch, weil
/// der Schlüssel zum gespeicherten Login fehlt.
fn with_current(app: &AppHandle, mut list: Vec<Parked>) -> Result<Vec<Parked>, String> {
    if !app.state::<AppState>().http.has_token() && !crate::auth::is_sealed(app) {
        return Ok(list);
    }
    let own = current(app).ok_or_else(|| tr("core.accounts.notReady"))?;
    list.retain(|p| p.who.id != own.who.id);
    list.push(own);
    Ok(list)
}

/// Die gespeicherten Zugänge, für `vault.rs`
pub fn sessions(app: &impl Home) -> Vec<Stored> {
    let _guard = lock(&LOCK);
    load(app).into_iter().map(|p| p.session).collect()
}

/// Schreibt die Zugänge neu, für die `change` eine andere Fassung liefert.
pub fn update_sessions(app: &impl Home, change: impl Fn(&Stored) -> Option<Stored>) -> Result<(), String> {
    let _guard = lock(&LOCK);
    let mut list = load(app);
    let mut changed = false;
    for parked in &mut list {
        if let Some(session) = change(&parked.session) {
            parked.session = session;
            changed = true;
        }
    }
    if changed { save(app, &list) } else { Ok(()) }
}

fn find(app: &AppHandle, id: &str) -> Option<Parked> {
    let _guard = lock(&LOCK);
    load(app).into_iter().find(|p| p.who.id == id)
}

/// Die beiseitegelegten Konten.
#[tauri::command]
pub fn list_accounts(app: AppHandle) -> Vec<Account> {
    let _guard = lock(&LOCK);
    load(&app).into_iter().map(|p| p.who).collect()
}

/// Alle Konten auf diesem Gerät, auch das verbundene.
pub fn known(app: &AppHandle) -> Vec<String> {
    let me = lock(&app.state::<AppState>().session).as_ref().map(|s| s.me.id.clone());
    let _guard = lock(&LOCK);
    load(app).into_iter().map(|p| p.who.id).chain(me).collect()
}

/// Legt das verbundene Konto beiseite, ohne es abzumelden (um ein weiteres hinzuzufügen).
#[tauri::command]
pub async fn park_account(app: AppHandle) -> Result<(), String> {
    {
        let _guard = lock(&LOCK);
        save(&app, &with_current(&app, load(&app))?)?;
    }
    crate::auth::disconnect(&app);
    storage::clear_session(&app);
    set_status(&app, "logged_out", None);
    Ok(())
}

/// Wechselt zu einem beiseitegelegten Konto.
#[tauri::command]
pub async fn switch_account(app: AppHandle, id: String) -> Result<(), String> {
    let next = find(&app, &id).ok_or_else(|| tr("core.accounts.gone"))?;
    with_current(&app, Vec::new())?; // geht es gerade nicht, fragt das System auch nicht nach einem Passwort
    // Lässt sich der Zugang nicht öffnen, bleibt alles, wie es ist
    let session = vault::unlock(&next.session, true).await.map_err(vault::explain)?;
    {
        let _guard = lock(&LOCK);
        // Zuerst alle sichern, zuletzt aufräumen: So geht bei keinem Abbruch ein Zugang verloren.
        let mut list = with_current(&app, load(&app))?;
        save(&app, &list)?;
        storage::save_session(&app, session).map_err(|e| e.to_string())?;
        list.retain(|p| p.who.id != id);
        save(&app, &list)?;
    }
    crate::auth::disconnect(&app);
    crate::auth::resume_stored_session(&app);
    Ok(())
}

/// Entfernt ein beiseitegelegtes Konto und meldet es ab.
#[tauri::command]
pub async fn forget_account(app: AppHandle, id: String) -> Result<(), String> {
    let Some(old) = find(&app, &id) else { return Ok(()) };
    let session = match vault::unlock(&old.session, true).await {
        Ok(session) => Some(session),
        // Rückfrage abgebrochen: behalten, denn ohne Zugang ließe es sich nie mehr abmelden
        Err(e @ Problem::Locked) => return Err(vault::explain(e)),
        Err(e) => {
            log::warn!("Konto entfernt, aber nicht abgemeldet: {e:?}");
            None
        }
    };
    take(&app, &id)?;
    if let Some(session) = session {
        sign_out(&app, session).await;
    }
    crate::saved::keep_only(&app, &known(&app));
    vault::tidy(&app);
    Ok(())
}

/// Frisch angemeldet: Ein früherer Zugang zum selben Konto wird nicht mehr gebraucht.
pub async fn signed_in(app: &AppHandle, id: &str) {
    let old = match take(app, id) {
        Ok(Some(old)) => old.session,
        Ok(None) => return,
        Err(e) => return log::warn!("Früherer Zugang nicht entfernt: {e}"),
    };
    match vault::unlock(&old, false).await {
        Ok(old) if app.state::<AppState>().http.token().as_ref() != Some(&old.token) => sign_out(app, old).await,
        Ok(_) => {}
        Err(e) => log::warn!("Früherer Zugang nicht abgemeldet: {e:?}"),
    }
}

fn take(app: &AppHandle, id: &str) -> Result<Option<Parked>, String> {
    let _guard = lock(&LOCK);
    let mut list = load(app);
    let Some(at) = list.iter().position(|p| p.who.id == id) else { return Ok(None) };
    let found = list.remove(at);
    save(app, &list)?;
    Ok(Some(found))
}

/// Beendet eine Sitzung bei Discord, wenn Rostfrei sie selbst begonnen hat.
async fn sign_out(app: &AppHandle, session: StoredSession) {
    if session.origin != TokenOrigin::Web {
        return;
    }
    let state = app.state::<AppState>();
    let info = session.client.unwrap_or_else(|| ClientInfo::new(&lock(&state.settings).locale, None));
    let done = match Http::new(&info, state.proxy()) {
        Ok(http) => {
            http.set_token(Some(session.token));
            http.logout().await
        }
        Err(e) => Err(e),
    };
    if let Err(e) = done {
        log::warn!("Serverseitiges Abmelden fehlgeschlagen: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn views_never_contain_the_token() {
        let json = r#"{"id":"1","username":"mara","global_name":"Mara","avatar":null,"session":{"token":"geheim.nicht.echt","origin":"web"}}"#;
        let parked: Parked = serde_json::from_str(json).unwrap();
        assert!(matches!(&parked.session, Stored::Open(s) if s.token == "geheim.nicht.echt"));
        let view = serde_json::to_string(&parked.who).unwrap();
        assert!(view.contains("Mara") && !view.contains("geheim"));
        // Gespeichert wird beides
        assert!(serde_json::to_string(&parked).unwrap().contains("geheim.nicht.echt"));
    }
}
