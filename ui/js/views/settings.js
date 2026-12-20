// Einstellungen: Design, Schrift, App-Icon, CSS, Sprache, Privatsphäre, Mitteilungen, Konto.

import { h, avatarEl, userAvatarUrl, copyText, fileToBase64, debounce, formatClock, PRESENCES } from '../util.js';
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
import { t, LANGUAGES, languageName, resolveLanguage, formatNumber, formatPercent } from '../i18n.js';
import { profileEditor } from './manage.js';

const ACCENTS = ['#e8590c', '#e03131', '#d6336c', '#ae3ec9', '#7048e8', '#4263eb', '#1c7ed6', '#1098ad', '#0ca678', '#37b24d', '#f59f00'];
const PLATFORMS = { linux: 'Linux', windows: 'Windows', android: 'Android', macos: 'macOS' };
const TABS = ['design', 'font', 'icon', 'css', 'privacy', 'notify', 'language', 'account'];
const FONT_SUGGESTIONS = ['Inter', 'Roboto', 'Noto Sans', 'Open Sans', 'Lato', 'Ubuntu', 'Cantarell', 'Fira Sans',
  'Source Sans 3', 'IBM Plex Sans', 'Atkinson Hyperlegible', 'JetBrains Mono', 'Comic Neue', 'OpenDyslexic'];
const REPO = 'https://github.com/ynb-apt/rostfrei';
const MAX_CSS = 100000;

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

  const tabBar = h('div.settings-tabs', { role: 'tablist', 'aria-label': t('settings.sections') });
  const panel = h('div.settings-panel', { role: 'tabpanel' });

  function show(id, keepScroll = false) {
    const body = panel.closest('.modal-body');
    const y = body ? body.scrollTop : 0;
    lastTab = id;
    tabBar.replaceChildren(...TABS.map((tab) => h(`button${tab === id ? '.on' : ''}`, {
      type: 'button', role: 'tab', 'aria-selected': String(tab === id), text: t(`settings.tab.${tab}`),
      onClick: () => show(tab),
    })));
    const build = {
      design: designTab, font: fontTab, icon: iconTab, css: cssTab, privacy: privacyTab,
      notify: notifyTab, language: languageTab, account: accountTab,
    }[id];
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
    const current = THEMES.some((th) => th.id === s.theme) ? s.theme : 'dark';
    const grid = h('div.theme-grid', { role: 'radiogroup', 'aria-label': t('settings.design.title') }, THEMES.map((th) => {
      const on = current === th.id;
      const { colors, accent } = themePreview(th, s);
      return h(`button.theme-card${on ? '.on' : ''}`, {
        type: 'button', role: 'radio', 'aria-checked': String(on),
        onClick: () => {
          update(th.accent ? { theme: th.id, accent: th.accent } : { theme: th.id });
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
      h('span.name', { text: t(`theme.${th.id}`) }));
    }));

    const colorInput = (key, label) => h('input.color-input', {
      type: 'color', value: get(key), 'aria-label': label,
      onInput: (e) => set(key, e.target.value),
      onChange: () => rerender(),
    });

    const parts = [group(t('settings.design.title'), grid)];
    if (current === 'custom') {
      parts.push(group(t('settings.design.customColors'),
        row(t('settings.design.baseColor'), t('settings.design.baseColorHint'), colorInput('customBase', t('settings.design.baseColor'))),
        row(t('settings.design.textColor'), null, colorInput('customText', t('settings.design.textColor')))));
    }
    parts.push(group(t('settings.design.accent'), accentSwatches()));
    parts.push(group(t('settings.bg.title'), ...backgroundControls()));
    return h('div', null, parts);
  }

  function accentSwatches() {
    const swatches = h('div.swatches');
    const custom = h('input', {
      type: 'color',
      value: get('accent'),
      title: t('settings.design.pickAccent'),
      'aria-label': t('settings.design.customAccent'),
      onInput: () => { set('accent', custom.value); render(); },
    });
    const render = () => swatches.replaceChildren(...ACCENTS.map((color) => {
      const on = String(get('accent')).toLowerCase() === color;
      return h(`button.swatch${on ? '.on' : ''}`, {
        type: 'button', title: color, 'aria-label': t('settings.design.accentNamed', { color }), 'aria-pressed': String(on),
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
    const items = [row(t('settings.bg.kind'), mode === 'gradient' ? t('settings.bg.gradientHint') : null,
      segmented(t('settings.bg.title'), [['none', t('settings.bg.none')], ['gradient', t('settings.bg.gradient')], ['image', t('settings.bg.image')]], mode, (v) => {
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
      items.push(row(t('settings.bg.image'), url ? null : t('settings.bg.noImage'),
        h('div.inline', null, picker,
          url ? h('img.bg-thumb', { src: url, alt: t('settings.bg.current') }) : null,
          h('button.btn', { type: 'button', text: url ? t('common.change') : t('settings.chooseImage'), onClick: () => picker.click() }),
          url ? h('button.icon-btn.danger', {
            type: 'button', title: t('settings.bg.remove'), 'aria-label': t('settings.bg.remove'),
            onClick: async () => { await removeBackgroundImage(); rerender(); },
          }, icon('trash')) : null)));
      items.push(sliderRow(light ? t('settings.bg.lighten') : t('settings.bg.darken'), 'backgroundDim', 0, 0.9, 0.05, formatPercent));
      items.push(sliderRow(t('settings.bg.blur'), 'backgroundBlur', 0, 30, 1, (v) => `${formatNumber(v)} px`));
    }
    if (mode !== 'none') {
      items.push(sliderRow(t('settings.bg.panelOpacity'), 'panelOpacity', 0, 1, 0.05, formatPercent, t('settings.bg.panelOpacityHint')));
    }
    return items;
  }

  // ------------------------------------------------------------------ Schrift

  function fontTab() {
    const s = store.settings;
    const family = FONT_CHOICES.includes(s.fontFamily) ? s.fontFamily : 'system';
    const select = h('select.field.narrow', {
      'aria-label': t('settings.font.family'),
      onChange: () => { set('fontFamily', select.value); rerender(); },
    }, FONT_CHOICES.map((v) => h('option', { value: v, text: t(`font.${v}`), selected: v === family })));
    const items = [row(t('settings.font.family'), null, select)];

    if (family === 'installed') {
      const input = h('input.field', {
        type: 'text', value: s.fontName || '', placeholder: t('settings.font.namePlaceholder'), list: 'rf-font-suggestions',
        spellcheck: 'false', autocomplete: 'off', 'aria-label': t('settings.font.name'),
      });
      input.addEventListener('input', debounce(() => set('fontName', cleanFontName(input.value)), 250));
      items.push(h('div.setting.stack', null,
        h('div.label', null, h('b', { text: t('settings.font.name') }),
          h('small', { text: t('settings.font.nameHint') })),
        input,
        h('datalist', { id: 'rf-font-suggestions' }, FONT_SUGGESTIONS.map((f) => h('option', { value: f })))));
    }

    if (family === 'file') {
      const picker = filePicker('.ttf,.otf,.woff,.woff2', async (file) => {
        try {
          await setFontFile(file);
          update({ fontFamily: 'file', fontName: file.name.slice(0, 100) });
          toast(t('settings.font.applied', { name: file.name }));
          rerender();
        } catch (err) {
          toast(errorText(err), 'error');
        }
      });
      items.push(row(t('settings.font.file'), s.fontName || t('settings.font.fileHint'),
        h('div.inline', null, picker,
          h('button.btn', { type: 'button', text: s.fontName ? t('settings.font.otherFile') : t('settings.font.chooseFile'), onClick: () => picker.click() }))));
    }

    items.push(sliderRow(t('settings.font.size'), 'fontScale', 0.85, 1.3, 0.05, formatPercent));

    return h('div', null,
      group(t('settings.font.title'), ...items),
      group(t('settings.layout.title'),
        toggle('compact', t('settings.layout.compact'), t('settings.layout.compactHint')),
        row(t('settings.layout.avatarShape'), null, segmented(t('settings.layout.avatarShape'),
          [['round', t('settings.layout.round')], ['rounded', t('settings.layout.rounded')], ['square', t('settings.layout.square')]],
          s.avatarShape || 'round', (v) => { set('avatarShape', v); rerender(); }))),
      group(t('settings.preview'), lookPreview()));
  }

  function lookPreview() {
    const me = store.me;
    const name = me ? (me.global_name || me.username) : 'Rostfrei';
    return h('div.look-preview', null,
      avatarEl(me ? userAvatarUrl(me, 64) : null, name, me ? me.id : 'rostfrei'),
      h('div', null,
        h('div.msg-head', null, h('b', { text: name }), h('time', { text: t('time.todayAt', { time: formatClock(new Date(2026, 0, 1, 12, 34)) }) })),
        h('div', { text: t('settings.font.sample') }),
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

    const tiles = ICON_VARIANTS.map((id) => tile(id, t(`icon.${id}`), h('img', { src: `img/icons/${id}.svg`, alt: '' }), () => choose(id)));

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
      tiles.push(tile('custom', t('settings.icon.custom'), [img, plus], () => {
        if (hasCustom && current !== 'custom') choose('custom');
        else picker.click();
      }));
    }

    const hints = {
      linux: t('settings.icon.hintLinux'),
      windows: t('settings.icon.hintWindows'),
      android: t('settings.icon.hintAndroid'),
    };

    const parts = [group(t('settings.icon.title'),
      h('div.icon-grid', { role: 'radiogroup', 'aria-label': t('settings.icon.title') }, tiles, android ? null : picker),
      h('p.hint', { text: hints[store.platform] || hints.linux }),
      !android && current === 'custom' ? h('button.btn', { type: 'button', text: t('settings.icon.otherImage'), onClick: () => picker.click() }) : null)];

    if (android) {
      parts.push(group(t('settings.icon.customImage'),
        row(t('settings.icon.shortcut'), t('settings.icon.shortcutHint'),
          h('div.inline', null, picker, h('button.btn', { type: 'button', text: t('settings.chooseImage'), onClick: () => picker.click() })))));
    }
    return h('div', null, parts);
  }

  function iconMessage(result) {
    if (result.shortcut) return t('settings.icon.doneShortcut');
    if (result.pending) return t('settings.icon.donePending');
    if (result.launcher) return t('settings.icon.doneLauncher');
    if (store.platform === 'linux') return t('settings.icon.doneWindow');
    return t('settings.icon.done');
  }

  // ----------------------------------------------------------------------- CSS

  function cssTab() {
    const status = h('small.css-status', { 'aria-live': 'polite' });
    const ta = h('textarea.field.code', {
      spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', rows: '10', 'aria-label': t('settings.css.title'),
      placeholder: t('settings.css.placeholder'),
    });
    ta.value = get('customCss') || '';
    ta.addEventListener('input', debounce(() => {
      if (ta.value.length > MAX_CSS) {
        status.textContent = t('settings.css.tooLong', { max: formatNumber(MAX_CSS) });
        return;
      }
      set('customCss', ta.value);
      status.textContent = t('settings.css.applied');
    }, 500));

    const variables = h('details.help', null,
      h('summary', { text: t('settings.css.variables') }),
      h('p', { text: t('settings.css.varsColors') }),
      h('p', { text: t('settings.css.varsFont') }),
      h('p', { text: t('settings.css.varsAreas') }));

    const pasteDesign = () => {
      const input = h('textarea.field.code', { rows: '8', spellcheck: 'false', 'aria-label': t('settings.share.pasteTitle'), placeholder: '{ "format": "rostfrei-design", … }' });
      const dialog = modal({
        title: t('settings.share.pasteTitle'),
        body: h('div', null, h('p', { text: t('settings.share.pasteHint') }), input),
        footer: ({ close }) => [
          h('button.btn.ghost', { type: 'button', text: t('common.cancel'), onClick: () => close() }),
          h('button.btn.primary', {
            type: 'button', text: t('common.apply'),
            onClick: () => {
              try {
                update(importDesign(input.value));
                close();
                toast(t('settings.share.applied'));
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
      group(t('settings.css.title'),
        h('p.hint', { text: t('settings.css.hint') }),
        ta, status, variables),
      group(t('settings.share.title'),
        h('p.hint', { text: t('settings.share.hint') }),
        h('div.inline', null,
          h('button.btn', {
            type: 'button',
            onClick: async () => toast(await copyText(exportDesign(store.settings)) ? t('settings.share.copied') : t('common.copyFailed'), 'info'),
          }, icon('copy'), t('settings.share.copy')),
          h('button.btn', { type: 'button', text: t('settings.share.paste'), onClick: pasteDesign }))),
      group(t('settings.reset.title'),
        row(t('settings.reset.row'), t('settings.reset.rowHint'),
          h('button.btn', {
            type: 'button', text: t('settings.reset.button'),
            onClick: async () => {
              const ok = await confirmDialog({
                title: t('settings.reset.confirmTitle'),
                text: t('settings.reset.confirmText'),
                confirmLabel: t('settings.reset.button'),
              });
              if (!ok) return;
              update({ ...APPEARANCE_DEFAULTS });
              rerender();
            },
          }))));
  }

  // ------------------------------------------------------------------ Sprache

  function languageTab() {
    const pref = get('language') || 'auto';
    const select = h('select.field.narrow', {
      'aria-label': t('settings.language.label'),
      // Der Wechsel lädt die Oberfläche neu (siehe main.js)
      onChange: () => set('language', select.value),
    }, [['auto', t('settings.language.auto', { language: languageName(resolveLanguage('auto')) })], ...LANGUAGES]
      .map(([code, name]) => h('option', { value: code, text: name, selected: code === pref })));
    return group(t('settings.language.title'),
      row(t('settings.language.label'), t('settings.language.hint'), select),
      h('p.hint', null, `${t('settings.language.help')} `,
        h('a', { href: `${REPO}/blob/main/docs/TRANSLATING.md`, text: t('settings.language.helpLink') })));
  }

  // ------------------------------------------------------ übrige Bereiche

  const askNotifications = async () => {
    try {
      const result = await api.requestNotificationPermission();
      if (String(result).startsWith('denied')) {
        toast(t('settings.notify.denied'), 'error', 6000);
        return false;
      }
    } catch {
      /* Desktop ohne Rückfrage */
    }
    return true;
  };

  function privacyTab() {
    return h('div', null,
      proxyGroup(),
      group(t('settings.privacy.title'),
        statusRow(),
        toggle('sendTyping', t('settings.privacy.typing'), t('settings.privacy.typingHint')),
        toggle('loadMedia', t('settings.privacy.media'), t('settings.privacy.mediaHint')),
        toggle('showEmbeds', t('settings.privacy.embeds'), t('settings.privacy.embedsHint')),
        toggle('confirmLinks', t('settings.privacy.links'), t('settings.privacy.linksHint'))));
  }

  function statusRow() {
    const value = PRESENCES.includes(get('status')) ? get('status') : 'auto';
    const select = h('select.field', { 'aria-label': t('presence.title') },
      PRESENCES.map((p) => h('option', { value: p, text: t(`presence.${p}`), selected: p === value })));
    select.addEventListener('change', () => set('status', select.value));
    return row(t('presence.title'), t('presence.hint'), select);
  }

  /** Gesamten Verkehr des Kontos über Tor oder einen Proxy leiten. */
  function proxyGroup() {
    const mode = get('proxyMode') || 'off';
    const modes = [
      ['off', t('settings.proxy.off')],
      ['tor', t('settings.proxy.tor')],
      ['torBrowser', t('settings.proxy.torBrowser')],
      ['custom', t('settings.proxy.custom')],
    ];
    const select = h('select.field', { 'aria-label': t('settings.proxy.mode') },
      modes.map(([value, label]) => h('option', { value, text: label, selected: value === mode })));
    const urlInput = h('input.field', {
      type: 'text', value: get('proxyUrl') || '', placeholder: 'socks5://127.0.0.1:9050', maxlength: '300',
      spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', 'aria-label': t('settings.proxy.url'),
    });
    const error = h('div.login-error.proxy-error', { role: 'alert' });
    const result = h('div.proxy-result', { role: 'status' });

    async function apply(nextMode, nextUrl) {
      error.textContent = '';
      if (nextMode !== 'off' && mode === 'off') {
        const ok = await confirmDialog({
          title: t('settings.proxy.confirmTitle'),
          text: t('settings.proxy.confirmText'),
          confirmLabel: t('settings.proxy.enable'),
        });
        if (!ok) {
          select.value = mode;
          customRow.hidden = mode !== 'custom';
          return;
        }
      }
      const res = await update({ proxyMode: nextMode, proxyUrl: nextUrl });
      if (res && res.error) {
        error.textContent = res.error;
        if (nextMode !== 'custom') select.value = mode;
      }
    }

    const applyBtn = h('button.btn', { type: 'button', text: t('settings.proxy.apply'), onClick: () => apply('custom', urlInput.value.trim()) });
    urlInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        applyBtn.click();
      }
    });
    const customRow = h('div.setting.proxy-custom', { hidden: mode !== 'custom' },
      h('div.label', null, h('b', { text: t('settings.proxy.url') }), h('small', { text: t('settings.proxy.urlHint') })),
      h('div.proxy-url', null, urlInput, applyBtn));
    select.addEventListener('change', () => {
      customRow.hidden = select.value !== 'custom';
      // Eigener Proxy erst mit „Übernehmen“, damit keine halbe Adresse gespeichert wird
      if (select.value === 'custom') urlInput.focus();
      else apply(select.value, get('proxyUrl') || '');
    });

    const checkBtn = h('button.btn', {
      type: 'button',
      text: t('settings.proxy.check'),
      onClick: async () => {
        checkBtn.disabled = true;
        result.className = 'proxy-result';
        result.textContent = t('settings.proxy.checking');
        try {
          const r = await api.checkProxy();
          result.textContent = t(r.isTor ? 'settings.proxy.isTor' : 'settings.proxy.notTor', { ip: r.ip || '?' });
          result.classList.add(r.isTor ? 'ok' : 'warn');
        } catch (err) {
          result.textContent = errorText(err);
          result.classList.add('warn');
        } finally {
          checkBtn.disabled = false;
        }
      },
    });

    return group(t('settings.proxy.title'),
      row(t('settings.proxy.mode'), t('settings.proxy.modeHint'), select),
      customRow,
      error,
      mode !== 'off' ? row(t('settings.proxy.checkTitle'), t('settings.proxy.checkHint'), checkBtn) : null,
      mode !== 'off' ? result : null,
      h('p.hint.proxy-warning', null, icon('warn'), h('span', { text: t('settings.proxy.warning') })),
      store.platform === 'android' ? h('p.hint', { text: t('settings.proxy.android') }) : null);
  }

  function notifyTab() {
    return group(t('settings.notify.title'),
      toggle('notifications', t('settings.notify.enable'),
        t(store.platform === 'android' ? 'settings.notify.hintAndroid' : 'settings.notify.hint'), askNotifications),
      toggle('notificationContent', t('settings.notify.content'), t('settings.notify.contentHint')),
      store.platform === 'android'
        ? toggle('backgroundConnection', t('settings.notify.background'), t('settings.notify.backgroundHint'), askNotifications)
        : null);
  }

  function accountTab() {
    const me = store.me;
    const myName = me ? (me.global_name || me.username) : t('settings.account.notConnected');
    return h('div', null,
      group(t('settings.account.title'),
        h('div.setting', null,
          avatarEl(me ? userAvatarUrl(me, 64) : null, myName, me ? me.id : 'x'),
          h('div.label', null, h('b', { text: myName }), me ? h('small', { text: `@${me.username}` }) : null),
          h('button.btn.danger', { type: 'button', onClick: () => onLogout() }, icon('logout'), t('account.logout')))),
      me ? group(t('editprofile.title'), profileEditor()) : null,
      group(t('settings.about.title'),
        h('div.about', null,
          h('p', null, h('b', { text: `Rostfrei ${store.version}` }), ` · ${PLATFORMS[store.platform] || store.platform}`),
          h('p', { text: t('settings.about.privacy') }),
          h('p', { text: t('settings.about.unofficial') }),
          h('p', null, `${t('settings.about.license')} `, h('a', { href: REPO, text: t('settings.about.source') })))));
  }

  const dialog = modal({ title: t('settings.title'), wide: true, body: h('div.settings', null, tabBar, panel) });
  dialog.card.classList.add('settings-modal');
  show(TABS.includes(lastTab) ? lastTab : 'design');
  return dialog;
}

function group(title, ...children) {
  return h('section.settings-group', null, h('h3', { text: title }), h('div', null, children));
}
