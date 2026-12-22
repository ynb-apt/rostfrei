// Melden: führt durch Discords eigenes Meldeformular (Fragen und Antworten
// liefert Discord) und schickt die Meldung ab.

import { api, errorText } from '../api.js';
import { h } from '../util.js';
import { icon } from '../icons.js';
import { language, t } from '../i18n.js';
import { modal } from './overlay.js';
import { renderPreview } from './messages.js';

/**
 * kind: 'Message' | 'User' | 'Guild' | 'Event'
 * ids: Felder der Meldung (channel_id, message_id, reported_user_id, guild_id, guild_scheduled_event_id)
 * preview: Nachricht zum Anzeigen; onBlock(): Person blockieren (am Ende angeboten)
 */
export async function reportDialog({ kind, title, ids, preview = null, onBlock = null }) {
  const body = h('div.report', null, h('div.panel-empty', null, h('span.spinner')));
  const foot = h('div.report-foot');
  const dlg = modal({ title, body, footer: () => foot });
  let menuData;
  try {
    menuData = await api.request(`reportMenu${kind}`);
  } catch (err) {
    body.replaceChildren(h('p.form-error', { text: errorText(err) }));
    return;
  }
  if (!dlg.card.isConnected) return;
  const nodes = (menuData && menuData.nodes) || {};
  /** Weg durch das Formular: { id, label } – label ist die gewählte Antwort davor */
  const path = [];
  const answers = {};

  const button = (label, cls, onClick) => h(`button.btn.${cls}`, { type: 'button', text: label, onClick });

  function element(e) {
    const d = e.data || {};
    switch (e.type) {
      case 'breadcrumbs':
        return h('ol.report-path', null, path.slice(1).map((p) => h('li', { text: p.label })));
      case 'message_preview':
        return preview ? h('div.forward-preview', null, renderPreview(preview, { guildId: ids.guild_id || null })) : null;
      case 'text':
        return h('div.report-text', null, d.header ? h('b', { text: d.header }) : null, d.body ? h('p', { text: d.body }) : null);
      case 'text_line_resource':
        return h('div.report-text', null, h('b', { text: d.title || '' }), h('p', { text: [d.body, d.sms].filter(Boolean).join(' ') }));
      case 'external_link':
        return /^https:\/\//.test(d.url || '') ? h('p.report-text', null, h('a', { href: d.url, text: d.link_text || d.url }), d.link_description ? h('small.hint', { text: d.link_description }) : null) : null;
      case 'checkbox': {
        const chosen = new Set(answers[e.name] || []);
        return h('div.report-options', null, (Array.isArray(d) ? d : []).map(([name, label, description]) => {
          const input = h('input', { type: 'checkbox', checked: chosen.has(name) });
          input.addEventListener('change', () => {
            if (input.checked) chosen.add(name);
            else chosen.delete(name);
            answers[e.name] = [...chosen];
            refresh();
          });
          return h('label.check-row', null, input, h('span', null, label || name, description ? h('small.hint', { text: description }) : null));
        }));
      }
      case 'dropdown': {
        const select = h('select.field', null, h('option', { value: '', text: '–' }), (d.options || []).map((o) => h('option', { value: o.value, text: o.label })));
        select.value = answers[e.name] || '';
        select.addEventListener('change', () => { answers[e.name] = select.value; });
        return h('label.form-label', null, h('span', { text: d.title || '' }), select);
      }
      case 'free_text': {
        const area = h('textarea.field', { rows: String(Math.min(8, d.rows || 3)), maxlength: String(d.character_limit || 1000), placeholder: d.placeholder || '' });
        area.value = answers[e.name] || '';
        area.addEventListener('input', () => { answers[e.name] = area.value; });
        return h('label.form-label', null, h('span', { text: d.title || '' }), d.subtitle ? h('small.hint', { text: d.subtitle }) : null, area);
      }
      case 'block_users':
        return onBlock ? h('div.report-more', null, h('button.btn', { type: 'button', onClick: (ev) => { ev.currentTarget.disabled = true; onBlock(); } }, icon('gavel'), t('friends.block'))) : null;
      default:
        return null; // Vorschauen und Angebote, die Rostfrei nicht braucht
    }
  }

  let refresh = () => {};

  function show(id, label = null) {
    const node = nodes[id];
    if (!node) {
      finished(false, t('error.unknown'));
      return;
    }
    path.push({ id: Number(id), label });
    render(node);
    if (node.is_auto_submit) submit();
  }

  function render(node) {
    const next = node.button || null;
    body.replaceChildren(...[
      h('h3', { text: node.header || '' }),
      node.subheader ? h('p', { text: node.subheader }) : null,
      node.info ? h('p.hint', { text: node.info }) : null,
      ...(node.elements || []).map(element),
      (node.children || []).length ? h('div.report-children', null, node.children.map(([name, target]) => h('button.report-child', {
        type: 'button', onClick: () => show(target, name),
      }, h('span', { text: name }), icon('chevron')))) : null,
    ].filter(Boolean));
    const back = path.length > 1 ? button(t('common.back'), 'ghost', () => { path.pop(); render(nodes[path[path.length - 1].id]); }) : null;
    const forward = next && next.type === 'submit' ? button(t('report.send'), 'danger', submit)
      : next && next.type === 'next' ? button(t('report.next'), 'primary', () => show(next.target))
        : next && next.type === 'done' ? button(t('common.close'), 'primary', () => dlg.close())
          : next && next.type === 'cancel' ? button(t('common.cancel'), 'ghost', () => dlg.close()) : null;
    foot.replaceChildren(...[back, forward].filter(Boolean));
    refresh = () => {
      if (!forward || !node.is_multi_select_required) return;
      forward.disabled = !(node.elements || []).some((e) => e.type === 'checkbox' && (answers[e.name] || []).length);
    };
    refresh();
    body.parentElement.scrollTop = 0;
  }

  function finished(ok, error = null) {
    const node = nodes[ok ? menuData.success_node_id : menuData.fail_node_id];
    path.length = 0;
    body.replaceChildren(...[
      h('h3', { text: (node && node.header) || t(ok ? 'report.done' : 'report.failed') }),
      error ? h('p.form-error', { text: error }) : node && node.subheader ? h('p', { text: node.subheader }) : null,
      ...(ok && node ? (node.elements || []).map(element) : []),
    ].filter(Boolean));
    foot.replaceChildren(button(t('common.close'), 'primary', () => dlg.close()));
  }

  async function submit() {
    for (const b of foot.querySelectorAll('button')) b.disabled = true;
    const sent = new Set();
    for (const p of path) for (const e of nodes[p.id].elements || []) if (e.should_submit_data !== false && answers[e.name] != null) sent.add(e.name);
    try {
      await api.request(`report${kind}`, { body: {
        version: menuData.version, variant: menuData.variant, name: menuData.name, language: menuData.language || language().split('-')[0],
        breadcrumbs: path.map((p) => p.id), elements: Object.fromEntries([...sent].map((n) => [n, answers[n]])), ...ids,
      } });
      finished(true);
    } catch (err) {
      finished(false, errorText(err));
    }
  }

  show(menuData.root_node_id);
}
