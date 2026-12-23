//! Nachrichten übersetzen, auf dem Gerät und mit den Modellen aus Firefox.
//!
//! Übersetzt wird nur auf Klick, und kein Text verlässt dabei das Gerät. Aus dem Netz kommen
//! einmalig die Sprachpakete – und auch die erst, wenn man zustimmt.

mod detect;
mod model;
mod packs;
mod text;

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rostfrei_core::i18n::{tr, trf};
use rostfrei_core::Error;
use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Manager, State};

use crate::events::emit;
use crate::files::{Files, Throttle};
use crate::state::{lock, AppState};

type CmdResult<T> = Result<T, String>;

const FOLDER: &str = "translations";
/// Länger ist keine Nachricht (Nitro: 4000 Zeichen).
const TEXT_MAX: usize = 16_000;
/// Wird so lange nichts übersetzt, gibt Rostfrei den Speicher wieder frei.
const KEEP_LOADED: Duration = Duration::from_secs(180);

#[derive(Default)]
pub struct Translator {
    engines: Arc<Mutex<model::Loaded>>,
    /// Zählt Übersetzungen, um zu merken, wann es ruhig wird
    uses: AtomicU64,
    /// Immer nur ein Download: Brauchen zwei Nachrichten dasselbe Paket, wartet die zweite.
    fetching: tokio::sync::Mutex<()>,
}

#[derive(Debug, Serialize)]
pub struct Pack {
    /// `de-en`
    name: &'static str,
    /// Bytes: auf der Festplatte bzw. beim Laden
    size: u64,
}

#[derive(Debug, Serialize)]
pub struct Languages {
    /// Kennungen aller Sprachen, `en` eingeschlossen
    languages: Vec<&'static str>,
    installed: Vec<Pack>,
}

/// `text` fehlt, wenn die Nachricht schon in der Zielsprache ist (`from` = Zielsprache), wenn
/// Pakete fehlen (`missing`) oder die Sprache nicht zu erraten war (`from` leer).
#[derive(Debug, Default, Serialize)]
pub struct Answer {
    from: Option<&'static str>,
    text: Option<String>,
    missing: Vec<Pack>,
}

fn folder(app: &AppHandle) -> CmdResult<PathBuf> {
    app.path().app_data_dir().map(|d| d.join(FOLDER)).map_err(|e| e.to_string())
}

fn known(code: &str) -> CmdResult<&'static str> {
    packs::languages().find(|l| *l == code).ok_or_else(|| tr("core.error.badInput"))
}

/// Welche Sprachen es gibt und welche Pakete schon geladen sind.
#[tauri::command]
pub async fn translate_languages(app: AppHandle) -> CmdResult<Languages> {
    let installed = packs::all_installed(&folder(&app)?).into_iter().map(|name| Pack { name, size: packs::disk_size(name) }).collect();
    Ok(Languages { languages: packs::languages().collect(), installed })
}

/// Übersetzt den Text einer Nachricht nach `to`. Ohne `from` errät Rostfrei die Sprache; dabei
/// helfen andere Nachrichten derselben Person (`nearby`) und ihre letzte bekannte Sprache (`last`).
#[tauri::command]
pub async fn translate_text(
    app: AppHandle,
    translator: State<'_, Translator>,
    text: String,
    to: String,
    from: Option<String>,
    nearby: Option<String>,
    last: Option<String>,
) -> CmdResult<Answer> {
    let to = known(&to)?;
    let dir = folder(&app)?;
    let text: String = text.chars().take(TEXT_MAX).collect();
    let from = match from {
        Some(code) => Some(known(&code)?),
        None => {
            let installed = packs::all_installed(&dir);
            let sources: Vec<&str> = installed.iter().filter_map(|n| n.strip_suffix("-en")).collect();
            let nearby: String = nearby.unwrap_or_default().chars().take(TEXT_MAX).collect();
            let hints = detect::Hints { to, known: &sources, nearby: &text::words(&nearby), last: last.as_deref() };
            detect::detect(&text::words(&text), &hints)
        }
    };
    let Some(from) = from else { return Ok(Answer::default()) };
    if from == to {
        return Ok(Answer { from: Some(from), ..Answer::default() });
    }
    let route = packs::route(from, to);
    let missing: Vec<Pack> =
        route.iter().filter(|n| !packs::installed(&dir, n)).map(|name| Pack { name, size: packs::download_size(name) }).collect();
    if !missing.is_empty() {
        return Ok(Answer { from: Some(from), missing, ..Answer::default() });
    }

    let engines = translator.engines.clone();
    // Chinesisch und Japanisch schreiben Sätze ohne Leerzeichen hintereinander.
    let spaced = !(to.starts_with("zh") || to == "ja");
    let done = tauri::async_runtime::spawn_blocking(move || {
        let mut loaded = lock(&engines);
        let steps = loaded.prepare(&route, &dir)?;
        Ok::<_, String>(text::translate(&text, spaced, &mut |texts| steps.iter().fold(texts.to_vec(), |t, engine| model::run(engine, &t))))
    });
    let result = done.await.map_err(|e| e.to_string())?;
    let mine = translator.uses.fetch_add(1, Ordering::Relaxed) + 1;
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(KEEP_LOADED).await;
        if app.state::<Translator>().uses.load(Ordering::Relaxed) == mine {
            rest(&app);
        }
    });
    Ok(Answer { from: Some(from), text: Some(result?), ..Answer::default() })
}

/// Lädt Sprachpakete. Fortschritt meldet `rf:packs`, abbrechen lässt es sich mit `cancel_transfer`.
#[tauri::command]
pub async fn fetch_packs(
    app: AppHandle,
    state: State<'_, AppState>,
    files: State<'_, Files>,
    translator: State<'_, Translator>,
    id: String,
    names: Vec<String>,
) -> CmdResult<()> {
    let dir = folder(&app)?;
    let names: Vec<&str> = names.iter().map(|n| packs::find(n)).collect::<Option<_>>().ok_or_else(|| tr("core.error.badInput"))?;
    let total: u64 = names.iter().map(|n| packs::download_size(n)).sum();
    let work = async {
        let _one = translator.fetching.lock().await;
        let throttle = Throttle::new();
        let mut received = 0;
        for name in names {
            if packs::installed(&dir, name) {
                received += packs::download_size(name);
                continue;
            }
            let expected = received + packs::download_size(name);
            let unsaved = |e: std::io::Error| trf("core.error.saveFile", &[("detail", &e)]);
            let (mut file, unfinished) = packs::start(&dir, name).map_err(unsaved)?;
            let sink = |chunk: &[u8]| {
                received += chunk.len() as u64;
                if received > expected {
                    return Err(Error::Other(tr("core.translate.broken")));
                }
                std::io::Write::write_all(&mut file, chunk).map_err(|e| Error::Other(unsaved(e)))?;
                if throttle.pass(received == total) {
                    emit(&app, "rf:packs", json!({ "id": id, "received": received, "total": total }));
                }
                Ok(())
            };
            state.http.language_pack(name, sink).await.map_err(|e| e.to_string())?;
            drop(file);
            let place = dir.clone();
            let installed = tauri::async_runtime::spawn_blocking(move || unfinished.install(&place, name));
            installed.await.map_err(|e| e.to_string())?.map_err(|e| match e.kind() {
                std::io::ErrorKind::InvalidData | std::io::ErrorKind::UnexpectedEof => tr("core.translate.broken"),
                _ => unsaved(e),
            })?;
        }
        Ok(())
    };
    files.cancellable(&id, work).await
}

/// Löscht ein geladenes Sprachpaket.
#[tauri::command]
pub async fn remove_pack(app: AppHandle, translator: State<'_, Translator>, name: String) -> CmdResult<()> {
    let dir = folder(&app)?;
    let engines = translator.engines.clone();
    // Windows löscht nichts, was noch geöffnet ist.
    let removed = tauri::async_runtime::spawn_blocking(move || {
        lock(&engines).drop_one(&name);
        packs::remove(&dir, &name)
    });
    removed.await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())
}

/// Gibt den Speicher der Modelle frei, wenn gerade nichts übersetzt wird.
pub fn rest(app: &AppHandle) {
    if let Ok(mut loaded) = app.state::<Translator>().engines.try_lock() {
        loaded.clear();
    }
}
