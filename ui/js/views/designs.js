// Einstellungen → Design: eingebaute und eigene Designs, Wechsel zwischen Hell und
// Dunkel, Teilen als Datei und Importieren.

import { h, copyText, debounce, isTouch } from '../util.js';
import { icon } from '../icons.js';
import { modal, toast, confirmDialog } from './overlay.js';
import { store } from '../store.js';
import { errorText } from '../api.js';
import { t, formatNumber } from '../i18n.js';
import { THEMES } from '../themes.js';
import {
  MAX_CSS, addOwn, changeOwn, cleanName, currentTheme, exportDesign, importDesign, ownThemes, pickTheme, removeOwn,
  setThemeAuto, themeName, themePreview,
} from '../appearance.js';
import { switchRow } from './pages.js';
import { saveText } from './download.js';

const MAX_FILE = 1024 * 1024;

let shareCss = true; // beim Teilen auch das eigene CSS mitgeben

/** Inhalt einer Karte: kleine Vorschau und Name. */
function cardContent(d, accent) {
  const [rail, side, chat, text] = themePreview(d);
  const paint = (background) => ({ style: { background } });
  return [
    h('span.pv', { 'aria-hidden': 'true' },
      h('i', paint(rail)),
      h('i', paint(side)),
      h('i', paint(chat), h('b', paint(text)), h('b.short', paint(text)), h('em', paint(accent)))),
    h('span.name', { text: themeName(d) }),
  ];
}

/** ui: Bausteine aus settings.js ({ row, segmented, group, filePicker, update, rerender }) */
export function designGroups({ row, segmented, group, filePicker, update, rerender }) {
  const s = store.settings;
  const auto = !!s.themeAuto;
  const current = currentTheme(s);
  // Gewählte Designs: eines oder je eines für Hell und Dunkel
  const chosen = new Map(auto
    ? [['Light', 'sun'], ['Dark', 'moon']].map(([slot, mark]) => [currentTheme(s, slot).design.id, mark])
    : [[current.design.id, null]]);

  const change = (patch) => {
    update(patch);
    rerender();
  };

  function card(d) {
    const on = chosen.has(d.id);
    const mark = chosen.get(d.id);
    const label = mark && t(mark === 'sun' ? 'settings.design.usedLight' : 'settings.design.usedDark');
    return h(`button.theme-card${on ? '.on' : ''}`, {
      type: 'button', dataset: { design: d.id },
      ...(auto ? { 'aria-pressed': String(on) } : { role: 'radio', 'aria-checked': String(on) }),
      onClick: () => change(pickTheme(store.settings, d)),
    },
    cardContent(d, d.id === current.design.id ? current.accent : d.accent),
    mark ? h('span.mode', { role: 'img', 'aria-label': label, title: label }, icon(mark)) : null);
  }

  const grid = (title, designs) => h('div.theme-grid', { role: auto ? 'group' : 'radiogroup', 'aria-label': title }, designs.map(card));

  // ----------------------------------------------------------- Eigene Designs

  function create() {
    const names = new Set(ownThemes(s).map((d) => d.name));
    let name = t('settings.design.newName');
    for (let n = 2; names.has(name); n += 1) name = `${t('settings.design.newName')} ${n}`;
    change(addOwn(s, { ...current.design, name, accent: current.accent }));
  }

  function editor(id) {
    // Farbfelder ändern laufend: immer vom aktuellen Stand ausgehen
    const design = () => ownThemes(store.settings).find((d) => d.id === id);
    const edit = (patch) => update(changeOwn(store.settings, id, patch));
    const { name, base, text, css } = design();

    const nameInput = h('input.field.narrow', {
      type: 'text', value: name, maxlength: '40', placeholder: t('theme.custom'), autocomplete: 'off', 'aria-label': t('folder.name'),
      onInput: () => {
        edit({ name: cleanName(nameInput.value) });
        const label = [...document.querySelectorAll('.theme-card')].find((c) => c.dataset.design === id);
        if (label) label.querySelector('.name').textContent = themeName(design());
      },
    });
    const colorInput = (key, value, label) => h('input.color-input', {
      type: 'color', value, 'aria-label': label,
      onInput: (e) => edit({ [key]: e.target.value }),
      onChange: () => rerender(),
    });
    const cssInput = h('textarea.field.code', {
      rows: '8', spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', maxlength: String(MAX_CSS), 'aria-label': t('settings.design.ownCss'),
    });
    cssInput.value = css || '';
    const saveCss = () => { if (design() && design().css !== cssInput.value) edit({ css: cssInput.value }); };
    cssInput.addEventListener('input', debounce(saveCss, 500));

    const shared = () => {
      saveCss(); // gerade erst getippt
      return exportDesign(design(), store.settings, shareCss ? store.settings.customCss : '');
    };
    const remove = async () => {
      const ok = await confirmDialog({
        title: t('settings.design.deleteTitle', { name: themeName(design()) }),
        text: t('form.deleteText'), confirmLabel: t('common.delete'), danger: true,
      });
      if (ok) change(removeOwn(store.settings, id));
    };

    return [
      row(t('folder.name'), null, nameInput),
      row(t('settings.design.baseColor'), t('settings.design.baseColorHint'), colorInput('base', base, t('settings.design.baseColor'))),
      row(t('settings.design.textColor'), null, colorInput('text', text, t('settings.design.textColor'))),
      h('details.help', { open: !!css }, h('summary', { text: t('settings.design.ownCss') }), cssInput),
      (s.customCss || '').trim() ? switchRow(t('settings.share.withCss'), t('settings.share.withCssHint'), shareCss, (on) => { shareCss = on; }).row : null,
      h('div.inline.pad', null,
        h('button.btn', { type: 'button', onClick: () => saveText(`${themeName(design())}.rostfrei.json`, shared()) }, icon('download'), t('settings.share.save')),
        h('button.btn', {
          type: 'button',
          onClick: async () => toast(await copyText(shared()) ? t('settings.share.copied') : t('common.copyFailed'), 'info'),
        }, icon('copy'), t('settings.share.copy')),
        h('button.btn.ghost.danger-text', { type: 'button', onClick: remove }, icon('trash'), t('common.delete'))),
    ];
  }

  // -------------------------------------------------------------- Importieren

  function importDialog() {
    let found = null;
    let withCss = false;
    let withLook = false;
    const result = h('div', { 'aria-live': 'polite' });
    const add = h('button.btn.primary', {
      type: 'button', text: t('group.add'), disabled: true,
      onClick: () => {
        const design = { ...found.design, css: withCss ? found.design.css : '' };
        update({ ...addOwn(store.settings, design), ...(withLook ? found.look : {}) });
        dialog.close();
        toast(t('settings.share.applied'));
        rerender();
      },
    });
    const input = h('textarea.field.code', {
      rows: '6', spellcheck: 'false', autocapitalize: 'off', 'aria-label': t('settings.share.import'),
      placeholder: '{ "format": "rostfrei-design", … }',
      onInput: () => read(input.value),
    });

    function read(text) {
      found = null;
      withCss = false;
      withLook = false;
      let problem = null;
      try {
        if (text.trim()) found = importDesign(text);
      } catch (err) {
        problem = errorText(err);
      }
      add.disabled = !found;
      result.replaceChildren(...(found ? [
        h('div.theme-grid', null, h('div.theme-card', null, cardContent(found.design, found.design.accent))),
        found.design.css ? switchRow(t('settings.share.useCss'), t('settings.share.useCssHint', { count: formatNumber(found.design.css.length) }), false, (on) => { withCss = on; }).row : '',
        Object.keys(found.look).length ? switchRow(t('settings.share.useLook'), t('settings.share.useLookHint'), false, (on) => { withLook = on; }).row : '',
      ] : [problem ? h('p.form-error', { role: 'alert', text: problem }) : '']));
    }

    const picker = filePicker('.json,application/json', async (file) => {
      input.value = file.size > MAX_FILE ? '' : await file.text();
      if (input.value) read(input.value);
      else toast(t('error.designWrongFormat'), 'error');
    });

    const dialog = modal({
      title: t('settings.share.import'),
      body: h('div', null,
        h('p', { text: t('settings.share.importHint') }),
        h('div.inline.pad', null, picker, h('button.btn', { type: 'button', onClick: () => picker.click() }, icon('folder'), t('settings.share.chooseFile'))),
        h('div.setting.stack', null, input), result),
      footer: ({ close }) => [h('button.btn.ghost', { type: 'button', text: t('common.cancel'), onClick: () => close() }), add],
    });
    if (!isTouch()) setTimeout(() => input.focus(), 50);
  }

  const own = ownThemes(s);
  return [
    group(t('settings.design.title'),
      row(t('settings.design.mode'), auto ? t('settings.design.autoHint') : null,
        segmented(t('settings.design.mode'), [['fixed', t('settings.design.modeFixed')], ['auto', t('settings.design.modeAuto')]],
          auto ? 'auto' : 'fixed', (v) => change(setThemeAuto(store.settings, v === 'auto')))),
      grid(t('settings.design.title'), THEMES.filter((d) => !d.known))),
    group(t('settings.design.known'), grid(t('settings.design.known'), THEMES.filter((d) => d.known))),
    group(t('settings.design.own'),
      own.length ? grid(t('settings.design.own'), own) : h('p.hint', { text: t('settings.design.ownHint') }),
      h('div.inline.pad', null,
        h('button.btn', { type: 'button', title: t('settings.design.newHint'), onClick: create }, icon('plus'), t('settings.design.new')),
        h('button.btn', { type: 'button', onClick: importDialog }, icon('upload'), t('settings.share.import'))),
      ...(current.design.own ? editor(current.design.id) : [])),
  ];
}
