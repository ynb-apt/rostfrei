//! Nachrichten zum Übersetzen zerlegen und wieder zusammensetzen.
//!
//! Die Modelle kennen nur Fließtext, Satz für Satz. Was dabei kaputtgehen könnte – Links,
//! Erwähnungen, Emojis, Befehle –, bekommen sie nicht zu sehen: Es steht als „X1“ im Satz und
//! kommt danach wieder an seine Stelle. Fehlt hinterher etwas, wird der Satz in Stücken
//! übersetzt. Verloren gehen darf nichts.

/// Übersetzt mehrere Texte und liefert zu jedem genau einen zurück.
pub type Run<'a> = dyn FnMut(&[String]) -> Vec<String> + 'a;

/// Teil einer Nachricht
#[derive(Debug, Clone, PartialEq)]
enum Node {
    /// Bleibt, wie es ist.
    Keep(String),
    Sentence(Sentence),
}

/// Satz mit Platzhaltern (`mark(0)`, `mark(1)`, …) für alles Geschützte
#[derive(Debug, Clone, PartialEq)]
struct Sentence {
    text: String,
    tokens: Vec<Token>,
}

/// Geschützte Stelle in einem Satz
#[derive(Debug, Clone, PartialEq)]
enum Token {
    Keep(String),
    /// Adresse: Danach muss etwas kommen, das nicht dazugehören kann.
    Url(String),
    /// Emoji: Am Rand eines Satzes gehört es nicht zu ihm.
    Emoji(String),
    /// Text in einer Hülle, der für sich übersetzt wird: `||…||`, `[…](Adresse)`
    Wrapped { before: String, inner: Vec<Node>, after: String },
}

/// Buchstaben für die Platzhalter; genommen wird der erste, der im Satz noch nicht mit einer Ziffer vorkommt.
const LETTERS: [char; 4] = ['X', 'Q', 'Z', 'K'];

/// Endungen, an denen Dateinamen und Adressen ohne „https://“ zu erkennen sind
const ENDINGS: &[&str] = &[
    "com", "org", "net", "de", "io", "gg", "tv", "app", "dev", "eu", "uk", "fr", "nl", "pl", "ru", "jp", "br", "ch", "info", "xyz", "html",
    "php", "rs", "js", "mjs", "ts", "py", "rb", "go", "cpp", "hpp", "java", "kt", "cs", "sh", "bat", "exe", "msi", "deb", "apk", "appimage",
    "dll", "so", "jar", "zip", "rar", "7z", "gz", "tar", "iso", "json", "toml", "yml", "yaml", "xml", "ini", "cfg", "conf", "log", "txt",
    "md", "csv", "pdf", "doc", "docx", "xlsx", "odt", "png", "jpg", "jpeg", "gif", "webp", "svg", "mp3", "mp4", "mkv", "webm", "ogg", "wav",
    "flac", "lock", "css",
];

const EMOTICONS: &[&str] = &[
    ":)", ":-)", ":(", ":-(", ":D", ":-D", ";)", ";-)", ":P", ":-P", ":p", ";P", ":O", ":o", ":/", ":-/", ":\\", ":|", ":3", ":'(", ":')", "=)",
    "=D", "<3", "</3", "^^", "^_^", "-_-", "xD", "XD", "xd", "T_T", "o_O", "O_o", "o.O", "\\o/", ">.<", ":>", ":<", ":x", ":*", "D:", "._.", "(:",
];

/// Danach endet der Satz nicht, obwohl ein Punkt steht.
const ABBREVIATIONS: &[&str] = &[
    "bzw", "ca", "evtl", "ggf", "inkl", "max", "min", "nr", "dr", "prof", "hr", "fr", "st", "vgl", "mr", "mrs", "ms", "vs", "approx", "no",
    "sr", "sra", "ej", "p.ex", "z.b", "d.h", "u.a", "e.g", "i.e", "o.ä", "u.ä",
];

/// Übersetzt den Text einer Nachricht. `spaced`: In der Zielsprache stehen Leerzeichen zwischen den Sätzen.
pub fn translate(content: &str, spaced: bool, run: &mut Run) -> String {
    let nodes = parse(content);
    finish(&nodes, spaced, run)
}

/// Nur der eigentliche Text, zum Erkennen der Sprache
pub fn words(content: &str) -> String {
    fn collect(nodes: &[Node], out: &mut String) {
        for node in nodes {
            let Node::Sentence(s) = node else { continue };
            out.extend(s.text.chars().map(|c| if index(c).is_some() { ' ' } else { c }));
            out.push(' ');
            for token in &s.tokens {
                if let Token::Wrapped { inner, .. } = token {
                    collect(inner, out);
                }
            }
        }
    }
    let mut out = String::new();
    collect(&parse(content), &mut out);
    let plain: String = out.chars().filter(|c| !matches!(c, '*' | '_' | '~')).collect();
    plain.split_whitespace().collect::<Vec<_>>().join(" ")
}

// ---------------------------------------------------------------- Zerlegen

/// Platzhalter während der Zerlegung: Zeichen, die in keinem Text stehen dürfen.
fn mark(i: usize) -> char {
    char::from_u32(0xE000 + i.min(0x18FE) as u32).unwrap_or('\u{E000}')
}

fn index(c: char) -> Option<usize> {
    matches!(c, '\u{E000}'..='\u{F8FF}').then(|| c as usize - 0xE000)
}

fn parse(content: &str) -> Vec<Node> {
    let mut nodes = Vec::new();
    let mut rest = content;
    while let Some(start) = rest.find("```") {
        let Some(end) = rest[start + 3..].find("```").filter(|n| *n > 0).map(|n| start + 3 + n + 3) else { break };
        lines(&rest[..start], &mut nodes);
        nodes.push(Node::Keep(rest[start..end].to_string()));
        rest = &rest[end..];
    }
    lines(rest, &mut nodes);
    nodes
}

fn lines(text: &str, nodes: &mut Vec<Node>) {
    for line in text.split_inclusive('\n') {
        let (line, end) = line.split_at(line.trim_end().len());
        let (start, line) = line.split_at(line_start(line));
        nodes.push(Node::Keep(start.to_string()));
        inline(line, nodes);
        nodes.push(Node::Keep(end.to_string()));
    }
}

/// Länge von allem, was eine Zeile zu Zitat, Überschrift oder Listenpunkt macht.
fn line_start(line: &str) -> usize {
    let mut at = 0;
    loop {
        let rest = &line[at..];
        let blank = rest.len() - rest.trim_start().len();
        let rest = rest.trim_start();
        let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
        let numbered = (1..=3).contains(&digits) && matches!(rest.as_bytes().get(digits), Some(b'.' | b')'));
        let sign = ["### ", "## ", "# ", "-# ", ">>> ", "> ", "- ", "* ", "• "].iter().find(|s| rest.starts_with(**s)).map(|s| s.len());
        match sign.or_else(|| (numbered && rest[digits + 1..].starts_with(' ')).then_some(digits + 2)) {
            Some(n) => at += blank + n,
            None => return at + blank,
        }
    }
}

/// Fließtext einer Zeile (oder einer Hülle): Sätze und was dazwischen steht.
fn inline(text: &str, nodes: &mut Vec<Node>) {
    let (start, text, end) = wrapping_marks(text);
    let (marked, tokens) = protect(text);
    // Reicht Fettes über mehrere Sätze, stünden in jedem nur halbe Sternchen.
    let whole = plain(&marked);
    let removed = |a: &str, b: &str| a.len() - b.len();
    let in_sentences: usize = sentences(&marked).iter().map(|(a, b)| removed(&marked[*a..*b], &plain(&marked[*a..*b]))).sum();
    let marked = if in_sentences == removed(&marked, &whole) { marked } else { whole };

    nodes.push(Node::Keep(start.to_string()));
    let mut at = 0;
    for (from, to) in sentences(&marked) {
        nodes.push(keep(&marked[at..from], &tokens));
        let (from, to) = without_emoji(&marked, from, to, &tokens, nodes);
        nodes.push(sentence(&marked[from.0..to.0], &tokens));
        nodes.push(keep(&marked[to.0..to.1], &tokens));
        at = to.1;
    }
    nodes.push(keep(&marked[at..], &tokens));
    nodes.push(Node::Keep(end.to_string()));
}

/// Emojis am Rand abtrennen: Liefert Anfang und Ende des Satzes; was davor steht, ist schon abgelegt.
fn without_emoji(marked: &str, from: usize, to: usize, tokens: &[Token], nodes: &mut Vec<Node>) -> ((usize,), (usize, usize)) {
    let edge = |c: char| c.is_whitespace() || index(c).is_some_and(|i| matches!(tokens.get(i), Some(Token::Emoji(_))));
    let text = &marked[from..to];
    let front = text.len() - text.trim_start_matches(edge).len();
    let back = text[front..].trim_end_matches(edge).len();
    nodes.push(keep(&text[..front], tokens));
    ((from + front,), (from + front + back, to))
}

/// Text zwischen den Sätzen: nur Leerraum und Emojis
fn keep(marked: &str, tokens: &[Token]) -> Node {
    Node::Keep(marked.chars().map(|c| match index(c).and_then(|i| tokens.get(i)) {
        Some(Token::Keep(s) | Token::Url(s) | Token::Emoji(s)) => s.clone(),
        _ => c.to_string(),
    }).collect())
}

/// Ein Satz mit eigenen, von 0 an gezählten Platzhaltern. Ohne Wörter gibt es nichts zu übersetzen.
fn sentence(marked: &str, all: &[Token]) -> Node {
    let mut tokens = Vec::new();
    let mut text = String::new();
    for c in marked.chars() {
        match index(c).and_then(|i| all.get(i)) {
            Some(token) => {
                text.push(mark(tokens.len()));
                tokens.push(token.clone());
            }
            None => text.push(c),
        }
    }
    let inner = tokens.iter().any(|t| matches!(t, Token::Wrapped { .. }));
    if !inner && !has_words(&text) {
        return keep(marked, all);
    }
    Node::Sentence(Sentence { text, tokens })
}

fn has_words(text: &str) -> bool {
    let mut letters = text.chars().filter(|c| c.is_alphabetic() && index(*c).is_none());
    letters.next().is_some_and(|c| cjk(c) || letters.next().is_some())
}

/// Schriften ohne Leerzeichen zwischen den Wörtern: Dort zählt schon ein Zeichen als Wort.
pub fn cjk(c: char) -> bool {
    matches!(c, '\u{3040}'..='\u{30FF}' | '\u{3400}'..='\u{4DBF}' | '\u{4E00}'..='\u{9FFF}' | '\u{F900}'..='\u{FAFF}' | '\u{20000}'..='\u{3FFFF}')
}

/// Ist die ganze Zeile fett, kursiv oder durchgestrichen, bleiben die Zeichen außen vor.
fn wrapping_marks(text: &str) -> (&str, &str, &str) {
    let mut n = 0;
    while let Some(m) = ["**", "__", "~~", "*", "_"].into_iter().find(|m| {
        let inside = &text[n..text.len() - n];
        inside.len() > 2 * m.len()
            && inside.starts_with(*m)
            && inside.ends_with(*m)
            && !inside[m.len()..inside.len() - m.len()].contains(*m)
            && !inside[m.len()..].starts_with(char::is_whitespace)
    }) {
        n += m.len();
    }
    (&text[..n], &text[n..text.len() - n], &text[text.len() - n..])
}

/// Entfernt Fett, Kursiv, Unterstrichen und Durchgestrichen – nur Zeichen, die in Paaren stehen.
fn plain(text: &str) -> String {
    fn pair(text: &str, m: &str) -> Option<(usize, usize)> {
        let mut from = 0;
        while let Some(open) = text[from..].find(m).map(|i| from + i) {
            let inside = open + m.len();
            let close = text[inside..].match_indices(m).map(|(i, _)| inside + i).find(|i| *i > inside && !text[..*i].ends_with(char::is_whitespace));
            if let (Some(close), false) = (close, text[inside..].starts_with(char::is_whitespace)) {
                return Some((open, close));
            }
            from = inside;
        }
        None
    }
    let mut out = text.to_string();
    for m in ["**", "__", "~~", "*", "_"] {
        while let Some((open, close)) = pair(&out, m) {
            out.replace_range(close..close + m.len(), "");
            out.replace_range(open..open + m.len(), "");
        }
    }
    out
}

/// Sätze als Bereiche ohne den Leerraum darum. Im Zweifel bleibt etwas zusammen.
fn sentences(text: &str) -> Vec<(usize, usize)> {
    let mut found = Vec::new();
    let mut start = 0;
    let mut push = |from: usize, to: usize| {
        let part = &text[from..to];
        let front = from + part.len() - part.trim_start().len();
        if !part.trim().is_empty() {
            found.push((front, front + part.trim().len()));
        }
    };
    let mut chars = text.char_indices().peekable();
    while let Some((i, c)) = chars.next() {
        let wide = matches!(c, '。' | '！' | '？' | '｡' | '।' | '॥');
        if !wide && !matches!(c, '.' | '!' | '?' | '…' | '؟' | '۔') {
            continue;
        }
        let mut end = i + c.len_utf8();
        let mut quoted = false;
        // Weitere Satzzeichen, Anführungszeichen und Klammern gehören noch dazu
        while let Some((j, n)) = chars.next_if(|(_, n)| closes(*n) || matches!(n, '.' | '!' | '?' | '…' | '。' | '！' | '？' | '*' | '_' | '~')) {
            end = j + n.len_utf8();
            quoted |= closes(n);
        }
        let after = &text[end..];
        let next = after.trim_start().chars().next();
        // Klein geht es nach „Komm!“ im selben Satz weiter, nach einem bloßen „!“ im Chat eher nicht.
        let goes_on = next.is_some_and(char::is_lowercase) && (c == '.' || quoted);
        let ends = wide || (after.starts_with(char::is_whitespace) && !goes_on && !(c == '.' && abbreviated(&text[start..i])));
        if ends && next.is_some() {
            push(start, end);
            start = end;
        }
    }
    push(start, text.len());
    found
}

fn closes(c: char) -> bool {
    matches!(c, '"' | '\'' | '”' | '“' | '’' | '»' | '«' | ')' | ']' | '」' | '』' | '）')
}

/// Steht der Punkt nach einer Abkürzung, einem einzelnen Buchstaben oder einer Zahl („3. Januar“)?
fn abbreviated(before: &str) -> bool {
    let word = before.rsplit(|c: char| c.is_whitespace() || c == '(').next().unwrap_or_default();
    let short = word.chars().count() == 1 && word.chars().all(|c| c.is_alphabetic() && !cjk(c));
    let number = (1..=2).contains(&word.len()) && word.bytes().all(|b| b.is_ascii_digit());
    short || number || ABBREVIATIONS.contains(&word.to_lowercase().as_str())
}

// ---------------------------------------------------------------- Schützen

/// Ersetzt alles, was das Modell nicht anfassen soll, durch Platzhalter.
fn protect(text: &str) -> (String, Vec<Token>) {
    let mut out = String::new();
    let mut tokens = Vec::new();
    let mut at = 0;
    while let Some(c) = text[at..].chars().next() {
        let word_start = !text[..at].ends_with(char::is_alphanumeric);
        match token(&text[at..], word_start) {
            Some((token, len)) if tokens.len() < 0x18FE => {
                out.push(mark(tokens.len()));
                tokens.push(token);
                at += len;
            }
            _ => {
                out.push(if index(c).is_some() { '\u{FFFD}' } else { c });
                at += c.len_utf8();
            }
        }
    }
    (out, tokens)
}

/// Steht am Anfang von `text` etwas Geschütztes? Liefert es und seine Länge.
fn token(text: &str, word_start: bool) -> Option<(Token, usize)> {
    let c = text.chars().next()?;
    match c {
        '`' => {
            let ticks = text.bytes().take_while(|b| *b == b'`').count();
            let end = ticks + text[ticks..].find(&text[..ticks])? + ticks;
            return Some((Token::Keep(text[..end].to_string()), end));
        }
        '|' if text.starts_with("||") => {
            let end = 2 + text[2..].find("||").filter(|n| *n > 0)?;
            return Some((wrapped("||", &text[2..end], "||"), end + 2));
        }
        '[' => {
            if let Some(found) = masked_link(text) {
                return Some(found);
            }
        }
        '<' => {
            if let Some(end) = discord_token(text) {
                return Some((Token::Keep(text[..end].to_string()), end));
            }
        }
        _ => {}
    }
    if let Some(end) = emoji(text) {
        return Some((Token::Emoji(text[..end].to_string()), end));
    }
    if index(c).is_some() || matches!(c, '←'..='⇿') {
        return Some((Token::Keep(c.to_string()), c.len_utf8()));
    }
    if !word_start {
        return None;
    }
    if text.starts_with("https://") || text.starts_with("http://") {
        let end = url(text);
        return Some((Token::Url(text[..end].to_string()), end));
    }
    let word = &text[..text.find(char::is_whitespace).unwrap_or(text.len())];
    if let Some(e) = EMOTICONS.iter().find(|e| word == **e || word.strip_prefix(**e).is_some_and(|r| r.chars().all(|c| matches!(c, '.' | ',' | '!' | '?')))) {
        return Some((Token::Emoji(e.to_string()), e.len()));
    }
    let word = &word[..word.find(|c| index(c).is_some() || matches!(c, '`' | '<')).unwrap_or(word.len())];
    let word = word.trim_end_matches(|c: char| c.is_ascii_punctuation() && !matches!(c, '/' | '+' | '#' | '%' | ':'));
    let word = if word.starts_with(':') { word } else { word.trim_end_matches(':') };
    technical(word).then(|| (Token::Keep(word.to_string()), word.len()))
}

fn wrapped(before: &str, text: &str, after: &str) -> Token {
    let mut inner = Vec::new();
    inline(text, &mut inner);
    Token::Wrapped { before: before.to_string(), inner, after: after.to_string() }
}

/// `[Text](https://…)`: Übersetzt wird nur der Text.
fn masked_link(text: &str) -> Option<(Token, usize)> {
    let middle = text.find("](")?;
    let label = &text[1..middle];
    let address = &text[middle + 2..];
    let target = address.strip_prefix('<').unwrap_or(address);
    if label.trim().is_empty() || label.contains(['[', ']']) || !(target.starts_with("https://") || target.starts_with("http://")) {
        return None;
    }
    let end = middle + 2 + address.find(')')? + 1;
    (!text[middle..end].contains('\n')).then(|| (wrapped("[", label, &text[middle..end]), end))
}

/// Erwähnungen, eigene Emojis, Zeitangaben, Befehle und Adressen in spitzen Klammern
fn discord_token(text: &str) -> Option<usize> {
    let end = text.find('>')?;
    let inside = &text[1..end];
    let known = ["@", "#", ":", "a:", "t:", "/", "id:", "https://", "http://"].iter().any(|p| inside.starts_with(p));
    (known && inside.len() > 1 && !inside.contains(['<', '\n'])).then_some(end + 1)
}

/// Länge einer Adresse. Satzzeichen am Ende gehören nicht dazu, Klammern nur in Paaren.
fn url(text: &str) -> usize {
    let mut end = text.find(|c: char| c.is_whitespace() || matches!(c, '<' | '>' | '|' | '`') || index(c).is_some()).unwrap_or(text.len());
    while let Some(c) = text[..end].chars().next_back() {
        let open = || text[..end].matches('(').count() >= text[..end].matches(')').count();
        if !matches!(c, '.' | ',' | ';' | ':' | '!' | '?' | '\'' | '"' | '*' | '_' | '~' | ')' | ']') || (c == ')' && open()) {
            break;
        }
        end -= c.len_utf8();
    }
    end
}

/// Länge der Emojis am Anfang von `text`, samt Leerzeichen zwischen ihnen
fn emoji(text: &str) -> Option<usize> {
    let mut end = 0;
    let mut chars = text.char_indices().peekable();
    while let Some((i, c)) = chars.next() {
        let keycap = (c.is_ascii_digit() || matches!(c, '#' | '*')) && chars.peek().is_some_and(|(_, n)| matches!(n, '\u{FE0F}' | '\u{20E3}'));
        let picture = matches!(c as u32, 0x1F000..=0x1FAFF | 0x2600..=0x27BF | 0x2B00..=0x2BFF | 0x231A..=0x23FA | 0x25AA..=0x25FE | 0x2934 | 0x2935 | 0x3297 | 0x3299);
        let joined = matches!(c as u32, 0x200D | 0xFE0F | 0x20E3 | 0xE0020..=0xE007F);
        if keycap || picture || (joined && end > 0) {
            end = i + c.len_utf8();
        } else if c != ' ' || end == 0 {
            break;
        }
    }
    (end > 0).then_some(end)
}

/// Länger ist kein Wort: Prüfsummen, Schlüssel, „hahahaha…“. Daran rechneten die Modelle sekundenlang.
const WORD_MAX: usize = 45;

/// Wörter, die keine sind: Kanäle, Namen, Schalter, Pfade, Dateien, Adressen ohne „https://“
fn technical(word: &str) -> bool {
    if word.len() > WORD_MAX && word.is_ascii() {
        return true;
    }
    let mut chars = word.chars();
    let (Some(first), second) = (chars.next(), chars.next()) else { return false };
    let Some(second) = second else { return false };
    let word_like = |c: char| c.is_alphanumeric() || c == '_';
    if matches!(first, '#' | '@' | '$' | '%') && word_like(second) {
        return true;
    }
    if (first == '-' && (second == '-' || second.is_ascii_alphabetic()) && word.is_ascii()) || (first == ':' && word.len() > 2 && word.ends_with(':')) {
        return true;
    }
    if !word_like(first) && !matches!(first, '/' | '~' | '.' | '\\') {
        return false;
    }
    if word.contains(['\\', '_', '@', '=', '{', '}', '<', '>', '^', '$']) || word.contains("::") || word.contains("//") {
        return true;
    }
    if word.contains('/') {
        // „und/oder“ ist gewöhnlicher Text
        let mut parts = word.split('/');
        return !(word.matches('/').count() == 1 && parts.all(|p| !p.is_empty() && p.chars().all(char::is_alphabetic)));
    }
    word.rsplit_once('.').is_some_and(|(name, ending)| name.ends_with(char::is_alphanumeric) && ENDINGS.contains(&ending.to_lowercase().as_str()))
}

// ---------------------------------------------------------------- Zusammensetzen

fn finish(nodes: &[Node], spaced: bool, run: &mut Run) -> String {
    let jobs: Vec<(&Sentence, Option<(String, char)>)> = nodes
        .iter()
        .filter_map(|n| match n {
            Node::Sentence(s) => Some((s, s.for_model())),
            Node::Keep(_) => None,
        })
        .collect();
    let texts: Vec<String> = jobs.iter().filter_map(|(_, m)| m.as_ref().map(|(text, _)| text.clone())).collect();
    let mut results = if texts.is_empty() { Vec::new() } else { run(&texts) }.into_iter();
    let mut done = jobs.iter().map(|(s, m)| (*s, m.as_ref().and_then(|(text, letter)| Some((text, *letter, results.next()?))))).collect::<Vec<_>>().into_iter();

    let mut out = String::new();
    let mut after_sentence = false;
    for node in nodes {
        match node {
            Node::Keep(text) => {
                // In Sprachen ohne Leerzeichen folgt der nächste Satz direkt
                if !spaced && after_sentence && text == " " && out.ends_with(['。', '！', '？']) {
                    continue;
                }
                out.push_str(text);
                after_sentence &= text.is_empty();
            }
            Node::Sentence(s) => {
                if spaced && after_sentence {
                    out.push(' ');
                }
                let result = done.next().and_then(|(_, r)| r);
                let filled = s.fill(spaced, run);
                out.push_str(&s.restore(result, &filled, run));
                after_sentence = true;
            }
        }
    }
    out
}

impl Sentence {
    /// Der Satz, wie das Modell ihn bekommt, und der Buchstabe seiner Platzhalter.
    /// `None`: Er lässt sich nur in Stücken übersetzen.
    fn for_model(&self) -> Option<(String, char)> {
        if self.tokens.len() > 9 || !has_words(&self.text) {
            return None;
        }
        let used = |l: char| self.text.match_indices(l).any(|(i, _)| self.text[i + 1..].starts_with(|c: char| c.is_ascii_digit()));
        let letter = LETTERS.into_iter().find(|l| !used(*l))?;
        let mut out = String::new();
        let mut chars = self.text.chars().peekable();
        while let Some(c) = chars.next() {
            let Some(i) = index(c) else {
                out.push(c);
                continue;
            };
            let letters = |c: char| c.is_alphanumeric() && !cjk(c);
            if out.ends_with(letters) {
                out.push(' ');
            }
            out.push(letter);
            out.push_str(&(i + 1).to_string());
            if chars.peek().is_some_and(|c| letters(*c)) {
                out.push(' ');
            }
        }
        Some((out, letter))
    }

    /// Was an die Stelle der Platzhalter kommt
    fn fill(&self, spaced: bool, run: &mut Run) -> Vec<String> {
        let mut text = |t: &Token| match t {
            Token::Keep(s) | Token::Url(s) | Token::Emoji(s) => s.clone(),
            Token::Wrapped { before, inner, after } => format!("{before}{}{after}", finish(inner, spaced, run)),
        };
        self.tokens.iter().map(&mut text).collect()
    }

    fn restore(&self, result: Option<(&String, char, String)>, filled: &[String], run: &mut Run) -> String {
        if let Some((sent, letter, answer)) = result {
            if let Some(done) = self.check(sent, letter, &answer, filled) {
                return done;
            }
            // Fett und Kursiv kosten manchmal den Halt: noch einmal ohne
            let simple = plain(sent);
            if simple != *sent {
                let answer = run(std::slice::from_ref(&simple)).pop().unwrap_or_default();
                if let Some(done) = self.check(&simple, letter, &answer, filled) {
                    return done;
                }
            }
            if self.tokens.is_empty() {
                return self.text.clone();
            }
        }
        self.in_parts(filled, run)
    }

    /// Setzt die geschützten Stellen ein – wenn alle da sind und die Antwort kein Unsinn ist.
    fn check(&self, sent: &str, letter: char, answer: &str, filled: &[String]) -> Option<String> {
        let answer = answer.trim();
        if answer.is_empty() || answer.chars().count() > 4 * sent.chars().count() + 40 {
            return None;
        }
        if ['*', '_', '~'].iter().any(|m| sent.matches(*m).count() != answer.matches(*m).count()) {
            return None;
        }
        let mut out = String::new();
        let mut seen = vec![false; filled.len()];
        let mut rest = answer;
        while let Some(i) = rest.find(letter) {
            let digits = rest[i + 1..].bytes().take_while(u8::is_ascii_digit).count();
            let inside_word = rest[..i].ends_with(|c: char| c.is_ascii_alphanumeric());
            let end = i + 1 + digits;
            if digits == 0 || inside_word {
                out.push_str(&rest[..end]);
                rest = &rest[end..];
                continue;
            }
            let n: usize = rest[i + 1..end].parse().ok()?;
            let slot = seen.get_mut(n.checked_sub(1)?)?;
            if std::mem::replace(slot, true) || rest[end..].starts_with(|c: char| c.is_ascii_alphanumeric()) {
                return None;
            }
            out.push_str(&rest[..i]);
            let url = matches!(self.tokens[n - 1], Token::Url(_));
            if url && out.ends_with(char::is_alphanumeric) {
                out.push(' ');
            }
            out.push_str(&filled[n - 1]);
            rest = &rest[end..];
            if url && rest.starts_with(|c: char| !c.is_whitespace() && !c.is_ascii_punctuation()) {
                out.push(' ');
            }
        }
        out.push_str(rest);
        seen.iter().all(|s| *s).then_some(out)
    }

    /// Übersetzt nur, was zwischen den geschützten Stellen steht. Klingt holpriger, verliert aber nichts.
    fn in_parts(&self, filled: &[String], run: &mut Run) -> String {
        let mut parts: Vec<&str> = Vec::new();
        for part in self.text.split_inclusive(|c| index(c).is_some()) {
            let text = part.trim_end_matches(|c| index(c).is_some());
            parts.push(text);
            if text.len() < part.len() {
                parts.push(&part[text.len()..]);
            }
        }
        let texts: Vec<String> = parts.iter().filter(|p| has_words(p)).map(|p| plain(p.trim())).collect();
        let mut results = if texts.is_empty() { Vec::new() } else { run(&texts) }.into_iter();
        let mut out = String::new();
        for part in parts {
            if let Some(token) = part.chars().next().and_then(index).and_then(|i| filled.get(i)) {
                out.push_str(token);
            } else if has_words(part) {
                let source = part.trim();
                let start = part.len() - part.trim_start().len();
                out.push_str(&part[..start]);
                let answer = results.next().unwrap_or_default();
                let good = !answer.trim().is_empty() && answer.chars().count() <= 4 * source.chars().count() + 40;
                out.push_str(if good { answer.trim() } else { source });
                out.push_str(&part[start + source.len()..]);
            } else {
                out.push_str(part);
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// „Übersetzt“ in Großbuchstaben: So ist zu sehen, was das Modell bekommt und was nicht.
    fn upper(text: &str) -> String {
        translate(text, true, &mut |t| t.iter().map(|s| s.to_uppercase()).collect())
    }

    /// Was das Modell zu sehen bekommt
    fn seen(text: &str) -> Vec<String> {
        let mut seen = Vec::new();
        translate(text, true, &mut |t| {
            seen.extend(t.iter().cloned());
            t.to_vec()
        });
        seen
    }

    #[test]
    fn sentences_and_lines_are_separate() {
        assert_eq!(seen("Hallo zusammen! Wie geht's? Gut."), ["Hallo zusammen!", "Wie geht's?", "Gut."]);
        assert_eq!(seen("Das kostet ca. 3.50 Euro am 3. Januar bei Dr. Meier. Ok"), ["Das kostet ca. 3.50 Euro am 3. Januar bei Dr. Meier.", "Ok"]);
        assert_eq!(seen("Na ja ... mal sehen"), ["Na ja ... mal sehen"]);
        assert_eq!(seen("你好世界。天气很好！对吗？"), ["你好世界。", "天气很好！", "对吗？"]);
        assert_eq!(seen("eins\n\n  zwei drei\n"), ["eins", "zwei drei"]);
        assert_eq!(seen("Er sagte „Komm!“ und ging. „Warum?“ fragte sie."), ["Er sagte „Komm!“ und ging.", "„Warum?“ fragte sie."]);
    }

    #[test]
    fn layout_stays() {
        let text = "# Überschrift\n> Zitat\n- eins\n  - zwei\n1. drei\n-# klein\n\n**Alles fett. Wirklich.**\r\nEnde ";
        assert_eq!(upper(text), "# ÜBERSCHRIFT\n> ZITAT\n- EINS\n  - ZWEI\n1. DREI\n-# KLEIN\n\n**ALLES FETT. WIRKLICH.**\r\nENDE ");
        assert_eq!(seen("**Alles fett. Wirklich.**"), ["Alles fett.", "Wirklich."]);
        assert_eq!(seen("~~_doppelt_~~"), ["doppelt"]);
        // Nur ein Teil ist fett: Das Modell sieht die Sternchen. Reichen sie über zwei Sätze, fallen sie weg.
        assert_eq!(seen("Das ist **sehr** gut."), ["Das ist **sehr** gut."]);
        assert_eq!(seen("**Achtung. Morgen** ist frei."), ["Achtung.", "Morgen ist frei."]);
        assert_eq!(seen("Ein 5* Hotel. Ganz toll."), ["Ein 5* Hotel.", "Ganz toll."]);
    }

    #[test]
    fn protected_parts_are_never_shown_to_the_model() {
        for (text, model) in [
            ("Schau <@123> mal in <#456> um <t:1700000000:R>!", "Schau X1 mal in X2 um X3!"),
            ("Steht unter https://example.org/a_(b)?x=1&y=2, oder?", "Steht unter X1, oder?"),
            ("(siehe https://example.org/a)", "(siehe X1)"),
            ("Tippe `rm -rf` ein", "Tippe X1 ein"),
            ("Ich ❤️ dich", "Ich X1 dich"),
            ("Frag in #feedback nach oder schreib an info@example.org.", "Frag in X1 nach oder schreib an X2."),
            ("Starte es mit --release oder -v aus ~/projekte/rostfrei", "Starte es mit X1 oder X2 aus X3"),
            ("Die Datei main.rs in **Cargo.toml** und snake_case", "Die Datei X1 in **X2** und X3"),
            ("Alles auf example.org/hilfe, @everyone", "Alles auf X1, X2"),
            ("Und/oder: 24/7 offen, 50% Rabatt, 1. Platz z.B. für R&D", "Und/oder: X1 offen, 50% Rabatt, 1. Platz z.B. für R&D"),
        ] {
            assert_eq!(seen(text)[0], model);
            assert_eq!(translate(text, true, &mut |t| t.to_vec()), text);
        }
        assert!(seen("https://example.org <@1> 👍 🎉 ```\nlet x = 1;\n``` 123 :)").is_empty());
        assert_eq!(seen(&format!("Prüfsumme: {}, {}!", "3f".repeat(32), "ha".repeat(40)))[0], "Prüfsumme: X1, X2!");
        assert_eq!(seen("Das war toll 😂😂"), ["Das war toll"]);
        assert_eq!(seen("🎉 Glückwunsch! 🎉 Bis morgen :D"), ["Glückwunsch!", "Bis morgen"]);
    }

    #[test]
    fn spoilers_and_links_are_translated_on_their_own() {
        assert_eq!(upper("Der Mörder ist ||der Gärtner||, glaub mir."), "DER MÖRDER IST ||DER GÄRTNER||, GLAUB MIR.");
        assert_eq!(upper("Hier ist [die Anleitung](https://example.org/hilfe)"), "HIER IST [DIE ANLEITUNG](https://example.org/hilfe)");
        assert_eq!(upper("||geheim||"), "||GEHEIM||");
        // Geht der Platzhalter verloren, darf der Spoiler trotzdem nicht offen dastehen
        let lost = |t: &[String]| t.iter().map(|s| s.replace("X1", "")).collect::<Vec<_>>();
        assert_eq!(translate("Es war ||der Koch|| allein", true, &mut |t| lost(t)), "Es war ||der Koch|| allein");
    }

    #[test]
    fn nothing_gets_lost() {
        let text = "Hey <@1>, schau dir https://example.org an :)";
        // Verschluckt, verdoppelt, verändert
        for broken in ["Hey, look", "Hey X1 X1, look at X2", "Hey X1, look at X 2", "Hey X1, look at X3", "", "X1X2"] {
            let mut first = true;
            let out = translate(text, true, &mut |t| {
                if std::mem::take(&mut first) {
                    return vec![broken.to_string(); t.len()];
                }
                t.iter().map(|s| s.to_uppercase()).collect()
            });
            assert_eq!(out, "HEY <@1>, SCHAU DIR https://example.org AN :)", "{broken:?}");
        }
        // Vertauscht ist in Ordnung
        let swapped = translate(text, true, &mut |_| vec!["Look at X2, X1".to_string()]);
        assert_eq!(swapped, "Look at https://example.org, <@1> :)");
        // Endlosschleifen des Modells: lieber der Originaltext
        assert_eq!(translate("haha ja", true, &mut |_| vec!["ha ".repeat(100)]), "haha ja");
        // Steht „X1“ schon im Text, nehmen die Platzhalter einen anderen Buchstaben
        assert_eq!(seen("Der BMW X1 von <@1>"), ["Der BMW X1 von Q1"]);
        assert_eq!(upper("Der BMW X1 von <@1>"), "DER BMW X1 VON <@1>");
    }

    #[test]
    fn marks_that_break_are_dropped() {
        let mut runs = Vec::new();
        let out = translate("Das ist **sehr** gut", true, &mut |t| {
            runs.push(t.to_vec());
            vec![if t[0].contains('*') { "This is **very* good".into() } else { "This is very good".into() }]
        });
        assert_eq!(out, "This is very good");
        assert_eq!(runs.len(), 2);
    }

    #[test]
    fn spaces_follow_the_target_language() {
        let mut to_english = |t: &[String]| t.iter().map(|_| "Fine.".to_string()).collect();
        assert_eq!(translate("你好世界。天气很好。", true, &mut to_english), "Fine. Fine.");
        let mut to_chinese = |t: &[String]| t.iter().map(|_| "好。".to_string()).collect();
        assert_eq!(translate("All good. Really good.", false, &mut to_chinese), "好。好。");
        // Eine Adresse darf im Chinesischen nicht mit dem Satz verschmelzen
        assert_eq!(translate("See https://example.org for more", false, &mut |_| vec!["请看X1了解".into()]), "请看 https://example.org 了解");
    }

    #[test]
    fn words_for_detecting_the_language() {
        assert_eq!(words("**Hallo** <@1>, ||schau|| [hier](https://example.org) `code` 😂\n> Danke!"), "Hallo , schau hier Danke!");
        assert_eq!(words("https://example.org 👍"), "");
    }

    #[test]
    fn strange_input_never_panics() {
        let odd = [
            "", " ", "\n", "```", "``````", "``` ``` ```", "`", "``", "||", "||||", "|||||", "[](", "[a](b)", "[a](https://", "<", "<>", "<@", "<@>", "*", "**", "****",
            "*a", "a*", "** a **", "_", "___", "~~~~", "\\", "\\\\*", "\u{E000}", "a\u{E000}b\u{F8FF}", "1️⃣ eins", "\u{FE0F}", "X1 X2 Q1 Z1 K1 <@1>", "...", "…", "?!?!",
            "¯\\_(ツ)_/¯", ">", "> ", ">>>", "#", "# ", "-", "1.", "999. a", "1234. a", "a.", ".a", "http://", "https://)", "👩‍👩‍👧‍👦🇩🇪", "é́́", "\r\n\r\n",
        ];
        // Um einen Platzhalter mitten im Wort kommen Leerzeichen
        let dense = |s: &str| s.replace(' ', "");
        for text in odd {
            assert_eq!(dense(&translate(text, true, &mut |t| t.to_vec())), dense(text), "{text:?}");
            words(text);
        }
        for a in odd {
            for b in odd {
                let text = format!("{a}{b} Wort {b}{a}");
                translate(&text, false, &mut |t| t.iter().map(|_| String::new()).collect());
                translate(&text, true, &mut |t| t.iter().map(|s| s.replace(['X', '*'], "")).collect());
            }
        }
    }
}
