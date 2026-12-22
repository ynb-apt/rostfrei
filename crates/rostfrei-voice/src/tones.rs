//! Kurze Hinweistöne, vollständig errechnet – keine fremden Klangdateien.

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Tone {
    Join,
    Leave,
    Mute,
    Unmute,
    Deafen,
    Undeafen,
    StreamStart,
    StreamStop,
    /// Jemand möchte sprechen (Bühne)
    Hand,
}

const RATE: f32 = 48_000.0;

/// Noten: (Frequenz, Beginn in s, Dauer in s)
fn render(notes: &[(f32, f32, f32)], gain: f32) -> Vec<f32> {
    let end = notes.iter().fold(0.0f32, |e, (_, at, len)| e.max(at + len));
    let mut out = vec![0.0; (end * RATE) as usize];
    for &(freq, at, len) in notes {
        let start = (at * RATE) as usize;
        let count = (len * RATE) as usize;
        for (i, v) in out[start..].iter_mut().take(count).enumerate() {
            let t = i as f32 / RATE;
            // Weicher Einsatz, dann ausklingen; am Ende auf null, damit nichts knackt
            let envelope = (t / 0.008).min(1.0) * (-5.0 * t / len).exp() * ((len - t) / 0.02).min(1.0);
            let phase = t * freq * std::f32::consts::TAU;
            *v += (phase.sin() + 0.28 * (2.0 * phase).sin() + 0.08 * (3.0 * phase).sin()) * envelope * gain;
        }
    }
    out
}

pub fn samples(tone: Tone) -> Vec<f32> {
    match tone {
        Tone::Join => render(&[(523.3, 0.0, 0.16), (784.0, 0.09, 0.28)], 0.16),
        Tone::Leave => render(&[(784.0, 0.0, 0.16), (523.3, 0.09, 0.28)], 0.16),
        Tone::Mute => render(&[(440.0, 0.0, 0.09), (329.6, 0.06, 0.16)], 0.13),
        Tone::Unmute => render(&[(329.6, 0.0, 0.09), (440.0, 0.06, 0.16)], 0.13),
        Tone::Deafen => render(&[(392.0, 0.0, 0.1), (261.6, 0.07, 0.2)], 0.15),
        Tone::Undeafen => render(&[(261.6, 0.0, 0.1), (392.0, 0.07, 0.2)], 0.15),
        Tone::StreamStart => render(&[(659.3, 0.0, 0.14), (880.0, 0.08, 0.14), (1174.7, 0.16, 0.28)], 0.12),
        Tone::StreamStop => render(&[(1174.7, 0.0, 0.14), (880.0, 0.08, 0.14), (659.3, 0.16, 0.28)], 0.12),
        Tone::Hand => render(&[(987.8, 0.0, 0.3)], 0.12),
    }
}

/// Klingelton, 3 Sekunden lang; wird wiederholt.
pub fn ring() -> Vec<f32> {
    let mut out = render(
        &[(659.3, 0.0, 0.3), (784.0, 0.16, 0.3), (1046.5, 0.32, 0.45), (784.0, 0.62, 0.3), (1046.5, 0.78, 0.7)],
        0.2,
    );
    out.resize((RATE * 3.0) as usize, 0.0);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tones_are_short_and_not_too_loud() {
        for t in [Tone::Join, Tone::Leave, Tone::Mute, Tone::Unmute, Tone::Deafen, Tone::Undeafen, Tone::StreamStart, Tone::StreamStop, Tone::Hand] {
            let s = samples(t);
            let peak = s.iter().fold(0.0f32, |p, v| p.max(v.abs()));
            assert!((0.05..0.5).contains(&peak), "{t:?}: {peak}");
            assert!(s.len() < 30_000 && s[0].abs() < 0.01 && s.last().unwrap().abs() < 0.01, "{t:?}");
        }
        assert_eq!(ring().len(), 144_000);
    }
}
