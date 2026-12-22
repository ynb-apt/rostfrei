// Dekodiert die Videobilder der anderen abseits der Oberfläche: Hakt ein
// Systemdecoder, bleibt Rostfrei trotzdem bedienbar.

/** `${link}:${ssrc}` → { decoder, signature, user, broken } */
const streams = new Map();
let received = 0;
let ticker = 0;

const DECODE = { h264: 'avc1.42e01f', vp8: 'vp8' };
const ENCODE = {
  h264: { codec: 'avc1.42e01f', avc: { format: 'annexb' } },
  vp8: { codec: 'vp8' },
};

async function probe() {
  const decode = [];
  const encode = [];
  if (typeof VideoDecoder === 'function') {
    for (const [name, codec] of Object.entries(DECODE)) {
      const r = await VideoDecoder.isConfigSupported({ codec, codedWidth: 1280, codedHeight: 720 }).catch(() => null);
      if (r && r.supported) decode.push(name);
    }
  }
  if (typeof VideoEncoder === 'function') {
    for (const [name, extra] of Object.entries(ENCODE)) {
      const r = await VideoEncoder.isConfigSupported({
        ...extra, width: 1280, height: 720, bitrate: 2_000_000, framerate: 30, latencyMode: 'realtime',
      }).catch(() => null);
      if (r && r.supported) encode.push(name);
    }
  }
  postMessage({ type: 'probe', decode, encode });
}

function close(key) {
  const s = streams.get(key);
  if (!s) return;
  streams.delete(key);
  try {
    if (s.decoder.state !== 'closed') s.decoder.close();
  } catch { /* schon zu */ }
}

function open(key, link, ssrc, user, config, signature) {
  close(key);
  const s = { signature, user, broken: false, decoder: null };
  s.decoder = new VideoDecoder({
    output: (frame) => {
      if (streams.get(key) !== s) {
        frame.close();
        return;
      }
      postMessage({ type: 'picture', link, ssrc, user, frame }, [frame]);
    },
    error: () => {
      // Beschädigter Strom: auf das nächste Schlüsselbild warten
      s.broken = true;
      postMessage({ type: 'key', link, ssrc });
    },
  });
  s.decoder.configure(config);
  streams.set(key, s);
  return s;
}

function onFrame(buffer) {
  received += 1;
  if (received % 10 === 0) postMessage({ type: 'done', count: received });
  const v = new DataView(buffer);
  const codecLength = v.getUint8(0);
  const isKey = v.getUint8(1) === 1;
  const link = v.getUint32(4, true);
  const user = v.getBigUint64(8, true).toString();
  const micros = Number(v.getBigUint64(16, true));
  const ssrc = v.getUint32(24, true);
  const descriptionLength = v.getUint16(2, true);
  const [codedWidth, codedHeight] = [v.getUint16(28, true), v.getUint16(30, true)];
  const codec = new TextDecoder().decode(new Uint8Array(buffer, 32, codecLength));
  const description = new Uint8Array(buffer, 32 + codecLength, descriptionLength);
  const data = new Uint8Array(buffer, 32 + codecLength + descriptionLength);
  const key = `${link}:${ssrc}`;
  let s = streams.get(key);
  try {
    if (isKey) {
      // Andere Größe oder andere Parameter: neu einrichten
      const signature = `${codec} ${codedWidth}x${codedHeight} ${description.join()}`;
      if (!s || s.broken || s.decoder.state === 'closed' || s.signature !== signature) {
        s = open(key, link, ssrc, user, {
          codec,
          optimizeForLatency: true,
          ...(codedWidth && codedHeight ? { codedWidth, codedHeight } : {}),
          ...(descriptionLength ? { description: description.slice() } : {}),
        }, signature);
      }
    }
    if (!s || s.broken) {
      if (!isKey) return;
    }
    // Rückstau: Bilder sind sonst sekundenalt
    if (s.decoder.decodeQueueSize > 30 && !isKey) {
      s.broken = true;
      postMessage({ type: 'key', link, ssrc });
      return;
    }
    s.decoder.decode(new EncodedVideoChunk({ type: isKey ? 'key' : 'delta', timestamp: micros, data }));
  } catch {
    if (s) s.broken = true;
    postMessage({ type: 'key', link, ssrc });
  }
}

onmessage = ({ data }) => {
  if (data.type === 'frame') onFrame(data.buffer);
  else if (data.type === 'probe') probe();
  else if (data.type === 'ticker') {
    // Zeitgeber für die eigene Aufnahme: Im Fenster selbst bremst ihn die WebView, sobald es verdeckt ist
    clearInterval(ticker);
    if (data.every) ticker = setInterval(() => postMessage({ type: 'tick' }), data.every);
  }
  else if (data.type === 'close') {
    for (const key of [...streams.keys()]) if (!data.keep.includes(key)) close(key);
  }
};
