// Zweite Bestätigung, die Discord vor heiklen Schritten verlangt (Server löschen,
// Passwort ändern …). Code oder Passwort gehen über den Rust-Kern nur an Discord
// und werden nirgends gespeichert.

import { h } from '../util.js';
import { modal } from './overlay.js';
import { formDialog, field, selectInput, guard } from './form.js';
import { api } from '../api.js';
import { t } from '../i18n.js';

const KINDS = ['totp', 'sms', 'backup', 'password'];

/** request: { ticket, methods } aus der Antwort von Discord → true, sobald bestätigt. */
export function askMfa({ ticket, methods = [] }) {
  const offered = new Set(methods.map((m) => m.type));
  if (methods.some((m) => m.backup_codes_allowed)) offered.add('backup');
  const kinds = KINDS.filter((k) => offered.has(k));
  return new Promise((resolve) => {
    if (!kinds.length) {
      modal({ title: t('mfa.title'), body: h('p', { text: t('mfa.keyOnly') }), onClose: () => resolve(false) });
      return;
    }
    let ok = false;
    const kind = selectInput(kinds.map((k) => [k, t(`mfa.${k}`)]), kinds[0]);
    const input = h('input.field', { autocomplete: 'one-time-code', maxlength: '200', required: true, 'aria-label': t('mfa.title') });
    const send = h('button.btn.small', { type: 'button', text: t('mfa.sendCode'), onClick: () => guard(() => api.sendMfaSms(ticket), t('mfa.codeSent')) });
    const follow = () => {
      input.type = kind.value === 'password' ? 'password' : 'text';
      input.autocomplete = kind.value === 'password' ? 'current-password' : 'one-time-code';
      input.inputMode = ['totp', 'sms'].includes(kind.value) ? 'numeric' : 'text';
      send.hidden = kind.value !== 'sms';
    };
    kind.addEventListener('change', follow);
    follow();
    const dlg = formDialog({
      title: t('mfa.title'),
      intro: t('mfa.intro'),
      fields: [kinds.length > 1 ? field(t('mfa.method'), kind) : h('div.form-label', null, h('span', { text: t(`mfa.${kinds[0]}`) })), input, send],
      submitLabel: t('mfa.confirm'),
      onSubmit: async () => {
        await api.confirmMfa(ticket, kind.value, input.value);
        ok = true;
      },
      onClose: () => resolve(ok),
    });
    setTimeout(() => { if (dlg.card.isConnected) input.focus(); }, 40);
  });
}
