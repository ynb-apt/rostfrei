// Einstellungen „Sprache & Video“: Geräte, Eingabeart, Klangverarbeitung,
// Kamera und Verhalten bei Anrufen. Das Mikrofon geht erst beim Test an.

import { h, isTouch } from '../util.js';
import { icon } from '../icons.js';
import { toast } from './overlay.js';
import { store, on } from '../store.js';
import { api, errorText } from '../api.js';
import { t, formatPercent } from '../i18n.js';
import { inCall } from '../voice.js';
import { QUALITIES, codecs, canSendCamera, playStream } from '../video.js';
import { switchRow } from './pages.js';

const MIN_DB = -90;
/** Tastennamen, die nicht für sich sprechen (KeyboardEvent.code → Anzeige) */
const KEY_NAMES = {
  ControlLeft: 'Ctrl', ControlRight: 'Ctrl', ShiftLeft: 'Shift', ShiftRight: 'Shift', AltLeft: 'Alt', AltRight: 'Alt Gr',
  MetaLeft: 'Meta', MetaRight: 'Meta', CapsLock: 'Caps Lock', Backquote: '`', IntlBackslash: '<',
};

export function keyName(code) {
  if (!code) return '–';
  const side = /Left$/.test(code) ? t('voice.keyLeft') : (/Right$/.test(code) && !/^Arrow/.test(code) ? t('voice.keyRight') : '');
  const name = KEY_NAMES[code] || code.replace(/^Key|^Digit/, '').replace(/([a-z])([A-Z])/g, '$1 $2');
  return side && KEY_NAMES[code] && code !== 'AltRight' ? `${name} (${side})` : name;
}

/**
 * ui: Bausteine aus settings.js ({ row, toggle, segmented, sliderRow, group, get, set, update, rerender })
 * Liefert { el, stop() } – stop() beendet Mikrofontest und Kameravorschau.
 */
export function voiceSettings(ui) {
  const { row, toggle, segmented, sliderRow, group, get, set, rerender } = ui;
  const percent = (v) => formatPercent(v);

  // ------------------------------------------------------------- Mikrofontest
  let testing = false;
  let off = null;
  const bar = h('span.meter-bar');
  const mark = h('span.meter-mark');
  const meter = h('div.meter', { role: 'meter', 'aria-label': t('voice.level'), 'aria-valuemin': String(MIN_DB), 'aria-valuemax': '0' }, bar, mark);
  const place = (db) => `${Math.max(0, Math.min(100, ((db - MIN_DB) / -MIN_DB) * 100))}%`;
  const syncMark = () => {
    mark.hidden = get('voiceMode') !== 'level';
    mark.style.left = place(get('voiceThreshold'));
  };
  syncMark();
  const testBtn = h('button.btn', { type: 'button', text: t('voice.test'), onClick: () => test(!testing) });

  async function test(start) {
    testBtn.disabled = true;
    try {
      await api.voiceCheck(start, start);
      testing = start;
      if (off) off();
      off = start ? on('voice-level', ({ db, open }) => {
        bar.style.width = place(db);
        meter.setAttribute('aria-valuenow', String(Math.round(db)));
        meter.classList.toggle('open', !!open);
      }) : null;
      if (!start) {
        bar.style.width = '0';
        meter.classList.remove('open');
      }
    } catch (err) {
      toast(errorText(err), 'error', 6000);
    } finally {
      testBtn.disabled = false;
      testBtn.textContent = t(testing ? 'voice.testStop' : 'voice.test');
    }
  }

  // ------------------------------------------------------------------ Geräte
  function deviceSelect(label, key, list) {
    const value = get(key) || '';
    const options = [['', t('voice.systemDefault')], ...list.map((d) => [d.id, d.name])];
    // Gewähltes Gerät gerade nicht da (Headset abgezogen): Auswahl behalten
    if (value && !list.some((d) => d.id === value)) options.push([value, t('voice.deviceMissing')]);
    const select = h('select.field', { 'aria-label': label }, options.map(([v, text]) => h('option', { value: v, text, selected: v === value })));
    select.addEventListener('change', () => set(key, select.value));
    return select;
  }
  const inputBox = h('div.device');
  const outputBox = h('div.device');
  const fill = (list) => {
    inputBox.replaceChildren(deviceSelect(t('voice.microphone'), 'voiceInput', list.inputs));
    outputBox.replaceChildren(deviceSelect(t('voice.speaker'), 'voiceOutput', list.outputs));
  };
  fill({ inputs: [], outputs: [] });
  api.voiceDevices().then(fill).catch((err) => outputBox.append(h('small.warn', { text: errorText(err) })));

  // -------------------------------------------------------------- Eingabeart
  const mode = get('voiceMode') || 'auto';
  const modes = [['auto', t('voice.modeAuto')], ['level', t('voice.modeLevel')], ['push', t('voice.modePush')]];
  const keyBtn = h('button.btn.key-btn', { type: 'button', text: keyName(get('voicePushKey')), onClick: () => listen() });
  function listen() {
    keyBtn.textContent = t('voice.pressKey');
    keyBtn.classList.add('listening');
    const done = (code) => {
      document.removeEventListener('keydown', take, true);
      keyBtn.removeEventListener('blur', cancel);
      keyBtn.classList.remove('listening');
      if (code) set('voicePushKey', code);
      keyBtn.textContent = keyName(get('voicePushKey'));
    };
    const take = (e) => {
      e.preventDefault();
      e.stopPropagation();
      done(e.code === 'Escape' ? null : e.code);
    };
    const cancel = () => done(null);
    document.addEventListener('keydown', take, true);
    keyBtn.addEventListener('blur', cancel);
  }
  // Systemweit: Unter Linux teilt das System die Taste zu und fragt dabei nach
  const PUSH_NAME = 'rf.pushKeyName';
  function globalRow() {
    const linux = store.platform === 'linux';
    const hint = () => {
      const name = linux && get('voicePushGlobal') ? localStorage.getItem(PUSH_NAME) : '';
      return name ? t('voice.pushGlobalKey', { key: name }) : t(linux ? 'voice.pushGlobalHint' : 'voice.pushGlobalHintWindows');
    };
    return switchRow(t('voice.pushGlobal'), hint(), !!get('voicePushGlobal'), async (on) => {
      if (on) localStorage.setItem(PUSH_NAME, await api.tryPushKey());
      set('voicePushGlobal', on);
      rerender();
    }).row;
  }
  const pushKeyHint = () => {
    if (store.platform === 'android') return t('voice.pushKeyHintTouch');
    return store.platform === 'windows' && get('voicePushGlobal') ? null : t('voice.pushKeyHint');
  };
  const modeRows = [
    row(t('voice.mode'), t(`voice.mode_${mode}Hint`), segmented(t('voice.mode'), modes, mode, (v) => { set('voiceMode', v); rerender(); })),
    mode === 'level' ? sliderRow(t('voice.threshold'), 'voiceThreshold', -80, 0, 1, (v) => { requestAnimationFrame(syncMark); return `${v} dB`; }, t('voice.thresholdHint')) : null,
    mode === 'push' && !isTouch() ? row(t('voice.pushKey'), pushKeyHint(), keyBtn) : null,
    mode === 'push' && ['linux', 'windows'].includes(store.platform) ? globalRow() : null,
  ];

  // --------------------------------------------------------- Klangverarbeitung
  const noise = h('select.field', { 'aria-label': t('voice.noise') },
    ['off', 'standard', 'strong'].map((v) => h('option', { value: v, text: t(`voice.noise_${v}`), selected: v === (get('voiceNoise') || 'standard') })));
  noise.addEventListener('change', () => set('voiceNoise', noise.value));

  // ------------------------------------------------------------------ Kamera
  let preview = null;
  let detach = () => {};
  const cameraBox = h('div.device');
  const video = h('video.camera-preview', { muted: true, playsInline: true, autoplay: true, hidden: true });
  const previewBtn = h('button.btn', { type: 'button', text: t('voice.preview'), onClick: () => (preview ? stopPreview() : startPreview()) });
  function stopPreview() {
    if (preview) for (const track of preview.getTracks()) track.stop();
    preview = null;
    detach();
    video.hidden = true;
    previewBtn.textContent = t('voice.preview');
  }
  async function startPreview() {
    try {
      const id = get('voiceCamera');
      preview = await navigator.mediaDevices.getUserMedia({ video: id ? { deviceId: { ideal: id } } : true, audio: false });
      video.hidden = false;
      detach = playStream(video, preview);
      video.classList.toggle('mirror', get('voiceMirror') !== false);
      previewBtn.textContent = t('voice.previewStop');
      listCameras(); // Namen gibt es erst mit Erlaubnis
    } catch (err) {
      const missing = err && (err.name === 'NotFoundError' || err.name === 'OverconstrainedError');
      toast(t(missing ? 'voice.noCamera' : 'voice.cameraDenied'), 'error', 6000);
    }
  }
  async function listCameras() {
    let list = [];
    try {
      list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput' && d.deviceId);
    } catch { /* keine Kameras */ }
    cameraBox.replaceChildren(deviceSelect(t('voice.camera'), 'voiceCamera', list.map((d, i) => ({ id: d.deviceId, name: d.label || t('voice.cameraNumber', { n: i + 1 }) }))));
  }
  const quality = h('select.field', { 'aria-label': t('voice.quality') },
    Object.entries(QUALITIES).filter(([id]) => id !== 'smooth').map(([id, [w, hgt]]) => h('option', { value: id, text: `${t(`voice.quality.${id}`)} (${w}×${hgt})`, selected: id === (get('voiceCameraQuality') || 'medium') })));
  quality.addEventListener('change', () => set('voiceCameraQuality', quality.value));
  const cameraGroup = h('div');
  codecs().then(() => {
    if (!canSendCamera()) {
      cameraGroup.replaceChildren(group(t('voice.camera'), h('p.hint', { text: t('voice.noVideoSend') })));
      return;
    }
    listCameras();
    cameraGroup.replaceChildren(group(t('voice.camera'),
      row(t('voice.camera'), null, cameraBox),
      row(t('voice.quality'), null, quality),
      toggle('voiceMirror', t('voice.mirror'), t('voice.mirrorHint')),
      row(t('voice.preview'), t('voice.previewHint'), previewBtn),
      video));
  });

  const el = h('div', null,
    group(t('voice.devices'),
      // Auf dem Handy folgt das Mikrofon dem gewählten Ausgang
      store.platform === 'android' ? null : row(t('voice.microphone'), null, inputBox),
      sliderRow(t('voice.inputVolume'), 'voiceInputVolume', 0, 2, 0.05, percent),
      row(t('voice.speaker'), null, outputBox),
      sliderRow(t('voice.outputVolume'), 'voiceOutputVolume', 0, 2, 0.05, percent),
      row(t('voice.testTitle'), t(inCall() ? 'voice.testHintCall' : 'voice.testHint'), testBtn),
      meter),
    group(t('voice.input'), ...modeRows),
    group(t('voice.processing'),
      row(t('voice.noise'), t('voice.noiseHint'), noise),
      toggle('voiceEcho', t('voice.echo'), t('voice.echoHint')),
      toggle('voiceAutoGain', t('voice.autoGain'), t('voice.autoGainHint'))),
    cameraGroup,
    group(t('voice.calls'),
      toggle('voiceRing', t('voice.ring'), t('voice.ringHint')),
      toggle('voiceSounds', t('voice.sounds'), t('voice.soundsHint')),
      toggle('voiceJoinMuted', t('voice.joinMuted'), t('voice.joinMutedHint')),
      toggle('voiceClickJoin', t('voice.clickJoin'), t('voice.clickJoinHint'))),
    h('p.hint.proxy-warning', null, icon('lock'), h('span', { text: t('voice.privacyNote') })));

  return {
    el,
    stop() {
      if (testing) test(false);
      if (off) off();
      off = null;
      stopPreview();
    },
  };
}
