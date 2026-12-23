//! Linux: Wayland meldet Untätigkeit von sich aus (`ext-idle-notify`: KDE, Sway, Hyprland,
//! COSMIC …), GNOME antwortet am Sitzungsbus, und X11 kennt die Zeit seit der letzten Eingabe.

use std::env;
use std::ffi::CStr;
use std::io::{self, Read, Write};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, OnceLock};
use std::time::Duration;

use rostfrei_core::snowflake::now_ms;
use tauri::AppHandle;
use x11_dl::{sync, xlib};

#[derive(Debug)]
enum Source {
    Wayland,
    Gnome,
    X11,
}

static SOURCE: OnceLock<Option<Source>> = OnceLock::new();

/// Sucht aus, woher die Auskunft kommt.
pub fn start(app: &AppHandle) {
    let source = if env::var_os("WAYLAND_DISPLAY").is_some_and(|d| !d.is_empty()) {
        match watch_wayland(app.clone()) {
            Ok(true) => Some(Source::Wayland),
            Ok(false) => gnome_idle().map(|_| Source::Gnome),
            Err(e) => {
                log::info!("Untätigkeit über Wayland nicht bekannt: {e}");
                None
            }
        }
    } else {
        x11_idle(app).map(|_| Source::X11)
    };
    log::debug!("Letzte Eingabe bekannt durch: {source:?}");
    let _ = SOURCE.set(source);
}

pub fn idle_ms(app: &AppHandle) -> Option<u64> {
    match SOURCE.get()?.as_ref()? {
        Source::Wayland => match LAST_INPUT.load(Ordering::Relaxed) {
            GONE => None,
            0 => Some(0),
            at => Some(now_ms().saturating_sub(at)),
        },
        Source::Gnome => gnome_idle(),
        Source::X11 => x11_idle(app),
    }
}

// --------------------------------------------------------------- Wayland
// Vier Nachrichten auf dem Weg zum Compositor: Dafür braucht es keine Bibliothek.

/// Nach so vielen Sekunden ohne Eingabe meldet sich der Compositor.
const NOTICE: u64 = 60;
/// Zeitpunkt der letzten Eingabe, solange sich nichts tut, sonst 0.
static LAST_INPUT: AtomicU64 = AtomicU64::new(0);
/// Die Verbindung zum Compositor ist weg.
const GONE: u64 = u64::MAX;

// Nummern der Objekte; 1 (`wl_display`) gibt das Protokoll vor
const DISPLAY: u32 = 1;
const REGISTRY: u32 = 2;
const SYNC: u32 = 3;
const SEAT: u32 = 4;
const NOTIFIER: u32 = 5;
const NOTIFICATION: u32 = 6;

fn request(object: u32, opcode: u32, args: &[&[u8]]) -> Vec<u8> {
    let args = args.concat();
    let size = 8 + args.len() as u32;
    [&object.to_ne_bytes()[..], &(size << 16 | opcode).to_ne_bytes(), &args].concat()
}

/// Länge samt Nullbyte, dann der Text, aufgefüllt auf ein Vielfaches von vier.
fn string(s: &str) -> Vec<u8> {
    let len = s.len() + 1;
    let mut out = (len as u32).to_ne_bytes().to_vec();
    out.extend(s.as_bytes());
    out.resize(4 + len.next_multiple_of(4), 0);
    out
}

fn word(data: &[u8], at: usize) -> u32 {
    data.get(at..at + 4).and_then(|b| b.try_into().ok()).map_or(0, u32::from_ne_bytes)
}

/// Nächstes Ereignis: Objekt, Nummer, Inhalt.
fn event(stream: &mut impl Read) -> io::Result<(u32, u32, Vec<u8>)> {
    let mut head = [0; 8];
    stream.read_exact(&mut head)?;
    let (object, rest) = (word(&head, 0), word(&head, 4));
    let mut body = vec![0; ((rest >> 16) as usize).saturating_sub(8)];
    stream.read_exact(&mut body)?;
    if (object, rest & 0xffff) == (DISPLAY, 0) {
        return Err(io::Error::other("Der Compositor meldet einen Fehler"));
    }
    Ok((object, rest & 0xffff, body))
}

/// `false`: Dieser Compositor meldet Untätigkeit nicht.
fn watch_wayland(app: AppHandle) -> io::Result<bool> {
    let dir = env::var_os("XDG_RUNTIME_DIR").unwrap_or_default();
    let name = env::var_os("WAYLAND_DISPLAY").unwrap_or_default();
    let mut stream = UnixStream::connect(Path::new(&dir).join(name))?;
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    stream.write_all(&[
        request(DISPLAY, 1, &[&REGISTRY.to_ne_bytes()]),
        request(DISPLAY, 0, &[&SYNC.to_ne_bytes()]),
    ].concat())?;
    let (mut seat, mut notifier) = (None, None);
    loop {
        match event(&mut stream)? {
            (REGISTRY, 0, body) => {
                let end = (8 + word(&body, 4) as usize).saturating_sub(1);
                match body.get(8..end) {
                    Some(b"wl_seat") => seat = seat.or(Some(word(&body, 0))),
                    Some(b"ext_idle_notifier_v1") => notifier = Some(word(&body, 0)),
                    _ => {}
                }
            }
            (SYNC, 0, _) => break,
            _ => {}
        }
    }
    let (Some(seat), Some(notifier)) = (seat, notifier) else { return Ok(false) };
    let notice = super::millis(NOTICE);
    let bind = |name: u32, interface: &str, id: u32| request(REGISTRY, 0, &[&name.to_ne_bytes(), &string(interface), &1u32.to_ne_bytes(), &id.to_ne_bytes()]);
    stream.write_all(&[
        bind(seat, "wl_seat", SEAT),
        bind(notifier, "ext_idle_notifier_v1", NOTIFIER),
        request(NOTIFIER, 1, &[&NOTIFICATION.to_ne_bytes(), &(notice as u32).to_ne_bytes(), &SEAT.to_ne_bytes()]),
    ].concat())?;
    stream.set_read_timeout(None)?;
    std::thread::spawn(move || {
        loop {
            match event(&mut stream) {
                Ok((NOTIFICATION, 0, _)) => LAST_INPUT.store(now_ms().saturating_sub(notice), Ordering::Relaxed),
                Ok((NOTIFICATION, 1, _)) => {
                    LAST_INPUT.store(0, Ordering::Relaxed);
                    super::check(&app);
                }
                Ok(_) => {}
                Err(e) => {
                    log::warn!("Untätigkeit nicht mehr bekannt: {e}");
                    LAST_INPUT.store(GONE, Ordering::Relaxed);
                    return;
                }
            }
        }
    });
    Ok(true)
}

// ----------------------------------------------------------------- GNOME

fn gnome_idle() -> Option<u64> {
    let bus = crate::desktop::session_bus()?;
    let name = "org.gnome.Mutter.IdleMonitor";
    let reply = bus.call_method(Some(name), "/org/gnome/Mutter/IdleMonitor/Core", Some(name), "GetIdletime", &()).ok()?;
    reply.body().deserialize().ok()
}

// ------------------------------------------------------------------- X11

/// Der Zähler „IDLETIME“ aus der Erweiterung SYNC. Ihre Bibliothek bringt GTK mit; die des
/// Bildschirmschoners fehlt auf manchen Systemen.
struct Screen {
    ext: sync::Xext,
    display: *mut xlib::Display,
    counter: sync::XSyncCounter,
}

impl Screen {
    fn open() -> Option<Self> {
        let (xlib, ext) = (xlib::Xlib::open().ok()?, sync::Xext::open().ok()?);
        // SAFETY: Eigene Verbindung, benutzt nur im Haupt-Thread und nie geschlossen. Die Liste
        // gehört uns, bis wir sie freigeben; ihre Namen sind C-Texte.
        unsafe {
            let display = (xlib.XOpenDisplay)(std::ptr::null());
            if display.is_null() {
                return None;
            }
            let (mut a, mut b) = (0, 0);
            if (ext.XSyncQueryExtension)(display, &mut a, &mut b) == 0 || (ext.XSyncInitialize)(display, &mut a, &mut b) == 0 {
                return None;
            }
            let mut count = 0;
            let list = (ext.XSyncListSystemCounters)(display, &mut count);
            if list.is_null() {
                return None;
            }
            let counters = std::slice::from_raw_parts(list, usize::try_from(count).unwrap_or(0));
            let counter = counters.iter().find(|c| CStr::from_ptr(c.name).to_bytes() == b"IDLETIME").map(|c| c.counter);
            (ext.XSyncFreeSystemCounterList)(list);
            Some(Self { ext, display, counter: counter? })
        }
    }

    fn idle(&self) -> Option<u64> {
        let mut value = sync::XSyncValue { hi: 0, lo: 0 };
        // SAFETY: `display` und `counter` gelten, solange es `self` gibt.
        let known = unsafe { (self.ext.XSyncQueryCounter)(self.display, self.counter, &mut value) } != 0;
        known.then(|| u64::from(value.lo) | (u64::try_from(value.hi).unwrap_or(0) << 32))
    }
}

thread_local! {
    static SCREEN: Option<Screen> = Screen::open();
}

/// Xlib verträgt Aufrufe nur aus einem Thread, und GTK benutzt es im Haupt-Thread.
fn x11_idle(app: &AppHandle) -> Option<u64> {
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(SCREEN.with(|s| s.as_ref().and_then(Screen::idle)));
    })
    .ok()?;
    rx.recv_timeout(Duration::from_secs(3)).ok().flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wayland_messages() {
        let bind = request(REGISTRY, 0, &[&7u32.to_ne_bytes(), &string("wl_seat"), &1u32.to_ne_bytes(), &SEAT.to_ne_bytes()]);
        assert_eq!(bind.len(), 8 + 4 + 12 + 4 + 4);
        assert_eq!(word(&bind, 4), 32 << 16);
        assert_eq!(string("abc"), [&4u32.to_ne_bytes()[..], b"abc\0"].concat());
        assert_eq!(string("abcd").len(), 4 + 8);

        let mut global = io::Cursor::new(request(REGISTRY, 0, &[&9u32.to_ne_bytes(), &string("wl_seat"), &8u32.to_ne_bytes()]));
        let (object, opcode, body) = event(&mut global).unwrap();
        assert_eq!((object, opcode, word(&body, 0)), (REGISTRY, 0, 9));
        assert_eq!(body.get(8..8 + word(&body, 4) as usize - 1), Some(&b"wl_seat"[..]));
        assert!(event(&mut io::Cursor::new(request(DISPLAY, 0, &[]))).is_err());
        assert!(event(&mut io::Cursor::new([1, 0, 0])).is_err());
    }
}
