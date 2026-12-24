//! Linux: Der Schlüssel liegt im Schlüsselbund der Arbeitsumgebung (Secret Service über D-Bus).

use std::collections::HashMap;
use std::env;
use std::time::Duration;

use base64::prelude::{Engine as _, BASE64_STANDARD as BASE64};
use futures_util::future::{select, Either};
use futures_util::StreamExt;
use zbus::export::serde::Serialize;
use zbus::fdo::DBusProxy;
use zbus::names::{BusName, WellKnownName};
use zbus::zvariant::{DynamicDeserialize, DynamicType, ObjectPath, OwnedObjectPath, OwnedValue, Value};
use zbus::{Connection, MatchRule, MessageStream};

use crate::{new_id, to_secret, Problem, Secret};

/// Den gemeinsamen Namen hat, wer zuerst da war. Laufen zwei Schlüsselbünde nebeneinander (etwa unter KDE auch
/// der von GNOME), kann das jedes Mal ein anderer sein. Unter ihren eigenen Namen sind sie immer zu erreichen.
const SHARED: &str = "org.freedesktop.secrets";
const GNOME: &str = "org.gnome.keyring";
const KDE: [&str; 3] = ["org.kde.secretservicecompat", "org.kde.kwalletd6", "org.kde.kwalletd5"];

const ROOT: ObjectPath = ObjectPath::from_static_str_unchecked("/org/freedesktop/secrets");
/// Heißt in Antworten „keine Rückfrage nötig“ bzw. „gibt es nicht“
const NOTHING: &str = "/";
/// So lange darf der Schlüsselbund brauchen, wenn er erst starten muss. Rückfragen dürfen beliebig dauern.
const PATIENCE: Duration = Duration::from_secs(25);

pub async fn store(secret: &Secret, ask: bool) -> Result<String, Problem> {
    let bus = connect().await?;
    let done = async { put(&keyrings(&bus, false).await?, &BASE64.encode(secret), ask).await }.await;
    let _ = bus.close().await;
    done
}

pub async fn fetch(id: &str, ask: bool) -> Result<Secret, Problem> {
    let bus = connect().await?;
    let find = async |wake| get(&keyrings(&bus, wake).await?, id, ask).await;
    let mut found = find(false).await;
    if let Err(Problem::Missing | Problem::Unsupported) = found {
        // Vielleicht steckt er in einem Schlüsselbund, der gerade nicht läuft
        found = find(true).await;
    }
    let _ = bus.close().await;
    to_secret(&BASE64.decode(found?).map_err(|e| Problem::Failed(e.to_string()))?)
}

pub async fn forget(id: &str) {
    let Ok(bus) = connect().await else { return };
    for ring in keyrings(&bus, false).await.unwrap_or_default() {
        if let Err(e) = ring.remove(id).await {
            log::info!("Schlüssel nicht gelöscht: {e:?}");
        }
    }
    let _ = bus.close().await;
}

async fn connect() -> Result<Connection, Problem> {
    let bus = async { zbus::connection::Builder::session()?.method_timeout(PATIENCE).build().await };
    bus.await.map_err(|_| Problem::Unsupported)
}

/// Die Schlüsselbünde, die gerade laufen, der dieser Arbeitsumgebung zuerst. Läuft keiner, startet D-Bus ihn,
/// mit `wake` auch alle anderen, die es hier gibt.
async fn keyrings(bus: &Connection, wake: bool) -> Result<Vec<Keyring>, Problem> {
    let names = DBusProxy::new(bus).await?;
    let is_kde = env::var("XDG_CURRENT_DESKTOP").is_ok_and(|d| d.split(':').any(|x| x.eq_ignore_ascii_case("KDE")));
    let order = if is_kde { [KDE[0], KDE[1], KDE[2], SHARED, GNOME] } else { [SHARED, GNOME, KDE[0], KDE[1], KDE[2]] };
    let (mut rings, mut owners, mut problem) = (Vec::new(), Vec::new(), Problem::Unsupported);
    for name in order {
        if owner(&names, name).await.is_none() && (wake || rings.is_empty()) {
            let _ = names.start_service_by_name(WellKnownName::from_static_str_unchecked(name), 0).await;
        }
        let Some(who) = owner(&names, name).await else { continue };
        if owners.contains(&who) {
            continue;
        }
        let mut service = name;
        if name == SHARED {
            for own in [GNOME, KDE[0], KDE[1], KDE[2]] {
                if owner(&names, own).await.as_ref() == Some(&who) {
                    service = own;
                }
            }
        }
        match Keyring::open(bus.clone(), service).await {
            Ok(ring) => {
                rings.push(ring);
                owners.push(who);
            }
            // Älteres KWallet kann das noch nicht, ein abgeschaltetes beendet sich gleich wieder
            Err(e) => {
                log::info!("{service}: {e:?}");
                if problem == Problem::Unsupported {
                    problem = e;
                }
            }
        }
    }
    if rings.is_empty() { Err(problem) } else { Ok(rings) }
}

async fn owner(names: &DBusProxy<'_>, name: &'static str) -> Option<String> {
    names.get_name_owner(BusName::from(WellKnownName::from_static_str_unchecked(name))).await.ok().map(|n| n.to_string())
}

/// Legt einen Eintrag im ersten Schlüsselbund an, bei dem das ohne Rückfrage geht. Tut es keiner, fragt mit
/// `ask` der erste.
async fn put(rings: &[Keyring], value: &str, ask: bool) -> Result<String, Problem> {
    let id = new_id()?;
    let mut problem = None;
    for ring in rings {
        match ring.put(&id, value, false).await {
            Ok(()) => return Ok(id),
            Err(e) => _ = problem.get_or_insert(e),
        }
    }
    match rings.first() {
        Some(ring) if ask => ring.put(&id, value, true).await.map(|()| id),
        _ => Err(problem.unwrap_or(Problem::Unsupported)),
    }
}

async fn get(rings: &[Keyring], id: &str, ask: bool) -> Result<Vec<u8>, Problem> {
    let mut problem = Problem::Missing;
    for ring in rings {
        match ring.search(id).await {
            Ok(Some(found)) => return ring.read(found, ask).await,
            Ok(None) => {}
            Err(e) => problem = e,
        }
    }
    // KeePassXC verrät erst, was es gibt, wenn die Datenbank offen ist
    for ring in rings.iter().filter(|r| r.service == SHARED) {
        ring.collection(ask).await?;
        if let Some(found) = ring.search(id).await? {
            return ring.read(found, ask).await;
        }
    }
    Err(problem)
}

impl From<zbus::Error> for Problem {
    fn from(e: zbus::Error) -> Self {
        if let zbus::Error::MethodError(name, ..) = &e {
            let name = name.as_str();
            if name == "org.freedesktop.Secret.Error.IsLocked" {
                return Self::Locked;
            }
            // Läuft nicht mehr oder ist gar kein Schlüsselbund, etwa ein KWallet vor KDE Frameworks 5.97
            if matches!(name.strip_prefix("org.freedesktop.DBus.Error."), Some("ServiceUnknown" | "NameHasNoOwner" | "UnknownObject" | "UnknownInterface" | "UnknownMethod")) {
                return Self::Unsupported;
            }
        }
        Self::Failed(e.to_string())
    }
}

impl From<zbus::zvariant::Error> for Problem {
    fn from(e: zbus::zvariant::Error) -> Self {
        zbus::Error::from(e).into()
    }
}

struct Found {
    item: OwnedObjectPath,
    locked: bool,
}

struct Keyring {
    bus: Connection,
    service: &'static str,
    session: OwnedObjectPath,
}

impl Keyring {
    /// Der Schlüssel geht unverschlüsselt über den Sitzungsbus. Mithören kann dort nur, wer den Schlüsselbund
    /// auch selbst fragen könnte – und ohne die Datei von Rostfrei ist der Schlüssel nichts wert.
    async fn open(bus: Connection, service: &'static str) -> Result<Self, Problem> {
        let mut ring = Self { bus, service, session: ObjectPath::from_static_str_unchecked(NOTHING).into() };
        let (_, session): (OwnedValue, OwnedObjectPath) = ring.call(&ROOT, "Service", "OpenSession", &("plain", Value::from(""))).await?;
        ring.session = session;
        Ok(ring)
    }

    async fn put(&self, id: &str, value: &str, ask: bool) -> Result<(), Problem> {
        let collection = self.collection(ask).await?;
        let about = HashMap::from([
            ("org.freedesktop.Secret.Item.Label", Value::from("Rostfrei Login")),
            ("org.freedesktop.Secret.Item.Attributes", Value::from(attributes(id))),
        ]);
        let secret = (&self.session, &[] as &[u8], value.as_bytes(), "text/plain");
        let (_, prompt): (OwnedObjectPath, OwnedObjectPath) = self.call(&collection, "Collection", "CreateItem", &(about, secret, true)).await?;
        if prompt.as_str() != NOTHING {
            if !ask {
                return Err(Problem::Locked);
            }
            self.answer(prompt).await?;
        }
        Ok(())
    }

    async fn read(&self, found: Found, ask: bool) -> Result<Vec<u8>, Problem> {
        if found.locked {
            self.unlock(&found.item, ask).await?;
        }
        type Reply = ((OwnedObjectPath, Vec<u8>, Vec<u8>, String),);
        let ((_, _, value, _),): Reply = self.call(&found.item, "Item", "GetSecret", &(&self.session,)).await?;
        // KWallet meldet keinen Fehler, wenn es nichts herausgeben kann. Entweder ist es schon wieder zu, oder es
        // endete damals, bevor der Schlüssel gespeichert war: Dann steht nur noch sein Name da.
        if value.is_empty() {
            let locked = self.property(&found.item, "Item", "Locked").await?;
            return Err(if locked { Problem::Locked } else { Problem::Missing });
        }
        Ok(value)
    }

    async fn remove(&self, id: &str) -> Result<(), Problem> {
        if let Some(found) = self.search(id).await? {
            if found.locked {
                self.unlock(&found.item, false).await?;
            }
            let _prompt: OwnedObjectPath = self.call(&found.item, "Item", "Delete", &()).await?;
        }
        Ok(())
    }

    async fn search(&self, id: &str) -> Result<Option<Found>, Problem> {
        let (open, locked): (Vec<OwnedObjectPath>, Vec<OwnedObjectPath>) = self.call(&ROOT, "Service", "SearchItems", &(attributes(id),)).await?;
        let first = |list: Vec<OwnedObjectPath>, locked| list.into_iter().next().map(|item| Found { item, locked });
        Ok(first(open, false).or_else(|| first(locked, true)))
    }

    /// Der Schlüsselbund, in dem neue Einträge landen – geöffnet
    async fn collection(&self, ask: bool) -> Result<OwnedObjectPath, Problem> {
        let mut path: OwnedObjectPath = self.call(&ROOT, "Service", "ReadAlias", &("default",)).await?;
        if path.as_str() == NOTHING {
            if !ask {
                return Err(Problem::Locked);
            }
            // Noch nie benutzt: Das System lässt jetzt ein Passwort dafür festlegen
            let name = if KDE.contains(&self.service) { "kdewallet" } else { "Default" };
            let about = HashMap::from([("org.freedesktop.Secret.Collection.Label", Value::from(name))]);
            let (made, prompt): (OwnedObjectPath, OwnedObjectPath) = self.call(&ROOT, "Service", "CreateCollection", &(about, "default")).await?;
            path = if prompt.as_str() == NOTHING { made } else { self.answer(prompt).await?.try_into()? };
        }
        if self.property::<bool>(&path, "Collection", "Locked").await? {
            self.unlock(&path, ask).await?;
        }
        Ok(path)
    }

    /// Öffnet den Schlüsselbund, zu dem `path` (er selbst oder ein Eintrag darin) gehört.
    async fn unlock(&self, path: &ObjectPath<'_>, ask: bool) -> Result<(), Problem> {
        if !ask && !self.is_open_in_kwallet(path).await {
            return Err(Problem::Locked);
        }
        let (_, prompt): (Vec<OwnedObjectPath>, OwnedObjectPath) = self.call(&ROOT, "Service", "Unlock", &(vec![path],)).await?;
        if prompt.as_str() != NOTHING {
            self.answer(prompt).await?;
        }
        Ok(())
    }

    /// Lässt das System fragen und wartet auf die Antwort.
    async fn answer(&self, prompt: OwnedObjectPath) -> Result<OwnedValue, Problem> {
        let signal = || MatchRule::builder().msg_type(zbus::message::Type::Signal);
        let completed = signal().interface("org.freedesktop.Secret.Prompt")?.member("Completed")?.path(prompt.clone())?.build();
        let gone = signal().interface("org.freedesktop.DBus")?.member("NameOwnerChanged")?.arg(0, self.service)?.build();
        let mut completed = MessageStream::for_match_rule(completed, &self.bus, Some(1)).await?;
        let mut gone = MessageStream::for_match_rule(gone, &self.bus, Some(1)).await?;
        let () = self.call(&prompt, "Prompt", "Prompt", &("",)).await?;
        let answer = match select(completed.next(), gone.next()).await {
            Either::Left((answer, _)) => answer.ok_or(zbus::Error::InvalidReply)??.body(),
            Either::Right(_) => return Err(Problem::Failed(format!("{} stopped", self.service))),
        };
        let (dismissed, result): (bool, OwnedValue) = answer.deserialize()?;
        if dismissed {
            return Err(Problem::Locked);
        }
        Ok(result)
    }

    /// Bis KDE Frameworks 6.13 nennt KWallet eine offene Brieftasche „gesperrt“, solange niemand auf diesem Weg
    /// danach gefragt hat. `Unlock` gelingt dann, ohne dass jemand etwas zu sehen bekommt.
    async fn is_open_in_kwallet(&self, path: &ObjectPath<'_>) -> bool {
        let Some(daemon) = self.service.strip_prefix("org.kde.").filter(|d| d.starts_with("kwalletd")) else { return false };
        // /org/freedesktop/secrets/collection/<Name>[/<Eintrag>]
        let collection = path.splitn(7, '/').take(6).collect::<Vec<_>>().join("/");
        let Ok(collection) = ObjectPath::try_from(collection) else { return false };
        let Ok(name) = self.property::<String>(&collection, "Collection", "Label").await else { return false };
        let reply = self.bus.call_method(Some(self.service), format!("/modules/{daemon}"), Some("org.kde.KWallet"), "isOpen", &(name,)).await;
        reply.is_ok_and(|r| r.body().deserialize::<bool>().unwrap_or(false))
    }

    async fn property<T: TryFrom<OwnedValue>>(&self, path: &ObjectPath<'_>, interface: &str, name: &str) -> Result<T, Problem> {
        let interface = format!("org.freedesktop.Secret.{interface}");
        let reply = self.bus.call_method(Some(self.service), path, Some("org.freedesktop.DBus.Properties"), "Get", &(interface, name)).await?;
        let body = reply.body();
        let value: OwnedValue = body.deserialize()?;
        value.try_into().map_err(|_| Problem::Failed(format!("{name}: unexpected value")))
    }

    async fn call<B, R>(&self, path: &ObjectPath<'_>, interface: &str, method: &str, body: &B) -> Result<R, Problem>
    where
        B: Serialize + DynamicType,
        R: for<'a> DynamicDeserialize<'a>,
    {
        let interface = format!("org.freedesktop.Secret.{interface}");
        let reply = self.bus.call_method(Some(self.service), path, Some(interface), method, body).await?.body();
        let value = reply.deserialize()?;
        Ok(value)
    }
}

fn attributes(id: &str) -> HashMap<&str, &str> {
    HashMap::from([("application", "dev.rostfrei.client"), ("key", id)])
}

#[cfg(test)]
#[path = "linux_tests.rs"]
mod tests;
