// Ton und Video in Nachrichten: einheitlicher Tonspieler (Dateien und
// Sprachnachrichten mit Wellenform) und Video mit Ausweichweg.

import { api, errorText } from '../api.js';
import { formatBytes, h, mediaSrc } from '../util.js';
import { icon } from '../icons.js';
import { formatNumber, t } from '../i18n.js';
import { store } from '../store.js';

const SPEEDS = [1, 1.5, 2];
const BARS = 64;
/** Es spielt höchstens eine Aufnahme gleichzeitig. */
let playing = null;

export function stopPlayback() {
  if (playing) playing.pause();
}

export function clockText(seconds) {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const m = Math.floor(s / 60);
  const pad = (n) => String(n).padStart(2, '0');
  return m >= 60 ? `${Math.floor(m / 60)}:${pad(m % 60)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

/**
 * Setzt die Quelle. Klappt es auf dem direkten Weg nicht (WebKitGTK spielt das
 * eigene Protokoll für Tor nicht ab), holt der Rust-Kern die Datei als Ganzes.
 */
function attach(media, url, onFail) {
  /** Lokale Daten über eine Blob-Adresse; der Speicher wird frei, sobald die Nachricht verschwunden ist. */
  const useBlob = (blob) => {
    const local = URL.createObjectURL(blob);
    media.src = local;
    const watch = setInterval(() => {
      if (media.isConnected || playing === media) return;
      clearInterval(watch);
      URL.revokeObjectURL(local);
    }, 30_000);
  };
  const inline = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  if (inline) {
    // data:-Adressen lässt die CSP für Ton nicht zu
    useBlob(new Blob([Uint8Array.from(atob(inline[2]), (c) => c.charCodeAt(0))], { type: inline[1] }));
    media.addEventListener('error', () => { if (onFail) onFail(t('player.failed')); });
    return;
  }
  let retried = !/^https:/i.test(url);
  media.addEventListener('error', async () => {
    if (retried) {
      if (onFail) onFail(t('player.failed'));
      return;
    }
    retried = true;
    try {
      useBlob(await api.fetchMedia(url));
      if (media.dataset.wanted) media.play().catch(() => {});
    } catch (err) {
      if (onFail) onFail(errorText(err));
    }
  });
  media.src = mediaSrc(url);
}

/** GIFs laden und laufen nur, solange man sie sieht. */
const inView = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) runGif(target, isIntersecting && !document.hidden);
}, { rootMargin: '200px' });

function runGif(video, on) {
  video.dataset.wanted = on ? '1' : '';
  if (on) video.play().catch(() => {});
  else video.pause();
}

document.addEventListener('visibilitychange', () => {
  for (const video of document.querySelectorAll('video.gif')) {
    inView.unobserve(video);
    if (document.hidden) runGif(video, false);
    else inView.observe(video);
  }
});

/** GIFs sind Videos ohne Ton: Sie laufen von selbst, auch mehrere und neben einer Aufnahme. */
export function gifPlayer(url, { width = null, height = null } = {}) {
  const video = h('video.player.gif', { preload: 'none', width, height, playsinline: true });
  // In der Endlosschleife von WebKitGTK fehlt je nach Version das Ende, oder sie bleibt stehen
  const loop = store.platform !== 'linux';
  Object.assign(video, { loop, muted: true });
  if (!loop) video.addEventListener('ended', () => { if (video.dataset.wanted) runGif(video, true); });
  attach(video, url, (text) => video.replaceWith(h('div.player-error', null, icon('warn'), h('span', { text }))));
  inView.observe(video);
  return video;
}

export function videoPlayer(url, { width = null, height = null, autoplay = false, poster = null } = {}) {
  const video = h('video.player', { controls: true, preload: 'metadata', width, height, playsinline: true, poster });
  video.addEventListener('play', () => { if (playing && playing !== video) playing.pause(); playing = video; });
  attach(video, url, (text) => video.replaceWith(h('div.player-error', null, icon('warn'), h('span', { text }))));
  if (autoplay) {
    video.dataset.wanted = '1';
    const p = video.play();
    if (p) p.catch(() => {});
  }
  return video;
}

/** Base64-Wellenform (0–255) auf eine feste Zahl Balken bringen; ohne Angabe gleichmäßig. */
function bars(waveform) {
  let raw = [];
  try {
    raw = [...atob(waveform || '')].map((c) => c.charCodeAt(0));
  } catch {
    raw = [];
  }
  if (!raw.length) return new Array(BARS).fill(0.12);
  const max = Math.max(...raw, 1);
  return Array.from({ length: BARS }, (_, i) => {
    const a = Math.floor((i * raw.length) / BARS);
    const b = Math.max(a + 1, Math.floor(((i + 1) * raw.length) / BARS));
    return Math.max(0.06, Math.max(...raw.slice(a, b)) / max);
  });
}

/**
 * Tonspieler. info: { url, name?, size?, duration?, waveform?, voice? }
 * voice: Sprachnachricht (Wellenform statt Dateiname, Geschwindigkeit)
 */
export function audioPlayer(info, extra = null) {
  const audio = new Audio();
  audio.preload = 'none';
  let started = false;
  let speed = 0;
  let known = info.duration || 0;

  const label = h('small.player-time', { text: clockText(known) });
  const play = h('button.icon-btn.player-play', { type: 'button', title: t('player.play'), 'aria-label': t('player.play'), onClick: () => toggle() }, icon('play'));
  const track = info.voice
    ? h('div.wave', { role: 'slider', tabindex: '0', 'aria-label': t('player.position'), 'aria-valuemin': '0' }, bars(info.waveform).map((v) => h('i', { style: { height: `${Math.round(v * 100)}%` } })))
    : h('input.player-range', { type: 'range', min: '0', max: '1000', value: '0', step: '1', 'aria-label': t('player.position') });
  const speedBtn = h('button.player-speed', { type: 'button', title: t('player.speed'), 'aria-label': t('player.speed'), text: '1×', onClick: () => {
    speed = (speed + 1) % SPEEDS.length;
    audio.playbackRate = SPEEDS[speed];
    speedBtn.textContent = `${formatNumber(SPEEDS[speed])}×`;
  } });
  const error = h('small.player-error', { hidden: true });
  const el = h(`div.audio-player${info.voice ? '.voice' : ''}`, null,
    info.voice ? null : h('div.player-title', null, h('b', { text: info.name || t('messages.file') }), info.size ? h('small', { text: formatBytes(info.size) }) : null),
    h('div.player-row', null, play, track, label, info.voice ? speedBtn : null, extra),
    error);

  const length = () => (Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : known);
  function paint() {
    const total = length();
    const share = total ? Math.min(1, audio.currentTime / total) : 0;
    label.textContent = clockText(started && audio.currentTime > 0 ? audio.currentTime : total);
    if (info.voice) {
      [...track.children].forEach((b, i) => b.classList.toggle('on', share > 0 && (i + 0.5) / BARS <= share));
      track.setAttribute('aria-valuemax', String(Math.round(total)));
      track.setAttribute('aria-valuenow', String(Math.round(audio.currentTime)));
    } else {
      track.value = String(Math.round(share * 1000));
      track.style.setProperty('--fill', `${share * 100}%`);
    }
  }
  function setPlaying(on) {
    const name = t(on ? 'player.pause' : 'player.play');
    play.replaceChildren(icon(on ? 'pause' : 'play'));
    play.title = name;
    play.setAttribute('aria-label', name);
    el.classList.toggle('playing', on);
  }
  function start() {
    if (started) return;
    started = true;
    attach(audio, info.url, (text) => { error.textContent = text; error.hidden = false; setPlaying(false); });
    audio.playbackRate = SPEEDS[speed];
  }
  async function toggle() {
    if (!audio.paused) {
      audio.dataset.wanted = '';
      audio.pause();
      return;
    }
    start();
    if (playing && playing !== audio) playing.pause();
    playing = audio;
    audio.dataset.wanted = '1';
    try {
      await audio.play();
    } catch {
      // Fehler beim Laden meldet das Ereignis „error“
    }
  }
  function seek(share) {
    start();
    const total = length();
    if (total) audio.currentTime = Math.min(total, Math.max(0, share * total));
    paint();
  }

  audio.addEventListener('play', () => setPlaying(true));
  audio.addEventListener('pause', () => setPlaying(false));
  audio.addEventListener('timeupdate', paint);
  audio.addEventListener('durationchange', paint);
  audio.addEventListener('ended', () => { audio.dataset.wanted = ''; audio.currentTime = 0; setPlaying(false); paint(); });
  if (info.voice) {
    const at = (e) => { const r = track.getBoundingClientRect(); return (e.clientX - r.left) / r.width; };
    track.addEventListener('pointerdown', (e) => {
      seek(at(e));
      track.setPointerCapture(e.pointerId);
      const move = (ev) => seek(at(ev));
      track.addEventListener('pointermove', move);
      track.addEventListener('pointerup', () => track.removeEventListener('pointermove', move), { once: true });
    });
    track.addEventListener('keydown', (e) => {
      const by = e.key === 'ArrowRight' ? 3 : e.key === 'ArrowLeft' ? -3 : 0;
      if (!by || !length()) return;
      e.preventDefault();
      seek((audio.currentTime + by) / length());
    });
  } else {
    track.addEventListener('input', () => seek(Number(track.value) / 1000));
  }
  paint();
  return el;
}
