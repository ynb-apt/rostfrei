// Entfernt aus Bildern und Videos, was die Kamera unsichtbar mitschreibt: Standort, Zeit,
// Gerät, Vorschaubilder, angehängte Kurzvideos. Läuft auf dem Gerät und lässt Bild und Ton
// unverändert. Mit Dateien, die sich nicht lesen lassen, passiert nichts.

const ascii = (b, from, to) => String.fromCharCode(...b.subarray(from, Math.min(to, b.length)));
const bytes = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const view = (b, at = 0, size = b.length - at) => new DataView(b.buffer, b.byteOffset + at, size);
const has = (b, pattern) => pattern.test(new TextDecoder('latin1').decode(b));

/** Hinweise auf einen Standort in Texten und Angaben der Kameras. */
const PLACE = /GPSL|GPSPosition|location|ISO6709/i;

// ----------------------------------------------------------------- Exif

/** Drehung, Standort und Zahl der Angaben in einem Exif-Block (ab dem Zeichen für die Bytefolge). */
function readExif(b) {
  const out = { turn: 1, place: false, entries: 0 };
  try {
    const v = view(b);
    const little = v.getUint16(0) === 0x4949;
    const list = (at, each) => { const n = v.getUint16(at, little); for (let i = 0; i < n; i += 1) each(v.getUint16(at + 2 + i * 12, little), at + 2 + i * 12 + 8); return n; };
    out.entries = list(v.getUint32(4, little), (tag, value) => {
      if (tag === 0x0112) out.turn = v.getUint16(value, little);
      if (tag === 0x8825) list(v.getUint32(value, little), (t) => { if (t === 2 || t === 4) out.place = true; });
    });
  } catch {
    // beschädigt: wird trotzdem entfernt
  }
  if (!(out.turn > 1 && out.turn < 9)) out.turn = 1;
  return out;
}

/** Exif, das nur sagt, wie herum das Bild gehört. */
const turned = (turn) => Uint8Array.of(0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, turn, 0, 0, 0, 0, 0, 0);

// `found` sammelt, was entfernt wurde: { place, other }

/** Merkt sich, was im Exif-Block stand; liefert die Drehung, die erhalten bleiben muss. */
function noteExif(found, b) {
  const info = readExif(b.slice(ascii(b, 0, 6) === 'Exif\0\0' ? 6 : 0));
  if (info.place) found.place = true;
  if (info.entries > (info.turn > 1 ? 1 : 0)) found.other = true;
  return info.turn;
}

function noteText(found, b) {
  found.other = true;
  if (has(b, PLACE)) found.place = true;
}

// ----------------------------------------------------------------- JPEG

function jpeg(b, found) {
  const parts = [b.subarray(0, 2)];
  let at = 2;
  let dropped = false;
  // Abschnitte bis zu den Bilddaten
  for (;;) {
    while (b[at] === 0xff && b[at + 1] === 0xff) at += 1;
    if (b[at] !== 0xff || at + 4 > b.length) return null;
    const type = b[at + 1];
    if (type === 0xda) break;
    const next = at + 2 + ((b[at + 2] << 8) | b[at + 3]);
    const data = b.subarray(at + 4, next);
    const is = (name) => ascii(data, 0, name.length) === name;
    let keep = true;
    if (type === 0xe1) {
      keep = false;
      if (is('Exif\0')) {
        const turn = noteExif(found, data);
        if (turn > 1) parts.push(Uint8Array.of(0xff, 0xe1, 0, 34), bytes('Exif\0\0'), turned(turn));
      } else noteText(found, data);
    } else if (type === 0xe0) keep = is('JFIF\0');
    else if (type === 0xe2) keep = is('ICC_PROFILE\0');
    else if (type === 0xee) keep = is('Adobe');
    else if ((type > 0xe2 && type < 0xf0) || type === 0xfe) {
      keep = false;
      if (type === 0xed) noteText(found, data);
    }
    if (keep) parts.push(b.subarray(at, next));
    else dropped = true;
    at = next;
  }
  // Ende der Bilddaten; dahinter hängen Handys Kurzvideos und Tiefenbilder an
  const start = at;
  let end = b.length;
  while ((at = b.indexOf(0xff, at)) >= 0 && at + 1 < b.length) {
    const type = b[at + 1];
    if (type === 0xd9) { end = at + 2; break; }
    if (type === 0xff) at += 1;
    else if (type === 0 || (type >= 0xd0 && type <= 0xd7)) at += 2;
    else at += 2 + ((b[at + 2] << 8) | b[at + 3]);
  }
  if (end + 16 < b.length) noteText(found, b.subarray(end));
  return dropped || end < b.length ? [...parts, b.subarray(start, end)] : null;
}

// ------------------------------------------------------------------ PNG

/** Texte mit Angaben zur Person oder Aufnahme; andere (Baupläne von Zeichenprogrammen …) bleiben. */
const PNG_TEXT = /^(XML:com\.adobe\.xmp|Raw profile type .*|(exif|date|xmp):.*|Author|Creation Time|Title|GPS.*)$/i;

function crc32(b) {
  let c = -1;
  for (const x of b) {
    c ^= x;
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return ~c;
}

function png(b, found) {
  const parts = [b.subarray(0, 8)];
  let dropped = false;
  for (let at = 8; at + 12 <= b.length;) {
    const next = at + 12 + view(b, at, 4).getUint32(0);
    if (next > b.length) return null;
    const type = ascii(b, at + 4, at + 8);
    const data = b.subarray(at + 8, next - 4);
    let keep = type !== 'tIME';
    if (type === 'eXIf') {
      keep = false;
      const turn = noteExif(found, data);
      if (turn > 1) {
        const body = Uint8Array.of(...bytes('eXIf'), ...turned(turn));
        const sum = new Uint8Array(4);
        view(sum).setInt32(0, crc32(body));
        parts.push(Uint8Array.of(0, 0, 0, 26), body, sum);
      }
    } else if (/^[itz][TE]Xt$/.test(type) && PNG_TEXT.test(ascii(data, 0, Math.max(data.indexOf(0), 0)))) {
      keep = false;
      noteText(found, data);
    }
    if (keep) parts.push(b.subarray(at, next));
    else dropped = true;
    at = next;
    // Hinter dem Ende stand schon der abgeschnittene Teil zugeschnittener Bildschirmfotos
    if (type === 'IEND') {
      if (at + 16 < b.length) found.other = true;
      return dropped || at < b.length ? parts : null;
    }
  }
  return null;
}

// ----------------------------------------------------------------- WebP

function webp(b, found) {
  const parts = [];
  let head = null;
  let turn = 1;
  let dropped = false;
  const whole = 8 + view(b).getUint32(4, true);
  let at = 12;
  while (at + 8 <= Math.min(whole, b.length)) {
    const type = ascii(b, at, at + 4);
    const size = view(b).getUint32(at + 4, true);
    const next = at + 8 + size + (size & 1);
    const data = b.subarray(at + 8, at + 8 + size);
    if (type === 'EXIF') turn = noteExif(found, data);
    else if (type === 'XMP ') noteText(found, data);
    if (type === 'EXIF' || type === 'XMP ') dropped = true;
    else if (type === 'VP8X') parts.push(head = b.slice(at, next));
    else parts.push(b.subarray(at, next));
    at = next;
  }
  if (!dropped && whole >= b.length) return null;
  if (whole + 16 < b.length) found.other = true;
  if (head) head[8] = (head[8] & ~0x0c) | (turn > 1 ? 8 : 0);
  if (head && turn > 1) parts.push(bytes('EXIF'), Uint8Array.of(26, 0, 0, 0), turned(turn));
  const start = b.slice(0, 12);
  view(start).setUint32(4, 4 + parts.reduce((n, p) => n + p.length, 0), true);
  return [start, ...parts];
}

// ------------------------------------ MP4, MOV, HEIC, AVIF (ISO-Container)
// Aufbau aus geschachtelten Kästen. Feste Verweise auf Stellen in der Datei verbieten es, etwas
// herauszuschneiden: Es wird an Ort und Stelle geleert. Die Bilddaten selbst werden nie geladen.

/** Kästen in einem Bereich: { type, at, body, end } */
function* boxes(b, from, to) {
  const v = view(b);
  for (let at = from; at + 8 <= to;) {
    let size = v.getUint32(at);
    let body = at + 8;
    if (size === 1) { size = Number(v.getBigUint64(at + 8)); body += 8; } else if (size === 0) size = to - at;
    if (size < body - at || at + size > to) return;
    yield { type: ascii(b, at + 4, at + 8), at, body, end: at + size };
    at += size;
  }
}

const child = (b, box, type) => box && [...boxes(b, box.body, box.end)].find((x) => x.type === type);
const XMP_UUID = 'be7acfcb97a942e89c71999491e3afac';
const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');

/** Stellen der Datei, an denen die Daten einer Spur liegen. */
function* samples(b, trak) {
  const stbl = ['mdia', 'minf', 'stbl'].reduce((box, type) => child(b, box, type), trak);
  const [stsz, stsc] = ['stsz', 'stsc'].map((type) => child(b, stbl, type));
  const chunks = child(b, stbl, 'stco') || child(b, stbl, 'co64');
  if (!stsz || !stsc || !chunks) return;
  const v = view(b);
  const each = v.getUint32(stsz.body + 4);
  const runs = v.getUint32(stsc.body + 4);
  const count = v.getUint32(chunks.body + 4);
  let sample = 0;
  for (let i = 0, run = 0; i < count; i += 1) {
    while (run + 1 < runs && v.getUint32(stsc.body + 8 + (run + 1) * 12) <= i + 1) run += 1;
    const inChunk = v.getUint32(stsc.body + 12 + run * 12);
    let size = each * inChunk;
    for (let n = each ? 0 : inChunk; n > 0; n -= 1) { size += v.getUint32(stsz.body + 12 + sample * 4); sample += 1; }
    yield [chunks.type === 'stco' ? v.getUint32(chunks.body + 8 + i * 4) : Number(v.getBigUint64(chunks.body + 8 + i * 8)), size];
  }
}

/** Geht durch `moov` und meldet über `patch(Stelle, Daten | Länge)`, was zu leeren ist. */
function movie(b, box, found, patch) {
  const v = view(b);
  for (const x of boxes(b, box.body, box.end)) {
    if (x.type === 'trak') {
      const hdlr = child(b, child(b, x, 'mdia'), 'hdlr');
      // Mitgeschriebene Messwerte: Actionkameras legen hier jede Sekunde ihren Standort ab
      if (hdlr && ascii(b, hdlr.body + 8, hdlr.body + 12) === 'meta') {
        noteText(found, b.subarray(x.body, x.end));
        if (has(b.subarray(x.body, x.end), /gpmd|camm/)) found.place = true;
        for (const [at, size] of samples(b, x)) patch(at, size, true);
        patch(x.at + 4, bytes('free'));
        patch(x.body, x.end - x.body);
        continue;
      }
    }
    if (x.type === 'udta' || x.type === 'meta' || (x.type === 'uuid' && hex(b.subarray(x.body, x.body + 16)) === XMP_UUID)) {
      const data = b.subarray(x.body, x.end);
      const kinds = x.type === 'udta' ? [...boxes(b, x.body, x.end)].map((k) => k.type) : [];
      if (has(data, PLACE) || kinds.some((k) => k === '\xa9xyz' || k === 'loci')) found.place = true;
      if (has(data, /\xa9(mak|mod|day|nam|ART|cmt)|com\.\w+\.|xmpmeta/) || kinds.some((k) => /^(manu|modl|auth|titl|yrrc)$/.test(k))) found.other = true;
      patch(x.at + 4, bytes('free'));
      patch(x.body, x.end - x.body);
    } else if (x.type === 'trak' || x.type === 'mdia') movie(b, x, found, patch);
    else if (/^(mv|tk|md)hd$/.test(x.type)) {
      // Zeitpunkt der Aufnahme
      const size = b[x.body] === 1 ? 16 : 8;
      if (b.subarray(x.body + 4, x.body + 4 + size).some(Boolean) && v.byteLength >= x.body + 4 + size) {
        found.other = true;
        patch(x.body + 4, size);
      }
    }
  }
}

/** Exif und XMP eines Bildes: liefert ihre Stellen in der Datei als [Art, [[Anfang, Länge], …]]. */
function pictureNotes(b, meta, base) {
  const v = view(b);
  const list = [...boxes(b, meta.body + 4, meta.end)];
  const find = (type) => list.find((x) => x.type === type);
  const [iinf, iloc, idat] = ['iinf', 'iloc', 'idat'].map(find);
  if (!iinf || !iloc) return [];
  const notes = new Map();
  for (const x of boxes(b, iinf.body + (b[iinf.body] ? 8 : 6), iinf.end)) {
    const wide = b[x.body] === 3;
    const at = x.body + 4 + (wide ? 4 : 2) + 2;
    const kind = ascii(b, at, at + 4);
    if (kind === 'Exif' || (kind === 'mime' && has(b.subarray(at, x.end), /rdf\+xml/))) notes.set(wide ? v.getUint32(x.body + 4) : v.getUint16(x.body + 4), kind);
  }
  const version = b[iloc.body];
  let at = iloc.body + 4;
  const read = (size) => { let n = 0; for (let i = 0; i < size; i += 1) { n = n * 256 + b[at]; at += 1; } return n; };
  const sizes = read(2);
  const [offset, length, start, index] = [12, 8, 4, 0].map((s) => (sizes >> s) & 15);
  const out = [];
  for (let n = read(version < 2 ? 2 : 4); n > 0 && at < iloc.end; n -= 1) {
    const kind = notes.get(read(version < 2 ? 2 : 4));
    const inside = version > 0 && (read(2) & 15) === 1;
    read(2);
    const from = read(start) + (inside ? base + (idat ? idat.body : 0) : 0);
    const ranges = [];
    for (let e = read(2); e > 0 && at < iloc.end; e -= 1) { if (version > 0) read(index); const o = read(offset); ranges.push([from + o, read(length)]); }
    if (kind) out.push([kind, ranges]);
  }
  return out;
}

async function container(file, found) {
  const patches = [];
  const load = async (from, to) => new Uint8Array(await file.slice(from, to).arrayBuffer());
  for (let at = 0, n = 0; at + 8 <= file.size && n < 5000; n += 1) {
    const h = await load(at, at + 16);
    const type = ascii(h, 4, 8);
    let size = view(h).getUint32(0);
    if (size === 1 && h.length === 16) size = Number(view(h).getBigUint64(8));
    else if (size === 0) size = file.size - at;
    if (size < 8 || at + size > file.size) break;
    const base = at;
    const patch = (where, data, absolute) => patches.push([absolute ? where : base + where, data, data.length ?? data]);
    if (type === 'moov' || type === 'meta' || type === 'uuid' || type === 'udta') {
      const b = await load(at, at + size);
      const [box] = boxes(b, 0, b.length);
      const picture = type === 'meta' && has(b.subarray(0, 64), /hdlr[^]{8}pict/);
      if (type === 'moov') movie(b, box, found, patch);
      else if (!picture) movie(b, { body: 0, end: b.length }, found, patch);
      else {
        for (const [kind, ranges] of pictureNotes(b, box, base)) {
          for (const [i, [from, length]] of ranges.entries()) {
            if (from + length > file.size) return null;
            const old = await load(from, from + length);
            const blank = new Uint8Array(length);
            if (kind === 'Exif' && i === 0 && length >= 18) {
              noteExif(found, old.subarray(4 + view(old).getUint32(0)));
              blank.set([0, 0, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8]);
            } else if (kind === 'mime') {
              if (has(old, /\S/)) noteText(found, old);
              blank.fill(32);
            }
            patch(from, blank, true);
          }
        }
      }
    } else if (type === 'mpvd') {
      // Kurzvideo am Foto
      found.other = true;
      patch(4, bytes('free'));
      patch(8, size - 8);
    }
    at += size;
  }
  if (!patches.length) return null;
  patches.sort((a, b) => a[0] - b[0]);
  const parts = [];
  let at = 0;
  for (const [from, data, size] of patches) {
    if (from < at || from + size > file.size) continue;
    if (from > at) parts.push(file.slice(at, from));
    parts.push(data === size ? new Uint8Array(size) : data);
    at = from + size;
  }
  if (at < file.size) parts.push(file.slice(at));
  return parts;
}

/**
 * Säubert ein Bild oder Video. Liefert { blob, place, other } – ob ein Standort bzw. andere Angaben zur
 * Aufnahme darin standen – oder null, wenn es nichts zu entfernen gab.
 */
export async function cleanFile(file) {
  const start = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  // Bei Musik gehören Titel und Interpret dazu
  if (/^audio\//.test(file.type) || /^M4[AB] /.test(ascii(start, 8, 12))) return null;
  const found = { place: false, other: false };
  const kind = start[0] === 0xff && start[1] === 0xd8 ? jpeg
    : ascii(start, 0, 8) === '\x89PNG\r\n\x1a\n' ? png
      : ascii(start, 0, 4) === 'RIFF' && ascii(start, 8, 12) === 'WEBP' ? webp : null;
  let parts = null;
  if (kind) parts = kind(new Uint8Array(await file.arrayBuffer()), found);
  else if (ascii(start, 4, 8) === 'ftyp') parts = await container(file, found);
  return parts && { blob: new Blob(parts, { type: file.type }), place: found.place, other: found.other };
}
