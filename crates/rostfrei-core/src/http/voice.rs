//! REST rund um Anrufe, Sprachkanäle, Bühnen und das Soundboard.

use reqwest::Method;
use serde::Serialize;
use serde_json::{json, Value};

use super::{check_id, Body, Http};
use crate::i18n::trf;
use crate::{Error, Result};

/// Höchstlänge des Status-Texts eines Sprachkanals.
pub const VOICE_STATUS_MAX: usize = 500;
pub const STAGE_TOPIC_MAX: usize = 120;

fn check_ids(ids: &[String]) -> Result<()> {
    ids.iter().try_for_each(|id| check_id(id))
}

impl Http {
    /// Darf man in diesem privaten Kanal anrufen?
    pub async fn call_ringable(&self, channel_id: &str) -> Result<bool> {
        check_id(channel_id)?;
        let v = self.get(&format!("/channels/{channel_id}/call")).await?;
        Ok(v["ringable"].as_bool().unwrap_or(false))
    }

    /// Lässt es bei den Teilnehmern klingeln (`None` = bei allen).
    pub async fn ring(&self, channel_id: &str, recipients: Option<&[String]>) -> Result<()> {
        check_id(channel_id)?;
        check_ids(recipients.unwrap_or_default())?;
        let body = json!({ "recipients": recipients });
        self.request(Method::POST, &format!("/channels/{channel_id}/call/ring"), Body::Json(&body)).await.map(|_| ())
    }

    /// Klingeln beenden – ohne Angabe bei einem selbst (= ablehnen).
    pub async fn stop_ringing(&self, channel_id: &str, recipients: &[String]) -> Result<()> {
        check_id(channel_id)?;
        check_ids(recipients)?;
        let body = if recipients.is_empty() { json!({}) } else { json!({ "recipients": recipients }) };
        self.request(Method::POST, &format!("/channels/{channel_id}/call/stop-ringing"), Body::Json(&body)).await.map(|_| ())
    }

    /// Bühne: sich melden, sprechen, zuhören (`user_id` `None` = man selbst).
    pub async fn set_stage_voice(&self, guild_id: &str, user_id: Option<&str>, body: &Value) -> Result<()> {
        check_id(guild_id)?;
        if let Some(u) = user_id {
            check_id(u)?;
        }
        let who = user_id.unwrap_or("@me");
        self.request(Method::PATCH, &format!("/guilds/{guild_id}/voice-states/{who}"), Body::Json(body)).await.map(|_| ())
    }

    /// Bühne starten, Thema ändern oder beenden (`None`).
    pub async fn set_stage(&self, channel_id: &str, topic: Option<&str>, running: bool) -> Result<()> {
        check_id(channel_id)?;
        let topic = topic.map(|t| t.trim().chars().take(STAGE_TOPIC_MAX).collect::<String>()).filter(|t| !t.is_empty());
        match (topic, running) {
            (Some(t), false) => {
                // 2 = nur für Mitglieder des Servers
                let body = json!({ "channel_id": channel_id, "topic": t, "privacy_level": 2, "send_start_notification": false });
                self.request(Method::POST, "/stage-instances", Body::Json(&body)).await.map(|_| ())
            }
            (Some(t), true) => {
                self.request(Method::PATCH, &format!("/stage-instances/{channel_id}"), Body::Json(&json!({ "topic": t }))).await.map(|_| ())
            }
            (None, _) => self.request(Method::DELETE, &format!("/stage-instances/{channel_id}"), Body::None).await.map(|_| ()),
        }
    }

    pub async fn set_voice_status(&self, channel_id: &str, status: &str) -> Result<()> {
        check_id(channel_id)?;
        let status: String = status.trim().chars().take(VOICE_STATUS_MAX).collect();
        let body = json!({ "status": (!status.is_empty()).then_some(status) });
        self.request(Method::PUT, &format!("/channels/{channel_id}/voice-status"), Body::Json(&body)).await.map(|_| ())
    }

    /// Spielt einen Soundboard-Klang im Sprachkanal ab. `source_guild` nur bei
    /// Klängen anderer Server.
    pub async fn play_sound(&self, channel_id: &str, sound_id: &str, source_guild: Option<&str>) -> Result<()> {
        check_id(channel_id)?;
        // Standardklänge haben kurze Nummern statt Snowflakes
        if sound_id.is_empty() || !sound_id.bytes().all(|b| b.is_ascii_digit()) {
            return Err(Error::Invalid(trf("core.error.invalidId", &[("id", &format!("{sound_id:.30}"))])));
        }
        let mut body = json!({ "sound_id": sound_id });
        if let Some(g) = source_guild {
            check_id(g)?;
            body["source_guild_id"] = json!(g);
        }
        self.request(Method::POST, &format!("/channels/{channel_id}/send-soundboard-sound"), Body::Json(&body)).await.map(|_| ())
    }

    pub async fn default_sounds(&self) -> Result<Vec<Sound>> {
        Ok(Sound::list(&self.get("/soundboard-default-sounds").await?))
    }

    pub async fn guild_sounds(&self, guild_id: &str) -> Result<Vec<Sound>> {
        check_id(guild_id)?;
        let v = self.get(&format!("/guilds/{guild_id}/soundboard-sounds")).await?;
        Ok(Sound::list(&v["items"]))
    }
}

/// Klang für das Soundboard (`guild_id` leer = von Discord).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Sound {
    pub id: String,
    pub name: String,
    pub volume: f64,
    pub emoji_id: Option<String>,
    pub emoji_name: Option<String>,
    pub guild_id: Option<String>,
    /// Fehlen dem Server Boosts, bleiben manche Klänge gesperrt.
    pub available: bool,
    pub user_id: Option<String>,
}

impl Sound {
    pub fn parse(v: &Value) -> Option<Self> {
        let text = |v: &Value| v.as_str().filter(|s| !s.is_empty()).map(str::to_string);
        // Discords eigene Klänge haben kleine Zahlen als ID, teils ohne Anführungszeichen
        let id = text(&v["sound_id"]).or_else(|| v["sound_id"].as_u64().map(|n| n.to_string()))?;
        if !id.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        Some(Self {
            id,
            name: text(&v["name"]).unwrap_or_default(),
            volume: v["volume"].as_f64().unwrap_or(1.0).clamp(0.0, 1.0),
            emoji_id: text(&v["emoji_id"]),
            emoji_name: text(&v["emoji_name"]),
            guild_id: text(&v["guild_id"]).filter(|g| g != "0"),
            available: v["available"].as_bool().unwrap_or(true),
            user_id: text(&v["user_id"]).or_else(|| text(&v["user"]["id"])),
        })
    }

    pub fn list(v: &Value) -> Vec<Self> {
        v.as_array().into_iter().flatten().filter_map(Self::parse).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sounds_are_read_from_both_lists() {
        let own = Sound::list(&json!([
            {"sound_id": "1250000000000000001", "name": "Hammer", "volume": 0.5, "emoji_id": null, "emoji_name": "🔨", "guild_id": "300000000000000001", "available": false, "user": {"id": "100000000000000001"}},
            {"sound_id": "../x", "name": "böse"},
            {"name": "ohne ID"}
        ]));
        assert_eq!(own.len(), 1);
        assert_eq!(own[0].user_id.as_deref(), Some("100000000000000001"));
        assert!(!own[0].available);
        let common = Sound::list(&json!([{"sound_id": 1, "name": "quack", "volume": 1.0, "emoji_name": "🦆", "guild_id": "0"}]));
        assert_eq!((common[0].id.as_str(), common[0].guild_id.as_deref(), common[0].available), ("1", None, true));
    }
}
