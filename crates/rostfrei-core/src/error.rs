use std::fmt;

use serde_json::Value;

use crate::i18n::{tr, trf};

/// Fehler des Kerns. Die Meldungen erscheinen in der gewählten Sprache (siehe [`crate::i18n`]).
#[derive(Debug)]
pub enum Error {
    Network(reqwest::Error),
    Api {
        status: u16,
        code: i64,
        message: String,
    },
    Unauthorized,
    /// Discord verlangt eine zweite Bestätigung (Ticket und mögliche Wege)
    Mfa(Value),
    RateLimited(f64),
    Invalid(String),
    Other(String),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let text = match self {
            Error::Network(e) => trf("core.error.network", &[("detail", e)]),
            Error::Api { message, .. } => message.clone(),
            Error::Unauthorized => tr("core.error.unauthorized"),
            // Die Oberfläche erkennt das am Anfang, fragt nach und wiederholt den Schritt
            Error::Mfa(request) => format!("mfa:{request}"),
            Error::RateLimited(secs) => trf("core.error.rateLimited", &[("seconds", &format!("{secs:.0}"))]),
            Error::Invalid(detail) => trf("core.error.invalid", &[("detail", detail)]),
            Error::Other(message) => message.clone(),
        };
        f.write_str(&text)
    }
}

impl std::error::Error for Error {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Error::Network(e) => Some(e),
            _ => None,
        }
    }
}

impl From<reqwest::Error> for Error {
    fn from(e: reqwest::Error) -> Self {
        Error::Network(e)
    }
}

pub type Result<T> = std::result::Result<T, Error>;

impl Error {
    /// Baut aus einer Discord-Fehlerantwort eine verständliche Meldung.
    pub(crate) fn from_api(status: u16, body: &Value) -> Self {
        if body.get("captcha_key").is_some() {
            return Error::Api {
                status,
                code: -1,
                message: tr("core.error.captcha"),
            };
        }
        let code = body["code"].as_i64().unwrap_or(0);
        let detail = first_error_message(&body["errors"]);
        let message = match code {
            50001 => tr("core.error.noAccess"),
            50013 => tr("core.error.noPermission"),
            50006 => tr("core.error.emptyMessage"),
            50007 => tr("core.error.cannotMessageUser"),
            50008 => tr("core.error.cannotSendHere"),
            20016 | 20028 => tr("core.error.slowmode"),
            40002 => tr("core.error.verifyAccount"),
            40005 | 40006 => tr("core.error.fileTooLarge"),
            10003 => tr("core.error.unknownChannel"),
            10008 => tr("core.error.unknownMessage"),
            80004 => tr("core.error.unknownUsername"),
            _ => detail
                .or_else(|| body["message"].as_str().map(str::to_string))
                .unwrap_or_else(|| trf("core.error.discord", &[("status", &status)])),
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
        assert!(Error::from_api(400, &body).to_string().to_lowercase().contains("captcha"));
    }
}
