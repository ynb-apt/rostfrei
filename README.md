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

<p align="center"><em>Shown with sample data from the browser preview.</em></p>

> [!IMPORTANT]
> Rostfrei is an unofficial client and is not affiliated with Discord Inc. Discord's Terms of
> Service do not allow third-party clients. Bans are rare, but possible. Use at your own risk.

## Download

Releases are published under [Releases](https://github.com/ynb-apt/rostfrei/releases).
GitHub Actions builds every push for Linux, Windows and Android
([Actions](https://github.com/ynb-apt/rostfrei/actions) → run → “Artifacts”; downloading
there requires a GitHub account). Or build Rostfrei yourself, see below.

Android: how to check that an APK is genuine is explained in
[the Android guide](docs/android.md#ready-made-apk).

## Features

- **Sign in** through the real Discord login page in an isolated window (captcha,
  two-factor authentication and passkeys work as usual) or with a token
- **Servers** with categories and permissions, **direct messages** and groups
- **Join servers** with an invite link – invites in the chat show a preview card – and **leave** them;
  accept **server rules** (member verification) right in Rostfrei; join **group chats** and accept
  **friend invites** by link
- **Message requests** from people you are not friends with: read them, accept or decline (likely
  spam is marked)
- **Server folders**: create, rename and recolor them, rearrange servers by drag and drop or from
  the menu
- **Read, send, reply to, edit and delete** messages
- **Attach files** (up to 10 MB in total) – with the button, by pasting (Ctrl+V) or by drag and drop;
  mark them as **spoiler** and give images a **description** (alt text)
- **Discord Markdown**: bold, italic, underline, strikethrough, code, code blocks, quotes,
  spoilers, headings, lists, timestamps, mentions, server emojis
- **Reactions** with an emoji picker (search, recently used, server emojis, skin tones) – right-click
  a reaction to see **who reacted** – replies,
  link previews; **forward messages** to up to five places and **send stickers**
- **Polls**: create them (2 to 10 answers, duration, multiple choice), vote, take your vote back,
  see the results
- **Search** in a channel, a direct message or a whole server – and jump straight to a result
- **Pinned messages**: view, pin and unpin
- **Profiles** with bio, roles and mutual servers – start a direct message from there and keep a
  private **note** about someone
- **Friends**: see who is online and what they are playing or listening to; accept, decline,
  cancel and send friend requests; give friends a nickname; remove, block and unblock people
- **Group chats**: create them, rename them, add and remove people, leave them
- **Your profile**: display name, avatar, pronouns and bio; your nickname on each server
- **Member list** next to the chat, sorted by role and online status – on phones it opens as
  a page of its own
- **Threads and forums**: open, follow and leave threads, start a thread from a message,
  browse active and archived threads, read forum posts with their tags and write new ones
- **Apps and bots**: slash commands with options and suggestions from the app, buttons, select
  menus and forms in bot messages, the newer bot message layouts, message commands in the context
  menu, and replies only you can see
- **Suggestions while typing** for `@` members, `#` channels, `:` emojis and `/` commands
- **Your status**: online, idle, do not disturb or invisible – plus a **status text** with an emoji
  that clears itself after a while if you like
- **Quick switcher** (Ctrl+K or the search button): jump to any server, channel or direct message
  by typing a few letters
- **Unread markers** and mention counters; a **“New messages” line** where you stopped reading, with
  a jump to it; **mark as read** and **mark unread** (also with Alt+click); a **mentions inbox**
  across all servers
- **Notification settings** for servers, channels and direct messages: mute for a while or until
  you turn it back on; all messages, only @mentions or nothing; ignore @everyone and role mentions
- **Moderation** with the right permissions: kick, ban, timeout, nicknames and roles; see and
  search the ban list and unban people; create, edit and delete channels; rename a server and change its icon; create invite links
- **Voice channels**: see who is in them (muted, deafened, streaming) – joining a call is not
  supported yet
- See who is typing – your own typing is **not** sent by default
- **Notifications** for mentions and direct messages – on Android also in the background if you
  turn on “Stay connected in the background” (a foreground service with a permanent
  notification, no Google services; it uses more battery)
- **Tor and proxies**: send all of your account's traffic through Tor or another proxy – see
  [Tor and proxies](#tor-and-proxies)
- **Customizable**: nine themes or your own colors, a gradient or your own background image,
  any font (even from a file), eight app icons or your own, custom CSS – see
  [Customizing](#customizing)
- **17 languages** – see [Languages](#languages)
- **Phone layout** with back gesture; context menu with a long press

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
- **Only Discord**: The Rust core only talks to `discord.com` and Discord's gateway servers
  (`*.discord.gg`; other addresses are refused). Via Content Security Policy, the interface may
  only load images and videos from Discord's own servers (`cdn.discordapp.com`,
  `*.discordapp.net`). Images in link previews come through Discord's proxy, never directly
  from third-party sites. With Tor or a proxy, Rostfrei loads images and videos itself (only
  from these servers), and the interface cannot reach any server directly. The only other
  address is `check.torproject.org` – and only when you press “Check connection”.
- **Media can be turned off**: With “Load media automatically: off”, images only load when you
  tap them; avatars without a picture are drawn locally.
- **Links** open in the system browser; for disguised links (`[text](target)`) Rostfrei asks first.
- **Invisible mode** and “Show when I'm typing” are configurable.
- **Token**: It is only stored locally – on Linux in
  `~/.local/share/dev.rostfrei.client/session.json` (file mode `0600`), on Android in the
  private app storage (excluded from backups and device transfers), on Windows in
  `%APPDATA%\dev.rostfrei.client`. It is **not additionally encrypted** there; use disk
  encryption (always on with GrapheneOS). After a web sign-in, “Sign out” also ends the session
  at Discord.

## Tor and proxies

Under **Settings → Privacy → Tor & proxy**, Rostfrei sends all traffic of your account through Tor or
another proxy: messages, the live connection, images and videos, and the sign-in page. The proxy
also resolves all host names, so no DNS request goes past it. If the proxy is not reachable,
Rostfrei stays offline – it never falls back to a direct connection.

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
sudo apt install ./target/release/bundle/deb/Rostfrei_0.8.0_amd64.deb
```

For development with reloading: `cargo tauri dev`. Other formats: `--bundles appimage,rpm`.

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
  <img src="site/img/theme-forest-en.webp" alt="Rostfrei with the “Forest” theme and a gradient" width="640">
</p>

| Area | Options |
|---|---|
| **Theme** | Rust, Light, AMOLED, Forest, Midnight, Fjord, Lavender, Sepia – or “Custom” from a base and a text color; plus an accent color |
| **Background** | solid, gradient (from theme and accent color) or your own image; lighten, darken, blur and panel opacity are adjustable |
| **Font** | system, serif, monospace, easy to read, rounded, an installed font (type its name) or a font file (TTF, OTF, WOFF, WOFF2); size, compact mode, avatar shape |
| **App icon** | Rust, Forest, Ocean, Lavender, Cherry, Gold, Night, Light; on desktop also your own image |
| **CSS** | custom CSS for everything else ([variables and examples](docs/customizing.md)); “Copy/paste theme” shares your settings as text |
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

## Not included yet

- Joining voice and video calls, screen sharing (you can see who is in a voice channel)
- Push notifications without a permanent connection (e.g. UnifiedPush)
- Accepting invite links to group chats and friend invite links
- Emoji search in your own language (it uses the English names)
- Advanced server settings (roles and permissions, emojis, AutoMod, audit log); app activities
  (web pages inside Discord) and purchases inside apps

## Project structure

```
crates/rostfrei-core   Discord protocol: REST, gateway (zlib-stream), state, permissions
src-tauri              App shell: commands, events, sign-in, storage
ui                     Interface (HTML/CSS/JavaScript modules, no build step)
ui/locales             Translations (one JSON file per language)
ui/js/dev/mock.js      Sample data for the browser preview
site                   Website (GitHub Pages)
assets                 Source icon
tools/icon-variants.py App icon variants (SVG, PNG, Android)
tools/i18n-check.mjs   Checks the translations
tools/gen-emoji.mjs    Generates the emoji list from Unicode's emoji-test.txt
ui/licenses            Licenses of included third-party data
```

Tests: `cargo test --workspace` and `node tools/i18n-check.mjs`

## License

[GPL-3.0-or-later](LICENSE): You may use, change and share Rostfrei – changed versions must also
remain open source under the GPL.

The emoji list (`ui/js/emoji-data.js`) is generated from the Unicode Consortium's
`emoji-test.txt` and is subject to the
[Unicode License V3](ui/licenses/UNICODE-LICENSE-V3.txt).
