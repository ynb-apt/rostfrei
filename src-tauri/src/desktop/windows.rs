//! Windows: Symbol im Infobereich, Punkt am Taskleistensymbol und Autostart
//! über die Registrierung. macOS wird nicht unterstützt, übersetzt sich hiermit
//! aber ohne Symbol und Autostart.

use tauri::WebviewWindow;

use super::Look;

/// Fenster nach vorn.
pub fn raise(window: &WebviewWindow, _token: Option<String>) {
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
}

#[cfg(windows)]
pub use tray::{autostart, set_autostart, Tray};

#[cfg(windows)]
mod tray {
    use std::io;

    use tauri::image::Image;
    use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
    use tauri::{AppHandle, Manager};
    use winreg::enums::{HKEY_CURRENT_USER, KEY_SET_VALUE};
    use winreg::RegKey;

    use super::Look;
    use crate::desktop::{draw_dot, picture, run, tray_changed, Action, AUTOSTART};

    const SIZE: u32 = 32;

    pub struct Tray {
        icon: Option<TrayIcon>,
    }

    fn image(app: &AppHandle, look: &Look) -> Option<Image<'static>> {
        let source = crate::app_icon::current(app, &look.icon)?;
        Some(Image::new_owned(picture(&source, SIZE, look.count > 0), SIZE, SIZE))
    }

    fn id(action: Action) -> &'static str {
        match action {
            Action::Open => "open",
            Action::Mute => "mute",
            Action::HangUp => "hangUp",
            Action::Quit => "quit",
        }
    }

    fn menu(app: &AppHandle, look: &Look) -> tauri::Result<Menu<tauri::Wry>> {
        let mut menu = MenuBuilder::new(app);
        for (action, label) in &look.menu {
            if *action == Action::Quit {
                menu = menu.separator();
            }
            menu = menu.item(&MenuItemBuilder::with_id(id(*action), label.replace('&', "&&")).build(app)?);
        }
        menu.build()
    }

    fn build(app: &AppHandle, look: &Look) -> tauri::Result<TrayIcon> {
        let mut builder = TrayIconBuilder::with_id("rostfrei")
            .tooltip(look.title())
            .menu(&menu(app, look)?)
            .show_menu_on_left_click(false)
            .on_menu_event(|app, event| {
                let action = [Action::Open, Action::Mute, Action::HangUp, Action::Quit].into_iter().find(|a| event.id() == id(*a));
                if let Some(action) = action {
                    run(app, action, None);
                }
            })
            .on_tray_icon_event(|tray, event| {
                if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                    run(tray.app_handle(), Action::Open, None);
                }
            });
        if let Some(icon) = image(app, look) {
            builder = builder.icon(icon);
        }
        builder.build(app)
    }

    impl Tray {
        pub async fn new(app: &AppHandle, look: Look) -> Self {
            let icon = build(app, &look).map_err(|e| log::warn!("Kein Symbol im Infobereich: {e}")).ok();
            tray_changed(app, icon.is_some());
            Self { icon }
        }

        pub async fn update(&mut self, app: &AppHandle, look: Look) {
            if let Some(window) = app.get_webview_window("main") {
                let dot = (look.count > 0).then(|| {
                    let mut pixels = vec![0; (SIZE * SIZE * 4) as usize];
                    draw_dot(&mut pixels, SIZE, 0.5, 0.42);
                    Image::new_owned(pixels, SIZE, SIZE)
                });
                let _ = window.set_overlay_icon(dot);
            }
            let Some(tray) = &self.icon else { return };
            let done = menu(app, &look)
                .and_then(|m| tray.set_menu(Some(m)))
                .and_then(|()| tray.set_tooltip(Some(look.title())))
                .and_then(|()| tray.set_icon(image(app, &look)));
            if let Err(e) = done {
                log::warn!("Symbol im Infobereich nicht erneuert: {e}");
            }
        }
    }

    const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    /// Hier merkt sich der Task-Manager, welche Einträge ausgeschaltet sind.
    const APPROVED: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
    const NAME: &str = "Rostfrei";

    pub fn autostart() -> bool {
        let user = RegKey::predef(HKEY_CURRENT_USER);
        let listed = user.open_subkey(RUN).and_then(|k| k.get_value::<String, _>(NAME)).is_ok();
        let refused = user.open_subkey(APPROVED).and_then(|k| k.get_raw_value(NAME)).is_ok_and(|v| v.bytes.first().is_some_and(|b| b & 1 == 1));
        listed && !refused
    }

    pub fn set_autostart(on: bool) -> io::Result<()> {
        let user = RegKey::predef(HKEY_CURRENT_USER);
        let (key, _) = user.create_subkey_with_flags(RUN, KEY_SET_VALUE)?;
        if on {
            key.set_value(NAME, &format!("\"{}\" {AUTOSTART}", std::env::current_exe()?.display()))?;
        } else {
            match key.delete_value(NAME) {
                Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
                _ => {}
            }
        }
        if let Ok(approved) = user.open_subkey_with_flags(APPROVED, KEY_SET_VALUE) {
            let _ = approved.delete_value(NAME);
        }
        Ok(())
    }
}

#[cfg(not(windows))]
pub struct Tray;

#[cfg(not(windows))]
impl Tray {
    pub async fn new(_app: &AppHandle, _look: Look) -> Self {
        Self
    }

    pub async fn update(&mut self, _app: &AppHandle, _look: Look) {}
}

#[cfg(not(windows))]
pub fn autostart() -> bool {
    false
}

#[cfg(not(windows))]
pub fn set_autostart(_on: bool) -> std::io::Result<()> {
    Err(std::io::ErrorKind::Unsupported.into())
}
