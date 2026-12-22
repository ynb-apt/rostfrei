// Eigenen Server anlegen, auf Wunsch nach einer Vorlage.

import { h } from '../util.js';
import { formDialog, field, textInput, imageField } from './form.js';
import { toast } from './overlay.js';
import { store } from '../store.js';
import { api } from '../api.js';
import { t } from '../i18n.js';

export function createServerDialog() {
  const me = store.me || {};
  const name = textInput(t('newserver.defaultName', { name: me.global_name || me.username || '' }), { max: 100 });
  const picture = imageField({ url: null, name: '+', seed: me.id });
  const template = textInput('', { max: 100, placeholder: 'https://discord.new/…' });
  return formDialog({
    title: t('newserver.title'),
    fields: [picture.el, field(t('server.name'), name), field(t('newserver.template'), template)],
    submitLabel: t('folder.create'),
    onSubmit: async () => {
      const code = template.value.trim().replace(/[?#].*$/, '').replace(/^.*\//, '');
      await api.request('createGuild', { body: {
        name: name.value, ...(picture.value() ? { icon: picture.value() } : {}), ...(code ? { guild_template_code: code } : {}),
      } });
      toast(t('newserver.created'));
    },
  });
}

/** Zeile im Beitreten-Dialog, die zum Anlegen führt. */
export const createServerLink = (close) => h('button.btn.ghost.block', { type: 'button', text: t('newserver.title'), onClick: () => { close(); createServerDialog(); } });
