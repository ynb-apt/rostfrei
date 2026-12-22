//! Was aus dem Netz kommt, kann alles sein. Nichts davon darf Rostfrei beenden:
//! Zufällige und fast richtige Daten gehen hier durch jeden Teil, der sie liest.

use std::sync::Arc;
use std::time::{Duration, Instant};

use davey::{Codec, MediaType};
use fastrand::Rng;
use openmls::prelude::{tls_codec::Deserialize as _, tls_codec::DeserializeBytes as _, tls_codec::Serialize as _, *};
use openmls_basic_credential::SignatureKeyPair;
use openmls_rust_crypto::OpenMlsRustCrypto;
use rostfrei_voice::codec::Decoder;
use rostfrei_voice::dave::{op, Dave, Identity, Reply};
use rostfrei_voice::rtp::{self, Header};
use rostfrei_voice::transport::{Mode, Transport};
use rostfrei_voice::video::{codec_string, for_decoder, is_keyframe, nal_units, to_annex_b, VideoCodec};
use rostfrei_voice::{jitter, video};
use serde_json::json;

fn bytes(rng: &mut Rng, max: usize) -> Vec<u8> {
    let len = rng.usize(..=max);
    // Häufig 0, 1 und 255: Daraus bestehen Startcodes, Längen und Kennungen.
    (0..len).map(|_| if rng.bool() { rng.choice([0, 0, 1, 3, 0x7F, 0x80, 0xFF]).unwrap_or(0) } else { rng.u8(..) }).collect()
}

#[test]
fn rtp_and_rtcp() {
    let mut rng = Rng::with_seed(1);
    for _ in 0..60_000 {
        let mut p = bytes(&mut rng, 90);
        if p.len() >= 4 && rng.u8(..) < 200 {
            // Glaubwürdiger Anfang: richtige Version, bekannte Art, passende Länge
            p[0] = 0x80 | p[0] & 0x3F;
            if rng.bool() {
                p[1] = rng.u8(200..=207);
                let words = (p.len() / 4 - 1) as u16;
                p[2..4].copy_from_slice(&if rng.bool() { words } else { rng.u16(0..=words) }.to_be_bytes());
            }
        }
        rtp::is_rtcp(&p);
        rtp::parse_rtcp(&p);
        if let Some(clear) = rtp::parse_clear(&p) {
            let body = p.get(clear.len..).unwrap_or_default().to_vec();
            clear.with_body(body);
        }
    }
}

#[test]
fn transport() {
    let mut rng = Rng::with_seed(2);
    for mode in [Mode::Aes256Gcm, Mode::XChaCha20] {
        let t = Transport::new(mode, &[7; 32]).expect("Schlüssel");
        for _ in 0..5_000 {
            let p = bytes(&mut rng, 60);
            assert_eq!(t.open(&p, rng.usize(0..40)), None);
        }
    }
}

#[test]
fn video_frames() {
    let mut rng = Rng::with_seed(3);
    for _ in 0..20_000 {
        let (frame, description) = (bytes(&mut rng, 120), bytes(&mut rng, 40));
        nal_units(&frame);
        to_annex_b(&frame, rng.bool().then_some(&description));
        for codec in [VideoCodec::H264, VideoCodec::Vp8] {
            is_keyframe(codec, &frame);
            codec_string(codec, &frame);
            for_decoder(codec, rng.bool(), &frame);
        }
    }
}

#[test]
fn video_packets() {
    let mut rng = Rng::with_seed(4);
    let mut now = Instant::now();
    for _ in 0..150 {
        let mut r = video::Receiver::default();
        let mut sequence = rng.u16(..);
        for _ in 0..300 {
            sequence = match rng.u8(..) {
                0..=3 => rng.u16(..),
                4..=20 => sequence.wrapping_add(rng.u16(0..40)),
                21..=30 => sequence.wrapping_sub(rng.u16(0..40)),
                _ => sequence.wrapping_add(1),
            };
            let header = Header { payload_type: 101, marker: rng.u8(..) < 90, sequence, timestamp: rng.u32(..), ssrc: 1 };
            let payload = bytes(&mut rng, 30);
            if rng.u8(..) < 30 {
                r.push_repaired(header, &payload, now);
            } else {
                let codec = if rng.u8(..) < 4 { VideoCodec::Vp8 } else { VideoCodec::H264 };
                r.push(codec, header, payload, now);
            }
            while let Some(f) = r.next_frame(now) {
                for_decoder(f.codec, true, &f.data);
            }
            r.feedback(now);
            if rng.u8(..) < 2 {
                r.request_keyframe();
            }
            now += Duration::from_millis(rng.u64(0..60));
        }
    }
}

#[test]
fn sound() {
    let mut rng = Rng::with_seed(5);
    let mut now = Instant::now();
    let mut out = vec![0f32; 960]; // 10 ms stereo
    for _ in 0..40 {
        let mut decoder = Decoder::new().expect("Opus");
        let mut r = jitter::Receiver::new().expect("Opus");
        let (mut sequence, mut timestamp) = (rng.u16(..), rng.u32(..));
        for _ in 0..200 {
            let packet = bytes(&mut rng, 200);
            let mut pcm = Vec::new();
            decoder.decode(&packet, &mut pcm);
            decoder.recover(&packet, &mut pcm);
            let jump = rng.u8(..) < 10;
            sequence = if jump { rng.u16(..) } else { sequence.wrapping_add(1) };
            timestamp = if jump { rng.u32(..) } else { timestamp.wrapping_add(960) };
            r.push(sequence, timestamp, packet, now);
            r.mix_into(&mut out, 1.0, now);
            now += Duration::from_millis(rng.u64(0..40));
        }
    }
    assert!(out.iter().all(|v| v.is_finite()), "aus Unsinn wird keine unendliche Lautstärke");
}

#[test]
fn encryption() {
    let mut rng = Rng::with_seed(6);
    let now = Instant::now();
    for _ in 0..60 {
        let mut dave = Dave::new(1, 2, Arc::new(Identity::generate()));
        dave.start(rng.u16(0..3));
        dave.users_joined([1, 3, 4]);
        for _ in 0..60 {
            let payload = bytes(&mut rng, 150);
            dave.on_binary(rng.u8(20..34), &payload, now);
            let odd = [json!(null), json!(-1), json!("x"), json!([1]), json!(u64::MAX), json!(1), json!(0)];
            let mut any = || odd[rng.usize(..odd.len())].clone();
            let d = json!({"transition_id": any(), "protocol_version": any(), "epoch": any()});
            dave.on_json(rng.u8(20..34), &d, now);
            let media = if rng.bool() { MediaType::AUDIO } else { MediaType::VIDEO };
            let _ = dave.decrypt(rng.u64(0..5), media, &payload, now);
            let codec = rng.choice([Codec::OPUS, Codec::H264, Codec::VP8]).unwrap_or(Codec::OPUS);
            dave.encrypt(media, codec, &payload);
            dave.privacy_code();
            dave.verification_code(3);
            if rng.u8(..) < 10 {
                dave.user_left(3, now);
                dave.on_binary(op::EXTERNAL_SENDER, &payload, now);
                dave.recover();
            }
        }
    }
}

/// Verfälscht eine echte Nachricht: ein Byte, abgeschnitten, verlängert, verdoppelt.
fn damage(rng: &mut Rng, message: &mut Vec<u8>) {
    if message.is_empty() {
        return;
    }
    let at = rng.usize(..message.len());
    match rng.u8(..5) {
        0 => message.truncate(at),
        1 => message.insert(at, rng.u8(..)),
        2 => {
            message.remove(at);
        }
        3 => message.extend_from_within(at..),
        _ => message[at] ^= 1 << rng.u8(..8),
    }
}

fn binary(replies: &[Reply], wanted: u8) -> Option<Vec<u8>> {
    replies.iter().find_map(|r| match r {
        Reply::Binary(b) if b.first() == Some(&wanted) => Some(b[1..].to_vec()),
        _ => None,
    })
}

/// Zwei Teilnehmer bauen einen verschlüsselten Anruf auf; ab dem Schritt `broken`
/// kommt eine verfälschte Nachricht an. Liefert, ob das Bild am Ende ankommt.
fn call(rng: &mut Rng, broken: usize) -> bool {
    const GROUP: u64 = 9;
    let now = Instant::now();
    let provider = OpenMlsRustCrypto::default();
    let signer = SignatureKeyPair::new(Ciphersuite::MLS_128_DHKEMP256_AES128GCM_SHA256_P256.signature_algorithm()).unwrap();
    let mut step = 0;
    let mut wire = |mut m: Vec<u8>| {
        step += 1;
        if step == broken {
            damage(rng, &mut m);
        }
        m
    };
    let sender = ExternalSender::new(signer.public().into(), BasicCredential::new(vec![0, 1]).into());
    let sender = wire(sender.tls_serialize_detached().unwrap());
    let mut people = [1, 2].map(|user| Dave::new(user, GROUP, Arc::new(Identity::generate())));
    let [a, b] = &mut people;
    a.on_binary(op::EXTERNAL_SENDER, &sender, now);
    b.on_binary(op::EXTERNAL_SENDER, &sender, now);
    a.users_joined([2]);
    b.users_joined([1]);
    a.start(1);
    let Some(package) = binary(&b.start(1), op::KEY_PACKAGE) else { return false };
    let package = KeyPackageIn::tls_deserialize_exact_bytes(&package).unwrap().validate(provider.crypto(), ProtocolVersion::Mls10).unwrap();
    let add = ExternalProposal::new_add::<OpenMlsRustCrypto>(
        package,
        GroupId::from_slice(&GROUP.to_be_bytes()),
        GroupEpoch::from(0),
        &signer,
        SenderExtensionIndex::new(0),
    )
    .unwrap();
    let mut proposal = vec![0];
    proposal.extend(VLBytes::new(add.tls_serialize_detached().unwrap()).tls_serialize_detached().unwrap());
    let Some(answer) = binary(&a.on_binary(op::PROPOSALS, &wire(proposal), now), op::COMMIT_WELCOME) else { return false };
    let mut rest = &answer[..];
    MlsMessageIn::tls_deserialize(&mut rest).unwrap();
    let (commit, welcome) = answer.split_at(answer.len() - rest.len());
    a.on_binary(op::ANNOUNCE_COMMIT, &wire([&[0, 5], commit].concat()), now);
    b.on_binary(op::WELCOME, &wire([&[0, 5], welcome].concat()), now);
    for p in [&mut *a, &mut *b] {
        p.on_json(op::EXECUTE_TRANSITION, &json!({ "transition_id": 5 }), now);
        p.privacy_code();
    }
    let picture = [&[0, 0, 0, 1, 0x65][..], &[7; 60]].concat();
    let Some(frame) = a.encrypt(MediaType::VIDEO, Codec::H264, &picture) else { return false };
    let got = b.decrypt(1, MediaType::VIDEO, &wire(frame), now);
    b.verification_code(1);
    got.is_ok_and(|p| p == picture)
}

#[test]
fn damaged_key_exchange() {
    let mut rng = Rng::with_seed(7);
    assert!(call(&mut rng, 0), "unverfälscht kommt das Bild an");
    for round in 0..150 {
        call(&mut rng, 1 + round % 5);
    }
}
