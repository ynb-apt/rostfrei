//! Empfangspuffer je Tonstrom: ordnet Pakete, gleicht schwankende Laufzeiten aus
//! und überbrückt Verluste.

use std::collections::{BTreeMap, VecDeque};
use std::time::{Duration, Instant};

use crate::codec::{Decoder, FRAME, SILENCE};
use crate::rtp::SequenceUnwrapper;

/// Werte in 10 ms Stereo – so viel holt die Mischung auf einmal ab.
pub const BLOCK: usize = 960;

const FRAME_MS: f32 = 20.0;
/// Kleinster und größter Vorrat in Paketen
const MIN_TARGET: usize = 2;
const MAX_TARGET: usize = 15;
/// Mehr als eine Sekunde staut sich nie an.
const MAX_PACKETS: usize = 50;
/// So viele fehlende Pakete werden am Ende überbrückt, bevor Ruhe ist.
const MAX_CONCEAL: u32 = 4;

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Stats {
    pub received: u64,
    pub lost: u64,
    pub late: u64,
}

pub struct Receiver {
    decoder: Decoder,
    seq: SequenceUnwrapper,
    packets: BTreeMap<u64, Vec<u8>>,
    next: Option<u64>,
    playing: bool,
    pcm: VecDeque<f32>,
    /// Geschätzte Schwankung der Laufzeit in ms
    jitter: f32,
    last_arrival: Option<(Instant, u32)>,
    waiting_since: Option<Instant>,
    concealed: u32,
    /// Letztes Paket war Stille: Der Beitrag ist zu Ende, nichts überbrücken.
    ended: bool,
    /// Blöcke in Folge, in denen mehr Vorrat da war als nötig
    surplus: u32,
    pub stats: Stats,
}

impl Receiver {
    pub fn new() -> Option<Self> {
        Some(Self {
            decoder: Decoder::new()?,
            seq: SequenceUnwrapper::default(),
            packets: BTreeMap::new(),
            next: None,
            playing: false,
            pcm: VecDeque::with_capacity(BLOCK * 8),
            jitter: 5.0,
            last_arrival: None,
            waiting_since: None,
            concealed: 0,
            ended: false,
            surplus: 0,
            stats: Stats::default(),
        })
    }

    fn target(&self) -> usize {
        ((self.jitter * 3.0 / FRAME_MS).ceil() as usize + 1).clamp(MIN_TARGET, MAX_TARGET)
    }

    /// Neues Paket im Klartext. `false`, wenn es zu spät kam.
    pub fn push(&mut self, sequence: u16, timestamp: u32, packet: Vec<u8>, now: Instant) -> bool {
        let number = self.seq.unwrap(sequence);
        self.stats.received += 1;

        if let Some((at, ts)) = self.last_arrival {
            let media = timestamp.wrapping_sub(ts) as i32 as f32 / 48.0;
            // Nach einer Sprechpause sagt der Abstand nichts über die Leitung.
            if (0.0..500.0).contains(&media) {
                let wall = now.duration_since(at).as_secs_f32() * 1000.0;
                let d = (wall - media).abs().min(200.0);
                self.jitter += (d - self.jitter) / 16.0;
            }
        }
        if self.last_arrival.is_none_or(|(_, ts)| (timestamp.wrapping_sub(ts) as i32) > 0) {
            self.last_arrival = Some((now, timestamp));
        }

        if self.next.is_some_and(|n| self.playing && number < n) {
            self.stats.late += 1;
            self.jitter = (self.jitter + 4.0).min(80.0);
            return false;
        }
        self.packets.insert(number, packet);
        while self.packets.len() > MAX_PACKETS {
            self.packets.pop_first();
            self.next = self.packets.first_key_value().map(|(k, _)| *k);
        }
        if !self.playing && self.waiting_since.is_none() {
            self.waiting_since = Some(now);
        }
        true
    }

    /// Holt 10 ms Stereo ab und mischt sie (mal `gain`) in `out`.
    /// `false`, wenn gerade nichts zu hören ist.
    pub fn mix_into(&mut self, out: &mut [f32], gain: f32, now: Instant) -> bool {
        debug_assert_eq!(out.len(), BLOCK);
        while self.pcm.len() < BLOCK {
            if !self.fill(now) {
                break;
            }
        }
        if self.pcm.is_empty() {
            return false;
        }
        self.shrink();
        let n = self.pcm.len().min(BLOCK);
        for (o, v) in out.iter_mut().zip(self.pcm.drain(..n)) {
            *o += v * gain;
        }
        true
    }

    fn decode_into_pcm(&mut self, f: impl FnOnce(&mut Decoder, &mut Vec<f32>) -> Option<usize>) -> bool {
        let mut buf = Vec::with_capacity(FRAME * 2);
        let ok = f(&mut self.decoder, &mut buf).is_some();
        self.pcm.extend(buf);
        ok
    }

    /// Dekodiert das nächste Paket; `false`, wenn nichts mehr kommt.
    fn fill(&mut self, now: Instant) -> bool {
        let Some((&first, _)) = self.packets.first_key_value() else {
            return self.underrun();
        };
        if !self.playing {
            let waited = self.waiting_since.map_or(Duration::ZERO, |t| now.duration_since(t));
            let target = self.target();
            if self.packets.len() < target && waited < Duration::from_millis(20 * target as u64) {
                return false;
            }
            self.playing = true;
            self.ended = false;
            self.waiting_since = None;
            self.next = Some(first);
        }
        let mut next = self.next.unwrap_or(first);
        // Weit voraus (z. B. nach einer Unterbrechung): dorthin springen
        if first > next + 10 {
            next = first;
        }
        self.next = Some(next + 1);
        self.concealed = 0;
        if let Some(packet) = self.packets.remove(&next) {
            self.ended = packet == SILENCE;
            if !self.decode_into_pcm(|d, out| d.decode(&packet, out)) {
                self.decode_into_pcm(|d, out| d.conceal(out));
            }
            return true;
        }
        // Lücke: aus der Reserve des Folgepakets, sonst überbrücken
        self.stats.lost += 1;
        let following = if first == next + 1 { self.packets.get(&first).cloned() } else { None };
        match following {
            Some(p) if p != SILENCE => self.decode_into_pcm(|d, out| d.recover(&p, out)),
            _ => self.decode_into_pcm(|d, out| d.conceal(out)),
        };
        true
    }

    /// Nichts mehr da: kurz überbrücken, dann verstummen. Die erwartete Nummer bleibt
    /// stehen – kommt das Paket doch noch, wächst dadurch nur der Vorrat.
    fn underrun(&mut self) -> bool {
        if !self.playing {
            return false;
        }
        if self.ended || self.concealed >= MAX_CONCEAL {
            self.playing = false;
            self.waiting_since = None;
            self.surplus = 0;
            return false;
        }
        self.concealed += 1;
        self.decode_into_pcm(|d, out| d.conceal(out))
    }

    /// Zu großer Vorrat: 10 ms per Überblendung einsparen, damit das Gespräch nicht nachhängt.
    fn shrink(&mut self) {
        if self.packets.len() > self.target() + 1 {
            self.surplus += 1;
        } else {
            self.surplus = 0;
        }
        if self.surplus < 20 || self.pcm.len() < BLOCK * 2 {
            // Es muss genug dekodiert sein, um zwei Blöcke zu überblenden.
            if self.surplus >= 20 && !self.packets.is_empty() {
                let now = Instant::now();
                self.fill(now);
            }
            if self.surplus < 20 || self.pcm.len() < BLOCK * 2 {
                return;
            }
        }
        self.surplus = 12;
        let frames = BLOCK / 2;
        for i in 0..frames {
            let t = i as f32 / frames as f32;
            for c in 0..2 {
                let k = i * 2 + c;
                self.pcm[k] = self.pcm[k] * (1.0 - t) + self.pcm[BLOCK + k] * t;
            }
        }
        self.pcm.drain(BLOCK..BLOCK * 2);
    }

    /// Vorrat in Millisekunden (für Tests und Anzeige)
    pub fn buffered_ms(&self) -> usize {
        self.packets.len() * 20 + self.pcm.len() / 96
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::codec::{Encoder, Use};

    fn packets(n: usize) -> Vec<Vec<u8>> {
        let mut enc = Encoder::new(Use::Voice, 48_000).unwrap();
        (0..n)
            .map(|f| {
                let pcm: Vec<f32> = (0..FRAME)
                    .map(|i| ((f * FRAME + i) as f32 / 48_000.0 * 300.0 * std::f32::consts::TAU).sin() * 0.4)
                    .collect();
                enc.encode(&pcm).unwrap()
            })
            .collect()
    }

    fn level(b: &[f32]) -> f32 {
        (b.iter().map(|x| x * x).sum::<f32>() / b.len() as f32).sqrt()
    }

    /// Spielt Ankünfte (ms, Nummer) gegen eine Uhr ab, die alle 10 ms einen Block holt.
    fn play(r: &mut Receiver, data: &[Vec<u8>], arrivals: &[(u64, usize)], until: u64) -> Vec<f32> {
        let t0 = Instant::now();
        let mut levels = Vec::new();
        let mut i = 0;
        for ms in (0..until).step_by(10) {
            let now = t0 + Duration::from_millis(ms);
            while i < arrivals.len() && arrivals[i].0 <= ms {
                let n = arrivals[i].1;
                r.push(n as u16, (n * FRAME) as u32, data[n].clone(), t0 + Duration::from_millis(arrivals[i].0));
                i += 1;
            }
            let mut out = [0.0; BLOCK];
            r.mix_into(&mut out, 1.0, now);
            levels.push(level(&out));
        }
        levels
    }

    #[test]
    fn steady_stream_plays_without_gaps() {
        let data = packets(50);
        let arrivals: Vec<_> = (0..50).map(|n| (n as u64 * 20, n)).collect();
        let mut r = Receiver::new().unwrap();
        let levels = play(&mut r, &data, &arrivals, 1000);
        assert!(levels[..2].iter().all(|l| *l == 0.0), "erst Vorrat sammeln");
        assert!(levels[8..96].iter().all(|l| *l > 0.15), "Lücke: {levels:?}");
        assert_eq!((r.stats.received, r.stats.lost, r.stats.late), (50, 0, 0));
    }

    #[test]
    fn reordering_and_loss() {
        let data = packets(50);
        let mut arrivals: Vec<_> = (0..50).filter(|n| *n != 20 && *n != 30).map(|n| (n as u64 * 20, n)).collect();
        // 10 und 11 vertauscht
        arrivals[10] = (200, 11);
        arrivals[11] = (210, 10);
        let mut r = Receiver::new().unwrap();
        let levels = play(&mut r, &data, &arrivals, 1000);
        assert!(levels[8..94].iter().all(|l| *l > 0.08), "Lücke: {levels:?}");
        assert_eq!(r.stats.lost, 2);
    }

    #[test]
    fn jittery_line_recovers_and_shrinks_again() {
        let data = packets(400);
        // Erst 1 s ruhig, dann ein Aussetzer von 160 ms, danach alles auf einmal
        let mut at = 0u64;
        let arrivals: Vec<_> = (0..400)
            .map(|n| {
                let ideal = n as u64 * 20;
                at = if (50..58).contains(&n) { 1160 } else { ideal.max(at) };
                (at, n)
            })
            .collect();
        let mut r = Receiver::new().unwrap();
        let levels = play(&mut r, &data, &arrivals, 8000);
        let silent = levels[8..780].iter().filter(|l| **l < 0.05).count();
        assert!(silent < 20, "{silent} stumme Blöcke");
        assert!(r.buffered_ms() < 140, "Vorrat {} ms", r.buffered_ms());
    }

    #[test]
    fn end_of_speech_is_silent_and_restart_works() {
        let mut data = packets(20);
        data.extend(std::iter::repeat_n(SILENCE.to_vec(), 5));
        data.extend(packets(20));
        let mut arrivals: Vec<_> = (0..25).map(|n| (n as u64 * 20, n)).collect();
        arrivals.extend((25..45).map(|n| (n as u64 * 20 + 1000, n)));
        let mut r = Receiver::new().unwrap();
        let levels = play(&mut r, &data, &arrivals, 2000);
        assert!(levels[60..148].iter().all(|l| *l < 0.01), "Pause muss still sein");
        assert!(levels[158..184].iter().all(|l| *l > 0.15), "{:?}", &levels[150..190]);
        assert_eq!(r.stats.lost, 0);
    }
}
