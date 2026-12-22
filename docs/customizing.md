# Custom CSS

**English** · [Deutsch](anpassen.md)

Under **Settings → CSS** you can restyle Rostfrei with your own CSS. It is applied as you type
and sits on top of all other settings. If something goes wrong in your CSS, use “Reset” in the
same tab.

## Variables

| Variable | Meaning |
|---|---|
| `--accent`, `--accent-contrast` | accent color and the text color on it |
| `--bg-0` … `--bg-4` | surfaces from dark to light (server bar, channel list, chat, input, hover) |
| `--line` | dividers and borders |
| `--text`, `--text-2`, `--text-3` | text: normal, muted, faint |
| `--danger`, `--ok`, `--warn` | warning and status colors |
| `--code-bg` | background of code |
| `--font`, `--mono`, `--font-scale` | font, monospace font, size factor |
| `--radius`, `--avatar-radius` | corner radius in general and for avatars |
| `--rail`, `--sidebar` | width of the server bar and the channel list |
| `--panel` | opacity of surfaces over a gradient or image (e.g. `60%`) |
| `--bg-dim`, `--bg-blur` | darkening and blurring of the background image |

## Areas

`.rail` (server bar), `.sidebar` (channels and direct messages), `.chat`, `.chat-head`,
`.msg` (one message), `.msg-head` (name and time), `.composer-box` (input field),
`.modal` (dialogs), `.call` (call with its `.tile`s), `.userbar` (bottom left).

The chosen theme is set as `data-theme` (`dark`, `light`, `amoled`) on the `<html>` element,
the background as `data-bg` (`gradient` or `image`), and the language as `lang`
(e.g. `lang="ja"`) – handy for language-specific fonts.

## Examples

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

## What does not work

For security reasons, Rostfrei does not allow content from the internet: `@import`, web fonts
and images via `url(https://…)` are blocked. For images and fonts, the **Theme** and **Font**
tabs have their own pickers that store the files locally.

Copy theme (**CSS** tab) shares theme, colors, font, layout and CSS as text – the background
image and the font file are not included.
