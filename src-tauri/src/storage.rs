//! Lokale Speicherung von Sitzung und Einstellungen.
//!
//! Der Token liegt im privaten App-Datenordner (Linux: Rechte 0600,
//! Android: App-Sandbox). Er verlässt das Gerät nur in Anfragen an Discord.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use rostfrei_core::ClientInfo;

use crate::state::{Settings, TokenOrigin};

#[derive(Clone, Serialize, Deserialize)]
pub struct StoredSession {
    pub token: String,
    pub origin: TokenOrigin,
    /// Kennung, mit der die Sitzung begann (fehlt bei Sitzungen bis 0.3.0).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client: Option<ClientInfo>,
}

fn data_file(app: &AppHandle, name: &str) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join(name))
}

fn config_file(app: &AppHandle, name: &str) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join(name))
}

/// Liest eine JSON-Datei aus dem privaten Datenordner.
pub fn load_private<T: DeserializeOwned>(app: &AppHandle, name: &str) -> Option<T> {
    let raw = fs::read(data_file(app, name)?).ok()?;
    serde_json::from_slice(&raw).map_err(|e| log::error!("{name} ist nicht lesbar: {e}")).ok()
}

pub fn save_private<T: Serialize>(app: &AppHandle, name: &str, value: &T) -> io::Result<()> {
    let path = data_file(app, name).ok_or_else(|| io::Error::other(rostfrei_core::i18n::tr("core.storage.noDataDir")))?;
    write_private(&path, &serde_json::to_vec(value)?)
}

pub fn remove(app: &AppHandle, name: &str) -> io::Result<()> {
    match data_file(app, name).map(fs::remove_file) {
        Some(Err(e)) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

const SESSION: &str = "session.json";

pub fn load_session(app: &AppHandle) -> Option<StoredSession> {
    load_private(app, SESSION)
}

pub fn save_session(app: &AppHandle, session: &StoredSession) -> io::Result<()> {
    save_private(app, SESSION, session)
}

pub fn clear_session(app: &AppHandle) {
    if let Err(e) = remove(app, SESSION) {
        log::warn!("Sitzung nicht gelöscht: {e}");
    }
}

pub fn load_settings(app: &AppHandle) -> Settings {
    config_file(app, "settings.json")
        .and_then(|p| fs::read(p).ok())
        .and_then(|raw| serde_json::from_slice::<Settings>(&raw).ok())
        .unwrap_or_default()
        .migrate()
}

pub fn save_settings(app: &AppHandle, settings: &Settings) -> io::Result<()> {
    let path = config_file(app, "settings.json").ok_or_else(|| io::Error::other(rostfrei_core::i18n::tr("core.storage.noConfigDir")))?;
    write_private(&path, &serde_json::to_vec_pretty(settings)?)
}

/// Schreibt atomar (temporäre Datei + Umbenennen) mit restriktiven Rechten.
fn write_private(path: &Path, data: &[u8]) -> io::Result<()> {
    let dir = path.parent().ok_or_else(|| io::Error::other(rostfrei_core::i18n::tr("core.storage.badPath")))?;
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    let tmp = path.with_extension("tmp");
    {
        let mut options = fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&tmp)?;
        file.write_all(data)?;
        file.sync_all()?;
    }
    fs::rename(&tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sessions_of_older_versions_stay_readable() {
        // Format bis 0.3.0: ohne Kennung (ausgedachter Token)
        let old: StoredSession = serde_json::from_str(r#"{"token":"abc.def","origin":"web"}"#).unwrap();
        assert_eq!(old.origin, TokenOrigin::Web);
        assert!(old.client.is_none());
        assert!(!serde_json::to_string(&old).unwrap().contains("client"));

        let mut info = ClientInfo::new("de", Some(698_700));
        info.os = "Android".into();
        let new = StoredSession { token: "abc.def".into(), origin: TokenOrigin::Web, client: Some(info.clone()) };
        let back: StoredSession = serde_json::from_str(&serde_json::to_string(&new).unwrap()).unwrap();
        assert_eq!(back.client, Some(info));
    }
}
