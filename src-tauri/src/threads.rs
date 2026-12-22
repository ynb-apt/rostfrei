//! Befehle für Threads und Foren.

use std::collections::HashMap;

use rostfrei_core::http::ThreadFilter;
use rostfrei_core::i18n::tr;
use rostfrei_core::session::{Change, ChannelView};
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, State};

use crate::events::handle_changes;
use crate::features::decorate_messages;
use crate::files::{take, FileArg, Files};
use crate::state::{lock, AppState};

type CmdResult<T> = Result<T, String>;

fn err(e: impl ToString) -> String {
    e.to_string()
}

fn guild_of(state: &AppState, channel_id: &str) -> CmdResult<String> {
    lock(&state.session)
        .as_ref()
        .and_then(|s| s.guild_of_channel(channel_id))
        .ok_or_else(|| tr("core.error.unknownChannel"))
}

/// Speichert einen Thread aus einer REST-Antwort und liefert seine Ansicht.
fn store(app: &AppHandle, state: &AppState, guild_id: &str, thread: &Value, joined: bool) -> CmdResult<ChannelView> {
    let view = {
        let mut guard = lock(&state.session);
        let session = guard.as_mut().ok_or_else(|| tr("core.error.unauthorized"))?;
        let id = session.store_thread(guild_id, thread).ok_or_else(|| tr("core.error.unknownChannel"))?;
        if joined {
            session.set_thread_joined(&id, true);
        }
        session.guild_channel_view(&id).ok_or_else(|| tr("core.error.noAccess"))?
    };
    handle_changes(app, vec![Change::Channels(guild_id.to_string()), Change::Structure]);
    Ok(view)
}

#[derive(Serialize)]
pub struct ThreadPage {
    threads: Vec<ChannelView>,
    /// Startnachrichten (bei Forenbeiträgen), nach Thread-ID
    first_messages: HashMap<String, Value>,
    has_more: bool,
    total: u64,
}

/// Aktive oder archivierte Threads eines Kanals bzw. Beiträge eines Forums.
#[tauri::command]
pub async fn search_threads(
    app: AppHandle,
    state: State<'_, AppState>,
    channel_id: String,
    archived: bool,
    offset: u32,
    filter: Option<ThreadFilter>,
) -> CmdResult<ThreadPage> {
    let guild_id = guild_of(&state, &channel_id)?;
    let v = state.http.search_threads(&channel_id, archived, offset, &filter.unwrap_or_default()).await.map_err(err)?;
    let threads = {
        let mut guard = lock(&state.session);
        let session = guard.as_mut().ok_or_else(|| tr("core.error.unauthorized"))?;
        let ids: Vec<String> = v["threads"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|t| session.store_thread(&guild_id, t))
            .collect();
        for m in v["members"].as_array().into_iter().flatten() {
            if let Some(tid) = m["id"].as_str() {
                session.set_thread_joined(tid, true);
            }
        }
        ids.iter().filter_map(|id| session.guild_channel_view(id)).collect()
    };
    let mut firsts: Vec<Value> = v["first_messages"].as_array().cloned().unwrap_or_default();
    decorate_messages(&app, &mut firsts);
    let first_messages = firsts
        .into_iter()
        .filter_map(|m| Some((m["channel_id"].as_str()?.to_string(), m)))
        .collect();
    handle_changes(&app, vec![Change::Channels(guild_id)]);
    Ok(ThreadPage {
        threads,
        first_messages,
        has_more: v["has_more"].as_bool().unwrap_or(false),
        total: v["total_results"].as_u64().unwrap_or(0),
    })
}

#[derive(Serialize)]
pub struct OpenedThread {
    guild_id: String,
    channel: ChannelView,
}

/// Thread öffnen, auch wenn er noch nicht bekannt ist (Link, Erwähnung).
#[tauri::command]
pub async fn open_thread(app: AppHandle, state: State<'_, AppState>, thread_id: String) -> CmdResult<OpenedThread> {
    let known = lock(&state.session).as_ref().and_then(|s| {
        let view = s.guild_channel_view(&thread_id).filter(|v| v.thread.is_some())?;
        Some((s.guild_of_channel(&thread_id)?, view))
    });
    if let Some((guild_id, channel)) = known {
        return Ok(OpenedThread { guild_id, channel });
    }
    let v = state.http.channel(&thread_id).await.map_err(err)?;
    let guild_id = v["guild_id"].as_str().ok_or_else(|| tr("core.error.unknownChannel"))?.to_string();
    let channel = store(&app, &state, &guild_id, &v, false)?;
    Ok(OpenedThread { guild_id, channel })
}

#[tauri::command]
pub async fn set_thread_joined(app: AppHandle, state: State<'_, AppState>, thread_id: String, join: bool) -> CmdResult<ChannelView> {
    let guild_id = guild_of(&state, &thread_id)?;
    state.http.set_thread_membership(&thread_id, join).await.map_err(err)?;
    let view = {
        let mut guard = lock(&state.session);
        let session = guard.as_mut().ok_or_else(|| tr("core.error.unauthorized"))?;
        session.set_thread_joined(&thread_id, join);
        session.guild_channel_view(&thread_id)
    };
    handle_changes(&app, vec![Change::Channels(guild_id), Change::Structure]);
    view.ok_or_else(|| tr("core.error.noAccess"))
}

/// Neuer Thread zu einer Nachricht oder ohne Nachricht.
#[tauri::command]
pub async fn create_thread(
    app: AppHandle,
    state: State<'_, AppState>,
    channel_id: String,
    message_id: Option<String>,
    name: String,
) -> CmdResult<ChannelView> {
    let guild_id = guild_of(&state, &channel_id)?;
    let v = state.http.create_thread(&channel_id, message_id.as_deref(), &name).await.map_err(err)?;
    store(&app, &state, &guild_id, &v, true)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn create_forum_post(
    app: AppHandle,
    state: State<'_, AppState>,
    transfers: State<'_, Files>,
    channel_id: String,
    name: String,
    content: String,
    tags: Vec<String>,
    files: Option<Vec<FileArg>>,
) -> CmdResult<ChannelView> {
    let guild_id = guild_of(&state, &channel_id)?;
    let uploads = take(&transfers, files.unwrap_or_default())?;
    let v = state.http.create_forum_post(&channel_id, &name, &content, &tags, &uploads).await.map_err(err)?;
    store(&app, &state, &guild_id, &v, true)
}
