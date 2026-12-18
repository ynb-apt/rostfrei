//! App-Icon zur Laufzeit wechseln.
//!
//! - Desktop: Das Fenster bekommt das neue Icon sofort. Unter Linux legt
//!   Rostfrei zusätzlich einen eigenen Starter in `~/.local/share/applications`
//!   an, der den des installierten Pakets überdeckt (Anwendungsmenü, Taskleiste).
//! - Android: Je Variante gibt es einen Starter-Eintrag (`<activity-alias>`),
//!   umgeschaltet wird, sobald Rostfrei in den Hintergrund geht. Ein eigenes
//!   Bild kann Android nur als zusätzliche Verknüpfung anlegen.

use base64::Engine;
use serde::Serialize;
use tauri::{AppHandle, WebviewWindow};

pub const DEFAULT_ICON: &str = "rost";
const CUSTOM_ICON: &str = "custom";

/// Muss zu `tools/icon-variants.py`, `ui/js/appearance.js` und `MainActivity.kt` passen.
const VARIANTS: [&str; 8] = ["rost", "wald", "ozean", "lavendel", "kirsche", "gold", "nacht", "hell"];

const MAX_PNG: usize = 4 * 1024 * 1024;

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IconResult {
    /// Fenster und Taskleiste zeigen das neue Icon.
    window: bool,
    /// Der Starter im Anwendungsmenü wurde angepasst (Linux, installiertes Paket).
    launcher: bool,
    /// Android: wird übernommen, sobald Rostfrei in den Hintergrund geht.
    pending: bool,
    /// Android: Verknüpfung mit eigenem Bild wurde angefragt.
    shortcut: bool,
}

/// `icon`: eine Variante oder `custom`; `png`: neues eigenes Bild (Base64).
#[tauri::command]
pub async fn set_app_icon(
    app: AppHandle,
    window: WebviewWindow,
    icon: String,
    png: Option<String>,
) -> Result<IconResult, String> {
    if icon != CUSTOM_ICON && !VARIANTS.contains(&icon.as_str()) {
        return Err(rostfrei_core::i18n::tr("core.icon.unknown"));
    }
    let custom = png.as_deref().map(decode_png).transpose()?;
    platform::apply(&app, &window, &icon, custom).await
}

fn decode_png(b64: &str) -> Result<Vec<u8>, String> {
    if b64.len() > MAX_PNG / 3 * 4 + 4 {
        return Err(rostfrei_core::i18n::tr("core.icon.tooLarge"));
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64.trim())
        .map_err(|_| rostfrei_core::i18n::tr("core.icon.badData"))?;
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err(rostfrei_core::i18n::tr("core.icon.notPng"));
    }
    Ok(bytes)
}

#[cfg(desktop)]
pub use platform::apply_at_start;

#[cfg(desktop)]
mod platform {
    use std::fs;
    use std::path::PathBuf;

    use tauri::image::Image;
    use tauri::{AppHandle, Manager, WebviewWindow};

    use super::{IconResult, CUSTOM_ICON, DEFAULT_ICON};

    const CUSTOM_FILE: &str = "app-icon-eigenes.png";

    fn variant_png(id: &str) -> Option<&'static [u8]> {
        Some(match id {
            "rost" => include_bytes!("../icons/variants/rost.png"),
            "wald" => include_bytes!("../icons/variants/wald.png"),
            "ozean" => include_bytes!("../icons/variants/ozean.png"),
            "lavendel" => include_bytes!("../icons/variants/lavendel.png"),
            "kirsche" => include_bytes!("../icons/variants/kirsche.png"),
            "gold" => include_bytes!("../icons/variants/gold.png"),
            "nacht" => include_bytes!("../icons/variants/nacht.png"),
            "hell" => include_bytes!("../icons/variants/hell.png"),
            _ => return None,
        })
    }

    /// PNG → RGBA-Bild für das Fenster.
    fn decode(bytes: &[u8]) -> Option<Image<'static>> {
        let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
        decoder.set_transformations(png::Transformations::normalize_to_color8() | png::Transformations::ALPHA);
        let mut reader = decoder.read_info().ok()?;
        let (width, height) = (reader.info().width, reader.info().height);
        if !(1..=2048).contains(&width) || !(1..=2048).contains(&height) {
            return None;
        }
        let mut buf = vec![0; reader.output_buffer_size()?];
        let frame = reader.next_frame(&mut buf).ok()?;
        let pixels = buf.get(..frame.line_size * frame.height as usize)?;
        let rgba = match frame.color_type {
            png::ColorType::Rgba => pixels.to_vec(),
            png::ColorType::GrayscaleAlpha => pixels.chunks_exact(2).flat_map(|p| [p[0], p[0], p[0], p[1]]).collect(),
            _ => return None,
        };
        Some(Image::new_owned(rgba, frame.width, frame.height))
    }

    fn custom_path(app: &AppHandle) -> Option<PathBuf> {
        app.path().app_data_dir().ok().map(|d| d.join(CUSTOM_FILE))
    }

    fn icon_png(app: &AppHandle, icon: &str) -> Option<Vec<u8>> {
        if icon == CUSTOM_ICON {
            fs::read(custom_path(app)?).ok()
        } else {
            variant_png(icon).map(<[u8]>::to_vec)
        }
    }

    pub async fn apply(
        app: &AppHandle,
        window: &WebviewWindow,
        icon: &str,
        custom: Option<Vec<u8>>,
    ) -> Result<IconResult, String> {
        if let Some(png) = custom {
            if icon != CUSTOM_ICON {
                return Err(rostfrei_core::i18n::tr("core.icon.customOnly"));
            }
            decode(&png).ok_or("Das Bild konnte nicht gelesen werden.")?;
            let path = custom_path(app).ok_or("Kein Datenordner gefunden.")?;
            if let Some(dir) = path.parent() {
                fs::create_dir_all(dir).map_err(|e| e.to_string())?;
            }
            fs::write(&path, &png).map_err(|e| rostfrei_core::i18n::trf("core.icon.saveFailed", &[("detail", &e)]))?;
        }
        let png = icon_png(app, icon).ok_or("Es ist noch kein eigenes Bild gespeichert.")?;
        let image = decode(&png).ok_or("Das Bild konnte nicht gelesen werden.")?;
        window.set_icon(image).map_err(|e| e.to_string())?;

        #[cfg(target_os = "linux")]
        let launcher = super::launcher::update(app, icon, &png);
        #[cfg(not(target_os = "linux"))]
        let launcher = false;

        Ok(IconResult { window: true, launcher, ..Default::default() })
    }

    /// Beim Start nur das Fenster-Icon setzen; der Starter bleibt, wie er ist.
    pub fn apply_at_start(app: &AppHandle, window: &WebviewWindow, icon: &str) {
        if icon == DEFAULT_ICON {
            return;
        }
        if let Some(image) = icon_png(app, icon).and_then(|png| decode(&png)) {
            let _ = window.set_icon(image);
        }
    }
}

/// Linux: eigener Starter, der den des Pakets (`/usr/share/applications`) überdeckt.
#[cfg(target_os = "linux")]
mod launcher {
    use std::fs;
    use std::path::{Path, PathBuf};

    use tauri::{AppHandle, Manager};

    use super::DEFAULT_ICON;

    const ENTRY: &str = "Rostfrei.desktop";
    /// Kennzeichnet Starter, die Rostfrei selbst angelegt hat.
    const MARK: &str = "X-Rostfrei-Eigenes-Icon=true";

    fn data_home() -> Option<PathBuf> {
        std::env::var_os("XDG_DATA_HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share")))
    }

    fn system_entry() -> Option<PathBuf> {
        let dirs = std::env::var("XDG_DATA_DIRS")
            .ok()
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| "/usr/local/share:/usr/share".into());
        dirs.split(':')
            .filter(|d| !d.is_empty())
            .map(|d| Path::new(d).join("applications").join(ENTRY))
            .find(|p| p.is_file())
    }

    /// `true`, wenn das Anwendungsmenü nun das gewünschte Icon zeigt.
    pub fn update(app: &AppHandle, icon: &str, png: &[u8]) -> bool {
        let Some(user_dir) = data_home().map(|d| d.join("applications")) else { return false };
        let user_entry = user_dir.join(ENTRY);
        // Einen Starter, den jemand anderes angelegt hat, nie anfassen.
        if user_entry.exists() && !fs::read_to_string(&user_entry).is_ok_and(|s| s.contains(MARK)) {
            return false;
        }
        let Ok(icon_dir) = app.path().app_data_dir().map(|d| d.join("starter-icons")) else { return false };
        let _ = fs::remove_dir_all(&icon_dir);

        let Some(template) = system_entry().and_then(|p| fs::read_to_string(p).ok()) else {
            // Kein installiertes Paket (z. B. AppImage oder Entwicklungsversion)
            let _ = fs::remove_file(&user_entry);
            return false;
        };
        if icon == DEFAULT_ICON {
            let _ = fs::remove_file(&user_entry);
            return true;
        }
        // Eindeutiger Dateiname: Menüs speichern Icons nach ihrem Pfad zwischen.
        let file = icon_dir.join(format!("{icon}-{:016x}.png", fnv1a(png)));
        let entry = rewrite_entry(&template, &file.to_string_lossy());
        fs::create_dir_all(&icon_dir).is_ok()
            && fs::write(&file, png).is_ok()
            && fs::create_dir_all(&user_dir).is_ok()
            && fs::write(&user_entry, entry).is_ok()
    }

    /// Ersetzt `Icon=` in der Gruppe `[Desktop Entry]`. Mit `TryExec` blendet
    /// das Menü den Starter aus, falls Rostfrei deinstalliert wird.
    pub(super) fn rewrite_entry(template: &str, icon_path: &str) -> String {
        let mut exec = None;
        let mut has_try_exec = false;
        let mut in_main = false;
        for line in template.lines().map(str::trim) {
            if line.starts_with('[') {
                in_main = line == "[Desktop Entry]";
            } else if in_main {
                if let Some(cmd) = line.strip_prefix("Exec=") {
                    exec = cmd.split_whitespace().next().map(str::to_string);
                }
                has_try_exec |= line.starts_with("TryExec=");
            }
        }

        let mut out = String::with_capacity(template.len() + 128);
        in_main = false;
        for line in template.lines() {
            let trimmed = line.trim();
            if trimmed.starts_with('[') {
                in_main = trimmed == "[Desktop Entry]";
                out.push_str(line);
                out.push('\n');
                if in_main {
                    out.push_str(MARK);
                    out.push('\n');
                    out.push_str(&format!("Icon={icon_path}\n"));
                    if let (false, Some(cmd)) = (has_try_exec, &exec) {
                        out.push_str(&format!("TryExec={cmd}\n"));
                    }
                }
                continue;
            }
            if in_main && (trimmed.starts_with("Icon=") || trimmed == MARK) {
                continue;
            }
            out.push_str(line);
            out.push('\n');
        }
        out
    }

    fn fnv1a(data: &[u8]) -> u64 {
        data.iter().fold(0xcbf2_9ce4_8422_2325, |h, b| (h ^ u64::from(*b)).wrapping_mul(0x0100_0000_01b3))
    }
}

#[cfg(target_os = "android")]
mod platform {
    use std::time::Duration;

    use jni::objects::JObject;
    use jni::JNIEnv;
    use tauri::{AppHandle, WebviewWindow};

    use super::{IconResult, CUSTOM_ICON};

    pub async fn apply(
        _app: &AppHandle,
        window: &WebviewWindow,
        icon: &str,
        custom: Option<Vec<u8>>,
    ) -> Result<IconResult, String> {
        if icon == CUSTOM_ICON {
            let png = custom.ok_or_else(|| rostfrei_core::i18n::tr("core.icon.chooseImage"))?;
            let ok = call_activity(window, move |env, activity| {
                let bytes = env.byte_array_from_slice(&png)?;
                let label = env.new_string("Rostfrei")?;
                env.call_method(activity, "pinShortcut", "([BLjava/lang/String;)Z", &[(&bytes).into(), (&label).into()])?
                    .z()
            })
            .await?;
            if !ok {
                return Err(rostfrei_core::i18n::tr("core.icon.noShortcuts"));
            }
            return Ok(IconResult { shortcut: true, ..Default::default() });
        }
        let id = icon.to_string();
        let ok = call_activity(window, move |env, activity| {
            let id = env.new_string(&id)?;
            env.call_method(activity, "setLauncherIcon", "(Ljava/lang/String;)Z", &[(&id).into()])?.z()
        })
        .await?;
        if !ok {
            return Err(rostfrei_core::i18n::tr("core.icon.unknown"));
        }
        Ok(IconResult { pending: true, ..Default::default() })
    }

    /// Führt `f` mit der MainActivity auf dem Android-UI-Thread aus.
    async fn call_activity<R, F>(window: &WebviewWindow, f: F) -> Result<R, String>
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
}

#[cfg(all(mobile, not(target_os = "android")))]
mod platform {
    use tauri::{AppHandle, WebviewWindow};

    use super::IconResult;

    pub async fn apply(_: &AppHandle, _: &WebviewWindow, _: &str, _: Option<Vec<u8>>) -> Result<IconResult, String> {
        Err(rostfrei_core::i18n::tr("core.icon.unsupported"))
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::launcher::rewrite_entry;

    #[test]
    fn rewrites_desktop_entry() {
        let template = "[Desktop Entry]\nName=Rostfrei\nExec=rostfrei %U\nIcon=rostfrei\nType=Application\n\n[Desktop Action neu]\nIcon=anders\n";
        let out = rewrite_entry(template, "/tmp/x.png");
        assert!(out.starts_with("[Desktop Entry]\nX-Rostfrei-Eigenes-Icon=true\nIcon=/tmp/x.png\nTryExec=rostfrei\n"));
        assert_eq!(out.matches("Icon=/tmp/x.png").count(), 1);
        assert!(!out.contains("Icon=rostfrei"));
        // andere Gruppen bleiben unverändert
        assert!(out.contains("[Desktop Action neu]\nIcon=anders\n"));
        // erneutes Umschreiben verdoppelt nichts
        let again = rewrite_entry(&out, "/tmp/y.png");
        assert_eq!(again.matches("X-Rostfrei-Eigenes-Icon").count(), 1);
        assert_eq!(again.matches("TryExec=").count(), 1);
    }
}
