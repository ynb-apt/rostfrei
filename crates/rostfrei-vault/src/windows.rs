//! Windows: Der Schlüssel liegt verschlüsselt neben den Daten. Entschlüsseln kann ihn nur, wer an diesem
//! Gerät mit demselben Nutzerkonto angemeldet ist (DPAPI).

use std::io;
use std::ptr::{null, null_mut};

use base64::prelude::{Engine as _, BASE64_STANDARD as BASE64};
use windows_sys::Win32::Foundation::LocalFree;
use windows_sys::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB};

use crate::{to_secret, Problem, Secret, KEY_LEN};

pub async fn store(secret: &Secret, _ask: bool) -> Result<String, Problem> {
    lock(secret).map(|raw| BASE64.encode(raw)).map_err(|e| Problem::Failed(e.to_string()))
}

pub async fn fetch(place: &str, _ask: bool) -> Result<Secret, Problem> {
    let raw = BASE64.decode(place).map_err(|_| Problem::Missing)?;
    let secret = unlock(&raw).or_else(|e| {
        // Am Fehler ist nicht verlässlich zu erkennen, ob der Schlüssel verloren ist: etwa weil die Datei beschädigt
        // ist, von einem anderen Gerät stammt oder jemand anderes das Kennwort zurückgesetzt hat. Gelingt es aber
        // mit frischen Daten, liegt es nicht an Windows.
        if lock(&[0; KEY_LEN]).and_then(|fresh| unlock(&fresh)).is_err() {
            return Err(Problem::Failed(e.to_string()));
        }
        unlock(&raw).map_err(|_| Problem::Missing)
    });
    to_secret(&secret?)
}

pub async fn forget(_place: &str) {}

fn lock(data: &[u8]) -> io::Result<Vec<u8>> {
    // SAFETY: siehe `convert`; alle übrigen Zeiger sind laut Beschreibung freiwillig
    convert(data, |input, output| unsafe {
        CryptProtectData(input, null(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, output)
    })
}

fn unlock(data: &[u8]) -> io::Result<Vec<u8>> {
    // SAFETY: wie oben
    convert(data, |input, output| unsafe {
        CryptUnprotectData(input, null_mut(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, output)
    })
}

fn convert(data: &[u8], call: impl FnOnce(*const CRYPT_INTEGER_BLOB, *mut CRYPT_INTEGER_BLOB) -> i32) -> io::Result<Vec<u8>> {
    let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr().cast_mut() };
    let mut output = CRYPT_INTEGER_BLOB { cbData: 0, pbData: null_mut() };
    if call(&input, &mut output) == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: Bei Erfolg gehört der Speicher uns, ist `cbData` Bytes lang und mit `LocalFree` freizugeben
    unsafe {
        let copy = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        LocalFree(output.pbData.cast());
        Ok(copy)
    }
}
