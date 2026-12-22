//! Alles, was die Serververwaltung über einen Server wissen muss: Rollen mit
//! Rechten, Kanäle mit Überschreibungen und die eigene Stellung.

use std::cmp::Reverse;
use std::collections::HashMap;

use serde::Serialize;
use serde_json::Value;

use super::{is_voice_kind, snowflake_of, Channel, Guild, Role, Session};
use crate::permissions;
use crate::util::id_field;

/// Rechte stehen als Text in den Ansichten: JavaScript kann 64-Bit-Zahlen nicht genau.
#[derive(Debug, Clone, Serialize)]
pub struct AdminView {
    /// Eigene Rechte auf Server-Ebene
    pub permissions: String,
    /// Höchste eigene Rollenposition; Rollen darunter darf man bearbeiten
    pub top: i64,
    pub owner: bool,
    pub owner_id: Option<String>,
    pub features: Vec<String>,
    pub premium_tier: u8,
    /// Höchste zuerst, @everyone zuletzt
    pub roles: Vec<AdminRole>,
    /// In der Reihenfolge der Kanalliste, Kategorien vor ihren Kanälen
    pub channels: Vec<AdminChannel>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AdminRole {
    pub id: String,
    pub name: String,
    pub color: u32,
    pub hoist: bool,
    pub mentionable: bool,
    pub managed: bool,
    pub position: i64,
    pub permissions: String,
    pub icon: Option<String>,
    pub unicode_emoji: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AdminChannel {
    pub id: String,
    pub name: String,
    pub kind: u8,
    pub parent_id: Option<String>,
    pub position: i64,
    pub overwrites: Vec<OverwriteView>,
    /// Eigene Rechte in diesem Kanal
    pub permissions: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct OverwriteView {
    pub id: String,
    /// 0 = Rolle, 1 = Mitglied
    pub kind: u8,
    pub allow: String,
    pub deny: String,
    /// Mitglied: Anzeigename, soweit bekannt
    pub name: Option<String>,
}

/// Ein geplantes oder laufendes Event (nur, was die Kanalliste braucht).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct EventState {
    pub live: bool,
}

const SCHEDULED: u64 = 1;
const ACTIVE: u64 = 2;

pub(super) fn events_of(guild: &Value) -> HashMap<String, EventState> {
    guild["guild_scheduled_events"].as_array().into_iter().flatten().filter_map(event_of).collect()
}

fn event_of(v: &Value) -> Option<(String, EventState)> {
    let status = v["status"].as_u64().unwrap_or(SCHEDULED);
    matches!(status, SCHEDULED | ACTIVE).then_some(())?;
    Some((id_field(v, "id")?, EventState { live: status == ACTIVE }))
}

impl Guild {
    pub(super) fn has_feature(&self, name: &str) -> bool {
        self.features.iter().any(|f| f == name)
    }

    /// `true`, wenn sich die Zahl oder der Zustand der Events geändert hat.
    pub(super) fn apply_event(&mut self, name: &str, v: &Value) -> bool {
        let Some(id) = id_field(v, "id") else { return false };
        match event_of(v).filter(|_| name != "GUILD_SCHEDULED_EVENT_DELETE") {
            Some((id, state)) => self.events.insert(id, state) != Some(state),
            None => self.events.remove(&id).is_some(),
        }
    }
}

fn admin_role(r: &Role) -> AdminRole {
    AdminRole {
        id: r.id.clone(),
        name: r.name.clone(),
        color: r.color,
        hoist: r.hoist,
        mentionable: r.mentionable,
        managed: r.managed,
        position: r.position,
        permissions: r.permissions.to_string(),
        icon: r.icon.clone(),
        unicode_emoji: r.unicode_emoji.clone(),
    }
}

impl Session {
    pub fn admin_view(&self, guild_id: &str) -> Option<AdminView> {
        let guild = self.guilds.get(guild_id).filter(|g| !g.unavailable)?;
        let mut roles: Vec<&Role> = guild.roles.values().collect();
        // Gleiche Position: die ältere Rolle steht höher; @everyone hat die ID des Servers
        roles.sort_by_key(|r| (r.id == guild.id, Reverse(r.position), snowflake_of(&r.id)));

        let mut channels: Vec<&Channel> = guild.channels.values().filter(|c| c.thread.is_none()).collect();
        channels.sort_by_key(|c| (is_voice_kind(c.kind), c.position, snowflake_of(&c.id)));
        let (categories, others): (Vec<&Channel>, Vec<&Channel>) = channels.into_iter().partition(|c| c.kind == 4);
        let known = |c: &Channel| categories.iter().any(|k| Some(&k.id) == c.parent_id.as_ref());
        let mut ordered: Vec<&Channel> = others.iter().copied().filter(|c| !known(c)).collect();
        for category in &categories {
            ordered.push(category);
            ordered.extend(others.iter().copied().filter(|c| c.parent_id.as_ref() == Some(&category.id)));
        }

        Some(AdminView {
            permissions: self.guild_permissions(guild, &self.me.id).to_string(),
            // Im JSON muss die Zahl in ein Double passen
            top: self.top_position(guild, &self.me.id).min(1_000_000),
            owner: guild.owner_id.as_deref() == Some(self.me.id.as_str()),
            owner_id: guild.owner_id.clone(),
            features: guild.features.clone(),
            premium_tier: guild.premium_tier,
            roles: roles.into_iter().map(admin_role).collect(),
            channels: ordered.into_iter().map(|c| self.admin_channel(guild, c)).collect(),
        })
    }

    fn admin_channel(&self, guild: &Guild, c: &Channel) -> AdminChannel {
        let member_name = |id: &str| self.member_display(&guild.id, id).map(|m| m.name);
        AdminChannel {
            id: c.id.clone(),
            name: c.name.clone(),
            kind: c.kind,
            parent_id: c.parent_id.clone(),
            position: c.position,
            overwrites: c
                .overwrites
                .iter()
                .map(|o| OverwriteView {
                    id: o.id.clone(),
                    kind: o.kind,
                    allow: o.allow.to_string(),
                    deny: o.deny.to_string(),
                    name: if o.kind == 1 { member_name(&o.id) } else { None },
                })
                .collect(),
            permissions: self.channel_permissions(guild, c).to_string(),
        }
    }

    /// Gehört zur Serververwaltung mindestens ein Bereich, den man öffnen darf?
    pub(super) fn may_administrate(rights: u64) -> bool {
        const ANY: u64 = permissions::MANAGE_GUILD
            | permissions::MANAGE_ROLES
            | permissions::MANAGE_EXPRESSIONS
            | permissions::CREATE_EXPRESSIONS
            | permissions::MANAGE_WEBHOOKS
            | permissions::VIEW_AUDIT_LOG
            | permissions::BAN_MEMBERS;
        rights & ANY != 0
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::session::Change;

    fn ready() -> Session {
        Session::from_ready(&json!({
            "user": {"id": "100", "username": "ich"},
            "users": [{"id": "200", "username": "mara", "global_name": "Mara"}],
            "guilds": [{
                "id": "1", "joined_at": "2024-01-01T00:00:00+00:00",
                "properties": {"name": "Werkstatt", "owner_id": "200", "features": ["COMMUNITY", "GUILD_ONBOARDING"], "premium_tier": 2},
                "roles": [
                    {"id": "1", "name": "@everyone", "permissions": permissions::VIEW_CHANNEL.to_string(), "position": 0},
                    {"id": "5", "name": "Mods", "permissions": permissions::MANAGE_ROLES.to_string(), "position": 4},
                    {"id": "6", "name": "Neu", "permissions": "0", "position": 0}
                ],
                "channels": [
                    {"id": "12", "type": 0, "name": "in der Kategorie", "parent_id": "20", "position": 0,
                     "permission_overwrites": [{"id": "200", "type": 1, "allow": "1024", "deny": "0"}]},
                    {"id": "20", "type": 4, "name": "Kategorie", "position": 0},
                    {"id": "10", "type": 2, "name": "Sprache", "position": 0},
                    {"id": "11", "type": 0, "name": "allgemein", "position": 3}
                ],
                "guild_scheduled_events": [{"id": "40", "status": 3}]
            }],
            "merged_members": [[{"user_id": "100", "roles": ["5"]}, {"user_id": "200", "nick": "Chefin", "roles": []}]],
            "private_channels": [], "read_state": {"entries": []}
        }))
        .unwrap()
    }

    #[test]
    fn rights_and_order() {
        let s = ready();
        let v = s.admin_view("1").unwrap();
        assert_eq!(v.channels.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["11", "10", "20", "12"]);
        assert_eq!(v.roles.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), ["5", "6", "1"], "@everyone zuletzt");
        assert_eq!((v.top, v.owner, v.premium_tier), (4, false, 2));
        assert_eq!(v.channels[3].overwrites[0].name.as_deref(), Some("Chefin"));
        let g = &s.snapshot().guilds[0];
        assert!(g.can.administrate && g.can.manage_roles && !g.can.manage_guild && !g.can.audit_log);
        assert!(g.onboarding && g.community && g.events == 0);
    }

    #[test]
    fn roles_channels_and_events_for_the_editor() {
        let mut s = ready();
        s.apply("GUILD_ROLE_CREATE", &json!({"guild_id": "1", "role": {
            "id": "77", "name": "Helfer", "position": 3, "permissions": "2251799813685248", "hoist": true, "unicode_emoji": "🛠️", "color": 255,
        }}));
        let v = s.admin_view("1").unwrap();
        let role = v.roles.iter().find(|r| r.id == "77").unwrap();
        // PIN_MESSAGES (1 << 51) übersteht die Reise zu JavaScript nur als Text
        assert_eq!((role.permissions.as_str(), role.hoist, role.unicode_emoji.as_deref()), ("2251799813685248", true, Some("🛠️")));
        assert!(s.admin_view("999").is_none());

        let event = |status: u8| json!({"id": "50", "guild_id": "1", "status": status});
        assert!(matches!(s.apply("GUILD_SCHEDULED_EVENT_CREATE", &event(1))[..], [Change::Structure]));
        assert!(s.apply("GUILD_SCHEDULED_EVENT_UPDATE", &event(1)).is_empty(), "nichts Sichtbares geändert");
        s.apply("GUILD_SCHEDULED_EVENT_UPDATE", &event(2));
        let guild = |s: &Session| s.snapshot().guilds.into_iter().find(|g| g.id == "1").unwrap();
        assert_eq!((guild(&s).events, guild(&s).event_live), (1, true));
        s.apply("GUILD_SCHEDULED_EVENT_UPDATE", &event(3));
        assert_eq!(guild(&s).events, 0, "beendet");
    }
}
