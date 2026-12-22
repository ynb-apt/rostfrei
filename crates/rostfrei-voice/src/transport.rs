//! Transportverschlüsselung der RTP- und RTCP-Pakete (Client ↔ Voice-Server).
//!
//! In den `rtpsize`-Verfahren bleibt nur der RTP-Kopf lesbar (samt CSRCs und dem
//! 4 Byte langen Vorspann der Erweiterung); er wird aber mitgeprüft. Ans Ende
//! kommt ein 32-Bit-Zähler, aus dem beide Seiten die Nonce bilden.

use std::sync::atomic::{AtomicU32, Ordering};

use aes_gcm::aead::{AeadInPlace, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};

const TAG: usize = 16;
const COUNTER: usize = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Aes256Gcm,
    XChaCha20,
}

impl Mode {
    pub const fn name(self) -> &'static str {
        match self {
            Mode::Aes256Gcm => "aead_aes256_gcm_rtpsize",
            Mode::XChaCha20 => "aead_xchacha20_poly1305_rtpsize",
        }
    }

    pub fn from_name(name: &str) -> Option<Self> {
        [Mode::Aes256Gcm, Mode::XChaCha20].into_iter().find(|m| m.name() == name)
    }

    /// Bevorzugt AES-256-GCM, sonst XChaCha20 (das jeder Server anbietet).
    pub fn choose<S: AsRef<str>>(offered: &[S]) -> Option<Self> {
        [Mode::Aes256Gcm, Mode::XChaCha20]
            .into_iter()
            .find(|m| offered.iter().any(|o| o.as_ref() == m.name()))
    }
}

enum Inner {
    Aes(Box<Aes256Gcm>),
    ChaCha(Box<XChaCha20Poly1305>),
}

/// Schlüssel einer Verbindung samt Paketzähler. Von mehreren Threads nutzbar.
pub struct Transport {
    inner: Inner,
    counter: AtomicU32,
}

impl Transport {
    pub fn new(mode: Mode, key: &[u8]) -> Option<Self> {
        let inner = match mode {
            Mode::Aes256Gcm => Inner::Aes(Box::new(Aes256Gcm::new_from_slice(key).ok()?)),
            Mode::XChaCha20 => Inner::ChaCha(Box::new(XChaCha20Poly1305::new_from_slice(key).ok()?)),
        };
        Some(Self { inner, counter: AtomicU32::new(fastrand::u32(..)) })
    }

    /// Verschlüsselt alles nach den ersten `clear` Bytes und hängt Prüfsumme und Zähler an.
    pub fn seal(&self, packet: &mut Vec<u8>, clear: usize) -> bool {
        if packet.len() < clear {
            return false;
        }
        let counter = self.counter.fetch_add(1, Ordering::Relaxed).to_be_bytes();
        let (head, body) = packet.split_at_mut(clear);
        let tag: [u8; TAG] = match &self.inner {
            Inner::Aes(c) => {
                let mut nonce = Nonce::default();
                nonce[..COUNTER].copy_from_slice(&counter);
                match c.encrypt_in_place_detached(&nonce, head, body) {
                    Ok(t) => t.into(),
                    Err(_) => return false,
                }
            }
            Inner::ChaCha(c) => {
                let mut nonce = XNonce::default();
                nonce[..COUNTER].copy_from_slice(&counter);
                match c.encrypt_in_place_detached(&nonce, head, body) {
                    Ok(t) => t.into(),
                    Err(_) => return false,
                }
            }
        };
        packet.extend_from_slice(&tag);
        packet.extend_from_slice(&counter);
        true
    }

    /// Gegenstück zu [`Transport::seal`]: liefert den Klartext nach den `clear` Bytes.
    pub fn open(&self, packet: &[u8], clear: usize) -> Option<Vec<u8>> {
        let end = packet.len().checked_sub(COUNTER)?;
        let tag_at = end.checked_sub(TAG)?;
        if tag_at < clear {
            return None;
        }
        let (head, tag, counter) = (&packet[..clear], &packet[tag_at..end], &packet[end..]);
        let mut body = packet[clear..tag_at].to_vec();
        match &self.inner {
            Inner::Aes(c) => {
                let mut nonce = Nonce::default();
                nonce[..COUNTER].copy_from_slice(counter);
                c.decrypt_in_place_detached(&nonce, head, &mut body, tag.into()).ok()?;
            }
            Inner::ChaCha(c) => {
                let mut nonce = XNonce::default();
                nonce[..COUNTER].copy_from_slice(counter);
                c.decrypt_in_place_detached(&nonce, head, &mut body, tag.into()).ok()?;
            }
        }
        Some(body)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chooses_aes_first() {
        assert_eq!(Mode::choose(&["aead_xchacha20_poly1305_rtpsize", "aead_aes256_gcm_rtpsize"]), Some(Mode::Aes256Gcm));
        assert_eq!(Mode::choose(&["aead_xchacha20_poly1305_rtpsize"]), Some(Mode::XChaCha20));
        assert_eq!(Mode::choose(&["xsalsa20_poly1305"]), None);
        assert_eq!(Mode::from_name("aead_aes256_gcm_rtpsize"), Some(Mode::Aes256Gcm));
        assert_eq!(Mode::from_name("plain"), None);
    }

    #[test]
    fn round_trip_and_tampering() {
        for mode in [Mode::Aes256Gcm, Mode::XChaCha20] {
            let t = Transport::new(mode, &[7; 32]).unwrap();
            let mut p = vec![0x80, 0x78, 0, 1, 0, 0, 0, 2, 0, 0, 0, 3];
            p.extend_from_slice(b"geheim");
            assert!(t.seal(&mut p, 12));
            assert_eq!(p.len(), 12 + 6 + TAG + COUNTER);
            assert_eq!(&p[..12], &[0x80, 0x78, 0, 1, 0, 0, 0, 2, 0, 0, 0, 3]);
            assert_eq!(t.open(&p, 12).unwrap(), b"geheim");
            // Zweites Paket: anderer Zähler, anderer Geheimtext
            let mut q = p[..12].to_vec();
            q.extend_from_slice(b"geheim");
            assert!(t.seal(&mut q, 12));
            assert_ne!(p[12..], q[12..]);
            // Kopf und Inhalt sind geprüft
            for i in [1, 13, p.len() - 1] {
                let mut bad = p.clone();
                bad[i] ^= 1;
                assert!(t.open(&bad, 12).is_none(), "Byte {i} muss auffallen");
            }
            assert!(t.open(&p[..20], 12).is_none());
        }
        assert!(Transport::new(Mode::Aes256Gcm, &[1; 16]).is_none());
    }
}
