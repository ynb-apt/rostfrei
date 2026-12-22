//! Android: Mikrofon und Lautsprecher laufen in Kotlin (`VoiceAudio`), weil nur
//! dort Rechte, Bluetooth und Hörmuschel richtig zu steuern sind. Die App trägt
//! [`fill`] und [`push`] dort als native Methoden ein.

use std::any::Any;
use std::sync::{Mutex, OnceLock, PoisonError};

use jni::objects::{JClass, JFloatArray};
use jni::sys::jint;
use jni::JNIEnv;

use super::{Blocks, Devices, Push, SoundSource};

type Open = Result<Box<dyn Any + Send>, String>;

/// Was die App-Seite beisteuert: Geräte öffnen, schließen und auflisten.
pub trait Host: Send + Sync {
    fn start_output(&self, device: Option<&str>) -> Result<(), String>;
    fn stop_output(&self);
    fn start_input(&self, device: Option<&str>) -> Result<(), String>;
    fn stop_input(&self);
    fn devices(&self) -> Result<Devices, String>;
}

static HOST: OnceLock<Box<dyn Host>> = OnceLock::new();
static OUTPUT: Mutex<Option<Blocks>> = Mutex::new(None);
static INPUT: Mutex<Option<Push>> = Mutex::new(None);

/// Einmal beim Start der App.
pub fn set_host(host: Box<dyn Host>) {
    let _ = HOST.set(host);
}

fn host() -> Result<&'static dyn Host, String> {
    HOST.get().map(AsRef::as_ref).ok_or_else(|| "Ton ist noch nicht bereit".into())
}

struct Output;
struct Input;

impl Drop for Output {
    fn drop(&mut self) {
        if let Ok(h) = host() {
            h.stop_output();
        }
        *OUTPUT.lock().unwrap_or_else(PoisonError::into_inner) = None;
    }
}

impl Drop for Input {
    fn drop(&mut self) {
        if let Ok(h) = host() {
            h.stop_input();
        }
        *INPUT.lock().unwrap_or_else(PoisonError::into_inner) = None;
    }
}

pub fn devices() -> Result<Devices, String> {
    host()?.devices()
}

pub fn open_output(device: Option<&str>, blocks: Blocks) -> Open {
    *OUTPUT.lock().unwrap_or_else(PoisonError::into_inner) = Some(blocks);
    let guard = Output;
    host()?.start_output(device)?;
    Ok(Box::new(guard))
}

pub fn open_input(device: Option<&str>, push: Push) -> Open {
    *INPUT.lock().unwrap_or_else(PoisonError::into_inner) = Some(push);
    let guard = Input;
    host()?.start_input(device)?;
    Ok(Box::new(guard))
}

pub fn sound_sources() -> Vec<SoundSource> {
    Vec::new()
}

pub fn open_sound(_source: &str, _push: Push) -> Open {
    Err("Auf Android nicht verfügbar".into())
}

/// Kotlin holt Ton für den Lautsprecher (Stereo, verschränkt).
pub extern "system" fn fill<'l>(env: JNIEnv<'l>, _class: JClass<'l>, out: JFloatArray<'l>, count: jint) {
    let count = usize::try_from(count).unwrap_or(0).min(48_000);
    let mut samples = Vec::with_capacity(count);
    if let Some(b) = OUTPUT.lock().unwrap_or_else(PoisonError::into_inner).as_mut() {
        b.read(|v| samples.push(v), count);
    } else {
        samples.resize(count, 0.0);
    }
    let _ = env.set_float_array_region(&out, 0, &samples);
}

/// Kotlin liefert aufgenommenen Ton (ein Kanal).
pub extern "system" fn push<'l>(env: JNIEnv<'l>, _class: JClass<'l>, data: JFloatArray<'l>, count: jint) {
    let count = usize::try_from(count).unwrap_or(0).min(48_000);
    let mut samples = vec![0.0f32; count];
    if env.get_float_array_region(&data, 0, &mut samples).is_ok() {
        if let Some(p) = INPUT.lock().unwrap_or_else(PoisonError::into_inner).as_mut() {
            p(&samples);
        }
    }
}
