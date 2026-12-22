//! Rostfrei Core – eine schlanke Implementierung der Discord-Client-Protokolle
//! (REST-API und Gateway) für Benutzerkonten.
//!
//! Bewusst **nicht** implementiert: Telemetrie (`/science`, `/track`),
//! Experimente, Tracking-IDs. Der Kern spricht ausschließlich mit
//! `discord.com`, `gateway.discord.gg` und Discords Medienservern – auf Wunsch
//! über einen Proxy wie Tor.

pub mod catalog;
pub mod client_info;
pub mod error;
pub mod gateway;
pub mod http;
pub mod i18n;
pub mod interactions;
pub mod manage;
pub mod member_list;
pub mod permissions;
pub mod proxy;
pub mod session;
pub mod snowflake;
pub mod social;
pub mod threads;
mod testserver;
mod util;

pub use client_info::ClientInfo;
pub use error::{Error, Result};
pub use gateway::{GatewayEvent, GatewayHandle, IdentifyOptions};
pub use http::{Http, IndexScope, OutgoingMessage, UploadFile};
pub use proxy::Proxy;
pub use session::Session;

/// Installiert `ring` als Krypto-Backend für rustls. Einmal beim Start aufrufen.
#[allow(deprecated)]
pub fn init_crypto() {
    let _ = rustls::crypto::ring::default_provider().install_default();
}
