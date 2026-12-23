//! Mitteilungen unter Android über die Kotlin-Klasse `Notices`: mit Profilbild,
//! Verlauf und Antwortfeld. Das Plugin kann das nicht.

use std::sync::OnceLock;

use jni::objects::{GlobalRef, JClass, JObject, JString, JValue};
use jni::sys::jint;
use jni::{JNIEnv, JavaVM, NativeMethod};
use rostfrei_core::i18n::tr;
use tauri::{AppHandle, Manager};

use super::{pressed, Card, Press};
use crate::android::call_activity;

static APP: OnceLock<AppHandle> = OnceLock::new();

struct Kotlin {
    vm: JavaVM,
    class: GlobalRef,
}

pub struct Board {
    kotlin: Option<Kotlin>,
}

impl Kotlin {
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

/// Mitteilung angetippt, beantwortet oder als gelesen markiert. `kind` wie in `Notices.kt`.
extern "system" fn on_press<'l>(mut env: JNIEnv<'l>, _class: JClass<'l>, key: JString<'l>, kind: jint, text: JString<'l>) {
    let (Ok(key), Ok(text)) = (env.get_string(&key).map(String::from), env.get_string(&text).map(String::from)) else { return };
    let press = match kind {
        0 => Press::Open,
        1 => Press::Read,
        _ => Press::Reply(text),
    };
    if let Some(app) = APP.get().cloned() {
        tauri::async_runtime::spawn(pressed(app, key, press, None));
    }
}

async fn connect(app: &AppHandle) -> Result<Kotlin, String> {
    let _ = APP.set(app.clone());
    let window = app.get_webview_window("main").ok_or("kein Hauptfenster")?;
    call_activity(&window, |env, activity| {
        let class: JClass = env.call_method(activity, "notices", "()Ljava/lang/Class;", &[])?.l()?.into();
        env.register_native_methods(
            &class,
            &[NativeMethod { name: "pressed".into(), sig: "(Ljava/lang/String;ILjava/lang/String;)V".into(), fn_ptr: on_press as *mut _ }],
        )?;
        Ok(Kotlin { vm: env.get_java_vm()?, class: env.new_global_ref(class)? })
    })
    .await
}

impl Board {
    pub async fn new(app: &AppHandle) -> Self {
        // Das Fenster entsteht erst nach dem Start
        let mut kotlin = connect(app).await;
        for _ in 0..20 {
            if kotlin.is_ok() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            kotlin = connect(app).await;
        }
        let kotlin = kotlin.map_err(|e| log::warn!("Mitteilungen sind nicht möglich: {e}")).ok();
        let opened = kotlin.as_ref().and_then(|k| {
            k.call(|env, class| {
                let key = env.call_static_method(class, "ready", "()Ljava/lang/String;", &[])?.l()?;
                Ok(String::from(env.get_string(&JString::from(key))?))
            })
            .ok()
        });
        if let Some(key) = opened.filter(|k| !k.is_empty()) {
            pressed(app.clone(), key, Press::Open, None).await;
        }
        Self { kotlin }
    }

    pub async fn show(&mut self, card: &Card) -> Result<(), String> {
        let Some(kotlin) = &self.kotlin else { return Ok(()) };
        let label = |id: &str| card.buttons.iter().find(|(b, _)| *b == id).map(|(_, l)| l.clone()).unwrap_or_default();
        let labels = [tr("core.notify.channel"), label("reply"), label("read"), tr("core.notify.notRunning")];
        // Die früheren Nachrichten stehen schon in der gezeigten Mitteilung
        let text = card.lines.last().cloned().unwrap_or_default();
        kotlin.call(|env, class| {
            let key = env.new_string(&card.key)?;
            let place = env.new_string(&card.place)?;
            let author = env.new_string(&card.author)?;
            let text = env.new_string(&text)?;
            let picture = match &card.picture {
                Some(png) => env.byte_array_from_slice(png)?.into(),
                None => JObject::null(),
            };
            let list = env.new_object_array(labels.len() as i32, "java/lang/String", JObject::null())?;
            for (i, label) in labels.iter().enumerate() {
                let label = env.new_string(label)?;
                env.set_object_array_element(&list, i as i32, label)?;
            }
            env.call_static_method(
                class,
                "show",
                "(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;[B[Ljava/lang/String;)V",
                &[(&key).into(), (&place).into(), (&author).into(), (&text).into(), JValue::Object(&picture), JValue::Object(&list)],
            )
            .map(|_| ())
        })
    }

    pub async fn close(&mut self, key: &str) {
        self.run("Schließen", |env, class| {
            let key = env.new_string(key)?;
            env.call_static_method(class, "close", "(Ljava/lang/String;)V", &[(&key).into()]).map(|_| ())
        });
    }

    pub async fn close_all(&mut self) {
        self.run("Schließen", |env, class| env.call_static_method(class, "closeAll", "()V", &[]).map(|_| ()));
    }

    /// Alle Erinnerungen (`[{key, at, title, text}]`); melden soll sie Androids Wecker.
    pub fn reminders(&self, list: &str) {
        self.run("Erinnerungen", |env, class| {
            let list = env.new_string(list)?;
            let name = env.new_string(tr("core.saved.channel"))?;
            env.call_static_method(class, "remind", "(Ljava/lang/String;Ljava/lang/String;)V", &[(&list).into(), (&name).into()]).map(|_| ())
        });
    }

    fn run(&self, what: &str, f: impl FnOnce(&mut JNIEnv, &JClass) -> jni::errors::Result<()>) {
        if let Some(Err(e)) = self.kotlin.as_ref().map(|k| k.call(f)) {
            log::warn!("Mitteilungen, {what}: {e}");
        }
    }
}
