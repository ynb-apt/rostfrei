//! Ende-zu-Ende-Verschlüsselung nach Discords DAVE-Protokoll.
//!
//! Die Kryptografie (MLS-Gruppe, Schlüsselableitung, Verschlüsselung der Bilder
//! und Töne) übernimmt `davey`; hier steht der Ablauf: wer in der Gruppe ist,
//! welche Übergänge der Server ansagt und was ihm zu antworten ist.
//!
//! Grundsatz: Verlangt der Anruf Verschlüsselung und die Schlüssel stehen noch
//! nicht, wird nichts gesendet – niemals unverschlüsselt.

use std::collections::{HashMap, HashSet};
use std::num::NonZeroU16;
use std::time::{Duration, Instant};

pub use davey::{Codec, MediaType};
use davey::{DaveSession, ProposalsOperationType, SigningKeyPair};
use serde_json::{json, Value};

use crate::codec::SILENCE;

pub const MAX_VERSION: u16 = davey::DAVE_PROTOCOL_VERSION;

pub mod op {
    pub const PREPARE_TRANSITION: u8 = 21;
    pub const EXECUTE_TRANSITION: u8 = 22;
    pub const TRANSITION_READY: u8 = 23;
    pub const PREPARE_EPOCH: u8 = 24;
    pub const EXTERNAL_SENDER: u8 = 25;
    pub const KEY_PACKAGE: u8 = 26;
    pub const PROPOSALS: u8 = 27;
    pub const COMMIT_WELCOME: u8 = 28;
    pub const ANNOUNCE_COMMIT: u8 = 29;
    pub const WELCOME: u8 = 30;
    pub const INVALID_COMMIT_WELCOME: u8 = 31;
}

/// Ankommende Daten der alten Schlüssel (und unverschlüsselte beim Übergang) so lange annehmen
const GRACE: Duration = Duration::from_secs(10);
/// So viele Pakete in Folge dürfen unlesbar sein, bevor wir neu beitreten.
const MAX_FAILURES: u32 = 60;

/// Antwort an das Voice-Gateway.
#[derive(Debug, Clone, PartialEq)]
pub enum Reply {
    Json(Value),
    Binary(Vec<u8>),
}

fn binary(op: u8, parts: &[&[u8]]) -> Reply {
    let mut out = vec![op];
    for p in parts {
        out.extend_from_slice(p);
    }
    Reply::Binary(out)
}

/// Schlüsselpaar, mit dem man sich in einem Anruf ausweist. Für Anruf und
/// Übertragungen dasselbe, sonst würde man doppelt auftauchen.
pub struct Identity(SigningKeyPair);

impl Identity {
    /// Neues Schlüsselpaar; lebt nur im Speicher.
    pub fn generate() -> Self {
        Self(SigningKeyPair::generate())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Undecryptable {
    /// Einzelnes Paket (z. B. mitten im Übergang): verwerfen
    Drop,
    /// Dauerhaft unlesbar: Gruppe neu aufbauen
    Rejoin,
}

pub struct Dave {
    session: Option<DaveSession>,
    /// Version, mit der gerade gesendet wird (0 = nur Transportverschlüsselung)
    active: u16,
    pending: HashMap<u16, u16>,
    user: u64,
    group: u64,
    identity: std::sync::Arc<Identity>,
    members: HashSet<u64>,
    left: Vec<(Instant, u64)>,
    /// Bis dahin sind unverschlüsselte Pakete erlaubt (Wechsel von/zu Version 0)
    plain_until: Option<Instant>,
    /// Absender des Servers; kann schon vor der Session Description eintreffen
    sender: Option<Vec<u8>>,
    failures: u32,
    rejoining: bool,
    last_transition: u16,
}

impl Dave {
    pub fn new(user: u64, group: u64, identity: std::sync::Arc<Identity>) -> Self {
        Self {
            session: None,
            active: 0,
            pending: HashMap::new(),
            user,
            group,
            identity,
            members: HashSet::from([user]),
            left: Vec::new(),
            plain_until: None,
            sender: None,
            failures: 0,
            rejoining: false,
            last_transition: 0,
        }
    }

    /// Protokollversion aus der Session Description.
    pub fn start(&mut self, version: u16) -> Vec<Reply> {
        self.active = version;
        self.pending.clear();
        self.reinit(version)
    }

    fn reinit(&mut self, version: u16) -> Vec<Reply> {
        let Some(version) = NonZeroU16::new(version) else {
            if let Some(s) = &mut self.session {
                let _ = s.reset();
            }
            return Vec::new();
        };
        let key = Some(&self.identity.0);
        let ready = match &mut self.session {
            Some(s) => s.reinit(version, self.user, self.group, key).map_err(|e| e.to_string()),
            None => match DaveSession::new(version, self.user, self.group, key) {
                Ok(mut s) => {
                    let done = self.sender.as_ref().map_or(Ok(()), |x| s.set_external_sender(x));
                    self.session = Some(s);
                    done.map_err(|e| e.to_string())
                }
                Err(e) => Err(e.to_string()),
            },
        };
        if let Err(e) = ready {
            log::warn!("Anruf-Verschlüsselung lässt sich nicht vorbereiten: {e}");
            return Vec::new();
        }
        match self.session.as_mut().map(DaveSession::create_key_package) {
            Some(Ok(kp)) => vec![binary(op::KEY_PACKAGE, &[&kp])],
            Some(Err(e)) => {
                log::warn!("Kein Schlüsselpaket: {e}");
                Vec::new()
            }
            None => Vec::new(),
        }
    }

    pub fn users_joined(&mut self, ids: impl IntoIterator<Item = u64>) {
        for id in ids {
            self.members.insert(id);
            self.left.retain(|(_, l)| *l != id);
        }
    }

    pub fn user_left(&mut self, id: u64, now: Instant) {
        if id != self.user && self.members.remove(&id) {
            self.left.push((now, id));
        }
    }

    /// Wer in der Gruppe stehen darf. Beim Beitritt kann jemand noch gelistet sein,
    /// der gerade erst gegangen ist.
    fn known(&mut self, with_left: bool, now: Instant) -> Vec<u64> {
        self.left.retain(|(t, _)| now.duration_since(*t) < GRACE);
        let mut ids: Vec<u64> = self.members.iter().copied().collect();
        if with_left {
            ids.extend(self.left.iter().map(|(_, id)| *id));
        }
        ids
    }

    fn ready(&self, transition: u16) -> Reply {
        Reply::Json(json!({ "op": op::TRANSITION_READY, "d": { "transition_id": transition } }))
    }

    /// JSON-Nachrichten 21, 22 und 24.
    pub fn on_json(&mut self, opcode: u8, d: &Value, now: Instant) -> Vec<Reply> {
        let num = |k: &str| d[k].as_u64().unwrap_or(0) as u16;
        let (transition, version) = (num("transition_id"), num("protocol_version"));
        match opcode {
            op::PREPARE_TRANSITION => {
                self.prepare(transition, version, now);
                if transition == 0 {
                    self.execute(0, now);
                    return Vec::new();
                }
                vec![self.ready(transition)]
            }
            op::EXECUTE_TRANSITION => {
                self.execute(transition, now);
                Vec::new()
            }
            op::PREPARE_EPOCH if d["epoch"].as_u64() == Some(1) => {
                self.pending.clear();
                if self.active == 0 && version > 0 {
                    // Aufrüstung: bis zum Übergang kommt noch Unverschlüsseltes an
                    self.plain_until = Some(now + Duration::from_secs(120));
                }
                self.reinit(version)
            }
            op::PREPARE_EPOCH if transition != 0 => {
                self.prepare(transition, version, now);
                vec![self.ready(transition)]
            }
            _ => Vec::new(),
        }
    }

    fn prepare(&mut self, transition: u16, version: u16, now: Instant) {
        self.pending.insert(transition, version);
        if version == 0 {
            self.plain_until = Some(now + Duration::from_secs(120));
        }
        if let Some(s) = &mut self.session {
            if transition != 0 {
                if let Err(e) = s.prepare_transition(transition, version) {
                    log::warn!("Übergang {transition} lässt sich nicht vorbereiten: {e}");
                }
            }
        }
    }

    fn execute(&mut self, transition: u16, now: Instant) {
        let Some(version) = self.pending.remove(&transition) else { return };
        let before = self.active;
        self.active = version;
        self.last_transition = transition;
        self.rejoining = false;
        self.failures = 0;
        let Some(s) = &mut self.session else { return };
        let done = if transition == 0 { s.prepare_transition(0, version).map(|()| true) } else { s.execute_transition(transition) };
        if let Err(e) = done {
            log::warn!("Übergang {transition} fehlgeschlagen: {e}");
        }
        if before == 0 && version > 0 {
            self.plain_until = Some(now + GRACE);
        }
    }

    /// Binäre Nachrichten 25, 27, 29 und 30 (ohne Laufnummer und Opcode).
    pub fn on_binary(&mut self, opcode: u8, payload: &[u8], now: Instant) -> Vec<Reply> {
        match opcode {
            op::EXTERNAL_SENDER => {
                self.sender = Some(payload.to_vec());
                if let Some(s) = &mut self.session {
                    if let Err(e) = s.set_external_sender(payload) {
                        log::warn!("Absender des Servers abgelehnt: {e}");
                    }
                }
                Vec::new()
            }
            op::PROPOSALS => self.on_proposals(payload, now),
            op::ANNOUNCE_COMMIT | op::WELCOME => {
                let Some((id, message)) = payload.split_first_chunk::<2>() else { return Vec::new() };
                let transition = u16::from_be_bytes(*id);
                let known = self.known(true, now);
                let Some(s) = &mut self.session else { return Vec::new() };
                let result = if opcode == op::WELCOME {
                    s.process_welcome(message, Some(&known)).map(|()| true).map_err(|e| e.to_string())
                } else {
                    s.process_commit(message).map_err(|e| e.to_string())
                };
                match result {
                    Ok(false) => Vec::new(),
                    Ok(true) => self.group_changed(transition, now),
                    Err(e) => {
                        log::warn!("Gruppe des Anrufs ungültig, trete neu bei: {e}");
                        self.rejoin(transition)
                    }
                }
            }
            _ => Vec::new(),
        }
    }

    fn on_proposals(&mut self, payload: &[u8], now: Instant) -> Vec<Reply> {
        let Some((&kind, proposals)) = payload.split_first() else { return Vec::new() };
        let kind = if kind == 0 { ProposalsOperationType::APPEND } else { ProposalsOperationType::REVOKE };
        let known = self.known(false, now);
        let Some(s) = &mut self.session else { return Vec::new() };
        match s.process_proposals(kind, proposals, Some(&known)) {
            Ok(Some(c)) => vec![binary(op::COMMIT_WELCOME, &[&c.commit, c.welcome.as_deref().unwrap_or_default()])],
            Ok(None) => Vec::new(),
            Err(e) => {
                log::warn!("Vorschlag für die Anrufgruppe abgelehnt: {e}");
                Vec::new()
            }
        }
    }

    fn group_changed(&mut self, transition: u16, now: Instant) -> Vec<Reply> {
        let version = self.session.as_ref().map_or(0, |s| s.protocol_version().get());
        self.pending.insert(transition, version);
        if transition == 0 {
            self.execute(0, now);
            return Vec::new();
        }
        if let Some(s) = &mut self.session {
            if let Err(e) = s.prepare_transition(transition, version) {
                log::warn!("Schlüssel für Übergang {transition}: {e}");
            }
        }
        vec![self.ready(transition)]
    }

    /// Meldet dem Server eine unbrauchbare Gruppe und tritt neu bei.
    fn rejoin(&mut self, transition: u16) -> Vec<Reply> {
        self.rejoining = true;
        self.failures = 0;
        let version = self.session.as_ref().map_or(MAX_VERSION, |s| s.protocol_version().get());
        let mut out = vec![Reply::Json(json!({ "op": op::INVALID_COMMIT_WELCOME, "d": { "transition_id": transition } }))];
        out.extend(self.reinit(version));
        out
    }

    /// Nach zu vielen unlesbaren Paketen (siehe [`Undecryptable::Rejoin`]).
    pub fn recover(&mut self) -> Vec<Reply> {
        self.rejoin(self.last_transition)
    }

    // --------------------------------------------------------------- Medien

    /// Verschlüsselt ein kodiertes Bild oder Tonpaket. `None`: jetzt nicht senden.
    pub fn encrypt(&mut self, media: MediaType, codec: Codec, frame: &[u8]) -> Option<Vec<u8>> {
        if self.active == 0 || (media == MediaType::AUDIO && frame == SILENCE) {
            return Some(frame.to_vec());
        }
        let s = self.session.as_mut().filter(|s| s.can_encrypt())?;
        match s.encrypt(media, codec, frame) {
            Ok(f) => Some(f.into_owned()),
            Err(e) => {
                log::debug!("Nicht verschlüsselt, verworfen: {e}");
                None
            }
        }
    }

    pub fn decrypt(&mut self, user: u64, media: MediaType, frame: &[u8], now: Instant) -> Result<Vec<u8>, Undecryptable> {
        if media == MediaType::AUDIO && frame == SILENCE {
            return Ok(frame.to_vec());
        }
        let plain_ok = self.active == 0 || self.plain_until.is_some_and(|t| now < t);
        let marked = frame.ends_with(&[0xFA, 0xFA]);
        if !marked && plain_ok {
            return Ok(frame.to_vec());
        }
        let Some(s) = &mut self.session else {
            return if plain_ok { Ok(frame.to_vec()) } else { Err(Undecryptable::Drop) };
        };
        match s.decrypt(user, media, frame) {
            Ok(f) => {
                self.failures = 0;
                Ok(f)
            }
            Err(e) => {
                log::trace!("Paket von {user} unlesbar: {e}");
                // Während eines Übergangs und ohne Gruppe ist das normal.
                if self.active > 0 && !self.rejoining && self.pending.is_empty() && s.is_ready() {
                    self.failures += 1;
                    if self.failures > MAX_FAILURES {
                        return Err(Undecryptable::Rejoin);
                    }
                }
                Err(Undecryptable::Drop)
            }
        }
    }

    /// Ist der Anruf gerade Ende-zu-Ende verschlüsselt?
    pub fn is_encrypted(&self) -> bool {
        self.active > 0
    }

    /// Können wir gerade verschlüsselt senden (Gruppe steht)?
    pub fn is_established(&self) -> bool {
        self.active > 0 && self.session.as_ref().is_some_and(DaveSession::can_encrypt)
    }

    /// 30-stelliger Code, der bei allen Teilnehmern gleich sein muss.
    pub fn privacy_code(&self) -> Option<String> {
        self.session.as_ref().filter(|_| self.active > 0)?.voice_privacy_code().map(str::to_string)
    }

    /// 45-stelliger Code zum Abgleich mit einer Person.
    pub fn verification_code(&self, user: u64) -> Option<String> {
        self.session.as_ref().filter(|_| self.active > 0)?.get_verification_code(user).ok()
    }
}
