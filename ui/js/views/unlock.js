// Startseite, solange der Schlüssel zum verschlüsselt gespeicherten Login fehlt.

import { h } from '../util.js';
import { logoUrl } from '../appearance.js';
import { t } from '../i18n.js';

/** Ergebnis: Funktion, die einen neuen Stand (`rf:status`) anzeigt. */
export function renderUnlock(root, { onRetry, onLogin }) {
  const text = h('div', { role: 'status' });
  const retry = h('button.btn.primary.block', { type: 'button', onClick: onRetry });
  // Meist ist der Schlüssel sofort da: Zuerst erscheint nur das Logo.
  const body = h('div.unlock.quiet', null, text, retry,
    h('button.btn.block', { type: 'button', text: t('unlock.login'), onClick: onLogin }));
  root.replaceChildren(h('div.login', null, h('div.login-card', null,
    h('div.login-head', null, h('img.app-logo', { src: logoUrl(), alt: '' }), h('h1', { text: 'Rostfrei' })),
    body)));
  let first = true;
  return ({ state, detail }) => {
    const waiting = state === 'unlocking';
    const [why, ...rest] = (detail || '').split(': ');
    body.classList.toggle('quiet', waiting && first);
    first = false;
    const lines = waiting ? [t('unlock.waiting')] : [t('unlock.sealed'), t(`core.vault.${why}`, { detail: rest.join(': ') })];
    text.replaceChildren(...lines.map((line) => h('p', { text: line })));
    retry.hidden = waiting;
    retry.textContent = t(why === 'locked' ? 'unlock.open' : 'common.retry');
    if (!waiting) retry.focus();
  };
}
