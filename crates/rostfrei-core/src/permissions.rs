//! Berechnung der Kanalberechtigungen (welche Kanäle sichtbar sind und wo man
//! schreiben darf) – nach dem offiziell dokumentierten Algorithmus.

pub const CREATE_INSTANT_INVITE: u64 = 1 << 0;
pub const KICK_MEMBERS: u64 = 1 << 1;
pub const BAN_MEMBERS: u64 = 1 << 2;
pub const ADMINISTRATOR: u64 = 1 << 3;
pub const MANAGE_CHANNELS: u64 = 1 << 4;
pub const MANAGE_GUILD: u64 = 1 << 5;
pub const ADD_REACTIONS: u64 = 1 << 6;
pub const VIEW_AUDIT_LOG: u64 = 1 << 7;
pub const PRIORITY_SPEAKER: u64 = 1 << 8;
/// Kamera und Bildschirm übertragen
pub const STREAM: u64 = 1 << 9;
pub const VIEW_CHANNEL: u64 = 1 << 10;
pub const SEND_MESSAGES: u64 = 1 << 11;
pub const MANAGE_MESSAGES: u64 = 1 << 13;
pub const ATTACH_FILES: u64 = 1 << 15;
pub const READ_MESSAGE_HISTORY: u64 = 1 << 16;
pub const MENTION_EVERYONE: u64 = 1 << 17;
pub const CONNECT: u64 = 1 << 20;
pub const SPEAK: u64 = 1 << 21;
pub const MUTE_MEMBERS: u64 = 1 << 22;
pub const DEAFEN_MEMBERS: u64 = 1 << 23;
pub const MOVE_MEMBERS: u64 = 1 << 24;
pub const USE_VAD: u64 = 1 << 25;
pub const CHANGE_NICKNAME: u64 = 1 << 26;
pub const MANAGE_NICKNAMES: u64 = 1 << 27;
pub const MANAGE_ROLES: u64 = 1 << 28;
pub const MANAGE_WEBHOOKS: u64 = 1 << 29;
pub const MANAGE_EXPRESSIONS: u64 = 1 << 30;
pub const USE_APPLICATION_COMMANDS: u64 = 1 << 31;
pub const REQUEST_TO_SPEAK: u64 = 1 << 32;
pub const MANAGE_EVENTS: u64 = 1 << 33;
pub const MANAGE_THREADS: u64 = 1 << 34;
pub const CREATE_PUBLIC_THREADS: u64 = 1 << 35;
pub const USE_EXTERNAL_STICKERS: u64 = 1 << 37;
pub const SEND_MESSAGES_IN_THREADS: u64 = 1 << 38;
pub const MODERATE_MEMBERS: u64 = 1 << 40;
pub const USE_SOUNDBOARD: u64 = 1 << 42;
pub const CREATE_EXPRESSIONS: u64 = 1 << 43;
pub const CREATE_EVENTS: u64 = 1 << 44;
pub const SEND_VOICE_MESSAGES: u64 = 1 << 46;
pub const SET_VOICE_CHANNEL_STATUS: u64 = 1 << 48;
/// Seit 2025 eigenes Recht zum Anheften (vorher Teil von MANAGE_MESSAGES).
pub const SEND_POLLS: u64 = 1 << 49;
pub const PIN_MESSAGES: u64 = 1 << 51;
pub const ALL: u64 = u64::MAX;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Overwrite {
    pub id: String,
    /// 0 = Rolle, 1 = Mitglied
    pub kind: u8,
    pub allow: u64,
    pub deny: u64,
}

/// Grundrechte eines Mitglieds auf Server-Ebene.
pub fn base_permissions(
    is_owner: bool,
    everyone: u64,
    role_permissions: impl IntoIterator<Item = u64>,
) -> u64 {
    if is_owner {
        return ALL;
    }
    let perms = role_permissions
        .into_iter()
        .fold(everyone, |acc, p| acc | p);
    if perms & ADMINISTRATOR != 0 {
        ALL
    } else {
        perms
    }
}

/// Wendet die Kanal-Überschreibungen auf die Grundrechte an.
pub fn apply_overwrites(
    base: u64,
    guild_id: &str,
    user_id: &str,
    member_roles: &[String],
    overwrites: &[Overwrite],
) -> u64 {
    if base & ADMINISTRATOR != 0 {
        return ALL;
    }
    let mut perms = base;

    if let Some(ow) = overwrites.iter().find(|o| o.kind == 0 && o.id == guild_id) {
        perms &= !ow.deny;
        perms |= ow.allow;
    }

    let (mut allow, mut deny) = (0u64, 0u64);
    for ow in overwrites
        .iter()
        .filter(|o| o.kind == 0 && member_roles.contains(&o.id))
    {
        allow |= ow.allow;
        deny |= ow.deny;
    }
    perms &= !deny;
    perms |= allow;

    if let Some(ow) = overwrites.iter().find(|o| o.kind == 1 && o.id == user_id) {
        perms &= !ow.deny;
        perms |= ow.allow;
    }
    perms
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ow(id: &str, kind: u8, allow: u64, deny: u64) -> Overwrite {
        Overwrite {
            id: id.into(),
            kind,
            allow,
            deny,
        }
    }

    #[test]
    fn owner_and_admin_see_everything() {
        assert_eq!(base_permissions(true, 0, []), ALL);
        assert_eq!(base_permissions(false, 0, [ADMINISTRATOR]), ALL);
    }

    #[test]
    fn hidden_channel_with_role_exception() {
        let base = base_permissions(false, VIEW_CHANNEL | SEND_MESSAGES, []);
        let ows = vec![ow("g", 0, 0, VIEW_CHANNEL), ow("mods", 0, VIEW_CHANNEL, 0)];
        let normal = apply_overwrites(base, "g", "u", &[], &ows);
        assert_eq!(normal & VIEW_CHANNEL, 0);
        let moderator = apply_overwrites(base, "g", "u", &["mods".into()], &ows);
        assert_ne!(moderator & VIEW_CHANNEL, 0);
    }

    #[test]
    fn member_overwrite_wins() {
        let base = base_permissions(false, VIEW_CHANNEL | SEND_MESSAGES, []);
        let ows = vec![ow("r", 0, SEND_MESSAGES, 0), ow("u", 1, 0, SEND_MESSAGES)];
        let p = apply_overwrites(base, "g", "u", &["r".into()], &ows);
        assert_eq!(p & SEND_MESSAGES, 0);
        assert_ne!(p & VIEW_CHANNEL, 0);
    }
}
