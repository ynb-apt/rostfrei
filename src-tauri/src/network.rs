//! Verbindungsweg zu Discord: Proxy wechseln (z. B. Tor), Tor prüfen und den
//! Proxy der WebView setzen, in der die Loginseite läuft.

use rostfrei_core::i18n::tr;
use rostfrei_core::Proxy;
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::events::start_gateway;
use crate::state::{lock, AppState};

/// Stellt REST, Gateway, Medien und (Android) die WebView auf den neuen Weg um.
pub fn switch_proxy(app: &AppHandle, proxy: Option<Proxy>) -> Result<(), String> {
    let state = app.state::<AppState>();
    state.http.set_proxy(proxy.clone()).map_err(|e| e.to_string())?;
    // Anrufe laufen über UDP und könnten den Proxy nicht benutzen
    crate::voice::proxy_changed(app);
    apply_webview_proxy_later(app, proxy);
    // Eine bestehende Gateway-Verbindung läuft noch über den alten Weg.
    if lock(&state.gateway).is_some() {
        if let Some(token) = state.http.token() {
            start_gateway(app, token);
        }
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyCheck {
    is_tor: bool,
    ip: String,
}

/// Fragt beim Tor-Projekt nach, ob Rostfreis Verkehr über Tor ankommt.
/// Nur mit aktivem Proxy – sonst würde die eigene Adresse übertragen.
#[tauri::command]
pub async fn check_proxy(state: State<'_, AppState>) -> Result<ProxyCheck, String> {
    if state.proxy().is_none() {
        return Err(tr("core.proxy.notActive"));
    }
    let (is_tor, ip) = state.http.tor_check().await.map_err(|e| e.to_string())?;
    Ok(ProxyCheck { is_tor, ip })
}

#[derive(Serialize)]
pub struct Release {
    version: String,
    url: String,
}

/// Neueste Version von Rostfrei. Fragt bei GitHub nach, darum nur auf Wunsch.
#[tauri::command]
pub async fn latest_release(state: State<'_, AppState>) -> Result<Release, String> {
    let version = state.http.latest_release().await.map_err(|e| e.to_string())?;
    let url = format!("{}/releases/tag/v{version}", env!("CARGO_PKG_REPOSITORY"));
    Ok(Release { version, url })
}

/// Wie [`apply_webview_proxy`], im Hintergrund; Fehler landen im Protokoll.
pub fn apply_webview_proxy_later(app: &AppHandle, proxy: Option<Proxy>) {
    if !cfg!(target_os = "android") {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = apply_webview_proxy(&app, proxy.as_ref()).await {
            log::warn!("Proxy der WebView nicht gesetzt: {e}");
        }
    });
}

/// Android: Proxy für alle WebViews der App setzen (die Loginseite läuft im
/// Hauptfenster) und warten, bis Android ihn bestätigt. Auf dem Desktop
/// bekommt das Loginfenster den Proxy direkt beim Öffnen.
#[cfg(target_os = "android")]
pub async fn apply_webview_proxy(app: &AppHandle, proxy: Option<&Proxy>) -> Result<(), String> {
    use crate::android::call_activity;
    use jni::objects::JString;

    let window = app.get_webview_window("main").ok_or_else(|| tr("core.proxy.webviewUnsupported"))?;
    let rule = proxy.map(Proxy::webview_url).unwrap_or_default();
    let wanted = rule.clone();
    let supported = call_activity(&window, move |env, activity| {
        let rule = env.new_string(&wanted)?;
        env.call_method(activity, "setWebViewProxy", "(Ljava/lang/String;)Z", &[(&rule).into()])?
            .z()
    })
    .await?;
    if !supported {
        return Err(tr("core.proxy.webviewUnsupported"));
    }
    for _ in 0..40 {
        let applied = call_activity(&window, |env, activity| {
            let value = env.call_method(activity, "webViewProxy", "()Ljava/lang/String;", &[])?.l()?;
            if value.is_null() {
                return Ok(None);
            }
            let text: String = env.get_string(&JString::from(value))?.into();
            Ok(Some(text))
        })
        .await?;
        if applied.as_deref() == Some(rule.as_str()) {
            return Ok(());
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    Err(tr("core.proxy.webviewUnsupported"))
}

#[cfg(not(target_os = "android"))]
pub async fn apply_webview_proxy(_app: &AppHandle, _proxy: Option<&Proxy>) -> Result<(), String> {
    Ok(())
}
