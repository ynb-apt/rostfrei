//! Lokale Speicherung von Sitzung und Einstellungen.
//!
//! Der Token liegt im privaten App-Datenordner (Linux: Rechte 0600,
//! Android: App-Sandbox). Er verlässt das Gerät nur in Anfragen an Discord.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use rostfrei_core::ClientInfo;

use crate::state::{Settings, TokenOrigin};

#[derive(Serialize, Deserialize)]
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

pub fn load_session(app: &AppHandle) -> Option<StoredSession> {
    let raw = fs::read(data_file(app, "session.json")?).ok()?;
    serde_json::from_slice(&raw).ok()
}

pub fn save_session(app: &AppHandle, session: &StoredSession) -> io::Result<()> {
    let path = data_file(app, "session.json").ok_or_else(|| io::Error::other(rostfrei_core::i18n::tr("core.storage.noDataDir")))?;
    write_private(&path, &serde_json::to_vec(session)?)
}

pub fn clear_session(app: &AppHandle) {
    if let Some(path) = data_file(app, "session.json") {
        let _ = fs::remove_file(path);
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
