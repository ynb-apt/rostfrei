//! Echte Ton-Ein- und -Ausgabe über PulseAudio/PipeWire. Läuft nur auf Wunsch und
//! gegen einen eigenen Tonserver mit virtuellen Geräten:
//!
//! `ROSTFREI_TEST_PULSE=1 cargo test -p rostfrei-voice --test pulse`
#![cfg(target_os = "linux")]

use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rostfrei_voice::audio;

fn enabled() -> bool {
    let on = std::env::var("ROSTFREI_TEST_PULSE").is_ok_and(|v| v == "1");
    if !on {
        eprintln!("übersprungen: ROSTFREI_TEST_PULSE=1 fehlt");
    }
    on
}

/// Beendet die gestarteten Programme auch dann, wenn der Test scheitert.
struct Programs(Vec<Child>);

impl Drop for Programs {
    fn drop(&mut self) {
        for c in &mut self.0 {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
}

/// Anteil einer Frequenz (Goertzel), 0…1 für reinen Ton
fn share_of(samples: &[f32], freq: f32) -> f32 {
    let (mut re, mut im, mut energy) = (0.0f64, 0.0f64, 0.0f64);
    for (i, v) in samples.iter().enumerate() {
        let a = f64::from(freq) * i as f64 / 48_000.0 * std::f64::consts::TAU;
        re += f64::from(*v) * a.cos();
        im += f64::from(*v) * a.sin();
        energy += f64::from(*v) * f64::from(*v);
    }
    if energy == 0.0 {
        return 0.0;
    }
    (2.0 * (re * re + im * im) / (energy * samples.len() as f64)) as f32
}

#[test]
fn plays_and_records() {
    if !enabled() {
        return;
    }
    let d = audio::devices().unwrap();
    assert!(d.outputs.iter().any(|x| x.id == "testausgabe" && x.name == "Test-Ausgabe"), "{d:?}");
    assert_eq!(d.outputs.iter().filter(|x| x.default).count(), 1, "{d:?}");
    // Monitore sind keine Mikrofone
    assert_eq!(d.inputs.iter().map(|x| x.id.as_str()).collect::<Vec<_>>(), ["testmikrofon"]);

    for sink in [None, Some("zweite")] {
        let start = Instant::now();
        let first = Arc::new(Mutex::new(None::<Duration>));
        let got = Arc::new(Mutex::new(Vec::<f32>::new()));
        let monitor = format!("{}.monitor", sink.unwrap_or("testausgabe"));
        let (f, g) = (first.clone(), got.clone());
        let input = audio::open_input(
            Some(&monitor),
            Box::new(move |s| {
                if s.iter().any(|v| v.abs() > 0.05) {
                    f.lock().unwrap().get_or_insert_with(|| start.elapsed());
                }
                g.lock().unwrap().extend_from_slice(s);
            }),
        )
        .unwrap();
        std::thread::sleep(Duration::from_millis(300));
        let begun = start.elapsed();
        let mut n = 0usize;
        let output = audio::open_output(
            sink,
            Box::new(move |out| {
                assert_eq!(out.len(), 960);
                for p in out.chunks_exact_mut(2) {
                    let v = (n as f32 / 48_000.0 * 1000.0 * std::f32::consts::TAU).sin() * 0.3;
                    p.fill(v);
                    n += 1;
                }
            }),
        )
        .unwrap();
        std::thread::sleep(Duration::from_millis(1500));
        let heard = first.lock().unwrap().expect("es war etwas zu hören") - begun;
        drop(output);
        drop(input);
        let all = got.lock().unwrap();
        // eine halbe Sekunde aus der Mitte
        let end = all.iter().rposition(|v| v.abs() > 0.05).unwrap().saturating_sub(4800);
        let part = &all[end - 24_000..end];
        let rms = (part.iter().map(|v| v * v).sum::<f32>() / part.len() as f32).sqrt();
        assert!((0.15..0.27).contains(&rms), "Pegel {rms}");
        assert!(share_of(part, 1000.0) > 0.98, "Ton ist unsauber: {}", share_of(part, 1000.0));
        eprintln!("{monitor}: hörbar nach {heard:?}");
        assert!(heard < Duration::from_millis(400), "{heard:?}");
    }
    // Ein abgezogenes Gerät ist kein Fehler: Der Tonserver nimmt dann das Standardgerät.
    assert!(audio::open_input(Some("gibt-es-nicht"), Box::new(|_| {})).is_ok());
}

#[test]
fn records_a_single_program() {
    if !enabled() {
        return;
    }
    // Ein fremdes Programm spielt 440 Hz, Rostfrei selbst 2000 Hz
    let mut tone = Command::new("ffmpeg")
        .args(["-loglevel", "quiet", "-re", "-f", "lavfi", "-i", "sine=440:r=48000", "-f", "f32le", "-ac", "2", "-"])
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let player = Command::new("pacat")
        .args(["--playback", "--raw", "--format=float32le", "--rate=48000", "--channels=2", "--client-name=Spiel", "--stream-name=Musik", "--latency-msec=40"])
        .stdin(tone.stdout.take().unwrap())
        .spawn()
        .unwrap();
    let _programs = Programs(vec![tone, player]);
    let mut n = 0usize;
    let _own = audio::open_output(
        None,
        Box::new(move |out| {
            for p in out.chunks_exact_mut(2) {
                p.fill((n as f32 / 48_000.0 * 2000.0 * std::f32::consts::TAU).sin() * 0.3);
                n += 1;
            }
        }),
    )
    .unwrap();
    std::thread::sleep(Duration::from_millis(1200));
    let sources = audio::sound_sources();
    assert_eq!(sources.len(), 1, "nur das fremde Programm: {sources:?}");
    assert_eq!(sources[0].name, "Spiel – Musik");
    let got = Arc::new(Mutex::new(Vec::<f32>::new()));
    let g = got.clone();
    let record = audio::open_sound(&sources[0].id, Box::new(move |s| g.lock().unwrap().extend_from_slice(s)));
    std::thread::sleep(Duration::from_millis(1200));
    record.unwrap();
    let left: Vec<f32> = got.lock().unwrap().chunks_exact(2).map(|p| p[0]).collect();
    let part = &left[left.len() / 3..left.len() * 2 / 3];
    assert!(share_of(part, 440.0) > 0.95, "440 Hz: {}", share_of(part, 440.0));
    assert!(share_of(part, 2000.0) < 0.01, "eigener Ton darf nicht dabei sein: {}", share_of(part, 2000.0));
}
