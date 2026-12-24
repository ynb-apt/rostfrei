// Anmeldebildschirm: offizielle Discord-Loginseite oder Token.

import { h } from '../util.js';
import { logoUrl } from '../appearance.js';
import { icon } from '../icons.js';
import { api, errorText } from '../api.js';
import { on } from '../store.js';
import { t, LANGUAGES, languageName, resolveLanguage } from '../i18n.js';
import { storedAccounts } from './account.js';

/**
 * language: aktuelle Spracheinstellung ('auto' oder ein Code);
 * onLanguage(code) wird aufgerufen, wenn jemand eine andere Sprache wählt.
 * proxyMode/onProxy(mode): Verbindung (Tor) – onProxy liefert false, wenn nichts geändert wurde.
 * onSwitchAccount(id): mit einem Konto weitermachen, das schon angemeldet ist (null: gerade nicht möglich)
 * onBack(): zurück zur Seite „Entsperren“, falls es noch einen gespeicherten Login gibt
 */
export function renderLogin(root, { message, language = 'auto', onLanguage, proxyMode = 'off', onProxy, onSwitchAccount, onBack } = {}) {
  const errorEl = h('div.login-error', { role: 'alert' });
  // Warum die Seite erscheint, steht oben: Unter dem Formular sähe man es auf kleinen Handys nicht
  const reason = message ? h('div.login-error', { role: 'alert', text: message }) : null;
  const setError = (text) => { reason?.remove(); errorEl.textContent = text || ''; };

  const webBtn = h('button.btn.primary.block', { type: 'button' }, icon('globe'), t('login.web'));
  const tokenInput = h('input.field', {
    type: 'password',
    placeholder: t('login.tokenPlaceholder'),
    autocomplete: 'off',
    spellcheck: 'false',
    autocapitalize: 'off',
    'aria-label': t('login.tokenLabel'),
  });
  const tokenBtn = h('button.btn', { type: 'submit' }, t('login.tokenSubmit'));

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
    webBtn.lastChild.textContent = t('login.webOpen');
    try {
      await api.startWebLogin();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
      webBtn.lastChild.textContent = t('login.web');
    }
  });

  const off = on('web-login', (res) => {
    setBusy(false, t('login.tokenSubmit'));
    webBtn.lastChild.textContent = t('login.web');
    if (res && !res.ok && res.error) setError(res.error);
  });

  const form = h('form.login-token', {
    onSubmit: async (e) => {
      e.preventDefault();
      if (busy) return;
      const token = tokenInput.value.trim();
      if (!token) return setError(t('login.tokenMissing'));
      setError('');
      setBusy(true, t('login.checking'));
      try {
        await api.loginToken(token);
        tokenInput.value = '';
      } catch (err) {
        setError(errorText(err));
        setBusy(false, t('login.tokenSubmit'));
      }
    },
  },
    h('div.row', null, tokenInput, tokenBtn),
    h('details.help', null,
      h('summary', { text: t('login.tokenHelp') }),
      h('ol', null,
        h('li', { text: t('login.tokenStep1') }),
        h('li', { text: t('login.tokenStep2') }),
        h('li', { text: t('login.tokenStep3') }),
        h('li', { text: t('login.tokenStep4') }),
      ),
      h('p.hint', { text: t('login.tokenWarning') }),
    ),
  );

  // Sprache gleich hier wählbar – falls die erkannte nicht passt
  const languageSelect = h('select.field', {
    'aria-label': t('settings.language.title'),
    onChange: () => { if (onLanguage) onLanguage(languageSelect.value); },
  }, [['auto', t('settings.language.auto', { language: languageName(resolveLanguage('auto')) })], ...LANGUAGES]
    .map(([code, name]) => h('option', { value: code, text: name, selected: code === language })));

  // Tor schon vor der Anmeldung – sonst sähe Discord bei der Anmeldung die echte IP-Adresse
  const proxyModes = ['off', 'tor', 'torBrowser', ...(proxyMode === 'custom' ? ['custom'] : [])];
  const proxySelect = h('select.field', {
    'aria-label': t('settings.proxy.mode'),
    onChange: async () => {
      if (onProxy && !(await onProxy(proxySelect.value))) proxySelect.value = proxyMode;
    },
  }, proxyModes.map((m) => h('option', { value: m, text: t(`settings.proxy.${m}`), selected: m === proxyMode })));

  const others = h('div.login-accounts', { hidden: true }, h('b', { text: t('accounts.title') }));
  if (onSwitchAccount) others.append(storedAccounts(onSwitchAccount, null, (n) => { others.hidden = !n; }), h('div.login-sep', { text: t('login.or') }));

  const card = h('div.login-card', null,
    onBack ? h('button.btn.small.login-back', { type: 'button', onClick: onBack }, icon('back'), t('common.back')) : null,
    h('div.login-head', null,
      h('img.app-logo', { src: logoUrl(), alt: '' }),
      h('h1', { text: 'Rostfrei' }),
      h('p', { text: t('app.tagline') }),
      reason),
    others,
    webBtn,
    h('p.hint', { text: t('login.webHint') }),
    h('div.login-sep', { text: t('login.or') }),
    form,
    errorEl,
    h('div.login-notice', null,
      h('b', { text: `${t('login.noticeLabel')} ` }),
      t('login.notice')),
    h('div.login-options', null,
      h('label.login-lang', null, icon('globe'), languageSelect),
      h(`label.login-lang.login-proxy${proxyMode !== 'off' ? '.on' : ''}`, { title: t('settings.proxy.title') }, icon('shield'), proxySelect)),
  );

  root.replaceChildren(h('div.login', null, card));
  return () => off();
}
