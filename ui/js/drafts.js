// Angefangene Nachrichten. Sie bleiben auch nach dem Beenden erhalten, getrennt nach
// Konto und nur auf diesem Gerät.

import { store, loadJson, saveJson } from './store.js';
import { debounce } from './util.js';

const KEEP = 100;
const key = (account) => `rf.drafts.${account}`;

let owner = null;
/** Kanal → { text, tokens: [[„@name“, { wire, id, name }]] }, zuletzt geänderte hinten */
let drafts = new Map();

function mine() {
  const id = store.me ? store.me.id : null;
  if (id && id !== owner) {
    owner = id;
    const saved = loadJson(key(id), []);
    drafts = new Map((Array.isArray(saved) ? saved : []).filter(([cid, d]) => cid && d && typeof d.text === 'string'));
  }
  return drafts;
}

function save() {
  if (!owner) return;
  if (drafts.size) saveJson(key(owner), [...drafts].slice(-KEEP));
  else localStorage.removeItem(key(owner));
}

const saveSoon = debounce(save, 300);
// Beim Verlassen bleibt für die Verzögerung keine Zeit
document.addEventListener('visibilitychange', () => { if (document.hidden) save(); });
window.addEventListener('pagehide', save);

export const hasDraft = (cid) => !!store.me && mine().has(cid);

/** → { text, tokens } oder null */
export const getDraft = (cid) => (store.me && mine().get(cid)) || null;

/** Leerer Text verwirft den Entwurf. */
export function setDraft(cid, text, tokens = []) {
  if (!store.me) return;
  const list = mine();
  if ((list.get(cid) || { text: '' }).text === text) return;
  list.delete(cid);
  if (text.trim()) list.set(cid, { text, tokens });
  saveSoon();
}

/** Nach dem Abmelden bleibt nichts zurück. */
export function forgetDrafts(account) {
  if (!account) return;
  if (account === owner) {
    drafts = new Map();
    owner = null;
  }
  localStorage.removeItem(key(account));
}
