// „Kanäle & Rollen“: Fragen, mit denen sich Mitglieder Kanäle und Rollen aussuchen.

import { h, emojiUrl } from '../util.js';
import { formDialog, guard } from './form.js';
import { toast } from './overlay.js';
import { api } from '../api.js';
import { t } from '../i18n.js';

export async function onboardingDialog(guild) {
  const ids = { guild: guild.id };
  const data = await guard(() => api.request('onboarding', { ids }));
  if (!data) return null;
  const chosen = new Set(data.responses || []);
  const prompts = data.prompts || [];
  const fields = prompts.map((p) => h('fieldset.onboarding', { dataset: { id: p.id } },
    h('legend', null, p.title, p.required ? h('small', { text: ` · ${t('onboarding.required')}` }) : null),
    h('div.option-grid', null, p.options.map((o) => {
      const input = h('input', { type: p.single_select ? 'radio' : 'checkbox', name: `rf-prompt-${p.id}`, checked: chosen.has(o.id) });
      input.addEventListener('change', () => {
        if (p.single_select) for (const x of p.options) chosen.delete(x.id);
        if (input.checked) chosen.add(o.id);
        else chosen.delete(o.id);
      });
      const e = o.emoji || {};
      return h('label.option-card', null, input, e.id ? h('img', { src: emojiUrl(e.id, e.animated, 32), alt: '' }) : e.name ? h('span.option-emoji', { text: e.name }) : null,
        h('span', null, h('b', { text: o.title }), o.description ? h('small', { text: o.description }) : null));
    }))));
  return formDialog({
    title: `${t('onboarding.title')} – ${guild.name}`,
    intro: prompts.length ? t('onboarding.intro') : t('onboarding.none'),
    wide: true,
    fields,
    onSubmit: async () => {
      if (!prompts.length) return;
      const missing = prompts.find((p) => p.required && !p.options.some((o) => chosen.has(o.id)));
      if (missing) throw new Error(t('core.error.answerMissing'));
      const now = Date.now();
      await api.request('saveOnboarding', { ids, body: {
        onboarding_responses: prompts.flatMap((p) => p.options).map((o) => o.id).filter((id) => chosen.has(id)),
        onboarding_prompts_seen: Object.fromEntries(prompts.map((p) => [p.id, now])),
        onboarding_responses_seen: Object.fromEntries(prompts.flatMap((p) => p.options).map((o) => [o.id, now])),
      } });
      toast(t('onboarding.saved'));
    },
  });
}
