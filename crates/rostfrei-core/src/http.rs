//! REST-Client für die Discord-API (v9, wie der Web-Client).

use std::sync::RwLock;
use std::time::Duration;

use reqwest::header::{
    HeaderMap, HeaderName, HeaderValue, ACCEPT, ACCEPT_ENCODING, ACCEPT_LANGUAGE, AUTHORIZATION, CONTENT_RANGE,
    CONTENT_TYPE, RANGE, USER_AGENT,
};
use reqwest::multipart::{Form, Part};
use reqwest::{Method, StatusCode};
use serde_json::{json, Value};

use crate::i18n::{tr, trf};
use crate::proxy::Proxy;
use crate::snowflake;
use crate::util::encode_path_segment;
use crate::{ClientInfo, Error, Result};

pub const API_BASE: &str = "https://discord.com/api/v9";
/// Die Loginseite nennt die Build-Nummer des aktuellen Web-Clients.
const LOGIN_PAGE: &str = "https://discord.com/login";
/// Upload-Grenze für Konten ohne Nitro.
pub const MAX_UPLOAD_BYTES: usize = 10 * 1024 * 1024;
/// Prüft auf Wunsch, ob der Verkehr wirklich über Tor geht.
const TOR_CHECK: &str = "https://check.torproject.org/api/ip";
/// Größter Abschnitt, den das Medien-Protokoll auf einmal lädt (Videos).
pub const MEDIA_CHUNK: u64 = 4 * 1024 * 1024;
/// Größte Datei, die das Medien-Protokoll am Stück lädt (Bilder).
pub const MEDIA_MAX: u64 = 32 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct UploadFile {
    pub name: String,
    pub mime: String,
    pub data: Vec<u8>,
    /// Bildbeschreibung (Alt-Text, höchstens 1024 Zeichen)
    pub description: Option<String>,
    /// Erst nach Antippen sichtbar
    pub spoiler: bool,
}

/// Höchstlänge einer Bildbeschreibung.
pub const ALT_TEXT_MAX: usize = 1024;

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
}

#[derive(Debug, Clone, Default)]
pub struct OutgoingMessage {
    pub content: String,
    pub nonce: Option<String>,
    pub reply_to: Option<String>,
    pub guild_id: Option<String>,
    pub files: Vec<UploadFile>,
    /// Bis zu drei Sticker (Nachricht darf dann leer sein)
    pub sticker_ids: Vec<String>,
    /// Umfrage (geprüft mit `manage::poll_body`; Nachricht darf dann leer sein)
    pub poll: Option<Value>,
}

/// Welche Nachrichten eines Kanals geladen werden.
#[derive(Debug, Clone, Copy)]
pub enum Page<'a> {
    Latest,
    Before(&'a str),
    After(&'a str),
    Around(&'a str),
}

/// Welcher Befehlsindex geladen wird.
#[derive(Debug, Clone, Copy)]
pub enum IndexScope<'a> {
    /// Apps, die auf dem Server installiert sind
    Guild(&'a str),
    /// Direktnachricht mit einem Bot bzw. Apps einer Gruppen-DM
    Channel(&'a str),
    /// Apps, die man selbst zum Konto hinzugefügt hat
    User,
}

/// Wo gesucht wird: ganzer Server (optional nur ein Kanal) oder eine Direktnachricht.
#[derive(Debug, Clone, Copy)]
pub enum SearchScope<'a> {
    Guild { guild_id: &'a str, channel_id: Option<&'a str> },
    Channel(&'a str),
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

enum Body<'a> {
    None,
    Json(&'a Value),
    Multipart(&'a (dyn Fn() -> Result<Form> + Sync)),
}

pub struct Http {
    /// Wird beim Wechsel des Proxys ersetzt.
    client: RwLock<reqwest::Client>,
    proxy: RwLock<Option<Proxy>>,
    token: RwLock<Option<String>>,
    /// Kennung des Clients (User-Agent, Super-Properties, Sprache) für jede Anfrage.
    identity: RwLock<HeaderMap>,
}

impl Http {
    pub fn new(info: &ClientInfo, proxy: Option<Proxy>) -> Result<Self> {
        Ok(Self {
            client: RwLock::new(build_client(proxy.as_ref())?),
            proxy: RwLock::new(proxy),
            token: RwLock::new(None),
            identity: RwLock::new(identity_headers(info)),
        })
    }

    /// Ab sofort alle Anfragen über diesen Proxy (oder direkt bei `None`).
    pub fn set_proxy(&self, proxy: Option<Proxy>) -> Result<()> {
        let client = build_client(proxy.as_ref())?;
        *self.client.write().unwrap_or_else(|e| e.into_inner()) = client;
        *self.proxy.write().unwrap_or_else(|e| e.into_inner()) = proxy;
        Ok(())
    }

    pub fn proxy(&self) -> Option<Proxy> {
        self.proxy.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn client(&self) -> reqwest::Client {
        self.client.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// Scheitert der Weg über den Proxy, soll die Meldung das sagen.
    fn network_error(&self, e: reqwest::Error) -> Error {
        let Some(proxy) = self.proxy().filter(|_| e.is_connect()) else {
            return Error::Network(e);
        };
        // hyper-util reicht den eigentlichen io::Error nicht als `source` weiter.
        if format!("{e:?}").contains("ConnectionRefused") {
            return Error::Other(trf("core.proxy.unreachable", &[("address", &proxy.address())]));
        }
        let mut deepest: &(dyn std::error::Error + 'static) = &e;
        while let Some(next) = deepest.source() {
            deepest = next;
        }
        Error::Other(trf("core.proxy.failed", &[("code", &deepest)]))
    }

    /// Kennung wechseln, z. B. auf die des Browsers, in dem man sich angemeldet hat.
    pub fn set_client_info(&self, info: &ClientInfo) {
        *self.identity.write().unwrap_or_else(|e| e.into_inner()) = identity_headers(info);
    }

    fn identity(&self) -> HeaderMap {
        self.identity.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn set_token(&self, token: Option<String>) {
        *self.token.write().unwrap_or_else(|e| e.into_inner()) = token;
    }

    pub fn has_token(&self) -> bool {
        self.token.read().map(|t| t.is_some()).unwrap_or(false)
    }

    pub fn token(&self) -> Option<String> {
        self.token.read().ok().and_then(|t| t.clone())
    }

    async fn request(&self, method: Method, path: &str, body: Body<'_>) -> Result<Value> {
        self.request_ctx(method, path, body, None).await
    }

    /// Wie [`Self::request`], mit `X-Context-Properties` (wo in Discords Client die
    /// Aktion ausgelöst wurde) – so schickt es auch der offizielle Client mit.
    async fn request_ctx(&self, method: Method, path: &str, body: Body<'_>, context: Option<&Value>) -> Result<Value> {
        self.request_full(method, path, body, context, None).await
    }

    /// Mit Grund fürs Audit-Log des Servers (`X-Audit-Log-Reason`, schon URL-kodiert).
    async fn request_reason(&self, method: Method, path: &str, body: Body<'_>, reason: Option<&str>) -> Result<Value> {
        self.request_full(method, path, body, None, reason).await
    }

    async fn request_full(
        &self,
        method: Method,
        path: &str,
        body: Body<'_>,
        context: Option<&Value>,
        reason: Option<&str>,
    ) -> Result<Value> {
        use base64::Engine as _;
        let url = format!("{API_BASE}{path}");
        let context = context.map(|c| base64::engine::general_purpose::STANDARD.encode(c.to_string()));
        let mut attempt = 0u32;
        loop {
            attempt += 1;
            let mut req = self.client().request(method.clone(), &url).headers(self.identity());
            if let Some(token) = self.token() {
                req = req.header(AUTHORIZATION, token);
            }
            if let Some(c) = &context {
                req = req.header("X-Context-Properties", c);
            }
            if let Some(r) = reason {
                req = req.header("X-Audit-Log-Reason", r);
            }
            req = match &body {
                Body::None => req,
                Body::Json(v) => req.json(v),
                Body::Multipart(build) => req.multipart(build()?),
            };

            let resp = req.send().await.map_err(|e| self.network_error(e))?;
            let status = resp.status();

            if status == StatusCode::TOO_MANY_REQUESTS {
                let header_wait = resp
                    .headers()
                    .get("retry-after")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|s| s.parse::<f64>().ok());
                let body: Value = resp.json().await.unwrap_or(Value::Null);
                let wait = body["retry_after"].as_f64().or(header_wait).unwrap_or(1.0);
                if attempt < 3 && wait <= 10.0 {
                    log::warn!("Rate-Limit auf {path}, warte {wait:.2}s");
                    tokio::time::sleep(Duration::from_secs_f64(wait + 0.1)).await;
                    continue;
                }
                return Err(Error::RateLimited(wait));
            }
            if status == StatusCode::NO_CONTENT {
                return Ok(Value::Null);
            }

            let bytes = resp.bytes().await?;
            let json: Value = if bytes.is_empty() {
                Value::Null
            } else {
                serde_json::from_slice(&bytes).unwrap_or(Value::Null)
            };
            if status.is_success() {
                return Ok(json);
            }
            if status == StatusCode::UNAUTHORIZED {
                return Err(Error::Unauthorized);
            }
            return Err(Error::from_api(status.as_u16(), &json));
        }
    }

    async fn get(&self, path: &str) -> Result<Value> {
        self.request(Method::GET, path, Body::None).await
    }

    // ---------------------------------------------------------------- Konto

    pub async fn current_user(&self) -> Result<Value> {
        self.get("/users/@me").await
    }

    /// Build-Nummer des aktuellen Web-Clients, von der öffentlichen Loginseite
    /// (ohne Token). `None`, wenn sie nicht zu ermitteln ist.
    pub async fn web_build_number(&self) -> Option<u64> {
        let identity = self.identity();
        let mut req = self
            .client()
            .get(LOGIN_PAGE)
            .timeout(Duration::from_secs(8))
            .header(ACCEPT, "text/html,application/xhtml+xml");
        for name in [USER_AGENT, ACCEPT_LANGUAGE] {
            if let Some(value) = identity.get(&name) {
                req = req.header(name.clone(), value.clone());
            }
        }
        let resp = req.send().await.ok()?;
        if !resp.status().is_success() {
            return None;
        }
        parse_build_number(&resp.text().await.ok()?)
    }

    /// Meldet die aktuelle Sitzung serverseitig ab (Token wird ungültig).
    pub async fn logout(&self) -> Result<()> {
        let body = json!({"provider": null, "voip_provider": null});
        self.request(Method::POST, "/auth/logout", Body::Json(&body))
            .await
            .map(|_| ())
    }

    // ------------------------------------------------------------ Nachrichten

    pub async fn messages(&self, channel_id: &str, page: Page<'_>, limit: u8) -> Result<Vec<Value>> {
        check_id(channel_id)?;
        let mut path = format!("/channels/{channel_id}/messages?limit={}", limit.clamp(1, 100));
        let anchor = match page {
            Page::Latest => None,
            Page::Before(id) => Some(("before", id)),
            Page::After(id) => Some(("after", id)),
            Page::Around(id) => Some(("around", id)),
        };
        if let Some((key, id)) = anchor {
            check_id(id)?;
            path.push_str(&format!("&{key}={id}"));
        }
        let v = self.get(&path).await?;
        match v {
            Value::Array(a) => Ok(a),
            _ => Ok(Vec::new()),
        }
    }

    /// Volltextsuche. Antwortet Discord mit `code` 110000, baut es den
    /// Suchindex gerade auf (`retry_after` Sekunden warten).
    pub async fn search(&self, scope: SearchScope<'_>, content: &str, author_id: Option<&str>, offset: u32) -> Result<Value> {
        let content: String = content.trim().chars().take(512).collect();
        let mut query = String::new();
        if !content.is_empty() {
            query.push_str(&format!("&content={}", encode_path_segment(&content)));
        }
        if let Some(author) = author_id {
            check_id(author)?;
            query.push_str(&format!("&author_id={author}"));
        }
        if query.is_empty() {
            return Err(Error::Invalid(tr("core.error.searchEmpty")));
        }
        if offset > 0 {
            query.push_str(&format!("&offset={}", offset.min(9975)));
        }
        let path = match scope {
            SearchScope::Guild { guild_id, channel_id } => {
                check_id(guild_id)?;
                if let Some(c) = channel_id {
                    check_id(c)?;
                    query.push_str(&format!("&channel_id={c}"));
                }
                format!("/guilds/{guild_id}/messages/search?{}", &query[1..])
            }
            SearchScope::Channel(channel_id) => {
                check_id(channel_id)?;
                format!("/channels/{channel_id}/messages/search?{}", &query[1..])
            }
        };
        self.get(&path).await
    }

    /// Angeheftete Nachrichten (neuere API, sonst die alte).
    pub async fn pins(&self, channel_id: &str) -> Result<Vec<Value>> {
        check_id(channel_id)?;
        match self.get(&format!("/channels/{channel_id}/messages/pins?limit=50")).await {
            Ok(v) => Ok(v["items"]
                .as_array()
                .map(|items| items.iter().filter_map(|i| i.get("message").cloned()).collect())
                .unwrap_or_default()),
            Err(e) if is_unknown_route(&e) => match self.get(&format!("/channels/{channel_id}/pins")).await? {
                Value::Array(a) => Ok(a),
                _ => Ok(Vec::new()),
            },
            Err(e) => Err(e),
        }
    }

    pub async fn set_pinned(&self, channel_id: &str, message_id: &str, pinned: bool) -> Result<()> {
        check_id(channel_id)?;
        check_id(message_id)?;
        let method = if pinned { Method::PUT } else { Method::DELETE };
        let path = format!("/channels/{channel_id}/messages/pins/{message_id}");
        match self.request(method.clone(), &path, Body::None).await {
            Err(e) if is_unknown_route(&e) => self
                .request(method, &format!("/channels/{channel_id}/pins/{message_id}"), Body::None)
                .await
                .map(|_| ()),
            other => other.map(|_| ()),
        }
    }

    /// Profil wie im Profil-Popup des Web-Clients (Bio, Pronomen, gemeinsame Server).
    pub async fn user_profile(&self, user_id: &str, guild_id: Option<&str>) -> Result<Value> {
        check_id(user_id)?;
        let mut path = format!(
            "/users/{user_id}/profile?with_mutual_guilds=true&with_mutual_friends=false&with_mutual_friends_count=false"
        );
        if let Some(g) = guild_id {
            check_id(g)?;
            path.push_str(&format!("&guild_id={g}"));
        }
        self.get(&path).await
    }

    /// Öffnet (oder findet) die Direktnachricht mit einem Nutzer.
    pub async fn open_dm(&self, user_id: &str) -> Result<Value> {
        check_id(user_id)?;
        let body = json!({ "recipients": [user_id] });
        self.request(Method::POST, "/users/@me/channels", Body::Json(&body)).await
    }

    // ---------------------------------------------------------------- Threads

    /// Threads eines Kanals oder Beiträge eines Forums, neueste Aktivität zuerst.
    /// Antwort: `{ threads, members, has_more, total_results, first_messages }`.
    pub async fn search_threads(&self, channel_id: &str, archived: bool, offset: u32) -> Result<Value> {
        check_id(channel_id)?;
        let offset = offset.min(9975);
        self.get(&format!(
            "/channels/{channel_id}/threads/search?archived={archived}&sort_by=last_message_time&sort_order=desc&limit=25&offset={offset}"
        ))
        .await
    }

    pub async fn channel(&self, channel_id: &str) -> Result<Value> {
        check_id(channel_id)?;
        self.get(&format!("/channels/{channel_id}")).await
    }

    /// Einem Thread beitreten (`true`) oder ihn verlassen.
    pub async fn set_thread_membership(&self, thread_id: &str, join: bool) -> Result<()> {
        check_id(thread_id)?;
        let method = if join { Method::PUT } else { Method::DELETE };
        self.request(method, &format!("/channels/{thread_id}/thread-members/@me"), Body::None)
            .await
            .map(|_| ())
    }

    /// Thread zu einer Nachricht oder (ohne Nachricht) einen neuen öffentlichen Thread.
    pub async fn create_thread(&self, channel_id: &str, message_id: Option<&str>, name: &str) -> Result<Value> {
        check_id(channel_id)?;
        let name = crate::threads::clean_name(name).ok_or_else(|| Error::Other(tr("core.error.badThreadName")))?;
        match message_id {
            Some(mid) => {
                check_id(mid)?;
                let body = json!({ "name": name, "auto_archive_duration": 1440 });
                self.request(Method::POST, &format!("/channels/{channel_id}/messages/{mid}/threads"), Body::Json(&body))
                    .await
            }
            None => {
                let body = json!({ "name": name, "type": 11, "auto_archive_duration": 1440 });
                self.request(Method::POST, &format!("/channels/{channel_id}/threads"), Body::Json(&body)).await
            }
        }
    }

    /// Neuer Beitrag in einem Forum: Titel, erste Nachricht und Tags.
    pub async fn create_forum_post(&self, channel_id: &str, name: &str, content: &str, tags: &[String]) -> Result<Value> {
        check_id(channel_id)?;
        let name = crate::threads::clean_name(name).ok_or_else(|| Error::Other(tr("core.error.badThreadName")))?;
        let content = content.trim();
        if content.is_empty() {
            return Err(Error::Other(tr("core.error.emptyMessage")));
        }
        for t in tags {
            check_id(t)?;
        }
        let body = json!({
            "name": name,
            "auto_archive_duration": 1440,
            "applied_tags": tags.iter().take(5).collect::<Vec<_>>(),
            "message": { "content": content },
        });
        self.request(Method::POST, &format!("/channels/{channel_id}/threads"), Body::Json(&body)).await
    }

    // ---------------------------------------------------------------- Freunde

    /// Nimmt eine Freundschaftsanfrage an.
    pub async fn accept_friend(&self, user_id: &str) -> Result<()> {
        check_id(user_id)?;
        let ctx = json!({ "location": "Friends" });
        self.request_ctx(Method::PUT, &format!("/users/@me/relationships/{user_id}"), Body::Json(&json!({})), Some(&ctx))
            .await
            .map(|_| ())
    }

    /// Entfernt eine Beziehung: Freund entfernen, Anfrage ablehnen oder
    /// zurückziehen, Blockierung aufheben.
    pub async fn remove_relationship(&self, user_id: &str) -> Result<()> {
        check_id(user_id)?;
        let ctx = json!({ "location": "Friends" });
        self.request_ctx(Method::DELETE, &format!("/users/@me/relationships/{user_id}"), Body::None, Some(&ctx))
            .await
            .map(|_| ())
    }

    /// Schickt eine Freundschaftsanfrage an einen Benutzernamen.
    pub async fn send_friend_request(&self, name: &str) -> Result<()> {
        let (username, discriminator) =
            crate::social::parse_friend_name(name).ok_or_else(|| Error::Other(tr("core.error.badUsername")))?;
        let body = json!({ "username": username, "discriminator": discriminator });
        let ctx = json!({ "location": "Add Friend" });
        match self.request_ctx(Method::POST, "/users/@me/relationships", Body::Json(&body), Some(&ctx)).await {
            Ok(_) => Ok(()),
            // Captchas löst Rostfrei nicht – das geht nur in Discords eigener App
            Err(Error::Api { code: -1, .. }) => Err(Error::Other(tr("core.error.friendCaptcha"))),
            Err(e) => Err(e),
        }
    }

    /// Stimme in einer Umfrage abgeben; leere Liste nimmt die Stimme zurück.
    pub async fn poll_vote(&self, channel_id: &str, message_id: &str, answer_ids: &[u32]) -> Result<()> {
        check_id(channel_id)?;
        check_id(message_id)?;
        let ids: Vec<String> = answer_ids.iter().take(10).map(u32::to_string).collect();
        let body = json!({ "answer_ids": ids });
        self.request(
            Method::PUT,
            &format!("/channels/{channel_id}/polls/{message_id}/answers/@me"),
            Body::Json(&body),
        )
        .await
        .map(|_| ())
    }

    // ---------------------------------------------------------------- Medien

    /// Lädt ein Bild oder Video von Discords Medienservern – ohne Token,
    /// aber auf demselben Weg (Proxy) wie alle anderen Anfragen.
    /// `range`: höchstens [`MEDIA_CHUNK`] Bytes auf einmal (Videos).
    pub async fn media(&self, url: &str, range: Option<ByteRange>) -> Result<Media> {
        let url = media_url(url).ok_or_else(|| Error::Invalid(tr("core.error.invalidLink")))?;
        let identity = self.identity();
        let mut req = self
            .client()
            .get(url)
            .timeout(Duration::from_secs(120))
            .header(ACCEPT, "*/*")
            .header(ACCEPT_ENCODING, "identity");
        for name in [USER_AGENT, ACCEPT_LANGUAGE] {
            if let Some(value) = identity.get(&name) {
                req = req.header(name.clone(), value.clone());
            }
        }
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

    /// Fragt beim Tor-Projekt nach, ob Anfragen über Tor ankommen. Nur auf
    /// ausdrücklichen Wunsch; schickt weder Token noch Kennung mit.
    pub async fn tor_check(&self) -> Result<(bool, String)> {
        let resp = self
            .client()
            .get(TOR_CHECK)
            .timeout(Duration::from_secs(45))
            .header(ACCEPT, "application/json")
            .send()
            .await
            .map_err(|e| self.network_error(e))?;
        let v: Value = resp.json().await.map_err(|e| self.network_error(e))?;
        let ip = v["IP"].as_str().unwrap_or_default();
        let ip: String = ip.chars().filter(|c| c.is_ascii_hexdigit() || matches!(c, '.' | ':')).take(45).collect();
        Ok((v["IsTor"].as_bool().unwrap_or(false), ip))
    }

    pub async fn send_message(&self, channel_id: &str, msg: OutgoingMessage) -> Result<Value> {
        check_id(channel_id)?;
        if msg.content.trim().is_empty() && msg.files.is_empty() && msg.sticker_ids.is_empty() && msg.poll.is_none() {
            return Err(Error::Invalid(tr("core.error.messageEmpty")));
        }
        if msg.sticker_ids.len() > 3 || !msg.sticker_ids.iter().all(|id| snowflake::is_valid(id)) {
            return Err(Error::Invalid(tr("core.error.badInput")));
        }
        if msg.content.chars().count() > 4000 {
            return Err(Error::Invalid(tr("core.error.messageTooLong")));
        }
        let total: usize = msg.files.iter().map(|f| f.data.len()).sum();
        if total > MAX_UPLOAD_BYTES {
            return Err(Error::Invalid(tr("core.error.attachmentsTooLarge")));
        }

        let mut payload = json!({
            "content": msg.content,
            "nonce": msg.nonce.clone().unwrap_or_else(snowflake::nonce),
            "tts": false,
            "flags": 0,
        });
        if let Some(reply) = &msg.reply_to {
            check_id(reply)?;
            let mut reference = json!({"channel_id": channel_id, "message_id": reply});
            if let Some(g) = &msg.guild_id {
                reference["guild_id"] = json!(g);
            }
            payload["message_reference"] = reference;
        }
        if !msg.sticker_ids.is_empty() {
            payload["sticker_ids"] = json!(msg.sticker_ids);
        }
        if let Some(poll) = &msg.poll {
            payload["poll"] = poll.clone();
        }

        let path = format!("/channels/{channel_id}/messages");
        if msg.files.is_empty() {
            return self.request(Method::POST, &path, Body::Json(&payload)).await;
        }

        payload["attachments"] = msg.files.iter().enumerate().map(|(i, f)| f.attachment_entry(i)).collect();
        let payload_text = payload.to_string();
        let files = &msg.files;
        let build = move || -> Result<Form> {
            let mut form = Form::new().text("payload_json", payload_text.clone());
            for (i, f) in files.iter().enumerate() {
                let part = Part::bytes(f.data.clone())
                    .file_name(f.upload_name())
                    .mime_str(if f.mime.is_empty() { "application/octet-stream" } else { &f.mime })?;
                form = form.part(format!("files[{i}]"), part);
            }
            Ok(form)
        };
        self.request(Method::POST, &path, Body::Multipart(&build)).await
    }

    // ------------------------------------------------------------- Verwaltung

    /// Einladung ansehen (mit ungefähren Mitgliederzahlen).
    pub async fn invite(&self, code: &str) -> Result<Value> {
        if !crate::manage::valid_invite_code(code) {
            return Err(Error::Invalid(tr("core.error.badInvite")));
        }
        self.get(&format!("/invites/{code}?with_counts=true&with_expiration=true")).await
    }

    /// Einladung annehmen. Verlangt Discord ein Captcha, bricht Rostfrei ab –
    /// das geht nur in Discords eigener App.
    pub async fn accept_invite(&self, code: &str) -> Result<Value> {
        if !crate::manage::valid_invite_code(code) {
            return Err(Error::Invalid(tr("core.error.badInvite")));
        }
        let ctx = json!({ "location": "Join Guild" });
        match self.request_ctx(Method::POST, &format!("/invites/{code}"), Body::Json(&json!({})), Some(&ctx)).await {
            Err(Error::Api { code: -1, .. }) => Err(Error::Other(tr("core.error.inviteCaptcha"))),
            other => other,
        }
    }

    pub async fn create_invite(&self, channel_id: &str, body: &Value) -> Result<Value> {
        check_id(channel_id)?;
        let v = self.request(Method::POST, &format!("/channels/{channel_id}/invites"), Body::Json(body)).await?;
        if v.is_null() {
            // Discord hat Einladungen auf diesem Server abgeschaltet (204 ohne Inhalt)
            return Err(Error::Other(tr("core.error.invitesDisabled")));
        }
        Ok(v)
    }

    pub async fn leave_guild(&self, guild_id: &str) -> Result<()> {
        check_id(guild_id)?;
        let body = json!({ "lurking": false });
        self.request(Method::DELETE, &format!("/users/@me/guilds/{guild_id}"), Body::Json(&body)).await.map(|_| ())
    }

    /// Benachrichtigungen eines Servers ändern; `None` = Direktnachrichten (`@me`).
    pub async fn guild_settings(&self, guild_id: Option<&str>, body: &Value) -> Result<Value> {
        let target = match guild_id {
            Some(g) => {
                check_id(g)?;
                g
            }
            None => "@me",
        };
        self.request(Method::PATCH, &format!("/users/@me/guilds/{target}/settings"), Body::Json(body)).await
    }

    /// Mehrere Kanäle auf einmal als gelesen markieren.
    pub async fn ack_bulk(&self, targets: &[(String, String)]) -> Result<()> {
        for chunk in targets.chunks(100) {
            let mut states = Vec::new();
            for (cid, mid) in chunk {
                check_id(cid)?;
                check_id(mid)?;
                states.push(json!({ "channel_id": cid, "message_id": mid, "read_state_type": 0 }));
            }
            self.request(Method::POST, "/read-states/ack-bulk", Body::Json(&json!({ "read_states": states })))
                .await?;
        }
        Ok(())
    }

    /// Erwähnungen der letzten sieben Tage.
    pub async fn mentions(&self, before: Option<&str>, guild_id: Option<&str>, roles: bool, everyone: bool) -> Result<Vec<Value>> {
        let mut path = format!("/users/@me/mentions?limit=25&roles={roles}&everyone={everyone}");
        if let Some(b) = before {
            check_id(b)?;
            path.push_str(&format!("&before={b}"));
        }
        if let Some(g) = guild_id {
            check_id(g)?;
            path.push_str(&format!("&guild_id={g}"));
        }
        let v = self.get(&path).await?;
        Ok(v.as_array().cloned().unwrap_or_default())
    }

    pub async fn delete_mention(&self, message_id: &str) -> Result<()> {
        check_id(message_id)?;
        self.request(Method::DELETE, &format!("/users/@me/mentions/{message_id}"), Body::None).await.map(|_| ())
    }

    pub async fn block_user(&self, user_id: &str) -> Result<()> {
        check_id(user_id)?;
        let ctx = json!({ "location": "ContextMenu" });
        self.request_ctx(Method::PUT, &format!("/users/@me/relationships/{user_id}"), Body::Json(&json!({ "type": 2 })), Some(&ctx))
            .await
            .map(|_| ())
    }

    pub async fn set_friend_nickname(&self, user_id: &str, nickname: Option<&str>) -> Result<()> {
        check_id(user_id)?;
        self.request(Method::PATCH, &format!("/users/@me/relationships/{user_id}"), Body::Json(&json!({ "nickname": nickname })))
            .await
            .map(|_| ())
    }

    pub async fn create_group(&self, body: &Value) -> Result<Value> {
        self.request(Method::POST, "/users/@me/channels", Body::Json(body)).await
    }

    pub async fn add_group_member(&self, channel_id: &str, user_id: &str) -> Result<()> {
        check_id(channel_id)?;
        check_id(user_id)?;
        self.request(Method::PUT, &format!("/channels/{channel_id}/recipients/{user_id}"), Body::None).await.map(|_| ())
    }

    pub async fn remove_group_member(&self, channel_id: &str, user_id: &str) -> Result<()> {
        check_id(channel_id)?;
        check_id(user_id)?;
        self.request(Method::DELETE, &format!("/channels/{channel_id}/recipients/{user_id}"), Body::None).await.map(|_| ())
    }

    /// Direktnachricht schließen oder Gruppe verlassen.
    pub async fn close_channel(&self, channel_id: &str) -> Result<()> {
        check_id(channel_id)?;
        self.request(Method::DELETE, &format!("/channels/{channel_id}?silent=false"), Body::None).await.map(|_| ())
    }

    /// Kanal ändern (Name, Thema …) – auch Gruppennamen.
    pub async fn modify_channel(&self, channel_id: &str, body: &Value, reason: Option<&str>) -> Result<Value> {
        check_id(channel_id)?;
        self.request_reason(Method::PATCH, &format!("/channels/{channel_id}"), Body::Json(body), reason).await
    }

    pub async fn create_channel(&self, guild_id: &str, body: &Value) -> Result<Value> {
        check_id(guild_id)?;
        self.request(Method::POST, &format!("/guilds/{guild_id}/channels"), Body::Json(body)).await
    }

    pub async fn delete_channel(&self, channel_id: &str) -> Result<()> {
        check_id(channel_id)?;
        self.request(Method::DELETE, &format!("/channels/{channel_id}"), Body::None).await.map(|_| ())
    }

    pub async fn modify_guild(&self, guild_id: &str, body: &Value) -> Result<Value> {
        check_id(guild_id)?;
        self.request(Method::PATCH, &format!("/guilds/{guild_id}"), Body::Json(body)).await
    }

    pub async fn modify_me(&self, body: &Value) -> Result<Value> {
        self.request(Method::PATCH, "/users/@me", Body::Json(body)).await
    }

    pub async fn modify_profile(&self, body: &Value) -> Result<Value> {
        self.request(Method::PATCH, "/users/@me/profile", Body::Json(body)).await
    }

    pub async fn set_own_nick(&self, guild_id: &str, body: &Value) -> Result<Value> {
        check_id(guild_id)?;
        self.request(Method::PATCH, &format!("/guilds/{guild_id}/members/@me"), Body::Json(body)).await
    }

    pub async fn set_folders(&self, body: &Value) -> Result<Value> {
        self.request(Method::PATCH, "/users/@me/settings", Body::Json(body)).await
    }

    /// Status-Text speichern (`null` löscht ihn).
    pub async fn set_custom_status(&self, custom_status: Value) -> Result<Value> {
        let body = json!({ "custom_status": custom_status });
        self.request(Method::PATCH, "/users/@me/settings", Body::Json(&body)).await
    }

    /// Leitet eine Nachricht in einen anderen Kanal weiter.
    pub async fn forward_message(&self, target: &str, channel_id: &str, message_id: &str, guild_id: Option<&str>) -> Result<Value> {
        check_id(target)?;
        check_id(channel_id)?;
        check_id(message_id)?;
        let mut reference = json!({ "type": 1, "channel_id": channel_id, "message_id": message_id });
        if let Some(g) = guild_id {
            check_id(g)?;
            reference["guild_id"] = json!(g);
        }
        let payload = json!({
            "content": "",
            "nonce": snowflake::nonce(),
            "tts": false,
            "flags": 0,
            "message_reference": reference,
        });
        self.request(Method::POST, &format!("/channels/{target}/messages"), Body::Json(&payload)).await
    }

    /// Standard-Sticker-Pakete von Discord.
    pub async fn sticker_packs(&self) -> Result<Value> {
        self.get("/sticker-packs").await
    }

    pub async fn kick(&self, guild_id: &str, user_id: &str, reason: Option<&str>) -> Result<()> {
        check_id(guild_id)?;
        check_id(user_id)?;
        self.request_reason(Method::DELETE, &format!("/guilds/{guild_id}/members/{user_id}"), Body::None, reason)
            .await
            .map(|_| ())
    }

    pub async fn ban(&self, guild_id: &str, user_id: &str, body: &Value, reason: Option<&str>) -> Result<()> {
        check_id(guild_id)?;
        check_id(user_id)?;
        self.request_reason(Method::PUT, &format!("/guilds/{guild_id}/bans/{user_id}"), Body::Json(body), reason)
            .await
            .map(|_| ())
    }

    /// Gebannte Nutzer eines Servers (Nutzerkonten müssen `limit` angeben; höchstens 1000).
    pub async fn bans(&self, guild_id: &str) -> Result<Value> {
        check_id(guild_id)?;
        self.request(Method::GET, &format!("/guilds/{guild_id}/bans?limit=1000"), Body::None).await
    }

    pub async fn unban(&self, guild_id: &str, user_id: &str, reason: Option<&str>) -> Result<()> {
        check_id(guild_id)?;
        check_id(user_id)?;
        self.request_reason(Method::DELETE, &format!("/guilds/{guild_id}/bans/{user_id}"), Body::None, reason)
            .await
            .map(|_| ())
    }

    /// Mitglied ändern (Timeout, Spitzname).
    pub async fn modify_member(&self, guild_id: &str, user_id: &str, body: &Value, reason: Option<&str>) -> Result<Value> {
        check_id(guild_id)?;
        check_id(user_id)?;
        self.request_reason(Method::PATCH, &format!("/guilds/{guild_id}/members/{user_id}"), Body::Json(body), reason).await
    }

    pub async fn set_member_role(&self, guild_id: &str, user_id: &str, role_id: &str, add: bool) -> Result<()> {
        check_id(guild_id)?;
        check_id(user_id)?;
        check_id(role_id)?;
        let method = if add { Method::PUT } else { Method::DELETE };
        self.request(method, &format!("/guilds/{guild_id}/members/{user_id}/roles/{role_id}"), Body::None)
            .await
            .map(|_| ())
    }

    // ------------------------------------------------------------- Apps und Bots

    /// Befehle (Slash-, Nutzer- und Nachrichtenbefehle) der Apps an einem Ort.
    pub async fn command_index(&self, scope: IndexScope<'_>) -> Result<Value> {
        let path = match scope {
            IndexScope::Guild(id) => {
                check_id(id)?;
                format!("/guilds/{id}/application-command-index")
            }
            IndexScope::Channel(id) => {
                check_id(id)?;
                format!("/channels/{id}/application-command-index")
            }
            IndexScope::User => "/users/@me/application-command-index".to_string(),
        };
        self.get(&path).await
    }

    /// Schickt eine Interaktion (Befehl, Knopf, Auswahl, Formular); siehe
    /// [`crate::interactions`]. Mit Dateien als `multipart/form-data`.
    pub async fn create_interaction(&self, payload: &Value, files: &[UploadFile]) -> Result<()> {
        let total: usize = files.iter().map(|f| f.data.len()).sum();
        if total > MAX_UPLOAD_BYTES {
            return Err(Error::Invalid(tr("core.error.attachmentsTooLarge")));
        }
        if files.is_empty() {
            self.request(Method::POST, "/interactions", Body::Json(payload)).await?;
            return Ok(());
        }
        let payload_text = payload.to_string();
        let build = move || -> Result<Form> {
            let mut form = Form::new().text("payload_json", payload_text.clone());
            for (i, f) in files.iter().enumerate() {
                let part = Part::bytes(f.data.clone())
                    .file_name(f.upload_name())
                    .mime_str(if f.mime.is_empty() { "application/octet-stream" } else { &f.mime })?;
                form = form.part(format!("files[{i}]"), part);
            }
            Ok(form)
        };
        self.request(Method::POST, "/interactions", Body::Multipart(&build)).await?;
        Ok(())
    }

    pub async fn edit_message(&self, channel_id: &str, message_id: &str, content: &str) -> Result<Value> {
        check_id(channel_id)?;
        check_id(message_id)?;
        let body = json!({ "content": content });
        self.request(
            Method::PATCH,
            &format!("/channels/{channel_id}/messages/{message_id}"),
            Body::Json(&body),
        )
        .await
    }

    pub async fn delete_message(&self, channel_id: &str, message_id: &str) -> Result<()> {
        check_id(channel_id)?;
        check_id(message_id)?;
        self.request(
            Method::DELETE,
            &format!("/channels/{channel_id}/messages/{message_id}"),
            Body::None,
        )
        .await
        .map(|_| ())
    }

    /// Markiert einen Kanal bis zu dieser Nachricht als gelesen.
    pub async fn ack(&self, channel_id: &str, message_id: &str) -> Result<()> {
        check_id(channel_id)?;
        check_id(message_id)?;
        let body = json!({ "token": null });
        self.request(
            Method::POST,
            &format!("/channels/{channel_id}/messages/{message_id}/ack"),
            Body::Json(&body),
        )
        .await
        .map(|_| ())
    }

    /// Als ungelesen markieren: `message_id` ist das Letzte, was als gelesen gilt
    /// (darf vor dem bisherigen Lesestand liegen). Discord zählt die Erwähnungen
    /// dabei nicht selbst nach, daher `mention_count`.
    pub async fn ack_manual(&self, channel_id: &str, message_id: &str, mention_count: u32) -> Result<()> {
        check_id(channel_id)?;
        check_id(message_id)?;
        let body = json!({ "manual": true, "mention_count": mention_count });
        self.request(
            Method::POST,
            &format!("/channels/{channel_id}/messages/{message_id}/ack"),
            Body::Json(&body),
        )
        .await
        .map(|_| ())
    }

    pub async fn typing(&self, channel_id: &str) -> Result<()> {
        check_id(channel_id)?;
        self.request(Method::POST, &format!("/channels/{channel_id}/typing"), Body::None)
            .await
            .map(|_| ())
    }

    /// `emoji` ist entweder ein Unicode-Emoji oder `name:id` für Server-Emojis.
    pub async fn set_reaction(&self, channel_id: &str, message_id: &str, emoji: &str, add: bool) -> Result<()> {
        check_id(channel_id)?;
        check_id(message_id)?;
        if emoji.is_empty() || emoji.len() > 100 {
            return Err(Error::Invalid(tr("core.error.invalidEmoji")));
        }
        let path = format!(
            "/channels/{channel_id}/messages/{message_id}/reactions/{}/@me",
            encode_path_segment(emoji)
        );
        let method = if add { Method::PUT } else { Method::DELETE };
        self.request(method, &path, Body::None).await.map(|_| ())
    }

    /// Wer mit einem Emoji reagiert hat (bis zu 100 je Abruf, `after` = letzte Nutzer-ID).
    /// `burst`: Super-Reaktionen statt normaler.
    pub async fn reaction_users(
        &self,
        channel_id: &str,
        message_id: &str,
        emoji: &str,
        burst: bool,
        after: Option<&str>,
    ) -> Result<Value> {
        check_id(channel_id)?;
        check_id(message_id)?;
        if emoji.is_empty() || emoji.len() > 100 {
            return Err(Error::Invalid(tr("core.error.invalidEmoji")));
        }
        let mut path = format!(
            "/channels/{channel_id}/messages/{message_id}/reactions/{}?limit=100&type={}",
            encode_path_segment(emoji),
            u8::from(burst)
        );
        if let Some(a) = after {
            check_id(a)?;
            path.push_str(&format!("&after={a}"));
        }
        self.get(&path).await
    }

    // ------------------------------------------------------ Nachrichtenanfragen

    pub async fn accept_message_request(&self, channel_id: &str) -> Result<Value> {
        check_id(channel_id)?;
        // consent_status 2 = angenommen
        let body = json!({ "consent_status": 2 });
        self.request(Method::PUT, &format!("/channels/{channel_id}/recipients/@me"), Body::Json(&body))
            .await
    }

    pub async fn reject_message_request(&self, channel_id: &str) -> Result<()> {
        check_id(channel_id)?;
        self.request(Method::DELETE, &format!("/channels/{channel_id}/recipients/@me"), Body::None)
            .await
            .map(|_| ())
    }

    // ------------------------------------------------- Serverregeln (Prüfung)

    /// Formular der Mitgliedschaftsprüfung; `invite_code`, wenn man gerade über
    /// eine Einladung beitritt.
    pub async fn member_verification(&self, guild_id: &str, invite_code: Option<&str>) -> Result<Value> {
        check_id(guild_id)?;
        let mut path = format!("/guilds/{guild_id}/member-verification?with_guild=false");
        if let Some(code) = invite_code {
            if !crate::manage::valid_invite_code(code) {
                return Err(Error::Invalid(tr("core.error.badInvite")));
            }
            path.push_str(&format!("&invite_code={code}"));
        }
        self.get(&path).await
    }

    /// Ausgefülltes Formular abschicken; Antwort ist die Beitrittsanfrage
    /// (`application_status`: z. B. `APPROVED` oder `SUBMITTED`).
    pub async fn submit_member_verification(&self, guild_id: &str, body: &Value) -> Result<Value> {
        check_id(guild_id)?;
        self.request(Method::PUT, &format!("/guilds/{guild_id}/requests/@me"), Body::Json(body))
            .await
    }

    // -------------------------------------------------------------- Notizen

    /// Eigene, private Notiz zu einem Nutzer (`None`, wenn es keine gibt).
    pub async fn note(&self, user_id: &str) -> Result<Option<String>> {
        check_id(user_id)?;
        match self.get(&format!("/users/@me/notes/{user_id}")).await {
            Ok(v) => Ok(v["note"].as_str().filter(|n| !n.is_empty()).map(str::to_string)),
            Err(Error::Api { status: 404, .. }) => Ok(None),
            Err(e) => Err(e),
        }
    }

    pub async fn set_note(&self, user_id: &str, note: Option<&str>) -> Result<()> {
        check_id(user_id)?;
        let body = json!({ "note": note });
        self.request(Method::PUT, &format!("/users/@me/notes/{user_id}"), Body::Json(&body))
            .await
            .map(|_| ())
    }
}

fn build_client(proxy: Option<&Proxy>) -> Result<reqwest::Client> {
    let mut builder = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(if proxy.is_some() { 30 } else { 10 }))
        .timeout(Duration::from_secs(90))
        .pool_idle_timeout(Duration::from_secs(90));
    if let Some(p) = proxy {
        // Kein Rückfall auf direkte Verbindungen: Fällt der Proxy aus, scheitert die Anfrage.
        builder = builder.proxy(reqwest::Proxy::all(p.reqwest_url())?);
    }
    Ok(builder.build()?)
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

/// Discords Antwort auf Pfade, die es (noch) nicht gibt: 404/405 mit Code 0.
fn is_unknown_route(e: &Error) -> bool {
    matches!(e, Error::Api { status: 404 | 405, code: 0, .. })
}

fn check_id(id: &str) -> Result<()> {
    if snowflake::is_valid(id) {
        Ok(())
    } else {
        Err(Error::Invalid(trf("core.error.invalidId", &[("id", &format!("{id:.30}"))])))
    }
}

fn identity_headers(info: &ClientInfo) -> HeaderMap {
    let mut headers = HeaderMap::new();
    let pairs = [
        ("user-agent", info.user_agent.clone()),
        ("x-super-properties", info.super_properties()),
        ("x-discord-locale", info.locale.clone()),
        ("accept-language", info.accept_language()),
        ("origin", "https://discord.com".to_string()),
        ("referer", "https://discord.com/channels/@me".to_string()),
    ];
    for (name, value) in pairs {
        if let Ok(v) = HeaderValue::from_str(&value) {
            headers.insert(HeaderName::from_static(name), v);
        }
    }
    headers
}

/// Liest `"BUILD_NUMBER":"123456"` aus der Loginseite.
fn parse_build_number(html: &str) -> Option<u64> {
    const KEY: &str = "\"BUILD_NUMBER\"";
    let rest = &html[html.find(KEY)? + KEY.len()..];
    let rest = rest.trim_start().strip_prefix(':')?.trim_start().strip_prefix('"')?;
    let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
    if digits == 0 || digits > 9 || !rest[digits..].starts_with('"') {
        return None;
    }
    rest[..digits].parse().ok().filter(|&n| n > 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine as _;

    #[test]
    fn build_number_from_login_page() {
        let page = r#"<script nonce="x">window.GLOBAL_ENV = {"NODE_ENV":"production","BUILD_NUMBER":"698700","API_VERSION":9};</script>"#;
        assert_eq!(parse_build_number(page), Some(698_700));
        assert_eq!(parse_build_number(r#"{"BUILD_NUMBER" : "12345"}"#), Some(12_345));
        assert_eq!(parse_build_number("<html>nichts</html>"), None);
        assert_eq!(parse_build_number(r#"{"BUILD_NUMBER":""}"#), None);
        assert_eq!(parse_build_number(r#"{"BUILD_NUMBER":"12a"}"#), None);
        assert_eq!(parse_build_number(r#"{"BUILD_NUMBER":"0"}"#), None);
        assert_eq!(parse_build_number(r#"{"BUILD_NUMBER":"12345678901234"}"#), None);
        assert_eq!(parse_build_number(r#"{"BUILD_NUMBER":12345}"#), None);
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
    fn proxy_can_be_switched() {
        let http = Http::new(&ClientInfo::new("de", None), None).unwrap();
        assert!(http.proxy().is_none());
        http.set_proxy(Some(Proxy::tor(crate::proxy::TOR_PORT, "x"))).unwrap();
        assert_eq!(http.proxy().unwrap().address(), "127.0.0.1:9050");
        http.set_proxy(None).unwrap();
        assert!(http.proxy().is_none());
    }

    #[tokio::test]
    async fn unreachable_proxy_is_named() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let proxy = Proxy::parse(&format!("socks5://127.0.0.1:{port}")).unwrap();
        let http = Http::new(&ClientInfo::new("de", None), Some(proxy.clone())).unwrap();
        let err = http.current_user().await.unwrap_err().to_string();
        assert!(err.contains(&proxy.address()), "{err}");
    }

    #[test]
    fn identity_can_be_switched() {
        let http = Http::new(&ClientInfo::new("de", None), None).unwrap();
        assert!(http.identity()[USER_AGENT].to_str().unwrap().contains("X11; Linux"));

        let mut info = ClientInfo::new("de", Some(698_700));
        info.os = "Android".into();
        info.user_agent = "Mozilla/5.0 (Linux; Android 10; K) Mobile".into();
        http.set_client_info(&info);
        let headers = http.identity();
        assert_eq!(headers[USER_AGENT], "Mozilla/5.0 (Linux; Android 10; K) Mobile");
        assert_eq!(headers["x-discord-locale"], "de");
        let raw = base64::engine::general_purpose::STANDARD
            .decode(headers["x-super-properties"].as_bytes())
            .unwrap();
        let props: Value = serde_json::from_slice(&raw).unwrap();
        assert_eq!(props["os"], "Android");
        assert_eq!(props["client_build_number"], 698_700);
    }
}

