// Darstellung einzelner Nachrichten (Inhalt, Anhänge, Embeds, Reaktionen).

import {
  h, avatarEl, userAvatarUrl, colorHex, emojiUrl, stickerUrl, safeMediaUrl, withParams,
  formatMessageTime, formatClock, formatFull, formatBytes, snowflakeDate, settingsRef,
} from '../util.js';
import { icon } from '../icons.js';
import { renderMarkdown, isEmojiOnly, plainPreview } from '../markdown.js';
import { store } from '../store.js';
import { t, tn } from '../i18n.js';

const GROUP_WINDOW_MS = 7 * 60 * 1000;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|bmp)$/i;
const VIDEO_EXT = /\.(mp4|webm|mov|m4v)$/i;
const AUDIO_EXT = /\.(mp3|ogg|oga|wav|flac|m4a|opus)$/i;

export function messageDate(m) {
  const d = m.timestamp ? new Date(m.timestamp) : snowflakeDate(m.id);
  return Number.isNaN(d.getTime()) ? snowflakeDate(m.id) : d;
}

const SYSTEM_TYPES = {
  1: (name) => t('system.recipientAdd', { name }),
  2: (name) => t('system.recipientRemove', { name }),
  3: (name) => t('system.call', { name }),
  4: (name, m) => t('system.channelName', { name, text: m.content }),
  5: (name) => t('system.channelIcon', { name }),
  6: (name) => t('system.pin', { name }),
  7: (name) => t('system.join', { name }),
  8: (name) => t('system.boost', { name }),
  9: (name) => t('system.boostLevel', { name, level: 1 }),
  10: (name) => t('system.boostLevel', { name, level: 2 }),
  11: (name) => t('system.boostLevel', { name, level: 3 }),
  12: (name, m) => t('system.follow', { name, channel: m.content || t('system.followFallback') }),
  18: (name, m) => t('system.thread', { name, text: m.content }),
  46: () => t('system.pollEnded'),
};

const SYSTEM_ICONS = { 6: 'pin', 7: 'join', 18: 'thread' };

export function isSystem(m) {
  return Object.prototype.hasOwnProperty.call(SYSTEM_TYPES, m.type);
}

/** Darf `m` optisch an `prev` angehängt werden (gleicher Autor, kurz danach)? */
export function canGroup(prev, m) {
  if (!prev || isSystem(prev) || isSystem(m)) return false;
  if (m.type === 19 || (m.message_reference && m.referenced_message !== undefined && m.message_reference.type !== 1)) return false;
  if (!prev.author || !m.author || prev.author.id !== m.author.id) return false;
  if ((prev.webhook_id || m.webhook_id) && prev.author.username !== m.author.username) return false;
  if (prev.failed) return false;
  const a = messageDate(prev);
  const b = messageDate(m);
  return b - a < GROUP_WINDOW_MS && a.getDate() === b.getDate();
}

export function authorName(m, guildId) {
  if (!m.author) return t('common.unknown');
  const member = guildId && !m.webhook_id ? store.member(guildId, m.author.id) : null;
  return (member && member.name) || m.rf_name || m.author.global_name || m.author.username || t('common.unknown');
}

function authorColor(m, guildId) {
  const member = guildId && m.author && !m.webhook_id ? store.member(guildId, m.author.id) : null;
  const color = member && member.color != null ? member.color : m.rf_color;
  return color ? colorHex(color) : null;
}

function authorAvatar(m, guildId, cls) {
  const member = guildId && m.author ? store.member(guildId, m.author.id) : null;
  const guildAvatar = (member && member.avatar) || m.rf_guild_avatar || null;
  const url = userAvatarUrl(m.author, 64, guildId, guildAvatar);
  return avatarEl(url, authorName(m, guildId), m.author ? m.author.id : m.id, cls);
}

export function markdownContext(m, { openChannel } = {}) {
  return {
    mentionNames: m.rf_mention_names || {},
    roles: m.rf_roles || {},
    meId: store.me ? store.me.id : null,
    channelName: (id) => {
      const c = store.channel(id);
      return c ? c.name : null;
    },
    userName: (id) => {
      const mention = (m.mentions || []).find((u) => u.id === id);
      return mention ? (mention.global_name || mention.username) : null;
    },
    openChannel,
  };
}

/**
 * Baut das DOM-Element einer Nachricht.
 * opts: { guildId, grouped, canReact, openChannel, onReact, onJumpTo, onRetry, onDiscard }
 */
export function renderMessage(m, opts) {
  const { guildId, grouped } = opts;
  const date = messageDate(m);

  if (isSystem(m)) {
    const name = authorName(m, guildId);
    return h('div.msg.system', { dataset: { id: m.id } },
      h('div.sys-icon', null, icon(SYSTEM_ICONS[m.type] || 'join')),
      h('div.msg-body', null,
        h('div.system-line', null,
          h('span', { text: SYSTEM_TYPES[m.type](name, m) }),
          h('time', { class: 'gutter', title: formatFull(date), text: ` ${formatMessageTime(date)}`, style: { fontSize: '.72rem', color: 'var(--text-3)' } }))));
  }

  const classes = ['msg'];
  if (grouped) classes.push('grouped');
  if (m.rf_mentions_me) classes.push('mentioned');
  if (m.pending) classes.push('pending');
  if (m.failed) classes.push('failed');

  const el = h(`div.${classes.join('.')}`, { dataset: { id: m.id, author: m.author ? m.author.id : '' } });
  if (grouped) {
    el.append(h('div.gutter-time', { title: formatFull(date), text: formatClock(date) }));
  } else {
    el.append(authorAvatar(m, guildId));
  }

  const body = h('div.msg-body');

  if (!grouped) {
    const ref = m.message_reference;
    if (ref && ref.type !== 1 && m.referenced_message !== undefined) body.append(replyRef(m.referenced_message, guildId, opts));
    const color = authorColor(m, guildId);
    const author = h('span.author', { text: authorName(m, guildId), dataset: { uid: m.author ? m.author.id : '' } });
    if (color) author.style.color = color;
    body.append(h('div.msg-head', null,
      author,
      m.author && (m.author.bot || m.webhook_id) ? h('span.tag', { text: t(m.webhook_id ? 'messages.tagApp' : 'messages.tagBot') }) : null,
      h('time', { datetime: date.toISOString(), title: formatFull(date), text: formatMessageTime(date) })));
  }

  const ctx = markdownContext(m, opts);
  if (m.content || m.edited_timestamp) {
    const content = h('div.content');
    if (m.content) {
      content.append(renderMarkdown(m.content, ctx));
      if (isEmojiOnly(m.content)) content.classList.add('jumbo');
    }
    if (m.edited_timestamp) {
      content.append(h('span.edited', { text: t('messages.edited'), title: formatFull(new Date(m.edited_timestamp)) }));
    }
    body.append(content);
  }

  if (m.failed) {
    body.append(h('div.failed-actions', null,
      h('span', { text: m.error || t('messages.sendFailed') }),
      h('button', { type: 'button', text: t('messages.retry'), onClick: () => opts.onRetry && opts.onRetry(m) }),
      h('button', { type: 'button', text: t('messages.discard'), onClick: () => opts.onDiscard && opts.onDiscard(m) })));
  }

  for (const snap of m.message_snapshots || []) {
    const inner = snap.message || {};
    const fw = h('div.forwarded', null, h('div.fw-label', null, icon('reply'), t('messages.forwarded')));
    if (inner.content) fw.append(h('div.content', null, renderMarkdown(inner.content, markdownContext(inner, opts))));
    if (inner.attachments && inner.attachments.length) fw.append(attachments(inner.attachments));
    if (inner.embeds && inner.embeds.length && settingsRef.showEmbeds !== false) fw.append(embeds(inner.embeds, opts));
    body.append(fw);
  }

  if (m.poll) body.append(poll(m.poll));
  if (m.attachments && m.attachments.length) body.append(attachments(m.attachments));
  if (m.sticker_items && m.sticker_items.length) body.append(stickers(m.sticker_items));
  if (m.embeds && m.embeds.length && settingsRef.showEmbeds !== false) body.append(embeds(m.embeds, opts));
  if (m.reactions && m.reactions.length) body.append(reactions(m, opts));

  el.append(body);
  return el;
}

function replyRef(ref, guildId, opts) {
  if (!ref) {
    return h('div.reply-ref', null, h('span.rtext', { text: t('messages.replyDeleted') }));
  }
  let text = plainPreview(ref.content, markdownContext(ref), 140);
  if (!text) text = ref.attachments && ref.attachments.length ? t('messages.attachment') : (ref.embeds && ref.embeds.length ? t('messages.embeds') : '…');
  const name = h('span.rname', { text: authorName(ref, guildId) });
  const color = authorColor(ref, guildId);
  if (color) name.style.color = color;
  return h('div.reply-ref', { title: t('messages.jumpTo'), onClick: () => opts.onJumpTo && opts.onJumpTo(ref.id) },
    authorAvatar(ref, guildId, 'xs'),
    name,
    h('span.rtext', { text }));
}

// ------------------------------------------------------------------ Anhänge

function fitSize(w, h0, maxW = 400, maxH = 300) {
  if (!w || !h0) return { width: null, height: null };
  const scale = Math.min(1, maxW / w, maxH / h0);
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h0 * scale)) };
}

function mediaGate(label, build) {
  if (settingsRef.loadMedia !== false) return build();
  const btn = h('button.media-placeholder', { type: 'button' }, icon('image'), label);
  btn.addEventListener('click', () => btn.replaceWith(build()));
  return btn;
}

function attachments(list) {
  const wrap = h('div.attachments');
  for (const a of list) {
    const name = a.filename || t('messages.file');
    const type = a.content_type || '';
    const spoiler = name.startsWith('SPOILER_') || (a.flags & 8) === 8;
    const src = safeMediaUrl(a);
    if (a.local) {
      wrap.append(fileCard(name, a.size, null));
    } else if (src && (type.startsWith('image/') || IMAGE_EXT.test(name))) {
      wrap.append(mediaGate(t('messages.showImageNamed', { name }), () => imageEl(a, spoiler)));
    } else if (src && (type.startsWith('video/') || VIDEO_EXT.test(name))) {
      wrap.append(mediaGate(t('messages.loadVideoNamed', { name }), () => {
        const size = fitSize(a.width, a.height, 480, 360);
        return h('video.player', { src: a.url || src, controls: true, preload: 'metadata', width: size.width, height: size.height, playsinline: true });
      }));
    } else if (src && (type.startsWith('audio/') || AUDIO_EXT.test(name))) {
      wrap.append(h('div', null, fileCard(name, a.size, a.url), h('audio', { src: a.url || src, controls: true, preload: 'none' })));
    } else {
      wrap.append(fileCard(name, a.size, a.url));
    }
  }
  return wrap;
}

function imageEl(a, spoiler) {
  const size = fitSize(a.width, a.height);
  const isGif = /\.gif$/i.test(a.filename || '') || a.content_type === 'image/gif';
  const base = safeMediaUrl(a);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const src = !isGif && size.width && a.proxy_url && a.proxy_url.startsWith('https:')
    ? withParams(a.proxy_url, { format: 'webp', width: Math.round(size.width * dpr), height: Math.round(size.height * dpr) })
    : base;
  const img = h('img', { src, alt: a.description || a.filename || '', loading: 'lazy', decoding: 'async', width: size.width, height: size.height });
  const btn = h(`button.media${spoiler ? '.spoilered' : ''}`, {
    type: 'button',
    title: a.filename || t('messages.image'),
    dataset: { full: a.url || base, original: a.url || base },
  }, img);
  return btn;
}

function fileCard(name, size, url) {
  return h('div.file-card', null,
    icon('file'),
    h('div.meta', null,
      url ? h('a', { href: url, title: t('messages.openNamed', { name }), text: name, dataset: { download: '1' } }) : h('b', { text: name }),
      h('small', { text: formatBytes(size) })),
    url ? h('a.icon-btn', { href: url, title: t('messages.download'), dataset: { download: '1' } }, icon('download')) : null);
}

function stickers(list) {
  const wrap = h('div.stickers');
  for (const s of list) {
    const url = stickerUrl(s);
    if (url && settingsRef.loadMedia !== false) wrap.append(h('div.sticker', null, h('img', { src: url, alt: s.name, title: s.name, loading: 'lazy', width: 160, height: 160 })));
    else wrap.append(h('div.sticker-name', { text: t('messages.sticker', { name: s.name }) }));
  }
  return wrap;
}

function poll(p) {
  const counts = new Map(((p.results && p.results.answer_counts) || []).map((c) => [c.id, c]));
  const total = [...counts.values()].reduce((n, c) => n + (c.count || 0), 0);
  const expiry = p.expiry ? new Date(p.expiry) : null;
  return h('div.poll', null,
    h('b', { text: `📊 ${(p.question && p.question.text) || t('messages.poll')}` }),
    (p.answers || []).map((a) => {
      const c = counts.get(a.answer_id);
      const media = a.poll_media || {};
      const label = `${media.emoji && media.emoji.name && !media.emoji.id ? media.emoji.name + ' ' : ''}${media.text || ''}`;
      return h('div.opt', null, h('span', { text: label }), h('span', { text: c ? `${c.count}${c.me_voted ? ' ✓' : ''}` : '' }));
    }),
    h('small', { text: [
      tn('messages.pollVotes', total),
      expiry ? t('messages.pollEnds', { time: formatMessageTime(expiry) }) : null,
      t('messages.pollNoVoting'),
    ].filter(Boolean).join(' · ') }));
}

// ------------------------------------------------------------------- Embeds

function embeds(list, opts) {
  const wrap = h('div.embeds');
  for (const e of list) {
    const el = embed(e, opts);
    if (el) wrap.append(el);
  }
  return wrap;
}

function embed(e, opts) {
  const ctx = { ...markdownContext({}, opts) };
  // Reine Bild-/GIF-Embeds (z. B. Links auf Bilder, Tenor)
  if ((e.type === 'image' || e.type === 'gifv') && (e.thumbnail || e.image || e.video)) {
    if (e.type === 'gifv' && e.video && safeMediaUrl(e.video)) {
      const size = fitSize(e.video.width, e.video.height);
      return mediaGate(t('messages.loadGif'), () => h('video.player', {
        src: safeMediaUrl(e.video), autoplay: true, loop: true, muted: true, playsinline: true,
        width: size.width, height: size.height,
      }));
    }
    const media = e.image || e.thumbnail;
    const src = safeMediaUrl(media);
    if (!src) return null;
    const size = fitSize(media.width, media.height);
    return mediaGate(t('messages.showImage'), () => h('button.media', { type: 'button', dataset: { full: src } },
      h('img', { src, alt: '', loading: 'lazy', width: size.width, height: size.height })));
  }

  const card = h('div.embed');
  if (e.color) card.style.borderLeftColor = colorHex(e.color);
  if (e.provider && e.provider.name) card.append(h('div.e-provider', { text: e.provider.name }));
  if (e.author && e.author.name) {
    const icon_ = safeMediaUrl({ proxy_url: e.author.proxy_icon_url, url: e.author.icon_url });
    card.append(h('div.e-author', null,
      icon_ && settingsRef.loadMedia !== false ? h('img', { src: icon_, alt: '', loading: 'lazy' }) : null,
      e.author.url ? h('a', { href: e.author.url, text: e.author.name }) : h('span', { text: e.author.name })));
  }
  if (e.title) {
    card.append(e.url
      ? h('a.e-title', { href: e.url }, renderMarkdown(e.title, ctx, { inlineOnly: true }))
      : h('div.e-title', null, renderMarkdown(e.title, ctx, { inlineOnly: true })));
  }
  if (e.description) card.append(h('div.e-desc', null, renderMarkdown(e.description, ctx)));
  if (e.fields && e.fields.length) {
    card.append(h('div.e-fields', null, e.fields.map((f) =>
      h(`div.e-field${f.inline ? '.inline' : ''}`, null,
        h('b', null, renderMarkdown(f.name || '', ctx, { inlineOnly: true })),
        h('div', null, renderMarkdown(f.value || '', ctx))))));
  }

  const isVideo = e.type === 'video' && e.thumbnail;
  if (e.thumbnail && !isVideo && !e.image) {
    const src = safeMediaUrl(e.thumbnail);
    if (src && settingsRef.loadMedia !== false) {
      card.append(h('div.e-thumb', null, h('button.media', { type: 'button', dataset: { full: src } },
        h('img', { src, alt: '', loading: 'lazy' }))));
    }
  }
  const big = e.image || (isVideo ? e.thumbnail : null);
  if (big) {
    const src = safeMediaUrl(big);
    if (src) {
      const size = fitSize(big.width, big.height, 480, 300);
      card.append(h('div.e-image', null, mediaGate(isVideo ? t('messages.loadPreview') : t('messages.showImage'), () => {
        const btn = isVideo
          ? h('a.media', { href: e.url, title: t('messages.openVideo') })
          : h('button.media', { type: 'button', dataset: { full: src } });
        btn.append(h('img', { src, alt: '', loading: 'lazy', width: size.width, height: size.height }));
        if (isVideo) btn.append(h('span.play', null, icon('play')));
        return btn;
      })));
    }
  }
  if ((e.footer && e.footer.text) || e.timestamp) {
    const icon_ = e.footer ? safeMediaUrl({ proxy_url: e.footer.proxy_icon_url, url: e.footer.icon_url }) : null;
    const parts = [];
    if (e.footer && e.footer.text) parts.push(e.footer.text);
    if (e.timestamp) parts.push(formatMessageTime(new Date(e.timestamp)));
    card.append(h('div.e-footer', null,
      icon_ && settingsRef.loadMedia !== false ? h('img', { src: icon_, alt: '', loading: 'lazy' }) : null,
      h('span', { text: parts.join(' • ') })));
  }
  return card.childNodes.length ? card : null;
}

// ---------------------------------------------------------------- Reaktionen

export function emojiKey(emoji) {
  return emoji.id ? `${emoji.name}:${emoji.id}` : emoji.name;
}

function reactions(m, opts) {
  const wrap = h('div.reactions');
  for (const r of m.reactions) {
    const e = r.emoji || {};
    const count = r.count;
    if (!count) continue;
    const label = e.id
      ? (settingsRef.loadMedia !== false
        ? h('img.emoji', { src: emojiUrl(e.id, e.animated), alt: `:${e.name}:`, loading: 'lazy' })
        : h('span', { text: `:${e.name}:` }))
      : h('span.uemoji', { text: e.name });
    wrap.append(h(`button.reaction${r.me || r.me_burst ? '.me' : ''}`, {
      type: 'button',
      title: e.id ? `:${e.name}:` : e.name,
      disabled: !opts.canReact && !r.me,
      onClick: () => opts.onReact && opts.onReact(m, e, !r.me),
    }, label, h('span', { text: String(count) })));
  }
  return wrap;
}
