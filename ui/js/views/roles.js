// Servereinstellungen: Rollen ordnen, anlegen, bearbeiten und vergeben.

import { h, colorHex } from '../util.js';
import { icon } from '../icons.js';
import { confirmDialog } from './overlay.js';
import { field, textInput, guard } from './form.js';
import { group, switchRow, savePage, backHead, diffOf, changed } from './pages.js';
import { pickMember, roleDot, memberItem } from './pickers.js';
import { rolePermissions, has, ADMINISTRATOR } from './permissions.js';
import { api, errorText } from '../api.js';
import { on } from '../store.js';
import { t, tn } from '../i18n.js';

const COLORS = [0x1abc9c, 0x2ecc71, 0x3498db, 0x9b59b6, 0xe91e63, 0xf1c40f, 0xe67e22, 0xe74c3c, 0x95a5a6, 0x607d8b];

export function rolesPage(ctx, admin) {
  const { guild, view } = admin;
  const everyone = () => view.roles.find((r) => r.id === guild.id);
  const editable = (r) => view.owner || r.position < view.top;
  const list = h('div.admin-list');
  let counts = {};
  let timer = null;

  function draw() {
    const roles = view.roles.filter((r) => r.id !== guild.id);
    list.replaceChildren(...roles.map((r, i) => {
      const can = editable(r);
      const step = (to, name, label) => h('button.icon-btn', {
        type: 'button', title: label, 'aria-label': `${label}: ${r.name}`,
        disabled: !can || !roles[to] || !editable(roles[to]), onClick: () => move(r, to),
      }, icon(name));
      return h('div.admin-row', { dataset: { id: r.id } },
        h('button.row-main', { type: 'button', onClick: () => ctx.show((c) => rolePage(c, admin, r)) },
          roleDot(r), h('span.row-name', { text: r.name }),
          can ? null : icon('lock'),
          h('small', { text: r.id in counts ? tn('invite.members', counts[r.id]) : '' })),
        step(i - 1, 'up', t('folder.moveUp')), step(i + 1, 'down', t('folder.moveDown')));
    }));
    if (!roles.length) list.append(h('div.list-empty', { text: t('mod.noRoles') }));
  }

  function move(role, to) {
    const roles = view.roles.filter((r) => r.id !== guild.id);
    roles.splice(roles.indexOf(role), 1);
    roles.splice(to, 0, role);
    view.roles = [...roles, everyone()].filter(Boolean);
    draw();
    list.querySelector(`[data-id="${role.id}"] .row-main`)?.focus();
    // Mehrere Schritte hintereinander ergeben eine Anfrage
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const body = roles.map((r, i) => ({ r, position: roles.length - i })).filter(({ r, position }) => r.position !== position && editable(r));
      if (!body.length) return;
      const ok = await guard(() => admin.ask('orderRoles', { body: body.map(({ r, position }) => ({ id: r.id, position })) }));
      if (ok === undefined) await admin.load();
      else for (const { r, position } of body) r.position = position;
      draw();
    }, 700);
  }

  draw();
  admin.ask('roleCounts').then((c) => { counts = c || {}; draw(); }).catch(() => {});
  return h('div', null,
    h('div.page-head', null, h('p.hint', { text: t('role.orderHint') }),
      h('button.btn.primary.small', {
        type: 'button',
        onClick: async (e) => {
          e.currentTarget.disabled = true;
          const made = await guard(() => admin.ask('createRole', { body: { name: t('role.newName'), permissions: '0' } }));
          e.target.disabled = false;
          if (!made) return;
          const role = admin.putRole(made);
          ctx.show((c) => rolePage(c, admin, role));
        },
      }, icon('plus'), t('role.create'))),
    list,
    everyone() ? h('button.admin-row.row-main.solo', { type: 'button', onClick: () => ctx.show((c) => rolePage(c, admin, everyone())) },
      icon('people'), h('span.row-name', null, '@everyone', h('small', { text: t('role.everyoneHint') }))) : null);
}

function rolePage(ctx, admin, role) {
  const { guild, view } = admin;
  const isEveryone = role.id === guild.id;
  const locked = !view.owner && role.position >= view.top && !isEveryone;
  const mine = BigInt(view.permissions);
  const back = () => ctx.go('roles');
  const perms = rolePermissions(BigInt(role.permissions), mine, locked);

  const name = textInput(role.name, { max: 100 });
  name.disabled = locked;
  let color = role.color;
  const swatches = h('div.swatches', { role: 'group', 'aria-label': t('folder.color') });
  function drawColors() {
    const custom = h('input', { type: 'color', value: colorHex(color || 0x99aab5), title: t('common.change'), 'aria-label': t('common.change'), disabled: locked });
    custom.addEventListener('change', () => pick(Number.parseInt(custom.value.slice(1), 16)));
    swatches.replaceChildren(...[0, ...COLORS].map((c) => h(`button.swatch${c === color ? '.on' : ''}${c ? '' : '.none'}`, {
      type: 'button', disabled: locked, 'aria-pressed': String(c === color), 'aria-label': c ? colorHex(c) : t('folder.noColor'),
      style: c ? { background: colorHex(c) } : null, onClick: () => pick(c),
    })), custom);
  }
  function pick(c) {
    color = c;
    drawColors();
    changed(swatches);
  }
  drawColors();
  const hoist = switchRow(t('role.hoist'), null, role.hoist, null, locked);
  const mention = switchRow(t('role.mentionable'), null, role.mentionable, null, locked);

  // Symbol neben dem Namen (Emoji): nur, wenn der Server es freigeschaltet hat
  const symbol = view.features.includes('ROLE_ICONS') && !isEveryone ? textInput(role.unicode_emoji, { max: 32, placeholder: '🛠️' }) : null;
  if (symbol) symbol.disabled = locked;

  const changes = () => {
    const c = diffOf([
      ['permissions', perms.value().toString(), role.permissions],
      ...(isEveryone ? [] : [
        ['name', name.value.trim(), role.name],
        ['color', color, role.color],
        ['hoist', hoist.input.checked, role.hoist],
        ['mentionable', mention.input.checked, role.mentionable],
        ['unicode_emoji', symbol ? symbol.value.trim() || null : undefined, role.unicode_emoji],
      ]),
    ]);
    return c;
  };

  const page = savePage(ctx, {
    changes,
    content: [
      locked ? h('p.hint', { text: t('role.locked') }) : null,
      isEveryone ? null : [field(t('channel.name'), name), h('div.form-label', null, h('span', { text: t('folder.color') }), swatches),
        symbol ? field(t('form.emoji'), symbol) : null, h('div', null, hoist.row, mention.row)],
      group(t('role.permissions'), perms.el),
    ],
    save: async (body) => {
      if (body.permissions && has(BigInt(body.permissions), ADMINISTRATOR) && !has(BigInt(role.permissions), ADMINISTRATOR)
        && !(await confirmDialog({ title: t('perm.administrator'), text: t('perm.administratorHint'), confirmLabel: t('common.save'), danger: true }))) return false;
      role = admin.putRole(await admin.ask('updateRole', { ids: { role: role.id }, body }));
      return true;
    },
    after: () => ctx.show((c) => rolePage(c, admin, role)),
  });
  return h('div', null, backHead(ctx, isEveryone ? '@everyone' : role.name, back),
    isEveryone || role.managed ? null : membersBox(admin, role, locked),
    page,
    isEveryone || role.managed || locked ? null : h('div.danger-zone', null, h('button.btn.danger.small', {
      type: 'button',
      onClick: async () => {
        if (!(await confirmDialog({ title: t('form.deleteTitle', { name: role.name }), text: t('form.deleteText'), confirmLabel: t('common.delete'), danger: true }))) return;
        if (await guard(() => admin.ask('deleteRole', { ids: { role: role.id } }).then(() => true))) {
          view.roles = view.roles.filter((r) => r.id !== role.id);
          ctx.setUnsaved(() => false);
          back();
        }
      },
    }, icon('trash'), t('common.delete'))));
}

/** Aufklappbare Liste der Mitglieder einer Rolle. */
function membersBox(admin, role, locked) {
  const gid = admin.guild.id;
  const list = h('div.admin-list');
  const people = new Map();
  let loaded = false;
  const row = (m) => {
    const x = memberItem(gid)(m);
    return h('div.admin-row', null, h('div.row-main.static', null, x.mark(), h('span.row-name', { text: x.name })),
      locked ? null : h('button.icon-btn.danger', {
        type: 'button', title: t('common.remove'), 'aria-label': `${t('common.remove')}: ${x.name}`,
        onClick: async () => {
          if (await guard(() => api.setMemberRole(gid, m.user_id, role.id, false).then(() => true))) {
            people.delete(m.user_id);
            draw();
          }
        },
      }, icon('x')));
  };
  function draw() {
    const known = [...people.values()].filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
    list.replaceChildren(...known.map(row));
    if (!loaded || known.length < people.size) list.append(h('div.list-empty', null, h('span.spinner')));
    else if (!known.length) list.append(h('div.list-empty', { text: t('members.empty') }));
  }
  const stop = on('members', ({ guildId, members }) => {
    if (!list.isConnected) { stop(); return; }
    if (guildId !== gid) return;
    for (const m of members) if (people.has(m.user_id)) people.set(m.user_id, m);
    draw();
  });
  const box = h('details.fold', {
    onToggle: async () => {
      if (!box.open || loaded) return;
      draw();
      try {
        const ids = await admin.ask('roleMembers', { ids: { role: role.id } });
        for (const id of ids) people.set(id, null);
        loaded = true;
        for (const m of await api.resolveMembers(gid, ids)) people.set(m.user_id, m);
        draw();
      } catch (err) {
        list.replaceChildren(h('div.list-empty.error', { text: errorText(err) }));
      }
    },
  }, h('summary', { text: t('members.title') }),
    locked ? null : h('button.btn.small', {
      type: 'button',
      onClick: async () => {
        const m = await pickMember(gid, t('channel.addMember'));
        if (!m || people.has(m.id)) return;
        if (await guard(() => api.setMemberRole(gid, m.id, role.id, true).then(() => true))) {
          for (const x of await api.resolveMembers(gid, [m.id])) people.set(m.id, x);
          draw();
        }
      },
    }, icon('userPlus'), t('group.add')),
    list);
  return box;
}
