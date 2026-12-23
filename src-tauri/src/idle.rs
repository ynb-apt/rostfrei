//! Wie lange hat niemand mehr etwas eingegeben? Danach richtet sich, ob andere einen
//! als abwesend sehen und ob Discord Mitteilungen auch ans Handy schickt.
//!
//! Am Computer zählt, was das System meldet: Wer in einem anderen Programm arbeitet,
//! ist da. Wo es nichts meldet (und am Handy), zählt nur Rostfreis eigene Oberfläche.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use rostfrei_core::snowflake::now_ms;
use tauri::{AppHandle, Manager};

use crate::state::{lock, AppState};

#[cfg(target_os = "linux")]
#[path = "idle/linux.rs"]
mod system;
#[cfg(windows)]
#[path = "idle/windows.rs"]
mod system;

/// Nach so vielen Sekunden gilt man wie in Discords eigener App als abwesend …
const IDLE_AFTER: u64 = 10 * 60;
/// … und so lange dauert es, bis Mitteilungen ans Handy gehen, wenn in Discord nichts eingestellt ist.
const AFK_AFTER: u64 = 10 * 60;
/// So oft wird nachgesehen.
const CHECK: u64 = 20;

/// Letzte Eingabe in Rostfrei (ms seit 1970)
static INPUT: AtomicU64 = AtomicU64::new(0);
static ABSENCE: Mutex<Absence> = Mutex::new(Absence { since: None, afk: false });

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Absence {
    /// Seit wann abwesend (ms seit 1970)
    pub since: Option<u64>,
    /// Mitteilungen sollen auch ans Handy gehen
    pub afk: bool,
}

/// Sekunden in Millisekunden; in Tests läuft die Zeit schneller.
fn millis(secs: u64) -> u64 {
    static SPEED: OnceLock<u64> = OnceLock::new();
    let speed = SPEED.get_or_init(|| {
        let test = cfg!(debug_assertions).then(|| std::env::var("ROSTFREI_TEST_IDLE").ok()?.parse().ok()).flatten();
        test.filter(|n| *n > 0).unwrap_or(1)
    });
    secs * 1000 / speed
}

fn current() -> MutexGuard<'static, Absence> {
    ABSENCE.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn absence() -> Absence {
    *current()
}

/// `idle`: Millisekunden ohne Eingabe, `afk_after`: Sekunden aus den Discord-Einstellungen.
fn judge(before: Absence, idle: u64, afk_after: Option<u64>, now: u64) -> Absence {
    Absence {
        since: (idle >= millis(IDLE_AFTER)).then(|| before.since.unwrap_or(now.saturating_sub(idle))),
        afk: idle >= millis(afk_after.unwrap_or(AFK_AFTER).clamp(60, 3600)),
    }
}

pub fn start(app: &AppHandle) {
    INPUT.store(now_ms(), Ordering::Relaxed);
    let app = app.clone();
    std::thread::spawn(move || {
        #[cfg(any(target_os = "linux", windows))]
        system::start(&app);
        loop {
            std::thread::sleep(Duration::from_millis(millis(CHECK)));
            check(&app);
        }
    });
}

fn check(app: &AppHandle) {
    let now = now_ms();
    let own = now.saturating_sub(INPUT.load(Ordering::Relaxed));
    #[cfg(any(target_os = "linux", windows))]
    let idle = system::idle_ms(app).map_or(own, |ms| ms.min(own));
    #[cfg(not(any(target_os = "linux", windows)))]
    let idle = own;
    // Wer telefoniert, ist da
    let idle = if crate::voice::in_call(app) { 0 } else { idle };
    let afk_after = lock(&app.state::<AppState>().session).as_ref().and_then(|s| s.afk_timeout());
    let changed = {
        let mut absence = current();
        let next = judge(*absence, idle, afk_after, now);
        let changed = *absence != next;
        *absence = next;
        changed
    };
    if changed {
        crate::presence::absence_changed(app);
    }
}

/// Eine Eingabe in der Oberfläche (sie meldet sich höchstens alle paar Sekunden).
#[tauri::command]
pub fn user_active(app: AppHandle) {
    INPUT.store(now_ms(), Ordering::Relaxed);
    if absence() != Absence::default() {
        check(&app);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn away_after_ten_minutes_and_phone_when_configured() {
        let now = 1_000_000_000;
        let here = judge(Absence::default(), 30_000, None, now);
        assert_eq!(here, Absence::default());
        // In Discord auf zwei Minuten gestellt: erst das Handy, dann der Status
        let phone = judge(here, 120_000, Some(120), now);
        assert_eq!(phone, Absence { since: None, afk: true });
        let away = judge(phone, 600_000, Some(120), now);
        assert_eq!(away, Absence { since: Some(now - 600_000), afk: true });
        // Der Zeitpunkt bleibt derselbe, sonst ginge alle 20 Sekunden eine Meldung hinaus
        assert_eq!(judge(away, 620_000, Some(120), now + 20_010), away);
        assert_eq!(judge(away, 0, Some(120), now + 20_010), Absence::default());
        // Unsinnige Werte
        assert!(!judge(here, 30_000, Some(0), now).afk);
        assert!(judge(here, 3_600_000, Some(u64::MAX / 2000), now).afk);
    }
}
