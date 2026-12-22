// Kamera, Bildschirm und Videos der anderen. Netzwerk und Verschlüsselung macht
// der Rust-Kern; hier wird nur aufgenommen, kodiert, dekodiert und gezeichnet –
// mit den Codecs des Systems (WebCodecs).

import { api } from './api.js';
import { store, emit } from './store.js';
import { t } from './i18n.js';

// ------------------------------------------------------------- Was geht hier?

let worker = null;
let probed = null;
let framesOpen = false;

/** Antwort des Dekoders; bleibt sie aus, gilt Video als nicht verfügbar. */
const PROBE_TIMEOUT = 6000;

function startWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./video-worker.js', import.meta.url), { type: 'module' });
  worker.addEventListener('message', ({ data }) => {
    if (data.type === 'picture') onPicture(data);
    else if (data.type === 'key') api.voiceKeyframe(data.link, data.ssrc).catch(() => {});
    else if (data.type === 'done') api.voiceFramesDone(data.count).catch(() => {});
    else if (data.type === 'tick') for (const s of [camera, share]) if (s) s.tick();
  });
  return worker;
}

/**
 * WebKitGTK stürzt ohne Grafikbeschleunigung bei der ersten Frage nach einem
 * Decoder ab, solange noch kein GL-Display offen ist. Ein kurz angelegter
 * WebGL-Kontext öffnet es; geht das nicht, fragen wir gar nicht erst.
 */
function graphicsReady() {
  if (!/Linux.*AppleWebKit(?!.*Chrom)/.test(navigator.userAgent)) return true;
  const gl = document.createElement('canvas').getContext('webgl');
  if (gl) gl.getExtension('WEBGL_lose_context')?.loseContext();
  return !!gl;
}

/** Welche Formate dieses System kann: { decode: [], encode: [] }, einmal ermittelt. */
export function codecs() {
  if (!probed) {
    probed = new Promise((resolve) => {
      const none = { decode: [], encode: [] };
      if (!graphicsReady()) {
        resolve(none);
        return;
      }
      const timer = setTimeout(() => {
        console.warn('Video: keine Antwort der Systemcodecs');
        resolve(none);
      }, PROBE_TIMEOUT);
      try {
        const w = startWorker();
        const onMessage = ({ data }) => {
          if (data.type !== 'probe') return;
          w.removeEventListener('message', onMessage);
          clearTimeout(timer);
          resolve({ decode: data.decode, encode: data.encode });
        };
        w.addEventListener('message', onMessage);
        w.addEventListener('error', () => { clearTimeout(timer); resolve(none); });
        w.postMessage({ type: 'probe' });
      } catch {
        clearTimeout(timer);
        resolve(none);
      }
    });
    probed.then((c) => {
      support = c;
      emit('voice');
    });
  }
  return probed;
}

let support = { decode: [], encode: [], pending: true };
const hasMedia = (name) => !!(navigator.mediaDevices && navigator.mediaDevices[name]);
// Vor der ersten Abfrage zählt nur, ob es die Schnittstellen gibt – gefragt wird
// erst beim ersten Anruf (das Laden der Systemcodecs kostet Speicher).
const canEncode = () => (probed && !support.pending ? support.encode.length > 0 : typeof VideoEncoder === 'function');
export const canSendCamera = () => canEncode() && hasMedia('getUserMedia');
export const canShareScreen = () => canEncode() && hasMedia('getDisplayMedia');

// ------------------------------------------------------------------ Empfang

/** `${link}:${userId}` → { canvases: Set, last: {width, height} } */
const views = new Map();
let state = { streams: [], videos: [], link: null };

function onPicture({ link, user, frame }) {
  const v = views.get(`${link}:${user}`);
  if (v) {
    for (const canvas of v.canvases) {
      if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
        canvas.width = frame.displayWidth;
        canvas.height = frame.displayHeight;
        canvas.style.aspectRatio = `${frame.displayWidth} / ${frame.displayHeight}`;
      }
      canvas.getContext('2d').drawImage(frame, 0, 0, canvas.width, canvas.height);
      canvas.classList.add('playing');
    }
  }
  frame.close();
}

/** Zeichnet das Video einer Person in `canvas`. large: volle Auflösung. Liefert eine Funktion zum Lösen. */
export function showVideo(canvas, link, userId, large) {
  const key = `${link}:${userId}`;
  if (!views.has(key)) views.set(key, { canvases: new Set(), large: new Set() });
  const v = views.get(key);
  v.canvases.add(canvas);
  if (large) v.large.add(canvas);
  else v.large.delete(canvas);
  wantSoon();
  return () => {
    v.canvases.delete(canvas);
    v.large.delete(canvas);
    if (!v.canvases.size && views.get(key) === v) views.delete(key);
    wantSoon();
  };
}

let wantTimer = null;
let lastWants = new Map();
function wantSoon() {
  if (!wantTimer) wantTimer = setTimeout(sendWants, 60);
}

/** Nur anfordern, was auch zu sehen ist – und kleine Kacheln in kleiner Auflösung. */
function sendWants() {
  wantTimer = null;
  const wants = new Map();
  for (const v of state.videos) {
    if (!wants.has(v.link)) wants.set(v.link, {});
    const view = document.hidden ? null : views.get(`${v.link}:${v.user_id}`);
    const active = v.streams.filter((s) => s.active).sort((a, b) => a.quality - b.quality);
    if (!view || !active.length) continue;
    const pick = view.large.size ? active[active.length - 1] : active[0];
    wants.get(v.link)[pick.ssrc] = pick.quality || 100;
  }
  if (wants.size && !framesOpen) {
    framesOpen = true;
    const w = startWorker();
    api.voiceFrames((buffer) => {
      const data = buffer instanceof ArrayBuffer ? buffer : new Uint8Array(buffer).buffer;
      w.postMessage({ type: 'frame', buffer: data }, [data]);
    }).catch(() => { framesOpen = false; });
  }
  const next = new Map();
  const keep = [];
  for (const [link, map] of wants) {
    const text = JSON.stringify(map);
    next.set(link, text);
    keep.push(...Object.keys(map).map((ssrc) => `${link}:${ssrc}`));
    if (lastWants.get(link) !== text) api.voiceWants(link, map).catch(() => {});
  }
  lastWants = next;
  if (worker) worker.postMessage({ type: 'close', keep });
}

document.addEventListener('visibilitychange', wantSoon);

/** Neuer Stand aus dem Rust-Kern. */
export function syncVideo(next) {
  state = next;
  wantSoon();
  // Vom Kern beendet (getrennt, Server gewechselt): Aufnahme ebenfalls aus
  if (camera && state.camera) camera.seen = true;
  else if (camera && camera.seen) {
    camera.stop();
    camera = null;
  }
  if (share && state.streams.some((s) => s.own)) share.seen = true;
  else if (share && share.seen) {
    share.stop();
    share = null;
  }
  for (const s of [camera, share]) if (s) s.sync();
}

// ------------------------------------------------------------------- Senden

/** Bildgrößen: [Breite, Höhe, Bilder/s, Bitrate] */
export const QUALITIES = {
  low: [640, 360, 15, 500_000],
  medium: [1280, 720, 30, 2_000_000],
  high: [1920, 1080, 30, 4_500_000],
  smooth: [1280, 720, 60, 4_000_000],
};

const HEAD = 16;
const even = (n) => Math.max(16, Math.round(n / 2) * 2);

/** Größe innerhalb der Grenze, Seitenverhältnis bleibt, hochkant erlaubt. */
export function fit(width, height, maxWidth, maxHeight) {
  const [mw, mh] = height > width ? [maxHeight, maxWidth] : [maxWidth, maxHeight];
  const f = Math.min(1, mw / width, mh / height);
  return [even(width * f), even(height * f)];
}

function encoderConfig(codec, width, height, fps, bitrate) {
  const common = { width, height, bitrate, framerate: fps, latencyMode: 'realtime' };
  if (codec === 'vp8') return { ...common, codec: 'vp8' };
  // H.264 Constrained Baseline: Stufe 3.1 bis 720p30, 4.0 bis 1080p30, sonst 4.2
  const area = width * height * fps;
  const level = area <= 1280 * 720 * 30 ? '1f' : (area <= 1920 * 1088 * 30 ? '28' : '2a');
  return { ...common, codec: `avc1.42e0${level}`, avc: { format: 'annexb' } };
}

/** Wartezeiten, bis ein Strom ohne Bild neu verbunden wird (ms) */
const RETRIES = [450, 700, 1000, 1400, 1900, 2500, 3200, 4000];

/**
 * Zeigt einen Strom in einem Video-Element, das schon im Dokument steht.
 * WebKitGTK liefert in etwa jedem dritten Fall nie ein Bild: Trifft das erste
 * genau beim Anlaufen der Wiedergabe ein, geht das Bildformat verloren. Neu
 * verbinden hilft – mit etwas Zufall, sonst trifft man im Bildtakt der Kamera
 * wieder denselben Moment. Liefert eine Funktion zum Lösen.
 */
export function playStream(video, stream) {
  let timer = 0;
  let tries = 0;
  const attach = () => {
    video.srcObject = stream;
    video.play().catch(() => {});
    if (tries < RETRIES.length) timer = setTimeout(check, RETRIES[tries] + Math.random() * 90);
    tries += 1;
  };
  const check = () => {
    if (video.srcObject !== stream || video.readyState >= 2) return;
    video.srcObject = null;
    attach();
  };
  attach();
  return () => {
    clearTimeout(timer);
    video.srcObject = null;
  };
}

/**
 * Hier liegen die Aufnahme-Elemente: Jede WebView hält ein Video an, sobald es
 * aus dem Dokument genommen wird. Zu sehen ist die Vorschau, nicht dies.
 */
function holder() {
  let el = document.querySelector('body > .capture-hold');
  if (!el) {
    el = document.createElement('div');
    el.className = 'capture-hold';
    el.setAttribute('aria-hidden', 'true');
    document.body.append(el);
  }
  return el;
}

/** Größte Breite der eigenen Vorschau */
const PREVIEW_WIDTH = 1280;
let captures = 0;

/** Nimmt einen MediaStream auf und schickt ihn kodiert an eine Verbindung. */
class Capture {
  constructor(stream, { fps, bitrate, size, linkOf, codecOf, onEnd }) {
    this.stream = stream;
    this.fps = fps;
    this.maxBitrate = bitrate;
    this.bitrate = bitrate;
    [this.width, this.height] = size;
    this.linkOf = linkOf;
    this.codecOf = codecOf;
    this.wanted = 100;
    this.needKey = true;
    this.queue = [];
    this.stopped = false;
    this.lastSent = 0;
    this.started = performance.now();
    /** Was in der eigenen Kachel zu sehen ist */
    this.preview = document.createElement('canvas');
    this.preview.className = 'own-video';
    this.preview.dataset.id = String(captures += 1);
    const track = stream.getVideoTracks()[0];
    track.addEventListener('ended', () => { if (!this.stopped) onEnd(); });
    if (typeof MediaStreamTrackProcessor === 'function' && store.platform !== 'android') this.read(track);
    else this.watch();
  }

  /** Bilder direkt vom Gerät (Chromium) – auch wenn das Fenster verdeckt ist. */
  async read(track) {
    this.reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
    while (!this.stopped) {
      const { value: frame, done } = await this.reader.read().catch(() => ({ done: true }));
      if (done) return;
      this.take(frame, frame.displayWidth, frame.displayHeight);
      frame.close();
    }
  }

  /** Überall sonst über ein Video-Element. */
  watch() {
    this.video = Object.assign(document.createElement('video'), { muted: true, playsInline: true, autoplay: true });
    holder().append(this.video);
    this.detach = playStream(this.video, this.stream);
    this.next();
    // Ist das Fenster verdeckt oder minimiert, ruft die WebView nicht mehr zurück
    startWorker().postMessage({ type: 'ticker', every: 1000 / this.fps });
  }

  next() {
    if (this.stopped || !this.video.requestVideoFrameCallback) return;
    this.video.requestVideoFrameCallback(() => {
      this.seenAt = performance.now();
      this.take(this.video, this.video.videoWidth, this.video.videoHeight);
      this.next();
    });
  }

  tick() {
    if (this.stopped || !this.video || performance.now() - (this.seenAt || 0) < 3000 / this.fps) return;
    this.take(this.video, this.video.videoWidth, this.video.videoHeight);
  }

  take(source, width, height) {
    if (this.stopped || !width || !height) return;
    try {
      this.show(source, width, height);
      this.grab(source, width, height);
    } catch (err) {
      console.warn('Video-Aufnahme:', err);
    }
  }

  show(source, width, height) {
    const c = this.preview;
    if (!c.isConnected || document.hidden) return;
    const f = Math.min(1, PREVIEW_WIDTH / width);
    const [w, h] = [Math.round(width * f), Math.round(height * f)];
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    c.getContext('2d', { alpha: false }).drawImage(source, 0, 0, w, h);
    c.classList.add('playing');
  }

  sync() {
    const link = this.linkOf();
    if (link !== this.link) {
      this.link = link;
      this.needKey = true;
      this.queue = [];
    }
    const codec = this.codecOf();
    if (codec && codec !== this.codec) this.closeEncoder();
  }

  closeEncoder() {
    if (this.encoder && this.encoder.state !== 'closed') this.encoder.close();
    this.encoder = null;
  }

  open() {
    this.codec = this.codecOf();
    this.encoder = new VideoEncoder({
      output: (chunk, meta) => this.onChunk(chunk, meta),
      error: (err) => {
        console.warn('Video-Kodierer:', err);
        this.encoder = null;
        this.needKey = true;
      },
    });
    this.configured = this.bitrate;
    this.encoder.configure(encoderConfig(this.codec, this.width, this.height, this.fps, this.bitrate));
    this.needKey = true;
  }

  grab(source, width, height) {
    this.sync();
    if (!this.link || !this.wanted || !this.codecOf()) return;
    const now = performance.now();
    // Etwas Spielraum, sonst fällt bei 30 von 30 Bildern jedes zweite weg
    if (now - this.lastSent < 1000 / this.fps - 6) return;
    // Rückstau beim Kodieren oder Senden: dieses Bild auslassen
    if (this.queue.length > 12 || (this.encoder && this.encoder.encodeQueueSize > 2)) return;
    this.lastSent = now;
    // Hoch- und Querformat können wechseln (Handy gedreht, Fenstergröße geändert)
    const [w, h] = fit(width, height, Math.max(this.width, this.height), Math.min(this.width, this.height));
    if (w !== this.width || h !== this.height) {
      [this.width, this.height] = [w, h];
      this.closeEncoder();
      if (this.onSize) this.onSize(w, h);
    }
    if (!this.encoder) this.open();
    const timestamp = Math.round((now - this.started) * 1000);
    const frame = this.picture(source, width === w && height === h, timestamp);
    const keyFrame = this.needKey;
    this.needKey = false;
    try {
      this.encoder.encode(frame, { keyFrame });
    } finally {
      frame.close();
    }
  }

  picture(source, exact, timestamp) {
    // Bilder direkt aus einem Video-Element kann der Kodierer von WebKitGTK nicht lesen
    if (exact && source !== this.video) return new VideoFrame(source, { timestamp });
    if (!this.canvas) this.canvas = document.createElement('canvas');
    if (this.canvas.width !== this.width || this.canvas.height !== this.height) {
      this.canvas.width = this.width;
      this.canvas.height = this.height;
    }
    this.canvas.getContext('2d', { alpha: false }).drawImage(source, 0, 0, this.width, this.height);
    return new VideoFrame(this.canvas, { timestamp });
  }

  onChunk(chunk, meta) {
    if (this.stopped || !this.link) return;
    const key = chunk.type === 'key';
    const config = meta && meta.decoderConfig;
    let description = config && config.description ? new Uint8Array(config.description.buffer || config.description) : null;
    if (description) this.description = description;
    description = key && this.codec === 'h264' ? this.description || null : null;
    const extra = description ? description.length : 0;
    const bytes = new Uint8Array(HEAD + extra + chunk.byteLength);
    const v = new DataView(bytes.buffer);
    v.setUint8(0, key ? 1 : 0);
    v.setUint16(2, extra, true);
    v.setUint32(4, this.link, true);
    v.setBigUint64(8, BigInt(Math.max(0, Math.round(chunk.timestamp))), true);
    if (description) bytes.set(description, HEAD);
    chunk.copyTo(bytes.subarray(HEAD + extra));
    this.queue.push(bytes);
    this.pump();
  }

  /** Der Reihe nach übergeben – sonst könnten sich Bilder überholen. */
  async pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.queue.length && !this.stopped) await api.voiceFrame(this.queue.shift()).catch(() => {});
    } finally {
      this.pumping = false;
    }
  }

  control({ key, bitrate, wanted }) {
    if (key) this.needKey = true;
    if (wanted !== undefined) {
      if (!this.wanted && wanted) this.needKey = true;
      this.wanted = wanted;
    }
    if (bitrate) {
      this.bitrate = Math.min(this.maxBitrate, bitrate);
      const change = Math.abs(this.bitrate - (this.configured || 1)) / (this.configured || 1);
      const now = performance.now();
      if (change > 0.2 && this.encoder && this.encoder.state === 'configured' && now - (this.reconfigured || 0) > 3000) {
        this.reconfigured = now;
        this.configured = this.bitrate;
        this.encoder.configure(encoderConfig(this.codec, this.width, this.height, this.fps, this.bitrate));
      }
    }
  }

  stop() {
    this.stopped = true;
    this.queue = [];
    this.closeEncoder();
    for (const track of this.stream.getTracks()) track.stop();
    if (this.reader) this.reader.cancel().catch(() => {});
    if (this.video) {
      this.detach();
      this.video.remove();
      if (worker && ![camera, share].some((s) => s && s !== this && s.video)) worker.postMessage({ type: 'ticker', every: 0 });
    }
  }
}

let camera = null;
let share = null;

export const ownVideo = (kind) => (kind === 'camera' ? camera : share)?.preview || null;

const codecFor = (reported) => (support.encode.includes(reported) ? reported : support.encode[0] || null);

function mediaError(err, kind) {
  const name = err && err.name;
  if (name === 'NotAllowedError' || name === 'AbortError') return kind === 'camera' ? t('voice.cameraDenied') : null;
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return t('voice.noCamera');
  if (name === 'NotReadableError') return t('voice.cameraBusy');
  return (err && err.message) || String(err);
}

/** Kamera einschalten. Liefert eine Fehlermeldung oder null. */
export async function startCamera({ facing = null } = {}) {
  await codecs();
  if (!canSendCamera()) return t('voice.noVideoSend');
  const [w, h, fps, bitrate] = QUALITIES[store.settings.voiceCameraQuality] || QUALITIES.medium;
  let stream;
  try {
    const device = store.settings.voiceCamera;
    const video = { width: { ideal: w }, height: { ideal: h }, frameRate: { ideal: fps, max: fps } };
    if (facing) video.facingMode = facing;
    else if (device) video.deviceId = { ideal: device };
    stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
  } catch (err) {
    return mediaError(err, 'camera');
  }
  const s = stream.getVideoTracks()[0].getSettings();
  const size = fit(s.width || w, s.height || h, w, h);
  if (camera) camera.stop();
  const own = new Capture(stream, {
    fps, bitrate, size,
    linkOf: () => (state.camera ? state.link : null),
    codecOf: () => codecFor(state.codec),
    onEnd: () => stopCamera(),
  });
  own.onSize = (width, height) => api.voiceCamera({ width, height, fps, bitrate }).catch(() => {});
  camera = own;
  camera.facing = facing || s.facingMode || null;
  try {
    await api.voiceCamera({ width: size[0], height: size[1], fps, bitrate });
  } catch (err) {
    stopCamera();
    return String(err);
  }
  emit('voice');
  return null;
}

export function stopCamera() {
  if (!camera) return;
  camera.stop();
  camera = null;
  api.voiceCamera(null).catch(() => {});
  emit('voice');
}

/** Handy: zwischen Front- und Rückkamera wechseln. */
export const flipCamera = () => startCamera({ facing: camera && camera.facing === 'environment' ? 'user' : 'environment' });

/** Bildschirm oder Fenster übertragen; das System fragt, was gezeigt wird. Muss aus einem Klick heraus laufen. */
export async function startShare({ quality = 'medium', sound = null } = {}) {
  if (!canShareScreen()) return t('voice.noVideoSend');
  const [w, h, fps, bitrate] = QUALITIES[quality] || QUALITIES.medium;
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: fps, max: fps } }, audio: false });
  } catch (err) {
    return mediaError(err, 'share');
  }
  const s = stream.getVideoTracks()[0].getSettings();
  const size = fit(s.width || w, s.height || h, w, h);
  if (share) share.stop();
  const own = new Capture(stream, {
    fps, bitrate, size,
    linkOf: () => {
      const mine = state.streams.find((x) => x.own);
      return mine && mine.connected ? mine.link : null;
    },
    codecOf: () => codecFor((state.streams.find((x) => x.own) || {}).codec),
    onEnd: () => stopShare(),
  });
  own.onSize = (width, height) => api.streamShare({ width, height, fps, bitrate }, sound).catch(() => {});
  share = own;
  try {
    await api.streamShare({ width: size[0], height: size[1], fps, bitrate }, sound);
  } catch (err) {
    stopShare();
    return String(err);
  }
  emit('voice');
  return null;
}

export function stopShare() {
  if (share) {
    share.stop();
    share = null;
  }
  api.streamShare(null).catch(() => {});
  emit('voice');
}

/** Anruf vorbei: alles aus, Kamera-Licht inklusive. */
export function stopCapture() {
  if (camera) camera.stop();
  if (share) share.stop();
  camera = null;
  share = null;
}

export function onVideoControl(msg) {
  const mine = state.streams.find((s) => s.own);
  if (camera && msg.link === state.link) camera.control(msg);
  if (share && mine && msg.link === mine.link) share.control(msg);
}
