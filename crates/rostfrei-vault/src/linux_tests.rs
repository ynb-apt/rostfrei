//! Geprüft wird gegen einen nachgebauten Schlüsselbund am anderen Ende einer direkten Verbindung, nie gegen
//! den echten.

use std::os::unix::net::UnixStream;
use std::sync::{Arc, Mutex, MutexGuard};

use zbus::connection::Builder;
use zbus::object_server::SignalEmitter;
use zbus::{fdo, interface, Guid, ObjectServer};

use super::*;

const HOME: &str = "/org/freedesktop/secrets/collection/test";
const QUESTION: &str = "/org/freedesktop/secrets/prompt/p1";

#[derive(Default)]
struct World {
    exists: bool,
    locked: bool,
    /// Wer gefragt wird, bricht ab
    refuses: bool,
    /// Stürzt ab, statt zu fragen
    crashes: bool,
    /// Wie KWallet: leeres Geheimnis statt Fehler
    silent: bool,
    /// Wie KeePassXC: verrät gesperrt nicht, was es gibt
    secretive: bool,
    items: Vec<(HashMap<String, String>, Vec<u8>)>,
    asked: u32,
}

#[derive(Clone, Default)]
struct Shared(Arc<Mutex<World>>);

impl Shared {
    fn world(&self) -> MutexGuard<'_, World> {
        self.0.lock().unwrap()
    }
}

fn path(p: &str) -> OwnedObjectPath {
    OwnedObjectPath::try_from(p).unwrap()
}

struct Service(Shared);

#[interface(name = "org.freedesktop.Secret.Service")]
impl Service {
    fn open_session(&self, algorithm: &str, _input: Value<'_>) -> (OwnedValue, OwnedObjectPath) {
        assert_eq!(algorithm, "plain");
        (Value::from("").try_into().unwrap(), path("/org/freedesktop/secrets/session/1"))
    }

    fn search_items(&self, wanted: HashMap<String, String>) -> (Vec<OwnedObjectPath>, Vec<OwnedObjectPath>) {
        let world = self.0.world();
        if world.locked && world.secretive {
            return Default::default();
        }
        let hits = world.items.iter().enumerate().filter(|(_, (about, _))| *about == wanted);
        let hits = hits.map(|(i, _)| path(&format!("{HOME}/{i}"))).collect();
        if world.locked { (Vec::new(), hits) } else { (hits, Vec::new()) }
    }

    fn read_alias(&self, name: &str) -> OwnedObjectPath {
        assert_eq!(name, "default");
        path(if self.0.world().exists { HOME } else { "/" })
    }

    fn create_collection(&self, about: HashMap<String, OwnedValue>, alias: &str) -> (OwnedObjectPath, OwnedObjectPath) {
        assert!(alias == "default" && about.contains_key("org.freedesktop.Secret.Collection.Label"));
        (path("/"), path(QUESTION))
    }

    fn unlock(&self, objects: Vec<OwnedObjectPath>) -> (Vec<OwnedObjectPath>, OwnedObjectPath) {
        if self.0.world().locked { (Vec::new(), path(QUESTION)) } else { (objects, path("/")) }
    }
}

struct Collection(Shared);

#[interface(name = "org.freedesktop.Secret.Collection")]
impl Collection {
    #[zbus(property)]
    fn locked(&self) -> bool {
        self.0.world().locked
    }

    async fn create_item(
        &self,
        about: HashMap<String, OwnedValue>,
        secret: Secret,
        _replace: bool,
        #[zbus(object_server)] server: &ObjectServer,
    ) -> fdo::Result<(OwnedObjectPath, OwnedObjectPath)> {
        let attributes = about["org.freedesktop.Secret.Item.Attributes"].try_clone().unwrap().try_into().unwrap();
        let number = {
            let mut world = self.0.world();
            assert!(!world.locked);
            world.items.push((attributes, secret.2));
            world.items.len() - 1
        };
        let item = path(&format!("{HOME}/{number}"));
        server.at(&item, Item(self.0.clone(), number)).await?;
        Ok((item, path("/")))
    }
}

/// Sitzung, Parameter, Wert, Art
type Secret = (OwnedObjectPath, Vec<u8>, Vec<u8>, String);

struct Item(Shared, usize);

#[interface(name = "org.freedesktop.Secret.Item")]
impl Item {
    #[zbus(property)]
    fn locked(&self) -> bool {
        self.0.world().locked
    }

    fn get_secret(&self, session: OwnedObjectPath) -> fdo::Result<(Secret,)> {
        let world = self.0.world();
        let value = match (world.locked, world.silent) {
            (false, _) => world.items[self.1].1.clone(),
            (true, true) => Vec::new(),
            (true, false) => return Err(fdo::Error::Failed("gesperrt".into())),
        };
        Ok(((session, Vec::new(), value, "text/plain".into()),))
    }

    fn delete(&self) -> OwnedObjectPath {
        self.0.world().items[self.1].0.clear();
        path("/")
    }
}

struct Prompt(Shared);

#[interface(name = "org.freedesktop.Secret.Prompt")]
impl Prompt {
    async fn prompt(&self, _window: &str, #[zbus(signal_emitter)] emitter: SignalEmitter<'_>) {
        let (dismissed, crashes) = {
            let mut world = self.0.world();
            world.asked += 1;
            if !world.refuses && !world.crashes {
                (world.exists, world.locked) = (true, false);
            }
            (world.refuses, world.crashes)
        };
        if crashes {
            let gone = (SHARED, ":1.7", "");
            emitter.connection().emit_signal(None::<()>, "/org/freedesktop/DBus", "org.freedesktop.DBus", "NameOwnerChanged", &gone).await.unwrap();
            return;
        }
        Self::completed(&emitter, dismissed, Value::from(ObjectPath::try_from(HOME).unwrap())).await.unwrap();
    }

    #[zbus(signal)]
    async fn completed(emitter: &SignalEmitter<'_>, dismissed: bool, result: Value<'_>) -> zbus::Result<()>;
}

/// Der Schlüsselbund, wie Rostfrei ihn sieht, und das Programm dahinter
async fn keyring(service: &'static str, world: World) -> (Keyring, Shared, Connection) {
    let shared = Shared(Arc::new(Mutex::new(world)));
    let (here, there) = UnixStream::pair().unwrap();
    let program = async {
        Builder::async_io_unix_stream(there).server(Guid::generate()).unwrap().p2p()
            .serve_at(ROOT, Service(shared.clone())).unwrap()
            .serve_at(HOME, Collection(shared.clone())).unwrap()
            .serve_at(QUESTION, Prompt(shared.clone())).unwrap()
            .build().await.unwrap()
    };
    let client = async { Builder::async_io_unix_stream(here).p2p().build().await.unwrap() };
    let (program, client) = tokio::join!(program, client);
    (Keyring::open(client, service).await.unwrap(), shared, program)
}

fn open() -> World {
    World { exists: true, ..World::default() }
}

#[tokio::test]
async fn an_open_keyring_asks_nobody() {
    let (ring, shared, _program) = keyring(GNOME, open()).await;
    let ring = [ring];
    assert_eq!(get(&ring, "a", false).await, Err(Problem::Missing));
    let one = put(&ring, "eins", false).await.unwrap();
    let two = put(&ring, "zwei", true).await.unwrap();
    assert_ne!(one, two);
    assert_eq!(get(&ring, &one, false).await.unwrap(), b"eins");
    assert_eq!(get(&ring, &two, true).await.unwrap(), b"zwei");
    ring[0].remove(&one).await.unwrap();
    assert_eq!(get(&ring, &one, true).await, Err(Problem::Missing));
    assert_eq!(get(&ring, &two, false).await.unwrap(), b"zwei");
    assert_eq!(shared.world().asked, 0);
}

#[tokio::test]
async fn a_locked_keyring_opens_only_on_request() {
    for silent in [false, true] {
        let (ring, shared, _program) = keyring(GNOME, World { silent, ..open() }).await;
        let ring = [ring];
        let one = put(&ring, "eins", false).await.unwrap();
        shared.world().locked = true;
        assert_eq!(get(&ring, &one, false).await, Err(Problem::Locked));
        assert_eq!(put(&ring, "zwei", false).await, Err(Problem::Locked));
        assert_eq!(ring[0].remove(&one).await, Err(Problem::Locked));
        assert_eq!(shared.world().asked, 0);

        shared.world().refuses = true;
        assert_eq!(get(&ring, &one, true).await, Err(Problem::Locked));
        assert_eq!(put(&ring, "zwei", true).await, Err(Problem::Locked));
        assert_eq!(shared.world().asked, 2);

        shared.world().refuses = false;
        assert_eq!(get(&ring, &one, true).await.unwrap(), b"eins");
        shared.world().locked = true;
        let two = put(&ring, "zwei", true).await.unwrap();
        assert_eq!(get(&ring, &two, false).await.unwrap(), b"zwei");
        assert_eq!(shared.world().asked, 4);
    }
}

#[tokio::test]
async fn a_missing_keyring_is_created_only_on_request() {
    let (ring, shared, _program) = keyring(GNOME, World::default()).await;
    let ring = [ring];
    assert_eq!(put(&ring, "eins", false).await, Err(Problem::Locked));
    assert_eq!(shared.world().asked, 0);
    let one = put(&ring, "eins", true).await.unwrap();
    assert_eq!(get(&ring, &one, false).await.unwrap(), b"eins");
    assert_eq!(shared.world().asked, 1);
}

/// „Nicht gefunden“ gilt erst, wenn der Schlüsselbund offen ist: Sonst müsste man sich grundlos neu anmelden.
#[tokio::test]
async fn nothing_is_missing_until_the_keyring_is_open() {
    let (ring, shared, _program) = keyring(SHARED, World { secretive: true, ..open() }).await;
    let ring = [ring];
    let one = put(&ring, "eins", false).await.unwrap();
    shared.world().locked = true;
    assert_eq!(get(&ring, &one, false).await, Err(Problem::Locked));
    assert_eq!(get(&ring, &one, true).await.unwrap(), b"eins");
    shared.world().locked = true;
    assert_eq!(get(&ring, "fehlt", true).await, Err(Problem::Missing));
    assert_eq!(shared.world().asked, 2);
}

/// KWallet und der Schlüsselbund von GNOME sagen auch gesperrt, was sie haben. Sie zu öffnen, um dann doch
/// nichts zu finden, wäre eine sinnlose Frage nach dem Passwort.
#[tokio::test]
async fn nobody_is_asked_for_a_key_that_is_gone() {
    let (ring, shared, _program) = keyring(GNOME, World { locked: true, ..open() }).await;
    assert_eq!(get(&[ring], "fehlt", true).await, Err(Problem::Missing));
    assert_eq!(shared.world().asked, 0);
}

/// KWallet speichert Einträge sofort, ihren Inhalt erst nach ein paar Sekunden. Endet es dazwischen, hilft kein
/// Passwort mehr.
#[tokio::test]
async fn a_key_that_was_never_saved_is_missing() {
    let (ring, shared, _program) = keyring(KDE[1], World { silent: true, ..open() }).await;
    let ring = [ring];
    let one = put(&ring, "eins", false).await.unwrap();
    // Zwischendurch wieder gesperrt ist etwas anderes
    shared.world().locked = true;
    let found = Found { item: path(&format!("{HOME}/0")), locked: false };
    assert_eq!(ring[0].read(found, false).await, Err(Problem::Locked));

    shared.world().items[0].1.clear();
    assert_eq!(get(&ring, &one, false).await, Err(Problem::Locked));
    assert_eq!(get(&ring, &one, true).await, Err(Problem::Missing));
    assert_eq!(shared.world().asked, 1);
}

#[tokio::test]
async fn two_keyrings_do_not_get_in_each_others_way() {
    let (first, one, _program) = keyring(KDE[1], World { locked: true, ..open() }).await;
    let (second, two, _program) = keyring(GNOME, open()).await;
    let mut rings = [first, second];
    // Der offene bekommt den Schlüssel, und gefunden wird er in jeder Reihenfolge
    let id = put(&rings, "eins", true).await.unwrap();
    assert_eq!((one.world().items.len(), two.world().items.len()), (0, 1));
    for _ in 0..2 {
        assert_eq!(get(&rings, &id, true).await.unwrap(), b"eins");
        assert_eq!(get(&rings, "fehlt", true).await, Err(Problem::Missing));
        rings.reverse();
    }
    assert_eq!((one.world().asked, two.world().asked), (0, 0));
    // Sind beide zu, fragt der erste
    two.world().locked = true;
    put(&rings, "zwei", true).await.unwrap();
    assert_eq!((one.world().asked, two.world().asked), (1, 0));
}

#[tokio::test]
async fn failures_have_a_reason() {
    let (ring, _shared, program) = keyring(GNOME, open()).await;
    let ring = [ring];
    let one = put(&ring, "eins", false).await.unwrap();
    program.object_server().remove::<Item, _>(format!("{HOME}/0")).await.unwrap();
    assert!(matches!(get(&ring, &one, true).await, Err(Problem::Failed(_) | Problem::Unsupported)));
    program.close().await.unwrap();
    assert!(matches!(get(&ring, &one, true).await, Err(Problem::Failed(_))));
}

/// Stürzt der Schlüsselbund ab, während er fragt, kommt nie eine Antwort.
#[tokio::test]
async fn a_crash_ends_the_wait() {
    let (ring, shared, _program) = keyring(SHARED, World { locked: true, crashes: true, ..open() }).await;
    let answer = tokio::time::timeout(Duration::from_secs(5), put(&[ring], "eins", true)).await;
    assert!(matches!(answer, Ok(Err(Problem::Failed(_)))), "{answer:?}");
    assert_eq!(shared.world().asked, 1);
}
