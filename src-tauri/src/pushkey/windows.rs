//! Windows: fragt während eines Anrufs regelmäßig, ob genau diese Taste gedrückt ist.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use tauri::AppHandle;

#[link(name = "user32")]
extern "system" {
    fn GetAsyncKeyState(key: i32) -> i16;
}

pub struct Key {
    stop: Arc<AtomicBool>,
}

impl Key {
    pub async fn hold(app: &AppHandle, code: &str) -> Result<(Self, String), String> {
        let key = virtual_key(code).ok_or_else(|| format!("unbekannte Taste {code:.30}"))?;
        let stop = Arc::new(AtomicBool::new(false));
        let (app, ended) = (app.clone(), stop.clone());
        std::thread::spawn(move || {
            let mut down = false;
            while !ended.load(Ordering::Relaxed) {
                // SAFETY: Liest nur den Zustand einer Taste.
                let now = unsafe { GetAsyncKeyState(key) } < 0;
                if now != down {
                    down = now;
                    crate::voice::set_key(&app, down);
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        });
        Ok((Self { stop }, String::new()))
    }

    pub async fn release(self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

/// `KeyboardEvent.code` → virtueller Tastencode.
fn virtual_key(code: &str) -> Option<i32> {
    let bytes = code.as_bytes();
    if let (Some(letter), 4) = (code.strip_prefix("Key"), bytes.len()) {
        return letter.bytes().next().filter(u8::is_ascii_uppercase).map(i32::from);
    }
    if let (Some(digit), 6) = (code.strip_prefix("Digit"), bytes.len()) {
        return digit.bytes().next().filter(u8::is_ascii_digit).map(i32::from);
    }
    if let Some(n) = code.strip_prefix("Numpad").and_then(|n| n.parse::<i32>().ok()).filter(|n| (0..=9).contains(n)) {
        return Some(0x60 + n);
    }
    if let Some(n) = code.strip_prefix('F').and_then(|n| n.parse::<i32>().ok()).filter(|n| (1..=24).contains(n)) {
        return Some(0x6f + n);
    }
    Some(match code {
        "ShiftLeft" => 0xa0,
        "ShiftRight" => 0xa1,
        "ControlLeft" => 0xa2,
        "ControlRight" => 0xa3,
        "AltLeft" => 0xa4,
        "AltRight" => 0xa5,
        "MetaLeft" => 0x5b,
        "MetaRight" => 0x5c,
        "ContextMenu" => 0x5d,
        "Backspace" => 0x08,
        "Tab" => 0x09,
        "Enter" => 0x0d,
        "Pause" => 0x13,
        "CapsLock" => 0x14,
        "Space" => 0x20,
        "PageUp" => 0x21,
        "PageDown" => 0x22,
        "End" => 0x23,
        "Home" => 0x24,
        "ArrowLeft" => 0x25,
        "ArrowUp" => 0x26,
        "ArrowRight" => 0x27,
        "ArrowDown" => 0x28,
        "PrintScreen" => 0x2c,
        "Insert" => 0x2d,
        "Delete" => 0x2e,
        "NumpadMultiply" => 0x6a,
        "NumpadAdd" => 0x6b,
        "NumpadSubtract" => 0x6d,
        "NumpadDecimal" => 0x6e,
        "NumpadDivide" => 0x6f,
        "NumLock" => 0x90,
        "ScrollLock" => 0x91,
        "Semicolon" => 0xba,
        "Equal" => 0xbb,
        "Comma" => 0xbc,
        "Minus" => 0xbd,
        "Period" => 0xbe,
        "Slash" => 0xbf,
        "Backquote" => 0xc0,
        "BracketLeft" => 0xdb,
        "Backslash" => 0xdc,
        "BracketRight" => 0xdd,
        "Quote" => 0xde,
        "IntlBackslash" => 0xe2,
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::virtual_key;

    #[test]
    fn keys_are_known() {
        assert_eq!(virtual_key("KeyV"), Some(0x56));
        assert_eq!(virtual_key("Digit3"), Some(0x33));
        assert_eq!(virtual_key("F13"), Some(0x7c));
        assert_eq!(virtual_key("Numpad0"), Some(0x60));
        assert_eq!(virtual_key("ControlRight"), Some(0xa3));
        for bad in ["", "Key", "KeyAB", "F25", "Numpad12", "MediaPlayPause"] {
            assert_eq!(virtual_key(bad), None, "{bad}");
        }
    }
}
