<div align="center">

<img src="assets/icon.svg" alt="" width="96">

# Rostfrei

**A fast, privacy-friendly Discord client written in Rust**<br>
for Linux, Windows and Android – including GrapheneOS without Google services.

**English** · [Deutsch](README.de.md)

[Website](https://ynb-apt.github.io/rostfrei/) ·
[Download](https://github.com/ynb-apt/rostfrei/releases) ·
[Help translate](docs/TRANSLATING.md)

[![Build](https://github.com/ynb-apt/rostfrei/actions/workflows/build.yml/badge.svg)](https://github.com/ynb-apt/rostfrei/actions/workflows/build.yml)

</div>

Rostfrei consists of a Rust core (Discord protocol, connection, state) and a lean interface
without frameworks that runs in [Tauri 2](https://tauri.app). Instead of shipping its own
Chromium (like the official client), Rostfrei uses the system's WebView – which keeps the app
small and makes it start fast.

<p align="center">
  <img src="site/img/desktop-en.webp" alt="Rostfrei on the desktop" width="640">
  <img src="site/img/phone-en.webp" alt="Rostfrei on a phone" width="180">
</p>

<p align="center"><em>Shown with sample data from the [browser demo](https://ynb-apt.github.io/rostfrei/demo/).</em></p>

> [!IMPORTANT]
> Rostfrei is an unofficial client and is not affiliated with Discord Inc. Discord's Terms of
> Service do not allow third-party clients. Bans are rare, but possible. Use at your own risk.

## Download

Releases are published under [Releases](https://github.com/ynb-apt/rostfrei/releases).
GitHub Actions builds every push for Linux, Windows and Android
([Actions](https://github.com/ynb-apt/rostfrei/actions) → run → “Artifacts”; downloading
there requires a GitHub account). Or build Rostfrei yourself, see below.

Linux: the `.deb` package is for Debian 12, Ubuntu 22.04 and newer versions, the AppImage for
other distributions from 2024 or later (glibc 2.39).

Android: how to check that an APK is genuine is explained in
[the Android guide](docs/android.md#ready-made-apk).

If you have Rust, you can also let Cargo build Rostfrei from
[crates.io](https://crates.io/crates/rostfrei-discord-client). On Linux, install the
[libraries for building](#linux-debianubuntu) first.

```bash
cargo install rostfrei-discord-client
```

Start it with `rostfrei`; there is no menu entry. The crates `rostfrei` and `rostfrei-core` belong to
a different project.

## Features

### Writing and reading

- **Read, send, reply to, edit and delete** messages; choose whether a reply notifies the other
  person, send silently with `@silent`, remove link previews; text that is too long can go out
  as a file
- **Voice messages**: record, listen first, then send – and play them faster if you like
- **Attach files** with the button, by pasting (Ctrl+V) or by drag and drop: up to 20 MB each, or as
  much as your account or the server allows (up to 1 GB). Mark them as **spoiler** and give images
  a **description** (alt text)
- **Images, videos and music** right in Rostfrei: a viewer with zoom, a player with speed control,
  **save** files to Downloads
- **Discord Markdown** with code highlighting, quotes, spoilers, headings, lists, timestamps,
  mentions and server emojis; Ctrl+B, Ctrl+I and Ctrl+U while writing; **spell check**
- **Reactions** with an emoji picker (search, recently used, server emojis, skin tones) and a list of
  **who reacted**; **stickers**; **forward** messages to up to five places
- **Polls**: create them, vote, take your vote back, see the results
- **Search** a channel, a conversation or a whole server – with filters for people, channel, date and
  what a message contains – and jump straight to a result
- **Inbox**: all your mentions, all unread channels and the messages you **saved** for later, with a
  reminder if you like
- **Threads and forums**: open, follow, start, edit and close them; forum posts with tags, search and
  sorting; **follow announcement channels** and publish your own announcements
- **Apps and bots**: slash commands with suggestions from the app, buttons, select menus, forms,
  message commands and replies only you can see
- **Suggestions while typing** for `@` members, `#` channels, `:` emojis and `/` commands
- **Drafts**: messages you started stay in every channel, even after a restart

### Rostfrei's own extras

- **Translate** without the text leaving your device: 58 languages, with the models from Firefox.
  Rostfrei downloads the language pack (14 to 37 MB, depending on the language) once, after you agree
- **Reminders**: “in an hour”, “tomorrow” or whenever you like – for any message, and without Nitro.
  On your phone they even work while Rostfrei is closed; on your computer, it tells you about missed
  ones at the next start
- **Clean photos and videos**: before sending, Rostfrei removes the location, time and camera details.
  Picture and sound stay unchanged
- **Clean links**: when sending and opening them, Rostfrei drops the parts that only reveal who shared a
  link, such as `?si=…` on YouTube
- **Favorites**: important channels and conversations at the very top
- On Android: **share** pictures, files and links from other apps **into a chat**, and an **app lock** with
  your fingerprint, face or PIN

You can turn the cleaning off in the settings, and the app lock on.

### Calls

<p align="center">
  <img src="site/img/call-en.webp" alt="A call in Rostfrei with a shared screen" width="640">
</p>

- **Voice channels, stages and calls** in direct messages and groups – with ringing for incoming calls
- **Camera** and **screen sharing**, on request with sound (on Linux of a program you choose, on Windows
  of the whole system); watch other people's streams, in full screen too
- **End-to-end encrypted** with Discord's DAVE protocol; you can compare a code to verify it.
  Only stages aren't: Discord doesn't offer it there
- **Clear sound**: noise suppression, echo cancellation and automatic volume run entirely on your device
- **Your way**: a volume for each person, push-to-talk (on request in every window), microphone test,
  device selection, soundboard
- On **Android** the call goes on when you leave the app; switch between earpiece, speaker and headphones
- **Moderation** in calls: mute, deafen, move, disconnect, invite to speak on stages

Calls need a direct connection, so they don't work through [Tor or a proxy](#tor-and-proxies).
Sharing the screen of an Android phone isn't possible: Android's WebView doesn't offer it.

### People and servers

- **Servers** with categories and permissions, **folders**, events, the welcome questions
  (“Channels & roles”) and **server rules**; join with an invite link or **create your own server**,
  also from a template
- **Direct messages**, **group chats** (name, picture, members) and **message requests** (likely spam
  is marked)
- **Friends**: see who is online and what they are playing or listening to; requests, nicknames,
  invite links; **ignore** or **block** people
- **Profiles** with bio, roles, linked accounts, mutual friends and servers – and a private **note**
- **Member list** by role and online status
- **Your status** with a **status text** that clears itself after a while if you like; “Idle” by itself
  after ten minutes without any input (can be turned off)
- **Report** messages, profiles, servers and events to Discord

### Running a server

With the right permissions you can do everything important without the official app:

- **Server settings**: name, icon, safety, verification level, community features, template,
  ownership – and delete the server
- **Roles and permissions**, also for single channels and people; create, sort and duplicate **channels**
- **Members**: kick, ban, timeout, nicknames, roles, remove inactive people; the ban list with search
- **Emojis, stickers and sounds**, **AutoMod**, **audit log**, **events**, **invites**, **webhooks**
  and connected bots

### Your account

- Change your **username, password and email**, your profile and your nickname on each server
- **Two-factor authentication** with a QR code and backup codes; see where your account is **signed in**
  and sign other devices out
- Who may write to you and send friend requests, what Discord may do with your data
- **Several accounts**: switch without signing in again
- Disable or delete the account

### Every day

- **Notifications** with picture and preview; reply or mark as read right there (Android and KDE). On
  Android also in the background if you turn on “Stay connected in the background” (a foreground
  service with a permanent notification, no Google services; it uses more battery)
- **Notification settings** for servers, channels and direct messages: mute for a while or until you
  turn it back on; all messages, only @mentions or nothing
- **In the background** on Linux and Windows: icon in the system tray, start with the computer
- **Quick switcher** (Ctrl+K) and [keyboard shortcuts](#keyboard-shortcuts) for almost everything
- **Unread markers**, a **“New messages” line** where you stopped reading, mark as read and unread
- **Tor and proxies**: send all of your account's traffic through Tor or another proxy – see
  [Tor and proxies](#tor-and-proxies)
- **Customizable**: 28 themes including Catppuccin, Dracula, Nord, Gruvbox and Tokyo Night, light and
  dark to match your system, your own themes to share as a file, a gradient or your own background
  image, any font (even from a file), eight app icons or your own, custom CSS – see
  [Customizing](#customizing)
- **17 languages** – see [Languages](#languages)
- **Phone layout** with back gesture; context menu with a long press
- **Sign in** through the real Discord login page in an isolated window (captcha, two-factor
  authentication and passkeys work as usual) or with a token

### Keyboard shortcuts

| | |
|---|---|
| **Ctrl+K** | jump to a server, channel or person |
| **Alt+↑ / ↓**, with **Shift** | previous or next channel, unread channel |
| **Ctrl+Alt+↑ / ↓** | previous or next server |
| **Esc**, with **Shift** | mark the channel or the server as read |
| **Ctrl+F**, **Ctrl+P**, **Ctrl+E** | search, pinned messages, emojis |
| **Ctrl+Shift+M**, **Ctrl+Shift+D** | mute, deafen |

**Ctrl+/** shows all of them.

## Languages

Rostfrei follows the language of your system. You can change it on the sign-in screen and under
**Settings → Language**.

| | | | |
|---|---|---|---|
| English | Deutsch | Español | Français |
| Italiano | Português (Brasil) | Nederlands | Polski |
| Türkçe | Русский | Українська | Bahasa Indonesia |
| Tiếng Việt | 日本語 | 한국어 | 简体中文 |
| 繁體中文 | | | |

The translations were created with the help of AI and have not all been checked by native
speakers yet. **Found a mistake or missing your language?** Every language is a single,
easy-to-edit file – see [Translating Rostfrei](docs/TRANSLATING.md). No programming needed.

## Privacy

- **No telemetry**: Rostfrei sends no analytics or tracking events (`/science` and the like are
  never called) and no unnecessary device information. During the web sign-in, Rostfrei also
  drops the analytics requests of the Discord login page. Afterwards it identifies itself with
  the same browser details the login page already sent to Discord (user agent, operating
  system, browser version) – Discord ends sessions that suddenly seem to come from another
  device. Launch and heartbeat IDs are left out.
- **No Google services**, no Firebase, no third-party libraries in the interface.
- **Only Discord**: The Rust core only talks to `discord.com`, Discord's gateway servers
  (`*.discord.gg`) and, during calls, its voice servers (`*.discord.media`); other addresses are
  refused. Via Content Security Policy, the interface may only load images and videos from Discord's
  own servers (`cdn.discordapp.com`, `*.discordapp.net`). Images in link previews come through
  Discord's proxy, never directly from third-party sites. With Tor or a proxy, Rostfrei loads images
  and videos itself (only from these servers), and the interface cannot reach any server directly.
  There are four exceptions:
  - Discord takes in **very large files** through a Google storage server. Rostfrei only uses it when
    `discord.com` doesn't accept a file directly, and it sends neither your token nor your name there.
  - `api.github.com`, only if you let Rostfrei **look for new versions** (off by default).
  - `github.com` and GitHub's file server, only when you agree to download a **language pack** for
    translating. GitHub then sees your IP address and the language pack, but neither text nor account.
    With Tor or a proxy, this download goes through it as well.
  - `check.torproject.org`, only when you press “Check connection”.
- **Calls** go directly to Discord's voice servers, never to the other participants – they don't see
  your IP address. Sound processing and the preview of camera and microphone stay on your device.
- **Media can be turned off**: With “Load media automatically: off”, images only load when you
  tap them; avatars without a picture are drawn locally.
- **Photos, videos and links** are cleaned on your device before sending (see
  [Rostfrei's own extras](#rostfreis-own-extras)). Files that Rostfrei can't read are sent unchanged.
- **Links** open in the system browser; for disguised links (`[text](target)`) Rostfrei asks first.
- **Translating** happens on your device, and only when you choose it for a message.
- **Drafts** and – if Discord doesn't accept them without Nitro – **saved messages** are only stored on
  this device. Signing out deletes them.
- **Invisible mode** and “Show when I'm typing” are configurable.
- **Token**: It is only stored locally – on Linux in
  `~/.local/share/dev.rostfrei.client/session.json` (more accounts: `accounts.json`; file mode
  `0600`), on Android in the
  private app storage (excluded from backups and device transfers), on Windows in
  `%APPDATA%\dev.rostfrei.client`. After a web sign-in, “Sign out” also ends the session at Discord.
- **Encrypted login** (from version 1.2): In these files, the token is encrypted. Your system keeps the
  key: the keyring on Linux (KWallet or GNOME Keyring), your user account on Windows (DPAPI), the
  Keystore on Android.
  - This protects your login in copied files and in backups. If someone copies your keyring as well, the
    keyring's password has to hold. It does **not** protect against programs that run under your user
    account while the keyring is open.
  - On Linux without a keyring, or while it is locked, the token stays unencrypted. **Settings →
    Privacy → Encrypt saved login** tells you which of the two applies; you can also switch it on and
    off there. If your keyring doesn't open by itself when you log in to your computer, it asks for its
    password whenever Rostfrei starts.
  - Up to version 1.1 the token was not encrypted, so it may still be in old backups or in deleted parts
    of your drive. If you signed in on the Discord page, sign out and in again once: the old token then
    stops working.

## Tor and proxies

Under **Settings → Privacy → Tor & proxy**, Rostfrei sends all traffic of your account through Tor or
another proxy: messages, the live connection, images and videos, and the sign-in page. The proxy
also resolves all host names, so no DNS request goes past it. If the proxy is not reachable,
Rostfrei stays offline – it never falls back to a direct connection. **Calls** don't work through a
proxy, because Discord's voice servers only accept direct connections: Rostfrei then refuses to join
instead of bypassing your proxy.

- **Tor** (port 9050): the Tor service on Linux (`sudo apt install tor`) or Orbot on Android
- **Tor Browser** (port 9150): Rostfrei uses Tor Browser's connection while it is open
- **Custom proxy**: SOCKS5 or HTTP, e.g. `socks5://127.0.0.1:9050` or
  `http://user:password@host:8080`

**Check connection** asks `check.torproject.org` through the proxy whether your traffic arrives
via Tor. No account data is sent.

On **Android**, Orbot's VPN mode with Rostfrei selected is the most reliable option – then
choose “Direct” in Rostfrei. Alternatively, keep Orbot running and choose “Tor”. The sign-in page
then needs a WebView that supports proxies; if it doesn't, Rostfrei refuses to show it rather
than bypass the proxy (use Orbot's VPN mode or a token instead).

> [!WARNING]
> Tor hides your IP address, not your account – Discord still knows who you are. Discord often
> answers Tor with captchas, phone verification or even account locks. Links open in your
> normal browser outside of Tor; Rostfrei warns you before it opens one.

## Building

Requirements for all platforms: [Rust via rustup](https://rustup.rs), Git and the Tauri CLI.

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

The package is then in `target/release/bundle/deb/`. To install it:

```bash
sudo apt install ./target/release/bundle/deb/Rostfrei_1.2.0_amd64.deb
```

For development with reloading: `cargo tauri dev`. Other formats: `--bundles appimage,rpm`. An
AppImage also takes along what it needs for sound and video; see the AppImage steps in
[build.yml](.github/workflows/build.yml).

### Windows

Install Rust with the MSVC toolchain (the rustup.rs installer asks for it). WebView2 is already
included in Windows 10/11. Then, in a command prompt:

```bash
cargo tauri build --bundles nsis
```

The installer is in `target\release\bundle\nsis\`.

### Android (including GrapheneOS)

Requires: the Android SDK with NDK, JDK 17 or newer and the Android targets for Rust.

```bash
rustup target add aarch64-linux-android x86_64-linux-android
```

```bash
export ANDROID_HOME="$HOME/Android/Sdk" NDK_HOME="$HOME/Android/Sdk/ndk/<version>"
```

```bash
cargo tauri android build --apk --target aarch64
```

The APK is then at
`src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk`.
Without your own signing key it is signed with your computer's debug key – fine for trying it
out; how to set up your own key is described in [`docs/android.md`](docs/android.md). On
GrapheneOS you can install the APK directly or keep it up to date from the
[GitHub releases](https://github.com/ynb-apt/rostfrei/releases) with
[Obtainium](https://obtainium.imranr.dev) – no Play Store needed.

### Just look at the interface (without Discord)

The interface also runs in a normal browser – then with made-up sample data:

```bash
python3 -m http.server 5178 -d ui
```

Then open `http://localhost:5178` (`?login` shows the sign-in screen).

## Customizing

Everything is under **Settings** (slider icon at the bottom left). Changes apply immediately and
stay on your device.

<p align="center">
  <img src="site/img/theme-mocha-en.webp" alt="Rostfrei with the “Catppuccin Mocha” theme" width="640">
</p>

| Area | Options |
|---|---|
| **Theme** | Rust, Light, AMOLED, Forest, Midnight, Fjord, Lavender, Sepia and the well-known color schemes Catppuccin, Dracula, Nord, Gruvbox, Tokyo Night, Rosé Pine, Everforest, Solarized and One Dark/Light; one fixed theme, or a light and a dark one that switch along with your system; plus an accent color |
| **My themes** | create your own from a base and a text color, save them as a file or copy them, import those of others ([how it works](docs/customizing.md#your-own-themes)) |
| **Background** | solid, gradient (from theme and accent color) or your own image; lighten, darken, blur and panel opacity are adjustable |
| **Font** | system, serif, monospace, easy to read, rounded, an installed font (type its name) or a font file (TTF, OTF, WOFF, WOFF2); size, compact mode, avatar shape |
| **App icon** | Rust, Forest, Ocean, Lavender, Cherry, Gold, Night, Light; on desktop also your own image |
| **CSS** | custom CSS for everything else ([variables and examples](docs/customizing.md#custom-css)) |
| **Language** | 17 languages or automatic (follows the system) |

The background image and the font file are stored locally and never uploaded. Because of the
strict security policy, custom CSS cannot load anything from the internet (`@import`,
`url(https://…)`).

**How the app icon changes:**

- **Linux:** immediately on the window. With the installed package, Rostfrei also creates its own
  launcher file in `~/.local/share/applications` so that the application menu and taskbar show
  the new icon (KDE and GNOME usually pick it up after restarting Rostfrei). Switching back to
  “Rust” removes that file again.
- **Windows:** window and taskbar, as long as Rostfrei is running. The Start menu and pinned
  shortcuts keep the icon from the installation.
- **Android:** The icon in the app drawer changes as soon as you leave Rostfrei (without
  restarting the app). Shortcuts with the old icon disappear from the home screen in the
  process – just drag it there again. Your own image is added as an extra home screen shortcut.

### Changing the icons for your own builds

[`tools/icon-variants.py`](tools/icon-variants.py) generates the icon variants from a few color
values: SVGs for the interface, PNGs for the desktop and adaptive icons (with a themed icon
layer) for Android. Change the colors in the `VARIANTS` list, then:

```bash
python3 tools/icon-variants.py
```

The package icon (`src-tauri/icons`, e.g. for the Start menu on Windows) comes from
`assets/icon.png`. After `cargo tauri icon assets/icon.png`, remove the Android files it
generates and run the script again so that the adaptive icons are kept:

```bash
git checkout -- src-tauri/gen/android
rm -r src-tauri/gen/android/app/src/main/res/mipmap-*dpi src-tauri/gen/android/app/src/main/res/values/ic_launcher_background.xml
python3 tools/icon-variants.py
```

## Signing in with a token

If you don't want to use the web sign-in:

1. Open `discord.com/app` in a browser on your computer and sign in.
2. Open the developer tools (F12) → “Network”.
3. Reload the page and select a request to `api/v9/…`.
4. Under “Request Headers”, copy the value of `Authorization` and paste it into Rostfrei.

The token is as powerful as your password – never share it. A token pasted by hand is only
deleted locally when you sign out (the browser session stays valid).

## Not included

- Push notifications without a permanent connection (e.g. UnifiedPush) – Discord only offers them to
  its own app, through Google and Apple
- Activities (web pages inside Discord), purchases, Nitro, quests and server discovery
- A GIF search: it goes through a third party
- Sharing the screen of an Android phone
- AV1 and HEVC videos in the AppImage; the `.deb` package plays whatever your system can play
- Emoji search in your own language (it uses the English names)
- Adding linked accounts, changing the phone number and signing in with a security key outside the
  login page

Something doesn't work as it does in the official app? Please
[open an issue](https://github.com/ynb-apt/rostfrei/issues).

## Project structure

```
crates/rostfrei-core   Discord protocol: REST, gateway (zlib-stream), state, permissions
crates/rostfrei-voice  Calls: voice servers, encryption (DAVE), Opus, sound devices, noise suppression
crates/rostfrei-vault  Encrypts the stored login; the system keeps the key
src-tauri              App shell: commands, events, sign-in, storage
ui                     Interface (HTML/CSS/JavaScript modules, no build step)
ui/locales             Translations (one JSON file per language)
ui/js/dev/mock.js      Sample data for the browser preview
site                   Website (GitHub Pages)
assets                 Source icon
tools/icon-variants.py App icon variants (SVG, PNG, Android)
tools/i18n-check.mjs   Checks the translations
tools/gen-emoji.mjs    Generates the emoji list from Unicode's emoji-test.txt
tools/translation-packs.mjs  Puts together the language packs for translating
tools/h264             H.264 decoder for the AppImage (GStreamer plugin around OpenH264)
tools/licenses.mjs     Generates the list of all components with their authors and licenses
tools/crates-io.mjs    Puts together the packages for crates.io
tools/appimage-notices.mjs  Adds the notices of the included Ubuntu libraries to the AppImage
ui/licenses            The generated list
```

Tests: `cargo test --workspace`, `node --test tools/clean.test.mjs`, `node tools/i18n-check.mjs` and
`node tools/licenses.mjs check`

## License

[GPL-3.0-or-later](LICENSE): You may use, change and share Rostfrei – changed versions must also
remain open source under the GPL.

Rostfrei builds on the work of many people. [This list](ui/licenses/THIRD-PARTY.txt) names every
component with its authors and license text. The app shows it, too, even offline: **Settings → App →
Components and licenses**. Besides several hundred Rust crates, it covers the emoji list of the
Unicode Consortium (Unicode License V3), the country flags from Twemoji shown on Windows (CC-BY 4.0),
the published colors of well-known color schemes (MIT), Cisco's OpenH264 in the AppImage
(BSD-2-Clause) and the
[language models from Firefox](https://github.com/mozilla/translations) used for translating (MPL-2.0).
The models are kept unchanged in a
[release of their own](https://github.com/ynb-apt/rostfrei/releases/tag/translations-1).

The AppImage brings along libraries from Ubuntu. Their notices are inside it under `usr/share/doc`, and
`usr/share/doc/rostfrei/SOURCES.txt` says where to find the source code of each one;
`--appimage-extract` unpacks everything.

After changing `Cargo.lock`, run `node tools/licenses.mjs` to regenerate the list. Everything that is
not a crate is listed in [`tools/licenses/components.txt`](tools/licenses/components.txt).
