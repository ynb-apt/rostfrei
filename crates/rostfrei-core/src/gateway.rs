//! Discord-Gateway (WebSocket): Verbindung, Heartbeat, Identify/Resume,
//! automatische Neuverbindung und zlib-Stream-Dekompression.

use std::time::Duration;

use flate2::{Decompress, FlushDecompress};
use futures_util::{SinkExt, Stream, StreamExt};
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio::time::{interval_at, Instant, MissedTickBehavior};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::{self, Message};

use crate::i18n::{tr, trf};
use crate::proxy::Proxy;
use crate::{testserver, ClientInfo};

pub const GATEWAY_URL: &str = "wss://gateway.discord.gg";
const GATEWAY_QUERY: &str = "/?v=9&encoding=json&compress=zlib-stream";

/// Gateway-Fähigkeiten. Bewusst ohne „passive guilds“, damit für alle Server
/// vollständige MESSAGE_CREATE-Events kommen, und ohne Protobuf-Einstellungen.
///  1 = LAZY_USER_NOTES, 4 = VERSIONED_READ_STATES,
///  8 = VERSIONED_USER_GUILD_SETTINGS, 16 = DEDUPE_USER_OBJECTS,
///  4096 = AUTO_CALL_CONNECT (laufende Anrufe kommen nach dem Verbinden von selbst)
pub const CAPABILITIES: u64 = 1 | 4 | 8 | 16 | 4096;

#[derive(Debug, Clone)]
pub struct IdentifyOptions {
    /// `unknown` übernimmt den zuletzt gesetzten Status, sonst z. B. `invisible`.
    pub status: String,
    /// Verbindung über diesen Proxy aufbauen (z. B. Tor); nie am Proxy vorbei.
    pub proxy: Option<Proxy>,
}

impl Default for IdentifyOptions {
    fn default() -> Self {
        Self {
            status: "unknown".into(),
            proxy: None,
        }
    }
}

#[derive(Debug)]
pub enum GatewayEvent {
    Connecting {
        attempt: u32,
    },
    Ready(Value),
    Resumed,
    Dispatch {
        name: String,
        data: Value,
    },
    Disconnected {
        code: Option<u16>,
        reason: String,
        retry_in: Option<Duration>,
    },
    /// Token ungültig (Close-Code 4004) – Neuanmeldung nötig.
    AuthFailed,
}

#[derive(Debug)]
enum Command {
    Send(Value),
    Shutdown,
}

/// Steuert eine laufende Gateway-Verbindung. Günstig klonbar.
#[derive(Clone, Debug)]
pub struct GatewayHandle {
    tx: mpsc::UnboundedSender<Command>,
}

impl GatewayHandle {
    pub fn send(&self, payload: Value) -> bool {
        self.tx.send(Command::Send(payload)).is_ok()
    }

    /// Trennt die Verbindung und beendet die Sitzung (Close-Code 1000).
    pub fn shutdown(&self) {
        let _ = self.tx.send(Command::Shutdown);
    }

    /// Fordert Mitgliedsdaten (Spitzname, Rollen) für bestimmte Nutzer an.
    pub fn request_members(&self, guild_id: &str, user_ids: &[String]) {
        if user_ids.is_empty() {
            return;
        }
        for chunk in user_ids.chunks(100) {
            self.send(json!({
                "op": 8,
                "d": { "guild_id": guild_id, "user_ids": chunk, "presences": false }
            }));
        }
    }

    /// Sucht Mitglieder eines Servers nach Namensanfang (für @-Erwähnungen).
    /// Die Antwort kommt als GUILD_MEMBERS_CHUNK.
    pub fn search_members(&self, guild_id: &str, query: &str, limit: u8) {
        let query: String = query.chars().take(32).collect();
        self.send(json!({
            "op": 8,
            "d": { "guild_id": [guild_id], "query": query, "limit": limit.clamp(1, 25), "presences": false }
        }));
    }

    /// Abonniert Tipp-Hinweise und Threads eines Servers (Opcode 37).
    pub fn subscribe_guild(&self, guild_id: &str) {
        self.send(json!({
            "op": 37,
            "d": { "subscriptions": { guild_id: { "typing": true, "threads": true, "activities": false } } }
        }));
    }

    /// Sprachkanal oder Anruf betreten, wechseln oder (ohne Kanal) verlassen (Opcode 4).
    /// `flags: 0` lehnt Mitschnitte („Clips“) der eigenen Stimme durch andere ab.
    pub fn voice_state(&self, guild_id: Option<&str>, channel_id: Option<&str>, mute: bool, deaf: bool, video: bool) {
        self.send(json!({
            "op": 4,
            "d": { "guild_id": guild_id, "channel_id": channel_id, "self_mute": mute, "self_deaf": deaf, "self_video": video, "flags": 0 }
        }));
    }

    /// Status-Texte und Startzeiten der Sprachkanäle eines Servers anfragen (Opcode 43).
    pub fn request_channel_info(&self, guild_id: &str) {
        self.send(json!({ "op": 43, "d": { "guild_id": guild_id, "fields": ["status", "voice_start_time"] } }));
    }

    /// Eigene Übertragung starten (Opcode 18).
    pub fn stream_create(&self, guild_id: Option<&str>, channel_id: &str) {
        let kind = if guild_id.is_some() { "guild" } else { "call" };
        self.send(json!({
            "op": 18,
            "d": { "type": kind, "guild_id": guild_id, "channel_id": channel_id, "preferred_region": null }
        }));
    }

    /// Übertragung ansehen (Opcode 20) bzw. beenden – die eigene oder das Zusehen (Opcode 19).
    pub fn stream_watch(&self, stream_key: &str, watch: bool) {
        self.send(json!({ "op": if watch { 20 } else { 19 }, "d": { "stream_key": stream_key } }));
    }

    /// Eigene Übertragung anhalten oder fortsetzen (Opcode 22).
    pub fn stream_paused(&self, stream_key: &str, paused: bool) {
        self.send(json!({ "op": 22, "d": { "stream_key": stream_key, "paused": paused } }));
    }

    /// Mitgliederliste eines Kanals abonnieren: Bereiche à 100 Einträge, z. B.
    /// `[[0, 99], [100, 199]]`. Ersetzt die zuvor abonnierten Bereiche des Servers.
    pub fn subscribe_member_list(&self, guild_id: &str, channel_id: &str, ranges: &[[u32; 2]]) {
        self.send(json!({
            "op": 37,
            "d": { "subscriptions": { guild_id: {
                "typing": true, "threads": true, "activities": true,
                "channels": { channel_id: ranges }
            } } }
        }));
    }

    /// Abo der Mitgliederliste eines Servers beenden.
    pub fn unsubscribe_member_list(&self, guild_id: &str) {
        self.send(json!({
            "op": 37,
            "d": { "subscriptions": { guild_id: { "typing": true, "threads": true, "activities": false, "channels": {} } } }
        }));
    }

    /// Präsenz ändern: Status und Aktivitäten (z. B. der Status-Text als Typ 4). `since`:
    /// seit wann abwesend (ms, sonst 0). Mit `afk` schickt Discord Mitteilungen auch ans Handy.
    pub fn set_presence(&self, status: &str, activities: Value, since: u64, afk: bool) {
        self.send(json!({
            "op": 3,
            "d": { "status": status, "since": since, "activities": activities, "afk": afk }
        }));
    }
}

/// Erzeugt eine Gateway-Verbindung. `Gateway::run` muss auf einer
/// Tokio-Runtime gestartet werden; Ereignisse kommen über den Receiver.
pub fn connect(
    token: String,
    info: ClientInfo,
    options: IdentifyOptions,
) -> (GatewayHandle, Gateway, mpsc::UnboundedReceiver<GatewayEvent>) {
    let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
    let (ev_tx, ev_rx) = mpsc::unbounded_channel();
    let gateway = Gateway {
        token,
        info,
        options,
        cmd_rx,
        ev_tx,
    };
    (GatewayHandle { tx: cmd_tx }, gateway, ev_rx)
}

pub struct Gateway {
    token: String,
    info: ClientInfo,
    options: IdentifyOptions,
    cmd_rx: mpsc::UnboundedReceiver<Command>,
    ev_tx: mpsc::UnboundedSender<GatewayEvent>,
}

struct Resume {
    session_id: String,
    url: String,
}

enum Outcome {
    Shutdown,
    AuthFailed,
    Fatal(u16, String),
    Reconnect {
        code: Option<u16>,
        resumable: bool,
        reason: String,
        delay: Option<Duration>,
        was_ready: bool,
    },
}

impl Outcome {
    fn reconnect(reason: impl Into<String>, resumable: bool) -> Self {
        Outcome::Reconnect {
            code: None,
            resumable,
            reason: reason.into(),
            delay: None,
            was_ready: false,
        }
    }
}

impl Gateway {
    pub async fn run(mut self) {
        let mut resume: Option<Resume> = None;
        let mut seq: Option<u64> = None;
        let mut failures: u32 = 0;

        loop {
            let _ = self.ev_tx.send(GatewayEvent::Connecting {
                attempt: failures + 1,
            });
            match self.connect_once(&mut resume, &mut seq).await {
                Outcome::Shutdown => return,
                Outcome::AuthFailed => {
                    let _ = self.ev_tx.send(GatewayEvent::AuthFailed);
                    return;
                }
                Outcome::Fatal(code, reason) => {
                    let _ = self.ev_tx.send(GatewayEvent::Disconnected {
                        code: Some(code),
                        reason,
                        retry_in: None,
                    });
                    return;
                }
                Outcome::Reconnect {
                    code,
                    resumable,
                    reason,
                    delay,
                    was_ready,
                } => {
                    if !resumable {
                        resume = None;
                        seq = None;
                    }
                    failures = if was_ready { 0 } else { failures + 1 };
                    let wait = delay.unwrap_or_else(|| backoff(failures));
                    log::info!("Gateway getrennt ({reason}), neuer Versuch in {wait:?}");
                    let _ = self.ev_tx.send(GatewayEvent::Disconnected {
                        code,
                        reason,
                        retry_in: Some(wait),
                    });
                    if !self.sleep_or_shutdown(wait).await {
                        return;
                    }
                }
            }
        }
    }

    /// Wartet `wait`; liefert `false`, wenn währenddessen beendet wurde.
    async fn sleep_or_shutdown(&mut self, wait: Duration) -> bool {
        let sleep = tokio::time::sleep(wait);
        tokio::pin!(sleep);
        loop {
            tokio::select! {
                _ = &mut sleep => return true,
                cmd = self.cmd_rx.recv() => match cmd {
                    None | Some(Command::Shutdown) => return false,
                    Some(Command::Send(_)) => {} // offline: verwerfen
                }
            }
        }
    }

    fn identify_payload(&self) -> Value {
        json!({
            "op": 2,
            "d": {
                "token": self.token,
                "capabilities": CAPABILITIES,
                "properties": self.info.properties(),
                "presence": {
                    "status": self.options.status,
                    "since": 0,
                    "activities": [],
                    "afk": false
                },
                "compress": false,
                "client_state": { "guild_versions": {} }
            }
        })
    }

    async fn connect_once(&mut self, resume: &mut Option<Resume>, seq: &mut Option<u64>) -> Outcome {
        let base = match testserver::addresses() {
            Some((_, gateway)) => gateway.to_string(),
            None => resume.as_ref().map_or_else(|| GATEWAY_URL.to_string(), |r| r.url.clone()),
        };
        let url = format!("{}{}", base.trim_end_matches('/'), GATEWAY_QUERY);

        let mut request = match url.into_client_request() {
            Ok(r) => r,
            Err(e) => return Outcome::reconnect(trf("core.gateway.badUrl", &[("detail", &e)]), false),
        };
        if let Ok(ua) = HeaderValue::from_str(&self.info.user_agent) {
            request.headers_mut().insert("User-Agent", ua);
        }
        request
            .headers_mut()
            .insert("Origin", HeaderValue::from_static("https://discord.com"));

        let proxy = self.options.proxy.clone();
        let connected = tokio::time::timeout(
            if proxy.is_some() { crate::proxy::CONNECT_TIMEOUT + Duration::from_secs(10) } else { Duration::from_secs(20) },
            async move {
                let Some(proxy) = proxy else {
                    return tokio_tungstenite::connect_async(request).await;
                };
                let host = request.uri().host().unwrap_or_default().to_string();
                let port = request.uri().port_u16().unwrap_or(443);
                let stream = proxy.connect(&host, port).await.map_err(tungstenite::Error::Io)?;
                tokio_tungstenite::client_async_tls_with_config(request, stream, None, None).await
            },
        )
        .await;
        let ws = match connected {
            Ok(Ok((ws, _))) => ws,
            Ok(Err(e)) => return Outcome::reconnect(trf("core.gateway.connectFailed", &[("detail", &e)]), true),
            Err(_) => return Outcome::reconnect(tr("core.gateway.connectTimeout"), true),
        };
        let (mut sink, mut stream) = ws.split();
        let mut inflater = Inflater::new();

        // 1) Hello abwarten
        let hello = match tokio::time::timeout(
            Duration::from_secs(20),
            next_payload(&mut stream, &mut inflater),
        )
        .await
        {
            Ok(Some(v)) if v["op"] == 10 => v,
            Ok(_) => return Outcome::reconnect(tr("core.gateway.noHello"), true),
            Err(_) => return Outcome::reconnect(tr("core.gateway.helloTimeout"), true),
        };
        let interval_ms = hello["d"]["heartbeat_interval"]
            .as_u64()
            .unwrap_or(41_250)
            .max(1_000);

        // 2) Identify oder Resume
        let first = match resume.as_ref() {
            Some(r) => json!({
                "op": 6,
                "d": { "token": self.token, "session_id": r.session_id, "seq": *seq }
            }),
            None => self.identify_payload(),
        };
        if sink.send(Message::text(first.to_string())).await.is_err() {
            return Outcome::reconnect(tr("core.gateway.sendFailed"), true);
        }

        // 3) Hauptschleife
        let interval = Duration::from_millis(interval_ms);
        let jitter = interval.mul_f64(fastrand::f64());
        let mut heartbeat = interval_at(Instant::now() + jitter, interval);
        heartbeat.set_missed_tick_behavior(MissedTickBehavior::Delay);
        let mut awaiting_ack = false;
        let mut was_ready = false;

        loop {
            tokio::select! {
                _ = heartbeat.tick() => {
                    if awaiting_ack {
                        let _ = sink.send(close_frame(4000, "zombie")).await;
                        return Outcome::Reconnect {
                            code: None, resumable: true, was_ready,
                            reason: tr("core.gateway.noHeartbeatAck"),
                            delay: Some(Duration::from_millis(500)),
                        };
                    }
                    let hb = json!({"op": 1, "d": *seq});
                    if sink.send(Message::text(hb.to_string())).await.is_err() {
                        return Outcome::Reconnect { code: None, resumable: true, was_ready,
                            reason: tr("core.gateway.heartbeatFailed"), delay: None };
                    }
                    awaiting_ack = true;
                }

                msg = stream.next() => {
                    let text = match msg {
                        Some(Ok(Message::Binary(b))) => match inflater.push(&b) {
                            Ok(Some(t)) => t,
                            Ok(None) => continue,
                            Err(e) => {
                                let _ = sink.send(close_frame(4000, "inflate")).await;
                                return Outcome::Reconnect { code: None, resumable: false, was_ready,
                                    reason: trf("core.gateway.decompressFailed", &[("detail", &e)]), delay: None };
                            }
                        },
                        Some(Ok(Message::Text(t))) => t.to_string(),
                        Some(Ok(Message::Close(frame))) => return close_outcome(frame, was_ready),
                        Some(Ok(_)) => continue,
                        Some(Err(e)) => return Outcome::Reconnect { code: None, resumable: true, was_ready,
                            reason: trf("core.gateway.connectionError", &[("detail", &e)]), delay: None },
                        None => return Outcome::Reconnect { code: None, resumable: true, was_ready,
                            reason: tr("core.gateway.closed"), delay: None },
                    };

                    let mut payload: Value = match serde_json::from_str(&text) {
                        Ok(v) => v,
                        Err(e) => { log::warn!("Ungültiges Gateway-JSON: {e}"); continue; }
                    };
                    match payload["op"].as_u64() {
                        Some(0) => {
                            if let Some(s) = payload["s"].as_u64() { *seq = Some(s); }
                            let name = payload["t"].as_str().unwrap_or_default().to_string();
                            let data = payload.get_mut("d").map(Value::take).unwrap_or(Value::Null);
                            match name.as_str() {
                                "READY" => {
                                    was_ready = true;
                                    if let Some(session_id) = data["session_id"].as_str() {
                                        *resume = Some(Resume {
                                            session_id: session_id.to_string(),
                                            url: resume_url(data["resume_gateway_url"].as_str()),
                                        });
                                    }
                                    let _ = self.ev_tx.send(GatewayEvent::Ready(data));
                                }
                                "RESUMED" => {
                                    was_ready = true;
                                    let _ = self.ev_tx.send(GatewayEvent::Resumed);
                                }
                                _ => { let _ = self.ev_tx.send(GatewayEvent::Dispatch { name, data }); }
                            }
                        }
                        Some(1) => {
                            let hb = json!({"op": 1, "d": *seq});
                            let _ = sink.send(Message::text(hb.to_string())).await;
                        }
                        Some(7) => {
                            let _ = sink.send(close_frame(4000, "reconnect")).await;
                            return Outcome::Reconnect { code: None, resumable: true, was_ready,
                                reason: tr("core.gateway.reconnectRequested"), delay: Some(Duration::from_millis(250)) };
                        }
                        Some(9) => {
                            let resumable = payload["d"].as_bool().unwrap_or(false);
                            let _ = sink.send(close_frame(4000, "invalid session")).await;
                            return Outcome::Reconnect { code: None, resumable, was_ready: false,
                                reason: tr("core.gateway.invalidSession"),
                                delay: Some(Duration::from_millis(1000 + fastrand::u64(0..4000))) };
                        }
                        Some(11) => awaiting_ack = false,
                        _ => {}
                    }
                }

                cmd = self.cmd_rx.recv() => match cmd {
                    Some(Command::Send(v)) => {
                        if sink.send(Message::text(v.to_string())).await.is_err() {
                            return Outcome::Reconnect { code: None, resumable: true, was_ready,
                                reason: tr("core.gateway.sendFailed"), delay: None };
                        }
                    }
                    Some(Command::Shutdown) | None => {
                        let _ = sink.send(close_frame(1000, "")).await;
                        let _ = sink.close().await;
                        return Outcome::Shutdown;
                    }
                }
            }
        }
    }
}

/// Wiederaufnahme-Adresse aus READY – nur Discords eigene Gateways zulassen.
fn resume_url(candidate: Option<&str>) -> String {
    let allowed = candidate.filter(|u| {
        let Some(rest) = u.strip_prefix("wss://") else { return false };
        let host = rest.split(['/', '?', ':']).next().unwrap_or_default();
        let label = host.strip_suffix(".discord.gg").unwrap_or_default();
        !label.is_empty()
            && label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
            && !label.starts_with('.')
            && !label.ends_with('.')
    });
    allowed.unwrap_or(GATEWAY_URL).to_string()
}

fn close_frame(code: u16, reason: &str) -> Message {
    Message::Close(Some(CloseFrame {
        code: CloseCode::from(code),
        reason: reason.to_string().into(),
    }))
}

fn close_outcome(frame: Option<CloseFrame>, was_ready: bool) -> Outcome {
    let code: u16 = frame.as_ref().map(|f| u16::from(f.code)).unwrap_or(1006);
    let reason = frame
        .as_ref()
        .map(|f| f.reason.to_string())
        .filter(|r| !r.is_empty())
        .unwrap_or_else(|| trf("core.gateway.closedCode", &[("code", &code)]));
    match code {
        4004 => Outcome::AuthFailed,
        4010..=4014 => Outcome::Fatal(code, reason),
        4007 | 4009 => Outcome::Reconnect {
            code: Some(code),
            resumable: false,
            reason,
            delay: None,
            was_ready,
        },
        4001 | 4002 => Outcome::Reconnect {
            code: Some(code),
            resumable: false,
            reason,
            delay: Some(Duration::from_secs(2)),
            was_ready,
        },
        _ => Outcome::Reconnect {
            code: Some(code),
            resumable: true,
            reason,
            delay: None,
            was_ready,
        },
    }
}

fn backoff(failures: u32) -> Duration {
    let base_ms: u64 = match failures {
        0 => 500,
        1 => 1_500,
        2 => 4_000,
        3 => 8_000,
        4 => 15_000,
        5 => 30_000,
        _ => 60_000,
    };
    Duration::from_millis(base_ms + fastrand::u64(0..=base_ms / 2))
}

async fn next_payload<S>(stream: &mut S, inflater: &mut Inflater) -> Option<Value>
where
    S: Stream<Item = Result<Message, tungstenite::Error>> + Unpin,
{
    while let Some(msg) = stream.next().await {
        let text = match msg.ok()? {
            Message::Binary(b) => match inflater.push(&b) {
                Ok(Some(t)) => t,
                Ok(None) => continue,
                Err(_) => return None,
            },
            Message::Text(t) => t.to_string(),
            Message::Close(_) => return None,
            _ => continue,
        };
        return serde_json::from_str(&text).ok();
    }
    None
}

/// Dekomprimiert den `zlib-stream`-Transport: ein durchgehender zlib-Kontext
/// pro Verbindung, jede Nachricht endet mit `00 00 FF FF`.
pub(crate) struct Inflater {
    buffer: Vec<u8>,
    z: Decompress,
}

impl Inflater {
    pub(crate) fn new() -> Self {
        Self {
            buffer: Vec::new(),
            z: Decompress::new(true),
        }
    }

    pub(crate) fn push(&mut self, data: &[u8]) -> Result<Option<String>, String> {
        self.buffer.extend_from_slice(data);
        if self.buffer.len() < 4 || !self.buffer.ends_with(&[0x00, 0x00, 0xff, 0xff]) {
            return Ok(None);
        }
        let mut out: Vec<u8> = Vec::with_capacity(self.buffer.len() * 4 + 1024);
        let mut input: &[u8] = &self.buffer;
        loop {
            if out.capacity() - out.len() < 32 * 1024 {
                out.reserve(128 * 1024);
            }
            let in_before = self.z.total_in();
            let out_before = out.len();
            self.z
                .decompress_vec(input, &mut out, FlushDecompress::Sync)
                .map_err(|e| e.to_string())?;
            let consumed = (self.z.total_in() - in_before) as usize;
            input = &input[consumed..];
            let produced = out.len() - out_before;
            if input.is_empty() && out.len() < out.capacity() {
                break;
            }
            if consumed == 0 && produced == 0 {
                break;
            }
        }
        self.buffer.clear();
        String::from_utf8(out).map(Some).map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{Compress, Compression, FlushCompress};

    #[test]
    fn resume_url_only_discord() {
        let ok = "wss://gateway-us-east1-b.discord.gg";
        assert_eq!(resume_url(Some(ok)), ok);
        assert_eq!(resume_url(Some("wss://gateway.discord.gg/?v=9")), "wss://gateway.discord.gg/?v=9");
        for bad in [
            "wss://evil.example",
            "wss://discord.gg.evil.example",
            "wss://evildiscord.gg",
            "wss://.discord.gg",
            "ws://gateway.discord.gg",
            "wss://user@evil.example/.discord.gg",
        ] {
            assert_eq!(resume_url(Some(bad)), GATEWAY_URL, "{bad}");
        }
        assert_eq!(resume_url(None), GATEWAY_URL);
    }

    /// Simuliert den Discord-Transport: ein Kompressor, Sync-Flush pro Nachricht.
    fn compress_messages(msgs: &[&str]) -> Vec<Vec<u8>> {
        let mut c = Compress::new(Compression::default(), true);
        msgs.iter()
            .map(|m| {
                let mut out = Vec::with_capacity(m.len() + 1024);
                c.compress_vec(m.as_bytes(), &mut out, FlushCompress::Sync).unwrap();
                out
            })
            .collect()
    }

    #[test]
    fn inflater_handles_stream_and_fragments() {
        let big = format!("{{\"op\":0,\"t\":\"READY\",\"d\":\"{}\"}}", "x".repeat(300_000));
        let msgs = ["{\"op\":10,\"d\":{\"heartbeat_interval\":41250}}", big.as_str(), "{\"op\":11}"];
        let frames = compress_messages(&msgs);
        let mut inf = Inflater::new();

        assert_eq!(inf.push(&frames[0]).unwrap().as_deref(), Some(msgs[0]));

        // Große Nachricht in Stücken
        let (a, b) = frames[1].split_at(frames[1].len() / 2);
        assert_eq!(inf.push(a).unwrap(), None);
        assert_eq!(inf.push(b).unwrap().as_deref(), Some(msgs[1]));

        assert_eq!(inf.push(&frames[2]).unwrap().as_deref(), Some(msgs[2]));
    }

    /// Live-Test ohne Anmeldung: Verbindung + zlib-Stream bis zum Hello.
    /// Ausführen mit `cargo test -p rostfrei-core -- --ignored live_hello`.
    #[tokio::test]
    #[ignore]
    async fn live_hello() {
        crate::init_crypto();
        let url = format!("{GATEWAY_URL}{GATEWAY_QUERY}");
        let (ws, _) = tokio_tungstenite::connect_async(url).await.expect("Verbindung");
        let (_sink, mut stream) = ws.split();
        let mut inflater = Inflater::new();
        let hello = next_payload(&mut stream, &mut inflater).await.expect("Hello");
        assert_eq!(hello["op"], 10);
        let interval = hello["d"]["heartbeat_interval"].as_u64().unwrap();
        println!("Hello erhalten, heartbeat_interval = {interval} ms");
        assert!(interval > 1000);
    }

    #[test]
    fn identify_contains_capabilities_and_no_tracking() {
        let (_h, gw, _rx) = connect("tok".into(), ClientInfo::new("de", None), IdentifyOptions::default());
        let p = gw.identify_payload();
        assert_eq!(p["op"], 2);
        assert_eq!(p["d"]["capabilities"], CAPABILITIES);
        assert_eq!(p["d"]["presence"]["status"], "unknown");
        assert!(p["d"]["properties"].get("client_launch_id").is_none());
    }
}
