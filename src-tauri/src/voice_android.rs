//! Mikrofon-Erlaubnis; unter Android außerdem Ton-Ein- und -Ausgabe, Klingeln
//! und die Knöpfe in Mitteilungen – alles über die Kotlin-Klasse `VoiceAudio`.
//! Auf dem Desktop ist hier nichts zu tun.

/// Fragt nach dem Mikrofon. `false`: Man kann nur zuhören.
#[cfg(not(target_os = "android"))]
pub async fn ask_microphone(_app: &tauri::AppHandle) -> bool {
    true
}

#[cfg(target_os = "android")]
pub use phone::{ask_microphone, install, set_mode, show_incoming, Mode};

#[cfg(target_os = "android")]
mod phone {
    use std::ffi::c_void;
    use std::sync::OnceLock;
    use std::time::{Duration, Instant};

    use jni::objects::{GlobalRef, JClass, JObject, JString, JValue};
    use jni::sys::jint;
    use jni::{JNIEnv, JavaVM, NativeMethod};
    use rostfrei_core::i18n::tr;
    use rostfrei_voice::audio::{android as sound, Device, Devices};
    use tauri::{AppHandle, Manager};

    use crate::android::call_activity;

    /// Entspricht den Konstanten in `VoiceAudio.kt`.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum Mode {
        Idle = 0,
        Ringing = 1,
        Call = 2,
    }

    struct Kotlin {
        vm: JavaVM,
        class: GlobalRef,
    }

    static KOTLIN: OnceLock<Kotlin> = OnceLock::new();
    static APP: OnceLock<AppHandle> = OnceLock::new();

    fn kotlin() -> Result<&'static Kotlin, String> {
        KOTLIN.get().ok_or_else(|| "Ton ist noch nicht bereit".to_string())
    }

    impl Kotlin {
        /// Läuft auf dem aufrufenden Faden; `VoiceAudio` wechselt selbst, wo nötig.
        fn call<R>(&self, f: impl FnOnce(&mut JNIEnv, &JClass) -> jni::errors::Result<R>) -> Result<R, String> {
            let mut env = self.vm.attach_current_thread().map_err(|e| e.to_string())?;
            let class: &JClass = self.class.as_obj().into();
            let result = f(&mut env, class).map_err(|e| e.to_string());
            if env.exception_check().unwrap_or(false) {
                let _ = env.exception_describe();
                let _ = env.exception_clear();
            }
            result
        }
    }

    fn text(env: &mut JNIEnv, value: JObject) -> jni::errors::Result<Option<String>> {
        if value.is_null() {
            return Ok(None);
        }
        Ok(Some(env.get_string(&JString::from(value))?.into()))
    }

    /// Ruft die Geräte über `VoiceAudio` auf (Methoden melden Fehler als Text).
    struct Phone;

    impl sound::Host for Phone {
        fn start_output(&self, device: Option<&str>) -> Result<(), String> {
            let error = kotlin()?.call(|env, class| {
                let device = env.new_string(device.unwrap_or_default())?;
                let e = env.call_static_method(class, "startOutput", "(Ljava/lang/String;)Ljava/lang/String;", &[(&device).into()])?.l()?;
                text(env, e)
            })?;
            error.map_or(Ok(()), Err)
        }

        fn stop_output(&self) {
            stop("stopOutput");
        }

        /// Welches Mikrofon Android nimmt, folgt aus dem gewählten Ausgang.
        fn start_input(&self, _device: Option<&str>) -> Result<(), String> {
            let error = kotlin()?.call(|env, class| {
                let e = env.call_static_method(class, "startInput", "()Ljava/lang/String;", &[])?.l()?;
                text(env, e)
            })?;
            error.map_or(Ok(()), Err)
        }

        fn stop_input(&self) {
            stop("stopInput");
        }

        fn devices(&self) -> Result<Devices, String> {
            let list = kotlin()?
                .call(|env, class| {
                    let v = env.call_static_method(class, "devices", "()Ljava/lang/String;", &[])?.l()?;
                    text(env, v)
                })?
                .unwrap_or_default();
            let outputs = list
                .lines()
                .filter_map(|line| {
                    let (kind, name) = line.split_once('\t')?;
                    let label = match kind {
                        "speaker" => tr("core.voice.speaker"),
                        "earpiece" => tr("core.voice.earpiece"),
                        "wired" => tr("core.voice.headphones"),
                        _ => "Bluetooth".to_string(),
                    };
                    let name = if name.is_empty() { label } else { format!("{label} ({name})") };
                    Some(Device { id: kind.into(), name, default: false })
                })
                .collect();
            Ok(Devices { inputs: Vec::new(), outputs })
        }
    }

    fn stop(method: &str) {
        let done = kotlin().and_then(|k| k.call(|env, class| env.call_static_method(class, method, "()V", &[]).map(|_| ())));
        if let Err(e) = done {
            log::warn!("{method}: {e}");
        }
    }

    /// Knopf in einer Mitteilung gedrückt.
    extern "system" fn button<'l>(_env: JNIEnv<'l>, _class: JClass<'l>, kind: jint) {
        if let Some(app) = APP.get().cloned() {
            tauri::async_runtime::spawn(async move { crate::voice::on_button(&app, kind).await });
        }
    }

    /// Verbindet Rust und `VoiceAudio`; beim Start der App und zur Sicherheit vor jedem Anruf.
    pub async fn install(app: &AppHandle) -> Result<(), String> {
        if KOTLIN.get().is_some() {
            return Ok(());
        }
        let _ = APP.set(app.clone());
        let window = app.get_webview_window("main").ok_or("kein Hauptfenster")?;
        let kotlin = call_activity(&window, |env, activity| {
            let class: JClass = env.call_method(activity, "voiceAudio", "()Ljava/lang/Class;", &[])?.l()?.into();
            let native = |name: &str, sig: &str, f: *mut c_void| NativeMethod { name: name.into(), sig: sig.into(), fn_ptr: f };
            env.register_native_methods(
                &class,
                &[
                    native("fill", "([FI)V", sound::fill as *mut c_void),
                    native("push", "([FI)V", sound::push as *mut c_void),
                    native("button", "(I)V", button as *mut c_void),
                ],
            )?;
            Ok(Kotlin { vm: env.get_java_vm()?, class: env.new_global_ref(class)? })
        })
        .await?;
        if KOTLIN.set(kotlin).is_ok() {
            sound::set_host(Box::new(Phone));
        }
        Ok(())
    }

    pub async fn ask_microphone(app: &AppHandle) -> bool {
        if let Err(e) = install(app).await {
            log::warn!("Ton nicht verfügbar: {e}");
            return false;
        }
        let Some(window) = app.get_webview_window("main") else { return false };
        let ask = |method: &'static str| {
            let window = window.clone();
            async move { call_activity(&window, move |env, activity| env.call_method(activity, method, "()I", &[])?.i()).await.unwrap_or(2) }
        };
        // 0 = Frage offen, 1 = erlaubt, 2 = verweigert
        let mut answer = ask("askMicrophone").await;
        let asked = Instant::now();
        while answer == 0 && asked.elapsed() < Duration::from_secs(120) {
            tokio::time::sleep(Duration::from_millis(150)).await;
            answer = ask("microphoneAnswer").await;
        }
        answer == 1
    }

    /// Danach richten sich Lautstärketasten, Ausgabegerät und Vibration.
    pub fn set_mode(mode: Mode) {
        let done = kotlin().and_then(|k| k.call(|env, class| env.call_static_method(class, "setMode", "(I)V", &[JValue::Int(mode as jint)]).map(|_| ())));
        if let Err(e) = done {
            log::debug!("Anrufmodus {mode:?}: {e}");
        }
    }

    /// Mitteilung zu einem eingehenden Anruf; `None` entfernt sie.
    pub fn show_incoming(title: Option<&str>) {
        let done = kotlin().and_then(|k| {
            k.call(|env, class| {
                let title = env.new_string(title.unwrap_or_default())?;
                let text = env.new_string(tr("core.voice.incoming"))?;
                let accept = env.new_string(tr("core.voice.accept"))?;
                let decline = env.new_string(tr("core.voice.decline"))?;
                env.call_static_method(
                    class,
                    "showIncoming",
                    "(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)V",
                    &[(&title).into(), (&text).into(), (&accept).into(), (&decline).into()],
                )
                .map(|_| ())
            })
        });
        if let Err(e) = done {
            log::warn!("Mitteilung zum Anruf: {e}");
        }
    }
}
