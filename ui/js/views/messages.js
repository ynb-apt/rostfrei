// Darstellung einzelner Nachrichten (Inhalt, Anhänge, Embeds, Reaktionen).

import {
  h, avatarEl, userAvatarUrl, colorHex, roleText, emojiUrl, stickerUrl, safeMediaUrl, withParams,
  formatMessageTime, formatClock, formatFull, formatBytes, snowflakeDate, settingsRef,
} from '../util.js';
import { icon } from '../icons.js';
import { renderMarkdown, isEmojiOnly, plainPreview } from '../markdown.js';
import { store, emit } from '../store.js';
import { t, tn, formatPercent } from '../i18n.js';
import { renderComponents, componentText, hasComponents } from './components.js';
import { findInvites, inviteCard } from './invites.js';
import { audioPlayer, clockText, gifPlayer, videoPlayer } from './player.js';

const GROUP_WINDOW_MS = 7 * 60 * 1000;
/** Nachrichten-Flags von Apps */
const EPHEMERAL = 1 << 6;
const LOADING = 1 << 7;
const VOICE_MESSAGE = 1 << 13;
/** Antworten auf Befehle (Slash- bzw. Kontextmenü-Befehl) */
const COMMAND_TYPES = new Set([20, 23]);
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
  3: (name, m) => callText(name, m),
  4: (name, m) => t('system.channelName', { name, text: m.content }),
  5: (name) => t('system.channelIcon', { name }),
  6: (name) => t('system.pin', { name }),
  7: (name) => t('system.join', { name }),
  8: (name) => t('system.boost', { name }),
  9: (name) => t('system.boostLevel', { name, level: 1 }),
  10: (name) => t('system.boostLevel', { name, level: 2 }),
  11: (name) => t('system.boostLevel', { name, level: 3 }),
  12: (name, m) => t('system.follow', { name, channel: m.content || t('system.followFallback') }),
  14: () => t('system.discoveryOut'),
  15: () => t('system.discoveryIn'),
  16: () => t('system.discoveryWarn'),
  17: () => t('system.discoveryWarn'),
  18: (name, m) => t('system.thread', { name, text: m.content }),
  22: () => t('system.inviteReminder'),
  25: (name) => t('system.subscription', { name }),
  27: (name, m) => t('system.stageStart', { name, text: m.content }),
  28: (name, m) => t('system.stageEnd', { name, text: m.content }),
  29: (name) => t('system.stageSpeaker', { name }),
  30: (name) => t('system.stageHand', { name }),
  31: (name, m) => t('system.stageTopic', { name, text: m.content }),
  32: (name) => t('system.appSubscription', { name }),
  36: (name) => t('system.lockdownOn', { name }),
  37: (name) => t('system.lockdownOff', { name }),
  38: (name) => t('system.raid', { name }),
  39: (name) => t('system.falseAlarm', { name }),
  44: (name) => t('system.purchase', { name }),
  46: () => t('system.pollEnded'),
  52: (name) => t('system.join', { name }),
  58: (name) => t('system.reportClosed', { name }),
  59: (name) => t('system.reportClosed', { name }),
  60: (name) => t('system.reportClosed', { name }),
  61: (name) => t('system.reportClosed', { name }),
  62: (name) => t('system.reportClosed', { name }),
  65: (name) => t('system.voiceSession', { name }),
  67: (name) => t('system.friends', { name }),
};

/** Anruf: verpasst, beendet (mit Dauer) oder noch im Gange */
function callText(name, m) {
  const { participants = [], ended_timestamp: ended } = m.call || {};
  const own = m.author && store.me && m.author.id === store.me.id;
  if (ended && !own && store.me && !participants.includes(store.me.id)) return t('system.callMissed', { name });
  if (!ended) return t('system.call', { name });
  return t('system.callEnded', { name, time: clockText((new Date(ended) - messageDate(m)) / 1000) });
}

const SYSTEM_ICONS = { 3: 'phone', 6: 'pin', 7: 'join', 18: 'thread', 27: 'stage', 28: 'stage', 29: 'mic', 30: 'hand', 31: 'stage', 36: 'lock', 37: 'lockOpen', 38: 'warn', 65: 'speaker', 67: 'people' };

export function isSystem(m) {
  return Object.prototype.hasOwnProperty.call(SYSTEM_TYPES, m.type);
}

/** Darf `m` optisch an `prev` angehängt werden (gleicher Autor, kurz danach)? */
export function canGroup(prev, m) {
  if (!prev || isSystem(prev) || isSystem(m)) return false;
  if (m.type === 19 || COMMAND_TYPES.has(m.type) || (m.message_reference && m.referenced_message !== undefined && m.message_reference.type !== 1)) return false;
  if (!prev.author || !m.author || prev.author.id !== m.author.id) return false;
  // Antworten von Apps (sichtbar oder nur für mich) stehen für sich
  if (m.interaction_metadata || ((prev.flags || 0) & EPHEMERAL) !== ((m.flags || 0) & EPHEMERAL)) return false;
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
  return color ? roleText(color) : null;
}

function authorAvatar(m, guildId, cls) {
  const member = guildId && m.author ? store.member(guildId, m.author.id) : null;
  const guildAvatar = (member && member.avatar) || m.rf_guild_avatar || null;
  const url = userAvatarUrl(m.author, 64, guildId, guildAvatar);
  return avatarEl(url, authorName(m, guildId), m.author ? m.author.id : m.id, cls);
}

export function markdownContext(m, { openChannel, guildId } = {}) {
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
    openGuide: guildId ? () => emit('open-guide', guildId) : null,
  };
}

/** Eine einzelne Nachricht mit unerwartetem Inhalt darf nie den ganzen Chat aufhalten. */
function unreadable(m, error, cls) {
  console.error('Nachricht nicht darstellbar', m.id, error);
  return h(`div.${cls}`, { dataset: { id: m.id } }, h('div.msg-body', null, h('div.content.hint', { text: t('messages.unsupported') })));
}

/**
 * Baut das DOM-Element einer Nachricht.
 * opts: { guildId, grouped, canReact, openChannel, onReact, onVote, onJumpTo, onRetry, onDiscard, translation }
 */
export function renderMessage(m, opts) {
  try {
    return buildMessage(m, opts);
  } catch (e) {
    return unreadable(m, e, 'msg');
  }
}

function buildMessage(m, opts) {
  const { guildId, grouped } = opts;
  const date = messageDate(m);

  if (isSystem(m)) {
    const name = authorName(m, guildId);
    const threadId = m.type === 18 && m.message_reference ? m.message_reference.channel_id : null;
    return h('div.msg.system', { dataset: { id: m.id } },
      h('div.sys-icon', null, icon(SYSTEM_ICONS[m.type] || 'join')),
      h('div.msg-body', null,
        h('div.system-line', null,
          h('span', { text: SYSTEM_TYPES[m.type](name, m) }),
          threadId && opts.onOpenThread ? h('button.sys-link', { type: 'button', text: t('threads.open'), onClick: () => opts.onOpenThread(threadId) }) : null,
          h('time', { class: 'gutter', title: formatFull(date), text: ` ${formatMessageTime(date)}`, style: { fontSize: '.72rem', color: 'var(--text-3)' } }))));
  }

  // Erste Nachricht eines Threads: zeigt die Nachricht, aus der er entstand
  if (m.type === 21 && m.referenced_message) {
    const origin = { ...m.referenced_message, id: m.id, channel_id: m.channel_id, thread: null, reactions: m.reactions || [] };
    const node = buildMessage(origin, { ...opts, grouped: false });
    node.classList.add('starter');
    return node;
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
    const meta = m.interaction_metadata || m.interaction;
    if (ref && ref.type !== 1 && m.referenced_message !== undefined) body.append(replyRef(m.referenced_message, guildId, opts));
    else if (COMMAND_TYPES.has(m.type) && meta && meta.user) body.append(commandRef(m, meta));
    if (body.firstChild) el.classList.add('replied');
    const color = authorColor(m, guildId);
    const author = h('span.author', { text: authorName(m, guildId), dataset: { uid: m.author ? m.author.id : '' } });
    if (color) author.style.color = color;
    body.append(h('div.msg-head', null,
      author,
      m.author && (m.author.bot || m.webhook_id) ? h('span.tag', { text: t(m.webhook_id ? 'messages.tagApp' : 'messages.tagBot') }) : null,
      h('time', { datetime: date.toISOString(), title: formatFull(date), text: formatMessageTime(date) })));
  }

  const ctx = markdownContext(m, opts);
  const translation = opts.translation ? opts.translation(m) : null;
  const addTranslation = (place) => { if (translation && translation.place === place) body.append(translation.el); };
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
  addTranslation('content');

  if (m.pending && !(m.flags & VOICE_MESSAGE) && (m.attachments || []).length) {
    body.append(h('div.upload-progress', null, h('progress', { max: 1, value: 0 }), h('small', { text: t('chat.uploading') }),
      h('button.icon-btn', { type: 'button', title: t('common.cancel'), 'aria-label': t('common.cancel'), onClick: () => opts.onCancelUpload && opts.onCancelUpload(m) }, icon('x'))));
  }
  if (m.failed) {
    body.append(h('div.failed-actions', null,
      h('span', { text: m.error || t('messages.sendFailed') }),
      h('button', { type: 'button', text: t('messages.retry'), onClick: () => opts.onRetry && opts.onRetry(m) }),
      h('button', { type: 'button', text: t('messages.discard'), onClick: () => opts.onDiscard && opts.onDiscard(m) })));
  }

  for (const snap of m.message_snapshots || []) {
    const inner = snap.message || {};
    const fw = h('div.forwarded', null, h('div.fw-label', null, icon('forward'), t('messages.forwarded')));
    if (inner.content) fw.append(h('div.content', null, renderMarkdown(inner.content, markdownContext(inner, opts))));
    if (inner.attachments && inner.attachments.length) fw.append(attachments(inner.attachments, inner));
    if (inner.embeds && inner.embeds.length && settingsRef.showEmbeds !== false) fw.append(embeds(inner.embeds, opts));
    const from = m.message_reference;
    if (from && from.message_id && opts.onJumpTo && store.channel(from.channel_id)) {
      fw.append(h('button.link-btn.fw-source', { type: 'button', text: t('messages.toOriginal'), onClick: () => opts.onJumpTo(from.message_id, from.channel_id) }));
    }
    body.append(fw);
  }
  addTranslation('forwarded');

  if (m.poll) body.append(poll(m, opts));
  if (m.type === 24) body.append(automodCard(m));
  if (m.attachments && m.attachments.length) body.append(attachments(m.attachments, m));
  if (m.sticker_items && m.sticker_items.length) body.append(stickers(m.sticker_items));
  // Einladungen als Karte (Daten kommen über den Rust-Kern von Discord)
  if (!m.pending && !m.failed && settingsRef.showEmbeds !== false) for (const code of findInvites(m.content)) body.append(inviteCard(code));
  if (m.embeds && m.embeds.length && settingsRef.showEmbeds !== false && m.type !== 24) body.append(embeds(m.embeds, opts));
  addTranslation('embeds');
  if (hasComponents(m)) body.append(renderComponents(m, componentContext(m, ctx, opts)));
  if ((m.flags & LOADING) && !m.content && !hasComponents(m) && !(m.embeds && m.embeds.length)) {
    body.append(h('div.thinking', null, h('span.dots', null, h('i'), h('i'), h('i')), h('span', { text: t('apps.thinking', { name: authorName(m, guildId) }) })));
  }
  // Neue Nachrichtenarten, die Rostfrei noch nicht kennt, nicht als leere Zeile zeigen
  if (!body.querySelector(':scope > :not(.msg-head):not(.reply-ref)') && !m.pending) {
    body.append(h('div.content.hint', { text: t(m.type > 0 && m.type !== 19 ? 'messages.unsupported' : 'messages.empty') }));
  }
  if (m.reactions && m.reactions.length) body.append(reactions(m, opts));
  if (m.thread && m.thread.id && opts.onOpenThread) body.append(threadCard(m.thread, opts));
  if (m.flags & EPHEMERAL) {
    body.append(h('div.ephemeral-note', null, icon('eye'), h('span', { text: t('apps.onlyYou') }),
      opts.onDismiss ? h('button.link-btn', { type: 'button', text: t('apps.dismiss'), onClick: () => opts.onDismiss(m) }) : null));
  }

  el.append(body);
  return el;
}

/** Meldung von AutoMod: welche Regel griff, wer schrieb was wo. */
function automodCard(m) {
  const e = (m.embeds || [])[0] || {};
  const value = (name) => { const f = (e.fields || []).find((x) => x.name === name); return f ? f.value : null; };
  const channelId = value('channel_id');
  const channel = channelId && store.channel(channelId);
  const words = value('keyword_matched_content') || value('keyword');
  return h('div.automod-card', null,
    h('div.fw-label', null, icon('shield'), t('messages.automod', { rule: value('rule_name') || 'AutoMod' })),
    e.description ? h('div.content', { text: e.description }) : null,
    h('small.hint', { text: [channel ? `#${channel.name}` : null, words ? t('messages.automodWord', { word: words }) : null].filter(Boolean).join(' · ') }));
}

/** Karte unter einer Nachricht, aus der ein Thread entstand. */
function threadCard(th, opts) {
  const count = th.message_count != null ? th.message_count : th.total_message_sent;
  const meta = th.thread_metadata || {};
  return h('button.thread-card', { type: 'button', onClick: () => opts.onOpenThread(th.id) },
    icon('thread'),
    h('span.tc-text', null,
      h('b', { text: th.name || t('threads.title') }),
      h('small', { text: [count != null ? tn('threads.messages', count) : null, meta.archived ? t('threads.archived') : null].filter(Boolean).join(' · ') })),
    h('span.tc-open', { text: t('threads.open') }));
}

/** „Name hat /befehl benutzt“ über der Antwort einer App. */
function commandRef(m, meta) {
  const u = meta.user;
  const who = (u.global_name || u.username || '').trim() || t('core.someone');
  const name = meta.name || (m.interaction && m.interaction.name) || '';
  const contextMenu = m.type === 23 || meta.command_type === 2 || meta.command_type === 3;
  const text = !name ? t('apps.usedApp', { name: who })
    : t('apps.usedCommand', { name: who, command: contextMenu ? name : `/${name}` });
  return h('div.reply-ref.cmd-ref', null,
    avatarEl(userAvatarUrl(u, 32), who, u.id, 'xs'),
    h('span.rtext', { text }));
}

function componentContext(m, markdown, opts) {
  return {
    markdown,
    state: opts.componentState ? opts.componentState(m.id) : null,
    disabled: !!(m.pending || m.failed || !opts.onComponent),
    onButton: (c) => opts.onComponent && opts.onComponent(m, c, null),
    onSelect: (c, values) => opts.onComponent && opts.onComponent(m, c, values),
    sources: opts.pickSources || null,
    helpers: { mediaGate, fitSize, fileCard, videoBox },
  };
}

/** Kurztext einer Nachricht, die nur aus Komponenten besteht. */
function componentPreview(m) {
  return hasComponents(m) ? componentText(m.components).join(' ') : '';
}

/**
 * Kompakte Nachricht für Listen (Suche, Angepinnt): ohne Aktionen, mit „Springen“.
 * opts: { guildId, channelLabel, onJump(m), extra: Element (z. B. Lösen-Knopf) }
 */
export function renderPreview(m, opts) {
  try {
    return buildPreview(m, opts);
  } catch (e) {
    return unreadable(m, e, 'preview-msg');
  }
}

function buildPreview(m, { guildId = null, channelLabel = null, onJump = null, extra = null } = {}) {
  const date = messageDate(m);
  const content = h('div.content');
  const text = m.content || componentPreview(m);
  if (text) content.append(renderMarkdown(text, markdownContext(m)));
  const notes = [];
  if (m.attachments && m.attachments.length) notes.push(tn('search.attachments', m.attachments.length));
  if (m.poll) notes.push(`📊 ${(m.poll.question && m.poll.question.text) || t('messages.poll')}`);
  for (const s of m.sticker_items || []) notes.push(t('messages.sticker', { name: s.name }));
  if (m.embeds && m.embeds.length && !m.content) notes.push(t('messages.embeds'));
  const color = authorColor(m, guildId);
  const name = h('span.author', { text: authorName(m, guildId) });
  if (color) name.style.color = color;
  return h('div.preview-msg', { dataset: { id: m.id } },
    authorAvatar(m, guildId, 'pv'),
    h('div.msg-body', null,
      h('div.msg-head', null,
        name,
        channelLabel ? h('span.pv-channel', null, icon('hash'), h('span', { text: channelLabel })) : null,
        h('time', { datetime: date.toISOString(), title: formatFull(date), text: formatMessageTime(date) })),
      text ? content : null,
      notes.length ? h('div.pv-notes', { text: notes.join(' · ') }) : null),
    h('div.pv-actions', null,
      extra,
      onJump ? h('button.btn.small', { type: 'button', text: t('search.jump'), onClick: () => onJump(m) }) : null));
}

function replyRef(ref, guildId, opts) {
  if (!ref) {
    return h('div.reply-ref', null, h('span.rtext', { text: t('messages.replyDeleted') }));
  }
  let text = plainPreview(ref.content || componentPreview(ref), markdownContext(ref), 140);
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

function attachments(list, m = {}) {
  const wrap = h('div.attachments');
  for (const a of list) {
    // Sprachnachricht: genau ein Anhang mit Wellenform
    if (((m.flags || 0) & VOICE_MESSAGE) && (a.local_url || safeMediaUrl(a) || a.url)) {
      wrap.append(audioPlayer({ url: a.local_url || a.url, duration: a.duration_secs, waveform: a.waveform, voice: true }));
      continue;
    }
    const name = a.filename || t('messages.file');
    const type = a.content_type || '';
    const spoiler = name.startsWith('SPOILER_') || (a.flags & 8) === 8;
    const src = safeMediaUrl(a);
    if (a.local) {
      wrap.append(a.local_url && (a.content_type || '').startsWith('image/') ? h('div.media.local', null, h('img', { src: a.local_url, alt: '' })) : fileCard(name, a.size, null));
    } else if (src && (type.startsWith('image/') || IMAGE_EXT.test(name))) {
      wrap.append(mediaGate(t('messages.showImageNamed', { name }), () => imageEl(a, spoiler)));
    } else if (src && (type.startsWith('video/') || VIDEO_EXT.test(name))) {
      wrap.append(mediaGate(t('messages.loadVideoNamed', { name }), () => videoBox(a.url || src, fitSize(a.width, a.height, 480, 360), spoiler, downloadBtn(name, a.url))));
    } else if (src && (type.startsWith('audio/') || AUDIO_EXT.test(name))) {
      wrap.append(audioPlayer({ url: a.url || src, name, size: a.size }, downloadBtn(name, a.url)));
    } else {
      wrap.append(fileCard(name, a.size, a.url));
    }
  }
  return wrap;
}

function videoBox(url, size, spoiler, extra = null) {
  const box = h(`div.video-box${spoiler ? '.spoilered' : ''}`, null, videoPlayer(url, size), extra);
  if (spoiler) box.addEventListener('click', (e) => { if (box.classList.contains('spoilered')) { e.preventDefault(); e.stopPropagation(); box.classList.remove('spoilered'); } }, true);
  return box;
}

function downloadBtn(name, url) {
  return url ? h('a.icon-btn.save-btn', { href: url, title: t('download.save'), 'aria-label': t('download.save'), dataset: { download: name } }, icon('download')) : null;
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
  const desc = typeof a.description === 'string' ? a.description.trim() : '';
  const btn = h(`button.media${spoiler ? '.spoilered' : ''}`, {
    type: 'button',
    title: desc || a.filename || t('messages.image'),
    dataset: { full: a.url || base, original: a.url || base, name: a.filename || '', thumb: src },
  }, img, desc ? h('span.alt-badge', { text: t('upload.altShort'), 'aria-hidden': 'true' }) : null);
  return btn;
}

function fileCard(name, size, url) {
  return h('div.file-card', null,
    icon('file'),
    h('div.meta', null,
      url ? h('a', { href: url, title: t('download.save'), text: name, dataset: { download: name } }) : h('b', { text: name }),
      h('small', { text: formatBytes(size) })),
    downloadBtn(name, url));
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

/**
 * Umfrage: Antworten wählen und abstimmen, Stimme entfernen; Ergebnisse als Balken
 * (wie bei Discord erst nach der eigenen Stimme, nach dem Ende oder auf Wunsch).
 */
function poll(m, opts) {
  const p = m.poll;
  const counts = new Map(((p.results && p.results.answer_counts) || []).map((c) => [Number(c.id), c]));
  const total = [...counts.values()].reduce((n, c) => n + (c.count || 0), 0);
  const expiry = p.expiry ? new Date(p.expiry) : null;
  const closed = !!(p.results && p.results.is_finalized) || (!!expiry && expiry.getTime() <= Date.now());
  const voted = [...counts.values()].some((c) => c.me_voted);
  const canVote = !closed && !m.pending && !m.failed && !!opts.onVote;
  const multi = !!p.allow_multiselect;
  const question = (p.question && p.question.text) || t('messages.poll');
  const selected = new Set();
  let peek = false;
  let busy = false;

  const el = h('div.poll');
  const choosing = () => canVote && !voted && !peek;

  function answerLabel(a) {
    const media = a.poll_media || {};
    const e = media.emoji;
    let emoji = null;
    if (e && e.id && /^\d{1,20}$/.test(String(e.id))) {
      emoji = settingsRef.loadMedia !== false
        ? h('img.emoji', { src: emojiUrl(e.id, e.animated, 32), alt: `:${e.name || ''}:`, draggable: 'false' })
        : h('span', { text: `:${e.name || ''}:` });
    } else if (e && e.name) {
      emoji = h('span.uemoji', { text: e.name });
    }
    return [emoji, h('span.text', { text: media.text || '' })];
  }

  async function send(ids) {
    if (busy) return;
    busy = true;
    for (const b of el.querySelectorAll('button')) b.disabled = true;
    try {
      await opts.onVote(m, ids);
    } catch {
      busy = false;
      render();
    }
  }

  function render() {
    const results = !choosing();
    const list = h('div.poll-answers', { role: choosing() ? (multi ? 'group' : 'radiogroup') : 'list', 'aria-label': question });
    for (const a of p.answers || []) {
      const id = Number(a.answer_id);
      const c = counts.get(id) || { count: 0, me_voted: false };
      const share = total ? c.count / total : 0;
      const on = choosing() ? selected.has(id) : !!c.me_voted;
      const row = h(`${choosing() ? 'button' : 'div'}.poll-answer${on ? '.on' : ''}${results ? '.results' : ''}`, choosing()
        ? {
          type: 'button',
          role: multi ? 'checkbox' : 'radio',
          'aria-checked': String(on),
          onClick: () => {
            if (selected.has(id)) selected.delete(id);
            else {
              if (!multi) selected.clear();
              selected.add(id);
            }
            render();
          },
        }
        : { role: 'listitem' },
      results ? h('span.bar', { style: { width: `${Math.round(share * 1000) / 10}%` } }) : null,
      h(`span.mark${multi ? '.multi' : ''}`, null, on ? icon('check') : null),
      ...answerLabel(a),
      results ? h('span.count', { text: `${c.count} · ${formatPercent(share)}` }) : null);
      list.append(row);
    }

    const info = [
      tn('messages.pollVotes', total),
      closed ? t('messages.pollClosed') : (expiry ? t('messages.pollEnds', { time: formatMessageTime(expiry) }) : null),
      choosing() && multi ? t('messages.pollMulti') : null,
    ].filter(Boolean).join(' · ');
    const actions = [];
    if (canVote && !voted) {
      actions.push(h('button.link-btn', {
        type: 'button',
        text: peek ? t('messages.pollBack') : t('messages.pollShowResults'),
        onClick: () => { peek = !peek; render(); },
      }));
      if (!peek) {
        actions.push(h('button.btn.primary.small', {
          type: 'button', text: t('messages.pollVote'), disabled: !selected.size,
          onClick: () => send([...selected]),
        }));
      }
    } else if (canVote && voted) {
      actions.push(h('button.link-btn', { type: 'button', text: t('messages.pollRemoveVote'), onClick: () => send([]) }));
    }
    el.replaceChildren(
      h('b.poll-q', { text: question }),
      list,
      h('div.poll-foot', null, h('small', { text: info }), actions.length ? h('div.poll-actions', null, actions) : null));
  }

  render();
  return el;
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
      return mediaGate(t('messages.loadGif'), () => gifPlayer(safeMediaUrl(e.video), size));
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
      // Rechtsklick: wer hat reagiert
      onContextmenu: (ev) => {
        if (!opts.onReactors) return;
        ev.preventDefault();
        ev.stopPropagation();
        opts.onReactors(m, e);
      },
    }, label, h('span', { text: String(count) })));
  }
  return wrap;
}
