// Serverregeln (Mitgliedschaftsprüfung): Manche Server lassen neue Mitglieder erst
// schreiben, wenn sie die Regeln bestätigt (und ggf. Fragen beantwortet) haben.

import { h } from '../util.js';
import { icon } from '../icons.js';
import { modal, toast } from './overlay.js';
import { renderMarkdown } from '../markdown.js';
import { store } from '../store.js';
import { api, errorText } from '../api.js';
import { t } from '../i18n.js';

const TEXT_MAX = { TEXT_INPUT: 150, PARAGRAPH: 1000 };

function mdContext() {
  return {
    mentionNames: {},
    roles: {},
    meId: store.me ? store.me.id : null,
    channelName: (id) => (store.channel(id) || {}).name || null,
  };
}

/** Dialog mit den Regeln; `inviteCode`, wenn man gerade über eine Einladung beitritt. */
export function rulesDialog(guildId, { inviteCode = null, guildName = null, onClose = null } = {}) {
  const content = h('div.rules-form', { 'aria-live': 'polite' }, h('div.panel-empty', null, h('span.spinner')));
  const error = h('p.form-error', { role: 'alert', hidden: true });
  const formId = `rf-rules-${guildId}`;
  let submitBtn;
  /** je Feld: () => Antwort (true, Text, Index oder null) */
  let readers = [];
  let fields = [];

  const name = guildName || (store.guild(guildId) || {}).name || '';
  const dlg = modal({
    title: name ? t('rules.titleIn', { server: name }) : t('rules.title'),
    wide: true,
    onClose: onClose || undefined,
    body: h('form.form-dialog', { id: formId, onSubmit: (e) => { e.preventDefault(); submit(); } }, content, error),
    footer: ({ close }) => [
      h('button.btn.ghost', { type: 'button', text: t('rules.later'), onClick: () => close() }),
      submitBtn = h('button.btn.primary', { type: 'submit', form: formId, disabled: true, text: t('rules.submit') }),
    ],
  });

  function ready() {
    return fields.every((f, i) => {
      if (!f.required) return true;
      const a = readers[i]();
      return f.kind === 'TERMS' ? a === true : f.kind === 'MULTIPLE_CHOICE' ? a != null : !!a;
    });
  }
  const update = () => { if (submitBtn) submitBtn.disabled = !ready(); };

  function fieldEl(f, i) {
    const label = h('span.rules-label', null, f.label || t('rules.field'), f.required ? h('i.req', { 'aria-hidden': 'true', text: ' *' }) : null);
    const desc = f.description ? h('small.hint', { text: f.description }) : null;
    if (f.kind === 'TERMS') {
      const box = h('input', { type: 'checkbox', onChange: update });
      readers[i] = () => box.checked;
      return h('fieldset.rules-field.rules-terms', null,
        h('legend', null, label), desc,
        h('ol.rules-list', null, f.values.map((v) => h('li', null, renderMarkdown(v, mdContext())))),
        h('label.check-row', null, box, h('span', null, h('b', { text: t('rules.agree') }))));
    }
    if (f.kind === 'MULTIPLE_CHOICE') {
      const group = `rf-choice-${guildId}-${i}`;
      const radios = f.choices.map((c, j) => {
        const r = h('input', { type: 'radio', name: group, value: String(j), onChange: update });
        return { r, row: h('label.check-row', null, r, h('span', { text: c })) };
      });
      readers[i] = () => {
        const hit = radios.findIndex((x) => x.r.checked);
        return hit === -1 ? null : hit;
      };
      return h('fieldset.rules-field', null, h('legend', null, label), desc, radios.map((x) => x.row));
    }
    const long = f.kind === 'PARAGRAPH';
    const input = h(long ? 'textarea.field' : 'input.field', {
      type: long ? null : 'text', rows: long ? '4' : null, maxlength: String(TEXT_MAX[f.kind] || 150),
      placeholder: f.placeholder || '', autocomplete: 'off', onInput: update,
    });
    readers[i] = () => input.value.trim();
    return h('label.form-label.rules-field', null, label, desc, input);
  }

  async function load() {
    try {
      const info = await api.getMemberVerification(guildId, inviteCode);
      if (!dlg.card.isConnected) return;
      fields = info.fields || [];
      readers = [];
      if (!info.supported || !fields.length) {
        content.replaceChildren(h('div.rules-unsupported', null, icon('warn'), h('p', { text: t('rules.unsupported') })));
        return;
      }
      // replaceChildren schreibt null als Text hin – daher vorher aussieben
      content.replaceChildren(...[
        info.description ? h('div.rules-desc', null, renderMarkdown(info.description, mdContext())) : null,
        ...fields.map(fieldEl),
        info.manual ? h('p.hint.rules-manual', { text: t('rules.manualNote') }) : null,
      ].filter(Boolean));
      update();
    } catch (err) {
      if (!dlg.card.isConnected) return;
      content.replaceChildren(h('div.list-empty.error', { text: errorText(err) }));
    }
  }

  async function submit() {
    if (!submitBtn || submitBtn.disabled || !ready()) return;
    submitBtn.disabled = true;
    error.hidden = true;
    try {
      const answers = fields.map((f, i) => {
        const a = readers[i]();
        return a === '' ? null : a;
      });
      const approved = await api.submitMemberVerification(guildId, answers, inviteCode);
      toast(approved ? t('rules.done') : t('rules.submitted'), 'info', approved ? 4000 : 8000);
      dlg.close();
    } catch (err) {
      error.textContent = errorText(err);
      error.hidden = false;
      update();
    }
  }

  load();
  return dlg;
}

/** Hinweis statt des Eingabefelds in Servern, deren Regeln noch offen sind. */
export function pendingBar(guild) {
  return h('div.request-bar.pending-bar', { role: 'region', 'aria-label': t('rules.title') },
    h('div.request-bar-text', null,
      h('b', { text: t('rules.pendingTitle') }),
      h('span', { text: t('rules.pendingText') })),
    h('div.request-bar-actions', null,
      h('button.btn.primary', { type: 'button', text: t('rules.open'), onClick: () => rulesDialog(guild.id, { guildName: guild.name }) })));
}
