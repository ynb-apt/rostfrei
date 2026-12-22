//! Systemweite Taste über das Desktop-Portal (`GlobalShortcuts`): KDE, GNOME ab
//! 48 und Hyprland, unter Wayland wie unter X11.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};

use futures_util::StreamExt;
use rostfrei_core::i18n::tr;
use tauri::AppHandle;
use zbus::export::serde::Serialize;
use zbus::zvariant::{DynamicType, ObjectPath, OwnedObjectPath, OwnedValue, Value};
use zbus::{Connection, MatchRule, MessageStream};

const PORTAL: &str = "org.freedesktop.portal.Desktop";
const PATH: &str = "/org/freedesktop/portal/desktop";
const SHORTCUTS: &str = "org.freedesktop.portal.GlobalShortcuts";
const ID: &str = "push-to-talk";

type Options<'a> = HashMap<&'a str, Value<'a>>;
type Results = HashMap<String, OwnedValue>;

pub struct Key {
    bus: Connection,
    session: OwnedObjectPath,
}

impl Key {
    /// Lässt sich die Taste zuteilen. Beim ersten Mal fragt das System, welche es
    /// sein soll. Liefert auch ihren Namen.
    pub async fn hold(app: &AppHandle, _code: &str) -> Result<(Self, String), String> {
        hold(app).await.map_err(|e| e.to_string())
    }

    pub async fn release(self) {
        let _ = self.bus.call_method(Some(PORTAL), &self.session, Some("org.freedesktop.portal.Session"), "Close", &()).await;
        let _ = self.bus.close().await;
    }
}

async fn hold(app: &AppHandle) -> zbus::Result<(Key, String)> {
    // Eigene Verbindung: Das Portal merkt sich je Verbindung, zu welcher App sie gehört
    let bus = Connection::session().await?;
    let none = Options::new();
    // Gibt es erst seit Version 1.20 und nur, wenn der Starter installiert ist
    let _ = bus.call_method(Some(PORTAL), PATH, Some("org.freedesktop.host.portal.Registry"), "Register", &("Rostfrei", none)).await;

    let rule = MatchRule::builder().msg_type(zbus::message::Type::Signal).interface(SHORTCUTS)?.path(PATH)?.build();
    let signals = MessageStream::for_match_rule(rule, &bus, Some(16)).await?;

    let created = request(&bus, "CreateSession", |token| {
        (Options::from([("handle_token", Value::from(token)), ("session_handle_token", Value::from("rostfrei"))]),)
    })
    .await?;
    let session = created.get("session_handle").and_then(|v| v.downcast_ref::<String>().ok()).ok_or(zbus::Error::MissingField)?;
    let session = OwnedObjectPath::try_from(session)?;

    let handle = session.clone();
    let bound = request(&bus, "BindShortcuts", move |token| {
        let about = Options::from([("description", Value::from(tr("core.voice.pushToTalk")))]);
        (handle, vec![(ID, about)], "", Options::from([("handle_token", Value::from(token))]))
    })
    .await?;
    let name = bound.get("shortcuts").and_then(trigger).unwrap_or_default();

    tauri::async_runtime::spawn(listen(app.clone(), signals, session.clone()));
    Ok((Key { bus, session }, name))
}

/// Name der Taste aus der Antwort: `a(sa{sv})`, darin `trigger_description`.
fn trigger(shortcuts: &OwnedValue) -> Option<String> {
    let list: Vec<(String, Results)> = shortcuts.try_clone().ok()?.try_into().ok()?;
    let (_, about) = list.into_iter().find(|(id, _)| id == ID)?;
    about.get("trigger_description")?.downcast_ref::<String>().ok()
}

/// Ruft das Portal auf und wartet auf dessen Antwort – die kann dauern, wenn es
/// erst jemanden fragt.
async fn request<B: Serialize + DynamicType>(bus: &Connection, method: &str, body: impl FnOnce(String) -> B) -> zbus::Result<Results> {
    static COUNT: AtomicU32 = AtomicU32::new(0);
    let token = format!("rostfrei{}", COUNT.fetch_add(1, Ordering::SeqCst));
    let sender = bus.unique_name().map(|n| n.trim_start_matches(':').replace('.', "_")).unwrap_or_default();
    // Die Adresse der Antwort steht vorher fest: So geht keine schnelle Antwort verloren
    let path = ObjectPath::try_from(format!("{PATH}/request/{sender}/{token}"))?;
    let rule = MatchRule::builder().msg_type(zbus::message::Type::Signal).interface("org.freedesktop.portal.Request")?.path(path)?.build();
    let mut answers = MessageStream::for_match_rule(rule, bus, Some(2)).await?;
    bus.call_method(Some(PORTAL), PATH, Some(SHORTCUTS), method, &body(token)).await?;
    let answer = answers.next().await.ok_or(zbus::Error::InvalidReply)??;
    let (code, results): (u32, Results) = answer.body().deserialize()?;
    if code != 0 {
        return Err(zbus::Error::Failure(format!("{method}: abgelehnt ({code})")));
    }
    Ok(results)
}

/// Endet mit der Verbindung.
async fn listen(app: AppHandle, mut signals: MessageStream, session: OwnedObjectPath) {
    while let Some(Ok(message)) = signals.next().await {
        let down = match message.header().member().map(|m| m.as_str()) {
            Some("Activated") => true,
            Some("Deactivated") => false,
            _ => continue,
        };
        let body = message.body();
        let Ok((from, id, _time, _options)) = body.deserialize::<(ObjectPath, &str, u64, Results)>() else { continue };
        if id == ID && from == *session {
            crate::voice::set_key(&app, down);
        }
    }
}
