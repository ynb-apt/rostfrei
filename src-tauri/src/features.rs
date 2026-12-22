//! Befehle für Suche, angeheftete Nachrichten, Profile, Direktnachrichten,
//! Emojis, Mitgliedersuche und Umfragen.

use std::collections::HashMap;

use rostfrei_core::http::{SearchFilters, SearchScope};
use rostfrei_core::i18n::tr;
use rostfrei_core::session::{EmojiSet, GuildRef, MemberDisplay, RoleView, User};
use rostfrei_core::social::ActivityView;
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, State};

use crate::events::{emit, request_members};
use crate::state::{lock, AppState};

type CmdResult<T> = Result<T, String>;

fn err(e: impl ToString) -> String {
    e.to_string()
}

/// Ergänzt Nachrichten um Anzeigedaten und fordert fehlende Mitglieder an –
/// auch für Nachrichten aus verschiedenen Kanälen (Suchergebnisse).
pub fn decorate_messages(app: &AppHandle, messages: &mut [Value]) {
    let state = app.state::<AppState>();
    let requests: Vec<(String, Vec<String>)> = {
        let mut guard = lock(&state.session);
        let Some(session) = guard.as_mut() else { return };
        let mut by_guild: HashMap<String, Vec<String>> = HashMap::new();
        for m in messages.iter_mut() {
            let missing = session.decorate_message(m);
            if let Some(guild) = m["channel_id"].as_str().and_then(|c| session.guild_of_channel(c)) {
                by_guild.entry(guild).or_default().extend(missing);
            }
        }
        by_guild
            .into_iter()
            .map(|(guild, mut ids)| {
                ids.sort();
                ids.dedup();
                let ids = session.take_member_requests(&guild, ids);
                (guild, ids)
            })
            .collect()
    };
    for (guild, ids) in requests {
        request_members(app, &guild, &ids);
    }
}

// ------------------------------------------------------------------ Suche

#[derive(Serialize)]
pub struct SearchResult {
    total: u64,
    messages: Vec<Value>,
    /// Discord baut den Suchindex noch auf: nach `retry_after` Sekunden erneut versuchen.
    indexing: bool,
    retry_after: f64,
}

#[tauri::command]
pub async fn search_messages(
    app: AppHandle,
    state: State<'_, AppState>,
    guild_id: Option<String>,
    channel_id: Option<String>,
    content: String,
    filters: Option<SearchFilters>,
    offset: u32,
) -> CmdResult<SearchResult> {
    let scope = match (guild_id.as_deref(), channel_id.as_deref()) {
        (Some(guild_id), channel_id) => SearchScope::Guild { guild_id, channel_id },
        (None, Some(channel)) => SearchScope::Channel(channel),
        (None, None) => return Err(tr("core.error.searchEmpty")),
    };
    // Altersbeschränkte Kanäle nur, wo man der Abfrage schon zugestimmt hat
    let adult = lock(&state.session).as_ref().is_some_and(|s| s.account.nsfw_allowed != Some(false));
    let agreed = guild_id.as_ref().is_some_and(|g| lock(&state.settings).nsfw_guilds.contains(g));
    let filters = SearchFilters { nsfw: adult && agreed, ..filters.unwrap_or_default() };
    let v = state
        .http
        .search(scope, &content, &filters, offset)
        .await
        .map_err(err)?;
    if v["code"].as_i64() == Some(110_000) || (v.get("messages").is_none() && v.get("retry_after").is_some()) {
        return Ok(SearchResult {
            total: 0,
            messages: Vec::new(),
            indexing: true,
            retry_after: v["retry_after"].as_f64().unwrap_or(2.0).clamp(1.0, 15.0),
        });
    }
    // Jeder Treffer kommt als Liste (früher mit Nachbarn), der Treffer hat `hit`.
    let mut messages: Vec<Value> = v["messages"]
        .as_array()
        .map(|groups| {
            groups
                .iter()
                .filter_map(|g| match g {
                    Value::Array(list) => list
                        .iter()
                        .find(|m| m["hit"].as_bool() == Some(true))
                        .or_else(|| list.first())
                        .cloned(),
                    Value::Object(_) => Some(g.clone()),
                    _ => None,
                })
                .collect()
        })
        .unwrap_or_default();
    decorate_messages(&app, &mut messages);
    Ok(SearchResult {
        total: v["total_results"].as_u64().unwrap_or(messages.len() as u64),
        messages,
        indexing: false,
        retry_after: 0.0,
    })
}

// ----------------------------------------------------------- Anheften

#[tauri::command]
pub async fn get_pins(app: AppHandle, state: State<'_, AppState>, channel_id: String) -> CmdResult<Vec<Value>> {
    let mut pins = state.http.pins(&channel_id).await.map_err(err)?;
    decorate_messages(&app, &mut pins);
    Ok(pins)
}

#[tauri::command]
pub async fn set_pinned(state: State<'_, AppState>, channel_id: String, message_id: String, pinned: bool) -> CmdResult<()> {
    state.http.set_pinned(&channel_id, &message_id, pinned).await.map_err(err)
}

// --------------------------------------------------------------- Profile

#[derive(Serialize, Default)]
pub struct ProfileView {
    id: String,
    username: String,
    global_name: Option<String>,
    avatar: Option<String>,
    banner: Option<String>,
    accent_color: Option<u32>,
    bot: bool,
    bio: Option<String>,
    pronouns: Option<String>,
    /// Name und Bild auf diesem Server
    nick: Option<String>,
    guild_avatar: Option<String>,
    color: Option<u32>,
    roles: Vec<RoleView>,
    /// Beitritt zu diesem Server
    joined_at: Option<String>,
    badges: Vec<Badge>,
    connections: Vec<Connection>,
    mutual_friends: Vec<User>,
    mutual_guilds: Vec<GuildRef>,
    /// Status, soweit bekannt
    status: Option<String>,
    activity: Option<ActivityView>,
    /// Profil konnte nicht geladen werden; nur bekannte Daten
    partial: bool,
}

#[derive(Serialize)]
pub struct Badge {
    description: String,
    icon: String,
}

/// Verbundenes Konto bei einem anderen Dienst
#[derive(Serialize)]
pub struct Connection {
    kind: String,
    id: String,
    name: String,
    verified: bool,
}

fn badges(v: &Value) -> Vec<Badge> {
    let of = |key: &str| v[key].as_array().cloned().unwrap_or_default();
    of("badges")
        .iter()
        .chain(&of("guild_badges"))
        .filter_map(|b| {
            let icon = b["icon"].as_str().filter(|i| i.len() <= 64 && i.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_'))?;
            Some(Badge { description: text(&b["description"])?, icon: icon.to_string() })
        })
        .collect()
}

fn connections(v: &Value) -> Vec<Connection> {
    v["connected_accounts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|c| {
            Some(Connection {
                kind: text(&c["type"])?,
                id: text(&c["id"]).unwrap_or_default(),
                name: text(&c["name"])?,
                verified: c["verified"].as_bool().unwrap_or(false),
            })
        })
        .collect()
}

fn text(v: &Value) -> Option<String> {
    v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(|s| s.chars().take(400).collect())
}

#[tauri::command]
pub async fn get_profile(
    state: State<'_, AppState>,
    user_id: String,
    guild_id: Option<String>,
) -> CmdResult<ProfileView> {
    let fetched = state.http.user_profile(&user_id, guild_id.as_deref()).await;
    let guard = lock(&state.session);
    let session = guard.as_ref().ok_or_else(|| tr("core.error.unauthorized"))?;
    let known = session.user(&user_id).cloned();
    let member = guild_id.as_deref().and_then(|g| session.member_display(g, &user_id));
    let v = match fetched {
        Ok(v) => v,
        Err(e) if known.is_some() => {
            log::info!("Profil nicht geladen: {e}");
            Value::Null
        }
        Err(e) => return Err(err(e)),
    };
    let user = &v["user"];
    let mut view = ProfileView {
        id: user_id.clone(),
        partial: v.is_null(),
        ..Default::default()
    };
    if let Some(u) = &known {
        view.username = u.username.clone();
        view.global_name = u.global_name.clone();
        view.avatar = u.avatar.clone();
        view.bot = u.bot;
    }
    if user.is_object() {
        view.username = text(&user["username"]).unwrap_or(view.username);
        view.global_name = text(&user["global_name"]).or(view.global_name);
        view.avatar = text(&user["avatar"]).or(view.avatar);
        view.bot = user["bot"].as_bool().unwrap_or(view.bot);
        view.banner = text(&user["banner"]);
        view.accent_color = user["accent_color"].as_u64().map(|c| c as u32);
    }
    let guild_profile = &v["guild_member_profile"];
    let profile = &v["user_profile"];
    view.bio = text(&guild_profile["bio"]).or_else(|| text(&profile["bio"])).or_else(|| text(&user["bio"]));
    view.pronouns = text(&guild_profile["pronouns"]).or_else(|| text(&profile["pronouns"]));
    if let Some(accent) = profile["accent_color"].as_u64() {
        view.accent_color = Some(accent as u32);
    }
    if let Some(g) = guild_id.as_deref() {
        let gm = &v["guild_member"];
        view.nick = text(&gm["nick"]).or_else(|| member.as_ref().map(|m| m.name.clone()).filter(|n| Some(n) != view.global_name.as_ref() && *n != view.username));
        view.guild_avatar = text(&gm["avatar"]).or_else(|| member.as_ref().and_then(|m| m.avatar.clone()));
        view.color = member.as_ref().and_then(|m| m.color);
        let role_ids: Vec<String> = gm["roles"]
            .as_array()
            .map(|a| a.iter().filter_map(|r| r.as_str().map(str::to_string)).collect())
            .unwrap_or_else(|| session.member_roles(g, &user_id));
        view.roles = session.role_views(g, &role_ids);
        view.joined_at = text(&gm["joined_at"]);
    }
    view.badges = badges(&v);
    view.connections = connections(&v);
    view.mutual_friends = v["mutual_friends"].as_array().into_iter().flatten().filter_map(User::from_value).collect();
    if let Some(p) = session.presence(&user_id) {
        view.status = Some(p.status.clone());
        view.activity = p.activity.clone();
    }
    let mutual: Vec<String> = v["mutual_guilds"]
        .as_array()
        .map(|a| a.iter().filter_map(|m| m["id"].as_str().map(str::to_string)).collect())
        .unwrap_or_default();
    view.mutual_guilds = session.guild_refs(&mutual);
    Ok(view)
}

/// Öffnet die Direktnachricht mit einem Nutzer und liefert die Kanal-ID.
#[tauri::command]
pub async fn open_dm(app: AppHandle, state: State<'_, AppState>, user_id: String) -> CmdResult<String> {
    if let Some(id) = lock(&state.session).as_ref().and_then(|s| s.dm_with(&user_id)) {
        return Ok(id);
    }
    let channel = state.http.open_dm(&user_id).await.map_err(err)?;
    let (id, snapshot) = {
        let mut guard = lock(&state.session);
        let session = guard.as_mut().ok_or_else(|| tr("core.error.unauthorized"))?;
        let id = session.add_private_channel(&channel).ok_or_else(|| tr("core.error.unknownChannel"))?;
        (id, session.snapshot())
    };
    emit(&app, "rf:snapshot", snapshot);
    Ok(id)
}

// ---------------------------------------------------------------- Emojis

#[derive(Serialize)]
pub struct Emojis {
    premium: bool,
    sets: Vec<EmojiSet>,
}

#[tauri::command]
pub fn get_emojis(state: State<'_, AppState>) -> Emojis {
    let guard = lock(&state.session);
    match guard.as_ref() {
        Some(s) => Emojis { premium: s.premium(), sets: s.emoji_sets() },
        None => Emojis { premium: false, sets: Vec::new() },
    }
}

/// Mitglieder für @-Erwähnungen: sofort die bekannten, weitere kommen per
/// `rf:members`, sobald Discord antwortet.
#[tauri::command]
pub fn search_members(state: State<'_, AppState>, guild_id: String, query: String) -> Vec<MemberDisplay> {
    let query: String = query.trim().chars().take(32).collect();
    let local = lock(&state.session)
        .as_ref()
        .map(|s| s.find_members(&guild_id, &query, 10))
        .unwrap_or_default();
    if !query.is_empty() && local.len() < 10 && rostfrei_core::snowflake::is_valid(&guild_id) {
        if let Some(gw) = lock(&state.gateway).as_ref() {
            gw.search_members(&guild_id, &query, 10);
        }
    }
    local
}

// --------------------------------------------------------------- Umfragen

#[tauri::command]
pub async fn vote_poll(
    state: State<'_, AppState>,
    channel_id: String,
    message_id: String,
    answer_ids: Vec<u32>,
) -> CmdResult<()> {
    state
        .http
        .poll_vote(&channel_id, &message_id, &answer_ids)
        .await
        .map_err(err)
}
