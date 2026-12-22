//! Sprachkanäle, Bühnen und Anrufe: wer ist wo, wer klingelt, was darf man.

use std::collections::HashMap;

use serde::Serialize;
use serde_json::{json, Value};

use super::{is_voice_kind, Change, Channel, Guild, Session, DM, GROUP_DM, GUILD_STAGE_VOICE};
use crate::i18n::tr;
use crate::permissions as p;
use crate::snowflake;
use crate::util::{id_field, id_of, str_field};

/// Wer in einem Sprachkanal oder Anruf ist.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct VoiceState {
    pub channel_id: String,
    /// Gateway-Sitzung, die verbunden ist (bei einem selbst: welcher Client)
    pub session_id: String,
    pub self_mute: bool,
    pub self_deaf: bool,
    /// Von der Moderation stummgeschaltet bzw. taub gestellt
    pub mute: bool,
    pub deaf: bool,
    /// Bühne: hört nur zu; Sprachkanal: darf nicht sprechen
    pub suppress: bool,
    pub video: bool,
    pub stream: bool,
    /// Bühne: möchte sprechen
    pub hand: bool,
}

impl VoiceState {
    pub(super) fn from_value(v: &Value) -> Option<(String, Self)> {
        let uid = id_field(v, "user_id")?;
        let channel_id = id_field(v, "channel_id")?;
        let b = |k: &str| v[k].as_bool().unwrap_or(false);
        Some((
            uid,
            Self {
                channel_id,
                session_id: v["session_id"].as_str().unwrap_or_default().to_string(),
                self_mute: b("self_mute"),
                self_deaf: b("self_deaf"),
                mute: b("mute"),
                deaf: b("deaf"),
                suppress: b("suppress"),
                video: b("self_video"),
                stream: b("self_stream"),
                hand: v["request_to_speak_timestamp"].is_string(),
            },
        ))
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct VoiceMemberView {
    pub user_id: String,
    pub name: String,
    pub avatar: Option<String>,
    pub guild_avatar: Option<String>,
    pub bot: bool,
    /// Zu hören? (selbst, durch Moderation oder als Zuhörer stumm)
    pub muted: bool,
    pub deafened: bool,
    pub server_muted: bool,
    pub server_deafened: bool,
    pub suppressed: bool,
    pub hand: bool,
    pub video: bool,
    pub stream: bool,
}

/// Rechte und Eigenschaften eines Sprachkanals.
#[derive(Debug, Clone, Serialize, PartialEq, Default)]
pub struct VoiceInfo {
    pub can_connect: bool,
    pub can_speak: bool,
    /// Kamera und Bildschirm übertragen
    pub can_stream: bool,
    /// Ohne Push-to-Talk sprechen
    pub can_use_vad: bool,
    pub can_mute: bool,
    pub can_deafen: bool,
    pub can_move: bool,
    pub can_set_status: bool,
    pub can_soundboard: bool,
    /// Bühne: sich melden dürfen
    pub can_request: bool,
    /// Bühne: moderieren
    pub moderator: bool,
    pub limit: u32,
    pub bitrate: u32,
    pub region: Option<String>,
    pub status: Option<String>,
    /// Thema der laufenden Bühne
    pub stage: Option<String>,
    /// Beginn in Unix-ms, falls bekannt
    pub since: Option<u64>,
}

/// Anruf in einer Direktnachricht oder Gruppe.
#[derive(Debug, Clone, Default)]
pub(super) struct Call {
    ringing: Vec<String>,
    region: Option<String>,
    voice: HashMap<String, VoiceState>,
    unavailable: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct CallView {
    pub channel_id: String,
    /// Bei wem es klingelt
    pub ringing: Vec<String>,
    /// Es klingelt bei dir
    pub incoming: bool,
    pub region: Option<String>,
    pub members: Vec<VoiceMemberView>,
    pub unavailable: bool,
}

/// Wo man laut Discord gerade verbunden ist.
#[derive(Debug, Clone, PartialEq)]
pub struct OwnVoice {
    pub guild_id: Option<String>,
    pub state: VoiceState,
}

fn ids(v: &Value) -> Vec<String> {
    v.as_array().into_iter().flatten().filter_map(id_of).collect()
}

impl Session {
    // -------------------------------------------------------------- Events

    pub(super) fn apply_voice(&mut self, name: &str, d: &Value, changes: &mut Vec<Change>) {
        match name {
            "VOICE_STATE_UPDATE" => self.on_voice_state(d, changes),
            "CALL_CREATE" | "CALL_UPDATE" => {
                let Some(cid) = id_field(d, "channel_id") else { return };
                let call = self.calls.entry(cid).or_default();
                call.ringing = ids(&d["ringing"]);
                call.region = str_field(d, "region");
                call.unavailable = false;
                if let Some(list) = d["voice_states"].as_array() {
                    call.voice = list.iter().filter_map(VoiceState::from_value).collect();
                }
                changes.push(Change::Calls);
            }
            "CALL_DELETE" => {
                let Some(cid) = id_field(d, "channel_id") else { return };
                if d["unavailable"].as_bool().unwrap_or(false) {
                    if let Some(c) = self.calls.get_mut(&cid) {
                        c.unavailable = true;
                        c.ringing.clear();
                    }
                } else {
                    self.calls.remove(&cid);
                }
                changes.push(Change::Calls);
            }
            "STAGE_INSTANCE_CREATE" | "STAGE_INSTANCE_UPDATE" => {
                if let Some(cid) = id_field(d, "channel_id") {
                    self.stages.insert(cid.clone(), d["topic"].as_str().unwrap_or_default().to_string());
                    self.voice_channel_changed(&cid, changes);
                }
            }
            "STAGE_INSTANCE_DELETE" => {
                if let Some(cid) = id_field(d, "channel_id") {
                    self.stages.remove(&cid);
                    self.voice_channel_changed(&cid, changes);
                }
            }
            "VOICE_CHANNEL_STATUS_UPDATE" => {
                if let Some(cid) = id_field(d, "id") {
                    self.set_voice_status(&cid, str_field(d, "status"));
                    self.voice_channel_changed(&cid, changes);
                }
            }
            "VOICE_CHANNEL_START_TIME_UPDATE" => {
                if let Some(cid) = id_field(d, "id") {
                    self.set_voice_since(&cid, &d["voice_start_time"]);
                    self.voice_channel_changed(&cid, changes);
                }
            }
            // Antwort auf die Anfrage beim Öffnen eines Servers
            "CHANNEL_INFO" => {
                let Some(gid) = id_field(d, "guild_id") else { return };
                for c in d["channels"].as_array().into_iter().flatten() {
                    let Some(cid) = id_field(c, "id") else { continue };
                    if c.get("status").is_some() {
                        self.set_voice_status(&cid, str_field(c, "status"));
                    }
                    if let Some(t) = c.get("voice_start_time") {
                        self.set_voice_since(&cid, t);
                    }
                }
                changes.push(Change::Channels(gid));
            }
            _ => {}
        }
    }

    fn voice_channel_changed(&self, channel_id: &str, changes: &mut Vec<Change>) {
        if let Some(g) = self.channel_guild.get(channel_id) {
            changes.push(Change::Channels(g.clone()));
        }
    }

    fn set_voice_status(&mut self, channel_id: &str, status: Option<String>) {
        match status.filter(|s| !s.is_empty()) {
            Some(s) => self.voice_status.insert(channel_id.to_string(), s),
            None => self.voice_status.remove(channel_id),
        };
    }

    fn set_voice_since(&mut self, channel_id: &str, v: &Value) {
        let ms = v.as_u64().map(|s| s * 1000).or_else(|| v.as_str().and_then(snowflake::parse_iso8601_ms));
        match ms.filter(|m| *m > 0) {
            Some(ms) => self.voice_since.insert(channel_id.to_string(), ms),
            None => self.voice_since.remove(channel_id),
        };
    }

    fn on_voice_state(&mut self, d: &Value, changes: &mut Vec<Change>) {
        let Some(uid) = id_field(d, "user_id") else { return };
        let new = VoiceState::from_value(d).map(|(_, v)| v);
        if let Some(gid) = id_field(d, "guild_id") {
            if !self.guilds.contains_key(&gid) {
                return;
            }
            if d["member"].is_object() {
                let mut m = d["member"].clone();
                m["user_id"] = json!(uid);
                self.store_member(&gid, &m);
            }
            let Some(g) = self.guilds.get_mut(&gid) else { return };
            let changed = g.voice.get(&uid) != new.as_ref();
            match new {
                Some(v) => g.voice.insert(uid, v),
                None => g.voice.remove(&uid),
            };
            if changed {
                changes.push(Change::Channels(gid));
            }
            return;
        }
        // Anruf: Man ist immer nur in einem
        let mut changed = false;
        for c in self.calls.values_mut() {
            changed |= c.voice.remove(&uid).is_some();
        }
        if let Some(v) = new {
            let call = self.calls.entry(v.channel_id.clone()).or_default();
            call.ringing.retain(|r| *r != uid);
            call.voice.insert(uid, v);
            changed = true;
        }
        if changed {
            changes.push(Change::Calls);
        }
    }

    pub(super) fn store_voice_extras(&mut self, g: &Value) {
        for s in g["stage_instances"].as_array().into_iter().flatten() {
            if let Some(cid) = id_field(s, "channel_id") {
                self.stages.insert(cid, s["topic"].as_str().unwrap_or_default().to_string());
            }
        }
    }

    // ----------------------------------------------------------- Ansichten

    fn voice_member(&self, guild_id: Option<&str>, uid: &str, v: &VoiceState) -> VoiceMemberView {
        let member = guild_id.and_then(|g| self.member(g, uid));
        let user = self.users.get(uid);
        VoiceMemberView {
            user_id: uid.to_string(),
            name: member
                .and_then(|m| m.nick.clone())
                .or_else(|| user.map(|u| u.display_name().to_string()))
                .unwrap_or_else(|| tr("core.unknownUser")),
            avatar: user.and_then(|u| u.avatar.clone()),
            guild_avatar: member.and_then(|m| m.avatar.clone()),
            bot: user.is_some_and(|u| u.bot),
            muted: v.self_mute || v.mute || v.suppress,
            deafened: v.self_deaf || v.deaf,
            server_muted: v.mute,
            server_deafened: v.deaf,
            suppressed: v.suppress,
            hand: v.hand,
            video: v.video,
            stream: v.stream,
        }
    }

    fn sorted(mut list: Vec<VoiceMemberView>) -> Vec<VoiceMemberView> {
        list.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()).then_with(|| a.user_id.cmp(&b.user_id)));
        list
    }

    pub(super) fn voice_members(&self, guild: &Guild, channel_id: &str) -> Vec<VoiceMemberView> {
        Self::sorted(
            guild
                .voice
                .iter()
                .filter(|(_, v)| v.channel_id == channel_id)
                .map(|(uid, v)| self.voice_member(Some(&guild.id), uid, v))
                .collect(),
        )
    }

    pub(super) fn voice_info(&self, ch: &Channel, perms: u64) -> Option<VoiceInfo> {
        if !is_voice_kind(ch.kind) {
            return None;
        }
        let has = |bit: u64| perms & bit != 0;
        let stage = ch.kind == GUILD_STAGE_VOICE;
        let moderator = has(p::MANAGE_CHANNELS) && has(p::MUTE_MEMBERS) && has(p::MOVE_MEMBERS);
        Some(VoiceInfo {
            can_connect: has(p::CONNECT),
            can_speak: has(p::SPEAK),
            can_stream: has(p::STREAM),
            can_use_vad: stage || has(p::USE_VAD),
            can_mute: has(p::MUTE_MEMBERS),
            can_deafen: has(p::DEAFEN_MEMBERS),
            can_move: has(p::MOVE_MEMBERS),
            can_set_status: has(p::SET_VOICE_CHANNEL_STATUS),
            can_soundboard: has(p::USE_SOUNDBOARD) && has(p::SPEAK) && !stage,
            can_request: stage && has(p::REQUEST_TO_SPEAK),
            moderator: stage && moderator,
            limit: ch.user_limit,
            bitrate: ch.bitrate,
            region: ch.rtc_region.clone(),
            status: self.voice_status.get(&ch.id).cloned(),
            stage: self.stages.get(&ch.id).cloned(),
            since: self.voice_since.get(&ch.id).copied(),
        })
    }

    /// Laufende Anrufe in Direktnachrichten und Gruppen.
    pub fn calls(&self) -> Vec<CallView> {
        let mut out: Vec<CallView> = self
            .calls
            .iter()
            .filter(|(cid, _)| self.private_channels.contains_key(*cid))
            .map(|(cid, c)| CallView {
                channel_id: cid.clone(),
                incoming: c.ringing.contains(&self.me.id) && !c.voice.contains_key(&self.me.id),
                ringing: c.ringing.clone(),
                region: c.region.clone(),
                members: Self::sorted(c.voice.iter().map(|(uid, v)| self.voice_member(None, uid, v)).collect()),
                unavailable: c.unavailable,
            })
            .collect();
        out.sort_by(|a, b| a.channel_id.cmp(&b.channel_id));
        out
    }

    /// Wer in einem Sprachkanal oder Anruf ist.
    pub fn voice_users(&self, channel_id: &str) -> Vec<String> {
        let map = match self.channel_guild.get(channel_id).and_then(|g| self.guilds.get(g)) {
            Some(g) => &g.voice,
            None => match self.calls.get(channel_id) {
                Some(c) => &c.voice,
                None => return Vec::new(),
            },
        };
        map.iter().filter(|(_, v)| v.channel_id == channel_id).map(|(uid, _)| uid.clone()).collect()
    }

    /// Klingelt es in diesem Anruf noch bei jemandem?
    pub fn is_ringing(&self, channel_id: &str) -> bool {
        self.calls.get(channel_id).is_some_and(|c| !c.ringing.is_empty())
    }

    pub fn call_active(&self, channel_id: &str) -> bool {
        self.calls.get(channel_id).is_some_and(|c| !c.unavailable)
    }

    /// Mein eigener Sprachstatus laut Discord – egal mit welchem Client.
    pub fn own_voice(&self) -> Option<OwnVoice> {
        let me = &self.me.id;
        self.guilds
            .values()
            .find_map(|g| g.voice.get(me).map(|v| OwnVoice { guild_id: Some(g.id.clone()), state: v.clone() }))
            .or_else(|| self.calls.values().find_map(|c| c.voice.get(me)).map(|v| OwnVoice { guild_id: None, state: v.clone() }))
    }

    /// Sprachkanal oder privater Kanal zum Anrufen: `(Server, Bitrate, Bühne)`.
    pub fn voice_place(&self, channel_id: &str) -> Option<(Option<String>, u32, bool)> {
        if let Some(gid) = self.channel_guild.get(channel_id) {
            let g = self.guilds.get(gid)?;
            let ch = g.channels.get(channel_id).filter(|c| is_voice_kind(c.kind))?;
            return Some((Some(gid.clone()), ch.bitrate, ch.kind == GUILD_STAGE_VOICE));
        }
        let pc = self.private_channels.get(channel_id)?;
        matches!(pc.kind, DM | GROUP_DM).then_some((None, 64_000, false))
    }

    /// Eigener Kanal: Name und (bei Servern) Servername.
    pub fn place_name(&self, channel_id: &str) -> (String, Option<String>) {
        if let Some(g) = self.channel_guild.get(channel_id).and_then(|g| self.guilds.get(g)) {
            let name = g.channels.get(channel_id).map(|c| c.name.clone()).unwrap_or_default();
            return (name, Some(g.name.clone()));
        }
        (self.private_channels.get(channel_id).map(|c| self.dm_view(c).name).unwrap_or_default(), None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::permissions::{CONNECT, MANAGE_CHANNELS, MOVE_MEMBERS, MUTE_MEMBERS, SPEAK, VIEW_CHANNEL};

    fn ready() -> Session {
        Session::from_ready(&json!({
            "user": {"id": "100", "username": "ich"},
            "session_id": "gw",
            "users": [
                {"id": "200", "username": "mara", "global_name": "Mara"},
                {"id": "300", "username": "jo"}
            ],
            "guilds": [{
                "id": "1", "joined_at": "2024-01-01T00:00:00+00:00",
                "properties": {"name": "Werkstatt", "owner_id": "200"},
                "roles": [{"id": "1", "name": "@everyone", "permissions": (VIEW_CHANNEL | CONNECT | SPEAK).to_string(), "position": 0}],
                "channels": [
                    {"id": "10", "type": 2, "name": "Lounge", "position": 1, "user_limit": 5, "bitrate": 96000, "rtc_region": "rotterdam"},
                    {"id": "11", "type": 13, "name": "Bühne", "position": 2,
                     "permission_overwrites": [{"id": "100", "type": 1, "allow": (MANAGE_CHANNELS | MUTE_MEMBERS | MOVE_MEMBERS).to_string(), "deny": "0"}]}
                ],
                "stage_instances": [{"id": "5", "channel_id": "11", "topic": "Fragestunde"}],
                "voice_states": [{"user_id": "200", "channel_id": "10", "session_id": "x", "self_mute": true, "mute": true}]
            }],
            "private_channels": [
                {"id": "50", "type": 1, "recipient_ids": ["200"]},
                {"id": "60", "type": 3, "recipient_ids": ["200", "300"]}
            ],
            "read_state": {"entries": []}
        }))
        .unwrap()
    }

    #[test]
    fn voice_channels_with_rights_status_and_stage() {
        let mut s = ready();
        let view = |s: &Session, id: &str| s.guild_channel_view(id).unwrap();
        let lounge = view(&s, "10");
        let info = lounge.voice_info.unwrap();
        assert!(info.can_connect && info.can_speak && !info.can_stream && !info.can_move && !info.moderator);
        assert_eq!((info.limit, info.bitrate, info.region.as_deref()), (5, 96_000, Some("rotterdam")));
        assert!(lounge.voice[0].muted && lounge.voice[0].server_muted && !lounge.voice[0].suppressed);
        let stage = view(&s, "11").voice_info.unwrap();
        assert!(stage.moderator);
        assert_eq!(stage.stage.as_deref(), Some("Fragestunde"));

        let c = s.apply("CHANNEL_INFO", &json!({"guild_id": "1", "channels": [{"id": "10", "status": "Löten", "voice_start_time": 1_700_000_000}]}));
        assert!(matches!(&c[..], [Change::Channels(g)] if g == "1"));
        let info = view(&s, "10").voice_info.unwrap();
        assert_eq!((info.status.as_deref(), info.since), (Some("Löten"), Some(1_700_000_000_000)));
        s.apply("VOICE_CHANNEL_STATUS_UPDATE", &json!({"id": "10", "guild_id": "1", "status": null}));
        assert_eq!(view(&s, "10").voice_info.unwrap().status, None);
        s.apply("STAGE_INSTANCE_DELETE", &json!({"id": "5", "channel_id": "11", "guild_id": "1"}));
        assert_eq!(view(&s, "11").voice_info.unwrap().stage, None);

        assert!(s.own_voice().is_none());
        s.apply("VOICE_STATE_UPDATE", &json!({"guild_id": "1", "user_id": "100", "channel_id": "11", "session_id": "gw", "suppress": true, "request_to_speak_timestamp": "2026-01-01T00:00:00+00:00"}));
        let own = s.own_voice().unwrap();
        assert_eq!((own.guild_id.as_deref(), own.state.channel_id.as_str(), own.state.suppress, own.state.hand), (Some("1"), "11", true, true));
        assert_eq!(s.voice_place("10"), Some((Some("1".into()), 96_000, false)));
        assert_eq!(s.voice_place("50"), Some((None, 64_000, false)));
        assert_eq!(s.place_name("10"), ("Lounge".into(), Some("Werkstatt".into())));
        assert_eq!(s.place_name("50"), ("Mara".into(), None));
    }

    #[test]
    fn calls_ring_join_and_end() {
        let mut s = ready();
        assert!(s.calls().is_empty());
        let c = s.apply(
            "CALL_CREATE",
            &json!({"channel_id": "50", "message_id": "9", "region": "x", "ringing": ["100"], "voice_states": [{"user_id": "200", "channel_id": "50", "session_id": "b"}]}),
        );
        assert!(matches!(c[..], [Change::Calls]));
        let v = &s.calls()[0];
        assert!(v.incoming && v.members.len() == 1 && v.members[0].name == "Mara");

        // Angenommen: klingelt nicht mehr, auch wenn CALL_UPDATE noch aussteht
        s.apply("VOICE_STATE_UPDATE", &json!({"user_id": "100", "guild_id": null, "channel_id": "50", "session_id": "gw"}));
        let v = &s.calls()[0];
        assert!(!v.incoming && v.ringing.is_empty() && v.members.len() == 2);
        assert_eq!(s.own_voice().unwrap().guild_id, None);
        // Wechsel in die Gruppe
        s.apply("CALL_CREATE", &json!({"channel_id": "60", "ringing": ["200", "300"], "voice_states": []}));
        s.apply("VOICE_STATE_UPDATE", &json!({"user_id": "100", "channel_id": "60", "session_id": "gw"}));
        let calls = s.calls();
        assert_eq!(calls.iter().map(|c| c.members.len()).collect::<Vec<_>>(), [1, 1]);
        assert!(s.call_active("60"));
        s.apply("CALL_DELETE", &json!({"channel_id": "50"}));
        s.apply("CALL_DELETE", &json!({"channel_id": "60", "unavailable": true}));
        assert!(s.calls()[0].unavailable && !s.call_active("60"));
        s.apply("VOICE_STATE_UPDATE", &json!({"user_id": "100", "channel_id": null, "session_id": "gw"}));
        assert!(s.own_voice().is_none());
    }
}
