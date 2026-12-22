//! Sprachnachrichten: nimmt das Mikrofon auf und packt es als Opus in eine
//! OGG-Datei – ein Kanal, 48 kHz, 32 kbit/s, wie Discords eigene Apps.

use std::sync::{Arc, Mutex, PoisonError};
use std::time::Instant;

use crate::audio::{open_input, Stream};
use crate::codec::{Encoder, Use, FRAME};
use crate::dsp::{dbfs, Apm, Capture, Gate, Processing, Voice, TEN_MS};

const BITRATE: i32 = 32_000;
/// Werte, die ein Opus-Dekoder am Anfang verwirft (Vorlauf des Kodierers)
const PRE_SKIP: u16 = 312;
/// Ein Punkt der Wellenform je 100 ms (fünf Pakete), höchstens 256
const PACKETS_PER_POINT: usize = 5;
const MAX_POINTS: usize = 256;

/// Fertige Aufnahme.
#[derive(Debug, Clone, PartialEq)]
pub struct Recording {
    pub ogg: Vec<u8>,
    pub seconds: f32,
    /// Lautstärke-Verlauf, 0–255
    pub waveform: Vec<u8>,
}

/// Bekommt je Punkt den Pegel (0–1) und die bisherige Länge in Sekunden.
pub type OnLevel = Box<dyn FnMut(f32, f32) + Send>;

struct State {
    apm: Apm,
    capture: Capture,
    encoder: Encoder,
    block: Vec<f32>,
    packets: Vec<Vec<u8>>,
    /// Lautester Wert des laufenden Punkts
    loudest: f32,
    counted: usize,
    points: Vec<f32>,
    on_level: OnLevel,
    last_sound: Instant,
}

pub struct Recorder {
    stream: Stream,
    state: Arc<Mutex<State>>,
}

fn seconds(packets: usize) -> f32 {
    (packets * FRAME) as f32 / 48_000.0
}

/// Pegel in dBFS auf 0–1: leise Umgebung wird 0, laute Sprache 1.
fn share(level: f32) -> f32 {
    ((level + 55.0) / 45.0).clamp(0.0, 1.0)
}

impl State {
    fn new(processing: Processing, on_level: OnLevel) -> Option<Self> {
        // Ohne Lautsprecher kein Echo; aufgenommen wird durchgehend, auch Pausen
        let processing = Processing { echo: false, gate: Gate::Level(f32::NEG_INFINITY), ..processing };
        Some(Self {
            apm: Apm::new(&processing),
            capture: Capture::new(processing),
            encoder: Encoder::new(Use::Voice, BITRATE)?,
            block: Vec::with_capacity(TEN_MS),
            packets: Vec::new(),
            loudest: 0.0,
            counted: 0,
            points: Vec::new(),
            on_level,
            last_sound: Instant::now(),
        })
    }

    fn push(&mut self, samples: &[f32]) {
        self.last_sound = Instant::now();
        for v in samples {
            self.block.push(*v);
            if self.block.len() < TEN_MS {
                continue;
            }
            let mut block = [0.0f32; TEN_MS];
            block.copy_from_slice(&self.block);
            self.block.clear();
            if let Some(Voice::Talk(pcm)) = self.capture.process(&self.apm, &mut block, true) {
                self.packet(&pcm);
            }
        }
    }

    fn packet(&mut self, pcm: &[f32]) {
        let Some(packet) = self.encoder.encode(pcm) else { return };
        self.packets.push(packet);
        self.loudest = self.loudest.max(share(dbfs(pcm)));
        self.counted += 1;
        if self.counted == PACKETS_PER_POINT {
            self.counted = 0;
            let level = std::mem::take(&mut self.loudest);
            self.points.push(level);
            (self.on_level)(level, seconds(self.packets.len()));
        }
    }
}

impl Recorder {
    pub fn start(device: Option<&str>, processing: Processing, on_level: OnLevel) -> Result<Self, String> {
        let state = State::new(processing, on_level).ok_or("Opus-Kodierer nicht verfügbar")?;
        let state = Arc::new(Mutex::new(state));
        let shared = state.clone();
        let stream = open_input(device, Box::new(move |s| shared.lock().unwrap_or_else(PoisonError::into_inner).push(s)))?;
        Ok(Self { stream, state })
    }

    /// Wann das Mikrofon zuletzt etwas geliefert hat (auch Stille zählt).
    pub fn last_sound(&self) -> Instant {
        self.state.lock().unwrap_or_else(PoisonError::into_inner).last_sound
    }

    /// Beendet die Aufnahme. `None`, wenn nichts aufgenommen wurde.
    pub fn finish(self) -> Option<Recording> {
        drop(self.stream);
        let state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        if state.packets.is_empty() {
            return None;
        }
        Some(Recording {
            ogg: ogg_opus(&state.packets, fastrand::u32(..)),
            seconds: seconds(state.packets.len()),
            waveform: waveform(&state.points),
        })
    }
}

/// Auf höchstens 256 Punkte verdichten (jeweils der lauteste).
fn waveform(points: &[f32]) -> Vec<u8> {
    let size = points.len().div_ceil(MAX_POINTS).max(1);
    points.chunks(size).map(|c| (c.iter().copied().fold(0.0, f32::max) * 255.0) as u8).collect()
}

/// Opus-Pakete zu 20 ms als OGG-Datei (RFC 7845).
pub fn ogg_opus(packets: &[Vec<u8>], serial: u32) -> Vec<u8> {
    let mut head = b"OpusHead\x01\x01".to_vec();
    head.extend_from_slice(&PRE_SKIP.to_le_bytes());
    head.extend_from_slice(&48_000u32.to_le_bytes());
    head.extend_from_slice(&[0, 0, 0]); // Verstärkung 0 dB, einfache Kanalordnung
    let vendor = b"Rostfrei";
    let mut tags = b"OpusTags".to_vec();
    tags.extend_from_slice(&(vendor.len() as u32).to_le_bytes());
    tags.extend_from_slice(vendor);
    tags.extend_from_slice(&0u32.to_le_bytes());

    let mut out = Vec::new();
    let mut sequence = 0;
    page(&mut out, serial, &mut sequence, 0x02, 0, &[&head]);
    page(&mut out, serial, &mut sequence, 0x00, 0, &[&tags]);
    // Höchstens eine Sekunde und 255 Längenbytes je Seite
    let mut from = 0;
    while from < packets.len() {
        let mut to = from;
        let mut lacing = 0;
        while to < packets.len() && to - from < 50 {
            lacing += packets[to].len() / 255 + 1;
            if lacing > 255 {
                break;
            }
            to += 1;
        }
        let chunk: Vec<&[u8]> = packets[from..to].iter().map(Vec::as_slice).collect();
        let last = to == packets.len();
        page(&mut out, serial, &mut sequence, if last { 0x04 } else { 0 }, (to * FRAME) as u64, &chunk);
        from = to;
    }
    out
}

fn page(out: &mut Vec<u8>, serial: u32, sequence: &mut u32, flags: u8, granule: u64, packets: &[&[u8]]) {
    let mut lacing = Vec::new();
    for p in packets {
        lacing.extend(std::iter::repeat_n(255u8, p.len() / 255));
        lacing.push((p.len() % 255) as u8);
    }
    let start = out.len();
    out.extend_from_slice(b"OggS\0");
    out.push(flags);
    out.extend_from_slice(&granule.to_le_bytes());
    out.extend_from_slice(&serial.to_le_bytes());
    out.extend_from_slice(&sequence.to_le_bytes());
    out.extend_from_slice(&[0; 4]); // Prüfsumme, folgt unten
    out.push(lacing.len() as u8);
    out.extend_from_slice(&lacing);
    for p in packets {
        out.extend_from_slice(p);
    }
    let sum = crc(&out[start..]);
    out[start + 22..start + 26].copy_from_slice(&sum.to_le_bytes());
    *sequence += 1;
}

/// CRC-32 der OGG-Seiten: Polynom 0x04C11DB7, ungespiegelt, Startwert 0.
fn crc(data: &[u8]) -> u32 {
    data.iter().fold(0u32, |mut sum, b| {
        sum ^= u32::from(*b) << 24;
        for _ in 0..8 {
            sum = if sum & 0x8000_0000 != 0 { (sum << 1) ^ 0x04C1_1DB7 } else { sum << 1 };
        }
        sum
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::codec::Decoder;

    /// Zerlegt eine OGG-Datei wieder in Seiten: (Flags, Position, Pakete)
    fn pages(mut data: &[u8]) -> Vec<(u8, u64, Vec<Vec<u8>>)> {
        let mut out = Vec::new();
        while !data.is_empty() {
            assert_eq!(&data[..5], b"OggS\0");
            let count = data[26] as usize;
            let lacing = &data[27..27 + count];
            let body: usize = lacing.iter().map(|l| *l as usize).sum();
            let size = 27 + count + body;
            let mut copy = data[..size].to_vec();
            let sum = u32::from_le_bytes(copy[22..26].try_into().expect("vier Bytes"));
            copy[22..26].fill(0);
            assert_eq!(crc(&copy), sum, "Prüfsumme");
            let mut packets = vec![Vec::new()];
            let mut at = 27 + count;
            for l in lacing {
                packets.last_mut().expect("Paket").extend_from_slice(&data[at..at + *l as usize]);
                at += *l as usize;
                if *l < 255 {
                    packets.push(Vec::new());
                }
            }
            packets.pop();
            out.push((data[5], u64::from_le_bytes(data[6..14].try_into().expect("acht Bytes")), packets));
            data = &data[size..];
        }
        out
    }

    #[test]
    fn recording_round_trip() {
        let levels = Arc::new(Mutex::new(Vec::new()));
        let seen = levels.clone();
        let processing = Processing { noise: crate::dsp::Noise::Off, auto_gain: false, ..Processing::default() };
        let mut state = State::new(processing, Box::new(move |l, s| seen.lock().expect("Pegel").push((l, s)))).expect("Zustand");
        // 2,5 s: erst Stille, dann ein lauter Ton – in krummen Stücken
        let tone: Vec<f32> = (0..120_000)
            .map(|i| if i < 48_000 { 0.0 } else { (i as f32 * 440.0 * std::f32::consts::TAU / 48_000.0).sin() * 0.5 })
            .collect();
        for part in tone.chunks(777) {
            state.push(part);
        }
        let ogg = ogg_opus(&state.packets, 7);
        let p = pages(&ogg);
        assert_eq!((p[0].0, p[1].0), (0x02, 0));
        assert!(p[0].2[0].starts_with(b"OpusHead") && p[1].2[0].starts_with(b"OpusTags"));
        let audio: Vec<Vec<u8>> = p[2..].iter().flat_map(|x| x.2.clone()).collect();
        assert_eq!(audio, state.packets);
        assert_eq!(p.last().map(|x| (x.0, x.1)), Some((0x04, (state.packets.len() * FRAME) as u64)));
        // Dekodiert klingt es wieder: am Anfang still, am Ende laut
        let mut decoder = Decoder::new().expect("Dekoder");
        let mut pcm = Vec::new();
        for packet in &audio {
            decoder.decode(packet, &mut pcm);
        }
        assert!(dbfs(&pcm[..40_000]) < -50.0 && dbfs(&pcm[pcm.len() - 40_000..]) > -20.0);
        let wave = waveform(&state.points);
        assert!(wave[0] < 20 && *wave.last().expect("Punkte") > 200, "{wave:?}");
        let levels = levels.lock().expect("Pegel");
        assert_eq!(levels.len(), state.points.len());
        assert!((levels.last().expect("Pegel").1 - 2.4).abs() < 0.11);
    }

    #[test]
    fn long_waveforms_are_condensed() {
        assert_eq!(waveform(&[]), Vec::<u8>::new());
        assert_eq!(waveform(&[0.0, 1.0]), vec![0, 255]);
        let long = waveform(&vec![0.5; 3000]);
        assert!(long.len() <= MAX_POINTS && long.iter().all(|v| *v == 127));
    }

    #[test]
    fn big_packets_split_over_pages() {
        let packets = vec![vec![9u8; 1275]; 120];
        let audio: Vec<Vec<u8>> = pages(&ogg_opus(&packets, 1))[2..].iter().flat_map(|x| x.2.clone()).collect();
        assert_eq!(audio, packets);
    }

    #[test]
    fn records_from_the_device() {
        // In Testläufen gibt es nur das stille Ersatzgerät
        let r = Recorder::start(None, Processing::default(), Box::new(|_, _| {})).expect("Aufnahme");
        std::thread::sleep(std::time::Duration::from_millis(300));
        let rec = r.finish().expect("Ton");
        assert!(rec.seconds > 0.1 && rec.ogg.starts_with(b"OggS"));
    }
}
