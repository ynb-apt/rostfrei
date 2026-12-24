//! Verschlüsselt die gespeicherten Anmeldungen (`session.json`, `accounts.json`) mit einem Schlüssel, den
//! das System verwahrt (siehe `rostfrei-vault`).
//!
//! Von allein tut Rostfrei das nur, wenn das System dafür niemanden fragen muss. Geht es nicht, bleibt es
//! bei Dateien, die nur das eigene Nutzerkonto lesen darf – und die Einstellungen sagen das auch.

use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use rostfrei_core::i18n::{tr, trf};
#[cfg(not(test))]
use rostfrei_vault::Key;
use rostfrei_vault::{Problem, Sealed};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::accounts;
use crate::state::lock;
use crate::storage::{self, Home, Stored, StoredSession};
#[cfg(test)]
use tests::Key;

const FILE: &str = "protection.json";
/// So oft darf der Schlüssel verloren gehen, bis Rostfrei es von allein bleiben lässt.
const MAX_LOST: u32 = 2;
/// So lange warten eine neue Anmeldung und die Einstellungen auf den Schlüsselbund. Braucht er länger, geht
/// es ohne ihn weiter, und Rostfrei verschlüsselt nachträglich.
const PATIENCE: Duration = Duration::from_secs(4);
/// So lange kann es dauern, bis das System einen neuen Schlüssel sicher gespeichert hat: KWallet etwa schreibt
/// ihn erst nach fünf Sekunden auf die Festplatte.
const SETTLE: Duration = Duration::from_millis(if cfg!(test) { 500 } else { 8000 });

/// Der Schlüssel, sobald ihn das System herausgegeben hat
static KEY: Mutex<Option<Key>> = Mutex::new(None);
/// Seit wann es ihn gibt, wenn er neu ist
static BORN: Mutex<Option<Instant>> = Mutex::new(None);
/// Warum es zuletzt nicht ging
static PROBLEM: Mutex<Option<Problem>> = Mutex::new(None);
/// Immer nur einer spricht mit dem Schlüsselbund; eine Rückfrage kann dauern.
static TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
/// Zur gespeicherten Anmeldung fehlte der Schlüssel, man muss sich neu anmelden.
static LOST: AtomicBool = AtomicBool::new(false);

#[derive(Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Wish {
    /// In den Einstellungen ausgeschaltet
    off: bool,
    /// So oft musste man sich schon neu anmelden, weil der Schlüssel fehlte
    lost: u32,
    /// Verweist auf einen neuen Schlüssel, falls Rostfrei endet, bevor etwas damit verschlüsselt ist
    #[serde(skip_serializing_if = "Option::is_none")]
    fresh: Option<Sealed>,
}

impl Wish {
    fn load(app: &impl Home) -> Self {
        storage::load_private(app, FILE).unwrap_or_default()
    }

    fn save(&self, app: &impl Home) {
        let done = if *self == Self::default() { storage::remove(app, FILE) } else { storage::save_private(app, FILE, self) };
        if let Err(e) = done {
            log::warn!("Wunsch zum Login-Schutz nicht gespeichert: {e}");
        }
    }

    fn allows(&self) -> bool {
        !self.off && self.lost < MAX_LOST
    }
}

// ------------------------------------------------- Einzelne Anmeldungen

/// So kommt eine Anmeldung in die Datei: verschlüsselt, sobald es einen Schlüssel gibt.
pub fn seal(session: StoredSession) -> Stored {
    let Some(key) = lock(&KEY).clone() else { return Stored::Open(session) };
    let sealed = serde_json::to_vec(&session).map_err(|e| Problem::Failed(e.to_string())).and_then(|raw| key.seal(&raw));
    match sealed {
        Ok(sealed) => Stored::Sealed(sealed),
        Err(e) => {
            log::error!("Anmeldung nicht verschlüsselt: {e:?}");
            Stored::Open(session)
        }
    }
}

/// Die Anmeldung, wenn sie sich lesen lässt, ohne das System zu fragen.
pub fn peek(stored: &Stored) -> Option<StoredSession> {
    match stored {
        Stored::Open(session) => Some(session.clone()),
        Stored::Sealed(sealed) => {
            let key = lock(&KEY).clone()?;
            read(&key, sealed)
        }
    }
}

/// Die Anmeldung. Fehlt noch der Schlüssel dazu, holt Rostfrei ihn vom System; nur mit `ask` darf es dafür
/// nach einem Passwort fragen.
pub async fn unlock(stored: &Stored, ask: bool) -> Result<StoredSession, Problem> {
    if let Some(session) = peek(stored) {
        return Ok(session);
    }
    let Stored::Sealed(sealed) = stored else { return Err(Problem::Missing) };
    let _turn = TURN.lock().await;
    if let Some(session) = peek(stored) {
        return Ok(session);
    }
    let key = Key::find(sealed, ask).await?;
    // Beschädigt ist so gut wie weg: In beiden Fällen hilft nur, sich neu anzumelden
    let session = read(&key, sealed).ok_or(Problem::Missing)?;
    lock(&KEY).get_or_insert(key);
    Ok(session)
}

fn read(key: &Key, sealed: &Sealed) -> Option<StoredSession> {
    if !key.fits(sealed) {
        return None;
    }
    serde_json::from_slice(&key.open(sealed)?).ok()
}

/// Meldung, wenn sich ein beiseitegelegtes Konto nicht öffnen lässt
pub fn explain(problem: Problem) -> String {
    match problem {
        Problem::Missing => tr("core.vault.accountMissing"),
        Problem::Locked => tr("core.vault.locked"),
        Problem::Unsupported => tr("core.vault.none"),
        Problem::Failed(e) => trf("core.vault.failed", &[("detail", &e)]),
    }
}

// ----------------------------------------------------------- Alle zusammen

/// Beim Start: Was ältere Versionen offen gespeichert haben, wird nebenher verschlüsselt.
pub fn protect_later(app: &impl Home) {
    if wants_protection(app) {
        let app = app.clone();
        tauri::async_runtime::spawn(async move { protect_slowly(&app).await });
    }
}

/// Die offenen Dateien bleiben stehen, bis ein neuer Schlüssel sicher gespeichert ist. Geht der Rechner gleich
/// nach dem Update aus, wäre sonst die Anmeldung verloren.
async fn protect_slowly(app: &impl Home) -> Result<(), Problem> {
    let _turn = TURN.lock().await;
    let key = note(get_key(app, false).await)?;
    let age = lock(&BORN).map(|born| born.elapsed());
    if let Some(rest) = age.and_then(|age| SETTLE.checked_sub(age)) {
        Wish { fresh: key.seal(b"").ok(), ..Wish::load(app) }.save(app);
        tokio::time::sleep(rest).await;
    }
    seal_all(app, false).await
}

/// Vor dem Speichern einer neuen Anmeldung: So steht sie möglichst nie offen in der Datei.
pub async fn prepare(app: &impl Home) {
    let mut wish = Wish::load(app);
    if LOST.swap(false, Ordering::SeqCst) {
        wish.lost += 1;
        wish.save(app);
    }
    if wish.allows() && lock(&KEY).is_none() {
        let app = app.clone();
        briefly(async move {
            let _turn = TURN.lock().await;
            note(get_key(&app, false).await)
        })
        .await;
    }
}

/// Der gespeicherten Anmeldung fehlt der Schlüssel.
pub fn lost() {
    LOST.store(true, Ordering::SeqCst);
}

/// Nach dem Abmelden: Einen Schlüssel, der zu nichts mehr passt, braucht niemand mehr.
pub fn tidy(app: &impl Home) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move { sweep(&app).await });
}

async fn sweep(app: &impl Home) {
    let _turn = TURN.lock().await;
    let known = lock(&KEY).clone();
    let Some(key) = known else { return };
    let used = || all(app).iter().any(|stored| matches!(stored, Stored::Sealed(sealed) if key.fits(sealed)));
    if used() {
        return;
    }
    // Erst weglegen, dann noch einmal nachsehen: Danach kann niemand mehr etwas damit verschlüsseln
    lock(&KEY).take();
    if used() {
        *lock(&KEY) = Some(key);
    } else {
        key.forget().await;
    }
}

fn wants_protection(app: &impl Home) -> bool {
    all(app).iter().any(is_open) && Wish::load(app).allows()
}

/// Wartet nicht ewig. Dauert es länger, läuft es im Hintergrund weiter.
async fn briefly<T: Send + 'static>(work: impl Future<Output = T> + Send + 'static) {
    let _ = tokio::time::timeout(PATIENCE, tauri::async_runtime::spawn(work)).await;
}

async fn protect(app: &impl Home, ask: bool) -> Result<(), Problem> {
    let _turn = TURN.lock().await;
    seal_all(app, ask).await
}

async fn seal_all(app: &impl Home, ask: bool) -> Result<(), Problem> {
    if !Wish::load(app).allows() {
        return Ok(()); // inzwischen ausgeschaltet
    }
    let done = get_key(app, ask).await.and_then(|_| rewrite(app, close));
    if done.is_ok() {
        Wish { fresh: None, ..Wish::load(app) }.save(app);
    }
    note(done)
}

/// Sorgt dafür, dass es einen Schlüssel gibt und das System ihn auch hat.
async fn get_key(app: &impl Home, ask: bool) -> Result<Key, Problem> {
    *lock(&PROBLEM) = None;
    let known = lock(&KEY).clone();
    if let Some(key) = known {
        return match Key::find(&key.seal(b"")?, ask).await {
            Ok(_) => Ok(key),
            // Etwa abgestürzt, bevor er gespeichert war. Damit darf nichts mehr verschlüsselt werden.
            Err(Problem::Missing) => {
                lock(&KEY).take();
                Err(Problem::Failed("the new key was not saved".into()))
            }
            Err(problem) => Err(problem),
        };
    }
    // Ist schon etwas verschlüsselt, gilt der Schlüssel dazu weiter
    let mut found = Err(Problem::Missing);
    for sealed in sealed(app).iter().chain(&Wish::load(app).fresh) {
        if matches!(found, Err(Problem::Missing)) {
            found = Key::find(sealed, ask).await;
        }
    }
    let mut born = None;
    if matches!(found, Err(Problem::Missing)) {
        found = Key::create(ask).await;
        born = Some(Instant::now());
    }
    let key = found?;
    *lock(&BORN) = born;
    *lock(&KEY) = Some(key.clone());
    Ok(key)
}

/// Merkt sich für die Einstellungen, warum es nicht ging.
fn note<T>(done: Result<T, Problem>) -> Result<T, Problem> {
    let problem = done.as_ref().err().cloned();
    if let Some(problem) = &problem {
        log::info!("Anmeldung bleibt unverschlüsselt: {problem:?}");
    }
    *lock(&PROBLEM) = problem;
    done
}

async fn unprotect(app: &impl Home) -> Result<(), Problem> {
    let _turn = TURN.lock().await;
    open_all(app).await?;
    Wish { off: true, ..Wish::default() }.save(app);
    Ok(())
}

async fn open_all(app: &impl Home) -> Result<(), Problem> {
    // Ohne Schlüssel im Speicher kommt ab jetzt alles offen in die Dateien
    let known = lock(&KEY).take();
    let key = match (known, sealed(app).first()) {
        (Some(key), _) => key,
        (None, Some(sealed)) => Key::find(sealed, true).await?,
        (None, None) => return Ok(()),
    };
    let reveal = |stored: &Stored| match stored {
        Stored::Sealed(sealed) => read(&key, sealed).map(Stored::Open),
        Stored::Open(_) => None,
    };
    if let Err(e) = rewrite(app, reveal) {
        *lock(&KEY) = Some(key);
        return Err(e);
    }
    key.forget().await;
    Ok(())
}

/// Verschlüsselt einen offenen Eintrag – wenn er sich danach nachweislich wieder lesen lässt.
fn close(stored: &Stored) -> Option<Stored> {
    let Stored::Open(session) = stored else { return None };
    let sealed = seal(session.clone());
    (!is_open(&sealed) && peek(&sealed).is_some_and(|s| s.token == session.token)).then_some(sealed)
}

/// Jede Datei wird erst vollständig neu geschrieben und dann ausgetauscht. Geht dabei etwas schief, bleibt
/// die alte.
fn rewrite(app: &impl Home, change: impl Fn(&Stored) -> Option<Stored>) -> Result<(), Problem> {
    storage::update_session(app, &change).map_err(|e| Problem::Failed(e.to_string()))?;
    accounts::update_sessions(app, &change).map_err(Problem::Failed)
}

fn is_open(stored: &Stored) -> bool {
    matches!(stored, Stored::Open(_))
}

fn all(app: &impl Home) -> Vec<Stored> {
    storage::load_session(app).into_iter().chain(accounts::sessions(app)).collect()
}

/// Ein Eintrag je Schlüssel, die laufende Anmeldung zuerst
fn sealed(app: &impl Home) -> Vec<Sealed> {
    let mut list: Vec<Sealed> = Vec::new();
    for stored in all(app) {
        if let Stored::Sealed(sealed) = stored {
            if !list.iter().any(|s| s.same_key(&sealed)) {
                list.push(sealed);
            }
        }
    }
    list
}

// ----------------------------------------------------------- Einstellungen

#[derive(Debug, PartialEq, Serialize)]
pub struct Protection {
    on: bool,
    /// Warum nicht: `off` (so gewünscht), `lost`, `locked`, `none`, `failed` oder `busy`
    why: Option<&'static str>,
    detail: Option<String>,
}

fn describe(app: &impl Home) -> Protection {
    let stored = all(app);
    if !stored.is_empty() && !stored.iter().any(is_open) {
        return Protection { on: true, why: None, detail: None };
    }
    let wish = Wish::load(app);
    let (why, detail) = match lock(&PROBLEM).clone() {
        _ if wish.off => ("off", None),
        _ if !wish.allows() => ("lost", None),
        Some(Problem::Unsupported) => ("none", None),
        Some(Problem::Failed(e)) => ("failed", Some(e)),
        Some(Problem::Locked | Problem::Missing) => ("locked", None),
        None => ("busy", None),
    };
    Protection { on: false, why: Some(why), detail }
}

/// Wie die Anmeldungen gerade in den Dateien stehen.
#[tauri::command]
pub async fn login_protection(app: AppHandle) -> Protection {
    // Vielleicht ist der Schlüsselbund inzwischen offen
    if wants_protection(&app) && TURN.try_lock().is_ok() {
        let app = app.clone();
        briefly(async move { protect_slowly(&app).await }).await;
    }
    describe(&app)
}

/// Schalter in den Einstellungen; das System darf jetzt nach einem Passwort fragen.
#[tauri::command]
pub async fn protect_login(app: AppHandle, on: bool) -> Result<Protection, String> {
    switch(&app, on).await.map_err(explain)?;
    Ok(describe(&app))
}

async fn switch(app: &impl Home, on: bool) -> Result<(), Problem> {
    if !on {
        return unprotect(app).await;
    }
    Wish { fresh: Wish::load(app).fresh, ..Wish::default() }.save(app);
    // Was schiefging, steht in der Beschreibung
    let _ = protect(app, true).await;
    Ok(())
}

#[cfg(test)]
#[path = "vault_tests.rs"]
mod tests;
