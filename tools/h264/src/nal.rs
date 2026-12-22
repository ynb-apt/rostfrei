//! In MP4- und Matroska-Dateien steht vor jedem Stück H.264 („NAL-Einheit“) seine
//! Länge, OpenH264 erwartet stattdessen Startcodes.

const START: [u8; 4] = [0, 0, 0, 1];

/// Beschreibung des Videos aus der Datei („avcC“).
#[derive(Debug, PartialEq)]
pub struct Avc {
    /// Bytes je Längenangabe
    length: usize,
    /// SPS und PPS, schon mit Startcodes
    headers: Vec<u8>,
}

impl Avc {
    pub fn parse(data: &[u8]) -> Option<Self> {
        let [1, _, _, _, length, sps, rest @ ..] = data else { return None };
        let mut headers = Vec::with_capacity(data.len() + 16);
        let [pps, rest @ ..] = parameter_sets(rest, sps & 31, &mut headers)? else { return None };
        parameter_sets(rest, *pps, &mut headers)?;
        Some(Self { length: usize::from(length & 3) + 1, headers })
    }

    /// Ein Bild umwandeln. Ist es abgeschnitten, zählt nur, was vollständig ist.
    pub fn convert(&self, mut data: &[u8], with_headers: bool, out: &mut Vec<u8>) {
        out.clear();
        if with_headers {
            out.extend_from_slice(&self.headers);
        }
        while let Some((length, rest)) = data.split_at_checked(self.length) {
            let length = length.iter().fold(0, |n, byte| n << 8 | usize::from(*byte));
            let Some((unit, rest)) = rest.split_at_checked(length) else { break };
            append(unit, out);
            data = rest;
        }
    }
}

/// Liest `count` Einträge, jeder mit zwei Bytes Länge davor, und gibt den Rest zurück.
fn parameter_sets<'a>(mut data: &'a [u8], count: u8, out: &mut Vec<u8>) -> Option<&'a [u8]> {
    for _ in 0..count {
        let (length, rest) = data.split_first_chunk::<2>()?;
        let (unit, rest) = rest.split_at_checked(usize::from(u16::from_be_bytes(*length)))?;
        append(unit, out);
        data = rest;
    }
    Some(data)
}

fn append(unit: &[u8], out: &mut Vec<u8>) {
    if !unit.is_empty() {
        out.extend_from_slice(&START);
        out.extend_from_slice(unit);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const AVCC: [u8; 17] = [1, 100, 0, 31, 0xff, 0xe1, 0, 3, 0x67, 1, 2, 1, 0, 2, 0x68, 3, 0xfd];

    #[test]
    fn lengths_become_start_codes() {
        let avc = Avc::parse(&AVCC).unwrap();
        assert_eq!(avc, Avc { length: 4, headers: vec![0, 0, 0, 1, 0x67, 1, 2, 0, 0, 0, 1, 0x68, 3] });
        let mut out = vec![9; 5];
        avc.convert(&[0, 0, 0, 2, 0x65, 7, 0, 0, 0, 0, 0, 0, 0, 1, 0x41], false, &mut out);
        assert_eq!(out, [0, 0, 0, 1, 0x65, 7, 0, 0, 0, 1, 0x41]);
        avc.convert(&[0, 0, 0, 1, 0x65], true, &mut out);
        assert_eq!(out, [&avc.headers[..], &[0, 0, 0, 1, 0x65]].concat());
    }

    #[test]
    fn short_lengths() {
        let mut data = AVCC;
        data[4] = 0xfd; // zwei Bytes
        let mut out = Vec::new();
        Avc::parse(&data).unwrap().convert(&[0, 1, 0x65, 0, 2, 0x41, 9], false, &mut out);
        assert_eq!(out, [0, 0, 0, 1, 0x65, 0, 0, 0, 1, 0x41, 9]);
    }

    #[test]
    fn broken_input_is_harmless() {
        for end in 0..AVCC.len() - 1 {
            assert_eq!(Avc::parse(&AVCC[..end]), None, "{end} Bytes");
        }
        assert_eq!(Avc::parse(&[2, 100, 0, 31, 0xff, 0xe0, 0]), None);
        let avc = Avc::parse(&AVCC).unwrap();
        let mut out = Vec::new();
        for broken in [&[][..], &[0, 0, 0], &[0, 0, 0, 5, 1, 2], &[0xff; 9], &[0xff, 0xff, 0xff, 0xff]] {
            avc.convert(broken, false, &mut out);
            assert!(out.is_empty(), "{broken:?}");
        }
        avc.convert(&[0, 0, 0, 1, 0x65, 0, 0, 0, 9, 1], false, &mut out);
        assert_eq!(out, [0, 0, 0, 1, 0x65]);
    }
}
