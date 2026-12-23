# Customizing Rostfrei

**English** · [Deutsch](anpassen.md)

## Your own themes

**Settings → Theme → New theme** starts with the colors of the theme you are looking at. Then
change the name and the base, text and accent colors; Rostfrei derives the other surfaces from
them. “CSS for this theme only” applies only while the theme is in use.

### Sharing and importing

“Save as file” puts `<name>.rostfrei.json` into your downloads, “Copy theme” gives you the same
content as text. “Import theme” takes either one and shows a preview first. CSS as well as
background, font and layout from the file are only used if you switch that on there. The
background image and the font file are never included.

Would you like your theme to become part of Rostfrei for everyone? Open an
[issue](https://github.com/ynb-apt/rostfrei/issues/new) and paste the copied theme. It should be
easy to read (text at least 4.5 : 1, faint text at least 3 : 1) and be your own work or available
under a free license.

### File format

```json
{
  "format": "rostfrei-design",
  "version": 2,
  "name": "Night shift",
  "theme": "custom",
  "customBase": "#14161f",
  "customText": "#e4e6f0",
  "accent": "#ff7a90",
  "colors": { "bg-0": "#0b0c12", "ok": "#7fd6a4" },
  "customCss": ".msg-head b { letter-spacing: .02em; }"
}
```

Required are `format`, `customBase` (the background of the chat) and `customText`; all colors are
written as `#rrggbb`. `colors` sets individual colors that Rostfrei would otherwise calculate.
They are named like the variables below, without the `--`: `bg-0`, `bg-1`, `bg-3`, `bg-4`, `line`,
`code-bg`, `text-2`, `text-3`, `danger`, `ok`, `warn` and `hl-s`, `hl-n`, `hl-k`, `hl-a`, `hl-f`, `hl-t`.

## Custom CSS

Under **Settings → CSS** you can restyle Rostfrei with your own CSS. It is applied as you type
and sits on top of all other settings. If something goes wrong in your CSS, use “Reset” in the
same tab.

### Variables

| Variable | Meaning |
|---|---|
| `--accent`, `--accent-contrast` | accent color and the text color on it |
| `--bg-0` … `--bg-4` | surfaces from dark to light (server bar, channel list, chat, input, hover) |
| `--line` | dividers and borders |
| `--text`, `--text-2`, `--text-3` | text: normal, muted, faint |
| `--danger`, `--ok`, `--warn` | warning and status colors |
| `--role-max` | highest lightness of role colors in names, `0` to `1` (light themes: `.53`) |
| `--hl-s`, `--hl-n`, `--hl-k`, `--hl-a`, `--hl-f`, `--hl-t` | source code: strings, numbers, keywords, attributes, functions, types |
| `--code-bg` | background of code |
| `--font`, `--mono`, `--font-scale` | font, monospace font, size factor |
| `--radius`, `--avatar-radius` | corner radius in general and for avatars |
| `--rail`, `--sidebar` | width of the server bar and the channel list |
| `--panel` | opacity of surfaces over a gradient or image (e.g. `60%`) |
| `--bg-dim`, `--bg-blur` | darkening and blurring of the background image |

### Areas

`.rail` (server bar), `.sidebar` (channels and direct messages), `.chat`, `.chat-head`,
`.msg` (one message), `.msg-head` (name and time), `.composer-box` (input field),
`.modal` (dialogs), `.call` (call with its `.tile`s), `.userbar` (bottom left).

`data-theme` on the `<html>` element tells whether the theme is dark (`dark`, or `amoled` for
AMOLED) or light (`light`), the background as `data-bg` (`gradient` or `image`), and the language as `lang`
(e.g. `lang="ja"`) – handy for language-specific fonts.

### Examples

A more angular interface and a wider channel list:

```css
:root { --radius: 4px; --sidebar: 300px; }
```

Names in messages in capital letters:

```css
.msg-head b { text-transform: uppercase; letter-spacing: .04em; font-size: .85em; }
```

An accent-colored border around the input field:

```css
.composer-box { border: 1px solid var(--accent); }
```

A different font only for Japanese:

```css
:root:lang(ja) { --font: "Noto Sans JP", sans-serif; }
```

### What does not work

For security reasons, Rostfrei does not allow content from the internet: `@import`, web fonts
and images via `url(https://…)` are blocked. For images and fonts, the **Theme** and **Font**
tabs have their own pickers that store the files locally.
