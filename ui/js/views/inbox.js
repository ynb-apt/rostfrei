// Posteingang: Erwähnungen, ungelesene Kanäle und gemerkte Nachrichten.

import { api, errorText } from '../api.js';
import { h, avatarEl, compareIds, guildIconUrl, groupIconUrl, userAvatarUrl } from '../util.js';
import { icon, channelIcon } from '../icons.js';
import { store } from '../store.js';
import { t, tn } from '../i18n.js';
import { popover, toast } from './overlay.js';
import { renderPreview } from './messages.js';
import { guard } from './form.js';

let ctx = {};
let lastTab = 'mentions';
/** IDs gemerkter Nachrichten, sobald die Liste einmal geladen wurde */
const saved = new Set();

/** next: { jumpTo(id, channelId), openChannel(id), markRead(ziel, name) } */
export function initInbox(next) {
  ctx = next;
}

export const isSaved = (id) => saved.has(id);

export async function toggleSaved(m) {
  const ids = { channel: m.channel_id, message: m.id };
  const was = saved.has(m.id);
  const ok = await guard(() => api.request(was ? 'unsaveMessage' : 'saveMessage', { ids }).then(() => true));
  if (!ok) return;
  if (was) saved.delete(m.id);
  else saved.add(m.id);
  toast(t(was ? 'saved.removed' : 'saved.added'));
}

/** „kanal · Server“ über einer Nachricht aus einem anderen Kanal */
function place(channelId) {
  const c = store.channel(channelId);
  if (!c) return null;
  if (c.isDm) return c.name;
  const g = store.guild(c.guildId);
  return g ? `${c.name} · ${g.name}` : c.name;
}

const guildOf = (m) => {
  const c = store.channel(m.channel_id);
  return c && !c.isDm ? c.guildId : m.guild_id || null;
};

export function showInbox(anchor) {
  const { close, el, reposition } = popover({ anchor, label: t('inbox.title'), className: 'list-card.mentions-card', placement: 'vertical' });
  const list = h('div.panel-list', { 'aria-live': 'polite' });
  const bar = h('div.mentions-filters');
  const more = h('button.btn.block', { type: 'button', hidden: true, text: t('mentions.more') });
  const tabs = h('div.friend-tabs.inbox-tabs', { role: 'tablist' });
  let tab = lastTab;
  let seq = 0;

  const empty = (name, text) => h('div.panel-empty', null, icon(name), h('p', { text }));
  const wait = () => { list.replaceChildren(h('div.panel-empty', null, h('span.spinner'))); more.hidden = true; };
  const failed = (err, again) => {
    list.replaceChildren(h('div.panel-empty', null, h('p', { text: errorText(err) }),
      h('button.btn', { type: 'button', text: t('common.retry'), onClick: again })));
    reposition();
  };
  const jump = (m) => { close(); ctx.jumpTo(m.id, m.channel_id); };

  // --------------------------------------------------------- Erwähnungen
  function mentions() {
    const opts = { everyone: true, roles: true, guildId: null };
    let last = null;
    const toggle = (key, label) => {
      const b = h('button.chip.on', { type: 'button', 'aria-pressed': 'true', text: label });
      b.addEventListener('click', () => {
        opts[key] = !opts[key];
        b.classList.toggle('on', opts[key]);
        b.setAttribute('aria-pressed', String(opts[key]));
        load(true);
      });
      return b;
    };
    const scope = h('select.field.narrow', { 'aria-label': t('mentions.scope') },
      h('option', { value: '', text: t('mentions.allServers') }),
      store.guilds.map((g) => h('option', { value: g.id, text: g.name })));
    scope.addEventListener('change', () => { opts.guildId = scope.value || null; load(true); });
    bar.replaceChildren(toggle('everyone', t('mentions.everyone')), toggle('roles', t('mentions.roles')), scope);
    more.onclick = () => load(false);
    const none = () => { if (!list.children.length) list.append(empty('inbox', t('mentions.empty'))); };

    async function load(fresh) {
      const mine = ++seq;
      if (fresh) {
        last = null;
        wait();
      }
      more.disabled = true;
      let msgs;
      try {
        msgs = await api.getMentions(last, opts.guildId, opts.roles, opts.everyone);
      } catch (err) {
        if (mine === seq) failed(err, () => load(true));
        return;
      }
      if (mine !== seq || !el.isConnected) return;
      if (fresh) list.replaceChildren();
      for (const m of msgs) {
        const row = renderPreview(m, {
          guildId: guildOf(m), channelLabel: place(m.channel_id), onJump: jump,
          extra: h('button.icon-btn', {
            type: 'button', title: t('mentions.dismiss'), 'aria-label': t('mentions.dismiss'),
            onClick: async (e) => {
              e.currentTarget.disabled = true;
              if (await guard(() => api.deleteMention(m.id).then(() => true))) row.remove();
              none();
            },
          }, icon('check')),
        });
        list.append(row);
      }
      none();
      last = msgs.length ? msgs[msgs.length - 1].id : last;
      more.hidden = msgs.length < 25;
      more.disabled = false;
      reposition();
    }
    load(true);
  }

  // ----------------------------------------------------------- Ungelesen
  async function unread() {
    const mine = ++seq;
    bar.replaceChildren();
    wait();
    const rows = [];
    for (const dm of store.dms.filter((d) => (d.unread || d.mentions) && !d.request)) rows.push({ c: dm, guild: null });
    for (const g of store.guilds.filter((x) => (x.unread || x.mentions) && !x.unavailable)) {
      if (!store.channels.has(g.id)) {
        try {
          store.channels.set(g.id, await api.getChannels(g.id));
        } catch {
          continue;
        }
      }
      // Stummes zählt nur mit einer Erwähnung
      for (const c of store.channels.get(g.id)) if (c.kind !== 4 && (c.mentions || (c.unread && !c.muted && !g.muted))) rows.push({ c, guild: g });
    }
    if (mine !== seq || !el.isConnected) return;
    rows.sort((a, b) => (b.c.mentions || 0) - (a.c.mentions || 0) || compareIds(b.c.last_message_id || '0', a.c.last_message_id || '0'));
    if (!rows.length) {
      list.replaceChildren(empty('check', t('inbox.allRead')));
      reposition();
      return;
    }
    bar.replaceChildren(h('small.hint', { text: tn('inbox.unread', rows.length) }), h('button.btn.small.ghost', {
      type: 'button',
      onClick: async () => {
        for (const g of new Set(rows.map((r) => r.guild).filter(Boolean))) await guard(() => api.markRead({ guildId: g.id }));
        for (const r of rows.filter((x) => !x.guild)) await guard(() => api.markRead({ channelId: r.c.id }));
        toast(t('inbox.marked'));
        close();
      },
    }, icon('check'), t('inbox.markAll')));
    list.replaceChildren(...rows.map(({ c, guild }) => {
      const first = guild ? null : (c.recipients || [])[0];
      const pic = guild ? avatarEl(guildIconUrl(guild, 48), guild.name, guild.id, 'xs')
        : avatarEl(c.kind === 3 ? groupIconUrl(c, 48) : userAvatarUrl(first, 48), c.name, first && c.kind !== 3 ? first.id : c.id, 'xs');
      const row = h('div.inbox-row', null,
        h('button.inbox-open', { type: 'button', onClick: () => { close(); ctx.openChannel(c.id); } },
          pic, h('span.pick-name', null, h('span.inbox-name', null, guild ? channelIcon(c.kind) : null, c.name), guild ? h('small', { text: guild.name }) : null),
          c.mentions ? h('span.badge', { text: c.mentions > 99 ? '99+' : String(c.mentions) }) : null),
        h('button.icon-btn', { type: 'button', title: t('notify.markRead'), 'aria-label': t('notify.markRead'), onClick: async () => {
          if (!(await guard(() => api.markRead({ channelId: c.id }).then(() => true)))) return;
          row.remove();
          if (!list.children.length) list.append(empty('check', t('inbox.allRead')));
        } }, icon('check')));
      return row;
    }));
    reposition();
  }

  // ------------------------------------------------------------- Gemerkt
  async function savedList() {
    const mine = ++seq;
    bar.replaceChildren();
    wait();
    let res;
    try {
      res = await api.request('savedMessages');
    } catch (err) {
      if (mine === seq) failed(err, savedList);
      return;
    }
    if (mine !== seq || !el.isConnected) return;
    saved.clear();
    const rows = ((res && res.results) || []).filter((x) => x.save_data);
    for (const x of rows) saved.add(x.save_data.message_id);
    const none = () => { if (!list.children.length) list.append(empty('bookmark', t('saved.empty'))); };
    list.replaceChildren(...rows.map((x) => {
      const drop = h('button.icon-btn', { type: 'button', title: t('saved.remove'), 'aria-label': t('saved.remove'), onClick: async () => {
        await toggleSaved({ id: x.save_data.message_id, channel_id: x.save_data.channel_id });
        if (!saved.has(x.save_data.message_id)) row.remove();
        none();
      } }, icon('x'));
      const row = x.message ? renderPreview(x.message, { guildId: guildOf(x.message), channelLabel: place(x.message.channel_id), onJump: jump, extra: drop })
        : h('div.preview-msg', null, h('div.msg-body', null, h('p.hint', { text: t('messages.replyDeleted') })), h('div.pv-actions', null, drop));
      return row;
    }));
    none();
    reposition();
  }

  const pages = { mentions, unread, saved: savedList };
  function select(id) {
    tab = id;
    lastTab = id;
    more.hidden = true;
    tabs.replaceChildren(...Object.keys(pages).map((x) => h(`button.friend-tab${x === tab ? '.on' : ''}`, {
      type: 'button', role: 'tab', 'aria-selected': String(x === tab), text: t(`inbox.tab.${x}`), onClick: () => { if (x !== tab) select(x); },
    })));
    pages[id]();
  }

  el.append(
    h('div.panel-head', null, icon('inbox'), h('h3', { text: t('inbox.title') }),
      h('button.icon-btn', { type: 'button', title: t('common.close'), 'aria-label': t('common.close'), onClick: () => close() }, icon('x'))),
    tabs, bar, list, more);
  select(tab);
  return close;
}
