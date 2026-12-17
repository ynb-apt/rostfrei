// Einstellungen: Darstellung, Privatsphäre, Benachrichtigungen, Konto.

import { h, avatarEl, userAvatarUrl } from '../util.js';
import { icon } from '../icons.js';
import { modal, toast } from './overlay.js';
import { store } from '../store.js';
import { api } from '../api.js';

const ACCENTS = ['#e8590c', '#e03131', '#d6336c', '#ae3ec9', '#7048e8', '#4263eb', '#1c7ed6', '#1098ad', '#0ca678', '#37b24d', '#f59f00'];
const THEMES = [['dark', 'Dunkel'], ['light', 'Hell'], ['amoled', 'AMOLED']];
const PLATFORMS = { linux: 'Linux', windows: 'Windows', android: 'Android', macos: 'macOS' };

/**
 * onChange(neueEinstellungen) wird bei jeder Änderung aufgerufen;
 * onLogout() beim Klick auf „Abmelden“.
 */
export function openSettings({ onChange, onLogout }) {
  const get = (key) => store.settings[key];
  const set = (key, value) => onChange({ ...store.settings, [key]: value });

  function row(title, desc, control) {
    return h('div.setting', null,
      h('div.label', null, h('b', { text: title }), desc ? h('small', { text: desc }) : null),
      control);
  }

  function toggle(key, title, desc, beforeEnable) {
    const input = h('input', {
      type: 'checkbox',
      checked: !!get(key),
      onChange: async () => {
        const value = input.checked;
        if (value && beforeEnable && !(await beforeEnable())) {
          input.checked = false;
          return;
        }
        set(key, value);
      },
    });
    return h('label.setting', null,
      h('div.label', null, h('b', { text: title }), desc ? h('small', { text: desc }) : null),
      h('span.switch', null, input, h('span')));
  }

  // Farbschema
  const themeSeg = h('div.segmented', { role: 'radiogroup', 'aria-label': 'Farbschema' });
  const renderThemes = () => themeSeg.replaceChildren(...THEMES.map(([value, label]) => {
    const on = get('theme') === value;
    return h(`button${on ? '.on' : ''}`, {
      type: 'button', role: 'radio', 'aria-checked': String(on), text: label,
      onClick: () => { set('theme', value); renderThemes(); },
    });
  }));
  renderThemes();

  // Akzentfarbe
  const swatches = h('div.swatches');
  const custom = h('input', {
    type: 'color',
    value: get('accent'),
    title: 'Eigene Farbe wählen',
    'aria-label': 'Eigene Akzentfarbe',
    onInput: () => { set('accent', custom.value); renderSwatches(); },
  });
  const renderSwatches = () => swatches.replaceChildren(...ACCENTS.map((color) => {
    const on = String(get('accent')).toLowerCase() === color;
    return h(`button.swatch${on ? '.on' : ''}`, {
      type: 'button', title: color, 'aria-label': `Akzentfarbe ${color}`, 'aria-pressed': String(on),
      style: { background: color },
      onClick: () => { set('accent', color); custom.value = color; renderSwatches(); },
    });
  }), custom);
  renderSwatches();

  // Schriftgröße
  const scaleValue = h('span.value', { text: `${Math.round(get('fontScale') * 100)} %` });
  const scale = h('input', {
    type: 'range', min: '0.85', max: '1.3', step: '0.05', value: String(get('fontScale')), 'aria-label': 'Schriftgröße',
    onInput: () => {
      const v = Number(scale.value);
      scaleValue.textContent = `${Math.round(v * 100)} %`;
      set('fontScale', v);
    },
  });

  const askNotifications = async () => {
    try {
      const result = await api.requestNotificationPermission();
      if (String(result).startsWith('denied')) {
        toast('Das System hat Benachrichtigungen für Rostfrei abgelehnt. Du kannst sie in den Systemeinstellungen erlauben.', 'error', 6000);
        return false;
      }
    } catch {
      /* Desktop ohne Rückfrage */
    }
    return true;
  };

  const me = store.me;
  const myName = me ? (me.global_name || me.username) : 'Nicht verbunden';

  const body = h('div', null,
    group('Darstellung',
      row('Farbschema', null, themeSeg),
      row('Akzentfarbe', null, swatches),
      row('Schriftgröße', null, h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, scale, scaleValue)),
      toggle('compact', 'Kompakte Nachrichten', 'Kleinere Avatare und weniger Abstand.'),
    ),
    group('Privatsphäre',
      toggle('sendTyping', 'Tippen anzeigen', 'Andere sehen, wenn du gerade schreibst. Standardmäßig aus.'),
      toggle('startInvisible', 'Unsichtbar sein', 'Für andere offline erscheinen, während du Rostfrei nutzt.'),
      toggle('loadMedia', 'Medien automatisch laden', 'Bilder, Avatare und Emojis von Discords Servern laden. Aus: Bilder erst nach Antippen.'),
      toggle('showEmbeds', 'Link-Vorschauen anzeigen', 'Vorschauen, die Discord zu Links erzeugt.'),
      toggle('confirmLinks', 'Vor verschleierten Links warnen', 'Nachfragen, wenn der Linktext nicht dem Ziel entspricht.'),
    ),
    group('Benachrichtigungen',
      toggle('notifications', 'Benachrichtigungen', store.platform === 'android'
        ? 'Bei Erwähnungen und Direktnachrichten. Funktioniert nur, solange Rostfrei geöffnet ist (kein Google-Push).'
        : 'Bei Erwähnungen und Direktnachrichten, wenn Rostfrei nicht im Vordergrund ist.', askNotifications),
      toggle('notificationContent', 'Nachrichtentext anzeigen', 'Aus: Die Benachrichtigung verrät nur, von wem sie kommt.'),
    ),
    group('Konto',
      h('div.setting', null,
        avatarEl(me ? userAvatarUrl(me, 64) : null, myName, me ? me.id : 'x'),
        h('div.label', null, h('b', { text: myName }), me ? h('small', { text: `@${me.username}` }) : null),
        h('button.btn.danger', { type: 'button', onClick: () => onLogout() }, icon('logout'), 'Abmelden')),
    ),
    group('Über',
      h('div.about', null,
        h('p', null, h('b', { text: `Rostfrei ${store.version}` }), ` · ${PLATFORMS[store.platform] || store.platform}`),
        h('p', { text: 'Keine Telemetrie, keine Tracker, keine Google-Dienste. Rostfrei spricht nur mit Discord selbst; Bilder kommen ausschließlich von Discords eigenen Servern. Dein Token bleibt auf diesem Gerät.' }),
        h('p', { text: 'Inoffizieller Client, nicht mit Discord Inc. verbunden. Discords Nutzungsbedingungen erlauben keine Drittanbieter-Clients.' }))),
  );

  return modal({ title: 'Einstellungen', wide: true, body });
}

function group(title, ...children) {
  return h('section.settings-group', null, h('h3', { text: title }), h('div', null, children));
}
