# Eigenes CSS

[English](customizing.md) · **Deutsch**

Unter **Einstellungen → CSS** kannst du Rostfrei mit eigenem CSS umgestalten. Es wird beim
Tippen angewendet und liegt über allen anderen Einstellungen. Bei einem Fehler im CSS hilft
„Zurücksetzen“ im selben Reiter.

## Variablen

| Variable | Bedeutung |
|---|---|
| `--accent`, `--accent-contrast` | Akzentfarbe und Textfarbe darauf |
| `--bg-0` … `--bg-4` | Flächen von dunkel nach hell (Server-Leiste, Kanalliste, Chat, Eingabe, Hover) |
| `--line` | Trennlinien und Rahmen |
| `--text`, `--text-2`, `--text-3` | Text: normal, gedämpft, schwach |
| `--danger`, `--ok`, `--warn` | Warn- und Statusfarben |
| `--code-bg` | Hintergrund von Code |
| `--font`, `--mono`, `--font-scale` | Schrift, Festbreitenschrift, Größenfaktor |
| `--radius`, `--avatar-radius` | Eckenradius allgemein und für Avatare |
| `--rail`, `--sidebar` | Breite der Server-Leiste und der Kanalliste |
| `--panel` | Deckkraft der Flächen über Verlauf oder Bild (z. B. `60%`) |
| `--bg-dim`, `--bg-blur` | Abdunkeln und Weichzeichnen des Hintergrundbilds |

## Bereiche

`.rail` (Server-Leiste), `.sidebar` (Kanäle und Direktnachrichten), `.chat`, `.chat-head`,
`.msg` (eine Nachricht), `.msg-head` (Name und Uhrzeit), `.composer-box` (Eingabefeld),
`.modal` (Dialoge), `.call` (Anruf mit seinen `.tile`-Kacheln), `.userbar` (unten links).

Das gewählte Design steht als `data-theme` (`dark`, `light`, `amoled`) am `<html>`-Element,
der Hintergrund als `data-bg` (`gradient` oder `image`) und die Sprache als `lang`
(z. B. `lang="ja"`) – praktisch für sprachspezifische Schriften.

## Beispiele

Eckigere Oberfläche und breitere Kanalliste:

```css
:root { --radius: 4px; --sidebar: 300px; }
```

Namen in Nachrichten in Großbuchstaben:

```css
.msg-head b { text-transform: uppercase; letter-spacing: .04em; font-size: .85em; }
```

Akzentfarbiger Rand am Eingabefeld:

```css
.composer-box { border: 1px solid var(--accent); }
```

Eine andere Schrift nur für Japanisch:

```css
:root:lang(ja) { --font: "Noto Sans JP", sans-serif; }
```

## Was nicht geht

Rostfrei erlaubt aus Sicherheitsgründen keine Inhalte aus dem Internet: `@import`,
Webfonts und Bilder über `url(https://…)` werden blockiert. Für Bilder und Schriften gibt es
in den Reitern **Design** und **Schrift** eigene Auswahlfelder, die die Dateien lokal speichern.

Design kopieren (Reiter **CSS**) teilt Design, Farben, Schrift, Layout und CSS als Text –
Hintergrundbild und Schriftdatei sind darin nicht enthalten.
