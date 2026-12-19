//! Medien-Protokoll `rfmedia`: Bilder und Videos von Discords Medienservern
//! lädt Rostfrei selbst statt die WebView. So gehen auch sie über den Proxy
//! (Tor). Die Oberfläche nutzt das Protokoll, sobald ein Proxy aktiv ist.
//!
//! Adresse: `rfmedia://localhost/<URL, prozentkodiert>` (Linux, macOS) bzw.
//! `http://rfmedia.localhost/<…>` (Windows, Android) – wie `convertFileSrc`.

use rostfrei_core::http::{media_url, ByteRange};
use tauri::http::{header, Method, Request, Response, StatusCode};
use tauri::{Manager, Runtime, UriSchemeContext, UriSchemeResponder};

use crate::state::AppState;

pub const SCHEME: &str = "rfmedia";

pub fn handle<R: Runtime>(ctx: UriSchemeContext<'_, R>, request: Request<Vec<u8>>, responder: UriSchemeResponder) {
    let app = ctx.app_handle().clone();
    tauri::async_runtime::spawn(async move {
        responder.respond(respond(&app, request).await);
    });
}

async fn respond<R: Runtime>(app: &tauri::AppHandle<R>, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let head = request.method() == Method::HEAD;
    if request.method() != Method::GET && !head {
        return status_only(StatusCode::METHOD_NOT_ALLOWED);
    }
    let Some(target) = target_url(request.uri().path()) else {
        return status_only(StatusCode::FORBIDDEN);
    };
    let range = request
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(ByteRange::parse);
    let Some(state) = app.try_state::<AppState>() else {
        return status_only(StatusCode::SERVICE_UNAVAILABLE);
    };
    let media = match state.http.media(&target, range).await {
        Ok(m) => m,
        Err(e) => {
            log::debug!("Medium nicht geladen: {e}");
            return status_only(StatusCode::BAD_GATEWAY);
        }
    };
    let mut builder = Response::builder()
        .status(StatusCode::from_u16(media.status).unwrap_or(StatusCode::BAD_GATEWAY))
        .header(header::CONTENT_TYPE, safe_content_type(media.content_type.as_deref()))
        .header(header::CONTENT_LENGTH, media.body.len())
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, "private, max-age=3600")
        .header("X-Content-Type-Options", "nosniff");
    if let Some(range) = media.content_range.filter(|r| r.len() < 100) {
        builder = builder.header(header::CONTENT_RANGE, range);
    }
    builder
        .body(if head { Vec::new() } else { media.body })
        .unwrap_or_else(|_| status_only(StatusCode::INTERNAL_SERVER_ERROR))
}

/// Ziel-URL aus dem Pfad; nur Discords Medienserver.
fn target_url(path: &str) -> Option<String> {
    let encoded = path.strip_prefix('/')?;
    if encoded.is_empty() || encoded.len() > 4096 {
        return None;
    }
    media_url(&crate::web_login::percent_decode(encoded)).map(|u| u.to_string())
}

/// Nur Bilder, Videos und Töne – nichts, was die WebView als Seite anzeigt.
fn safe_content_type(value: Option<&str>) -> String {
    let value = value.unwrap_or_default().trim();
    let essence = value.split(';').next().unwrap_or_default().trim().to_ascii_lowercase();
    let allowed = ["image/", "video/", "audio/"].iter().any(|p| essence.starts_with(p))
        && essence != "image/svg+xml"
        && essence.bytes().all(|b| b.is_ascii_alphanumeric() || b"/.+-".contains(&b));
    if allowed {
        essence
    } else {
        "application/octet-stream".into()
    }
}

fn status_only(status: StatusCode) -> Response<Vec<u8>> {
    Response::builder().status(status).body(Vec::new()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_targets_like_convert_file_src() {
        // encodeURIComponent("https://cdn.discordapp.com/avatars/1/a.webp?size=64")
        let path = "/https%3A%2F%2Fcdn.discordapp.com%2Favatars%2F1%2Fa.webp%3Fsize%3D64";
        assert_eq!(target_url(path).as_deref(), Some("https://cdn.discordapp.com/avatars/1/a.webp?size=64"));
        assert_eq!(target_url("/https%3A%2F%2Fevil.example%2Fa.png"), None);
        assert_eq!(target_url("/http%3A%2F%2Fcdn.discordapp.com%2Fa.png"), None);
        assert_eq!(target_url("/"), None);
        assert_eq!(target_url("kein-schraegstrich"), None);
    }

    #[test]
    fn content_types_are_restricted() {
        assert_eq!(safe_content_type(Some("image/png")), "image/png");
        assert_eq!(safe_content_type(Some("Video/MP4; codecs=avc1")), "video/mp4");
        assert_eq!(safe_content_type(Some("text/html")), "application/octet-stream");
        assert_eq!(safe_content_type(Some("image/svg+xml")), "application/octet-stream");
        assert_eq!(safe_content_type(None), "application/octet-stream");
    }
}
