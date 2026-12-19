//! Bots und Apps: Befehlsindex (Slash-, Nutzer- und Nachrichtenbefehle) und
//! Interaktionen – Befehle ausführen, Knöpfe und Auswahlmenüs bedienen,
//! Formulare absenden.
//!
//! Interaktionen gehen per `POST /interactions` an Discord, die Antwort kommt
//! über das Gateway (`INTERACTION_SUCCESS`, `INTERACTION_FAILURE`,
//! `INTERACTION_MODAL_CREATE`, …) an die Sitzung mit dieser `session_id`.

use std::collections::HashSet;

use serde_json::{json, Map, Value};

use crate::error::{Error, Result};
use crate::i18n::tr;
use crate::permissions;
use crate::snowflake;

/// Interaktionsarten (`type`)
pub const APPLICATION_COMMAND: u8 = 2;
pub const MESSAGE_COMPONENT: u8 = 3;
pub const AUTOCOMPLETE: u8 = 4;
pub const MODAL_SUBMIT: u8 = 5;

/// Befehlsarten
pub const CHAT_INPUT: u64 = 1;
pub const USER_COMMAND: u64 = 2;
pub const MESSAGE_COMMAND: u64 = 3;

/// Wo ein Befehl benutzt wird (`contexts` eines Befehls)
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Place {
    Guild = 0,
    BotDm = 1,
    PrivateChannel = 2,
}

/// Bedienbare Komponenten, die eine Interaktion auslösen
const CLICKABLE: [u8; 6] = [2, 3, 5, 6, 7, 8];
const MAX_VALUES: usize = 25;
const MAX_CUSTOM_ID: usize = 100;
/// Formulare: Text bis 4000 Zeichen, Werte von Auswahlfeldern bis 100
const MAX_TEXT: usize = 4000;

/// Ungültige Daten (von der App oder der Oberfläche)
fn invalid() -> Error {
    Error::Invalid(tr("core.error.badInteraction"))
}

fn check_id(id: &str) -> Result<()> {
    if snowflake::is_valid(id) {
        Ok(())
    } else {
        Err(invalid())
    }
}

/// Discords Client schickt eine Snowflake als Nonce; die Oberfläche erzeugt
/// sie, damit die Antwort-Ereignisse zugeordnet werden können.
fn check_nonce(nonce: &str) -> Result<()> {
    if !nonce.is_empty() && nonce.len() <= 25 && nonce.bytes().all(|b| b.is_ascii_digit()) {
        Ok(())
    } else {
        Err(invalid())
    }
}

fn check_custom_id(custom_id: &str) -> Result<()> {
    let n = custom_id.chars().count();
    if (1..=MAX_CUSTOM_ID).contains(&n) {
        Ok(())
    } else {
        Err(invalid())
    }
}

/// Wohin eine Interaktion geht.
#[derive(Debug, Clone)]
pub struct Target<'a> {
    pub application_id: &'a str,
    pub channel_id: &'a str,
    pub guild_id: Option<&'a str>,
    /// Gateway-Sitzung, an die Discord die Antwort-Ereignisse schickt
    pub session_id: Option<&'a str>,
    pub nonce: &'a str,
}

impl Target<'_> {
    fn base(&self, kind: u8) -> Result<Value> {
        check_id(self.application_id)?;
        check_id(self.channel_id)?;
        check_nonce(self.nonce)?;
        let mut v = json!({
            "type": kind,
            "application_id": self.application_id,
            "channel_id": self.channel_id,
            "nonce": self.nonce,
        });
        if let Some(g) = self.guild_id {
            check_id(g)?;
            v["guild_id"] = json!(g);
        }
        if let Some(s) = self.session_id.filter(|s| !s.is_empty()) {
            v["session_id"] = json!(s);
        }
        Ok(v)
    }
}

// ------------------------------------------------------------ Befehlsindex

/// Führt Befehlsindizes (Server, Kanal, eigene Apps) zusammen: nur Befehle,
/// die hier benutzt werden dürfen, jeder Befehl einmal, nach Namen sortiert.
///
/// `perms`: Rechte im Kanal (bei Servern). Befehle mit
/// `default_member_permissions` werden ausgeblendet, wenn Rechte fehlen und
/// der Server keine eigenen Freigaben für den Befehl eingestellt hat.
pub fn merge_indexes(indexes: &[Value], place: Place, perms: Option<u64>) -> Value {
    let mut apps: Vec<Value> = Vec::new();
    let mut app_ids = HashSet::new();
    let mut commands: Vec<Value> = Vec::new();
    let mut command_ids = HashSet::new();

    for index in indexes {
        for a in index["applications"].as_array().into_iter().flatten() {
            let Some(id) = a["id"].as_str().filter(|id| snowflake::is_valid(id)) else { continue };
            if !app_ids.insert(id.to_string()) {
                continue;
            }
            apps.push(json!({
                "id": id,
                "name": a["name"].as_str().unwrap_or_default(),
                "icon": a["icon"],
                "bot_id": a["bot_id"].as_str().or_else(|| a["bot"]["id"].as_str()),
            }));
        }
        for c in index["application_commands"].as_array().into_iter().flatten() {
            let kind = c["type"].as_u64().unwrap_or(CHAT_INPUT);
            if !(CHAT_INPUT..=MESSAGE_COMMAND).contains(&kind) {
                continue;
            }
            let (Some(id), Some(_app), Some(_name)) = (
                c["id"].as_str().filter(|id| snowflake::is_valid(id)),
                c["application_id"].as_str().filter(|id| snowflake::is_valid(id)),
                c["name"].as_str().filter(|n| !n.is_empty()),
            ) else {
                continue;
            };
            if c["version"].as_str().is_none() {
                continue;
            }
            if let Some(contexts) = c["contexts"].as_array() {
                if !contexts.iter().any(|x| x.as_u64() == Some(place as u64)) {
                    continue;
                }
            }
            if place == Place::Guild && !allowed_by_default(c, perms) {
                continue;
            }
            if !command_ids.insert(id.to_string()) {
                continue;
            }
            commands.push(c.clone());
        }
    }

    // Nur Apps, von denen auch Befehle da sind
    let used: HashSet<&str> = commands.iter().filter_map(|c| c["application_id"].as_str()).collect();
    apps.retain(|a| a["id"].as_str().is_some_and(|id| used.contains(id)));
    commands.sort_by(|a, b| {
        let key = |c: &Value| c["name"].as_str().unwrap_or_default().to_lowercase();
        key(a).cmp(&key(b))
    });
    json!({ "applications": apps, "commands": commands })
}

fn allowed_by_default(c: &Value, perms: Option<u64>) -> bool {
    let Some(perms) = perms else { return true };
    if perms & permissions::ADMINISTRATOR != 0 {
        return true;
    }
    // Eigene Freigaben des Servers: die prüft Discord beim Ausführen.
    if c["permissions"].as_object().is_some_and(|p| !p.is_empty()) {
        return true;
    }
    match c["default_member_permissions"].as_str().and_then(|p| p.parse::<u64>().ok()) {
        Some(needed) => perms & needed == needed && needed != 0,
        None => true,
    }
}

// ----------------------------------------------------------- Befehle senden

/// Eine Befehlsoption aus der Oberfläche: Name, Typ und Wert bzw. Unteroptionen.
fn check_options(options: &Value, depth: u8) -> Result<Value> {
    let Some(list) = options.as_array() else {
        return if options.is_null() { Ok(json!([])) } else { Err(invalid()) };
    };
    if list.len() > 25 || depth > 2 {
        return Err(invalid());
    }
    let mut out = Vec::with_capacity(list.len());
    for o in list {
        let kind = o["type"].as_u64().unwrap_or(0);
        let name = o["name"].as_str().unwrap_or_default();
        if !(1..=11).contains(&kind) || name.is_empty() || name.chars().count() > 32 {
            return Err(invalid());
        }
        let mut item = json!({ "type": kind, "name": name });
        if kind <= 2 {
            item["options"] = check_options(&o["options"], depth + 1)?;
        } else {
            let value = &o["value"];
            let ok = match value {
                Value::String(s) => s.chars().count() <= 6000,
                Value::Number(_) | Value::Bool(_) => true,
                _ => false,
            };
            if !ok {
                return Err(invalid());
            }
            item["value"] = value.clone();
            if o["focused"].as_bool() == Some(true) {
                item["focused"] = json!(true);
            }
        }
        out.push(item);
    }
    Ok(Value::Array(out))
}

/// Dateien, die mit einer Interaktion hochgeladen werden: `{id, filename}`.
fn attachment_list(files: &[String]) -> Value {
    files
        .iter()
        .enumerate()
        .map(|(i, name)| json!({ "id": i.to_string(), "filename": name }))
        .collect()
}

/// Befehl ausführen (`kind` = [`APPLICATION_COMMAND`]) oder Vorschläge für
/// die Option abfragen, die gerade getippt wird ([`AUTOCOMPLETE`]).
///
/// `command` ist der Befehl, wie ihn der Index geliefert hat; `options` die
/// ausgefüllten Optionen (bei Unterbefehlen verschachtelt); `target_id` bei
/// Nutzer- und Nachrichtenbefehlen der Nutzer bzw. die Nachricht.
pub fn command_payload(
    target: &Target<'_>,
    kind: u8,
    command: &Value,
    options: &Value,
    target_id: Option<&str>,
    files: &[String],
) -> Result<Value> {
    if kind != APPLICATION_COMMAND && kind != AUTOCOMPLETE {
        return Err(invalid());
    }
    let (Some(id), Some(version), Some(name)) = (
        command["id"].as_str(),
        command["version"].as_str(),
        // Bei übersetzten Befehlen steht der eigentliche Name in name_default
        command["name_default"].as_str().or(command["name"].as_str()).filter(|n| !n.is_empty()),
    ) else {
        return Err(invalid());
    };
    check_id(id)?;
    check_id(version)?;
    if command["application_id"].as_str() != Some(target.application_id) {
        return Err(invalid());
    }
    let command_type = command["type"].as_u64().unwrap_or(CHAT_INPUT);
    let mut data = json!({
        "version": version,
        "id": id,
        "name": name,
        "type": command_type,
        "options": check_options(options, 0)?,
        "application_command": command,
        "attachments": attachment_list(files),
    });
    match command_type {
        CHAT_INPUT => {}
        USER_COMMAND | MESSAGE_COMMAND => {
            let t = target_id.ok_or_else(invalid)?;
            check_id(t)?;
            data["target_id"] = json!(t);
        }
        _ => return Err(invalid()),
    }
    if kind == AUTOCOMPLETE {
        // Vorschläge: keine Dateien, die getippte Option ist markiert
        data["attachments"] = json!([]);
    }
    let mut v = target.base(kind)?;
    v["data"] = data;
    Ok(v)
}

/// Knopf gedrückt oder im Auswahlmenü gewählt.
pub fn component_payload(
    target: &Target<'_>,
    message_id: &str,
    message_flags: u64,
    component_type: u8,
    custom_id: &str,
    values: &[String],
) -> Result<Value> {
    check_id(message_id)?;
    check_custom_id(custom_id)?;
    if !CLICKABLE.contains(&component_type) || values.len() > MAX_VALUES {
        return Err(invalid());
    }
    if values.iter().any(|v| v.is_empty() || v.chars().count() > 100) {
        return Err(invalid());
    }
    let mut data = json!({ "component_type": component_type, "custom_id": custom_id });
    if component_type != 2 {
        data["values"] = json!(values);
    }
    let mut v = target.base(MESSAGE_COMPONENT)?;
    v["message_id"] = json!(message_id);
    v["message_flags"] = json!(message_flags);
    v["data"] = data;
    Ok(v)
}

/// Prüft die ausgefüllten Felder eines Formulars (Komponenten wie beim
/// Absenden: Zeilen, Beschriftungen, Textfelder, Auswahlfelder, …).
fn check_modal_components(list: &Value, depth: u8) -> Result<Value> {
    let Some(list) = list.as_array() else { return Err(invalid()) };
    if list.len() > 10 || depth > 2 {
        return Err(invalid());
    }
    let mut out = Vec::new();
    for c in list {
        let kind = c["type"].as_u64().unwrap_or(0) as u8;
        let mut item = Map::new();
        item.insert("type".into(), json!(kind));
        if let Some(id) = c["id"].as_u64() {
            item.insert("id".into(), json!(id));
        }
        match kind {
            // Zeile: enthält das Feld
            1 => {
                item.insert("components".into(), check_modal_components(&c["components"], depth + 1)?);
            }
            // Beschriftung: genau ein Feld
            18 => {
                let inner = check_modal_components(&json!([c["component"].clone()]), depth + 1)?;
                let first = inner.as_array().and_then(|a| a.first()).cloned().ok_or_else(invalid)?;
                item.insert("component".into(), first);
            }
            // Textfeld
            4 => {
                let custom_id = c["custom_id"].as_str().unwrap_or_default();
                check_custom_id(custom_id)?;
                let value = c["value"].as_str().unwrap_or_default();
                if value.chars().count() > MAX_TEXT {
                    return Err(invalid());
                }
                item.insert("custom_id".into(), json!(custom_id));
                item.insert("value".into(), json!(value));
            }
            // Auswahlfelder, Datei-Upload, Kontrollkästchen-Gruppe
            3 | 5 | 6 | 7 | 8 | 19 | 22 => {
                let custom_id = c["custom_id"].as_str().unwrap_or_default();
                check_custom_id(custom_id)?;
                let values: Vec<String> = c["values"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|v| v.as_str().map(str::to_string))
                    .collect();
                if values.len() > MAX_VALUES || values.iter().any(|v| v.is_empty() || v.chars().count() > 100) {
                    return Err(invalid());
                }
                item.insert("custom_id".into(), json!(custom_id));
                item.insert("values".into(), json!(values));
            }
            // Optionsfeld: ein Wert (oder keiner)
            21 => {
                let custom_id = c["custom_id"].as_str().unwrap_or_default();
                check_custom_id(custom_id)?;
                let value = c["value"].as_str().filter(|v| !v.is_empty() && v.chars().count() <= 100);
                item.insert("custom_id".into(), json!(custom_id));
                item.insert("value".into(), json!(value));
            }
            // Kontrollkästchen
            23 => {
                let custom_id = c["custom_id"].as_str().unwrap_or_default();
                check_custom_id(custom_id)?;
                item.insert("custom_id".into(), json!(custom_id));
                item.insert("value".into(), json!(c["value"].as_bool().unwrap_or(false)));
            }
            // Text im Formular: nur Typ und ID, wie Discord es Bots weitergibt
            10 => {
                if !item.contains_key("id") {
                    continue;
                }
            }
            _ => return Err(invalid()),
        }
        out.push(Value::Object(item));
    }
    Ok(Value::Array(out))
}

/// Formular absenden. `modal_id` ist die ID aus `INTERACTION_MODAL_CREATE`.
pub fn modal_payload(
    target: &Target<'_>,
    modal_id: &str,
    custom_id: &str,
    components: &Value,
    files: &[String],
) -> Result<Value> {
    check_id(modal_id)?;
    check_custom_id(custom_id)?;
    let mut v = target.base(MODAL_SUBMIT)?;
    v["data"] = json!({
        "id": modal_id,
        "custom_id": custom_id,
        "components": check_modal_components(components, 0)?,
    });
    if !files.is_empty() {
        v["data"]["attachments"] = attachment_list(files);
    }
    Ok(v)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target() -> Target<'static> {
        Target {
            application_id: "100",
            channel_id: "200",
            guild_id: Some("300"),
            session_id: Some("abc"),
            nonce: "1234567890",
        }
    }

    fn cmd(id: &str, app: &str, name: &str) -> Value {
        json!({"id": id, "application_id": app, "version": "9", "type": 1, "name": name, "description": "d"})
    }

    #[test]
    fn index_is_merged_filtered_and_sorted() {
        let guild = json!({
            "applications": [{"id": "100", "name": "Bot", "icon": null, "bot": {"id": "101"}}, {"id": "500", "name": "Ohne Befehle"}],
            "application_commands": [
                cmd("2", "100", "zeta"),
                cmd("1", "100", "Alpha"),
                {"id": "3", "application_id": "100", "version": "9", "type": 4, "name": "start"},
                {"id": "4", "application_id": "100", "version": "9", "type": 1, "name": "admin", "default_member_permissions": "8"},
                {"id": "6", "application_id": "100", "type": 1, "name": "ohneversion"}
            ],
            "version": "1"
        });
        let user = json!({
            "applications": [{"id": "100", "name": "Bot doppelt"}, {"id": "700", "name": "Eigene App", "bot_id": "701"}],
            "application_commands": [
                cmd("1", "100", "Alpha"),
                {"id": "7", "application_id": "700", "version": "9", "type": 1, "name": "nur-dm", "contexts": [1, 2]},
                {"id": "8", "application_id": "700", "version": "9", "type": 3, "name": "Übersetzen", "contexts": [0, 1, 2]}
            ]
        });
        let perms = permissions::SEND_MESSAGES | permissions::VIEW_CHANNEL;
        let merged = merge_indexes(&[guild, user], Place::Guild, Some(perms));
        let names: Vec<&str> = merged["commands"].as_array().unwrap().iter().map(|c| c["name"].as_str().unwrap()).collect();
        assert_eq!(names, ["Alpha", "zeta", "Übersetzen"], "ohne Einstiegsbefehl, Admin-Befehl, DM-Befehl und doppelte");
        let apps: Vec<&str> = merged["applications"].as_array().unwrap().iter().map(|a| a["name"].as_str().unwrap()).collect();
        assert_eq!(apps, ["Bot", "Eigene App"]);
        assert_eq!(merged["applications"][0]["bot_id"], "101");

        let dm = merge_indexes(&[json!({"applications": [{"id": "700", "name": "A"}], "application_commands": [
            {"id": "7", "application_id": "700", "version": "9", "type": 1, "name": "nur-dm", "contexts": [1, 2]}
        ]})], Place::BotDm, None);
        assert_eq!(dm["commands"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn admin_sees_restricted_commands() {
        let index = json!({"applications": [{"id": "100", "name": "Bot"}], "application_commands": [
            {"id": "4", "application_id": "100", "version": "9", "type": 1, "name": "admin", "default_member_permissions": "8"},
            {"id": "5", "application_id": "100", "version": "9", "type": 1, "name": "mods", "default_member_permissions": "8192",
             "permissions": {"roles": {"42": true}}}
        ]});
        let plain = merge_indexes(std::slice::from_ref(&index), Place::Guild, Some(permissions::SEND_MESSAGES));
        assert_eq!(plain["commands"].as_array().unwrap().len(), 1, "Freigabe für eine Rolle prüft Discord");
        let admin = merge_indexes(&[index], Place::Guild, Some(permissions::ADMINISTRATOR));
        assert_eq!(admin["commands"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn command_payload_has_all_fields() {
        let c = cmd("1", "100", "wetter");
        let options = json!([{"type": 3, "name": "ort", "value": "Berlin"}, {"type": 5, "name": "morgen", "value": true}]);
        let v = command_payload(&target(), APPLICATION_COMMAND, &c, &options, None, &["bild.png".into()]).unwrap();
        assert_eq!(v["type"], 2);
        assert_eq!(v["application_id"], "100");
        assert_eq!(v["guild_id"], "300");
        assert_eq!(v["session_id"], "abc");
        assert_eq!(v["nonce"], "1234567890");
        assert_eq!(v["data"]["version"], "9");
        assert_eq!(v["data"]["name"], "wetter");
        assert_eq!(v["data"]["options"][0]["value"], "Berlin");
        assert_eq!(v["data"]["attachments"][0], json!({"id": "0", "filename": "bild.png"}));
        assert_eq!(v["data"]["application_command"]["id"], "1");
        assert!(v.get("message_id").is_none());

        let mut localized = cmd("1", "100", "météo");
        localized["name_default"] = json!("wetter");
        let v = command_payload(&target(), APPLICATION_COMMAND, &localized, &Value::Null, None, &[]).unwrap();
        assert_eq!(v["data"]["name"], "wetter", "Originalname statt Übersetzung");
    }

    #[test]
    fn subcommands_and_autocomplete() {
        let c = cmd("1", "100", "musik");
        let options = json!([{"type": 1, "name": "spielen", "options": [{"type": 3, "name": "titel", "value": "ro", "focused": true}]}]);
        let v = command_payload(&target(), AUTOCOMPLETE, &c, &options, None, &[]).unwrap();
        assert_eq!(v["type"], 4);
        assert_eq!(v["data"]["options"][0]["options"][0]["focused"], true);
        // Unterbefehl ohne Wert, Parameter ohne Unteroptionen
        assert!(v["data"]["options"][0].get("value").is_none());
    }

    #[test]
    fn context_commands_need_a_target() {
        let mut c = cmd("1", "100", "Übersetzen");
        c["type"] = json!(3);
        assert!(command_payload(&target(), APPLICATION_COMMAND, &c, &Value::Null, None, &[]).is_err());
        let v = command_payload(&target(), APPLICATION_COMMAND, &c, &Value::Null, Some("555"), &[]).unwrap();
        assert_eq!(v["data"]["target_id"], "555");
        assert_eq!(v["data"]["options"], json!([]));
    }

    #[test]
    fn bad_input_is_rejected() {
        let c = cmd("1", "100", "x");
        // App passt nicht zum Befehl
        let mut t = target();
        t.application_id = "999";
        assert!(command_payload(&t, APPLICATION_COMMAND, &c, &Value::Null, None, &[]).is_err());
        // Nonce mit Fremdzeichen
        let mut t = target();
        t.nonce = "abc";
        assert!(command_payload(&t, APPLICATION_COMMAND, &c, &Value::Null, None, &[]).is_err());
        // Option mit Objekt als Wert
        let bad = json!([{"type": 3, "name": "a", "value": {"x": 1}}]);
        assert!(command_payload(&target(), APPLICATION_COMMAND, &c, &bad, None, &[]).is_err());
        // Knopf ohne custom_id, Link-Knopf-Typ, zu lange custom_id
        assert!(component_payload(&target(), "5", 0, 2, "", &[]).is_err());
        assert!(component_payload(&target(), "5", 0, 1, "x", &[]).is_err());
        assert!(component_payload(&target(), "5", 0, 2, &"x".repeat(101), &[]).is_err());
    }

    #[test]
    fn component_payload_for_buttons_and_selects() {
        let b = component_payload(&target(), "555", 32768, 2, "ok", &[]).unwrap();
        assert_eq!(b["type"], 3);
        assert_eq!(b["message_id"], "555");
        assert_eq!(b["message_flags"], 32768);
        assert_eq!(b["data"], json!({"component_type": 2, "custom_id": "ok"}));
        let s = component_payload(&target(), "555", 0, 3, "farbe", &["rot".into(), "blau".into()]).unwrap();
        assert_eq!(s["data"]["values"], json!(["rot", "blau"]));
    }

    #[test]
    fn modal_payload_keeps_structure() {
        let components = json!([
            {"type": 1, "components": [{"type": 4, "custom_id": "name", "value": "Ada", "label": "wird weggelassen"}]},
            {"type": 18, "id": 3, "component": {"type": 3, "custom_id": "farbe", "values": ["rot"]}},
            {"type": 10, "id": 4},
            {"type": 10},
            {"type": 18, "component": {"type": 23, "custom_id": "ja", "value": true}},
            {"type": 18, "component": {"type": 21, "custom_id": "wahl", "value": "b"}}
        ]);
        let v = modal_payload(&target(), "777", "form", &components, &[]).unwrap();
        assert_eq!(v["type"], 5);
        assert!(v.get("message_id").is_none());
        let c = &v["data"]["components"];
        assert_eq!(v["data"]["id"], "777");
        assert_eq!(c[0]["components"][0], json!({"type": 4, "custom_id": "name", "value": "Ada"}));
        assert_eq!(c[1], json!({"type": 18, "id": 3, "component": {"type": 3, "custom_id": "farbe", "values": ["rot"]}}));
        assert_eq!(c[2], json!({"type": 10, "id": 4}));
        assert_eq!(c[3]["component"]["value"], true, "Text ohne ID entfällt");
        assert_eq!(c[4]["component"]["value"], "b");
        assert!(v["data"].get("attachments").is_none());

        let upload = json!([{"type": 18, "component": {"type": 19, "custom_id": "datei", "values": ["0"]}}]);
        let v = modal_payload(&target(), "777", "form", &upload, &["a.txt".into()]).unwrap();
        assert_eq!(v["data"]["attachments"][0]["filename"], "a.txt");

        let unknown = json!([{"type": 99}]);
        assert!(modal_payload(&target(), "777", "form", &unknown, &[]).is_err());
        let long = json!([{"type": 1, "components": [{"type": 4, "custom_id": "x", "value": "a".repeat(4001)}]}]);
        assert!(modal_payload(&target(), "777", "form", &long, &[]).is_err());
    }
}
