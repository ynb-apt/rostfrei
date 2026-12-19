// Interaktionen mit Apps und Bots: offene Interaktionen (Knopf gedrückt,
// Befehl gesendet, Formular abgeschickt) und die Antworten über das Gateway.
//
// Jede Interaktion bekommt eine Nonce; Discord schickt sie in
// INTERACTION_SUCCESS / INTERACTION_FAILURE / INTERACTION_MODAL_CREATE zurück.

import { api, errorText } from './api.js';
import { makeNonce } from './util.js';
import { t } from './i18n.js';

/** Antwortet die App nicht, gilt die Interaktion als fehlgeschlagen. */
const TIMEOUT_MS = 15_000;
/** Formulare kommen manchmal erst nach INTERACTION_SUCCESS an. */
const MODAL_GRACE_MS = 30_000;
/** Befehlsindex: neu laden, wenn er älter ist (eigene Apps melden keine Änderungen). */
const INDEX_TTL_MS = 10 * 60_000;

const pending = new Map(); // nonce → { kind, channelId, messageId, applicationId, timer, done }
const recent = new Map(); // nonce → { channelId, applicationId, at }
const states = new Map(); // messageId → { busy, error }
const listeners = new Set();
const acWaiters = new Map(); // nonce → resolve(choices)
const indexCache = new Map(); // key → { at, promise }
let modalHandler = null;

/** Wird bei jeder Zustandsänderung einer Nachricht aufgerufen: fn(channelId, messageId). */
export function onStateChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Zustand der Komponenten einer Nachricht: { busy: custom_id|null, error: Text|null }. */
export function messageState(messageId) {
  return states.get(messageId) || null;
}

/** Fehlermeldung unter einer Nachricht ausblenden (z. B. beim nächsten Klick). */
function setState(channelId, messageId, state) {
  if (state) states.set(messageId, state);
  else states.delete(messageId);
  for (const fn of listeners) fn(channelId, messageId);
}

/** Öffnet Formulare von Apps: fn(modal, { channelId, applicationId }). */
export function setModalHandler(fn) {
  modalHandler = fn;
}

function failureText(code) {
  if (code === 2) return t('apps.timeout');
  return t('apps.failed');
}

function register(entry) {
  const nonce = makeNonce();
  entry.timer = setTimeout(() => finish(nonce, false, t('apps.noResponse')), entry.timeout || TIMEOUT_MS);
  pending.set(nonce, entry);
  return nonce;
}

function finish(nonce, ok, error = null) {
  const e = pending.get(nonce);
  if (!e) return;
  clearTimeout(e.timer);
  pending.delete(nonce);
  if (ok) {
    recent.set(nonce, { channelId: e.channelId, applicationId: e.applicationId, at: Date.now() });
    for (const [n, r] of recent) if (Date.now() - r.at > MODAL_GRACE_MS) recent.delete(n);
  }
  if (e.messageId) setState(e.channelId, e.messageId, ok ? null : { busy: null, error });
  if (e.done) e.done({ ok, error });
}

/** Läuft gerade eine Interaktion für diese Nachricht? */
export function isBusy(messageId) {
  const s = states.get(messageId);
  return !!(s && s.busy);
}

/** App einer Nachricht (für Interaktionen mit ihren Komponenten). */
export function applicationOf(m) {
  if (m.application_id) return m.application_id;
  // Gewöhnliche Bot-Nachricht: Bot-ID = App-ID
  return m.author && m.author.bot && !m.webhook_id ? m.author.id : null;
}

/** Knopf gedrückt oder Auswahl getroffen. */
export async function clickComponent(m, component, values = null) {
  const applicationId = applicationOf(m);
  if (!applicationId || isBusy(m.id)) return;
  const nonce = register({ kind: 'component', channelId: m.channel_id, messageId: m.id, applicationId });
  setState(m.channel_id, m.id, { busy: component.custom_id, error: null });
  try {
    await api.clickComponent(m.channel_id, m.id, m.flags || 0, applicationId, component.type, component.custom_id, values, nonce);
  } catch (err) {
    finish(nonce, false, errorText(err));
  }
}

/** Befehl ausführen; das Ergebnis ({ ok, error }) kommt, sobald die App antwortet. */
export function runCommand({ channelId, applicationId, command, options, targetId = null, files = null }) {
  return new Promise((resolve) => {
    const nonce = register({ kind: 'command', channelId, applicationId, done: resolve });
    api.runCommand(channelId, applicationId, command, options, targetId, files, nonce)
      .catch((err) => finish(nonce, false, errorText(err)));
  });
}

/** Formular absenden; Ergebnis wie bei runCommand. */
export function submitModal({ channelId, applicationId, modal, components, files = null }) {
  return new Promise((resolve) => {
    const nonce = register({ kind: 'modal', channelId, applicationId, done: resolve });
    api.submitModal(channelId, applicationId, modal.id, modal.custom_id, components, files, nonce)
      .catch((err) => finish(nonce, false, errorText(err)));
  });
}

/** Vorschläge einer App für die gerade getippte Option; null, wenn keine kommen. */
export async function autocomplete({ channelId, applicationId, command, options }) {
  const nonce = makeNonce();
  const result = new Promise((resolve) => {
    acWaiters.set(nonce, resolve);
    setTimeout(() => { if (acWaiters.delete(nonce)) resolve(null); }, 4000);
  });
  try {
    await api.commandAutocomplete(channelId, applicationId, command, options, nonce);
  } catch {
    acWaiters.delete(nonce);
    return null;
  }
  return result;
}

/** Befehle der Apps in diesem Kanal (zwischengespeichert). */
export function commandIndex(channel) {
  const key = channel.isDm ? `c${channel.id}` : `g${channel.guildId}`;
  const hit = indexCache.get(key);
  if (hit && Date.now() - hit.at < INDEX_TTL_MS) return hit.promise;
  const entry = { at: Date.now(), promise: null, value: undefined };
  entry.promise = api.commandIndex(channel.id).then((v) => {
    entry.value = v;
    return v;
  }, (err) => {
    indexCache.delete(key);
    throw err;
  });
  indexCache.set(key, entry);
  return entry.promise;
}

/** Schon geladener Befehlsindex (oder undefined). */
export function cachedIndex(channel) {
  const hit = indexCache.get(channel.isDm ? `c${channel.id}` : `g${channel.guildId}`);
  return hit && Date.now() - hit.at < INDEX_TTL_MS ? hit.value : undefined;
}

// ------------------------------------------------------- Gateway-Ereignisse

export function onInteractionEvent({ kind, nonce, reason_code: code }) {
  if (!nonce || !pending.has(nonce)) return;
  if (kind === 'success') finish(nonce, true);
  else if (kind === 'failure') finish(nonce, false, failureText(code));
  else if (kind === 'unsupported') finish(nonce, false, t('apps.unsupportedModal'));
}

export function onModal(modal) {
  const own = modal.nonce && (pending.get(modal.nonce) || recent.get(modal.nonce));
  // Nur Formulare als Antwort auf eigene Interaktionen öffnen
  if (!own) return;
  if (pending.has(modal.nonce)) finish(modal.nonce, true);
  recent.delete(modal.nonce);
  if (modalHandler) {
    modalHandler(modal, {
      channelId: modal.channel_id || own.channelId,
      applicationId: (modal.application && modal.application.id) || own.applicationId,
    });
  }
}

export function onAutocomplete({ nonce, choices }) {
  const resolve = acWaiters.get(nonce);
  if (!resolve) return;
  acWaiters.delete(nonce);
  resolve(Array.isArray(choices) ? choices : []);
}

export function onIndexUpdate({ guild_id: gid }) {
  if (gid) indexCache.delete(`g${gid}`);
}
