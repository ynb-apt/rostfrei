<div align="center">

<img src="assets/icon.svg" alt="" width="96">

# Rostfrei

**Ein schneller, datensparsamer Discord-Client in Rust**<br>
für Linux, Windows und Android – auch GrapheneOS ohne Google-Dienste.

[English](README.md) · **Deutsch**

[Website](https://ynb-apt.github.io/rostfrei/de/) ·
[Herunterladen](https://github.com/ynb-apt/rostfrei/releases) ·
[Beim Übersetzen helfen](docs/TRANSLATING.md)

[![Bauen](https://github.com/ynb-apt/rostfrei/actions/workflows/build.yml/badge.svg)](https://github.com/ynb-apt/rostfrei/actions/workflows/build.yml)

</div>

Rostfrei besteht aus einem Rust-Kern (Discord-Protokoll, Verbindung, Zustand) und einer
schlanken Oberfläche ohne Frameworks, die in [Tauri 2](https://tauri.app) läuft. Statt eines
mitgelieferten Chromium (wie beim offiziellen Client) nutzt Rostfrei die WebView des
Systems – das macht die App klein und den Start schnell.

<p align="center">
  <img src="site/img/desktop-de.webp" alt="Rostfrei am Desktop" width="640">
  <img src="site/img/phone-de.webp" alt="Rostfrei auf dem Handy" width="180">
</p>

<p align="center"><em>Ansicht mit Beispieldaten aus der Browser-Vorschau.</em></p>

> [!IMPORTANT]
> Rostfrei ist ein inoffizieller Client und nicht mit Discord Inc. verbunden. Discords
> Nutzungsbedingungen erlauben keine Drittanbieter-Clients. Sperren sind selten, aber möglich.
> Die Nutzung erfolgt auf eigenes Risiko.

## Herunterladen

Fertige Versionen erscheinen unter [Releases](https://github.com/ynb-apt/rostfrei/releases).
Zwischenstände baut GitHub Actions bei jedem Push für Linux, Windows und Android
([Actions](https://github.com/ynb-apt/rostfrei/actions) → Lauf → „Artifacts“; der Download
dort erfordert ein GitHub-Konto). Oder du baust Rostfrei selbst, siehe unten.

Android: Wie du prüfst, ob eine APK echt ist, steht in der
[Android-Anleitung](docs/android.de.md#fertige-apk).

## Was schon geht

- **Anmeldung** über die echte Discord-Loginseite in einem abgeschotteten Fenster
  (Captcha, Zwei-Faktor und Passkeys funktionieren wie gewohnt) oder per Token
- **Server** mit Kategorien und Berechtigungen, **Direktnachrichten** und Gruppen
- **Servern beitreten** per Einladungslink – Einladungen im Chat zeigen eine Vorschau – und
  Server **verlassen**; **Serverregeln** (Mitgliedschaftsprüfung) direkt in Rostfrei
  akzeptieren; **Gruppenchats** beitreten und **Freundschaftseinladungen** annehmen per Link
- **Nachrichtenanfragen** von Leuten, mit denen du nicht befreundet bist: lesen, annehmen oder
  ablehnen (möglicher Spam ist markiert)
- **Server-Ordner**: anlegen, umbenennen und einfärben, Server per Drag & Drop oder über das
  Menü umsortieren
- Nachrichten **lesen, senden, antworten, bearbeiten, löschen**
- **Dateien anhängen** (zusammen bis 10 MB) – per Knopf, Einfügen (Strg+V) oder Drag & Drop;
  als **Spoiler** markieren und Bildern eine **Beschreibung** (Alt-Text) geben
- **Discord-Markdown**: fett, kursiv, unterstrichen, durchgestrichen, Code, Codeblöcke,
  Zitate, Spoiler, Überschriften, Listen, Zeitstempel, Erwähnungen, Server-Emojis
- **Reaktionen** mit Emoji-Auswahl (Suche, zuletzt benutzt, Server-Emojis, Hautfarben) –
  Rechtsklick auf eine Reaktion zeigt, **wer reagiert hat** –, Antworten, Link-Vorschauen; Nachrichten an bis zu fünf Stellen **weiterleiten** und
  **Sticker senden**
- **Umfragen**: erstellen (2 bis 10 Antworten, Dauer, Mehrfachauswahl), abstimmen, Stimme
  zurückziehen, Ergebnisse ansehen
- **Suche** in einem Kanal, einer Direktnachricht oder dem ganzen Server – und direkt zum
  Treffer springen
- **Angeheftete Nachrichten**: ansehen, anheften und lösen
- **Profile** mit Info, Rollen und gemeinsamen Servern – von dort eine Direktnachricht starten
  und dir eine private **Notiz** zu jemandem machen
- **Freunde**: sehen, wer online ist und was gerade gespielt oder gehört wird;
  Freundschaftsanfragen annehmen, ablehnen, zurückziehen und senden; Spitznamen für Freunde;
  Leute entfernen, blockieren und Blockierungen aufheben
- **Gruppenchats**: erstellen, umbenennen, Leute hinzufügen und entfernen, verlassen
- **Dein Profil**: Anzeigename, Profilbild, Pronomen und „Über mich“; dein Spitzname auf
  jedem Server
- **Mitgliederliste** neben dem Chat, nach Rollen und Online-Status sortiert – auf dem Handy
  als eigene Seite
- **Threads und Foren**: Threads öffnen, beitreten und verlassen, einen Thread zu einer
  Nachricht starten, aktive und archivierte Threads durchsuchen, Forenbeiträge mit Tags lesen
  und neue schreiben
- **Apps und Bots**: Slash-Befehle mit Optionen und Vorschlägen der App, Knöpfe, Auswahlmenüs
  und Formulare in Bot-Nachrichten, die neueren Bot-Nachrichten, Nachrichtenbefehle im
  Kontextmenü und Antworten, die nur du sehen kannst
- **Vorschläge beim Tippen** für `@` Mitglieder, `#` Kanäle, `:` Emojis und `/` Befehle
- **Dein Status**: online, abwesend, bitte nicht stören oder unsichtbar – dazu ein
  **Status-Text** mit Emoji, der sich auf Wunsch nach einer Weile von selbst löscht
- **Schnellwechsler** (Strg+K oder der Such-Knopf): mit ein paar Buchstaben zu jedem Server,
  Kanal oder jeder Direktnachricht springen
- **Ungelesen-Markierungen** und Erwähnungszähler; eine Linie **„Neue Nachrichten“** dort, wo du
  aufgehört hast, samt Sprung dorthin; **als gelesen** und **als ungelesen markieren** (auch per
  Alt+Klick); alle **Erwähnungen** serverübergreifend an einem Ort
- **Benachrichtigungen einstellen** für Server, Kanäle und Direktnachrichten: für eine Weile
  oder bis auf Weiteres stummschalten; alle Nachrichten, nur @Erwähnungen oder nichts;
  @everyone und Rollen-Erwähnungen ignorieren
- **Moderation** mit den passenden Rechten: rauswerfen, bannen, Timeout, Spitznamen und
  Rollen; Bannliste ansehen, durchsuchen und Leute entbannen; Kanäle erstellen, bearbeiten und löschen; Server umbenennen und das Icon ändern;
  Einladungslinks erstellen
- **Sprachkanäle**: sehen, wer drin ist (stumm, taub, überträgt) – einem Anruf beitreten geht
  noch nicht
- Anzeige, wer gerade tippt – dein eigenes Tippen wird standardmäßig **nicht** gesendet
- **Benachrichtigungen** bei Erwähnungen und Direktnachrichten – unter Android auch im
  Hintergrund, wenn du „Im Hintergrund verbunden bleiben“ einschaltest (ein Vordergrunddienst
  mit dauerhafter Mitteilung, ohne Google-Dienste; braucht mehr Akku)
- **Tor und Proxys**: den gesamten Verkehr deines Kontos über Tor oder einen anderen Proxy
  leiten – siehe [Tor und Proxys](#tor-und-proxys)
- **Anpassbar**: neun Designs oder eigene Farben, Farbverlauf oder eigenes Hintergrundbild,
  Schriftart (auch aus Datei), acht App-Icons oder ein eigenes, eigenes CSS – siehe
  [Anpassen](#anpassen)
- **17 Sprachen** – siehe [Sprachen](#sprachen)
- **Handy-Ansicht** mit Zurück-Geste; Kontextmenü per langem Drücken

## Sprachen

Rostfrei folgt der Sprache deines Systems. Ändern kannst du sie auf der Anmeldeseite und unter
**Einstellungen → Sprache**.

| | | | |
|---|---|---|---|
| English | Deutsch | Español | Français |
| Italiano | Português (Brasil) | Nederlands | Polski |
| Türkçe | Русский | Українська | Bahasa Indonesia |
| Tiếng Việt | 日本語 | 한국어 | 简体中文 |
| 繁體中文 | | | |

Die Übersetzungen sind mit Hilfe von KI entstanden und noch nicht alle von Muttersprachlern
geprüft. **Fehler gefunden oder fehlt deine Sprache?** Jede Sprache ist eine einzige, leicht
zu bearbeitende Datei – siehe [Rostfrei übersetzen](docs/TRANSLATING.md) (auf Englisch).
Programmierkenntnisse brauchst du dafür nicht.

## Datenschutz

- **Keine Telemetrie**: Rostfrei sendet keine Analyse- oder Tracking-Ereignisse
  (`/science` und Co. werden nie aufgerufen) und keine überflüssigen Geräteangaben. Auch die
  Analyse-Anfragen der Discord-Loginseite verwirft Rostfrei während der Web-Anmeldung. Danach
  weist es sich mit denselben Browser-Angaben aus, die die Loginseite schon an Discord geschickt
  hat (User-Agent, Betriebssystem, Browser-Version) – Discord beendet Sitzungen, die plötzlich
  von einem anderen Gerät zu kommen scheinen. Launch- und Heartbeat-IDs bleiben weg.
- **Keine Google-Dienste**, kein Firebase, keine Drittanbieter-Bibliotheken in der Oberfläche.
- **Nur Discord**: Der Rust-Kern spricht ausschließlich mit `discord.com` und Discords
  Gateway-Servern (`*.discord.gg`, andere Adressen werden abgelehnt). Die Oberfläche darf per
  Content-Security-Policy nur Bilder und Videos von Discords eigenen Servern laden
  (`cdn.discordapp.com`, `*.discordapp.net`). Bilder aus Link-Vorschauen kommen über Discords
  Proxy, nie direkt von fremden Seiten. Mit Tor oder Proxy lädt Rostfrei Bilder und Videos
  selbst (ebenfalls nur von diesen Servern), und die Oberfläche erreicht keinen Server mehr
  direkt. Die einzige weitere Adresse ist `check.torproject.org` – und nur, wenn du
  „Verbindung prüfen“ antippst.
- **Medien abschaltbar**: Mit „Medien automatisch laden: aus“ werden Bilder erst nach Antippen
  geladen; Avatare ohne Bild zeichnet Rostfrei lokal.
- **Links** öffnen im System-Browser; bei verschleierten Links (`[Text](Ziel)`) fragt
  Rostfrei vorher nach.
- **Unsichtbar-Modus** und „Tippen anzeigen“ sind einstellbar.
- **Token**: Er wird nur lokal gespeichert – unter Linux in
  `~/.local/share/dev.rostfrei.client/session.json` (Dateirechte `0600`), unter Android im
  privaten App-Speicher (von Backups und Gerätewechseln ausgenommen), unter Windows in
  `%APPDATA%\dev.rostfrei.client`. Er ist dort **nicht zusätzlich verschlüsselt**; nutze
  Festplattenverschlüsselung (bei GrapheneOS ohnehin aktiv). Bei der Web-Anmeldung meldet
  „Abmelden“ die Sitzung auch bei Discord ab.

## Tor und Proxys

Unter **Einstellungen → Privatsphäre → Tor & Proxy** leitet Rostfrei den gesamten Verkehr deines Kontos über
Tor oder einen anderen Proxy: Nachrichten, die Live-Verbindung, Bilder und Videos und die
Loginseite. Auch alle Hostnamen löst der Proxy auf, es geht also keine DNS-Anfrage an ihm
vorbei. Ist der Proxy nicht erreichbar, bleibt Rostfrei offline – es weicht nie auf eine direkte
Verbindung aus.

- **Tor** (Port 9050): der Tor-Dienst unter Linux (`sudo apt install tor`) oder Orbot unter
  Android
- **Tor Browser** (Port 9150): Rostfrei nutzt die Verbindung des Tor Browsers, solange er offen ist
- **Eigener Proxy**: SOCKS5 oder HTTP, z. B. `socks5://127.0.0.1:9050` oder
  `http://nutzer:passwort@host:8080`

**Verbindung prüfen** fragt über den Proxy bei `check.torproject.org` nach, ob dein Verkehr über
Tor ankommt. Dabei werden keine Kontodaten übertragen.

Unter **Android** ist Orbots VPN-Modus mit ausgewähltem Rostfrei am zuverlässigsten – wähle dann
in Rostfrei „Direkt“. Alternativ lässt du Orbot laufen und wählst „Tor“. Die Loginseite braucht
dann eine WebView, die Proxys unterstützt; sonst zeigt Rostfrei sie gar nicht erst an, statt den
Proxy zu umgehen (nutze dann Orbots VPN-Modus oder einen Token).

> [!WARNING]
> Tor verbirgt deine IP-Adresse, nicht dein Konto – Discord weiß weiterhin, wer du bist. Discord
> reagiert auf Tor oft mit Captchas, Telefon-Bestätigung oder sogar Kontosperren. Links öffnen
> in deinem normalen Browser außerhalb von Tor; Rostfrei warnt dich vorher.

## Bauen

Voraussetzungen für alle Plattformen: [Rust über rustup](https://rustup.rs), Git und die
Tauri-CLI.

```bash
git clone https://github.com/ynb-apt/rostfrei.git && cd rostfrei
```

```bash
cargo install tauri-cli --version "^2" --locked
```

### Linux (Debian/Ubuntu)

```bash
sudo apt install build-essential pkg-config libwebkit2gtk-4.1-dev libxdo-dev libayatana-appindicator3-dev librsvg2-dev
```

```bash
cargo tauri build --bundles deb
```

Das Paket liegt danach unter `target/release/bundle/deb/`. Installieren:

```bash
sudo apt install ./target/release/bundle/deb/Rostfrei_0.9.0_amd64.deb
```

Zum Entwickeln mit Neuladen: `cargo tauri dev`. Weitere Formate: `--bundles appimage,rpm`.

### Windows

Rust mit der MSVC-Toolchain installieren (der Installer von rustup.rs fragt danach). WebView2
ist auf Windows 10/11 bereits vorhanden. Dann in der Eingabeaufforderung:

```bash
cargo tauri build --bundles nsis
```

Der Installer liegt unter `target\release\bundle\nsis\`.

### Android (auch GrapheneOS)

Benötigt: Android-SDK mit NDK, JDK 17 oder neuer und die Android-Ziele für Rust.

```bash
rustup target add aarch64-linux-android x86_64-linux-android
```

```bash
export ANDROID_HOME="$HOME/Android/Sdk" NDK_HOME="$HOME/Android/Sdk/ndk/<version>"
```

```bash
cargo tauri android build --apk --target aarch64
```

Die APK liegt danach unter
`src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk`.
Ohne eigenen Signierschlüssel ist sie mit dem Debug-Schlüssel des Rechners signiert – zum
Ausprobieren in Ordnung; wie du deinen eigenen Schlüssel einrichtest, steht in
[`docs/android.de.md`](docs/android.de.md). Auf GrapheneOS kannst du die APK direkt installieren
oder über [Obtainium](https://obtainium.imranr.dev) aus den
[GitHub-Releases](https://github.com/ynb-apt/rostfrei/releases) aktuell halten –
ganz ohne Play Store.

### Nur die Oberfläche ansehen (ohne Discord)

Die Oberfläche läuft auch im normalen Browser – dann mit erfundenen Beispieldaten:

```bash
python3 -m http.server 5178 -d ui
```

Danach `http://localhost:5178` öffnen (`?login` zeigt den Anmeldebildschirm).

## Anpassen

Alles findest du unter **Einstellungen** (Regler-Symbol unten links). Änderungen wirken sofort
und bleiben nur auf deinem Gerät.

<p align="center">
  <img src="site/img/theme-forest-de.webp" alt="Rostfrei mit dem Design „Wald“ und Farbverlauf" width="640">
</p>

| Bereich | Möglichkeiten |
|---|---|
| **Design** | Rost, Hell, AMOLED, Wald, Mitternacht, Fjord, Lavendel, Sepia – oder „Eigenes“ aus Grund- und Textfarbe; dazu eine Akzentfarbe |
| **Hintergrund** | einfarbig, Farbverlauf (aus Design und Akzentfarbe) oder ein eigenes Bild; Aufhellen, Abdunkeln, Weichzeichnen und Deckkraft der Flächen einstellbar |
| **Schrift** | System, Serifen, Monospace, gut lesbar, abgerundet, eine installierte Schrift (Name eintippen) oder eine Schriftdatei (TTF, OTF, WOFF, WOFF2); Größe, Kompaktmodus, Avatar-Form |
| **App-Icon** | Rost, Wald, Ozean, Lavendel, Kirsche, Gold, Nacht, Hell; am PC auch ein eigenes Bild |
| **CSS** | eigenes CSS für alles Weitere ([Variablen und Beispiele](docs/anpassen.md)); „Design kopieren/einfügen“ teilt die Einstellungen als Text |
| **Sprache** | 17 Sprachen oder automatisch (folgt dem System) |

Hintergrundbild und Schriftdatei bleiben lokal gespeichert und werden nie hochgeladen. Wegen der
strengen Sicherheitsrichtlinie lädt eigenes CSS nichts aus dem Internet (`@import`, `url(https://…)`).

**Wie das App-Icon wechselt:**

- **Linux:** sofort am Fenster. Beim installierten Paket legt Rostfrei zusätzlich eine eigene
  Starter-Datei in `~/.local/share/applications` an, damit Anwendungsmenü und Taskleiste das neue
  Icon zeigen (KDE und GNOME übernehmen es meist nach einem Neustart von Rostfrei). Zurück auf
  „Rost“ entfernt diese Datei wieder.
- **Windows:** Fenster und Taskleiste, solange Rostfrei läuft. Startmenü und angeheftete
  Verknüpfungen behalten das Icon aus der Installation.
- **Android:** Das Icon im App-Menü wechselt, sobald du Rostfrei verlässt (ohne Neustart der App).
  Verknüpfungen mit dem alten Icon verschwinden dabei vom Startbildschirm – einfach neu
  hinziehen. Ein eigenes Bild legt Rostfrei als zusätzliche Verknüpfung auf dem Startbildschirm an.

### Icons für eigene Builds ändern

Die Icon-Varianten erzeugt [`tools/icon-variants.py`](tools/icon-variants.py) aus wenigen
Farbwerten: SVGs für die Oberfläche, PNGs für den Desktop und adaptive Icons (mit
Themed-Icon-Ebene) für Android. Farben in der Liste `VARIANTS` ändern, dann:

```bash
python3 tools/icon-variants.py
```

Das Paket-Icon (`src-tauri/icons`, z. B. für das Startmenü unter Windows) kommt aus
`assets/icon.png`. Nach `cargo tauri icon assets/icon.png` die dabei erzeugten Android-Dateien
wieder entfernen und das Skript erneut ausführen, damit die adaptiven Icons erhalten bleiben:

```bash
git checkout -- src-tauri/gen/android
rm -r src-tauri/gen/android/app/src/main/res/mipmap-*dpi src-tauri/gen/android/app/src/main/res/values/ic_launcher_background.xml
python3 tools/icon-variants.py
```

## Anmeldung per Token

Falls du die Web-Anmeldung nicht nutzen möchtest:

1. Am PC im Browser `discord.com/app` öffnen und anmelden.
2. Entwicklerwerkzeuge öffnen (F12) → „Netzwerk“.
3. Seite neu laden, eine Anfrage an `api/v9/…` auswählen.
4. Unter „Request Headers“ den Wert von `Authorization` kopieren und in Rostfrei einfügen.

Der Token ist so mächtig wie dein Passwort – gib ihn niemals weiter. Ein von Hand
eingefügter Token wird beim Abmelden nur lokal gelöscht (die Browser-Sitzung bleibt gültig).

## Noch nicht enthalten

- Sprach- und Videoanrufen beitreten, Bildschirmübertragung (wer in einem Sprachkanal ist,
  siehst du)
- Push-Benachrichtigungen ohne dauerhafte Verbindung (z. B. UnifiedPush)
- Einladungslinks zu Gruppenchats und Freundschafts-Einladungslinks annehmen
- Emoji-Suche in deiner Sprache (sie nutzt die englischen Namen)
- Erweiterte Server-Einstellungen (Rollen und Berechtigungen, Emojis, AutoMod,
  Audit-Log); App-Aktivitäten (Webseiten innerhalb von Discord) und Käufe in Apps

## Aufbau

```
crates/rostfrei-core   Discord-Protokoll: REST, Gateway (zlib-stream), Zustand, Rechte
src-tauri              App-Hülle: Befehle, Ereignisse, Anmeldung, Speicher
ui                     Oberfläche (HTML/CSS/JavaScript-Module, kein Build-Schritt)
ui/locales             Übersetzungen (eine JSON-Datei pro Sprache)
ui/js/dev/mock.js      Beispieldaten für die Browser-Vorschau
site                   Website (GitHub Pages)
assets                 Quell-Icon
tools/icon-variants.py App-Icon-Varianten (SVG, PNG, Android)
tools/i18n-check.mjs   Prüft die Übersetzungen
tools/gen-emoji.mjs    Erzeugt die Emoji-Liste aus Unicodes emoji-test.txt
ui/licenses            Lizenzen enthaltener Daten Dritter
```

Tests: `cargo test --workspace` und `node tools/i18n-check.mjs`

## Lizenz

[GPL-3.0-or-later](LICENSE): Du darfst Rostfrei nutzen, verändern und weitergeben – veränderte
Fassungen müssen ebenfalls unter der GPL quelloffen bleiben.

Die Emoji-Liste (`ui/js/emoji-data.js`) ist aus der Datei `emoji-test.txt` des Unicode
Consortium erzeugt und steht unter der
[Unicode License V3](ui/licenses/UNICODE-LICENSE-V3.txt).
