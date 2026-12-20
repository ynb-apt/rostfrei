// Freundesliste: Freunde (online/alle), offene Anfragen, Blockierte und
// „Freund hinzufügen“. Steht im Hauptbereich an Stelle des Chats.

import { api, errorText } from '../api.js';
import { t } from '../i18n.js';
import { icon } from '../icons.js';
import { store } from '../store.js';
import { avatarEl, h, isTouch, userAvatarUrl } from '../util.js';
import { confirmDialog, menu, toast } from './overlay.js';
import { openProfile } from './profile.js';
import { friendNicknameDialog, friendPicker, blockUser } from './manage.js';

export const FRIEND = 1;
export const BLOCKED = 2;
export const INCOMING = 3;
export const OUTGOING = 4;

const TABS = ['online', 'all', 'pending', 'blocked'];
const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
const ACTIVITY_KEYS = { 0: 'playing', 1: 'streaming', 2: 'listening', 3: 'watching', 5: 'competing' };

/** Text zu einer Aktivität: eigener Status oder „Spielt …“ usw. */
export function activityText(a) {
  if (!a) return '';
  if (a.kind === 4) return [a.emoji, a.text].filter(Boolean).join(' ');
  return t(`activity.${ACTIVITY_KEYS[a.kind] || 'playing'}`, { name: a.name });
}

/** Avatar mit Statuspunkt (online, idle, dnd, offline) – ohne Status ohne Punkt. */
export function avatarWithStatus(user, name, status, size = '', guildId = null, guildAvatar = null) {
  return h('span.av-wrap', null,
    avatarEl(userAvatarUrl(user, 64, guildId, guildAvatar), name, user.id, size),
    status ? h(`span.av-status.${status}`, { title: t(`presence.${status}`) }) : null);
}

export function friendName(f) {
  return f.nickname || f.user.global_name || f.user.username;
}

export function incomingCount() {
  return (store.friends || []).filter((f) => f.kind === INCOMING).length;
}

export function createFriends(app) {
  // app: { onBack(), openDm(userId) }
  let tab = 'online';
  let filter = '';
  const busy = new Set();

  const backBtn = h('button.icon-btn.back', { type: 'button', title: t('common.back'), 'aria-label': t('common.back'), onClick: () => app.onBack() }, icon('back'));
  const head = h('header.chat-head', null, backBtn, h('div.title', null, icon('people'), h('span', { text: t('friends.title') })));
  const tabsEl = h('div.friend-tabs', { role: 'tablist', 'aria-label': t('friends.title') });
  const body = h('div.friends-body');
  const el = h('section.chat.friends-view', { hidden: true }, head, tabsEl, body);
  const filterInput = h('input.field.friends-filter', {
    type: 'search',
    placeholder: t('friends.filter'),
    'aria-label': t('friends.filter'),
    onInput: () => { filter = filterInput.value.trim().toLowerCase(); renderList(); },
  });
  const listHead = h('h3.friends-count');
  const listEl = h('div.friend-list', { role: 'list' });

  function renderTabs() {
    const pending = incomingCount();
    const tabBtn = (id) => h(`button.friend-tab${tab === id ? '.on' : ''}`, {
      type: 'button',
      role: 'tab',
      'aria-selected': String(tab === id),
      onClick: () => select(id),
    }, t(`friends.tab.${id}`), id === 'pending' && pending ? h('span.badge', { text: String(pending) }) : null);
    tabsEl.replaceChildren(...TABS.map(tabBtn), h(`button.friend-tab.add${tab === 'add' ? '.on' : ''}`, {
      type: 'button',
      role: 'tab',
      title: t('friends.add'),
      'aria-label': t('friends.add'),
      'aria-selected': String(tab === 'add'),
      onClick: () => select('add'),
    }, icon('userPlus'), h('span.label', { text: t('friends.add') })));
  }

  function select(next) {
    tab = next;
    filter = '';
    filterInput.value = '';
    render();
  }

  function rows() {
    const all = store.friends || [];
    let list;
    if (tab === 'online') list = all.filter((f) => f.kind === FRIEND && f.status !== 'offline');
    else if (tab === 'all') list = all.filter((f) => f.kind === FRIEND);
    else if (tab === 'pending') list = all.filter((f) => f.kind === INCOMING || f.kind === OUTGOING);
    else list = all.filter((f) => f.kind === BLOCKED);
    if (filter) list = list.filter((f) => [friendName(f), f.user.username, f.user.global_name].some((s) => s && s.toLowerCase().includes(filter)));
    // Alphabetisch; bei „Ausstehend“ eingehende vor ausgehenden Anfragen
    const order = (f) => (f.kind === OUTGOING ? 1 : 0);
    return list.sort((a, b) => order(a) - order(b) || collator.compare(friendName(a), friendName(b)));
  }

  function subText(f) {
    if (f.kind === INCOMING) return t('friends.incoming');
    if (f.kind === OUTGOING) return t('friends.outgoing');
    if (f.kind === BLOCKED) return t('friends.blocked');
    return activityText(f.activity) || t(`presence.${f.status}`);
  }

  function iconBtn(name, label, onClick, cls = '') {
    return h(`button.icon-btn${cls ? '.' + cls : ''}`, { type: 'button', title: label, 'aria-label': label, onClick }, icon(name));
  }

  function row(f) {
    const name = friendName(f);
    const id = f.user.id;
    const main = h('button.friend-main', {
      type: 'button',
      onClick: (e) => (f.kind === FRIEND ? app.openDm(id) : showProfile(f, e.currentTarget)),
    },
      avatarWithStatus(f.user, name, f.kind === FRIEND ? f.status : null),
      h('span.friend-text', null,
        h('span.friend-name', null, h('b', { text: name }), h('small', { text: f.user.username })),
        h('small.friend-sub', { text: subText(f) })));
    const actions = h('div.friend-actions');
    if (f.kind === FRIEND) {
      actions.append(
        iconBtn('message', t('friends.message'), () => app.openDm(id)),
        iconBtn('dots', t('friends.more'), (e) => moreMenu(f, e.currentTarget)));
    } else if (f.kind === INCOMING) {
      actions.append(
        iconBtn('check', t('friends.accept'), () => act(f, 'accept'), 'ok'),
        iconBtn('x', t('friends.decline'), () => act(f, 'decline'), 'danger'));
    } else if (f.kind === OUTGOING) {
      actions.append(iconBtn('x', t('friends.cancel'), () => act(f, 'cancel'), 'danger'));
    } else {
      actions.append(h('button.btn.ghost.small', { type: 'button', text: t('friends.unblock'), onClick: () => act(f, 'unblock') }));
    }
    if (busy.has(id)) for (const b of actions.querySelectorAll('button')) b.disabled = true;
    return h('div.friend-row', { role: 'listitem', 'data-uid': id }, main, actions);
  }

  function showProfile(f, anchor) {
    openProfile({ user: f.user, anchor, onOpenDm: (uid) => app.openDm(uid) });
  }

  function moreMenu(f, anchor) {
    menu({
      anchor,
      items: [
        { icon: 'people', label: t('friends.profile'), action: () => showProfile(f, anchor) },
        { icon: 'pencil', label: t('friends.nickname'), action: () => friendNicknameDialog(f) },
        { icon: 'plus', label: t('group.newWith'), action: () => friendPicker({ preselect: [f.user.id] }) },
        { icon: 'x', label: t('friends.remove'), danger: true, action: () => act(f, 'remove') },
        { icon: 'slash', label: t('friends.block'), danger: true, action: () => blockUser(f.user) },
      ],
    });
  }

  async function act(f, what) {
    const id = f.user.id;
    if (busy.has(id)) return;
    if (what === 'remove' || what === 'unblock') {
      const ok = await confirmDialog({
        title: t(what === 'remove' ? 'friends.removeTitle' : 'friends.unblockTitle', { name: friendName(f) }),
        text: t(what === 'remove' ? 'friends.removeText' : 'friends.unblockText', { name: friendName(f) }),
        confirmLabel: t(what === 'remove' ? 'friends.remove' : 'friends.unblock'),
        danger: what === 'remove',
      });
      if (!ok) return;
    }
    busy.add(id);
    render();
    try {
      if (what === 'accept') await api.acceptFriend(id);
      else await api.removeFriend(id);
      // Das Gateway bestätigt gleich; bis dahin schon so anzeigen
      const entry = (store.friends || []).find((x) => x.user.id === id);
      if (entry && what === 'accept') entry.kind = FRIEND;
      else if (entry) store.friends = store.friends.filter((x) => x !== entry);
    } catch (err) {
      toast(errorText(err), 'error');
    } finally {
      busy.delete(id);
      update();
    }
  }

  function renderList() {
    const list = rows();
    const total = rowsCount();
    listHead.textContent = `${t(`friends.tab.${tab}`)} – ${filter ? `${list.length}/${total}` : total}`;
    if (!list.length) {
      listEl.replaceChildren(h('div.list-empty', { text: filter ? t('friends.noMatch') : t(`friends.empty.${tab}`) }));
      return;
    }
    listEl.replaceChildren(...list.map(row));
  }

  function rowsCount() {
    const saved = filter;
    filter = '';
    const n = rows().length;
    filter = saved;
    return n;
  }

  function renderAdd() {
    const input = h('input.field', {
      type: 'text',
      placeholder: t('friends.addPlaceholder'),
      'aria-label': t('friends.addTitle'),
      maxlength: 40,
      autocomplete: 'off',
      autocapitalize: 'none',
      spellcheck: 'false',
    });
    const submit = h('button.btn.primary', { type: 'submit', text: t('friends.send'), disabled: true });
    const result = h('p.friend-add-result', { role: 'status' });
    input.addEventListener('input', () => {
      submit.disabled = !input.value.trim();
      result.textContent = '';
      result.className = 'friend-add-result';
    });
    const form = h('form.friend-add-form', {
      onSubmit: async (e) => {
        e.preventDefault();
        const name = input.value.trim();
        if (!name || submit.disabled) return;
        submit.disabled = true;
        input.disabled = true;
        try {
          await api.addFriend(name);
          result.textContent = t('friends.sent', { name: name.replace(/^@/, '') });
          result.className = 'friend-add-result ok';
          input.value = '';
        } catch (err) {
          result.textContent = errorText(err);
          result.className = 'friend-add-result error';
        } finally {
          input.disabled = false;
          submit.disabled = !input.value.trim();
          input.focus();
        }
      },
    }, input, submit);
    body.replaceChildren(h('div.friend-add', null,
      h('h2', { text: t('friends.addTitle') }),
      h('p', { text: t('friends.addHint') }),
      form, result));
    if (!isTouch()) setTimeout(() => input.focus(), 0);
  }

  function render() {
    renderTabs();
    if (tab === 'add') {
      renderAdd();
      return;
    }
    if (body.firstChild !== filterInput) body.replaceChildren(filterInput, listHead, listEl);
    renderList();
  }

  /** Neue Daten (rf:friends): ohne das Formular „Freund hinzufügen“ zu stören. */
  function update() {
    if (el.hidden) return;
    if (tab === 'add') renderTabs();
    else render();
  }

  return {
    el,
    show(next) {
      if (next) tab = next;
      render();
    },
    update,
  };
}
