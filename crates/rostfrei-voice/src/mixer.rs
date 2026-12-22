//! Mischt alle Stimmen und Übertragungen zu dem, was aus dem Lautsprecher kommt.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use crate::codec::SILENCE;
use crate::jitter::{Receiver, Stats, BLOCK};

/// Verbindung, zu der ein Tonstrom gehört (Anruf oder eine Übertragung)
pub type LinkId = u32;

/// So lange nach dem letzten hörbaren Paket gilt jemand noch als sprechend.
const SPEAKING_HOLD: Duration = Duration::from_millis(250);

struct Source {
    receiver: Receiver,
    user: Option<u64>,
    last_heard: Option<Instant>,
}

#[derive(Clone, Copy)]
struct Volume {
    gain: f32,
    muted: bool,
}

struct Inner {
    sources: HashMap<(LinkId, u32), Source>,
    /// Lautstärke je Verbindung und Person – die Übertragung einer Person regelt man getrennt.
    volumes: HashMap<(bool, u64), Volume>,
    /// Verbindungen, die eine Übertragung sind
    streams: HashSet<LinkId>,
    deafened: bool,
    master: f32,
    /// Sanfter Begrenzer: aktuelle Absenkung
    limiter: f32,
}

pub struct Mixer(Mutex<Inner>);

impl Default for Mixer {
    fn default() -> Self {
        Self(Mutex::new(Inner {
            sources: HashMap::new(),
            volumes: HashMap::new(),
            streams: HashSet::new(),
            deafened: false,
            master: 1.0,
            limiter: 1.0,
        }))
    }
}

impl Mixer {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Entschlüsseltes Opus-Paket eines Stroms.
    pub fn push(&self, link: LinkId, ssrc: u32, sequence: u16, timestamp: u32, packet: Vec<u8>, now: Instant) {
        let audible = packet != SILENCE;
        let mut m = self.lock();
        let source = match m.sources.entry((link, ssrc)) {
            std::collections::hash_map::Entry::Occupied(e) => e.into_mut(),
            std::collections::hash_map::Entry::Vacant(e) => {
                let Some(receiver) = Receiver::new() else { return };
                e.insert(Source { receiver, user: None, last_heard: None })
            }
        };
        source.receiver.push(sequence, timestamp, packet, now);
        if audible {
            source.last_heard = Some(now);
        } else if source.last_heard.is_some() {
            source.last_heard = None;
        }
    }

    /// Wem ein Strom gehört (aus dem Speaking- oder Video-Ereignis).
    pub fn assign(&self, link: LinkId, ssrc: u32, user: u64) {
        let mut m = self.lock();
        if let Some(s) = m.sources.get_mut(&(link, ssrc)) {
            s.user = Some(user);
        } else if let Some(receiver) = Receiver::new() {
            m.sources.insert((link, ssrc), Source { receiver, user: Some(user), last_heard: None });
        }
    }

    pub fn remove_user(&self, link: LinkId, user: u64) {
        self.lock().sources.retain(|(l, _), s| *l != link || s.user != Some(user));
    }

    pub fn remove_link(&self, link: LinkId) {
        let mut m = self.lock();
        m.sources.retain(|(l, _), _| *l != link);
        m.streams.remove(&link);
    }

    /// Kennzeichnet eine Verbindung als Bildschirmübertragung.
    pub fn mark_stream(&self, link: LinkId) {
        self.lock().streams.insert(link);
    }

    /// Lautstärke einer Person: 1.0 = unverändert, höchstens 2.0.
    pub fn set_user_volume(&self, stream: bool, user: u64, gain: f32, muted: bool) {
        let gain = if gain.is_finite() { gain.clamp(0.0, 2.0) } else { 1.0 };
        self.lock().volumes.insert((stream, user), Volume { gain, muted });
    }

    pub fn set_deafened(&self, deafened: bool) {
        self.lock().deafened = deafened;
    }

    pub fn set_master(&self, gain: f32) {
        self.lock().master = if gain.is_finite() { gain.clamp(0.0, 2.0) } else { 1.0 };
    }

    /// Wer gerade zu hören ist.
    pub fn speaking(&self, link: LinkId, now: Instant) -> HashSet<u64> {
        self.lock()
            .sources
            .iter()
            .filter(|((l, _), s)| *l == link && s.last_heard.is_some_and(|t| now.duration_since(t) < SPEAKING_HOLD))
            .filter_map(|(_, s)| s.user)
            .collect()
    }

    pub fn stats(&self, link: LinkId) -> Stats {
        self.lock().sources.iter().filter(|((l, _), _)| *l == link).fold(Stats::default(), |a, (_, s)| Stats {
            received: a.received + s.receiver.stats.received,
            lost: a.lost + s.receiver.stats.lost,
            late: a.late + s.receiver.stats.late,
        })
    }

    /// Mischt die nächsten 10 ms (Stereo, 48 kHz) nach `out`.
    pub fn mix(&self, out: &mut [f32], now: Instant) {
        debug_assert_eq!(out.len(), BLOCK);
        out.fill(0.0);
        let m = &mut *self.lock();
        for ((link, _), source) in &mut m.sources {
            let stream = m.streams.contains(link);
            let volume = source.user.and_then(|u| m.volumes.get(&(stream, u))).copied().unwrap_or(Volume { gain: 1.0, muted: false });
            let gain = if volume.muted || m.deafened { 0.0 } else { volume.gain * m.master };
            // Auch stumm weiterlaufen lassen, damit nichts nachkommt
            source.receiver.mix_into(out, gain, now);
        }
        // Begrenzer: schnell absenken, langsam lösen
        let peak = out.iter().fold(0.0f32, |p, v| p.max(v.abs()));
        let wanted = if peak > 0.98 { 0.98 / peak } else { 1.0 };
        let start = m.limiter;
        let end = if wanted < start { wanted } else { (start + 0.02).min(wanted) };
        m.limiter = end;
        if start < 1.0 || end < 1.0 {
            let first = start.min(end);
            for (i, v) in out.iter_mut().enumerate() {
                let t = (i / 2) as f32 / (BLOCK / 2) as f32;
                *v = (*v * (first + (end - first) * t)).clamp(-1.0, 1.0);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::codec::{Encoder, Use, FRAME};

    fn feed(m: &Mixer, link: LinkId, ssrc: u32, freq: f32, amp: f32, n: usize, t0: Instant) {
        let mut enc = Encoder::new(Use::Voice, 64_000).unwrap();
        for f in 0..n {
            let pcm: Vec<f32> =
                (0..FRAME).map(|i| ((f * FRAME + i) as f32 / 48_000.0 * freq * std::f32::consts::TAU).sin() * amp).collect();
            m.push(link, ssrc, f as u16, (f * FRAME) as u32, enc.encode(&pcm).unwrap(), t0 + Duration::from_millis(f as u64 * 20));
        }
    }

    fn run(m: &Mixer, blocks: usize, t0: Instant) -> Vec<f32> {
        let mut all = Vec::new();
        for i in 0..blocks {
            let mut out = [0.0; BLOCK];
            m.mix(&mut out, t0 + Duration::from_millis(400 + i as u64 * 10));
            all.extend_from_slice(&out);
        }
        all
    }

    fn rms(v: &[f32]) -> f32 {
        (v.iter().map(|x| x * x).sum::<f32>() / v.len() as f32).sqrt()
    }

    #[test]
    fn volumes_deafen_and_speaking() {
        let t0 = Instant::now();
        let level = |setup: &dyn Fn(&Mixer)| {
            let m = Mixer::default();
            m.assign(1, 10, 100);
            setup(&m);
            feed(&m, 1, 10, 300.0, 0.3, 20, t0);
            rms(&run(&m, 30, t0)[BLOCK * 10..])
        };
        let normal = level(&|_| {});
        assert!(normal > 0.12, "{normal}");
        let half = level(&|m| m.set_user_volume(false, 100, 0.5, false));
        assert!((half / normal - 0.5).abs() < 0.05, "{half} zu {normal}");
        assert_eq!(level(&|m| m.set_user_volume(false, 100, 1.0, true)), 0.0);
        assert_eq!(level(&|m| m.set_deafened(true)), 0.0);
        // Die Lautstärke der Übertragung ist getrennt
        assert!((level(&|m| m.set_user_volume(true, 100, 0.0, true)) - normal).abs() < 0.01);

        let m = Mixer::default();
        m.assign(1, 10, 100);
        feed(&m, 1, 10, 300.0, 0.3, 5, t0);
        let at = t0 + Duration::from_millis(100);
        assert_eq!(m.speaking(1, at), HashSet::from([100]));
        assert!(m.speaking(2, at).is_empty());
        assert!(m.speaking(1, at + Duration::from_secs(1)).is_empty());
        m.push(1, 10, 5, 4800, SILENCE.to_vec(), at);
        assert!(m.speaking(1, at).is_empty(), "Stille beendet das Sprechen sofort");
        m.remove_user(1, 100);
        assert_eq!(m.stats(1), Stats::default());
    }

    #[test]
    fn loud_crowd_is_limited() {
        let t0 = Instant::now();
        let m = Mixer::default();
        for s in 0..8 {
            feed(&m, 1, s, 200.0 + 60.0 * s as f32, 0.6, 25, t0);
        }
        let out = run(&m, 40, t0);
        let peak = out.iter().fold(0.0f32, |p, v| p.max(v.abs()));
        assert!(peak <= 1.0, "Spitze {peak}");
        assert!(rms(&out[BLOCK * 10..]) > 0.2);
        m.remove_link(1);
        assert_eq!(rms(&run(&m, 2, t0)), 0.0);
    }
}
