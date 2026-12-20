// Neue Umfrage: Frage, 2 bis 10 Antworten, Laufzeit und Mehrfachauswahl.

import { h } from '../util.js';
import { icon } from '../icons.js';
import { formDialog, field, checkRow } from './manage.js';
import { t, tn } from '../i18n.js';

/** Laufzeiten, die Discord anbietet (Stunden) */
const DURATIONS = [1, 4, 8, 24, 72, 168, 336];
const MAX_ANSWERS = 10;

function durationLabel(hours) {
  if (hours < 24) return tn('time.hours', hours);
  if (hours % 168 === 0) return tn('time.weeks', hours / 168);
  return tn('time.days', hours / 24);
}

/** Dialog; onSend(poll) sendet und darf werfen (die Meldung erscheint im Dialog). */
export function pollDialog(onSend) {
  const question = h('input.field', { type: 'text', maxlength: '300', autocomplete: 'off', placeholder: t('poll.questionPlaceholder') });
  const list = h('div.poll-edit-list');
  const addBtn = h('button.btn.ghost.small.poll-add', { type: 'button', onClick: () => addRow(true) }, icon('plus'), t('poll.addAnswer'));
  const rows = [];

  function update() {
    addBtn.hidden = rows.length >= MAX_ANSWERS;
    rows.forEach((r, i) => {
      const label = t('poll.answerN', { n: i + 1 });
      r.input.placeholder = label;
      r.input.setAttribute('aria-label', label);
      r.remove.disabled = rows.length <= 2;
    });
  }

  function addRow(focus = false) {
    if (rows.length >= MAX_ANSWERS) return;
    const input = h('input.field', { type: 'text', maxlength: '55', autocomplete: 'off' });
    const remove = h('button.icon-btn', { type: 'button', title: t('poll.removeAnswer'), 'aria-label': t('poll.removeAnswer') }, icon('x'));
    const row = { el: h('div.poll-edit-row', null, input, remove), input, remove };
    remove.addEventListener('click', () => {
      if (rows.length <= 2) return;
      rows.splice(rows.indexOf(row), 1);
      row.el.remove();
      update();
    });
    // Enter springt zur nächsten Antwort (und legt am Ende eine neue an)
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      const i = rows.indexOf(row);
      if (i < rows.length - 1) rows[i + 1].input.focus();
      else if (rows.length < MAX_ANSWERS) addRow(true);
    });
    rows.push(row);
    list.append(row.el);
    update();
    if (focus) input.focus();
  }
  addRow();
  addRow();

  const duration = h('select.field', null, DURATIONS.map((v) => h('option', { value: String(v), text: durationLabel(v), selected: v === 24 })));
  const multi = checkRow(t('poll.multiselect'), false, t('poll.multiselectHint'));

  return formDialog({
    title: t('poll.create'),
    fields: [
      field(t('poll.question'), question),
      h('div.form-label', null, h('span', { text: t('poll.answers') }), list, addBtn),
      field(t('poll.duration'), duration),
      multi.row,
    ],
    submitLabel: t('poll.send'),
    onSubmit: () => onSend({
      question: question.value,
      answers: rows.map((r) => ({ text: r.input.value })).filter((a) => a.text.trim()),
      duration: Number(duration.value),
      multiselect: multi.input.checked,
    }),
  });
}
