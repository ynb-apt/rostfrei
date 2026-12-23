// Erinnerungen an Nachrichten: Zeitpunkt wählen, ändern, erledigen.

import { api } from '../api.js';
import { h, formatClock, formatMessageTime, isSameDay, localValue } from '../util.js';
import { store } from '../store.js';
import { t, dateFormat, language, relativeFormat } from '../i18n.js';
import { menu, toast } from './overlay.js';
import { allowNotifications, field, formDialog, guard } from './form.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Wann an die Nachricht erinnert wird (ms seit 1970), `null`: nur gemerkt, `undefined`: gar nicht */
export const savedState = (id) => store.saved.messages[id];

/** „Heute um 15:20“, „Donnerstag um 09:00“, später mit Datum */
export function formatWhen(ms) {
  const date = new Date(ms);
  const now = new Date();
  if (date > now && !isSameDay(date, now) && date - now < 6 * DAY) {
    return dateFormat({ weekday: 'long', hour: '2-digit', minute: '2-digit' }).format(date);
  }
  return isSameDay(date, now) ? t('time.todayAt', { time: formatClock(date) }) : formatMessageTime(date);
}

/** Neun Uhr am übernächsten, nächsten … Tag */
const morning = (days) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(9, 0, 0, 0);
  return d;
};

/** „In 20 Minuten“, „Morgen“, „Nächste Woche“ */
const fromNow = (n, unit) => {
  const text = relativeFormat().format(n, unit);
  return text.charAt(0).toLocaleUpperCase(language()) + text.slice(1);
};

function choices() {
  const now = Date.now();
  const toMonday = (8 - new Date().getDay()) % 7 || 7;
  return [
    [fromNow(20, 'minute'), new Date(now + 20 * MINUTE)],
    [fromNow(1, 'hour'), new Date(now + HOUR)],
    [fromNow(3, 'hour'), new Date(now + 3 * HOUR)],
    [fromNow(1, 'day'), morning(1)],
    // Sonntags ist der nächste Montag schon „morgen“
    ...(toMonday > 1 ? [[fromNow(1, 'week'), morning(toMonday)]] : []),
  ];
}

const hint = (date) => (date - Date.now() < 12 * HOUR && isSameDay(date, new Date()) ? formatClock(date)
  : dateFormat({ weekday: 'short', hour: '2-digit', minute: '2-digit' }).format(date));

/** Menü mit Zeitpunkten; `m` braucht nur `id` und `channel_id`, wenn die Nachricht schon gemerkt ist. */
export function remindMenu(m, anchor) {
  menu({
    anchor,
    items: [
      ...choices().map(([label, date]) => ({ icon: 'clock', label, hint: hint(date), action: () => remind(m, date.getTime()) })),
      { icon: 'calendar', label: t('saved.custom'), action: () => remindDialog(m) },
      ...(savedState(m.id) ? [{ separator: true }, { icon: 'check', label: t('saved.done'), action: () => finishReminder(m) }] : []),
    ],
  });
}

function remindDialog(m) {
  const due = savedState(m.id);
  const start = due && due > Date.now() ? new Date(due) : new Date(Math.ceil((Date.now() + HOUR) / HOUR) * HOUR);
  const when = h('input.field', { type: 'datetime-local', required: true, value: localValue(start), min: localValue(new Date()) });
  formDialog({
    title: t('saved.customTitle'),
    fields: field(t('saved.when'), when),
    onSubmit: async () => {
      const at = new Date(when.value).getTime();
      if (!(at > Date.now())) throw new Error(t('core.saved.past'));
      await remind(m, at, true);
    },
  });
}

/** `raise`: Fehler weiterreichen, damit sie im Dialog stehen */
async function remind(m, at, raise = false) {
  if (store.platform === 'android' && !(await allowNotifications())) return;
  const save = () => api.saveMessage(m.channel_id, m.id, at, m).then(() => true);
  if (!(await (raise ? save() : guard(save)))) return;
  const text = t('saved.reminderSet', { time: formatWhen(at) });
  toast(store.platform === 'android' || store.settings.closeToTray ? text : `${text}\n${t('saved.mustRun')}`, 'info', 6000);
}

/** War die Nachricht schon vorher gemerkt, bleibt sie es; sonst verschwindet sie aus der Liste. */
export const finishReminder = (m) => guard(() => api.finishReminder(m.channel_id, m.id));

/** Merken oder nicht mehr merken */
export async function toggleSaved(m) {
  const was = savedState(m.id) !== undefined;
  const ok = await guard(() => (was ? api.unsaveMessage(m.channel_id, m.id) : api.saveMessage(m.channel_id, m.id, null, m)).then(() => true));
  if (ok) toast(t(was ? 'saved.removed' : 'saved.added'));
}
