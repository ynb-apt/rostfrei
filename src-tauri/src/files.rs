//! Dateien: Uploads stückweise annehmen, Downloads speichern, Medien am Stück laden.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use base64::Engine as _;
use bytes::Bytes;
use memmap2::Mmap;
use rostfrei_core::http::{upload_too_large, Progress, MAX_UPLOAD_BYTES};
use rostfrei_core::i18n::{tr, trf};
use rostfrei_core::{Error, UploadFile};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Manager, State};
use tokio::sync::Notify;

use crate::events::emit;
use crate::state::{lock, AppState};

type CmdResult<T> = Result<T, String>;

/// So meldet ein Befehl der Oberfläche, dass jemand ihn abgebrochen hat.
pub const CANCELLED: &str = "cancelled";
/// Größte Datei, die für die Wiedergabe als Ganzes geladen wird.
const PLAY_MAX: usize = 100 * 1024 * 1024;
/// Größter Text, den die Oberfläche als Datei speichern darf.
const TEXT_MAX: usize = 1024 * 1024;
/// Größere Dateien warten auf der Festplatte statt im Arbeitsspeicher aufs Senden.
const MEMORY_MAX: usize = 32 * 1024 * 1024;

/// Eine Datei, die Stück für Stück von der Oberfläche kommt.
enum Staged {
    Memory(Vec<u8>),
    /// Namenlose temporäre Datei; sie verschwindet mit dem letzten Zugriff von selbst
    Disk(File, usize),
}

impl Staged {
    fn len(&self) -> usize {
        match self {
            Staged::Memory(data) => data.len(),
            Staged::Disk(_, len) => *len,
        }
    }

    fn append(&mut self, part: &[u8], dir: &Path) -> io::Result<()> {
        if let Staged::Memory(data) = self {
            if data.len() + part.len() <= MEMORY_MAX {
                data.extend_from_slice(part);
                return Ok(());
            }
            fs::create_dir_all(dir)?;
            let mut file = tempfile::tempfile_in(dir)?;
            file.write_all(data)?;
            *self = Staged::Disk(file, data.len());
        }
        if let Staged::Disk(file, len) = self {
            file.write_all(part)?;
            *len += part.len();
        }
        Ok(())
    }

    fn into_bytes(self) -> io::Result<Bytes> {
        Ok(match self {
            Staged::Memory(data) => data.into(),
            // SAFETY: Die Datei hat keinen Namen, niemand sonst kann sie ändern oder kürzen.
            Staged::Disk(file, _) => Bytes::from_owner(unsafe { Mmap::map(&file) }?),
        })
    }
}

#[derive(Default)]
pub struct Files {
    /// Dateien der Oberfläche, die noch aufs Senden warten
    staged: Mutex<HashMap<String, Staged>>,
    /// Laufende Übertragungen: Kennung → Abbruchsignal
    running: Mutex<HashMap<String, Arc<Notify>>>,
    /// Hier gespeicherte Dateien; nur sie lassen sich zeigen
    saved: Mutex<Vec<String>>,
}

impl Files {
    /// Oberfläche neu geladen oder abgemeldet: Angefangenes verwerfen.
    pub fn reset(&self) {
        lock(&self.staged).clear();
        for signal in lock(&self.running).drain().map(|(_, s)| s) {
            signal.notify_one();
        }
    }

    /// Merkt sich eine gespeicherte Datei für `show_download`.
    fn remember(&self, saved: &Saved) {
        let mut list = lock(&self.saved);
        list.push(saved.path.clone());
        let old = list.len().saturating_sub(200);
        list.drain(..old);
    }

    /// Führt `work` aus, bis es fertig ist oder jemand `id` abbricht.
    pub async fn cancellable<T>(&self, id: &str, work: impl std::future::Future<Output = CmdResult<T>>) -> CmdResult<T> {
        let signal = Arc::new(Notify::new());
        lock(&self.running).insert(id.to_string(), signal.clone());
        let result = tokio::select! {
            r = work => r,
            () = signal.notified() => Err(CANCELLED.to_string()),
        };
        lock(&self.running).remove(id);
        result
    }
}

// ------------------------------------------------------------------ Uploads

#[derive(Deserialize)]
pub struct FileArg {
    name: String,
    mime: String,
    /// Base64-kodierter Inhalt (kleine Dateien) …
    #[serde(default)]
    data: Option<String>,
    /// … oder die Kennung aus [`stage_chunk`]
    #[serde(default)]
    upload: Option<String>,
    /// Bildbeschreibung (Alt-Text)
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    spoiler: bool,
}

fn decode(data: &str) -> Option<Vec<u8>> {
    base64::engine::general_purpose::STANDARD.decode(data).ok()
}

/// Nimmt eine Datei in Stücken an; ohne `id` beginnt eine neue.
#[tauri::command(async)]
pub fn stage_chunk(app: AppHandle, files: State<'_, Files>, id: Option<String>, data: String) -> CmdResult<String> {
    let part = decode(&data).ok_or_else(|| tr("core.error.badInput"))?;
    let mut staged = lock(&files.staged);
    if staged.values().map(Staged::len).sum::<usize>() + part.len() > MAX_UPLOAD_BYTES {
        if let Some(id) = &id {
            staged.remove(id);
        }
        return Err(upload_too_large());
    }
    let Some(id) = id else {
        let id = format!("{:016x}", fastrand::u64(..));
        staged.insert(id.clone(), Staged::Memory(part));
        return Ok(id);
    };
    let file = staged.get_mut(&id).ok_or_else(|| tr("core.error.badInput"))?;
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    if let Err(e) = file.append(&part, &dir) {
        staged.remove(&id);
        return Err(e.to_string());
    }
    Ok(id)
}

/// Dateien der Oberfläche für den Upload vorbereiten.
pub fn take(files: &Files, args: Vec<FileArg>) -> CmdResult<Vec<UploadFile>> {
    args.into_iter()
        .map(|f| {
            let data = match (&f.upload, &f.data) {
                (Some(id), _) => lock(&files.staged).remove(id).and_then(|staged| staged.into_bytes().ok()),
                (None, Some(data)) => decode(data).map(Bytes::from),
                (None, None) => None,
            };
            let data = data.ok_or_else(|| trf("core.error.fileRead", &[("name", &f.name)]))?;
            let name: String = f.name.chars().filter(|c| !matches!(c, '/' | '\\' | '\0')).take(120).collect();
            Ok(UploadFile {
                name: if name.is_empty() { "datei".into() } else { name },
                mime: f.mime,
                data,
                description: f.description,
                spoiler: f.spoiler,
            })
        })
        .collect()
}

/// Lässt höchstens alle 120 ms eine Meldung durch, das Ende immer.
pub struct Throttle {
    start: Instant,
    last: AtomicU64,
}

impl Throttle {
    pub fn new() -> Self {
        Self { start: Instant::now(), last: AtomicU64::new(0) }
    }

    pub fn pass(&self, done: bool) -> bool {
        let now = self.start.elapsed().as_millis() as u64 + 120;
        if !done && now < self.last.load(Ordering::Relaxed) + 120 {
            return false;
        }
        self.last.store(now, Ordering::Relaxed);
        true
    }
}

/// Meldet den Fortschritt eines Uploads als `rf:upload`.
pub fn upload_progress(app: &AppHandle, nonce: &str, files: &[UploadFile]) -> Progress {
    let total: u64 = files.iter().map(|f| f.data.len() as u64).sum();
    let (app, nonce, throttle) = (app.clone(), nonce.to_string(), Throttle::new());
    Progress(Arc::new(move |sent| {
        if throttle.pass(sent >= total) {
            emit(&app, "rf:upload", json!({ "nonce": nonce, "sent": sent, "total": total }));
        }
    }))
}

/// Bricht einen Upload (`nonce`) oder Download ab.
#[tauri::command]
pub fn cancel_transfer(files: State<'_, Files>, id: String) {
    if let Some(signal) = lock(&files.running).get(&id) {
        signal.notify_one();
    }
}

// ---------------------------------------------------------------- Downloads

#[derive(Serialize)]
pub struct Saved {
    name: String,
    /// Pfad, auf Android die Adresse in der Medienablage
    path: String,
}

/// Speichert eine Datei von Discords Medienservern im Ordner „Downloads“.
#[tauri::command]
pub async fn download(
    app: AppHandle,
    state: State<'_, AppState>,
    files: State<'_, Files>,
    id: String,
    url: String,
    name: Option<String>,
) -> CmdResult<Saved> {
    let name = safe_name(name.as_deref().filter(|n| !n.trim().is_empty()).unwrap_or(&name_in_url(&url)));
    let work = async {
        let mut target = target::open(&app, &name).await?;
        let throttle = Throttle::new();
        let mut received = 0u64;
        let result = state
            .http
            .download(&url, |chunk, total| {
                target.file().write_all(chunk).map_err(|e| Error::Other(trf("core.error.saveFile", &[("detail", &e)])))?;
                received += chunk.len() as u64;
                if throttle.pass(false) {
                    emit(&app, "rf:download", json!({ "id": id, "received": received, "total": total }));
                }
                Ok(())
            })
            .await;
        match result {
            Ok(_) => target.finish().await,
            Err(e) => Err(e.to_string()),
        }
    };
    let saved = files.cancellable(&id, work).await?;
    files.remember(&saved);
    Ok(saved)
}

/// Speichert einen Text aus der Oberfläche (ein Design) im Ordner „Downloads“.
#[tauri::command]
pub async fn save_text(app: AppHandle, files: State<'_, Files>, name: String, text: String) -> CmdResult<Saved> {
    if text.len() > TEXT_MAX {
        return Err(tr("core.error.badInput"));
    }
    let mut target = target::open(&app, &safe_name(&name)).await?;
    target.file().write_all(text.as_bytes()).map_err(|e| trf("core.error.saveFile", &[("detail", &e)]))?;
    let saved = target.finish().await?;
    files.remember(&saved);
    Ok(saved)
}

/// Zeigt eine gerade gespeicherte Datei im Dateimanager (Android: öffnet sie).
#[tauri::command]
pub async fn show_download(app: AppHandle, files: State<'_, Files>, path: String) -> CmdResult<()> {
    if !lock(&files.saved).contains(&path) {
        return Err(tr("core.error.badInput"));
    }
    target::show(&app, path).await
}

/// Ton oder Video als Ganzes, wo die WebView es nicht selbst laden kann.
#[tauri::command]
pub async fn fetch_media(state: State<'_, AppState>, url: String) -> CmdResult<tauri::ipc::Response> {
    let mut body = Vec::new();
    state
        .http
        .download(&url, |chunk, total| {
            if body.len() + chunk.len() > PLAY_MAX || total.is_some_and(|t| t > PLAY_MAX as u64) {
                return Err(Error::Invalid(tr("core.error.mediaTooLarge")));
            }
            body.extend_from_slice(chunk);
            Ok(())
        })
        .await
        .map_err(|e| e.to_string())?;
    Ok(tauri::ipc::Response::new(body))
}

/// Letztes Pfadstück einer Adresse.
fn name_in_url(url: &str) -> String {
    let path = url.split(['?', '#']).next().unwrap_or_default();
    crate::web_login::percent_decode(path.rsplit('/').next().unwrap_or_default())
}

/// Dateiname, der auf jedem System gilt und nichts vortäuscht: keine Pfade, keine
/// Steuer- und Richtungszeichen (`exe.gnp`-Trick), nicht versteckt.
fn safe_name(raw: &str) -> String {
    let clean: String = raw
        .chars()
        .filter(|c| !matches!(c, '\u{200b}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}'))
        .map(|c| if c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') { '_' } else { c })
        .collect();
    let clean = clean.trim().trim_end_matches(['.', ' ']);
    let (stem, ext) = split_name(clean);
    let ext: String = ext.chars().take(20).collect();
    let mut stem = stem.to_string();
    while stem.len() + ext.len() > 180 {
        stem.pop();
    }
    if stem.is_empty() || stem.starts_with('.') {
        stem.insert(0, '_');
    }
    let device = stem.split('.').next().unwrap_or_default().trim().to_ascii_uppercase();
    let numbered = device.len() == 4 && matches!(device.get(..3), Some("COM" | "LPT")) && device.ends_with(|c: char| c.is_ascii_digit());
    if numbered || matches!(device.as_str(), "CON" | "PRN" | "AUX" | "NUL") {
        stem.insert(0, '_');
    }
    format!("{stem}{ext}")
}

/// Name und Endung (mit Punkt).
fn split_name(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(i) if i > 0 => name.split_at(i),
        _ => (name, ""),
    }
}

/// Legt eine neue Datei an, bei Bedarf als „name (1).ext“.
#[cfg_attr(target_os = "android", allow(dead_code))]
fn create_unique(dir: &std::path::Path, name: &str) -> io::Result<(File, std::path::PathBuf)> {
    let (stem, ext) = split_name(name);
    for n in 0..1000 {
        let path = dir.join(if n == 0 { name.to_string() } else { format!("{stem} ({n}){ext}") });
        match fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(f) => return Ok((f, path)),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::from(io::ErrorKind::AlreadyExists))
}

#[cfg(not(target_os = "android"))]
mod target {
    use std::path::PathBuf;

    use tauri::Manager;

    use super::*;

    /// Datei im Download-Ordner; verschwindet wieder, wenn sie nicht fertig wird.
    pub struct Target {
        file: File,
        path: PathBuf,
        done: bool,
    }

    pub async fn open(app: &AppHandle, name: &str) -> CmdResult<Target> {
        let dir = app.path().download_dir().or_else(|_| app.path().home_dir()).map_err(|e| e.to_string())?;
        let fail = |e: io::Error| trf("core.error.saveFile", &[("detail", &e)]);
        fs::create_dir_all(&dir).map_err(fail)?;
        let (file, path) = create_unique(&dir, name).map_err(fail)?;
        Ok(Target { file, path, done: false })
    }

    impl Target {
        pub fn file(&mut self) -> &mut File {
            &mut self.file
        }

        pub async fn finish(mut self) -> CmdResult<Saved> {
            self.done = true;
            // Windows: aus dem Internet geladen – so warnt es vor Programmen
            #[cfg(target_os = "windows")]
            {
                let mut mark = self.path.clone().into_os_string();
                mark.push(":Zone.Identifier");
                let _ = fs::write(mark, "[ZoneTransfer]\r\nZoneId=3\r\n");
            }
            let name = self.path.file_name().unwrap_or_default().to_string_lossy().into_owned();
            Ok(Saved { name, path: self.path.to_string_lossy().into_owned() })
        }
    }

    impl Drop for Target {
        fn drop(&mut self) {
            if !self.done {
                let _ = fs::remove_file(&self.path);
            }
        }
    }

    pub async fn show(_app: &AppHandle, path: String) -> CmdResult<()> {
        tauri::async_runtime::spawn_blocking(move || tauri_plugin_opener::reveal_item_in_dir(path))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())
    }
}

#[cfg(target_os = "android")]
mod target {
    use std::os::fd::FromRawFd;

    use jni::objects::JString;
    use tauri::Manager;

    use super::*;
    use crate::android::call_activity;

    /// Datei in Androids Medienablage: Kotlin legt sie an, Rust füllt sie.
    pub struct Target {
        app: AppHandle,
        file: File,
        uri: String,
        done: bool,
    }

    /// Ruft `name(text, …) → String` der MainActivity auf.
    async fn call(app: &AppHandle, name: &'static str, args: Vec<String>) -> CmdResult<String> {
        let window = app.get_webview_window("main").ok_or_else(|| tr("core.error.badInput"))?;
        let text = call_activity(&window, move |env, activity| {
            let texts = args.iter().map(|a| env.new_string(a)).collect::<Result<Vec<_>, _>>()?;
            let values: Vec<_> = texts.iter().map(Into::into).collect();
            let signature = format!("({})Ljava/lang/String;", "Ljava/lang/String;".repeat(texts.len()));
            let value = env.call_method(activity, name, signature, &values)?.l()?;
            if value.is_null() {
                return Ok(None);
            }
            Ok(Some(String::from(env.get_string(&JString::from(value))?)))
        })
        .await?;
        text.ok_or_else(|| trf("core.error.saveFile", &[("detail", &"Android")]))
    }

    pub async fn open(app: &AppHandle, name: &str) -> CmdResult<Target> {
        // Antwort: „Dateinummer Adresse“
        let answer = call(app, "createDownload", vec![name.to_string()]).await?;
        let (fd, uri) = answer.split_once(' ').ok_or_else(|| tr("core.error.badInput"))?;
        let fd: i32 = fd.parse().map_err(|_| tr("core.error.badInput"))?;
        // SAFETY: Kotlin hat die Dateinummer mit detachFd() ganz an uns abgegeben.
        let file = unsafe { File::from_raw_fd(fd) };
        Ok(Target { app: app.clone(), file, uri: uri.to_string(), done: false })
    }

    impl Target {
        pub fn file(&mut self) -> &mut File {
            &mut self.file
        }

        pub async fn finish(mut self) -> CmdResult<Saved> {
            let _ = self.file.flush();
            self.done = true;
            let name = call(&self.app, "finishDownload", vec![self.uri.clone()]).await?;
            Ok(Saved { name, path: self.uri.clone() })
        }
    }

    impl Drop for Target {
        fn drop(&mut self) {
            if !self.done {
                let (app, uri) = (self.app.clone(), std::mem::take(&mut self.uri));
                tauri::async_runtime::spawn(async move {
                    let _ = call(&app, "discardDownload", vec![uri]).await;
                });
            }
        }
    }

    pub async fn show(app: &AppHandle, path: String) -> CmdResult<()> {
        call(app, "openDownload", vec![path]).await.map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn big_files_move_to_disk() {
        let dir = std::env::temp_dir();
        let mut small = Staged::Memory(vec![1; 10]);
        small.append(&[2; 5], &dir).unwrap();
        assert!(matches!(&small, Staged::Memory(d) if d.len() == 15));
        let mut big = Staged::Memory(vec![1; MEMORY_MAX - 1]);
        big.append(&[2; 3], &dir).unwrap();
        big.append(&[3; 2], &dir).unwrap();
        assert!(matches!(big, Staged::Disk(_, len) if len == MEMORY_MAX + 4));
        let data = big.into_bytes().unwrap();
        assert_eq!((data.len(), data[MEMORY_MAX - 2], &data[MEMORY_MAX - 1..]), (MEMORY_MAX + 4, 1, &[2, 2, 2, 3, 3][..]));
    }

    #[test]
    fn names_are_harmless() {
        for (raw, clean) in [
            ("bild.png", "bild.png"),
            ("../../.bashrc", "_.._.._.bashrc"),
            (".profile", "_.profile"),
            ("a/b\\c:d.txt", "a_b_c_d.txt"),
            ("rechnung\u{202e}gnp.exe", "rechnunggnp.exe"),
            ("NUL.txt", "_NUL.txt"),
            ("com1", "_com1"),
            // vier Bytes lang, aber mit Umlaut an der Schnittstelle
            ("grü.png", "grü.png"),
            ("🦀.png", "🦀.png"),
            ("Kommentar.txt", "Kommentar.txt"),
            ("ende. . ", "ende"),
            ("", "_"),
            ("zeile\nzwei.pdf", "zeile_zwei.pdf"),
        ] {
            assert_eq!(safe_name(raw), clean, "{raw:?}");
        }
        let long = safe_name(&format!("{}.tar.gz", "ä".repeat(400)));
        assert!(long.len() <= 180 && long.ends_with(".gz"), "{long}");
        assert_eq!(name_in_url("https://cdn.discordapp.com/attachments/1/2/mein%20bild.png?ex=1"), "mein bild.png");
    }

    #[test]
    fn any_name_is_safe() {
        let parts = ["", ".", "..", "/", "\\", ":", "%", "%4", "%ff", "%2F", "?", "#", " ", "\0", "\n", "a", "ä", "é", "🦀", "\u{202e}", "\u{feff}", "con", "COM", "lpt", "1", "x".repeat(200).as_str()].map(str::to_string);
        let mut rng = fastrand::Rng::with_seed(1);
        for _ in 0..40_000 {
            let raw: String = (0..rng.usize(0..7)).map(|_| parts[rng.usize(..parts.len())].as_str()).collect();
            for name in [safe_name(&raw), safe_name(&name_in_url(&raw))] {
                assert!((1..=200).contains(&name.len()) && !name.starts_with('.') && name.trim() != "", "{raw:?} → {name:?}");
                assert!(!name.contains(['/', '\\', ':', '\0', '\n', '\u{202e}']), "{raw:?} → {name:?}");
            }
        }
    }

    #[test]
    fn existing_files_stay() {
        let dir = std::env::temp_dir().join(format!("rostfrei-test-{:x}", fastrand::u64(..)));
        fs::create_dir_all(&dir).unwrap();
        let names: Vec<String> = (0..3)
            .map(|_| create_unique(&dir, "a.png").unwrap().1.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, ["a.png", "a (1).png", "a (2).png"]);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn progress_is_throttled() {
        let t = Throttle::new();
        assert!(t.pass(false));
        assert!(!t.pass(false) && t.pass(true));
    }

    #[test]
    fn transfers_can_be_cancelled() {
        let files = Files::default();
        tauri::async_runtime::block_on(async {
            assert_eq!(files.cancellable("a", async { Ok(1) }).await, Ok(1));
            assert!(lock(&files.running).is_empty());
            let work = files.cancellable("b", std::future::pending::<CmdResult<()>>());
            let stop = async {
                tokio::task::yield_now().await;
                files.reset();
            };
            assert_eq!(tokio::join!(work, stop).0, Err(CANCELLED.to_string()));
        });
    }

    #[test]
    fn staged_files_are_taken_once() {
        let files = Files::default();
        lock(&files.staged).insert("x".into(), Staged::Memory(vec![1, 2, 3]));
        let arg = |v: serde_json::Value| serde_json::from_value::<FileArg>(v).unwrap();
        let args = || vec![arg(json!({"name": "a/b.bin", "mime": "", "upload": "x"})), arg(json!({"name": "", "mime": "", "data": "AQI="}))];
        let got = take(&files, args()).unwrap();
        assert_eq!((got[0].name.as_str(), &got[0].data[..]), ("ab.bin", &[1u8, 2, 3][..]));
        assert_eq!((got[1].name.as_str(), &got[1].data[..]), ("datei", &[1u8, 2][..]));
        assert!(take(&files, args()).is_err());
    }
}
