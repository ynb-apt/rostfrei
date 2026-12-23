// Discord-Markdown → DOM. Es wird niemals HTML aus Nachrichten interpretiert:
// Jeder Text landet als Textknoten, Links nur mit http(s).

import { h, emojiUrl, colorHex, roleText, formatTimestamp, formatFull, settingsRef, DISCORD_LINK } from './util.js';
import { icon } from './icons.js';
import { t } from './i18n.js';
import { highlight } from './highlight.js';

/**
 * ctx: {
 *   mentionNames: {userId: name}, roles: {roleId: {name, color}},
 *   meId, channelName(id) -> string|null, openChannel(id), userName(id) -> string|null,
 *   openGuide() – „Kanäle & Rollen“ des Servers
 * }
 */
export function renderMarkdown(text, ctx = {}, { inlineOnly = false } = {}) {
  const frag = document.createDocumentFragment();
  if (!text) return frag;
  if (inlineOnly) {
    frag.append(parseInline(text, ctx));
    return frag;
  }
  parseBlocks(text, ctx, true, frag);
  return frag;
}

// ------------------------------------------------------------------ Blöcke

const CODE_BLOCK = /```(?:([\w+#.-]{1,24})\n)?([\s\S]*?)```/g;

function parseBlocks(text, ctx, allowQuote, frag) {
  CODE_BLOCK.lastIndex = 0;
  let last = 0;
  let m;
  const re = new RegExp(CODE_BLOCK.source, 'g');
  while ((m = re.exec(text))) {
    if (m[2].trim() === '' && !m[1]) continue;
    if (m.index > last) parseLines(text.slice(last, m.index), ctx, allowQuote, frag);
    frag.append(codeBlock(m[2], m[1]));
    last = re.lastIndex;
    // Zeilenumbruch direkt nach dem Block schlucken
    if (text[last] === '\n') last++;
  }
  if (last < text.length) parseLines(text.slice(last), ctx, allowQuote, frag);
}

function codeBlock(code, lang) {
  const content = code.replace(/^\n+/, '').replace(/\n+$/, '');
  const copyBtn = h('button.icon-btn.copy', { title: t('markdown.copyCode'), type: 'button', dataset: { copy: content } }, icon('copy'));
  return h('pre.codeblock', null, lang ? h('span.lang', { text: lang }) : null, copyBtn, h('code', null, highlight(content, lang) || content));
}

const LIST_ITEM = /^(\s*)([-*]|\d{1,3}\.) (.+)$/;

function parseLines(text, ctx, allowQuote, frag) {
  const lines = text.split('\n');
  let para = [];
  const flush = () => {
    if (para.length) {
      frag.append(h('span.md-p', null, parseInline(para.join('\n'), ctx)));
      para = [];
    }
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (allowQuote && line.startsWith('>>> ')) {
      flush();
      const inner = document.createDocumentFragment();
      parseLines([line.slice(4), ...lines.slice(i + 1)].join('\n'), ctx, false, inner);
      frag.append(h('blockquote', null, inner));
      return;
    }
    if (allowQuote && (line.startsWith('> ') || line === '>')) {
      flush();
      const quoted = [];
      while (i < lines.length && (lines[i].startsWith('> ') || lines[i] === '>')) {
        quoted.push(lines[i].slice(2));
        i++;
      }
      i--;
      const inner = document.createDocumentFragment();
      parseLines(quoted.join('\n'), ctx, false, inner);
      frag.append(h('blockquote', null, inner));
      continue;
    }
    const heading = /^(#{1,3}) (.+)$/.exec(line);
    if (heading) {
      flush();
      frag.append(h(`h${heading[1].length}`, null, parseInline(heading[2], ctx)));
      continue;
    }
    const sub = /^-# (.+)$/.exec(line);
    if (sub) {
      flush();
      frag.append(h('span.subtext', null, parseInline(sub[1], ctx)));
      continue;
    }
    if (LIST_ITEM.test(line)) {
      flush();
      const first = LIST_ITEM.exec(line);
      const ordered = /\d/.test(first[2]);
      const list = h(ordered ? 'ol' : 'ul', ordered ? { start: parseInt(first[2], 10) || 1 } : null);
      while (i < lines.length && LIST_ITEM.test(lines[i])) {
        const m = LIST_ITEM.exec(lines[i]);
        list.append(h('li', null, parseInline(m[3], ctx)));
        i++;
      }
      i--;
      frag.append(list);
      continue;
    }
    para.push(line);
  }
  flush();
}

// ------------------------------------------------------------------ Inline

/**
 * `Code`: Zu den Backticks am Anfang gehört das nächste gleich lange Stück, zur
 * Not ein kürzeres. Von Hand gesucht – eine Regex braucht dafür bei einer
 * Nachricht aus lauter Backticks viele Sekunden.
 */
function codeSpan(s) {
  let open = 0;
  while (s[open] === '`') open++;
  let length = 0;
  let end = 0;
  for (let i = open && s.indexOf('`', open); i > 0 && length < open;) {
    let after = i;
    while (s[after] === '`') after++;
    if (after - i > length && after - i <= open) { length = after - i; end = i; }
    i = s.indexOf('`', after);
  }
  return length ? [s.slice(0, end + length), s.slice(0, length), s.slice(length, end)] : null;
}

const RULES = [
  ['escape', /^\\([^0-9A-Za-z\s])/],
  ['code', { exec: codeSpan }],
  ['text', /^`+/],
  ['angleLink', /^<(https?:\/\/[^\s>]+)>/],
  ['url', /^https?:\/\/[^\s<]+[^<.,:;"'\]\s)]/],
  ['masked', /^\[((?:\[[^\]\n]*\]|[^\[\]\n])+?)\]\(\s*<?(https?:\/\/[^\s)>]+)>?\s*\)/],
  ['user', /^<@!?(\d{1,20})>/],
  ['role', /^<@&(\d{1,20})>/],
  ['channel', /^<#(\d{1,20})>/],
  ['guide', /^<id:(customize|browse|guide|home|linked-roles)>/],
  ['slash', /^<\/([\w -]{1,32}):\d{1,20}>/],
  ['emoji', /^<(a?):(\w{1,32}):(\d{1,20})>/],
  ['timestamp', /^<t:(-?\d{1,13})(?::([tTdDfFR]))?>/],
  ['everyone', /^@(everyone|here)(?![\w])/],
  ['spoiler', /^\|\|([\s\S]+?)\|\|/],
  ['strong', /^\*\*((?:\\[\s\S]|[^\\])+?)\*\*(?!\*)/],
  ['underline', /^__((?:\\[\s\S]|[^\\])+?)__(?!_)/],
  ['em', /^\b_((?:__|\\[\s\S]|[^\\_])+?)_\b|^\*(?=\S)((?:\*\*|\\[\s\S]|\s+(?:\\[\s\S]|[^\s*\\]|\*\*)|[^\s*\\])+?)\*(?!\*)/],
  ['strike', /^~~([\s\S]+?)~~/],
  ['text', /^[\s\S]+?(?=[^0-9A-Za-z\sÀ-￿]|\n|\w+:\S|$)/],
];

const MAX_DEPTH = 12;

export function parseInline(src, ctx, depth = 0) {
  const frag = document.createDocumentFragment();
  if (depth > MAX_DEPTH) {
    frag.append(src);
    return frag;
  }
  let rest = src;
  let guard = 0;
  while (rest.length && guard++ < 20000) {
    let matched = false;
    for (const [name, re] of RULES) {
      const m = re.exec(rest);
      if (!m) continue;
      let consumed = m[0].length;
      const node = build(name, m, ctx, depth, rest);
      if (node && node.extend) consumed += node.extend;
      frag.append(node && node.el ? node.el : node);
      rest = rest.slice(consumed);
      matched = true;
      break;
    }
    if (!matched) {
      frag.append(rest[0]);
      rest = rest.slice(1);
    }
  }
  if (rest.length) frag.append(rest);
  frag.normalize();
  return frag;
}

function build(name, m, ctx, depth, rest) {
  const inner = (s) => parseInline(s, ctx, depth + 1);
  switch (name) {
    case 'escape':
      return document.createTextNode(m[1]);
    case 'code':
      return h('code', { text: m[2].replace(/^ (?=.*\S.* $)/, '').replace(/ $/, '') });
    case 'angleLink':
      return link(m[1], m[1], false, ctx);
    case 'url': {
      // Klammern in URLs (z. B. Wikipedia) ausbalancieren
      let url = m[0];
      let extend = 0;
      const open = (url.match(/\(/g) || []).length;
      const close = (url.match(/\)/g) || []).length;
      if (open > close && rest[url.length] === ')') {
        url += ')';
        extend = 1;
      }
      return { el: link(url, url, false, ctx), extend };
    }
    case 'masked':
      return link(m[2], inner(m[1]), true);
    case 'user': {
      const id = m[1];
      const name = (ctx.mentionNames && ctx.mentionNames[id]) || (ctx.userName && ctx.userName(id)) || t('common.unknown');
      return h(`span.mention${id === ctx.meId ? '.me' : ''}`, { text: `@${name}`, dataset: { uid: id } });
    }
    case 'role': {
      const role = ctx.roles && ctx.roles[m[1]];
      const el = h('span.mention', { text: `@${role ? role.name : t('markdown.deletedRole')}` });
      if (role && role.color) {
        el.style.color = roleText(role.color);
        el.style.background = `${colorHex(role.color)}26`;
      }
      return el;
    }
    case 'channel': {
      const id = m[1];
      const name = (ctx.channelName && ctx.channelName(id)) || t('markdown.unknownChannel');
      return h('span.mention.channel', {
        text: `#${name}`,
        role: 'link',
        onClick: () => ctx.openChannel && ctx.openChannel(id),
      });
    }
    case 'guide': {
      const open = guideLabel(m[1]) === GUIDE.customize && ctx.openGuide;
      return h(`span.mention${open ? '.channel' : ''}`, { text: t(guideLabel(m[1])), role: open ? 'link' : null, onClick: open || null });
    }
    case 'slash':
      return h('span.slash', { text: `/${m[1]}` });
    case 'emoji': {
      const [, animated, ename, id] = m;
      if (settingsRef.loadMedia === false) return document.createTextNode(`:${ename}:`);
      return h('img.emoji', {
        src: emojiUrl(id, animated === 'a'),
        alt: `:${ename}:`,
        title: `:${ename}:`,
        loading: 'lazy',
        draggable: 'false',
      });
    }
    case 'timestamp': {
      const date = new Date(Number(m[1]) * 1000);
      if (Number.isNaN(date.getTime())) return document.createTextNode(m[0]);
      return h('span.timestamp', { text: formatTimestamp(date, m[2] || 'f'), title: formatFull(date) });
    }
    case 'everyone':
      return h('span.mention', { text: `@${m[1]}` });
    case 'spoiler':
      return h('span.spoiler', { role: 'button', title: t('markdown.showSpoiler') }, inner(m[1]));
    case 'strong':
      return h('strong', null, inner(m[1]));
    case 'underline':
      return h('u', null, inner(m[1]));
    case 'em':
      return h('em', null, inner(m[1] ?? m[2]));
    case 'strike':
      return h('s', null, inner(m[1]));
    default:
      return document.createTextNode(m[0]);
  }
}

// Verweise auf Bereiche des Servers: <id:customize> usw.
const GUIDE = { customize: 'onboarding.title', browse: 'onboarding.title', guide: 'markdown.serverGuide', home: 'markdown.serverGuide', 'linked-roles': 'markdown.linkedRoles' };
const guideLabel = (kind) => GUIDE[kind];

function link(url, content, masked, ctx = {}) {
  let safe;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return document.createTextNode(url);
    safe = u.href;
  } catch {
    return document.createTextNode(url);
  }
  // Kanäle und Nachrichten, die wir kennen, mit Namen statt Adresse
  const target = masked ? null : DISCORD_LINK.exec(safe);
  const name = target && ctx.channelName ? ctx.channelName(target[2]) : null;
  if (name) return h('a.mention.channel', { href: safe, title: safe, rel: 'noreferrer noopener', text: `#${name}${target[3] ? ' › 💬' : ''}` });
  return h('a', {
    href: safe,
    title: safe,
    rel: 'noreferrer noopener',
    dataset: masked ? { masked: '1' } : undefined,
  }, content);
}

// ------------------------------------------------------------ Emoji-only

const ONLY_EMOJI = /^(?:\s|<a?:\w{1,32}:\d{1,20}>|\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|‍|️|[#*0-9]️?⃣)+$/u;

/** Für große Darstellung: Nachricht besteht nur aus (höchstens 27) Emojis. */
export function isEmojiOnly(text) {
  if (!text || text.length > 400 || !ONLY_EMOJI.test(text)) return false;
  const custom = (text.match(/<a?:\w+:\d+>/g) || []).length;
  const stripped = text.replace(/<a?:\w+:\d+>/g, '');
  const pictos = (stripped.match(/\p{Extended_Pictographic}/gu) || []).length;
  const flags = Math.floor((stripped.match(/\p{Regional_Indicator}/gu) || []).length / 2);
  const total = custom + pictos + flags;
  return total > 0 && total <= 27;
}

/** Kurzer Klartext für Vorschauen (Antworten, Benachrichtigungen). */
export function plainPreview(text, ctx = {}, max = 120) {
  if (!text) return '';
  let s = text
    .replace(/```[\s\S]*?```/g, '[Code]')
    .replace(/<@!?(\d+)>/g, (_, id) => '@' + ((ctx.mentionNames && ctx.mentionNames[id]) || t('common.unknown')))
    .replace(/<@&(\d+)>/g, (_, id) => '@' + ((ctx.roles && ctx.roles[id] && ctx.roles[id].name) || t('markdown.deletedRole')))
    .replace(/<#(\d+)>/g, (_, id) => '#' + ((ctx.channelName && ctx.channelName(id)) || t('markdown.unknownChannel')))
    .replace(/<id:(customize|browse|guide|home|linked-roles)>/g, (_, kind) => t(guideLabel(kind)))
    .replace(/<a?:(\w+):\d+>/g, ':$1:')
    .replace(/<t:(-?\d+)(?::[tTdDfFR])?>/g, (raw, secs) => formatTimestamp(new Date(Number(secs) * 1000), 'f') || raw)
    .replace(/\|\|[\s\S]+?\|\|/g, '▒▒▒')
    .replace(/[*_~`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length > max) s = s.slice(0, max - 1) + '…';
  return s;
}
