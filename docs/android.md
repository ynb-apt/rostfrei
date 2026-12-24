# Building and installing Rostfrei for Android

**English** · [Deutsch](android.de.md)

Rostfrei does not need Google services on Android. The app uses the system WebView
(on GrapheneOS: the Vanadium WebView) and talks directly to Discord.

## Ready-made APK

Since version 0.3.0, every [release](https://github.com/ynb-apt/rostfrei/releases) contains a
signed APK for Android 8 and newer (`Rostfrei_<version>_arm64.apk`). With
[Obtainium](https://obtainium.imranr.dev) and the repository address
`https://github.com/ynb-apt/rostfrei` you also get updates automatically.

Official APKs are always signed with the same certificate. To check that an APK really comes from
this project, use for example AppVerifier with the package name and fingerprint:

```
dev.rostfrei.client
82:32:96:E9:E7:9B:3A:E8:C2:AE:76:31:3E:6B:13:7E:AC:B8:7F:B8:C4:C0:FB:D2:02:EC:CD:2D:84:C8:1D:6A
```

Or on a computer with the Android SDK (`apksigner` is in `build-tools`):

```bash
apksigner verify --print-certs Rostfrei_1.1.0_arm64.apk
```

The line `Signer #1 certificate SHA-256 digest` must show
`823296e9e79b3ae8c2ae76313e6b137eacb87fb8c4c0fbd202eccd2d84c81d6a`. If the fingerprint is different, do not install the APK.

The rest of this guide is about building Rostfrei yourself. A self-built APK is signed with your
own key, so Android only updates it with APKs that you signed yourself – switching between your
own build and the official APK means uninstalling first.

## 1. Requirements

- Android SDK with the **NDK** (e.g. via Android Studio or `sdkmanager "ndk;28.2.13676358"`)
- **JDK 17 or newer**
- Rust targets:

```bash
rustup target add aarch64-linux-android x86_64-linux-android
```

- Environment variables (adjust the paths):

```bash
export ANDROID_HOME="$HOME/Android/Sdk" NDK_HOME="$HOME/Android/Sdk/ndk/28.2.13676358"
```

## 2. Create a signing key (once)

Android only installs signed apps. Updates must always be signed with the **same** key – so
keep it safe (for example, back it up in your password manager).

```bash
keytool -genkey -v -keystore ~/rostfrei-release.jks -keyalg RSA -keysize 4096 -validity 10000 -alias rostfrei
```

Then create the file `src-tauri/gen/android/keystore.properties` (it is excluded from commits
by `.gitignore`):

```properties
storeFile=/home/YOURNAME/rostfrei-release.jks
password=YOUR_PASSWORD
keyAlias=rostfrei
```

Without this file, the APK is signed with this computer's **debug key**
(`~/.android/debug.keystore`). That is fine for trying it out. But if you switch to your own key
later, Android will not accept the update: uninstall Rostfrei once, install it again and sign in
again. So it is best to create the key right away.

## 3. Build

```bash
cargo tauri android build --apk --target aarch64
```

The finished APK is in
`src-tauri/gen/android/app/build/outputs/apk/universal/release/`.

To test in the emulator (x86_64):

```bash
cargo tauri android dev
```

## 4. Install

- **With a cable:** enable USB debugging, then

  ```bash
  adb install -r src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk
  ```

- **Without a cable:** copy the APK to your phone and open it with the file manager
  (allow “Install unknown apps” for the file manager).
- **With automatic updates:** publish releases on GitHub (the CI workflow creates drafts for
  `v*` tags) and add the repository address in [Obtainium](https://obtainium.imranr.dev).

## 5. Signing in CI (optional)

For signed APKs from GitHub Actions, create three repository secrets:

| Secret | Content |
| --- | --- |
| `ANDROID_KEYSTORE` | the keystore as Base64 (`base64 -w0 ~/rostfrei-release.jks`) |
| `ANDROID_KEYSTORE_PASSWORD` | the password |
| `ANDROID_KEY_ALIAS` | the alias, e.g. `rostfrei` |

## Notes

- **Notifications** arrive while Rostfrei is open. Android freezes background apps after a short
  time – for notifications in the background, turn on **Settings → Notifications → Stay
  connected in the background**. Rostfrei then keeps its connection open with a foreground
  service, without Google services. Android shows a permanent notification for this (you can
  hide it in the system settings of the “Background connection” category), and it uses more
  battery. Swiping Rostfrei away from the recent apps ends the connection.
- The **back gesture** first closes menus and the open chat; on the start view it sends
  Rostfrei to the background without closing the app.
- You can **reply to messages in the notification** or mark them as read, as long as Rostfrei is
  running.
- **Permissions**: Rostfrei asks for **Notifications**, for the **Microphone** when you join a call or
  record a voice message, and for the **Camera** when you turn it on – never before. If you say no,
  everything else keeps working: without the microphone you can still listen. It also declares
  Internet, vibration (for incoming calls), sound settings (earpiece, speaker, headphones) and, for
  calls and the optional background connection, a foreground service and keeping the processor
  awake. For reminders it sets an **alarm** of the system, and for the app lock it asks for your
  **fingerprint, face or PIN**; Android takes care of both, and Rostfrei only learns whether it worked.
- **When the phone boots**, Rostfrei only starts for a moment if there are open reminders, to set their
  alarms again. It doesn't connect to Discord then.
- **Reminders** for messages also arrive while Rostfrei is closed.
- **App lock**: Under **Settings → Privacy** you choose whether Rostfrei locks right away or after 1, 5 or
  15 minutes in the background. Your phone needs a screen lock for this. Only the display is locked:
  calls and notifications go on. If notifications shouldn't reveal anything either, turn off the
  message text under **Settings → Notifications**. With the app lock, the overview of recent apps
  doesn't show the content either; up to Android 12, this also means that you can't take screenshots of
  Rostfrei.
- **Sharing to Rostfrei**: Tap “Share” in another app and choose Rostfrei. You pick the chat, the text and
  files are put into the message box, and nothing is sent until you send it there. Up to ten files work
  at a time.
- **Calls** go on while you use other apps. The notification shows the call; mute or hang up there.
  Sharing your screen isn't possible, because Android's WebView doesn't offer it. Calls ring only
  while Rostfrei is connected – in the background therefore only with “Stay connected in the
  background”.
- Sign-in data and settings are **excluded from backups and device transfers** – so the token
  does not leave the device through Seedvault either. After a restore, simply sign in again. From
  version 1.2, the token is also encrypted, and only the Android Keystore of your phone can unlock it.
- Signing in briefly opens the real Discord page inside the app; at the top right there is
  “✕ Back to Rostfrei” in case you want to cancel.
- **Saved files** end up in the phone's “Download” folder.
- **Several accounts**: Rostfrei is connected to one account at a time; you only get notifications for
  that one.
- **Tor**: The most reliable way is [Orbot](https://orbot.app)'s VPN mode with Rostfrei selected
  (then choose “Direct” in Rostfrei). Alternatively, keep Orbot running and choose “Tor” under
  **Settings → Privacy → Tor & proxy** – see [Tor and proxies](../README.md#tor-and-proxies).
  In versions 0.4.0 to 0.9.0, signing in through Tor and the background connection did not work in the
  ready-made APK; this is fixed in version 1.0.0.
