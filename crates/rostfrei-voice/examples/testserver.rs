//! Nachgebauter Voice-Server mit Gesprächspartnern, um Anrufe in der echten App
//! zu prüfen – ohne Discord, nur auf diesem Rechner:
//!
//! `cargo run -p rostfrei-voice --example testserver -- <Kanal-ID> [ohne-e2ee]`
//!
//! Danach Befehle über die Standardeingabe, eine Zeile je Befehl:
//! `join <Nutzer> [h264]`, `leave <Nutzer>`,
//! `video <Nutzer> <Datei.ivf oder Datei.h264> <Breite> <Höhe>` (VP8 bzw. H.264,
//! passend zum Beitritt), `watch <Nutzer> <Zieldatei>` (alle Bilder der anderen mitschreiben),
//! `kick <Nutzer> <Code>`. Jede Sekunde erscheint eine Zeile JSON mit dem Stand.

#[path = "../tests/common/mod.rs"]
mod common;

use std::collections::HashMap;
use std::io::Write as _;
use std::time::{Duration, Instant};

use common::{start_server_for, Person};
use rostfrei_voice::codec::{Encoder, Use, FRAME};
use rostfrei_voice::connection::{LinkEvent, VideoParams};
use rostfrei_voice::jitter::BLOCK;
use rostfrei_voice::video::VideoCodec;
use serde_json::json;
use tokio::io::{AsyncBufReadExt as _, BufReader};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::Message;

enum Order {
    Video { file: String, width: u32, height: u32 },
    Watch(String),
    Leave,
}

/// Bilder einer IVF-Datei (Kopf 32 Bytes, je Bild 12 Bytes Kopf)
fn ivf(path: &str) -> Vec<Vec<u8>> {
    let data = std::fs::read(path).expect("IVF-Datei");
    let mut at = 32;
    let mut frames = Vec::new();
    while at + 12 <= data.len() {
        let len = u32::from_le_bytes(data[at..at + 4].try_into().unwrap()) as usize;
        frames.push(data[at + 12..at + 12 + len].to_vec());
        at += 12 + len;
    }
    frames
}

/// Bilder eines H.264-Stroms in Annex-B-Form mit einem Slice je Bild
fn h264(path: &str) -> Vec<Vec<u8>> {
    let data = std::fs::read(path).expect("H.264-Datei");
    let starts: Vec<usize> = (0..data.len().saturating_sub(3)).filter(|i| data[*i..].starts_with(&[0, 0, 1])).collect();
    let mut frames = Vec::new();
    let mut frame = Vec::new();
    for (k, at) in starts.iter().enumerate() {
        let end = starts.get(k + 1).map_or(data.len(), |e| if data[e - 1] == 0 { e - 1 } else { *e });
        frame.extend_from_slice(&[0]);
        frame.extend_from_slice(&data[*at..end]);
        if matches!(data[at + 3] & 0x1F, 1 | 5) {
            frames.push(std::mem::take(&mut frame));
        }
    }
    frames
}

fn is_key(frame: &[u8], codec: VideoCodec) -> bool {
    match codec {
        VideoCodec::Vp8 => frame[0] & 1 == 0,
        VideoCodec::H264 => frame.windows(4).any(|w| w[..3] == [0, 0, 1] && w[3] & 0x1F == 5),
    }
}

fn say(v: &serde_json::Value) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{v}");
    let _ = out.flush();
}

/// Ein Gesprächspartner: summt abwechselnd eine Sekunde, sendet auf Wunsch Video und hört zu.
async fn partner(user: u64, endpoint: String, group: u64, send: VideoCodec, mut orders: mpsc::UnboundedReceiver<Order>) {
    let mut p = Person::join_with(user, &endpoint, group, vec![send]);
    let mut encoder = Encoder::new(Use::Voice, 64_000).unwrap();
    let mut tick = tokio::time::interval(Duration::from_millis(10));
    let (mut n, mut level, mut blocks) = (0usize, 0.0f32, 0u32);
    let mut video: Vec<Vec<u8>> = Vec::new();
    let (mut at, mut started) = (0usize, Instant::now());
    let mut wants: HashMap<u32, u8> = HashMap::new();
    let mut sink: Option<std::fs::File> = None;
    let (mut frames, mut keys, mut bytes, mut asked, mut codec) = (0u32, 0u32, 0usize, 0u32, String::new());
    let mut connected = false;
    loop {
        tokio::select! {
            _ = tick.tick() => {
                if n % 2 == 0 && connected {
                    let f = n / 2;
                    if (f / 50) % 2 == 0 {
                        let pcm: Vec<f32> = (0..FRAME).map(|k| ((f * FRAME + k) as f32 / 48_000.0 * 330.0 * std::f32::consts::TAU).sin() * 0.3).collect();
                        p.link.send_audio(&encoder.encode(&pcm).unwrap());
                    } else if f % 50 < 5 {
                        p.link.send_quiet();
                    }
                }
                if n % 5 == 0 && !video.is_empty() && connected {
                    // 20 Bilder je Sekunde; jedes 20. ist ein Schlüsselbild
                    let f = &video[at % video.len()];
                    p.link.send_frame(f, None, is_key(f, send), started.elapsed().as_micros() as u64);
                    at += 1;
                }
                let mut out = [0.0; BLOCK];
                p.mixer.mix(&mut out, Instant::now());
                level += (out.iter().map(|v| v * v).sum::<f32>() / BLOCK as f32).sqrt();
                blocks += 1;
                n += 1;
                if n % 100 == 0 {
                    say(&json!({ "user": user.to_string(), "connected": connected, "code": p.code, "level": level / blocks as f32,
                        "frames": frames, "keys": keys, "bytes": bytes, "codec": codec, "keyframes_asked": asked, "sent": at }));
                    (level, blocks) = (0.0, 0);
                }
            }
            order = orders.recv() => match order {
                Some(Order::Video { file, width, height }) => {
                    video = if file.ends_with(".ivf") { ivf(&file) } else { h264(&file) };
                    (at, started) = (0, Instant::now());
                    p.link.set_video(Some(VideoParams { width, height, fps: 20, bitrate: 1_500_000 }));
                }
                Some(Order::Watch(file)) => sink = Some(std::fs::File::create(file).expect("Zieldatei")),
                Some(Order::Leave) | None => {
                    p.link.leave();
                    tokio::time::sleep(Duration::from_millis(300)).await;
                    return;
                }
            },
            event = p.events.recv() => {
                let Some(event) = event else { return };
                match &event {
                    LinkEvent::Connected => connected = true,
                    LinkEvent::Closed(reason) => {
                        say(&json!({ "user": user.to_string(), "closed": format!("{reason:?}") }));
                        return;
                    }
                    LinkEvent::KeyframeWanted => {
                        asked += 1;
                        at = at.next_multiple_of(20);
                    }
                    LinkEvent::Video { user: from, streams } => {
                        for s in streams {
                            if s.active {
                                wants.insert(s.ssrc, 100);
                            }
                        }
                        p.link.set_wants(wants.clone());
                        say(&json!({ "user": user.to_string(), "video_from": from.to_string(), "streams": streams.len() }));
                    }
                    LinkEvent::Frame(f) => {
                        frames += 1;
                        keys += u32::from(f.key);
                        bytes += f.data.len();
                        codec.clone_from(&f.codec);
                        if let Some(file) = &mut sink {
                            // Länge und Bild; das Prüfskript baut daraus eine IVF- oder H.264-Datei
                            let _ = file.write_all(&(f.data.len() as u32).to_le_bytes());
                            let _ = file.write_all(&f.data);
                        }
                    }
                    _ => {}
                }
                if !matches!(event, LinkEvent::Frame(_)) {
                    p.note(event);
                    p.seen.clear();
                }
            }
        }
    }
}

#[tokio::main]
async fn main() {
    let mut args = std::env::args().skip(1);
    let group: u64 = args.next().and_then(|a| a.parse().ok()).expect("Kanal-ID als erstes Argument");
    let (server, endpoint) = start_server_for(args.next().is_none(), group).await;
    say(&json!({ "endpoint": endpoint }));
    let mut partners: HashMap<u64, mpsc::UnboundedSender<Order>> = HashMap::new();
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let words: Vec<&str> = line.split_whitespace().collect();
        let Some(user) = words.get(1).and_then(|w| w.parse::<u64>().ok()) else { continue };
        let order = |o: Order| {
            if let Some(tx) = partners.get(&user) {
                let _ = tx.send(o);
            }
        };
        match words[0] {
            "join" => {
                let (tx, rx) = mpsc::unbounded_channel();
                let send = if words.get(2) == Some(&"h264") { VideoCodec::H264 } else { VideoCodec::Vp8 };
                tokio::spawn(partner(user, endpoint.clone(), group, send, rx));
                partners.insert(user, tx);
            }
            "leave" => order(Order::Leave),
            "video" => order(Order::Video { file: words[2].into(), width: words[3].parse().unwrap(), height: words[4].parse().unwrap() }),
            "watch" => order(Order::Watch(words[2].into())),
            "kick" => {
                let code: u16 = words[2].parse().unwrap();
                if let Some(p) = server.lock().unwrap().peers.get(&user) {
                    let _ = p.ws.send(Message::Close(Some(CloseFrame { code: code.into(), reason: "".into() })));
                }
            }
            _ => {}
        }
    }
}
