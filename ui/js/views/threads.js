// Threads und Foren: Thread-Übersicht eines Kanals (Fenster), Foren-Ansicht
// im Hauptbereich und die Formulare für neue Threads und Beiträge.

import { api, errorText } from '../api.js';
import { fileLabel, tidyFile, tidyText } from '../clean.js';
import { t, tn } from '../i18n.js';
import { icon } from '../icons.js';
import { store } from '../store.js';
import { plainPreview } from '../markdown.js';
import { debounce, emojiUrl, formatBytes, formatRelative, h, isTouch, snowflakeDate } from '../util.js';
import { modal, toast } from './overlay.js';
import { pickFile } from './form.js';

const THREAD_KINDS = new Set([10, 11, 12]);
export const isThread = (c) => !!c && THREAD_KINDS.has(c.kind);
export const isForum = (c) => !!c && (c.kind === 15 || c.kind === 16);

/** Threads (ChannelView) in die Kanalliste des Servers einsortieren: hinter ihren Kanal. */
export function addThreads(guildId, views) {
  const list = store.channels.get(guildId);
  if (!list) return;
  for (const v of views) {
    const i = list.findIndex((c) => c.id === v.id);
    if (i >= 0) {
      list[i] = v;
      continue;
    }
    let at = list.findIndex((c) => c.id === v.parent_id);
    if (at < 0) {
      list.push(v);
      continue;
    }
    at += 1;
    while (at < list.length && list[at].thread && list[at].parent_id === v.parent_id) at += 1;
    list.splice(at, 0, v);
  }
}

function lastActivity(view) {
  const id = (view.thread && view.thread.last_message_id) || view.id;
  return snowflakeDate(id);
}

function tagContent(tag) {
  let emoji = null;
  if (tag.emoji_id) emoji = h('img.tag-emoji', { src: emojiUrl(tag.emoji_id, false, 32), alt: '', loading: 'lazy' });
  else if (tag.emoji) emoji = h('span.tag-emoji', { text: tag.emoji });
  return [emoji, h('span', { text: tag.name })];
}

function tagChip(tag) {
  return h('span.forum-tag', { dataset: { tag: tag.id } }, ...tagContent(tag));
}

function threadMeta(view) {
  const th = view.thread || {};
  const parts = [tn('threads.messages', th.message_count || 0), formatRelative(lastActivity(view))];
  if (th.archived) parts.push(t('threads.archived'));
  if (th.locked) parts.push(t('threads.lockedShort'));
  return parts.join(' · ');
}

// ------------------------------------------------------------- Formulare

/** Name für einen neuen Thread erfragen; liefert den Namen oder null. */
export function askThreadName({ title, initial = '' }) {
  return new Promise((resolve) => {
    let result = null;
    const input = h('input.field', { type: 'text', maxlength: 100, value: initial, placeholder: t('threads.namePlaceholder'), 'aria-label': t('threads.name') });
    const submit = () => {
      const v = input.value.trim();
      if (!v) return;
      result = v;
      close();
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submit();
      }
    });
    const { close } = modal({
      title,
      onClose: () => resolve(result),
      body: () => h('div.form-stack', null, h('label.label', { text: t('threads.name') }), input),
      footer: ({ close: done }) => [
        h('button.btn.ghost', { type: 'button', text: t('common.cancel'), onClick: () => done() }),
        h('button.btn.primary', { type: 'button', text: t('threads.createShort'), onClick: submit }),
      ],
    });
    setTimeout(() => {
      input.focus();
      input.select();
    }, 0);
  });
}

/** Formular für einen neuen Forenbeitrag; ruft onCreate(view) nach Erfolg. */
export function newPostDialog(forum, onCreate) {
  const selected = new Set();
  const title = h('input.field', { type: 'text', maxlength: 100, placeholder: t('forum.postTitle'), 'aria-label': t('forum.postTitle') });
  const text = h('textarea.field', { rows: 6, maxlength: 2000, placeholder: t('forum.postText'), 'aria-label': t('forum.postText') });
  const error = h('p.form-error', { role: 'alert' });
  let files = [];
  const fileList = h('div.composer-files', { hidden: true });
  const renderFiles = () => {
    fileList.hidden = !files.length;
    fileList.replaceChildren(...files.map((f) => h('div.file-chip', null, icon('file'), fileLabel(f), h('small', { text: formatBytes(f.size) }),
      h('button.icon-btn', { type: 'button', title: t('common.remove'), 'aria-label': t('chat.removeFile', { name: f.name }), onClick: () => { files = files.filter((x) => x !== f); renderFiles(); } }, icon('x')))));
  };
  const attach = h('button.btn.small', {
    type: 'button',
    onClick: async () => {
      const picked = await pickFile('', true);
      if (!picked) return;
      const max = store.uploadLimit(forum.guildId);
      for (const f of picked) {
        if (f.size > max) toast(t('chat.fileTooBig', { name: f.name, max: formatBytes(max) }), 'error');
        else if (files.length < 10) files.push(tidyFile({ file: f, name: f.name, size: f.size }, renderFiles));
      }
      renderFiles();
    },
  }, icon('clip'), t('chat.uploadFile'));
  const tags = (forum.tags || []).map((tag) => {
    const chip = h('button.forum-tag.pick', { type: 'button', 'aria-pressed': 'false' }, ...tagContent(tag));
    chip.addEventListener('click', () => {
      if (selected.has(tag.id)) selected.delete(tag.id);
      else if (selected.size < 5) selected.add(tag.id);
      chip.setAttribute('aria-pressed', String(selected.has(tag.id)));
      chip.classList.toggle('on', selected.has(tag.id));
    });
    return chip;
  });
  let busy = false;
  const { close } = modal({
    title: t('forum.newPostIn', { name: forum.name }),
    wide: true,
    body: () => h('div.form-stack', null,
      title,
      tags.length ? h('div.tag-picker', { role: 'group', 'aria-label': t('forum.tags') }, ...tags) : null,
      text,
      fileList,
      forum.can_attach ? h('div', null, attach) : null,
      error),
    footer: ({ close: done }) => [
      h('button.btn.ghost', { type: 'button', text: t('common.cancel'), onClick: () => done() }),
      h('button.btn.primary.post-submit', {
        type: 'button',
        text: t('forum.publish'),
        onClick: async (e) => {
          if (busy) return;
          if (!title.value.trim() || !(text.value.trim() || files.length)) {
            error.textContent = t('forum.needTitleAndText');
            return;
          }
          busy = true;
          e.currentTarget.disabled = true;
          try {
            const payload = await Promise.all(files.map(async (f) => { await f.ready; return { name: f.name, mime: f.file.type || 'application/octet-stream', upload: await api.stageFile(f.file) }; }));
            const view = await api.createForumPost(forum.id, title.value, tidyText(text.value), [...selected], payload);
            done();
            onCreate(view);
          } catch (err) {
            error.textContent = errorText(err);
            busy = false;
            e.currentTarget.disabled = false;
          }
        },
      }),
    ],
  });
  if (!isTouch()) setTimeout(() => title.focus(), 0);
  return close;
}

// ----------------------------------------------------- Thread-Übersicht

/** Fenster mit aktiven und archivierten Threads eines Textkanals. */
export function showThreadBrowser(channel, { onOpen, onCreate }) {
  let tab = 'active';
  let offset = 0;
  let loading = false;
  const list = h('div.thread-list', { role: 'list' });
  const more = h('button.btn.ghost.block.more-btn', { type: 'button', hidden: true, text: t('threads.more'), onClick: () => load(false) });
  const tabs = h('div.friend-tabs.thread-tabs', { role: 'tablist' });

  function renderTabs() {
    tabs.replaceChildren(...['active', 'archived'].map((id) => h(`button.friend-tab${tab === id ? '.on' : ''}`, {
      type: 'button', role: 'tab', 'aria-selected': String(tab === id), text: t(`threads.tab.${id}`),
      onClick: () => {
        if (tab === id) return;
        tab = id;
        renderTabs();
        load(true);
      },
    })));
  }

  async function load(reset) {
    if (loading) return;
    loading = true;
    if (reset) {
      offset = 0;
      list.replaceChildren(h('div.list-empty', null, h('span.spinner')));
      more.hidden = true;
    }
    try {
      const page = await api.searchThreads(channel.id, tab === 'archived', offset);
      if (reset) list.replaceChildren();
      addThreads(channel.guildId, page.threads);
      for (const view of page.threads) list.append(row(view));
      offset += page.threads.length;
      more.hidden = !page.has_more;
      if (!list.children.length) list.append(h('div.list-empty', { text: t(tab === 'archived' ? 'threads.noneArchived' : 'threads.none') }));
    } catch (err) {
      list.replaceChildren(h('div.list-empty.error', { text: errorText(err) }));
    } finally {
      loading = false;
    }
  }

  function row(view) {
    return h('button.thread-row', { type: 'button', role: 'listitem', dataset: { id: view.id }, onClick: () => { close(); onOpen(view); } },
      icon('thread'),
      h('span.tr-text', null,
        h('b', { text: view.name }),
        h('small', { text: threadMeta(view) })),
      view.thread && view.thread.joined ? h('span.tr-joined', { title: t('threads.joined'), role: 'img', 'aria-label': t('threads.joined') }, icon('check')) : null);
  }

  const { close } = modal({
    title: t('threads.inTitle', { name: channel.name }),
    wide: true,
    body: () => h('div.thread-browser', null, tabs, list, more),
    footer: channel.can_create_threads ? ({ close: done }) => [
      h('button.btn.primary', {
        type: 'button',
        onClick: () => { done(); onCreate(channel, null); },
      }, icon('thread'), t('threads.new')),
    ] : null,
  });
  renderTabs();
  load(true);
  return close;
}

// ---------------------------------------------------------- Foren-Ansicht

export function createForum(app) {
  // app: { onBack(), openPost(view), newPost(forum) }
  let forum = null;
  let tab = 'active';
  let offset = 0;
  let loading = false;
  let seq = 0;
  let firsts = {};
  /** Filter: Text im Titel, Tags, Reihenfolge */
  let filter = { name: '', tags: new Set(), sort: 'last_message_time' };

  const backBtn = h('button.icon-btn.back', { type: 'button', title: t('common.back'), 'aria-label': t('common.back'), onClick: () => app.onBack() }, icon('back'));
  const titleEl = h('div.title');
  const newBtn = h('button.btn.primary.small.new-post', { type: 'button', title: t('forum.newPost'), 'aria-label': t('forum.newPost'), onClick: () => forum && app.newPost(forum) }, icon('pencil'), h('span', { text: t('forum.newPost') }));
  const head = h('header.chat-head', null, backBtn, titleEl, h('div.head-actions', null, newBtn));
  const tabs = h('div.friend-tabs', { role: 'tablist' });
  const guidelines = h('div.forum-guidelines', { hidden: true });
  const find = h('input.field', { type: 'search', maxlength: '100', placeholder: t('forum.search'), 'aria-label': t('forum.search') });
  const sort = h('select.field.narrow', { 'aria-label': t('search.sort') },
    h('option', { value: 'last_message_time', text: t('forum.sortActivity') }), h('option', { value: 'creation_time', text: t('forum.sortNew') }));
  const tagBar = h('div.tag-picker', { role: 'group', 'aria-label': t('forum.tags') });
  const filters = h('div.forum-filters', null, h('div.search-row', null, find, sort), tagBar);
  find.addEventListener('input', debounce(() => { filter.name = find.value.trim(); load(true); }, 400));
  sort.addEventListener('change', () => { filter.sort = sort.value; load(true); });
  const list = h('div.forum-list', { role: 'list' });
  const more = h('button.btn.ghost.block.more-btn', { type: 'button', hidden: true, text: t('forum.more'), onClick: () => load(false) });
  const body = h('div.friends-body.forum-body', null, guidelines, filters, list, more);
  const el = h('section.chat.forum-view', { hidden: true }, head, tabs, body);

  function renderHead() {
    titleEl.replaceChildren(icon('forum'), h('span', { text: forum.name }));
    newBtn.hidden = !forum.can_create_threads;
    guidelines.hidden = !forum.topic;
    guidelines.textContent = forum.topic ? plainPreview(forum.topic, {}, 400) : '';
    tagBar.hidden = !(forum.tags || []).length;
    tagBar.replaceChildren(...(forum.tags || []).map((tag) => h(`button.forum-tag.pick${filter.tags.has(tag.id) ? '.on' : ''}`, {
      type: 'button', 'aria-pressed': String(filter.tags.has(tag.id)),
      onClick: () => {
        if (!filter.tags.delete(tag.id)) filter.tags.add(tag.id);
        renderHead();
        load(true);
      },
    }, ...tagContent(tag))));
    tabs.replaceChildren(...['active', 'archived'].map((id) => h(`button.friend-tab${tab === id ? '.on' : ''}`, {
      type: 'button', role: 'tab', 'aria-selected': String(tab === id), text: t(`threads.tab.${id}`),
      onClick: () => {
        if (tab === id) return;
        tab = id;
        renderHead();
        load(true);
      },
    })));
  }

  function card(view) {
    const th = view.thread || {};
    const first = firsts[view.id];
    const tags = (th.applied_tags || []).map((id) => (forum.tags || []).find((x) => x.id === id)).filter(Boolean);
    const author = first && first.author ? (first.rf_name || first.author.global_name || first.author.username) : null;
    const preview = first && first.content ? plainPreview(first.content, {}, 200) : '';
    return h('button.forum-card', { type: 'button', role: 'listitem', dataset: { id: view.id }, onClick: () => app.openPost(view) },
      h('span.fc-title', null,
        th.pinned ? h('span.fc-pin', { title: t('forum.pinned'), role: 'img', 'aria-label': t('forum.pinned') }, icon('pin')) : null,
        h('b', { text: view.name })),
      tags.length ? h('span.fc-tags', null, ...tags.map((tag) => tagChip(tag))) : null,
      preview || author ? h('span.fc-preview', null, author ? h('b', { text: `${author}: ` }) : null, preview) : null,
      h('small.fc-meta', null, icon('thread'), h('span', { text: threadMeta(view) })));
  }

  async function load(reset) {
    if (!forum || (loading && !reset)) return;
    loading = true;
    const mine = ++seq;
    const id = forum.id;
    if (reset) {
      offset = 0;
      firsts = {};
      list.replaceChildren(h('div.list-empty', null, h('span.spinner')));
      more.hidden = true;
    }
    try {
      const page = await api.searchThreads(id, tab === 'archived', offset, { name: filter.name || null, tags: [...filter.tags], sort: filter.sort });
      if (mine !== seq || !forum || forum.id !== id) return;
      Object.assign(firsts, page.first_messages || {});
      addThreads(forum.guildId, page.threads);
      if (reset) list.replaceChildren();
      // Angeheftete Beiträge zuerst (wie bei Discord)
      const sorted = [...page.threads].sort((a, b) => Number(!!(b.thread && b.thread.pinned)) - Number(!!(a.thread && a.thread.pinned)));
      for (const view of sorted) list.append(card(view));
      offset += page.threads.length;
      more.hidden = !page.has_more;
      if (!list.children.length) {
        const searching = filter.name || filter.tags.size;
        list.append(h('div.list-empty', { text: t(searching ? 'search.none' : tab === 'archived' ? 'forum.noneArchived' : 'forum.none') }));
      }
    } catch (err) {
      if (mine === seq) list.replaceChildren(h('div.list-empty.error', { text: errorText(err) }));
    } finally {
      if (mine === seq) loading = false;
    }
  }

  return {
    el,
    open(next) {
      const fresh = !forum || forum.id !== next.id;
      forum = next;
      if (fresh) {
        tab = 'active';
        filter = { name: '', tags: new Set(), sort: 'last_message_time' };
        find.value = '';
        sort.value = filter.sort;
      }
      renderHead();
      if (fresh || !list.children.length) load(true);
    },
    /** Kanaldaten haben sich geändert (z. B. Tags, Rechte) */
    refresh() {
      if (!forum) return;
      const c = store.channel(forum.id);
      if (c) {
        forum = c;
        renderHead();
      }
    },
    reload() {
      load(true);
    },
    get forumId() {
      return forum ? forum.id : null;
    },
  };
}
