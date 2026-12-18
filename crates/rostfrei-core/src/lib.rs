//! Rostfrei Core – eine schlanke Implementierung der Discord-Client-Protokolle
//! (REST-API und Gateway) für Benutzerkonten.
//!
//! Bewusst **nicht** implementiert: Telemetrie (`/science`, `/track`),
//! Experimente, Tracking-IDs. Der Kern spricht ausschließlich mit
//! `discord.com` und `gateway.discord.gg`.

pub mod client_info;
pub mod error;
pub mod gateway;
pub mod http;
pub mod i18n;
pub mod permissions;
pub mod session;
pub mod snowflake;
mod util;

pub use client_info::ClientInfo;
pub use error::{Error, Result};
pub use gateway::{GatewayEvent, GatewayHandle, IdentifyOptions};
pub use http::{Http, OutgoingMessage, UploadFile};
pub use session::Session;

/// Installiert `ring` als Krypto-Backend für rustls. Einmal beim Start aufrufen.
#[allow(deprecated)]
pub fn init_crypto() {
    let _ = rustls::crypto::ring::default_provider().install_default();
}
