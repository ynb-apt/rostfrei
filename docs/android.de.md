# Rostfrei für Android bauen und installieren

[English](android.md) · **Deutsch**

Rostfrei braucht unter Android keine Google-Dienste. Die App nutzt die System-WebView
(unter GrapheneOS: Vanadium-WebView) und spricht direkt mit Discord.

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

- **Benachrichtigungen** kommen nur, solange Rostfrei geöffnet ist. Android friert Apps im
  Hintergrund nach kurzer Zeit ein; für zuverlässige Benachrichtigungen ohne Google ist eine
  Lösung über einen Vordergrunddienst oder UnifiedPush geplant.
- Die **Zurück-Geste** schließt zuerst Menüs und den geöffneten Chat; auf der Startansicht
  schickt sie Rostfrei in den Hintergrund, ohne die App zu beenden.
- Rostfrei fordert nur zwei Berechtigungen an: **Internet** und **Benachrichtigungen**. Es
  startet nicht von selbst beim Hochfahren.
- Anmeldedaten und Einstellungen sind von **Backups und Gerätewechseln ausgenommen** – der
  Token verlässt das Gerät so auch nicht über Seedvault. Nach einer Wiederherstellung einfach
  neu anmelden.
- Der Anmeldevorgang öffnet die echte Discord-Seite kurz in der App; oben rechts gibt es
  „✕ Zurück zu Rostfrei“, falls du abbrechen möchtest.
