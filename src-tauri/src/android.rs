//! Aufrufe der MainActivity (Kotlin) per JNI.

use std::ffi::c_void;
use std::time::Duration;

use jni::objects::JObject;
use jni::sys::{jint, JNI_VERSION_1_6};
use jni::{JNIEnv, JavaVM};
use tauri::WebviewWindow;

/// Läuft, sobald Android die Bibliothek lädt, also vor allem anderen: Schon beim Start braucht Rostfrei den
/// Schlüssel zur gespeicherten Anmeldung, und nur hier sind die Klassen der App ohne Activity zu finden.
#[no_mangle]
#[allow(non_snake_case)]
extern "system" fn JNI_OnLoad(vm: JavaVM, _reserved: *mut c_void) -> jint {
    if let Ok(mut env) = vm.get_env() {
        match env.find_class("dev/rostfrei/client/LoginKey").and_then(|class| env.new_global_ref(class)) {
            Ok(class) => rostfrei_vault::attach(vm, class),
            Err(_) => _ = env.exception_clear(),
        }
    }
    JNI_VERSION_1_6
}

/// Führt `f` mit der MainActivity auf dem Android-UI-Thread aus.
pub async fn call_activity<R, F>(window: &WebviewWindow, f: F) -> Result<R, String>
where
    R: Send + 'static,
    F: FnOnce(&mut JNIEnv, &JObject) -> jni::errors::Result<R> + Send + 'static,
{
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .with_webview(move |webview| {
            webview.jni_handle().exec(move |env, activity, _webview| {
                let result = f(env, activity).map_err(|e| e.to_string());
                if env.exception_check().unwrap_or(false) {
                    let _ = env.exception_describe();
                    let _ = env.exception_clear();
                }
                let _ = tx.send(result);
            });
        })
        .map_err(|e| e.to_string())?;
    match tokio::time::timeout(Duration::from_secs(5), rx).await {
        Ok(Ok(result)) => result,
        _ => Err(rostfrei_core::i18n::tr("core.icon.androidTimeout")),
    }
}
