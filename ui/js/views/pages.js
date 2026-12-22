// Fenster mit mehreren Seiten (Server- und Kanaleinstellungen): die Bereiche
// stehen links, auf dem Handy oben. Seiten dürfen Daten nachladen und haben bei
// Bedarf eine Speicherleiste.

import { h } from '../util.js';
import { icon } from '../icons.js';
import { modal, confirmDialog, toast } from './overlay.js';
import { errorText } from '../api.js';
import { t } from '../i18n.js';

/**
 * pages: [{ id, label, build(ctx) → Element oder Promise }].
 * ctx: { dlg, go(id), show(build), reload(), setUnsaved(fn) }
 */
export function pagesDialog({ title, pages, start = null, onClose }) {
  const bar = h('div.settings-tabs', { role: 'tablist', 'aria-label': t('settings.sections') });
  const panel = h('div.settings-panel', { role: 'tabpanel' });
  let current = null;
  let shown = null;
  let seq = 0;
  let unsaved = () => false;

  const mayLeave = async () => !unsaved() || confirmDialog({
    title: t('pages.discardTitle'), text: t('pages.unsaved'), confirmLabel: t('pages.discard'), danger: true,
  });

  const dlg = modal({
    title,
    body: h('div.settings', null, bar, panel),
    onClose: () => {
      seq++;
      if (onClose) onClose();
    },
    beforeClose: (force) => {
      if (!unsaved()) return true;
      mayLeave().then((ok) => { if (ok) force(); });
      return false;
    },
  });
  dlg.card.classList.add('settings-modal');

  function drawTabs() {
    bar.replaceChildren(...pages.map((p) => h(`button${p.id === current ? '.on' : ''}`, {
      type: 'button', role: 'tab', 'aria-selected': String(p.id === current), text: p.label,
      onClick: async () => { if (await mayLeave()) ctx.go(p.id); },
    })));
    bar.querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  async function render(build, keepScroll = false) {
    const mine = ++seq;
    const body = panel.closest('.modal-body');
    const y = body ? body.scrollTop : 0;
    unsaved = () => false;
    shown = build;
    let content;
    const wait = setTimeout(() => { if (mine === seq) panel.replaceChildren(h('div.panel-empty', null, h('span.spinner'))); }, 120);
    try {
      content = await build(ctx);
    } catch (err) {
      content = h('div.panel-empty', null, h('p.form-error', { role: 'alert', text: errorText(err) }),
        h('button.btn.small', { type: 'button', text: t('common.retry'), onClick: () => render(build) }));
    }
    clearTimeout(wait);
    if (mine !== seq || !panel.isConnected) return;
    panel.replaceChildren(content);
    if (body) body.scrollTop = keepScroll ? y : 0;
  }

  const ctx = {
    dlg,
    go(id) {
      const page = pages.find((p) => p.id === id) || pages[0];
      current = page.id;
      drawTabs();
      return render(page.build);
    },
    /** Unterseite zeigen, z. B. eine einzelne Rolle */
    show: (build) => render(build),
    reload: () => render(shown, true),
    setUnsaved(fn) { unsaved = fn; },
    mayLeave,
  };
  ctx.go(start);
  return ctx;
}

/** Kopf einer Unterseite mit Zurück-Knopf. */
export function backHead(ctx, title, onBack) {
  return h('div.page-back', null,
    h('button.icon-btn', { type: 'button', title: t('common.back'), 'aria-label': t('common.back'), onClick: async () => { if (await ctx.mayLeave()) onBack(); } }, icon('back')),
    h('h3', { text: title }));
}

/** Eigene Bedienelemente melden damit eine Änderung an die Speicherleiste. */
export const changed = (el) => el.dispatchEvent(new Event('change', { bubbles: true }));

/** Nur geänderte Werte: [[Feld, neu, alt], …]. undefined heißt unverändert; ohne alten Wert zählt jeder neue. */
export function diffOf(rows) {
  const text = (v) => (v && typeof v === 'object' ? JSON.stringify(v) : String(v ?? ''));
  return Object.fromEntries(rows.filter(([, now, ...old]) => now !== undefined && (!old.length || text(now) !== text(old[0]))).map(([key, now]) => [key, now]));
}

/**
 * Seite mit Speicherleiste. changes() liefert die geänderten Werte ({} = nichts zu
 * tun), save(werte) speichert sie und darf werfen (false: abgebrochen); danach folgt after().
 */
export function savePage(ctx, { content, changes, save, okText = t('server.saved'), after = ctx.reload }) {
  const error = h('p.form-error', { role: 'alert', hidden: true });
  const saveBtn = h('button.btn.primary.small', { type: 'submit', text: t('common.save') });
  const bar = h('div.save-bar', { hidden: true },
    h('span', { text: t('pages.unsaved') }),
    h('button.btn.ghost.small', { type: 'button', text: t('pages.reset'), onClick: () => ctx.reload() }),
    saveBtn);
  const update = () => { bar.hidden = !Object.keys(changes()).length; };
  const form = h('form.form-dialog', {
    onInput: update,
    onChange: update,
    onSubmit: async (e) => {
      e.preventDefault();
      const values = changes();
      if (saveBtn.disabled || !Object.keys(values).length) return;
      saveBtn.disabled = true;
      error.hidden = true;
      try {
        if (await save(values) === false) return;
        bar.hidden = true;
        toast(okText);
        after();
      } catch (err) {
        error.textContent = errorText(err);
        error.hidden = false;
        error.scrollIntoView({ block: 'nearest' });
      } finally {
        saveBtn.disabled = false;
      }
    },
  }, content, error, bar);
  ctx.setUnsaved(() => form.isConnected && !bar.hidden);
  return form;
}

/** Abschnitt mit Überschrift (wie in den App-Einstellungen). */
export function group(title, ...children) {
  return h('section.settings-group', null, h('h3', { text: title }), h('div.group-body', null, children));
}

/** Zeile mit Schalter; onToggle(wert) darf werfen – dann springt der Schalter zurück. */
export function switchRow(title, desc, checked, onToggle, disabled = false) {
  const input = h('input', { type: 'checkbox', checked: !!checked, disabled });
  input.addEventListener('change', async () => {
    if (!onToggle) return;
    input.disabled = true;
    try {
      if (await onToggle(input.checked) === false) input.checked = !input.checked;
    } catch (err) {
      input.checked = !input.checked;
      toast(errorText(err), 'error', 6000);
    }
    input.disabled = false;
  });
  const row = h('label.setting', null,
    h('div.label', null, h('b', { text: title }), desc ? h('small', { text: desc }) : null),
    h('span.switch', null, input, h('span')));
  return { row, input };
}
