//! Attrappe ohne echte Geräte: Der Lautsprecher verwirft alles im richtigen
//! Takt, das Mikrofon liefert Silben aus einem Klanggenerator. Nur für Tests.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::{Device, Devices, Fill, Push, Stream};
use crate::jitter::BLOCK;

struct Guard(Arc<AtomicBool>);

impl Drop for Guard {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

fn every_10_ms(mut f: impl FnMut(usize) + Send + 'static) -> Stream {
    let stop = Arc::new(AtomicBool::new(false));
    let flag = stop.clone();
    std::thread::spawn(move || {
        let start = Instant::now();
        for n in 0.. {
            if flag.load(Ordering::Relaxed) {
                return;
            }
            f(n);
            let due = start + Duration::from_millis(10 * (n as u64 + 1));
            std::thread::sleep(due.saturating_duration_since(Instant::now()));
        }
    });
    Stream(Box::new(Guard(stop)))
}

pub fn devices() -> Devices {
    let device = |id: &str, name: &str, default| Device { id: id.into(), name: name.into(), default };
    Devices {
        inputs: vec![device("mic", "Test-Mikrofon", true), device("headset", "Test-Headset", false)],
        outputs: vec![device("speaker", "Test-Lautsprecher", true), device("headset", "Test-Headset", false)],
    }
}

pub fn open_output(mut fill: Fill) -> Stream {
    let mut out = vec![0.0; BLOCK];
    every_10_ms(move |_| fill(&mut out))
}

pub fn open_input(mut push: Push) -> Stream {
    every_10_ms(move |n| {
        // Zwei Sekunden „Sprache“, eine Sekunde Ruhe
        let speaking = n % 300 < 200;
        let block: Vec<f32> = (0..BLOCK / 2)
            .map(|i| {
                if !speaking {
                    return 0.0;
                }
                let t = (n * BLOCK / 2 + i) as f32 / 48_000.0;
                let pitch = 130.0 + 30.0 * (t * 3.0).sin();
                let syllable = (t * 4.0 * std::f32::consts::PI).sin().max(0.0);
                (1..12).map(|h| (t * pitch * h as f32 * std::f32::consts::TAU).sin() / h as f32).sum::<f32>() * 0.15 * syllable
            })
            .collect();
        push(&block);
    })
}
