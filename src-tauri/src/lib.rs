//! Rostfrei – ein schlanker, datensparsamer Discord-Client.

#[cfg(target_os = "android")]
mod android;
mod accounts;
mod app_icon;
#[cfg(target_os = "android")]
mod app_lock;
mod auth;
mod background;
mod commands;
#[cfg(desktop)]
mod desktop;
mod events;
mod features;
mod files;
mod idle;
mod interactions;
mod manage;
mod media;
mod network;
mod notify;
mod presence;
#[cfg(any(target_os = "linux", windows))]
mod pushkey;
mod recording;
mod saved;
mod share;
mod social;
mod state;
mod storage;
mod theme;
mod threads;
mod translate;
mod vault;
mod voice;
mod voice_android;
mod web_login;

use rostfrei_core::{ClientInfo, Http};
use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};

use state::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "linux")]
    desktop::appimage::prepare();
    // Läuft Rostfrei schon, zeigt es jetzt sein Fenster – hier gibt es nichts mehr zu tun
    #[cfg(target_os = "linux")]
    if !desktop::claim() {
        return;
    }
    rostfrei_core::init_crypto();

    let builder = tauri::Builder::default();
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _| {
        if !args.iter().any(|a| a == desktop::AUTOSTART) {
            desktop::show_window(app, None);
        }
    }));
    let app = builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .register_asynchronous_uri_scheme_protocol(media::SCHEME, media::handle)
        .setup(|app| {
            let handle = app.handle().clone();
            let settings = storage::load_settings(&handle);
            #[cfg(desktop)]
            let (app_icon, hidden) = (settings.app_icon.clone(), desktop::starts_hidden(&settings));
            let info = ClientInfo::new(&settings.locale, settings.build_number);
            // Zufälliges SOCKS-Passwort: Tor gibt Rostfrei eigene Kreise.
            let isolation = format!("{:016x}", fastrand::u64(..));
            let proxy = settings.proxy_or_tor(&isolation);
            let http = Http::new(&info, proxy).map_err(|e| e.to_string())?;
            app.manage(AppState::new(http, settings, info, isolation));
            app.manage(voice::Voice::default());
            app.manage(files::Files::default());
            app.manage(recording::Recording::default());
            app.manage(notify::Notices::default());
            notify::start(&handle);
            idle::start(&handle);
            app.manage(saved::Saved::default());
            app.manage(translate::Translator::default());
            app.manage(share::Shared::default());
            saved::start(&handle);
            #[cfg(desktop)]
            app.manage(desktop::Desktop::default());

            // Gespeicherte Sitzung sofort verbinden – parallel zum Laden der Oberfläche.
            auth::resume_stored_session(&handle);

            let nav_handle = handle.clone();
            let ask_handle = handle.clone();
            #[cfg(target_os = "linux")]
            desktop::appimage::follow_system_theme();
            let start_colors = theme::start_colors(&state::lock(&handle.state::<state::AppState>().settings));
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Rostfrei")
                .inner_size(1180.0, 780.0)
                .min_inner_size(360.0, 520.0)
                .background_color(start_colors.1)
                .disable_drag_drop_handler();
            #[cfg(desktop)]
            let window = window.visible(!hidden);
            let _window = window
                .initialization_script(web_login::init_script(cfg!(mobile)))
                .on_navigation(move |url| web_login::on_main_navigation(&nav_handle, url))
                .on_permission_request(move |_, kind| web_login::on_permission(&ask_handle, &kind))
                .build()?;
            #[cfg(desktop)]
            {
                theme::at_start(&_window, start_colors);
                app_icon::apply_at_start(&handle, &_window, &app_icon);
                commands::set_focused(&handle, !hidden);
                desktop::start(&handle);
                #[cfg(target_os = "linux")]
                desktop::check_spelling(&_window);
            }
            // Tests: eine gezeichnete Kamera statt der echten
            #[cfg(all(debug_assertions, target_os = "linux"))]
            if std::env::var_os("ROSTFREI_TEST_CAMERA").is_some() {
                let _ = _window.with_webview(|w| {
                    use webkit2gtk::{SettingsExt, WebViewExt};
                    if let Some(s) = w.inner().settings() {
                        s.set_enable_mock_capture_devices(true);
                    }
                });
            }
            #[cfg(target_os = "android")]
            {
                let app = handle.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(e) = voice_android::install(&app).await {
                        log::warn!("Ton noch nicht verfügbar: {e}");
                    }
                });
            }
            if let Some(proxy) = handle.state::<AppState>().proxy() {
                network::apply_webview_proxy_later(&handle, Some(proxy));
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            match event {
                WindowEvent::Focused(focused) => commands::set_focused(window.app_handle(), *focused),
                #[cfg(desktop)]
                WindowEvent::CloseRequested { api, .. } if desktop::keep_running(window.app_handle()) => api.prevent_close(),
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::bootstrap,
            commands::login_token,
            commands::start_web_login,
            commands::logout,
            commands::unlock_session,
            vault::login_protection,
            vault::protect_login,
            accounts::list_accounts,
            accounts::park_account,
            accounts::switch_account,
            accounts::forget_account,
            commands::get_snapshot,
            commands::get_channels,
            commands::set_active_channel,
            commands::set_app_visible,
            idle::user_active,
            commands::get_switch_index,
            commands::fetch_messages,
            commands::send_message,
            commands::edit_message,
            commands::delete_message,
            commands::ack_message,
            commands::set_reaction,
            commands::read_marker,
            commands::mark_unread,
            commands::reaction_users,
            commands::send_typing,
            commands::get_settings,
            commands::save_settings,
            commands::set_language,
            commands::request_notification_permission,
            commands::open_external,
            app_icon::set_app_icon,
            #[cfg(desktop)]
            desktop::desktop_state,
            #[cfg(desktop)]
            desktop::set_autostart,
            notify::take_open_request,
            saved::saved_state,
            saved::saved_list,
            saved::save_message,
            saved::unsave_message,
            saved::finish_reminder,
            share::take_shared,
            share::read_shared,
            share::drop_shared,
            translate::translate_languages,
            translate::translate_text,
            translate::fetch_packs,
            translate::remove_pack,
            network::check_proxy,
            network::latest_release,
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
            manage::get_invite,
            manage::join_invite,
            manage::create_invite,
            manage::leave_guild,
            manage::get_notify,
            manage::set_notify,
            manage::set_favorite,
            manage::mark_read,
            manage::get_mentions,
            manage::delete_mention,
            manage::block_user,
            manage::set_friend_nickname,
            manage::create_group,
            manage::rename_group,
            manage::add_group_member,
            manage::remove_group_member,
            manage::close_dm,
            manage::accept_message_request,
            manage::reject_message_request,
            manage::get_member_verification,
            manage::submit_member_verification,
            manage::get_note,
            manage::set_note,
            manage::update_profile,
            manage::set_guild_nick,
            manage::save_folders,
            manage::forward_message,
            manage::get_stickers,
            manage::sticker_packs,
            manage::get_moderation,
            manage::kick_member,
            manage::ban_member,
            manage::get_bans,
            manage::unban_member,
            presence::set_custom_status,
            manage::timeout_member,
            manage::set_member_nick,
            manage::set_member_role,
            manage::delete_channel,
            manage::admin_view,
            manage::resolve_members,
            manage::request,
            manage::confirm_mfa,
            manage::send_mfa_sms,
            files::stage_chunk,
            files::cancel_transfer,
            files::download,
            files::show_download,
            files::save_text,
            #[cfg(target_os = "android")]
            theme::system_dark,
            #[cfg(target_os = "android")]
            app_lock::app_lock,
            #[cfg(target_os = "android")]
            app_lock::set_app_lock,
            theme::set_frame,
            files::fetch_media,
            recording::record_start,
            recording::record_stop,
            voice::voice_state,
            voice::get_calls,
            voice::voice_join,
            voice::voice_leave,
            voice::voice_mute,
            voice::voice_key,
            #[cfg(any(target_os = "linux", windows))]
            pushkey::try_push_key,
            voice::voice_user_volume,
            voice::voice_devices,
            voice::voice_sound_sources,
            voice::voice_check,
            voice::voice_stop_ringing,
            voice::voice_ring,
            voice::voice_code,
            voice::voice_moderate,
            voice::stage_voice,
            voice::stage_topic,
            voice::set_voice_status,
            voice::play_sound,
            voice::get_sounds,
            voice::voice_camera,
            voice::stream_share,
            voice::stream_watch,
            voice::voice_frames,
            voice::voice_frames_done,
            voice::voice_wants,
            voice::voice_keyframe,
            voice::voice_frame,
        ])
        .build(tauri::generate_context!())
        .expect("Rostfrei konnte nicht gestartet werden");
    app.run(|app, event| {
        // Beim Beenden den Anruf ordentlich verlassen, statt ihn abreißen zu lassen
        if matches!(event, RunEvent::Exit) && voice::in_call(app) {
            voice::quit(app);
        }
    });
}
