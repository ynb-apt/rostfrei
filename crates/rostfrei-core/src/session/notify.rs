//! Was in einer Mitteilung steht: lesbarer Text ohne Discords Codes, dazu wer
//! geschrieben hat und wo.

use serde_json::Value;

use super::{id_field, social, str_field, Session, User};
use crate::i18n::tr;
use crate::snowflake;

/// Länge des Textes in einer Mitteilung
const MAX_CHARS: usize = 240;
const MAX_LINES: usize = 4;

const VOICE_MESSAGE: u64 = 1 << 13;

/// Infos für eine mögliche Benachrichtigung zu einer neuen Nachricht.
#[derive(Debug, Clone, PartialEq)]
pub struct NotifyInfo {
    pub channel_id: String,
    pub guild_id: Option<String>,
    pub message_id: String,
    /// Wer geschrieben hat
    pub author: String,
    /// Profilbild (PNG, 128 px)
    pub avatar: Option<String>,
    /// „#kanal, Server“ bzw. Name der Gruppe; in Direktnachrichten leer
    pub place: Option<String>,
    pub body: String,
    pub muted: bool,
    /// Erwähnung oder Direktnachricht (sonst: Server mit „Alle Nachrichten“)
    pub mention: bool,
}

impl NotifyInfo {
    pub fn title(&self) -> String {
        match &self.place {
            Some(place) => format!("{} ({place})", self.author),
            None => self.author.clone(),
        }
    }
}

impl Session {
    /// Wer eine Nachricht geschrieben hat, wo und was darin steht.
    pub fn describe(&self, channel_id: &str, msg: &Value) -> NotifyInfo {
        self.notify_info(msg, channel_id, false)
    }

    pub(super) fn notify_info(&self, msg: &Value, channel_id: &str, mention: bool) -> NotifyInfo {
        let user = User::from_value(&msg["author"]);
        let author = msg["rf_name"]
            .as_str()
            .map(str::to_string)
            .or_else(|| user.as_ref().map(|u| u.display_name().to_string()))
            .unwrap_or_else(|| tr("core.someone"));
        let guild_id = self.guild_of_channel(channel_id);
        let place = match self.place_name(channel_id) {
            (channel, Some(guild)) => Some(format!("#{channel}, {guild}")),
            (group, None) => self.private_channels.get(channel_id).filter(|p| p.kind == super::GROUP_DM).map(|_| group),
        };
        let muted = match &guild_id {
            Some(g) => {
                let channel = self.guilds.get(g).and_then(|g| g.channels.get(channel_id));
                self.guild_muted(g) || channel.is_some_and(|c| self.channel_muted(g, c))
            }
            // Nachrichtenanfragen melden sich nicht (wie im offiziellen Client)
            None => self.private_channels.get(channel_id).is_some_and(|p| p.request) || self.dm_muted(channel_id),
        };
        let avatar = user.and_then(|u| match (&guild_id, msg["rf_guild_avatar"].as_str()) {
            (Some(g), Some(hash)) => Some(format!("guilds/{g}/users/{}/avatars/{hash}", u.id)),
            _ => u.avatar.map(|hash| format!("avatars/{}/{hash}", u.id)),
        });
        NotifyInfo {
            channel_id: channel_id.to_string(),
            guild_id,
            message_id: id_field(msg, "id").unwrap_or_default(),
            author,
            avatar: avatar.map(|path| format!("https://cdn.discordapp.com/{path}.png?size=128")),
            place,
            body: self.preview(msg),
            muted,
            mention,
        }
    }

    /// Kurzer, lesbarer Text zu einer Nachricht.
    fn preview(&self, msg: &Value) -> String {
        let text = |m: &Value| {
            let name = |id: &str| Some(self.place_name(id).0).filter(|n| !n.is_empty());
            shorten(&plain_text(m["content"].as_str().unwrap_or_default(), msg, name))
        };
        let own = text(msg);
        if !own.is_empty() {
            return own;
        }
        if msg["flags"].as_u64().unwrap_or(0) & VOICE_MESSAGE != 0 {
            return format!("🎤 {}", tr("core.notify.voice"));
        }
        if let Some(snapshot) = msg["message_snapshots"].get(0) {
            let quoted = text(&snapshot["message"]);
            if !quoted.is_empty() {
                return format!("↪ {quoted}");
            }
        }
        let names = |list: &str, key: &str| {
            let found: Vec<&str> = msg[list].as_array().into_iter().flatten().filter_map(|x| x[key].as_str()).collect();
            (!found.is_empty()).then(|| shorten(&found.join(", ")))
        };
        if let Some(files) = names("attachments", "filename") {
            return format!("📎 {files}");
        }
        if let Some(sticker) = names("sticker_items", "name") {
            return format!("🖼 {sticker}");
        }
        if let Some(question) = str_field(&msg["poll"]["question"], "text") {
            return format!("📊 {}", shorten(&question));
        }
        names("embeds", "title").unwrap_or_else(|| tr("core.notify.newMessage"))
    }

    /// Ob diese Nachricht noch nicht gelesen ist.
    pub fn is_unread(&self, channel_id: &str, message_id: &str) -> bool {
        let read = self.read_states.get(channel_id).map_or(0, |r| r.last_message_id);
        snowflake::parse(message_id).is_none_or(|id| id > read)
    }

    /// Wie viel auf einen wartet: Erwähnungen, Direktnachrichten und
    /// Freundschaftsanfragen (Zähler am Symbol).
    pub fn attention(&self) -> u32 {
        let guilds: u32 = self.guilds.values().map(|g| self.guild_unread(g).1).sum();
        let dms: u32 = self
            .private_channels
            .values()
            .filter(|p| !p.request && !self.dm_muted(&p.id))
            .map(|p| self.read_states.get(&p.id).map_or(0, |r| r.mention_count))
            .sum();
        let friends = self.relationships.values().filter(|r| r.kind == social::INCOMING).count();
        guilds.saturating_add(dms).saturating_add(friends as u32)
    }
}

fn shorten(text: &str) -> String {
    let text = text.lines().map(str::trim).filter(|l| !l.is_empty()).take(MAX_LINES).collect::<Vec<_>>().join("\n");
    match text.char_indices().nth(MAX_CHARS) {
        Some((at, _)) => format!("{}…", text[..at].trim_end()),
        None => text,
    }
}

/// Ersetzt Erwähnungen, Emojis und Links durch lesbaren Text, verbirgt Spoiler
/// und lässt Formatierungszeichen weg.
fn plain_text(content: &str, msg: &Value, channel: impl Fn(&str) -> Option<String>) -> String {
    let mut out = String::with_capacity(content.len());
    let mut rest = content;
    let mut line_start = true;
    while let Some(c) = rest.chars().next() {
        if line_start {
            line_start = false;
            // Zitat, Überschrift, Kleingedrucktes
            if let Some(after) = ["> ", ">>> ", "# ", "## ", "### ", "-# "].iter().find_map(|p| rest.strip_prefix(p)) {
                rest = after;
                continue;
            }
        }
        if let Some(after) = rest.strip_prefix("```") {
            if let Some((code, tail)) = after.split_once("```") {
                // Eine erste Zeile ohne Leerzeichen ist der Name der Sprache
                let body = code.split_once('\n').filter(|(lang, _)| !lang.contains(' ')).map_or(code, |(_, b)| b);
                out.push_str(body.trim_matches('\n'));
                rest = tail;
                continue;
            }
        }
        if c == '`' {
            // Code steht zwischen gleich vielen Zeichen; ohne Ende bleiben sie stehen
            let ticks = &rest[..rest.len() - rest.trim_start_matches('`').len()];
            match rest[ticks.len()..].split_once(ticks) {
                Some((code, tail)) => {
                    out.push_str(code);
                    rest = tail;
                }
                None => {
                    out.push_str(ticks);
                    rest = &rest[ticks.len()..];
                }
            }
            continue;
        }
        if let Some((_, tail)) = rest.strip_prefix("||").and_then(|a| a.split_once("||")) {
            out.push_str("▇▇▇");
            rest = tail;
            continue;
        }
        if let Some((tag, tail)) = rest.strip_prefix('<').and_then(|a| a.split_once('>')) {
            if let Some(text) = tag_text(tag, msg, &channel) {
                out.push_str(&text);
                rest = tail;
                continue;
            }
        }
        if let Some((label, tail)) = masked_link(rest) {
            out.push_str(label);
            rest = tail;
            continue;
        }
        if let Some(after) = ["**", "__", "~~"].iter().find_map(|m| rest.strip_prefix(m)) {
            rest = after;
            continue;
        }
        if c == '\\' && rest[1..].starts_with(|n: char| n.is_ascii_punctuation()) {
            out.push_str(&rest[1..2]);
            rest = &rest[2..];
            continue;
        }
        line_start = c == '\n';
        out.push(c);
        rest = &rest[c.len_utf8()..];
    }
    out
}

/// Der Teil zwischen `<` und `>`; `None`, wenn das kein Discord-Code ist.
fn tag_text(tag: &str, msg: &Value, channel: &impl Fn(&str) -> Option<String>) -> Option<String> {
    let id = |s: &str| (!s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())).then(|| s.to_string());
    if let Some(role) = tag.strip_prefix("@&").and_then(id) {
        return Some(format!("@{}", msg["rf_roles"][&role]["name"].as_str().unwrap_or("…")));
    }
    if let Some(user) = tag.strip_prefix('@').and_then(|t| id(t.trim_start_matches('!'))) {
        return Some(format!("@{}", msg["rf_mention_names"][&user].as_str().unwrap_or("…")));
    }
    if let Some(c) = tag.strip_prefix('#').and_then(id) {
        return Some(format!("#{}", channel(&c).unwrap_or_else(|| "…".into())));
    }
    if let Some((command, _)) = tag.strip_prefix('/').and_then(|t| t.rsplit_once(':')) {
        return Some(format!("/{command}"));
    }
    if tag.starts_with("t:") {
        return Some("🕒".into());
    }
    if tag.starts_with("http://") || tag.starts_with("https://") {
        return Some(tag.to_string());
    }
    let (name, number) = tag.trim_start_matches('a').strip_prefix(':')?.split_once(':')?;
    id(number).map(|_| format!(":{name}:"))
}

/// `[Text](https://…)` → Text
fn masked_link(rest: &str) -> Option<(&str, &str)> {
    let (label, after) = rest.strip_prefix('[')?.split_once("](")?;
    let (url, tail) = after.split_once(')')?;
    let plain = !label.is_empty() && !label.contains(['[', '\n']);
    let link = url.trim_start_matches('<');
    (plain && (link.starts_with("http://") || link.starts_with("https://"))).then_some((label, tail))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn plain(text: &str) -> String {
        let msg = json!({"rf_mention_names": {"7": "Mara"}, "rf_roles": {"8": {"name": "Team"}}});
        plain_text(text, &msg, |id| (id == "9").then(|| "regeln".to_string()))
    }

    #[test]
    fn codes_become_readable() {
        assert_eq!(plain("Hallo <@7> und <@!7>, siehe <#9>"), "Hallo @Mara und @Mara, siehe #regeln");
        assert_eq!(plain("<@&8> <@5> <#4>"), "@Team @… #…");
        assert_eq!(plain("<:ferris:123> <a:party:456> </frage stellen:99> <t:1700000000:R>"), ":ferris: :party: /frage stellen 🕒");
        assert_eq!(plain("**fett** __unter__ ~~weg~~ ||geheim|| `code` ``a`b``"), "fett unter weg ▇▇▇ code a`b");
        assert_eq!(plain("```rust\nfn main() {}\n```danach"), "fn main() {}danach");
        assert_eq!(plain("> Zitat\n# Titel\n1 > 0"), "Zitat\nTitel\n1 > 0");
        assert_eq!(plain("[hier](https://example.org) und <https://example.org/a>"), "hier und https://example.org/a");
        // Was nur so aussieht, bleibt stehen
        assert_eq!(plain("a < b, <3, [x](y), ``` offen, ä||"), "a < b, <3, [x](y), ``` offen, ä||");
        assert_eq!(plain("\\*nicht kursiv\\* \\"), "*nicht kursiv* \\");
    }

    #[test]
    fn long_texts_are_cut() {
        assert_eq!(shorten("a\n\n\nb\nc\nd\ne"), "a\nb\nc\nd");
        let long = shorten(&"ü".repeat(500));
        assert_eq!(long.chars().count(), MAX_CHARS + 1);
        assert!(long.ends_with('…'));
    }
}
