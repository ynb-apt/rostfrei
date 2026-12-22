//! Ganze Anrufe gegen einen nachgebauten Voice-Server: Anmeldung, Verschlüsselung
//! (Transport und Ende-zu-Ende), Ton, Bild mit Paketverlust, Kommen und Gehen.

mod common;

use std::collections::HashMap;
use std::time::{Duration, Instant};

use common::{start_server, Person};
use rostfrei_voice::codec::{Encoder, Use, FRAME};
use rostfrei_voice::connection::{CloseReason, LinkEvent, VideoFrame, VideoParams};
use rostfrei_voice::jitter::BLOCK;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::Message;

/// Spricht `frames` × 20 ms in Echtzeit; die anderen hören derweil zu. Liefert deren Pegel.
async fn talk(speaker: &Person, listeners: &[&Person], frames: usize) -> Vec<f32> {
    let mut enc = Encoder::new(Use::Voice, 64_000).unwrap();
    let mut sums = vec![0.0f32; listeners.len()];
    let mut tick = tokio::time::interval(Duration::from_millis(10));
    let mut heard = 0;
    for i in 0..frames * 2 {
        tick.tick().await;
        if i % 2 == 0 {
            let f = i / 2;
            let pcm: Vec<f32> = (0..FRAME).map(|k| ((f * FRAME + k) as f32 / 48_000.0 * 440.0 * std::f32::consts::TAU).sin() * 0.4).collect();
            speaker.link.send_audio(&enc.encode(&pcm).unwrap());
        }
        for (s, l) in sums.iter_mut().zip(listeners) {
            let mut out = [0.0; BLOCK];
            l.mixer.mix(&mut out, Instant::now());
            // Einschwingen nicht mitzählen
            if i >= frames {
                *s += (out.iter().map(|v| v * v).sum::<f32>() / BLOCK as f32).sqrt();
            }
        }
        heard += usize::from(i >= frames);
    }
    for _ in 0..5 {
        speaker.link.send_quiet();
    }
    sums.iter().map(|s| s / heard as f32).collect()
}

fn h264(key: bool, n: usize, size: usize) -> Vec<u8> {
    let mut f = Vec::new();
    let mut unit = |head: &[u8], len: usize| {
        f.extend_from_slice(&[0, 0, 0, 1]);
        f.extend_from_slice(head);
        f.extend((0..len).map(|i| ((i * 7 + n) % 251) as u8 + 4));
    };
    if key {
        unit(&[0x67, 0x42, 0xE0, 0x1F], 8);
        unit(&[0x68, 0xCE], 3);
        unit(&[0x65, 0x88, 0x84], size);
    } else {
        unit(&[0x41, 0x9A, 0x24], size);
    }
    f
}

async fn all_codes_equal(people: &mut [&mut Person]) -> String {
    // Der Code wechselt mit jedem Kommen und Gehen; am Ende muss er bei allen gleich sein.
    let end = Instant::now() + Duration::from_secs(10);
    loop {
        tokio::time::sleep(Duration::from_millis(50)).await;
        let codes: Vec<Option<String>> = people
            .iter_mut()
            .map(|p| {
                p.drain();
                p.code.clone()
            })
            .collect();
        if let Some(first) = codes[0].clone().filter(|c| codes.iter().all(|x| x.as_ref() == Some(c))) {
            return first;
        }
        assert!(Instant::now() < end, "Codes verschieden: {codes:?}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn conversation_with_three_people() {
    let (server, endpoint) = start_server(true).await;
    let mut a = Person::join(100, &endpoint);
    a.wait("Verbindung", |e| (*e == LinkEvent::Connected).then_some(())).await;
    // Allein im Kanal: Es gibt noch keine Gruppe, also wird nichts gesendet.
    a.link.send_audio(&[1, 2, 3]);
    let mut b = Person::join(201, &endpoint);
    b.wait("Verbindung", |e| (*e == LinkEvent::Connected).then_some(())).await;
    let code = b.code().await;
    assert_eq!(code.len(), 30);
    assert_eq!(all_codes_equal(&mut [&mut a, &mut b]).await, code);
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(server.lock().unwrap().seen.plain, 0);

    let level = talk(&a, &[&b], 60).await[0];
    assert!((0.2..0.36).contains(&level), "Pegel bei B: {level}");
    let level = talk(&b, &[&a], 50).await[0];
    assert!((0.2..0.36).contains(&level), "Pegel bei A: {level}");

    // Eine dritte Person kommt dazu: neuer Code, alle hören sich.
    let mut c = Person::join(302, &endpoint);
    let _ = c.code().await;
    let third = all_codes_equal(&mut [&mut a, &mut b, &mut c]).await;
    assert_ne!(third, code);
    let levels = talk(&c, &[&a, &b], 50).await;
    assert!(levels.iter().all(|l| (0.2..0.36).contains(l)), "{levels:?}");
    let levels = talk(&a, &[&b, &c], 50).await;
    assert!(levels.iter().all(|l| (0.2..0.36).contains(l)), "{levels:?}");
    assert_eq!(a.link.verification_code(201).map(|c| c.len()), Some(45));
    assert_eq!(a.link.verification_code(201), b.link.verification_code(100));

    c.link.leave();
    c.wait("Ende", |e| (*e == LinkEvent::Closed(CloseReason::Left)).then_some(())).await;
    assert!(!c.link.is_connected());
    let s = server.lock().unwrap();
    assert_eq!(s.seen.plain, 0, "nichts ging unverschlüsselt hinaus");
    assert!(s.seen.audio > 150);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn video_with_packet_loss() {
    let (server, endpoint) = start_server(true).await;
    server.lock().unwrap().drop_every = 9;
    let mut a = Person::join(100, &endpoint);
    let mut b = Person::join(201, &endpoint);
    let _ = (a.code().await, b.code().await);
    all_codes_equal(&mut [&mut a, &mut b]).await;

    a.link.set_video(Some(VideoParams { width: 1280, height: 720, fps: 30, bitrate: 2_500_000 }));
    let ssrc = b
        .wait("Videostrom", |e| match e {
            LinkEvent::Video { user: 100, streams } => streams.first().map(|s| s.ssrc),
            _ => None,
        })
        .await;
    b.link.set_wants(HashMap::from([(ssrc, 100)]));
    a.wait("Schlüsselbild erbeten", |e| (*e == LinkEvent::KeyframeWanted).then_some(())).await;
    tokio::time::sleep(Duration::from_millis(100)).await;

    let frames: Vec<Vec<u8>> = (0..60).map(|i| h264(i == 0, i, if i == 0 { 40_000 } else { 2500 + i * 60 })).collect();
    let mut tick = tokio::time::interval(Duration::from_millis(33));
    for (i, f) in frames.iter().enumerate() {
        tick.tick().await;
        a.link.send_frame(f, None, i == 0, i as u64 * 33_333);
    }
    let mut got: Vec<VideoFrame> = Vec::new();
    let end = tokio::time::Instant::now() + Duration::from_secs(5);
    while got.len() < 60 {
        match tokio::time::timeout_at(end, b.events.recv()).await {
            Ok(Some(LinkEvent::Frame(f))) => got.push(f),
            Ok(Some(_)) => {}
            _ => break,
        }
    }
    assert_eq!(got.len(), 60);
    for (f, sent) in got.iter().zip(&frames) {
        assert_eq!((f.user, f.ssrc), (100, ssrc));
        assert!(&f.data == sent, "Bild verändert");
    }
    assert!(got[0].key && got[0].codec == "avc1.42e01f" && !got[1].key);
    let step = got[2].micros - got[1].micros;
    assert!((33_000..33_700).contains(&step), "{step}");
    {
        let s = server.lock().unwrap();
        assert!(s.seen.dropped > 10, "Verlust wurde simuliert: {}", s.seen.dropped);
        assert_eq!(s.seen.plain, 0);
    }

    // Der Zuschauer braucht ein Schlüsselbild → der Absender erfährt es
    a.drain();
    a.seen.clear();
    b.link.request_keyframe(ssrc);
    a.wait("Schlüsselbild erbeten", |e| (*e == LinkEvent::KeyframeWanted).then_some(())).await;

    a.link.set_video(None);
    b.wait("Video aus", |e| matches!(e, LinkEvent::Video { user: 100, streams } if streams.is_empty()).then_some(())).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn drops_are_resumed_and_kicks_are_final() {
    let (server, endpoint) = start_server(true).await;
    let mut a = Person::join(100, &endpoint);
    let mut b = Person::join(201, &endpoint);
    let _ = (a.code().await, b.code().await);
    all_codes_equal(&mut [&mut a, &mut b]).await;
    a.seen.clear();
    b.seen.clear();

    let close = |user: u64, code: u16| {
        let s = server.lock().unwrap();
        let _ = s.peers[&user].ws.send(Message::Close(Some(CloseFrame { code: code.into(), reason: "".into() })));
    };
    close(201, 4015);
    b.wait("Unterbrechung", |e| (*e == LinkEvent::Reconnecting).then_some(())).await;
    // Der Ton läuft während der Unterbrechung über UDP weiter.
    let level = talk(&a, &[&b], 50).await[0];
    assert!((0.2..0.36).contains(&level), "Pegel bei B: {level}");
    b.wait("Wiederaufnahme", |e| (*e == LinkEvent::Connected).then_some(())).await;
    assert_eq!(server.lock().unwrap().seen.resumed, 1);
    let level = talk(&b, &[&a], 40).await[0];
    assert!((0.2..0.36).contains(&level), "Pegel bei A: {level}");

    close(201, 4014);
    b.wait("Rauswurf", |e| (*e == LinkEvent::Closed(CloseReason::Disconnected)).then_some(())).await;
    close(100, 4006);
    a.wait("neu beitreten", |e| (*e == LinkEvent::Closed(CloseReason::Rejoin)).then_some(())).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn stage_without_end_to_end_encryption() {
    let (server, endpoint) = start_server(false).await;
    let mut a = Person::join(100, &endpoint);
    let mut b = Person::join(201, &endpoint);
    for p in [&mut a, &mut b] {
        p.wait("Verbindung", |e| (*e == LinkEvent::Connected).then_some(())).await;
        p.wait("unverschlüsselt", |e| matches!(e, LinkEvent::Secure { encrypted: false, code: None }).then_some(())).await;
    }
    let level = talk(&a, &[&b], 50).await[0];
    assert!((0.2..0.36).contains(&level), "Pegel bei B: {level}");
    assert!(server.lock().unwrap().seen.plain > 20);
}
