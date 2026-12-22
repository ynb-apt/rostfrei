//! Video über RTP: Zerlegen und Zusammensetzen von H.264 (RFC 6184) und VP8
//! (RFC 7741), Nachfordern verlorener Pakete und Wiederholung per RTX.
//!
//! Kodiert und dekodiert wird nicht hier, sondern in der Oberfläche (WebCodecs).

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::time::{Duration, Instant};

use crate::dave::Codec;
use crate::rtp::{self, ext, Header, SequenceUnwrapper};

/// Nutzlast je Paket: mit Köpfen, Prüfsumme und Zähler sicher unter 1280 Byte
pub const MAX_PAYLOAD: usize = 1100;
/// Takt des RTP-Zeitstempels
pub const CLOCK: u32 = 90_000;

const START_CODE: [u8; 4] = [0, 0, 0, 1];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum VideoCodec {
    H264,
    Vp8,
}

impl VideoCodec {
    pub const ALL: [VideoCodec; 2] = [VideoCodec::H264, VideoCodec::Vp8];

    pub const fn name(self) -> &'static str {
        match self {
            VideoCodec::H264 => "H264",
            VideoCodec::Vp8 => "VP8",
        }
    }

    pub fn from_name(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|c| c.name().eq_ignore_ascii_case(name))
    }

    pub const fn payload_type(self) -> u8 {
        match self {
            VideoCodec::H264 => 101,
            VideoCodec::Vp8 => 103,
        }
    }

    pub const fn rtx_payload_type(self) -> u8 {
        self.payload_type() + 1
    }

    pub fn from_payload_type(pt: u8) -> Option<Self> {
        Self::ALL.into_iter().find(|c| c.payload_type() == pt)
    }

    pub fn is_rtx(pt: u8) -> bool {
        Self::ALL.into_iter().any(|c| c.rtx_payload_type() == pt)
    }

    pub const fn dave(self) -> Codec {
        match self {
            VideoCodec::H264 => Codec::H264,
            VideoCodec::Vp8 => Codec::VP8,
        }
    }
}

// ------------------------------------------------------------- H.264-Bausteine

/// Zerlegt einen Annex-B-Strom in NAL-Einheiten (ohne Startcodes).
pub fn nal_units(frame: &[u8]) -> Vec<&[u8]> {
    let mut starts = Vec::new();
    let mut i = 0;
    while i + 3 <= frame.len() {
        if frame[i] == 0 && frame[i + 1] == 0 && frame[i + 2] == 1 {
            let prefix = if i > 0 && frame[i - 1] == 0 { i - 1 } else { i };
            starts.push((prefix, i + 3));
            i += 3;
        } else {
            i += 1;
        }
    }
    let ends = starts.iter().skip(1).map(|(p, _)| *p).chain([frame.len()]);
    starts.iter().zip(ends).filter(|((_, s), e)| s < e).map(|((_, s), e)| &frame[*s..e]).collect()
}

/// Bringt ein Bild des Encoders in Annex-B-Form. Manche liefern stattdessen
/// Längenfelder (AVCC) und die Parametersätze getrennt (`description`).
///
/// Alle Startcodes werden vier Bytes lang: So setzt sie die Gegenseite wieder
/// zusammen, und die Ende-zu-Ende-Verschlüsselung prüft jedes Byte. Was zum
/// Anzeigen nicht nötig ist (Trenner, Zusatzinfos des Encoders), entfällt.
pub fn to_annex_b(frame: &[u8], description: Option<&[u8]>) -> Vec<u8> {
    if frame.starts_with(&START_CODE) || frame.starts_with(&START_CODE[1..]) {
        let mut out = Vec::with_capacity(frame.len() + 16);
        for unit in nal_units(frame).into_iter().filter(|u| !matches!(u[0] & 0x1F, 6 | 9..=12)) {
            out.extend_from_slice(&START_CODE);
            out.extend_from_slice(unit);
        }
        return out;
    }
    let mut out = Vec::with_capacity(frame.len() + 128);
    let mut length = 4;
    if let Some(d) = description.filter(|d| d.len() > 6 && d[0] == 1) {
        length = usize::from(d[4] & 3) + 1;
        let mut at = 6;
        let mut left = usize::from(d[5] & 0x1F);
        let mut pps = false;
        loop {
            while left > 0 {
                let Some(n) = d.get(at..at + 2).map(|b| usize::from(u16::from_be_bytes([b[0], b[1]]))) else { break };
                let Some(unit) = d.get(at + 2..at + 2 + n) else { break };
                out.extend_from_slice(&START_CODE);
                out.extend_from_slice(unit);
                at += 2 + n;
                left -= 1;
            }
            if pps || at >= d.len() {
                break;
            }
            pps = true;
            left = usize::from(d[at]);
            at += 1;
        }
    }
    let mut rest = frame;
    while rest.len() > length {
        let n = rest[..length].iter().fold(0usize, |a, b| a << 8 | usize::from(*b));
        rest = &rest[length..];
        let Some(unit) = rest.get(..n) else { break };
        if !matches!(unit.first().map(|b| b & 0x1F), None | Some(6 | 9..=12)) {
            out.extend_from_slice(&START_CODE);
            out.extend_from_slice(unit);
        }
        rest = &rest[n..];
    }
    out
}

/// Liest Bitfelder einer NAL-Einheit; eingeschobene Schutzbytes sind schon entfernt.
struct Bits<'a> {
    data: &'a [u8],
    at: usize,
}

impl Bits<'_> {
    fn bit(&mut self) -> Option<u32> {
        let b = *self.data.get(self.at / 8)?;
        let v = b >> (7 - self.at % 8) & 1;
        self.at += 1;
        Some(u32::from(v))
    }

    fn bits(&mut self, n: u32) -> Option<u32> {
        (0..n).try_fold(0u32, |a, _| Some(a << 1 | self.bit()?))
    }

    /// Exp-Golomb ohne Vorzeichen
    fn ue(&mut self) -> Option<u32> {
        let mut zeros = 0;
        while self.bit()? == 0 {
            zeros += 1;
            if zeros > 31 {
                return None;
            }
        }
        Some(((1u64 << zeros) - 1) as u32 + self.bits(zeros)?)
    }

    fn se(&mut self) -> Option<i32> {
        let v = self.ue()?;
        Some(if v % 2 == 1 { (v / 2 + 1) as i32 } else { -((v / 2) as i32) })
    }
}

struct Sps {
    width: u32,
    height: u32,
    chroma: u32,
    depth_luma: u32,
    depth_chroma: u32,
}

/// Bildgröße und Farbformat aus einem SPS (ITU-T H.264, 7.3.2.1.1).
fn parse_sps(unit: &[u8]) -> Option<Sps> {
    // Schutzbytes (00 00 03) entfernen
    let mut raw = Vec::with_capacity(unit.len());
    let mut zeros = 0;
    for b in unit.iter().skip(1) {
        if zeros >= 2 && *b == 3 {
            zeros = 0;
            continue;
        }
        zeros = if *b == 0 { zeros + 1 } else { 0 };
        raw.push(*b);
    }
    let mut r = Bits { data: &raw, at: 0 };
    let profile = r.bits(8)?;
    r.bits(16)?;
    r.ue()?;
    let (mut chroma, mut depth_luma, mut depth_chroma) = (1, 0, 0);
    if matches!(profile, 100 | 110 | 122 | 244 | 44 | 83 | 86 | 118 | 128 | 138 | 139 | 134 | 135) {
        chroma = r.ue()?;
        if chroma == 3 {
            r.bit()?;
        }
        depth_luma = r.ue()?;
        depth_chroma = r.ue()?;
        r.bit()?;
        if r.bit()? == 1 {
            for i in 0..if chroma == 3 { 12 } else { 8 } {
                if r.bit()? == 1 {
                    let (mut last, mut next) = (8i32, 8i32);
                    for _ in 0..if i < 6 { 16 } else { 64 } {
                        if next != 0 {
                            next = (last + r.se()? + 256) % 256;
                        }
                        if next != 0 {
                            last = next;
                        }
                    }
                }
            }
        }
    }
    r.ue()?;
    match r.ue()? {
        0 => {
            r.ue()?;
        }
        1 => {
            r.bit()?;
            r.se()?;
            r.se()?;
            for _ in 0..r.ue()?.min(255) {
                r.se()?;
            }
        }
        _ => {}
    }
    r.ue()?;
    r.bit()?;
    let columns = r.ue()?.checked_add(1)?;
    let rows = r.ue()?.checked_add(1)?;
    let frame_only = r.bit()?;
    if frame_only == 0 {
        r.bit()?;
    }
    r.bit()?;
    let mut crop = [0u32; 4];
    if r.bit()? == 1 {
        for c in &mut crop {
            *c = r.ue()?;
        }
    }
    let (ux, uy) = match chroma {
        1 => (2, 2),
        2 => (2, 1),
        _ => (1, 1),
    };
    let lines = 2 - frame_only;
    let width = columns.checked_mul(16)?.checked_sub(crop[0].checked_add(crop[1])?.checked_mul(ux)?)?;
    let height = rows.checked_mul(16 * lines)?.checked_sub(crop[2].checked_add(crop[3])?.checked_mul(uy * lines)?)?;
    Some(Sps { width, height, chroma, depth_luma, depth_chroma })
}

/// Was ein Decoder vor dem ersten Bild wissen muss.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct DecoderInfo {
    pub width: u32,
    pub height: u32,
    /// Parametersätze für H.264 (`avcC`), sonst leer
    pub description: Vec<u8>,
}

/// Bereitet ein Bild für WebCodecs auf. H.264 bekommt Längenfelder statt
/// Startcodes und eine getrennte Beschreibung – WebKitGTK versteht nur diese
/// Form, alle anderen verstehen sie auch. WebKitGTK braucht außerdem für VP8
/// die Bildgröße vorab. `DecoderInfo` gibt es nur bei Schlüsselbildern.
pub fn for_decoder(codec: VideoCodec, key: bool, frame: &[u8]) -> (Vec<u8>, Option<DecoderInfo>) {
    if codec == VideoCodec::Vp8 {
        let info = frame.get(6..10).filter(|_| key).map(|b| DecoderInfo {
            width: u32::from(u16::from_le_bytes([b[0], b[1]]) & 0x3FFF),
            height: u32::from(u16::from_le_bytes([b[2], b[3]]) & 0x3FFF),
            description: Vec::new(),
        });
        return (frame.to_vec(), info);
    }
    let units = nal_units(frame);
    let mut out = Vec::with_capacity(frame.len() + 16);
    for u in units.iter().filter(|u| !matches!(u[0] & 0x1F, 7..=9)) {
        out.extend_from_slice(&(u.len() as u32).to_be_bytes());
        out.extend_from_slice(u);
    }
    let of = |kind: u8| -> Vec<&[u8]> { units.iter().copied().filter(|u| u[0] & 0x1F == kind && u.len() < 1 << 16).collect() };
    let (sets, pictures) = (of(7), of(8));
    let Some(first) = sets.first().filter(|s| key && s.len() > 3 && !pictures.is_empty()) else { return (out, None) };
    let sps = parse_sps(first);
    let mut d = vec![1, first[1], first[2], first[3], 0xFF, 0xE0 | (sets.len().min(31) as u8)];
    for s in sets.iter().take(31) {
        d.extend_from_slice(&(s.len() as u16).to_be_bytes());
        d.extend_from_slice(s);
    }
    d.push(pictures.len().min(255) as u8);
    for p in pictures.iter().take(255) {
        d.extend_from_slice(&(p.len() as u16).to_be_bytes());
        d.extend_from_slice(p);
    }
    if let Some(s) = sps.as_ref().filter(|_| matches!(first[1], 100 | 110 | 122 | 144)) {
        d.extend_from_slice(&[0xFC | s.chroma as u8, 0xF8 | s.depth_luma as u8, 0xF8 | s.depth_chroma as u8, 0]);
    }
    let (width, height) = sps.map_or((0, 0), |s| (s.width, s.height));
    (out, Some(DecoderInfo { width, height, description: d }))
}

/// `avc1.…`-Bezeichnung aus dem SPS, wie WebCodecs sie erwartet.
fn avc_codec_string(frame: &[u8]) -> Option<String> {
    let sps = nal_units(frame).into_iter().find(|n| n[0] & 0x1F == 7 && n.len() > 3)?;
    Some(format!("avc1.{:02x}{:02x}{:02x}", sps[1], sps[2], sps[3]))
}

/// Ist das (entschlüsselte) Bild ohne Vorgänger dekodierbar?
pub fn is_keyframe(codec: VideoCodec, frame: &[u8]) -> bool {
    match codec {
        VideoCodec::H264 => nal_units(frame).iter().any(|n| n[0] & 0x1F == 5),
        VideoCodec::Vp8 => frame.first().is_some_and(|b| b & 1 == 0),
    }
}

pub fn codec_string(codec: VideoCodec, frame: &[u8]) -> String {
    match codec {
        VideoCodec::H264 => avc_codec_string(frame).unwrap_or_else(|| "avc1.42e01f".into()),
        VideoCodec::Vp8 => "vp8".into(),
    }
}

// ---------------------------------------------------------------------- Senden

/// Zerlegt ein Bild in RTP-Nutzlasten.
fn payloads(codec: VideoCodec, frame: &[u8], picture_id: u16, max: usize) -> Vec<Vec<u8>> {
    let mut out = Vec::new();
    match codec {
        VideoCodec::H264 => {
            for unit in nal_units(frame) {
                if unit.len() <= max {
                    out.push(unit.to_vec());
                    continue;
                }
                // FU-A: Kopf aufteilen in Anzeige (28) und Typ mit Start-/Endbit
                let (indicator, kind) = (unit[0] & 0xE0 | 28, unit[0] & 0x1F);
                let chunks: Vec<&[u8]> = unit[1..].chunks(max - 2).collect();
                for (i, chunk) in chunks.iter().enumerate() {
                    let start = if i == 0 { 0x80 } else { 0 };
                    let end = if i + 1 == chunks.len() { 0x40 } else { 0 };
                    let mut p = Vec::with_capacity(chunk.len() + 2);
                    p.extend_from_slice(&[indicator, start | end | kind]);
                    p.extend_from_slice(chunk);
                    out.push(p);
                }
            }
        }
        VideoCodec::Vp8 => {
            for (i, chunk) in frame.chunks(max - 4).enumerate() {
                let id = (picture_id | 0x8000).to_be_bytes();
                let mut p = Vec::with_capacity(chunk.len() + 4);
                // X (Erweiterung) mit I (Bildnummer, 15 Bit), S nur im ersten Paket
                p.extend_from_slice(&[if i == 0 { 0x90 } else { 0x80 }, 0x80, id[0], id[1]]);
                p.extend_from_slice(chunk);
                out.push(p);
            }
        }
    }
    out
}

/// Vom Server zugeteilter Videostrom
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StreamIds {
    pub ssrc: u32,
    pub rtx_ssrc: u32,
    pub rid: String,
}

struct Sent {
    header: Header,
    payload: Vec<u8>,
}

/// Fertiges Paket samt Länge des lesbaren Teils
pub type Outgoing = (Vec<u8>, usize);

pub struct Sender {
    ids: StreamIds,
    sequence: u16,
    rtx_sequence: u16,
    picture_id: u16,
    offset: u32,
    history: VecDeque<Sent>,
    codec: VideoCodec,
    pub packets: u32,
    pub bytes: u32,
    pub last_timestamp: u32,
}

/// So viele Pakete liegen für Nachforderungen bereit (gut eine Sekunde)
const HISTORY: usize = 1200;
/// Bis zu 400 ms Wiedergabepuffer erlauben (je 12 Bit, Schritte von 10 ms)
const PLAYOUT_DELAY: [u8; 3] = [0, 0, 40];

impl Sender {
    pub fn new(ids: StreamIds, codec: VideoCodec) -> Self {
        Self {
            ids,
            sequence: fastrand::u16(..),
            rtx_sequence: fastrand::u16(..),
            picture_id: fastrand::u16(..) & 0x7FFF,
            offset: fastrand::u32(..),
            history: VecDeque::new(),
            codec,
            packets: 0,
            bytes: 0,
            last_timestamp: 0,
        }
    }

    pub fn ids(&self) -> &StreamIds {
        &self.ids
    }

    /// Verpackt ein (bereits Ende-zu-Ende-verschlüsseltes) Bild. `micros` ist die Aufnahmezeit.
    pub fn frame(&mut self, frame: &[u8], micros: u64, transport_seq: &mut u16) -> Vec<Outgoing> {
        let timestamp = self.offset.wrapping_add((micros * u64::from(CLOCK) / 1_000_000) as u32);
        self.last_timestamp = timestamp;
        self.picture_id = self.picture_id.wrapping_add(1) & 0x7FFF;
        let parts = payloads(self.codec, frame, self.picture_id, MAX_PAYLOAD);
        let count = parts.len();
        let mut out = Vec::with_capacity(count);
        for (i, payload) in parts.into_iter().enumerate() {
            let header = Header {
                payload_type: self.codec.payload_type(),
                marker: i + 1 == count,
                sequence: self.sequence,
                timestamp,
                ssrc: self.ids.ssrc,
            };
            self.sequence = self.sequence.wrapping_add(1);
            *transport_seq = transport_seq.wrapping_add(1);
            let extensions: [(u8, &[u8]); 3] = [
                (ext::TRANSPORT_SEQ, &transport_seq.to_be_bytes()),
                (ext::PLAYOUT_DELAY, &PLAYOUT_DELAY),
                (ext::RID, self.ids.rid.as_bytes()),
            ];
            out.push(rtp::build(header, &extensions, &payload));
            self.packets = self.packets.wrapping_add(1);
            self.bytes = self.bytes.wrapping_add(payload.len() as u32);
            self.history.push_back(Sent { header, payload });
        }
        while self.history.len() > HISTORY {
            self.history.pop_front();
        }
        out
    }

    /// Wiederholt nachgeforderte Pakete auf dem RTX-Strom.
    pub fn resend(&mut self, lost: &[u16], transport_seq: &mut u16) -> Vec<Outgoing> {
        let Some(first) = self.history.front().map(|s| s.header.sequence) else { return Vec::new() };
        let mut out = Vec::new();
        for seq in lost.iter().take(300) {
            let Some(sent) = self.history.get(usize::from(seq.wrapping_sub(first))) else { continue };
            debug_assert_eq!(sent.header.sequence, *seq);
            let header = Header {
                payload_type: self.codec.rtx_payload_type(),
                sequence: self.rtx_sequence,
                ssrc: self.ids.rtx_ssrc,
                ..sent.header
            };
            self.rtx_sequence = self.rtx_sequence.wrapping_add(1);
            *transport_seq = transport_seq.wrapping_add(1);
            let mut payload = seq.to_be_bytes().to_vec();
            payload.extend_from_slice(&sent.payload);
            let extensions: [(u8, &[u8]); 2] =
                [(ext::TRANSPORT_SEQ, &transport_seq.to_be_bytes()), (ext::REPAIRED_RID, self.ids.rid.as_bytes())];
            out.push(rtp::build(header, &extensions, &payload));
        }
        out
    }
}

// ------------------------------------------------------------------- Empfangen

/// Beginnt mit diesem Paket ein Bild, das ohne Vorgänger dekodierbar ist?
fn starts_keyframe(codec: VideoCodec, payload: &[u8]) -> bool {
    match codec {
        VideoCodec::H264 => match payload.first().map(|b| b & 0x1F) {
            // Parametersatz oder vollständiges Schlüsselbild
            Some(5 | 7) => true,
            // STAP-A: erste enthaltene Einheit ansehen
            Some(24) => payload.get(3).is_some_and(|b| matches!(b & 0x1F, 5 | 7)),
            // FU-A mit Startbit
            Some(28) => payload.get(1).is_some_and(|b| b & 0x80 != 0 && matches!(b & 0x1F, 5 | 7)),
            _ => false,
        },
        VideoCodec::Vp8 => {
            let first = payload.first().copied().unwrap_or(0);
            first & 0x10 != 0 && first & 0x07 == 0 && vp8_body(payload).is_some_and(|b| b.first().is_some_and(|b| b & 1 == 0))
        }
    }
}

/// VP8-Nutzlast ohne Beschreibungskopf
fn vp8_body(p: &[u8]) -> Option<&[u8]> {
    let mut at = 1;
    if p.first()? & 0x80 != 0 {
        let x = *p.get(1)?;
        at = 2;
        if x & 0x80 != 0 {
            at += if p.get(at)? & 0x80 != 0 { 2 } else { 1 };
        }
        if x & 0x40 != 0 {
            at += 1;
        }
        if x & 0x30 != 0 {
            at += 1;
        }
    }
    p.get(at..)
}

/// Setzt die Nutzlasten eines Bildes wieder zusammen.
fn assemble<'a>(codec: VideoCodec, parts: impl Iterator<Item = &'a [u8]>) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    for p in parts {
        match codec {
            VideoCodec::Vp8 => out.extend_from_slice(vp8_body(p)?),
            VideoCodec::H264 => match p.first()? & 0x1F {
                24 => {
                    let mut rest = &p[1..];
                    while rest.len() > 2 {
                        let n = usize::from(u16::from_be_bytes([rest[0], rest[1]]));
                        out.extend_from_slice(&START_CODE);
                        out.extend_from_slice(rest.get(2..2 + n)?);
                        rest = &rest[2 + n..];
                    }
                }
                28 => {
                    let kind = *p.get(1)?;
                    if kind & 0x80 != 0 {
                        out.extend_from_slice(&START_CODE);
                        out.push(p[0] & 0xE0 | kind & 0x1F);
                    }
                    out.extend_from_slice(&p[2..]);
                }
                1..=23 => {
                    out.extend_from_slice(&START_CODE);
                    out.extend_from_slice(p);
                }
                _ => return None,
            },
        }
    }
    (!out.is_empty()).then_some(out)
}

struct Part {
    timestamp: u32,
    marker: bool,
    payload: Vec<u8>,
}

/// Zusammengesetztes, noch Ende-zu-Ende-verschlüsseltes Bild
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Assembled {
    pub codec: VideoCodec,
    /// Zeit im Takt von [`CLOCK`], ohne Sprung beim Überlauf der 32 Bit
    pub ticks: u64,
    pub data: Vec<u8>,
}

/// Wartezeit auf ein fehlendes Paket, danach wird ein neues Schlüsselbild erbeten.
const GIVE_UP: Duration = Duration::from_millis(350);
const NACK_EVERY: Duration = Duration::from_millis(60);
const NACK_AFTER: Duration = Duration::from_millis(12);
const PLI_EVERY: Duration = Duration::from_millis(700);
const MAX_PARTS: usize = 3000;

pub struct Receiver {
    codec: Option<VideoCodec>,
    seq: SequenceUnwrapper,
    parts: BTreeMap<u64, Part>,
    next: Option<u64>,
    need_key: bool,
    /// Seit wann es nicht weitergeht
    stuck: Option<Instant>,
    asked: HashMap<u64, (Instant, u32)>,
    last_pli: Option<Instant>,
    /// Zeit des letzten Bildes, siehe [`Assembled::ticks`]
    clock: Option<u64>,
}

impl Default for Receiver {
    fn default() -> Self {
        Self {
            codec: None,
            seq: SequenceUnwrapper::default(),
            parts: BTreeMap::new(),
            next: None,
            need_key: true,
            stuck: None,
            asked: HashMap::new(),
            last_pli: None,
            clock: None,
        }
    }
}

impl Receiver {
    pub fn push(&mut self, codec: VideoCodec, header: Header, payload: Vec<u8>, now: Instant) {
        if payload.is_empty() {
            return;
        }
        if self.codec != Some(codec) {
            // Der Absender hat das Format gewechselt
            self.codec = Some(codec);
            self.restart();
        }
        let n = self.seq.unwrap(header.sequence);
        if self.next.is_some_and(|next| n < next) {
            return;
        }
        self.asked.remove(&n);
        self.parts.insert(n, Part { timestamp: header.timestamp, marker: header.marker, payload });
        if self.parts.len() > MAX_PARTS {
            self.restart();
        }
        let _ = now;
    }

    /// Paket vom Wiederholungsstrom: Die ersten 2 Byte nennen die ursprüngliche Nummer.
    pub fn push_repaired(&mut self, header: Header, payload: &[u8], now: Instant) {
        let (Some(codec), Some((seq, rest))) = (self.codec, payload.split_first_chunk::<2>()) else { return };
        let original = Header { sequence: u16::from_be_bytes(*seq), payload_type: codec.payload_type(), ..header };
        self.push(codec, original, rest.to_vec(), now);
    }

    fn restart(&mut self) {
        self.parts.clear();
        self.next = None;
        self.need_key = true;
        self.stuck = None;
        self.asked.clear();
    }

    /// Die Zeitstempel beginnen spätestens nach 13 Stunden wieder bei null; für den
    /// Decoder laufen sie weiter, sonst bliebe das Bild an dieser Stelle hängen.
    fn ticks(&mut self, timestamp: u32) -> u64 {
        let ticks = match self.clock {
            None => 1 << 32 | u64::from(timestamp),
            Some(last) => last.saturating_add_signed(i64::from(timestamp.wrapping_sub(last as u32) as i32)),
        };
        self.clock = Some(ticks);
        ticks
    }

    /// Das nächste vollständige Bild in der richtigen Reihenfolge.
    pub fn next_frame(&mut self, now: Instant) -> Option<Assembled> {
        let codec = self.codec?;
        loop {
            if self.need_key {
                let start = self.parts.iter().find(|(_, p)| starts_keyframe(codec, &p.payload)).map(|(n, _)| *n);
                let Some(start) = start else {
                    // Ohne Schlüsselbild nützt nichts davon; nur das Neueste behalten
                    while self.parts.len() > 64 {
                        self.parts.pop_first();
                    }
                    return None;
                };
                self.parts = self.parts.split_off(&start);
                self.next = Some(start);
                self.need_key = false;
            }
            let next = self.next?;
            let mut end = None;
            for (expected, (n, p)) in (next..).zip(self.parts.range(next..)) {
                if *n != expected {
                    break;
                }
                if p.marker {
                    end = Some(*n);
                    break;
                }
            }
            let Some(end) = end else {
                // Nichts Neues da ist kein Stocken; eine Lücke oder ein halbes Bild schon.
                if self.parts.is_empty() {
                    self.stuck = None;
                    return None;
                }
                let since = *self.stuck.get_or_insert(now);
                if now.duration_since(since) < GIVE_UP {
                    return None;
                }
                // Aufgeben: ab dem nächsten Schlüsselbild weiter
                self.need_key = true;
                self.stuck = None;
                self.asked.clear();
                self.parts.pop_first();
                continue;
            };
            self.stuck = None;
            self.next = Some(end + 1);
            let rest = self.parts.split_off(&(end + 1));
            let frame = std::mem::replace(&mut self.parts, rest);
            let timestamp = frame.first_key_value()?.1.timestamp;
            if let Some(data) = assemble(codec, frame.values().map(|p| p.payload.as_slice())) {
                return Some(Assembled { codec, ticks: self.ticks(timestamp), data });
            }
        }
    }

    /// Was dem Absender zu melden ist: fehlende Pakete und ob ein Schlüsselbild nötig ist.
    pub fn feedback(&mut self, now: Instant) -> (Vec<u16>, bool) {
        if self.need_key {
            let due = self.last_pli.is_none_or(|t| now.duration_since(t) >= PLI_EVERY);
            if due {
                self.last_pli = Some(now);
            }
            return (Vec::new(), due);
        }
        let mut lost = Vec::new();
        if let (Some(next), Some(since), Some((&last, _))) = (self.next, self.stuck, self.parts.last_key_value()) {
            if now.duration_since(since) >= NACK_AFTER && last - next < 1000 {
                for n in (next..last).filter(|n| !self.parts.contains_key(n)) {
                    let entry = self.asked.entry(n).or_insert((now - NACK_EVERY.min(Duration::from_millis(60)), 0));
                    if entry.1 < 6 && now.duration_since(entry.0) >= NACK_EVERY {
                        *entry = (now, entry.1 + 1);
                        lost.push(n as u16);
                    }
                }
            }
        }
        self.asked.retain(|n, _| self.next.is_some_and(|x| *n >= x));
        (lost, false)
    }

    /// Der Dekoder kam nicht weiter: ab dem nächsten Schlüsselbild neu beginnen.
    pub fn request_keyframe(&mut self) {
        self.need_key = true;
        self.last_pli = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn annex_b(units: &[&[u8]]) -> Vec<u8> {
        units.iter().flat_map(|u| START_CODE.iter().chain(u.iter()).copied().collect::<Vec<_>>()).collect()
    }

    fn big(first: u8, n: usize) -> Vec<u8> {
        // Ohne zufällige Startcodes
        std::iter::once(first).chain((0..n).map(|i| (i % 250) as u8 + 3)).collect()
    }

    fn ids() -> StreamIds {
        StreamIds { ssrc: 100, rtx_ssrc: 101, rid: "100".into() }
    }

    fn unpack(p: &Outgoing) -> crate::rtp::Packet {
        let c = rtp::parse_clear(&p.0).unwrap();
        assert_eq!(c.len, p.1);
        c.with_body(p.0[p.1..].to_vec()).unwrap()
    }

    #[test]
    fn nal_splitting_and_avcc() {
        let f = [0, 0, 1, 7, 1, 2, 0, 0, 0, 1, 8, 5, 0, 0, 0, 0, 1, 5, 9];
        assert_eq!(nal_units(&f), vec![&[7, 1, 2][..], &[8, 5, 0], &[5, 9]]);
        assert!(is_keyframe(VideoCodec::H264, &f));
        assert!(nal_units(&[1, 2, 3]).is_empty());
        let description = [1, 0x42, 0xE0, 0x1F, 0xFF, 0xE1, 0, 4, 0x67, 0x42, 0xE0, 0x1F, 1, 0, 2, 0x68, 9];
        let avcc = [0, 0, 0, 2, 0x65, 7, 0, 0, 0, 1, 0x41];
        let b = to_annex_b(&avcc, Some(&description));
        assert_eq!(b, annex_b(&[&[0x67, 0x42, 0xE0, 0x1F], &[0x68, 9], &[0x65, 7], &[0x41]]));
        assert_eq!(codec_string(VideoCodec::H264, &b), "avc1.42e01f");
        assert_eq!(to_annex_b(&b, None), b, "schon Annex B");
        // Kurze Startcodes, Trenner und Zusatzinfos wie von x264
        let x264 = [0, 0, 0, 1, 9, 0x30, 0, 0, 1, 6, 5, 1, 0, 0, 1, 0x65, 7, 0, 0, 1, 0x65, 8];
        assert_eq!(to_annex_b(&x264, None), annex_b(&[&[0x65, 7], &[0x65, 8]]));
        assert_eq!(to_annex_b(&avcc, None), annex_b(&[&[0x65, 7], &[0x41]]));
    }

    #[test]
    fn frames_are_prepared_for_the_decoder() {
        // Parametersätze von x264 in drei Größen und Profilen
        let baseline = [0x67, 0x42, 0xC0, 0x1F, 0xD9, 0x00, 0xA0, 0x2F, 0xF9, 0x70, 0x11, 0x00, 0x00, 0x03, 0x00, 0x01, 0x00, 0x00, 0x03, 0x00, 0x28, 0x0F, 0x18, 0x32, 0x48];
        let high = [0x67, 0x64, 0x00, 0x28, 0xAC, 0xB2, 0x00, 0xF0, 0x04, 0x4F, 0xCB, 0x80, 0x88, 0x00, 0x00, 0x03, 0x00, 0x08, 0x00, 0x00, 0x03, 0x01, 0x40, 0x78, 0xC1, 0x92, 0x40];
        let main = [0x67, 0x4D, 0x40, 0x28, 0xD9, 0x00, 0x56, 0x06, 0x1E, 0x7A, 0xC0, 0x44, 0x00, 0x00, 0x03, 0x00, 0x04, 0x00, 0x00, 0x03, 0x00, 0xA0, 0x3C, 0x60, 0xC9, 0x20];
        for (sps, size, extra) in [(&baseline[..], (640, 360), 0), (&high, (1920, 1080), 4), (&main, (1364, 766), 0)] {
            let frame = annex_b(&[&[9, 0x10], sps, &[0x68, 0xCE, 7], &[0x06, 1], &[0x65, 1, 2]]);
            let (data, info) = for_decoder(VideoCodec::H264, true, &frame);
            assert_eq!(data, [0, 0, 0, 2, 6, 1, 0, 0, 0, 3, 0x65, 1, 2]);
            let info = info.unwrap();
            assert_eq!((info.width, info.height), size);
            assert_eq!(info.description.len(), 6 + 2 + sps.len() + 1 + 2 + 3 + extra);
            // Hin und zurück: Der Decoder bekommt genau das, was gesendet wurde
            assert_eq!(to_annex_b(&data, Some(&info.description)), annex_b(&[sps, &[0x68, 0xCE, 7], &[0x65, 1, 2]]));
            assert_eq!(for_decoder(VideoCodec::H264, false, &frame), (data, None));
        }
        // Kaputter Parametersatz: keine Größe, aber auch kein Absturz
        for n in 0..baseline.len() {
            let _ = for_decoder(VideoCodec::H264, true, &annex_b(&[&baseline[..n], &[0x68, 1], &[0x65, 1]]));
        }
        let vp8 = [0x10, 1, 0, 0x9D, 1, 0x2A, 0x80, 0x02, 0x68, 0x01, 5];
        let (data, info) = for_decoder(VideoCodec::Vp8, true, &vp8);
        assert_eq!((data, info.map(|i| (i.width, i.height))), (vp8.to_vec(), Some((640, 360))));
        assert_eq!(for_decoder(VideoCodec::Vp8, true, &vp8[..8]).1, None);
    }

    #[test]
    fn frames_survive_the_wire() {
        let now = Instant::now();
        let h264 = annex_b(&[&[0x67, 0x42, 0, 0x1F], &[0x68, 1], &big(0x65, 5000), &big(0x65, 40)]);
        let h264_delta = annex_b(&[&big(0x41, 2300)]);
        let mut vp8 = big(0x10, 3000);
        vp8[0] = 0x10; // Schlüsselbild: unterstes Bit 0
        let vp8_delta = big(0x11, 900);
        for (codec, frames) in [(VideoCodec::H264, [h264, h264_delta]), (VideoCodec::Vp8, [vp8, vp8_delta])] {
            let mut tx = Sender::new(ids(), codec);
            let mut rx = Receiver::default();
            let mut tseq = 65534;
            for (i, frame) in frames.iter().enumerate() {
                let packets = tx.frame(frame, i as u64 * 33_333, &mut tseq);
                assert_eq!(packets.iter().filter(|p| unpack(p).header.marker).count(), 1);
                for p in &packets {
                    assert!(p.0.len() < 1200);
                    let u = unpack(p);
                    assert_eq!(u.extensions[0].0, ext::TRANSPORT_SEQ);
                    assert_eq!(u.extensions[2], (ext::RID, b"100".to_vec()));
                    rx.push(codec, u.header, u.payload, now);
                }
                let got = rx.next_frame(now).unwrap();
                assert_eq!(&got.data, frame);
                assert_eq!(is_keyframe(codec, &got.data), i == 0);
            }
            assert!(rx.next_frame(now).is_none());
            assert_eq!(rx.feedback(now), (vec![], false));
        }
    }

    #[test]
    fn time_runs_on_after_the_overflow() {
        let mut r = Receiver::default();
        let first = r.ticks(u32::MAX - 1499);
        assert_eq!(r.ticks(1500) - first, 3000);
        assert_eq!(r.ticks(4500) - first, 6000);
        // Ein kleiner Sprung zurück bleibt klein
        assert_eq!(r.ticks(u32::MAX - 1499), first);
    }

    #[test]
    fn lost_packets_are_requested_and_repaired() {
        let t0 = Instant::now();
        let key = annex_b(&[&[0x67, 0x42, 0, 0x1F], &big(0x65, 6000)]);
        let mut tx = Sender::new(ids(), VideoCodec::H264);
        let mut rx = Receiver::default();
        let mut tseq = 0;
        let packets = tx.frame(&key, 0, &mut tseq);
        let missing = [2usize, 4];
        for (i, p) in packets.iter().enumerate() {
            if !missing.contains(&i) {
                let u = unpack(p);
                rx.push(VideoCodec::H264, u.header, u.payload, t0);
            }
        }
        assert!(rx.next_frame(t0).is_none());
        assert_eq!(rx.feedback(t0).0, Vec::<u16>::new(), "erst kurz auf vertauschte Pakete warten");
        let later = t0 + Duration::from_millis(20);
        assert!(rx.next_frame(later).is_none());
        let (lost, pli) = rx.feedback(later);
        assert!(!pli);
        assert_eq!(lost, missing.map(|i| unpack(&packets[i]).header.sequence));
        assert!(rx.feedback(later + Duration::from_millis(5)).0.is_empty(), "nicht sofort noch einmal");
        for p in tx.resend(&lost, &mut tseq) {
            let u = unpack(&p);
            assert_eq!((u.header.ssrc, u.header.payload_type), (101, 102));
            assert_eq!(u.extensions[1], (ext::REPAIRED_RID, b"100".to_vec()));
            rx.push_repaired(u.header, &u.payload, later);
        }
        assert_eq!(rx.next_frame(later).unwrap().data, key);
        assert!(tx.resend(&[lost[0].wrapping_add(5000)], &mut tseq).is_empty());
    }

    #[test]
    fn gives_up_and_waits_for_a_keyframe() {
        let t0 = Instant::now();
        let codec = VideoCodec::Vp8;
        let mut tx = Sender::new(ids(), codec);
        let mut rx = Receiver::default();
        let mut tseq = 0;
        let mut feed = |rx: &mut Receiver, first: u8, skip: Option<usize>, at: Instant| {
            for (i, p) in tx.frame(&big(first, 3000), 0, &mut tseq).iter().enumerate() {
                if skip != Some(i) {
                    let u = unpack(p);
                    rx.push(codec, u.header, u.payload, at);
                }
            }
        };
        // Einstieg mitten im Strom: erst Schlüsselbild erbitten
        feed(&mut rx, 0x11, None, t0);
        assert!(rx.next_frame(t0).is_none());
        assert_eq!(rx.feedback(t0), (vec![], true));
        assert_eq!(rx.feedback(t0 + Duration::from_millis(100)), (vec![], false));
        feed(&mut rx, 0x10, None, t0);
        assert!(rx.next_frame(t0).is_some());
        // Verlust, der nie repariert wird
        feed(&mut rx, 0x11, Some(1), t0);
        feed(&mut rx, 0x11, None, t0);
        assert!(rx.next_frame(t0).is_none());
        let late = t0 + Duration::from_secs(2);
        assert!(rx.next_frame(late).is_none());
        assert!(rx.feedback(late).1, "bittet um ein Schlüsselbild");
        feed(&mut rx, 0x11, None, late);
        assert!(rx.next_frame(late).is_none());
        feed(&mut rx, 0x10, None, late);
        assert!(rx.next_frame(late).is_some());
        rx.request_keyframe();
        assert!(rx.feedback(late).1);
    }
}
