// Ankündigungskanal folgen: Neue Beiträge erscheinen in einem eigenen Kanal.

import { api } from '../api.js';
import { store } from '../store.js';
import { icon } from '../icons.js';
import { t } from '../i18n.js';
import { toast } from './overlay.js';
import { guard } from './form.js';
import { pickOne } from './pickers.js';

/** Zielkanal wählen (nötig: das Recht, Webhooks zu verwalten) und folgen. */
export async function followDialog(channel) {
  const targets = [];
  for (const g of store.guilds) {
    if (g.unavailable || !(g.can || {}).webhooks) continue;
    if (!store.channels.has(g.id)) {
      const list = await guard(() => api.getChannels(g.id));
      if (!list) continue;
      store.channels.set(g.id, list);
    }
    for (const c of store.channels.get(g.id)) if (c.kind === 0) targets.push({ id: c.id, name: c.name, detail: g.name, mark: () => icon('hash') });
  }
  if (!targets.length) {
    toast(t('announce.noTarget'), 'error');
    return;
  }
  const target = await pickOne({ title: t('announce.followTitle', { name: channel.name }), placeholder: t('announce.pick'), items: targets });
  if (!target) return;
  await guard(() => api.request('followChannel', { ids: { channel: channel.id }, body: { webhook_channel_id: target.id } }), t('announce.followed', { name: target.name }));
}
