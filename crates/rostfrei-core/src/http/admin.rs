//! Anfragen aus dem [Katalog](crate::catalog) und die zweite Bestätigung, die
//! Discord vor heiklen Schritten verlangt (Server löschen, Sitzungen abmelden …).

use std::time::{Duration, Instant};

use reqwest::multipart::{Form, Part};
use reqwest::Method;
use serde_json::{json, Value};

use super::{Body, Http};
use crate::catalog::{Call, Payload};
use crate::i18n::tr;
use crate::{Error, Result};

/// Discord nimmt die Bestätigung fünf Minuten lang an.
const MFA_LIFETIME: Duration = Duration::from_secs(290);

impl Http {
    pub async fn call(&self, call: &Call) -> Result<Value> {
        let reason = call.reason.as_deref();
        let method = call.method.clone();
        match &call.body {
            Payload::None => self.request_reason(method, &call.path, Body::None, reason).await,
            Payload::Json(v) => self.request_reason(method, &call.path, Body::Json(v), reason).await,
            Payload::Form { fields, mime, file_name, file } => {
                let build = || -> Result<Form> {
                    let form = fields.iter().fold(Form::new(), |f, (k, v)| f.text(k.clone(), v.clone()));
                    Ok(form.part("file", Part::bytes(file.clone()).file_name(file_name.clone()).mime_str(mime)?))
                };
                self.request_reason(method, &call.path, Body::Multipart(&build, Duration::from_secs(90)), reason).await
            }
        }
    }

    pub(super) fn mfa_token(&self) -> Option<String> {
        let guard = self.mfa.read().unwrap_or_else(|e| e.into_inner());
        guard.as_ref().filter(|(_, at)| at.elapsed() < MFA_LIFETIME).map(|(t, _)| t.clone())
    }

    pub(super) fn forget_mfa(&self) {
        *self.mfa.write().unwrap_or_else(|e| e.into_inner()) = None;
    }

    /// Bestätigung mit Code oder Passwort. Danach klappt die abgelehnte Anfrage.
    pub async fn confirm_mfa(&self, ticket: &str, kind: &str, data: &str) -> Result<()> {
        if !matches!(kind, "totp" | "sms" | "backup" | "password") || data.trim().is_empty() || data.len() > 200 {
            return Err(Error::Invalid(tr("core.error.badInput")));
        }
        // Codes dürfen mit Leerzeichen oder Bindestrich eingetippt sein, Passwörter gelten wörtlich
        let data = match kind {
            "password" => data.to_string(),
            _ => data.chars().filter(char::is_ascii_alphanumeric).collect(),
        };
        let body = json!({ "ticket": ticket, "mfa_type": kind, "data": data });
        let v = self.request(Method::POST, "/mfa/finish", Body::Json(&body)).await?;
        let token = v["token"].as_str().ok_or_else(|| Error::Other(tr("core.error.mfaFailed")))?;
        *self.mfa.write().unwrap_or_else(|e| e.into_inner()) = Some((token.to_string(), Instant::now()));
        Ok(())
    }

    /// Code per SMS anfordern; liefert die (verkürzte) Telefonnummer.
    pub async fn send_mfa_sms(&self, ticket: &str) -> Result<Option<String>> {
        let v = self.request(Method::POST, "/auth/mfa/sms/send", Body::Json(&json!({ "ticket": ticket }))).await?;
        Ok(v["phone"].as_str().map(str::to_string))
    }
}
