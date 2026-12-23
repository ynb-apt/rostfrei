//! „Teilen“ aus anderen Apps (Android). Kotlin (`Shared.kt`) hat das Geteilte schon in den
//! Zwischenspeicher der App kopiert; die Oberfläche holt es hier ab, wenn ein Chat gewählt ist.

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{State, WebviewWindow};

use crate::state::lock;

/// So viel gibt es je Aufruf: Ein ganzes Video auf einmal wäre zu viel für die WebView.
const PART: u64 = 4 * 1024 * 1024;

/// Kopien der geteilten Dateien, in der Reihenfolge von [`Bundle::files`]
#[derive(Default)]
pub struct Shared(Mutex<Vec<Option<PathBuf>>>);

/// Was Kotlin liefert
#[derive(Deserialize)]
struct Arrived {
    text: String,
    files: Vec<ArrivedFile>,
}

#[derive(Deserialize)]
struct ArrivedFile {
    name: String,
    mime: String,
    size: u64,
    /// Fehlt, wenn die Datei nicht zu lesen war oder es zu viele waren
    path: Option<PathBuf>,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Bundle {
    text: String,
    files: Vec<Item>,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Item {
    name: String,
    mime: String,
    size: u64,
    readable: bool,
}

fn unpack(json: &str) -> Option<(Bundle, Vec<Option<PathBuf>>)> {
    let arrived: Arrived = serde_json::from_str(json).ok()?;
    let mut paths = Vec::new();
    let files = arrived.files.into_iter().map(|f| {
        let item = Item { name: f.name, mime: f.mime, size: f.size, readable: f.path.is_some() };
        paths.push(f.path);
        item
    });
    Some((Bundle { files: files.collect(), text: arrived.text }, paths))
}

fn part(path: &Path, at: u64) -> io::Result<Vec<u8>> {
    let mut file = File::open(path)?;
    file.seek(SeekFrom::Start(at))?;
    let mut data = Vec::new();
    file.take(PART).read_to_end(&mut data)?;
    Ok(data)
}

/// Text und Dateien, die eine andere App geteilt hat; `None`, wenn nichts wartet.
#[tauri::command]
pub async fn take_shared(window: WebviewWindow, shared: State<'_, Shared>) -> Result<Option<Bundle>, String> {
    let Some((bundle, paths)) = unpack(&waiting(&window).await?) else { return Ok(None) };
    *lock(&shared.0) = paths;
    Ok(Some(bundle))
}

#[cfg(target_os = "android")]
async fn waiting(window: &WebviewWindow) -> Result<String, String> {
    crate::android::call_activity(window, |env, activity| {
        let json = env.call_method(activity, "takeShared", "()Ljava/lang/String;", &[])?.l()?;
        Ok(String::from(env.get_string(&json.into())?))
    })
    .await
}

/// Unter Linux und Windows gibt es kein „Teilen“; die Oberfläche fragt dort auch nicht.
#[cfg(desktop)]
async fn waiting(_: &WebviewWindow) -> Result<String, String> {
    Ok(String::new())
}

/// Inhalt einer geteilten Datei ab `at`, in Stücken
#[tauri::command]
pub async fn read_shared(shared: State<'_, Shared>, file: usize, at: u64) -> Result<tauri::ipc::Response, String> {
    let path = lock(&shared.0).get(file).cloned().flatten().ok_or_else(|| rostfrei_core::i18n::tr("core.error.badInput"))?;
    let read = tauri::async_runtime::spawn_blocking(move || part(&path, at));
    let data = read.await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
    Ok(tauri::ipc::Response::new(data))
}

/// Die Oberfläche hat alles übernommen oder jemand hat abgebrochen: Kopien löschen.
#[tauri::command]
pub async fn drop_shared(shared: State<'_, Shared>) -> Result<(), String> {
    for path in std::mem::take(&mut *lock(&shared.0)).into_iter().flatten() {
        let _ = std::fs::remove_file(path);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn list_from_kotlin() {
        let json = r#"{"text":"Schau mal 🦀","files":[{"name":"Bild.jpg","mime":"image/jpeg","size":3,"path":"/tmp/0"},{"name":"","mime":"","size":0}]}"#;
        let (bundle, paths) = unpack(json).unwrap();
        assert_eq!(bundle.text, "Schau mal 🦀");
        assert_eq!(bundle.files[0], Item { name: "Bild.jpg".into(), mime: "image/jpeg".into(), size: 3, readable: true });
        assert!(!bundle.files[1].readable);
        assert_eq!(paths, [Some(PathBuf::from("/tmp/0")), None]);
        assert!(unpack("").is_none(), "nichts geteilt");
    }

    #[test]
    fn files_come_in_parts() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("0");
        let data: Vec<u8> = (0..PART as usize + 10).map(|i| i as u8).collect();
        std::fs::write(&path, &data).unwrap();
        let first = part(&path, 0).unwrap();
        assert_eq!(first.len() as u64, PART);
        assert_eq!([first, part(&path, PART).unwrap()].concat(), data);
        assert!(part(&path, data.len() as u64).unwrap().is_empty());
        assert!(part(&dir.path().join("1"), 0).is_err());
    }
}
