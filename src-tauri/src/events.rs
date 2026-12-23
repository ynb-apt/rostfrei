//! Verarbeitet Gateway-Ereignisse und leitet sie an die Oberfläche weiter.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use rostfrei_core::gateway::{self, GatewayEvent, IdentifyOptions};
use rostfrei_core::session::{Change, UnreadChange};
use rostfrei_core::i18n::{tr, trf};
use rostfrei_core::{snowflake, Session};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::mpsc::UnboundedReceiver;

use crate::state::{lock, AppState, Status};

pub fn emit<S: serde::Serialize + Clone>(app: &AppHandle, event: &str, payload: S) {
    if let Err(e) = app.emit(event, payload) {
        log::warn!("Ereignis {event} konnte nicht gesendet werden: {e}");
    }
}

pub fn set_status(app: &AppHandle, state: &str, detail: Option<String>) {
    let status = Status {
        state: state.into(),
        detail,
    };
    *lock(&app.state::<AppState>().status) = status.clone();
    emit(app, "rf:status", status);
}

/// Der Lesestatus eines Kanals hat sich geändert.
pub fn unread(app: &AppHandle, change: UnreadChange) {
    if !change.unread {
        crate::notify::read(app, &change.channel_id);
    }
    emit(app, "rf:unread", change);
    #[cfg(desktop)]
    crate::desktop::refresh(app);
}

/// Startet (oder ersetzt) die Gateway-Verbindung mit diesem Token.
pub fn start_gateway(app: &AppHandle, token: String) {
    let state = app.state::<AppState>();
    let generation = state.generation.fetch_add(1, Ordering::SeqCst) + 1;
    if let Some(old) = lock(&state.gateway).take() {
        old.shutdown();
    }
    let settings = lock(&state.settings).clone();
    let info = lock(&state.client).clone();
    let options = IdentifyOptions {
        status: settings.identify_status().into(),
        proxy: state.proxy(),
    };
    let (handle, gw, rx) = gateway::connect(token, info, options);
    *lock(&state.gateway) = Some(handle);
    state.subscriptions_ok.store(true, Ordering::SeqCst);
    set_status(app, "connecting", None);

    tauri::async_runtime::spawn(gw.run());
    crate::background::sync(app);
    let app = app.clone();
    tauri::async_runtime::spawn(async move { event_loop(app, generation, rx).await });
}

async fn event_loop(app: AppHandle, generation: u64, mut rx: UnboundedReceiver<GatewayEvent>) {
    while let Some(event) = rx.recv().await {
        let state = app.state::<AppState>();
        if state.generation.load(Ordering::SeqCst) != generation {
            break;
        }
        match event {
            GatewayEvent::Connecting { attempt } => {
                let detail = (attempt > 1).then(|| trf("core.status.attempt", &[("n", &attempt)]));
                set_status(&app, "connecting", detail);
            }
            GatewayEvent::Ready(data) => on_ready(&app, data),
            GatewayEvent::Resumed => set_status(&app, "connected", None),
            GatewayEvent::Dispatch { name, data } => on_dispatch(&app, &name, data),
            GatewayEvent::Disconnected { code, reason, retry_in } => {
                if matches!(code, Some(4001 | 4002)) {
                    // Falls ein Abo-Befehl abgelehnt wurde: nicht erneut senden.
                    state.subscriptions_ok.store(false, Ordering::SeqCst);
                }
                lock(&state.subscribed_guilds).clear();
                let status = if retry_in.is_some() { "reconnecting" } else { "offline" };
                set_status(&app, status, Some(reason));
            }
            GatewayEvent::AuthFailed => {
                crate::auth::logout_local(
                    &app,
                    Some(tr("core.session.expired")),
                );
                break;
            }
        }
    }
}

fn on_ready(app: &AppHandle, data: Value) {
    let state = app.state::<AppState>();
    let Some(session) = Session::from_ready(&data) else {
        set_status(app, "offline", Some(tr("core.gateway.badReady")));
        return;
    };
    let snapshot = session.snapshot();
    schedule_mute_end(app, &session);
    *lock(&state.session) = Some(session);
    lock(&state.subscribed_guilds).clear();
    set_status(app, "connected", None);
    emit(app, "rf:snapshot", snapshot);
    // Neue Sitzung: Abos (z. B. die Mitgliederliste) sind weg
    emit(app, "rf:ready", ());
    crate::presence::after_ready(app);
    crate::saved::after_ready(app);
    crate::voice::on_ready(app);
    #[cfg(desktop)]
    crate::desktop::refresh(app);
}

fn on_dispatch(app: &AppHandle, name: &str, data: Value) {
    let state = app.state::<AppState>();
    match name {
        "MESSAGE_CREATE" => {
            let mut msg = data;
            lift_mutes(app);
            let (change, notify, requests) = {
                let mut guard = lock(&state.session);
                let Some(session) = guard.as_mut() else { return };
                let missing = session.decorate_message(&mut msg);
                let channel_id = msg["channel_id"].as_str().unwrap_or_default().to_string();
                let requests = session
                    .guild_of_channel(&channel_id)
                    .map(|g| {
                        let ids = session.take_member_requests(&g, missing);
                        (g, ids)
                    });
                let (change, notify) = session.on_message_create(&msg);
                (change, notify, requests)
            };
            emit(app, "rf:message_create", &msg);
            if let Some(change) = change {
                unread(app, change);
            }
            if let Some((guild_id, ids)) = requests {
                request_members(app, &guild_id, &ids);
            }
            if let Some(info) = notify {
                crate::notify::message(app, info);
            }
        }
        "MESSAGE_UPDATE" => {
            let mut msg = data;
            if msg.get("author").is_some() {
                if let Some(session) = lock(&state.session).as_mut() {
                    session.decorate_message(&mut msg);
                }
            }
            emit(app, "rf:message_update", &msg);
        }
        "MESSAGE_DELETE" => emit(app, "rf:message_delete", json!({"id": data["id"], "channel_id": data["channel_id"]})),
        "MESSAGE_DELETE_BULK" => emit(app, "rf:message_delete_bulk", json!({"ids": data["ids"], "channel_id": data["channel_id"]})),
        "MESSAGE_REACTION_ADD" | "MESSAGE_REACTION_REMOVE" => {
            let me = lock(&state.session).as_ref().map(|s| s.me.id.clone()).unwrap_or_default();
            emit(
                app,
                "rf:reaction",
                json!({
                    "channel_id": data["channel_id"],
                    "message_id": data["message_id"],
                    "emoji": data["emoji"],
                    "add": name == "MESSAGE_REACTION_ADD",
                    "me": data["user_id"].as_str() == Some(me.as_str()),
                }),
            );
        }
        "MESSAGE_REACTION_REMOVE_ALL" | "MESSAGE_REACTION_REMOVE_EMOJI" => emit(app, "rf:reaction_clear", &data),
        "MESSAGE_POLL_VOTE_ADD" | "MESSAGE_POLL_VOTE_REMOVE" => {
            let me = lock(&state.session).as_ref().map(|s| s.me.id.clone()).unwrap_or_default();
            emit(
                app,
                "rf:poll_vote",
                json!({
                    "channel_id": data["channel_id"],
                    "message_id": data["message_id"],
                    "answer_id": data["answer_id"],
                    "add": name == "MESSAGE_POLL_VOTE_ADD",
                    "me": data["user_id"].as_str() == Some(me.as_str()),
                }),
            );
        }
        // Antworten auf eigene Interaktionen (nur an diese Gateway-Sitzung)
        "INTERACTION_CREATE" | "INTERACTION_SUCCESS" | "INTERACTION_FAILURE" | "INTERACTION_IFRAME_MODAL_CREATE" => {
            let kind = match name {
                "INTERACTION_CREATE" => "create",
                "INTERACTION_SUCCESS" => "success",
                "INTERACTION_FAILURE" => "failure",
                _ => "unsupported",
            };
            emit(app, "rf:interaction", json!({
                "kind": kind,
                "id": data["id"],
                "nonce": data["nonce"],
                "reason_code": data["reason_code"],
            }));
        }
        "INTERACTION_MODAL_CREATE" => emit(app, "rf:modal", json!({
            "id": data["id"],
            "nonce": data["nonce"],
            "channel_id": data["channel_id"],
            "custom_id": data["custom_id"],
            "title": data["title"],
            "components": data["components"],
            "application": {
                "id": data["application"]["id"],
                "name": data["application"]["name"],
                "icon": data["application"]["icon"],
            },
        })),
        "APPLICATION_COMMAND_AUTOCOMPLETE_RESPONSE" => {
            emit(app, "rf:autocomplete", json!({"nonce": data["nonce"], "choices": data["choices"]}))
        }
        "GUILD_APPLICATION_COMMAND_INDEX_UPDATE" => emit(app, "rf:command_index", json!({"guild_id": data["guild_id"]})),
        "SAVED_MESSAGE_CREATE" | "SAVED_MESSAGE_DELETE" => crate::saved::on_gateway(app, name, &data),
        "CHANNEL_PINS_UPDATE" => emit(app, "rf:pins_update", json!({"channel_id": data["channel_id"]})),
        "TYPING_START" => {
            let user_id = data["user_id"].as_str().unwrap_or_default().to_string();
            let channel_id = data["channel_id"].as_str().unwrap_or_default().to_string();
            let name = {
                let guard = lock(&state.session);
                let Some(session) = guard.as_ref() else { return };
                if session.me.id == user_id || session.hides(&user_id) {
                    return;
                }
                data["member"]["nick"]
                    .as_str()
                    .map(str::to_string)
                    .or_else(|| data["member"]["user"]["global_name"].as_str().map(str::to_string))
                    .or_else(|| data["member"]["user"]["username"].as_str().map(str::to_string))
                    .or_else(|| {
                        session
                            .guild_of_channel(&channel_id)
                            .and_then(|g| session.member_display(&g, &user_id))
                            .map(|d| d.name)
                    })
                    .or_else(|| session.user_display_name(&user_id))
                    .unwrap_or_else(|| tr("core.someone"))
            };
            emit(app, "rf:typing", json!({"channel_id": channel_id, "user_id": user_id, "name": name}));
        }
        _ => {
            let changes = {
                let mut guard = lock(&state.session);
                let Some(session) = guard.as_mut() else { return };
                session.apply(name, &data)
            };
            handle_changes(app, changes);
            crate::voice::on_gateway(app, name, &data);
        }
    }
}

pub fn handle_changes(app: &AppHandle, changes: Vec<Change>) {
    if changes.is_empty() {
        return;
    }
    let state = app.state::<AppState>();
    let mut schedule = false;
    let mut presence = false;
    let mut calls = false;
    let mut channels = false;
    {
        let mut dirty = lock(&state.dirty);
        for change in changes {
            match change {
                Change::Structure | Change::Me => dirty.structure = true,
                Change::Channels(gid) => {
                    dirty.guilds.insert(gid);
                    channels = true;
                }
                Change::Unread(change) => unread(app, change),
                Change::Members { guild_id, members } => {
                    emit(app, "rf:members", json!({"guild_id": guild_id, "members": members}))
                }
                Change::Friends => dirty.friends = true,
                Change::MemberList => dirty.member_list = true,
                Change::Presence => presence = true,
                Change::Calls => calls = true,
            }
        }
        if (dirty.structure || dirty.friends || dirty.member_list || !dirty.guilds.is_empty()) && !dirty.scheduled {
            dirty.scheduled = true;
            schedule = true;
        }
    }
    if presence {
        crate::presence::changed_elsewhere(app);
    }
    if calls {
        crate::voice::calls_changed(app);
    } else if channels {
        crate::voice::refresh(app);
    }
    if schedule {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(150)).await;
            flush_dirty(&app);
        });
    }
}

/// Hebt abgelaufene Stummschaltungen auf.
fn lift_mutes(app: &AppHandle) {
    let state = app.state::<AppState>();
    let changes = lock(&state.session).as_mut().map(|s| s.lift_mutes(snowflake::now_ms())).unwrap_or_default();
    if !changes.is_empty() {
        handle_changes(app, changes);
    }
}

/// Plant das Ende der nächsten zeitlich begrenzten Stummschaltung ein.
fn schedule_mute_end(app: &AppHandle, session: &Session) {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let Some(at) = session.next_mute_end() else { return };
    if NEXT.swap(at, Ordering::SeqCst) == at {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(at.saturating_sub(snowflake::now_ms()) + 500)).await;
        if NEXT.compare_exchange(at, 0, Ordering::SeqCst, Ordering::SeqCst).is_ok() {
            lift_mutes(&app);
        }
    });
}

/// Bündelt strukturelle Änderungen (z. B. viele CHANNEL_UPDATEs) zu einem Update.
fn flush_dirty(app: &AppHandle) {
    let state = app.state::<AppState>();
    let dirty = std::mem::take(&mut *lock(&state.dirty));
    let guard = lock(&state.session);
    let Some(session) = guard.as_ref() else { return };
    if dirty.structure {
        schedule_mute_end(app, session);
        emit(app, "rf:snapshot", session.snapshot());
    }
    for gid in dirty.guilds {
        emit(app, "rf:channels", json!({"guild_id": gid, "channels": session.guild_channels(&gid)}));
    }
    if dirty.friends {
        emit(app, "rf:friends", session.friends());
    }
    #[cfg(desktop)]
    crate::desktop::refresh(app);
    if dirty.member_list {
        if let Some(view) = session.member_list_view() {
            emit(app, "rf:member_list", view);
        }
    }
}

pub fn request_members(app: &AppHandle, guild_id: &str, ids: &[String]) {
    if ids.is_empty() {
        return;
    }
    if let Some(gw) = lock(&app.state::<AppState>().gateway).as_ref() {
        gw.request_members(guild_id, ids);
    }
}
