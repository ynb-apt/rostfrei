//! REST-Client für die Discord-API (v9, wie der Web-Client).

use std::sync::RwLock;
use std::time::Duration;

use reqwest::header::{HeaderMap, HeaderName, HeaderValue, ACCEPT, ACCEPT_LANGUAGE, AUTHORIZATION, USER_AGENT};
use reqwest::multipart::{Form, Part};
use reqwest::{Method, StatusCode};
use serde_json::{json, Value};

use crate::snowflake;
use crate::util::encode_path_segment;
use crate::i18n::{tr, trf};
use crate::{ClientInfo, Error, Result};

pub const API_BASE: &str = "https://discord.com/api/v9";
/// Die Loginseite nennt die Build-Nummer des aktuellen Web-Clients.
const LOGIN_PAGE: &str = "https://discord.com/login";
/// Upload-Grenze für Konten ohne Nitro.
pub const MAX_UPLOAD_BYTES: usize = 10 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct UploadFile {
    pub name: String,
    pub mime: String,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, Default)]
pub struct OutgoingMessage {
    pub content: String,
    pub nonce: Option<String>,
    pub reply_to: Option<String>,
    pub guild_id: Option<String>,
    pub files: Vec<UploadFile>,
}

enum Body<'a> {
    None,
    Json(&'a Value),
    Multipart(&'a (dyn Fn() -> Result<Form> + Sync)),
}

pub struct Http {
    client: reqwest::Client,
    token: RwLock<Option<String>>,
    /// Kennung des Clients (User-Agent, Super-Properties, Sprache) für jede Anfrage.
    identity: RwLock<HeaderMap>,
}

impl Http {
    pub fn new(info: &ClientInfo) -> Result<Self> {
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(90))
            .pool_idle_timeout(Duration::from_secs(90))
            .build()?;
        Ok(Self {
            client,
            token: RwLock::new(None),
            identity: RwLock::new(identity_headers(info)),
        })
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

    fn token(&self) -> Option<String> {
        self.token.read().ok().and_then(|t| t.clone())
    }

    async fn request(&self, method: Method, path: &str, body: Body<'_>) -> Result<Value> {
        let url = format!("{API_BASE}{path}");
        let mut attempt = 0u32;
        loop {
            attempt += 1;
            let mut req = self.client.request(method.clone(), &url).headers(self.identity());
            if let Some(token) = self.token() {
                req = req.header(AUTHORIZATION, token);
            }
            req = match &body {
                Body::None => req,
                Body::Json(v) => req.json(v),
                Body::Multipart(build) => req.multipart(build()?),
            };

            let resp = req.send().await?;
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
            .client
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

    pub async fn messages(
        &self,
        channel_id: &str,
        before: Option<&str>,
        limit: u8,
    ) -> Result<Vec<Value>> {
        check_id(channel_id)?;
        let mut path = format!("/channels/{channel_id}/messages?limit={}", limit.clamp(1, 100));
        if let Some(before) = before {
            check_id(before)?;
            path.push_str("&before=");
            path.push_str(before);
        }
        let v = self.get(&path).await?;
        match v {
            Value::Array(a) => Ok(a),
            _ => Ok(Vec::new()),
        }
    }

    pub async fn send_message(&self, channel_id: &str, msg: OutgoingMessage) -> Result<Value> {
        check_id(channel_id)?;
        if msg.content.trim().is_empty() && msg.files.is_empty() {
            return Err(Error::Invalid(tr("core.error.messageEmpty")));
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

        let path = format!("/channels/{channel_id}/messages");
        if msg.files.is_empty() {
            return self.request(Method::POST, &path, Body::Json(&payload)).await;
        }

        payload["attachments"] = msg
            .files
            .iter()
            .enumerate()
            .map(|(i, f)| json!({"id": i, "filename": f.name}))
            .collect();
        let payload_text = payload.to_string();
        let files = &msg.files;
        let build = move || -> Result<Form> {
            let mut form = Form::new().text("payload_json", payload_text.clone());
            for (i, f) in files.iter().enumerate() {
                let part = Part::bytes(f.data.clone())
                    .file_name(f.name.clone())
                    .mime_str(if f.mime.is_empty() { "application/octet-stream" } else { &f.mime })?;
                form = form.part(format!("files[{i}]"), part);
            }
            Ok(form)
        };
        self.request(Method::POST, &path, Body::Multipart(&build)).await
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
    fn identity_can_be_switched() {
        let http = Http::new(&ClientInfo::new("de", None)).unwrap();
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
