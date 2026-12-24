//! Umstieg von offenen auf verschlüsselte Dateien, und was dabei schiefgehen kann. Alle Tokens sind ausgedacht.

use std::fs;
use std::path::PathBuf;

use super::*;
use crate::state::TokenOrigin;

/// Nachgebauter Schlüsselbund. Er ersetzt in Tests `rostfrei_vault::Key`, damit sie nie den echten erreichen.
#[derive(Clone)]
pub struct Key(rostfrei_vault::Key);

struct Ring {
    keys: Vec<rostfrei_vault::Key>,
    problem: Option<Problem>,
    asked: u32,
    made: u8,
}

static RING: Mutex<Ring> = Mutex::new(Ring { keys: Vec::new(), problem: None, asked: 0, made: 0 });

impl Ring {
    fn try_open(&mut self, ask: bool) -> Result<(), Problem> {
        self.asked += u32::from(ask);
        self.problem.clone().map_or(Ok(()), Err)
    }
}

impl Key {
    pub async fn create(ask: bool) -> Result<Self, Problem> {
        let mut ring = lock(&RING);
        ring.try_open(ask)?;
        ring.made += 1;
        let key = rostfrei_vault::Key::for_tests(&ring.made.to_string(), [ring.made; 32]);
        ring.keys.push(key.clone());
        Ok(Self(key))
    }

    pub async fn find(sealed: &Sealed, ask: bool) -> Result<Self, Problem> {
        let mut ring = lock(&RING);
        ring.try_open(ask)?;
        ring.keys.iter().find(|key| key.fits(sealed)).cloned().map(Self).ok_or(Problem::Missing)
    }

    pub async fn forget(self) {
        let own = self.0.seal(b"").unwrap();
        lock(&RING).keys.retain(|key| !key.fits(&own));
    }

    pub fn fits(&self, sealed: &Sealed) -> bool {
        self.0.fits(sealed)
    }

    pub fn seal(&self, plain: &[u8]) -> Result<Sealed, Problem> {
        self.0.seal(plain)
    }

    pub fn open(&self, sealed: &Sealed) -> Option<Vec<u8>> {
        self.0.open(sealed)
    }
}

/// So sahen die Dateien bis 1.1.0 aus.
const SESSION: &str = r#"{"token":"geheim.eins.nichtecht","origin":"web","client":null}"#;
const ACCOUNTS: &str = r#"[
    {"id":"2","username":"mara","global_name":"Mara","avatar":null,"session":{"token":"geheim.zwei.nichtecht","origin":"manual"}},
    {"id":"3","username":"jan","global_name":null,"avatar":null,"session":{"token":"geheim.drei.nichtecht","origin":"web"}}
]"#;

/// Schlüssel und Problem gibt es nur einmal im Programm, also läuft immer nur ein Test.
static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

struct Test {
    _one: tokio::sync::MutexGuard<'static, ()>,
    _dir: tempfile::TempDir,
    home: PathBuf,
}

impl Test {
    /// Ein Gerät, auf dem bisher 1.1.0 lief
    async fn new(problem: Option<Problem>) -> Self {
        let _one = ONE.lock().await;
        let _dir = tempfile::tempdir().unwrap();
        let home = _dir.path().to_path_buf();
        *lock(&RING) = Ring { keys: Vec::new(), problem, asked: 0, made: 0 };
        let test = Self { _one, _dir, home };
        test.write("session.json", SESSION);
        test.write("accounts.json", ACCOUNTS);
        test.restart();
        test
    }

    /// Vergisst, was sich das Programm gemerkt hat.
    fn restart(&self) {
        *lock(&KEY) = None;
        *lock(&BORN) = None;
        *lock(&PROBLEM) = None;
        LOST.store(false, Ordering::SeqCst);
    }

    fn write(&self, name: &str, text: &str) {
        fs::write(self.home.join(name), text).unwrap();
    }

    fn read(&self, name: &str) -> String {
        fs::read_to_string(self.home.join(name)).unwrap_or_default()
    }

    fn files(&self) -> [String; 2] {
        [self.read("session.json"), self.read("accounts.json")]
    }

    fn is_open(&self) -> bool {
        self.files().iter().all(|f| f.contains("nichtecht"))
    }

    fn is_sealed(&self) -> bool {
        self.files().iter().all(|f| !f.contains("nichtecht") && f.contains(r#""sealed":1"#))
    }

    async fn tokens(&self, ask: bool) -> Result<Vec<String>, Problem> {
        let mut tokens = Vec::new();
        for stored in all(&self.home) {
            tokens.push(unlock(&stored, ask).await?.token);
        }
        Ok(tokens)
    }
}

const TOKENS: [&str; 3] = ["geheim.eins.nichtecht", "geheim.zwei.nichtecht", "geheim.drei.nichtecht"];

fn on() -> Protection {
    Protection { on: true, why: None, detail: None }
}

fn not_on(why: &'static str) -> Protection {
    Protection { on: false, why: Some(why), detail: None }
}

fn session(token: &str) -> StoredSession {
    StoredSession { token: token.into(), origin: TokenOrigin::Web, client: None }
}

#[tokio::test]
async fn the_update_seals_every_login_and_loses_none() {
    let test = Test::new(None).await;
    // Verbunden wird sofort, der Schlüsselbund kommt später dran
    assert!(peek(&storage::load_session(&test.home).unwrap()).is_some());
    protect(&test.home, false).await.unwrap();
    assert!(test.is_sealed(), "{:?}", test.files());
    assert_eq!(describe(&test.home), on());
    // Welche Konten es gibt, steht weiter da
    assert!(test.read("accounts.json").contains("Mara") && test.read("accounts.json").contains("jan"));

    // Nach dem nächsten Start fehlt nichts, und gefragt hat auch niemand
    test.restart();
    assert!(peek(&storage::load_session(&test.home).unwrap()).is_none());
    assert_eq!(test.tokens(false).await.unwrap(), TOKENS);
    let origins: Vec<_> = all(&test.home).iter().map(|s| peek(s).unwrap().origin).collect();
    assert_eq!(origins, [TokenOrigin::Web, TokenOrigin::Manual, TokenOrigin::Web]);
    assert_eq!(lock(&RING).keys.len(), 1);
    assert_eq!(lock(&RING).asked, 0);

    // Noch einmal ändert nichts mehr
    let before = test.files();
    protect(&test.home, false).await.unwrap();
    assert_eq!(test.files(), before);
}

/// Der Rechner kann gleich nach dem Update ausgehen, und mit ihm ein Schlüssel, der noch nicht gespeichert war.
#[tokio::test]
async fn the_old_files_wait_for_a_new_key() {
    let test = Test::new(None).await;
    let start = || {
        let home = test.home.clone();
        tauri::async_runtime::spawn(async move { protect_slowly(&home).await })
    };
    let new_key = async || {
        while lock(&RING).keys.is_empty() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        assert_eq!(test.files(), [SESSION, ACCOUNTS]);
        assert_eq!(describe(&test.home), not_on("busy"));
    };
    let task = start();
    new_key().await;
    lock(&RING).keys.clear();
    assert!(matches!(task.await.unwrap(), Err(Problem::Failed(_))));
    assert_eq!(test.files(), [SESSION, ACCOUNTS]);

    // Vorher beendet: Beim nächsten Start ist er gespeichert und gilt sofort, statt dass noch einer dazukommt
    let task = start();
    new_key().await;
    task.abort();
    test.restart();
    protect_slowly(&test.home).await.unwrap();
    assert!(lock(&BORN).is_none());
    assert!(test.is_sealed());
    assert_eq!(lock(&RING).keys.len(), 1);
    assert!(!test.home.join(FILE).exists());
}

/// Neu angemeldet, während andere Konten noch offen in der Datei stehen
#[tokio::test]
async fn a_new_login_is_sealed_at_once_and_old_ones_follow() {
    for survives in [false, true] {
        let test = Test::new(None).await;
        storage::clear_session(&test.home);
        prepare(&test.home).await;
        storage::save_session(&test.home, session("neu.nichtecht")).unwrap();
        assert!(!test.read("session.json").contains("nichtecht"));
        assert_eq!(test.read("accounts.json"), ACCOUNTS);
        assert_eq!(describe(&test.home), not_on("busy"));
        if !survives {
            lock(&RING).keys.clear();
        }
        let born = lock(&BORN).unwrap();
        let done = protect_slowly(&test.home).await;
        if survives {
            assert!(born.elapsed() >= SETTLE);
            assert!(test.is_sealed());
            assert_eq!(describe(&test.home), on());
        } else {
            assert!(matches!(done, Err(Problem::Failed(_))));
            assert_eq!(test.read("accounts.json"), ACCOUNTS);
        }
        assert_eq!(lock(&RING).keys.len(), usize::from(survives));
    }
}

#[cfg(unix)]
#[tokio::test]
async fn sealed_files_stay_private() {
    use std::os::unix::fs::PermissionsExt;
    let test = Test::new(None).await;
    protect(&test.home, false).await.unwrap();
    for name in ["session.json", "accounts.json"] {
        assert_eq!(fs::metadata(test.home.join(name)).unwrap().permissions().mode() & 0o777, 0o600, "{name}");
    }
    let names: Vec<_> = fs::read_dir(&test.home).unwrap().map(|f| f.unwrap().file_name()).collect();
    assert_eq!(names.len(), 2, "{names:?}");
}

#[tokio::test]
async fn without_a_keyring_everything_stays_as_it_was() {
    let failed = Problem::Failed("kaputt".into());
    for (problem, why) in [(Problem::Unsupported, "none"), (Problem::Locked, "locked"), (failed, "failed")] {
        let test = Test::new(Some(problem.clone())).await;
        assert_eq!(protect(&test.home, false).await, Err(problem));
        assert_eq!(test.files(), [SESSION, ACCOUNTS]);
        assert_eq!(describe(&test.home).why, Some(why));
        assert_eq!(test.tokens(false).await.unwrap(), TOKENS);
        // Neue Anmeldungen und Kontowechsel gehen genauso
        prepare(&test.home).await;
        storage::save_session(&test.home, session("neu.nichtecht")).unwrap();
        assert!(test.read("session.json").contains("neu.nichtecht"));
        assert_eq!(lock(&RING).asked, 0);
        // Sobald es geht, holt Rostfrei es nach
        lock(&RING).problem = None;
        protect(&test.home, false).await.unwrap();
        assert!(test.is_sealed());
        assert_eq!(describe(&test.home), on());
    }
}

#[tokio::test]
async fn a_locked_keyring_keeps_the_login() {
    let test = Test::new(None).await;
    protect(&test.home, false).await.unwrap();
    let before = test.files();
    for problem in [Problem::Locked, Problem::Unsupported, Problem::Failed("weg".into())] {
        test.restart();
        lock(&RING).problem = Some(problem.clone());
        assert_eq!(test.tokens(true).await, Err(problem));
        assert_eq!(test.files(), before);
        assert_eq!(describe(&test.home), on());
    }
    lock(&RING).problem = None;
    assert_eq!(test.tokens(true).await.unwrap(), TOKENS);
}

#[tokio::test]
async fn a_lost_or_wrong_key_means_logging_in_again() {
    let test = Test::new(None).await;
    protect(&test.home, false).await.unwrap();
    let before = test.files();
    let own = lock(&RING).keys.clone();
    // Weg, und unter demselben Namen ein anderer
    for keys in [Vec::new(), vec![rostfrei_vault::Key::for_tests("1", [99; 32])]] {
        test.restart();
        lock(&RING).keys = keys;
        assert_eq!(test.tokens(true).await, Err(Problem::Missing));
        assert_eq!(test.files(), before);
        assert!(lock(&KEY).is_none());
    }
    // Taucht er wieder auf, geht es weiter wie vorher
    lock(&RING).keys = own;
    assert_eq!(test.tokens(false).await.unwrap(), TOKENS);

    // Neu angemeldet: neuer Schlüssel für das neue Konto, die alten Einträge bleiben, bis man sie entfernt
    test.restart();
    lock(&RING).keys.clear();
    prepare(&test.home).await;
    storage::save_session(&test.home, session("neu.nichtecht")).unwrap();
    assert!(!test.read("session.json").contains("nichtecht"));
    test.restart();
    assert_eq!(unlock(&storage::load_session(&test.home).unwrap(), false).await.unwrap().token, "neu.nichtecht");
    assert_eq!(unlock(&accounts::sessions(&test.home)[0], true).await.err(), Some(Problem::Missing));
}

#[tokio::test]
async fn damaged_files_are_reported_not_trusted() {
    let test = Test::new(None).await;
    protect(&test.home, false).await.unwrap();
    let whole = test.read("session.json");
    let data = whole.split(r#""data":""#).nth(1).unwrap();
    let flipped = if data.starts_with('A') { "B" } else { "A" };
    let damaged = [
        whole.replace(data, &format!("{flipped}{}", &data[1..])),
        whole.replace(data, &format!("{}\"}}", &data[..20])),
        whole.replace(r#""sealed":1"#, r#""sealed":2"#),
    ];
    for file in damaged {
        assert_ne!(file, whole);
        test.write("session.json", &file);
        test.restart();
        assert_eq!(test.tokens(false).await, Err(Problem::Missing), "{file}");
    }
    // Halb geschrieben oder leer: wie nicht angemeldet, die übrigen Konten bleiben
    for file in [&whole[..whole.len() / 2], "", "[]"] {
        test.write("session.json", file);
        test.restart();
        assert!(storage::load_session(&test.home).is_none(), "{file}");
        assert_eq!(test.tokens(false).await.unwrap(), TOKENS[1..]);
    }
    test.write("session.json", &whole);
    assert_eq!(test.tokens(false).await.unwrap(), TOKENS);
}

/// Etwa weil die Platte voll ist
#[tokio::test]
async fn a_failed_write_keeps_the_old_file() {
    let test = Test::new(None).await;
    // Hier kommt der neue Inhalt zuerst hinein
    let block = test.home.join("session.tmp");
    fs::create_dir(&block).unwrap();
    assert!(matches!(protect(&test.home, false).await, Err(Problem::Failed(_))));
    assert_eq!(test.files(), [SESSION, ACCOUNTS]);
    assert_eq!(describe(&test.home).why, Some("failed"));

    fs::remove_dir(&block).unwrap();
    protect(&test.home, false).await.unwrap();
    assert!(test.is_sealed());

    // Umgekehrt genauso: Der Schlüssel bleibt, solange ihn etwas braucht
    fs::create_dir(&block).unwrap();
    assert!(matches!(switch(&test.home, false).await, Err(Problem::Failed(_))));
    assert!(test.is_sealed());
    test.restart();
    assert_eq!(test.tokens(false).await.unwrap(), TOKENS);
}

#[tokio::test]
async fn switching_it_off_and_on() {
    let test = Test::new(None).await;
    protect(&test.home, false).await.unwrap();
    switch(&test.home, false).await.unwrap();
    assert!(test.is_open());
    assert_eq!(describe(&test.home), not_on("off"));
    assert!(lock(&RING).keys.is_empty());

    // Dabei bleibt es, auch wenn gerade noch etwas lief, nach einem Neustart und einer neuen Anmeldung
    protect(&test.home, false).await.unwrap();
    assert!(test.is_open());
    test.restart();
    assert!(!wants_protection(&test.home));
    prepare(&test.home).await;
    storage::save_session(&test.home, session("neu.nichtecht")).unwrap();
    assert!(test.is_open());

    // Eingeschaltet darf das System fragen
    switch(&test.home, true).await.unwrap();
    assert!(test.is_sealed());
    assert_eq!(describe(&test.home), on());
    assert_eq!(lock(&RING).asked, 1);
    assert!(!test.home.join(FILE).exists());

    // Ausschalten geht auch, wenn der Schlüssel noch nicht im Speicher liegt …
    test.restart();
    switch(&test.home, false).await.unwrap();
    assert!(test.is_open());
    // … und Einschalten ohne Schlüsselbund ändert nichts
    lock(&RING).problem = Some(Problem::Locked);
    switch(&test.home, true).await.unwrap();
    assert!(test.is_open());
    assert_eq!(describe(&test.home), not_on("locked"));
}

#[tokio::test]
async fn the_key_goes_with_the_last_login() {
    let test = Test::new(None).await;
    protect(&test.home, false).await.unwrap();
    storage::clear_session(&test.home);
    sweep(&test.home).await;
    assert_eq!(lock(&RING).keys.len(), 1, "zwei Konten brauchen ihn noch");
    assert_eq!(test.tokens(false).await.unwrap(), TOKENS[1..]);

    storage::remove(&test.home, "accounts.json").unwrap();
    sweep(&test.home).await;
    assert!(lock(&RING).keys.is_empty() && lock(&KEY).is_none());

    // Die nächste Anmeldung steht gleich verschlüsselt da
    prepare(&test.home).await;
    storage::save_session(&test.home, session("neu.nichtecht")).unwrap();
    assert!(test.read("session.json").contains(r#""sealed":1"#));
    assert_eq!(lock(&RING).keys.len(), 1);
}

#[tokio::test]
async fn gives_up_after_losing_the_key_twice() {
    let test = Test::new(None).await;
    storage::remove(&test.home, "accounts.json").unwrap();
    for round in 1..=3 {
        prepare(&test.home).await;
        storage::save_session(&test.home, session("neu.nichtecht")).unwrap();
        let sealed = !test.read("session.json").contains("nichtecht");
        assert_eq!(sealed, round <= 2, "Runde {round}");
        // Der Schlüsselbund vergisst alles
        test.restart();
        lock(&RING).keys.clear();
        if sealed {
            assert_eq!(test.tokens(true).await, Err(Problem::Missing));
            lost();
        }
    }
    assert_eq!(describe(&test.home), not_on("lost"));
    switch(&test.home, true).await.unwrap();
    assert_eq!(describe(&test.home), on());
}

/// Einstellungen geöffnet, während es im Hintergrund schon läuft
#[tokio::test]
async fn many_at_once_make_one_key() {
    let test = Test::new(None).await;
    let tasks: Vec<_> = (0..8)
        .map(|i| {
            let home = test.home.clone();
            tauri::async_runtime::spawn(async move {
                match i % 4 {
                    0 => _ = unlock(&storage::load_session(&home).unwrap(), false).await.unwrap(),
                    1 => sweep(&home).await,
                    _ => protect(&home, false).await.unwrap(),
                }
            })
        })
        .collect();
    for task in tasks {
        task.await.unwrap();
    }
    assert!(test.is_sealed());
    assert_eq!(lock(&RING).keys.len(), 1);
    test.restart();
    assert_eq!(test.tokens(false).await.unwrap(), TOKENS);
}
