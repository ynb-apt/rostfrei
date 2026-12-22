// Anrufe: Ansicht mit Kacheln, Leiste in der Seitenleiste, eingehende Anrufe,
// Lautstärke-Menü und Sicherheitscode. Zustand und Befehle liegen in voice.js.

import { h, clear, avatarEl, userAvatarUrl, groupIconUrl, isTouch, mediaSrc, emojiUrl } from '../util.js';
import { icon } from '../icons.js';
import { store, emit, on } from '../store.js';
import { api, errorText } from '../api.js';
import { t, tn } from '../i18n.js';
import { menu, modal, popover, toast } from './overlay.js';
import { formDialog, field } from './form.js';
import {
  voice, inCall, isIn, isMuted, isStage, isVoiceKind, callMembers, streamOf, ownStream, videoOf,
  join, leave, decline, toggleMute, toggleDeafen, userVolume, setUserVolume, holdToTalk,
} from '../voice.js';
import {
  canSendCamera, canShareScreen, startCamera, stopCamera, flipCamera, startShare, stopShare, ownVideo, showVideo, QUALITIES,
} from '../video.js';

const me = () => (store.me ? store.me.id : null);

// Beim erneuten Anmelden baut main.js alles neu auf: alte Empfänger abmelden
let subscriptions = [];
const live = (event, fn) => subscriptions.push(on(event, fn));
export function resetCallUi() {
  for (const off of subscriptions) off();
  subscriptions = [];
  if (tray) tray.remove();
  tray = null;
}
const personOf = (m) => ({ id: m.user_id, username: m.name, global_name: m.name, avatar: m.avatar, bot: m.bot });
const avatarOf = (m, size, gid = null, cls = '') => avatarEl(userAvatarUrl({ id: m.user_id, avatar: m.avatar }, size, gid, m.guild_avatar), m.name, m.user_id, cls);

async function run(promise) {
  try {
    await promise;
  } catch (err) {
    toast(errorText(err), 'error', 6000);
  }
}

/** Startet Kamera bzw. Übertragung und zeigt Fehler an. */
async function attempt(promise) {
  const error = await promise;
  if (error) toast(error, 'error', 6000);
}

// --------------------------------------------------------- Anruf beginnen

/** Anruf in einer Direktnachricht oder Gruppe: beitreten, wenn er schon läuft, sonst klingeln lassen. */
export async function startCall(channelId, { video = false } = {}) {
  if (!isIn(channelId)) {
    const running = voice.calls.has(channelId) && callMembers({ isDm: true, id: channelId }).length > 0;
    if (!(await join(channelId, { ring: !running }))) return;
  }
  if (video) {
    // Die Kamera braucht eine stehende Verbindung
    const stop = on('voice', () => {
      if (voice.state.status === 'connected') {
        stop();
        attempt(startCamera());
      } else if (!inCall()) stop();
    });
    emit('voice');
  }
}

// ------------------------------------------------------------- Bausteine

function control({ name, label, on: active = false, danger = false, disabled = false, small = false, action }) {
  return h(`button.${small ? 'icon-btn' : 'call-btn'}${active ? '.on' : ''}${danger ? '.danger' : ''}`, {
    type: 'button', title: label, 'aria-label': label, 'aria-pressed': danger ? null : String(active), disabled, dataset: { control: name },
    onClick: (e) => action(e.currentTarget),
  }, icon(name));
}

/** Stumm und taub; small: für Nutzerleiste und Balken im Chat. */
export function muteButtons(small = false) {
  const s = voice.state;
  const muted = isMuted();
  const forced = s.server_muted || s.suppressed;
  return [
    control({
      name: muted || forced || s.no_microphone ? 'micOff' : 'mic',
      label: s.no_microphone ? t('voice.noMicrophone') : (s.server_muted ? t('voice.serverMuted') : t(muted ? 'voice.unmute' : 'voice.mute')),
      on: muted || forced,
      disabled: !!s.no_microphone,
      small,
      action: () => toggleMute(),
    }),
    control({
      name: s.deafened || s.server_deafened ? 'headOff' : 'head',
      label: s.server_deafened ? t('voice.serverDeafened') : t(s.deafened ? 'voice.undeafen' : 'voice.deafen'),
      on: s.deafened || s.server_deafened,
      small,
      action: () => toggleDeafen(),
    }),
  ];
}

const currentChannel = () => (inCall() ? store.channel(voice.state.channel_id) : null);
const mayStream = (c) => !c || c.isDm || !!(c.voice_info && c.voice_info.can_stream);

function videoButtons(small = false) {
  const c = currentChannel();
  const connected = voice.state.status === 'connected';
  const out = [];
  if (!mayStream(c) || voice.state.suppressed) return out;
  if (canSendCamera()) {
    const active = !!ownVideo('camera');
    out.push(control({
      name: active ? 'video' : 'videoOff', label: t(active ? 'voice.cameraOff' : 'voice.cameraOn'), on: active, disabled: !connected, small,
      action: () => (active ? stopCamera() : attempt(startCamera())),
    }));
    if (active && isTouch()) out.push(control({ name: 'flip', small, label: t('voice.flipCamera'), action: () => attempt(flipCamera()) }));
  }
  if (canShareScreen() && store.platform !== 'android') {
    const active = !!ownStream();
    out.push(control({
      name: active ? 'screenOff' : 'screen', label: t(active ? 'voice.shareStop' : 'voice.share'), on: active, disabled: !connected, small,
      action: () => (active ? stopShare() : shareDialog()),
    }));
  }
  return out;
}

/** Handy: Lautsprecher, Hörmuschel, Kopfhörer oder Bluetooth. */
async function outputMenu(anchor) {
  let list;
  try {
    list = (await api.voiceDevices()).outputs;
  } catch (err) {
    toast(errorText(err), 'error', 6000);
    return;
  }
  const chosen = store.settings.voiceOutput || '';
  const names = { speaker: 'volume', earpiece: 'phone', wired: 'head', bluetooth: 'head' };
  menu({
    anchor,
    items: [{ id: '', name: t('voice.outputAuto') }, ...list].map((d) => ({
      icon: d.id === chosen ? 'check' : (names[d.id] || 'volume'), label: d.name,
      action: () => emit('patch-settings', { voiceOutput: d.id }),
    })),
  });
}

function stageButtons(c) {
  if (!isStage(c)) return [];
  const s = voice.state;
  const info = c.voice_info || {};
  const out = [];
  if (s.suppressed) {
    if (info.moderator) out.push(control({ name: 'mic', label: t('stage.speak'), action: () => run(api.stageVoice('speak')) }));
    else if (info.can_request) {
      out.push(control({
        name: 'hand', label: t(s.hand ? 'stage.lowerHand' : 'stage.raiseHand'), on: s.hand,
        action: () => run(api.stageVoice(s.hand ? 'lower' : 'hand')),
      }));
    }
  } else {
    out.push(control({ name: 'down', label: t('stage.listen'), action: () => run(api.stageVoice('listen')) }));
  }
  if (info.moderator) {
    out.push(control({ name: 'pencil', label: t(info.stage != null ? 'stage.edit' : 'stage.start'), action: () => stageDialog(c) }));
  }
  return out;
}

function stageDialog(c) {
  const running = c.voice_info && c.voice_info.stage != null;
  const topic = h('input.field', { type: 'text', maxlength: 120, value: running ? c.voice_info.stage : '', required: true });
  const dialog = formDialog({
    title: t(running ? 'stage.edit' : 'stage.start'),
    intro: running ? null : t('stage.startHint'),
    fields: [field(t('stage.topic'), topic),
      running ? h('button.btn.danger.small', { type: 'button', text: t('stage.end'), onClick: () => { dialog.close(); run(api.stageTopic(c.id, null, true)); } }) : null].filter(Boolean),
    submitLabel: t(running ? 'common.save' : 'stage.start'),
    onSubmit: () => api.stageTopic(c.id, topic.value, running),
  });
}

/** Übertragung einrichten: Bildqualität und Ton. */
async function shareDialog() {
  const quality = h('select.field', null, Object.entries(QUALITIES).map(([id, [w, hgt, fps]]) => h('option', {
    value: id, selected: id === (store.settings.voiceShareQuality || 'medium'), text: `${t(`voice.quality.${id}`)} (${w}×${hgt}, ${t('voice.fps', { n: fps })})`,
  })));
  const sound = h('select.field', null, h('option', { value: '', text: t('voice.shareNoSound') }));
  api.voiceSoundSources().then((list) => {
    for (const s of list) sound.append(h('option', { value: s.id, text: s.name || t('voice.shareSystemSound') }));
  }).catch(() => {});
  const start = h('button.btn.primary', {
    type: 'button', text: t('voice.shareStart'),
    onClick: () => {
      // getDisplayMedia muss direkt aus dem Klick heraus aufgerufen werden
      emit('patch-settings', { voiceShareQuality: quality.value });
      attempt(startShare({ quality: quality.value, sound: sound.value || null }));
      d.close();
    },
  });
  const d = modal({
    title: t('voice.share'),
    body: () => h('div', null,
      h('p', { text: t('voice.shareIntro') }),
      field(t('voice.quality'), quality),
      field(t('voice.shareSound'), sound, t('voice.shareSoundHint'))),
    footer: () => [h('button.btn.ghost', { type: 'button', text: t('common.cancel'), onClick: () => d.close() }), start],
  });
}

// ----------------------------------------------------------- Soundboard

const soundUrl = (id) => mediaSrc(`https://cdn.discordapp.com/soundboard-sounds/${id}`);

async function soundboard(anchor) {
  const c = currentChannel();
  if (!c || c.isDm) return;
  const pop = popover({ anchor, label: t('soundboard.title'), className: 'soundboard', placement: 'vertical' });
  const grid = h('div.sound-grid', null, h('span.spinner'));
  pop.el.append(h('h3', { text: t('soundboard.title') }), grid);
  pop.reposition();
  let list;
  try {
    list = await api.getSounds(c.guildId);
  } catch (err) {
    grid.replaceChildren(h('p', { text: errorText(err) }));
    return;
  }
  grid.replaceChildren(...(list.length ? list.map((s) => h('button.sound', {
    type: 'button', title: s.name,
    onClick: () => {
      run(api.playSound(c.id, s.id, s.guild_id && s.guild_id !== c.guildId ? s.guild_id : null));
      playSound(s.url || soundUrl(s.id), s.volume);
    },
  }, s.emoji_id
    ? h('img', { src: emojiUrl(s.emoji_id, false), alt: '' })
    : h('span.sound-emoji', { text: s.emoji_name || '🔊' }), h('span', { text: s.name }))) : [h('p', { text: t('soundboard.empty') })]));
  pop.reposition();
}

function playSound(url, volume) {
  if (voice.state.deafened) return;
  const audio = new Audio(url);
  audio.volume = Math.min(1, Math.max(0, (volume ?? 1) * Math.min(1, store.settings.voiceOutputVolume ?? 1)));
  audio.play().catch(() => {});
}

on('voice-effect', (e) => {
  // Den eigenen Klang haben wir schon beim Antippen gespielt
  if (e.sound_id && e.user_id !== me()) playSound(soundUrl(e.sound_id), e.volume);
});

// ------------------------------------------------------------ Verschlüsselung

function securityState() {
  const s = voice.state;
  if (s.encrypted === true) return { name: 'lock', cls: 'ok', text: t('voice.encrypted') };
  if (s.encrypted === false) return { name: 'lockOpen', cls: 'warn', text: t('voice.notEncrypted') };
  return { name: 'lock', cls: 'wait', text: t('voice.encrypting') };
}

const groups = (code) => (code || '').replace(/(\d{5})(?=\d)/g, '$1 ');

/** Codes vergleichen: einer für den ganzen Anruf, einer je Person. */
export function securityDialog(userId = null) {
  const s = voice.state;
  const c = currentChannel();
  const others = callMembers(c).filter((m) => m.user_id !== me());
  const out = h('div.code-person');
  async function show(id) {
    if (!id) {
      out.replaceChildren();
      return;
    }
    out.replaceChildren(h('span.spinner'));
    try {
      const code = await api.voiceCode(id);
      out.replaceChildren(code ? h('code.security-code', { text: groups(code) }) : h('p', { text: t('voice.codeUnavailable') }));
    } catch (err) {
      out.replaceChildren(h('p', { text: errorText(err) }));
    }
  }
  const pick = h('select.field', { onChange: () => show(pick.value) },
    h('option', { value: '', text: t('voice.codePick') }),
    others.map((m) => h('option', { value: m.user_id, text: m.name, selected: m.user_id === userId })));
  modal({
    title: securityState().text,
    body: () => h('div', null, ...(s.encrypted
      ? [h('p', { text: t('voice.encryptedText') }),
        s.code ? h('code.security-code', { text: groups(s.code) }) : null,
        s.code ? h('p.hint', { text: t('voice.codeHint') }) : null,
        others.length ? field(t('voice.codePerson'), pick, t('voice.codePersonHint')) : null, out]
      : [h('p', { text: t(s.encrypted === false ? 'voice.notEncryptedText' : 'voice.encryptingText') })]).filter(Boolean)),
  });
  if (userId && s.encrypted) show(userId);
}

// ----------------------------------------------------------- Menü einer Person

function volumeRow(userId, stream, label) {
  const start = userVolume(userId, stream);
  const value = h('span.value', { text: `${Math.round(start.volume * 100)} %` });
  const input = h('input', {
    type: 'range', min: '0', max: '200', step: '5', value: String(Math.round(start.volume * 100)), 'aria-label': label,
    onInput: () => {
      value.textContent = `${input.value} %`;
      setUserVolume(userId, stream, { volume: Number(input.value) / 100 });
    },
  });
  return h('div.volume-row', null, h('b', { text: label }), h('div.range', null, input, value));
}

/** Verschieben: Auswahl eines anderen Sprachkanals desselben Servers. */
function moveMenu(c, m, anchor) {
  const targets = (store.channels.get(c.guildId) || []).filter((x) => isVoiceKind(x) && x.id !== c.id);
  menu({
    anchor,
    align: 'start',
    items: targets.map((x) => ({ icon: x.kind === 13 ? 'stage' : 'speaker', label: x.name, action: () => run(api.voiceModerate(c.guildId, m.user_id, { move: x.id })) })),
  });
}

export function voiceMemberMenu(c, m, anchor, { showProfile } = {}) {
  const own = m.user_id === me();
  const here = isIn(c.id);
  const info = c.voice_info || {};
  const gid = c.isDm ? null : c.guildId;
  const pop = popover({ anchor, label: m.name, className: 'member-menu' });
  const item = (name, label, action, danger = false) => h(`button.menu-item${danger ? '.danger' : ''}`, {
    type: 'button', onClick: () => { pop.close(); action(); },
  }, icon(name), label);
  const localMute = userVolume(m.user_id).muted;
  const rows = [
    h('div.member-menu-head', null, avatarOf(m, 32, gid, 'sm'), h('b', { text: m.name })),
    !own && here ? volumeRow(m.user_id, false, t('voice.volume')) : null,
    !own && here && streamOf(m.user_id) ? volumeRow(m.user_id, true, t('voice.streamVolume')) : null,
    !own && here ? item(localMute ? 'volume' : 'micOff', t(localMute ? 'voice.unmuteLocal' : 'voice.muteLocal'), () => setUserVolume(m.user_id, false, { muted: !localMute })) : null,
    showProfile ? item('user', t('profile.title'), () => showProfile(personOf(m), anchor, gid)) : null,
    !own && here && voice.state.encrypted ? item('shield', t('voice.compareCode'), () => securityDialog(m.user_id)) : null,
  ];
  if (!c.isDm) {
    const moderate = (action) => run(api.voiceModerate(c.guildId, m.user_id, action));
    const mod = [
      isStage(c) && info.moderator ? (m.suppressed
        ? item('mic', t('stage.invite'), () => run(api.stageVoice('invite', m.user_id)))
        : item('down', t('stage.toAudience'), () => run(api.stageVoice('listen', m.user_id)))) : null,
      info.can_mute && !isStage(c) ? item(m.server_muted ? 'mic' : 'micOff', t(m.server_muted ? 'voice.serverUnmute' : 'voice.serverMute'), () => moderate({ mute: !m.server_muted })) : null,
      info.can_deafen && !isStage(c) ? item(m.server_deafened ? 'head' : 'headOff', t(m.server_deafened ? 'voice.serverUndeafen' : 'voice.serverDeafen'), () => moderate({ deafen: !m.server_deafened })) : null,
      info.can_move ? item('join', t('voice.moveTo'), () => moveMenu(c, m, anchor)) : null,
      info.can_move && !own ? item('x', t('voice.disconnectUser'), () => moderate({ move: null }), true) : null,
    ].filter(Boolean);
    if (mod.length) rows.push(h('hr.menu-sep'), ...mod);
  }
  pop.el.append(...rows.filter(Boolean));
  pop.reposition();
}

// --------------------------------------------------------------- Anrufansicht

const GAP = 10;

/** Größte Kachelbreite (16:9), bei der alle in die Fläche passen. */
export function tileWidth(count, width, height) {
  let best = 0;
  for (let cols = 1; cols <= count; cols += 1) {
    const rows = Math.ceil(count / cols);
    const w = Math.min((width - GAP * (cols - 1)) / cols, ((height - GAP * (rows - 1)) / rows) * (16 / 9));
    best = Math.max(best, w);
  }
  return Math.floor(best);
}

const clock = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const two = (n) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
};

/**
 * app: { showProfile(user, anchor, guildId), chatVisible(), toggleChat() }
 * Die Ansicht zeigt immer den Kanal, den der Chat gerade offen hat.
 */
export function createCallView(app) {
  const status = h('div.call-status', { role: 'status' });
  const grid = h('div.tiles');
  const controls = h('div.call-controls');
  const el = h('section.call', { hidden: true, 'aria-label': t('voice.call') }, status, grid, controls);
  /** Schlüssel → { el, update(), remove() } */
  const tiles = new Map();
  let channel = null;
  let focused = null;

  const layout = () => {
    if (el.hidden) return;
    const n = tiles.size;
    if (!n) return;
    // 3 px Innenabstand je Seite (Platz für den Ring um Sprechende)
    const width = grid.clientWidth - 8;
    const height = grid.clientHeight - 8;
    if (width < 40 || height < 40) return;
    const big = focused && tiles.get(focused);
    const w = big ? 0 : Math.max(120, tileWidth(n, width, height));
    grid.classList.toggle('focus', !!big);
    if (big) {
      // Die übrigen möglichst in einer Reihe darunter
      const small = n > 1 ? Math.max(96, Math.min(196, height * 0.25 * (16 / 9), (width - GAP * (n - 2)) / (n - 1))) : 0;
      // Der Umbruch dazwischen (.tiles.focus::before) zählt als eigene Zeile: zwei Abstände
      const bw = Math.min(width, (height - (small ? small * (9 / 16) + 2 * GAP : 0)) * (16 / 9));
      big.el.style.setProperty('--tile', `${Math.floor(bw)}px`);
      for (const [k, tile] of tiles) if (k !== focused) tile.el.style.setProperty('--tile', `${Math.floor(small)}px`);
    } else {
      for (const tile of tiles.values()) tile.el.style.setProperty('--tile', `${w}px`);
    }
    for (const [k, tile] of tiles) tile.setLarge(k === focused || (!big && w >= 480));
  };
  new ResizeObserver(layout).observe(grid);

  const setFocus = (key) => {
    focused = focused === key ? null : key;
    for (const [k, tile] of tiles) tile.el.classList.toggle('focused', k === focused);
    const f = focused && tiles.get(focused);
    if (f) grid.prepend(f.el);
    layout();
  };

  /** Kachel einer Person (kind 'user') oder ihrer Übertragung ('stream'). */
  function createTile(key, kind) {
    const media = h('div.tile-media');
    const label = h('div.tile-name');
    const badge = h('div.tile-badge');
    const actions = h('div.tile-actions');
    const tile = h(`div.tile.${kind}`, { tabindex: '0', role: 'group' }, media, badge, label, actions);
    let member = null;
    let shown = null; // was gerade in `media` steht
    let detach = null;
    let canvas = null;
    let large = false;
    let link = null;

    const setMedia = (name, build) => {
      if (shown === name) return;
      shown = name;
      if (detach) detach();
      detach = null;
      canvas = null;
      media.replaceChildren(...build());
    };
    const video = (l, userId) => {
      setMedia(`video:${l}`, () => {
        canvas = h('canvas');
        link = l;
        detach = showVideo(canvas, l, userId, large);
        return [canvas];
      });
    };

    const openMenu = (anchor) => voiceMemberMenu(channel, member, anchor, app);
    tile.addEventListener('click', (e) => { if (!e.target.closest('button')) setFocus(key); });
    tile.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === tile) setFocus(key); });
    tile.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      openMenu(isTouch() ? null : { getBoundingClientRect: () => ({ left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY }) });
    });

    return {
      el: tile,
      setLarge(next) {
        if (large === next) return;
        large = next;
        if (canvas) detach = showVideo(canvas, link, member.user_id, large);
      },
      update(m, ringing) {
        member = m;
        const own = m.user_id === me();
        const here = isIn(channel.id);
        tile.dataset.user = m.user_id;
        tile.classList.toggle('ringing', !!ringing);
        tile.setAttribute('aria-label', kind === 'stream' ? t('voice.streamBy', { name: m.name }) : m.name);
        const gid = channel.isDm ? null : channel.guildId;
        const picture = () => [avatarOf(m, 128, gid, 'tile-avatar')];
        if (kind === 'stream') {
          const s = streamOf(m.user_id);
          if (own) {
            const v = ownVideo('share');
            setMedia(v ? `own-share:${v.dataset.id}` : 'wait', () => (v ? [v] : [h('span.spinner')]));
          } else if (s && s.connected && videoOf(m.user_id, s.link)) video(s.link, m.user_id);
          else if (s) setMedia('wait', () => [h('span.spinner')]);
          else {
            setMedia('offer', () => [h('div.stream-offer', null, avatarOf(m, 64, gid, 'sm'),
              h('button.btn.primary.small', {
                type: 'button', text: t('voice.watch'), disabled: !here,
                onClick: () => run(api.streamWatch(m.user_id, true)),
              }))]);
            const b = media.querySelector('button');
            if (b) b.disabled = !here;
          }
          badge.replaceChildren(h('span.live', { text: t('sidebar.live') }), ...(s && s.viewers.length ? [h('span.viewers', { title: tn('voice.viewers', s.viewers.length) }, icon('eye'), String(s.viewers.length))] : []));
        } else {
          const v = here && videoOf(m.user_id, voice.state.link);
          const mine = own && ownVideo('camera');
          if (mine) setMedia(`own-camera:${mine.dataset.id}`, () => [mine]);
          else if (v && v.streams.some((x) => x.active)) video(voice.state.link, m.user_id);
          else setMedia(`avatar:${m.avatar}:${m.guild_avatar}`, picture);
          badge.replaceChildren(...(m.hand ? [h('span.hand', { title: t('stage.wantsToSpeak'), role: 'img', 'aria-label': t('stage.wantsToSpeak') }, icon('hand'))] : []));
        }
        media.classList.toggle('mirror', String(shown).startsWith('own-camera') && store.settings.voiceMirror !== false);
        const local = !own && userVolume(m.user_id).muted;
        const flags = kind === 'stream' ? [] : [
          ringing ? null : (m.deafened ? icon('headOff', 'flag') : (m.muted || local ? icon('micOff', local || m.server_muted ? 'flag danger' : 'flag') : null)),
        ];
        label.replaceChildren(...[...flags, h('span', { text: kind === 'stream' ? t('voice.streamBy', { name: m.name }) : m.name }), ringing ? h('small', { text: t('voice.ringing') }) : null].filter(Boolean));
        const watching = kind === 'stream' && !own && streamOf(m.user_id);
        actions.replaceChildren(...[
          watching ? h('button.icon-btn', { type: 'button', title: t('voice.unwatch'), 'aria-label': t('voice.unwatch'), onClick: () => run(api.streamWatch(m.user_id, false)) }, icon('x')) : null,
          document.fullscreenEnabled && canvas ? h('button.icon-btn', { type: 'button', title: t('voice.fullscreen'), 'aria-label': t('voice.fullscreen'), onClick: () => fullscreen(tile) }, icon('expand')) : null,
          ringing ? null : h('button.icon-btn', { type: 'button', title: t('voice.menuFor', { name: m.name }), 'aria-label': t('voice.menuFor', { name: m.name }), onClick: (e) => openMenu(e.currentTarget) }, icon('dots')),
        ].filter(Boolean));
      },
      remove() {
        if (detach) detach();
        tile.remove();
      },
    };
  }

  function fullscreen(tile) {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else tile.requestFullscreen().catch(() => {});
  }

  /** Wer eine Kachel bekommt: Übertragungen zuerst, dann Sprecher, zuletzt wen es noch klingelt. */
  function wanted() {
    const members = callMembers(channel);
    const list = [];
    for (const m of members) if (m.stream || (m.user_id === me() && ownStream())) list.push({ key: `s${m.user_id}`, kind: 'stream', member: m });
    const people = isStage(channel) ? members.filter((m) => !m.suppressed || m.hand) : members;
    for (const m of people) list.push({ key: `u${m.user_id}`, kind: 'user', member: m });
    if (channel.isDm) {
      const call = voice.calls.get(channel.id);
      for (const uid of (call ? call.ringing : [])) {
        const u = channel.recipients.find((r) => r.id === uid);
        if (u && !members.some((m) => m.user_id === uid)) {
          list.push({ key: `u${uid}`, kind: 'user', ringing: true, member: { user_id: uid, name: u.global_name || u.username, avatar: u.avatar, bot: u.bot } });
        }
      }
    }
    return list.slice(0, 40);
  }

  function renderTiles() {
    const list = wanted();
    const keys = new Set(list.map((x) => x.key));
    for (const [key, tile] of tiles) {
      if (keys.has(key)) continue;
      tile.remove();
      tiles.delete(key);
      if (focused === key) focused = null;
    }
    for (const x of list) {
      if (!tiles.has(x.key)) tiles.set(x.key, createTile(x.key, x.kind));
      tiles.get(x.key).update(x.member, x.ringing);
    }
    // Reihenfolge nur anfassen, wenn nötig: Umhängen hält Videos an
    const order = [...(focused ? [focused] : []), ...list.map((x) => x.key).filter((k) => k !== focused)];
    order.forEach((key, i) => {
      const node = tiles.get(key).el;
      if (grid.children[i] !== node) grid.insertBefore(node, grid.children[i] || null);
    });
    const note = grid.querySelector('.call-empty');
    if (note) note.remove();
    if (!list.length) grid.append(h('p.call-empty', { text: t(isStage(channel) ? 'stage.empty' : 'voice.empty') }));
    renderSpeaking();
    layout();
  }

  function renderSpeaking() {
    const here = channel && isIn(channel.id);
    for (const [key, tile] of tiles) {
      if (key.startsWith('u')) tile.el.classList.toggle('speaking', !!here && voice.speaking.has(key.slice(1)));
    }
  }

  function renderStatus() {
    const s = voice.state;
    const here = isIn(channel.id);
    const info = channel.voice_info || {};
    const parts = [];
    if (isStage(channel) && info.stage != null) parts.push(h('b', { text: info.stage || t('stage.live') }));
    else if (info.status) parts.push(h('span.voice-status', { text: info.status }));
    if (isStage(channel)) {
      const listeners = callMembers(channel).filter((m) => m.suppressed).length;
      if (listeners) parts.push(h('span', { text: tn('stage.listeners', listeners) }));
    }
    if (here) {
      if (s.status !== 'connected') parts.push(h('span.wait', null, h('span.spinner'), t(s.status === 'connecting' ? 'voice.connecting' : 'voice.reconnecting')));
      else {
        const sec = securityState();
        parts.push(h(`button.security.${sec.cls}`, { type: 'button', title: sec.text, onClick: () => securityDialog() }, icon(sec.name), h('span', { text: sec.text })));
      }
      if (s.input_error) parts.push(h('span.warn', null, icon('warn'), t('voice.microphoneFailed', { reason: s.input_error })));
      if (s.suppressed && !isStage(channel)) parts.push(h('span.warn', null, icon('warn'), t('voice.maySpeakNot')));
    }
    status.replaceChildren(...parts);
    status.hidden = !parts.length;
  }

  function renderControls() {
    const here = isIn(channel.id);
    const call = channel.isDm ? voice.calls.get(channel.id) : null;
    const info = channel.voice_info || {};
    const chat = channel.isDm ? null : control({
      name: 'message', label: t(app.chatVisible() ? 'voice.hideChat' : 'voice.showChat'), on: app.chatVisible(), action: () => app.toggleChat(),
    });
    if (!here) {
      const full = info.limit && callMembers(channel).length >= info.limit && !info.can_move;
      const locked = !channel.isDm && !info.can_connect;
      controls.replaceChildren(...[
        h('button.btn.primary.join-call', { type: 'button', disabled: full || locked, onClick: () => join(channel.id) }, icon(channel.isDm ? 'phone' : 'join'),
          t(locked ? 'voice.noAccess' : (full ? 'voice.full' : (inCall() ? 'voice.switchHere' : 'voice.join')))),
        call && call.incoming ? h('button.btn.danger', { type: 'button', onClick: () => decline(channel.id) }, icon('hangup'), t('voice.decline')) : null,
        chat,
      ].filter(Boolean));
      return;
    }
    const push = store.settings.voiceMode === 'push' && isTouch() ? h('button.btn.push-to-talk', { type: 'button', text: t('voice.holdToTalk') }) : null;
    if (push) holdToTalk(push);
    controls.replaceChildren(...[
      push,
      ...muteButtons(),
      store.platform === 'android' ? control({ name: 'volume', label: t('voice.outputPick'), action: (a) => outputMenu(a) }) : null,
      ...videoButtons(),
      ...stageButtons(channel),
      info.can_soundboard ? control({ name: 'music', label: t('soundboard.title'), action: (a) => soundboard(a) }) : null,
      chat,
      control({ name: 'hangup', label: t('voice.leave'), danger: true, action: () => leave() }),
    ].filter(Boolean));
  }

  function update() {
    const call = channel && channel.isDm ? voice.calls.get(channel.id) : null;
    const visible = !!channel && (isVoiceKind(channel) || !!call || isIn(channel.id));
    el.hidden = !visible;
    if (!visible) {
      for (const tile of tiles.values()) tile.remove();
      tiles.clear();
      focused = null;
      clear(grid);
      return false;
    }
    renderStatus();
    renderControls();
    renderTiles();
    return true;
  }

  live('voice-speaking', renderSpeaking);
  live('voice-effect', (e) => {
    const tile = e.emoji && tiles.get(`u${e.user_id}`);
    if (!tile) return;
    const pic = e.emoji.id ? h('img', { src: emojiUrl(e.emoji.id, e.emoji.animated), alt: '' }) : h('span', { text: e.emoji.name || '' });
    const bubble = h('div.tile-effect', null, pic);
    tile.el.append(bubble);
    setTimeout(() => bubble.remove(), 2400);
  });

  return {
    el,
    chatVisible: () => app.chatVisible(),
    /** Kanal zeigen (oder null); liefert, ob es etwas zu sehen gibt. */
    show(next) {
      if (!next || !channel || next.id !== channel.id) {
        for (const tile of tiles.values()) tile.remove();
        tiles.clear();
        focused = null;
        clear(grid);
      }
      channel = next;
      return update();
    },
    update,
  };
}

// ---------------------------------------------------------- Leiste im Anruf

/** Über der Nutzerleiste: Verbindung, Kanal, Dauer und die wichtigsten Knöpfe. */
export function createVoicePanel({ openChannel }) {
  const el = h('div.voice-panel', { hidden: true });
  let time = null;
  function render() {
    const s = voice.state;
    el.hidden = !inCall();
    time = null;
    if (el.hidden) {
      clear(el);
      return;
    }
    const connected = s.status === 'connected';
    const sec = securityState();
    const quality = voice.ping == null ? '' : ` · ${t('voice.ping', { ms: voice.ping })}`;
    time = h('span.time');
    const c = currentChannel();
    const more = videoButtons();
    if (c && c.voice_info && c.voice_info.can_soundboard) more.push(control({ name: 'music', label: t('soundboard.title'), action: (a) => soundboard(a) }));
    el.replaceChildren(
      h('div.voice-line', null,
        h('button.voice-where', { type: 'button', title: t('voice.openCall'), onClick: () => openChannel(s.channel_id, s.guild_id) },
          h(`b.${connected ? 'ok' : 'wait'}`, { text: `${t(connected ? 'voice.connected' : (s.status === 'connecting' ? 'voice.connecting' : 'voice.reconnecting'))}${connected ? quality : ''}` }),
          h('small', null, h('span.name', { text: s.guild_name ? `${s.channel_name} / ${s.guild_name}` : s.channel_name }), time)),
        connected ? h(`button.icon-btn.security.${sec.cls}`, { type: 'button', title: sec.text, 'aria-label': sec.text, onClick: () => securityDialog() }, icon(sec.name)) : h('span'),
        h('button.icon-btn.danger', { type: 'button', title: t('voice.leave'), 'aria-label': t('voice.leave'), onClick: () => leave() }, icon('hangup'))),
      ...(more.length ? [h('div.voice-buttons', null, ...more)] : []));
    tick();
  }
  function tick() {
    if (time && voice.state.since) time.textContent = clock(Date.now() - voice.state.since);
  }
  const timer = setInterval(() => { if (!document.hidden) tick(); }, 1000);
  subscriptions.push(() => clearInterval(timer));
  live('voice', render);
  live('voice-stats', render);
  render();
  return el;
}

/** Schmaler Balken im Chat (Handy): Der Anruf läuft in einem anderen Kanal weiter. */
export function createCallStrip({ openChannel }) {
  const el = h('div.call-strip', { hidden: true });
  function render(channelId) {
    const show = inCall() && voice.state.channel_id !== channelId;
    el.hidden = !show;
    if (!show) return;
    el.replaceChildren(
      h('button.strip-where', { type: 'button', onClick: () => openChannel(voice.state.channel_id, voice.state.guild_id) }, icon('phone'), h('span', { text: voice.state.channel_name })),
      ...muteButtons(true).slice(0, 1),
      control({ name: 'hangup', label: t('voice.leave'), danger: true, small: true, action: () => leave() }));
  }
  return { el, render };
}

// --------------------------------------------------------- Eingehende Anrufe

let tray = null;

function renderIncoming({ openChannel }) {
  const list = [...voice.calls.values()].filter((c) => c.incoming && !isIn(c.channel_id));
  if (!list.length) {
    if (tray) tray.remove();
    tray = null;
    return;
  }
  if (!tray) {
    tray = h('div.incoming', { role: 'alertdialog', 'aria-label': t('voice.incoming') });
    document.body.append(tray);
  }
  tray.replaceChildren(...list.map((c) => {
    const dm = store.dm(c.channel_id);
    const first = dm && dm.recipients[0];
    const name = dm ? dm.name : t('voice.incoming');
    const picture = dm && dm.kind === 3
      ? avatarEl(groupIconUrl(dm, 64), name, dm.id)
      : avatarEl(first ? userAvatarUrl(first, 64) : null, name, first ? first.id : c.channel_id);
    const accept = async (video) => {
      openChannel(c.channel_id, '@me');
      await startCall(c.channel_id, { video });
    };
    return h('div.incoming-call', null,
      picture,
      h('div.incoming-text', null, h('b', { text: name }), h('small', { text: t('voice.incomingText') })),
      h('button.call-btn.danger', { type: 'button', title: t('voice.decline'), 'aria-label': t('voice.decline'), onClick: () => decline(c.channel_id) }, icon('hangup')),
      canSendCamera() ? h('button.call-btn.accept', { type: 'button', title: t('voice.acceptVideo'), 'aria-label': t('voice.acceptVideo'), onClick: () => accept(true) }, icon('video')) : null,
      h('button.call-btn.accept', { type: 'button', title: t('voice.accept'), 'aria-label': t('voice.accept'), onClick: () => accept(false) }, icon('phone')));
  }));
}

const ringing = () => [...voice.calls.values()].find((c) => c.incoming && !isIn(c.channel_id));
export const hasIncoming = () => !!ringing();

/** Tastenkürzel: den eingehenden Anruf annehmen; false, wenn keiner da ist */
export function answerCall() {
  const call = ringing();
  if (call) emit('voice-accept', call.channel_id);
  return !!call;
}

export function initIncoming(app) {
  const render = () => renderIncoming(app);
  live('voice-accept', async (id) => {
    app.openChannel(id, '@me');
    await startCall(id);
  });
  live('calls', render);
  live('voice', render);
  render();
}
