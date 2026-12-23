//! Mitteilungen zu neuen Nachrichten und Anrufen.
//!
//! Je Kanal gibt es höchstens eine: Neue Nachrichten kommen dazu, und sobald der
//! Kanal gelesen ist – auch auf einem anderen Gerät –, verschwindet sie. Ein
//! Klick öffnet den Kanal. Wo das System es kann (Android, KDE), lässt sich in
//! der Mitteilung auch gleich antworten.

use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::sync::Mutex;

use rostfrei_core::i18n::{tr, trf};
use rostfrei_core::session::NotifyInfo;
use rostfrei_core::OutgoingMessage;
use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver, UnboundedSender};

use crate::events::emit;
use crate::state::{lock, AppState};

#[cfg(target_os = "linux")]
#[path = "notify/linux.rs"]
mod system;
#[cfg(target_os = "android")]
#[path = "notify/android.rs"]
mod system;
#[cfg(not(any(target_os = "linux", target_os = "android")))]
#[path = "notify/other.rs"]
mod system;

/// So viele Nachrichten zeigt eine Mitteilung höchstens.
const MAX_LINES: usize = 4;
const MAX_PICTURES: usize = 64;

/// Schlüssel der Mitteilung zu einem eingehenden Anruf
#[cfg(not(target_os = "android"))]
const CALL: &str = "call";

/// So beginnt der Schlüssel der Mitteilung zu einer Erinnerung; dahinter stehen Kanal und Nachricht.
pub const REMINDER: &str = "later:";

/// Eine Mitteilung, wie das System sie zeigen soll. Android baut den Titel aus
/// Name und Ort selbst, alle anderen nehmen `title`.
#[allow(dead_code)]
pub struct Card {
    /// Kanal bzw. [`CALL`]; dieselbe Kennung ersetzt die vorige Mitteilung
    pub key: String,
    pub title: String,
    /// Nachrichten, die neueste zuletzt
    pub lines: Vec<String>,
    pub author: String,
    /// „#kanal, Server“ oder Name der Gruppe; leer in Direktnachrichten
    pub place: String,
    /// Profilbild (PNG)
    pub picture: Option<Vec<u8>>,
    /// Knöpfe: Kennung für [`Press::from_button`] und Beschriftung
    pub buttons: Vec<(&'static str, String)>,
}

/// Was jemand mit einer Mitteilung gemacht hat.
#[derive(Debug, Clone, PartialEq)]
pub enum Press {
    Open,
    Read,
    #[cfg_attr(not(any(target_os = "linux", target_os = "android")), allow(dead_code))]
    Reply(String),
    Accept,
    Decline,
    /// Erinnerung: später noch einmal bzw. erledigt
    #[cfg_attr(target_os = "android", allow(dead_code))]
    Snooze,
    #[cfg_attr(target_os = "android", allow(dead_code))]
    Done,
}

impl Press {
    /// Kennungen der Knöpfe, gleich auf allen Systemen.
    #[cfg_attr(target_os = "android", allow(dead_code))]
    pub fn from_button(id: &str) -> Option<Self> {
        Some(match id {
            "default" | "tap" => Self::Open,
            "read" => Self::Read,
            "accept" => Self::Accept,
            "decline" => Self::Decline,
            "snooze" => Self::Snooze,
            "done" => Self::Done,
            _ => return None,
        })
    }
}

enum Job {
    Message(NotifyInfo),
    /// Antwort nicht gesendet: (Kanal, Text, Grund)
    Failed(String, String, String),
    Close(String),
    CloseAll,
    #[cfg(not(target_os = "android"))]
    Call(Option<String>),
    #[cfg(not(target_os = "android"))]
    Reminder(Card),
    /// Alle Erinnerungen als JSON: Android zeigt sie zum richtigen Zeitpunkt selbst.
    #[cfg(target_os = "android")]
    Reminders(String),
}

#[derive(Debug, Clone, Serialize)]
pub struct OpenRequest {
    channel_id: String,
    guild_id: Option<String>,
    /// Zu dieser Nachricht springen
    message_id: Option<String>,
}

#[derive(Default)]
pub struct Notices {
    jobs: Mutex<Option<UnboundedSender<Job>>>,
    /// Angeklickt: Diesen Kanal soll die Oberfläche öffnen
    open: Mutex<Option<OpenRequest>>,
}

fn queue(app: &AppHandle, job: Job) {
    if let Some(jobs) = lock(&app.state::<Notices>().jobs).as_ref() {
        let _ = jobs.send(job);
    }
}

/// Beim Start der App: nimmt ab jetzt Aufträge an und arbeitet sie der Reihe nach ab.
pub fn start(app: &AppHandle) {
    let (tx, rx) = unbounded_channel();
    *lock(&app.state::<Notices>().jobs) = Some(tx);
    let app = app.clone();
    tauri::async_runtime::spawn(async move { work(app, rx).await });
}

async fn work(app: AppHandle, mut jobs: UnboundedReceiver<Job>) {
    let mut board = system::Board::new(&app).await;
    let mut shown: HashMap<String, (String, Vec<String>)> = HashMap::new();
    let mut pictures: HashMap<String, Vec<u8>> = HashMap::new();
    while let Some(job) = jobs.recv().await {
        match job {
            Job::Message(info) => {
                let Some(card) = message_card(&app, info, &mut shown, &mut pictures).await else { continue };
                if let Err(e) = board.show(&card).await {
                    log::warn!("Mitteilung nicht gezeigt: {e}");
                }
            }
            Job::Failed(channel, text, error) => {
                let place = lock(&app.state::<AppState>().session).as_ref().map(|s| s.place_name(&channel).0).unwrap_or_default();
                shown.remove(&channel);
                let card = Card {
                    title: place.clone(),
                    lines: vec![trf("core.notify.notSent", &[("error", &error)]), text],
                    author: "Rostfrei".into(),
                    place,
                    picture: None,
                    buttons: message_buttons(),
                    key: channel,
                };
                if let Err(e) = board.show(&card).await {
                    log::warn!("Mitteilung nicht gezeigt: {e}");
                }
            }
            Job::Close(key) => {
                shown.remove(&key);
                board.close(&key).await;
            }
            Job::CloseAll => {
                shown.clear();
                board.close_all().await;
            }
            #[cfg(not(target_os = "android"))]
            Job::Call(None) => board.close(CALL).await,
            #[cfg(not(target_os = "android"))]
            Job::Call(Some(title)) => {
                let card = Card {
                    key: CALL.into(),
                    title,
                    lines: vec![tr("core.voice.incoming")],
                    author: String::new(),
                    place: String::new(),
                    picture: None,
                    buttons: vec![("accept", tr("core.voice.accept")), ("decline", tr("core.voice.decline"))],
                };
                if let Err(e) = board.show(&card).await {
                    log::warn!("Mitteilung zum Anruf nicht gezeigt: {e}");
                }
            }
            #[cfg(not(target_os = "android"))]
            Job::Reminder(card) => {
                if let Err(e) = board.show(&card).await {
                    log::warn!("Erinnerung nicht gezeigt: {e}");
                }
            }
            #[cfg(target_os = "android")]
            Job::Reminders(list) => board.reminders(&list),
        }
    }
}

fn message_buttons() -> Vec<(&'static str, String)> {
    vec![("reply", tr("core.notify.reply")), ("read", tr("core.notify.read"))]
}

/// `None`: In der Zwischenzeit gelesen oder abgemeldet.
async fn message_card(
    app: &AppHandle,
    info: NotifyInfo,
    shown: &mut HashMap<String, (String, Vec<String>)>,
    pictures: &mut HashMap<String, Vec<u8>>,
) -> Option<Card> {
    let state = app.state::<AppState>();
    let settings = lock(&state.settings).clone();
    let mut picture = None;
    if let Some(url) = info.avatar.as_deref().filter(|_| settings.load_media) {
        if !pictures.contains_key(url) {
            let load = tokio::time::timeout(std::time::Duration::from_secs(4), state.http.media(url, None));
            if let Ok(Ok(media)) = load.await {
                if media.status == 200 && media.body.len() < 1 << 20 {
                    if pictures.len() >= MAX_PICTURES {
                        pictures.clear();
                    }
                    pictures.insert(url.to_string(), media.body);
                }
            }
        }
        picture = pictures.get(url).cloned();
    }
    // Das Bild kann gedauert haben: Ist der Kanal inzwischen gelesen?
    if !lock(&state.session).as_ref()?.is_unread(&info.channel_id, &info.message_id) {
        return None;
    }
    let title = info.title();
    let body = if settings.notification_content { info.body } else { tr("core.notify.newMessage") };
    let entry = shown.entry(info.channel_id.clone()).or_default();
    // Schreibt jemand anderes, beginnt der Text neu – der Titel nennt nur eine Person
    if entry.0 != title {
        *entry = (title.clone(), Vec::new());
    }
    if settings.notification_content || entry.1.is_empty() {
        entry.1.push(body);
    }
    let skip = entry.1.len().saturating_sub(MAX_LINES);
    entry.1.drain(..skip);
    Some(Card {
        key: info.channel_id,
        title,
        lines: entry.1.clone(),
        author: info.author,
        place: info.place.unwrap_or_default(),
        picture,
        buttons: message_buttons(),
    })
}

/// Neue Nachricht, die sich melden darf.
pub fn message(app: &AppHandle, info: NotifyInfo) {
    let state = app.state::<AppState>();
    let settings = lock(&state.settings).clone();
    // „Bitte nicht stören“ gilt auch für Rostfrei
    let busy = crate::presence::current_status(&state) == "dnd";
    if !settings.notifications || info.muted || busy || (settings.notify_mentions_only && !info.mention) {
        return;
    }
    let focused = state.focused.load(Ordering::SeqCst);
    if focused && lock(&state.active_channel).as_deref() == Some(info.channel_id.as_str()) {
        return;
    }
    queue(app, Job::Message(info));
}

/// Der Kanal ist gelesen.
pub fn read(app: &AppHandle, channel_id: &str) {
    queue(app, Job::Close(channel_id.into()));
}

/// Abgemeldet oder Konto gewechselt.
pub fn clear(app: &AppHandle) {
    *lock(&app.state::<Notices>().open) = None;
    queue(app, Job::CloseAll);
}

/// Eingehender Anruf; `None`, sobald es nicht mehr klingelt. Unter Android macht
/// das `VoiceAudio`.
#[cfg(not(target_os = "android"))]
pub fn call(app: &AppHandle, title: Option<String>) {
    queue(app, Job::Call(title));
}

/// Erinnerung an eine gemerkte Nachricht.
#[cfg(not(target_os = "android"))]
pub fn reminder(app: &AppHandle, key: String, title: String, text: String) {
    let buttons = vec![("snooze", tr("core.saved.snooze")), ("done", tr("core.saved.done"))];
    queue(app, Job::Reminder(Card { key, title, lines: vec![text], author: String::new(), place: String::new(), picture: None, buttons }));
}

/// Neuer Stand aller Erinnerungen (`[{key, at, title, text}]`).
#[cfg(target_os = "android")]
pub fn reminders(app: &AppHandle, list: String) {
    queue(app, Job::Reminders(list));
}

/// Erledigt oder verschoben: Die Mitteilung dazu verschwindet.
pub fn reminder_done(app: &AppHandle, channel_id: &str, message_id: &str) {
    queue(app, Job::Close(format!("{REMINDER}{channel_id}:{message_id}")));
}

/// Klick, Knopf oder Antwort. `token` erlaubt dem Fenster unter Wayland, nach vorn zu kommen.
pub async fn pressed(app: AppHandle, key: String, press: Press, token: Option<String>) {
    if let Some(id) = key.strip_prefix(REMINDER) {
        if press == Press::Open {
            #[cfg(desktop)]
            crate::desktop::show_window(&app, token);
            let (channel, message) = id.split_once(':').unwrap_or((id, ""));
            open(&app, channel.into(), Some(message.into()));
        }
        return crate::saved::pressed(&app, id, press).await;
    }
    match press {
        Press::Open | Press::Accept => {
            #[cfg(desktop)]
            crate::desktop::show_window(&app, token);
            #[cfg(not(desktop))]
            let _ = token;
            if press == Press::Accept {
                crate::voice::on_button(&app, crate::voice::ACCEPT).await;
            } else {
                open(&app, key, None);
            }
        }
        Press::Decline => crate::voice::on_button(&app, crate::voice::DECLINE).await,
        Press::Read => {
            let state = app.state::<AppState>();
            if let Err(e) = crate::manage::mark_read(app.clone(), state, None, Some(key.clone())).await {
                log::warn!("Nicht als gelesen markiert: {e}");
            }
            queue(&app, Job::Close(key));
        }
        Press::Reply(text) => {
            let text = text.trim().to_string();
            if text.is_empty() {
                return;
            }
            let state = app.state::<AppState>();
            let out = OutgoingMessage { content: text.clone(), ..Default::default() };
            match state.http.send_message(&key, out).await {
                Ok(_) => {
                    // Wer antwortet, hat gelesen
                    let _ = crate::manage::mark_read(app.clone(), app.state::<AppState>(), None, Some(key.clone())).await;
                    queue(&app, Job::Close(key));
                }
                Err(e) => queue(&app, Job::Failed(key, text, e.to_string())),
            }
        }
        Press::Snooze | Press::Done => {}
    }
}

fn open(app: &AppHandle, key: String, message_id: Option<String>) {
    if !rostfrei_core::snowflake::is_valid(&key) {
        return;
    }
    let guild_id = lock(&app.state::<AppState>().session).as_ref().and_then(|s| s.guild_of_channel(&key));
    *lock(&app.state::<Notices>().open) = Some(OpenRequest { channel_id: key, guild_id, message_id });
    emit(app, "rf:open_channel", ());
}

/// Die Oberfläche holt sich hier den Kanal ab, den eine Mitteilung öffnen soll –
/// so geht nichts verloren, während sie noch lädt.
#[tauri::command]
pub fn take_open_request(app: AppHandle, notices: State<'_, Notices>) -> Option<OpenRequest> {
    let mut request = lock(&notices.open).take()?;
    if request.guild_id.is_none() {
        request.guild_id = lock(&app.state::<AppState>().session).as_ref().and_then(|s| s.guild_of_channel(&request.channel_id));
    }
    Some(request)
}
