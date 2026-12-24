//! Verschlüsselt gespeicherte Anmeldungen. Den Schlüssel dazu verwahrt das System:
//!
//! - Linux: der Schlüsselbund der Arbeitsumgebung (KWallet, GNOME-Schlüsselbund, KeePassXC …)
//! - Windows: verschlüsselt mit dem Nutzerkonto (DPAPI)
//! - Android: verschlüsselt mit einem Schlüssel, der den Keystore des Geräts nie verlässt
//!
//! Die Anmeldung selbst bekommt das System nie zu sehen, nur diesen zufälligen Schlüssel.

use base64::prelude::{Engine as _, BASE64_STANDARD as BASE64};
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};

#[cfg(target_os = "linux")]
#[path = "linux.rs"]
mod system;
#[cfg(windows)]
#[path = "windows.rs"]
mod system;
#[cfg(target_os = "android")]
#[path = "android.rs"]
mod system;
#[cfg(not(any(target_os = "linux", windows, target_os = "android")))]
#[path = "other.rs"]
mod system;

#[cfg(target_os = "android")]
pub use system::attach;

const KEY_LEN: usize = 32;
const FORMAT: u8 = 1;
/// Geht in die Prüfsumme ein: Nichts, was für etwas anderes verschlüsselt wurde, lässt sich unterschieben.
const PURPOSE: &[u8] = b"rostfrei login 1";

type Secret = [u8; KEY_LEN];

/// Warum es gerade keinen Schlüssel gibt.
#[derive(Debug, Clone, PartialEq)]
pub enum Problem {
    /// Auf diesem System verwahrt nichts Schlüssel.
    Unsupported,
    /// Der Schlüsselbund ist gesperrt oder nicht eingerichtet, und niemand hat ihn geöffnet.
    Locked,
    /// Den Schlüssel gibt es nicht mehr.
    Missing,
    Failed(String),
}

/// Verschlüsselte Daten, so wie sie in der Datei stehen.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Sealed {
    /// Fassung des Formats
    sealed: u8,
    /// Unter Linux die Nummer des Schlüssels im Schlüsselbund, sonst der vom System verschlüsselte Schlüssel
    key: String,
    /// Nonce, verschlüsselte Daten und Prüfsumme
    data: String,
}

impl Sealed {
    pub fn same_key(&self, other: &Self) -> bool {
        self.key == other.key
    }
}

#[derive(Clone)]
pub struct Key {
    place: String,
    secret: Secret,
}

impl Key {
    /// Gibt dem System einen neuen Schlüssel und prüft, dass es ihn auch wieder herausgibt.
    /// Nur mit `ask` darf es dafür nach einem Passwort fragen.
    pub async fn create(ask: bool) -> Result<Self, Problem> {
        let mut secret = [0; KEY_LEN];
        random(&mut secret)?;
        let key = Self { place: system::store(&secret, ask).await?, secret };
        let problem = match system::fetch(&key.place, ask).await {
            Ok(found) if found == key.secret => return Ok(key),
            Ok(_) => Problem::Failed("the key came back changed".into()),
            Err(Problem::Missing) => Problem::Failed("the new key was not found again".into()),
            Err(problem) => problem,
        };
        key.forget().await;
        Err(problem)
    }

    /// Holt den Schlüssel zu bereits verschlüsselten Daten.
    pub async fn find(sealed: &Sealed, ask: bool) -> Result<Self, Problem> {
        Ok(Self { place: sealed.key.clone(), secret: system::fetch(&sealed.key, ask).await? })
    }

    /// Löscht ihn, soweit das ohne Rückfrage geht. Damit Verschlüsseltes ist danach nicht mehr zu lesen.
    pub async fn forget(self) {
        system::forget(&self.place).await;
    }

    /// Ein Schlüssel, von dem das System nichts weiß.
    #[doc(hidden)]
    pub fn for_tests(place: &str, secret: Secret) -> Self {
        Self { place: place.into(), secret }
    }

    pub fn fits(&self, sealed: &Sealed) -> bool {
        self.place == sealed.key
    }

    pub fn seal(&self, plain: &[u8]) -> Result<Sealed, Problem> {
        let mut nonce = [0; NONCE_LEN];
        random(&mut nonce)?;
        let mut data = plain.to_vec();
        self.cipher()?
            .seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), Aad::from(PURPOSE), &mut data)
            .map_err(|_| Problem::Failed("encryption failed".into()))?;
        Ok(Sealed { sealed: FORMAT, key: self.place.clone(), data: BASE64.encode([&nonce[..], &data].concat()) })
    }

    /// `None`: beschädigt, verändert oder mit einem anderen Schlüssel verschlüsselt.
    pub fn open(&self, sealed: &Sealed) -> Option<Vec<u8>> {
        if sealed.sealed != FORMAT {
            return None;
        }
        let raw = BASE64.decode(&sealed.data).ok()?;
        let (nonce, data) = raw.split_first_chunk::<NONCE_LEN>()?;
        let mut data = data.to_vec();
        let plain = self.cipher().ok()?.open_in_place(Nonce::assume_unique_for_key(*nonce), Aad::from(PURPOSE), &mut data).ok()?;
        Some(plain.to_vec())
    }

    fn cipher(&self) -> Result<LessSafeKey, Problem> {
        UnboundKey::new(&AES_256_GCM, &self.secret).map(LessSafeKey::new).map_err(|_| Problem::Failed("unusable key".into()))
    }
}

fn random(out: &mut [u8]) -> Result<(), Problem> {
    SystemRandom::new().fill(out).map_err(|_| Problem::Failed("no random numbers".into()))
}

/// Zufälliger Name für einen Eintrag
#[cfg(any(target_os = "linux", target_os = "android"))]
fn new_id() -> Result<String, Problem> {
    let mut raw = [0; 8];
    random(&mut raw)?;
    Ok(raw.iter().map(|b| format!("{b:02x}")).collect())
}

#[cfg(any(target_os = "linux", windows, target_os = "android"))]
fn to_secret(raw: &[u8]) -> Result<Secret, Problem> {
    raw.try_into().map_err(|_| Problem::Failed(format!("key has {} bytes instead of {KEY_LEN}", raw.len())))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(place: &str, secret: u8) -> Key {
        Key::for_tests(place, [secret; KEY_LEN])
    }

    #[test]
    fn only_the_right_key_opens() {
        let (mine, other) = (key("a", 1), key("a", 2));
        let sealed = mine.seal(b"geheim.nicht.echt").unwrap();
        assert_eq!(mine.open(&sealed).as_deref(), Some(&b"geheim.nicht.echt"[..]));
        assert_eq!(other.open(&sealed), None);
        assert!(mine.fits(&sealed) && !key("b", 1).fits(&sealed));
        assert!(sealed.same_key(&mine.seal(b"").unwrap()) && !sealed.same_key(&key("b", 1).seal(b"").unwrap()));
    }

    #[test]
    fn the_file_shows_nothing_and_never_repeats() {
        let key = key("a", 1);
        let (one, two) = (key.seal(b"geheim").unwrap(), key.seal(b"geheim").unwrap());
        assert_ne!(one.data, two.data);
        let json = serde_json::to_string(&one).unwrap();
        assert!(!json.contains("geheim") && !json.contains(&BASE64.encode("geheim")));
        assert_eq!(serde_json::from_str::<Sealed>(&json).unwrap(), one);
    }

    #[test]
    fn changed_data_does_not_open() {
        let key = key("a", 1);
        let sealed = key.seal(b"geheim").unwrap();
        let raw = BASE64.decode(&sealed.data).unwrap();
        for i in 0..raw.len() {
            let mut bad = raw.clone();
            bad[i] ^= 1;
            assert_eq!(key.open(&Sealed { data: BASE64.encode(bad), ..sealed.clone() }), None, "Byte {i}");
        }
        for data in ["", "kein Base64!", "AAAA", &sealed.data[..sealed.data.len() - 4]] {
            assert_eq!(key.open(&Sealed { data: data.into(), ..sealed.clone() }), None, "{data}");
        }
        assert_eq!(key.open(&Sealed { sealed: 2, ..sealed }), None);
    }

    /// Unter Windows mit dem echten DPAPI. Unter Linux wäre das der echte Schlüsselbund, siehe dort.
    #[cfg(windows)]
    #[tokio::test]
    async fn windows_keeps_the_key() {
        let key = Key::create(false).await.unwrap();
        let sealed = key.seal(b"geheim").unwrap();
        assert!(!sealed.key.contains(&BASE64.encode(key.secret)));
        let found = Key::find(&sealed, false).await.unwrap();
        assert_eq!(found.open(&sealed).as_deref(), Some(&b"geheim"[..]));

        // Beschädigt heißt verloren, nicht „Windows ist gestört“ – egal, welches Byte es trifft
        let raw = BASE64.decode(&sealed.key).unwrap();
        let mut broken = vec![Vec::new(), b"kein DPAPI".to_vec(), raw[..raw.len() / 2].to_vec(), raw[..raw.len() - 1].to_vec()];
        broken.extend((0..raw.len()).map(|i| {
            let mut bad = raw.clone();
            bad[i] ^= 1;
            bad
        }));
        for (i, bad) in broken.iter().enumerate() {
            match Key::find(&Sealed { key: BASE64.encode(bad), ..sealed.clone() }, false).await {
                Ok(found) => assert!(found.secret == key.secret, "Fall {i}: anderer Schlüssel"),
                Err(problem) => assert_eq!(problem, Problem::Missing, "Fall {i}"),
            }
        }
    }
}
