# Rostfrei für Android bauen und installieren

[English](android.md) · **Deutsch**

Rostfrei braucht unter Android keine Google-Dienste. Die App nutzt die System-WebView
(unter GrapheneOS: Vanadium-WebView) und spricht direkt mit Discord.

## Fertige APK

Seit Version 0.3.0 enthält jeder [Release](https://github.com/ynb-apt/rostfrei/releases) eine
signierte APK für Android 8 und neuer (`Rostfrei_<Version>_arm64.apk`). Mit
[Obtainium](https://obtainium.imranr.dev) und der Repo-Adresse
`https://github.com/ynb-apt/rostfrei` bekommst du Updates auch automatisch.

Offizielle APKs sind immer mit demselben Zertifikat signiert. Ob eine APK wirklich von diesem
Projekt stammt, prüfst du zum Beispiel mit AppVerifier anhand von Paketname und Fingerabdruck:

```
dev.rostfrei.client
82:32:96:E9:E7:9B:3A:E8:C2:AE:76:31:3E:6B:13:7E:AC:B8:7F:B8:C4:C0:FB:D2:02:EC:CD:2D:84:C8:1D:6A
```

Oder am Computer mit dem Android-SDK (`apksigner` liegt in `build-tools`):

```bash
apksigner verify --print-certs Rostfrei_1.1.0_arm64.apk
```

In der Zeile `Signer #1 certificate SHA-256 digest` muss
`823296e9e79b3ae8c2ae76313e6b137eacb87fb8c4c0fbd202eccd2d84c81d6a` stehen. Weicht der Fingerabdruck ab, installiere die APK nicht.

Der Rest dieser Anleitung ist zum Selberbauen. Eine selbst gebaute APK ist mit deinem eigenen
Schlüssel signiert. Android aktualisiert sie deshalb nur mit APKs, die du selbst signiert hast –
wer zwischen eigenem Build und offizieller APK wechselt, muss vorher deinstallieren.

## 1. Voraussetzungen

- Android-SDK mit **NDK** (z. B. über Android Studio oder `sdkmanager "ndk;28.2.13676358"`)
- **JDK 17 oder neuer**
- Rust-Ziele:

```bash
rustup target add aarch64-linux-android x86_64-linux-android
```

- Umgebungsvariablen (Pfade anpassen):

```bash
export ANDROID_HOME="$HOME/Android/Sdk" NDK_HOME="$HOME/Android/Sdk/ndk/28.2.13676358"
```

## 2. Signierschlüssel anlegen (einmalig)

Android installiert nur signierte Apps. Updates müssen immer mit **demselben** Schlüssel
signiert sein – bewahre ihn also sicher auf (z. B. im Passwort-Manager sichern).

```bash
keytool -genkey -v -keystore ~/rostfrei-release.jks -keyalg RSA -keysize 4096 -validity 10000 -alias rostfrei
```

Dann die Datei `src-tauri/gen/android/keystore.properties` anlegen (sie ist per `.gitignore`
vom Einchecken ausgeschlossen):

```properties
storeFile=/home/DEINNAME/rostfrei-release.jks
password=DEIN_PASSWORT
keyAlias=rostfrei
```

Ohne diese Datei wird die APK mit dem **Debug-Schlüssel** dieses Rechners signiert
(`~/.android/debug.keystore`). Das reicht zum Ausprobieren. Wechselst du später auf deinen
eigenen Schlüssel, nimmt Android das Update aber nicht an: Rostfrei einmal deinstallieren,
neu installieren und neu anmelden. Lege den Schlüssel deshalb am besten gleich an.

## 3. Bauen

```bash
cargo tauri android build --apk --target aarch64
```

Die fertige APK liegt unter
`src-tauri/gen/android/app/build/outputs/apk/universal/release/`.

Zum Testen im Emulator (x86_64):

```bash
cargo tauri android dev
```

## 4. Installieren

- **Per Kabel:** USB-Debugging aktivieren, dann

  ```bash
  adb install -r src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk
  ```

- **Ohne Kabel:** APK aufs Handy kopieren und mit dem Dateimanager öffnen
  („Installation aus unbekannten Quellen“ für den Dateimanager erlauben).
- **Mit automatischen Updates:** Releases auf GitHub veröffentlichen (der CI-Workflow erzeugt
  Entwürfe für Tags `v*`) und in [Obtainium](https://obtainium.imranr.dev) die
  Repository-Adresse eintragen.

## 5. CI-Signierung (optional)

Für signierte APKs aus GitHub Actions drei Repository-Secrets anlegen:

| Secret | Inhalt |
| --- | --- |
| `ANDROID_KEYSTORE` | Keystore als Base64 (`base64 -w0 ~/rostfrei-release.jks`) |
| `ANDROID_KEYSTORE_PASSWORD` | Passwort |
| `ANDROID_KEY_ALIAS` | Alias, z. B. `rostfrei` |

## Hinweise

- **Benachrichtigungen** kommen, solange Rostfrei geöffnet ist. Android friert Apps im
  Hintergrund nach kurzer Zeit ein – für Benachrichtigungen im Hintergrund schaltest du
  **Einstellungen → Mitteilungen → Im Hintergrund verbunden bleiben** ein. Rostfrei hält die
  Verbindung dann mit einem Vordergrunddienst offen, ohne Google-Dienste. Android zeigt dafür
  eine dauerhafte Mitteilung (in den Systemeinstellungen kannst du die Kategorie
  „Hintergrundverbindung“ ausblenden), und es braucht mehr Akku. Wischst du Rostfrei aus den
  letzten Apps weg, endet die Verbindung.
- Die **Zurück-Geste** schließt zuerst Menüs und den geöffneten Chat; auf der Startansicht
  schickt sie Rostfrei in den Hintergrund, ohne die App zu beenden.
- **In der Mitteilung** kannst du direkt antworten oder Nachrichten als gelesen markieren, solange
  Rostfrei läuft.
- **Berechtigungen**: Rostfrei fragt nach **Benachrichtigungen**, nach dem **Mikrofon**, wenn du einem
  Anruf beitrittst oder eine Sprachnachricht aufnimmst, und nach der **Kamera**, wenn du sie
  einschaltest – nie vorher. Lehnst du ab, geht alles andere weiter: Ohne Mikrofon kannst du
  trotzdem zuhören. Außerdem nutzt es Internet, Vibration (bei eingehenden Anrufen), die
  Toneinstellungen (Hörer, Lautsprecher, Kopfhörer) und für Anrufe und die freiwillige
  Hintergrundverbindung einen Vordergrunddienst und das Wachhalten des Prozessors. Für Erinnerungen
  stellt es einen **Wecker** des Systems und für die App-Sperre fragt es **Fingerabdruck, Gesicht oder
  PIN** ab; beides erledigt Android, Rostfrei erfährt nur, ob es geklappt hat.
- **Beim Hochfahren** startet Rostfrei nur kurz, wenn noch Erinnerungen offen sind, um deren Wecker neu
  zu stellen. Es verbindet sich dabei nicht mit Discord.
- **Erinnerungen** an Nachrichten kommen auch, wenn Rostfrei geschlossen ist.
- **App-Sperre**: Unter **Einstellungen → Privatsphäre** legst du fest, ob Rostfrei sofort oder erst nach
  1, 5 oder 15 Minuten im Hintergrund sperrt. Dafür muss im Telefon eine Bildschirmsperre eingerichtet
  sein. Gesperrt ist nur die Anzeige: Anrufe und Mitteilungen laufen weiter. Sollen auch die
  Mitteilungen nichts verraten, schalte unter **Einstellungen → Mitteilungen** den Nachrichtentext aus.
  Mit App-Sperre zeigt auch die App-Übersicht den Inhalt nicht; bis Android 12 sind dadurch keine
  Bildschirmfotos von Rostfrei möglich.
- **An Rostfrei teilen**: Tippe in einer anderen App auf „Teilen“ und wähle Rostfrei. Du suchst dir den Chat
  aus, Text und Dateien landen im Eingabefeld, und gesendet wird erst, wenn du es dort tust. Höchstens
  zehn Dateien gehen auf einmal.
- **Anrufe** laufen weiter, während du andere Apps nutzt. Die Mitteilung zeigt den Anruf; dort kannst
  du dich stummschalten oder auflegen. Den Bildschirm übertragen geht nicht, weil Androids WebView das
  nicht anbietet. Klingeln kann es nur, solange Rostfrei verbunden ist – im Hintergrund also nur mit
  „Im Hintergrund verbunden bleiben“.
- Anmeldedaten und Einstellungen sind von **Backups und Gerätewechseln ausgenommen** – der
  Token verlässt das Gerät so auch nicht über Seedvault. Nach einer Wiederherstellung einfach
  neu anmelden. Ab Version 1.2 ist der Token außerdem verschlüsselt, und nur der Android-Keystore deines
  Handys kann ihn entsperren.
- Der Anmeldevorgang öffnet die echte Discord-Seite kurz in der App; oben rechts gibt es
  „✕ Zurück zu Rostfrei“, falls du abbrechen möchtest.
- **Gespeicherte Dateien** landen im Ordner „Download“ des Telefons.
- **Mehrere Konten**: Verbunden ist immer ein Konto; Mitteilungen bekommst du nur für dieses.
- **Tor**: Am zuverlässigsten ist der VPN-Modus von [Orbot](https://orbot.app) mit
  ausgewähltem Rostfrei (in Rostfrei dann „Direkt“ wählen). Alternativ lässt du Orbot laufen
  und wählst unter **Einstellungen → Privatsphäre → Tor & Proxy** „Tor“ – siehe
  [Tor und Proxys](../README.de.md#tor-und-proxys).
  In den Versionen 0.4.0 bis 0.9.0 gingen die Anmeldung über Tor und die Hintergrundverbindung in der
  fertigen APK nicht; ab Version 1.0.0 ist das behoben.
