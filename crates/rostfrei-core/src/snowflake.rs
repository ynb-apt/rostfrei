//! Discord-IDs („Snowflakes“) und Zeitstempel.

use std::time::{SystemTime, UNIX_EPOCH};

/// 2015-01-01T00:00:00Z in Millisekunden.
pub const DISCORD_EPOCH_MS: u64 = 1_420_070_400_000;

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn parse(s: &str) -> Option<u64> {
    s.parse().ok()
}

/// Prüft, ob ein String eine plausible Discord-ID ist (nur Ziffern).
pub fn is_valid(s: &str) -> bool {
    !s.is_empty() && s.len() <= 20 && s.bytes().all(|b| b.is_ascii_digit())
}

/// Kleinste Snowflake, die zu einem Unix-Zeitpunkt (ms) gehört.
pub fn from_unix_ms(ms: u64) -> u64 {
    ms.saturating_sub(DISCORD_EPOCH_MS) << 22
}

pub fn timestamp_ms(id: u64) -> u64 {
    (id >> 22) + DISCORD_EPOCH_MS
}

/// Nonce für ausgehende Nachrichten (wie der Web-Client: Snowflake der aktuellen Zeit).
pub fn nonce() -> String {
    (from_unix_ms(now_ms()) | fastrand::u64(0..(1 << 22))).to_string()
}

/// Parst ISO-8601-Zeitstempel wie `2021-05-04T12:34:56.789000+00:00` → Unix-ms.
pub fn parse_iso8601_ms(s: &str) -> Option<u64> {
    let b = s.as_bytes();
    if b.len() < 19 || b[4] != b'-' || b[7] != b'-' || (b[10] != b'T' && b[10] != b' ') {
        return None;
    }
    let num = |r: std::ops::Range<usize>| -> Option<i64> { s.get(r)?.parse().ok() };
    let (year, month, day) = (num(0..4)?, num(5..7)?, num(8..10)?);
    let (hour, min, sec) = (num(11..13)?, num(14..16)?, num(17..19)?);

    let mut i = 19;
    let mut millis = 0i64;
    if b.get(i) == Some(&b'.') {
        i += 1;
        let start = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        let frac = &s[start..i];
        let ms_str: String = frac.chars().chain("000".chars()).take(3).collect();
        millis = ms_str.parse().unwrap_or(0);
    }
    let mut offset_min = 0i64;
    match b.get(i) {
        Some(b'+') | Some(b'-') => {
            let sign = if b[i] == b'-' { -1 } else { 1 };
            let oh = num(i + 1..i + 3)?;
            let om = num(i + 4..i + 6).unwrap_or(0);
            offset_min = sign * (oh * 60 + om);
        }
        Some(b'Z') | None => {}
        _ => return None,
    }

    let days = days_from_civil(year, month, day);
    let secs = days * 86_400 + hour * 3600 + min * 60 + sec - offset_min * 60;
    let ms = secs * 1000 + millis;
    (ms >= 0).then_some(ms as u64)
}

/// Unix-ms → `2021-05-04T12:34:56.789Z` (UTC), wie Discord es erwartet.
pub fn format_iso8601_ms(ms: u64) -> String {
    let secs = (ms / 1000) as i64;
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    let (y, m, d) = civil_from_days(days);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60,
        ms % 1000
    )
}

/// Umkehrung von [`days_from_civil`] (Howard Hinnant).
fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = (if z >= 0 { z } else { z - 146_096 }) / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    (y, m, d)
}

/// Tage seit 1970-01-01 (Algorithmus von Howard Hinnant).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = (if y >= 0 { y } else { y - 399 }) / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn iso_parsing() {
        assert_eq!(parse_iso8601_ms("1970-01-01T00:00:00+00:00"), Some(0));
        assert_eq!(
            parse_iso8601_ms("2021-05-04T12:34:56.789000+00:00"),
            Some(1_620_131_696_789)
        );
        assert_eq!(
            parse_iso8601_ms("2021-05-04T14:34:56.789+02:00"),
            Some(1_620_131_696_789)
        );
        assert_eq!(parse_iso8601_ms("2021-05-04T12:34:56Z"), Some(1_620_131_696_000));
        assert_eq!(parse_iso8601_ms("kaputt"), None);
        assert_eq!(format_iso8601_ms(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(format_iso8601_ms(1_620_131_696_789), "2021-05-04T12:34:56.789Z");
        assert_eq!(format_iso8601_ms(951_782_400_000), "2000-02-29T00:00:00.000Z");
        for ms in [1_709_164_800_123u64, 1_798_675_200_000, 4_102_444_799_999] {
            assert_eq!(parse_iso8601_ms(&format_iso8601_ms(ms)), Some(ms));
        }
    }

    #[test]
    fn snowflake_roundtrip() {
        let id: u64 = 175_928_847_299_117_063;
        assert_eq!(timestamp_ms(id), 1_462_015_105_796);
        assert!(from_unix_ms(1_462_015_105_796) <= id);
        assert!(is_valid("175928847299117063"));
        assert!(!is_valid("12a"));
        assert!(!is_valid("../users/@me"));
    }
}
