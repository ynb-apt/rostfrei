//! Befehle, die die Oberfläche über `invoke` aufruft.

use std::collections::HashMap;
use std::sync::atomic::Ordering;

use base64::Engine as _;
use rostfrei_core::i18n::{tr, trf};
use rostfrei_core::session::{ChannelView, Snapshot, SwitchChannel};
use rostfrei_core::http::Page;
use rostfrei_core::manage::{self, PollDraft};
use rostfrei_core::{OutgoingMessage, UploadFile};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;

use crate::events::{emit, request_members};
use crate::state::{lock, AppState, Settings, Status, TokenOrigin};
use crate::{auth, storage, web_login};

type CmdResult<T> = Result<T, String>;

fn err(e: impl ToString) -> String {
    e.to_string()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bootstrap {
    platform: &'static str,
    version: &'static str,
    logged_in: bool,
    status: Status,
    settings: Settings,
    snapshot: Option<Snapshot>,
    /// Android: Ergebnis eines gerade beendeten Web-Logins.
    web_login: Option<Value>,
}

#[tauri::command]
pub fn bootstrap(window: tauri::WebviewWindow, state: State<'_, AppState>) -> Bootstrap {
    // Auf Android lief eine eventuelle Loginseite im Hauptfenster; man kann auch
    // per Zurück-Geste von dort zurückkehren.
    #[cfg(mobile)]
    state.web_login_active.store(false, Ordering::SeqCst);
    #[cfg(mobile)]
    let web_login = lock(&state.web_login_result).take();
    #[cfg(desktop)]
    let web_login = None;

    // Discord-Seiten aus dem Verlauf entfernen, damit „Zurück“ nicht dorthin
    // führt. Die App-Seite ist zu diesem Zeitpunkt bereits geladen.
    #[cfg(target_os = "android")]
    let _ = window.with_webview(|webview| {
        webview.jni_handle().exec(|env, _activity, webview| {
            let _ = env.call_method(webview, "clearHistory", "()V", &[]);
            if env.exception_check().unwrap_or(false) {
                let _ = env.exception_clear();
            }
        });
    });
    #[cfg(not(target_os = "android"))]
    let _ = window;

    let platform = if cfg!(target_os = "android") {
        "android"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    };
    Bootstrap {
        platform,
        version: env!("CARGO_PKG_VERSION"),
        logged_in: state.http.has_token(),
        status: lock(&state.status).clone(),
        settings: lock(&state.settings).clone(),
        snapshot: lock(&state.session).as_ref().map(|s| s.snapshot()),
        web_login,
    }
}

// ------------------------------------------------------------------ Konto

#[tauri::command]
pub async fn login_token(app: AppHandle, token: String) -> CmdResult<()> {
    auth::login_with_token(&app, &token, TokenOrigin::Manual, None).await
}

#[tauri::command]
pub async fn start_web_login(app: AppHandle) -> CmdResult<()> {
    web_login::start(&app).await
}

#[tauri::command]
pub async fn logout(app: AppHandle) -> CmdResult<()> {
    auth::logout(&app).await
}

// ------------------------------------------------------------- Struktur

#[tauri::command]
pub fn get_snapshot(state: State<'_, AppState>) -> Option<Snapshot> {
    lock(&state.session).as_ref().map(|s| s.snapshot())
}

#[tauri::command]
pub fn get_channels(app: AppHandle, state: State<'_, AppState>, guild_id: String) -> Vec<ChannelView> {
    let (channels, need_own_member, me) = {
        let guard = lock(&state.session);
        let Some(session) = guard.as_ref() else { return Vec::new() };
        (
            session.guild_channels(&guild_id),
            !session.has_own_member(&guild_id),
            session.me.id.clone(),
        )
    };
    if need_own_member {
        // Eigene Rollen fehlen: nachladen, Kanalliste kommt per rf:channels.
        request_members(&app, &guild_id, &[me]);
    }
    subscribe_guild(&state, &guild_id);
    channels
}

/// Kanäle aller Server für den Schnellwechsler – ohne Abos (anders als `get_channels`).
#[tauri::command]
pub fn get_switch_index(state: State<'_, AppState>) -> Vec<SwitchChannel> {
    lock(&state.session).as_ref().map(|s| s.switch_index()).unwrap_or_default()
}

fn subscribe_guild(state: &AppState, guild_id: &str) {
    if !state.subscriptions_ok.load(Ordering::SeqCst) {
        return;
    }
    if !lock(&state.subscribed_guilds).insert(guild_id.to_string()) {
        return;
    }
    if let Some(gw) = lock(&state.gateway).as_ref() {
        gw.subscribe_guild(guild_id);
    }
}

#[tauri::command]
pub fn set_active_channel(state: State<'_, AppState>, channel_id: Option<String>) {
    *lock(&state.active_channel) = channel_id;
}

// ----------------------------------------------------------- Nachrichten

/// Lädt 50 Nachrichten: die neuesten, vor/nach einer Nachricht oder um sie herum.
#[tauri::command]
pub async fn fetch_messages(
    app: AppHandle,
    state: State<'_, AppState>,
    channel_id: String,
    before: Option<String>,
    after: Option<String>,
    around: Option<String>,
) -> CmdResult<Vec<Value>> {
    let page = match (before.as_deref(), after.as_deref(), around.as_deref()) {
        (Some(id), _, _) => Page::Before(id),
        (None, Some(id), _) => Page::After(id),
        (None, None, Some(id)) => Page::Around(id),
        (None, None, None) => Page::Latest,
    };
    let mut messages = state.http.messages(&channel_id, page, 50).await.map_err(err)?;
    crate::features::decorate_messages(&app, &mut messages);
    Ok(messages)
}

#[derive(Deserialize)]
pub struct FileArg {
    name: String,
    mime: String,
    /// Base64-kodierter Inhalt
    data: String,
    /// Bildbeschreibung (Alt-Text)
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    spoiler: bool,
}

/// Dateien aus der Oberfläche (Base64) für den Upload vorbereiten.
pub fn decode_files(files: Vec<FileArg>) -> CmdResult<Vec<UploadFile>> {
    let mut uploads = Vec::new();
    for f in files {
        let data = base64::engine::general_purpose::STANDARD
            .decode(f.data.as_bytes())
            .map_err(|_| trf("core.error.fileRead", &[("name", &f.name)]))?;
        let name: String = f
            .name
            .chars()
            .filter(|c| !matches!(c, '/' | '\\' | '\0'))
            .take(120)
            .collect();
        uploads.push(UploadFile {
            name: if name.is_empty() { "datei".into() } else { name },
            mime: f.mime,
            data,
            description: f.description,
            spoiler: f.spoiler,
        });
    }
    Ok(uploads)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn send_message(
    state: State<'_, AppState>,
    channel_id: String,
    content: String,
    nonce: Option<String>,
    reply_to: Option<String>,
    files: Option<Vec<FileArg>>,
    sticker_ids: Option<Vec<String>>,
    poll: Option<PollDraft>,
) -> CmdResult<Value> {
    let uploads = decode_files(files.unwrap_or_default())?;
    let poll = poll.as_ref().map(manage::poll_body).transpose().map_err(err)?;
    let guild_id = lock(&state.session)
        .as_ref()
        .and_then(|s| s.guild_of_channel(&channel_id));
    let mut msg = state
        .http
        .send_message(
            &channel_id,
            OutgoingMessage {
                content,
                nonce,
                reply_to,
                guild_id,
                files: uploads,
                sticker_ids: sticker_ids.unwrap_or_default(),
                poll,
            },
        )
        .await
        .map_err(err)?;
    if let Some(session) = lock(&state.session).as_mut() {
        session.decorate_message(&mut msg);
    }
    Ok(msg)
}

#[tauri::command]
pub async fn edit_message(
    state: State<'_, AppState>,
    channel_id: String,
    message_id: String,
    content: String,
) -> CmdResult<Value> {
    let mut msg = state
        .http
        .edit_message(&channel_id, &message_id, &content)
        .await
        .map_err(err)?;
    if let Some(session) = lock(&state.session).as_mut() {
        session.decorate_message(&mut msg);
    }
    Ok(msg)
}

#[tauri::command]
pub async fn delete_message(state: State<'_, AppState>, channel_id: String, message_id: String) -> CmdResult<()> {
    state
        .http
        .delete_message(&channel_id, &message_id)
        .await
        .map_err(err)
}

#[tauri::command]
pub async fn ack_message(
    app: AppHandle,
    state: State<'_, AppState>,
    channel_id: String,
    message_id: String,
) -> CmdResult<()> {
    let change = lock(&state.session)
        .as_mut()
        .and_then(|s| s.mark_read(&channel_id, &message_id, 0));
    if let Some(change) = change {
        emit(&app, "rf:unread", change);
    }
    state.http.ack(&channel_id, &message_id).await.map_err(err)
}

/// Bis wohin ein Kanal gelesen war (für „Neue Nachrichten“) – vor dem Ack abfragen.
#[tauri::command]
pub fn read_marker(state: State<'_, AppState>, channel_id: String) -> Option<String> {
    lock(&state.session).as_ref().and_then(|s| s.read_marker(&channel_id))
}

/// Ab dieser Nachricht als ungelesen markieren. `mentions`: Erwähnungen ab hier
/// (zählt die Oberfläche aus den geladenen Nachrichten, Discord tut es nicht).
#[tauri::command]
pub async fn mark_unread(
    app: AppHandle,
    state: State<'_, AppState>,
    channel_id: String,
    message_id: String,
    mentions: u32,
) -> CmdResult<()> {
    let before = rostfrei_core::snowflake::parse(&message_id)
        .filter(|id| *id > 1)
        .map(|id| (id - 1).to_string())
        .ok_or_else(|| tr("core.error.badInput"))?;
    let mentions = mentions.min(999);
    state.http.ack_manual(&channel_id, &before, mentions).await.map_err(err)?;
    let change = lock(&state.session)
        .as_mut()
        .and_then(|s| s.mark_unread(&channel_id, &before, mentions));
    if let Some(change) = change {
        emit(&app, "rf:unread", change);
    }
    Ok(())
}

#[derive(Serialize)]
pub struct ReactorPage {
    users: Vec<rostfrei_core::manage::Reactor>,
    /// Es gibt noch mehr (mit der letzten ID als `after` nachladen)
    more: bool,
}

/// Wer mit einem Emoji reagiert hat.
#[tauri::command]
pub async fn reaction_users(
    state: State<'_, AppState>,
    channel_id: String,
    message_id: String,
    emoji: String,
    burst: bool,
    after: Option<String>,
) -> CmdResult<ReactorPage> {
    let v = state
        .http
        .reaction_users(&channel_id, &message_id, &emoji, burst, after.as_deref())
        .await
        .map_err(err)?;
    let more = v.as_array().is_some_and(|a| a.len() >= 100);
    let guard = lock(&state.session);
    let session = guard.as_ref();
    let guild = session.and_then(|s| s.guild_of_channel(&channel_id));
    let users = rostfrei_core::manage::reactors(&v, |u| session.and_then(|s| s.name_in(guild.as_deref(), u)));
    Ok(ReactorPage { users, more })
}

#[tauri::command]
pub async fn set_reaction(
    state: State<'_, AppState>,
    channel_id: String,
    message_id: String,
    emoji: String,
    add: bool,
) -> CmdResult<()> {
    state
        .http
        .set_reaction(&channel_id, &message_id, &emoji, add)
        .await
        .map_err(err)
}

#[tauri::command]
pub async fn send_typing(state: State<'_, AppState>, channel_id: String) -> CmdResult<()> {
    if !lock(&state.settings).send_typing {
        return Ok(());
    }
    state.http.typing(&channel_id).await.map_err(err)
}

// --------------------------------------------------------- Einstellungen

const MAX_CUSTOM_CSS: usize = 100_000;

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Settings {
    lock(&state.settings).clone()
}

#[tauri::command]
pub fn save_settings(app: AppHandle, state: State<'_, AppState>, settings: Settings) -> CmdResult<()> {
    if settings.custom_css.len() > MAX_CUSTOM_CSS {
        return Err(tr("core.error.cssTooLong"));
    }
    if settings.font_name.chars().count() > 120 {
        return Err(tr("core.error.fontNameTooLong"));
    }
    let settings = settings.migrate();
    // Eine ungültige Proxy-Adresse wird gar nicht erst gespeichert.
    let proxy = settings.proxy(&state.tor_isolation)?;
    let previous = lock(&state.settings).clone();
    storage::save_settings(&app, &settings).map_err(err)?;
    if settings.locale != previous.locale || settings.build_number != previous.build_number {
        let mut client = lock(&state.client);
        auth::apply_settings(&mut client, &settings);
        state.http.set_client_info(&client);
    }
    let background_changed = settings.background_connection != previous.background_connection;
    let status_changed = settings.status != previous.status;
    *lock(&state.settings) = settings;
    if status_changed {
        crate::presence::push(&app);
    }
    if background_changed {
        crate::background::sync(&app);
    }
    if proxy != state.proxy() {
        crate::network::switch_proxy(&app, proxy)?;
    }
    Ok(())
}

/// Texte für die Meldungen des Kerns in der gewählten Sprache (Schlüssel `core.*`).
#[tauri::command]
pub fn set_language(strings: HashMap<String, String>) {
    rostfrei_core::i18n::set_catalog(strings);
}

#[tauri::command]
pub fn request_notification_permission(app: AppHandle) -> String {
    use tauri_plugin_notification::NotificationExt;
    match app.notification().request_permission() {
        Ok(state) => format!("{state:?}").to_lowercase(),
        Err(e) => format!("error: {e}"),
    }
}

// ------------------------------------------------------------------ Links

#[tauri::command]
pub fn open_external(app: AppHandle, url: String) -> CmdResult<()> {
    let parsed: tauri::Url = url.parse().map_err(|_| tr("core.error.invalidLink"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(tr("core.error.linkScheme"));
    }
    open_in_browser(&app, parsed.as_str());
    Ok(())
}

pub fn open_in_browser(app: &AppHandle, url: &str) {
    if let Err(e) = app.opener().open_url(url, None::<&str>) {
        log::warn!("Link konnte nicht geöffnet werden: {e}");
    }
}

/// Wird beim Fokuswechsel des Hauptfensters aufgerufen.
pub fn set_focused(app: &AppHandle, focused: bool) {
    app.state::<AppState>().focused.store(focused, Ordering::SeqCst);
}

/// Die Oberfläche ist sichtbar bzw. verdeckt (`visibilitychange`). Auf dem Handy
/// meldet das Fenster keinen Fokuswechsel – ohne das bekäme man im Hintergrund
/// keine Benachrichtigungen für den zuletzt offenen Kanal.
#[tauri::command]
pub fn set_app_visible(app: AppHandle, visible: bool) {
    if cfg!(mobile) {
        set_focused(&app, visible);
    }
}
