// Sprachnachricht aufnehmen: ersetzt die Eingabezeile, solange aufgenommen
// oder angehört wird. Das Mikrofon liest der Rust-Kern (überall gleich).

import { api, errorText } from '../api.js';
import { h } from '../util.js';
import { icon } from '../icons.js';
import { on } from '../store.js';
import { t } from '../i18n.js';
import { toast } from './overlay.js';
import { audioPlayer, clockText, stopPlayback } from './player.js';

const BARS = 40;
/** So lange darf eine Aufnahme höchstens dauern (Sekunden). */
const LONGEST = 20 * 60;

/**
 * send(recording): { data (Base64, OGG/Opus), duration, waveform }, closed(): fertig oder verworfen
 * → { el, cancel() }
 */
export function createRecorder({ send, closed }) {
  let state = 'starting';
  let recording = null;
  let seconds = 0;
  const bars = Array.from({ length: BARS }, () => h('i'));
  const levels = [];
  const time = h('span.rec-time', { role: 'timer', text: clockText(0) });
  const main = h('div.rec-main', null, h('span.rec-dot'), time, h('div.wave.live', { 'aria-hidden': 'true' }, bars));
  const drop = h('button.icon-btn.rec-drop', { type: 'button', title: t('recorder.discard'), 'aria-label': t('recorder.discard'), onClick: () => cancel() }, icon('trash'));
  const stopBtn = h('button.icon-btn.rec-stop', { type: 'button', title: t('recorder.stop'), 'aria-label': t('recorder.stop'), disabled: true, onClick: () => stop() }, icon('stop'));
  const sendBtn = h('button.icon-btn.send', { type: 'button', title: t('chat.send'), 'aria-label': t('chat.send'), disabled: true, onClick: () => finish() }, icon('send'));
  const el = h('div.composer-row.recorder', { role: 'group', 'aria-label': t('recorder.title') }, drop, main, stopBtn, sendBtn);

  const off = on('record', ({ level, seconds: s, error }) => {
    if (state !== 'recording') return;
    if (error) {
      toast(error, 'error');
      close();
      return;
    }
    seconds = s;
    time.textContent = clockText(s);
    levels.push(level);
    if (levels.length > BARS) levels.shift();
    bars.forEach((b, i) => {
      const v = levels[levels.length - BARS + i];
      b.style.height = `${Math.round(Math.max(0.06, v || 0) * 100)}%`;
    });
    if (s >= LONGEST) stop();
  });

  function close() {
    if (state === 'closed') return;
    state = 'closed';
    off();
    stopPlayback();
    closed();
  }

  async function begin() {
    try {
      await api.recordStart();
    } catch (err) {
      if (state !== 'closed') toast(errorText(err), 'error');
      close();
      return;
    }
    if (state === 'closed') {
      api.recordStop(false).catch(() => {});
      return;
    }
    state = 'recording';
    stopBtn.disabled = false;
    sendBtn.disabled = false;
  }

  /** Aufnahme beenden; danach anhören oder senden. */
  async function stop() {
    if (state !== 'recording') return recording;
    state = 'stopping';
    stopBtn.disabled = true;
    try {
      recording = await api.recordStop(true);
    } catch (err) {
      toast(errorText(err), 'error');
      close();
      return null;
    }
    if (state === 'closed') return null;
    if (!recording || seconds < 0.5) {
      toast(t('recorder.tooShort'));
      close();
      return null;
    }
    state = 'review';
    stopBtn.remove();
    el.classList.add('review');
    main.replaceChildren(audioPlayer({ url: `data:audio/ogg;base64,${recording.data}`, duration: recording.duration, waveform: recording.waveform, voice: true }));
    return recording;
  }

  async function finish() {
    if (state !== 'recording' && state !== 'review') return;
    sendBtn.disabled = true;
    const rec = await stop();
    if (!rec || state === 'closed') return;
    close();
    send(rec);
  }

  function cancel() {
    if (state === 'closed') return;
    if (state === 'recording' || state === 'starting') api.recordStop(false).catch(() => {});
    close();
  }

  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    }
  });
  begin();
  return { el, cancel };
}
