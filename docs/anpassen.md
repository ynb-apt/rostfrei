# Rostfrei anpassen

[English](customizing.md) · **Deutsch**

## Eigene Designs

**Einstellungen → Design → Neues Design** beginnt mit den Farben des Designs, das du gerade siehst.
Danach änderst du Name, Grund-, Text- und Akzentfarbe, die übrigen Flächen leitet Rostfrei daraus ab.
„CSS nur für dieses Design“ gilt nur, solange das Design gewählt ist.

### Teilen und importieren

„Als Datei speichern“ legt `<Name>.rostfrei.json` in deinen Downloads ab, „Design kopieren“ gibt
dir denselben Inhalt als Text. „Design importieren“ nimmt beides und zeigt vorher eine Vorschau.
CSS sowie Hintergrund, Schrift und Layout aus der Datei übernimmt Rostfrei nur, wenn du das dort
einschaltest. Hintergrundbild und Schriftdatei sind nie enthalten.

Soll dein Design für alle in Rostfrei landen? Eröffne ein
[Issue](https://github.com/ynb-apt/rostfrei/issues/new) und füge das kopierte Design ein. Es sollte
gut lesbar sein (Text mindestens 4,5 : 1, blasser Text mindestens 3 : 1) und von dir stammen oder
unter einer freien Lizenz stehen.

### Aufbau der Datei

```json
{
  "format": "rostfrei-design",
  "version": 2,
  "name": "Nachtschicht",
  "theme": "custom",
  "customBase": "#14161f",
  "customText": "#e4e6f0",
  "accent": "#ff7a90",
  "colors": { "bg-0": "#0b0c12", "ok": "#7fd6a4" },
  "customCss": ".msg-head b { letter-spacing: .02em; }"
}
```

Nötig sind `format`, `customBase` (Hintergrund des Chats) und `customText`, alle Farben als
`#rrggbb`. Unter `colors` lassen sich einzelne Farben festlegen, die Rostfrei sonst selbst
berechnet. Sie heißen wie die Variablen unten, nur ohne `--`: `bg-0`, `bg-1`, `bg-3`, `bg-4`, `line`,
`code-bg`, `text-2`, `text-3`, `danger`, `ok`, `warn` und `hl-s`, `hl-n`, `hl-k`, `hl-a`, `hl-f`, `hl-t`.

## Eigenes CSS

Unter **Einstellungen → CSS** kannst du Rostfrei mit eigenem CSS umgestalten. Es wird beim
Tippen angewendet und liegt über allen anderen Einstellungen. Bei einem Fehler im CSS hilft
„Zurücksetzen“ im selben Reiter.

### Variablen

| Variable | Bedeutung |
|---|---|
| `--accent`, `--accent-contrast` | Akzentfarbe und Textfarbe darauf |
| `--bg-0` … `--bg-4` | Flächen von dunkel nach hell (Server-Leiste, Kanalliste, Chat, Eingabe, Hover) |
| `--line` | Trennlinien und Rahmen |
| `--text`, `--text-2`, `--text-3` | Text: normal, gedämpft, schwach |
| `--danger`, `--ok`, `--warn` | Warn- und Statusfarben |
| `--role-max` | größte Helligkeit von Rollenfarben in Namen, `0` bis `1` (helle Designs: `.53`) |
| `--hl-s`, `--hl-n`, `--hl-k`, `--hl-a`, `--hl-f`, `--hl-t` | Quelltext: Zeichenketten, Zahlen, Schlüsselwörter, Attribute, Funktionen, Typen |
| `--code-bg` | Hintergrund von Code |
| `--font`, `--mono`, `--font-scale` | Schrift, Festbreitenschrift, Größenfaktor |
| `--radius`, `--avatar-radius` | Eckenradius allgemein und für Avatare |
| `--rail`, `--sidebar` | Breite der Server-Leiste und der Kanalliste |
| `--panel` | Deckkraft der Flächen über Verlauf oder Bild (z. B. `60%`) |
| `--bg-dim`, `--bg-blur` | Abdunkeln und Weichzeichnen des Hintergrundbilds |

### Bereiche

`.rail` (Server-Leiste), `.sidebar` (Kanäle und Direktnachrichten), `.chat`, `.chat-head`,
`.msg` (eine Nachricht), `.msg-head` (Name und Uhrzeit), `.composer-box` (Eingabefeld),
`.modal` (Dialoge), `.call` (Anruf mit seinen `.tile`-Kacheln), `.userbar` (unten links).

Am `<html>`-Element steht als `data-theme`, ob das Design dunkel (`dark`, bei AMOLED `amoled`)
oder hell (`light`) ist, der Hintergrund als `data-bg` (`gradient` oder `image`) und die Sprache als `lang`
(z. B. `lang="ja"`) – praktisch für sprachspezifische Schriften.

### Beispiele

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

### Was nicht geht

Rostfrei erlaubt aus Sicherheitsgründen keine Inhalte aus dem Internet: `@import`,
Webfonts und Bilder über `url(https://…)` werden blockiert. Für Bilder und Schriften gibt es
in den Reitern **Design** und **Schrift** eigene Auswahlfelder, die die Dateien lokal speichern.
