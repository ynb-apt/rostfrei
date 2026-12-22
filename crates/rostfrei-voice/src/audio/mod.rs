//! Ein- und Ausgabegeräte. Überall gilt: 48 kHz, 32-Bit-Fließkomma.
//!
//! Linux spricht mit PulseAudio bzw. PipeWire, Windows mit WASAPI. Auf Android
//! gehören Mikrofon und Lautsprecher der Kotlin-Seite; sie reicht die Blöcke
//! über JNI herein (siehe `android`).

use std::any::Any;

#[cfg(target_os = "android")]
pub mod android;
#[cfg(any(test, debug_assertions))]
pub mod null;
#[cfg(target_os = "linux")]
mod pulse;
#[cfg(target_os = "windows")]
mod wasapi;

#[cfg(target_os = "android")]
use android as system;
#[cfg(target_os = "linux")]
use pulse as system;
#[cfg(target_os = "windows")]
use wasapi as system;

/// Füllt genau 10 ms Stereo (960 Werte) für den Lautsprecher.
pub type Fill = Box<dyn FnMut(&mut [f32]) + Send>;
/// Bekommt aufgenommene Werte in beliebiger Menge (Mikrofon einkanalig, Systemton Stereo).
pub type Push = Box<dyn FnMut(&[f32]) + Send>;

/// Offenes Gerät; schließt sich beim Fallenlassen.
pub struct Stream(#[allow(dead_code)] Box<dyn Any + Send>);

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Device {
    pub id: String,
    pub name: String,
    pub default: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize)]
pub struct Devices {
    pub inputs: Vec<Device>,
    pub outputs: Vec<Device>,
}

/// Quelle für den Ton einer Bildschirmübertragung
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct SoundSource {
    pub id: String,
    pub name: String,
}

/// In Testläufen (nur Entwicklungsversion) gibt es statt echter Geräte eine stille Attrappe.
#[cfg(any(test, debug_assertions))]
fn use_null() -> bool {
    cfg!(test) || std::env::var("ROSTFREI_AUDIO").is_ok_and(|v| v == "null")
}

pub fn devices() -> Result<Devices, String> {
    #[cfg(any(test, debug_assertions))]
    if use_null() {
        return Ok(null::devices());
    }
    system::devices()
}

pub fn open_output(device: Option<&str>, fill: Fill) -> Result<Stream, String> {
    #[cfg(any(test, debug_assertions))]
    if use_null() {
        return Ok(null::open_output(fill));
    }
    system::open_output(device, Blocks::new(fill)).map(Stream)
}

pub fn open_input(device: Option<&str>, push: Push) -> Result<Stream, String> {
    #[cfg(any(test, debug_assertions))]
    if use_null() {
        return Ok(null::open_input(push));
    }
    system::open_input(device, push).map(Stream)
}

/// Programme, deren Ton sich bei einer Übertragung mitsenden lässt.
/// Leer heißt: auf diesem System nicht möglich.
pub fn sound_sources() -> Vec<SoundSource> {
    system::sound_sources()
}

/// Nimmt den Ton eines Programms (oder des Systems ohne Rostfrei) in Stereo auf.
pub fn open_sound(source: &str, push: Push) -> Result<Stream, String> {
    system::open_sound(source, push).map(Stream)
}

/// Verteilt 10-ms-Blöcke auf beliebig große Anforderungen des Geräts.
pub struct Blocks {
    fill: Fill,
    block: Vec<f32>,
    at: usize,
}

impl Blocks {
    fn new(fill: Fill) -> Self {
        Self { fill, block: vec![0.0; crate::jitter::BLOCK], at: crate::jitter::BLOCK }
    }

    #[allow(dead_code)]
    fn read(&mut self, mut write: impl FnMut(f32), count: usize) {
        for _ in 0..count {
            if self.at == self.block.len() {
                (self.fill)(&mut self.block);
                self.at = 0;
            }
            write(self.block[self.at]);
            self.at += 1;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_are_split_without_gaps() {
        let mut n = 0.0;
        let mut b = Blocks::new(Box::new(move |out| {
            for v in out {
                *v = n;
                n += 1.0;
            }
        }));
        let mut got = Vec::new();
        for size in [2, 700, 960, 1, 2000] {
            b.read(|v| got.push(v), size);
        }
        assert_eq!(got.len(), 3663);
        assert!(got.iter().enumerate().all(|(i, v)| *v == i as f32));
    }
}
