// Komponenten in Nachrichten von Apps: Knöpfe, Auswahlmenüs und die
// Bausteine neuer App-Nachrichten (Container, Abschnitte, Text, Bilder,
// Dateien, Trennlinien). Dazu die Auswahlliste (auch für Befehlsoptionen)
// und Formulare, die Apps öffnen.

import { h, emojiUrl, safeMediaUrl, colorHex, fileToBase64, formatBytes } from '../util.js';
import { icon } from '../icons.js';
import { renderMarkdown } from '../markdown.js';
import { t, tn } from '../i18n.js';
import { modal as openModal, popover } from './overlay.js';

/** Nachrichten-Flag: Nachricht besteht nur aus Komponenten */
export const COMPONENTS_V2 = 1 << 15;
const SELECTS = new Set([3, 5, 6, 7, 8]);

export function hasComponents(m) {
  return Array.isArray(m.components) && m.components.length > 0;
}

/** Text aller Textbausteine – für Vorschauen (Suche, Antworten). */
export function componentText(list, out = []) {
  for (const c of list || []) {
    if (!c) continue;
    if (c.type === 10 && c.content) out.push(c.content);
    if (Array.isArray(c.components)) componentText(c.components, out);
  }
  return out;
}

function emojiNode(e) {
  if (!e) return null;
  if (e.id) return h('img.comp-emoji', { src: emojiUrl(e.id, e.animated, 32), alt: e.name ? `:${e.name}:` : '', loading: 'lazy' });
  return e.name ? h('span.comp-emoji', { text: e.name }) : null;
}

/**
 * Komponenten einer Nachricht.
 * ctx = { markdown, state: { busy, error } | null, disabled, onButton(c),
 *         onSelect(c, values), sources, helpers: { mediaGate, fitSize, fileCard } }
 */
export function renderComponents(m, ctx) {
  const wrap = h('div.components');
  for (const c of m.components) {
    const el = component(c, ctx);
    if (el) wrap.append(el);
  }
  if (ctx.state && ctx.state.error) {
    wrap.append(h('div.comp-error', { role: 'status' }, icon('warn'), h('span', { text: ctx.state.error })));
  }
  return wrap;
}

function component(c, ctx) {
  if (!c || typeof c !== 'object') return null;
  switch (c.type) {
    case 1: return h('div.comp-row', null, (c.components || []).map((x) => component(x, ctx)));
    case 2: return button(c, ctx);
    case 9: return section(c, ctx);
    case 10: return h('div.comp-text', null, renderMarkdown(String(c.content || ''), ctx.markdown));
    case 11: return thumbnail(c, ctx);
    case 12: return gallery(c, ctx);
    case 13: return file(c, ctx);
    case 14: return h(`div.comp-sep${c.divider === false ? '.blank' : ''}${c.spacing === 2 ? '.large' : ''}`, { role: 'separator' });
    case 17: return container(c, ctx);
    default: return SELECTS.has(c.type) ? select(c, ctx) : null;
  }
}

function button(c, ctx) {
  const label = c.label ? h('span', { text: c.label }) : null;
  if (c.style === 5) {
    if (!c.url || c.disabled) return h('span.comp-btn.s5.disabled', null, emojiNode(c.emoji), label, icon('external'));
    // Wie ein maskierter Link: Ziel steht nicht im Text → Rückfrage (Einstellung)
    return h('a.comp-btn.s5', { href: c.url, title: c.url, dataset: { masked: '1' } }, emojiNode(c.emoji), label, icon('external'));
  }
  if (c.style === 6) {
    // Kaufknöpfe (Premium) laufen über Discords Shop – nicht unterstützt
    return h('button.comp-btn.s2', { type: 'button', disabled: true, title: t('apps.premiumUnsupported') }, icon('lock'), h('span', { text: t('apps.premium') }));
  }
  const style = [1, 2, 3, 4].includes(c.style) ? c.style : 2;
  const busy = !!(ctx.state && ctx.state.busy);
  const mine = busy && ctx.state.busy === c.custom_id;
  return h(`button.comp-btn.s${style}`, {
    type: 'button',
    disabled: !!(c.disabled || ctx.disabled || busy),
    'aria-busy': mine ? 'true' : null,
    onClick: () => ctx.onButton(c),
  }, mine ? h('span.spinner.sm') : emojiNode(c.emoji), label, !label && !c.emoji && !mine ? h('span', { text: '…' }) : null);
}

function select(c, ctx) {
  const chosen = (c.options || []).filter((o) => o.default).map((o) => o.label);
  const busy = !!(ctx.state && ctx.state.busy);
  const mine = busy && ctx.state.busy === c.custom_id;
  const text = chosen.length ? chosen.join(', ') : (c.placeholder || t('apps.choose'));
  const btn = h('button.comp-select', {
    type: 'button',
    disabled: !!(c.disabled || ctx.disabled || busy),
    'aria-haspopup': 'listbox',
    onClick: () => {
      openPicker({
        anchor: btn,
        title: c.placeholder || t('apps.choose'),
        kind: c.type,
        options: c.options || [],
        min: c.min_values ?? 1,
        max: c.max_values ?? 1,
        selected: (c.options || []).filter((o) => o.default).map((o) => ({ value: o.value, label: o.label })),
        sources: ctx.sources,
        channelTypes: c.channel_types,
      }).then((r) => { if (r) ctx.onSelect(c, r.values); });
    },
  }, h(`span.cs-text${chosen.length ? '' : '.placeholder'}`, { text }), mine ? h('span.spinner.sm') : icon('chevron', 'cs-chevron'));
  return h('div.comp-row', null, btn);
}

function section(c, ctx) {
  const acc = c.accessory ? component(c.accessory, ctx) : null;
  return h('div.comp-section', null,
    h('div.cs-body', null, (c.components || []).map((x) => component(x, ctx))),
    acc ? h('div.cs-accessory', null, acc) : null);
}

function mediaItem(media, { description, spoiler, max = 400, maxH = 300 }, ctx) {
  const src = safeMediaUrl(media);
  if (!src) return null;
  const type = media.content_type || '';
  const { mediaGate, fitSize } = ctx.helpers;
  const size = fitSize(media.width, media.height, max, maxH);
  if (type.startsWith('video/')) {
    return mediaGate(t('messages.loadVideoNamed', { name: description || t('messages.file') }), () => h('video.player', { src, controls: true, preload: 'metadata', width: size.width, height: size.height, playsinline: true }));
  }
  return mediaGate(t('messages.showImage'), () => h(`button.media${spoiler ? '.spoilered' : ''}`, { type: 'button', title: description || '', dataset: { full: media.url || src, original: media.url || src } },
    h('img', { src, alt: description || '', loading: 'lazy', decoding: 'async', width: size.width, height: size.height })));
}

function thumbnail(c, ctx) {
  const el = mediaItem(c.media || {}, { description: c.description, spoiler: c.spoiler, max: 88, maxH: 88 }, ctx);
  return el ? h('div.comp-thumb', null, el) : null;
}

function gallery(c, ctx) {
  const items = (c.items || []).slice(0, 10);
  const wrap = h(`div.comp-gallery.n${Math.min(items.length, 4)}`);
  for (const it of items) {
    const el = mediaItem(it.media || {}, { description: it.description, spoiler: it.spoiler, max: items.length > 1 ? 260 : 400, maxH: items.length > 1 ? 200 : 300 }, ctx);
    if (el) wrap.append(el);
  }
  return wrap.childElementCount ? wrap : null;
}

/** Dateiname am Ende einer Adresse; ein einzelnes „%“ darin ist kein Fehler. */
function nameInUrl(url) {
  const last = String(url || '').split('?')[0].split('/').pop();
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

function file(c, ctx) {
  const f = c.file || {};
  const url = safeMediaUrl(f) ? (f.url || f.proxy_url) : null;
  const name = c.name || nameInUrl(f.url) || t('messages.file');
  return ctx.helpers.fileCard(name, c.size, url);
}

function container(c, ctx) {
  const el = h(`div.comp-container${c.spoiler ? '.spoilered' : ''}`, null, (c.components || []).map((x) => component(x, ctx)));
  if (typeof c.accent_color === 'number') el.style.borderLeftColor = colorHex(c.accent_color);
  else el.classList.add('plain');
  if (c.spoiler) {
    el.title = t('markdown.showSpoiler');
    el.addEventListener('click', () => el.classList.remove('spoilered'), { once: true });
  }
  return el;
}

// ------------------------------------------------------------- Auswahlliste

/**
 * Auswahl aus Optionen, Nutzern, Rollen oder Kanälen.
 * kind: 3 Optionen, 5 Nutzer, 6 Rollen, 7 Nutzer und Rollen, 8 Kanäle.
 * sources = { users(query) → Promise<items>, roles() → Promise<items>, channels(types) → items }
 * item = { value, label, sub?, icon?, emoji? }
 * Liefert { values, items } oder null (abgebrochen).
 */
export function openPicker({ anchor = null, title, kind, options = [], min = 1, max = 1, selected = [], sources = null, channelTypes = null }) {
  return new Promise((resolve) => {
    let result = null;
    const pop = popover({ anchor, label: title, className: 'picker', placement: 'vertical', onClose: () => resolve(result) });
    const multi = max > 1;
    const chosen = new Map(selected.map((s) => [s.value, s]));
    const searchable = kind !== 3 || options.length > 10;
    const search = searchable ? h('input.pick-search', { type: 'search', placeholder: t('apps.search'), 'aria-label': t('apps.search') }) : null;
    const list = h('div.pick-list', { role: 'listbox', 'aria-label': title, 'aria-multiselectable': multi ? 'true' : null });
    const count = h('small.pick-count');
    const done = h('button.btn.primary', { type: 'button', text: t('apps.done'), onClick: () => submit() });
    pop.el.append(...[h('div.pick-head', null, h('b', { text: title })), search, list,
      multi ? h('div.pick-foot', null, count, done) : null].filter(Boolean));
    let items = [];
    let seq = 0;

    function submit() {
      if (chosen.size < min) return;
      result = { values: [...chosen.keys()], items: [...chosen.values()] };
      pop.close();
    }

    function updateFoot() {
      count.textContent = min > 1 || max > 1 ? t('apps.pickCount', { count: chosen.size, max }) : '';
      done.disabled = chosen.size < min;
    }

    function render() {
      if (!items.length) {
        list.replaceChildren(h('div.pick-empty', { text: t(search && search.value ? 'apps.noMatches' : 'apps.nothingToPick') }));
        updateFoot();
        pop.reposition();
        return;
      }
      list.replaceChildren(...items.slice(0, 100).map((it) => {
        const on = chosen.has(it.value);
        return h(`button.pick-row${on ? '.on' : ''}`, {
          type: 'button',
          role: 'option',
          'aria-selected': String(on),
          onClick: () => {
            if (!multi) {
              chosen.clear();
              chosen.set(it.value, it);
              submit();
              return;
            }
            if (chosen.has(it.value)) chosen.delete(it.value);
            else if (chosen.size < max) chosen.set(it.value, it);
            render();
          },
        },
        multi ? h('span.pick-check', null, on ? icon('check') : null) : null,
        it.icon || emojiNode(it.emoji),
        h('span.pick-text', null, h('span.pick-label', { text: it.label }), it.sub ? h('small', { text: it.sub }) : null),
        it.color ? h('span.pick-dot', { style: { background: colorHex(it.color) } }) : null,
        !multi && on ? icon('check', 'pick-on') : null);
      }));
      updateFoot();
      pop.reposition();
    }

    async function load() {
      const mine = ++seq;
      const q = search ? search.value.trim() : '';
      let found = [];
      try {
        if (kind === 3) found = options.map((o) => ({ value: o.value, label: o.label, sub: o.description, emoji: o.emoji }));
        else if (kind === 5) found = await sources.users(q);
        else if (kind === 6) found = await sources.roles();
        else if (kind === 7) found = [...await sources.users(q), ...await sources.roles()];
        else if (kind === 8) found = sources.channels(channelTypes);
      } catch {
        found = [];
      }
      if (mine !== seq) return;
      const ql = q.toLowerCase();
      // Nutzer sucht schon die Quelle; Rollen, Kanäle und Optionen hier
      items = (found || []).filter((it) => !ql || kind === 5 || (kind === 7 && !it.role)
        || it.label.toLowerCase().includes(ql) || (it.sub || '').toLowerCase().includes(ql));
      render();
    }

    if (search) {
      let timer = null;
      search.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(load, kind === 5 || kind === 7 ? 250 : 0);
      });
      search.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (multi) submit();
          else list.querySelector('.pick-row')?.click();
        }
      });
    }
    list.replaceChildren(h('div.pick-empty', null, h('span.spinner.sm')));
    pop.reposition();
    load().then(() => {
      if (search) search.focus();
      else list.querySelector('.pick-row')?.focus();
    });
  });
}

// ---------------------------------------------------------------- Formulare

/** Auswahlknopf für Formulare und Befehle: zeigt die gewählten Einträge. */
export function pickerField({ title, kind, options = [], min, max, selected = [], sources, channelTypes, onChange }) {
  let current = selected;
  const text = h('span.cs-text');
  const btn = h('button.comp-select.in-form', { type: 'button', 'aria-haspopup': 'listbox' }, text, icon('chevron', 'cs-chevron'));
  function show() {
    text.textContent = current.length ? current.map((s) => s.label).join(', ') : t('apps.choose');
    text.classList.toggle('placeholder', !current.length);
  }
  btn.addEventListener('click', () => {
    openPicker({ anchor: btn, title, kind, options, min: Math.max(min, 0), max, selected: current, sources, channelTypes }).then((r) => {
      if (!r) return;
      current = r.items;
      show();
      if (onChange) onChange(current);
    });
  });
  show();
  return { el: btn, get: () => current, set: (v) => { current = v; show(); } };
}

function textControl(c) {
  const required = c.required !== false;
  const max = Math.min(c.max_length || 4000, 4000);
  const input = c.style === 2
    ? h('textarea.field', { rows: 4, maxlength: max, placeholder: c.placeholder || '' })
    : h('input.field', { type: 'text', maxlength: max, placeholder: c.placeholder || '' });
  input.value = c.value || '';
  return {
    el: input,
    required,
    focus: () => input.focus(),
    validate() {
      const v = input.value;
      if (required && !v.trim()) return t('apps.required');
      if (c.min_length && v.length < c.min_length && (v.length || required)) return tn('apps.tooShort', c.min_length);
      return null;
    },
    collect: () => ({ type: 4, custom_id: c.custom_id, value: input.value }),
  };
}

function selectControl(c, sources) {
  const required = c.required !== false;
  const min = c.min_values ?? (required ? 1 : 0);
  const field = pickerField({
    title: c.placeholder || t('apps.choose'),
    kind: c.type,
    options: c.options || [],
    min: required ? Math.max(min, 1) : min,
    max: c.max_values ?? 1,
    selected: (c.options || []).filter((o) => o.default).map((o) => ({ value: o.value, label: o.label })),
    sources,
    channelTypes: c.channel_types,
  });
  return {
    el: field.el,
    required,
    focus: () => field.el.focus(),
    validate() {
      const n = field.get().length;
      if (required && n === 0) return t('apps.required');
      if (n && n < min) return tn('apps.pickAtLeast', min);
      return null;
    },
    collect: () => ({ type: c.type, custom_id: c.custom_id, values: field.get().map((s) => String(s.value)) }),
  };
}

function fileControl(c) {
  const required = !!c.required;
  const max = Math.min(c.max_values ?? 10, 10);
  const min = c.min_values ?? (required ? 1 : 0);
  let picked = [];
  const input = h('input', { type: 'file', multiple: max > 1, hidden: true });
  const names = h('span.cs-text.placeholder', { text: t('apps.noFile') });
  const btn = h('button.btn.ghost.file-pick', { type: 'button', onClick: () => input.click() }, icon('clip'), h('span', { text: t(max > 1 ? 'apps.chooseFiles' : 'apps.chooseFile') }));
  input.addEventListener('change', () => {
    picked = [...input.files].slice(0, max);
    names.textContent = picked.length ? picked.map((f) => `${f.name} (${formatBytes(f.size)})`).join(', ') : t('apps.noFile');
    names.classList.toggle('placeholder', !picked.length);
  });
  return {
    el: h('div.file-field', null, btn, names, input),
    required,
    focus: () => btn.focus(),
    validate() {
      if ((required || min > 0) && picked.length < Math.max(min, 1)) return t('apps.required');
      return null;
    },
    collect: (files) => {
      const values = picked.map((f) => {
        files.push(f);
        return String(files.length - 1);
      });
      return { type: 19, custom_id: c.custom_id, values };
    },
  };
}

function choiceControl(c) {
  const radio = c.type === 21;
  const required = c.required !== false;
  const min = radio ? (required ? 1 : 0) : (c.min_values ?? (required ? 1 : 0));
  const max = radio ? 1 : (c.max_values ?? (c.options || []).length);
  const name = `rf-${c.custom_id}-${Math.random().toString(36).slice(2, 8)}`;
  const inputs = (c.options || []).map((o) => {
    const input = h('input', { type: radio ? 'radio' : 'checkbox', name, value: o.value });
    input.checked = !!o.default;
    return { o, input };
  });
  const el = h('div.choice-group', { role: radio ? 'radiogroup' : 'group' }, inputs.map(({ o, input }) => h('label.choice', null,
    input, h('span', null, h('span', { text: o.label }), o.description ? h('small', { text: o.description }) : null))));
  const values = () => inputs.filter((x) => x.input.checked).map((x) => String(x.o.value));
  return {
    el,
    required,
    focus: () => inputs[0] && inputs[0].input.focus(),
    validate() {
      const n = values().length;
      if (n < min) return min > 1 ? tn('apps.pickAtLeast', min) : t('apps.required');
      if (n > max) return tn('apps.pickAtMost', max);
      return null;
    },
    collect: () => (radio
      ? { type: 21, custom_id: c.custom_id, value: values()[0] || null }
      : { type: 22, custom_id: c.custom_id, values: values() }),
  };
}

function checkboxControl(c) {
  const input = h('input', { type: 'checkbox' });
  input.checked = !!c.default;
  return {
    el: input,
    inline: true,
    required: false,
    focus: () => input.focus(),
    validate: () => null,
    collect: () => ({ type: 23, custom_id: c.custom_id, value: input.checked }),
  };
}

function controlFor(c, sources) {
  if (!c) return null;
  if (c.type === 4) return textControl(c);
  if (SELECTS.has(c.type)) return selectControl(c, sources);
  if (c.type === 19) return fileControl(c);
  if (c.type === 21 || c.type === 22) return choiceControl(c);
  if (c.type === 23) return checkboxControl(c);
  return null;
}

function fieldWrap(label, description, control) {
  const error = h('div.field-error', { hidden: true });
  const head = h('div.app-field-label', null,
    h('span', { text: label || '' }),
    control.required ? h('span.req', { text: '*', 'aria-hidden': 'true' }) : null);
  const el = control.inline
    ? h('label.app-field.inline', null, control.el, h('div', null, head, description ? h('small', { text: description }) : null), error)
    : h('div.app-field', null, head, description ? h('small.app-field-desc', { text: description }) : null, control.el, error);
  return { el, error };
}

/**
 * Formular einer App (INTERACTION_MODAL_CREATE).
 * submit(components, files) → Promise<{ ok, error }>
 */
export function openAppModal(data, { sources, markdown, appIcon, submit }) {
  const fields = [];
  for (const c of data.components || []) {
    if (!c) continue;
    if (c.type === 10) {
      fields.push({ el: h('div.comp-text', null, renderMarkdown(String(c.content || ''), markdown)), collect: () => (c.id != null ? { type: 10, id: c.id } : null) });
    } else if (c.type === 1) {
      const inner = (c.components || [])[0];
      const control = controlFor(inner, sources);
      if (!control) continue;
      const wrap = fieldWrap(inner.label, null, control);
      fields.push({ ...wrap, control, collect: (files) => ({ type: 1, ...(c.id != null ? { id: c.id } : {}), components: [control.collect(files)] }) });
    } else if (c.type === 18) {
      const control = controlFor(c.component, sources);
      if (!control) continue;
      const wrap = fieldWrap(c.label, c.description, control);
      fields.push({ ...wrap, control, collect: (files) => ({ type: 18, ...(c.id != null ? { id: c.id } : {}), component: control.collect(files) }) });
    }
  }

  const errorEl = h('div.form-error', { hidden: true, role: 'alert' });
  const app = data.application || {};
  let sending = false;
  return openModal({
    title: data.title || app.name || t('apps.title'),
    body: () => h('div.app-modal.form-stack', null,
      h('div.app-line', null, appIcon, h('span', { text: app.name || t('apps.title') })),
      fields.map((f) => f.el),
      errorEl),
    footer: ({ close }) => {
      const send = h('button.btn.primary', { type: 'button', text: t('apps.submit') });
      send.addEventListener('click', async () => {
        if (sending) return;
        let firstBad = null;
        for (const f of fields) {
          if (!f.control) continue;
          const problem = f.control.validate();
          f.error.hidden = !problem;
          f.error.textContent = problem || '';
          if (problem && !firstBad) firstBad = f.control;
        }
        if (firstBad) {
          firstBad.focus();
          return;
        }
        const files = [];
        const components = fields.map((f) => f.collect(files)).filter(Boolean);
        sending = true;
        send.disabled = true;
        send.replaceChildren(h('span.spinner.sm'));
        errorEl.hidden = true;
        let payload = null;
        try {
          payload = files.length ? await Promise.all(files.map(async (f) => ({ name: f.name || 'datei', mime: f.type || 'application/octet-stream', data: await fileToBase64(f) }))) : null;
        } catch {
          payload = null;
        }
        const r = await submit(components, payload);
        sending = false;
        send.disabled = false;
        send.textContent = t('apps.submit');
        if (r.ok) close();
        else {
          errorEl.hidden = false;
          errorEl.textContent = r.error || t('apps.failed');
        }
      });
      return [h('button.btn.ghost', { type: 'button', text: t('common.cancel'), onClick: () => close() }), send];
    },
  });
}
