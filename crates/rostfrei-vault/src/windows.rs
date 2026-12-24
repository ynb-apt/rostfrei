//! Windows: Der Schlüssel liegt verschlüsselt neben den Daten. Entschlüsseln kann ihn nur, wer an diesem
//! Gerät mit demselben Nutzerkonto angemeldet ist (DPAPI).

use std::io;
use std::ptr::{null, null_mut};

use base64::prelude::{Engine as _, BASE64_STANDARD as BASE64};
use windows_sys::Win32::Foundation::{LocalFree, ERROR_FILE_NOT_FOUND, ERROR_INVALID_DATA, NTE_BAD_DATA, NTE_BAD_KEY, NTE_BAD_KEY_STATE};
use windows_sys::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB};

use crate::{to_secret, Problem, Secret};

pub async fn store(secret: &Secret, _ask: bool) -> Result<String, Problem> {
    // SAFETY: siehe `convert`; alle übrigen Zeiger sind laut Beschreibung freiwillig
    let sealed = convert(secret, |input, output| unsafe {
        CryptProtectData(input, null(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, output)
    });
    sealed.map(|raw| BASE64.encode(raw)).map_err(|e| Problem::Failed(e.to_string()))
}

pub async fn fetch(place: &str, _ask: bool) -> Result<Secret, Problem> {
    let raw = BASE64.decode(place).map_err(|_| Problem::Missing)?;
    // SAFETY: wie oben
    let secret = convert(&raw, |input, output| unsafe {
        CryptUnprotectData(input, null_mut(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, output)
    });
    to_secret(&secret.map_err(|e| if is_gone(&e) { Problem::Missing } else { Problem::Failed(e.to_string()) })?)
}

pub async fn forget(_place: &str) {}

/// Etwa nachdem jemand anderes das Kennwort zurückgesetzt hat oder die Datei von einem anderen Gerät stammt
fn is_gone(e: &io::Error) -> bool {
    let known = [ERROR_INVALID_DATA as i32, ERROR_FILE_NOT_FOUND as i32, NTE_BAD_DATA, NTE_BAD_KEY, NTE_BAD_KEY_STATE];
    e.raw_os_error().is_some_and(|code| known.contains(&code))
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
