//! Rostfrei – ein schlanker, datensparsamer Discord-Client.

#[cfg(target_os = "android")]
mod android;
mod app_icon;
mod auth;
mod commands;
mod events;
mod features;
mod interactions;
mod media;
mod network;
mod social;
mod state;
mod storage;
mod threads;
mod web_login;

use rostfrei_core::{ClientInfo, Http};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

use state::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    rostfrei_core::init_crypto();

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .register_asynchronous_uri_scheme_protocol(media::SCHEME, media::handle)
        .setup(|app| {
            let handle = app.handle().clone();
            let settings = storage::load_settings(&handle);
            #[cfg(desktop)]
            let app_icon = settings.app_icon.clone();
            let info = ClientInfo::new(&settings.locale, settings.build_number);
            // Zufälliges SOCKS-Passwort: Tor gibt Rostfrei eigene Kreise.
            let isolation = format!("{:016x}", fastrand::u64(..));
            let proxy = settings.proxy_or_tor(&isolation);
            let http = Http::new(&info, proxy).map_err(|e| e.to_string())?;
            app.manage(AppState::new(http, settings, info, isolation));

            // Gespeicherte Sitzung sofort verbinden – parallel zum Laden der Oberfläche.
            auth::resume_stored_session(&handle);

            let nav_handle = handle.clone();
            let _window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Rostfrei")
                .inner_size(1180.0, 780.0)
                .min_inner_size(360.0, 520.0)
                .disable_drag_drop_handler()
                .initialization_script(web_login::init_script(cfg!(mobile)))
                .on_navigation(move |url| web_login::on_main_navigation(&nav_handle, url))
                .build()?;
            #[cfg(desktop)]
            app_icon::apply_at_start(&handle, &_window, &app_icon);
            if let Some(proxy) = handle.state::<AppState>().proxy() {
                network::apply_webview_proxy_later(&handle, Some(proxy));
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let WindowEvent::Focused(focused) = event {
                    commands::set_focused(window.app_handle(), *focused);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::bootstrap,
            commands::login_token,
            commands::start_web_login,
            commands::logout,
            commands::get_snapshot,
            commands::get_channels,
            commands::set_active_channel,
            commands::fetch_messages,
            commands::send_message,
            commands::edit_message,
            commands::delete_message,
            commands::ack_message,
            commands::set_reaction,
            commands::send_typing,
            commands::get_settings,
            commands::save_settings,
            commands::set_language,
            commands::request_notification_permission,
            commands::open_external,
            app_icon::set_app_icon,
            network::check_proxy,
            features::search_messages,
            features::get_pins,
            features::set_pinned,
            features::get_profile,
            features::open_dm,
            features::get_emojis,
            features::search_members,
            features::vote_poll,
            social::get_friends,
            social::accept_friend,
            social::remove_friend,
            social::add_friend,
            social::open_member_list,
            social::close_member_list,
            threads::search_threads,
            threads::open_thread,
            threads::set_thread_joined,
            threads::create_thread,
            threads::create_forum_post,
            interactions::command_index,
            interactions::guild_roles,
            interactions::run_command,
            interactions::command_autocomplete,
            interactions::click_component,
            interactions::submit_modal,
        ])
        .run(tauri::generate_context!())
        .expect("Rostfrei konnte nicht gestartet werden");
}
