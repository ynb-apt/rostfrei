//! Dateien: Anhänge hochladen (mit Fortschritt) und Medien herunterladen.

use std::convert::Infallible;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use bytes::Bytes;
use http_body::{Frame, SizeHint};
use reqwest::header::{HeaderValue, ACCEPT, ACCEPT_ENCODING, ACCEPT_LANGUAGE, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE, RANGE, USER_AGENT};
use reqwest::multipart::{Form, Part};
use reqwest::Method;
use serde_json::{json, Value};

use super::{check_id, Body, Http};
use crate::i18n::{tr, trf};
use crate::{testserver, Error, Result};

/// Alle Dateien einer Nachricht zusammen; was ein Konto wirklich darf, prüft Discord.
pub const MAX_UPLOAD_BYTES: usize = 1024 * 1024 * 1024;
/// Bis hierher passt alles in eine Anfrage an discord.com, Größeres geht gleich an den Upload-Server.
const DIRECT_MAX: usize = 25 * 1024 * 1024;

/// Meldung, wenn die Dateien zusammen [`MAX_UPLOAD_BYTES`] überschreiten.
pub fn upload_too_large() -> String {
    trf("core.error.uploadTooLarge", &[("max", &(MAX_UPLOAD_BYTES >> 20))])
}

/// Größter Abschnitt, den das Medien-Protokoll auf einmal lädt (Videos).
pub const MEDIA_CHUNK: u64 = 4 * 1024 * 1024;
/// Größte Datei, die das Medien-Protokoll am Stück lädt (Bilder).
pub const MEDIA_MAX: u64 = 32 * 1024 * 1024;
/// Sprachpakete zum Übersetzen: eine eigene Vorabversion neben den Rostfrei-Versionen
/// (siehe tools/translation-packs.mjs).
const LANGUAGE_PACKS: &str = "https://github.com/ynb-apt/rostfrei/releases/download/translations-1";
/// Kommt bei einem Sprachpaket so lange nichts, ist die Verbindung tot.
const STALLED: Duration = Duration::from_secs(60);
/// Höchstlänge einer Bildbeschreibung.
pub const ALT_TEXT_MAX: usize = 1024;
/// So viel geht je Schritt hinaus; danach meldet sich die Fortschrittsanzeige.
const STEP: usize = 64 * 1024;

#[derive(Debug, Clone)]
pub struct UploadFile {
    pub name: String,
    pub mime: String,
    pub data: Bytes,
    /// Bildbeschreibung (Alt-Text, höchstens 1024 Zeichen)
    pub description: Option<String>,
    /// Erst nach Antippen sichtbar
    pub spoiler: bool,
}

impl UploadFile {
    /// Dateiname wie hochgeladen: Spoiler tragen zusätzlich das alte `SPOILER_`-Präfix,
    /// damit auch ältere Clients sie verbergen.
    pub fn upload_name(&self) -> String {
        if self.spoiler && !self.name.starts_with("SPOILER_") {
            format!("SPOILER_{}", self.name)
        } else {
            self.name.clone()
        }
    }

    /// Eintrag in `attachments` der Nachricht.
    pub fn attachment_entry(&self, index: usize) -> Value {
        let mut a = json!({"id": index, "filename": self.upload_name()});
        if let Some(d) = self.description.as_deref().map(str::trim).filter(|d| !d.is_empty()) {
            let clean: String = d.chars().map(|c| if c.is_control() { ' ' } else { c }).take(ALT_TEXT_MAX).collect();
            a["description"] = json!(clean);
        }
        if self.spoiler {
            a["is_spoiler"] = json!(true);
        }
        a
    }

    fn mime(&self) -> &str {
        if self.mime.is_empty() {
            "application/octet-stream"
        } else {
            &self.mime
        }
    }
}

/// Meldet, wie viele Bytes eines Uploads schon hinaus sind.
#[derive(Clone)]
pub struct Progress(pub Arc<dyn Fn(u64) + Send + Sync>);

impl std::fmt::Debug for Progress {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Progress")
    }
}

/// Dateiinhalt, der beim Senden mitzählt.
struct Counted {
    data: Bytes,
    sent: Arc<AtomicU64>,
    progress: Option<Progress>,
}

impl Counted {
    fn body(file: &UploadFile, sent: &Arc<AtomicU64>, progress: Option<&Progress>) -> reqwest::Body {
        reqwest::Body::wrap(Self { data: file.data.clone(), sent: sent.clone(), progress: progress.cloned() })
    }
}

impl http_body::Body for Counted {
    type Data = Bytes;
    type Error = Infallible;

    fn poll_frame(mut self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Option<std::result::Result<Frame<Bytes>, Infallible>>> {
        if self.data.is_empty() {
            return Poll::Ready(None);
        }
        let size = self.data.len().min(STEP);
        let step = self.data.split_to(size);
        let total = self.sent.fetch_add(size as u64, Ordering::Relaxed) + size as u64;
        if let Some(p) = &self.progress {
            (p.0)(total);
        }
        Poll::Ready(Some(Ok(Frame::data(step))))
    }

    fn is_end_stream(&self) -> bool {
        self.data.is_empty()
    }

    fn size_hint(&self) -> SizeHint {
        SizeHint::with_exact(self.data.len() as u64)
    }
}

/// Ein Platz auf Discords Upload-Server.
#[derive(Debug, PartialEq)]
struct Slot {
    url: reqwest::Url,
    name: String,
}

/// Antwort auf `POST /channels/{id}/attachments` in der Reihenfolge der Dateien.
fn slots(v: &Value, count: usize) -> Option<Vec<Slot>> {
    let list = v["attachments"].as_array()?;
    (0..count)
        .map(|i| {
            let a = list
                .iter()
                .find(|a| a["id"].as_u64() == Some(i as u64) || a["id"].as_str() == Some(i.to_string().as_str()))
                .or_else(|| list.get(i).filter(|a| a["id"].is_null()))?;
            let url = reqwest::Url::parse(a["upload_url"].as_str()?).ok()?;
            let secure = url.scheme() == "https" || testserver::addresses().is_some();
            secure.then(|| Some(Slot { url, name: a["upload_filename"].as_str()?.to_string() }))?
        })
        .collect()
}

/// Nimmt Discord die Dateien nicht direkt an (zu groß, falsche Form), bleibt der Upload-Server.
fn needs_slots(e: &Error) -> bool {
    matches!(e, Error::Api { status: 400 | 413 | 415, .. })
}

/// Byte-Bereich einer Medienanfrage (HTTP `Range`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ByteRange {
    /// Ab `start`, optional bis einschließlich `end`
    From(u64, Option<u64>),
    /// Die letzten n Bytes
    Last(u64),
}

impl ByteRange {
    /// Liest `bytes=0-99`, `bytes=100-` oder `bytes=-500` (nur der erste Bereich).
    pub fn parse(header: &str) -> Option<Self> {
        let spec = header.trim().strip_prefix("bytes=")?.split(',').next()?.trim();
        let (start, end) = spec.split_once('-')?;
        let (start, end) = (start.trim(), end.trim());
        if start.is_empty() {
            return end.parse().ok().filter(|n| *n > 0).map(ByteRange::Last);
        }
        let start: u64 = start.parse().ok()?;
        let end = if end.is_empty() { None } else { Some(end.parse().ok()?) };
        if end.is_some_and(|e| e < start) {
            return None;
        }
        Some(ByteRange::From(start, end))
    }

    /// Als `Range`-Wert, auf höchstens [`MEDIA_CHUNK`] Bytes begrenzt.
    fn header_value(self) -> String {
        match self {
            ByteRange::From(start, end) => {
                let last = start.saturating_add(MEDIA_CHUNK - 1);
                format!("bytes={start}-{}", end.map_or(last, |e| e.min(last)))
            }
            ByteRange::Last(n) => format!("bytes=-{}", n.min(MEDIA_CHUNK)),
        }
    }
}

/// Antwort eines Medienservers für das Medien-Protokoll der Oberfläche.
#[derive(Debug)]
pub struct Media {
    pub status: u16,
    pub content_type: Option<String>,
    pub content_range: Option<String>,
    pub body: Vec<u8>,
}

/// Erlaubt nur Discords Medienserver (wie die CSP der Oberfläche).
pub fn media_url(url: &str) -> Option<reqwest::Url> {
    let parsed = reqwest::Url::parse(url).ok()?;
    let host = parsed.host_str()?;
    let allowed = host == "cdn.discordapp.com" || (host.ends_with(".discordapp.net") && host.len() > ".discordapp.net".len());
    (parsed.scheme() == "https"
        && allowed
        && parsed.port().is_none()
        && parsed.username().is_empty()
        && parsed.password().is_none())
    .then_some(parsed)
}

impl Http {
    /// JSON und Dateien schicken; `progress` erfährt die gesendeten Bytes.
    ///
    /// Kleines geht in einer Anfrage an discord.com. Lehnt Discord das ab oder sind
    /// die Dateien groß, geht es wie im offiziellen Client über Discords Upload-Server.
    pub(super) async fn upload(
        &self,
        channel_id: &str,
        path: &str,
        payload: Value,
        files: &[UploadFile],
        progress: Option<&Progress>,
    ) -> Result<Value> {
        let mut refused = None;
        if files.iter().map(|f| f.data.len()).sum::<usize>() <= DIRECT_MAX {
            match self.multipart(path, &payload, files, progress).await {
                Err(e) if needs_slots(&e) => {
                    log::info!("Direkter Upload abgelehnt ({e}), weiter über den Upload-Server");
                    refused = Some(e);
                }
                other => return other,
            }
        }
        let names = match self.send_to_slots(channel_id, files, progress).await {
            Ok(names) => names,
            // Der erste Grund sagt mehr („Datei zu groß“)
            Err(e @ Error::Api { .. }) => return Err(refused.unwrap_or(e)),
            Err(e) => return Err(e),
        };
        let mut payload = payload;
        for (i, name) in names.into_iter().enumerate() {
            // Beiträge im Forum tragen ihre Anhänge in `message`
            let list = if payload["message"].is_object() { &mut payload["message"]["attachments"] } else { &mut payload["attachments"] };
            list[i]["uploaded_filename"] = json!(name);
        }
        self.request(Method::POST, path, Body::Json(&payload)).await
    }

    pub(super) async fn multipart(&self, path: &str, payload: &Value, files: &[UploadFile], progress: Option<&Progress>) -> Result<Value> {
        let payload_text = payload.to_string();
        let build = move || -> Result<Form> {
            let sent = Arc::new(AtomicU64::new(0));
            let mut form = Form::new().text("payload_json", payload_text.clone());
            for (i, f) in files.iter().enumerate() {
                let part = Part::stream_with_length(Counted::body(f, &sent, progress), f.data.len() as u64)
                    .file_name(f.upload_name())
                    .mime_str(f.mime())?;
                form = form.part(format!("files[{i}]"), part);
            }
            Ok(form)
        };
        self.request(Method::POST, path, Body::Multipart(&build, upload_time(files))).await
    }

    /// Holt Plätze auf dem Upload-Server und füllt sie. Dorthin gehen weder Token noch Kennung.
    async fn send_to_slots(&self, channel_id: &str, files: &[UploadFile], progress: Option<&Progress>) -> Result<Vec<String>> {
        check_id(channel_id)?;
        let list: Vec<Value> = files
            .iter()
            .enumerate()
            .map(|(i, f)| json!({"id": i.to_string(), "filename": f.upload_name(), "file_size": f.data.len()}))
            .collect();
        let v = self.request(Method::POST, &format!("/channels/{channel_id}/attachments"), Body::Json(&json!({"files": list}))).await?;
        let slots = slots(&v, files.len()).ok_or_else(|| Error::Other(tr("core.error.uploadRefused")))?;
        let sent = Arc::new(AtomicU64::new(0));
        for (slot, f) in slots.iter().zip(files) {
            let resp = self
                .client()
                .put(slot.url.clone())
                .timeout(upload_time(files))
                .header(CONTENT_TYPE, f.mime())
                .header(CONTENT_LENGTH, f.data.len())
                .body(Counted::body(f, &sent, progress))
                .send()
                .await
                .map_err(|e| self.network_error(e))?;
            if !resp.status().is_success() {
                log::warn!("Upload-Server antwortet mit {}", resp.status());
                return Err(Error::Other(tr("core.error.uploadRefused")));
            }
        }
        Ok(slots.into_iter().map(|s| s.name).collect())
    }

    /// Lädt ein Bild oder Video von Discords Medienservern – ohne Token,
    /// aber auf demselben Weg (Proxy) wie alle anderen Anfragen.
    /// `range`: höchstens [`MEDIA_CHUNK`] Bytes auf einmal (Videos).
    pub async fn media(&self, url: &str, range: Option<ByteRange>) -> Result<Media> {
        let mut req = self.media_request(url, Duration::from_secs(120))?;
        if let Some(range) = range {
            req = req.header(RANGE, range.header_value());
        }
        let mut resp = req.send().await.map_err(|e| self.network_error(e))?;
        let header = |name| resp.headers().get(name).and_then(|v: &HeaderValue| v.to_str().ok()).map(str::to_string);
        let content_type = header(CONTENT_TYPE);
        let content_range = header(CONTENT_RANGE);
        let status = resp.status().as_u16();
        if resp.content_length().is_some_and(|len| len > MEDIA_MAX) {
            return Err(Error::Invalid(tr("core.error.mediaTooLarge")));
        }
        let mut body = Vec::new();
        while let Some(chunk) = resp.chunk().await.map_err(|e| self.network_error(e))? {
            if (body.len() + chunk.len()) as u64 > MEDIA_MAX {
                return Err(Error::Invalid(tr("core.error.mediaTooLarge")));
            }
            body.extend_from_slice(&chunk);
        }
        Ok(Media { status, content_type, content_range, body })
    }

    /// Lädt eine Datei stückweise (Downloads) – ebenfalls ohne Token und über den
    /// Proxy. `sink` bekommt jedes Stück und die Gesamtgröße, soweit bekannt.
    /// Liefert den Medientyp.
    pub async fn download(&self, url: &str, mut sink: impl FnMut(&[u8], Option<u64>) -> Result<()>) -> Result<Option<String>> {
        let mut resp = self.media_request(url, Duration::from_secs(6 * 3600))?.send().await.map_err(|e| self.network_error(e))?;
        if !resp.status().is_success() {
            return Err(Error::from_api(resp.status().as_u16(), &Value::Null));
        }
        let mime = resp.headers().get(CONTENT_TYPE).and_then(|v| v.to_str().ok()).map(str::to_string);
        let total = resp.content_length();
        sink(&[], total)?;
        while let Some(chunk) = resp.chunk().await.map_err(|e| self.network_error(e))? {
            sink(&chunk, total)?;
        }
        Ok(mime)
    }

    /// Lädt ein Sprachpaket zum Übersetzen – ohne Token und ohne Kennung des Discord-Clients,
    /// aber über denselben Proxy. `name` wie `de-en`.
    pub async fn language_pack(&self, name: &str, mut sink: impl FnMut(&[u8]) -> Result<()>) -> Result<()> {
        if name.is_empty() || !name.bytes().all(|b| b.is_ascii_alphabetic() || b == b'-') {
            return Err(Error::Invalid(tr("core.error.badInput")));
        }
        let folder = match testserver::addresses() {
            Some((rest, _)) => format!("{rest}/translations"),
            None => LANGUAGE_PACKS.to_string(),
        };
        let request = self
            .client()
            .get(format!("{folder}/{name}.zst"))
            .timeout(Duration::from_secs(6 * 3600))
            .header(USER_AGENT, "Rostfrei")
            .header(ACCEPT, "*/*")
            .header(ACCEPT_ENCODING, "identity");
        let stalled = |_| Error::Other(tr("core.translate.stalled"));
        let mut resp = tokio::time::timeout(STALLED, request.send()).await.map_err(stalled)?.map_err(|e| self.network_error(e))?;
        if !resp.status().is_success() {
            return Err(Error::Other(trf("core.translate.unavailable", &[("status", &resp.status().as_u16())])));
        }
        while let Some(chunk) = tokio::time::timeout(STALLED, resp.chunk()).await.map_err(stalled)?.map_err(|e| self.network_error(e))? {
            sink(&chunk)?;
        }
        Ok(())
    }

    fn media_request(&self, url: &str, timeout: Duration) -> Result<reqwest::RequestBuilder> {
        let url = testserver::media(media_url(url).ok_or_else(|| Error::Invalid(tr("core.error.invalidLink")))?);
        let identity = self.identity();
        let mut req = self.client().get(url).timeout(timeout).header(ACCEPT, "*/*").header(ACCEPT_ENCODING, "identity");
        for name in [USER_AGENT, ACCEPT_LANGUAGE] {
            if let Some(value) = identity.get(&name) {
                req = req.header(name.clone(), value.clone());
            }
        }
        Ok(req)
    }
}

/// Zeitgrenze eines Uploads: auch 500 MB über eine langsame Leitung (oder Tor) sollen durchgehen.
fn upload_time(files: &[UploadFile]) -> Duration {
    let bytes: usize = files.iter().map(|f| f.data.len()).sum();
    Duration::from_secs(90 + (bytes / (32 * 1024)) as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(name: &str, size: usize) -> UploadFile {
        UploadFile { name: name.into(), mime: String::new(), data: Bytes::from(vec![7; size]), description: None, spoiler: false }
    }

    #[test]
    fn only_discord_media_servers() {
        for ok in [
            "https://cdn.discordapp.com/avatars/1/abc.webp?size=64",
            "https://media.discordapp.net/attachments/1/2/bild.png?ex=1&is=2&hm=3",
            "https://images-ext-1.discordapp.net/external/abc/https/example.com/a.png",
        ] {
            assert!(media_url(ok).is_some(), "{ok}");
        }
        for bad in [
            "http://cdn.discordapp.com/a.png",
            "https://cdn.discordapp.com.evil.example/a.png",
            "https://discordapp.net/a.png",
            "https://evil.example/?https://cdn.discordapp.com/",
            "https://cdn.discordapp.com:8443/a.png",
            "https://user@cdn.discordapp.com/a.png",
            "https://discord.com/api/v9/users/@me",
            "rfmedia://localhost/x",
        ] {
            assert!(media_url(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn byte_ranges_are_limited() {
        assert_eq!(ByteRange::parse("bytes=0-99"), Some(ByteRange::From(0, Some(99))));
        assert_eq!(ByteRange::parse("bytes=100-"), Some(ByteRange::From(100, None)));
        assert_eq!(ByteRange::parse("bytes=-500"), Some(ByteRange::Last(500)));
        assert_eq!(ByteRange::parse("bytes=5-6, 9-10"), Some(ByteRange::From(5, Some(6))));
        for bad in ["bytes=9-1", "bytes=a-", "items=0-1", "bytes=-0", "bytes=-", ""] {
            assert_eq!(ByteRange::parse(bad), None, "{bad}");
        }
        assert_eq!(ByteRange::From(0, None).header_value(), format!("bytes=0-{}", MEDIA_CHUNK - 1));
        assert_eq!(ByteRange::From(10, Some(20)).header_value(), "bytes=10-20");
        assert_eq!(ByteRange::From(0, Some(u64::MAX)).header_value(), format!("bytes=0-{}", MEDIA_CHUNK - 1));
        assert_eq!(ByteRange::Last(u64::MAX).header_value(), format!("bytes=-{MEDIA_CHUNK}"));
    }

    #[test]
    fn slots_in_file_order() {
        let v = json!({"attachments": [
            {"id": "1", "upload_url": "https://upload.example/b", "upload_filename": "x/b.png"},
            {"id": 0, "upload_url": "https://upload.example/a", "upload_filename": "x/a.png"},
        ]});
        let names: Vec<String> = slots(&v, 2).expect("Plätze").into_iter().map(|s| s.name).collect();
        assert_eq!(names, ["x/a.png", "x/b.png"]);
        assert_eq!(slots(&v, 3), None);
        assert_eq!(slots(&json!({"attachments": [{"id": "0", "upload_url": "http://upload.example/a", "upload_filename": "a"}]}), 1), None);
    }

    #[tokio::test]
    async fn counts_what_was_sent() {
        use http_body::Body as _;
        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        let log = seen.clone();
        let progress = Progress(Arc::new(move |n| log.lock().expect("Liste").push(n)));
        let f = file("a.bin", STEP * 2 + 5);
        let sent = Arc::new(AtomicU64::new(100));
        let mut body = Box::pin(Counted { data: f.data.clone(), sent, progress: Some(progress) });
        assert_eq!(body.size_hint().exact(), Some((STEP * 2 + 5) as u64));
        let mut total = 0;
        while let Some(frame) = std::future::poll_fn(|cx| body.as_mut().poll_frame(cx)).await {
            total += frame.expect("Stück").into_data().expect("Daten").len();
        }
        assert_eq!(total, STEP * 2 + 5);
        let step = STEP as u64;
        assert_eq!(*seen.lock().expect("Liste"), [100 + step, 100 + 2 * step, 105 + 2 * step]);
    }

    #[test]
    fn big_uploads_get_more_time() {
        assert_eq!(upload_time(&[]).as_secs(), 90);
        assert!(upload_time(&[file("a", 10 * 1024 * 1024)]).as_secs() > 300);
    }
}
