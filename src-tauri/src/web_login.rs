//! Anmeldung über die echte Discord-Loginseite.
//!
//! Die Seite läuft in einer eigenen WebView (Desktop: separates, privates
//! Fenster ohne Zugriff auf die App-Schnittstellen; Android: kurzzeitig im
//! Hauptfenster). Captcha, Zwei-Faktor und Passkeys erledigt Discord selbst.
//! Sobald die Seite ihren Token verwendet, leitet ein Skript auf eine
//! nicht existierende Adresse (`*.invalid`) um; Rust fängt diese Navigation ab,
//! bevor sie das Gerät verlässt. Der Token steht im Fragment (`#…`) und würde
//! selbst dann nie an einen Server gesendet.

use std::sync::atomic::Ordering;

use serde_json::json;
use tauri::{AppHandle, Manager, Url};

use crate::events::emit;
#[cfg(mobile)]
use crate::state::lock;
use crate::state::{AppState, TokenOrigin};

pub const CALLBACK_HOST: &str = "rostfrei-login.invalid";
pub const LOGIN_URL: &str = "https://discord.com/login";
#[cfg(desktop)]
const LOGIN_LABEL: &str = "discord-login";

const SCRIPT: &str = r#"(function () {
  'use strict';
  var host = location.hostname;
  if (host !== 'discord.com' && host !== 'ptb.discord.com' && host !== 'canary.discord.com') return;
  if (window.__RF_HOOKED__) return;
  window.__RF_HOOKED__ = true;
  var CALLBACK = 'https://rostfrei-login.invalid/';
  // Referenzen sichern, bevor Discord sie entfernt.
  var ls = null, ss = null;
  try { ls = window.localStorage; ss = window.sessionStorage; } catch (e) {}
  var done = false;
  function finish(token) {
    if (done) return;
    done = true;
    try { if (ls) ls.clear(); if (ss) ss.clear(); } catch (e) {}
    try { window.stop(); } catch (e) {}
    location.replace(CALLBACK + '#' + encodeURIComponent(token));
  }
  function check(value) {
    if (typeof value !== 'string') return;
    var t = value.trim();
    if (t.length < 50 || t.length > 200) return;
    if (/^(Bot|Bearer)\s/i.test(t)) return;
    if (!/^[A-Za-z0-9._-]+$/.test(t)) return;
    finish(t);
  }
  // Analyse-Ereignisse der Discord-Seite verwerfen (wie ein Werbeblocker).
  function isTracking(url) {
    try {
      return /^\/api\/v\d+\/(science|metrics)\b/.test(new URL(String(url), location.href).pathname);
    } catch (e) { return false; }
  }
  var xhrOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    try { this.__rfBlocked = isTracking(url); } catch (e) {}
    return xhrOpen.apply(this, arguments);
  };
  var xhrSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function () {
    if (this.__rfBlocked) return;
    return xhrSend.apply(this, arguments);
  };
  if (navigator.sendBeacon) {
    var beacon = navigator.sendBeacon;
    navigator.sendBeacon = function (url) {
      try { if (isTracking(url)) return true; } catch (e) {}
      return beacon.apply(navigator, arguments);
    };
  }
  var setHeader = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    try { if (String(name).toLowerCase() === 'authorization') check(value); } catch (e) {}
    return setHeader.apply(this, arguments);
  };
  var origFetch = window.fetch;
  if (origFetch) {
    window.fetch = function (input, init) {
      try {
        if (isTracking(input && typeof input === 'object' ? input.url : input)) {
          return Promise.resolve(new Response(null, { status: 204 }));
        }
        var h = (init && init.headers) || (input && typeof input === 'object' && input.headers);
        if (h) {
          if (typeof h.get === 'function') check(h.get('authorization'));
          else if (Array.isArray(h)) h.forEach(function (p) { if (String(p[0]).toLowerCase() === 'authorization') check(p[1]); });
          else Object.keys(h).forEach(function (k) { if (k.toLowerCase() === 'authorization') check(h[k]); });
        }
      } catch (e) {}
      return origFetch.apply(this, arguments);
    };
  }
  var wsSend = WebSocket.prototype.send;
  WebSocket.prototype.send = function (data) {
    try {
      if (typeof data === 'string' && data.indexOf('"op":2') !== -1) {
        var p = JSON.parse(data);
        if (p && p.op === 2 && p.d && p.d.token) check(p.d.token);
      }
    } catch (e) {}
    return wsSend.apply(this, arguments);
  };
  if (window.__RF_SHOW_CANCEL__) {
    var addButton = function () {
      if (!document.body || document.getElementById('rf-cancel')) return;
      var b = document.createElement('button');
      b.id = 'rf-cancel';
      b.type = 'button';
      b.textContent = __RF_BACK_TEXT__;
      b.style.cssText = 'position:fixed;top:calc(env(safe-area-inset-top, 0px) + 10px);right:10px;z-index:2147483647;' +
        'padding:9px 15px;border-radius:999px;border:0;background:#211c19;color:#fff;' +
        'font:600 14px system-ui,sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.45);cursor:pointer;';
      b.addEventListener('click', function () { location.replace(CALLBACK + '#cancel'); });
      document.body.appendChild(b);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', addButton);
    else addButton();
    setInterval(addButton, 1500);
  }
})();"#;

pub fn init_script(show_cancel: bool) -> String {
    // Beschriftung des Zurück-Knopfs in der gewählten Sprache (als JS-Zeichenkette eingesetzt)
    let back = serde_json::to_string(&rostfrei_core::i18n::tr("core.login.back")).unwrap_or_else(|_| "\"✕\"".into());
    format!("window.__RF_SHOW_CANCEL__ = {show_cancel};\n{}", SCRIPT.replace("__RF_BACK_TEXT__", &back))
}

fn is_app_url(url: &Url) -> bool {
    match url.scheme() {
        "tauri" | "about" | "asset" => true,
        "http" | "https" => matches!(url.host_str(), Some("tauri.localhost") | Some("localhost") | Some("ipc.localhost")),
        _ => false,
    }
}

/// Navigationsfilter des Hauptfensters: Die App bleibt bei sich, fremde
/// Links öffnen im System-Browser.
pub fn on_main_navigation(app: &AppHandle, url: &Url) -> bool {
    if url.host_str() == Some(CALLBACK_HOST) {
        handle_callback(app, url);
        return false;
    }
    if is_app_url(url) {
        return true;
    }
    let state = app.state::<AppState>();
    if state.web_login_active.load(Ordering::SeqCst) {
        return true;
    }
    if matches!(url.scheme(), "http" | "https") {
        crate::commands::open_in_browser(app, url.as_str());
    }
    false
}

pub fn start(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    state.web_login_active.store(true, Ordering::SeqCst);

    #[cfg(desktop)]
    {
        use tauri::{WebviewUrl, WebviewWindowBuilder, WindowEvent};
        if let Some(w) = app.get_webview_window(LOGIN_LABEL) {
            let _ = w.set_focus();
            return Ok(());
        }
        let nav_handle = app.clone();
        let window = WebviewWindowBuilder::new(
            app,
            LOGIN_LABEL,
            WebviewUrl::External(LOGIN_URL.parse().map_err(|e| format!("{e}"))?),
        )
        .title(rostfrei_core::i18n::tr("core.login.windowTitle"))
        .inner_size(520.0, 800.0)
        .incognito(true)
        .initialization_script(init_script(false))
        .on_navigation(move |url| {
            if url.host_str() == Some(CALLBACK_HOST) {
                handle_callback(&nav_handle, url);
                false
            } else {
                true
            }
        })
        .build()
        .map_err(|e| rostfrei_core::i18n::trf("core.login.openFailed", &[("detail", &e)]))?;

        let close_handle = app.clone();
        window.on_window_event(move |event| {
            if let WindowEvent::Destroyed = event {
                let state = close_handle.state::<AppState>();
                if state.web_login_active.swap(false, Ordering::SeqCst) {
                    emit(&close_handle, "rf:web_login", json!({"ok": false, "cancelled": true}));
                }
            }
        });
    }

    #[cfg(mobile)]
    {
        let main = app
            .get_webview_window("main")
            .ok_or("Hauptfenster nicht gefunden")?;
        if let Ok(current) = main.url() {
            *lock(&state.app_url) = Some(current);
        }
        main.navigate(LOGIN_URL.parse().map_err(|e| format!("{e}"))?)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn handle_callback(app: &AppHandle, url: &Url) {
    let fragment = url.fragment().unwrap_or_default().to_string();
    let app = app.clone();
    // Nicht im Navigations-Callback selbst weiterarbeiten (läuft auf dem UI-Thread).
    tauri::async_runtime::spawn(async move {
        let token = (fragment != "cancel" && !fragment.is_empty()).then(|| percent_decode(&fragment));
        finish(app, token).await;
    });
}

async fn finish(app: AppHandle, token: Option<String>) {
    let state = app.state::<AppState>();
    state.web_login_active.store(false, Ordering::SeqCst);

    #[cfg(desktop)]
    if let Some(w) = app.get_webview_window(LOGIN_LABEL) {
        let _ = w.destroy();
    }

    let result = match token {
        None => json!({"ok": false, "cancelled": true}),
        Some(token) => match crate::auth::login_with_token(&app, &token, TokenOrigin::Web).await {
            Ok(()) => json!({"ok": true}),
            Err(e) => json!({"ok": false, "error": e}),
        },
    };

    // Android: Die Loginseite lief im Hauptfenster. Erst mit fertigem Ergebnis
    // zur App zurückkehren – die neu geladene Seite holt es über `bootstrap` ab,
    // denn Ereignisse während des Ladens gingen verloren.
    #[cfg(mobile)]
    {
        *lock(&state.web_login_result) = Some(result.clone());
        if let Some(main) = app.get_webview_window("main") {
            let target = lock(&state.app_url)
                .take()
                .or_else(|| "http://tauri.localhost/".parse().ok());
            if let Some(target) = target {
                let _ = main.navigate(target);
            }
        }
    }

    emit(&app, "rf:web_login", result);
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
            if let Some(b) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_fragment() {
        assert_eq!(percent_decode("abc.DEF_-1"), "abc.DEF_-1");
        assert_eq!(percent_decode("a%2Eb"), "a.b");
        assert_eq!(percent_decode("ende%"), "ende%");
    }

    #[test]
    fn app_urls() {
        assert!(is_app_url(&"tauri://localhost/index.html".parse().unwrap()));
        assert!(is_app_url(&"http://tauri.localhost/".parse().unwrap()));
        assert!(!is_app_url(&"https://discord.com/login".parse().unwrap()));
        assert!(!is_app_url(&"https://evil.example/".parse().unwrap()));
    }
}
