//! Sprach- und Videoanrufe für Rostfrei.
//!
//! Eigene Umsetzung von Discords Voice-Protokoll: Voice-Gateway (WebSocket),
//! RTP über UDP mit Transportverschlüsselung, Ende-zu-Ende-Verschlüsselung nach
//! dem DAVE-Protokoll, Opus, Tonmischung und Ein-/Ausgabe je Plattform.

pub mod audio;
pub mod codec;
pub mod connection;
pub mod dave;
pub mod dsp;
pub mod engine;
pub mod jitter;
pub mod mixer;
pub mod recorder;
pub mod rtp;
pub mod tones;
pub mod transport;
pub mod video;
