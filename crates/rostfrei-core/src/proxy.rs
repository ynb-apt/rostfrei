//! Proxy für den gesamten Discord-Verkehr, z. B. Tor.
//!
//! Unterstützt SOCKS5 (Tor, Orbot) und HTTP-CONNECT-Proxys. Hostnamen löst
//! immer der Proxy auf – es geht keine DNS-Anfrage an ihm vorbei.

use std::fmt;
use std::io;
use std::net::IpAddr;
use std::time::Duration;

use base64::Engine;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::i18n::{tr, trf};

/// Tor-Dienst bzw. Orbot auf demselben Gerät.
pub const TOR_PORT: u16 = 9050;
/// Tor Browser auf demselben Gerät.
pub const TOR_BROWSER_PORT: u16 = 9150;
/// Höchstens so lange darf der Aufbau einer Verbindung über den Proxy dauern.
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProxyKind {
    Socks5,
    Http,
}

#[derive(Clone, PartialEq, Eq)]
pub struct Proxy {
    pub kind: ProxyKind,
    /// Name oder IP-Adresse, IPv6 ohne eckige Klammern
    pub host: String,
    pub port: u16,
    /// Benutzername und Passwort. Bei Tor bekommt Rostfrei mit einer eigenen
    /// Anmeldung eigene Tor-Kreise, getrennt von anderen Programmen.
    pub auth: Option<(String, String)>,
}

impl fmt::Debug for Proxy {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Proxy")
            .field("kind", &self.kind)
            .field("address", &self.address())
            .field("auth", &self.auth.is_some())
            .finish()
    }
}

impl Proxy {
    /// Tor auf diesem Gerät. `isolation` geht als SOCKS-Passwort an Tor
    /// (IsolateSOCKSAuth) und sorgt so für eigene Tor-Kreise.
    pub fn tor(port: u16, isolation: &str) -> Self {
        Self {
            kind: ProxyKind::Socks5,
            host: "127.0.0.1".into(),
            port,
            auth: Some(("rostfrei".into(), isolation.into())),
        }
    }

    /// Liest `socks5://host:port`, `socks5h://…`, `http://host:port` oder
    /// `host:port` (SOCKS5), optional mit `benutzer:passwort@`.
    pub fn parse(input: &str) -> crate::Result<Self> {
        let invalid = || crate::Error::Invalid(tr("core.proxy.invalid"));
        let input = input.trim();
        if input.is_empty() || input.len() > 300 || input.chars().any(|c| c.is_whitespace() || c.is_control()) {
            return Err(invalid());
        }
        let full = if input.contains("://") {
            input.to_string()
        } else {
            format!("socks5://{input}")
        };
        let url = reqwest::Url::parse(&full).map_err(|_| invalid())?;
        let kind = match url.scheme() {
            "socks5" | "socks5h" | "socks" => ProxyKind::Socks5,
            "http" => ProxyKind::Http,
            _ => return Err(invalid()),
        };
        if !matches!(url.path(), "" | "/") || url.query().is_some() || url.fragment().is_some() {
            return Err(invalid());
        }
        let host = url
            .host_str()
            .map(|h| h.trim_start_matches('[').trim_end_matches(']').to_string())
            .filter(|h| !h.is_empty())
            .ok_or_else(invalid)?;
        // Ohne Port wäre unklar, wohin die Verbindung geht (Tor: 9050).
        let authority = full.split_once("://").map(|(_, rest)| rest).unwrap_or_default();
        let authority = authority.split(['/', '?', '#']).next().unwrap_or_default();
        let host_port = authority.rsplit('@').next().unwrap_or_default();
        let explicit_port = if host_port.starts_with('[') {
            host_port.contains("]:")
        } else {
            host_port.contains(':')
        };
        let port = url.port_or_known_default().filter(|_| explicit_port).ok_or_else(invalid)?;
        let user = url.username();
        let auth = match (user.is_empty(), url.password()) {
            (true, None) => None,
            (false, pass) => {
                let pass = pass.unwrap_or_default();
                if !is_plain_credential(user) || !is_plain_credential(pass) {
                    return Err(invalid());
                }
                Some((user.to_string(), pass.to_string()))
            }
            (true, Some(_)) => return Err(invalid()),
        };
        Ok(Self { kind, host, port, auth })
    }

    /// `host:port`, IPv6 in eckigen Klammern.
    pub fn address(&self) -> String {
        format!("{}:{}", self.url_host(), self.port)
    }

    fn url_host(&self) -> String {
        if self.host.contains(':') {
            format!("[{}]", self.host)
        } else {
            self.host.clone()
        }
    }

    /// Adresse für reqwest. `socks5h`: Namen löst der Proxy auf.
    pub fn reqwest_url(&self) -> String {
        let scheme = match self.kind {
            ProxyKind::Socks5 => "socks5h",
            ProxyKind::Http => "http",
        };
        match &self.auth {
            Some((user, pass)) => format!("{scheme}://{user}:{pass}@{}", self.address()),
            None => format!("{scheme}://{}", self.address()),
        }
    }

    /// Adresse für die WebView (Tauri). Chromium und WebKitGTK geben bei
    /// SOCKS5 den Namen an den Proxy weiter; eine Anmeldung kennen sie nicht.
    pub fn webview_url(&self) -> String {
        match self.kind {
            ProxyKind::Socks5 => format!("socks5://{}", self.address()),
            ProxyKind::Http => format!("http://{}", self.address()),
        }
    }

    /// Baut über den Proxy eine TCP-Verbindung zu `host:port` auf.
    pub async fn connect(&self, host: &str, port: u16) -> io::Result<TcpStream> {
        let attempt = async {
            let mut stream = TcpStream::connect((self.host.as_str(), self.port))
                .await
                .map_err(|e| io::Error::new(e.kind(), trf("core.proxy.unreachable", &[("address", &self.address())])))?;
            let _ = stream.set_nodelay(true);
            match self.kind {
                ProxyKind::Socks5 => socks5_handshake(&mut stream, host, port, self.auth.as_ref()).await?,
                ProxyKind::Http => http_connect(&mut stream, host, port, self.auth.as_ref()).await?,
            }
            Ok(stream)
        };
        tokio::time::timeout(CONNECT_TIMEOUT, attempt)
            .await
            .unwrap_or_else(|_| Err(failed("timeout")))
    }
}

/// Erlaubt nur Zeichen, die in einer URL nicht kodiert werden müssen.
fn is_plain_credential(s: &str) -> bool {
    s.len() <= 255 && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'~' | b'-'))
}

fn proxy_error(message: String) -> io::Error {
    io::Error::other(message)
}

fn failed(code: &str) -> io::Error {
    proxy_error(trf("core.proxy.failed", &[("code", &code)]))
}

fn bad_response() -> io::Error {
    proxy_error(tr("core.proxy.badResponse"))
}

/// SOCKS5 nach RFC 1928, Anmeldung nach RFC 1929.
async fn socks5_handshake<S>(s: &mut S, host: &str, port: u16, auth: Option<&(String, String)>) -> io::Result<()>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    if auth.is_some() {
        s.write_all(&[0x05, 0x02, 0x00, 0x02]).await?;
    } else {
        s.write_all(&[0x05, 0x01, 0x00]).await?;
    }
    let mut choice = [0u8; 2];
    s.read_exact(&mut choice).await.map_err(|_| bad_response())?;
    if choice[0] != 0x05 {
        return Err(bad_response());
    }
    match (choice[1], auth) {
        (0x00, _) => {}
        (0x02, Some((user, pass))) => {
            let mut msg = Vec::with_capacity(3 + user.len() + pass.len());
            msg.push(0x01);
            msg.push(user.len() as u8);
            msg.extend_from_slice(user.as_bytes());
            msg.push(pass.len() as u8);
            msg.extend_from_slice(pass.as_bytes());
            s.write_all(&msg).await?;
            let mut status = [0u8; 2];
            s.read_exact(&mut status).await.map_err(|_| bad_response())?;
            if status[1] != 0x00 {
                return Err(proxy_error(tr("core.proxy.authFailed")));
            }
        }
        _ => return Err(proxy_error(tr("core.proxy.authFailed"))),
    }

    let mut req = vec![0x05, 0x01, 0x00];
    match host.parse::<IpAddr>() {
        Ok(IpAddr::V4(ip)) => {
            req.push(0x01);
            req.extend_from_slice(&ip.octets());
        }
        Ok(IpAddr::V6(ip)) => {
            req.push(0x04);
            req.extend_from_slice(&ip.octets());
        }
        Err(_) => {
            if host.is_empty() || host.len() > 255 {
                return Err(io::Error::new(io::ErrorKind::InvalidInput, "host"));
            }
            req.push(0x03);
            req.push(host.len() as u8);
            req.extend_from_slice(host.as_bytes());
        }
    }
    req.extend_from_slice(&port.to_be_bytes());
    s.write_all(&req).await?;

    let mut head = [0u8; 4];
    s.read_exact(&mut head).await.map_err(|_| bad_response())?;
    if head[0] != 0x05 {
        return Err(bad_response());
    }
    if head[1] != 0x00 {
        return Err(failed(&head[1].to_string()));
    }
    let addr_len = match head[3] {
        0x01 => 4,
        0x04 => 16,
        0x03 => {
            let mut len = [0u8; 1];
            s.read_exact(&mut len).await.map_err(|_| bad_response())?;
            usize::from(len[0])
        }
        _ => return Err(bad_response()),
    };
    let mut bound = vec![0u8; addr_len + 2];
    s.read_exact(&mut bound).await.map_err(|_| bad_response())?;
    Ok(())
}

async fn http_connect<S>(s: &mut S, host: &str, port: u16, auth: Option<&(String, String)>) -> io::Result<()>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let target = if host.contains(':') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    };
    let mut req = format!("CONNECT {target} HTTP/1.1\r\nHost: {target}\r\n");
    if let Some((user, pass)) = auth {
        let token = base64::engine::general_purpose::STANDARD.encode(format!("{user}:{pass}"));
        req.push_str(&format!("Proxy-Authorization: Basic {token}\r\n"));
    }
    req.push_str("\r\n");
    s.write_all(req.as_bytes()).await?;

    // Byteweise bis zum Ende des Antwortkopfs lesen: Alles danach gehört schon
    // zur getunnelten Verbindung.
    let mut head = Vec::with_capacity(128);
    let mut byte = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        if head.len() >= 8192 || s.read(&mut byte).await? == 0 {
            return Err(bad_response());
        }
        head.push(byte[0]);
    }
    let status = std::str::from_utf8(&head)
        .ok()
        .and_then(|h| h.lines().next())
        .filter(|line| line.starts_with("HTTP/1."))
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse::<u16>().ok());
    match status {
        Some(200..=299) => Ok(()),
        Some(407) => Err(proxy_error(tr("core.proxy.authFailed"))),
        Some(code) => Err(failed(&code.to_string())),
        None => Err(bad_response()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[test]
    fn parses_addresses() {
        let p = Proxy::parse("socks5://127.0.0.1:9050").unwrap();
        assert_eq!((p.kind, p.host.as_str(), p.port, p.auth.is_none()), (ProxyKind::Socks5, "127.0.0.1", 9050, true));
        assert_eq!(p.reqwest_url(), "socks5h://127.0.0.1:9050");
        assert_eq!(p.webview_url(), "socks5://127.0.0.1:9050");

        assert_eq!(Proxy::parse("127.0.0.1:9150").unwrap(), Proxy::parse("socks5h://127.0.0.1:9150").unwrap());
        assert_eq!(Proxy::parse(" socks://localhost:1080 ").unwrap().host, "localhost");

        let http = Proxy::parse("http://127.0.0.1:8118").unwrap();
        assert_eq!(http.kind, ProxyKind::Http);
        assert_eq!(http.reqwest_url(), "http://127.0.0.1:8118");
        assert_eq!(Proxy::parse("http://127.0.0.1:80").unwrap().port, 80);

        let v6 = Proxy::parse("socks5://[::1]:9050").unwrap();
        assert_eq!((v6.host.as_str(), v6.address()), ("::1", "[::1]:9050".to_string()));

        let auth = Proxy::parse("socks5://nutzer:geheim-1@10.0.0.2:1080").unwrap();
        assert_eq!(auth.auth, Some(("nutzer".into(), "geheim-1".into())));
        assert_eq!(auth.reqwest_url(), "socks5h://nutzer:geheim-1@10.0.0.2:1080");
        assert_eq!(auth.webview_url(), "socks5://10.0.0.2:1080");
        assert!(!format!("{auth:?}").contains("geheim"));
    }

    #[test]
    fn rejects_unsafe_or_unclear_addresses() {
        for bad in [
            "",
            "socks5://127.0.0.1",
            "http://127.0.0.1",
            "127.0.0.1",
            "socks4://127.0.0.1:9050",
            "socks4a://127.0.0.1:9050",
            "https://127.0.0.1:8443",
            "ftp://127.0.0.1:21",
            "socks5://127.0.0.1:9050/pfad",
            "socks5://127.0.0.1:9050?x=1",
            "socks5://:9050",
            "socks5://a b:9050",
            "socks5://n%40me:pw@127.0.0.1:9050",
            "socks5://[::1]",
        ] {
            assert!(Proxy::parse(bad).is_err(), "{bad:?} müsste abgelehnt werden");
        }
    }

    #[test]
    fn tor_preset_isolates_circuits() {
        let p = Proxy::tor(TOR_PORT, "abc123");
        assert_eq!(p.reqwest_url(), "socks5h://rostfrei:abc123@127.0.0.1:9050");
        assert_eq!(p.webview_url(), "socks5://127.0.0.1:9050");
    }

    async fn listener() -> (TcpListener, Proxy) {
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        (l, Proxy::parse(&format!("socks5://127.0.0.1:{port}")).unwrap())
    }

    #[tokio::test]
    async fn socks5_sends_name_and_login() {
        let (l, mut proxy) = listener().await;
        proxy.auth = Some(("rostfrei".into(), "kreis7".into()));
        let server = tokio::spawn(async move {
            let (mut s, _) = l.accept().await.unwrap();
            let mut greet = [0u8; 4];
            s.read_exact(&mut greet).await.unwrap();
            assert_eq!(greet, [0x05, 0x02, 0x00, 0x02]);
            s.write_all(&[0x05, 0x02]).await.unwrap();
            let mut login = [0u8; 2 + 8 + 1 + 6];
            s.read_exact(&mut login).await.unwrap();
            assert_eq!(&login[..], b"\x01\x08rostfrei\x06kreis7");
            s.write_all(&[0x01, 0x00]).await.unwrap();
            let mut req = [0u8; 5 + 18 + 2];
            s.read_exact(&mut req).await.unwrap();
            assert_eq!(&req[..5], &[0x05, 0x01, 0x00, 0x03, 18]);
            assert_eq!(&req[5..23], b"gateway.discord.gg");
            assert_eq!(&req[23..], &443u16.to_be_bytes());
            s.write_all(&[0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]).await.unwrap();
            s.write_all(b"ok").await.unwrap();
        });
        let mut stream = proxy.connect("gateway.discord.gg", 443).await.unwrap();
        let mut buf = [0u8; 2];
        stream.read_exact(&mut buf).await.unwrap();
        assert_eq!(&buf, b"ok");
        server.await.unwrap();
    }

    #[tokio::test]
    async fn socks5_reports_refusal() {
        let (l, proxy) = listener().await;
        tokio::spawn(async move {
            let (mut s, _) = l.accept().await.unwrap();
            let mut greet = [0u8; 3];
            s.read_exact(&mut greet).await.unwrap();
            s.write_all(&[0x05, 0x00]).await.unwrap();
            let mut req = [0u8; 5 + 11 + 2];
            s.read_exact(&mut req).await.unwrap();
            s.write_all(&[0x05, 0x04, 0x00, 0x01, 0, 0, 0, 0, 0, 0]).await.unwrap();
        });
        let err = proxy.connect("discord.com", 443).await.unwrap_err();
        assert!(err.to_string().contains('4'), "{err}");
    }

    #[tokio::test]
    async fn socks5_rejected_login() {
        let (l, mut proxy) = listener().await;
        proxy.auth = Some(("a".into(), "b".into()));
        tokio::spawn(async move {
            let (mut s, _) = l.accept().await.unwrap();
            let mut greet = [0u8; 4];
            s.read_exact(&mut greet).await.unwrap();
            s.write_all(&[0x05, 0xff]).await.unwrap();
        });
        let err = proxy.connect("discord.com", 443).await.unwrap_err();
        assert_eq!(err.to_string(), tr("core.proxy.authFailed"));
    }

    #[tokio::test]
    async fn http_connect_tunnel() {
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        let proxy = Proxy::parse(&format!("http://u:p@127.0.0.1:{port}")).unwrap();
        tokio::spawn(async move {
            let (mut s, _) = l.accept().await.unwrap();
            let mut head = Vec::new();
            let mut b = [0u8; 1];
            while !head.ends_with(b"\r\n\r\n") {
                s.read_exact(&mut b).await.unwrap();
                head.push(b[0]);
            }
            let head = String::from_utf8(head).unwrap();
            assert!(head.starts_with("CONNECT discord.com:443 HTTP/1.1\r\nHost: discord.com:443\r\n"), "{head}");
            assert!(head.contains("Proxy-Authorization: Basic dTpw\r\n"), "{head}");
            s.write_all(b"HTTP/1.1 200 Connection established\r\n\r\nhallo").await.unwrap();
        });
        let mut stream = proxy.connect("discord.com", 443).await.unwrap();
        let mut buf = [0u8; 5];
        stream.read_exact(&mut buf).await.unwrap();
        assert_eq!(&buf, b"hallo");
    }

    #[tokio::test]
    async fn http_connect_errors() {
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        let proxy = Proxy::parse(&format!("http://127.0.0.1:{port}")).unwrap();
        tokio::spawn(async move {
            for answer in [&b"HTTP/1.1 407 Proxy Authentication Required\r\n\r\n"[..], b"SSH-2.0-OpenSSH\r\n\r\n"] {
                let (mut s, _) = l.accept().await.unwrap();
                let mut buf = [0u8; 256];
                let _ = s.read(&mut buf).await;
                s.write_all(answer).await.unwrap();
            }
        });
        assert_eq!(proxy.connect("discord.com", 443).await.unwrap_err().to_string(), tr("core.proxy.authFailed"));
        assert_eq!(proxy.connect("discord.com", 443).await.unwrap_err().to_string(), tr("core.proxy.badResponse"));
    }

    #[tokio::test]
    async fn unreachable_proxy_names_address() {
        let (l, proxy) = listener().await;
        drop(l);
        let err = proxy.connect("discord.com", 443).await.unwrap_err();
        assert!(err.to_string().contains(&proxy.address()), "{err}");
    }
}
