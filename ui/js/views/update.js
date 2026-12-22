// Nach einer neuen Version sehen – nur auf Wunsch, denn das fragt bei GitHub
// nach (mit eingeschaltetem Proxy über Tor). Geladen oder installiert wird nichts.

import { api, errorText } from '../api.js';
import { h } from '../util.js';
import { icon } from '../icons.js';
import { store } from '../store.js';
import { t } from '../i18n.js';

const SEEN = 'rf.updateSeen';
const LAST = 'rf.updateCheck';
const DAY = 86_400_000;

/** Ist a neuer als b? („1.10.0“ > „1.9.2“) */
export function newer(a, b) {
  const parts = (v) => String(v).replace(/^v/, '').split(/[.-]/).slice(0, 3).map((n) => parseInt(n, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

function showCard(version, url) {
  const card = h('div.toast.download-card', { role: 'status' },
    h('div.download-text', null, h('b', { text: t('update.available', { version }) }), h('small', { text: t('update.where') })),
    h('button.link-btn', { type: 'button', text: t('update.view'), onClick: () => { api.openExternal(url).catch(() => {}); card.remove(); } }),
    h('button.icon-btn', { type: 'button', title: t('common.close'), 'aria-label': t('common.close'), onClick: () => { localStorage.setItem(SEEN, version); card.remove(); } }, icon('x')));
  document.getElementById('toast-root').append(card);
}

/** Fragt nach und liefert das Ergebnis als Satz; loud: auch schon weggeklickte Versionen zeigen */
export async function checkForUpdate(loud = false) {
  let latest;
  try {
    latest = await api.latestRelease();
  } catch (err) {
    return t('update.failed', { error: errorText(err) });
  }
  localStorage.setItem(LAST, String(Date.now()));
  if (!newer(latest.version, store.version)) return t('update.current');
  if (loud || localStorage.getItem(SEEN) !== latest.version) showCard(latest.version, latest.url);
  return t('update.available', { version: latest.version });
}

/** Einmal am Tag, solange die Einstellung an ist. */
export function startUpdateChecks() {
  const due = () => store.settings.checkUpdates && Date.now() - Number(localStorage.getItem(LAST) || 0) > DAY;
  const run = () => { if (due()) checkForUpdate(); };
  setTimeout(run, 15_000);
  setInterval(run, 3_600_000);
}
