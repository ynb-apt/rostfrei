//! Rostfrei als AppImage: Es bringt eigene, meist ältere Bibliotheken mit. Die
//! Programme des Systems dürfen davon nichts abbekommen – sonst startet zum
//! Beispiel der Browser nicht, wenn man einen Link öffnet.

use std::ffi::{OsStr, OsString};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::{env, thread};

/// Gilt nur für Rostfrei selbst, auch wenn kein Pfad darin steht.
const OWN: [&str; 7] = ["APPDIR", "APPIMAGE", "ARGV0", "OWD", "GTK_THEME", "GST_REGISTRY", "GST_REGISTRY_REUSE_PLUGIN_SCANNER"];

/// Ordner, in dem das AppImage gerade eingehängt ist.
fn mounted() -> Option<PathBuf> {
    let dir = PathBuf::from(env::var_os("APPDIR")?);
    let real = dir.canonicalize().ok()?;
    (dir.is_absolute() && env::current_exe().ok()?.starts_with(real)).then_some(dir)
}

/// Vor allem anderen aufrufen. Das AppImage merkt sich seine Bausteine für Ton und
/// Video getrennt vom System; sonst sucht mal das eine, mal das andere alles neu zusammen.
/// Es selbst muss das bei jedem Start, weil sein Ordner jedes Mal anders heißt.
pub fn prepare() {
    let home = || Some(env::home_dir()?.join(".cache"));
    let cache = env::var_os("XDG_CACHE_HOME").map(PathBuf::from).filter(|p| p.is_absolute()).or_else(home);
    if let (Some(_), Some(cache)) = (mounted(), cache) {
        env::set_var("GST_REGISTRY", cache.join("dev.rostfrei.client/gstreamer.bin"));
        // Das AppImage will ein eigenes Hilfsprogramm je Baustein: 0,7 Sekunden statt 0,07
        env::remove_var("GST_REGISTRY_REUSE_PLUGIN_SCANNER");
    }
}

/// Öffnet eine Adresse mit dem Browser des Systems. `false`: Das ist kein AppImage
/// oder ging nicht.
pub fn open(url: &str) -> bool {
    let Some(dir) = mounted() else { return false };
    let mut command = Command::new("xdg-open");
    command.arg(url).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    // Rostfrei selbst läuft im Ordner des AppImage; dort hielte der Browser ihn fest
    command.current_dir(env::home_dir().filter(|home| home.is_dir()).unwrap_or_else(|| "/".into()));
    for (name, value) in env::vars_os() {
        match outside(&dir, &name, &value) {
            Some(clean) if clean == value => {}
            Some(clean) => {
                command.env(name, clean);
            }
            None => {
                command.env_remove(name);
            }
        }
    }
    match command.spawn() {
        Ok(mut child) => {
            thread::spawn(move || child.wait());
            true
        }
        Err(e) => {
            log::warn!("xdg-open: {e}");
            false
        }
    }
}

/// Wert einer Umgebungsvariable ohne die Pfade des AppImage; `None`, wenn nichts
/// übrig bleibt.
fn outside(dir: &Path, name: &OsStr, value: &OsStr) -> Option<OsString> {
    if OWN.iter().any(|own| name == *own) {
        return None;
    }
    let dir = dir.as_os_str().as_bytes();
    if !value.as_bytes().windows(dir.len()).any(|part| part == dir) {
        return Some(value.into());
    }
    let rest: Vec<&[u8]> = value.as_bytes().split(|b| *b == b':').filter(|p| !p.is_empty() && !p.starts_with(dir)).collect();
    (!rest.is_empty()).then(|| OsString::from_vec(rest.join(&b':')))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn other_programs_get_a_clean_environment() {
        let dir = Path::new("/tmp/.mount_RostfrAbCdEf");
        let clean = |name: &str, value: &str| outside(dir, name.as_ref(), value.as_ref()).map(|v| v.into_string().unwrap());
        assert_eq!(clean("LD_LIBRARY_PATH", "/tmp/.mount_RostfrAbCdEf/usr/lib/:/tmp/.mount_RostfrAbCdEf/lib/:"), None);
        assert_eq!(clean("PYTHONHOME", "/tmp/.mount_RostfrAbCdEf/usr/"), None);
        assert_eq!(clean("PATH", "/tmp/.mount_RostfrAbCdEf/usr/bin/:/usr/local/bin:/usr/bin").as_deref(), Some("/usr/local/bin:/usr/bin"));
        assert_eq!(clean("GTK_THEME", "Adwaita:dark"), None);
        // Alles andere bleibt, wie es ist
        for value in ["de_DE.UTF-8", "unix:path=/run/user/1000/bus", "", ":0"] {
            assert_eq!(clean("SONST", value).as_deref(), Some(value));
        }
    }
}
