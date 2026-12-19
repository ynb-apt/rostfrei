//! Aufrufe der MainActivity (Kotlin) per JNI.

use std::time::Duration;

use jni::objects::JObject;
use jni::JNIEnv;
use tauri::WebviewWindow;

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
