# Rostfrei

**A fast, privacy-friendly Discord client written in Rust** – for Linux, Windows and Android.

[Website](https://ynb-apt.github.io/rostfrei/) ·
[Try it in your browser](https://ynb-apt.github.io/rostfrei/demo/) ·
[Download](https://github.com/ynb-apt/rostfrei/releases) ·
[Source code](https://github.com/ynb-apt/rostfrei)

![Rostfrei on the desktop](https://raw.githubusercontent.com/ynb-apt/rostfrei/v{version}/site/img/desktop-en.webp)

Rostfrei consists of a Rust core (Discord protocol, connection, state) and a lean interface that runs
in [Tauri 2](https://tauri.app). It uses the web view of your system instead of shipping its own
Chromium, sends no telemetry and speaks 17 languages.

> **Rostfrei is an unofficial client and is not affiliated with Discord Inc.** Discord's Terms of
> Service do not allow third-party clients. Bans are rare, but possible. Use at your own risk.

## Which way to install?

**The [ready-made packages](https://github.com/ynb-apt/rostfrei/releases) are the better choice for
most people:** `.deb`, AppImage, Windows installer and APK. They come with a menu entry and an icon and
need no compiler. This crate is for everyone who prefers to build Rostfrei with Cargo.

On Debian and Ubuntu, install the libraries first:

```bash
sudo apt install build-essential pkg-config libwebkit2gtk-4.1-dev libxdo-dev libayatana-appindicator3-dev librsvg2-dev
```

On Windows you need the MSVC toolchain; WebView2 is already included in Windows 10 and 11. Then:

```bash
cargo install rostfrei-discord-client
```

Building takes a while, about a quarter of an hour on an older laptop. It uses the same versions of
all components as the ready-made packages. Start the app with `rostfrei`; to update it, run the same
command again.

## About the name

The crates `rostfrei`, `rostfrei-core` and others on crates.io belong to a different project, a
framework for event sourcing. This client only uses the names `rostfrei-discord-client`,
`rostfrei-discord-core`, `rostfrei-discord-voice` and `rostfrei-discord-vault`. The last three are its
building blocks and have no stable API.

## License

GPL-3.0-or-later. The licenses of all components are listed in the app under
**Settings → App → Components and licenses** and in `ui/licenses/THIRD-PARTY.txt`.
