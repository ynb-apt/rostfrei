//! Anmeldung über die echte Discord-Loginseite.
//!
//! Die Seite läuft in einer eigenen WebView (Desktop: separates, privates
//! Fenster ohne Zugriff auf die App-Schnittstellen; Android: kurzzeitig im
//! Hauptfenster). Captcha, Zwei-Faktor und Passkeys erledigt Discord selbst.
//! Sobald die Seite ihren Token verwendet, legt ein Skript sie still (sie
//! sendet nichts mehr) und leitet auf eine nicht existierende Adresse
//! (`*.invalid`) um; Rust fängt diese Navigation ab, bevor sie das Gerät
//! verlässt. Token und Browser-Kennung stehen im Fragment (`#…`) und würden
//! selbst dann nie an einen Server gesendet.
//!
//! Rostfrei übernimmt die Kennung dieses Browsers (User-Agent,
//! `X-Super-Properties`, Build-Nummer): Discord beendet eine Sitzung sofort,
//! wenn sie kurz nach der Anmeldung von einem scheinbar anderen Gerät kommt.

use std::sync::atomic::Ordering;

use rostfrei_core::ClientInfo;
use serde_json::json;
use tauri::webview::{PermissionKind, PermissionResponse};
use tauri::{AppHandle, Manager, Url};

use crate::events::emit;
use crate::state::{lock, AppState, TokenOrigin};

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
  // Token und Kennung dieses Browsers, wie die Seite sie Discord meldet.
  var token = null, props = null, build = null, done = false;
  function noteBuild() {
    try {
      var b = window.GLOBAL_ENV && window.GLOBAL_ENV.BUILD_NUMBER;
      if (b && /^\d{1,9}$/.test(String(b))) build = String(b);
    } catch (e) {}
  }
  function tokenFrom(value) {
    if (typeof value !== 'string') return null;
    var t = value.trim();
    if (t.length < 50 || t.length > 200) return null;
    if (/^(Bot|Bearer)\s/i.test(t)) return null;
    if (!/^[A-Za-z0-9._-]+$/.test(t)) return null;
    return t;
  }
  function noteHeader(name, value) {
    var n = String(name).toLowerCase();
    if (n === 'authorization') { if (!token) token = tokenFrom(value); }
    else if (n === 'x-super-properties' && typeof value === 'string' && value.length <= 8192) props = value;
  }
  function encodeProps(obj) {
    try { return btoa(unescape(encodeURIComponent(JSON.stringify(obj)))); } catch (e) { return null; }
  }
  // Sobald der Token feststeht: Seite stilllegen – ab jetzt verlässt keine
  // Anfrage sie mehr – und alles an Rostfrei übergeben.
  function finish() {
    if (done) return;
    done = true;
    noteBuild();
    var parts = ['t=' + encodeURIComponent(token)];
    try { parts.push('ua=' + encodeURIComponent(navigator.userAgent)); } catch (e) {}
    if (props) parts.push('sp=' + encodeURIComponent(props));
    if (build) parts.push('b=' + build);
    try { if (ls) ls.clear(); if (ss) ss.clear(); } catch (e) {}
    try { window.stop(); } catch (e) {}
    location.replace(CALLBACK + '#' + parts.join('&'));
  }
  function never() { return new Promise(function () {}); }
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
  var setHeader = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    try { noteHeader(name, value); } catch (e) {}
    return setHeader.apply(this, arguments);
  };
  var xhrSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function () {
    if (this.__rfBlocked || done) return;
    // Die erste Anfrage mit Token geht schon nicht mehr hinaus.
    if (token) { finish(); return; }
    return xhrSend.apply(this, arguments);
  };
  if (navigator.sendBeacon) {
    var beacon = navigator.sendBeacon;
    navigator.sendBeacon = function (url) {
      try { if (done || isTracking(url)) return true; } catch (e) {}
      return beacon.apply(navigator, arguments);
    };
  }
  var origFetch = window.fetch;
  if (origFetch) {
    window.fetch = function (input, init) {
      try {
        if (done) return never();
        if (isTracking(input && typeof input === 'object' ? input.url : input)) {
          return Promise.resolve(new Response(null, { status: 204 }));
        }
        var h = (init && init.headers) || (input && typeof input === 'object' && input.headers);
        if (h) {
          if (typeof h.get === 'function' && typeof h.forEach === 'function') h.forEach(function (v, k) { noteHeader(k, v); });
          else if (Array.isArray(h)) h.forEach(function (p) { noteHeader(p[0], p[1]); });
          else Object.keys(h).forEach(function (k) { noteHeader(k, h[k]); });
        }
        if (token) { finish(); return never(); }
      } catch (e) {}
      return origFetch.apply(this, arguments);
    };
  }
  var wsSend = WebSocket.prototype.send;
  WebSocket.prototype.send = function (data) {
    if (done) { try { this.close(); } catch (e) {} return; }
    try {
      if (typeof data === 'string' && data.indexOf('"op":2') !== -1) {
        var p = JSON.parse(data);
        var t = p && p.op === 2 && p.d ? tokenFrom(p.d.token) : null;
        if (t) {
          if (!token) token = t;
          if (!props && p.d.properties) props = encodeProps(p.d.properties);
          try { this.close(); } catch (e) {}
          finish();
          return;
        }
      }
    } catch (e) {}
    return wsSend.apply(this, arguments);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', noteBuild);
  else noteBuild();
  if (window.__RF_SHOW_CANCEL__) {
    var addButton = function () {
      if (done || !document.body || document.getElementById('rf-cancel')) return;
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

/// Kamera und Bildschirmübertragung nur für Rostfrei selbst – nie für die
/// Loginseite, die auf dem Handy im selben Fenster läuft. Das Mikrofon nimmt
/// der Anrufmotor auf, nicht die Oberfläche.
pub fn on_permission(app: &AppHandle, kind: &PermissionKind) -> PermissionResponse {
    let login = app.state::<AppState>().web_login_active.load(Ordering::SeqCst);
    match kind {
        PermissionKind::Camera | PermissionKind::DisplayCapture if !login => PermissionResponse::Allow,
        PermissionKind::Camera | PermissionKind::DisplayCapture | PermissionKind::Microphone => PermissionResponse::Deny,
        _ => PermissionResponse::Default,
    }
}

/// Schließt das Anmeldefenster, wenn es doch mit dem gespeicherten Login weitergeht.
pub fn close(app: &AppHandle) {
    #[cfg(desktop)]
    if let Some(w) = app.get_webview_window(LOGIN_LABEL) {
        let _ = w.destroy();
    }
    #[cfg(mobile)]
    let _ = app;
}

pub async fn start(app: &AppHandle) -> Result<(), String> {
    crate::auth::stop_waiting(app).await;
    let state = app.state::<AppState>();
    // Mit Proxy (Tor) muss auch die Loginseite darüber laufen – sonst gar nicht.
    let proxy = state.proxy();
    #[cfg(mobile)]
    if let Some(p) = &proxy {
        crate::network::apply_webview_proxy(app, Some(p)).await?;
    }
    state.web_login_active.store(true, Ordering::SeqCst);

    #[cfg(desktop)]
    {
        use tauri::{WebviewUrl, WebviewWindowBuilder, WindowEvent};
        if let Some(w) = app.get_webview_window(LOGIN_LABEL) {
            let _ = w.set_focus();
            return Ok(());
        }
        let nav_handle = app.clone();
        let mut builder = WebviewWindowBuilder::new(
            app,
            LOGIN_LABEL,
            WebviewUrl::External(LOGIN_URL.parse().map_err(|e| format!("{e}"))?),
        );
        if let Some(p) = &proxy {
            let url = p.webview_url().parse().map_err(|e| format!("{e}"))?;
            builder = builder.proxy_url(url);
            // WebView2 kann Proxy-Einstellungen nur pro Datenordner unterscheiden.
            #[cfg(windows)]
            if let Ok(dir) = app.path().app_local_data_dir() {
                builder = builder.data_directory(dir.join("login-proxy"));
            }
        }
        let window = builder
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

/// Was die Loginseite zum Schluss übergibt.
#[derive(Debug, Default, PartialEq)]
struct LoginPage {
    token: String,
    user_agent: Option<String>,
    /// `X-Super-Properties` der Seite (Base64-JSON)
    super_properties: Option<String>,
    build_number: Option<u64>,
}

/// Fragment der Rücksprungadresse: `t=…&ua=…&sp=…&b=…`; `cancel` oder leer
/// heißt abgebrochen.
fn parse_callback(fragment: &str) -> Option<LoginPage> {
    if fragment.is_empty() || fragment == "cancel" {
        return None;
    }
    let mut page = LoginPage::default();
    for pair in fragment.split('&') {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        let value = percent_decode(value);
        match key {
            "t" => page.token = value,
            "ua" => page.user_agent = Some(value),
            "sp" => page.super_properties = Some(value),
            "b" => page.build_number = value.parse().ok(),
            _ => {}
        }
    }
    (!page.token.is_empty()).then_some(page)
}

fn handle_callback(app: &AppHandle, url: &Url) {
    let page = parse_callback(url.fragment().unwrap_or_default());
    let app = app.clone();
    // Nicht im Navigations-Callback selbst weiterarbeiten (läuft auf dem UI-Thread).
    tauri::async_runtime::spawn(async move {
        finish(app, page).await;
    });
}

async fn finish(app: AppHandle, page: Option<LoginPage>) {
    let state = app.state::<AppState>();
    state.web_login_active.store(false, Ordering::SeqCst);

    close(&app);

    // Android: Die Discord-Seite lief im Hauptfenster weiter – sofort entladen,
    // damit sie nicht parallel zu Rostfrei eine eigene Verbindung aufbaut.
    #[cfg(mobile)]
    if page.is_some() {
        if let (Some(main), Ok(blank)) = (app.get_webview_window("main"), "about:blank".parse::<Url>()) {
            let _ = main.navigate(blank);
        }
    }

    let result = match page {
        None => json!({"ok": false, "cancelled": true}),
        Some(page) => {
            let locale = lock(&state.settings).locale.clone();
            let browser = page.super_properties.as_deref().and_then(|props| {
                ClientInfo::from_login(props, page.user_agent.as_deref(), page.build_number, &locale)
            });
            if browser.is_none() {
                log::warn!("Loginseite ohne verwertbare Browser-Kennung – nutze die Standardkennung");
            }
            match crate::auth::login_with_token(&app, &page.token, TokenOrigin::Web, browser).await {
                Ok(()) => json!({"ok": true}),
                Err(e) => json!({"ok": false, "error": e}),
            }
        }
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

pub(crate) fn percent_decode(s: &str) -> String {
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
    fn parses_callback() {
        assert_eq!(parse_callback(""), None);
        assert_eq!(parse_callback("cancel"), None);
        assert_eq!(parse_callback("ua=x"), None, "ohne Token");
        let page = parse_callback("t=abc.DEF_-1&ua=Mozilla%2F5.0%20(Linux%3B%20Android%2010%3B%20K)&sp=eyJvcyI6IkFuZHJvaWQifQ%3D%3D&b=698700&neu=1").unwrap();
        assert_eq!(page.token, "abc.DEF_-1");
        assert_eq!(page.user_agent.as_deref(), Some("Mozilla/5.0 (Linux; Android 10; K)"));
        assert_eq!(page.super_properties.as_deref(), Some("eyJvcyI6IkFuZHJvaWQifQ=="));
        assert_eq!(page.build_number, Some(698_700));
        assert_eq!(parse_callback("t=abc&b=12x").unwrap().build_number, None);
    }

    #[test]
    fn callback_of_script_gives_browser_identity() {
        // So erzeugt das Login-Skript das Fragment (encodeURIComponent, Base64-JSON).
        const FRAGMENT: &str = "t=abc.DEF_-1&ua=Mozilla%2F5.0%20(Linux%3B%20Android%2010%3B%20K)%20AppleWebKit%2F537.36%20(KHTML%2C%20like%20Gecko)%20Chrome%2F160.0.0.0%20Mobile%20Safari%2F537.36&sp=eyJvcyI6IkFuZHJvaWQiLCJicm93c2VyIjoiQW5kcm9pZCBDaHJvbWUiLCJkZXZpY2UiOiIiLCJzeXN0ZW1fbG9jYWxlIjoiZGUtREUiLCJoYXNfY2xpZW50X21vZHMiOmZhbHNlLCJicm93c2VyX3VzZXJfYWdlbnQiOiJNb3ppbGxhLzUuMCAoTGludXg7IEFuZHJvaWQgMTA7IEspIEFwcGxlV2ViS2l0LzUzNy4zNiAoS0hUTUwsIGxpa2UgR2Vja28pIENocm9tZS8xNjAuMC4wLjAgTW9iaWxlIFNhZmFyaS81MzcuMzYiLCJicm93c2VyX3ZlcnNpb24iOiIxNjAuMC4wLjAiLCJvc192ZXJzaW9uIjoiMTAiLCJjbGllbnRfYnVpbGRfbnVtYmVyIjo2OTg3MDAsImNsaWVudF9sYXVuY2hfaWQiOiIxMTExMTExMS0yMjIyLTMzMzMtNDQ0NC01NTU1NTU1NTU1NTUifQ%3D%3D&b=698700";
        let page = parse_callback(FRAGMENT).unwrap();
        let info = ClientInfo::from_login(
            page.super_properties.as_deref().unwrap(),
            page.user_agent.as_deref(),
            page.build_number,
            "de",
        )
        .unwrap();
        assert_eq!(info.os, "Android");
        assert_eq!(info.browser, "Android Chrome");
        assert_eq!(Some(info.user_agent.as_str()), page.user_agent.as_deref());
        assert_eq!(info.build_number, 698_700);
        assert_eq!(info.has_client_mods, Some(false));
        assert!(info.properties().get("client_launch_id").is_none());
    }

    #[test]
    fn app_urls() {
        assert!(is_app_url(&"tauri://localhost/index.html".parse().unwrap()));
        assert!(is_app_url(&"http://tauri.localhost/".parse().unwrap()));
        assert!(!is_app_url(&"https://discord.com/login".parse().unwrap()));
        assert!(!is_app_url(&"https://evil.example/".parse().unwrap()));
    }
}
