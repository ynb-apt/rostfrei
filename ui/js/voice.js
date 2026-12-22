// Anrufe und Sprachkanäle: Zustand, Befehle und Tasten. Ton läuft komplett im
// Rust-Kern; hier kommen nur Meldungen an. Die Darstellung liegt in views/call.js,
// Kamera und Bildschirm in video.js.

import { api, listen, errorText } from './api.js';
import { store, emit } from './store.js';
import { t } from './i18n.js';
import { toast } from './views/overlay.js';
import { codecs, onVideoControl, stopCapture, syncVideo } from './video.js';

const IDLE = { status: 'idle', channel_id: null, guild_id: null, streams: [], videos: [], muted: false, deafened: false };

export const voice = {
  /** Eigener Anruf (siehe `view` in voice.rs) */
  state: { ...IDLE },
  /** Kanal-ID → laufender Anruf in Direktnachrichten und Gruppen */
  calls: new Map(),
  /** Wer gerade zu hören ist (Nutzer-IDs) */
  speaking: new Set(),
  ping: null,
  loss: 0,
  /** Seit dem letzten Öffnen aufgetretene Gerätefehler */
  device: { input: null, output: null },
};

export const inCall = () => voice.state.status !== 'idle';
export const isIn = (channelId) => inCall() && voice.state.channel_id === channelId;
export const isMuted = () => voice.state.muted || voice.state.deafened;
export const isVoiceKind = (c) => !!c && !c.isDm && (c.kind === 2 || c.kind === 13);
export const isStage = (c) => !!c && !c.isDm && c.kind === 13;

/** Teilnehmer eines Sprachkanals bzw. Anrufs. */
export function callMembers(channel) {
  if (!channel) return [];
  if (channel.isDm) return (voice.calls.get(channel.id) || {}).members || [];
  return channel.voice || [];
}

/** Eigene Übertragung bzw. die einer Person, die man ansieht. */
export const streamOf = (userId) => voice.state.streams.find((s) => s.user_id === userId) || null;
export const ownStream = () => voice.state.streams.find((s) => s.own) || null;
/** Videoströme (Kamera) einer Person im Anruf bzw. einer Übertragung */
export const videoOf = (userId, link) => voice.state.videos.find((v) => v.user_id === userId && v.link === link) || null;

function fail(err) {
  toast(errorText(err), 'error', 6000);
}

let joining = false;

/** Sprachkanal oder Anruf betreten. ring: bei den anderen klingeln lassen. */
export async function join(channelId, { ring = false } = {}) {
  if (joining || isIn(channelId)) return isIn(channelId);
  joining = true;
  try {
    await api.voiceJoin(channelId, ring, await codecs());
    return true;
  } catch (err) {
    fail(err);
    return false;
  } finally {
    joining = false;
  }
}

export function leave() {
  stopCapture();
  return api.voiceLeave().catch(fail);
}

export const toggleMute = () => api.voiceMute({ muted: !isMuted() }).catch(fail);
export const toggleDeafen = () => api.voiceMute({ deafened: !voice.state.deafened }).catch(fail);

export async function decline(channelId) {
  // Sofort wegräumen, der Rest folgt mit CALL_UPDATE
  const call = voice.calls.get(channelId);
  if (call) {
    call.incoming = false;
    emit('calls');
  }
  await api.voiceStopRinging(channelId).catch(fail);
}

/** Lautstärke einer Person nur für einen selbst: { volume: 0…2, muted } */
export function userVolume(userId, stream = false) {
  const v = (store.settings.voiceUsers || {})[stream ? `stream:${userId}` : userId];
  return { volume: v ? v.volume : 1, muted: !!(v && v.muted) };
}

const pending = new Map();
/** Regler liefern viele Werte: nur den jeweils neuesten übertragen. */
export function setUserVolume(userId, stream, change) {
  const key = stream ? `stream:${userId}` : userId;
  const next = { ...userVolume(userId, stream), ...change };
  store.settings.voiceUsers = { ...(store.settings.voiceUsers || {}), [key]: next };
  const running = pending.has(key);
  pending.set(key, next);
  if (running) return;
  (async () => {
    while (pending.get(key)) {
      const v = pending.get(key);
      pending.set(key, null);
      try {
        await api.voiceUserVolume(userId, stream, v.volume, v.muted);
      } catch (err) {
        fail(err);
      }
    }
    pending.delete(key);
    emit('voice');
  })();
}

// ------------------------------------------------------------------- Tasten

let keyDown = false;

function setKey(down) {
  if (keyDown === down) return;
  keyDown = down;
  api.voiceKey(down).catch(() => {});
}

const typing = (el) => !!el && (el.isContentEditable || /^(input|textarea|select)$/i.test(el.tagName));

document.addEventListener('keydown', (e) => {
  if (!inCall()) return;
  const s = store.settings;
  if (s.voiceMode === 'push' && e.code === s.voicePushKey) {
    // Buchstaben und Leertaste gehören beim Tippen dem Textfeld
    if (typing(e.target) && e.key.length === 1) return;
    if (e.key.length === 1) e.preventDefault();
    setKey(true);
    return;
  }
  // Wie in Discords Client: Strg+Umschalt+M stumm, Strg+Umschalt+D taub
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && !e.repeat && (e.code === 'KeyM' || e.code === 'KeyD')) {
    e.preventDefault();
    if (e.code === 'KeyM') toggleMute();
    else toggleDeafen();
  }
});
document.addEventListener('keyup', (e) => {
  if (e.code === store.settings.voicePushKey) setKey(false);
});
window.addEventListener('blur', () => setKey(false));

/** Auf dem Handy und per Maus: Knopf zum Halten. */
export function holdToTalk(button) {
  const down = (e) => {
    e.preventDefault();
    button.setPointerCapture?.(e.pointerId);
    setKey(true);
  };
  button.addEventListener('pointerdown', down);
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) button.addEventListener(ev, () => setKey(false));
  button.addEventListener('contextmenu', (e) => e.preventDefault());
}

// --------------------------------------------------------------- Ereignisse

function setState(next) {
  const before = voice.state;
  voice.state = next && next.status ? next : { ...IDLE };
  if (voice.state.status === 'idle' && before.status !== 'idle') {
    voice.speaking = new Set();
    voice.ping = null;
    voice.loss = 0;
    setKey(false);
    stopCapture();
  }
  syncVideo(voice.state);
  emit('voice');
}

function setCalls(list) {
  voice.calls = new Map((Array.isArray(list) ? list : []).map((c) => [c.channel_id, c]));
  emit('calls');
}

export async function initVoice() {
  await Promise.all([
    listen('rf:voice', setState),
    listen('rf:calls', setCalls),
    listen('rf:speaking', ({ link, users }) => {
      if (link !== voice.state.link) return;
      voice.speaking = new Set(users);
      emit('voice-speaking');
    }),
    listen('rf:voice_stats', ({ link, ping, loss }) => {
      if (link !== voice.state.link) return;
      voice.ping = ping;
      voice.loss = loss;
      emit('voice-stats');
    }),
    listen('rf:voice_level', (l) => emit('voice-level', l)),
    listen('rf:voice_device', (d) => {
      voice.device = d;
      if (d.input && inCall()) toast(t('voice.microphoneFailed', { reason: d.input }), 'error', 8000);
      if (d.output && inCall()) toast(t('voice.speakerFailed', { reason: d.output }), 'error', 8000);
      emit('voice-device');
    }),
    listen('rf:voice_error', ({ text }) => toast(text, 'error', 8000)),
    listen('rf:voice_effect', (e) => emit('voice-effect', e)),
    // „Annehmen“ in der Android-Mitteilung
    listen('rf:voice_accept', ({ channel_id: id }) => emit('voice-accept', id)),
    listen('rf:video_control', onVideoControl),
  ]);
}

/** Nach dem (Neu-)Laden der Oberfläche: Der Anruf läuft im Rust-Kern einfach weiter. */
export async function loadVoice() {
  const [state, calls] = await Promise.all([api.voiceState().catch(() => null), api.getCalls().catch(() => [])]);
  setState(state);
  setCalls(calls);
}
