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

<p align="center"><em>Ansicht mit Beispieldaten aus der [Browser-Demo](https://ynb-apt.github.io/rostfrei/demo/?lang=de).</em></p>

> [!IMPORTANT]
> Rostfrei ist ein inoffizieller Client und nicht mit Discord Inc. verbunden. Discords
> Nutzungsbedingungen erlauben keine Drittanbieter-Clients. Sperren sind selten, aber möglich.
> Die Nutzung erfolgt auf eigenes Risiko.

## Herunterladen

Fertige Versionen erscheinen unter [Releases](https://github.com/ynb-apt/rostfrei/releases).
Zwischenstände baut GitHub Actions bei jedem Push für Linux, Windows und Android
([Actions](https://github.com/ynb-apt/rostfrei/actions) → Lauf → „Artifacts“; der Download
dort erfordert ein GitHub-Konto). Oder du baust Rostfrei selbst, siehe unten.

Linux: Das `.deb`-Paket ist für Debian 12, Ubuntu 22.04 und neuere Versionen, das AppImage für
andere Distributionen ab 2024 (glibc 2.39).

Android: Wie du prüfst, ob eine APK echt ist, steht in der
[Android-Anleitung](docs/android.de.md#fertige-apk).

Wer Rust hat, kann Rostfrei auch von Cargo bauen lassen, über
[crates.io](https://crates.io/crates/rostfrei-discord-client). Unter Linux brauchst du dafür zuerst
die [Bibliotheken zum Bauen](#linux-debianubuntu).

```bash
cargo install rostfrei-discord-client
```

Danach startest du es mit `rostfrei`; einen Eintrag im Startmenü gibt es so nicht. Die Pakete
`rostfrei` und `rostfrei-core` gehören zu einem anderen Projekt.

## Funktionen

### Schreiben und lesen

- Nachrichten **lesen, senden, beantworten, bearbeiten und löschen**; beim Antworten wählst du, ob die
  andere Person benachrichtigt wird, mit `@silent` sendest du lautlos, Link-Vorschauen lassen sich
  entfernen; zu langen Text kannst du als Datei senden
- **Sprachnachrichten**: aufnehmen, erst anhören, dann senden – und auf Wunsch schneller abspielen
- **Dateien anhängen** per Knopf, Einfügen (Strg+V) oder Drag & Drop: je bis 20 MB oder so viel, wie
  dein Konto oder der Server erlaubt (bis 1 GB). Als **Spoiler** markieren und Bildern eine
  **Beschreibung** (Alt-Text) geben
- **Bilder, Videos und Musik** direkt in Rostfrei: Betrachter mit Zoom, Player mit wählbarer
  Geschwindigkeit, Dateien in den Downloads **speichern**
- **Discord-Markdown** mit farbigem Code, Zitaten, Spoilern, Überschriften, Listen, Zeitstempeln,
  Erwähnungen und Server-Emojis; Strg+B, Strg+I und Strg+U beim Schreiben; **Rechtschreibprüfung**
- **Reaktionen** mit Emoji-Auswahl (Suche, zuletzt benutzt, Server-Emojis, Hautfarben) und Liste,
  **wer reagiert hat**; **Sticker**; Nachrichten an bis zu fünf Stellen **weiterleiten**
- **Umfragen**: erstellen, abstimmen, Stimme zurückziehen, Ergebnisse ansehen
- **Suche** in einem Kanal, einer Unterhaltung oder dem ganzen Server – mit Filtern für Personen,
  Kanal, Datum und Inhalt – und direkt zum Treffer springen
- **Posteingang**: alle Erwähnungen, alle ungelesenen Kanäle und die Nachrichten, die du dir
  **gemerkt** hast, auf Wunsch mit Erinnerung
- **Threads und Foren**: öffnen, folgen, starten, bearbeiten und schließen; Forenbeiträge mit Tags,
  Suche und Sortierung; **Ankündigungskanälen folgen** und eigene Ankündigungen veröffentlichen
- **Apps und Bots**: Slash-Befehle mit Vorschlägen der App, Knöpfe, Auswahlmenüs, Formulare,
  Nachrichtenbefehle und Antworten, die nur du siehst
- **Vorschläge beim Tippen** für `@` Mitglieder, `#` Kanäle, `:` Emojis und `/` Befehle
- **Entwürfe**: Angefangene Nachrichten bleiben in jedem Kanal stehen, auch nach einem Neustart

### Eigene Extras

- **Übersetzen**, ohne dass der Text dein Gerät verlässt: 58 Sprachen, mit den Modellen aus Firefox. Das
  Sprachpaket (je nach Sprache 14 bis 37 MB) lädt Rostfrei einmal, nachdem du zugestimmt hast
- **Erinnern**: „in einer Stunde“, „morgen“ oder wann du willst – an jede Nachricht und auch ohne Nitro.
  Auf dem Handy klappt das sogar, wenn Rostfrei geschlossen ist; am Rechner meldet es Verpasstes beim
  nächsten Start
- **Fotos und Videos säubern**: Vor dem Senden entfernt Rostfrei Standort, Zeitpunkt und Kameradaten. Bild
  und Ton bleiben unverändert
- **Links säubern**: Beim Senden und Öffnen fällt weg, was nur verrät, wer einen Link geteilt hat, etwa
  `?si=…` bei YouTube
- **Favoriten**: Wichtige Kanäle und Unterhaltungen stehen ganz oben
- Unter Android: Bilder, Dateien und Links aus anderen Apps **in einen Chat teilen** und eine **App-Sperre**
  mit Fingerabdruck, Gesicht oder PIN

Säubern lässt sich in den Einstellungen abschalten, die App-Sperre dort einschalten.

### Anrufe

<p align="center">
  <img src="site/img/call-de.webp" alt="Ein Anruf in Rostfrei mit übertragenem Bildschirm" width="640">
</p>

- **Sprachkanäle, Bühnen und Anrufe** in Direktnachrichten und Gruppen – eingehende Anrufe klingeln
- **Kamera** und **Bildschirmübertragung**, auf Wunsch mit Ton (unter Linux von einem Programm deiner
  Wahl, unter Windows vom ganzen System); Übertragungen anderer ansehen, auch im Vollbild
- **Ende-zu-Ende-verschlüsselt** mit Discords DAVE-Protokoll; per Codevergleich lässt es sich
  prüfen. Nur Bühnen nicht: Dort bietet Discord das nicht an
- **Klarer Ton**: Rauschunterdrückung, Echounterdrückung und automatische Lautstärke laufen
  vollständig auf deinem Gerät
- **Wie du es magst**: Lautstärke für jede Person, Push-to-Talk (auf Wunsch in jedem Fenster),
  Mikrofontest, Geräteauswahl, Soundboard
- Unter **Android** läuft der Anruf weiter, wenn du die App verlässt; zwischen Hörer, Lautsprecher und
  Kopfhörern kannst du wechseln
- **Moderation** im Anruf: stummschalten, Ton ausschalten, verschieben, trennen, auf Bühnen zum
  Sprechen einladen

Anrufe brauchen eine direkte Verbindung und gehen deshalb nicht über
[Tor oder einen Proxy](#tor-und-proxys). Den Bildschirm eines Android-Handys kannst du nicht
übertragen: Androids WebView bietet das nicht an.

### Leute und Server

- **Server** mit Kategorien und Berechtigungen, **Ordnern**, Events, den Fragen zur Begrüßung („Kanäle &
  Rollen“) und **Serverregeln**; per Einladungslink beitreten oder einen **eigenen Server erstellen**,
  auch aus einer Vorlage
- **Direktnachrichten**, **Gruppenchats** (Name, Bild, Mitglieder) und **Nachrichtenanfragen** (möglicher
  Spam ist markiert)
- **Freunde**: sehen, wer online ist und was gerade gespielt oder gehört wird; Anfragen, Spitznamen,
  Einladungslinks; Leute **ignorieren** oder **blockieren**
- **Profile** mit Info, Rollen, verknüpften Konten, gemeinsamen Freunden und Servern – und einer
  privaten **Notiz**
- **Mitgliederliste** nach Rollen und Online-Status
- **Dein Status** mit **Status-Text**, der sich auf Wunsch nach einer Weile von selbst löscht; nach zehn
  Minuten ohne Eingabe automatisch „Abwesend“ (abschaltbar)
- Nachrichten, Profile, Server und Events an Discord **melden**

### Einen Server verwalten

Mit den passenden Rechten geht alles Wichtige ohne die offizielle App:

- **Servereinstellungen**: Name, Icon, Sicherheit, Verifizierungsstufe, Community-Funktionen, Vorlage,
  Eigentum – und Server löschen
- **Rollen und Rechte**, auch für einzelne Kanäle und Personen; **Kanäle** anlegen, sortieren und
  duplizieren
- **Mitglieder**: rauswerfen, bannen, Timeout, Spitznamen, Rollen, Inaktive entfernen; Bannliste mit
  Suche
- **Emojis, Sticker und Sounds**, **AutoMod**, **Audit-Log**, **Events**, **Einladungen**, **Webhooks** und
  verbundene Bots

### Dein Konto

- **Benutzername, Passwort und E-Mail** ändern, dazu dein Profil und deinen Spitznamen auf jedem Server
- **Zwei-Faktor-Authentifizierung** mit QR-Code und Backup-Codes; sehen, wo dein Konto **angemeldet** ist,
  und andere Geräte abmelden
- Wer dir schreiben und Freundschaftsanfragen schicken darf, was Discord mit deinen Daten machen darf
- **Mehrere Konten**: wechseln, ohne dich neu anzumelden
- Konto deaktivieren oder löschen

### Im Alltag

- **Benachrichtigungen** mit Bild und Vorschau; dort direkt antworten oder als gelesen markieren (Android
  und KDE). Unter Android auch im Hintergrund, wenn du „Im Hintergrund verbunden bleiben“ einschaltest
  (ein Vordergrunddienst mit dauerhafter Mitteilung, ohne Google-Dienste; braucht mehr Akku)
- **Benachrichtigungen einstellen** für Server, Kanäle und Direktnachrichten: für eine Weile oder bis auf
  Weiteres stummschalten; alle Nachrichten, nur @Erwähnungen oder nichts
- **Im Hintergrund** unter Linux und Windows: Symbol in der Leiste neben der Uhr, Start mit dem Computer
- **Schnellwechsler** (Strg+K) und [Tastenkürzel](#tastenkürzel) für fast alles
- **Ungelesen-Markierungen**, eine Linie **„Neue Nachrichten“** dort, wo du aufgehört hast, als gelesen und
  als ungelesen markieren
- **Tor und Proxys**: den gesamten Verkehr deines Kontos über Tor oder einen anderen Proxy leiten – siehe
  [Tor und Proxys](#tor-und-proxys)
- **Anpassbar**: 28 Designs, darunter Catppuccin, Dracula, Nord, Gruvbox und Tokyo Night, Hell und Dunkel
  passend zum System, eigene Designs zum Teilen als Datei, Farbverlauf oder eigenes Hintergrundbild,
  Schriftart (auch aus Datei), acht App-Icons oder ein eigenes, eigenes CSS – siehe [Anpassen](#anpassen)
- **17 Sprachen** – siehe [Sprachen](#sprachen)
- **Handy-Ansicht** mit Zurück-Geste; Kontextmenü per langem Drücken
- **Anmeldung** über die echte Discord-Loginseite in einem abgeschotteten Fenster (Captcha, Zwei-Faktor
  und Passkeys funktionieren wie gewohnt) oder per Token

### Tastenkürzel

| | |
|---|---|
| **Strg+K** | zu einem Server, Kanal oder einer Person springen |
| **Alt+↑ / ↓**, mit **Umschalt** | voriger oder nächster Kanal, ungelesener Kanal |
| **Strg+Alt+↑ / ↓** | voriger oder nächster Server |
| **Esc**, mit **Umschalt** | Kanal oder Server als gelesen markieren |
| **Strg+F**, **Strg+P**, **Strg+E** | Suche, angeheftete Nachrichten, Emojis |
| **Strg+Umschalt+M**, **Strg+Umschalt+D** | stummschalten, Ton aus |

**Strg+/** zeigt alle.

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
- **Nur Discord**: Der Rust-Kern spricht nur mit `discord.com`, Discords Gateway-Servern
  (`*.discord.gg`) und bei Anrufen mit den Sprachservern (`*.discord.media`); andere Adressen werden
  abgelehnt. Die Oberfläche darf per Content-Security-Policy nur Bilder und Videos von Discords
  eigenen Servern laden (`cdn.discordapp.com`, `*.discordapp.net`). Bilder aus Link-Vorschauen
  kommen über Discords Proxy, nie direkt von fremden Seiten. Mit Tor oder Proxy lädt Rostfrei Bilder
  und Videos selbst (ebenfalls nur von diesen Servern), und die Oberfläche erreicht keinen Server
  mehr direkt. Es gibt vier Ausnahmen:
  - **Sehr große Dateien** nimmt Discord über einen Google-Speicherserver an. Rostfrei nutzt ihn nur,
    wenn `discord.com` eine Datei nicht direkt annimmt, und schickt dorthin weder Token noch Namen.
  - `api.github.com`, nur wenn du Rostfrei **nach neuen Versionen sehen** lässt (standardmäßig aus).
  - `github.com` und GitHubs Dateiserver, nur wenn du dem Download eines **Sprachpakets** zum Übersetzen
    zustimmst. GitHub sieht dann deine IP-Adresse und das Sprachpaket, aber weder Text noch Konto.
    Mit Tor oder Proxy läuft auch dieser Download darüber.
  - `check.torproject.org`, nur wenn du „Verbindung prüfen“ antippst.
- **Anrufe** gehen direkt zu Discords Sprachservern, nie zu den anderen Teilnehmern – die sehen deine
  IP-Adresse nicht. Tonverarbeitung und die Vorschau von Kamera und Mikrofon bleiben auf deinem Gerät.
- **Medien abschaltbar**: Mit „Medien automatisch laden: aus“ werden Bilder erst nach Antippen
  geladen; Avatare ohne Bild zeichnet Rostfrei lokal.
- **Fotos, Videos und Links** säubert Rostfrei vor dem Senden auf deinem Gerät (siehe
  [Eigene Extras](#eigene-extras)). Dateien, die es nicht lesen kann, schickt es unverändert.
- **Links** öffnen im System-Browser; bei verschleierten Links (`[Text](Ziel)`) fragt
  Rostfrei vorher nach.
- **Übersetzen** rechnet auf deinem Gerät und nur, wenn du es bei einer Nachricht auswählst.
- **Entwürfe** und – wenn Discord sie ohne Nitro nicht annimmt – **gemerkte Nachrichten** speichert
  Rostfrei nur auf diesem Gerät. Beim Abmelden löscht es sie.
- **Unsichtbar-Modus** und „Tippen anzeigen“ sind einstellbar.
- **Token**: Er wird nur lokal gespeichert – unter Linux in
  `~/.local/share/dev.rostfrei.client/session.json` (weitere Konten: `accounts.json`; Dateirechte
  `0600`), unter Android im
  privaten App-Speicher (von Backups und Gerätewechseln ausgenommen), unter Windows in
  `%APPDATA%\dev.rostfrei.client`. Bei der Web-Anmeldung meldet „Abmelden“ die Sitzung auch bei
  Discord ab.
- **Verschlüsselter Login** (ab Version 1.2): In diesen Dateien steht der Token verschlüsselt. Den
  Schlüssel dazu verwahrt dein System: unter Linux der Schlüsselbund (KWallet oder GNOME Keyring), unter
  Windows dein Benutzerkonto (DPAPI), unter Android der Keystore.
  - Das schützt deinen Login in kopierten Dateien und in Backups. Wer auch deinen Schlüsselbund kopiert,
    braucht noch dessen Passwort. Es schützt **nicht** vor Programmen, die unter deinem Benutzerkonto
    laufen, solange der Schlüsselbund offen ist.
  - Gibt es unter Linux keinen Schlüsselbund oder ist er gesperrt, bleibt der Token unverschlüsselt. Was
    davon gilt, steht unter **Einstellungen → Privatsphäre → Login verschlüsselt speichern**; dort
    schaltest du es auch ein und aus. Öffnet sich dein Schlüsselbund nicht von selbst, wenn du dich am
    Rechner anmeldest, fragt er bei jedem Start von Rostfrei nach seinem Passwort.
  - Bis Version 1.1 war der Token unverschlüsselt. Er kann deshalb noch in alten Backups oder gelöschten
    Bereichen deiner Festplatte stehen. Hast du dich über die Discord-Seite angemeldet, melde dich einmal
    ab und wieder an: Dann ist der alte Token wertlos.

## Tor und Proxys

Unter **Einstellungen → Privatsphäre → Tor & Proxy** leitet Rostfrei den gesamten Verkehr deines Kontos über
Tor oder einen anderen Proxy: Nachrichten, die Live-Verbindung, Bilder und Videos und die
Loginseite. Auch alle Hostnamen löst der Proxy auf, es geht also keine DNS-Anfrage an ihm
vorbei. Ist der Proxy nicht erreichbar, bleibt Rostfrei offline – es weicht nie auf eine direkte
Verbindung aus. **Anrufe** gehen nicht über einen Proxy, weil Discords Sprachserver nur direkte
Verbindungen annehmen: Rostfrei tritt dann gar nicht erst bei, statt deinen Proxy zu umgehen.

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
sudo apt install ./target/release/bundle/deb/Rostfrei_1.2.0_amd64.deb
```

Zum Entwickeln mit Neuladen: `cargo tauri dev`. Weitere Formate: `--bundles appimage,rpm`. Ein
AppImage nimmt zusätzlich mit, was es für Ton und Video braucht; siehe die Schritte für das
AppImage in [build.yml](.github/workflows/build.yml).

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
  <img src="site/img/theme-mocha-de.webp" alt="Rostfrei mit dem Design „Catppuccin Mocha“" width="640">
</p>

| Bereich | Möglichkeiten |
|---|---|
| **Design** | Rost, Hell, AMOLED, Wald, Mitternacht, Fjord, Lavendel, Sepia und die bekannten Farbwelten Catppuccin, Dracula, Nord, Gruvbox, Tokyo Night, Rosé Pine, Everforest, Solarized und One Dark/Light; ein festes Design oder ein helles und ein dunkles, die zusammen mit deinem System wechseln; dazu eine Akzentfarbe |
| **Meine Designs** | eigene aus Grund- und Textfarbe erstellen, als Datei speichern oder kopieren, die von anderen importieren ([so geht’s](docs/anpassen.md#eigene-designs)) |
| **Hintergrund** | einfarbig, Farbverlauf (aus Design und Akzentfarbe) oder ein eigenes Bild; Aufhellen, Abdunkeln, Weichzeichnen und Deckkraft der Flächen einstellbar |
| **Schrift** | System, Serifen, Monospace, gut lesbar, abgerundet, eine installierte Schrift (Name eintippen) oder eine Schriftdatei (TTF, OTF, WOFF, WOFF2); Größe, Kompaktmodus, Avatar-Form |
| **App-Icon** | Rost, Wald, Ozean, Lavendel, Kirsche, Gold, Nacht, Hell; am PC auch ein eigenes Bild |
| **CSS** | eigenes CSS für alles Weitere ([Variablen und Beispiele](docs/anpassen.md#eigenes-css)) |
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

## Nicht enthalten

- Push-Benachrichtigungen ohne dauerhafte Verbindung (z. B. UnifiedPush) – die gibt es bei Discord nur
  für die eigene App, über Google und Apple
- Aktivitäten (Webseiten innerhalb von Discord), Käufe, Nitro, Quests und die Server-Entdeckung
- Eine GIF-Suche: Sie läuft über einen Drittanbieter
- Den Bildschirm eines Android-Handys übertragen
- AV1- und HEVC-Videos im AppImage; das `.deb`-Paket spielt alles, was dein System abspielen kann
- Emoji-Suche in deiner Sprache (sie nutzt die englischen Namen)
- Verknüpfte Konten hinzufügen, die Telefonnummer ändern und Bestätigungen per Sicherheitsschlüssel
  außerhalb der Loginseite

Etwas geht nicht so wie in der offiziellen App? Dann
[mach gern ein Issue auf](https://github.com/ynb-apt/rostfrei/issues).

## Aufbau

```
crates/rostfrei-core   Discord-Protokoll: REST, Gateway (zlib-stream), Zustand, Rechte
crates/rostfrei-voice  Anrufe: Sprachserver, Verschlüsselung (DAVE), Opus, Tongeräte, Rauschunterdrückung
crates/rostfrei-vault  Verschlüsselt den gespeicherten Login; den Schlüssel verwahrt das System
src-tauri              App-Hülle: Befehle, Ereignisse, Anmeldung, Speicher
ui                     Oberfläche (HTML/CSS/JavaScript-Module, kein Build-Schritt)
ui/locales             Übersetzungen (eine JSON-Datei pro Sprache)
ui/js/dev/mock.js      Beispieldaten für die Browser-Vorschau
site                   Website (GitHub Pages)
assets                 Quell-Icon
tools/icon-variants.py App-Icon-Varianten (SVG, PNG, Android)
tools/i18n-check.mjs   Prüft die Übersetzungen
tools/gen-emoji.mjs    Erzeugt die Emoji-Liste aus Unicodes emoji-test.txt
tools/translation-packs.mjs  Stellt die Sprachpakete zum Übersetzen zusammen
tools/h264             H.264-Decoder für das AppImage (GStreamer-Plugin um OpenH264)
tools/licenses.mjs     Erzeugt die Liste aller Bausteine mit Urhebern und Lizenzen
tools/crates-io.mjs    Stellt die Pakete für crates.io zusammen
tools/appimage-notices.mjs  Legt dem AppImage die Hinweise zu den enthaltenen Ubuntu-Bibliotheken bei
ui/licenses            Die erzeugte Liste
```

Tests: `cargo test --workspace`, `node --test tools/clean.test.mjs`, `node tools/i18n-check.mjs` und
`node tools/licenses.mjs check`

## Lizenz

[GPL-3.0-or-later](LICENSE): Du darfst Rostfrei nutzen, verändern und weitergeben – veränderte
Fassungen müssen ebenfalls unter der GPL quelloffen bleiben.

Rostfrei baut auf der Arbeit vieler Menschen auf. [Diese Liste](ui/licenses/THIRD-PARTY.txt) nennt jeden
Baustein mit Urhebern und Lizenztext. Auch die App zeigt sie, sogar ohne Internet: **Einstellungen →
App → Bausteine und Lizenzen**. Neben mehreren Hundert Rust-Crates umfasst sie die Emoji-Liste des
Unicode Consortium (Unicode License V3), die Landesflaggen aus Twemoji unter Windows (CC-BY 4.0), die
veröffentlichten Farben bekannter Farbwelten (MIT), OpenH264 von Cisco im AppImage (BSD-2-Clause)
und die [Sprachmodelle von Firefox](https://github.com/mozilla/translations) zum Übersetzen (MPL-2.0).
Die Modelle liegen unverändert in einem
[eigenen Release](https://github.com/ynb-apt/rostfrei/releases/tag/translations-1).

Das AppImage bringt Bibliotheken aus Ubuntu mit. Deren Hinweise liegen darin unter `usr/share/doc`, und
`usr/share/doc/rostfrei/SOURCES.txt` nennt zu jeder die Adresse ihres Quellcodes;
`--appimage-extract` packt alles aus.

Nach einer Änderung an `Cargo.lock` erzeugt `node tools/licenses.mjs` die Liste neu. Was kein Crate
ist, steht in [`tools/licenses/components.txt`](tools/licenses/components.txt).
