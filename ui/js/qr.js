// Kleiner QR-Erzeuger für kurze Texte (Bytes, Fehlerkorrektur M, Version 1–9).
// Gebraucht für die Zwei-Faktor-Anmeldung; der Schlüssel verlässt so nie das Gerät.

const ECC_LEN = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22];
const BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5];
const CODEWORDS = [0, 26, 44, 70, 100, 134, 172, 196, 242, 292];
const ALIGN = [[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46]];

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  EXP[i + 255] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x & 128 ? 0x11d : 0);
}
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
const bit = (value, i) => ((value >>> i) & 1) === 1;

/** Prüfbytes nach Reed-Solomon */
function parity(data, length) {
  let gen = [1];
  for (let i = 0; i < length; i++) {
    const next = [...gen, 0];
    for (let j = 0; j < gen.length; j++) next[j + 1] ^= mul(gen[j], EXP[i]);
    gen = next;
  }
  const rest = new Array(length).fill(0);
  for (const byte of data) {
    const factor = byte ^ rest.shift();
    rest.push(0);
    for (let j = 0; j < length; j++) rest[j] ^= mul(gen[j + 1], factor);
  }
  return rest;
}

function codewords(bytes, version) {
  const capacity = CODEWORDS[version] - ECC_LEN[version] * BLOCKS[version];
  const bits = [];
  const put = (value, n) => { for (let i = n - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
  put(4, 4);
  put(bytes.length, 8);
  for (const b of bytes) put(b, 8);
  put(0, Math.min(4, capacity * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) data.push(pad);

  const count = BLOCKS[version];
  const short = count - (CODEWORDS[version] % count);
  const size = Math.floor(CODEWORDS[version] / count) - ECC_LEN[version];
  const blocks = [];
  let at = 0;
  for (let i = 0; i < count; i++) {
    const part = data.slice(at, at + size + (i < short ? 0 : 1));
    at += part.length;
    blocks.push({ part, check: parity(part, ECC_LEN[version]) });
  }
  const out = [];
  for (let i = 0; i <= size; i++) for (const b of blocks) if (i < b.part.length) out.push(b.part[i]);
  for (let i = 0; i < ECC_LEN[version]; i++) for (const b of blocks) out.push(b.check[i]);
  return out;
}

const MASKS = [
  (x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** Wie schlecht ein Muster lesbar ist: lange gleiche Folgen, Flächen, Ungleichgewicht. */
function penalty(grid) {
  const n = grid.length;
  let score = 0;
  let dark = 0;
  for (let a = 0; a < n; a++) {
    for (const cell of [(i) => grid[a][i], (i) => grid[i][a]]) {
      let run = 0;
      let line = '';
      for (let i = 0; i < n; i++) {
        run = i && cell(i) === cell(i - 1) ? run + 1 : 1;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
        line += cell(i) ? '1' : '0';
      }
      for (const pattern of ['10111010000', '00001011101']) for (let i = line.indexOf(pattern); i !== -1; i = line.indexOf(pattern, i + 1)) score += 40;
    }
    for (let b = 0; b < n; b++) {
      if (grid[a][b]) dark++;
      if (a && b && grid[a][b] === grid[a - 1][b] && grid[a][b] === grid[a][b - 1] && grid[a][b] === grid[a - 1][b - 1]) score += 3;
    }
  }
  return score + Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
}

/** Text → quadratisches Raster aus true (dunkel) und false */
export function qrGrid(text) {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  while (version < 10 && bytes.length + 2 > CODEWORDS[version] - ECC_LEN[version] * BLOCKS[version]) version++;
  if (version > 9) throw new Error('QR: Text zu lang');
  const n = 17 + version * 4;
  const grid = Array.from({ length: n }, () => new Array(n).fill(false));
  const fixed = Array.from({ length: n }, () => new Array(n).fill(false));
  const set = (x, y, dark) => {
    if (x < 0 || y < 0 || x >= n || y >= n) return;
    grid[y][x] = dark;
    fixed[y][x] = true;
  };

  for (let i = 0; i < n; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  const align = ALIGN[version];
  for (const cx of align) {
    for (const cy of align) {
      const corner = (cx === 6 && cy === 6) || (cx === 6 && cy === n - 7) || (cx === n - 7 && cy === 6);
      if (corner) continue;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }
  for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]]) {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) set(cx + dx, cy + dy, ![2, 4].includes(Math.max(Math.abs(dx), Math.abs(dy))));
  }
  if (version >= 7) {
    let rest = version;
    for (let i = 0; i < 12; i++) rest = (rest << 1) ^ ((rest >>> 11) * 0x1f25);
    const info = (version << 12) | rest;
    for (let i = 0; i < 18; i++) {
      const a = n - 11 + (i % 3);
      const b = Math.floor(i / 3);
      set(a, b, bit(info, i));
      set(b, a, bit(info, i));
    }
  }
  const format = (mask) => {
    let rest = mask;
    for (let i = 0; i < 10; i++) rest = (rest << 1) ^ ((rest >>> 9) * 0x537);
    const info = ((mask << 10) | rest) ^ 0x5412;
    for (let i = 0; i < 6; i++) set(8, i, bit(info, i));
    set(8, 7, bit(info, 6));
    set(8, 8, bit(info, 7));
    set(7, 8, bit(info, 8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(info, i));
    for (let i = 0; i < 8; i++) set(n - 1 - i, 8, bit(info, i));
    for (let i = 8; i < 15; i++) set(8, n - 15 + i, bit(info, i));
    set(8, n - 8, true);
  };
  format(0);

  const words = codewords(bytes, version);
  let at = 0;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < n; step++) {
      const y = ((right + 1) & 2) === 0 ? n - 1 - step : step;
      for (const x of [right, right - 1]) {
        if (fixed[y][x]) continue;
        grid[y][x] = at < words.length * 8 && bit(words[at >>> 3], 7 - (at & 7));
        at++;
      }
    }
  }

  let best = null;
  const flip = (m) => { for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!fixed[y][x] && MASKS[m](x, y)) grid[y][x] = !grid[y][x]; };
  for (let m = 0; m < 8; m++) {
    flip(m);
    format(m);
    const score = penalty(grid);
    if (!best || score < best.score) best = { m, score };
    flip(m);
  }
  flip(best.m);
  format(best.m);
  return grid;
}

/** QR-Code als SVG-Element, schwarz auf weiß mit Rand */
export function qrSvg(text, label) {
  const grid = qrGrid(text);
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  const n = grid.length + 8;
  svg.setAttribute('viewBox', `0 0 ${n} ${n}`);
  svg.setAttribute('class', 'qr');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', label);
  const back = document.createElementNS(NS, 'rect');
  back.setAttribute('width', n);
  back.setAttribute('height', n);
  back.setAttribute('fill', '#fff');
  const path = document.createElementNS(NS, 'path');
  let d = '';
  grid.forEach((row, y) => row.forEach((dark, x) => { if (dark) d += `M${x + 4} ${y + 4}h1v1h-1z`; }));
  path.setAttribute('d', d);
  path.setAttribute('fill', '#000');
  path.setAttribute('shape-rendering', 'crispEdges');
  svg.append(back, path);
  return svg;
}
