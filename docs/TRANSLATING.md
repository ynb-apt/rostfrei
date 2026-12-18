# Translating Rostfrei

Rostfrei is available in 17 languages. The translations were created with the help of AI and
have not all been checked by native speakers yet – so **every correction helps**, even a single
word. You don't need to know how to program.

## Where the texts are

| What | File |
|---|---|
| The app | [`ui/locales/<code>.json`](../ui/locales) |
| The website | [`site/i18n/<code>.json`](../site/i18n) |

`<code>` is the language code, for example `de`, `pt-BR` or `zh-TW`. English (`en.json`) is the
reference: if a text is missing in a language (or empty), the English one is shown.

Each file is a simple list of `"key": "text"` pairs:

```json
"chat.placeholder": "Message #{name}",
"settings.tab.language": "Language",
```

- **Only translate the text on the right.** Never change the key on the left.
- **Keep placeholders** in curly braces as they are: `{name}`, `{count}`, `{error}` … They are
  replaced by names or numbers. You may move them within the sentence.
- Keys starting with **`core.`** are messages from the Rust core (errors, notifications).
  They are translated in the same way.
- Keep **“Rostfrei”** and **“Discord”** as they are. For Discord terms (server, channel, direct
  message, mention …) use the words the official Discord app uses in your language.
- Keep texts on buttons and tabs short. Use the tone (formal or informal) that apps in your
  language usually use – and the same tone throughout.

### Plural forms

Texts that depend on a number have one key per plural form, as defined by
[Unicode CLDR](https://www.unicode.org/cldr/charts/latest/supplemental/language_plural_rules.html):

```json
"sidebar.members.one": "{count} member",
"sidebar.members.other": "{count} members",
```

Use exactly the forms your language has – for example Polish, Russian and Ukrainian use
`one`, `few`, `many` and `other`; Japanese, Korean, Chinese, Indonesian and Vietnamese only use
`other`. The check below tells you if a form is missing or unknown.

## Improving a translation

The easiest way, directly on GitHub:

1. Open the file of your language, e.g. [`ui/locales/fr.json`](../ui/locales/fr.json).
2. Click the pencil icon (“Edit this file”). GitHub creates your own copy automatically.
3. Change the texts and click “Commit changes…” → “Propose changes” → “Create pull request”.

If you prefer, you can also [open an issue](https://github.com/ynb-apt/rostfrei/issues) and
describe what should be changed.

## Adding a new language

1. Copy `ui/locales/en.json` to `ui/locales/<code>.json` and translate it.
2. Add the language to the list `LANGUAGES` in [`ui/js/i18n.js`](../ui/js/i18n.js), with its name
   in that language: `['sv', 'Svenska'],`
3. If Discord uses a different code for the language, add it to `DISCORD_LOCALES` in the same file
   (Discord uses `es-ES` instead of `es`, for example).
4. Optional: copy `site/i18n/en.json` to `site/i18n/<code>.json` for the website. Without it, the
   website simply has no page in that language yet.

Right-to-left languages (such as Arabic, Hebrew or Persian) still need some layout work in the
app. Please [open an issue](https://github.com/ynb-apt/rostfrei/issues) first – help is welcome!

## Checking your changes

With [Node.js](https://nodejs.org) 18 or newer:

```bash
node tools/i18n-check.mjs
```

It reports broken JSON, unknown keys, missing or changed placeholders and wrong plural forms, and
lists texts that are not translated yet (`--strict` treats those as errors). The same check runs
automatically for every pull request.

To see your translation, start the interface in the browser – it runs with made-up sample data,
no Discord account needed:

```bash
python3 -m http.server 5178 -d ui
```

Open `http://localhost:5178/?lang=<code>`, or choose the language under **Settings → Language**.

To preview the website:

```bash
node tools/build-site.mjs && python3 -m http.server 8080 -d _site
```

Then open `http://localhost:8080/<code>/` (in lower case, e.g. `pt-br`).

Thank you for helping!
