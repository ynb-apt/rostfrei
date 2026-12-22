//! Verbindung zu einem Voice-Server: Anmeldung und Absprachen über WebSocket,
//! Ton und Bild über UDP.
//!
//! Zwei Aufgaben laufen nebeneinander: die Steuerung (WebSocket, mit
//! Wiederaufnahme nach Abbrüchen) und die Medien (UDP). Reißt nur der WebSocket
//! ab, laufen Ton und Bild währenddessen weiter.

use std::collections::{HashMap, VecDeque};
use std::net::Ipv4Addr;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Map, Value};
use tokio::sync::mpsc;
use tokio::time::{interval, sleep, timeout, MissedTickBehavior};
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::Message;

use crate::codec::{FRAME, SILENCE};
use crate::dave::{Codec, Dave, Identity, MediaType, Reply, Undecryptable, MAX_VERSION};
use crate::mixer::{LinkId, Mixer};
use crate::rtp::{self, ext, Header, Packet, Rtcp};
use crate::transport::{Mode, Transport};
use crate::video::{self, Outgoing, StreamIds, VideoCodec};

const GATEWAY_VERSION: u8 = 9;
const OPUS: u8 = 120;
const SETUP_TIMEOUT: Duration = Duration::from_secs(15);
/// Höchstens so oft wird eine abgerissene Verbindung wieder aufgenommen.
const MAX_ATTEMPTS: u32 = 6;

const PING_MAGIC: u32 = 0x1337_CAFE;
const PONG_MAGIC: u32 = 0x1337_F00D;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Purpose {
    /// Anruf oder Sprachkanal
    Call,
    /// Übertragung einer anderen Person ansehen
    Watch,
    /// Eigene Bildschirmübertragung
    Share,
}

#[derive(Clone)]
pub struct ConnectInfo {
    pub purpose: Purpose,
    pub server_id: u64,
    pub channel_id: u64,
    pub user_id: u64,
    pub session_id: String,
    pub token: String,
    pub endpoint: String,
    /// Kennung der Verschlüsselungsgruppe: Kanal bzw. bei Übertragungen `rtc_server_id - 1`
    pub group: u64,
    pub identity: Arc<Identity>,
    /// Was die Oberfläche abspielen bzw. aufnehmen kann, Bevorzugtes zuerst
    pub decode: Vec<VideoCodec>,
    pub encode: Vec<VideoCodec>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CloseReason {
    /// Selbst aufgelegt
    Left,
    /// Sitzung ungültig: über das Haupt-Gateway neu beitreten
    Rejoin,
    /// Entfernt, verschoben oder Kanal gelöscht
    Disconnected,
    CallEnded,
    /// Der Server verlangt eine Verschlüsselung, die hier fehlt
    EncryptionRequired,
    /// UDP kommt nicht durch (Firewall)
    NoRoute,
    Failed(String),
}

/// Bildstrom einer anderen Person
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct RemoteVideo {
    pub ssrc: u32,
    pub quality: u8,
    pub active: bool,
}

/// Fertig entschlüsseltes, noch kodiertes Bild
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VideoFrame {
    pub user: u64,
    pub ssrc: u32,
    pub kind: VideoCodec,
    /// Bezeichnung für WebCodecs, nur bei Schlüsselbildern
    pub codec: String,
    pub key: bool,
    /// Zeitstempel in Mikrosekunden (beginnt irgendwo)
    pub micros: u64,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetStats {
    pub ping_ms: Option<u32>,
    /// Verlust in Prozent über die letzten Sekunden
    pub loss: f32,
}

#[derive(Debug, Clone, PartialEq)]
pub enum LinkEvent {
    Connected,
    Reconnecting,
    Closed(CloseReason),
    Secure { encrypted: bool, code: Option<String> },
    Video { user: u64, streams: Vec<RemoteVideo> },
    Frame(VideoFrame),
    /// Ein Zuschauer braucht ein neues Schlüsselbild
    KeyframeWanted,
    /// Empfohlene Bitrate für den eigenen Videostrom
    Bitrate(u32),
    /// Format, in dem gesendet werden soll
    SendCodec(VideoCodec),
    /// 0 = niemand sieht zu, 100 = volle Qualität
    Wanted(u8),
    Stats(NetStats),
}

pub type EventSink = Arc<dyn Fn(LinkId, LinkEvent) + Send + Sync>;

/// Eigenschaften des eigenen Videostroms
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VideoParams {
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub bitrate: u32,
}

enum Control {
    Speaking(bool),
    /// Neuer eigener Videostrom oder `None` = aus
    Video(Option<VideoParams>),
    Wants(HashMap<u32, u8>),
    RecoverKeys,
    Leave,
}

enum Media {
    Start { codec: VideoCodec, bitrate: u32 },
    Stop,
    Frame { data: Vec<u8>, key: bool, micros: u64 },
    Keyframe(u32),
    Forget(u32),
}

pub(crate) fn lock<T: ?Sized>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Eine UDP-Sitzung: gilt von „Ready“ bis zur nächsten Neuanmeldung.
struct Session {
    socket: std::net::UdpSocket,
    transport: Transport,
    ssrc: u32,
    stream: Option<StreamIds>,
    media: mpsc::UnboundedSender<Media>,
}

impl Session {
    fn send(&self, (mut packet, clear): Outgoing) {
        if self.transport.seal(&mut packet, clear) {
            // Voller Sendepuffer oder kurz kein Netz: Echtzeitdaten verfallen einfach
            let _ = self.socket.send(&packet);
        }
    }
}

#[derive(Default)]
struct VoiceOut {
    sequence: u16,
    timestamp: u32,
    last: Option<Instant>,
    talking: bool,
    silence_left: u8,
    packets: u32,
    bytes: u32,
}

/// Wem welcher Strom gehört
#[derive(Default)]
struct Directory {
    audio: HashMap<u32, u64>,
    video: HashMap<u32, u64>,
    rtx: HashMap<u32, u32>,
    wants: HashMap<u32, u8>,
}

pub struct Link {
    pub id: LinkId,
    pub purpose: Purpose,
    mixer: Arc<Mixer>,
    sink: EventSink,
    control: mpsc::UnboundedSender<Control>,
    session: Mutex<Option<Arc<Session>>>,
    dave: Mutex<Dave>,
    out: Mutex<VoiceOut>,
    directory: Mutex<Directory>,
    security: Mutex<Option<(bool, Option<String>)>>,
    video: Mutex<Option<VideoParams>>,
    codec: Mutex<VideoCodec>,
}

impl Link {
    /// Startet die Verbindung im Hintergrund (braucht eine laufende Tokio-Umgebung).
    pub fn connect(id: LinkId, info: ConnectInfo, mixer: Arc<Mixer>, sink: EventSink, runtime: &tokio::runtime::Handle) -> Arc<Self> {
        let (control, rx) = mpsc::unbounded_channel();
        if info.purpose == Purpose::Watch {
            mixer.mark_stream(id);
        }
        let link = Arc::new(Self {
            id,
            purpose: info.purpose,
            mixer,
            sink,
            control,
            session: Mutex::new(None),
            dave: Mutex::new(Dave::new(info.user_id, info.group, info.identity.clone())),
            out: Mutex::new(VoiceOut {
                sequence: fastrand::u16(..),
                timestamp: fastrand::u32(..),
                ..VoiceOut::default()
            }),
            directory: Mutex::default(),
            security: Mutex::new(None),
            video: Mutex::new(None),
            codec: Mutex::new(info.encode.first().copied().unwrap_or(VideoCodec::H264)),
        });
        runtime.spawn(run(link.clone(), info, rx));
        link
    }

    fn emit(&self, event: LinkEvent) {
        (self.sink)(self.id, event);
    }

    fn session(&self) -> Option<Arc<Session>> {
        lock(&self.session).clone()
    }

    pub fn is_connected(&self) -> bool {
        lock(&self.session).is_some()
    }

    pub fn leave(&self) {
        let _ = self.control.send(Control::Leave);
    }

    // ------------------------------------------------------------ Senden: Ton

    /// Sendet ein Opus-Paket von 20 ms.
    pub fn send_audio(&self, opus: &[u8]) {
        let Some(session) = self.session().filter(|_| self.purpose != Purpose::Watch) else { return };
        let mut out = lock(&self.out);
        let now = Instant::now();
        if !out.talking {
            out.talking = true;
            // Die RTP-Zeit läuft in Sprechpausen weiter
            let pause = out.last.map_or(0, |t| now.duration_since(t).as_millis() as u32 / 20);
            out.timestamp = out.timestamp.wrapping_add(pause.saturating_sub(1) * FRAME as u32);
            let _ = self.control.send(Control::Speaking(true));
        }
        out.silence_left = 5;
        out.last = Some(now);
        let encrypted = lock(&self.dave).encrypt(MediaType::AUDIO, Codec::OPUS, opus);
        match encrypted {
            Some(payload) => self.send_opus(&session, &mut out, &payload),
            None => out.timestamp = out.timestamp.wrapping_add(FRAME as u32),
        }
    }

    /// Alle 20 ms aufrufen, solange nicht gesprochen wird: beendet den Beitrag
    /// mit fünf Paketen Stille.
    pub fn send_quiet(&self) {
        let mut out = lock(&self.out);
        if !out.talking {
            return;
        }
        if let Some(session) = self.session() {
            out.last = Some(Instant::now());
            self.send_opus(&session, &mut out, &SILENCE);
        }
        out.silence_left = out.silence_left.saturating_sub(1);
        if out.silence_left == 0 {
            out.talking = false;
            let _ = self.control.send(Control::Speaking(false));
        }
    }

    /// Beendet einen Beitrag sofort (Mikrofon wurde geschlossen).
    pub fn finish_speaking(&self) {
        while lock(&self.out).talking {
            self.send_quiet();
        }
    }

    pub fn is_talking(&self) -> bool {
        lock(&self.out).talking
    }

    fn send_opus(&self, session: &Session, out: &mut VoiceOut, payload: &[u8]) {
        let header = Header { payload_type: OPUS, marker: false, sequence: out.sequence, timestamp: out.timestamp, ssrc: session.ssrc };
        out.sequence = out.sequence.wrapping_add(1);
        out.timestamp = out.timestamp.wrapping_add(FRAME as u32);
        out.packets = out.packets.wrapping_add(1);
        out.bytes = out.bytes.wrapping_add(payload.len() as u32);
        // Ton einer Übertragung ist keine Stimme; so zeigt niemand „spricht“ an.
        let share: &[(u8, &[u8])] = &[(ext::SPEAKING, &[0b001])];
        session.send(rtp::build(header, if self.purpose == Purpose::Share { share } else { &[] }, payload));
    }

    // ----------------------------------------------------------- Senden: Bild

    /// Kündigt den eigenen Videostrom an oder beendet ihn.
    pub fn set_video(&self, params: Option<VideoParams>) {
        *lock(&self.video) = params;
        let _ = self.control.send(Control::Video(params));
        if let Some(s) = self.session() {
            let _ = s.media.send(match params {
                Some(p) => Media::Start { codec: self.send_codec(), bitrate: p.bitrate },
                None => Media::Stop,
            });
        }
    }

    pub fn send_codec(&self) -> VideoCodec {
        *lock(&self.codec)
    }

    /// Kodiertes Bild aus der Oberfläche.
    pub fn send_frame(&self, data: &[u8], description: Option<&[u8]>, key: bool, micros: u64) {
        if let Some(s) = self.session() {
            let data = match self.send_codec() {
                VideoCodec::H264 => video::to_annex_b(data, description),
                VideoCodec::Vp8 => data.to_vec(),
            };
            let _ = s.media.send(Media::Frame { data, key, micros });
        }
    }

    // -------------------------------------------------------- Empfangen: Bild

    /// Welche Videoströme in welcher Qualität (0–100) gebraucht werden.
    pub fn set_wants(&self, wants: HashMap<u32, u8>) {
        let _ = self.control.send(Control::Wants(wants));
    }

    /// Der Dekoder braucht ein neues Schlüsselbild.
    pub fn request_keyframe(&self, ssrc: u32) {
        if let Some(s) = self.session() {
            let _ = s.media.send(Media::Keyframe(ssrc));
        }
    }

    pub fn verification_code(&self, user: u64) -> Option<String> {
        lock(&self.dave).verification_code(user)
    }

    /// Meldet, ob der Anruf Ende-zu-Ende verschlüsselt ist und mit welchem Code.
    fn report_security(&self) {
        let now = {
            let d = lock(&self.dave);
            (d.is_encrypted(), d.privacy_code().filter(|c| !c.is_empty()))
        };
        let mut last = lock(&self.security);
        if last.as_ref() != Some(&now) {
            *last = Some(now.clone());
            drop(last);
            self.emit(LinkEvent::Secure { encrypted: now.0, code: now.1 });
        }
    }
}

// ---------------------------------------------------------------- Steuerung

/// Endpunkte kommen ohne Protokoll. Nur Discords eigene Server sind erlaubt.
fn voice_url(endpoint: &str) -> Option<String> {
    #[cfg(any(test, debug_assertions))]
    if endpoint.starts_with("ws://127.0.0.1:") {
        return Some(format!("{endpoint}/?v={GATEWAY_VERSION}"));
    }
    let host = endpoint.rsplit_once(':').map_or(endpoint, |(h, _)| h);
    let clean = !host.is_empty() && endpoint.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':'));
    let known = [".discord.media", ".discord.gg"].iter().any(|d| host.ends_with(d));
    (clean && known).then(|| format!("wss://{endpoint}/?v={GATEWAY_VERSION}"))
}

enum End {
    Closed(CloseReason),
    /// Neu verbinden; `true` = Sitzung wiederaufnehmen
    Retry(bool),
}

/// Bedeutung der Schließcodes des Voice-Gateways
fn on_close(code: u16) -> End {
    match code {
        4004 | 4006 | 4009 | 4011 => End::Closed(CloseReason::Rejoin),
        4014 => End::Closed(CloseReason::Disconnected),
        4017 => End::Closed(CloseReason::EncryptionRequired),
        4022 => End::Closed(CloseReason::CallEnded),
        4001 | 4002 | 4003 | 4005 | 4012 | 4016 | 4020 | 4021 => End::Closed(CloseReason::Failed(code.to_string())),
        _ => End::Retry(true),
    }
}

#[derive(Default)]
struct Progress {
    /// Letzte Laufnummer des Servers
    seq: i64,
    /// Es gab schon eine Sitzung, die sich wiederaufnehmen lässt
    resumable: bool,
    attempts: u32,
    media: Option<tokio::task::JoinHandle<()>>,
}

async fn run(link: Arc<Link>, info: ConnectInfo, mut control: mpsc::UnboundedReceiver<Control>) {
    let mut progress = Progress { seq: -1, ..Progress::default() };
    let reason = loop {
        let end = match voice_url(&info.endpoint) {
            Some(url) => serve(&link, &info, &url, &mut control, &mut progress).await,
            None => {
                log::warn!("Unbekannter Voice-Server abgelehnt");
                End::Closed(CloseReason::Failed("endpoint".into()))
            }
        };
        match end {
            End::Closed(reason) => break reason,
            End::Retry(resume) => {
                progress.resumable &= resume;
                progress.attempts += 1;
                if progress.attempts > MAX_ATTEMPTS {
                    break CloseReason::Rejoin;
                }
                link.emit(LinkEvent::Reconnecting);
                let wait = Duration::from_millis(250 << progress.attempts.min(5)) + Duration::from_millis(fastrand::u64(0..200));
                let pause = sleep(wait);
                tokio::pin!(pause);
                let left = loop {
                    tokio::select! {
                        () = &mut pause => break false,
                        c = control.recv() => if matches!(c, None | Some(Control::Leave)) { break true },
                    }
                };
                if left {
                    break CloseReason::Left;
                }
            }
        }
    };
    if let Some(task) = progress.media.take() {
        task.abort();
    }
    *lock(&link.session) = None;
    link.mixer.remove_link(link.id);
    link.emit(LinkEvent::Closed(reason));
}

type Socket = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;
type Tx = futures_util::stream::SplitSink<Socket, Message>;

async fn send(tx: &mut Tx, op: u8, d: Value) -> bool {
    let sent = tx.send(Message::text(json!({ "op": op, "d": d }).to_string())).await;
    sent.is_ok()
}

async fn send_replies(tx: &mut Tx, replies: Vec<Reply>) -> bool {
    for r in replies {
        let message = match r {
            Reply::Json(v) => Message::text(v.to_string()),
            Reply::Binary(b) => Message::binary(b),
        };
        if tx.send(message).await.is_err() {
            return false;
        }
    }
    true
}

fn id_of(v: &Value) -> Option<u64> {
    v.as_u64().or_else(|| v.as_str()?.parse().ok())
}

fn ssrc_of(v: &Value) -> Option<u32> {
    v.as_u64().and_then(|n| u32::try_from(n).ok()).filter(|n| *n != 0)
}

fn unix_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

fn random_uuid() -> String {
    let v = fastrand::u128(..) & !(0xF << 76) | 4 << 76;
    let h = format!("{:032x}", v & !(0xC << 60) | 8 << 60);
    format!("{}-{}-{}-{}-{}", &h[..8], &h[8..12], &h[12..16], &h[16..20], &h[20..])
}

fn codecs(info: &ConnectInfo) -> Value {
    let mut out = vec![json!({ "name": "opus", "type": "audio", "priority": 1000, "payload_type": OPUS })];
    let mut all: Vec<VideoCodec> = info.encode.clone();
    all.extend(info.decode.iter().filter(|c| !info.encode.contains(c)));
    for (i, c) in all.iter().enumerate() {
        out.push(json!({
            "name": c.name(), "type": "video", "priority": 1000 * (i + 1),
            "payload_type": c.payload_type(), "rtx_payload_type": c.rtx_payload_type(),
            "encode": info.encode.contains(c), "decode": info.decode.contains(c),
        }));
    }
    Value::Array(out)
}

/// Zustand während einer WebSocket-Verbindung
struct Serving<'a> {
    link: &'a Arc<Link>,
    info: &'a ConnectInfo,
    progress: &'a mut Progress,
    /// Zwischen „Ready“ und „Session Description“
    setup: Option<Setup>,
    ready: bool,
    unanswered: u32,
}

struct Setup {
    socket: std::net::UdpSocket,
    mode: Mode,
    ssrc: u32,
    stream: Option<StreamIds>,
}

async fn serve(
    link: &Arc<Link>,
    info: &ConnectInfo,
    url: &str,
    control: &mut mpsc::UnboundedReceiver<Control>,
    progress: &mut Progress,
) -> End {
    let connect = tokio_tungstenite::connect_async_with_config(url, None, true);
    let socket = match timeout(Duration::from_secs(10), connect).await {
        Ok(Ok((socket, _))) => socket,
        Ok(Err(e)) => {
            log::info!("Voice-Server nicht erreichbar: {e}");
            return End::Retry(true);
        }
        Err(_) => return End::Retry(true),
    };
    let (mut tx, mut rx) = socket.split();

    let hello = if progress.resumable {
        let seq = progress.seq;
        json!({ "op": 7, "d": {
            "server_id": info.server_id.to_string(), "channel_id": info.channel_id.to_string(),
            "session_id": info.session_id, "token": info.token, "seq_ack": seq,
        }})
    } else {
        progress.seq = -1;
        let kind = if info.purpose == Purpose::Share { "screen" } else { "video" };
        json!({ "op": 0, "d": {
            "server_id": info.server_id.to_string(), "channel_id": info.channel_id.to_string(),
            "user_id": info.user_id.to_string(), "session_id": info.session_id, "token": info.token,
            "video": !info.decode.is_empty() || !info.encode.is_empty(),
            "streams": [{ "type": kind, "rid": "100", "quality": 100 }],
            "max_dave_protocol_version": MAX_VERSION,
        }})
    };
    if tx.send(Message::text(hello.to_string())).await.is_err() {
        return End::Retry(true);
    }

    let mut s = Serving { link, info, progress, setup: None, ready: false, unanswered: 0 };
    let mut heartbeat = interval(Duration::from_secs(3600));
    heartbeat.set_missed_tick_behavior(MissedTickBehavior::Delay);
    heartbeat.tick().await;
    let deadline = sleep(SETUP_TIMEOUT);
    tokio::pin!(deadline);

    loop {
        tokio::select! {
            message = rx.next() => {
                let end = match message {
                    Some(Ok(Message::Text(text))) => match serde_json::from_str::<Value>(&text) {
                        Ok(v) => {
                            if let Some(seq) = v["seq"].as_i64() {
                                s.progress.seq = seq;
                            }
                            if v["op"] == 8 {
                                let every = v["d"]["heartbeat_interval"].as_f64().unwrap_or(5000.0).clamp(500.0, 60_000.0);
                                heartbeat = interval(Duration::from_millis(every.min(5000.0) as u64));
                                heartbeat.set_missed_tick_behavior(MissedTickBehavior::Delay);
                            }
                            s.on_text(&mut tx, &v).await
                        }
                        Err(_) => None,
                    },
                    Some(Ok(Message::Binary(b))) => s.on_binary(&mut tx, &b).await,
                    Some(Ok(Message::Close(frame))) => {
                        let code = frame.map_or(1006, |f| u16::from(f.code));
                        log::info!("Voice-Server schließt die Verbindung ({code})");
                        Some(on_close(code))
                    }
                    Some(Ok(_)) => None,
                    Some(Err(_)) | None => Some(End::Retry(true)),
                };
                if let Some(end) = end {
                    return end;
                }
            }
            _ = heartbeat.tick() => {
                if s.unanswered >= 3 {
                    return End::Retry(true);
                }
                s.unanswered += 1;
                if !s.beat(&mut tx).await {
                    return End::Retry(true);
                }
            }
            command = control.recv() => match command {
                None | Some(Control::Leave) => {
                    let frame = CloseFrame { code: CloseCode::Normal, reason: "".into() };
                    let _ = timeout(Duration::from_secs(1), tx.send(Message::Close(Some(frame)))).await;
                    return End::Closed(CloseReason::Left);
                }
                Some(c) => if !s.on_control(&mut tx, c).await {
                    return End::Retry(true);
                },
            },
            () = &mut deadline, if !s.ready => return End::Retry(false),
        }
    }
}

impl Serving<'_> {
    async fn beat(&mut self, tx: &mut Tx) -> bool {
        send(tx, 3, json!({ "t": unix_ms(), "seq_ack": self.progress.seq })).await
    }

    async fn on_text(&mut self, tx: &mut Tx, v: &Value) -> Option<End> {
        let d = &v["d"];
        let link = self.link;
        let now = Instant::now();
        let ok = match v["op"].as_u64().unwrap_or(255) as u8 {
            2 => return self.on_ready(tx, d).await,
            4 => return self.on_description(tx, d).await,
            3 => self.beat(tx).await,
            6 => {
                self.unanswered = 0;
                true
            }
            9 => {
                self.unanswered = 0;
                self.on_live(tx).await
            }
            5 => {
                if let (Some(user), Some(ssrc)) = (id_of(&d["user_id"]), ssrc_of(&d["ssrc"])) {
                    lock(&link.dave).users_joined([user]);
                    lock(&link.directory).audio.insert(ssrc, user);
                    link.mixer.assign(link.id, ssrc, user);
                }
                true
            }
            11 => {
                let ids = d["user_ids"].as_array().into_iter().flatten().filter_map(id_of);
                lock(&link.dave).users_joined(ids);
                true
            }
            12 => {
                self.on_video(d);
                true
            }
            13 => {
                if let Some(user) = id_of(&d["user_id"]) {
                    self.on_left(user, now);
                }
                true
            }
            14 => {
                self.use_codec(&d["video_codec"]);
                true
            }
            15 => {
                self.on_wants(d);
                true
            }
            op @ (21 | 22 | 24) => {
                let replies = lock(&link.dave).on_json(op, d, now);
                link.report_security();
                send_replies(tx, replies).await
            }
            _ => true,
        };
        (!ok).then_some(End::Retry(true))
    }

    async fn on_binary(&mut self, tx: &mut Tx, b: &[u8]) -> Option<End> {
        let (seq, rest) = b.split_first_chunk::<2>()?;
        let (&op, payload) = rest.split_first()?;
        self.progress.seq = i64::from(u16::from_be_bytes(*seq));
        let replies = lock(&self.link.dave).on_binary(op, payload, Instant::now());
        self.link.report_security();
        (!send_replies(tx, replies).await).then_some(End::Retry(true))
    }

    /// Server nennt Adresse, SSRCs und Verfahren: UDP öffnen und die eigene Adresse erfragen.
    async fn on_ready(&mut self, tx: &mut Tx, d: &Value) -> Option<End> {
        let modes: Vec<String> = d["modes"].as_array().into_iter().flatten().filter_map(|m| m.as_str().map(str::to_string)).collect();
        let (Some(mode), Some(ssrc)) = (Mode::choose(&modes), ssrc_of(&d["ssrc"])) else {
            return Some(End::Closed(CloseReason::Failed("mode".into())));
        };
        let (Some(ip), Some(port)) = (d["ip"].as_str(), d["port"].as_u64()) else {
            return Some(End::Closed(CloseReason::Failed("ready".into())));
        };
        let stream = d["streams"]
            .as_array()
            .into_iter()
            .flatten()
            .max_by_key(|s| s["quality"].as_u64().unwrap_or(0))
            .and_then(|s| {
                let ssrc = ssrc_of(&s["ssrc"])?;
                let rtx_ssrc = ssrc_of(&s["rtx_ssrc"]).unwrap_or(ssrc.wrapping_add(1));
                let rid = s["rid"].as_str().filter(|r| (1..=16).contains(&r.len())).unwrap_or("100").to_string();
                Some(StreamIds { ssrc, rtx_ssrc, rid })
            });
        let Some((socket, address, own_port)) = discover(ip, port as u16, ssrc).await else {
            send(tx, 32, json!({})).await;
            return Some(End::Closed(CloseReason::NoRoute));
        };
        self.setup = Some(Setup { socket, mode, ssrc, stream });
        let ok = send(
            tx,
            1,
            json!({
                "protocol": "udp",
                "data": { "address": address, "port": own_port, "mode": mode.name() },
                "codecs": codecs(self.info),
                "rtc_connection_id": random_uuid(),
                "experiments": [],
            }),
        )
        .await;
        (!ok).then_some(End::Retry(true))
    }

    /// Schlüssel sind da: Ab jetzt fließen Ton und Bild.
    async fn on_description(&mut self, tx: &mut Tx, d: &Value) -> Option<End> {
        let setup = self.setup.take()?;
        let mode = d["mode"].as_str().map_or(Some(setup.mode), Mode::from_name);
        let key: Vec<u8> = d["secret_key"].as_array().into_iter().flatten().filter_map(|b| b.as_u64().map(|b| b as u8)).collect();
        let Some(transport) = mode.and_then(|m| Transport::new(m, &key)) else {
            return Some(End::Closed(CloseReason::Failed("key".into())));
        };
        let receiver = match setup.socket.try_clone().and_then(tokio::net::UdpSocket::from_std) {
            Ok(r) => r,
            Err(e) => return Some(End::Closed(CloseReason::Failed(e.to_string()))),
        };
        let (media, media_rx) = mpsc::unbounded_channel();
        let session = Arc::new(Session { socket: setup.socket, transport, ssrc: setup.ssrc, stream: setup.stream, media });
        if let Some(old) = self.progress.media.take() {
            old.abort();
        }
        self.link.mixer.remove_link(self.link.id);
        if self.link.purpose == Purpose::Watch {
            self.link.mixer.mark_stream(self.link.id);
        }
        *lock(&self.link.session) = Some(session.clone());
        self.use_codec(&d["video_codec"]);
        self.progress.media = Some(tokio::spawn(media_loop(self.link.clone(), session, receiver, media_rx)));
        self.progress.resumable = true;

        let version = d["dave_protocol_version"].as_u64().unwrap_or(0) as u16;
        let replies = lock(&self.link.dave).start(version);
        if !send_replies(tx, replies).await || !self.on_live(tx).await {
            return Some(End::Retry(true));
        }
        self.link.report_security();
        None
    }

    /// Verbunden (neu oder wiederaufgenommen): eigenen Zustand ansagen.
    async fn on_live(&mut self, tx: &mut Tx) -> bool {
        self.ready = true;
        self.progress.attempts = 0;
        let talking = self.link.is_talking();
        let video = *lock(&self.link.video);
        let wants = lock(&self.link.directory).wants.clone();
        let ok = self.on_control(tx, Control::Speaking(talking)).await
            && self.on_control(tx, Control::Video(video)).await
            && self.on_control(tx, Control::Wants(wants)).await;
        if ok {
            self.link.emit(LinkEvent::Connected);
        }
        ok
    }

    async fn on_control(&mut self, tx: &mut Tx, command: Control) -> bool {
        let Some(session) = self.link.session() else { return true };
        match command {
            Control::Speaking(on) => {
                let flag = if self.info.purpose == Purpose::Share { 2 } else { 1 };
                send(tx, 5, json!({ "speaking": if on { flag } else { 0 }, "delay": 0, "ssrc": session.ssrc })).await
            }
            Control::Video(params) => {
                let d = match (params, &session.stream) {
                    (Some(p), Some(ids)) => json!({
                        "audio_ssrc": session.ssrc, "video_ssrc": ids.ssrc, "rtx_ssrc": ids.rtx_ssrc,
                        "streams": [{
                            "type": "video", "rid": ids.rid, "ssrc": ids.ssrc, "active": true, "quality": 100,
                            "rtx_ssrc": ids.rtx_ssrc, "max_bitrate": p.bitrate, "max_framerate": p.fps,
                            "max_resolution": { "type": "fixed", "width": p.width, "height": p.height },
                        }],
                    }),
                    _ => json!({ "audio_ssrc": session.ssrc, "video_ssrc": 0, "rtx_ssrc": 0, "streams": [] }),
                };
                send(tx, 12, d).await
            }
            Control::Wants(wants) => {
                let mut d: Map<String, Value> = wants.iter().map(|(ssrc, q)| (ssrc.to_string(), json!(q))).collect();
                d.insert("any".into(), json!(0));
                {
                    let mut dir = lock(&self.link.directory);
                    for old in dir.wants.keys().filter(|s| !wants.contains_key(s)) {
                        let _ = session.media.send(Media::Forget(*old));
                    }
                    dir.wants = wants;
                }
                send(tx, 15, Value::Object(d)).await
            }
            Control::RecoverKeys => {
                let replies = lock(&self.link.dave).recover();
                send_replies(tx, replies).await
            }
            Control::Leave => true,
        }
    }

    fn use_codec(&self, name: &Value) {
        let wanted = name.as_str().and_then(VideoCodec::from_name).filter(|c| self.info.encode.contains(c));
        let Some(codec) = wanted.or_else(|| self.info.encode.first().copied()) else { return };
        let changed = std::mem::replace(&mut *lock(&self.link.codec), codec) != codec;
        if changed {
            if let (Some(s), Some(p)) = (self.link.session(), *lock(&self.link.video)) {
                let _ = s.media.send(Media::Start { codec, bitrate: p.bitrate });
            }
        }
        self.link.emit(LinkEvent::SendCodec(codec));
    }

    fn on_video(&self, d: &Value) {
        let Some(user) = id_of(&d["user_id"]) else { return };
        let link = self.link;
        lock(&link.dave).users_joined([user]);
        let mut streams = Vec::new();
        {
            let mut dir = lock(&link.directory);
            if let Some(ssrc) = ssrc_of(&d["audio_ssrc"]) {
                dir.audio.insert(ssrc, user);
                link.mixer.assign(link.id, ssrc, user);
            }
            let gone: Vec<u32> = dir.video.iter().filter(|(_, u)| **u == user).map(|(s, _)| *s).collect();
            for ssrc in gone {
                dir.video.remove(&ssrc);
                dir.rtx.retain(|_, primary| *primary != ssrc);
            }
            for s in d["streams"].as_array().into_iter().flatten() {
                let Some(ssrc) = ssrc_of(&s["ssrc"]) else { continue };
                let rtx = ssrc_of(&s["rtx_ssrc"]).unwrap_or(ssrc.wrapping_add(1));
                dir.video.insert(ssrc, user);
                dir.rtx.insert(rtx, ssrc);
                streams.push(RemoteVideo {
                    ssrc,
                    quality: s["quality"].as_u64().unwrap_or(100).min(100) as u8,
                    active: s["active"].as_bool().unwrap_or(true),
                });
            }
        }
        link.emit(LinkEvent::Video { user, streams });
    }

    fn on_left(&self, user: u64, now: Instant) {
        let link = self.link;
        lock(&link.dave).user_left(user, now);
        link.mixer.remove_user(link.id, user);
        let had_video = {
            let mut dir = lock(&link.directory);
            dir.audio.retain(|_, u| *u != user);
            let before = dir.video.len();
            dir.video.retain(|_, u| *u != user);
            before != dir.video.len()
        };
        if had_video {
            link.emit(LinkEvent::Video { user, streams: Vec::new() });
        }
    }

    /// Der Server sagt, ob und wie gut unser Bild gebraucht wird.
    fn on_wants(&self, d: &Value) {
        let Some(ids) = self.link.session().and_then(|s| s.stream.clone()) else { return };
        let quality = d[ids.ssrc.to_string()].as_u64().or_else(|| d["any"].as_u64()).unwrap_or(100).min(100);
        self.link.emit(LinkEvent::Wanted(quality as u8));
    }
}

/// Öffnet UDP zum Voice-Server und erfragt die eigene Adresse von außen.
async fn discover(ip: &str, port: u16, ssrc: u32) -> Option<(std::net::UdpSocket, String, u16)> {
    let ip: Ipv4Addr = ip.parse().ok()?;
    let socket = std::net::UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    socket.connect((ip, port)).ok()?;
    socket.set_nonblocking(true).ok()?;
    let waiting = tokio::net::UdpSocket::from_std(socket.try_clone().ok()?).ok()?;

    let mut request = [0u8; 74];
    request[..2].copy_from_slice(&1u16.to_be_bytes());
    request[2..4].copy_from_slice(&70u16.to_be_bytes());
    request[4..8].copy_from_slice(&ssrc.to_be_bytes());
    let mut buf = [0u8; 2048];
    for _ in 0..5 {
        let _ = waiting.send(&request).await;
        let reply = timeout(Duration::from_millis(1000), async {
            loop {
                match waiting.recv(&mut buf).await {
                    Ok(74) if buf[..2] == [0, 2] => return,
                    Ok(_) => {}
                    Err(_) => sleep(Duration::from_millis(50)).await,
                }
            }
        });
        if reply.await.is_ok() {
            let end = buf[8..72].iter().position(|b| *b == 0).unwrap_or(64);
            let address = std::str::from_utf8(&buf[8..8 + end]).ok()?.to_string();
            return Some((socket, address, u16::from_be_bytes([buf[72], buf[73]])));
        }
    }
    None
}

// ------------------------------------------------------------------- Medien

struct Outbound {
    sender: video::Sender,
    codec: VideoCodec,
    queue: VecDeque<Outgoing>,
    max_bitrate: u32,
    bitrate: u32,
    /// Erst ab einem Schlüsselbild ist der Strom für andere lesbar.
    started: bool,
    last_request: Option<Instant>,
}

struct MediaState {
    link: Arc<Link>,
    session: Arc<Session>,
    transport_seq: u16,
    receivers: HashMap<u32, video::Receiver>,
    /// Ton, dessen Absender noch nicht bekannt ist
    unknown: HashMap<u32, Vec<Packet>>,
    outbound: Option<Outbound>,
    ping_sent: Option<(u32, Instant)>,
    stats: NetStats,
    heard: (u64, u64),
    recovering: Option<Instant>,
}

async fn media_loop(link: Arc<Link>, session: Arc<Session>, socket: tokio::net::UdpSocket, mut commands: mpsc::UnboundedReceiver<Media>) {
    let mut m = MediaState {
        link,
        session,
        transport_seq: fastrand::u16(..),
        receivers: HashMap::new(),
        unknown: HashMap::new(),
        outbound: None,
        ping_sent: None,
        stats: NetStats::default(),
        heard: (0, 0),
        recovering: None,
    };
    let params = *lock(&m.link.video);
    if let Some(p) = params {
        m.start(m.link.send_codec(), p.bitrate);
    }
    let mut buf = vec![0u8; 4096];
    let mut pace = interval(Duration::from_millis(5));
    let mut check = interval(Duration::from_millis(20));
    let mut report = interval(Duration::from_secs(5));
    for i in [&mut pace, &mut check, &mut report] {
        i.set_missed_tick_behavior(MissedTickBehavior::Delay);
    }
    loop {
        let sending = m.outbound.as_ref().is_some_and(|o| !o.queue.is_empty());
        let watching = !m.receivers.is_empty();
        tokio::select! {
            r = socket.recv(&mut buf) => match r {
                Ok(n) => {
                    m.on_packet(&buf[..n], Instant::now());
                    // Was schon da ist, gleich mitnehmen
                    while let Ok(n) = socket.try_recv(&mut buf) {
                        m.on_packet(&buf[..n], Instant::now());
                    }
                }
                Err(_) => sleep(Duration::from_millis(20)).await,
            },
            c = commands.recv() => match c {
                Some(c) => m.on_command(c, Instant::now()),
                None => return,
            },
            _ = pace.tick(), if sending => m.pace(),
            _ = check.tick(), if watching => m.check_video(Instant::now()),
            _ = report.tick() => m.report(Instant::now()),
        }
    }
}

impl MediaState {
    fn on_packet(&mut self, packet: &[u8], now: Instant) {
        if packet.len() == 8 {
            let word = |i: usize| u32::from_be_bytes([packet[i], packet[i + 1], packet[i + 2], packet[i + 3]]);
            if word(0) == PONG_MAGIC {
                if let Some((_, at)) = self.ping_sent.take_if(|(seq, _)| *seq == word(4)) {
                    self.stats.ping_ms = Some(now.duration_since(at).as_millis() as u32);
                }
                return;
            }
        }
        if rtp::is_rtcp(packet) {
            if let Some(body) = self.session.transport.open(packet, rtp::RTCP_CLEAR) {
                let mut full = packet[..rtp::RTCP_CLEAR].to_vec();
                full.extend_from_slice(&body);
                for r in rtp::parse_rtcp(&full) {
                    self.on_rtcp(r, now);
                }
            }
            return;
        }
        let Some(clear) = rtp::parse_clear(packet) else { return };
        let Some(p) = self.session.transport.open(packet, clear.len).and_then(|b| clear.with_body(b)) else { return };
        let h = p.header;
        if h.payload_type == OPUS {
            self.on_audio(p, now);
        } else if let Some(codec) = VideoCodec::from_payload_type(h.payload_type) {
            if self.wanted(h.ssrc) {
                self.receivers.entry(h.ssrc).or_default().push(codec, h, p.payload, now);
                self.deliver(h.ssrc, now);
            }
        } else if VideoCodec::is_rtx(h.payload_type) {
            let primary = lock(&self.link.directory).rtx.get(&h.ssrc).copied();
            if let Some(ssrc) = primary.filter(|s| self.wanted(*s)) {
                self.receivers.entry(ssrc).or_default().push_repaired(h, &p.payload, now);
                self.deliver(ssrc, now);
            }
        }
    }

    fn wanted(&self, ssrc: u32) -> bool {
        lock(&self.link.directory).wants.get(&ssrc).is_some_and(|q| *q > 0)
    }

    fn on_audio(&mut self, p: Packet, now: Instant) {
        let ssrc = p.header.ssrc;
        let Some(user) = lock(&self.link.directory).audio.get(&ssrc).copied() else {
            // Die Zuordnung kommt meist einen Augenblick später.
            if self.unknown.len() < 32 || self.unknown.contains_key(&ssrc) {
                let waiting = self.unknown.entry(ssrc).or_default();
                if waiting.len() < 50 {
                    waiting.push(p);
                }
            }
            return;
        };
        for p in self.unknown.remove(&ssrc).into_iter().flatten().chain([p]) {
            let opus = lock(&self.link.dave).decrypt(user, MediaType::AUDIO, &p.payload, now);
            match opus {
                Ok(opus) => self.link.mixer.push(self.link.id, ssrc, p.header.sequence, p.header.timestamp, opus, now),
                Err(Undecryptable::Drop) => {}
                Err(Undecryptable::Rejoin) => self.recover(now),
            }
        }
    }

    /// Dauerhaft unlesbar: Verschlüsselungsgruppe neu aufbauen lassen (nicht öfter als alle 10 s).
    fn recover(&mut self, now: Instant) {
        if self.recovering.is_none_or(|t| now.duration_since(t) > Duration::from_secs(10)) {
            self.recovering = Some(now);
            let _ = self.link.control.send(Control::RecoverKeys);
        }
    }

    // ------------------------------------------------------- Bild empfangen

    fn deliver(&mut self, ssrc: u32, now: Instant) {
        let Some(user) = lock(&self.link.directory).video.get(&ssrc).copied() else { return };
        let Some(receiver) = self.receivers.get_mut(&ssrc) else { return };
        while let Some(frame) = receiver.next_frame(now) {
            let data = lock(&self.link.dave).decrypt(user, MediaType::VIDEO, &frame.data, now);
            let data = match data {
                Ok(d) => d,
                Err(e) => {
                    receiver.request_keyframe();
                    if e == Undecryptable::Rejoin {
                        self.recover(now);
                    }
                    return;
                }
            };
            let key = video::is_keyframe(frame.codec, &data);
            self.link.emit(LinkEvent::Frame(VideoFrame {
                user,
                ssrc,
                kind: frame.codec,
                codec: if key { video::codec_string(frame.codec, &data) } else { String::new() },
                key,
                micros: frame.ticks.saturating_mul(1_000_000) / u64::from(video::CLOCK),
                data,
            }));
        }
    }

    fn check_video(&mut self, now: Instant) {
        let streams: Vec<u32> = self.receivers.keys().copied().collect();
        for ssrc in streams {
            self.deliver(ssrc, now);
            let Some(r) = self.receivers.get_mut(&ssrc) else { continue };
            let (lost, keyframe) = r.feedback(now);
            if !lost.is_empty() {
                self.session.send((rtp::nack(self.session.ssrc, ssrc, &lost), rtp::RTCP_CLEAR));
            }
            if keyframe {
                self.session.send((rtp::picture_loss(self.session.ssrc, ssrc), rtp::RTCP_CLEAR));
            }
        }
    }

    // ---------------------------------------------------------- Bild senden

    fn start(&mut self, codec: VideoCodec, bitrate: u32) {
        let Some(ids) = self.session.stream.clone() else { return };
        if let Some(o) = self.outbound.as_mut().filter(|o| o.codec == codec) {
            o.max_bitrate = bitrate;
            o.bitrate = o.bitrate.min(bitrate);
            return;
        }
        self.outbound = Some(Outbound {
            sender: video::Sender::new(ids, codec),
            codec,
            queue: VecDeque::new(),
            max_bitrate: bitrate,
            bitrate,
            started: false,
            last_request: None,
        });
        self.want_keyframe(Instant::now());
    }

    fn want_keyframe(&mut self, now: Instant) {
        if let Some(o) = &mut self.outbound {
            if o.last_request.is_none_or(|t| now.duration_since(t) > Duration::from_millis(300)) {
                o.last_request = Some(now);
                self.link.emit(LinkEvent::KeyframeWanted);
            }
        }
    }

    fn on_command(&mut self, command: Media, now: Instant) {
        match command {
            Media::Start { codec, bitrate } => self.start(codec, bitrate),
            Media::Stop => self.outbound = None,
            Media::Keyframe(ssrc) => {
                if let Some(r) = self.receivers.get_mut(&ssrc) {
                    r.request_keyframe();
                }
            }
            Media::Forget(ssrc) => {
                self.receivers.remove(&ssrc);
            }
            Media::Frame { data, key, micros } => {
                let Some(o) = &mut self.outbound else { return };
                if !key && !o.started {
                    return self.want_keyframe(now);
                }
                let Some(frame) = lock(&self.link.dave).encrypt(MediaType::VIDEO, o.codec.dave(), &data) else {
                    // Schlüssel stehen noch nicht: später mit einem Schlüsselbild beginnen
                    o.started = false;
                    return self.want_keyframe(now);
                };
                // Staut sich mehr als eine halbe Sekunde, ist die Leitung zu schmal.
                let queued: usize = o.queue.iter().map(|p| p.0.len()).sum();
                if queued > (o.bitrate as usize / 8).max(120_000) {
                    o.queue.clear();
                    o.started = false;
                    o.bitrate = (o.bitrate * 7 / 10).max(150_000);
                    let bitrate = o.bitrate;
                    self.link.emit(LinkEvent::Bitrate(bitrate));
                    return self.want_keyframe(now);
                }
                o.started = true;
                o.queue.extend(o.sender.frame(&frame, micros, &mut self.transport_seq));
                self.pace();
            }
        }
    }

    /// Verteilt große Bilder über die Zeit, statt alles auf einmal hinauszuschicken.
    fn pace(&mut self) {
        let Some(o) = &mut self.outbound else { return };
        // 5 ms beim Zweieinhalbfachen der Zielrate
        let mut budget = (o.bitrate as usize / 8 / 200 * 5 / 2).max(6000) as isize;
        while budget > 0 {
            let Some(p) = o.queue.pop_front() else { break };
            budget -= p.0.len() as isize;
            self.session.send(p);
        }
    }

    fn on_rtcp(&mut self, r: Rtcp, now: Instant) {
        let Some(o) = &mut self.outbound else { return };
        let own = o.sender.ids().ssrc;
        match r {
            Rtcp::Nack { media, lost } if media == own => {
                for p in o.sender.resend(&lost, &mut self.transport_seq) {
                    self.session.send(p);
                }
            }
            Rtcp::KeyframeRequest { media } if media == own => self.want_keyframe(now),
            Rtcp::Reports(blocks) => {
                let Some(b) = blocks.iter().find(|b| b.ssrc == own) else { return };
                let loss = f32::from(b.fraction_lost) / 256.0;
                let next = if loss > 0.10 {
                    o.bitrate as f32 * (1.0 - loss / 2.0)
                } else if loss < 0.02 {
                    o.bitrate as f32 * 1.08
                } else {
                    return;
                };
                let next = (next as u32).clamp(150_000.min(o.max_bitrate), o.max_bitrate);
                if next.abs_diff(o.bitrate) > o.bitrate / 50 {
                    o.bitrate = next;
                    self.link.emit(LinkEvent::Bitrate(next));
                }
            }
            _ => {}
        }
    }

    /// Alle 5 Sekunden: Sendeberichte, Ping und Statistik.
    fn report(&mut self, now: Instant) {
        let ms = unix_ms();
        {
            let out = lock(&self.link.out);
            if out.packets > 0 {
                self.session.send((rtp::sender_report(self.session.ssrc, ms, out.timestamp, out.packets, out.bytes), rtp::RTCP_CLEAR));
            }
        }
        if let Some(o) = self.outbound.as_ref().filter(|o| o.sender.packets > 0) {
            let s = &o.sender;
            self.session.send((rtp::sender_report(s.ids().ssrc, ms, s.last_timestamp, s.packets, s.bytes), rtp::RTCP_CLEAR));
        }
        let heard = self.link.mixer.stats(self.link.id);
        let (received, lost) = (heard.received.saturating_sub(self.heard.0), heard.lost.saturating_sub(self.heard.1));
        self.heard = (heard.received, heard.lost);
        self.stats.loss = if received + lost > 0 { 100.0 * lost as f32 / (received + lost) as f32 } else { 0.0 };
        self.link.emit(LinkEvent::Stats(self.stats));
        self.unknown.clear();

        let seq = fastrand::u32(..);
        self.ping_sent = Some((seq, now));
        let mut ping = PING_MAGIC.to_be_bytes().to_vec();
        ping.extend_from_slice(&seq.to_be_bytes());
        let _ = self.session.socket.send(&ping);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_discord_endpoints() {
        assert_eq!(voice_url("c-fra08-1a2b.discord.media:443").as_deref(), Some("wss://c-fra08-1a2b.discord.media:443/?v=9"));
        assert_eq!(voice_url("frankfurt123.discord.gg").as_deref(), Some("wss://frankfurt123.discord.gg/?v=9"));
        for bad in ["", "discord.media", "evil.example:443", "discord.media.evil.example", "x.discord.media@evil.example", "evil.example/x.discord.media", "ws://1.2.3.4:80"] {
            assert_eq!(voice_url(bad), None, "{bad}");
        }
    }

    #[test]
    fn close_codes() {
        assert!(matches!(on_close(4006), End::Closed(CloseReason::Rejoin)));
        assert!(matches!(on_close(4014), End::Closed(CloseReason::Disconnected)));
        assert!(matches!(on_close(4022), End::Closed(CloseReason::CallEnded)));
        assert!(matches!(on_close(4015), End::Retry(true)));
        assert!(matches!(on_close(1006), End::Retry(true)));
    }

    #[test]
    fn uuid_and_codecs() {
        let u = random_uuid();
        assert_eq!((u.len(), &u[14..15]), (36, "4"));
        assert!(matches!(&u[19..20], "8" | "9" | "a" | "b"), "{u}");
        let info = ConnectInfo {
            purpose: Purpose::Call,
            server_id: 1,
            channel_id: 2,
            user_id: 3,
            session_id: String::new(),
            token: String::new(),
            endpoint: String::new(),
            group: 2,
            identity: Arc::new(Identity::generate()),
            decode: vec![VideoCodec::H264, VideoCodec::Vp8],
            encode: vec![VideoCodec::Vp8],
        };
        let c = codecs(&info);
        assert_eq!(c[0]["name"], "opus");
        assert_eq!((c[1]["name"].as_str(), c[1]["encode"].as_bool(), c[1]["priority"].as_u64()), (Some("VP8"), Some(true), Some(1000)));
        assert_eq!((c[2]["name"].as_str(), c[2]["encode"].as_bool(), c[2]["decode"].as_bool()), (Some("H264"), Some(false), Some(true)));
        assert!(c.as_array().unwrap().iter().all(|c| c["payload_type"] != 96 && c["rtx_payload_type"] != 96));
    }
}
