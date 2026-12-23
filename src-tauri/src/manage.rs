//! Befehle für Einladungen, Benachrichtigungen, Erwähnungen, Gruppen,
//! Profil, Server-Ordner, Weiterleiten, Sticker, Moderation und
//! Kanal-/Server-Einstellungen.

use rostfrei_core::catalog;
use rostfrei_core::i18n::tr;
use rostfrei_core::manage::{self, BanView, FolderEdit, InviteView, NotifyChange, ProfileChange};
use rostfrei_core::session::{AdminView, MemberDisplay, ModerationView, NotifyView, Sticker, StickerSet};
use rostfrei_core::snowflake;
use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, State};

use crate::events::{emit, handle_changes, request_members};
use crate::state::{lock, AppState};

type CmdResult<T> = Result<T, String>;

fn err(e: impl ToString) -> String {
    e.to_string()
}

fn snapshot(app: &AppHandle, state: &AppState) {
    if let Some(s) = lock(&state.session).as_ref().map(|s| s.snapshot()) {
        emit(app, "rf:snapshot", s);
    }
}

// ------------------------------------------------------------ Einladungen

/// Einladung aus Link oder Code ansehen.
#[tauri::command]
pub async fn get_invite(state: State<'_, AppState>, code: String) -> CmdResult<InviteView> {
    let code = manage::parse_invite(&code).ok_or_else(|| tr("core.error.badInvite"))?;
    let v = state.http.invite(&code).await.map_err(err)?;
    let mut view = InviteView::from_value(&v).ok_or_else(|| tr("core.error.badInvite"))?;
    if let Some(s) = lock(&state.session).as_ref() {
        view.joined = match view.kind {
            // Gruppe: schon drin? Freund: schon befreundet (oder man selbst)?
            1 => view.channel_id.as_deref().is_some_and(|c| s.has_private_channel(c)),
            2 => view.inviter_id.as_deref().is_some_and(|u| {
                u == s.me.id || s.relationship_kind(u) == Some(rostfrei_core::social::FRIEND)
            }),
            _ => view.guild_id.as_ref().is_some_and(|gid| s.guild_ids().contains(gid)),
        };
    }
    Ok(view)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Joined {
    guild_id: Option<String>,
    channel_id: Option<String>,
    /// Der Server verlangt, zuerst seine Regeln zu bestätigen
    verification: bool,
    /// 0 = Server, 1 = Gruppe, 2 = Freundschaftseinladung
    kind: u8,
}

#[tauri::command]
pub async fn join_invite(app: AppHandle, state: State<'_, AppState>, code: String) -> CmdResult<Joined> {
    let code = manage::parse_invite(&code).ok_or_else(|| tr("core.error.badInvite"))?;
    let v = state.http.accept_invite(&code).await.map_err(err)?;
    let kind = v["type"].as_u64().unwrap_or(0).min(2) as u8;
    // Gruppe: sofort in die Liste (CHANNEL_CREATE kommt etwas später)
    if kind == 1 && v["channel"].is_object() {
        let added = lock(&state.session).as_mut().and_then(|s| s.add_private_channel(&v["channel"]));
        if added.is_some() {
            snapshot(&app, &state);
        }
    }
    Ok(Joined {
        guild_id: v["guild"]["id"].as_str().or_else(|| v["guild_id"].as_str()).map(str::to_string),
        channel_id: v["channel"]["id"].as_str().map(str::to_string),
        verification: v["show_verification_form"].as_bool().unwrap_or(false),
        kind,
    })
}

/// Neue Einladung; mit `guild_id` sucht Rostfrei einen passenden Kanal.
#[tauri::command]
pub async fn create_invite(
    state: State<'_, AppState>,
    guild_id: String,
    channel_id: Option<String>,
    max_age: u32,
    max_uses: u32,
) -> CmdResult<String> {
    let body = manage::invite_body(max_age, max_uses).map_err(err)?;
    let channel = lock(&state.session)
        .as_ref()
        .and_then(|s| s.invite_channel(&guild_id, channel_id.as_deref()))
        .ok_or_else(|| tr("core.error.noInvitePermission"))?;
    let v = state.http.create_invite(&channel, &body).await.map_err(err)?;
    v["code"].as_str().map(|c| format!("https://discord.gg/{c}")).ok_or_else(|| tr("core.error.badInvite"))
}

#[tauri::command]
pub async fn leave_guild(state: State<'_, AppState>, guild_id: String) -> CmdResult<()> {
    let owner = lock(&state.session)
        .as_ref()
        .map(|s| s.snapshot().guilds.iter().any(|g| g.id == guild_id && g.owner))
        .unwrap_or(false);
    if owner {
        return Err(tr("core.error.ownerMustTransfer"));
    }
    // Die Leiste aktualisiert sich über GUILD_DELETE
    state.http.leave_guild(&guild_id).await.map_err(err)
}

// ------------------------------------------------------- Benachrichtigungen

/// `guild_id` = Server-ID oder `@me` (Direktnachrichten).
#[tauri::command]
pub fn get_notify(state: State<'_, AppState>, guild_id: String) -> Option<NotifyView> {
    lock(&state.session).as_ref().map(|s| s.notify_view(&guild_id))
}

#[tauri::command]
pub async fn set_notify(app: AppHandle, state: State<'_, AppState>, guild_id: String, change: NotifyChange) -> CmdResult<NotifyView> {
    let body = change.body().map_err(err)?;
    save_settings(&app, &state, &guild_id, &body).await
}

/// Kanal oder Unterhaltung oben anheften; gilt wie in Discords App auf allen Geräten.
#[tauri::command]
pub async fn set_favorite(app: AppHandle, state: State<'_, AppState>, guild_id: String, channel_id: String, on: bool) -> CmdResult<()> {
    if !rostfrei_core::snowflake::is_valid(&channel_id) {
        return Err(tr("core.error.badInput"));
    }
    let body = lock(&state.session).as_ref().map(|s| s.favorite_body(&guild_id, &channel_id, on));
    let body = body.ok_or_else(|| tr("core.error.unauthorized"))?;
    save_settings(&app, &state, &guild_id, &body).await.map(|_| ())
}

async fn save_settings(app: &AppHandle, state: &AppState, guild_id: &str, body: &Value) -> CmdResult<NotifyView> {
    let target = (guild_id != "@me").then_some(guild_id);
    let v = state.http.guild_settings(target, body).await.map_err(err)?;
    let (changes, view) = {
        let mut guard = lock(&state.session);
        let session = guard.as_mut().ok_or_else(|| tr("core.error.unauthorized"))?;
        let changes = if v.is_object() { session.apply_notify_settings(&v) } else { Vec::new() };
        (changes, session.notify_view(guild_id))
    };
    handle_changes(app, changes);
    Ok(view)
}

/// Server (mit `guild_id`) oder einen Kanal samt Threads als gelesen markieren.
#[tauri::command]
pub async fn mark_read(app: AppHandle, state: State<'_, AppState>, guild_id: Option<String>, channel_id: Option<String>) -> CmdResult<()> {
    let targets = lock(&state.session)
        .as_ref()
        .map(|s| s.ack_targets(guild_id.as_deref(), channel_id.as_deref()))
        .unwrap_or_default();
    if targets.is_empty() {
        return Ok(());
    }
    state.http.ack_bulk(&targets).await.map_err(err)?;
    let changes = lock(&state.session).as_mut().map(|s| s.mark_all_read(&targets)).unwrap_or_default();
    handle_changes(&app, changes);
    Ok(())
}

// ------------------------------------------------------------ Erwähnungen

#[tauri::command]
pub async fn get_mentions(
    app: AppHandle,
    state: State<'_, AppState>,
    before: Option<String>,
    guild_id: Option<String>,
    roles: bool,
    everyone: bool,
) -> CmdResult<Vec<Value>> {
    let mut list = state
        .http
        .mentions(before.as_deref(), guild_id.as_deref(), roles, everyone)
        .await
        .map_err(err)?;
    crate::features::decorate_messages(&app, &mut list);
    Ok(list)
}

#[tauri::command]
pub async fn delete_mention(state: State<'_, AppState>, message_id: String) -> CmdResult<()> {
    state.http.delete_mention(&message_id).await.map_err(err)
}

// ------------------------------------------------- Freunde und Gruppen

#[tauri::command]
pub async fn block_user(state: State<'_, AppState>, user_id: String) -> CmdResult<()> {
    state.http.block_user(&user_id).await.map_err(err)
}

#[tauri::command]
pub async fn set_friend_nickname(state: State<'_, AppState>, user_id: String, nickname: String) -> CmdResult<()> {
    let nick = manage::clean_text(&nickname, 32, || tr("core.error.nickTooLong")).map_err(err)?;
    state.http.set_friend_nickname(&user_id, nick.as_deref()).await.map_err(err)
}

/// Neue Gruppe; liefert die Kanal-ID.
#[tauri::command]
pub async fn create_group(app: AppHandle, state: State<'_, AppState>, user_ids: Vec<String>) -> CmdResult<String> {
    let body = manage::group_body(&user_ids).map_err(err)?;
    let channel = state.http.create_group(&body).await.map_err(err)?;
    let id = lock(&state.session)
        .as_mut()
        .and_then(|s| s.add_private_channel(&channel))
        .ok_or_else(|| tr("core.error.unknownChannel"))?;
    snapshot(&app, &state);
    Ok(id)
}

#[tauri::command]
pub async fn rename_group(state: State<'_, AppState>, channel_id: String, name: String) -> CmdResult<()> {
    let name = manage::clean_text(&name, 100, || tr("core.error.groupName")).map_err(err)?;
    state.http.modify_channel(&channel_id, &json!({ "name": name }), None).await.map(|_| ()).map_err(err)
}

#[tauri::command]
pub async fn add_group_member(state: State<'_, AppState>, channel_id: String, user_id: String) -> CmdResult<()> {
    state.http.add_group_member(&channel_id, &user_id).await.map_err(err)
}

#[tauri::command]
pub async fn remove_group_member(state: State<'_, AppState>, channel_id: String, user_id: String) -> CmdResult<()> {
    if !lock(&state.session).as_ref().is_some_and(|s| s.is_group_owner(&channel_id)) {
        return Err(tr("core.error.notGroupOwner"));
    }
    state.http.remove_group_member(&channel_id, &user_id).await.map_err(err)
}

/// Direktnachricht schließen oder Gruppe verlassen.
#[tauri::command]
pub async fn close_dm(state: State<'_, AppState>, channel_id: String) -> CmdResult<()> {
    if !matches!(lock(&state.session).as_ref().and_then(|s| s.channel_kind(&channel_id)), Some(1 | 3)) {
        return Err(tr("core.error.unknownChannel"));
    }
    state.http.close_channel(&channel_id).await.map_err(err)
}

// ------------------------------------------------------ Nachrichtenanfragen

fn is_request(state: &AppState, channel_id: &str) -> bool {
    lock(&state.session).as_ref().is_some_and(|s| s.is_message_request(channel_id))
}

#[tauri::command]
pub async fn accept_message_request(app: AppHandle, state: State<'_, AppState>, channel_id: String) -> CmdResult<()> {
    if !is_request(&state, &channel_id) {
        return Err(tr("core.error.unknownChannel"));
    }
    state.http.accept_message_request(&channel_id).await.map_err(err)?;
    if lock(&state.session).as_mut().is_some_and(|s| s.accept_request(&channel_id)) {
        snapshot(&app, &state);
    }
    Ok(())
}

/// Ablehnen: Die Unterhaltung verschwindet; die Person erfährt es nicht.
#[tauri::command]
pub async fn reject_message_request(app: AppHandle, state: State<'_, AppState>, channel_id: String) -> CmdResult<()> {
    if !is_request(&state, &channel_id) {
        return Err(tr("core.error.unknownChannel"));
    }
    state.http.reject_message_request(&channel_id).await.map_err(err)?;
    if lock(&state.session).as_mut().is_some_and(|s| s.remove_private_channel(&channel_id)) {
        snapshot(&app, &state);
    }
    Ok(())
}

// ------------------------------------------------- Serverregeln (Prüfung)

#[derive(Serialize)]
pub struct VerificationInfo {
    #[serde(flatten)]
    form: manage::VerificationForm,
    /// Rostfrei kann alle Pflichtfelder ausfüllen
    supported: bool,
    guild_name: Option<String>,
}

#[tauri::command]
pub async fn get_member_verification(
    state: State<'_, AppState>,
    guild_id: String,
    invite_code: Option<String>,
) -> CmdResult<VerificationInfo> {
    let code = invite_code.as_deref().and_then(manage::parse_invite);
    let v = state.http.member_verification(&guild_id, code.as_deref()).await.map_err(err)?;
    let form = manage::verification_form(&v);
    let guild_name = lock(&state.session).as_ref().and_then(|s| s.guild_name(&guild_id));
    Ok(VerificationInfo { supported: manage::verification_supported(&form), form, guild_name })
}

/// Formular abschicken. `answers` in der Reihenfolge der Felder: Regeln `true`,
/// Text als Zeichenkette, Auswahl als Index. Liefert `true`, wenn man sofort
/// drin ist, `false`, wenn die Moderation die Anfrage noch prüft.
#[tauri::command]
pub async fn submit_member_verification(
    app: AppHandle,
    state: State<'_, AppState>,
    guild_id: String,
    answers: Vec<Value>,
    invite_code: Option<String>,
) -> CmdResult<bool> {
    let code = invite_code.as_deref().and_then(manage::parse_invite);
    // Aktuelle Fassung holen: Discord lehnt veraltete Formulare ab
    let form = state.http.member_verification(&guild_id, code.as_deref()).await.map_err(err)?;
    let body = manage::verification_body(&form, &answers).map_err(err)?;
    let res = state.http.submit_member_verification(&guild_id, &body).await.map_err(err)?;
    let approved = res["application_status"].as_str().is_none_or(|s| s == "APPROVED");
    if approved && lock(&state.session).as_mut().is_some_and(|s| s.clear_pending(&guild_id)) {
        snapshot(&app, &state);
        handle_changes(&app, vec![rostfrei_core::session::Change::Channels(guild_id)]);
    }
    Ok(approved)
}

// -------------------------------------------------------------- Notizen

#[tauri::command]
pub async fn get_note(state: State<'_, AppState>, user_id: String) -> CmdResult<Option<String>> {
    state.http.note(&user_id).await.map_err(err)
}

#[tauri::command]
pub async fn set_note(state: State<'_, AppState>, user_id: String, note: String) -> CmdResult<Option<String>> {
    let note = manage::clean_note(&note).map_err(err)?;
    state.http.set_note(&user_id, note.as_deref()).await.map_err(err)?;
    Ok(note)
}

// ------------------------------------------------------------------ Profil

#[tauri::command]
pub async fn update_profile(state: State<'_, AppState>, change: ProfileChange) -> CmdResult<()> {
    let (user, profile) = change.bodies().map_err(err)?;
    if let Some(u) = user {
        state.http.modify_me(&u).await.map_err(err)?;
    }
    if let Some(p) = profile {
        state.http.modify_profile(&p).await.map_err(err)?;
    }
    Ok(())
}

/// Eigener Spitzname auf einem Server (leer entfernt ihn).
#[tauri::command]
pub async fn set_guild_nick(app: AppHandle, state: State<'_, AppState>, guild_id: String, nick: String) -> CmdResult<()> {
    let body = manage::nick_body(&nick).map_err(err)?;
    let v = state.http.set_own_nick(&guild_id, &body).await.map_err(err)?;
    if v.is_object() {
        let changes = lock(&state.session).as_mut().map(|s| {
            let mut m = v.clone();
            m["guild_id"] = json!(guild_id);
            m["user_id"] = json!(s.me.id);
            s.apply("GUILD_MEMBER_UPDATE", &m)
        });
        handle_changes(&app, changes.unwrap_or_default());
    }
    Ok(())
}

// ------------------------------------------------------------ Server-Ordner

#[tauri::command]
pub async fn save_folders(app: AppHandle, state: State<'_, AppState>, folders: Vec<FolderEdit>) -> CmdResult<()> {
    let known = lock(&state.session).as_ref().map(|s| s.guild_ids()).unwrap_or_default();
    let body = manage::folders_body(&folders, &known).map_err(err)?;
    state.http.set_folders(&body).await.map_err(err)?;
    if let Some(s) = lock(&state.session).as_mut() {
        s.apply_folders(&body);
    }
    snapshot(&app, &state);
    Ok(())
}

// -------------------------------------------------- Weiterleiten, Sticker

/// Leitet eine Nachricht an bis zu fünf Kanäle weiter, optional mit Kommentar.
#[tauri::command]
pub async fn forward_message(
    state: State<'_, AppState>,
    channel_id: String,
    message_id: String,
    targets: Vec<String>,
    comment: Option<String>,
) -> CmdResult<u32> {
    if targets.is_empty() || targets.len() > 5 {
        return Err(tr("core.error.badInput"));
    }
    let comment = match comment {
        Some(c) => manage::clean_text(&c, 2000, || tr("core.error.messageTooLong")).map_err(err)?,
        None => None,
    };
    let guild_id = lock(&state.session).as_ref().and_then(|s| s.guild_of_channel(&channel_id));
    let mut sent = 0;
    for target in &targets {
        state
            .http
            .forward_message(target, &channel_id, &message_id, guild_id.as_deref())
            .await
            .map_err(err)?;
        if let Some(c) = &comment {
            let msg = rostfrei_core::OutgoingMessage { content: c.clone(), ..Default::default() };
            state.http.send_message(target, msg).await.map_err(err)?;
        }
        sent += 1;
    }
    Ok(sent)
}

#[derive(Serialize)]
pub struct StickerPack {
    id: String,
    name: String,
    stickers: Vec<Sticker>,
}

#[derive(Serialize)]
pub struct Stickers {
    premium: bool,
    guilds: Vec<StickerSet>,
}

/// Sticker der Server für einen Kanal (eigener Server zuerst).
#[tauri::command]
pub fn get_stickers(state: State<'_, AppState>, channel_id: String) -> Stickers {
    let guard = lock(&state.session);
    match guard.as_ref() {
        Some(s) => Stickers { premium: s.premium(), guilds: s.sticker_sets(&channel_id) },
        None => Stickers { premium: false, guilds: Vec::new() },
    }
}

/// Discords Standard-Sticker.
#[tauri::command]
pub async fn sticker_packs(state: State<'_, AppState>) -> CmdResult<Vec<StickerPack>> {
    let v = state.http.sticker_packs().await.map_err(err)?;
    Ok(v["sticker_packs"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| {
            Some(StickerPack {
                id: p["id"].as_str()?.to_string(),
                name: p["name"].as_str().unwrap_or_default().to_string(),
                stickers: Sticker::list(&p["stickers"]),
            })
        })
        .filter(|p| !p.stickers.is_empty())
        .collect())
}

// --------------------------------------------------------------- Moderation

/// Was man bei einem Mitglied darf; lädt das Mitglied bei Bedarf.
#[tauri::command]
pub async fn get_moderation(state: State<'_, AppState>, guild_id: String, user_id: String) -> CmdResult<ModerationView> {
    let known = lock(&state.session).as_ref().is_some_and(|s| s.is_member_known(&guild_id, &user_id));
    if !known {
        if let Ok(v) = state.http.user_profile(&user_id, Some(&guild_id)).await {
            if let Some(s) = lock(&state.session).as_mut() {
                s.store_guild_member(&guild_id, &user_id, &v["guild_member"]);
            }
        }
    }
    Ok(lock(&state.session).as_ref().map(|s| s.moderation_view(&guild_id, &user_id)).unwrap_or_default())
}

fn check_moderation(state: &AppState, guild_id: &str, user_id: &str, allowed: impl Fn(&ModerationView) -> bool) -> CmdResult<()> {
    let view = lock(&state.session).as_ref().map(|s| s.moderation_view(guild_id, user_id)).unwrap_or_default();
    if allowed(&view) {
        Ok(())
    } else {
        Err(tr("core.error.missingPermission"))
    }
}

#[tauri::command]
pub async fn kick_member(state: State<'_, AppState>, guild_id: String, user_id: String, reason: Option<String>) -> CmdResult<()> {
    check_moderation(&state, &guild_id, &user_id, |v| v.kick)?;
    let reason = manage::audit_reason(reason.as_deref()).map_err(err)?;
    state.http.kick(&guild_id, &user_id, reason.as_deref()).await.map_err(err)
}

#[tauri::command]
pub async fn ban_member(
    state: State<'_, AppState>,
    guild_id: String,
    user_id: String,
    delete_seconds: u64,
    reason: Option<String>,
) -> CmdResult<()> {
    check_moderation(&state, &guild_id, &user_id, |v| v.ban)?;
    let body = manage::ban_body(delete_seconds).map_err(err)?;
    let reason = manage::audit_reason(reason.as_deref()).map_err(err)?;
    state.http.ban(&guild_id, &user_id, &body, reason.as_deref()).await.map_err(err)
}

/// Gebannte Nutzer eines Servers.
#[tauri::command]
pub async fn get_bans(state: State<'_, AppState>, guild_id: String) -> CmdResult<Vec<BanView>> {
    let allowed = lock(&state.session).as_ref().is_some_and(|s| s.can_in_guild(&guild_id).ban);
    if !allowed {
        return Err(tr("core.error.missingPermission"));
    }
    let v = state.http.bans(&guild_id).await.map_err(err)?;
    Ok(manage::ban_views(&v))
}

#[tauri::command]
pub async fn unban_member(state: State<'_, AppState>, guild_id: String, user_id: String, reason: Option<String>) -> CmdResult<()> {
    let allowed = lock(&state.session).as_ref().is_some_and(|s| s.can_in_guild(&guild_id).ban);
    if !allowed {
        return Err(tr("core.error.missingPermission"));
    }
    let reason = manage::audit_reason(reason.as_deref()).map_err(err)?;
    state.http.unban(&guild_id, &user_id, reason.as_deref()).await.map_err(err)
}

/// Timeout setzen (`seconds`) oder aufheben (`None`).
#[tauri::command]
pub async fn timeout_member(
    app: AppHandle,
    state: State<'_, AppState>,
    guild_id: String,
    user_id: String,
    seconds: Option<u64>,
    reason: Option<String>,
) -> CmdResult<()> {
    check_moderation(&state, &guild_id, &user_id, |v| v.timeout)?;
    let body = manage::timeout_body(seconds).map_err(err)?;
    let reason = manage::audit_reason(reason.as_deref()).map_err(err)?;
    let v = state.http.modify_member(&guild_id, &user_id, &body, reason.as_deref()).await.map_err(err)?;
    store_member_update(&app, &state, &guild_id, &user_id, v);
    Ok(())
}

#[tauri::command]
pub async fn set_member_nick(app: AppHandle, state: State<'_, AppState>, guild_id: String, user_id: String, nick: String) -> CmdResult<()> {
    check_moderation(&state, &guild_id, &user_id, |v| v.nick)?;
    let body = manage::nick_body(&nick).map_err(err)?;
    let is_me = lock(&state.session).as_ref().is_some_and(|s| s.me.id == user_id);
    let v = if is_me {
        state.http.set_own_nick(&guild_id, &body).await
    } else {
        state.http.modify_member(&guild_id, &user_id, &body, None).await
    }
    .map_err(err)?;
    store_member_update(&app, &state, &guild_id, &user_id, v);
    Ok(())
}

#[tauri::command]
pub async fn set_member_role(
    app: AppHandle,
    state: State<'_, AppState>,
    guild_id: String,
    user_id: String,
    role_id: String,
    add: bool,
) -> CmdResult<()> {
    let editable = lock(&state.session)
        .as_ref()
        .map(|s| s.moderation_view(&guild_id, &user_id))
        .is_some_and(|v| v.role_list.iter().any(|r| r.id == role_id && r.editable));
    if !editable {
        return Err(tr("core.error.missingPermission"));
    }
    state.http.set_member_role(&guild_id, &user_id, &role_id, add).await.map_err(err)?;
    let changes = lock(&state.session).as_mut().map(|s| {
        s.set_member_role(&guild_id, &user_id, &role_id, add);
        let mut c = Vec::new();
        if let Some(md) = s.member_display(&guild_id, &user_id) {
            c.push(rostfrei_core::session::Change::Members { guild_id: guild_id.clone(), members: vec![md] });
        }
        if s.me.id == user_id {
            c.push(rostfrei_core::session::Change::Structure);
            c.push(rostfrei_core::session::Change::Channels(guild_id.clone()));
        }
        c
    });
    handle_changes(&app, changes.unwrap_or_default());
    Ok(())
}

fn store_member_update(app: &AppHandle, state: &AppState, guild_id: &str, user_id: &str, v: Value) {
    if !v.is_object() {
        return;
    }
    let changes = lock(&state.session).as_mut().map(|s| {
        let mut m = v;
        m["guild_id"] = json!(guild_id);
        m["user_id"] = json!(user_id);
        s.apply("GUILD_MEMBER_UPDATE", &m)
    });
    handle_changes(app, changes.unwrap_or_default());
}

// ------------------------------------------- Serververwaltung aus dem Katalog

#[tauri::command]
pub async fn delete_channel(state: State<'_, AppState>, channel_id: String) -> CmdResult<()> {
    state.http.delete_channel(&channel_id).await.map_err(err)
}

/// Rollen, Kanäle und Rechte eines Servers für die Verwaltung.
#[tauri::command]
pub fn admin_view(state: State<'_, AppState>, guild_id: String) -> CmdResult<AdminView> {
    lock(&state.session).as_ref().and_then(|s| s.admin_view(&guild_id)).ok_or_else(|| tr("core.guild.unavailable"))
}

/// Namen zu Mitgliedern. Unbekannte fragt Rostfrei bei Discord an; sie kommen als
/// `rf:members` nach.
#[tauri::command]
pub fn resolve_members(app: AppHandle, state: State<'_, AppState>, guild_id: String, user_ids: Vec<String>) -> Vec<MemberDisplay> {
    let (known, missing) = {
        let mut guard = lock(&state.session);
        let Some(session) = guard.as_mut() else { return Vec::new() };
        let mut known = Vec::new();
        let mut missing = Vec::new();
        for id in user_ids.into_iter().filter(|id| snowflake::is_valid(id)).take(200) {
            match session.member_display(&guild_id, &id) {
                Some(m) => known.push(m),
                None => missing.push(id),
            }
        }
        (known, session.take_member_requests(&guild_id, missing))
    };
    request_members(&app, &guild_id, &missing);
    known
}

/// Eine Anfrage aus dem Katalog (`rostfrei_core::catalog`). Änderungen am Server
/// kommen danach als Gateway-Ereignis und aktualisieren die Oberfläche.
#[tauri::command]
pub async fn request(app: AppHandle, state: State<'_, AppState>, name: String, args: catalog::Args) -> CmdResult<Value> {
    let call = catalog::call(&name, &args).map_err(err)?;
    let mut answer = state.http.call(&call).await.map_err(err)?;
    if call.new_token {
        // Der neue Token ersetzt den alten; die Oberfläche bekommt ihn nie zu sehen
        let token = answer.as_object_mut().and_then(|o| o.remove("token"));
        if let Some(token) = token.as_ref().and_then(Value::as_str) {
            crate::auth::replace_token(&app, token)?;
        }
    }
    Ok(answer)
}

/// Zweite Bestätigung für einen heiklen Schritt (`mfa:`-Fehler): Code oder Passwort.
#[tauri::command]
pub async fn confirm_mfa(state: State<'_, AppState>, ticket: String, kind: String, data: String) -> CmdResult<()> {
    state.http.confirm_mfa(&ticket, &kind, &data).await.map_err(err)
}

#[tauri::command]
pub async fn send_mfa_sms(state: State<'_, AppState>, ticket: String) -> CmdResult<Option<String>> {
    state.http.send_mfa_sms(&ticket).await.map_err(err)
}
