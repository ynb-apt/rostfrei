//! Befehle für die Freundesliste und die Mitgliederliste.

use std::sync::atomic::Ordering;

use rostfrei_core::i18n::tr;
use rostfrei_core::session::MemberListView;
use rostfrei_core::social::FriendView;
use tauri::State;

use crate::state::{lock, AppState};

type CmdResult<T> = Result<T, String>;

fn err(e: impl ToString) -> String {
    e.to_string()
}

// ---------------------------------------------------------------- Freunde

#[tauri::command]
pub fn get_friends(state: State<'_, AppState>) -> Vec<FriendView> {
    lock(&state.session).as_ref().map(|s| s.friends()).unwrap_or_default()
}

/// Nimmt eine Anfrage an. Die Liste aktualisiert sich über RELATIONSHIP_ADD.
#[tauri::command]
pub async fn accept_friend(state: State<'_, AppState>, user_id: String) -> CmdResult<()> {
    state.http.accept_friend(&user_id).await.map_err(err)
}

/// Freund entfernen, Anfrage ablehnen oder zurückziehen, Blockierung aufheben.
#[tauri::command]
pub async fn remove_friend(state: State<'_, AppState>, user_id: String) -> CmdResult<()> {
    state.http.remove_relationship(&user_id).await.map_err(err)
}

#[tauri::command]
pub async fn add_friend(state: State<'_, AppState>, username: String) -> CmdResult<()> {
    state.http.send_friend_request(&username).await.map_err(err)
}

// -------------------------------------------------------- Mitgliederliste

/// Bereiche à 100 Einträge ([0, 99], [100, 199] …); höchstens drei.
fn clean_ranges(ranges: &[[u32; 2]]) -> Vec<[u32; 2]> {
    let mut out: Vec<[u32; 2]> = ranges
        .iter()
        .filter(|[start, end]| start % 100 == 0 && *end == start + 99 && *start <= 200_000)
        .copied()
        .collect();
    out.sort_unstable();
    out.dedup();
    out.truncate(3);
    if out.is_empty() {
        out.push([0, 99]);
    }
    out
}

/// Öffnet die Mitgliederliste eines Kanals bzw. ändert die sichtbaren Bereiche.
/// Die Einträge kommen danach laufend als `rf:member_list`.
#[tauri::command]
pub fn open_member_list(
    state: State<'_, AppState>,
    guild_id: String,
    channel_id: String,
    ranges: Vec<[u32; 2]>,
) -> CmdResult<Option<MemberListView>> {
    let ranges = clean_ranges(&ranges);
    let (view, previous) = {
        let mut guard = lock(&state.session);
        let session = guard.as_mut().ok_or_else(|| tr("core.error.unauthorized"))?;
        // Liste eines anderen Servers offen: dort abmelden
        let previous = session
            .member_list_target()
            .filter(|(gid, _)| *gid != guild_id)
            .and_then(|_| session.close_member_list());
        if !session.open_member_list(&guild_id, &channel_id) {
            return Err(tr("core.error.noAccess"));
        }
        (session.member_list_view(), previous)
    };
    if state.subscriptions_ok.load(Ordering::SeqCst) {
        if let Some(gw) = lock(&state.gateway).as_ref() {
            if let Some(gid) = previous {
                gw.unsubscribe_member_list(&gid);
            }
            gw.subscribe_member_list(&guild_id, &channel_id, &ranges);
        }
    }
    Ok(view)
}

#[tauri::command]
pub fn close_member_list(state: State<'_, AppState>) {
    let guild = lock(&state.session).as_mut().and_then(|s| s.close_member_list());
    if let (Some(gid), true) = (guild, state.subscriptions_ok.load(Ordering::SeqCst)) {
        if let Some(gw) = lock(&state.gateway).as_ref() {
            gw.unsubscribe_member_list(&gid);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::clean_ranges;

    #[test]
    fn ranges_are_checked() {
        assert_eq!(clean_ranges(&[]), [[0, 99]]);
        assert_eq!(clean_ranges(&[[200, 299], [0, 99], [0, 99], [5, 104]]), [[0, 99], [200, 299]]);
        assert_eq!(clean_ranges(&[[0, 99], [100, 199], [200, 299], [300, 399]]).len(), 3);
        assert_eq!(clean_ranges(&[[0, 5000]]), [[0, 99]]);
    }
}
