//! Befehle für Apps und Bots: Befehlsindex, Slash-Befehle, Knöpfe,
//! Auswahlmenüs und Formulare. Die Antworten kommen über das Gateway
//! (`rf:interaction`, `rf:modal`, `rf:autocomplete`).

use rostfrei_core::i18n::tr;
use rostfrei_core::interactions::{self, Place, Target};
use rostfrei_core::session::{CommandPlace, RoleChoice};
use rostfrei_core::IndexScope;
use serde_json::Value;
use tauri::State;

use crate::files::{take, FileArg, Files};
use crate::state::{lock, AppState};

type CmdResult<T> = Result<T, String>;

fn err(e: impl ToString) -> String {
    e.to_string()
}

/// Ort des Kanals und Gateway-Sitzung (beides aus der Sitzung).
fn place_of(state: &AppState, channel_id: &str) -> CmdResult<(CommandPlace, Option<String>)> {
    let guard = lock(&state.session);
    let session = guard.as_ref().ok_or_else(|| tr("core.error.unauthorized"))?;
    let place = session.command_place(channel_id).ok_or_else(|| tr("core.error.unknownChannel"))?;
    Ok((place, session.gateway_session().map(str::to_string)))
}

fn guild_id(place: &CommandPlace) -> Option<&str> {
    match place {
        CommandPlace::Guild { guild_id, .. } => Some(guild_id),
        _ => None,
    }
}

/// Befehle aller Apps, die in diesem Kanal zur Verfügung stehen: die des
/// Servers (bzw. des Bots in der DM) und die eigenen Apps des Kontos.
#[tauri::command]
pub async fn command_index(state: State<'_, AppState>, channel_id: String) -> CmdResult<Value> {
    let (place, _) = place_of(&state, &channel_id)?;
    let (scope, kind, perms) = match &place {
        CommandPlace::Guild { guild_id, perms } => (IndexScope::Guild(guild_id), Place::Guild, Some(*perms)),
        CommandPlace::BotDm => (IndexScope::Channel(&channel_id), Place::BotDm, None),
        CommandPlace::Private => (IndexScope::Channel(&channel_id), Place::PrivateChannel, None),
    };
    let (local, mine) = tokio::join!(state.http.command_index(scope), state.http.command_index(IndexScope::User));
    let mut indexes = Vec::new();
    let mut first_error = None;
    for result in [local, mine] {
        match result {
            Ok(v) => indexes.push(v),
            Err(e) => {
                log::info!("Befehlsindex nicht geladen: {e}");
                first_error.get_or_insert(e);
            }
        }
    }
    if indexes.is_empty() {
        return Err(err(first_error.map(|e| e.to_string()).unwrap_or_default()));
    }
    Ok(interactions::merge_indexes(&indexes, kind, perms))
}

/// Rollen eines Servers (für Befehlsoptionen und Auswahlmenüs).
#[tauri::command]
pub fn guild_roles(state: State<'_, AppState>, guild_id: String) -> Vec<RoleChoice> {
    lock(&state.session).as_ref().map(|s| s.guild_roles(&guild_id)).unwrap_or_default()
}

/// Slash-Befehl bzw. Nutzer- oder Nachrichtenbefehl ausführen.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn run_command(
    state: State<'_, AppState>,
    transfers: State<'_, Files>,
    channel_id: String,
    application_id: String,
    command: Value,
    options: Value,
    target_id: Option<String>,
    files: Option<Vec<FileArg>>,
    nonce: String,
) -> CmdResult<()> {
    let (place, session_id) = place_of(&state, &channel_id)?;
    let uploads = take(&transfers, files.unwrap_or_default())?;
    let names: Vec<String> = uploads.iter().map(|f| f.name.clone()).collect();
    let target = Target {
        application_id: &application_id,
        channel_id: &channel_id,
        guild_id: guild_id(&place),
        session_id: session_id.as_deref(),
        nonce: &nonce,
    };
    let payload = interactions::command_payload(&target, interactions::APPLICATION_COMMAND, &command, &options, target_id.as_deref(), &names)
        .map_err(err)?;
    state.http.create_interaction(&payload, &uploads).await.map_err(err)
}

/// Vorschläge für die Option, die gerade getippt wird (`focused`).
#[tauri::command]
pub async fn command_autocomplete(
    state: State<'_, AppState>,
    channel_id: String,
    application_id: String,
    command: Value,
    options: Value,
    nonce: String,
) -> CmdResult<()> {
    let (place, session_id) = place_of(&state, &channel_id)?;
    let target = Target {
        application_id: &application_id,
        channel_id: &channel_id,
        guild_id: guild_id(&place),
        session_id: session_id.as_deref(),
        nonce: &nonce,
    };
    let payload = interactions::command_payload(&target, interactions::AUTOCOMPLETE, &command, &options, None, &[]).map_err(err)?;
    state.http.create_interaction(&payload, &[]).await.map_err(err)
}

/// Knopf gedrückt oder Auswahl in einem Menü einer Nachricht getroffen.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn click_component(
    state: State<'_, AppState>,
    channel_id: String,
    message_id: String,
    message_flags: u64,
    application_id: String,
    component_type: u8,
    custom_id: String,
    values: Option<Vec<String>>,
    nonce: String,
) -> CmdResult<()> {
    let (place, session_id) = place_of(&state, &channel_id)?;
    let target = Target {
        application_id: &application_id,
        channel_id: &channel_id,
        guild_id: guild_id(&place),
        session_id: session_id.as_deref(),
        nonce: &nonce,
    };
    let payload = interactions::component_payload(
        &target,
        &message_id,
        message_flags,
        component_type,
        &custom_id,
        &values.unwrap_or_default(),
    )
    .map_err(err)?;
    state.http.create_interaction(&payload, &[]).await.map_err(err)
}

/// Formular einer App absenden.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn submit_modal(
    state: State<'_, AppState>,
    transfers: State<'_, Files>,
    channel_id: String,
    application_id: String,
    modal_id: String,
    custom_id: String,
    components: Value,
    files: Option<Vec<FileArg>>,
    nonce: String,
) -> CmdResult<()> {
    let (place, session_id) = place_of(&state, &channel_id)?;
    let uploads = take(&transfers, files.unwrap_or_default())?;
    let names: Vec<String> = uploads.iter().map(|f| f.name.clone()).collect();
    let target = Target {
        application_id: &application_id,
        channel_id: &channel_id,
        guild_id: guild_id(&place),
        session_id: session_id.as_deref(),
        nonce: &nonce,
    };
    let payload = interactions::modal_payload(&target, &modal_id, &custom_id, &components, &names).map_err(err)?;
    state.http.create_interaction(&payload, &uploads).await.map_err(err)
}
