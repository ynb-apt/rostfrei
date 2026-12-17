// Anmeldebildschirm: offizielle Discord-Loginseite oder Token.

import { h } from '../util.js';
import { logoUrl } from '../appearance.js';
import { icon } from '../icons.js';
import { api, errorText } from '../api.js';
import { on } from '../store.js';

export function renderLogin(root, { message } = {}) {
  const errorEl = h('div.login-error', { role: 'alert', text: message || '' });
  const setError = (t) => { errorEl.textContent = t || ''; };

  const webBtn = h('button.btn.primary.block', { type: 'button' }, icon('globe'), 'Mit Discord anmelden');
  const tokenInput = h('input.field', {
    type: 'password',
    placeholder: 'Token einfügen',
    autocomplete: 'off',
    spellcheck: 'false',
    autocapitalize: 'off',
    'aria-label': 'Discord-Token',
  });
  const tokenBtn = h('button.btn', { type: 'submit' }, 'Anmelden');

  let busy = false;
  const setBusy = (b, label) => {
    busy = b;
    webBtn.disabled = b;
    tokenBtn.disabled = b;
    if (label) tokenBtn.textContent = label;
  };

  webBtn.addEventListener('click', async () => {
    if (busy) return;
    setError('');
    setBusy(true);
    webBtn.lastChild.textContent = 'Anmeldefenster ist geöffnet …';
    try {
      await api.startWebLogin();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
      webBtn.lastChild.textContent = 'Mit Discord anmelden';
    }
  });

  const off = on('web-login', (res) => {
    setBusy(false, 'Anmelden');
    webBtn.lastChild.textContent = 'Mit Discord anmelden';
    if (res && !res.ok && res.error) setError(res.error);
  });

  const form = h('form.login-token', {
    onSubmit: async (e) => {
      e.preventDefault();
      if (busy) return;
      const token = tokenInput.value.trim();
      if (!token) return setError('Bitte einen Token einfügen.');
      setError('');
      setBusy(true, 'Prüfe …');
      try {
        await api.loginToken(token);
        tokenInput.value = '';
      } catch (err) {
        setError(errorText(err));
        setBusy(false, 'Anmelden');
      }
    },
  },
    h('div.row', null, tokenInput, tokenBtn),
    h('details.help', null,
      h('summary', { text: 'Wo finde ich meinen Token?' }),
      h('ol', null,
        h('li', { text: 'Öffne discord.com/app am PC im Browser und melde dich an.' }),
        h('li', { text: 'Entwicklerwerkzeuge öffnen (F12) → Reiter „Netzwerk“ / „Network“.' }),
        h('li', { text: 'Seite neu laden, eine Anfrage an „api/v9/…“ anklicken.' }),
        h('li', { text: 'Unter „Request Headers“ den Wert von „Authorization“ kopieren.' }),
      ),
      h('p.hint', { text: 'Gib deinen Token niemals weiter – er gewährt vollen Zugriff auf dein Konto. Rostfrei speichert ihn nur lokal auf diesem Gerät.' }),
    ),
  );

  const card = h('div.login-card', null,
    h('div.login-head', null,
      h('img.app-logo', { src: logoUrl(), alt: '' }),
      h('h1', { text: 'Rostfrei' }),
      h('p', { text: 'Schneller, datensparsamer Discord-Client' })),
    webBtn,
    h('p.hint', { text: 'Öffnet die offizielle Discord-Anmeldeseite in einem abgeschotteten Fenster. Captcha, Zwei-Faktor und Passkeys funktionieren wie gewohnt.' }),
    h('div.login-sep', { text: 'oder' }),
    form,
    errorEl,
    h('div.login-notice', null,
      h('b', { text: 'Hinweis: ' }),
      'Rostfrei ist ein inoffizieller Client. Discords Nutzungsbedingungen erlauben keine Drittanbieter-Clients – eine Sperre ist unwahrscheinlich, aber möglich. Rostfrei sendet keine Telemetrie und lädt keine Tracker.'),
  );

  root.replaceChildren(h('div.login', null, card));
  return () => off();
}
