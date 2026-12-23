//! Die Modelle selbst: laden, im Speicher halten, rechnen lassen.

use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, PoisonError};

use fxtranslate::engine::Engine;

/// So viele bleiben zugleich im Arbeitsspeicher: für eine Übersetzung über Englisch zwei.
const LOADED_MAX: usize = 3;
/// Längere Sätze werden geteilt (gezählt in Wortstücken). Hinein passten 127, aber bei so langen
/// Sätzen hören die Modelle gern mittendrin auf.
const PIECES_MAX: usize = 60;

/// Geladene Modelle, das zuletzt benutzte am Ende
#[derive(Default)]
pub struct Loaded(Vec<(&'static str, Engine)>);

impl Loaded {
    /// Modelle für eine Route, der Reihe nach. Lädt, was noch fehlt; am längsten Unbenutztes weicht.
    pub fn prepare(&mut self, route: &[&'static str], dir: &Path) -> Result<Vec<&Engine>, String> {
        for name in route {
            let engine = match self.0.iter().position(|(n, _)| n == name) {
                Some(i) => self.0.remove(i).1,
                None => load(&dir.join(name))?,
            };
            self.0.push((name, engine));
        }
        let extra = self.0.len().saturating_sub(LOADED_MAX);
        self.0.drain(..extra);
        Ok(self.0[self.0.len() - route.len()..].iter().map(|(_, engine)| engine).collect())
    }

    pub fn drop_one(&mut self, name: &str) {
        self.0.retain(|(n, _)| *n != name);
    }

    pub fn clear(&mut self) {
        self.0.clear();
    }
}

fn load(dir: &Path) -> Result<Engine, String> {
    let shared = dir.join("vocab");
    let (source, target) = if shared.exists() { (shared.clone(), shared) } else { (dir.join("srcvocab"), dir.join("trgvocab")) };
    let list = std::fs::read(dir.join("lex")).map_err(|e| e.to_string())?;
    Ok(Engine::load_mmapped(dir.join("model"), source, target)?.with_shortlist_bytes(&list))
}

/// Übersetzt Sätze auf mehreren Kernen; die längsten zuerst, damit am Ende keiner allein rechnet.
pub fn run(engine: &Engine, texts: &[String]) -> Vec<String> {
    let parts: Vec<Vec<&str>> = texts.iter().map(|t| fit(t, &|t| engine.src_ids(t).len())).collect();
    let mut jobs: Vec<(usize, usize)> = parts.iter().enumerate().flat_map(|(i, p)| (0..p.len()).map(move |j| (i, j))).collect();
    jobs.sort_by_key(|(i, j)| std::cmp::Reverse(parts[*i][*j].len()));
    let done: Mutex<Vec<Vec<String>>> = Mutex::new(parts.iter().map(|p| vec![String::new(); p.len()]).collect());
    let next = AtomicUsize::new(0);
    let work = || {
        while let Some((i, j)) = jobs.get(next.fetch_add(1, Ordering::Relaxed)).copied() {
            let answer = once(&join_bytes(&engine.translate(parts[i][j])), parts[i][j]);
            done.lock().unwrap_or_else(PoisonError::into_inner)[i][j] = answer;
        }
    };
    let cores = std::thread::available_parallelism().map_or(1, |n| n.get()).min(4).min(jobs.len());
    std::thread::scope(|scope| {
        for _ in 1..cores {
            scope.spawn(work);
        }
        work();
    });
    done.into_inner().unwrap_or_else(PoisonError::into_inner).into_iter().map(|parts| parts.join(" ")).collect()
}

/// Teilt, was nicht in ein Modell passt – möglichst an einem Satzzeichen nahe der Mitte.
fn fit<'a>(text: &'a str, count: &dyn Fn(&str) -> usize) -> Vec<&'a str> {
    let text = text.trim();
    if count(text) <= PIECES_MAX {
        return vec![text];
    }
    let middle = text.len() / 2;
    let near = |(at, _): &(usize, bool)| at.abs_diff(middle);
    // (Stelle, nach einem Satzzeichen?)
    let places: Vec<(usize, bool)> = text
        .char_indices()
        .zip(text.chars().skip(1))
        .filter(|((_, c), next)| (next.is_whitespace() && !c.is_whitespace()) || matches!(c, '，' | '、' | '；' | '：'))
        .map(|((i, c), _)| (i + c.len_utf8(), matches!(c, ',' | ';' | ':' | ')' | '，' | '、' | '；' | '：')))
        .collect();
    let good = places.iter().filter(|p| p.1 && near(p) < middle / 2).min_by_key(|p| near(p));
    let cut = good.or_else(|| places.iter().min_by_key(|p| near(p))).map_or_else(|| (0..middle).rev().find(|i| text.is_char_boundary(*i)).unwrap_or(0), |p| p.0);
    if cut == 0 || cut >= text.len() {
        return vec![text];
    }
    let (a, b) = text.split_at(cut);
    [fit(a, count), fit(b, count)].concat()
}

/// Auf „Danke!“ antworten manche Modelle „Thank you! Thank you!“ – einmal genügt.
fn once(answer: &str, source: &str) -> String {
    let half = |text: &str| {
        let words: Vec<&str> = text.split_whitespace().collect();
        let (a, b) = words.split_at(words.len() / 2);
        let bare = |list: &[&str]| list.concat().chars().filter(|c| c.is_alphanumeric()).collect::<String>();
        let ends = a.last().is_some_and(|w| w.ends_with(['.', '!', '?']));
        (ends && a.len() == b.len() && !bare(a).is_empty() && bare(a) == bare(b)).then(|| a.join(" "))
    };
    if half(source).is_some() { None } else { half(answer) }.unwrap_or_else(|| answer.to_string())
}

/// Zeichen, die ein Modell nicht kennt, gibt es als `<0xE2><0x9D><0xA4>` aus. Setzt sie wieder zusammen.
fn join_bytes(text: &str) -> String {
    let mut out = String::new();
    let mut bytes = Vec::new();
    let mut rest = text;
    loop {
        let byte = rest.strip_prefix("<0x").and_then(|r| Some((r.get(..2)?, r.get(2..)?.strip_prefix('>')?)));
        if let Some((value, after)) = byte.and_then(|(hex, after)| Some((u8::from_str_radix(hex, 16).ok()?, after))) {
            bytes.push(value);
            rest = after;
            continue;
        }
        out.push_str(&String::from_utf8_lossy(&std::mem::take(&mut bytes)));
        let Some(c) = rest.chars().next() else { return out };
        out.push(c);
        rest = &rest[c.len_utf8()..];
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unknown_characters_come_back() {
        assert_eq!(join_bytes("I <0xE2><0x9D><0xA4> you <0x23>1 <0x"), "I ❤ you #1 <0x");
        assert_eq!(join_bytes("<0xzz> <0xE2>é<0x4"), "<0xzz> \u{FFFD}é<0x4");
        assert_eq!(join_bytes(""), "");
    }

    #[test]
    fn an_answer_said_twice_counts_once() {
        assert_eq!(once("Thank you! Thank you!", "Danke!"), "Thank you!");
        assert_eq!(once("Thank you! Thank you!", "Danke! Danke!"), "Thank you! Thank you!");
        assert_eq!(once("Good luck! Good luck", "Viel Erfolg!"), "Good luck!");
        for text in ["", " ", "é", "bye bye", "Yes. No.", "Thank you!", "😂😂", "! !"] {
            assert_eq!(once(text, "Hallo"), text);
        }
    }

    #[test]
    fn long_sentences_are_cut_at_good_places() {
        let words = |t: &str| t.split_whitespace().count() + t.chars().filter(|c| super::super::text::cjk(*c)).count();
        let long = format!("{}, {}", "eins zwei ".repeat(20).trim(), "drei vier ".repeat(25).trim());
        let parts = fit(&long, &words);
        assert_eq!(parts.len(), 2);
        assert!(parts[0].ends_with("zwei,") && parts[1].starts_with("drei"));
        for text in ["wort ".repeat(1000), "好".repeat(500), "好，".repeat(300), "😀".repeat(400), format!("a{}", " ".repeat(500))] {
            let parts = fit(&text, &words);
            assert!(parts.iter().all(|p| words(p) <= PIECES_MAX && !p.is_empty()));
            let dense = |s: &str| s.split_whitespace().collect::<String>();
            assert_eq!(dense(&parts.concat()), dense(&text), "nichts fehlt");
        }
        assert_eq!(fit("kurz", &words), ["kurz"]);
        assert_eq!(fit("x", &|_| 999), ["x"]);
    }
}
