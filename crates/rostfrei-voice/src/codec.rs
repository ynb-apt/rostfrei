//! Opus: 48 kHz, Pakete zu 20 ms. Dünne, sichere Hülle um `unsafe-libopus`.

use std::ptr::NonNull;

#[allow(clippy::unsafe_removed_from_name)]
use unsafe_libopus as opus;

/// Abtastwerte je Kanal in einem Paket von 20 ms
pub const FRAME: usize = 960;
/// Längstes Opus-Paket: 120 ms
pub const MAX_FRAME: usize = 5760;
/// Opus-Stille; fünf davon beenden einen Redebeitrag
pub const SILENCE: [u8; 3] = [0xF8, 0xFF, 0xFE];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Use {
    /// Mikrofon: ein Kanal, auf Verständlichkeit ausgelegt, mit Verlustschutz
    Voice,
    /// Ton einer Bildschirmübertragung: Stereo, auf Klang ausgelegt
    Music,
}

pub struct Encoder {
    state: NonNull<opus::OpusEncoder>,
    channels: usize,
}

// SAFETY: Der Zustand gehört allein dieser Instanz, jeder Zugriff braucht `&mut self`.
unsafe impl Send for Encoder {}

impl Encoder {
    pub fn new(usage: Use, bitrate: i32) -> Option<Self> {
        let (channels, application) = match usage {
            Use::Voice => (1, opus::OPUS_APPLICATION_VOIP),
            Use::Music => (2, opus::OPUS_APPLICATION_AUDIO),
        };
        let mut error = 0;
        // SAFETY: gültige Parameter; der Rückgabewert wird geprüft.
        let state = unsafe { opus::opus_encoder_create(48_000, channels, application, &mut error) };
        let state = NonNull::new(state).filter(|_| error == opus::OPUS_OK)?;
        let mut enc = Self { state, channels: channels as usize };
        enc.set_bitrate(bitrate);
        if usage == Use::Voice {
            enc.ctl(opus::OPUS_SET_SIGNAL_REQUEST, opus::OPUS_SIGNAL_VOICE);
            enc.ctl(opus::OPUS_SET_INBAND_FEC_REQUEST, 1);
            enc.set_packet_loss(5);
        }
        Some(enc)
    }

    fn ctl(&mut self, request: i32, value: i32) {
        // SAFETY: gültiger Zustand; alle benutzten Anfragen erwarten genau eine i32.
        let _ = unsafe { opus::opus_encoder_ctl!(self.state.as_ptr(), request, value) };
    }

    pub fn channels(&self) -> usize {
        self.channels
    }

    pub fn set_bitrate(&mut self, bps: i32) {
        self.ctl(opus::OPUS_SET_BITRATE_REQUEST, bps.clamp(8_000, 510_000));
    }

    /// Erwarteter Paketverlust in Prozent: steuert, wie viel Reserve mitgeschickt wird.
    pub fn set_packet_loss(&mut self, percent: i32) {
        self.ctl(opus::OPUS_SET_PACKET_LOSS_PERC_REQUEST, percent.clamp(0, 50));
    }

    /// Kodiert genau 20 ms (`FRAME * channels` Werte).
    pub fn encode(&mut self, pcm: &[f32]) -> Option<Vec<u8>> {
        if pcm.len() != FRAME * self.channels {
            return None;
        }
        let mut out = vec![0u8; 1275 * 2];
        // SAFETY: Puffergrößen passen zu Kanälen und Paketlänge.
        let n = unsafe {
            opus::opus_encode_float(self.state.as_ptr(), pcm.as_ptr(), FRAME as i32, out.as_mut_ptr(), out.len() as i32)
        };
        if n <= 0 {
            return None;
        }
        out.truncate(n as usize);
        Some(out)
    }
}

impl Drop for Encoder {
    fn drop(&mut self) {
        // SAFETY: aus opus_encoder_create, wird nur hier freigegeben.
        unsafe { opus::opus_encoder_destroy(self.state.as_ptr()) }
    }
}

/// Dekoder, liefert immer Stereo (verschränkt).
pub struct Decoder {
    state: NonNull<opus::OpusDecoder>,
}

// SAFETY: wie beim Encoder.
unsafe impl Send for Decoder {}

impl Decoder {
    pub fn new() -> Option<Self> {
        let mut error = 0;
        // SAFETY: gültige Parameter; der Rückgabewert wird geprüft.
        let state = unsafe { opus::opus_decoder_create(48_000, 2, &mut error) };
        NonNull::new(state).filter(|_| error == opus::OPUS_OK).map(|state| Self { state })
    }

    /// Hängt die dekodierten Werte an `out`; zurück kommt die Zahl der Werte je Kanal.
    pub fn decode(&mut self, packet: &[u8], out: &mut Vec<f32>) -> Option<usize> {
        if packet.is_empty() {
            return None;
        }
        self.run(Some(packet), MAX_FRAME, false, out)
    }

    /// Verlorenes Paket aus der Reserve im nächsten Paket wiederherstellen (FEC).
    pub fn recover(&mut self, next: &[u8], out: &mut Vec<f32>) -> Option<usize> {
        if next.is_empty() {
            return None;
        }
        self.run(Some(next), FRAME, true, out)
    }

    /// Verlorenes Paket überbrücken.
    pub fn conceal(&mut self, out: &mut Vec<f32>) -> Option<usize> {
        self.run(None, FRAME, false, out)
    }

    fn run(&mut self, packet: Option<&[u8]>, frame: usize, fec: bool, out: &mut Vec<f32>) -> Option<usize> {
        let start = out.len();
        out.resize(start + frame * 2, 0.0);
        let (ptr, len) = packet.map_or((std::ptr::null(), 0), |p| (p.as_ptr(), p.len() as i32));
        // SAFETY: `out` hat Platz für `frame` Stereowerte; leeres Paket = Null-Zeiger mit Länge 0.
        let n = unsafe {
            opus::opus_decode_float(self.state.as_ptr(), ptr, len, out[start..].as_mut_ptr(), frame as i32, i32::from(fec))
        };
        if n <= 0 {
            out.truncate(start);
            return None;
        }
        out.truncate(start + n as usize * 2);
        Some(n as usize)
    }
}

impl Drop for Decoder {
    fn drop(&mut self) {
        // SAFETY: aus opus_decoder_create, wird nur hier freigegeben.
        unsafe { opus::opus_decoder_destroy(self.state.as_ptr()) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sine(freq: f32, frame: usize, channels: usize) -> Vec<f32> {
        (0..FRAME)
            .flat_map(|i| {
                let t = (frame * FRAME + i) as f32 / 48_000.0;
                let v = (t * freq * std::f32::consts::TAU).sin() * 0.4;
                std::iter::repeat_n(v, channels)
            })
            .collect()
    }

    fn rms(v: &[f32]) -> f32 {
        (v.iter().map(|x| x * x).sum::<f32>() / v.len() as f32).sqrt()
    }

    #[test]
    fn voice_round_trip() {
        for (usage, bitrate) in [(Use::Voice, 64_000), (Use::Music, 128_000)] {
            let mut enc = Encoder::new(usage, bitrate).unwrap();
            let mut dec = Decoder::new().unwrap();
            let mut out = Vec::new();
            for i in 0..25 {
                let packet = enc.encode(&sine(440.0, i, enc.channels())).unwrap();
                assert!(packet.len() < 700, "{} Byte", packet.len());
                assert_eq!(dec.decode(&packet, &mut out), Some(FRAME));
            }
            assert_eq!(out.len(), 25 * FRAME * 2);
            let r = rms(&out[FRAME * 20..]);
            assert!((0.2..0.36).contains(&r), "Pegel {r}");
        }
    }

    #[test]
    fn loss_and_silence() {
        let mut enc = Encoder::new(Use::Voice, 48_000).unwrap();
        enc.set_packet_loss(20);
        let mut dec = Decoder::new().unwrap();
        let packets: Vec<_> = (0..12).map(|i| enc.encode(&sine(300.0, i, 1)).unwrap()).collect();
        let mut out = Vec::new();
        for p in &packets[..10] {
            dec.decode(p, &mut out).unwrap();
        }
        out.clear();
        assert_eq!(dec.recover(&packets[11], &mut out), Some(FRAME));
        assert_eq!(dec.decode(&packets[11], &mut out), Some(FRAME));
        assert_eq!(dec.conceal(&mut out), Some(FRAME));
        assert!(rms(&out) > 0.05);
        out.clear();
        for _ in 0..5 {
            assert_eq!(dec.decode(&SILENCE, &mut out), Some(FRAME));
        }
        assert!(rms(&out[FRAME * 6..]) < 0.01);
        assert_eq!(dec.decode(&[], &mut out), None);
        assert!(enc.encode(&[0.0; 10]).is_none());
    }
}
