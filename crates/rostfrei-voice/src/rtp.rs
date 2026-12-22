//! RTP (RFC 3550) mit Ein-Byte-Erweiterungen (RFC 8285) und das bisschen RTCP,
//! das Anrufe brauchen: Sender-/Empfängerberichte, NACK, Schlüsselbild-Anfragen.

/// Von Discord fest vergebene Nummern der RTP-Erweiterungen.
pub mod ext {
    pub const AUDIO_LEVEL: u8 = 1;
    pub const TRANSPORT_SEQ: u8 = 5;
    pub const PLAYOUT_DELAY: u8 = 6;
    pub const SPEAKING: u8 = 9;
    pub const RID: u8 = 11;
    pub const REPAIRED_RID: u8 = 12;
}

pub const HEADER: usize = 12;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Header {
    pub payload_type: u8,
    pub marker: bool,
    pub sequence: u16,
    pub timestamp: u32,
    pub ssrc: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Packet {
    pub header: Header,
    pub extensions: Vec<(u8, Vec<u8>)>,
    pub payload: Vec<u8>,
}

/// Unverschlüsselter Teil eines RTP-Pakets.
#[derive(Debug, Clone, Copy)]
pub struct Clear {
    pub header: Header,
    /// Länge des lesbaren (nur geprüften) Teils
    pub len: usize,
    /// Länge der Erweiterung am Anfang des verschlüsselten Teils
    ext_len: usize,
    padding: bool,
}

fn u16_at(b: &[u8], i: usize) -> Option<u16> {
    Some(u16::from_be_bytes(b.get(i..i + 2)?.try_into().ok()?))
}

fn u32_at(b: &[u8], i: usize) -> Option<u32> {
    Some(u32::from_be_bytes(b.get(i..i + 4)?.try_into().ok()?))
}

/// RTCP und RTP teilen sich den Anschluss; RTCP-Typen liegen bei 192–223.
pub fn is_rtcp(packet: &[u8]) -> bool {
    packet.len() >= 8 && packet[0] >> 6 == 2 && (192..=223).contains(&packet[1])
}

pub fn parse_clear(packet: &[u8]) -> Option<Clear> {
    let first = *packet.first()?;
    if first >> 6 != 2 || packet.len() < HEADER {
        return None;
    }
    let second = packet[1];
    let mut len = HEADER + 4 * usize::from(first & 0x0F);
    let mut ext_len = 0;
    if first & 0x10 != 0 {
        ext_len = 4 * usize::from(u16_at(packet, len + 2)?);
        len += 4;
    }
    if packet.len() < len {
        return None;
    }
    Some(Clear {
        header: Header {
            payload_type: second & 0x7F,
            marker: second & 0x80 != 0,
            sequence: u16_at(packet, 2)?,
            timestamp: u32_at(packet, 4)?,
            ssrc: u32_at(packet, 8)?,
        },
        len,
        ext_len,
        padding: first & 0x20 != 0,
    })
}

impl Clear {
    /// Setzt aus lesbarem Teil und entschlüsseltem Rest das Paket zusammen.
    pub fn with_body(self, body: Vec<u8>) -> Option<Packet> {
        if body.len() < self.ext_len {
            return None;
        }
        let mut end = body.len();
        if self.padding {
            let pad = usize::from(*body.last()?);
            if pad == 0 || pad > end - self.ext_len {
                return None;
            }
            end -= pad;
        }
        Some(Packet {
            header: self.header,
            extensions: parse_extensions(&body[..self.ext_len]),
            payload: body[self.ext_len..end].to_vec(),
        })
    }
}

fn parse_extensions(mut b: &[u8]) -> Vec<(u8, Vec<u8>)> {
    let mut out = Vec::new();
    while let Some((&first, rest)) = b.split_first() {
        let id = first >> 4;
        if id == 0 {
            b = rest;
            continue;
        }
        let len = usize::from(first & 0x0F) + 1;
        if id == 15 || rest.len() < len {
            break;
        }
        out.push((id, rest[..len].to_vec()));
        b = &rest[len..];
    }
    out
}

/// Baut ein Paket; zurück kommen die Bytes und die Länge des lesbaren Teils.
pub fn build(header: Header, extensions: &[(u8, &[u8])], payload: &[u8]) -> (Vec<u8>, usize) {
    let mut out = Vec::with_capacity(HEADER + 4 + 32 + payload.len() + 20);
    out.push(0x80 | if extensions.is_empty() { 0 } else { 0x10 });
    out.push(header.payload_type & 0x7F | if header.marker { 0x80 } else { 0 });
    out.extend_from_slice(&header.sequence.to_be_bytes());
    out.extend_from_slice(&header.timestamp.to_be_bytes());
    out.extend_from_slice(&header.ssrc.to_be_bytes());
    if extensions.is_empty() {
        out.extend_from_slice(payload);
        return (out, HEADER);
    }
    let mut data = Vec::new();
    for (id, value) in extensions {
        debug_assert!((1..15).contains(id) && (1..=16).contains(&value.len()));
        data.push(id << 4 | (value.len() - 1) as u8);
        data.extend_from_slice(value);
    }
    data.resize(data.len().next_multiple_of(4), 0);
    out.extend_from_slice(&[0xBE, 0xDE]);
    out.extend_from_slice(&((data.len() / 4) as u16).to_be_bytes());
    let clear = out.len();
    out.extend_from_slice(&data);
    out.extend_from_slice(payload);
    (out, clear)
}

/// Laufende Nummer mit Überlauf: macht aus 16 Bit eine stetig wachsende Zahl.
#[derive(Debug, Default, Clone)]
pub struct SequenceUnwrapper {
    last: Option<u64>,
}

impl SequenceUnwrapper {
    pub fn unwrap(&mut self, seq: u16) -> u64 {
        let value = match self.last {
            None => u64::from(seq) + 0x1_0000,
            Some(last) => {
                let diff = i64::from(seq.wrapping_sub(last as u16) as i16);
                last.saturating_add_signed(diff)
            }
        };
        if self.last.is_none_or(|l| value > l) {
            self.last = Some(value);
        }
        value
    }
}

// ------------------------------------------------------------------ RTCP

/// Kopf (4 Byte) und Absender-SSRC bleiben lesbar.
pub const RTCP_CLEAR: usize = 8;

const SENDER_REPORT: u8 = 200;
const RECEIVER_REPORT: u8 = 201;
const TRANSPORT_FEEDBACK: u8 = 205;
const PAYLOAD_FEEDBACK: u8 = 206;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReportBlock {
    pub ssrc: u32,
    /// Verlust seit dem letzten Bericht in 1/256
    pub fraction_lost: u8,
    pub jitter: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Rtcp {
    Reports(Vec<ReportBlock>),
    /// Fehlende Pakete eines eigenen Videostroms
    Nack { media: u32, lost: Vec<u16> },
    /// Bitte ein neues Schlüsselbild
    KeyframeRequest { media: u32 },
}

fn rtcp_head(count: u8, kind: u8, bytes: usize) -> [u8; 4] {
    let words = ((bytes / 4) - 1) as u16;
    let w = words.to_be_bytes();
    [0x80 | (count & 0x1F), kind, w[0], w[1]]
}

/// Sendebericht: verbindet RTP-Zeit und Uhrzeit (NTP) eines Stroms.
pub fn sender_report(ssrc: u32, unix_ms: u64, rtp_timestamp: u32, packets: u32, bytes: u32) -> Vec<u8> {
    let secs = (unix_ms / 1000 + 2_208_988_800) as u32;
    let frac = (((unix_ms % 1000) << 32) / 1000) as u32;
    let mut out = rtcp_head(0, SENDER_REPORT, 28).to_vec();
    for v in [ssrc, secs, frac, rtp_timestamp, packets, bytes] {
        out.extend_from_slice(&v.to_be_bytes());
    }
    out
}

/// Bittet um die fehlenden Pakete `lost` des Stroms `media`.
pub fn nack(sender: u32, media: u32, lost: &[u16]) -> Vec<u8> {
    let mut items: Vec<(u16, u16)> = Vec::new();
    for &seq in lost {
        if let Some((base, mask)) = items.last_mut() {
            let d = seq.wrapping_sub(*base);
            if (1..=16).contains(&d) {
                *mask |= 1 << (d - 1);
                continue;
            }
        }
        items.push((seq, 0));
    }
    let mut out = rtcp_head(1, TRANSPORT_FEEDBACK, 12 + 4 * items.len()).to_vec();
    out.extend_from_slice(&sender.to_be_bytes());
    out.extend_from_slice(&media.to_be_bytes());
    for (base, mask) in items {
        out.extend_from_slice(&base.to_be_bytes());
        out.extend_from_slice(&mask.to_be_bytes());
    }
    out
}

/// Bittet um ein neues Schlüsselbild des Stroms `media` (PLI).
pub fn picture_loss(sender: u32, media: u32) -> Vec<u8> {
    let mut out = rtcp_head(1, PAYLOAD_FEEDBACK, 12).to_vec();
    out.extend_from_slice(&sender.to_be_bytes());
    out.extend_from_slice(&media.to_be_bytes());
    out
}

/// Zerlegt ein (zusammengesetztes) RTCP-Paket im Klartext.
pub fn parse_rtcp(mut b: &[u8]) -> Vec<Rtcp> {
    let mut out = Vec::new();
    while b.len() >= 4 && b[0] >> 6 == 2 {
        let len = 4 * (usize::from(u16::from_be_bytes([b[2], b[3]])) + 1);
        if len > b.len() {
            break;
        }
        let (packet, rest) = b.split_at(len);
        b = rest;
        let count = packet[0] & 0x1F;
        match packet[1] {
            kind @ (SENDER_REPORT | RECEIVER_REPORT) => {
                let start = if kind == SENDER_REPORT { 28 } else { 8 };
                let blocks: Vec<ReportBlock> = (0..usize::from(count))
                    .map_while(|i| {
                        let at = start + 24 * i;
                        Some(ReportBlock {
                            ssrc: u32_at(packet, at)?,
                            fraction_lost: *packet.get(at + 4)?,
                            jitter: u32_at(packet, at + 12)?,
                        })
                    })
                    .collect();
                if !blocks.is_empty() {
                    out.push(Rtcp::Reports(blocks));
                }
            }
            TRANSPORT_FEEDBACK if count == 1 => {
                let Some(media) = u32_at(packet, 8) else { continue };
                let mut lost = Vec::new();
                for item in packet[12..].chunks_exact(4) {
                    let base = u16::from_be_bytes([item[0], item[1]]);
                    let mask = u16::from_be_bytes([item[2], item[3]]);
                    lost.push(base);
                    lost.extend((0..16u16).filter(|i| mask >> i & 1 == 1).map(|i| base.wrapping_add(i + 1)));
                }
                out.push(Rtcp::Nack { media, lost });
            }
            // 1 = PLI, 4 = FIR (nennt den Strom erst in den Einträgen)
            PAYLOAD_FEEDBACK if count == 1 => {
                if let Some(media) = u32_at(packet, 8) {
                    out.push(Rtcp::KeyframeRequest { media });
                }
            }
            PAYLOAD_FEEDBACK if count == 4 => {
                for item in packet.get(12..).unwrap_or_default().chunks_exact(8) {
                    out.push(Rtcp::KeyframeRequest { media: u32::from_be_bytes([item[0], item[1], item[2], item[3]]) });
                }
            }
            _ => {}
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const H: Header = Header { payload_type: 120, marker: false, sequence: 65535, timestamp: 960, ssrc: 42 };

    #[test]
    fn plain_packet() {
        let (p, clear) = build(H, &[], b"abc");
        assert_eq!((p[0], p[1], clear), (0x80, 0x78, 12));
        let c = parse_clear(&p).unwrap();
        assert_eq!((c.header, c.len), (H, 12));
        let packet = c.with_body(p[12..].to_vec()).unwrap();
        assert_eq!(packet.payload, b"abc");
        assert!(packet.extensions.is_empty());
        assert!(parse_clear(&p[..11]).is_none());
        assert!(parse_clear(&[0u8; 20]).is_none());
    }

    #[test]
    fn extensions_are_part_of_the_body() {
        let h = Header { marker: true, ..H };
        let (p, clear) = build(h, &[(ext::PLAYOUT_DELAY, &[0, 0, 0]), (ext::RID, b"100")], b"xy");
        assert_eq!(clear, 16);
        assert_eq!(p.len(), 16 + 8 + 2);
        let c = parse_clear(&p).unwrap();
        assert_eq!(c.len, 16);
        let packet = c.with_body(p[16..].to_vec()).unwrap();
        assert!(packet.header.marker);
        assert_eq!(packet.extensions, vec![(6, vec![0, 0, 0]), (11, b"100".to_vec())]);
        assert_eq!(packet.payload, b"xy");
    }

    #[test]
    fn padding_is_removed() {
        let (mut p, _) = build(H, &[], b"abc");
        p[0] |= 0x20;
        p.extend_from_slice(&[0, 0, 3]);
        assert_eq!(parse_clear(&p).unwrap().with_body(p[12..].to_vec()).unwrap().payload, b"abc");
        *p.last_mut().unwrap() = 9;
        assert!(parse_clear(&p).unwrap().with_body(p[12..].to_vec()).is_none());
    }

    #[test]
    fn sequence_unwrapping() {
        let mut u = SequenceUnwrapper::default();
        let a = u.unwrap(65534);
        assert_eq!(u.unwrap(65535), a + 1);
        assert_eq!(u.unwrap(1), a + 3);
        assert_eq!(u.unwrap(0), a + 2, "verspätetes Paket");
        assert_eq!(u.unwrap(2), a + 4);
    }

    #[test]
    fn rtcp_round_trip() {
        let n = nack(1, 2, &[100, 101, 116, 117, 65535]);
        assert!(is_rtcp(&n));
        assert_eq!(parse_rtcp(&n), vec![Rtcp::Nack { media: 2, lost: vec![100, 101, 116, 117, 65535] }]);
        let mut both = sender_report(7, 1_700_000_000_500, 90, 3, 400);
        assert_eq!(both.len(), 28);
        assert_eq!(u32_at(&both, 8).unwrap(), 1_700_000_000u32.wrapping_add(2_208_988_800));
        assert_eq!(u32_at(&both, 12).unwrap(), 1 << 31);
        both.extend_from_slice(&picture_loss(1, 9));
        assert_eq!(parse_rtcp(&both), vec![Rtcp::KeyframeRequest { media: 9 }]);
        // Empfängerbericht mit einem Block
        let mut rr = rtcp_head(1, RECEIVER_REPORT, 32).to_vec();
        for v in [5u32, 77, 0x4000_0000, 0, 12, 0, 0] {
            rr.extend_from_slice(&v.to_be_bytes());
        }
        assert_eq!(parse_rtcp(&rr), vec![Rtcp::Reports(vec![ReportBlock { ssrc: 77, fraction_lost: 64, jitter: 12 }])]);
        let (rtp, _) = build(H, &[], b"0123456789");
        assert!(!is_rtcp(&rtp));
    }
}
