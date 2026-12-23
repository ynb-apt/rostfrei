//! Sprachpakete: welche es gibt, welche geladen sind, und das Auspacken.
//!
//! Die Liste (`packs.json`) schreibt `tools/translation-packs.mjs`. Ein Paket übersetzt in eine
//! Richtung, und immer ist Englisch dabei: Von Französisch nach Deutsch braucht es zwei.

use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

/// Datei in einem Paket: Art, Größe gepackt und ausgepackt, SHA-256 der gepackten Datei
type Part = (&'static str, u64, u64, &'static str);

/// Hierhin wird geladen und ausgepackt, bis alles beisammen ist.
const UNFINISHED: &str = ".neu";
const ARCHIVE: &str = "paket.zst";
/// Mozillas Liste naheliegender Wörter steckt in jedem Paket, bleibt aber ungenutzt: Sie spart etwas
/// Rechenzeit und verdirbt dafür kurze Sätze („What time is it?“ → „Wie lange ist es?“).
const UNUSED: &str = "lex";

static PACKS: LazyLock<BTreeMap<&'static str, Vec<Part>>> =
    LazyLock::new(|| serde_json::from_str(include_str!("packs.json")).expect("packs.json ist gültig"));

/// Kennungen aller Sprachen, zwischen denen übersetzt werden kann
pub fn languages() -> impl Iterator<Item = &'static str> {
    static CODES: LazyLock<BTreeSet<&'static str>> = LazyLock::new(|| PACKS.keys().filter_map(|n| n.strip_suffix("-en")).chain(["en"]).collect());
    CODES.iter().copied()
}

/// Pakete für eine Richtung, in der Reihenfolge der Übersetzung
pub fn route(from: &str, to: &str) -> Vec<&'static str> {
    let pack = |from: &str, to: &str| find(&format!("{from}-{to}"));
    match (from, to) {
        _ if from == to => Vec::new(),
        ("en", _) | (_, "en") => pack(from, to).into_iter().collect(),
        _ => match (pack(from, "en"), pack("en", to)) {
            (Some(a), Some(b)) => vec![a, b],
            _ => Vec::new(),
        },
    }
}

/// Der Name aus der Liste; `None`, wenn es das Paket nicht gibt
pub fn find(name: &str) -> Option<&'static str> {
    PACKS.get_key_value(name).map(|(name, _)| *name)
}

/// Was von einem Paket auf die Festplatte kommt
fn needed(name: &str) -> impl Iterator<Item = &'static Part> {
    PACKS.get(name).into_iter().flatten().filter(|(kind, ..)| *kind != UNUSED)
}

/// Größe beim Laden (Bytes)
pub fn download_size(name: &str) -> u64 {
    PACKS.get(name).into_iter().flatten().map(|(_, packed, ..)| packed).sum()
}

/// Größe auf der Festplatte (Bytes)
pub fn disk_size(name: &str) -> u64 {
    needed(name).map(|(_, _, size, _)| size).sum()
}

/// Vollständig geladen? Es zählt auch die Größe: Ein abgeschnittenes Modell brächte das Programm zum Absturz.
pub fn installed(dir: &Path, name: &str) -> bool {
    find(name).is_some() && needed(name).all(|(kind, _, size, _)| fs::metadata(dir.join(name).join(kind)).is_ok_and(|m| m.is_file() && m.len() == *size))
}

pub fn all_installed(dir: &Path) -> Vec<&'static str> {
    // Gibt es den Ordner nicht, braucht es keine 114 Nachfragen.
    if !dir.is_dir() {
        return Vec::new();
    }
    PACKS.keys().copied().filter(|name| installed(dir, name)).collect()
}

/// Platz für einen neuen Download; Reste eines früheren verschwinden.
pub fn start(dir: &Path, name: &str) -> io::Result<(File, Unfinished)> {
    let folder = dir.join(format!("{UNFINISHED}-{name}"));
    if folder.exists() {
        fs::remove_dir_all(&folder)?;
    }
    fs::create_dir_all(&folder)?;
    let unfinished = Unfinished(folder);
    Ok((File::create(unfinished.archive())?, unfinished))
}

/// Ordner eines angefangenen Pakets. Wird er nicht fertig, verschwindet er wieder.
pub struct Unfinished(PathBuf);

impl Unfinished {
    fn archive(&self) -> PathBuf {
        self.0.join(ARCHIVE)
    }

    /// Prüft die geladene Datei, packt sie aus und legt das Paket an seinen Platz.
    pub fn install(self, dir: &Path, name: &str) -> io::Result<()> {
        let parts = PACKS.get(name).ok_or(io::ErrorKind::NotFound)?;
        self.unpack(parts)?;
        let place = dir.join(name);
        if place.exists() {
            fs::remove_dir_all(&place)?;
        }
        fs::rename(&self.0, &place)
    }

    fn unpack(&self, parts: &[Part]) -> io::Result<()> {
        let mut archive = File::open(self.archive())?;
        for (kind, packed, size, hash) in parts {
            let mut data = Vec::with_capacity(*packed as usize);
            (&mut archive).take(*packed).read_to_end(&mut data)?;
            // Erst prüfen, dann auspacken: So bekommt der Entpacker nie Unbekanntes zu sehen.
            if hex(ring::digest::digest(&ring::digest::SHA256, &data).as_ref()) != *hash {
                return Err(io::Error::from(io::ErrorKind::InvalidData));
            }
            if *kind == UNUSED {
                continue;
            }
            let mut decoder = ruzstd::decoding::StreamingDecoder::new(data.as_slice()).map_err(io::Error::other)?;
            let mut file = File::create(self.0.join(kind))?;
            if io::copy(&mut (&mut decoder).take(size + 1), &mut file)? != *size {
                return Err(io::Error::from(io::ErrorKind::InvalidData));
            }
            file.flush()?;
        }
        fs::remove_file(self.archive())
    }
}

impl Drop for Unfinished {
    fn drop(&mut self) {
        // Nach dem Umbenennen gibt es ihn nicht mehr
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub fn remove(dir: &Path, name: &str) -> io::Result<()> {
    let Some(name) = find(name) else { return Ok(()) };
    match fs::remove_dir_all(dir.join(name)) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_list_is_complete() {
        assert_eq!(PACKS.len(), 2 * (languages().count() - 1), "jede Sprache in beide Richtungen");
        for (name, parts) in PACKS.iter() {
            assert!(name.starts_with("en-") || name.ends_with("-en"), "{name}");
            let kinds: Vec<_> = parts.iter().map(|p| p.0).collect();
            assert!(kinds == ["model", "vocab", "lex"] || kinds == ["model", "srcvocab", "trgvocab", "lex"], "{name}: {kinds:?}");
            assert!(parts.iter().all(|(_, packed, size, hash)| *packed > 0 && packed < size && hash.len() == 64), "{name}");
            assert!((10_000_000..60_000_000).contains(&download_size(name)), "{name}");
        }
        assert_eq!(route("de", "en"), ["de-en"]);
        assert_eq!(route("fr", "zh-Hans"), ["fr-en", "en-zh-Hans"]);
        assert!(route("de", "de").is_empty() && route("de", "xx").is_empty() && route("../..", "en").is_empty());
    }

    #[test]
    fn packs_are_checked_before_they_are_used() {
        // Drei Wörter als zstd ohne Kompression, wie Mozillas Dateien hintereinander
        fn frame(text: &[u8]) -> Vec<u8> {
            let mut out = vec![0x28, 0xB5, 0x2F, 0xFD, 0x20, text.len() as u8];
            out.extend_from_slice(&(((text.len() as u32) << 3) | 1).to_le_bytes()[..3]);
            out.extend_from_slice(text);
            out
        }
        let leak = |data: &[u8]| -> &'static str { Box::leak(hex(ring::digest::digest(&ring::digest::SHA256, data).as_ref()).into_boxed_str()) };
        let (a, b, c) = (frame(b"Hallo"), frame(b"Welt!"), frame(b"Liste"));
        let parts: Vec<Part> = vec![("model", a.len() as u64, 5, leak(&a)), ("vocab", b.len() as u64, 5, leak(&b)), ("lex", c.len() as u64, 5, leak(&c))];
        let root = tempfile::tempdir().unwrap();

        let (mut file, unfinished) = start(root.path(), "de-en").unwrap();
        file.write_all(&[a.clone(), b.clone(), c.clone()].concat()).unwrap();
        unfinished.unpack(&parts).unwrap();
        assert_eq!(fs::read(unfinished.0.join("model")).unwrap(), b"Hallo");
        assert_eq!(fs::read(unfinished.0.join("vocab")).unwrap(), b"Welt!");
        assert_eq!(fs::read_dir(&unfinished.0).unwrap().count(), 2, "weder Archiv noch Wortliste bleiben");
        let folder = unfinished.0.clone();
        drop(unfinished);
        assert!(!folder.exists(), "Angefangenes bleibt nicht liegen");

        // Ein Byte verändert, abgeschnitten, andere Größe als angekündigt
        let mut broken = [a.clone(), b.clone(), c.clone()].concat();
        *broken.last_mut().unwrap() ^= 1;
        for (data, parts) in [
            (broken, parts.clone()),
            (a.clone(), parts.clone()),
            (a.clone(), vec![("model", a.len() as u64, 4, leak(&a))]),
            (a.clone(), vec![("model", a.len() as u64, 6, leak(&a))]),
        ] {
            let (mut file, unfinished) = start(root.path(), "de-en").unwrap();
            file.write_all(&data).unwrap();
            assert!(unfinished.unpack(&parts).is_err());
        }
        assert!(!installed(root.path(), "de-en"));
        assert!(all_installed(root.path()).is_empty());
        remove(root.path(), "de-en").unwrap();
        remove(root.path(), "../de-en").unwrap();
    }

    #[test]
    fn a_pack_is_complete_without_the_word_list() {
        let root = tempfile::tempdir().unwrap();
        let folder = root.path().join("de-en");
        fs::create_dir(&folder).unwrap();
        for (kind, _, size, _) in needed("de-en") {
            assert!(!installed(root.path(), "de-en"), "{kind} fehlt noch");
            File::create(folder.join(kind)).unwrap().set_len(*size).unwrap();
        }
        assert!(installed(root.path(), "de-en") && !installed(root.path(), "xx-en"));
        assert_eq!(all_installed(root.path()), ["de-en"]);
        let on_disk: u64 = fs::read_dir(&folder).unwrap().map(|f| f.unwrap().metadata().unwrap().len()).sum();
        assert_eq!(disk_size("de-en"), on_disk);
        assert_eq!(disk_size("xx-en"), 0);
    }
}
