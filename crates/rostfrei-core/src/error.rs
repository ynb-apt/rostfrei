use serde_json::Value;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum Error {
    #[error("Netzwerkfehler: {0}")]
    Network(#[from] reqwest::Error),

    #[error("{message}")]
    Api {
        status: u16,
        code: i64,
        message: String,
    },

    #[error("Nicht angemeldet oder Token ungültig")]
    Unauthorized,

    #[error("Zu viele Anfragen – bitte {0:.0} s warten")]
    RateLimited(f64),

    #[error("Ungültige Eingabe: {0}")]
    Invalid(String),

    #[error("{0}")]
    Other(String),
}

pub type Result<T> = std::result::Result<T, Error>;

impl Error {
    /// Baut aus einer Discord-Fehlerantwort eine verständliche Meldung.
    pub(crate) fn from_api(status: u16, body: &Value) -> Self {
        if body.get("captcha_key").is_some() {
            return Error::Api {
                status,
                code: -1,
                message: "Discord verlangt ein Captcha. Bitte nutze die Anmeldung im Browserfenster."
                    .into(),
            };
        }
        let code = body["code"].as_i64().unwrap_or(0);
        let detail = first_error_message(&body["errors"]);
        let message = match code {
            50001 => "Kein Zugriff auf diesen Kanal.".to_string(),
            50013 => "Dafür fehlt dir die Berechtigung.".to_string(),
            50006 => "Leere Nachrichten können nicht gesendet werden.".to_string(),
            50007 => "Diesem Nutzer können keine Nachrichten gesendet werden.".to_string(),
            50008 => "In diesem Kanal können keine Nachrichten gesendet werden.".to_string(),
            20016 | 20028 => "Langsamer Modus aktiv – bitte kurz warten.".to_string(),
            40002 => "Discord verlangt, dass du dein Konto verifizierst (im Browser).".to_string(),
            40005 | 40006 => "Die Datei ist zu groß.".to_string(),
            10003 => "Kanal nicht gefunden.".to_string(),
            10008 => "Nachricht nicht gefunden.".to_string(),
            _ => detail
                .or_else(|| body["message"].as_str().map(str::to_string))
                .unwrap_or_else(|| format!("Discord-Fehler (HTTP {status})")),
        };
        Error::Api {
            status,
            code,
            message,
        }
    }
}

/// Sucht in verschachtelten Formularfehlern (`errors.x._errors[0].message`)
/// die erste konkrete Meldung.
fn first_error_message(v: &Value) -> Option<String> {
    let map = v.as_object()?;
    if let Some(msg) = map
        .get("_errors")
        .and_then(|e| e.as_array())
        .and_then(|a| a.first())
        .and_then(|e| e["message"].as_str())
    {
        return Some(msg.to_string());
    }
    map.values().find_map(first_error_message)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn nested_form_error() {
        let body = json!({"code": 50035, "message": "Invalid Form Body",
            "errors": {"content": {"_errors": [{"code": "BASE_TYPE_MAX_LENGTH", "message": "Zu lang"}]}}});
        assert_eq!(Error::from_api(400, &body).to_string(), "Zu lang");
    }

    #[test]
    fn captcha_is_explained() {
        let body = json!({"captcha_key": ["captcha-required"], "captcha_sitekey": "x"});
        assert!(Error::from_api(400, &body).to_string().contains("Captcha"));
    }
}
