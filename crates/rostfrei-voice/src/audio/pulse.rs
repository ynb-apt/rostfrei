//! Linux: PulseAudio-Protokoll, das auch PipeWire versteht.

use std::any::Any;
use std::ffi::{CStr, CString};
use std::future::Future;
use std::io::BufReader;
use std::os::unix::net::UnixStream;
use std::time::Duration;

use pulseaudio::protocol::{self, stream::BufferAttr, stream::StreamFlags, ChannelMap, Prop, Props, SampleFormat, SampleSpec};
use pulseaudio::{AsPlaybackSource, Client, ClientError};

use super::{Blocks, Device, Devices, Push, SoundSource};

const RATE: u32 = 48_000;
const NAME: &CStr = c"Rostfrei";

type Open = Result<Box<dyn Any + Send>, String>;

fn block<T>(f: impl Future<Output = Result<T, ClientError>>) -> Result<T, String> {
    let runtime = tokio::runtime::Builder::new_current_thread().enable_time().build().map_err(|e| e.to_string())?;
    match runtime.block_on(async { tokio::time::timeout(Duration::from_secs(5), f).await }) {
        Ok(r) => r.map_err(|e| e.to_string()),
        Err(_) => Err("Zeitüberschreitung".into()),
    }
}

fn client() -> Result<Client, String> {
    Client::from_env(NAME).map_err(|e| e.to_string())
}

fn text(s: &CStr) -> String {
    s.to_string_lossy().into_owned()
}

fn name(id: Option<&str>, default: &CStr) -> CString {
    id.and_then(|n| CString::new(n).ok()).unwrap_or_else(|| default.to_owned())
}

fn spec(channels: u8) -> SampleSpec {
    SampleSpec { format: SampleFormat::Float32Le, channels, sample_rate: RATE }
}

/// Bytes für `ms` Millisekunden
fn bytes(ms: u32, channels: u32) -> u32 {
    RATE / 1000 * ms * channels * 4
}

fn props(role: &CStr) -> Props {
    let mut p = Props::new();
    p.set(Prop::MediaRole, role);
    p.set(Prop::MediaName, NAME);
    p.set(Prop::ApplicationIconName, c"rostfrei");
    p
}

pub fn devices() -> Result<Devices, String> {
    let c = client()?;
    block(async {
        let server = c.server_info().await?;
        let outputs = c.list_sinks().await?.into_iter().map(|s| Device {
            default: server.default_sink_name.as_ref() == Some(&s.name),
            name: s.description.as_deref().map_or_else(|| text(&s.name), text),
            id: text(&s.name),
        });
        let outputs = outputs.collect();
        // „Monitor“-Quellen sind das, was gerade aus dem Lautsprecher kommt – kein Mikrofon.
        let inputs = c.list_sources().await?.into_iter().filter(|s| s.monitor_of_sink_index.is_none()).map(|s| Device {
            default: server.default_source_name.as_ref() == Some(&s.name),
            name: s.description.as_deref().map_or_else(|| text(&s.name), text),
            id: text(&s.name),
        });
        Ok(Devices { inputs: inputs.collect(), outputs })
    })
}

pub fn open_output(device: Option<&str>, mut blocks: Blocks) -> Open {
    let c = client()?;
    let params = protocol::PlaybackStreamParams {
        sample_spec: spec(2),
        channel_map: ChannelMap::stereo(),
        sink_name: Some(name(device, protocol::DEFAULT_SINK)),
        buffer_attr: BufferAttr {
            max_length: u32::MAX,
            target_length: bytes(40, 2),
            pre_buffering: bytes(20, 2),
            minimum_request_length: bytes(10, 2),
            fragment_size: u32::MAX,
        },
        flags: StreamFlags { adjust_latency: true, ..StreamFlags::default() },
        props: props(c"phone"),
        ..Default::default()
    };
    let source = move |out: &mut [u8]| {
        let count = out.len() / 8 * 2;
        let mut chunks = out.chunks_exact_mut(4);
        blocks.read(|v| if let Some(b) = chunks.next() { b.copy_from_slice(&v.to_le_bytes()) }, count);
        // 0 hieße „zu Ende“
        if count == 0 {
            out.fill(0);
            return out.len();
        }
        count * 4
    };
    let stream = block(c.create_playback_stream(params, source.as_playback_source()))?;
    Ok(Box::new((stream, c)))
}

fn record(params: protocol::RecordStreamParams, mut push: Push) -> Open {
    let c = client()?;
    let mut samples = Vec::new();
    let sink = move |data: &[u8]| {
        samples.clear();
        samples.extend(data.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])));
        push(&samples);
    };
    let stream = block(c.create_record_stream(params, sink))?;
    Ok(Box::new((stream, c)))
}

fn record_params(channels: u8, source: CString) -> protocol::RecordStreamParams {
    protocol::RecordStreamParams {
        sample_spec: spec(channels),
        channel_map: if channels == 1 { ChannelMap::mono() } else { ChannelMap::stereo() },
        source_name: Some(source),
        buffer_attr: BufferAttr {
            max_length: u32::MAX,
            target_length: u32::MAX,
            pre_buffering: u32::MAX,
            minimum_request_length: u32::MAX,
            fragment_size: bytes(10, u32::from(channels)),
        },
        flags: StreamFlags { adjust_latency: true, ..StreamFlags::default() },
        props: props(c"phone"),
        ..Default::default()
    }
}

pub fn open_input(device: Option<&str>, push: Push) -> Open {
    record(record_params(1, name(device, protocol::DEFAULT_SOURCE)), push)
}

// ------------------------------------------------- Ton einzelner Programme

/// Die Bibliothek kennt keine Abfrage der laufenden Wiedergaben; deshalb hier
/// eine eigene kurze Verbindung mit genau dieser einen Frage.
fn sink_inputs() -> Result<Vec<protocol::SinkInputInfo>, String> {
    fn ask<R: protocol::CommandReply>(r: &mut BufReader<UnixStream>, seq: u32, version: u16, c: &protocol::Command) -> Result<R, String> {
        protocol::write_command_message(r.get_mut(), seq, c, version).map_err(|e| e.to_string())?;
        protocol::read_reply_message(r, version).map(|(_, v)| v).map_err(|e| e.to_string())
    }
    let path = pulseaudio::socket_path_from_env().ok_or("kein PulseAudio")?;
    let socket = UnixStream::connect(path).map_err(|e| e.to_string())?;
    socket.set_read_timeout(Some(Duration::from_secs(3))).map_err(|e| e.to_string())?;
    let mut r = BufReader::new(socket);
    let cookie = pulseaudio::cookie_path_from_env().and_then(|p| std::fs::read(p).ok()).unwrap_or_default();
    let auth = protocol::AuthParams { version: protocol::MAX_VERSION, supports_shm: false, supports_memfd: false, cookie };
    let reply: protocol::AuthReply = ask(&mut r, 0, protocol::MAX_VERSION, &protocol::Command::Auth(auth))?;
    let version = protocol::MAX_VERSION.min(reply.version);
    let mut p = Props::new();
    p.set(Prop::ApplicationName, NAME);
    let _: protocol::SetClientNameReply = ask(&mut r, 1, version, &protocol::Command::SetClientName(p))?;
    ask(&mut r, 2, version, &protocol::Command::GetSinkInputInfoList)
}

fn prop(p: &Props, key: Prop) -> Option<String> {
    let v = p.get(key)?;
    let v = String::from_utf8_lossy(v).trim_end_matches('\0').trim().to_string();
    (!v.is_empty()).then_some(v)
}

pub fn sound_sources() -> Vec<SoundSource> {
    let own = std::process::id().to_string();
    let mut out: Vec<SoundSource> = Vec::new();
    for i in sink_inputs().unwrap_or_default() {
        if prop(&i.props, Prop::ApplicationProcessId).as_deref() == Some(&own) || prop(&i.props, Prop::ApplicationName).as_deref() == Some("Rostfrei") {
            continue;
        }
        let app = prop(&i.props, Prop::ApplicationName).unwrap_or_else(|| text(&i.name));
        let title = prop(&i.props, Prop::MediaName).filter(|t| *t != app && !t.to_lowercase().contains("playback"));
        let name = title.map_or_else(|| app.clone(), |t| format!("{app} – {t}"));
        out.push(SoundSource { id: i.index.to_string(), name });
    }
    out
}

pub fn open_sound(source: &str, push: Push) -> Open {
    let index: u32 = source.parse().map_err(|_| "unbekannte Tonquelle")?;
    let input = sink_inputs()?.into_iter().find(|i| i.index == index).ok_or("Dieses Programm spielt keinen Ton mehr ab.")?;
    let c = client()?;
    let sink = block(c.sink_info(input.sink_index))?;
    let monitor = sink.monitor_source_name.ok_or("kein Monitor")?;
    let mut params = record_params(2, monitor);
    params.direct_on_input_index = Some(index);
    record(params, push)
}
