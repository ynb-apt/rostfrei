//! Windows weiß, wann zuletzt eine Taste gedrückt oder die Maus bewegt wurde.

use tauri::AppHandle;

#[repr(C)]
struct LastInput {
    size: u32,
    time: u32,
}

#[link(name = "user32")]
extern "system" {
    fn GetLastInputInfo(info: *mut LastInput) -> i32;
}

#[link(name = "kernel32")]
extern "system" {
    fn GetTickCount() -> u32;
}

pub fn start(_: &AppHandle) {}

pub fn idle_ms(_: &AppHandle) -> Option<u64> {
    let mut last = LastInput { size: size_of::<LastInput>() as u32, time: 0 };
    // SAFETY: `last` ist beschreibbar und trägt seine Größe.
    let known = unsafe { GetLastInputInfo(&mut last) } != 0;
    // SAFETY: Liest nur einen Zähler. Beide laufen nach 49 Tagen über, der Abstand stimmt trotzdem.
    known.then(|| u64::from(unsafe { GetTickCount() }.wrapping_sub(last.time)))
}
