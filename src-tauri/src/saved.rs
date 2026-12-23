//! Gemerkte Nachrichten und Erinnerungen.
//!
//! Führt Discord die Liste, gilt sie auf allen Geräten. Dafür verlangt es aber Nitro. Lehnt es
//! ab, führt Rostfrei sie selbst: im privaten Datenordner und nur auf diesem Gerät. Erinnern
//! muss in beiden Fällen Rostfrei – unter Android mit dem Wecker des Systems, damit es auch
//! klappt, wenn Rostfrei gerade nicht läuft.

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::Duration;

use rostfrei_core::i18n::{tr, trf};
use rostfrei_core::snowflake::{self, now_ms};
use rostfrei_core::Error;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, Manager, State};
use tokio::sync::Notify;

use crate::events::emit;
use crate::notify::Press;
use crate::state::{lock, AppState};
use crate::storage;

type CmdResult<T> = Result<T, String>;

const FILE: &str = "saved.json";
/// So viele Nachrichten merkt sich Rostfrei selbst (wie Discord).
const MAX: usize = 200;
/// Größer wird eine gemerkte Nachricht nicht gespeichert (Bytes).
const MAX_MESSAGE: usize = 32 * 1024;
/// Im Ruhezustand des Computers steht die Uhr der Wartezeit still; darum spätestens so oft
/// nachsehen, ob etwas fällig ist (Millisekunden).
const CHECK: u64 = 30_000;
/// So viele verpasste Erinnerungen melden sich auf einmal; der Posteingang zeigt alle.
#[cfg(not(target_os = "android"))]
const AT_ONCE: usize = 3;
/// Nach einer Ablehnung führt Rostfrei die Liste eine Woche lang selbst, dann fragt es wieder.
const ASK_AGAIN: u64 = 7 * 24 * 3600 * 1000;
/// „In einer Stunde noch einmal“
const SNOOZE: u64 = 3600 * 1000;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Entry {
    channel_id: String,
    message_id: String,
    /// Zeitpunkte in Millisekunden seit 1970
    saved_at: u64,
    #[serde(default)]
    due_at: Option<u64>,
    /// `null`, wenn es die Nachricht nicht mehr gibt
    #[serde(default)]
    message: Value,
}

impl Entry {
    /// Eintrag aus Discords Liste
    fn from_api(v: &Value) -> Option<Self> {
        let data = &v["save_data"];
        let id = |key: &str| data[key].as_str().filter(|id| snowflake::is_valid(id)).map(str::to_string);
        let time = |key: &str| data[key].as_str().and_then(snowflake::parse_iso8601_ms);
        Some(Self {
            channel_id: id("channel_id")?,
            message_id: id("message_id")?,
            saved_at: time("saved_at").unwrap_or_else(now_ms),
            due_at: time("due_at"),
            message: v["message"].clone(),
        })
    }

    /// Kennung der Mitteilung hinter [`crate::notify::REMINDER`]
    fn key(&self) -> String {
        format!("{}{}:{}", crate::notify::REMINDER, self.channel_id, self.message_id)
    }
}

/// Was je Konto auf der Festplatte steht.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Own {
    /// Wann Discord zuletzt abgelehnt hat, die Liste zu führen
    refused_at: Option<u64>,
    entries: Vec<Entry>,
    /// Erinnerungen aus Discords Liste, damit sie auch kommen, bevor die geladen ist
    remote: Vec<Entry>,
    /// Nur wegen einer Erinnerung gemerkt: Ist sie erledigt, verschwindet der Eintrag wieder.
    passing: HashSet<String>,
    /// Schon gemeldete Erinnerungen und ihr Zeitpunkt
    told: HashMap<String, u64>,
}

#[derive(Default)]
struct List {
    account: Option<String>,
    own: Own,
    /// Die Liste bei Discord
    remote: Vec<Entry>,
    /// Zählt Änderungen an `remote`, damit eine ältere Antwort keine neuere überschreibt
    changes: u64,
    /// Erledigt, bevor das Konto verbunden war: (Kanal, Nachricht)
    finish_later: Vec<(String, String)>,
}

#[derive(Default)]
pub struct Saved {
    list: Mutex<List>,
    wake: Notify,
}

/// Was die Oberfläche ständig braucht.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct View {
    /// Gemerkte Nachrichten und wann an sie erinnert wird
    messages: HashMap<String, Option<u64>>,
    /// Fällige Erinnerungen
    due: usize,
    /// Einträge, die es nur auf diesem Gerät gibt
    local: usize,
}

#[derive(Debug, Serialize)]
pub struct Row {
    #[serde(flatten)]
    entry: Entry,
    local: bool,
}

fn has(list: &[Entry], id: &str) -> bool {
    list.iter().any(|e| e.message_id == id)
}

impl List {
    /// Jede Nachricht einmal: Eine eigene Erinnerung geht vor, sonst gilt Discords Liste.
    fn entries(&self) -> impl Iterator<Item = (&Entry, bool)> {
        let wins = |own: &Entry| own.due_at.is_some() || !has(&self.remote, &own.message_id);
        let own = self.own.entries.iter().filter(move |e| wins(e));
        let hidden = |id: &str| self.own.entries.iter().any(|o| o.message_id == id && o.due_at.is_some());
        let remote = self.remote.iter().filter(move |e| !hidden(&e.message_id));
        own.map(|e| (e, true)).chain(remote.map(|e| (e, false)))
    }

    fn get(&self, id: &str) -> Option<(&Entry, bool)> {
        self.entries().find(|(e, _)| e.message_id == id)
    }

    /// Discord hat abgelehnt; so bald braucht man nicht wieder zu fragen.
    fn refused(&self, now: u64) -> bool {
        self.own.refused_at.is_some_and(|at| now.saturating_sub(at) < ASK_AGAIN)
    }

    fn put_remote(&mut self, entry: Entry) {
        self.remove_remote(&entry.message_id);
        self.remote.push(entry);
    }

    fn remove_remote(&mut self, id: &str) {
        self.remote.retain(|e| e.message_id != id);
        self.changes += 1;
    }

    fn put_own(&mut self, entry: Entry) -> CmdResult<()> {
        self.own.entries.retain(|e| e.message_id != entry.message_id);
        if self.own.entries.len() >= MAX {
            return Err(trf("core.saved.full", &[("max", &MAX)]));
        }
        self.own.entries.push(entry);
        Ok(())
    }

    /// Gemeldet wird jede Erinnerung einmal – bis sie einen neuen Zeitpunkt bekommt.
    fn take_due(&mut self, now: u64) -> Vec<Entry> {
        let told = &self.own.told;
        let fresh = |e: &Entry| e.due_at.is_some_and(|at| at <= now && told.get(&e.message_id) != Some(&at));
        let found: Vec<Entry> = self.entries().map(|(e, _)| e).filter(|e| fresh(e)).cloned().collect();
        self.own.told.extend(found.iter().filter_map(|e| Some((e.message_id.clone(), e.due_at?))));
        found
    }

    fn next(&self, now: u64) -> Option<u64> {
        self.entries().filter_map(|(e, _)| e.due_at).filter(|at| *at > now).min()
    }

    /// Fällige zuerst, dann die nächsten Erinnerungen, dann alles andere, Neues oben.
    fn rows(&self) -> Vec<Row> {
        let mut rows: Vec<Row> = self.entries().map(|(e, local)| Row { entry: e.clone(), local }).collect();
        rows.sort_by_key(|r| (r.entry.due_at.unwrap_or(u64::MAX), u64::MAX - r.entry.saved_at));
        rows
    }

    fn view(&self, now: u64) -> View {
        View {
            messages: self.entries().map(|(e, _)| (e.message_id.clone(), e.due_at)).collect(),
            due: self.entries().filter(|(e, _)| e.due_at.is_some_and(|at| at <= now)).count(),
            local: self.own.entries.len(),
        }
    }

    /// Vor dem Speichern: Vermerke zu Nachrichten vergessen, die nicht mehr gemerkt sind.
    fn tidy(&mut self) {
        let (own, remote) = (&self.own.entries, &self.remote);
        self.own.passing.retain(|id| has(own, id) || has(remote, id));
        self.own.told.retain(|id, _| has(own, id) || has(remote, id));
        self.own.remote = remote.iter().filter(|e| e.due_at.is_some()).map(|e| Entry { message: slim(&e.message), ..e.clone() }).collect();
    }
}

/// Nur, was Liste und Mitteilung zeigen.
fn slim(message: &Value) -> Value {
    const KEYS: [&str; 18] = [
        "id", "channel_id", "guild_id", "webhook_id", "type", "flags", "content", "timestamp", "edited_timestamp", "author", "mentions",
        "mention_roles", "attachments", "embeds", "components", "sticker_items", "poll", "message_snapshots",
    ];
    let Some(all) = message.as_object() else { return Value::Null };
    let mut kept: Map<String, Value> =
        all.iter().filter(|(k, _)| k.starts_with("rf_") || KEYS.contains(&k.as_str())).map(|(k, v)| (k.clone(), v.clone())).collect();
    for large in ["embeds", "components", "message_snapshots", "attachments", "poll", "mentions", "rf_mention_names"] {
        if serde_json::to_vec(&kept).map_or(0, |v| v.len()) <= MAX_MESSAGE {
            break;
        }
        kept.remove(large);
    }
    Value::Object(kept)
}

/// Lehnt Discord die Liste an sich ab? Gibt es nur die Nachricht nicht oder ist die Liste voll,
/// soll man das erfahren.
fn refuses(e: &Error) -> bool {
    const UNKNOWN_CHANNEL: i64 = 10003;
    const UNKNOWN_MESSAGE: i64 = 10008;
    const NO_ACCESS: i64 = 50001;
    match e {
        Error::Api { status, code, .. } => {
            (400..500).contains(status) && ![-1, UNKNOWN_CHANNEL, UNKNOWN_MESSAGE, NO_ACCESS].contains(code) && !(30_000..31_000).contains(code)
        }
        _ => false,
    }
}

// --------------------------------------------------------------- Speichern

fn load(app: &AppHandle) -> HashMap<String, Own> {
    storage::load_private(app, FILE).unwrap_or_default()
}

fn save(app: &AppHandle, all: &HashMap<String, Own>) -> CmdResult<()> {
    let done = if all.is_empty() { storage::remove(app, FILE) } else { storage::save_private(app, FILE, all) };
    done.map_err(|e| trf("core.error.saveFile", &[("detail", &e)]))
}

fn store(app: &AppHandle, list: &mut List) -> CmdResult<()> {
    let Some(account) = list.account.clone() else { return Ok(()) };
    list.tidy();
    let mut all = load(app);
    if all.get(&account).cloned().unwrap_or_default() == list.own {
        return Ok(());
    }
    if list.own == Own::default() {
        all.remove(&account);
    } else {
        all.insert(account, list.own.clone());
    }
    save(app, &all)
}

/// Der Oberfläche melden und den Zeitgeber neu stellen.
fn announce(app: &AppHandle) {
    let saved = app.state::<Saved>();
    emit(app, "rf:saved", lock(&saved.list).view(now_ms()));
    saved.wake.notify_one();
    #[cfg(target_os = "android")]
    hand_over(app);
}

fn changed(app: &AppHandle) -> CmdResult<()> {
    let done = store(app, &mut lock(&app.state::<Saved>().list));
    announce(app);
    done
}

/// Nach dem Abmelden bleibt nichts zurück: Es bleiben nur die Listen dieser Konten.
pub fn keep_only(app: &AppHandle, accounts: &[String]) {
    let saved = app.state::<Saved>();
    let _guard = lock(&saved.list);
    let mut all = load(app);
    let before = all.len();
    all.retain(|id, _| accounts.contains(id));
    if all.len() < before {
        if let Err(e) = save(app, &all) {
            log::warn!("Gemerkte Nachrichten nicht gelöscht: {e}");
        }
    }
}

// ------------------------------------------------------------------ Ablauf

/// Beim Start der App: meldet ab jetzt fällige Erinnerungen.
pub fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            let next = tell_due(&app);
            let saved = app.state::<Saved>();
            let woken = saved.wake.notified();
            match next {
                Some(at) => {
                    let wait = Duration::from_millis(at.saturating_sub(now_ms()).clamp(20, CHECK));
                    let _ = tokio::time::timeout(wait, woken).await;
                }
                None => woken.await,
            }
        }
    });
}

/// Meldet, was fällig ist, und sagt, wann das nächste dran ist.
fn tell_due(app: &AppHandle) -> Option<u64> {
    let saved = app.state::<Saved>();
    let now = now_ms();
    let (found, next, view) = {
        let mut list = lock(&saved.list);
        let found = list.take_due(now);
        if !found.is_empty() {
            if let Err(e) = store(app, &mut list) {
                log::warn!("{e}");
            }
        }
        (found, list.next(now), list.view(now))
    };
    if !found.is_empty() {
        emit(app, "rf:saved", view);
        // Unter Android meldet sich der Wecker
        #[cfg(not(target_os = "android"))]
        show(app, found);
    }
    next
}

#[cfg(not(target_os = "android"))]
fn show(app: &AppHandle, mut found: Vec<Entry>) {
    found.sort_by_key(|e| e.due_at);
    for e in &found[found.len().saturating_sub(AT_ONCE)..] {
        let (title, text) = texts(app, e);
        crate::notify::reminder(app, e.key(), title, text);
    }
}

/// Titel und Text der Mitteilung
fn texts(app: &AppHandle, entry: &Entry) -> (String, String) {
    let state = app.state::<AppState>();
    let title = tr("core.saved.title");
    if !lock(&state.settings).notification_content {
        return (title, tr("core.saved.hidden"));
    }
    let info = lock(&state.session).as_ref().map(|s| s.describe(&entry.channel_id, &entry.message));
    match info {
        Some(info) if entry.message.is_object() => (format!("{title}: {}", info.title()), info.body),
        _ => (title, tr("core.saved.hidden")),
    }
}

/// Übergibt Android alle Erinnerungen: Es weckt Rostfrei dafür und merkt sich, was es schon gezeigt hat.
#[cfg(target_os = "android")]
fn hand_over(app: &AppHandle) {
    let entries: Vec<Entry> = lock(&app.state::<Saved>().list).entries().map(|(e, _)| e).filter(|e| e.due_at.is_some()).cloned().collect();
    let list: Vec<Value> = entries
        .iter()
        .map(|e| {
            let (title, text) = texts(app, e);
            serde_json::json!({ "key": e.key(), "at": e.due_at, "title": title, "text": text })
        })
        .collect();
    crate::notify::reminders(app, Value::Array(list).to_string());
}

/// Sprache oder „Inhalt in Mitteilungen zeigen“ geändert: Android kennt die Texte schon vorher.
pub fn texts_changed(app: &AppHandle) {
    #[cfg(target_os = "android")]
    if lock(&app.state::<Saved>().list).account.is_some() {
        hand_over(app);
    }
    #[cfg(not(target_os = "android"))]
    let _ = app;
}

/// Verbunden: Liste dieses Kontos laden.
pub fn after_ready(app: &AppHandle) {
    let Some(me) = lock(&app.state::<AppState>().session).as_ref().map(|s| s.me.id.clone()) else { return };
    {
        let saved = app.state::<Saved>();
        let mut list = lock(&saved.list);
        if list.account.as_ref() != Some(&me) {
            let own = load(app).remove(&me).unwrap_or_default();
            let finish_later = std::mem::take(&mut list.finish_later);
            *list = List { account: Some(me), remote: own.remote.clone(), own, finish_later, ..Default::default() };
        }
    }
    announce(app);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = refresh(&app, false).await {
            log::warn!("Gemerkte Nachrichten nicht geladen: {e}");
        }
    });
}

/// Abgemeldet oder Konto gewechselt.
pub fn clear(app: &AppHandle) {
    *lock(&app.state::<Saved>().list) = List::default();
    announce(app);
}

/// Holt Discords Liste; `ask`: auch, wenn es vor Kurzem abgelehnt hat.
async fn refresh(app: &AppHandle, ask: bool) -> CmdResult<()> {
    let state = app.state::<AppState>();
    let saved = app.state::<Saved>();
    for _ in 0..3 {
        let (account, changes, refused) = {
            let list = lock(&saved.list);
            (list.account.clone(), list.changes, list.refused(now_ms()))
        };
        if account.is_none() {
            return Ok(());
        }
        let answer = if refused && !ask { Ok(Vec::new()) } else { state.http.saved_messages().await };
        let found = match answer {
            Ok(found) => found,
            Err(e) if refuses(&e) => Vec::new(),
            Err(e) => return Err(e.to_string()),
        };
        let mut list = lock(&saved.list);
        if list.account != account {
            return Ok(());
        }
        // Inzwischen hat sich etwas geändert: Die Antwort ist überholt
        if list.changes == changes {
            list.remote = found.iter().filter_map(Entry::from_api).collect();
            break;
        }
    }
    let later = std::mem::take(&mut lock(&saved.list).finish_later);
    for (channel, message) in later {
        if let Err(e) = finish(app, &channel, &message).await {
            log::warn!("Erinnerung nicht erledigt: {e}");
        }
    }
    changed(app)
}

/// Auf einem anderen Gerät gemerkt oder entfernt.
pub fn on_gateway(app: &AppHandle, name: &str, data: &Value) {
    {
        let saved = app.state::<Saved>();
        let mut list = lock(&saved.list);
        match (name, Entry::from_api(data)) {
            ("SAVED_MESSAGE_CREATE", Some(entry)) => list.put_remote(entry),
            _ => list.remove_remote(data["message_id"].as_str().unwrap_or_default()),
        }
    }
    if let Err(e) = changed(app) {
        log::warn!("{e}");
    }
}

/// Merkt eine Nachricht, mit oder ohne Erinnerung.
async fn put(app: &AppHandle, channel_id: &str, message_id: &str, due_at: Option<u64>, message: &Value) -> CmdResult<()> {
    let state = app.state::<AppState>();
    let saved = app.state::<Saved>();
    let now = now_ms();
    let (account, known, own) = {
        let list = lock(&saved.list);
        let known = list.get(message_id).map(|(_, local)| local);
        // Bei Discord gemerkt, aber Erinnerungen lehnt es ab: Die führt dann Rostfrei
        let own = known == Some(true) || (list.refused(now) && (known.is_none() || due_at.is_some()));
        (list.account.clone(), known.is_some(), own)
    };
    if account.is_none() {
        return Err(tr("core.error.unauthorized"));
    }
    let mut refused = false;
    let mut remote = None;
    if !own {
        match state.http.save_message(channel_id, message_id, due_at).await {
            Ok(answer) => remote = Some(answer),
            Err(e) if refuses(&e) => refused = true,
            Err(e) => return Err(e.to_string()),
        }
    }
    {
        let mut list = lock(&saved.list);
        if list.account != account {
            return Ok(());
        }
        let entry = |message: Value| Entry { channel_id: channel_id.into(), message_id: message_id.into(), saved_at: now, due_at, message };
        match remote {
            Some(answer) => list.put_remote(Entry::from_api(&answer).unwrap_or_else(|| entry(message.clone()))),
            None => list.put_own(entry(slim(message)))?,
        }
        if refused {
            list.own.refused_at = Some(now);
        }
        if due_at.is_none() {
            list.own.passing.remove(message_id);
        } else if !known {
            list.own.passing.insert(message_id.into());
        }
    }
    changed(app)
}

async fn remove(app: &AppHandle, channel_id: &str, message_id: &str) -> CmdResult<()> {
    let state = app.state::<AppState>();
    let saved = app.state::<Saved>();
    let at_discord = has(&lock(&saved.list).remote, message_id);
    if at_discord {
        match state.http.unsave_message(channel_id, message_id).await {
            // Schon weg ist auch weg
            Ok(()) | Err(Error::Api { status: 404, .. }) => {}
            Err(e) => return Err(e.to_string()),
        }
    }
    {
        let mut list = lock(&saved.list);
        list.remove_remote(message_id);
        list.own.entries.retain(|e| e.message_id != message_id);
    }
    crate::notify::reminder_done(app, channel_id, message_id);
    changed(app)
}

/// Eine Erinnerung ist erledigt. War die Nachricht vorher schon gemerkt, bleibt sie es.
async fn finish(app: &AppHandle, channel_id: &str, message_id: &str) -> CmdResult<()> {
    let saved = app.state::<Saved>();
    let (entry, local, keep) = {
        let mut list = lock(&saved.list);
        let Some((entry, local)) = list.get(message_id).map(|(e, local)| (e.clone(), local)) else {
            if list.account.is_none() {
                list.finish_later.push((channel_id.into(), message_id.into()));
            }
            return Ok(());
        };
        let keep = !list.own.passing.contains(message_id);
        if local && has(&list.remote, message_id) {
            // Bei Discord ist sie ohnehin gemerkt
            list.own.entries.retain(|e| e.message_id != message_id);
        }
        (entry, local, keep)
    };
    if entry.due_at.is_none() {
        return Ok(());
    }
    if !keep {
        return remove(app, channel_id, message_id).await;
    }
    if !(local && has(&lock(&saved.list).remote, message_id)) {
        put(app, channel_id, message_id, None, &entry.message).await?;
    }
    crate::notify::reminder_done(app, channel_id, message_id);
    changed(app)
}

/// Klick oder Knopf in der Mitteilung; `id` ist „Kanal:Nachricht“.
pub async fn pressed(app: &AppHandle, id: &str, press: Press) {
    let Some((channel, message)) = id.split_once(':') else { return };
    let done = match press {
        Press::Open | Press::Done => finish(app, channel, message).await,
        Press::Snooze => {
            let entry = lock(&app.state::<Saved>().list).get(message).map(|(e, _)| e.message.clone());
            match entry {
                Some(copy) => put(app, channel, message, Some(now_ms() + SNOOZE), &copy).await,
                None => Ok(()),
            }
        }
        _ => Ok(()),
    };
    if let Err(e) = done {
        log::warn!("Erinnerung nicht geändert: {e}");
    }
}

// ---------------------------------------------------------------- Befehle

fn check(channel_id: &str, message_id: &str) -> CmdResult<()> {
    if snowflake::is_valid(channel_id) && snowflake::is_valid(message_id) {
        Ok(())
    } else {
        Err(tr("core.error.badInput"))
    }
}

#[tauri::command]
pub fn saved_state(saved: State<'_, Saved>) -> View {
    lock(&saved.list).view(now_ms())
}

/// Die ganze Liste mit Namen aus den Servern; `fresh`: vorher Discord fragen.
#[tauri::command]
pub async fn saved_list(app: AppHandle, state: State<'_, AppState>, saved: State<'_, Saved>, fresh: bool) -> CmdResult<Vec<Row>> {
    let fetched = if fresh { refresh(&app, true).await } else { Ok(()) };
    let mut rows = lock(&saved.list).rows();
    if rows.is_empty() {
        fetched?;
    }
    if let Some(session) = lock(&state.session).as_mut() {
        for row in rows.iter_mut().filter(|r| r.entry.message.is_object()) {
            session.decorate_message(&mut row.entry.message);
        }
    }
    Ok(rows)
}

#[tauri::command]
pub async fn save_message(app: AppHandle, channel_id: String, message_id: String, due_at: Option<u64>, message: Value) -> CmdResult<()> {
    check(&channel_id, &message_id)?;
    if due_at.is_some_and(|at| at <= now_ms()) {
        return Err(tr("core.saved.past"));
    }
    crate::notify::reminder_done(&app, &channel_id, &message_id);
    put(&app, &channel_id, &message_id, due_at, &message).await
}

#[tauri::command]
pub async fn unsave_message(app: AppHandle, channel_id: String, message_id: String) -> CmdResult<()> {
    check(&channel_id, &message_id)?;
    remove(&app, &channel_id, &message_id).await
}

#[tauri::command]
pub async fn finish_reminder(app: AppHandle, channel_id: String, message_id: String) -> CmdResult<()> {
    check(&channel_id, &message_id)?;
    finish(&app, &channel_id, &message_id).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn entry(id: &str, saved_at: u64, due_at: Option<u64>) -> Entry {
        Entry { channel_id: "5".into(), message_id: id.into(), saved_at, due_at, message: json!({"id": id}) }
    }

    fn ids(list: &List) -> Vec<String> {
        list.rows().iter().map(|r| r.entry.message_id.clone()).collect()
    }

    #[test]
    fn due_first_and_each_message_once() {
        let mut list = List::default();
        list.put_remote(entry("1", 100, None));
        list.put_remote(entry("2", 300, Some(9000)));
        list.put_remote(entry("3", 200, None));
        list.put_own(entry("4", 50, Some(500))).unwrap();
        assert_eq!(ids(&list), ["4", "2", "3", "1"]);

        // Bei Discord gemerkt, die Erinnerung hat es abgelehnt: Die eigene zählt
        list.put_own(entry("1", 400, Some(700))).unwrap();
        assert_eq!(ids(&list), ["4", "1", "2", "3"]);
        assert_eq!(list.view(600), View { due: 1, local: 2, messages: HashMap::from([("1".into(), Some(700)), ("2".into(), Some(9000)), ("3".into(), None), ("4".into(), Some(500))]) });
        // Ohne Erinnerung gilt wieder Discords Eintrag
        list.put_own(entry("1", 400, None)).unwrap();
        assert!(list.get("1").is_some_and(|(e, local)| !local && e.saved_at == 100));
    }

    #[test]
    fn every_reminder_reports_once() {
        let mut list = List::default();
        list.put_own(entry("1", 0, Some(100))).unwrap();
        list.put_own(entry("2", 0, Some(200))).unwrap();
        assert_eq!(list.next(50), Some(100));
        assert!(list.take_due(99).is_empty());
        assert_eq!(list.take_due(150).iter().map(|e| e.message_id.as_str()).collect::<Vec<_>>(), ["1"]);
        assert!(list.take_due(150).is_empty());
        assert_eq!(list.next(150), Some(200));
        // Später noch einmal: neuer Zeitpunkt, neue Meldung
        list.put_own(entry("1", 0, Some(300))).unwrap();
        assert_eq!(list.take_due(400).len(), 2);
        assert_eq!((list.next(400), list.view(400).due), (None, 2));
        // Vermerke verschwinden mit dem Eintrag. Discords Erinnerungen bleiben für den nächsten Start
        list.own.entries.clear();
        list.put_remote(entry("2", 0, Some(200)));
        list.put_remote(entry("3", 0, None));
        list.tidy();
        assert_eq!(list.own.told, HashMap::from([("2".into(), 200)]));
        assert_eq!(list.own.remote, [entry("2", 0, Some(200))]);
    }

    #[test]
    fn reads_what_discord_sends() {
        let v = json!({
            "message": {"id": "7", "content": "Hallo"},
            "save_data": {"channel_id": "5", "message_id": "7", "saved_at": "2026-12-01T10:00:00+00:00", "due_at": "2026-12-01T11:00:00.000Z"}
        });
        let e = Entry::from_api(&v).unwrap();
        assert_eq!((e.channel_id.as_str(), e.due_at.unwrap() - e.saved_at), ("5", 3_600_000));
        assert_eq!(e.key(), "later:5:7");
        assert!(Entry::from_api(&json!({"save_data": {"channel_id": "x", "message_id": "7"}})).is_none());
        assert_eq!(Entry::from_api(&json!({"save_data": {"channel_id": "5", "message_id": "7", "due_at": null}})).unwrap().due_at, None);
    }

    #[test]
    fn only_what_is_shown_is_kept() {
        let kept = slim(&json!({"id": "1", "content": "a", "rf_name": "Mara", "nonce": "x", "member": {"roles": []}, "local_url": "blob:"}));
        assert_eq!(kept, json!({"id": "1", "content": "a", "rf_name": "Mara"}));
        let long = slim(&json!({"id": "1", "content": "a", "embeds": [{"description": "x".repeat(MAX_MESSAGE)}]}));
        assert_eq!(long, json!({"id": "1", "content": "a"}));
        assert_eq!(slim(&Value::Null), Value::Null);
    }

    #[test]
    fn own_list_only_when_discord_offers_none() {
        let api = |status, code| Error::Api { status, code, message: String::new() };
        assert!(refuses(&api(403, 0)) && refuses(&api(404, 0)) && refuses(&api(400, 50035)));
        // Nachricht weg, Liste voll, Störung: Das soll man erfahren
        assert!(!refuses(&api(404, 10008)) && !refuses(&api(400, 30061)) && !refuses(&api(500, 0)) && !refuses(&Error::Unauthorized));
        let mut list = List::default();
        list.own.refused_at = Some(1000);
        assert!(list.refused(2000) && !list.refused(2000 + ASK_AGAIN));
        for i in 0..MAX {
            list.put_own(entry(&i.to_string(), 0, None)).unwrap();
        }
        assert!(list.put_own(entry("999", 0, None)).is_err());
        assert!(list.put_own(entry("5", 0, Some(1))).is_ok());
    }

    #[test]
    fn stored_lists_stay_readable() {
        let own: Own = serde_json::from_str(r#"{"entries":[{"channel_id":"5","message_id":"7","saved_at":1}]}"#).unwrap();
        assert_eq!((own.entries[0].due_at, &own.entries[0].message, own.refused_at), (None, &Value::Null, None));
        let back: Own = serde_json::from_str(&serde_json::to_string(&own).unwrap()).unwrap();
        assert_eq!(back, own);
    }
}
