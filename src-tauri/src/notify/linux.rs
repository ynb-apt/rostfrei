//! Mitteilungen über D-Bus (Desktop Notifications Specification).
//!
//! Direkt statt über das Plugin: So ersetzt eine neue Nachricht die vorige
//! Mitteilung des Kanals, Profilbild und Antwortfeld (KDE) funktionieren und
//! unter Wayland kommt das Fenster beim Klick nach vorn.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use futures_util::StreamExt;
use rostfrei_core::i18n::tr;
use tauri::AppHandle;
use zbus::zvariant::Value;
use zbus::{Connection, MatchRule, MessageStream};

use super::{pressed, Card, Press};
use crate::state::lock;

const NAME: &str = "org.freedesktop.Notifications";
const PATH: &str = "/org/freedesktop/Notifications";
/// Seitenlänge des Profilbilds
const PICTURE: u32 = 128;

pub struct Board {
    /// `None`: kein Sitzungsbus oder kein Mitteilungsdienst
    bus: Option<Bus>,
}

struct Bus {
    connection: Connection,
    markup: bool,
    actions: bool,
    /// Antwortfeld in der Mitteilung (KDE)
    reply: bool,
    shown: Shown,
}

/// Nummern der gezeigten Mitteilungen beim Dienst und ihre Kanäle
type Shown = Arc<Mutex<HashMap<u32, String>>>;

impl Board {
    pub async fn new(app: &AppHandle) -> Self {
        let bus = match Bus::connect(app).await {
            Ok(bus) => Some(bus),
            Err(e) => {
                log::warn!("Mitteilungen sind hier nicht möglich: {e}");
                None
            }
        };
        Self { bus }
    }

    pub async fn show(&mut self, card: &Card) -> Result<(), String> {
        let Some(bus) = &self.bus else { return Ok(()) };
        bus.show(card).await.map_err(|e| e.to_string())
    }

    pub async fn close(&mut self, key: &str) {
        let Some(bus) = &self.bus else { return };
        if let Some(id) = bus.id_of(key) {
            bus.close(id).await;
        }
    }

    pub async fn close_all(&mut self) {
        let Some(bus) = &self.bus else { return };
        let ids: Vec<u32> = lock(&bus.shown).keys().copied().collect();
        for id in ids {
            bus.close(id).await;
        }
    }
}

impl Bus {
    async fn connect(app: &AppHandle) -> zbus::Result<Self> {
        let connection = Connection::session().await?;
        let rule = MatchRule::builder().msg_type(zbus::message::Type::Signal).interface(NAME)?.path(PATH)?.build();
        let signals = MessageStream::for_match_rule(rule, &connection, Some(32)).await?;
        let shown = Shown::default();
        tauri::async_runtime::spawn(listen(app.clone(), signals, shown.clone()));
        // Startet den Dienst, falls er noch nicht läuft
        let features: Vec<String> = connection.call_method(Some(NAME), PATH, Some(NAME), "GetCapabilities", &()).await?.body().deserialize()?;
        let has = |name: &str| features.iter().any(|f| f == name);
        Ok(Self { markup: has("body-markup"), actions: has("actions"), reply: has("inline-reply"), connection, shown })
    }

    fn id_of(&self, key: &str) -> Option<u32> {
        lock(&self.shown).iter().find(|(_, k)| *k == key).map(|(id, _)| *id)
    }

    async fn show(&self, card: &Card) -> zbus::Result<()> {
        let mut body = card.lines.join("\n");
        if self.markup {
            body = body.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
        }
        let mut hints: HashMap<&str, Value> = HashMap::from([
            ("desktop-entry", Value::from("Rostfrei")),
            ("category", Value::from(if card.key == super::CALL { "call.incoming" } else { "im.received" })),
        ]);
        if card.key == super::CALL {
            hints.insert("urgency", Value::from(2u8));
        }
        if let Some(picture) = card.picture.as_deref().and_then(round_picture) {
            hints.insert("image-data", Value::from(picture));
        }
        let mut actions: Vec<&str> = Vec::new();
        if self.actions {
            actions.extend(["default", ""]);
            for (id, label) in &card.buttons {
                match *id {
                    "reply" if self.reply => {
                        actions.extend(["inline-reply", label]);
                        hints.insert("x-kde-reply-placeholder-text", Value::from(tr("core.notify.reply")));
                    }
                    "reply" => {}
                    id => actions.extend([id, label.as_str()]),
                }
            }
        }
        // Ein Anruf bleibt stehen, bis es aufhört zu klingeln
        let timeout: i32 = if card.key == super::CALL { 0 } else { -1 };
        let replaces = self.id_of(&card.key).unwrap_or(0);
        let args = ("Rostfrei", replaces, "rostfrei", card.title.as_str(), body.as_str(), actions, hints, timeout);
        let id: u32 = self.connection.call_method(Some(NAME), PATH, Some(NAME), "Notify", &args).await?.body().deserialize()?;
        let mut shown = lock(&self.shown);
        shown.retain(|_, key| *key != card.key);
        shown.insert(id, card.key.clone());
        Ok(())
    }

    async fn close(&self, id: u32) {
        lock(&self.shown).remove(&id);
        if let Err(e) = self.connection.call_method(Some(NAME), PATH, Some(NAME), "CloseNotification", &(id,)).await {
            log::debug!("Mitteilung {id} war schon weg: {e}");
        }
    }
}

/// Klicks, Knöpfe und Antworten. Fremde Mitteilungen melden sich hier auch und
/// werden an ihrer Nummer erkannt.
async fn listen(app: AppHandle, mut signals: MessageStream, shown: Shown) {
    let mut tokens: HashMap<u32, String> = HashMap::new();
    while let Some(Ok(message)) = signals.next().await {
        let header = message.header();
        let Some(member) = header.member().map(|m| m.as_str()) else { continue };
        let body = message.body();
        let (id, text) = match member {
            "NotificationClosed" => {
                if let Ok((id, _reason)) = body.deserialize::<(u32, u32)>() {
                    lock(&shown).remove(&id);
                    tokens.remove(&id);
                }
                continue;
            }
            "ActionInvoked" | "ActivationToken" | "NotificationReplied" => match body.deserialize::<(u32, String)>() {
                Ok(v) => v,
                Err(_) => continue,
            },
            _ => continue,
        };
        let Some(key) = lock(&shown).get(&id).cloned() else { continue };
        let press = match member {
            // Kommt kurz vor dem Klick
            "ActivationToken" => {
                tokens.insert(id, text);
                continue;
            }
            "NotificationReplied" => Some(Press::Reply(text)),
            _ => Press::from_button(&text),
        };
        if let Some(press) = press {
            tauri::async_runtime::spawn(pressed(app.clone(), key, press, tokens.remove(&id)));
        }
    }
}

type Picture = (i32, i32, i32, bool, i32, i32, Vec<u8>);

/// PNG → Bilddaten der Spezifikation, kreisrund wie in der App.
fn round_picture(png: &[u8]) -> Option<Picture> {
    let image = crate::app_icon::decode(png)?;
    let (w, h) = (image.width(), image.height());
    if w > 4 * PICTURE || h > 4 * PICTURE {
        return None;
    }
    let mut pixels = image.rgba().to_vec();
    crop_round(&mut pixels, w, h);
    Some((w as i32, h as i32, (w * 4) as i32, true, 8, 4, pixels))
}

/// Alles außerhalb des Kreises durchsichtig, mit weichem Rand.
fn crop_round(rgba: &mut [u8], w: u32, h: u32) {
    let (cx, cy) = (w as f32 / 2.0, h as f32 / 2.0);
    let radius = cx.min(cy);
    for (i, pixel) in rgba.chunks_exact_mut(4).enumerate() {
        let (x, y) = ((i as u32 % w) as f32 + 0.5, (i as u32 / w) as f32 + 0.5);
        let inside = (radius - (x - cx).hypot(y - cy) + 0.5).clamp(0.0, 1.0);
        pixel[3] = (f32::from(pixel[3]) * inside).round() as u8;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pictures_become_round() {
        let mut p = vec![255u8; 16 * 16 * 4];
        crop_round(&mut p, 16, 16);
        let alpha = |x: usize, y: usize| p[(y * 16 + x) * 4 + 3];
        assert_eq!((alpha(0, 0), alpha(15, 0), alpha(15, 15)), (0, 0, 0));
        assert_eq!((alpha(8, 8), alpha(8, 1), alpha(1, 8)), (255, 255, 255));
        assert_eq!(p[0], 255, "nur die Deckkraft ändert sich");
    }
}
