//! Errät, in welcher Sprache eine Nachricht geschrieben ist.
//!
//! Nachrichten sind oft nur ein paar Wörter lang; daran allein ist die Sprache kaum zu erkennen.
//! Darum zählt mit, was wahrscheinlich ist: was dieselbe Person sonst schreibt, welche Sprachen
//! schon geladen sind – und dass niemand etwas übersetzen lässt, das er ohnehin versteht.

use whatlang::{Detector, Lang};

use super::text::cjk;

/// Sprachen, die sich am Text erkennen lassen. Die übrigen kann man von Hand wählen.
const LANGUAGES: [(Lang, &str); 48] = [
    (Lang::Ara, "ar"), (Lang::Aze, "az"), (Lang::Bel, "be"), (Lang::Bul, "bg"), (Lang::Ben, "bn"), (Lang::Cat, "ca"), (Lang::Ces, "cs"),
    (Lang::Dan, "da"), (Lang::Deu, "de"), (Lang::Ell, "el"), (Lang::Eng, "en"), (Lang::Spa, "es"), (Lang::Est, "et"), (Lang::Pes, "fa"),
    (Lang::Fin, "fi"), (Lang::Fra, "fr"), (Lang::Guj, "gu"), (Lang::Heb, "he"), (Lang::Hin, "hi"), (Lang::Hrv, "hr"), (Lang::Hun, "hu"),
    (Lang::Ind, "id"), (Lang::Ita, "it"), (Lang::Jpn, "ja"), (Lang::Kan, "kn"), (Lang::Kor, "ko"), (Lang::Lit, "lt"), (Lang::Lav, "lv"),
    (Lang::Mal, "ml"), (Lang::Mar, "mr"), (Lang::Nob, "nb"), (Lang::Nld, "nl"), (Lang::Pol, "pl"), (Lang::Por, "pt"), (Lang::Ron, "ro"),
    (Lang::Rus, "ru"), (Lang::Slk, "sk"), (Lang::Slv, "sl"), (Lang::Srp, "sr"), (Lang::Swe, "sv"), (Lang::Tam, "ta"), (Lang::Tel, "te"),
    (Lang::Tha, "th"), (Lang::Tgl, "tl"), (Lang::Tur, "tr"), (Lang::Ukr, "uk"), (Lang::Urd, "ur"), (Lang::Vie, "vi"),
];

/// Im Zweifel eher eine von diesen
const USUAL: &[&str] = &[
    "ar", "cs", "de", "el", "en", "es", "fa", "fr", "he", "hi", "hu", "id", "it", "nl", "pl", "pt", "ro", "ru", "sv", "th", "tr", "uk", "vi",
];

/// Die häufigsten Wörter: `Kennung wort wort …`. Bei kurzen Nachrichten verraten sie die Sprache
/// viel besser als die Buchstabenfolgen, auf die `whatlang` schaut.
const WORDS: &str = include_str!("words.txt");

/// Buchstaben, die nur wenige Sprachen haben
const LETTERS: &[(&str, &str)] = &[
    ("ñ¿¡", "es"), ("ãõ", "pt"), ("ß", "de"), ("łżźśńąę", "pl"), ("ğış", "tr"), ("őű", "hu"), ("řěů", "cs"), ("țșă", "ro"), ("å", "sv da nb"),
    ("øæ", "da nb"), ("ä", "de sv fi"), ("đ", "hr"), ("іїєґ", "uk"), ("ыэё", "ru"), ("ъщ", "bg ru"), ("ђћљњџј", "sr"),
];

/// Zeichen, die es nur im vereinfachten bzw. nur im traditionellen Chinesisch gibt
const SIMPLIFIED: &str = "们这为说时会来对国发过还没样么个问现开关见觉让给请谢吗听话认识应该东车长门马鸟鱼书写读买卖钱业产从队动务劳华单双变号叶员响园图团坏块声处备头夹奋妈妇实宝审层岁币师帮带广庆庄库张弹强归当录忆态怀总惯战护报择担据换损摄敌断无旧显晓术机杀杂权条极构标树档桥检楼欢欧毁气汉汤沟济测浏涛灭灯灵热爱牵独环电画疗监盖盘础确离种积稳竞笔签简类级纪纸线练组细终经结绝统继续网罗职联肤胜脑脚脸节苏虑虽补装视览觉计订议讨记讲许论设访证评词译试详语误请诸调谁谈谋象负贡财责败货质购贵费资赛赞转轮软轻载辆输边达迁运进远违连迟适选递逻遗邮释针钟钢错锁键镜长闭间闻阅队阳阴阶际陆陈随险隐难雾静页顶项顺须顾预领频题颜风飞饭饮馆驱验骗";
const TRADITIONAL: &str = "們這為說時會來對國發過還沒樣麼個問現開關見覺讓給請謝嗎聽話認識應該東車長門馬鳥魚書寫讀買賣錢業產從隊動務勞華單雙變號葉員響園圖團壞塊聲處備頭夾奮媽婦實寶審層歲幣師幫帶廣慶莊庫張彈強歸當錄憶態懷總慣戰護報擇擔據換損攝敵斷無舊顯曉術機殺雜權條極構標樹檔橋檢樓歡歐毀氣漢湯溝濟測瀏濤滅燈靈熱愛牽獨環電畫療監蓋盤礎確離種積穩競筆簽簡類級紀紙線練組細終經結絕統繼續網羅職聯膚勝腦腳臉節蘇慮雖補裝視覽計訂議討記講許論設訪證評詞譯試詳語誤諸調誰談謀負貢財責敗貨質購貴費資賽贊轉輪軟輕載輛輸邊達遷運進遠違連遲適選遞邏遺郵釋針鐘鋼錯鎖鍵鏡閉間聞閱陽陰階際陸陳隨險隱難霧靜頁頂項順須顧預領頻題顏風飛飯飲館驅驗騙";

/// Was außer dem Text dafür spricht
#[derive(Debug, Default, Clone, Copy)]
pub struct Hints<'a> {
    /// Zielsprache
    pub to: &'a str,
    /// Geladene Sprachen
    pub known: &'a [&'a str],
    /// Frühere Nachrichten derselben Person
    pub nearby: &'a str,
    /// Die Sprache, in der diese Person zuletzt schrieb
    pub last: Option<&'a str>,
}

/// Kennung der Sprache, sofern sie sich erraten lässt. `text` ohne Links, Namen und Formatierung.
pub fn detect(text: &str, hints: &Hints) -> Option<&'static str> {
    if let Some(code) = east_asian(text) {
        return Some(code);
    }
    let text = main_script(text);
    if let Some((code, true)) = find(&text, |_| true) {
        return Some(code);
    }
    let foreign = |code: &str| code != hints.to;
    if let Some(last) = hints.last.filter(|l| foreign(l)).and_then(known_code) {
        return Some(last);
    }
    if !hints.nearby.is_empty() {
        let more = format!("{text} {}", main_script(hints.nearby));
        if let Some((code, true)) = find(&more, foreign) {
            return Some(code);
        }
    }
    let known = |code: &str| foreign(code) && (code == "en" || hints.known.contains(&code));
    let best = |allowed: &dyn Fn(&str) -> bool| find(&text, allowed).map(|(code, _)| code);
    let likely = by_words(&text, foreign);
    if !likely.is_empty() {
        let familiar: Vec<_> = likely.iter().copied().filter(|c| known(c)).collect();
        let list = if familiar.is_empty() { likely } else { familiar };
        return best(&|c| list.contains(&c)).or(list.first().copied());
    }
    let any = best(&foreign);
    let usual = best(&|c| foreign(c) && USUAL.contains(&c));
    if usual.is_some() && any == usual {
        return usual;
    }
    best(&known).or(usual).or(any)
}

fn known_code(code: &str) -> Option<&'static str> {
    super::packs::languages().find(|c| *c == code)
}

/// Beste Sprache unter den erlaubten, und ob sie sicher ist
fn find(text: &str, allowed: impl Fn(&str) -> bool) -> Option<(&'static str, bool)> {
    let list = LANGUAGES.iter().filter(|(_, code)| allowed(code)).map(|(lang, _)| *lang).collect();
    let info = Detector::with_allowlist(list).detect(text)?;
    let (_, code) = LANGUAGES.iter().find(|(lang, _)| *lang == info.lang())?;
    allowed(code).then_some((code, info.is_reliable()))
}

/// Sprachen, in denen die Wörter des Textes am ehesten vorkommen. Leer, wenn kaum eines bekannt ist.
fn by_words(text: &str, allowed: impl Fn(&str) -> bool) -> Vec<&'static str> {
    let text = text.to_lowercase().replace('’', "'");
    let mut scores: Vec<(f32, &'static str)> = WORDS.lines().filter_map(|l| l.split(' ').next()).map(|code| (0.0, code)).collect();
    let mut add = |hits: &[usize]| {
        for i in hits {
            // Je mehr Sprachen ein Wort kennen, desto weniger sagt es
            scores[*i].0 += 1.0 / hits.len() as f32;
        }
    };
    let line = |code: &str| WORDS.lines().position(|l| l.strip_prefix(code).is_some_and(|r| r.starts_with(' ')));
    for word in text.split(|c: char| !c.is_alphabetic() && c != '\'').filter(|w| !w.is_empty()) {
        add(&WORDS.lines().enumerate().filter(|(_, l)| l.split(' ').skip(1).any(|w| w == word)).map(|(i, _)| i).collect::<Vec<_>>());
    }
    for (letters, codes) in LETTERS {
        if text.contains(|c| letters.contains(c)) {
            add(&codes.split(' ').filter_map(line).collect::<Vec<_>>());
        }
    }
    scores.retain(|(_, code)| allowed(code));
    scores.sort_by(|a, b| b.0.total_cmp(&a.0));
    let best = scores.first().map_or(0.0, |(s, _)| *s);
    if best < 0.3 {
        return Vec::new();
    }
    scores.into_iter().take_while(|(s, _)| *s * 1.5 > best).map(|(_, code)| code).collect()
}

/// Japanisch, Koreanisch und Chinesisch verrät die Schrift – auch zwischen lateinischen Wörtern.
fn east_asian(text: &str) -> Option<&'static str> {
    let count = |f: fn(char) -> bool| text.chars().filter(|c| f(*c)).count();
    let latin = count(|c| c.is_alphabetic() && (c as u32) < 0x250);
    let hangul = count(|c| matches!(c, '\u{1100}'..='\u{11FF}' | '\u{3130}'..='\u{318F}' | '\u{AC00}'..='\u{D7AF}'));
    let kana = count(|c| matches!(c, '\u{3041}'..='\u{30FA}'));
    let all = count(cjk);
    // Ein Schriftzeichen steht für mehrere Buchstaben
    if (hangul + all) * 5 < latin.max(1) {
        return None;
    }
    if hangul > all {
        return Some("ko");
    }
    // Auch auf Chinesisch steht manchmal ein „の“
    if kana * 10 > all {
        return Some("ja");
    }
    let of = |list: &str| text.chars().filter(|c| list.contains(*c)).count();
    Some(if of(TRADITIONAL) > of(SIMPLIFIED) { "zh-Hant" } else { "zh-Hans" })
}

/// Lateinische Wörter in einem Text, der sonst in anderer Schrift steht, verwirren nur.
fn main_script(text: &str) -> String {
    let latin = |c: char| c.is_alphabetic() && (c as u32) < 0x250;
    let foreign = |c: char| c.is_alphabetic() && (c as u32) >= 0x370;
    let count = |f: &dyn Fn(char) -> bool| text.chars().filter(|c| f(*c)).count();
    if count(&foreign) * 2 >= count(&latin) {
        text.chars().map(|c| if latin(c) { ' ' } else { c }).collect()
    } else {
        text.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn german(text: &str) -> Option<&'static str> {
        detect(text, &Hints { to: "de", ..Hints::default() })
    }

    #[test]
    fn whole_sentences() {
        for (text, code) in [
            ("Does anyone know how to undo the latest update without losing my settings?", "en"),
            ("Quelqu'un sait comment annuler la mise à jour sans perdre mes réglages ?", "fr"),
            ("¿Alguien sabe cómo deshacer la actualización sin perder mi configuración?", "es"),
            ("Alguém sabe como desfazer a atualização sem perder as minhas configurações?", "pt"),
            ("Qualcuno sa come annullare l'aggiornamento senza perdere le impostazioni?", "it"),
            ("Кто-нибудь знает, как отменить обновление и не потерять настройки?", "ru"),
            ("Хтось знає, як скасувати оновлення і не втратити налаштування?", "uk"),
            ("هل يعرف أحد كيف ألغي التحديث دون أن أفقد إعداداتي؟", "ar"),
            ("มีใครรู้วิธีย้อนการอัปเดตบ้าง", "th"),
            ("Weiß jemand, wie man das Update rückgängig macht, ohne die Einstellungen zu verlieren?", "de"),
        ] {
            assert_eq!(german(text), Some(code), "{text}");
        }
    }

    #[test]
    fn script_decides_for_east_asian_languages() {
        for (text, code) in [
            ("今日のゲームは何時からですか", "ja"),
            ("Discord の Update はまだ?", "ja"),
            ("오늘 몇 시에 시작해?", "ko"),
            ("Rostfrei Update 언제 나와?", "ko"),
            ("这个更新什么时候出来", "zh-Hans"),
            ("這個更新什麼時候出來", "zh-Hant"),
            ("我の朋友们都喜欢这个游戏和音乐还有电影", "zh-Hans"),
            ("好", "zh-Hans"),
        ] {
            assert_eq!(german(text), Some(code), "{text}");
        }
        // Ein einzelnes Zeichen in einem englischen Satz ändert nichts
        assert_eq!(german("The word 好 means good in Chinese and it is used all the time"), Some("en"));
    }

    #[test]
    fn hints_help_with_short_messages() {
        // Kurz und mehrdeutig: Englisch ist immer eine gute Annahme – nur nicht für Leute, die Englisch lesen
        assert_eq!(german("no idea"), Some("en"));
        assert_ne!(detect("no idea", &Hints { to: "en", ..Hints::default() }), Some("en"));
        let nearby = "Je ne sais pas encore si je peux venir ce soir, mais je vous dis ça bientôt.";
        assert_eq!(detect("pas mal", &Hints { to: "de", nearby, ..Hints::default() }), Some("fr"));
        assert_eq!(detect("ok super", &Hints { to: "de", last: Some("nl"), ..Hints::default() }), Some("nl"));
        // Ein eindeutiger Text schlägt die Vermutung
        let text = "Does anyone know how to undo the latest update without losing my settings?";
        assert_eq!(detect(text, &Hints { to: "de", last: Some("nl"), nearby, ..Hints::default() }), Some("en"));
        assert_eq!(german(""), None);
        assert_eq!(german("123 ?!"), None);
    }

    #[test]
    fn every_code_has_a_pack() {
        for (_, code) in LANGUAGES {
            assert!(known_code(code).is_some(), "{code}");
        }
        assert!(USUAL.iter().all(|c| LANGUAGES.iter().any(|(_, l)| l == c)));
        for c in SIMPLIFIED.chars() {
            assert!(cjk(c));
        }
    }
}
