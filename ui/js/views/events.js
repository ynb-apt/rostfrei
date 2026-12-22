// Geplante Events eines Servers: ansehen, zusagen, erstellen, starten und beenden.

import { h, formatFull, copyText } from '../util.js';
import { icon, channelIcon } from '../icons.js';
import { modal, confirmDialog, menu, toast } from './overlay.js';
import { formDialog, field, textInput, selectInput, guard, imageField } from './form.js';
import { reportDialog } from './report.js';
import { store } from '../store.js';
import { api, errorText } from '../api.js';
import { t, tn, language } from '../i18n.js';

const STAGE = 1;
const VOICE = 2;
const ELSEWHERE = 3;
const PLANNED = 1;
const LIVE = 2;
const DONE = 3;
const CANCELLED = 4;
const HOUR = 3600_000;

const ask = (guild, name, { ids = {}, ...rest } = {}) => api.request(name, { ids: { guild: guild.id, ...ids }, ...rest });
const cover = (e) => (e.image ? `https://cdn.discordapp.com/guild-events/${e.id}/${e.image}.webp?size=600` : null);

export function eventsDialog(guild, openChannel = () => {}) {
  const list = h('div.event-list', null, h('div.panel-empty', null, h('span.spinner')));
  const can = guild.can || {};
  let mine = new Set();
  const dlg = modal({
    title: `${t('events.title')} – ${guild.name}`,
    wide: true,
    body: h('div', null, can.events ? h('div.page-head', null, h('span'), h('button.btn.primary.small', { type: 'button', onClick: () => editDialog(guild, null, load) }, icon('plus'), t('events.create'))) : null, list),
  });

  async function load() {
    try {
      const [events, joined] = await Promise.all([ask(guild, 'events', { query: { with_user_count: true } }), ask(guild, 'myEvents', { query: { guild_ids: guild.id } }).catch(() => [])]);
      mine = new Set(joined.map((x) => x.guild_scheduled_event_id));
      events.sort((a, b) => (b.status === LIVE) - (a.status === LIVE) || Date.parse(a.scheduled_start_time) - Date.parse(b.scheduled_start_time));
      list.replaceChildren(...(events.length ? events.map(card) : [h('div.list-empty', { text: t('events.none') })]));
    } catch (err) {
      list.replaceChildren(h('div.list-empty.error', { text: errorText(err) }));
    }
  }

  function card(e) {
    const live = e.status === LIVE;
    const channel = e.channel_id && (store.channels.get(guild.id) || []).find((c) => c.id === e.channel_id);
    const place = channel ? [channelIcon(channel.kind), channel.name] : [icon('globe'), (e.entity_metadata || {}).location || t('common.unknown')];
    let count = e.user_count || 0;
    let going = mine.has(e.id);
    const people = h('small');
    const button = h('button.btn.small', { type: 'button', onClick: async () => {
      const next = !going;
      if (!(await guard(() => ask(guild, next ? 'joinEvent' : 'leaveEvent', { ids: { event: e.id } }).then(() => true)))) return;
      going = next;
      count += next ? 1 : -1;
      draw();
    } });
    function draw() {
      people.textContent = tn('events.interested', Math.max(0, count));
      button.classList.toggle('primary', going);
      button.setAttribute('aria-pressed', String(going));
      button.replaceChildren(icon(going ? 'check' : 'bell'), t('events.interest'));
    }
    draw();
    const image = cover(e);
    return h(`article.event-card${live ? '.live' : ''}`, { dataset: { id: e.id } },
      image ? h('img.event-cover', { src: image, alt: '', loading: 'lazy' }) : null,
      h('div.event-when', null, icon('calendar'), h('span', { text: live ? t('events.live') : formatFull(new Date(e.scheduled_start_time)) }), e.recurrence_rule ? h('small', { text: t('events.repeats') }) : null, people),
      h('h3', { text: e.name }),
      e.description ? h('p', { text: e.description }) : null,
      h('div.event-foot', null, h('span.event-place', null, place), h('div.inline', null,
        live && channel ? h('button.btn.primary.small', { type: 'button', text: t('voice.join'), onClick: () => { dlg.close(); openChannel(channel.id); } }) : button,
        h('button.icon-btn', { type: 'button', title: t('chat.moreActions'), 'aria-label': `${t('chat.moreActions')}: ${e.name}`, onClick: (ev) => actions(e, ev.currentTarget) }, icon('dots')))));
  }

  function actions(e, anchor) {
    const mayEdit = can.events && (!e.creator_id || !store.me || e.creator_id === store.me.id || can.manage_events);
    const setStatus = async (status, title, text) => {
      if (text && !(await confirmDialog({ title, text, confirmLabel: title, danger: true }))) return;
      if (await guard(() => ask(guild, 'updateEvent', { ids: { event: e.id }, body: { status } }).then(() => true))) load();
    };
    menu({ anchor, items: [
      { icon: 'copy', label: t('common.copyLink'), action: async () => { if (await copyText(`https://discord.com/events/${guild.id}/${e.id}`)) toast(t('chat.linkCopied')); } },
      mayEdit && e.status === PLANNED ? { icon: 'play', label: t('events.start'), action: () => setStatus(LIVE) } : null,
      mayEdit ? { icon: 'pencil', label: t('chat.edit'), action: () => editDialog(guild, e, load) } : null,
      mayEdit && e.status === LIVE ? { icon: 'x', label: t('events.end'), danger: true, action: () => setStatus(DONE, t('events.end'), t('events.endText', { name: e.name })) } : null,
      { icon: 'flag', label: t('report.event'), action: () => reportDialog({ kind: 'Event', title: t('report.event'), ids: { guild_id: guild.id, guild_scheduled_event_id: e.id } }) },
      mayEdit && e.status === PLANNED ? { icon: 'trash', label: t('events.cancel'), danger: true, action: () => setStatus(CANCELLED, t('events.cancel'), t('events.endText', { name: e.name })) } : null,
    ] });
  }

  load();
  return dlg;
}

// ------------------------------------------------------ Anlegen, bearbeiten

/** Zeitpunkt für <input type="datetime-local"> (Ortszeit, ohne Sekunden) */
const localValue = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

/** Wiederholungen, die Discord zum Startzeitpunkt erlaubt (Wochentage nach UTC, Montag = 0). */
function repeats(start) {
  const day = (start.getUTCDay() + 6) % 7;
  const n = Math.ceil(start.getUTCDate() / 7);
  const name = new Intl.DateTimeFormat(language(), { weekday: 'long' }).format(start);
  const date = new Intl.DateTimeFormat(language(), { day: 'numeric', month: 'long' }).format(start);
  return [
    ['', t('events.once'), null],
    ['week', t('events.weekly', { day: name }), { frequency: 2, interval: 1, by_weekday: [day] }],
    ['two', t('events.biweekly', { day: name }), { frequency: 2, interval: 2, by_weekday: [day] }],
    ['month', t('events.monthly', { day: name, n }), { frequency: 1, interval: 1, by_n_weekday: [{ n, day }] }],
    ['year', t('events.yearly', { date }), { frequency: 0, interval: 1, by_month: [start.getUTCMonth() + 1], by_month_day: [start.getUTCDate()] }],
    ...(day < 5 ? [['days', t('events.weekdays'), { frequency: 3, interval: 1, by_weekday: [0, 1, 2, 3, 4] }]] : []),
  ];
}

const repeatKey = (r) => (!r ? '' : r.frequency === 3 ? 'days' : r.frequency === 1 ? 'month' : r.frequency === 0 ? 'year' : r.interval === 2 ? 'two' : 'week');

function editDialog(guild, e, done) {
  const channels = store.channels.get(guild.id) || [];
  const places = [
    ...channels.filter((c) => c.kind === 2 || c.kind === 13).map((c) => [c.id, c.name]),
    ['', t('events.elsewhere')],
  ];
  const next = new Date(Math.ceil((Date.now() + HOUR) / HOUR) * HOUR);
  const begin = e ? new Date(e.scheduled_start_time) : next;
  const name = textInput(e && e.name, { max: 100 });
  const place = selectInput(places, e ? e.channel_id || '' : places[0][0]);
  const location = textInput(e && (e.entity_metadata || {}).location, { max: 100 });
  const start = h('input.field', { type: 'datetime-local', required: true, value: localValue(begin) });
  const end = h('input.field', { type: 'datetime-local', value: e && e.scheduled_end_time ? localValue(new Date(e.scheduled_end_time)) : localValue(new Date(begin.getTime() + 2 * HOUR)) });
  const repeat = h('select.field');
  const fillRepeat = (value) => {
    const d = new Date(start.value);
    repeat.replaceChildren(...repeats(Number.isNaN(d.getTime()) ? next : d).map(([v, text]) => h('option', { value: v, text, selected: v === value })));
  };
  fillRepeat(repeatKey(e && e.recurrence_rule));
  start.addEventListener('change', () => fillRepeat(repeat.value));
  const text = h('textarea.field', { rows: '3', maxlength: '1000' });
  text.value = (e && e.description) || '';
  const image = imageField({ url: e && cover(e), name: '', seed: 'event', wide: true, options: { width: 800, height: 320 } });
  const locationRow = field(t('events.location'), location);
  const endRow = field(t('events.endsAt'), end);
  const follow = () => { locationRow.hidden = endRow.hidden = !!place.value; };
  place.addEventListener('change', follow);
  follow();
  const running = e && e.status === LIVE;
  return formDialog({
    title: e ? t('events.edit') : t('events.create'),
    wide: true,
    fields: [field(t('channel.name'), name), field(t('events.place'), place), locationRow,
      running ? null : field(t('events.startsAt'), start), endRow, running ? null : field(t('events.repeat'), repeat),
      field(t('form.description'), text), h('div.form-label', null, h('span', { text: t('events.cover') }), image.el)],
    submitLabel: e ? t('common.save') : t('channel.createButton'),
    onSubmit: async () => {
      const from = new Date(start.value);
      const to = new Date(end.value);
      const channel = channels.find((c) => c.id === place.value);
      if (Number.isNaN(from.getTime()) || (!running && from.getTime() < Date.now())) throw new Error(t('events.badStart'));
      if (!channel && !(to > from)) throw new Error(t('events.badEnd'));
      if (!channel && !location.value.trim()) throw new Error(t('events.needLocation'));
      const rule = repeats(from).find(([v]) => v === repeat.value)[2];
      const picture = image.value();
      const body = {
        name: name.value, description: text.value, privacy_level: 2,
        entity_type: !channel ? ELSEWHERE : channel.kind === 13 ? STAGE : VOICE,
        channel_id: channel ? channel.id : null, entity_metadata: channel ? null : { location: location.value.trim() },
        ...(running ? {} : { scheduled_start_time: from.toISOString(), recurrence_rule: rule ? { start: from.toISOString(), ...rule } : null }),
        scheduled_end_time: channel ? null : to.toISOString(),
        ...(picture === undefined ? {} : { image: picture }),
      };
      if (e) await ask(guild, 'updateEvent', { ids: { event: e.id }, body });
      else await ask(guild, 'createEvent', { body });
      done();
    },
  });
}
