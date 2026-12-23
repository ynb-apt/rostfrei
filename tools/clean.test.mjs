// Prüft das Säubern von Links und Dateien: node --test tools/clean.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanUrl, cleanText } from '../ui/js/clean-links.js';
import { cleanFile } from '../ui/js/clean-files.js';

const same = (url) => [url, url];
const LINKS = [
  ['https://youtu.be/dQw4w9WgXcQ?si=AbC-_123&t=42', 'https://youtu.be/dQw4w9WgXcQ?t=42'],
  ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&pp=ygUE&list=PL1&index=2', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1&index=2'],
  ['https://open.spotify.com/intl-de/track/4uLU6?si=0123abc', 'https://open.spotify.com/intl-de/track/4uLU6'],
  ['https://x.com/a/status/123?s=20&t=xyz', 'https://x.com/a/status/123'],
  ['https://www.instagram.com/p/abc/?img_index=2&igsh=MTIzNDU=', 'https://www.instagram.com/p/abc/?img_index=2'],
  ['https://example.org/a?utm_source=x&id=5&utm_medium=y&fbclid=z#teil', 'https://example.org/a?id=5#teil'],
  ['https://example.org/?gclid=1', 'https://example.org/'],
  ['https://www.amazon.de/Ding/dp/B00X/ref=sr_1_1?keywords=geschenk&qid=1&sr=8-1&th=1', 'https://www.amazon.de/Ding/dp/B00X?th=1'],
  ['https://www.amazon.de/s?k=lampe&ref=nb', 'https://www.amazon.de/s?k=lampe&ref=nb'],
  ['https://www.google.com/search?q=rost&sca_esv=1&ei=2&tbm=isch', 'https://www.google.com/search?q=rost&tbm=isch'],
  ['https://www.google.com/url?sa=t&url=https%3A%2F%2Fexample.org%2Fa%3Futm_source%3Dg&usg=1', 'https://example.org/a'],
  ['https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.org%2F%3Ffbclid%3D1&h=2', 'https://example.org/'],
  ['https://www.facebook.com/x/posts/1?__cft__%5B0%5D=AZ&__tn__=R&comment_id=3', 'https://www.facebook.com/x/posts/1?comment_id=3'],
  ['https://docs.google.com/document/d/1/edit?usp=sharing&ouid=77&tab=t.0', 'https://docs.google.com/document/d/1/edit?tab=t.0'],
  // Bleibt: Unterschriften von Dateien, Angaben anderer Seiten, Empfehlungslinks, Unklares
  same('https://cdn.discordapp.com/attachments/1/2/a.png?ex=66&is=65&hm=ab&utm_source=x'),
  same('https://example.org/a?si=1&s=2&t=3&ref=4'),
  same('https://www.amazon.de/dp/B00X?tag=laden-21'),
  same('https://www.google.com/url?q=javascript:alert(1)'),
  same('https://user@example.org/?utm_source=x'),
  same('ftp://example.org/?utm_source=x'),
];

test('Links verlieren nur die Verfolgung', () => {
  for (const [url, clean] of LINKS) assert.equal(cleanUrl(url), clean);
});

test('Text rund um Links bleibt', () => {
  const link = 'https://youtu.be/abc?si=x_1';
  const cases = [
    [`Schau: ${link}, ja (${link}). ${link}!`, 'Schau: https://youtu.be/abc, ja (https://youtu.be/abc). https://youtu.be/abc!'],
    [`||${link}|| **${link}** <${link}>`, '||https://youtu.be/abc|| **https://youtu.be/abc** <https://youtu.be/abc>'],
    [`[Video](${link})**fett** [b](<${link}>)`, '[Video](https://youtu.be/abc)**fett** [b](<https://youtu.be/abc>)'],
    [`\`${link}\` \`\`\`\n${link}\n\`\`\` ${link}`, `\`${link}\` \`\`\`\n${link}\n\`\`\` https://youtu.be/abc`],
    ['https://de.wikipedia.org/wiki/Rust_(Sprache)?wprov=sfla1', 'https://de.wikipedia.org/wiki/Rust_(Sprache%29'],
    // Im Zweifel nichts tun
    ['_https://youtu.be/abc?si=x_', '_https://youtu.be/abc?si=x_'],
    [`(${link})danach`, `(${link})danach`],
    ['kein Link: utm_source=x', 'kein Link: utm_source=x'],
  ];
  for (const [text, clean] of cases) assert.equal(cleanText(text), clean);
});

const u32 = (n) => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];
const chars = (s) => [...s].map((c) => c.charCodeAt(0));
const run = async (bytes, type) => {
  const r = await cleanFile(new Blob([Uint8Array.from(bytes)], { type }));
  return r && { ...r, bytes: [...new Uint8Array(await r.blob.arrayBuffer())] };
};

test('JPEG: Standort und angehängtes Video weg, Drehung und Bilddaten bleiben', async () => {
  const part = (type, data) => [0xff, type, (data.length + 2) >> 8, (data.length + 2) & 255, ...data];
  const entry = (tag, type, count, value) => [tag >> 8, tag & 255, 0, type, ...u32(count), ...value];
  // Zwei Angaben: Drehung 6 und ein Verweis auf den Standort (Breitengrad)
  const tiff = [...chars('MM'), 0, 42, ...u32(8), 0, 2, ...entry(0x0112, 3, 1, [0, 6, 0, 0]), ...entry(0x8825, 4, 1, u32(38)), ...u32(0), 0, 1, ...entry(2, 5, 3, u32(0)), ...u32(0)];
  const table = part(0xdb, [1, 2, 3]);
  const picture = [...part(0xda, [0]), 1, 0xff, 0, 2, 0xff, 0xd0, 3, 0xff, 0xd9];
  const r = await run([0xff, 0xd8, ...part(0xe1, [...chars('Exif\0\0'), ...tiff]), ...part(0xfe, chars('Notiz')), ...table, ...picture, ...Array(40).fill(7)], 'image/jpeg');
  assert.ok(r.place && r.other);
  const text = String.fromCharCode(...r.bytes);
  assert.ok(text.startsWith('\xff\xd8\xff\xe1\0\x22Exif\0\0MM') && text.endsWith(String.fromCharCode(...table, ...picture)) && !text.includes('Notiz'));
  assert.equal(r.bytes[31], 6);
  assert.equal(await run([0xff, 0xd8, ...table, ...picture], 'image/jpeg'), null);
});

test('MP4: Standort und Zeitpunkt geleert, Länge bleibt', async () => {
  const box = (type, ...data) => { const d = data.flat(); return [...u32(d.length + 8), ...chars(type), ...d]; };
  const film = [
    ...box('ftyp', chars('isom')), ...box('mdat', chars('Bild und Ton')),
    ...box('moov', box('mvhd', u32(0), u32(123), u32(456), u32(1000)), box('udta', box('\xa9xyz', chars('+52.52+013.40/')))),
  ];
  const r = await run(film, 'video/mp4');
  const text = String.fromCharCode(...r.bytes);
  assert.ok(r.place && r.other && r.bytes.length === film.length);
  assert.ok(text.includes('Bild und Ton') && text.includes('free') && !/udta|xyz|\+52/.test(text));
  assert.equal(await run(r.bytes, 'video/mp4').then((x) => x && (x.place || x.other)), null);
  assert.equal(await run(film, 'audio/mp4'), null);
});

test('Beschädigte Dateien bleiben, wie sie sind', async () => {
  for (const bytes of [[], [0xff, 0xd8], [0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 1], [...u32(16), ...chars('ftypisom'), ...u32(0), ...u32(99), ...chars('moov')], chars('Nur Text')]) {
    assert.equal(await run(bytes, 'image/jpeg').catch(() => null), null);
  }
});
