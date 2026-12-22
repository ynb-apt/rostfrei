// Vorschau: Anrufe und Sprachkanäle ohne echten Ton. Videos anderer Leute
// werden gezeichnet und mit den Codecs des Browsers kodiert – der Weg durch
// Dekoder und Kacheln ist derselbe wie in der App.

const INFO = {
  can_connect: true, can_speak: true, can_stream: true, can_use_vad: true, can_mute: false, can_deafen: false, can_move: false,
  can_set_status: false, can_soundboard: true, can_request: false, moderator: false, limit: 0, bitrate: 64000, region: null, status: null, stage: null, since: null,
};
export const voiceInfo = (extra = {}) => ({ ...INFO, ...extra });
export const voiceMember = (u, extra = {}) => ({
  user_id: u.id, name: u.global_name || u.username, avatar: null, guild_avatar: null, bot: u.bot, muted: false, deafened: false,
  server_muted: false, server_deafened: false, suppressed: false, hand: false, video: false, stream: false, ...extra,
});

/** Kurzer Piepton als WAV (statt der Klänge von Discords Server) */
function beep(freq) {
  const rate = 8000;
  const n = rate / 4;
  const bytes = new Uint8Array(44 + n);
  const v = new DataView(bytes.buffer);
  const text = (at, s) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF'); v.setUint32(4, 36 + n, true); text(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true); text(36, 'data'); v.setUint32(40, n, true);
  for (let i = 0; i < n; i++) v.setUint8(44 + i, 128 + 40 * Math.sin((i / rate) * freq * 6.283) * (1 - i / n));
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return `data:audio/wav;base64,${btoa(s)}`;
}

export function createVoiceMock({ L, emit, fail, t, me, people, channels, dms, guilds, settings, patchSettings }) {
  const blank = () => ({
    status: 'idle', guild_id: null, channel_id: null, channel_name: null, guild_name: null, stage: false, muted: false, deafened: false,
    server_muted: false, server_deafened: false, suppressed: false, hand: false, no_microphone: false, camera: false, encrypted: null, code: null,
    since: null, link: null, codec: null, streams: [], videos: [], input_error: null, output_error: null,
  });
  let v = blank();
  const calls = new Map();
  let epoch = 0;
  let nextLink = 1;
  let frames = null;
  let speakTimer = null;
  let levelTimer = null;
  const generators = new Map(); // ssrc → { stop, key }
  const log = { frames: 0, keys: 0, bytes: 0, done: 0, wants: [] };
  const publish = () => emit('rf:voice', v);
  const publishCalls = () => emit('rf:calls', [...calls.values()]);
  const guildOf = (cid) => Object.keys(channels).find((g) => channels[g].some((c) => c.id === cid)) || null;
  const chan = (cid) => channels[guildOf(cid)]?.find((c) => c.id === cid);
  const refresh = (cid) => {
    const gid = guildOf(cid);
    if (gid) emit('rf:channels', { guild_id: gid, channels: channels[gid] });
    else publishCalls();
  };
  const digits = (n, seed) => Array.from({ length: n }, (_, i) => (seed * 7 + i * 13 + ((i * i * seed) % 11)) % 10).join('');

  function members(cid) {
    const c = chan(cid);
    if (c) return c.voice || (c.voice = []);
    return calls.get(cid)?.members || [];
  }
  const mine = () => members(v.channel_id).find((m) => m.user_id === me.id);

  function syncMe() {
    const m = mine();
    if (m) Object.assign(m, { muted: v.muted || v.deafened || v.server_muted || v.suppressed, deafened: v.deafened, video: v.camera, stream: v.streams.some((s) => s.own), hand: v.hand, suppressed: v.suppressed });
    if (v.channel_id) refresh(v.channel_id);
  }

  /** Kamerabilder der anderen im Kanal */
  function syncVideos() {
    v.videos = v.videos.filter((x) => x.link !== v.link);
    if (v.status === 'connected') {
      members(v.channel_id).forEach((m, i) => {
        if (m.video && m.user_id !== me.id) v.videos.push({ link: v.link, user_id: m.user_id, streams: [{ ssrc: 100 + i * 2, quality: 50, active: true }, { ssrc: 101 + i * 2, quality: 100, active: true }] });
      });
    }
  }

  function leave() {
    epoch += 1;
    clearInterval(speakTimer);
    for (const g of generators.values()) g.stop();
    generators.clear();
    const cid = v.channel_id;
    if (!cid) return;
    const c = chan(cid);
    if (c) c.voice = (c.voice || []).filter((m) => m.user_id !== me.id);
    else {
      const call = calls.get(cid);
      if (call) {
        call.members = call.members.filter((m) => m.user_id !== me.id);
        call.ringing = [];
        if (!call.members.length) calls.delete(cid);
      }
    }
    v = { ...blank(), muted: v.muted, deafened: v.deafened };
    publish();
    refresh(cid);
  }

  function later(ms, fn) {
    const at = epoch;
    setTimeout(() => { if (at === epoch) fn(); }, ms);
  }

  function join(cid, ring, encode) {
    if (settings().proxyMode !== 'off') return fail(t('core.voice.proxy'));
    leave();
    const c = chan(cid);
    const gid = guildOf(cid);
    const dm = dms().find((d) => d.id === cid);
    if (!c && !dm) return fail(t('core.voice.noChannel'));
    const stage = !!c && c.kind === 13;
    v = {
      ...blank(), status: 'connecting', guild_id: gid, channel_id: cid, channel_name: c ? c.name : dm.name, guild_name: gid ? guilds().find((g) => g.id === gid).name : null,
      stage, muted: v.muted || settings().voiceJoinMuted, deafened: v.deafened, suppressed: stage, link: nextLink++, codec: encode.includes('vp8') ? 'vp8' : encode[0] || null,
    };
    epoch += 1;
    publish();
    later(500, () => {
      if (dm) {
        const call = calls.get(cid) || { channel_id: cid, ringing: [], incoming: false, region: 'rotterdam', members: [], unavailable: false };
        call.incoming = false;
        call.members = [...call.members.filter((m) => m.user_id !== me.id), voiceMember(me)];
        if (ring) call.ringing = dm.recipients.map((r) => r.id);
        calls.set(cid, call);
        if (ring) {
          later(3500, () => {
            const r = dm.recipients[0];
            call.ringing = call.ringing.filter((x) => x !== r.id);
            call.members.push(voiceMember(r, { video: true }));
            syncVideos();
            publish();
            publishCalls();
          });
        }
      } else c.voice = [...(c.voice || []), voiceMember(me)];
      Object.assign(v, { status: 'connected', since: Date.now(), encrypted: stage ? false : true, code: stage ? null : digits(30, 3) });
      syncVideos();
      syncMe();
      publish();
      emit('rf:voice_stats', { link: v.link, ping: 24, loss: 0 });
      speakTimer = setInterval(() => {
        const list = members(v.channel_id).filter((m) => !m.muted && Math.random() < 0.45).map((m) => m.user_id);
        emit('rf:speaking', { link: v.link, users: list });
      }, 1300);
    });
    return null;
  }

  // ------------------------------------------------------------ Bewegtbilder
  function deliver(link, user, ssrc, chunk, codec) {
    if (!frames) return;
    const name = new TextEncoder().encode(codec);
    const bytes = new Uint8Array(32 + name.length + chunk.byteLength);
    const d = new DataView(bytes.buffer);
    d.setUint8(0, name.length);
    d.setUint8(1, chunk.type === 'key' ? 1 : 0);
    d.setUint32(4, link, true);
    d.setBigUint64(8, BigInt(user), true);
    d.setBigUint64(16, BigInt(Math.round(chunk.timestamp)), true);
    d.setUint32(24, ssrc, true);
    bytes.set(name, 32);
    chunk.copyTo(bytes.subarray(32 + name.length));
    frames.onmessage(bytes.buffer);
  }

  /** Zeichnet eine kleine Szene: Bildschirm mit Code oder ein „Kamerabild“. */
  function generator(link, user, ssrc, screen, large) {
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = large ? [1280, 720] : [480, 270];
    const g = canvas.getContext('2d');
    let wantKey = true;
    let n = 0;
    const encoder = new VideoEncoder({ output: (chunk) => deliver(link, user, ssrc, chunk, 'vp8'), error: (e) => console.warn('Vorschau-Video:', e) });
    encoder.configure({ codec: 'vp8', width: canvas.width, height: canvas.height, bitrate: 1_500_000, framerate: 15, latencyMode: 'realtime' });
    const s = canvas.width / 1280;
    const draw = () => {
      g.setTransform(s, 0, 0, s, 0, 0);
      if (screen) {
        g.fillStyle = '#171413'; g.fillRect(0, 0, 1280, 720);
        g.fillStyle = '#211d1b'; g.fillRect(0, 0, 230, 720); g.fillRect(0, 0, 1280, 44);
        for (let i = 0; i < 12; i++) { g.fillStyle = i === 3 ? '#e8590c' : '#4a423c'; g.fillRect(24, 76 + i * 34, 90 + ((i * 53) % 90), 12); }
        const colors = ['#f4a261', '#69db7c', '#4dabf7', '#b8ada5', '#e76f51'];
        for (let i = 0; i < 17; i++) {
          let x = 270 + ((i * 3) % 4) * 32;
          for (let k = 0; k < 2 + (i % 4); k++) { const w = 60 + ((i * 47 + k * 91) % 150); g.fillStyle = colors[(i + k) % 5]; g.fillRect(x, 78 + i * 36, w, 14); x += w + 16; }
        }
        if (n % 14 < 7) { g.fillStyle = '#eee8e3'; g.fillRect(270 + (n % 220) * 4, 690, 12, 20); }
      } else {
        const sky = g.createLinearGradient(0, 0, 0, 720); sky.addColorStop(0, '#5c677d'); sky.addColorStop(1, '#33415c');
        g.fillStyle = sky; g.fillRect(0, 0, 1280, 720);
        g.fillStyle = '#7d8597'; g.fillRect(90, 90, 260, 340);
        const sway = Math.sin(n / 12) * 14;
        g.fillStyle = '#e8590c'; g.beginPath(); g.ellipse(640 + sway, 760, 300, 260, 0, 0, 7); g.fill();
        g.fillStyle = '#ffd8a8'; g.beginPath(); g.arc(640 + sway, 350, 150, 0, 7); g.fill();
        g.fillStyle = '#4a2c17'; g.beginPath(); g.arc(640 + sway, 300, 160, Math.PI, 0); g.fill();
        g.fillStyle = '#222'; g.beginPath(); g.arc(590 + sway, 350, 13, 0, 7); g.arc(690 + sway, 350, 13, 0, 7); g.fill();
        g.lineWidth = 10; g.strokeStyle = '#a34a28'; g.beginPath(); g.arc(640 + sway, 400, 46, 0.3, Math.PI - 0.3); g.stroke();
      }
    };
    const timer = setInterval(() => {
      if (encoder.state !== 'configured' || encoder.encodeQueueSize > 2) return;
      draw();
      const frame = new VideoFrame(canvas, { timestamp: n * 66_667 });
      encoder.encode(frame, { keyFrame: wantKey });
      wantKey = false;
      frame.close();
      n += 1;
    }, 67);
    return { key: () => { wantKey = true; }, stop: () => { clearInterval(timer); if (encoder.state !== 'closed') encoder.close(); } };
  }

  const all = () => (typeof VideoEncoder === 'function' ? v.videos : []);

  const handlers = {
    voice_state: () => v,
    get_calls: () => [...calls.values()],
    voice_join: ({ channelId, ring, encode }) => join(channelId, ring, encode),
    voice_leave: () => leave(),
    voice_mute: ({ muted, deafened }) => {
      if (deafened !== null) v.deafened = deafened;
      if (muted !== null) {
        if (!muted) v.deafened = false;
        v.muted = muted;
      }
      publish();
      syncMe();
    },
    voice_key: ({ down }) => { log.key = down; },
    try_push_key: () => 'Strg+Leertaste',
    voice_user_volume: ({ userId, stream, volume, muted }) => {
      const key = stream ? `stream:${userId}` : userId;
      patchSettings({ voiceUsers: { ...(settings().voiceUsers || {}), [key]: { volume, muted } } });
      return settings();
    },
    voice_devices: () => ({
      inputs: [{ id: 'in1', name: L('Internes Mikrofon', 'Built-in microphone'), default: true }, { id: 'in2', name: 'USB-Headset', default: false }],
      outputs: [{ id: 'out1', name: L('Lautsprecher', 'Speakers'), default: true }, { id: 'out2', name: 'USB-Headset', default: false }],
    }),
    voice_sound_sources: () => [{ id: 'system', name: '' }, { id: 'app1', name: 'Factorio' }],
    voice_check: ({ meter }) => {
      clearInterval(levelTimer);
      if (meter) levelTimer = setInterval(() => { const db = -70 + Math.random() * 55; emit('rf:voice_level', { db, open: db > settings().voiceThreshold }); }, 80);
    },
    voice_stop_ringing: ({ channelId, userIds }) => {
      const call = calls.get(channelId);
      if (!call) return;
      if (userIds) call.ringing = call.ringing.filter((x) => !userIds.includes(x));
      else call.incoming = false;
      publishCalls();
    },
    voice_ring: () => null,
    voice_code: ({ userId }) => (v.encrypted ? new Promise((r) => { setTimeout(() => r(digits(45, Number(userId.slice(-2)))), 300); }) : null),
    voice_moderate: ({ userId, action }) => {
      const gid = v.guild_id || Object.keys(channels).find((g) => channels[g].some((c) => (c.voice || []).some((m) => m.user_id === userId)));
      const from = channels[gid].find((c) => (c.voice || []).some((m) => m.user_id === userId));
      const m = from.voice.find((x) => x.user_id === userId);
      if ('mute' in action) Object.assign(m, { server_muted: action.mute, muted: action.mute });
      if ('deafen' in action) Object.assign(m, { server_deafened: action.deafen, deafened: action.deafen });
      if ('move' in action) {
        from.voice = from.voice.filter((x) => x !== m);
        const to = channels[gid].find((c) => c.id === action.move);
        if (to) to.voice = [...(to.voice || []), m];
      }
      syncVideos();
      publish();
      refresh(from.id);
    },
    stage_voice: ({ action, userId }) => {
      if (userId) {
        const m = members(v.channel_id).find((x) => x.user_id === userId);
        if (m) Object.assign(m, { suppressed: action === 'listen', muted: action === 'listen', hand: false });
      } else {
        v.hand = action === 'hand';
        if (action === 'speak' || action === 'listen') v.suppressed = action === 'listen';
      }
      publish();
      syncMe();
    },
    stage_topic: ({ channelId, topic }) => { chan(channelId).voice_info.stage = topic; refresh(channelId); },
    set_voice_status: ({ channelId, status }) => { chan(channelId).voice_info.status = status.trim() || null; refresh(channelId); },
    get_sounds: ({ guildId }) => [
      ...(guildId === '300000000000000001' ? [{ id: '910000000000000001', name: L('Hammerschlag', 'Hammer'), volume: 1, emoji_id: null, emoji_name: '🔨', guild_id: guildId, url: beep(220) }] : []),
      ...[['1', 'quack', '🦆', 520], ['2', 'airhorn', '🔊', 440], ['3', 'cricket', '🦗', 880], ['4', 'golf clap', '👏', 330], ['5', 'sad horn', '🎺', 160], ['7', 'ba dum tss', '🥁', 260]]
        .map(([id, name, emoji, f]) => ({ id, name, volume: 1, emoji_id: null, emoji_name: emoji, guild_id: null, url: beep(f) })),
    ],
    play_sound: () => { emit('rf:voice_effect', { user_id: me.id, emoji: { id: null, name: '🎉', animated: false }, sound_id: null, volume: 1 }); },
    voice_camera: ({ picture }) => { v.camera = !!picture; publish(); syncMe(); },
    stream_share: ({ picture }) => {
      v.streams = v.streams.filter((s) => !s.own);
      if (picture) {
        const link = nextLink++;
        v.streams.push({ key: `own:${link}`, user_id: me.id, own: true, connected: true, paused: false, viewers: [people.MARA.id], link, codec: v.codec });
      }
      publish();
      syncMe();
    },
    stream_watch: ({ userId, watch }) => {
      const old = v.streams.find((s) => s.user_id === userId);
      v.streams = v.streams.filter((s) => s !== old);
      if (old) v.videos = v.videos.filter((x) => x.link !== old.link);
      if (watch) {
        const link = nextLink++;
        const s = { key: `guild:${userId}`, user_id: userId, own: false, connected: false, paused: false, viewers: [me.id], link, codec: null };
        v.streams.push(s);
        later(400, () => {
          s.connected = true;
          v.videos.push({ link, user_id: userId, streams: [{ ssrc: 900 + link, quality: 100, active: true }] });
          publish();
        });
      }
      publish();
    },
    voice_frames: ({ channel }) => { frames = channel; },
    voice_frames_done: ({ count }) => { log.done = count; },
    voice_wants: ({ link, wants }) => {
      log.wants.push({ link, wants });
      for (const x of all().filter((y) => y.link === link)) {
        for (const s of x.streams) {
          const want = Number(wants[s.ssrc] || 0);
          const running = generators.get(s.ssrc);
          if (want && !running) generators.set(s.ssrc, generator(link, x.user_id, s.ssrc, v.streams.some((y) => y.link === link), s.quality === 100));
          else if (!want && running) {
            running.stop();
            generators.delete(s.ssrc);
          }
        }
      }
    },
    voice_keyframe: ({ ssrc }) => generators.get(ssrc)?.key(),
    voice_frame: (bytes) => {
      const d = new DataView(bytes.buffer, bytes.byteOffset);
      log.frames += 1;
      log.bytes += bytes.length;
      const key = d.getUint8(0) === 1;
      if (key) log.keys += 1;
      // Zum Testen: das eigene Bild als Video einer anderen Person zurückgeben
      const echo = window.__voiceEcho;
      if (echo && frames) {
        const extra = d.getUint16(2, true);
        const name = new TextEncoder().encode(echo.codec || 'vp8');
        const out = new Uint8Array(32 + name.length + bytes.length - 16 - extra);
        const o = new DataView(out.buffer);
        o.setUint8(0, name.length);
        o.setUint8(1, key ? 1 : 0);
        o.setUint32(4, echo.link || v.link, true);
        o.setBigUint64(8, BigInt(echo.user), true);
        o.setBigUint64(16, d.getBigUint64(8, true), true);
        o.setUint32(24, echo.ssrc, true);
        out.set(name, 32);
        out.set(bytes.subarray(16 + extra), 32 + name.length);
        frames.onmessage(out.buffer);
      }
    },
  };

  /** Beispiel: jemand ruft an. */
  function incoming(dmId) {
    const dm = dms().find((d) => d.id === dmId);
    if (!dm) return;
    calls.set(dmId, { channel_id: dmId, ringing: [me.id], incoming: true, region: 'rotterdam', members: [voiceMember(dm.recipients[0])], unavailable: false });
    publishCalls();
  }

  window.__voice = { state: () => v, log, incoming, set: (patch) => { Object.assign(v, patch); publish(); }, emit };
  return { handlers, incoming };
}
