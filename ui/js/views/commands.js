// Slash-Befehle: Einträge für die Liste beim Tippen von „/“ und ein
// Formular für die Optionen eines Befehls im Eingabebereich.

import { h, fileToBase64, formatBytes } from '../util.js';
import { icon } from '../icons.js';
import { t, tn } from '../i18n.js';
import { pickerField } from './components.js';

const SUB = 1;
const GROUP = 2;
const STRING = 3;
const INTEGER = 4;
const BOOLEAN = 5;
const USER = 6;
const CHANNEL = 7;
const ROLE = 8;
const MENTIONABLE = 9;
const NUMBER = 10;
const ATTACHMENT = 11;

/** Name, den Discord erwartet (bei übersetzten Befehlen name_default). */
const wire = (x) => x.name_default || x.name;
/** Name zum Anzeigen. */
const shown = (x) => x.name_localized || x.name;
const shownDesc = (x) => x.description_localized || x.description || '';

function entry(c, app, path, options) {
  const parts = [c, ...path];
  return {
    key: `${c.id}:${path.map(wire).join(' ')}`,
    command: c,
    app,
    path,
    display: parts.map(shown).join(' '),
    description: shownDesc(path.length ? path[path.length - 1] : c),
    // Pflichtoptionen zuerst (so verlangt es Discord auch beim Anlegen)
    options: [...options].sort((a, b) => Number(!!b.required) - Number(!!a.required)),
  };
}

/** Slash-Befehle eines Index, Unterbefehle als eigene Einträge. */
export function flattenCommands(index) {
  const apps = new Map((index.applications || []).map((a) => [a.id, a]));
  const out = [];
  for (const c of index.commands || []) {
    if ((c.type || 1) !== 1) continue;
    const app = apps.get(c.application_id) || { id: c.application_id, name: '' };
    const opts = c.options || [];
    const subs = opts.filter((o) => o.type === SUB || o.type === GROUP);
    if (!subs.length) {
      out.push(entry(c, app, [], opts));
      continue;
    }
    for (const s of subs) {
      if (s.type === SUB) out.push(entry(c, app, [s], s.options || []));
      else for (const s2 of (s.options || []).filter((o) => o.type === SUB)) out.push(entry(c, app, [s, s2], s2.options || []));
    }
  }
  return out;
}

/** Nutzer- (2) oder Nachrichtenbefehle (3) eines Index. */
export function contextCommands(index, type) {
  const apps = new Map((index.applications || []).map((a) => [a.id, a]));
  return (index.commands || [])
    .filter((c) => c.type === type)
    .map((c) => ({ command: c, app: apps.get(c.application_id) || { id: c.application_id, name: '' }, display: shown(c) }));
}

/** Passende Befehle zur Eingabe nach „/“: Treffer am Anfang zuerst. */
export function searchCommands(entries, query) {
  const q = query.toLowerCase();
  const scored = [];
  for (const e of entries) {
    const name = e.display.toLowerCase();
    if (!q) scored.push([0, e]);
    else if (name.startsWith(q)) scored.push([0, e]);
    else if (name.split(' ').some((w) => w.startsWith(q))) scored.push([1, e]);
    else if (name.includes(q) || e.app.name.toLowerCase().startsWith(q)) scored.push([2, e]);
  }
  scored.sort((a, b) => a[0] - b[0]);
  return scored.map(([, e]) => e);
}

/** Wert einer Option aus der Eingabe (Typ wie von Discord erwartet). */
function convert(o, raw) {
  if (o.type === INTEGER) return Number.parseInt(raw, 10);
  if (o.type === NUMBER) return Number.parseFloat(raw);
  return raw;
}

/**
 * Formular für einen Befehl.
 * opts = { entry, sources, appIcon, autocomplete(options) → Promise<choices|null>,
 *          onRun({ options, files }) → Promise<{ ok, error }>, onCancel() }
 */
export function createCommandForm({ entry: e, sources, appIcon, autocomplete, onRun, onCancel }) {
  const errorEl = h('div.form-error', { hidden: true, role: 'alert' });
  const fieldsEl = h('div.cmd-fields');
  // Vorschläge der App: eine Liste über dem Formular (die Felder scrollen)
  const suggest = h('div.cf-suggest', { role: 'listbox', hidden: true });
  const fields = [];
  let busy = false;
  let suggestOpen = null;

  const close = h('button.icon-btn', { type: 'button', title: t('common.cancel'), 'aria-label': t('common.cancel'), onClick: () => onCancel() }, icon('x'));
  const el = h('div.cmd-form', { role: 'group', 'aria-label': `/${e.display}` },
    suggest,
    h('div.cmd-head', null,
      appIcon,
      h('span.cmd-title', null,
        h('b', { text: `/${e.display}` }),
        h('small', { text: [e.description, e.app.name].filter(Boolean).join(' · ') })),
      close),
    fieldsEl,
    errorEl);

  /** Aktuelle Werte (ohne Prüfung) – für Vorschläge der App. */
  function looseValues(focused) {
    const out = [];
    for (const f of fields) {
      if (f === focused) {
        out.push({ type: f.o.type, name: wire(f.o), value: f.rawText(), focused: true });
        continue;
      }
      const v = f.loose();
      if (v !== undefined) out.push({ type: f.o.type, name: wire(f.o), value: v });
    }
    return out;
  }

  function nest(leafs) {
    const [a, b] = e.path;
    if (!a) return leafs;
    if (!b) return [{ type: SUB, name: wire(a), options: leafs }];
    return [{ type: GROUP, name: wire(a), options: [{ type: SUB, name: wire(b), options: leafs }] }];
  }

  // ------------------------------------------------------------ Felder
  function textField(o) {
    const isNum = o.type === INTEGER || o.type === NUMBER;
    const input = h('input.field', {
      type: isNum && !o.autocomplete ? 'number' : 'text',
      step: o.type === INTEGER ? '1' : 'any',
      min: o.min_value ?? null,
      max: o.max_value ?? null,
      maxlength: o.type === STRING ? (o.max_length || 6000) : null,
      inputmode: isNum ? (o.type === INTEGER ? 'numeric' : 'decimal') : null,
      placeholder: shownDesc(o),
      autocomplete: 'off',
    });
    let picked = null; // gewählter Vorschlag { name, value }
    let seq = 0;
    let timer = null;
    const f = {
      o,
      focus: () => input.focus(),
      rawText: () => (picked ? String(picked.value) : input.value),
      loose() {
        if (picked) return picked.value;
        if (!input.value.trim()) return undefined;
        const v = convert(o, input.value.trim());
        return typeof v === 'number' && !Number.isFinite(v) ? undefined : v;
      },
      value() {
        if (picked) return picked.value;
        const raw = input.value.trim();
        if (!raw) return undefined;
        if (o.type === STRING) {
          const v = input.value;
          if (o.min_length && v.length < o.min_length) throw tn('apps.tooShort', o.min_length);
          return v;
        }
        const v = convert(o, raw);
        if (!Number.isFinite(v) || (o.type === INTEGER && !/^-?\d+$/.test(raw))) throw t(o.type === INTEGER ? 'apps.wholeNumber' : 'apps.number');
        if (o.min_value != null && v < o.min_value) throw t('apps.atLeast', { n: o.min_value });
        if (o.max_value != null && v > o.max_value) throw t('apps.atMost', { n: o.max_value });
        return v;
      },
      el: input,
    };
    function hideSuggest() {
      if (suggestOpen !== f) return;
      suggest.hidden = true;
      suggest.replaceChildren();
      suggestOpen = null;
    }
    f.hideSuggest = hideSuggest;
    f.pickFirst = () => {
      const first = suggest.querySelector('.cf-choice');
      if (first) first.click();
      return !!first;
    };
    async function ask() {
      const mine = ++seq;
      const choices = await autocomplete(nest(looseValues(f)));
      if (mine !== seq || document.activeElement !== input) return;
      if (!choices || !choices.length) {
        hideSuggest();
        return;
      }
      suggestOpen = f;
      suggest.replaceChildren(...choices.slice(0, 25).map((c) => h('button.cf-choice', {
        type: 'button',
        role: 'option',
        text: c.name_localized || c.name,
        onMousedown: (ev) => ev.preventDefault(),
        onClick: () => {
          picked = { name: c.name_localized || c.name, value: c.value };
          input.value = picked.name;
          hideSuggest();
        },
      })));
      suggest.hidden = false;
    }
    if (o.autocomplete) {
      input.addEventListener('input', () => {
        picked = null;
        clearTimeout(timer);
        timer = setTimeout(ask, 300);
      });
      input.addEventListener('focus', () => { if (!picked) ask(); });
      input.addEventListener('blur', () => setTimeout(hideSuggest, 150));
    }
    return f;
  }

  function choiceField(o) {
    const sel = h('select.field', null,
      h('option', { value: '', text: o.required ? t('apps.choose') : t('apps.none') }),
      (o.choices || []).map((c, i) => h('option', { value: String(i), text: c.name_localized || c.name })));
    return {
      o,
      el: sel,
      focus: () => sel.focus(),
      loose: () => (sel.value === '' ? undefined : o.choices[Number(sel.value)].value),
      value: () => (sel.value === '' ? undefined : o.choices[Number(sel.value)].value),
    };
  }

  function boolField(o) {
    const sel = h('select.field', null,
      h('option', { value: '', text: o.required ? t('apps.choose') : t('apps.none') }),
      h('option', { value: 'true', text: t('apps.yes') }),
      h('option', { value: 'false', text: t('apps.no') }));
    const v = () => (sel.value === '' ? undefined : sel.value === 'true');
    return { o, el: sel, focus: () => sel.focus(), loose: v, value: v };
  }

  function pickField(o) {
    const kind = { [USER]: 5, [ROLE]: 6, [MENTIONABLE]: 7, [CHANNEL]: 8 }[o.type];
    const field = pickerField({ title: shown(o), kind, min: 1, max: 1, sources, channelTypes: o.channel_types });
    const v = () => (field.get()[0] ? String(field.get()[0].value) : undefined);
    return { o, el: field.el, focus: () => field.el.focus(), loose: v, value: v };
  }

  function fileField(o) {
    let file = null;
    const input = h('input', { type: 'file', hidden: true });
    const name = h('span.cs-text.placeholder', { text: t('apps.noFile') });
    const btn = h('button.btn.ghost.file-pick', { type: 'button', onClick: () => input.click() }, icon('clip'), h('span', { text: t('apps.chooseFile') }));
    input.addEventListener('change', () => {
      file = input.files[0] || null;
      name.textContent = file ? `${file.name} (${formatBytes(file.size)})` : t('apps.noFile');
      name.classList.toggle('placeholder', !file);
    });
    return {
      o,
      el: h('div.file-field', null, btn, name, input),
      focus: () => btn.focus(),
      loose: () => undefined,
      file: () => file,
      value: () => (file ? 'file' : undefined),
    };
  }

  for (const o of e.options) {
    let f;
    if (o.type === ATTACHMENT) f = fileField(o);
    else if (o.type === BOOLEAN) f = boolField(o);
    else if ([USER, ROLE, MENTIONABLE, CHANNEL].includes(o.type)) f = pickField(o);
    else if ((o.type === STRING || o.type === INTEGER || o.type === NUMBER) && o.choices && o.choices.length) f = choiceField(o);
    else if (o.type === STRING || o.type === INTEGER || o.type === NUMBER) f = textField(o);
    else continue;
    f.error = h('div.field-error', { hidden: true });
    fields.push(f);
    fieldsEl.append(h('label.cmd-field', null,
      h('span.cf-name', null, h('span', { text: shown(o) }), o.required ? h('span.req', { text: '*', 'aria-hidden': 'true' }) : h('small', { text: t('apps.optional') })),
      f.el,
      o.description && f.el.tagName !== 'INPUT' ? h('small.cf-desc', { text: shownDesc(o) }) : null,
      f.error));
  }
  if (!fields.length) fieldsEl.append(h('div.cmd-noopts', { text: t('apps.noOptions') }));

  /** Werte prüfen und den Befehl ausführen. */
  async function run() {
    if (busy) return;
    errorEl.hidden = true;
    const leafs = [];
    const files = [];
    let firstBad = null;
    for (const f of fields) {
      let v;
      try {
        v = f.value();
        if (v === undefined && f.o.required) throw t('apps.required');
        f.error.hidden = true;
      } catch (problem) {
        f.error.hidden = false;
        f.error.textContent = String(problem);
        if (!firstBad) firstBad = f;
        continue;
      }
      if (v === undefined) continue;
      if (f.o.type === ATTACHMENT) {
        files.push(f.file());
        v = String(files.length - 1);
      }
      leafs.push({ type: f.o.type, name: wire(f.o), value: v });
    }
    if (firstBad) {
      firstBad.focus();
      return;
    }
    busy = true;
    el.classList.add('busy');
    let payload = null;
    try {
      payload = files.length ? await Promise.all(files.map(async (file) => ({ name: file.name || 'datei', mime: file.type || 'application/octet-stream', data: await fileToBase64(file) }))) : null;
    } catch {
      payload = null;
    }
    const r = await onRun({ options: nest(leafs), files: payload });
    busy = false;
    el.classList.remove('busy');
    if (!r.ok) {
      errorEl.hidden = false;
      errorEl.textContent = r.error || t('apps.failed');
    }
  }

  el.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      if (suggestOpen) suggestOpen.hideSuggest();
      else onCancel();
    } else if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing && ev.target.tagName === 'INPUT') {
      ev.preventDefault();
      if (suggestOpen && suggestOpen.pickFirst()) return;
      run();
    }
  });

  return {
    el,
    run,
    isBusy: () => busy,
    focus: () => (fields[0] ? fields[0].focus() : close.focus()),
  };
}
