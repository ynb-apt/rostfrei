# Rostfrei

Ein schneller, datensparsamer Discord-Client in Rust – für **Linux, Windows und Android**
(auch GrapheneOS ohne Google-Dienste).

Rostfrei besteht aus einem Rust-Kern (Discord-Protokoll, Verbindung, Zustand) und einer
schlanken Oberfläche ohne Frameworks, die in [Tauri 2](https://tauri.app) läuft. Statt eines
mitgelieferten Chromium (wie beim offiziellen Client) nutzt Rostfrei die WebView des
Systems – das macht die App klein und den Start schnell.

<p>
  <img src="docs/screenshots/desktop.png" alt="Rostfrei am Desktop" width="640">
  <img src="docs/screenshots/handy.png" alt="Rostfrei auf dem Handy" width="180">
</p>

*Ansicht mit Beispieldaten aus der Browser-Vorschau.*

> **Wichtig:** Rostfrei ist ein inoffizieller Client und nicht mit Discord Inc. verbunden.
> Discords Nutzungsbedingungen erlauben keine Drittanbieter-Clients. Sperren sind selten,
> aber möglich. Die Nutzung erfolgt auf eigenes Risiko.

## Herunterladen

Fertige Versionen erscheinen unter [Releases](https://github.com/ynb-apt/rostfrei/releases).
Zwischenstände baut GitHub Actions bei jedem Push für Linux, Windows und Android
([Actions](https://github.com/ynb-apt/rostfrei/actions) → Lauf → „Artifacts“; der Download
dort erfordert ein GitHub-Konto). Oder du baust Rostfrei selbst, siehe unten.

## Was schon geht

- **Anmeldung** über die echte Discord-Loginseite in einem abgeschotteten Fenster
  (Captcha, Zwei-Faktor und Passkeys funktionieren wie gewohnt) oder per Token
- **Server** mit Kategorien und Berechtigungen, **Direktnachrichten** und Gruppen
- Nachrichten **lesen, senden, antworten, bearbeiten, löschen**
- **Dateien anhängen** (zusammen bis 10 MB) – per Knopf, Einfügen (Strg+V) oder Drag & Drop
- **Discord-Markdown**: fett, kursiv, unterstrichen, durchgestrichen, Code, Codeblöcke,
  Zitate, Spoiler, Überschriften, Listen, Zeitstempel, Erwähnungen, Server-Emojis
- **Reaktionen**, Antworten, weitergeleitete Nachrichten, Link-Vorschauen, Sticker,
  Umfragen (nur ansehen)
- **Ungelesen-Markierungen** und Erwähnungszähler; Stummschaltungen werden beachtet
- Anzeige, wer gerade tippt – dein eigenes Tippen wird standardmäßig **nicht** gesendet
- **Benachrichtigungen** bei Erwähnungen und Direktnachrichten
- **Anpassbar**: dunkles, helles und AMOLED-Design, Akzentfarbe, Schriftgröße, Kompaktmodus,
  eigenes App-Icon (siehe unten)
- **Handy-Ansicht** mit Zurück-Geste; Kontextmenü per langem Drücken

## Datenschutz

- **Keine Telemetrie**: Rostfrei sendet keine Analyse- oder Tracking-Ereignisse
  (`/science` und Co. werden nie aufgerufen) und keine überflüssigen Geräteangaben. Auch die
  Analyse-Anfragen der Discord-Loginseite verwirft Rostfrei während der Web-Anmeldung.
- **Keine Google-Dienste**, kein Firebase, keine Drittanbieter-Bibliotheken in der Oberfläche.
- **Nur Discord**: Der Rust-Kern spricht ausschließlich mit `discord.com` und Discords
  Gateway-Servern (`*.discord.gg`, andere Adressen werden abgelehnt). Die Oberfläche darf per Content-Security-Policy nur Bilder und Videos
  von Discords eigenen Servern laden (`cdn.discordapp.com`, `*.discordapp.net`). Bilder aus
  Link-Vorschauen kommen über Discords Proxy, nie direkt von fremden Seiten.
- **Medien abschaltbar**: Mit „Medien automatisch laden: aus“ werden Bilder erst nach Antippen
  geladen; Avatare ohne Bild zeichnet Rostfrei lokal.
- **Links** öffnen im System-Browser; bei verschleierten Links (`[Text](Ziel)`) fragt
  Rostfrei vorher nach.
- **Unsichtbar-Modus** und „Tippen anzeigen“ sind einstellbar.
- **Token**: Er wird nur lokal gespeichert – unter Linux in
  `~/.local/share/dev.rostfrei.client/session.json` (Dateirechte `0600`), unter Android im
  privaten App-Speicher (von Backups und Gerätewechseln ausgenommen), unter Windows in `%APPDATA%\dev.rostfrei.client`. Er ist dort
  **nicht zusätzlich verschlüsselt**; nutze Festplattenverschlüsselung (bei GrapheneOS
  ohnehin aktiv). Bei der Web-Anmeldung meldet „Abmelden“ die Sitzung auch bei Discord ab.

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
sudo apt install ./target/release/bundle/deb/Rostfrei_0.1.0_amd64.deb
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
[`docs/android.md`](docs/android.md). Auf GrapheneOS kannst du die APK direkt installieren
oder über [Obtainium](https://obtainium.imranr.dev) aus den
[GitHub-Releases](https://github.com/ynb-apt/rostfrei/releases) aktuell halten –
ganz ohne Play Store.

### Nur die Oberfläche ansehen (ohne Discord)

Die Oberfläche läuft auch im normalen Browser – dann mit erfundenen Beispieldaten:

```bash
python3 -m http.server 5178 -d ui
```

Danach `http://localhost:5178` öffnen (`?login` zeigt den Anmeldebildschirm).

## Eigenes Icon

1. Ein quadratisches PNG (mindestens 1024 × 1024 Pixel) als `assets/icon.png` ablegen.
2. Alle Icon-Größen (inklusive Android und Windows) neu erzeugen:

   ```bash
   cargo tauri icon assets/icon.png
   ```

3. Optional das Logo in der App ersetzen: `ui/img/logo.svg`.
4. Neu bauen.

Farben lassen sich ohne Neubau in den Einstellungen ändern; für tiefere Anpassungen ist
`ui/css/app.css` übersichtlich nach Bereichen gegliedert.

## Anmeldung per Token

Falls du die Web-Anmeldung nicht nutzen möchtest:

1. Am PC im Browser `discord.com/app` öffnen und anmelden.
2. Entwicklerwerkzeuge öffnen (F12) → „Netzwerk“.
3. Seite neu laden, eine Anfrage an `api/v9/…` auswählen.
4. Unter „Request Headers“ den Wert von `Authorization` kopieren und in Rostfrei einfügen.

Der Token ist so mächtig wie dein Passwort – gib ihn niemals weiter. Ein von Hand
eingefügter Token wird beim Abmelden nur lokal gelöscht (die Browser-Sitzung bleibt gültig).

## Noch nicht enthalten

- Sprach- und Videochat, Bildschirmübertragung
- Push-Benachrichtigungen im Hintergrund unter Android: Benachrichtigungen kommen nur,
  solange Rostfrei geöffnet ist, denn Android friert Apps im Hintergrund nach kurzer Zeit ein.
  Geplant ist eine Lösung ohne Google, z. B. ein Vordergrunddienst oder UnifiedPush.
- Mitgliederliste, Profile, Threads und Foren, Suche
- Emoji-Auswahl für Server-Emojis (Reaktionen: Schnellauswahl oder Emoji eintippen)
- Abstimmen in Umfragen, Slash-Befehle, Freundschaftsanfragen, Server-Einstellungen

## Aufbau

```
crates/rostfrei-core   Discord-Protokoll: REST, Gateway (zlib-stream), Zustand, Rechte
src-tauri              App-Hülle: Befehle, Ereignisse, Anmeldung, Speicher
ui                     Oberfläche (HTML/CSS/JavaScript-Module, kein Build-Schritt)
ui/js/dev/mock.js      Beispieldaten für die Browser-Vorschau
assets                 Quell-Icon
```

Tests: `cargo test --workspace`

## Lizenz

[GPL-3.0-or-later](LICENSE): Du darfst Rostfrei nutzen, verändern und weitergeben – veränderte
Fassungen müssen ebenfalls unter der GPL quelloffen bleiben.
