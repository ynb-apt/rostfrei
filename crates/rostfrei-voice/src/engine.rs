//! Bringt alles zusammen: Mikrofon → Aufbereitung → Opus → Verbindungen und
//! Verbindungen → Mischer → Lautsprecher. Die App spricht nur mit [`Engine`].

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU32, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use crate::audio::{self, Stream};
use crate::codec::{Encoder, Use, FRAME};
use crate::connection::{lock, ConnectInfo, Link, LinkEvent, Purpose};
use crate::dsp::{Apm, Capture, Processing, Voice, TEN_MS};
use crate::jitter::BLOCK;
use crate::mixer::{LinkId, Mixer};
use crate::tones::{self, Tone};

#[derive(Debug, Clone, PartialEq)]
pub struct AudioSettings {
    pub input: Option<String>,
    pub output: Option<String>,
    pub output_volume: f32,
    pub processing: Processing,
}

impl Default for AudioSettings {
    fn default() -> Self {
        Self { input: None, output: None, output_volume: 1.0, processing: Processing::default() }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    Link(LinkId, LinkEvent),
    /// Wer in einer Verbindung gerade zu hören ist (samt einem selbst)
    Speaking { link: LinkId, users: Vec<u64> },
    /// Mikrofonpegel in dBFS, nur während [`Engine::set_metering`]
    Level { db: f32, open: bool },
    /// Mikrofon bzw. Lautsprecher lässt sich nicht öffnen (`None` = wieder in Ordnung)
    Device { input: Option<String>, output: Option<String> },
}

pub type Sink = Arc<dyn Fn(Event) + Send + Sync>;

/// Ton, der einer eigenen Übertragung beiliegt
struct ShareSound {
    source: String,
    link: LinkId,
}

struct Shared {
    sink: Sink,
    mixer: Arc<Mixer>,
    apm: Apm,
    settings: Mutex<AudioSettings>,
    capture: Mutex<Capture>,
    encoder: Mutex<Option<Encoder>>,
    links: Mutex<HashMap<LinkId, Arc<Link>>>,
    me: AtomicU64,
    bitrate: AtomicI32,
    loss: AtomicI32,
    muted: AtomicBool,
    deafened: AtomicBool,
    /// Zuhörer auf einer Bühne: Mikrofon gar nicht erst öffnen
    suppressed: AtomicBool,
    key_down: AtomicBool,
    metering: AtomicBool,
    /// Mikrofontest: eigene Stimme verzögert zurückspielen
    testing: AtomicBool,
    monitor: Mutex<VecDeque<f32>>,
    tones: Mutex<Vec<(Arc<Vec<f32>>, usize)>>,
    ringing: Mutex<Option<(Arc<Vec<f32>>, usize)>>,
    share: Mutex<Option<ShareSound>>,
    audio: mpsc::Sender<()>,
    /// Lebenszeichen der Geräte in ms seit Start
    started: Instant,
    output_alive: AtomicU64,
    input_alive: AtomicU64,
    ticking: AtomicBool,
}

pub struct Engine {
    shared: Arc<Shared>,
    runtime: tokio::runtime::Handle,
    next: AtomicU32,
}

impl Engine {
    pub fn new(runtime: tokio::runtime::Handle, sink: Sink) -> Self {
        let (audio, commands) = mpsc::channel();
        let settings = AudioSettings::default();
        let shared = Arc::new(Shared {
            sink,
            mixer: Arc::default(),
            apm: Apm::new(&settings.processing),
            capture: Mutex::new(Capture::new(settings.processing)),
            settings: Mutex::new(settings),
            encoder: Mutex::new(None),
            links: Mutex::default(),
            me: AtomicU64::new(0),
            bitrate: AtomicI32::new(64_000),
            loss: AtomicI32::new(5),
            muted: AtomicBool::new(false),
            deafened: AtomicBool::new(false),
            suppressed: AtomicBool::new(false),
            key_down: AtomicBool::new(false),
            metering: AtomicBool::new(false),
            testing: AtomicBool::new(false),
            monitor: Mutex::default(),
            tones: Mutex::default(),
            ringing: Mutex::default(),
            share: Mutex::default(),
            audio,
            started: Instant::now(),
            output_alive: AtomicU64::new(0),
            input_alive: AtomicU64::new(0),
            ticking: AtomicBool::new(false),
        });
        let weak = Arc::downgrade(&shared);
        let _ = std::thread::Builder::new().name("rostfrei-geraete".into()).spawn(move || device_thread(&weak, &commands));
        Self { shared, runtime, next: AtomicU32::new(1) }
    }

    // -------------------------------------------------------- Verbindungen

    pub fn connect(&self, info: ConnectInfo) -> Arc<Link> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        self.shared.me.store(info.user_id, Ordering::Relaxed);
        // Die Verbindung darf den Motor nicht am Leben halten.
        let weak = Arc::downgrade(&self.shared);
        let sink = Arc::new(move |id, event: LinkEvent| {
            if let Some(s) = weak.upgrade() {
                s.on_link(id, event);
            }
        });
        let link = Link::connect(id, info, self.shared.mixer.clone(), sink, &self.runtime);
        lock(&self.shared.links).insert(id, link.clone());
        self.shared.wake();
        if !self.shared.ticking.swap(true, Ordering::SeqCst) {
            self.runtime.spawn(speaking_loop(Arc::downgrade(&self.shared)));
        }
        link
    }

    pub fn link(&self, id: LinkId) -> Option<Arc<Link>> {
        lock(&self.shared.links).get(&id).cloned()
    }

    // ----------------------------------------------------------------- Ton

    pub fn set_muted(&self, muted: bool) {
        self.shared.muted.store(muted, Ordering::Relaxed);
    }

    pub fn set_deafened(&self, deafened: bool) {
        self.shared.deafened.store(deafened, Ordering::Relaxed);
        self.shared.mixer.set_deafened(deafened);
    }

    pub fn set_suppressed(&self, suppressed: bool) {
        self.shared.suppressed.store(suppressed, Ordering::Relaxed);
        self.shared.wake();
    }

    /// Push-to-Talk-Taste gedrückt oder losgelassen.
    pub fn set_key_down(&self, down: bool) {
        self.shared.key_down.store(down, Ordering::Relaxed);
    }

    /// Bitrate des Kanals; Sprache braucht nie mehr als 128 kbit/s.
    pub fn set_bitrate(&self, bps: u32) {
        let bps = bps.clamp(8_000, 128_000) as i32;
        self.shared.bitrate.store(bps, Ordering::Relaxed);
        if let Some(e) = lock(&self.shared.encoder).as_mut() {
            e.set_bitrate(bps);
        }
    }

    pub fn set_user_volume(&self, stream: bool, user: u64, gain: f32, muted: bool) {
        self.shared.mixer.set_user_volume(stream, user, gain, muted);
    }

    pub fn configure(&self, settings: AudioSettings) {
        let s = &self.shared;
        s.apm.configure(&settings.processing);
        lock(&s.capture).configure(settings.processing);
        s.mixer.set_master(settings.output_volume);
        *lock(&s.settings) = settings;
        s.wake();
    }

    pub fn set_metering(&self, on: bool) {
        self.shared.metering.store(on, Ordering::Relaxed);
        self.shared.wake();
    }

    pub fn set_testing(&self, on: bool) {
        lock(&self.shared.monitor).clear();
        self.shared.testing.store(on, Ordering::Relaxed);
        self.shared.wake();
    }

    pub fn play(&self, tone: Tone) {
        lock(&self.shared.tones).push((Arc::new(tones::samples(tone)), 0));
        self.shared.wake();
    }

    pub fn set_ringing(&self, on: bool) {
        let mut ringing = lock(&self.shared.ringing);
        if on != ringing.is_some() {
            *ringing = on.then(|| (Arc::new(tones::ring()), 0));
            drop(ringing);
            self.shared.wake();
        }
    }

    /// Sendet den Ton eines Programms über die Übertragung `link` mit.
    pub fn share_sound(&self, link: LinkId, source: Option<String>) {
        *lock(&self.shared.share) = source.map(|source| ShareSound { source, link });
        self.shared.wake();
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        for link in lock(&self.shared.links).values() {
            link.leave();
        }
    }
}

impl Shared {
    fn wake(&self) {
        let _ = self.audio.send(());
    }

    fn now_ms(&self) -> u64 {
        self.started.elapsed().as_millis() as u64
    }

    fn on_link(&self, id: LinkId, event: LinkEvent) {
        match &event {
            LinkEvent::Closed(_) => {
                lock(&self.links).remove(&id);
                lock(&self.share).take_if(|s| s.link == id);
                self.wake();
            }
            LinkEvent::Connected => self.wake(),
            LinkEvent::Stats(s) => {
                // Bei Verlust mehr Reserve mitschicken; die Rückrichtung ist meist ähnlich gut.
                let loss = (s.loss.round() as i32).clamp(5, 30);
                if self.loss.swap(loss, Ordering::Relaxed) != loss {
                    if let Some(e) = lock(&self.encoder).as_mut() {
                        e.set_packet_loss(loss);
                    }
                }
            }
            _ => {}
        }
        (self.sink)(Event::Link(id, event));
    }

    fn call(&self) -> Option<Arc<Link>> {
        lock(&self.links).values().find(|l| l.purpose == Purpose::Call).cloned()
    }

    // ------------------------------------------------ Was gerade nötig ist

    fn wants_output(&self) -> bool {
        !lock(&self.links).is_empty()
            || !lock(&self.tones).is_empty()
            || lock(&self.ringing).is_some()
            || self.testing.load(Ordering::Relaxed)
    }

    fn wants_input(&self) -> bool {
        let talking = !self.suppressed.load(Ordering::Relaxed) && self.call().is_some();
        talking || self.testing.load(Ordering::Relaxed) || self.metering.load(Ordering::Relaxed)
    }

    // -------------------------------------------------------- Lautsprecher

    /// Die nächsten 10 ms für den Lautsprecher
    fn fill(&self, out: &mut [f32]) {
        self.output_alive.store(self.now_ms(), Ordering::Relaxed);
        self.mixer.mix(out, Instant::now());
        {
            let mut tones = lock(&self.tones);
            for (samples, at) in tones.iter_mut() {
                add_mono(out, &samples[*at..]);
                *at = (*at + BLOCK / 2).min(samples.len());
            }
            tones.retain(|(s, at)| *at < s.len());
        }
        if let Some((samples, at)) = lock(&self.ringing).as_mut() {
            add_mono(out, &samples[*at..]);
            *at = (*at + BLOCK / 2) % samples.len();
        }
        if self.testing.load(Ordering::Relaxed) {
            let mut monitor = lock(&self.monitor);
            // 60 ms Vorrat, damit es nicht stottert
            if monitor.len() > TEN_MS * 6 {
                let block: Vec<f32> = monitor.drain(..TEN_MS).collect();
                add_mono(out, &block);
            }
        }
        for v in out.iter_mut() {
            *v = v.clamp(-1.0, 1.0);
        }
        self.apm.played(out);
    }

    // ------------------------------------------------------------ Mikrofon

    /// 10 ms vom Mikrofon
    fn on_mic(&self, block: &mut [f32; TEN_MS]) {
        self.input_alive.store(self.now_ms(), Ordering::Relaxed);
        let key = self.key_down.load(Ordering::Relaxed);
        let (voice, level, open) = {
            let mut c = lock(&self.capture);
            let v = c.process(&self.apm, block, key);
            (v, c.level, c.is_open())
        };
        let Some(voice) = voice else { return };
        if self.metering.load(Ordering::Relaxed) {
            (self.sink)(Event::Level { db: level, open });
        }
        if self.testing.load(Ordering::Relaxed) {
            let mut monitor = lock(&self.monitor);
            if let Voice::Talk(pcm) = &voice {
                monitor.extend(pcm);
            } else {
                monitor.extend(std::iter::repeat_n(0.0, FRAME));
            }
            let excess = monitor.len().saturating_sub(TEN_MS * 40);
            monitor.drain(..excess);
        }
        let Some(link) = self.call() else { return };
        let silent = self.muted.load(Ordering::Relaxed) || self.deafened.load(Ordering::Relaxed) || self.suppressed.load(Ordering::Relaxed);
        match voice {
            Voice::Talk(pcm) if !silent => {
                let mut encoder = lock(&self.encoder);
                if encoder.is_none() {
                    *encoder = Encoder::new(Use::Voice, self.bitrate.load(Ordering::Relaxed));
                    if let Some(e) = encoder.as_mut() {
                        e.set_packet_loss(self.loss.load(Ordering::Relaxed));
                    }
                }
                if let Some(packet) = encoder.as_mut().and_then(|e| e.encode(&pcm)) {
                    link.send_audio(&packet);
                }
            }
            _ => link.send_quiet(),
        }
    }
}

fn add_mono(out: &mut [f32], mono: &[f32]) {
    for (o, v) in out.chunks_exact_mut(2).zip(mono) {
        o[0] += v;
        o[1] += v;
    }
}

/// Meldet Änderungen daran, wer gerade spricht.
async fn speaking_loop(shared: std::sync::Weak<Shared>) {
    let mut last: HashMap<LinkId, HashSet<u64>> = HashMap::new();
    loop {
        tokio::time::sleep(Duration::from_millis(80)).await;
        let Some(s) = shared.upgrade() else { return };
        let now = Instant::now();
        let links: Vec<Arc<Link>> = lock(&s.links).values().cloned().collect();
        last.retain(|id, _| links.iter().any(|l| l.id == *id));
        for l in &links {
            let mut users = s.mixer.speaking(l.id, now);
            if l.purpose == Purpose::Call && l.is_talking() {
                users.insert(s.me.load(Ordering::Relaxed));
            }
            if last.get(&l.id).map_or(!users.is_empty(), |u| *u != users) {
                let mut list: Vec<u64> = users.iter().copied().collect();
                list.sort_unstable();
                (s.sink)(Event::Speaking { link: l.id, users: list });
                last.insert(l.id, users);
            }
        }
        if links.is_empty() {
            s.ticking.store(false, Ordering::SeqCst);
            // Kam genau jetzt eine neue Verbindung dazu, läuft diese Schleife weiter.
            if lock(&s.links).is_empty() || s.ticking.swap(true, Ordering::SeqCst) {
                return;
            }
        }
    }
}

/// Ein offenes Gerät und womit es geöffnet wurde
struct Opened {
    device: Option<String>,
    _stream: Stream,
}

/// Ohne Lebenszeichen gilt ein Gerät nach dieser Zeit als verschwunden.
const DEAD_AFTER: u64 = 3000;

/// Öffnet und schließt Geräte, wie es gerade gebraucht wird, und versucht es bei
/// Fehlern (Gerät abgezogen, Tonserver neu gestartet) immer wieder.
fn device_thread(shared: &std::sync::Weak<Shared>, commands: &mpsc::Receiver<()>) {
    let mut output: Option<Opened> = None;
    let mut input: Option<Opened> = None;
    let mut system: Option<(String, LinkId, Stream)> = None;
    let mut errors: (Option<String>, Option<String>) = (None, None);
    let mut idle_since: Option<Instant> = None;
    loop {
        // Ohne offene Geräte und offene Wünsche schläft der Faden ganz.
        let watching = output.is_some() || input.is_some() || system.is_some() || errors != (None, None);
        let woken = if watching {
            commands.recv_timeout(Duration::from_millis(700))
        } else {
            commands.recv().map_err(|_| mpsc::RecvTimeoutError::Disconnected)
        };
        match woken {
            Err(mpsc::RecvTimeoutError::Disconnected) => return,
            _ => while commands.try_recv().is_ok() {},
        }
        let Some(s) = shared.upgrade() else { return };
        let settings = lock(&s.settings).clone();
        let now = s.now_ms();

        // Lautsprecher: nach dem letzten Ton noch kurz offen lassen
        let want = s.wants_output();
        idle_since = if want { None } else { idle_since.or_else(|| Some(Instant::now())) };
        let stale = output.as_ref().is_some_and(|o| {
            o.device != settings.output || now.saturating_sub(s.output_alive.load(Ordering::Relaxed)) > DEAD_AFTER
        });
        if stale || idle_since.is_some_and(|t| t.elapsed() > Duration::from_millis(600)) {
            output = None;
        }
        let mut failed = (None, None);
        if want && output.is_none() {
            s.output_alive.store(now, Ordering::Relaxed);
            let weak = shared.clone();
            let fill = Box::new(move |out: &mut [f32]| match weak.upgrade() {
                Some(s) => s.fill(out),
                None => out.fill(0.0),
            });
            match audio::open_output(settings.output.as_deref(), fill) {
                Ok(stream) => output = Some(Opened { device: settings.output.clone(), _stream: stream }),
                Err(e) => {
                    // Verpasste Töne verfallen, sonst erklingen später alle auf einmal
                    lock(&s.tones).clear();
                    failed.1 = Some(e);
                }
            }
        }

        // Mikrofon
        let want = s.wants_input();
        let stale = input.as_ref().is_some_and(|i| {
            i.device != settings.input || now.saturating_sub(s.input_alive.load(Ordering::Relaxed)) > DEAD_AFTER
        });
        if input.is_some() && (stale || !want) {
            input = None;
            lock(&s.capture).reset();
            if let Some(l) = s.call() {
                l.finish_speaking();
            }
        }
        if want && input.is_none() {
            s.input_alive.store(now, Ordering::Relaxed);
            let weak = shared.clone();
            let mut waiting: Vec<f32> = Vec::with_capacity(TEN_MS * 4);
            let push = Box::new(move |data: &[f32]| {
                let Some(s) = weak.upgrade() else { return };
                waiting.extend_from_slice(data);
                let whole = waiting.len() / TEN_MS * TEN_MS;
                for block in waiting[..whole].chunks_exact(TEN_MS) {
                    let mut b = [0.0; TEN_MS];
                    b.copy_from_slice(block);
                    s.on_mic(&mut b);
                }
                waiting.drain(..whole);
            });
            match audio::open_input(settings.input.as_deref(), push) {
                Ok(stream) => input = Some(Opened { device: settings.input.clone(), _stream: stream }),
                Err(e) => failed.0 = Some(e),
            }
        }
        if failed != errors {
            errors.clone_from(&failed);
            (s.sink)(Event::Device { input: failed.0, output: failed.1 });
        }

        // Ton der eigenen Übertragung
        let share = lock(&s.share).as_ref().map(|x| (x.source.clone(), x.link));
        if system.as_ref().map(|(source, link, _)| (source.clone(), *link)) != share {
            system = None;
            if let Some((source, id)) = share {
                let link = lock(&s.links).get(&id).cloned();
                if let Some(link) = link {
                    match audio::open_sound(&source, share_sound(link)) {
                        Ok(stream) => system = Some((source, id, stream)),
                        Err(e) => {
                            log::warn!("Ton der Übertragung: {e}");
                            *lock(&s.share) = None;
                        }
                    }
                }
            }
        }
    }
}

/// Kodiert mitgeschnittenen Ton in Stereo; bei Stille wird nichts gesendet.
fn share_sound(link: Arc<Link>) -> audio::Push {
    let mut encoder = Encoder::new(Use::Music, 128_000);
    let mut waiting: Vec<f32> = Vec::with_capacity(FRAME * 4);
    let mut quiet = 0;
    Box::new(move |data| {
        waiting.extend_from_slice(data);
        while waiting.len() >= FRAME * 2 {
            let frame: Vec<f32> = waiting.drain(..FRAME * 2).collect();
            quiet = if frame.iter().all(|v| v.abs() < 1e-5) { quiet + 1 } else { 0 };
            if quiet > 10 {
                link.send_quiet();
            } else if let Some(p) = encoder.as_mut().and_then(|e| e.encode(&frame)) {
                link.send_audio(&p);
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dsp::{Gate, Noise};

    fn engine() -> (Engine, mpsc::Receiver<Event>, tokio::runtime::Runtime) {
        let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(1).enable_all().build().unwrap();
        let (tx, rx) = mpsc::channel();
        let tx = Mutex::new(tx);
        let e = Engine::new(
            runtime.handle().clone(),
            Arc::new(move |e| {
                let _ = lock(&tx).send(e);
            }),
        );
        (e, rx, runtime)
    }

    #[test]
    fn meter_shows_voice_and_stops() {
        let (e, rx, _rt) = engine();
        e.configure(AudioSettings {
            processing: Processing { gate: Gate::Level(-40.0), noise: Noise::Off, echo: false, auto_gain: false, volume: 1.0 },
            ..AudioSettings::default()
        });
        e.set_metering(true);
        let mut best = -100.0f32;
        let mut opened = false;
        let end = Instant::now() + Duration::from_secs(4);
        while Instant::now() < end && !(best > -30.0 && opened) {
            if let Ok(Event::Level { db, open }) = rx.recv_timeout(Duration::from_secs(2)) {
                best = best.max(db);
                opened |= open;
            }
        }
        assert!(best > -30.0 && opened, "{best} {opened}");
        e.set_metering(false);
        std::thread::sleep(Duration::from_millis(300));
        while rx.try_recv().is_ok() {}
        assert!(rx.recv_timeout(Duration::from_millis(200)).is_err(), "Mikrofon muss zu sein");
    }

    #[test]
    fn tones_and_ringing_reach_the_speaker() {
        let (e, _rx, _rt) = engine();
        let loud = |e: &Engine| {
            let mut out = [0.0; BLOCK];
            e.shared.fill(&mut out);
            out.iter().fold(0.0f32, |p, v| p.max(v.abs()))
        };
        assert_eq!(loud(&e), 0.0);
        e.set_ringing(true);
        assert!(e.shared.wants_output());
        let peak = (0..20).map(|_| loud(&e)).fold(0.0, f32::max);
        assert!(peak > 0.1, "{peak}");
        e.set_ringing(false);
        e.play(Tone::Join);
        let peak = (0..20).map(|_| loud(&e)).fold(0.0, f32::max);
        assert!(peak > 0.05, "{peak}");
        for _ in 0..60 {
            loud(&e);
        }
        assert_eq!(loud(&e), 0.0);
        assert!(!e.shared.wants_output() && !e.shared.wants_input());
    }
}
