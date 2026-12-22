//! Aufbereitung des Mikrofons: Echo, Rauschen, Lautstärke und die Frage,
//! ob gerade jemand spricht.

use std::sync::{Mutex, PoisonError};

use nnnoiseless::DenoiseState;
use sonora::config::{
    AdaptiveDigital, EchoCanceller, GainController2, HighPassFilter, MaxProcessingRate, NoiseSuppression, NoiseSuppressionLevel, Pipeline,
};
use sonora::{AudioProcessing, Config, StreamConfig};

use crate::codec::FRAME;

/// 10 ms bei 48 kHz, ein Kanal
pub const TEN_MS: usize = 480;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Noise {
    Off,
    #[default]
    Standard,
    /// Neuronales Netz (RNNoise): entfernt auch Tastatur und Lüfter
    Strong,
}

/// Wann das Mikrofon sendet.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Gate {
    /// Spracherkennung entscheidet
    Auto,
    /// Ab diesem Pegel (dBFS, -100…0)
    Level(f32),
    /// Nur solange die Taste gedrückt ist
    PushToTalk,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Processing {
    pub echo: bool,
    pub noise: Noise,
    pub auto_gain: bool,
    /// Verstärkung vor der Aufbereitung, 1.0 = unverändert
    pub volume: f32,
    pub gate: Gate,
}

impl Default for Processing {
    fn default() -> Self {
        Self { echo: true, noise: Noise::Standard, auto_gain: true, volume: 1.0, gate: Gate::Auto }
    }
}

fn apm_config(p: &Processing) -> Config {
    Config {
        pipeline: Pipeline { maximum_internal_processing_rate: MaxProcessingRate::Rate48kHz, ..Pipeline::default() },
        high_pass_filter: Some(HighPassFilter::default()),
        echo_canceller: p.echo.then(EchoCanceller::default),
        noise_suppression: (p.noise == Noise::Standard)
            .then(|| NoiseSuppression { level: NoiseSuppressionLevel::High, ..NoiseSuppression::default() }),
        gain_controller2: p.auto_gain.then(|| GainController2 {
            adaptive_digital: Some(AdaptiveDigital { initial_gain_db: 6.0, max_gain_db: 24.0, ..AdaptiveDigital::default() }),
            ..GainController2::default()
        }),
        ..Config::default()
    }
}

/// Echo- und Rauschunterdrückung. Der Lautsprecher-Thread meldet, was zu hören
/// ist, der Mikrofon-Thread lässt sich davon das Echo abziehen.
pub struct Apm(Mutex<AudioProcessing>);

impl Apm {
    pub fn new(p: &Processing) -> Self {
        Self(Mutex::new(
            AudioProcessing::builder()
                .config(apm_config(p))
                .capture_config(StreamConfig::new(48_000, 1))
                .render_config(StreamConfig::new(48_000, 1))
                .build(),
        ))
    }

    pub fn configure(&self, p: &Processing) {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).apply_config(apm_config(p));
    }

    /// 10 ms Stereo, wie sie gleich aus dem Lautsprecher kommen.
    pub fn played(&self, stereo: &[f32]) {
        let mut mono = [0.0f32; TEN_MS];
        for (m, s) in mono.iter_mut().zip(stereo.chunks_exact(2)) {
            *m = (s[0] + s[1]) * 0.5;
        }
        let mut out = [0.0f32; TEN_MS];
        let _ = self.0.lock().unwrap_or_else(PoisonError::into_inner).process_render_f32(&[&mono], &mut [&mut out]);
    }

    fn captured(&self, mono: &mut [f32; TEN_MS]) {
        let input = *mono;
        let _ = self.0.lock().unwrap_or_else(PoisonError::into_inner).process_capture_f32(&[&input], &mut [&mut mono[..]]);
    }
}

pub fn dbfs(samples: &[f32]) -> f32 {
    let sum: f32 = samples.iter().map(|v| v * v).sum();
    let rms = (sum / samples.len().max(1) as f32).sqrt();
    if rms < 1e-5 {
        -100.0
    } else {
        20.0 * rms.log10()
    }
}

/// Was der Mikrofon-Thread je 20 ms weitergibt.
#[derive(Debug, Clone, PartialEq)]
pub enum Voice {
    /// Senden
    Talk(Vec<f32>),
    /// Der Beitrag ist zu Ende (einmal je Beitrag)
    End,
    /// Nichts zu senden
    Quiet,
}

/// Zustand des Mikrofon-Threads.
pub struct Capture {
    settings: Processing,
    denoise: Box<DenoiseState<'static>>,
    frame: Vec<f32>,
    /// Vorheriges Paket: So geht der Wortanfang nicht verloren.
    previous: Option<Vec<f32>>,
    open: bool,
    /// Restliche Pakete, in denen das Tor nach dem letzten Wort offen bleibt
    hold: u32,
    loud: bool,
    /// Letzter Pegel in dBFS (für die Anzeige)
    pub level: f32,
}

/// Nachlauf in Paketen (20 ms): 300 ms bei Spracherkennung, 40 ms bei Push-to-Talk
const HOLD_VOICE: u32 = 15;
const HOLD_KEY: u32 = 2;

impl Capture {
    pub fn new(settings: Processing) -> Self {
        Self {
            settings,
            denoise: DenoiseState::new(),
            frame: Vec::with_capacity(FRAME),
            previous: None,
            open: false,
            hold: 0,
            loud: false,
            level: -100.0,
        }
    }

    pub fn configure(&mut self, settings: Processing) {
        self.settings = settings;
    }

    pub fn is_open(&self) -> bool {
        self.open
    }

    /// Verarbeitet 10 ms; alle 20 ms kommt ein Ergebnis zurück.
    pub fn process(&mut self, apm: &Apm, samples: &mut [f32; TEN_MS], key_down: bool) -> Option<Voice> {
        if self.settings.volume != 1.0 {
            for v in samples.iter_mut() {
                *v = (*v * self.settings.volume).clamp(-1.0, 1.0);
            }
        }
        apm.captured(samples);

        // RNNoise liefert neben dem bereinigten Ton die Wahrscheinlichkeit für Sprache.
        let mut speech = 0.0;
        if self.settings.noise == Noise::Strong || self.settings.gate == Gate::Auto {
            let scaled = samples.map(|v| v * 32_767.0);
            let mut clean = [0.0f32; TEN_MS];
            speech = self.denoise.process_frame(&mut clean, &scaled);
            if self.settings.noise == Noise::Strong {
                for (o, c) in samples.iter_mut().zip(clean) {
                    *o = (c / 32_767.0).clamp(-1.0, 1.0);
                }
            }
        }
        let level = dbfs(samples);
        self.loud |= match self.settings.gate {
            Gate::Auto => speech > 0.6 && level > -65.0,
            Gate::Level(threshold) => level > threshold,
            Gate::PushToTalk => key_down,
        };
        self.frame.extend_from_slice(samples);
        if self.frame.len() < FRAME {
            return None;
        }

        self.level = dbfs(&self.frame);
        let current = std::mem::replace(&mut self.frame, Vec::with_capacity(FRAME));
        let loud = std::mem::take(&mut self.loud);
        let was_open = self.open;
        if loud {
            self.hold = if self.settings.gate == Gate::PushToTalk { HOLD_KEY } else { HOLD_VOICE };
            self.open = true;
        } else if self.hold > 0 {
            self.hold -= 1;
        } else {
            self.open = false;
        }
        let previous = self.previous.replace(current);
        Some(match (previous, self.open, was_open) {
            (Some(p), true, _) => Voice::Talk(p),
            (_, false, true) => Voice::End,
            _ => Voice::Quiet,
        })
    }

    /// Mikrofon wurde stumm geschaltet oder neu geöffnet.
    pub fn reset(&mut self) -> bool {
        self.frame.clear();
        self.previous = None;
        self.hold = 0;
        self.loud = false;
        std::mem::take(&mut self.open)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block(f: impl Fn(usize) -> f32, n: usize) -> [f32; TEN_MS] {
        std::array::from_fn(|i| f(n * TEN_MS + i))
    }

    fn noise(seed: &mut fastrand::Rng, amp: f32) -> [f32; TEN_MS] {
        std::array::from_fn(|_| (seed.f32() * 2.0 - 1.0) * amp)
    }

    /// Klang mit wechselnder Tonhöhe und Silben – grob wie Sprache
    fn babble(i: usize) -> f32 {
        let t = i as f32 / 48_000.0;
        let pitch = 130.0 + 30.0 * (t * 3.0).sin();
        let syllable = (t * 4.0 * std::f32::consts::PI).sin().max(0.0);
        (1..12).map(|h| (t * pitch * h as f32 * std::f32::consts::TAU).sin() / h as f32).sum::<f32>() * 0.12 * syllable
    }

    #[test]
    fn push_to_talk_and_level_gate() {
        let p = Processing { echo: false, noise: Noise::Off, auto_gain: false, volume: 1.0, gate: Gate::PushToTalk };
        let apm = Apm::new(&p);
        let mut c = Capture::new(p);
        let run = |c: &mut Capture, from: usize, n: usize, key: bool| -> Vec<Voice> {
            (from..from + n).filter_map(|k| c.process(&apm, &mut block(|i| (i as f32 * 0.05).sin() * 0.3, k), key)).collect()
        };
        assert!(run(&mut c, 0, 10, false).iter().all(|v| *v == Voice::Quiet));
        let talk = run(&mut c, 10, 10, true);
        assert!(matches!(&talk[0], Voice::Talk(p) if p.len() == FRAME), "Wortanfang gehört dazu");
        assert!(talk.iter().all(|v| matches!(v, Voice::Talk(_))));
        let after = run(&mut c, 20, 12, false);
        assert!(matches!(after[0], Voice::Talk(_)), "kurzer Nachlauf");
        assert_eq!(after.iter().filter(|v| **v == Voice::End).count(), 1);
        assert_eq!(after.last(), Some(&Voice::Quiet));

        c.configure(Processing { gate: Gate::Level(-20.0), ..p });
        assert!(run(&mut c, 40, 4, false).iter().any(|v| matches!(v, Voice::Talk(_))));
        assert!(c.reset(), "war offen");
        c.configure(Processing { gate: Gate::Level(-3.0), ..p });
        assert!(run(&mut c, 50, 10, false).iter().all(|v| *v == Voice::Quiet));
    }

    #[test]
    fn automatic_gate_ignores_noise() {
        let p = Processing { echo: false, noise: Noise::Strong, auto_gain: false, ..Processing::default() };
        let apm = Apm::new(&p);
        let mut c = Capture::new(p);
        let mut rng = fastrand::Rng::with_seed(7);
        let quiet = (0..200).filter_map(|_| c.process(&apm, &mut noise(&mut rng, 0.01), false)).filter(|v| matches!(v, Voice::Talk(_))).count();
        assert!(quiet < 20, "Rauschen öffnet das Tor: {quiet} Pakete");
        let talking = (0..200).filter_map(|k| c.process(&apm, &mut block(babble, k), false)).filter(|v| matches!(v, Voice::Talk(_))).count();
        assert!(talking > 60, "Sprache wird erkannt: {talking} von 100");
    }

    #[test]
    fn noise_is_reduced() {
        for mode in [Noise::Standard, Noise::Strong] {
            let p = Processing { echo: false, noise: mode, auto_gain: false, volume: 1.0, gate: Gate::Level(-99.0) };
            let apm = Apm::new(&p);
            let mut c = Capture::new(p);
            let mut rng = fastrand::Rng::with_seed(3);
            let mut last = 0.0;
            for _ in 0..300 {
                let mut b = noise(&mut rng, 0.05);
                c.process(&apm, &mut b, false);
                last = c.level;
            }
            let input = dbfs(&noise(&mut rng, 0.05));
            assert!(last < input - 9.0, "{mode:?}: {input} dB → {last} dB");
        }
    }

    #[test]
    fn echo_is_removed() {
        let p = Processing { echo: true, noise: Noise::Off, auto_gain: false, volume: 1.0, gate: Gate::Level(-99.0) };
        let apm = Apm::new(&p);
        let mut c = Capture::new(p);
        let mut rng = fastrand::Rng::with_seed(11);
        // Lautsprecher: rauschartige Silben; Mikrofon hört sie 40 ms später mit halber Lautstärke
        let far: Vec<[f32; TEN_MS]> = (0..600)
            .map(|k| {
                let on = (k / 25) % 3 != 2;
                noise(&mut rng, if on { 0.3 } else { 0.0 })
            })
            .collect();
        let (mut before, mut after, mut n) = (0.0f32, 0.0f32, 0);
        for k in 0..600 {
            let stereo: Vec<f32> = far[k].iter().flat_map(|v| [*v, *v]).collect();
            apm.played(&stereo);
            let mut mic = if k >= 4 { far[k - 4].map(|v| v * 0.5) } else { [0.0; TEN_MS] };
            let input: f32 = mic.iter().map(|v| v * v).sum();
            c.process(&apm, &mut mic, false);
            if k > 300 {
                before += input;
                after += mic.iter().map(|v| v * v).sum::<f32>();
                n += 1;
            }
        }
        assert!(n > 0);
        let gain = 10.0 * (after / before).log10();
        assert!(gain < -20.0, "Echo nur um {gain} dB gesenkt");
    }
}
