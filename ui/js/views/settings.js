// Einstellungen: Design, Schrift, App-Icon, CSS, Privatsphäre, Mitteilungen, Konto.

import { h, avatarEl, userAvatarUrl, copyText, fileToBase64, debounce } from '../util.js';
import { icon } from '../icons.js';
import { modal, toast, confirmDialog } from './overlay.js';
import { store } from '../store.js';
import { api, errorText } from '../api.js';
import {
  THEMES, ICON_VARIANTS, FONT_CHOICES, APPEARANCE_DEFAULTS, themePreview, cleanFontName,
  loadBackground, setBackgroundImage, removeBackgroundImage, backgroundImageUrl, setFontFile,
  iconFromFile, exportDesign, importDesign,
} from '../appearance.js';
import { getAsset, putAsset, assetBlob } from '../assets.js';

const ACCENTS = ['#e8590c', '#e03131', '#d6336c', '#ae3ec9', '#7048e8', '#4263eb', '#1c7ed6', '#1098ad', '#0ca678', '#37b24d', '#f59f00'];
const PLATFORMS = { linux: 'Linux', windows: 'Windows', android: 'Android', macos: 'macOS' };
const TABS = [
  ['design', 'Design'], ['font', 'Schrift'], ['icon', 'App-Icon'], ['css', 'CSS'],
  ['privacy', 'Privatsphäre'], ['notify', 'Mitteilungen'], ['account', 'Konto'],
];
const FONT_SUGGESTIONS = ['Inter', 'Roboto', 'Noto Sans', 'Open Sans', 'Lato', 'Ubuntu', 'Cantarell', 'Fira Sans',
  'Source Sans 3', 'IBM Plex Sans', 'Atkinson Hyperlegible', 'JetBrains Mono', 'Comic Neue', 'OpenDyslexic'];
const REPO = 'https://github.com/ynb-apt/rostfrei';

const pct = (v) => `${Math.round(v * 100)} %`;
let lastTab = 'design';
let customIcon = null; // { url } des gespeicherten eigenen Icons, einmal aus IndexedDB geladen

function loadCustomIcon() {
  if (!customIcon) {
    customIcon = getAsset('icon').then((asset) => {
      const blob = assetBlob(asset);
      return { url: blob ? URL.createObjectURL(blob) : null };
    });
  }
  return customIcon;
}

function setCustomIcon(blob) {
  loadCustomIcon().then((old) => { if (old.url) URL.revokeObjectURL(old.url); });
  customIcon = Promise.resolve({ url: URL.createObjectURL(blob) });
}

/**
 * onChange(neueEinstellungen) wird bei jeder Änderung aufgerufen;
 * onLogout() beim Klick auf „Abmelden“.
 */
export function openSettings({ onChange, onLogout }) {
  const get = (key) => store.settings[key];
  const update = (patch) => onChange({ ...store.settings, ...patch });
  const set = (key, value) => update({ [key]: value });

  const tabBar = h('div.settings-tabs', { role: 'tablist', 'aria-label': 'Bereiche der Einstellungen' });
  const panel = h('div.settings-panel', { role: 'tabpanel' });

  function show(id, keepScroll = false) {
    const body = panel.closest('.modal-body');
    const y = body ? body.scrollTop : 0;
    lastTab = id;
    tabBar.replaceChildren(...TABS.map(([tab, label]) => h(`button${tab === id ? '.on' : ''}`, {
      type: 'button', role: 'tab', 'aria-selected': String(tab === id), text: label,
      onClick: () => show(tab),
    })));
    const build = { design: designTab, font: fontTab, icon: iconTab, css: cssTab, privacy: privacyTab, notify: notifyTab, account: accountTab }[id];
    panel.replaceChildren(build());
    if (body) body.scrollTop = keepScroll ? y : 0;
  }
  const rerender = () => show(lastTab, true);

  // ------------------------------------------------------------- Bausteine

  function row(title, desc, control) {
    return h('div.setting', null,
      h('div.label', null, h('b', { text: title }), desc ? h('small', { text: desc }) : null),
      control);
  }

  function toggle(key, title, desc, beforeEnable) {
    const input = h('input', {
      type: 'checkbox',
      checked: !!get(key),
      onChange: async () => {
        const value = input.checked;
        if (value && beforeEnable && !(await beforeEnable())) {
          input.checked = false;
          return;
        }
        set(key, value);
      },
    });
    return h('label.setting', null,
      h('div.label', null, h('b', { text: title }), desc ? h('small', { text: desc }) : null),
      h('span.switch', null, input, h('span')));
  }

  function segmented(label, options, value, onPick) {
    return h('div.segmented', { role: 'radiogroup', 'aria-label': label }, options.map(([v, text]) => h(`button${v === value ? '.on' : ''}`, {
      type: 'button', role: 'radio', 'aria-checked': String(v === value), text,
      onClick: () => onPick(v),
    })));
  }

  function sliderRow(title, key, min, max, step, format, desc) {
    const start = Number(get(key));
    const value = h('span.value', { text: format(start) });
    const input = h('input', {
      type: 'range', min: String(min), max: String(max), step: String(step), value: String(start), 'aria-label': title,
      onInput: () => {
        const v = Number(input.value);
        value.textContent = format(v);
        set(key, v);
      },
    });
    return row(title, desc, h('div.range', null, input, value));
  }

  function filePicker(accept, onFile) {
    const input = h('input', {
      type: 'file', accept, hidden: true,
      onChange: () => {
        const file = input.files && input.files[0];
        input.value = '';
        if (file) onFile(file);
      },
    });
    return input;
  }

  // ------------------------------------------------------------------ Design

  function designTab() {
    const s = store.settings;
    const current = THEMES.some((t) => t.id === s.theme) ? s.theme : 'dark';
    const grid = h('div.theme-grid', { role: 'radiogroup', 'aria-label': 'Design' }, THEMES.map((t) => {
      const on = current === t.id;
      const { colors, accent } = themePreview(t, s);
      return h(`button.theme-card${on ? '.on' : ''}`, {
        type: 'button', role: 'radio', 'aria-checked': String(on),
        onClick: () => {
          update(t.accent ? { theme: t.id, accent: t.accent } : { theme: t.id });
          rerender();
        },
      },
      h('span.pv', { 'aria-hidden': 'true' },
        h('i', { style: { background: colors[0] } }),
        h('i', { style: { background: colors[1] } }),
        h('i', { style: { background: colors[2] } },
          h('b', { style: { background: colors[3] } }),
          h('b.short', { style: { background: colors[3] } }),
          h('em', { style: { background: accent } }))),
      h('span.name', { text: t.name }));
    }));

    const colorInput = (key, label) => h('input.color-input', {
      type: 'color', value: get(key), 'aria-label': label,
      onInput: (e) => set(key, e.target.value),
      onChange: () => rerender(),
    });

    const parts = [group('Design', grid)];
    if (current === 'custom') {
      parts.push(group('Eigene Farben',
        row('Grundfarbe', 'Hintergrund des Chats; die übrigen Flächen leitet Rostfrei daraus ab.', colorInput('customBase', 'Grundfarbe')),
        row('Textfarbe', null, colorInput('customText', 'Textfarbe'))));
    }
    parts.push(group('Akzentfarbe', accentSwatches()));
    parts.push(group('Hintergrund', ...backgroundControls()));
    return h('div', null, parts);
  }

  function accentSwatches() {
    const swatches = h('div.swatches');
    const custom = h('input', {
      type: 'color',
      value: get('accent'),
      title: 'Eigene Farbe wählen',
      'aria-label': 'Eigene Akzentfarbe',
      onInput: () => { set('accent', custom.value); render(); },
    });
    const render = () => swatches.replaceChildren(...ACCENTS.map((color) => {
      const on = String(get('accent')).toLowerCase() === color;
      return h(`button.swatch${on ? '.on' : ''}`, {
        type: 'button', title: color, 'aria-label': `Akzentfarbe ${color}`, 'aria-pressed': String(on),
        style: { background: color },
        onClick: () => { set('accent', color); custom.value = color; render(); },
      });
    }), custom);
    render();
    return swatches;
  }

  function backgroundControls() {
    const s = store.settings;
    const mode = ['gradient', 'image'].includes(s.background) ? s.background : 'none';
    const light = document.documentElement.dataset.theme === 'light';
    const items = [row('Art', mode === 'gradient' ? 'Ein Farbverlauf aus Design und Akzentfarbe.' : null,
      segmented('Hintergrund', [['none', 'Einfarbig'], ['gradient', 'Verlauf'], ['image', 'Bild']], mode, (v) => {
        set('background', v);
        if (v === 'image') loadBackground().then(rerender);
        else rerender();
      }))];

    if (mode === 'image') {
      const url = backgroundImageUrl();
      const picker = filePicker('image/*', async (file) => {
        try {
          await setBackgroundImage(file);
          rerender();
        } catch (err) {
          toast(errorText(err), 'error');
        }
      });
      items.push(row('Bild', url ? null : 'Noch kein Bild gewählt. Es bleibt auf diesem Gerät.',
        h('div.inline', null, picker,
          url ? h('img.bg-thumb', { src: url, alt: 'Aktuelles Hintergrundbild' }) : null,
          h('button.btn', { type: 'button', text: url ? 'Ändern …' : 'Bild wählen …', onClick: () => picker.click() }),
          url ? h('button.icon-btn.danger', {
            type: 'button', title: 'Bild entfernen', 'aria-label': 'Bild entfernen',
            onClick: async () => { await removeBackgroundImage(); rerender(); },
          }, icon('trash')) : null)));
      items.push(sliderRow(light ? 'Aufhellen' : 'Abdunkeln', 'backgroundDim', 0, 0.9, 0.05, pct));
      items.push(sliderRow('Weichzeichnen', 'backgroundBlur', 0, 30, 1, (v) => `${v} px`));
    }
    if (mode !== 'none') {
      items.push(sliderRow('Deckkraft der Flächen', 'panelOpacity', 0, 1, 0.05, pct, 'Weniger Deckkraft lässt mehr vom Hintergrund durch.'));
    }
    return items;
  }

  // ------------------------------------------------------------------ Schrift

  function fontTab() {
    const s = store.settings;
    const family = FONT_CHOICES.some(([v]) => v === s.fontFamily) ? s.fontFamily : 'system';
    const select = h('select.field.narrow', {
      'aria-label': 'Schriftart',
      onChange: () => { set('fontFamily', select.value); rerender(); },
    }, FONT_CHOICES.map(([v, label]) => h('option', { value: v, text: label, selected: v === family })));
    const items = [row('Schriftart', null, select)];

    if (family === 'installed') {
      const input = h('input.field', {
        type: 'text', value: s.fontName || '', placeholder: 'z. B. Inter', list: 'rf-font-suggestions',
        spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Name der Schrift',
      });
      input.addEventListener('input', debounce(() => set('fontName', cleanFontName(input.value)), 250));
      items.push(h('div.setting.stack', null,
        h('div.label', null, h('b', { text: 'Name der Schrift' }),
          h('small', { text: 'Eine auf diesem Gerät installierte Schrift. Fehlt sie, bleibt die Systemschrift.' })),
        input,
        h('datalist', { id: 'rf-font-suggestions' }, FONT_SUGGESTIONS.map((f) => h('option', { value: f })))));
    }

    if (family === 'file') {
      const picker = filePicker('.ttf,.otf,.woff,.woff2', async (file) => {
        try {
          await setFontFile(file);
          update({ fontFamily: 'file', fontName: file.name.slice(0, 100) });
          toast(`Schrift „${file.name}“ übernommen`);
          rerender();
        } catch (err) {
          toast(errorText(err), 'error');
        }
      });
      items.push(row('Schriftdatei', s.fontName || 'TTF, OTF, WOFF oder WOFF2. Die Datei bleibt auf diesem Gerät.',
        h('div.inline', null, picker,
          h('button.btn', { type: 'button', text: s.fontName ? 'Andere Datei …' : 'Datei wählen …', onClick: () => picker.click() }))));
    }

    items.push(sliderRow('Schriftgröße', 'fontScale', 0.85, 1.3, 0.05, pct));

    return h('div', null,
      group('Schrift', ...items),
      group('Layout',
        toggle('compact', 'Kompakte Nachrichten', 'Kleinere Avatare und weniger Abstand.'),
        row('Form der Avatare', null, segmented('Form der Avatare',
          [['round', 'Rund'], ['rounded', 'Abgerundet'], ['square', 'Eckig']],
          s.avatarShape || 'round', (v) => { set('avatarShape', v); rerender(); }))),
      group('Vorschau', lookPreview()));
  }

  function lookPreview() {
    const me = store.me;
    const name = me ? (me.global_name || me.username) : 'Rostfrei';
    return h('div.look-preview', null,
      avatarEl(me ? userAvatarUrl(me, 64) : null, name, me ? me.id : 'rostfrei'),
      h('div', null,
        h('div.msg-head', null, h('b', { text: name }), h('time', { text: 'Heute um 12:34' })),
        h('div', { text: 'Zwölf Boxkämpfer jagen Viktor quer über den großen Sylter Deich. 0123456789' }),
        h('div.preview-code', null, h('code', { text: 'cargo build --release' }))));
  }

  // ------------------------------------------------------------------ App-Icon

  function iconTab() {
    const android = store.platform === 'android';
    const current = get('appIcon') || 'rost';
    let busy = false;

    async function choose(id, png = null) {
      if (busy) return;
      busy = true;
      try {
        const result = await api.setAppIcon(id, png);
        if (!(android && id === 'custom')) set('appIcon', id);
        toast(iconMessage(result));
        rerender();
      } catch (err) {
        toast(errorText(err), 'error');
      } finally {
        busy = false;
      }
    }

    const picker = filePicker('image/*', async (file) => {
      try {
        const blob = await iconFromFile(file);
        const png = await fileToBase64(blob);
        if (!android) {
          await putAsset('icon', blob, file.name);
          setCustomIcon(blob);
        }
        await choose('custom', png);
      } catch (err) {
        toast(errorText(err), 'error');
      }
    });

    const tile = (id, label, content, onClick) => h(`button.icon-choice${current === id ? '.on' : ''}`, {
      type: 'button', role: 'radio', 'aria-checked': String(current === id), onClick,
    }, content, h('span', { text: label }));

    const tiles = ICON_VARIANTS.map(([id, label]) => tile(id, label, h('img', { src: `img/icons/${id}.svg`, alt: '' }), () => choose(id)));

    if (!android) {
      const img = h('img', { alt: '', hidden: true });
      const plus = h('span.icon-plus', { 'aria-hidden': 'true', text: '+' });
      let hasCustom = false;
      loadCustomIcon().then(({ url }) => {
        if (!url) return;
        hasCustom = true;
        img.src = url;
        img.hidden = false;
        plus.hidden = true;
      });
      tiles.push(tile('custom', 'Eigenes …', [img, plus], () => {
        if (hasCustom && current !== 'custom') choose('custom');
        else picker.click();
      }));
    }

    const hints = {
      linux: 'Gilt für das Fenster und – bei installiertem Paket – für Anwendungsmenü und Taskleiste. Manche Taskleisten zeigen es erst nach einem Neustart von Rostfrei.',
      windows: 'Gilt für Fenster und Taskleiste. Verknüpfungen auf dem Desktop und im Startmenü behalten das Standard-Icon.',
      android: 'Das Icon wechselt, sobald du Rostfrei verlässt; der Startbildschirm braucht dafür eventuell ein paar Sekunden. Ein auf dem Startbildschirm abgelegtes Rostfrei-Symbol verschwindet dabei – lege es danach aus der App-Übersicht neu ab.',
    };

    const parts = [group('App-Icon',
      h('div.icon-grid', { role: 'radiogroup', 'aria-label': 'App-Icon' }, tiles, android ? null : picker),
      h('p.hint', { text: hints[store.platform] || hints.linux }),
      !android && current === 'custom' ? h('button.btn', { type: 'button', text: 'Anderes Bild …', onClick: () => picker.click() }) : null)];

    if (android) {
      parts.push(group('Eigenes Bild',
        row('Verknüpfung mit eigenem Bild', 'Android erlaubt eigene Bilder nur als zusätzliche Verknüpfung auf dem Startbildschirm.',
          h('div.inline', null, picker, h('button.btn', { type: 'button', text: 'Bild wählen …', onClick: () => picker.click() })))));
    }
    return h('div', null, parts);
  }

  function iconMessage(result) {
    if (result.shortcut) return 'Bestätige die neue Verknüpfung auf deinem Startbildschirm.';
    if (result.pending) return 'Das neue Icon erscheint, sobald du Rostfrei verlässt.';
    if (result.launcher) return 'App-Icon geändert – auch im Anwendungsmenü.';
    if (store.platform === 'linux') return 'Fenster-Icon geändert. Das Anwendungsmenü lässt sich nur bei installiertem Paket anpassen.';
    return 'App-Icon geändert.';
  }

  // ----------------------------------------------------------------------- CSS

  function cssTab() {
    const status = h('small.css-status', { 'aria-live': 'polite' });
    const ta = h('textarea.field.code', {
      spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', rows: '10', 'aria-label': 'Eigenes CSS',
      placeholder: '/* Beispiel */\n:root { --radius: 4px; }\n.msg-head b { letter-spacing: .02em; }',
    });
    ta.value = get('customCss') || '';
    ta.addEventListener('input', debounce(() => {
      if (ta.value.length > 100000) {
        status.textContent = 'Zu lang – höchstens 100 000 Zeichen.';
        return;
      }
      set('customCss', ta.value);
      status.textContent = 'Übernommen.';
    }, 500));

    const variables = h('details.help', null,
      h('summary', { text: 'Verfügbare Variablen und Bereiche' }),
      h('p', { text: 'Farben: --accent, --bg-0 (Leiste) bis --bg-4, --line, --text, --text-2, --text-3, --danger, --ok, --warn' }),
      h('p', { text: 'Schrift und Form: --font, --mono, --font-scale, --radius, --avatar-radius, --panel (Deckkraft über dem Hintergrund)' }),
      h('p', { text: 'Bereiche: .rail, .sidebar, .chat, .chat-head, .msg, .msg-head, .composer-box, .modal' }));

    const pasteDesign = () => {
      const input = h('textarea.field.code', { rows: '8', spellcheck: 'false', 'aria-label': 'Design einfügen', placeholder: '{ "format": "rostfrei-design", … }' });
      const dialog = modal({
        title: 'Design einfügen',
        body: h('div', null, h('p', { text: 'Füge hier ein kopiertes Rostfrei-Design ein.' }), input),
        footer: ({ close }) => [
          h('button.btn.ghost', { type: 'button', text: 'Abbrechen', onClick: () => close() }),
          h('button.btn.primary', {
            type: 'button', text: 'Übernehmen',
            onClick: () => {
              try {
                update(importDesign(input.value));
                close();
                toast('Design übernommen');
                rerender();
              } catch (err) {
                toast(errorText(err), 'error');
              }
            },
          }),
        ],
      });
      setTimeout(() => input.focus(), 50);
      return dialog;
    };

    return h('div', null,
      group('Eigenes CSS',
        h('p.hint', { text: 'Wird beim Tippen angewendet. Adressen außerhalb von Rostfrei (Bilder, Schriften, @import) blockiert die Sicherheitsrichtlinie – nimm dafür Hintergrundbild und Schriftdatei.' }),
        ta, status, variables),
      group('Design teilen',
        h('p.hint', { text: 'Kopiert Design, Farben, Schrift, Layout und CSS als Text. Bilder und Schriftdateien sind nicht enthalten.' }),
        h('div.inline', null,
          h('button.btn', {
            type: 'button',
            onClick: async () => toast(await copyText(exportDesign(store.settings)) ? 'Design kopiert' : 'Kopieren nicht möglich', 'info'),
          }, icon('copy'), 'Design kopieren'),
          h('button.btn', { type: 'button', text: 'Design einfügen …', onClick: pasteDesign }))),
      group('Zurücksetzen',
        row('Aussehen zurücksetzen', 'Design, Farben, Hintergrund, Schrift, Layout und CSS auf die Standardwerte.',
          h('button.btn', {
            type: 'button', text: 'Zurücksetzen',
            onClick: async () => {
              const ok = await confirmDialog({
                title: 'Aussehen zurücksetzen?',
                text: 'Design, Farben, Hintergrund, Schrift, Layout und eigenes CSS werden auf die Standardwerte gesetzt. Das App-Icon bleibt.',
                confirmLabel: 'Zurücksetzen',
              });
              if (!ok) return;
              update({ ...APPEARANCE_DEFAULTS });
              rerender();
            },
          }))));
  }

  // ------------------------------------------------------ übrige Bereiche

  const askNotifications = async () => {
    try {
      const result = await api.requestNotificationPermission();
      if (String(result).startsWith('denied')) {
        toast('Das System hat Benachrichtigungen für Rostfrei abgelehnt. Du kannst sie in den Systemeinstellungen erlauben.', 'error', 6000);
        return false;
      }
    } catch {
      /* Desktop ohne Rückfrage */
    }
    return true;
  };

  function privacyTab() {
    return group('Privatsphäre',
      toggle('sendTyping', 'Tippen anzeigen', 'Andere sehen, wenn du gerade schreibst. Standardmäßig aus.'),
      toggle('startInvisible', 'Unsichtbar sein', 'Für andere offline erscheinen, während du Rostfrei nutzt.'),
      toggle('loadMedia', 'Medien automatisch laden', 'Bilder, Avatare und Emojis von Discords Servern laden. Aus: Bilder erst nach Antippen.'),
      toggle('showEmbeds', 'Link-Vorschauen anzeigen', 'Vorschauen, die Discord zu Links erzeugt.'),
      toggle('confirmLinks', 'Vor verschleierten Links warnen', 'Nachfragen, wenn der Linktext nicht dem Ziel entspricht.'));
  }

  function notifyTab() {
    return group('Benachrichtigungen',
      toggle('notifications', 'Benachrichtigungen', store.platform === 'android'
        ? 'Bei Erwähnungen und Direktnachrichten. Funktioniert nur, solange Rostfrei geöffnet ist (kein Google-Push).'
        : 'Bei Erwähnungen und Direktnachrichten, wenn Rostfrei nicht im Vordergrund ist.', askNotifications),
      toggle('notificationContent', 'Nachrichtentext anzeigen', 'Aus: Die Benachrichtigung verrät nur, von wem sie kommt.'));
  }

  function accountTab() {
    const me = store.me;
    const myName = me ? (me.global_name || me.username) : 'Nicht verbunden';
    return h('div', null,
      group('Konto',
        h('div.setting', null,
          avatarEl(me ? userAvatarUrl(me, 64) : null, myName, me ? me.id : 'x'),
          h('div.label', null, h('b', { text: myName }), me ? h('small', { text: `@${me.username}` }) : null),
          h('button.btn.danger', { type: 'button', onClick: () => onLogout() }, icon('logout'), 'Abmelden'))),
      group('Über',
        h('div.about', null,
          h('p', null, h('b', { text: `Rostfrei ${store.version}` }), ` · ${PLATFORMS[store.platform] || store.platform}`),
          h('p', { text: 'Keine Telemetrie, keine Tracker, keine Google-Dienste. Rostfrei spricht nur mit Discord selbst; Bilder kommen ausschließlich von Discords eigenen Servern. Dein Token bleibt auf diesem Gerät.' }),
          h('p', { text: 'Inoffizieller Client, nicht mit Discord Inc. verbunden. Discords Nutzungsbedingungen erlauben keine Drittanbieter-Clients.' }),
          h('p', null, 'Freie Software (GPL-3.0): ', h('a', { href: REPO, text: 'Quellcode auf GitHub' })))));
  }

  const dialog = modal({ title: 'Einstellungen', wide: true, body: h('div.settings', null, tabBar, panel) });
  dialog.card.classList.add('settings-modal');
  show(TABS.some(([t]) => t === lastTab) ? lastTab : 'design');
  return dialog;
}

function group(title, ...children) {
  return h('section.settings-group', null, h('h3', { text: title }), h('div', null, children));
}
