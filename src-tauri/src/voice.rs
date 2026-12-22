//! Anrufe: verbindet Discords Haupt-Gateway, den Anrufmotor (`rostfrei-voice`)
//! und die Oberfläche.
//!
//! Ablauf eines Beitritts: Opcode 4 → eigener VOICE_STATE_UPDATE (Sitzung) und
//! VOICE_SERVER_UPDATE (Adresse, Token) → Verbindung zum Sprachserver.
//!
//! Sperren-Reihenfolge: nie `Inner` halten, während `session` oder `settings`
//! gesperrt wird – benötigte Werte vorher holen.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use rostfrei_core::http::Sound;
use rostfrei_core::i18n::{tr, trf};
use rostfrei_core::snowflake;
use rostfrei_voice::audio;
use rostfrei_voice::connection::{CloseReason, ConnectInfo, Link, LinkEvent, Purpose, RemoteVideo, VideoFrame, VideoParams};
use rostfrei_voice::dave::Identity;
use rostfrei_voice::dsp::{Gate, Processing};
use rostfrei_voice::engine::{AudioSettings, Engine, Event};
use rostfrei_voice::mixer::LinkId;
use rostfrei_voice::tones::Tone;
use rostfrei_voice::video::{self, VideoCodec};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::ipc::{Channel, InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, State};

use crate::events::emit;
use crate::state::{lock, AppState, Settings};

type CmdResult<T> = Result<T, String>;

/// So lange darf ein Beitritt dauern, bis wir aufgeben.
const JOIN_TIMEOUT: Duration = Duration::from_secs(12);
/// In vollen Kanälen gibt es keine Töne beim Kommen und Gehen.
const TONES_UP_TO: usize = 25;
/// So viele Videobilder dürfen unterwegs sein, bevor welche ausgelassen werden.
const FRAMES_IN_FLIGHT: u64 = 120;

#[derive(Debug, Clone, PartialEq)]
struct Target {
    guild_id: Option<String>,
    channel_id: String,
    name: String,
    guild_name: Option<String>,
    stage: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "lowercase")]
enum Phase {
    #[default]
    Idle,
    Connecting,
    Connected,
    Reconnecting,
}

/// Eine Übertragung (Go Live), die man ansieht oder selbst sendet.
struct Stream {
    own: bool,
    user_id: String,
    connected: bool,
    paused: bool,
    /// `rtc_server_id` und `rtc_channel_id`
    rtc: Option<(u64, u64)>,
    server: Option<(String, String)>,
    link: Option<Arc<Link>>,
    viewers: Vec<String>,
    /// Nur eigene: Bild und Tonquelle
    params: Option<VideoParams>,
    sound: Option<String>,
    retried: bool,
}

#[derive(Default)]
struct Inner {
    target: Option<Target>,
    phase: Phase,
    muted: bool,
    deafened: bool,
    camera: Option<VideoParams>,
    /// Sitzung, unter der Discord uns im Kanal führt
    session: Option<String>,
    /// Kanal, in dem wir laut Discord sind (erst nach der Bestätigung)
    here: Option<String>,
    /// Token und Adresse des Sprachservers, noch nicht benutzt
    server: Option<(String, String)>,
    link: Option<Arc<Link>>,
    /// Von der Moderation stumm bzw. auf der Bühne nur Zuhörer
    server_muted: bool,
    server_deafened: bool,
    suppressed: bool,
    hand: bool,
    encrypted: Option<bool>,
    code: Option<String>,
    since: Option<u64>,
    /// Nach dem Verbinden bei den anderen klingeln lassen
    ring: bool,
    members: HashSet<String>,
    rejoins: VecDeque<Instant>,
    /// Zählt jeden Beitritt; verspätete Zeitgeber erkennen daran, dass sie veraltet sind
    epoch: u64,
    decode: Vec<VideoCodec>,
    encode: Vec<VideoCodec>,
    streams: HashMap<String, Stream>,
    videos: HashMap<(LinkId, u64), Vec<RemoteVideo>>,
    /// Anrufe, zu denen es schon eine Mitteilung gab
    announced: HashSet<String>,
    device_errors: (Option<String>, Option<String>),
    /// Die Oberfläche kann gerade nicht aufnehmen (Android ohne Erlaubnis)
    no_microphone: bool,
}

struct Frames {
    channel: Channel<Response>,
    sent: u64,
    done: u64,
    /// Ströme, die nach einer Lücke auf ein Schlüsselbild warten
    waiting: HashSet<(LinkId, u32)>,
}

#[derive(Default)]
pub struct Voice {
    engine: OnceLock<Engine>,
    identity: OnceLock<Arc<Identity>>,
    inner: Mutex<Inner>,
    frames: Mutex<Option<Frames>>,
}

fn id(s: &str) -> u64 {
    snowflake::parse(s).unwrap_or(0)
}

fn codec(name: &str) -> Option<VideoCodec> {
    match name {
        "h264" => Some(VideoCodec::H264),
        "vp8" => Some(VideoCodec::Vp8),
        _ => None,
    }
}

fn codec_name(c: VideoCodec) -> &'static str {
    match c {
        VideoCodec::H264 => "h264",
        VideoCodec::Vp8 => "vp8",
    }
}

/// Lautstärkeregler (0–2) → Verstärkung. Das Gehör empfindet das Quadrat als gleichmäßig.
fn gain(volume: f32) -> f32 {
    let v = volume.clamp(0.0, 2.0);
    if v <= 1.0 { v * v } else { v }
}

pub fn audio_settings(s: &Settings) -> AudioSettings {
    let gate = match s.voice_mode.as_str() {
        "push" => Gate::PushToTalk,
        "level" => Gate::Level(s.voice_threshold.clamp(-90.0, 0.0)),
        _ => Gate::Auto,
    };
    let device = |d: &str| (!d.is_empty()).then(|| d.to_string());
    AudioSettings {
        input: device(&s.voice_input),
        output: device(&s.voice_output),
        output_volume: gain(s.voice_output_volume),
        processing: Processing {
            echo: s.voice_echo,
            noise: serde_json::from_value(json!(s.voice_noise)).unwrap_or(rostfrei_voice::dsp::Noise::Standard),
            auto_gain: s.voice_auto_gain,
            volume: gain(s.voice_input_volume),
            gate,
        },
    }
}

impl Voice {
    /// Der Motor entsteht erst beim ersten Gebrauch – wer nie anruft, zahlt nichts dafür.
    fn engine(&self, app: &AppHandle) -> &Engine {
        self.engine.get_or_init(|| {
            let handle = app.clone();
            let engine = Engine::new(tauri::async_runtime::handle().inner().clone(), Arc::new(move |e| on_event(&handle, e)));
            let settings = lock(&app.state::<AppState>().settings).clone();
            configure_engine(&engine, &settings);
            engine
        })
    }

    fn identity(&self) -> Arc<Identity> {
        self.identity.get_or_init(|| Arc::new(Identity::generate())).clone()
    }
}

fn configure_engine(engine: &Engine, s: &Settings) {
    engine.configure(audio_settings(s));
    for (key, v) in &s.voice_users {
        let (stream, user) = match key.strip_prefix("stream:") {
            Some(u) => (true, u),
            None => (false, key.as_str()),
        };
        engine.set_user_volume(stream, id(user), gain(v.volume), v.muted);
    }
}

/// Nach dem Speichern der Einstellungen.
pub fn settings_changed(app: &AppHandle) {
    let settings = lock(&app.state::<AppState>().settings).clone();
    if let Some(engine) = app.state::<Voice>().engine.get() {
        configure_engine(engine, &settings);
    }
    #[cfg(any(target_os = "linux", windows))]
    crate::pushkey::sync(app);
}

// ------------------------------------------------------------ Hilfsfunktionen

fn gateway(app: &AppHandle, f: impl FnOnce(&rostfrei_core::GatewayHandle)) {
    if let Some(gw) = lock(&app.state::<AppState>().gateway).as_ref() {
        f(gw);
    }
}

fn my_id(app: &AppHandle) -> String {
    lock(&app.state::<AppState>().session).as_ref().map(|s| s.me.id.clone()).unwrap_or_default()
}

fn play(app: &AppHandle, tone: Tone) {
    if lock(&app.state::<AppState>().settings).voice_sounds {
        app.state::<Voice>().engine(app).play(tone);
    }
}

/// Opcode 4 mit dem aktuellen Stand (Kanal, stumm, taub, Kamera).
fn announce(app: &AppHandle, inner: &Inner) {
    if let Some(t) = &inner.target {
        gateway(app, |g| {
            g.voice_state(t.guild_id.as_deref(), Some(&t.channel_id), inner.muted || inner.deafened, inner.deafened, inner.camera.is_some());
        });
    }
}

fn apply_mute(app: &AppHandle, inner: &Inner) {
    let engine = app.state::<Voice>();
    let engine = engine.engine(app);
    engine.set_muted(inner.muted || inner.server_muted);
    engine.set_deafened(inner.deafened || inner.server_deafened);
    engine.set_suppressed(inner.suppressed || inner.no_microphone);
}

fn view(inner: &Inner) -> Value {
    let videos: Vec<Value> = inner
        .videos
        .iter()
        .map(|((link, user), streams)| {
            json!({
                "link": link,
                "user_id": user.to_string(),
                "streams": streams.iter().map(|s| json!({"ssrc": s.ssrc, "quality": s.quality, "active": s.active})).collect::<Vec<_>>(),
            })
        })
        .collect();
    let streams: Vec<Value> = inner
        .streams
        .iter()
        .map(|(key, s)| {
            json!({
                "key": key,
                "user_id": s.user_id,
                "own": s.own,
                "connected": s.connected,
                "paused": s.paused,
                "viewers": s.viewers,
                "link": s.link.as_ref().map(|l| l.id),
                "codec": s.link.as_ref().map(|l| codec_name(l.send_codec())),
            })
        })
        .collect();
    let target = inner.target.as_ref();
    json!({
        "status": inner.phase,
        "guild_id": target.and_then(|t| t.guild_id.as_deref()),
        "channel_id": target.map(|t| t.channel_id.as_str()),
        "channel_name": target.map(|t| t.name.as_str()),
        "guild_name": target.and_then(|t| t.guild_name.as_deref()),
        "stage": target.is_some_and(|t| t.stage),
        "muted": inner.muted,
        "deafened": inner.deafened,
        "server_muted": inner.server_muted,
        "server_deafened": inner.server_deafened,
        "suppressed": inner.suppressed,
        "hand": inner.hand,
        "no_microphone": inner.no_microphone,
        "camera": inner.camera.is_some(),
        "encrypted": inner.encrypted,
        "code": inner.code,
        "since": inner.since,
        "link": inner.link.as_ref().map(|l| l.id),
        "codec": inner.link.as_ref().map(|l| codec_name(l.send_codec())),
        "streams": streams,
        "videos": videos,
        "input_error": inner.device_errors.0,
        "output_error": inner.device_errors.1,
    })
}

fn publish(app: &AppHandle) {
    let v = view(&lock(&app.state::<Voice>().inner));
    emit(app, "rf:voice", v);
    #[cfg(target_os = "android")]
    crate::background::sync(app);
    #[cfg(desktop)]
    crate::desktop::refresh(app);
    #[cfg(any(target_os = "linux", windows))]
    crate::pushkey::sync(app);
}

fn notice(app: &AppHandle, text: String) {
    emit(app, "rf:voice_error", json!({ "text": text }));
}

/// Was die Mitteilung zum laufenden Anruf zeigt (Android).
#[cfg(target_os = "android")]
pub struct Running {
    pub name: String,
    pub camera: bool,
    pub muted: bool,
    pub since: Option<u64>,
}

/// Ob gerade ein Anruf oder Sprachkanal läuft.
pub fn in_call(app: &AppHandle) -> bool {
    lock(&app.state::<Voice>().inner).target.is_some()
}

/// Im Anruf: Ist das eigene Mikrofon aus?
pub fn muted(app: &AppHandle) -> Option<bool> {
    let voice = app.state::<Voice>();
    let inner = lock(&voice.inner);
    inner.target.as_ref().map(|_| inner.muted || inner.deafened)
}

#[cfg(target_os = "android")]
pub fn running(app: &AppHandle) -> Option<Running> {
    let voice = app.state::<Voice>();
    let inner = lock(&voice.inner);
    let target = inner.target.as_ref()?;
    Some(Running { name: target.name.clone(), camera: inner.camera.is_some(), muted: inner.muted || inner.deafened, since: inner.since })
}

/// Knöpfe in Mitteilungen und am Symbol in der Leiste; dieselben Zahlen wie in `VoiceAudio.kt`.
pub const HANG_UP: i32 = 0;
pub const MUTE: i32 = 1;
pub const DECLINE: i32 = 2;
pub const ACCEPT: i32 = 3;

pub async fn on_button(app: &AppHandle, kind: i32) {
    let incoming = || {
        let state = app.state::<AppState>();
        let guard = lock(&state.session);
        guard.as_ref().and_then(|s| s.calls().into_iter().find(|c| c.incoming)).map(|c| c.channel_id)
    };
    match kind {
        HANG_UP => hang_up(app, true, None),
        MUTE => {
            if let Some(muted) = muted(app) {
                voice_mute(app.clone(), Some(!muted), None);
            }
        }
        DECLINE => {
            if let Some(channel) = incoming() {
                if let Err(e) = app.state::<AppState>().http.stop_ringing(&channel, &[]).await {
                    log::warn!("Anruf nicht abgelehnt: {e}");
                }
            }
        }
        ACCEPT => {
            if let Some(channel) = incoming() {
                emit(app, "rf:voice_accept", json!({ "channel_id": channel }));
            }
        }
        _ => {}
    }
}

/// Beendet den Anruf. `tell`: Discord Bescheid geben (nicht nötig, wenn Discord
/// uns selbst entfernt hat oder ein anderer Client übernommen hat).
fn hang_up(app: &AppHandle, tell: bool, error: Option<String>) {
    let voice = app.state::<Voice>();
    let was = {
        let mut inner = lock(&voice.inner);
        let Some(target) = inner.target.take() else { return };
        if let Some(l) = inner.link.take() {
            l.leave();
        }
        for (key, s) in inner.streams.drain() {
            if let Some(l) = s.link {
                l.leave();
            }
            if tell && s.own {
                gateway(app, |g| g.stream_watch(&key, false));
            }
        }
        if tell {
            gateway(app, |g| g.voice_state(target.guild_id.as_deref(), None, false, false, false));
        }
        inner.phase = Phase::Idle;
        inner.camera = None;
        inner.session = None;
        inner.here = None;
        inner.server = None;
        inner.server_muted = false;
        inner.server_deafened = false;
        inner.suppressed = false;
        inner.hand = false;
        inner.encrypted = None;
        inner.code = None;
        inner.since = None;
        inner.ring = false;
        inner.members.clear();
        inner.videos.clear();
        inner.device_errors = (None, None);
        inner.epoch += 1;
        target
    };
    log::info!("Anruf beendet ({})", if was.guild_id.is_some() { "Server" } else { "privat" });
    play(app, Tone::Leave);
    if let Some(e) = error {
        notice(app, e);
    }
    publish(app);
    ringing_changed(app);
}

pub fn leave_on_logout(app: &AppHandle) {
    hang_up(app, false, None);
}

/// Rostfrei wird beendet: auflegen und kurz warten, bis die Abmeldung gesendet ist.
pub fn quit(app: &AppHandle) {
    hang_up(app, true, None);
    std::thread::sleep(Duration::from_millis(300));
}

/// Ein Proxy (Tor) wurde eingeschaltet: Anrufe liefen daran vorbei, also beenden.
pub fn proxy_changed(app: &AppHandle) {
    if app.state::<AppState>().proxy().is_some() && active_any(app) {
        hang_up(app, true, Some(tr("core.voice.proxy")));
    }
}

fn active_any(app: &AppHandle) -> bool {
    lock(&app.state::<Voice>().inner).target.is_some()
}

// -------------------------------------------------------------- Verbindung

/// Baut die Verbindung auf, sobald Sitzung und Sprachserver bekannt sind.
fn try_connect(app: &AppHandle) {
    let voice = app.state::<Voice>();
    let me = id(&my_id(app));
    let engine = voice.engine(app);
    let mut inner = lock(&voice.inner);
    let Some(target) = inner.target.clone() else { return };
    if inner.here.as_deref() != Some(target.channel_id.as_str()) {
        return;
    }
    let (Some(session), Some((token, endpoint))) = (inner.session.clone(), inner.server.take()) else { return };
    if let Some(old) = inner.link.take() {
        let old_id = old.id;
        old.leave();
        inner.videos.retain(|(l, _), _| *l != old_id);
    }
    let channel = id(&target.channel_id);
    let info = ConnectInfo {
        purpose: Purpose::Call,
        server_id: target.guild_id.as_deref().map_or(channel, id),
        channel_id: channel,
        user_id: me,
        session_id: session,
        token,
        endpoint,
        group: channel,
        identity: voice.identity(),
        decode: inner.decode.clone(),
        encode: inner.encode.clone(),
    };
    let link = engine.connect(info);
    link.set_video(inner.camera);
    inner.link = Some(link);
    inner.encrypted = None;
    inner.code = None;
    if inner.phase != Phase::Reconnecting {
        inner.phase = Phase::Connecting;
    }
    drop(inner);
    publish(app);
}

/// Bricht ab, wenn aus dem Beitritt `epoch` nach einer Weile keine Verbindung wurde.
fn watch_join(app: &AppHandle, epoch: u64, wait: Duration, message: &'static str) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(wait).await;
        let stuck = {
            let voice = app.state::<Voice>();
            let inner = lock(&voice.inner);
            inner.epoch == epoch && inner.target.is_some() && inner.link.as_ref().is_none_or(|l| !l.is_connected()) && inner.phase != Phase::Connected
        };
        if stuck {
            hang_up(&app, true, Some(tr(message)));
        }
    });
}

/// Meldet sich beim Haupt-Gateway neu an (abgelaufene Sprachsitzung).
fn rejoin(app: &AppHandle) {
    let voice = app.state::<Voice>();
    let epoch = {
        let mut inner = lock(&voice.inner);
        if inner.target.is_none() {
            return;
        }
        let now = Instant::now();
        inner.rejoins.retain(|t| now.duration_since(*t) < Duration::from_secs(60));
        if inner.rejoins.len() >= 3 {
            None
        } else {
            inner.rejoins.push_back(now);
            inner.phase = Phase::Reconnecting;
            inner.server = None;
            inner.epoch += 1;
            announce(app, &inner);
            Some(inner.epoch)
        }
    };
    match epoch {
        Some(e) => {
            publish(app);
            watch_join(app, e, JOIN_TIMEOUT, "core.voice.lost");
        }
        None => hang_up(app, true, Some(tr("core.voice.lost"))),
    }
}

/// Neue Gateway-Sitzung (READY): Discord hat uns vergessen, also wieder beitreten.
pub fn on_ready(app: &AppHandle) {
    let voice = app.state::<Voice>();
    {
        let mut inner = lock(&voice.inner);
        inner.announced.clear();
        if inner.target.is_none() {
            return;
        }
        inner.session = None;
        inner.here = None;
        for (_, s) in inner.streams.drain() {
            if let Some(l) = s.link {
                l.leave();
            }
        }
    }
    rejoin(app);
}

// --------------------------------------------------------- Ereignisse: Gateway

/// Sprach-Ereignisse des Haupt-Gateways, nachdem die Sitzung sie verarbeitet hat.
pub fn on_gateway(app: &AppHandle, name: &str, d: &Value) {
    match name {
        "VOICE_STATE_UPDATE" => {
            if d["user_id"].as_str() == Some(my_id(app).as_str()) {
                on_own_state(app, d);
            }
        }
        "VOICE_SERVER_UPDATE" => on_server(app, d),
        "STREAM_CREATE" | "STREAM_UPDATE" => on_stream(app, d),
        "STREAM_SERVER_UPDATE" => on_stream_server(app, d),
        "STREAM_DELETE" => on_stream_delete(app, d),
        "VOICE_CHANNEL_EFFECT_SEND" => {
            let here = lock(&app.state::<Voice>().inner).here.clone();
            if here.is_some() && here.as_deref() == d["channel_id"].as_str() {
                emit(app, "rf:voice_effect", json!({
                    "user_id": d["user_id"],
                    "emoji": d["emoji"],
                    "sound_id": d["sound_id"],
                    "volume": d["sound_volume"],
                }));
            }
        }
        _ => {}
    }
}

fn on_own_state(app: &AppHandle, d: &Value) {
    let voice = app.state::<Voice>();
    let gateway_session = lock(&app.state::<AppState>().session).as_ref().and_then(|s| s.gateway_session().map(str::to_string));
    let session = d["session_id"].as_str().unwrap_or_default().to_string();
    let channel = d["channel_id"].as_str().map(str::to_string);
    let guild = d["guild_id"].as_str().map(str::to_string);
    // Den neuen Kanal schon jetzt nachschlagen (Sperren-Reihenfolge)
    let place = channel.as_deref().and_then(|c| lookup(app, c));

    enum Next {
        Nothing,
        Connect,
        /// Discord hat uns entfernt bzw. ein anderer Client hat übernommen
        Gone(Option<String>),
    }
    let next = {
        let mut inner = lock(&voice.inner);
        let Some(target) = inner.target.clone() else { return };
        // Meldungen zum vorherigen Server oder Kanal gehen uns nichts mehr an
        let confirmed = inner.here.is_some();
        match channel {
            None if confirmed && guild == target.guild_id && inner.session.as_deref() == Some(session.as_str()) => {
                Next::Gone(Some(tr("core.voice.removed")))
            }
            None => Next::Nothing,
            Some(c) => {
                let ours = match &inner.session {
                    Some(s) => *s == session,
                    None => gateway_session.as_deref() == Some(session.as_str()) || c == target.channel_id,
                };
                if !ours {
                    Next::Gone(Some(tr("core.voice.elsewhere")))
                } else if c != target.channel_id && !confirmed {
                    // Noch der alte Stand, die Antwort auf unseren Beitritt kommt gleich
                    Next::Nothing
                } else {
                    if c != target.channel_id {
                        // Von der Moderation verschoben
                        let Some((t, bitrate)) = place else { return };
                        inner.target = Some(t);
                        inner.phase = Phase::Reconnecting;
                        inner.since = None;
                        inner.members.clear();
                        voice.engine(app).set_bitrate(bitrate);
                    }
                    inner.session = Some(session);
                    inner.here = Some(c);
                    let flag = |k: &str| d[k].as_bool().unwrap_or(false);
                    inner.server_muted = flag("mute");
                    inner.server_deafened = flag("deaf");
                    inner.suppressed = flag("suppress");
                    inner.hand = d["request_to_speak_timestamp"].is_string();
                    Next::Connect
                }
            }
        }
    };
    match next {
        Next::Nothing => {}
        Next::Gone(reason) => hang_up(app, false, reason),
        Next::Connect => {
            apply_mute(app, &lock(&voice.inner));
            try_connect(app);
            publish(app);
        }
    }
}

fn on_server(app: &AppHandle, d: &Value) {
    let voice = app.state::<Voice>();
    {
        let mut inner = lock(&voice.inner);
        let Some(target) = &inner.target else { return };
        let same = match &target.guild_id {
            Some(g) => d["guild_id"].as_str() == Some(g.as_str()),
            None => d["channel_id"].as_str() == Some(target.channel_id.as_str()),
        };
        if !same {
            return;
        }
        match (d["token"].as_str(), d["endpoint"].as_str()) {
            (Some(token), Some(endpoint)) => inner.server = Some((token.into(), endpoint.into())),
            // Der Sprachserver ist ausgefallen, Discord sucht einen neuen
            _ => {
                if let Some(l) = inner.link.take() {
                    l.leave();
                }
                inner.phase = Phase::Reconnecting;
            }
        }
    }
    try_connect(app);
    publish(app);
}

/// Kanal für einen Beitritt nachschlagen: Ziel und Bitrate.
fn lookup(app: &AppHandle, channel_id: &str) -> Option<(Target, u32)> {
    let state = app.state::<AppState>();
    let guard = lock(&state.session);
    let session = guard.as_ref()?;
    let (guild_id, bitrate, stage) = session.voice_place(channel_id)?;
    let (name, guild_name) = session.place_name(channel_id);
    Some((Target { guild_id, channel_id: channel_id.into(), name, guild_name, stage }, bitrate))
}

/// Nach Änderungen an Kanälen oder Anrufen: Namen, Bitrate und Töne beim Kommen und Gehen.
pub fn refresh(app: &AppHandle) {
    let voice = app.state::<Voice>();
    let Some(channel) = lock(&voice.inner).target.as_ref().map(|t| t.channel_id.clone()) else { return };
    let me = my_id(app);
    let found = lookup(app, &channel);
    let users: HashSet<String> = lock(&app.state::<AppState>().session)
        .as_ref()
        .map(|s| s.voice_users(&channel).into_iter().filter(|u| *u != me).collect())
        .unwrap_or_default();
    let (tone, renamed) = {
        let mut inner = lock(&voice.inner);
        let Some(target) = inner.target.clone().filter(|t| t.channel_id == channel) else { return };
        let mut renamed = false;
        if let Some((t, bitrate)) = found {
            voice.engine(app).set_bitrate(bitrate);
            renamed = t != target;
            inner.target = Some(t);
        }
        let old = std::mem::replace(&mut inner.members, users);
        let quiet = inner.phase != Phase::Connected || target.stage || inner.members.len().max(old.len()) > TONES_UP_TO;
        let tone = if quiet {
            None
        } else if inner.members.difference(&old).next().is_some() {
            Some(Tone::Join)
        } else if old.difference(&inner.members).next().is_some() {
            Some(Tone::Leave)
        } else {
            None
        };
        (tone, renamed)
    };
    if let Some(t) = tone {
        play(app, t);
    }
    if renamed {
        publish(app);
    }
}

// ----------------------------------------------------------------- Klingeln

/// Anrufe haben sich geändert: Oberfläche, Klingelton und Mitteilung.
pub fn calls_changed(app: &AppHandle) {
    let calls = lock(&app.state::<AppState>().session).as_ref().map(|s| s.calls()).unwrap_or_default();
    emit(app, "rf:calls", &calls);
    let (fresh, over): (Vec<String>, bool) = {
        let voice = app.state::<Voice>();
        let mut inner = lock(&voice.inner);
        let incoming: HashSet<String> = calls.iter().filter(|c| c.incoming).map(|c| c.channel_id.clone()).collect();
        let over = !inner.announced.is_empty() && incoming.is_empty();
        inner.announced.retain(|c| incoming.contains(c));
        (incoming.into_iter().filter(|c| inner.announced.insert(c.clone())).collect(), over)
    };
    if over {
        #[cfg(target_os = "android")]
        crate::voice_android::show_incoming(None);
        #[cfg(not(target_os = "android"))]
        crate::notify::call(app, None);
    }
    let state = app.state::<AppState>();
    let settings = lock(&state.settings).clone();
    for channel in fresh {
        if !settings.notifications || quiet_status(app) || state.focused.load(std::sync::atomic::Ordering::SeqCst) {
            continue;
        }
        let name = lock(&state.session).as_ref().map(|s| s.place_name(&channel).0).unwrap_or_default();
        let title = if settings.notification_content { name } else { "Rostfrei".into() };
        // Mit Knöpfen zum Annehmen und Ablehnen
        #[cfg(target_os = "android")]
        crate::voice_android::show_incoming(Some(&title));
        #[cfg(not(target_os = "android"))]
        crate::notify::call(app, Some(title));
    }
    ringing_changed(app);
    refresh(app);
}

/// „Bitte nicht stören“ gilt auch für Anrufe.
fn quiet_status(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    let own = lock(&state.settings).status.clone();
    match own.as_str() {
        "auto" => lock(&state.session).as_ref().and_then(|s| s.settings_status().map(|v| v == "dnd")).unwrap_or(false),
        s => s == "dnd",
    }
}

fn ringing_changed(app: &AppHandle) {
    let voice = app.state::<Voice>();
    let me = my_id(app);
    let target = lock(&voice.inner).target.clone();
    let _in_call = target.is_some();
    let (_incoming, on) = {
        let state = app.state::<AppState>();
        let enabled = lock(&state.settings).voice_ring;
        let quiet = quiet_status(app);
        let guard = lock(&state.session);
        guard.as_ref().map_or((false, false), |s| {
            let incoming = enabled && !quiet && s.calls().iter().any(|c| c.incoming);
            // Selbst angerufen und noch allein: Freizeichen
            let outgoing = target
                .filter(|t| t.guild_id.is_none())
                .is_some_and(|t| s.is_ringing(&t.channel_id) && s.voice_users(&t.channel_id).iter().all(|u| *u == me));
            (incoming, incoming || outgoing)
        })
    };
    #[cfg(target_os = "android")]
    {
        use crate::voice_android::{set_mode, Mode};
        set_mode(if _in_call {
            Mode::Call
        } else if _incoming {
            Mode::Ringing
        } else {
            Mode::Idle
        });
    }
    if on || voice.engine.get().is_some() {
        voice.engine(app).set_ringing(on);
    }
}

// -------------------------------------------------------- Ereignisse: Motor

fn on_event(app: &AppHandle, event: Event) {
    match event {
        Event::Link(link, LinkEvent::Frame(f)) => send_frame(app, link, &f),
        Event::Link(link, e) => on_link(app, link, e),
        Event::Speaking { link, users } => {
            let users: Vec<String> = users.iter().map(u64::to_string).collect();
            emit(app, "rf:speaking", json!({ "link": link, "users": users }));
        }
        Event::Level { db, open } => emit(app, "rf:voice_level", json!({ "db": db, "open": open })),
        Event::Device { input, output } => {
            lock(&app.state::<Voice>().inner).device_errors = (input.clone(), output.clone());
            // Außerhalb eines Anrufs (Klingeln, Mikrofontest) zeigt es die Oberfläche selbst
            emit(app, "rf:voice_device", json!({ "input": input, "output": output }));
            publish(app);
        }
    }
}

fn on_link(app: &AppHandle, link: LinkId, event: LinkEvent) {
    let voice = app.state::<Voice>();
    let (is_call, stream) = {
        let inner = lock(&voice.inner);
        let stream = inner.streams.iter().find(|(_, s)| s.link.as_ref().is_some_and(|l| l.id == link)).map(|(k, _)| k.clone());
        (inner.link.as_ref().is_some_and(|l| l.id == link), stream)
    };
    if !is_call && stream.is_none() {
        // Eine schon ersetzte Verbindung verabschiedet sich
        return;
    }
    match event {
        LinkEvent::Connected => {
            if let Some(key) = stream {
                on_stream_connected(app, &key);
            } else {
                on_call_connected(app);
            }
        }
        LinkEvent::Reconnecting => {
            {
                let mut inner = lock(&voice.inner);
                match stream.and_then(|k| inner.streams.get_mut(&k)) {
                    Some(s) => s.connected = false,
                    None => inner.phase = Phase::Reconnecting,
                }
            }
            publish(app);
        }
        LinkEvent::Closed(reason) => match stream {
            Some(key) => on_stream_closed(app, &key, &reason),
            None => on_call_closed(app, reason),
        },
        LinkEvent::Secure { encrypted, code } => {
            if is_call {
                let mut inner = lock(&voice.inner);
                inner.encrypted = Some(encrypted);
                inner.code = code;
            }
            publish(app);
        }
        LinkEvent::Video { user, streams } => {
            {
                let mut inner = lock(&voice.inner);
                if streams.is_empty() {
                    inner.videos.remove(&(link, user));
                } else {
                    inner.videos.insert((link, user), streams);
                }
            }
            publish(app);
        }
        LinkEvent::KeyframeWanted => emit(app, "rf:video_control", json!({ "link": link, "key": true })),
        LinkEvent::Bitrate(b) => emit(app, "rf:video_control", json!({ "link": link, "bitrate": b })),
        LinkEvent::SendCodec(c) => emit(app, "rf:video_control", json!({ "link": link, "codec": codec_name(c) })),
        LinkEvent::Wanted(q) => emit(app, "rf:video_control", json!({ "link": link, "wanted": q })),
        LinkEvent::Stats(s) => emit(app, "rf:voice_stats", json!({ "link": link, "ping": s.ping_ms, "loss": s.loss })),
        LinkEvent::Frame(_) => {}
    }
}

fn on_call_connected(app: &AppHandle) {
    let voice = app.state::<Voice>();
    let (first, ring, moved) = {
        let mut inner = lock(&voice.inner);
        let first = inner.since.is_none();
        let moved = inner.phase == Phase::Reconnecting;
        inner.phase = Phase::Connected;
        inner.since.get_or_insert_with(snowflake::now_ms);
        let ring = std::mem::take(&mut inner.ring).then(|| inner.target.as_ref().map(|t| t.channel_id.clone())).flatten();
        (first, ring, moved)
    };
    if first && !moved {
        play(app, Tone::Join);
    }
    refresh(app);
    publish(app);
    if let Some(channel) = ring {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(e) = app.state::<AppState>().http.ring(&channel, None).await {
                notice(&app, trf("core.voice.ringFailed", &[("reason", &e)]));
            }
        });
    }
}

fn on_call_closed(app: &AppHandle, reason: CloseReason) {
    let voice = app.state::<Voice>();
    let epoch = {
        let mut inner = lock(&voice.inner);
        if let Some(l) = inner.link.take() {
            inner.videos.retain(|(link, _), _| *link != l.id);
        }
        inner.epoch
    };
    match reason {
        CloseReason::Left => {}
        CloseReason::Rejoin => rejoin(app),
        CloseReason::Disconnected => {
            // Verschoben? Dann kommt gleich ein neuer Sprachserver, sonst ist es vorbei.
            lock(&voice.inner).phase = Phase::Reconnecting;
            publish(app);
            watch_join(app, epoch, Duration::from_secs(5), "core.voice.removed");
            // Ist die Adresse schon da, sofort weiter
            try_connect(app);
        }
        CloseReason::CallEnded => hang_up(app, true, None),
        CloseReason::EncryptionRequired => hang_up(app, true, Some(tr("core.voice.encryptionRequired"))),
        CloseReason::NoRoute => hang_up(app, true, Some(tr("core.voice.noRoute"))),
        CloseReason::Failed(e) => hang_up(app, true, Some(trf("core.voice.failed", &[("reason", &e)]))),
    }
}

// ------------------------------------------------------------ Übertragungen

fn stream_key(target: &Target, user_id: &str) -> String {
    match &target.guild_id {
        Some(g) => format!("guild:{g}:{}:{user_id}", target.channel_id),
        None => format!("call:{}:{user_id}", target.channel_id),
    }
}

fn on_stream(app: &AppHandle, d: &Value) {
    let voice = app.state::<Voice>();
    let Some(key) = d["stream_key"].as_str() else { return };
    {
        let mut inner = lock(&voice.inner);
        let Some(s) = inner.streams.get_mut(key) else { return };
        if let Some(server) = d["rtc_server_id"].as_str() {
            let channel = d["rtc_channel_id"].as_str().map_or(0, id);
            s.rtc = Some((id(server), channel));
        }
        if let Some(list) = d["viewer_ids"].as_array() {
            s.viewers = list.iter().filter_map(|v| v.as_str().map(str::to_string)).collect();
        }
        if let Some(p) = d["paused"].as_bool() {
            s.paused = p;
        }
    }
    connect_stream(app, key);
    publish(app);
}

fn on_stream_server(app: &AppHandle, d: &Value) {
    let Some(key) = d["stream_key"].as_str() else { return };
    {
        let voice = app.state::<Voice>();
        let mut inner = lock(&voice.inner);
        let Some(s) = inner.streams.get_mut(key) else { return };
        match (d["token"].as_str(), d["endpoint"].as_str()) {
            (Some(t), Some(e)) => s.server = Some((t.into(), e.into())),
            _ => {
                if let Some(l) = s.link.take() {
                    l.leave();
                }
                s.connected = false;
            }
        }
    }
    connect_stream(app, key);
}

fn connect_stream(app: &AppHandle, key: &str) {
    let voice = app.state::<Voice>();
    let me = id(&my_id(app));
    let engine = voice.engine(app);
    let mut inner = lock(&voice.inner);
    let (Some(session), Some(target)) = (inner.session.clone(), inner.target.clone()) else { return };
    let (decode, encode) = (inner.decode.clone(), inner.encode.clone());
    let Some(s) = inner.streams.get_mut(key) else { return };
    let Some((server_id, channel_id)) = s.rtc else { return };
    let Some((token, endpoint)) = s.server.take() else { return };
    if let Some(old) = s.link.take() {
        old.leave();
    }
    let link = engine.connect(ConnectInfo {
        purpose: if s.own { Purpose::Share } else { Purpose::Watch },
        server_id,
        channel_id: if channel_id == 0 { id(&target.channel_id) } else { channel_id },
        user_id: me,
        session_id: session,
        token,
        endpoint,
        group: server_id.wrapping_sub(1),
        identity: voice.identity(),
        decode,
        encode,
    });
    if s.own {
        link.set_video(s.params);
    }
    s.connected = false;
    s.link = Some(link);
}

fn on_stream_connected(app: &AppHandle, key: &str) {
    let voice = app.state::<Voice>();
    {
        let mut inner = lock(&voice.inner);
        let Some(s) = inner.streams.get_mut(key) else { return };
        s.connected = true;
        s.retried = false;
        if s.own {
            gateway(app, |g| g.stream_paused(key, false));
            if let Some(l) = &s.link {
                voice.engine(app).share_sound(l.id, s.sound.clone());
            }
        }
    }
    play(app, Tone::StreamStart);
    publish(app);
}

/// Neu anfordern, einmal; danach ist die Übertragung zu Ende.
fn on_stream_closed(app: &AppHandle, key: &str, reason: &CloseReason) {
    let voice = app.state::<Voice>();
    let text = {
        let mut inner = lock(&voice.inner);
        let place = inner.target.as_ref().map(|t| (t.guild_id.clone(), t.channel_id.clone()));
        let Some(s) = inner.streams.get_mut(key) else { return };
        s.link = None;
        s.connected = false;
        match reason {
            CloseReason::Left => return,
            CloseReason::Rejoin if !s.retried => {
                s.retried = true;
                s.server = None;
                gateway(app, |g| match (s.own, place) {
                    (true, Some((guild, channel))) => g.stream_create(guild.as_deref(), &channel),
                    _ => g.stream_watch(key, true),
                });
                None
            }
            _ => {
                let own = s.own;
                inner.streams.remove(key);
                Some(match reason {
                    CloseReason::NoRoute => tr("core.voice.noRoute"),
                    _ if own => tr("core.voice.shareLost"),
                    _ => tr("core.voice.streamEnded"),
                })
            }
        }
    };
    if let Some(t) = text {
        gateway(app, |g| g.stream_watch(key, false));
        play(app, Tone::StreamStop);
        notice(app, t);
    }
    publish(app);
}

fn on_stream_delete(app: &AppHandle, d: &Value) {
    let Some(key) = d["stream_key"].as_str() else { return };
    // Nur vorübergehend: Ein neuer Server folgt mit STREAM_SERVER_UPDATE
    if d["unavailable"].as_bool().unwrap_or(false) {
        return;
    }
    let removed = lock(&app.state::<Voice>().inner).streams.remove(key);
    let Some(s) = removed else { return };
    if let Some(l) = s.link {
        l.leave();
    }
    play(app, Tone::StreamStop);
    let text = match d["reason"].as_str().unwrap_or_default() {
        "stream_full" => Some("core.voice.streamFull"),
        "unauthorized" | "invalid_channel" | "parse_failed" | "safety_guild_rate_limited" => Some("core.voice.streamRefused"),
        _ if s.own => None,
        _ => Some("core.voice.streamEnded"),
    };
    if let Some(t) = text {
        notice(app, tr(t));
    }
    publish(app);
}

// ------------------------------------------------------------ Bilder an die Oberfläche

/// Kopf (32 Byte): Länge des Formatnamens, Schlüsselbild, Länge der Beschreibung (u16),
/// Verbindung (u32), Nutzer (u64), Zeit in µs (u64), SSRC (u32), Breite und Höhe (u16) –
/// alles Little Endian; danach der Formatname für WebCodecs (z. B. `avc1.42e01f`),
/// die Beschreibung für den Decoder und das Bild.
fn send_frame(app: &AppHandle, link: LinkId, f: &VideoFrame) {
    let voice = app.state::<Voice>();
    let mut wants_key = false;
    {
        let mut guard = lock(&voice.frames);
        let Some(frames) = guard.as_mut() else { return };
        let stream = (link, f.ssrc);
        if frames.sent.saturating_sub(frames.done) > FRAMES_IN_FLIGHT {
            // Die Oberfläche kommt nicht nach: bis zum nächsten Schlüsselbild auslassen
            frames.waiting.insert(stream);
            return;
        }
        if frames.waiting.contains(&stream) {
            if f.key {
                frames.waiting.remove(&stream);
            } else {
                wants_key = true;
            }
        }
        if !wants_key {
            let (data, info) = video::for_decoder(f.kind, f.key, &f.data);
            let info = info.unwrap_or_default();
            let codec = f.codec.as_bytes();
            let mut out = Vec::with_capacity(32 + codec.len() + info.description.len() + data.len());
            out.extend_from_slice(&[codec.len() as u8, u8::from(f.key)]);
            out.extend_from_slice(&(info.description.len() as u16).to_le_bytes());
            out.extend_from_slice(&link.to_le_bytes());
            out.extend_from_slice(&f.user.to_le_bytes());
            out.extend_from_slice(&f.micros.to_le_bytes());
            out.extend_from_slice(&f.ssrc.to_le_bytes());
            out.extend_from_slice(&(info.width as u16).to_le_bytes());
            out.extend_from_slice(&(info.height as u16).to_le_bytes());
            out.extend_from_slice(codec);
            out.extend_from_slice(&info.description);
            out.extend_from_slice(&data);
            if frames.channel.send(Response::new(out)).is_ok() {
                frames.sent += 1;
            }
        }
    }
    if wants_key {
        if let Some(l) = voice.engine(app).link(link) {
            l.request_keyframe(f.ssrc);
        }
    }
}

// ------------------------------------------------------------------- Befehle

#[tauri::command]
pub fn voice_state(voice: State<'_, Voice>) -> Value {
    view(&lock(&voice.inner))
}

#[tauri::command]
pub fn get_calls(state: State<'_, AppState>) -> Vec<rostfrei_core::session::CallView> {
    lock(&state.session).as_ref().map(|s| s.calls()).unwrap_or_default()
}

/// Tritt einem Sprachkanal oder Anruf bei. `ring`: bei den anderen klingeln lassen.
#[tauri::command]
pub async fn voice_join(app: AppHandle, channel_id: String, ring: bool, decode: Vec<String>, encode: Vec<String>) -> CmdResult<()> {
    if app.state::<AppState>().proxy().is_some() {
        return Err(tr("core.voice.proxy"));
    }
    let (target, bitrate) = lookup(&app, &channel_id).ok_or_else(|| tr("core.voice.noChannel"))?;
    if ring {
        let running = lock(&app.state::<AppState>().session).as_ref().is_some_and(|s| s.call_active(&channel_id));
        if !running {
            // Fehler hier heißen meist: kein gemeinsamer Server oder keine Freundschaft
            match app.state::<AppState>().http.call_ringable(&channel_id).await {
                Ok(true) => {}
                Ok(false) => return Err(tr("core.voice.notRingable")),
                Err(e) => return Err(e.to_string()),
            }
        }
    }
    let microphone = crate::voice_android::ask_microphone(&app).await;
    let settings = lock(&app.state::<AppState>().settings).clone();
    let voice = app.state::<Voice>();
    let engine = voice.engine(&app);
    engine.set_bitrate(bitrate);
    let epoch = {
        let mut inner = lock(&voice.inner);
        if inner.target.as_ref().is_some_and(|t| t.channel_id == channel_id) && inner.phase != Phase::Idle {
            return Ok(());
        }
        let fresh = inner.target.is_none();
        if let Some(l) = inner.link.take() {
            l.leave();
        }
        for (key, s) in inner.streams.drain() {
            if let Some(l) = s.link {
                l.leave();
            }
            if s.own {
                gateway(&app, |g| g.stream_watch(&key, false));
            }
        }
        if fresh && settings.voice_join_muted {
            inner.muted = true;
        }
        inner.decode = decode.iter().filter_map(|c| codec(c)).collect();
        inner.encode = encode.iter().filter_map(|c| codec(c)).collect();
        inner.no_microphone = !microphone;
        inner.target = Some(target);
        inner.phase = Phase::Connecting;
        inner.here = None;
        inner.session = None;
        inner.server = None;
        inner.camera = None;
        inner.since = None;
        inner.encrypted = None;
        inner.code = None;
        inner.server_muted = false;
        inner.server_deafened = false;
        inner.suppressed = false;
        inner.hand = false;
        inner.members.clear();
        inner.videos.clear();
        inner.rejoins.clear();
        inner.ring = ring;
        inner.epoch += 1;
        announce(&app, &inner);
        inner.epoch
    };
    apply_mute(&app, &lock(&voice.inner));
    publish(&app);
    ringing_changed(&app);
    watch_join(&app, epoch, JOIN_TIMEOUT, "core.voice.noAnswer");
    Ok(())
}

#[tauri::command]
pub fn voice_leave(app: AppHandle) {
    hang_up(&app, true, None);
}

/// Stumm bzw. taub schalten. Wer sich beim Taubsein laut stellt, hört auch wieder.
#[tauri::command]
pub fn voice_mute(app: AppHandle, muted: Option<bool>, deafened: Option<bool>) {
    let voice = app.state::<Voice>();
    // Liest beim ersten Gebrauch die Einstellungen – das darf nicht unter `inner` geschehen
    voice.engine(&app);
    let tone = {
        let mut inner = lock(&voice.inner);
        let before = (inner.muted, inner.deafened);
        if let Some(d) = deafened {
            inner.deafened = d;
        }
        if let Some(m) = muted {
            if !m {
                inner.deafened = false;
            }
            inner.muted = m;
        }
        if inner.target.is_some() {
            announce(&app, &inner);
        }
        match (before.1, inner.deafened, before.0, inner.muted) {
            (false, true, ..) => Some(Tone::Deafen),
            (true, false, ..) => Some(Tone::Undeafen),
            (_, _, false, true) => Some(Tone::Mute),
            (_, _, true, false) => Some(Tone::Unmute),
            _ => None,
        }
    };
    apply_mute(&app, &lock(&voice.inner));
    if let Some(t) = tone {
        play(&app, t);
    }
    publish(&app);
}

/// Push-to-Talk-Taste gedrückt oder losgelassen.
#[tauri::command]
pub fn voice_key(app: AppHandle, down: bool) {
    set_key(&app, down);
}

pub fn set_key(app: &AppHandle, down: bool) {
    if let Some(e) = app.state::<Voice>().engine.get() {
        e.set_key_down(down);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct UserVolume {
    /// 0–2 (= 0–200 %)
    pub volume: f32,
    pub muted: bool,
}

impl Default for UserVolume {
    fn default() -> Self {
        Self { volume: 1.0, muted: false }
    }
}

/// Lautstärke einer Person (oder ihrer Übertragung) nur für mich.
#[tauri::command]
pub fn voice_user_volume(app: AppHandle, user_id: String, stream: bool, volume: f32, muted: bool) -> CmdResult<Settings> {
    if !snowflake::is_valid(&user_id) {
        return Err(trf("core.error.invalidId", &[("id", &format!("{user_id:.30}"))]));
    }
    let v = UserVolume { volume: volume.clamp(0.0, 2.0), muted };
    app.state::<Voice>().engine(&app).set_user_volume(stream, id(&user_id), gain(v.volume), v.muted);
    let key = if stream { format!("stream:{user_id}") } else { user_id };
    let state = app.state::<AppState>();
    let settings = {
        let mut s = lock(&state.settings);
        if v == UserVolume::default() {
            s.voice_users.remove(&key);
        } else {
            s.voice_users.insert(key, v);
        }
        s.clone()
    };
    crate::storage::save_settings(&app, &settings).map_err(|e| e.to_string())?;
    Ok(settings)
}

#[derive(Serialize)]
pub struct DeviceList {
    inputs: Vec<Value>,
    outputs: Vec<Value>,
}

#[tauri::command]
pub async fn voice_devices() -> CmdResult<DeviceList> {
    let list = tauri::async_runtime::spawn_blocking(audio::devices).await.map_err(|e| e.to_string())??;
    let view = |d: Vec<audio::Device>| d.into_iter().map(|d| json!({"id": d.id, "name": d.name, "default": d.default})).collect();
    Ok(DeviceList { inputs: view(list.inputs), outputs: view(list.outputs) })
}

/// Programme, deren Ton man mit übertragen kann.
#[tauri::command]
pub async fn voice_sound_sources() -> Vec<Value> {
    let list = tauri::async_runtime::spawn_blocking(audio::sound_sources).await.unwrap_or_default();
    list.into_iter().map(|s| json!({"id": s.id, "name": s.name})).collect()
}

/// Mikrofontest (eigene Stimme hören) und Pegelanzeige in den Einstellungen.
#[tauri::command]
pub async fn voice_check(app: AppHandle, meter: bool, test: bool) -> CmdResult<()> {
    if (meter || test) && !crate::voice_android::ask_microphone(&app).await {
        return Err(tr("core.voice.noMicrophone"));
    }
    let voice = app.state::<Voice>();
    if meter || test || voice.engine.get().is_some() {
        let e = voice.engine(&app);
        e.set_metering(meter);
        e.set_testing(test);
    }
    Ok(())
}

/// Eingehenden Anruf ablehnen bzw. das Klingeln bei anderen beenden.
#[tauri::command]
pub async fn voice_stop_ringing(state: State<'_, AppState>, channel_id: String, user_ids: Option<Vec<String>>) -> CmdResult<()> {
    state.http.stop_ringing(&channel_id, &user_ids.unwrap_or_default()).await.map_err(|e| e.to_string())
}

/// In einem laufenden Anruf noch einmal klingeln lassen.
#[tauri::command]
pub async fn voice_ring(state: State<'_, AppState>, channel_id: String, user_ids: Option<Vec<String>>) -> CmdResult<()> {
    state.http.ring(&channel_id, user_ids.as_deref()).await.map_err(|e| e.to_string())
}

/// 45-stelliger Code zum Vergleichen mit einer Person (dauert spürbar).
#[tauri::command]
pub async fn voice_code(app: AppHandle, user_id: String) -> CmdResult<Option<String>> {
    let link = lock(&app.state::<Voice>().inner).link.clone();
    let Some(link) = link else { return Ok(None) };
    tauri::async_runtime::spawn_blocking(move || link.verification_code(id(&user_id))).await.map_err(|e| e.to_string())
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ModerateVoice {
    Mute(bool),
    Deafen(bool),
    /// Verschieben, ohne Kanal: aus dem Sprachkanal entfernen
    Move(Option<String>),
}

#[tauri::command]
pub async fn voice_moderate(state: State<'_, AppState>, guild_id: String, user_id: String, action: ModerateVoice) -> CmdResult<()> {
    let body = match action {
        ModerateVoice::Mute(on) => json!({ "mute": on }),
        ModerateVoice::Deafen(on) => json!({ "deaf": on }),
        ModerateVoice::Move(channel) => json!({ "channel_id": channel }),
    };
    state.http.modify_member(&guild_id, &user_id, &body, None).await.map(|_| ()).map_err(|e| e.to_string())
}

/// Auf der Bühne: `hand` melden/zurückziehen, `speak` sprechen, `listen` zuhören.
/// Mit `user_id`: jemanden auf die Bühne holen (`invite`) oder zu den Zuhörern setzen.
#[tauri::command]
pub async fn stage_voice(app: AppHandle, action: String, user_id: Option<String>) -> CmdResult<()> {
    let target = lock(&app.state::<Voice>().inner).target.clone().filter(|t| t.stage).ok_or_else(|| tr("core.voice.noChannel"))?;
    let guild = target.guild_id.unwrap_or_default();
    let now = snowflake::format_iso8601_ms(snowflake::now_ms());
    let mut body = match action.as_str() {
        "hand" => json!({ "request_to_speak_timestamp": now }),
        "lower" => json!({ "request_to_speak_timestamp": null }),
        "speak" => json!({ "suppress": false, "request_to_speak_timestamp": null }),
        "listen" => json!({ "suppress": true, "request_to_speak_timestamp": null }),
        "invite" => json!({ "suppress": false }),
        _ => return Err(format!("unbekannt: {action:.20}")),
    };
    body["channel_id"] = json!(target.channel_id);
    if let (Some(_), Some(o)) = (&user_id, body.as_object_mut()) {
        o.remove("request_to_speak_timestamp");
    }
    app.state::<AppState>().http.set_stage_voice(&guild, user_id.as_deref(), &body).await.map_err(|e| e.to_string())
}

/// Bühne starten bzw. Thema ändern; ohne Thema beenden.
#[tauri::command]
pub async fn stage_topic(state: State<'_, AppState>, channel_id: String, topic: Option<String>, running: bool) -> CmdResult<()> {
    state.http.set_stage(&channel_id, topic.as_deref(), running).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn set_voice_status(state: State<'_, AppState>, channel_id: String, status: String) -> CmdResult<()> {
    state.http.set_voice_status(&channel_id, &status).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn play_sound(state: State<'_, AppState>, channel_id: String, sound_id: String, source_guild_id: Option<String>) -> CmdResult<()> {
    state.http.play_sound(&channel_id, &sound_id, source_guild_id.as_deref()).await.map_err(|e| e.to_string())
}

/// Klänge für die Soundboard-Auswahl: erst die des Servers, dann Discords eigene.
#[tauri::command]
pub async fn get_sounds(state: State<'_, AppState>, guild_id: Option<String>) -> CmdResult<Vec<Sound>> {
    let own = async {
        match &guild_id {
            Some(g) => state.http.guild_sounds(g).await.map_err(|e| e.to_string()),
            None => Ok(Vec::new()),
        }
    };
    let common = async { state.http.default_sounds().await.map_err(|e| e.to_string()) };
    let (own, common) = tokio::join!(own, common);
    // Fehlt nur eine der beiden Listen, reicht die andere
    let mut list = match (own, common) {
        (Err(e), Err(_)) => return Err(e),
        (own, common) => [own.unwrap_or_default(), common.unwrap_or_default()].concat(),
    };
    list.retain(|s| s.available);
    Ok(list)
}

// ---------------------------------------------------------------- Video

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Picture {
    width: u32,
    height: u32,
    fps: u32,
    bitrate: u32,
}

impl From<Picture> for VideoParams {
    fn from(p: Picture) -> Self {
        VideoParams { width: p.width.clamp(16, 4096), height: p.height.clamp(16, 4096), fps: p.fps.clamp(1, 60), bitrate: p.bitrate.clamp(50_000, 8_000_000) }
    }
}

/// Kamera ein- oder ausschalten (die Bilder kommen über [`voice_frame`]).
#[tauri::command]
pub fn voice_camera(app: AppHandle, picture: Option<Picture>) -> CmdResult<()> {
    let voice = app.state::<Voice>();
    {
        let mut inner = lock(&voice.inner);
        // Ausschalten geht immer, auch während neu verbunden wird
        if picture.is_some() && inner.link.is_none() {
            return Err(tr("core.voice.notConnected"));
        }
        let before = inner.camera.is_some();
        inner.camera = picture.map(Into::into);
        if let Some(l) = &inner.link {
            l.set_video(inner.camera);
        }
        if before != inner.camera.is_some() {
            announce(&app, &inner);
        }
    }
    publish(&app);
    Ok(())
}

/// Bildschirm übertragen. Ohne `picture` endet die Übertragung.
#[tauri::command]
pub fn stream_share(app: AppHandle, picture: Option<Picture>, sound: Option<String>) -> CmdResult<()> {
    let voice = app.state::<Voice>();
    let me = my_id(&app);
    let ended = {
        let mut inner = lock(&voice.inner);
        let Some(target) = inner.target.clone().filter(|_| inner.here.is_some()) else { return Err(tr("core.voice.notConnected")) };
        let key = stream_key(&target, &me);
        match picture {
            Some(p) => {
                let params: VideoParams = p.into();
                if let Some(s) = inner.streams.get_mut(&key) {
                    // Auflösung oder Fenster gewechselt
                    s.params = Some(params);
                    if let Some(l) = &s.link {
                        l.set_video(Some(params));
                    }
                    false
                } else {
                    inner.streams.insert(
                        key,
                        Stream {
                            own: true,
                            user_id: me,
                            connected: false,
                            paused: false,
                            rtc: None,
                            server: None,
                            link: None,
                            viewers: Vec::new(),
                            params: Some(params),
                            sound,
                            retried: false,
                        },
                    );
                    gateway(&app, |g| g.stream_create(target.guild_id.as_deref(), &target.channel_id));
                    false
                }
            }
            None => {
                let old = inner.streams.remove(&key);
                if let Some(l) = old.as_ref().and_then(|s| s.link.as_ref()) {
                    l.leave();
                }
                if old.is_some() {
                    gateway(&app, |g| g.stream_watch(&key, false));
                }
                old.is_some()
            }
        }
    };
    if ended {
        play(&app, Tone::StreamStop);
    }
    publish(&app);
    Ok(())
}

/// Übertragung einer Person ansehen oder das Zusehen beenden.
#[tauri::command]
pub fn stream_watch(app: AppHandle, user_id: String, watch: bool) -> CmdResult<()> {
    let voice = app.state::<Voice>();
    {
        let mut inner = lock(&voice.inner);
        let Some(target) = inner.target.clone().filter(|_| inner.here.is_some()) else { return Err(tr("core.voice.notConnected")) };
        let key = stream_key(&target, &user_id);
        if watch {
            if inner.streams.contains_key(&key) {
                return Ok(());
            }
            inner.streams.insert(
                key.clone(),
                Stream {
                    own: false,
                    user_id,
                    connected: false,
                    paused: false,
                    rtc: None,
                    server: None,
                    link: None,
                    viewers: Vec::new(),
                    params: None,
                    sound: None,
                    retried: false,
                },
            );
        } else if let Some(s) = inner.streams.remove(&key) {
            if let Some(l) = s.link {
                inner.videos.retain(|(link, _), _| *link != l.id);
                l.leave();
            }
        }
        gateway(&app, |g| g.stream_watch(&key, watch));
    }
    publish(&app);
    Ok(())
}

/// Ab hier bekommt die Oberfläche die Videobilder der anderen.
#[tauri::command]
pub fn voice_frames(voice: State<'_, Voice>, channel: Channel<Response>) {
    *lock(&voice.frames) = Some(Frames { channel, sent: 0, done: 0, waiting: HashSet::new() });
}

/// Die Oberfläche hat bis zu diesem Bild alles abgeholt.
#[tauri::command]
pub fn voice_frames_done(voice: State<'_, Voice>, count: u64) {
    if let Some(f) = lock(&voice.frames).as_mut() {
        f.done = f.done.max(count.min(f.sent));
    }
}

/// Welche Ströme in welcher Güte gebraucht werden (`{ssrc: 0…100}`).
#[tauri::command]
pub fn voice_wants(app: AppHandle, link: LinkId, wants: HashMap<u32, u8>) {
    if let Some(l) = app.state::<Voice>().engine.get().and_then(|e| e.link(link)) {
        l.set_wants(wants);
    }
}

#[tauri::command]
pub fn voice_keyframe(app: AppHandle, link: LinkId, ssrc: u32) {
    if let Some(l) = app.state::<Voice>().engine.get().and_then(|e| e.link(link)) {
        l.request_keyframe(ssrc);
    }
}

/// Ein selbst aufgenommenes, fertig kodiertes Bild. Kopf (16 Byte): Schlüsselbild
/// (u8), frei, Länge der Decoder-Beschreibung (u16), Verbindung (u32), Zeit in µs
/// (u64); danach Beschreibung und Bild. Android schickt statt Bytes eine Zahlenliste.
#[tauri::command(async)]
pub fn voice_frame(app: AppHandle, request: Request<'_>) -> CmdResult<()> {
    let list: Vec<u8>;
    let bytes: &[u8] = match request.body() {
        InvokeBody::Raw(b) => b,
        InvokeBody::Json(Value::Array(a)) => {
            list = a.iter().map(|v| v.as_u64().unwrap_or(0) as u8).collect();
            &list
        }
        InvokeBody::Json(_) => return Err("Bilddaten fehlen".into()),
    };
    let Some(f) = parse_own_frame(bytes) else { return Err("Bildkopf ungültig".into()) };
    if let Some(l) = app.state::<Voice>().engine.get().and_then(|e| e.link(f.link)) {
        l.send_frame(f.data, f.description, f.key, f.micros);
    }
    Ok(())
}

struct OwnFrame<'a> {
    key: bool,
    link: LinkId,
    micros: u64,
    description: Option<&'a [u8]>,
    data: &'a [u8],
}

fn parse_own_frame(bytes: &[u8]) -> Option<OwnFrame<'_>> {
    let (head, rest) = bytes.split_at_checked(16)?;
    let description = usize::from(u16::from_le_bytes([head[2], head[3]]));
    let (description, data) = rest.split_at_checked(description)?;
    if data.is_empty() {
        return None;
    }
    Some(OwnFrame {
        key: head[0] == 1,
        link: u32::from_le_bytes(head[4..8].try_into().ok()?),
        micros: u64::from_le_bytes(head[8..16].try_into().ok()?),
        description: (!description.is_empty()).then_some(description),
        data,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn own_frames_are_checked() {
        let mut b = vec![1, 0, 3, 0];
        b.extend_from_slice(&7u32.to_le_bytes());
        b.extend_from_slice(&123_456u64.to_le_bytes());
        b.extend_from_slice(&[9, 9, 9, 1, 2]);
        let f = parse_own_frame(&b).unwrap();
        assert!(f.key && f.link == 7 && f.micros == 123_456);
        assert_eq!((f.description, f.data), (Some(&[9u8, 9, 9][..]), &[1u8, 2][..]));
        // Beschreibung länger als das Paket, leeres Bild, zu kurz
        assert!(parse_own_frame(&b[..18]).is_none());
        assert!(parse_own_frame(&b[..19]).is_none());
        assert!(parse_own_frame(&b[..10]).is_none());
    }

    #[test]
    fn volume_curve_and_settings() {
        assert_eq!((gain(0.0), gain(1.0), gain(2.0), gain(9.0)), (0.0, 1.0, 2.0, 2.0));
        assert!((gain(0.5) - 0.25).abs() < 1e-6);
        let s = Settings { voice_mode: "level".into(), voice_threshold: -300.0, voice_noise: "strong".into(), voice_input: "mic".into(), ..Settings::default() };
        let a = audio_settings(&s);
        assert_eq!(a.processing.gate, Gate::Level(-90.0));
        assert_eq!(a.processing.noise, rostfrei_voice::dsp::Noise::Strong);
        assert_eq!((a.input.as_deref(), a.output), (Some("mic"), None));
    }

    #[test]
    fn stream_keys() {
        let mut t = Target { guild_id: Some("1".into()), channel_id: "2".into(), name: String::new(), guild_name: None, stage: false };
        assert_eq!(stream_key(&t, "3"), "guild:1:2:3");
        t.guild_id = None;
        assert_eq!(stream_key(&t, "3"), "call:2:3");
    }
}
