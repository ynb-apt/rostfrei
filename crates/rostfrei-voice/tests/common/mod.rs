//! Nachgebauter Voice-Server und Teilnehmer für Tests – hier und in
//! `examples/testserver.rs`, wo ein Anruf in der echten App dagegen läuft.
#![allow(dead_code)]

use std::collections::{HashMap, HashSet};
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use openmls::prelude::{tls_codec::Deserialize as _, tls_codec::Serialize as _, *};
use openmls_basic_credential::SignatureKeyPair;
use openmls_rust_crypto::OpenMlsRustCrypto;
use rostfrei_voice::connection::{ConnectInfo, EventSink, Link, LinkEvent, Purpose};
use rostfrei_voice::dave::Identity;
use rostfrei_voice::mixer::Mixer;
use rostfrei_voice::rtp;
use rostfrei_voice::transport::{Mode, Transport};
use rostfrei_voice::video::VideoCodec;
use serde_json::{json, Value};
use tokio::net::{TcpListener, UdpSocket};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;

/// Gruppe (= Kanal), wenn nichts anderes angegeben ist
pub const CHANNEL: u64 = 4711;

// ------------------------------------------------------ Nachgebauter Server

pub struct Peer {
    pub ws: mpsc::UnboundedSender<Message>,
    ssrc: u32,
    addr: Option<SocketAddr>,
    transport: Transport,
    key: Vec<u8>,
    key_package: Option<Vec<u8>>,
    /// Schon in der MLS-Gruppe?
    member: bool,
    seq: u16,
    session: String,
    /// Nummerierte Nachrichten für die Wiederaufnahme
    log: Vec<(u16, Message)>,
    /// Zuletzt gemeldeter Sprech- und Videozustand; Neue bekommen ihn beim Beitritt
    state: HashMap<u8, Value>,
}

impl Peer {
    fn post(&mut self, make: impl FnOnce(u16) -> Message) {
        self.seq = self.seq.wrapping_add(1);
        let m = make(self.seq);
        self.log.push((self.seq, m.clone()));
        let _ = self.ws.send(m);
    }
}

#[derive(Default)]
pub struct Seen {
    pub audio: usize,
    /// Ton oder Bild ohne Ende-zu-Ende-Verschlüsselung (außer Stille)
    pub plain: usize,
    pub dropped: usize,
    pub resumed: usize,
    pub ops: HashMap<u8, usize>,
}

pub struct Server {
    group: u64,
    pub peers: HashMap<u64, Peer>,
    order: Vec<u64>,
    provider: OpenMlsRustCrypto,
    signer: SignatureKeyPair,
    sender: ExternalSender,
    epoch: u64,
    transition: u16,
    /// Wen der laufende Commit aufnimmt
    joining: Vec<u64>,
    committing: bool,
    waiting_ready: HashSet<u64>,
    pub drop_every: usize,
    counter: usize,
    pub seen: Seen,
    next_ssrc: u32,
    dave: bool,
}

pub type Shared = Arc<Mutex<Server>>;

impl Server {
    fn new(dave: bool, group: u64) -> Self {
        let suite = Ciphersuite::MLS_128_DHKEMP256_AES128GCM_SHA256_P256;
        let signer = SignatureKeyPair::new(suite.signature_algorithm()).unwrap();
        let sender = ExternalSender::new(signer.public().into(), BasicCredential::new(vec![0, 1, 1, 0]).into());
        Self {
            group,
            peers: HashMap::new(),
            order: Vec::new(),
            provider: OpenMlsRustCrypto::default(),
            signer,
            sender,
            epoch: 0,
            transition: 0,
            joining: Vec::new(),
            committing: false,
            waiting_ready: HashSet::new(),
            drop_every: 0,
            counter: 0,
            seen: Seen::default(),
            next_ssrc: 1000,
            dave,
        }
    }

    fn json(&mut self, user: u64, op: u8, d: Value) {
        if let Some(p) = self.peers.get_mut(&user) {
            p.post(|seq| Message::text(json!({ "op": op, "d": d, "seq": seq }).to_string()));
        }
    }

    fn binary(&mut self, user: u64, op: u8, payload: &[u8]) {
        if let Some(p) = self.peers.get_mut(&user) {
            p.post(|seq| Message::binary([&seq.to_be_bytes()[..], &[op], payload].concat()));
        }
    }

    fn others(&self, user: u64) -> Vec<u64> {
        self.order.iter().copied().filter(|u| *u != user).collect()
    }

    /// Merkt sich den Zustand von `user` und sagt ihn allen anderen.
    fn tell(&mut self, user: u64, op: u8, d: Value) {
        for o in self.others(user) {
            self.json(o, op, d.clone());
        }
        self.peers.get_mut(&user).unwrap().state.insert(op, d);
    }

    fn proposal(&self, message: MlsMessageOut) -> Vec<u8> {
        let mut out = vec![0];
        out.extend(VLBytes::new(message.tls_serialize_detached().unwrap()).tls_serialize_detached().unwrap());
        out
    }

    /// Schlägt allen vor, wer neu in die Gruppe soll.
    fn propose(&mut self) {
        if self.committing {
            return;
        }
        let members: Vec<u64> = self.order.iter().copied().filter(|u| self.peers[u].member).collect();
        let waiting: Vec<u64> = self.order.iter().copied().filter(|u| !self.peers[u].member && self.peers[u].key_package.is_some()).collect();
        // Ohne Gruppe nimmt der Erste alle anderen auf
        let (committers, joining) = match (members.is_empty(), waiting.split_first()) {
            (true, Some((first, rest))) if !rest.is_empty() => (vec![*first], rest.to_vec()),
            (false, Some(_)) => (members, waiting),
            _ => return,
        };
        self.committing = true;
        self.joining.clone_from(&joining);
        for user in &joining {
            let kp = self.peers[user].key_package.clone().unwrap();
            let kp = KeyPackageIn::tls_deserialize_exact_bytes(&kp).unwrap().validate(self.provider.crypto(), ProtocolVersion::Mls10).unwrap();
            let message = ExternalProposal::new_add::<OpenMlsRustCrypto>(
                kp,
                GroupId::from_slice(&self.group.to_be_bytes()),
                GroupEpoch::from(self.epoch),
                &self.signer,
                SenderExtensionIndex::new(0),
            )
            .unwrap();
            let p = self.proposal(message);
            for c in &committers {
                self.binary(*c, 27, &p);
            }
        }
        if self.epoch == 0 {
            self.peers.get_mut(&committers[0]).unwrap().member = true;
        }
    }

    fn on_commit(&mut self, user: u64, payload: &[u8]) {
        if !self.committing || !self.peers[&user].member {
            return;
        }
        // Commit und Welcome trennen: Der Commit ist eine MLSMessage, der Rest das Welcome.
        let mut rest = payload;
        MlsMessageIn::tls_deserialize(&mut rest).unwrap();
        let (commit, welcome) = payload.split_at(payload.len() - rest.len());
        self.committing = false;
        self.transition += 1;
        self.epoch += 1;
        let id = self.transition.to_be_bytes();
        let joining = std::mem::take(&mut self.joining);
        self.waiting_ready = self.order.iter().copied().filter(|u| self.peers[u].member || joining.contains(u)).collect();
        for u in self.order.clone() {
            if joining.contains(&u) {
                let p = self.peers.get_mut(&u).unwrap();
                p.member = true;
                p.key_package = None;
                self.binary(u, 30, &[&id, welcome].concat());
            } else if self.peers[&u].member {
                self.binary(u, 29, &[&id, commit].concat());
            }
        }
    }

    fn on_ready(&mut self, user: u64, transition: u64) {
        if transition != u64::from(self.transition) {
            return;
        }
        self.waiting_ready.remove(&user);
        if self.waiting_ready.is_empty() {
            for u in self.order.clone() {
                self.json(u, 22, json!({ "transition_id": transition }));
            }
            self.propose();
        }
    }

    fn on_message(&mut self, user: u64, v: &Value) {
        let d = &v["d"];
        let op = v["op"].as_u64().unwrap() as u8;
        *self.seen.ops.entry(op).or_default() += 1;
        match op {
            1 => {
                assert_eq!(d["protocol"], "udp");
                assert_eq!(d["codecs"][0]["name"], "opus");
                assert!(d["data"]["port"].as_u64().unwrap() > 0);
                let key = self.peers[&user].key.clone();
                self.json(
                    user,
                    4,
                    json!({
                        "audio_codec": "opus", "video_codec": "H264", "media_session_id": "m", "mode": d["data"]["mode"],
                        "secret_key": key, "dave_protocol_version": i32::from(self.dave),
                    }),
                );
                if self.dave {
                    let s = self.sender.tls_serialize_detached().unwrap();
                    self.binary(user, 25, &s);
                }
            }
            3 => {
                let t = d["t"].clone();
                self.json(user, 6, json!({ "t": t }));
            }
            5 => {
                assert_eq!(d["ssrc"], self.peers[&user].ssrc);
                self.tell(user, 5, json!({ "speaking": d["speaking"], "ssrc": d["ssrc"], "user_id": user.to_string() }));
            }
            12 => {
                self.tell(user, 12, json!({
                    "user_id": user.to_string(), "audio_ssrc": d["audio_ssrc"], "video_ssrc": d["video_ssrc"], "streams": d["streams"],
                }));
            }
            23 => self.on_ready(user, d["transition_id"].as_u64().unwrap()),
            _ => {}
        }
    }

    fn leave(&mut self, user: u64) {
        self.order.retain(|u| *u != user);
        let Some(p) = self.peers.remove(&user) else { return };
        let was_member = p.member;
        for o in self.order.clone() {
            self.json(o, 13, json!({ "user_id": user.to_string() }));
        }
        if was_member && self.order.len() == 1 {
            // Allein übrig: neue Gruppe beginnen, sobald wieder jemand kommt
            self.epoch = 0;
            let last = self.order[0];
            self.peers.get_mut(&last).unwrap().member = false;
            self.json(last, 24, json!({ "protocol_version": 1, "epoch": 1 }));
        }
    }

    fn ready(&self, user: u64) -> Value {
        json!({
            "ssrc": self.peers[&user].ssrc, "ip": "127.0.0.1", "port": 0,
            "modes": if user % 2 == 0 { json!([Mode::Aes256Gcm.name(), Mode::XChaCha20.name()]) } else { json!([Mode::XChaCha20.name()]) },
            "experiments": [],
            "streams": [{ "type": "video", "ssrc": self.peers[&user].ssrc + 1, "rtx_ssrc": self.peers[&user].ssrc + 2, "rid": "100", "quality": 100, "active": false }],
        })
    }
}

pub async fn start_server(dave: bool) -> (Shared, String) {
    start_server_for(dave, CHANNEL).await
}

pub async fn start_server_for(dave: bool, group: u64) -> (Shared, String) {
    let server: Shared = Arc::new(Mutex::new(Server::new(dave, group)));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let udp = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    let endpoint = format!("ws://{}", listener.local_addr().unwrap());
    let udp_port = udp.local_addr().unwrap().port();
    tokio::spawn(relay(server.clone(), udp));
    let s = server.clone();
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            tokio::spawn(client(s.clone(), stream, udp_port));
        }
    });
    (server, endpoint)
}

async fn client(server: Shared, stream: tokio::net::TcpStream, udp_port: u16) {
    let ws = tokio_tungstenite::accept_async(stream).await.unwrap();
    let (mut tx, mut rx) = ws.split();
    let (out, mut queue) = mpsc::unbounded_channel::<Message>();
    let writer = tokio::spawn(async move {
        while let Some(m) = queue.recv().await {
            let close = matches!(m, Message::Close(_));
            if tx.send(m).await.is_err() || close {
                break;
            }
        }
    });
    let _ = out.send(Message::text(json!({ "op": 8, "d": { "v": 9, "heartbeat_interval": 400 } }).to_string()));
    let mut user = 0;
    let mut clean = false;
    while let Some(Ok(m)) = rx.next().await {
        let mut s = server.lock().unwrap();
        match m {
            Message::Text(t) => {
                let v: Value = serde_json::from_str(&t).unwrap();
                let d = &v["d"];
                match v["op"].as_u64().unwrap() {
                    0 => {
                        user = d["user_id"].as_str().unwrap().parse().unwrap();
                        assert_eq!(d["token"], "geheim");
                        assert_eq!(d["max_dave_protocol_version"], 1);
                        s.next_ssrc += 10;
                        let key: Vec<u8> = (0..32).map(|_| fastrand::u8(..)).collect();
                        let mode = if user % 2 == 0 { Mode::Aes256Gcm } else { Mode::XChaCha20 };
                        let peer = Peer {
                            ws: out.clone(),
                            ssrc: s.next_ssrc,
                            addr: None,
                            transport: Transport::new(mode, &key).unwrap(),
                            key,
                            key_package: None,
                            member: false,
                            seq: 0,
                            session: d["session_id"].as_str().unwrap().into(),
                            log: Vec::new(),
                            state: HashMap::new(),
                        };
                        s.peers.insert(user, peer);
                        s.order.push(user);
                        let mut ready = s.ready(user);
                        ready["port"] = json!(udp_port);
                        let all: Vec<String> = s.order.iter().map(u64::to_string).collect();
                        s.json(user, 11, json!({ "user_ids": all }));
                        for o in s.others(user) {
                            s.json(o, 11, json!({ "user_ids": [user.to_string()] }));
                            for (op, d) in s.peers[&o].state.clone() {
                                s.json(user, op, d);
                            }
                        }
                        s.json(user, 2, ready);
                    }
                    7 => {
                        let session = d["session_id"].as_str().unwrap();
                        user = *s.peers.iter().find(|(_, p)| p.session == session).unwrap().0;
                        let peer = s.peers.get_mut(&user).unwrap();
                        let last = d["seq_ack"].as_i64().unwrap();
                        peer.ws = out.clone();
                        let _ = out.send(Message::text(json!({ "op": 9, "d": null }).to_string()));
                        for (_, m) in peer.log.iter().filter(|(seq, _)| i64::from(*seq) > last) {
                            let _ = out.send(m.clone());
                        }
                        s.seen.resumed += 1;
                    }
                    _ => s.on_message(user, &v),
                }
            }
            Message::Binary(b) => match b[0] {
                26 => {
                    s.peers.get_mut(&user).unwrap().key_package = Some(b[1..].to_vec());
                    s.propose();
                }
                28 => s.on_commit(user, &b[1..]),
                op => panic!("unerwartete Nachricht {op}"),
            },
            Message::Close(_) => {
                clean = true;
                break;
            }
            _ => {}
        }
    }
    writer.abort();
    if clean {
        let mut s = server.lock().unwrap();
        // Nur wenn diese Verbindung noch die aktuelle ist
        if s.peers.get(&user).is_some_and(|p| p.ws.same_channel(&out)) {
            s.leave(user);
        }
    }
}

/// Der Medienteil: nimmt Pakete an, entschlüsselt den Transport und verteilt sie weiter.
async fn relay(server: Shared, udp: Arc<UdpSocket>) {
    let mut buf = [0u8; 4096];
    loop {
        let (n, from) = udp.recv_from(&mut buf).await.unwrap();
        let packet = &buf[..n];
        let mut out: Vec<(SocketAddr, Vec<u8>)> = Vec::new();
        {
            let mut s = server.lock().unwrap();
            if n == 74 && packet[1] == 1 {
                let ssrc = u32::from_be_bytes(packet[4..8].try_into().unwrap());
                if let Some(p) = s.peers.values_mut().find(|p| p.ssrc == ssrc) {
                    p.addr = Some(from);
                }
                let mut reply = packet.to_vec();
                reply[1] = 2;
                reply[8..8 + 9].copy_from_slice(b"127.0.0.1");
                reply[72..74].copy_from_slice(&from.port().to_be_bytes());
                out.push((from, reply));
            } else if n == 8 {
                let mut reply = 0x1337_F00Du32.to_be_bytes().to_vec();
                reply.extend_from_slice(&packet[4..8]);
                out.push((from, reply));
            } else if let Some(user) = s.peers.iter().find(|(_, p)| p.addr == Some(from)).map(|(u, _)| *u) {
                let clear = if rtp::is_rtcp(packet) { rtp::RTCP_CLEAR } else { rtp::parse_clear(packet).unwrap().len };
                let body = s.peers[&user].transport.open(packet, clear).expect("Transportverschlüsselung passt");
                let mut plain = packet[..clear].to_vec();
                plain.extend_from_slice(&body);
                let mut only = None;
                if rtp::is_rtcp(packet) {
                    // Rückmeldungen gehen an den, dem der Strom gehört
                    let media = plain.get(8..12).map(|b| u32::from_be_bytes(b.try_into().unwrap()));
                    let owner = s.peers.iter().find(|(_, p)| media == Some(p.ssrc + 1)).map(|(u, _)| *u);
                    if plain[1] < 205 || owner.is_none() {
                        continue;
                    }
                    only = owner;
                } else {
                    let p = rtp::parse_clear(packet).unwrap().with_body(body).unwrap();
                    let dave = p.payload.ends_with(&[0xFA, 0xFA]) || p.payload == [0xF8, 0xFF, 0xFE];
                    match p.header.payload_type {
                        120 => {
                            assert_eq!(p.header.ssrc, s.peers[&user].ssrc);
                            s.seen.audio += 1;
                            s.seen.plain += usize::from(!dave);
                        }
                        pt if VideoCodec::from_payload_type(pt).is_some() => {
                            assert_eq!(p.header.ssrc, s.peers[&user].ssrc + 1);
                            s.seen.plain += usize::from(p.header.marker && !dave);
                            s.counter += 1;
                            if s.drop_every > 0 && s.counter % s.drop_every == 0 {
                                s.seen.dropped += 1;
                                continue;
                            }
                        }
                        pt if VideoCodec::is_rtx(pt) => assert_eq!(p.header.ssrc, s.peers[&user].ssrc + 2),
                        pt => panic!("Payload-Typ {pt}"),
                    }
                }
                for (u, p) in &s.peers {
                    if *u != user && only.is_none_or(|o| o == *u) {
                        if let Some(addr) = p.addr {
                            let mut copy = plain.clone();
                            p.transport.seal(&mut copy, clear);
                            out.push((addr, copy));
                        }
                    }
                }
            }
        }
        for (addr, p) in out {
            udp.send_to(&p, addr).await.unwrap();
        }
    }
}

// ---------------------------------------------------------------- Teilnehmer

pub struct Person {
    pub user: u64,
    pub link: Arc<Link>,
    pub mixer: Arc<Mixer>,
    pub events: mpsc::UnboundedReceiver<LinkEvent>,
    pub seen: Vec<LinkEvent>,
    /// Zuletzt gemeldeter Sicherheitscode
    pub code: Option<String>,
}

impl Person {
    pub fn join(user: u64, endpoint: &str) -> Self {
        Self::join_with(user, endpoint, CHANNEL, VideoCodec::ALL.to_vec())
    }

    pub fn join_with(user: u64, endpoint: &str, group: u64, encode: Vec<VideoCodec>) -> Self {
        let mixer = Arc::new(Mixer::default());
        let (tx, events) = mpsc::unbounded_channel();
        let sink: EventSink = Arc::new(move |_, e| {
            let _ = tx.send(e);
        });
        let info = ConnectInfo {
            purpose: Purpose::Call,
            server_id: 1,
            channel_id: group,
            user_id: user,
            session_id: format!("sitzung-{user}"),
            token: "geheim".into(),
            endpoint: endpoint.into(),
            group,
            identity: Arc::new(Identity::generate()),
            decode: VideoCodec::ALL.to_vec(),
            encode,
        };
        let link = Link::connect(user as u32, info, mixer.clone(), sink, &tokio::runtime::Handle::current());
        Self { user, link, mixer, events, seen: Vec::new(), code: None }
    }

    pub fn note(&mut self, e: LinkEvent) {
        if let LinkEvent::Secure { code, encrypted } = &e {
            self.code = code.clone().filter(|_| *encrypted);
        }
        self.seen.push(e);
    }

    /// Wartet auf ein Ereignis (auch eines, das schon da war und noch nicht abgeholt wurde).
    pub async fn wait<T>(&mut self, what: &str, f: impl Fn(&LinkEvent) -> Option<T>) -> T {
        let end = tokio::time::Instant::now() + Duration::from_secs(10);
        loop {
            if let Some((i, t)) = self.seen.iter().enumerate().find_map(|(i, e)| f(e).map(|t| (i, t))) {
                self.seen.drain(..=i);
                return t;
            }
            match tokio::time::timeout_at(end, self.events.recv()).await {
                Ok(Some(e)) => self.note(e),
                _ => panic!("{}: {what} kam nicht; gesehen: {:?}", self.user, self.seen),
            }
        }
    }

    pub async fn code(&mut self) -> String {
        self.wait("Sicherheitscode", |e| match e {
            LinkEvent::Secure { encrypted: true, code: Some(c) } => Some(c.clone()),
            _ => None,
        })
        .await
    }

    /// Holt alles ab, was schon da ist.
    pub fn drain(&mut self) {
        while let Ok(e) = self.events.try_recv() {
            self.note(e);
        }
    }
}
