//! Windows: WASAPI im geteilten Modus, je Gerät ein eigener Thread.

use std::any::Any;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::time::Duration;

use wasapi::{initialize_mta, AudioClient, Device as Endpoint, DeviceEnumerator, Direction, SampleType, StreamMode, WaveFormat};

use super::{Blocks, Device, Devices, Push, SoundSource};

/// 10 ms in 100-ns-Schritten
const PERIOD: i64 = 100_000;
const SYSTEM_SOUND: &str = "system";

type Open = Result<Box<dyn Any + Send>, String>;

/// Hält den Thread am Leben; beim Fallenlassen endet er.
struct Guard(Arc<AtomicBool>);

impl Drop for Guard {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

fn text(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Startet `f` in einem Thread und wartet, bis das Gerät offen ist.
fn run(f: impl FnOnce(&AtomicBool, &dyn Fn()) -> Result<(), String> + Send + 'static) -> Open {
    let stop = Arc::new(AtomicBool::new(false));
    let flag = stop.clone();
    let (tx, rx) = mpsc::channel::<Result<(), String>>();
    std::thread::Builder::new()
        .name("rostfrei-ton".into())
        .spawn(move || {
            if initialize_mta().is_err() {
                let _ = tx.send(Err("COM".into()));
                return;
            }
            let opened = tx.clone();
            if let Err(e) = f(&flag, &move || drop(opened.send(Ok(())))) {
                log::warn!("Tongerät: {e}");
                let _ = tx.send(Err(e));
            }
        })
        .map_err(text)?;
    rx.recv_timeout(Duration::from_secs(5)).map_err(|_| "Zeitüberschreitung".to_string())??;
    Ok(Box::new(Guard(stop)))
}

fn endpoint(id: Option<&str>, direction: Direction) -> Result<Endpoint, String> {
    let e = DeviceEnumerator::new().map_err(text)?;
    if let Some(d) = id.and_then(|id| e.get_device(id).ok()) {
        return Ok(d);
    }
    e.get_default_device(direction).map_err(text)
}

fn format(channels: usize) -> WaveFormat {
    WaveFormat::new(32, 32, SampleType::Float, 48_000, channels, None)
}

fn list(e: &DeviceEnumerator, direction: Direction) -> Result<Vec<Device>, String> {
    let default = e.get_default_device(direction).ok().and_then(|d| d.get_id().ok());
    let all = e.get_device_collection(direction).map_err(text)?;
    let mut out = Vec::new();
    for i in 0..all.get_nbr_devices().map_err(text)? {
        let Ok(d) = all.get_device_at_index(i) else { continue };
        if let (Ok(id), Ok(name)) = (d.get_id(), d.get_friendlyname()) {
            out.push(Device { default: default.as_ref() == Some(&id), id, name });
        }
    }
    Ok(out)
}

pub fn devices() -> Result<Devices, String> {
    // COM gehört je Thread initialisiert; der aufrufende könnte schon anders eingestellt sein.
    std::thread::spawn(|| {
        initialize_mta().ok().map_err(text)?;
        let e = DeviceEnumerator::new().map_err(text)?;
        Ok(Devices { inputs: list(&e, Direction::Capture)?, outputs: list(&e, Direction::Render)? })
    })
    .join()
    .unwrap_or_else(|_| Err("Gerätesuche abgebrochen".into()))
}

pub fn open_output(device: Option<&str>, mut blocks: Blocks) -> Open {
    let device = device.map(str::to_string);
    run(move |stop, opened| {
        let mut client = endpoint(device.as_deref(), Direction::Render)?.get_iaudioclient().map_err(text)?;
        let mode = StreamMode::EventsShared { autoconvert: true, buffer_duration_hns: PERIOD * 4 };
        client.initialize_client(&format(2), Direction::Render, mode, None).map_err(text)?;
        let event = client.set_get_eventhandle().map_err(text)?;
        let render = client.get_audiorenderclient().map_err(text)?;
        let mut data = Vec::new();
        let mut write = |frames: usize| {
            data.clear();
            blocks.read(|v| data.extend_from_slice(&v.to_le_bytes()), frames * 2);
            render.write_to_device(&data, None).map_err(text)
        };
        write(client.get_available_space_in_frames().map_err(text)? as usize)?;
        client.start_stream().map_err(text)?;
        opened();
        while !stop.load(Ordering::Relaxed) {
            event.wait_for_event(2000).map_err(text)?;
            let free = client.get_available_space_in_frames().map_err(text)? as usize;
            if free > 0 {
                write(free)?;
            }
        }
        client.stop_stream().map_err(text)
    })
}

/// Liest, bis `stop` gesetzt ist. Ohne Ton meldet Windows bei Mitschnitten keine Ereignisse.
fn capture(mut client: AudioClient, channels: usize, stop: &AtomicBool, opened: &dyn Fn(), push: &mut Push, may_pause: bool) -> Result<(), String> {
    let mode = StreamMode::EventsShared { autoconvert: true, buffer_duration_hns: PERIOD * 4 };
    client.initialize_client(&format(channels), Direction::Capture, mode, None).map_err(text)?;
    let event = client.set_get_eventhandle().map_err(text)?;
    let reader = client.get_audiocaptureclient().map_err(text)?;
    client.start_stream().map_err(text)?;
    opened();
    let mut bytes: VecDeque<u8> = VecDeque::new();
    let mut samples = Vec::new();
    while !stop.load(Ordering::Relaxed) {
        if let Err(e) = event.wait_for_event(if may_pause { 200 } else { 2000 }) {
            if may_pause {
                continue;
            }
            return Err(text(e));
        }
        while reader.get_next_packet_size().map_err(text)?.is_some_and(|n| n > 0) {
            reader.read_from_device_to_deque(&mut bytes).map_err(text)?;
        }
        samples.clear();
        let whole = bytes.len() / 4 * 4;
        let mut taken = bytes.drain(..whole);
        while let (Some(a), Some(b), Some(c), Some(d)) = (taken.next(), taken.next(), taken.next(), taken.next()) {
            samples.push(f32::from_le_bytes([a, b, c, d]));
        }
        drop(taken);
        if !samples.is_empty() {
            push(&samples);
        }
    }
    client.stop_stream().map_err(text)
}

pub fn open_input(device: Option<&str>, mut push: Push) -> Open {
    let device = device.map(str::to_string);
    run(move |stop, opened| {
        let client = endpoint(device.as_deref(), Direction::Capture)?.get_iaudioclient().map_err(text)?;
        capture(client, 1, stop, opened, &mut push, false)
    })
}

pub fn sound_sources() -> Vec<SoundSource> {
    vec![SoundSource { id: SYSTEM_SOUND.into(), name: String::new() }]
}

/// Alles, was Windows abspielt – außer Rostfrei selbst, sonst hörten sich die Zuschauer doppelt.
pub fn open_sound(_source: &str, mut push: Push) -> Open {
    run(move |stop, opened| {
        let client = AudioClient::new_application_loopback_client(std::process::id(), false).map_err(text)?;
        capture(client, 2, stop, opened, &mut push, true)
    })
}
