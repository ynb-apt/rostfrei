// Liest die Liste aller Bausteine mit Urhebern und Lizenzen (licenses/THIRD-PARTY.txt).
// Sie steht im Format, das Debian für seine „copyright“-Dateien festgelegt hat, denn das
// .deb-Paket bringt dieselbe Datei mit:
// https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/
// Erzeugt wird sie von tools/licenses.mjs, das auch diese Datei hier benutzt.

/** Absätze mit ihren Feldern. Folgezeilen beginnen mit einem Leerzeichen, „.“ steht für eine Leerzeile. */
export function paragraphs(text) {
  const out = [];
  for (const block of text.replace(/\r/g, '').split(/\n[ \t]*\n/)) {
    const fields = {};
    let name = null;
    for (const line of block.split('\n')) {
      if (/^[ \t]/.test(line)) {
        const rest = line.slice(1);
        if (name) fields[name] += `\n${rest === '.' ? '' : rest}`;
        continue;
      }
      const m = /^([\w-]+):[ \t]*(.*)$/.exec(line);
      if (!m) continue;
      name = m[1];
      fields[name] = m[2];
    }
    if (name) out.push(fields);
  }
  return out;
}

/** Bausteine in der Reihenfolge der Datei und die Lizenztexte nach ihrem Kürzel */
export function parseLicenses(text) {
  const items = [];
  const texts = new Map();
  for (const p of paragraphs(text)) {
    if (p.Files) {
      items.push({
        name: p.Component || p.Files,
        version: p.Version || '',
        systems: (p.Systems || '').split(', ').filter(Boolean),
        homepage: p.Homepage || '',
        copyright: (p.Copyright || '').split('\n').map((line) => line.trim()).filter(Boolean),
        licenses: (p.License || '').split(' and ').filter(Boolean),
        comment: (p.Comment || '').trim(),
      });
    } else if (p.License) {
      const at = p.License.indexOf('\n');
      if (at > 0) texts.set(p.License.slice(0, at), p.License.slice(at + 1));
    }
  }
  return { items, texts };
}

/** „MIT~bytemuck“ ist eine Fassung der MIT-Lizenz mit eigenem Wortlaut. */
export const licenseName = (id) => id.replace(/~.*/, '');

/** Zeilen, die für sich stehen: Aufzählungen, Urheber, Adressen und Trennlinien */
const OWN_LINE = /^(?:[*•–-]|\(?(?:[0-9]{1,2}|[a-z]|[ivx]{1,4})[.)]|copyright\b|\(c\)|©|https?:|[=_-]{3,}|\[)/i;

/** Verbindet fest umbrochene Zeilen wieder zu Absätzen; auf dem Handy wären sie sonst zerhackt. */
export function reflow(text) {
  const out = [];
  let full = false; // Die Zeile davor war bis zum Rand gefüllt
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (full && line && !OWN_LINE.test(line)) out[out.length - 1] += ` ${line}`;
    else out.push(line);
    full = raw.trimEnd().length > 45 && !/^[=_-]{3,}$/.test(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
