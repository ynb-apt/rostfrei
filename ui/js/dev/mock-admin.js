// Testdaten der Browser-Vorschau für Server- und Kanalverwaltung: beantwortet
// admin_view, resolve_members und request (die Namen aus catalog.rs).

import { t, language } from '../i18n.js';

const ALL = ((1n << 53n) - 1n).toString();
const bits = (...n) => n.reduce((v, x) => v | (1n << BigInt(x)), 0n).toString();
const L = (de, en) => (language() === 'de' ? de : en);
const later = (value, ms = 120) => new Promise((resolve) => setTimeout(() => resolve(value), ms));
const pic = (color, sign) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect width="48" height="48" rx="12" fill="${color}"/><text x="24" y="33" font-size="24" text-anchor="middle">${sign}</text></svg>`)}`;

/** env: { guilds(), channels, people, me, sf, emit, snapshot, fail, roles } aus mock.js */
export function adminHandlers(env) {
  const { channels, people, me, sf, emit, fail } = env;
  const DAY = 86400_000;
  const byName = (n) => people.find((p) => p.username.startsWith(n)) || people[1];
  const state = new Map();
  let mfaDone = false;

  /** Verwaltungsdaten eines Servers, beim ersten Zugriff angelegt */
  function of(gid) {
    if (state.has(gid)) return state.get(gid);
    const guild = env.guilds().find((g) => g.id === gid);
    const role = (id, name, color, position, permissions, extra = {}) => ({ id, name, color, position, permissions, hoist: false, mentionable: false, managed: false, icon: null, unicode_emoji: null, ...extra });
    const s = {
      guild,
      raw: {
        id: gid, name: guild.name, icon: null, description: null, features: guild.community ? ['COMMUNITY', 'NEWS'] : [], afk_channel_id: null, afk_timeout: 300,
        system_channel_id: (channels[gid].find((c) => c.kind === 0) || {}).id || null, system_channel_flags: 0, verification_level: 1, explicit_content_filter: 2,
        default_message_notifications: 1, mfa_level: 0, premium_tier: 1, rules_channel_id: null, public_updates_channel_id: null, incidents_data: null,
      },
      roles: [
        role(`${gid.slice(0, -2)}91`, L('Leitung', 'Leads'), 0xe67e22, 6, bits(3), { hoist: true }),
        role('200000000000000001', 'Moderation', 0x4dabf7, 5, bits(1, 2, 4, 7, 13, 22, 23, 24, 28, 40), { hoist: true, mentionable: true }),
        role(`${gid.slice(0, -2)}92`, 'Rust Bot', 0, 4, bits(10, 11), { managed: true }),
        role(`${gid.slice(0, -2)}93`, L('Mitglied', 'Member'), 0x69db7c, 2, bits(0, 6, 10, 11, 15, 16, 20, 21)),
        role(`${gid.slice(0, -2)}94`, L('Neu hier', 'New here'), 0, 1, '0'),
        role(gid, '@everyone', 0, 0, bits(10, 11, 16, 20, 21, 25, 26, 38, 49)),
      ],
      overwrites: new Map(),
      emojis: [['party_ferris', '#ffd8a8', '🦀'], ['kaffee', '#d0bfff', '☕'], ['tux', '#c5f6fa', '🐧']].map(([name, color, sign], i) => ({ id: sf(i * DAY), name, animated: i === 2, user: people[1 + i], url: pic(color, sign) })),
      stickers: [{ id: sf(DAY), name: L('Gut gemacht', 'Well done'), description: L('Ferris mit Pokal', 'Ferris with a trophy'), tags: '🏆', format_type: 1, user: people[1], url: pic('#ffe066', '🏆') }],
      sounds: [{ sound_id: sf(2 * DAY), name: 'Tada', volume: 0.8, emoji_id: null, emoji_name: '🎉', user: people[2] }],
      rules: [
        { id: sf(9 * DAY), name: L('Schimpfwörter', 'Swear words'), event_type: 1, trigger_type: 4, trigger_metadata: { presets: [1, 3], allow_list: [] }, actions: [{ type: 1, metadata: { custom_message: L('Bitte bleib freundlich.', 'Please stay friendly.') } }], enabled: true, exempt_roles: ['200000000000000001'], exempt_channels: [] },
        { id: sf(8 * DAY), name: L('Werbung', 'Advertising'), event_type: 1, trigger_type: 1, trigger_metadata: { keyword_filter: ['*gewinnspiel*', 'krypto'], regex_patterns: [], allow_list: [] }, actions: [{ type: 1, metadata: {} }, { type: 3, metadata: { duration_seconds: 600 } }], enabled: false, exempt_roles: [], exempt_channels: [] },
      ],
      invites: [
        { code: 'ferris42', channel: { id: channels[gid][0].id, name: channels[gid][0].name }, inviter: people[1], uses: 12, max_uses: 0, max_age: 0, created_at: new Date(Date.now() - 20 * DAY).toISOString() },
        { code: 'xK29aP', channel: { id: channels[gid][0].id, name: channels[gid][0].name }, inviter: me, uses: 1, max_uses: 10, max_age: 604800, created_at: new Date(Date.now() - DAY).toISOString() },
      ],
      webhooks: [{ id: sf(30 * DAY), type: 1, name: L('Baumeldungen', 'Build reports'), avatar: null, channel_id: (channels[gid].find((c) => c.kind === 0) || {}).id, token: 'beispiel' }],
      integrations: [{ id: sf(40 * DAY), name: 'Rust Bot', type: 'discord', application: { id: '1', description: L('Zählt Stimmen bei Umfragen.', 'Counts votes in polls.'), bot: people.find((p) => p.bot) } }],
      templates: [],
      events: [
        { id: sf(3 * DAY), name: L('Rust-Stammtisch', 'Rust meetup'), description: L('Wir zeigen uns gegenseitig, woran wir bauen.\nNeue sind willkommen!', 'Show and tell of what we are building.\nNewcomers welcome!'), scheduled_start_time: new Date(Date.now() + 3 * DAY).toISOString(), scheduled_end_time: null, entity_type: 2, channel_id: (channels[gid].find((c) => c.kind === 2) || {}).id || null, entity_metadata: null, status: 1, user_count: 7, creator_id: people[1].id, image: null, recurrence_rule: { frequency: 2, interval: 1, by_weekday: [2] } },
        { id: sf(5 * DAY), name: L('Sommerfest', 'Summer party'), description: null, scheduled_start_time: new Date(Date.now() + 20 * DAY).toISOString(), scheduled_end_time: new Date(Date.now() + 20.2 * DAY).toISOString(), entity_type: 3, channel_id: null, entity_metadata: { location: L('Stadtpark, Pavillon', 'City park, pavilion') }, status: 1, user_count: 3, creator_id: me.id, image: null, recurrence_rule: null },
      ],
      going: new Set(),
      onboarding: { enabled: true, responses: ['8101'], prompts: [
        { id: '81', type: 0, title: L('Was interessiert dich?', 'What are you interested in?'), single_select: false, required: true, options: [
          { id: '8101', title: L('Projekte', 'Projects'), description: L('Zeigen und mitbauen', 'Show and build'), emoji: { name: '🛠️' }, role_ids: [], channel_ids: [] },
          { id: '8102', title: L('Fragen & Hilfe', 'Questions & help'), description: null, emoji: { name: '❓' }, role_ids: [], channel_ids: [] },
          { id: '8103', title: L('Treffen', 'Meetups'), description: null, emoji: { name: '🍕' }, role_ids: [], channel_ids: [] }] },
        { id: '82', type: 0, title: L('Wie lange nutzt du Rust?', 'How long have you used Rust?'), single_select: true, required: false, options: [
          { id: '8201', title: L('Ich fange an', 'Just starting'), description: null, emoji: null, role_ids: [], channel_ids: [] },
          { id: '8202', title: L('Schon länger', 'For a while'), description: null, emoji: null, role_ids: [], channel_ids: [] }] }] },
    };
    // Ein Kanal mit eigenen Rechten, dazu die Kategorie, von der er abweicht
    const cat = channels[gid].find((c) => c.kind === 4);
    const child = cat && channels[gid].find((c) => c.parent_id === cat.id && !c.thread);
    if (child) s.overwrites.set(child.id, [{ id: gid, kind: 0, allow: '0', deny: bits(17), name: null }, { id: '200000000000000001', kind: 0, allow: bits(13, 17), deny: '0', name: null }, { id: people[1].id, kind: 1, allow: bits(34), deny: '0', name: people[1].global_name }]);
    state.set(gid, s);
    return s;
  }

  const guildOfChannel = (id) => Object.keys(channels).find((g) => channels[g].some((c) => c.id === id));
  const rights = (guild) => (guild.owner ? ALL : bits(0, 1, 2, 4, 5, 6, 7, 10, 11, 13, 16, 20, 21, 22, 23, 24, 26, 27, 28, 29, 30, 33, 34, 40, 43, 44));
  const rawChannel = (id) => {
    const gid = guildOfChannel(id);
    const c = channels[gid].find((x) => x.id === id);
    return {
      id, type: c.kind, name: c.name, topic: c.topic, nsfw: c.nsfw, parent_id: c.parent_id, rate_limit_per_user: c.slowmode || 0, bitrate: 64000, user_limit: (c.voice_info || {}).limit || 0,
      rtc_region: null, default_auto_archive_duration: 4320, flags: 0, available_tags: (c.tags || []).map((x) => ({ id: x.id, name: x.name, moderated: false, emoji_id: x.emoji_id, emoji_name: x.emoji })),
      permission_overwrites: (of(gid).overwrites.get(id) || []).map((o) => ({ id: o.id, type: o.kind, allow: o.allow, deny: o.deny })), ...(c.raw || {}),
    };
  };
  const changedChannels = (gid) => emit('rf:channels', { guild_id: gid, channels: channels[gid] }, 60);
  const put = (list, key, id, body) => Object.assign(list.find((x) => x[key] === id), body);

  /** Heikle Schritte verlangen eine Bestätigung wie bei Discord (Code 123456). */
  const askMfa = () => fail(`mfa:${JSON.stringify({ ticket: 'vorschau', methods: [{ type: 'totp', backup_codes_allowed: true }, { type: 'sms' }] })}`);
  const guarded = (fn) => (a, q, b) => (mfaDone ? fn(a, q, b) : askMfa());

  const auditEntry = (n, user, type, target, changes = [], extra = {}) => ({ id: sf(n * 3600_000), user_id: user.id, action_type: type, target_id: target, changes, options: null, reason: null, ...extra });

  const answers = {
    guild: ({ guild }) => of(guild).raw,
    updateGuild: ({ guild }, q, body) => {
      const s = of(guild);
      Object.assign(s.raw, body);
      if (body.name) s.guild.name = body.name;
      if (body.features) s.guild.community = body.features.includes('COMMUNITY');
      env.snapshot();
      return s.raw;
    },
    deleteGuild: guarded(({ guild }) => { env.removeGuild(guild); return null; }),
    createGuild: (a, q, body) => env.addGuild(body.name),
    setMfaLevel: guarded(({ guild }, q, body) => { of(guild).raw.mfa_level = body.level; return null; }),
    ownerCode: () => null,
    setIncidents: ({ guild }, q, body) => { of(guild).raw.incidents_data = body; return body; },
    vanity: () => ({ code: 'rostfrei' }),
    updateVanity: () => null,
    regions: () => [['rotterdam', 'Rotterdam'], ['us-east', 'US East'], ['japan', 'Japan']].map(([id, name]) => ({ id, name, deprecated: false })),
    templates: ({ guild }) => of(guild).templates,
    createTemplate: ({ guild }) => { of(guild).templates = [{ code: 'vorlage42', name: 'x', is_dirty: true }]; return of(guild).templates[0]; },
    syncTemplate: ({ guild }) => { of(guild).templates[0].is_dirty = false; return of(guild).templates[0]; },
    deleteTemplate: ({ guild }) => { of(guild).templates = []; return null; },
    roleCounts: ({ guild }) => Object.fromEntries(of(guild).roles.map((r, i) => [r.id, [2, 3, 1, 214, 0, 0][i] || 0])),
    roleMembers: () => [people[1].id, people[2].id],
    createRole: ({ guild }, q, body) => { const r = { id: sf(), color: 0, hoist: false, mentionable: false, managed: false, position: 1, icon: null, unicode_emoji: null, ...body }; of(guild).roles.splice(-1, 0, r); return r; },
    updateRole: ({ guild, role }, q, body) => put(of(guild).roles, 'id', role, body),
    deleteRole: ({ guild, role }) => { of(guild).roles = of(guild).roles.filter((r) => r.id !== role); return null; },
    orderRoles: ({ guild }, q, body) => { for (const x of body) put(of(guild).roles, 'id', x.id, { position: x.position }); of(guild).roles.sort((a, b) => b.position - a.position); return of(guild).roles; },
    searchMembers: ({ guild }, q, body) => {
      const text = body.or_query && body.or_query.usernames ? body.or_query.usernames.or_query[0].toLowerCase() : '';
      const list = people.filter((p) => !text || `${p.username} ${p.global_name || ''}`.toLowerCase().includes(text));
      return { members: list.map((user, i) => ({ member: { user, nick: null, roles: i % 3 === 1 ? ['200000000000000001'] : [of(guild).roles[3].id], joined_at: new Date(Date.now() - (i * 17 + 3) * DAY).toISOString() } })), total_result_count: list.length };
    },
    pruneCount: (a, q) => ({ pruned: q.days === 7 ? 31 : 12 }),
    prune: () => ({ pruned: null }),
    emojis: ({ guild }) => of(guild).emojis,
    createEmoji: ({ guild }, q, body) => { const e = { id: sf(), animated: false, user: me, ...body, url: body.image }; of(guild).emojis.push(e); return e; },
    updateEmoji: ({ guild, emoji }, q, body) => put(of(guild).emojis, 'id', emoji, body),
    deleteEmoji: ({ guild, emoji }) => { of(guild).emojis = of(guild).emojis.filter((e) => e.id !== emoji); return null; },
    stickers: ({ guild }) => of(guild).stickers,
    createSticker: ({ guild }, q, body) => { const x = { id: sf(), format_type: 1, user: me, ...body, url: body.file }; of(guild).stickers.push(x); return x; },
    updateSticker: ({ guild, sticker }, q, body) => put(of(guild).stickers, 'id', sticker, body),
    deleteSticker: ({ guild, sticker }) => { of(guild).stickers = of(guild).stickers.filter((x) => x.id !== sticker); return null; },
    sounds: ({ guild }) => ({ items: of(guild).sounds }),
    createSound: ({ guild }, q, body) => { const x = { sound_id: sf(), user: me, ...body }; of(guild).sounds.push(x); return x; },
    updateSound: ({ guild, sound }, q, body) => put(of(guild).sounds, 'sound_id', sound, body),
    deleteSound: ({ guild, sound }) => { of(guild).sounds = of(guild).sounds.filter((x) => x.sound_id !== sound); return null; },
    automodRules: ({ guild }) => of(guild).rules,
    createAutomodRule: ({ guild }, q, body) => { const r = { id: sf(), ...body }; of(guild).rules.push(r); return r; },
    updateAutomodRule: ({ guild, rule }, q, body) => put(of(guild).rules, 'id', rule, body),
    deleteAutomodRule: ({ guild, rule }) => { of(guild).rules = of(guild).rules.filter((r) => r.id !== rule); return null; },
    auditLog: ({ guild }, q) => {
      const chan = channels[guild].find((c) => c.kind === 0);
      const all = [
        auditEntry(1, people[1], 31, '200000000000000001', [{ key: 'permissions', old_value: bits(1, 2), new_value: bits(1, 40) }, { key: 'color', old_value: 0, new_value: 0x4dabf7 }]),
        auditEntry(5, people[1], 11, chan.id, [{ key: 'topic', old_value: L('Alt', 'Old'), new_value: chan.topic }, { key: 'rate_limit_per_user', old_value: 0, new_value: 30 }]),
        auditEntry(9, me, 22, byName('gewinn').id, [], { reason: L('Werbung', 'Advertising') }),
        auditEntry(26, people[2], 73, chan.id, [], { options: { channel_id: chan.id, count: '12' } }),
        auditEntry(30, people[1], 25, people[2].id, [{ key: '$add', new_value: [{ id: '200000000000000001', name: 'Moderation' }] }]),
        auditEntry(50, people[1], 40, null, [{ key: 'code', new_value: 'ferris42' }, { key: 'max_age', new_value: 0 }]),
        auditEntry(80, people[1], 12, '1', [{ key: 'name', old_value: L('altes-projekt', 'old-project') }]),
      ];
      return { users: people, audit_log_entries: all.filter((e) => (!q.user_id || e.user_id === q.user_id) && (!q.action_type || e.action_type === q.action_type)) };
    },
    guildInvites: ({ guild }) => of(guild).invites,
    channelInvites: ({ channel }) => of(guildOfChannel(channel)).invites.slice(1),
    deleteInvite: ({ code }) => { for (const s of state.values()) s.invites = s.invites.filter((i) => i.code !== code); return null; },
    guildWebhooks: ({ guild }) => of(guild).webhooks,
    channelWebhooks: ({ channel }) => of(guildOfChannel(channel)).webhooks.filter((w) => w.channel_id === channel),
    createWebhook: ({ channel }, q, body) => { const w = { id: sf(), type: 1, avatar: null, channel_id: channel, token: 'neu', ...body }; of(guildOfChannel(channel)).webhooks.push(w); return w; },
    updateWebhook: ({ webhook }, q, body) => { for (const s of state.values()) for (const w of s.webhooks) if (w.id === webhook) Object.assign(w, body); return null; },
    deleteWebhook: ({ webhook }) => { for (const s of state.values()) s.webhooks = s.webhooks.filter((w) => w.id !== webhook); return null; },
    integrations: ({ guild }) => of(guild).integrations,
    deleteIntegration: ({ guild, integration }) => { of(guild).integrations = of(guild).integrations.filter((x) => x.id !== integration); return null; },
    channel: ({ channel }) => rawChannel(channel),
    createChannel: ({ guild }, q, body) => {
      const made = env.addChannel(guild, body);
      if (body.permission_overwrites) of(guild).overwrites.set(made.id, body.permission_overwrites.map((o) => ({ ...o, kind: o.type, name: o.type === 1 ? me.global_name || me.username : null })));
      changedChannels(guild);
      return made;
    },
    updateChannel: ({ channel }, q, body) => {
      const gid = guildOfChannel(channel);
      const c = channels[gid].find((x) => x.id === channel);
      if (body.name !== undefined) c.name = body.name;
      if (body.topic !== undefined) c.topic = body.topic;
      if (body.nsfw !== undefined) c.nsfw = body.nsfw;
      if (body.rate_limit_per_user !== undefined) c.slowmode = body.rate_limit_per_user;
      if (body.type !== undefined) c.kind = body.type;
      if (body.parent_id !== undefined) c.parent_id = body.parent_id;
      if (body.available_tags) c.tags = body.available_tags.map((x) => ({ id: x.id || sf(), name: x.name, emoji: x.emoji_name, emoji_id: x.emoji_id }));
      if (body.permission_overwrites) of(gid).overwrites.set(channel, body.permission_overwrites.map((o) => ({ ...o, kind: o.type })));
      c.raw = { ...(c.raw || {}), ...body };
      changedChannels(gid);
      return rawChannel(channel);
    },
    orderChannels: ({ guild }, q, body) => {
      const list = channels[guild];
      for (const x of body) {
        const c = list.find((y) => y.id === x.id);
        c.position = x.position;
        if ('parent_id' in x) c.parent_id = x.parent_id;
      }
      env.sortChannels(guild);
      changedChannels(guild);
      return null;
    },
    setOverwrite: ({ channel, overwrite }, q, body) => {
      const s = of(guildOfChannel(channel));
      const list = (s.overwrites.get(channel) || []).filter((o) => o.id !== overwrite);
      s.overwrites.set(channel, [...list, { id: overwrite, kind: body.type, allow: body.allow, deny: body.deny, name: body.type === 1 ? (people.find((p) => p.id === overwrite) || {}).global_name : null }]);
      return null;
    },
    deleteOverwrite: ({ channel, overwrite }) => { const s = of(guildOfChannel(channel)); s.overwrites.set(channel, (s.overwrites.get(channel) || []).filter((o) => o.id !== overwrite)); return null; },
    followChannel: ({ channel }) => ({ channel_id: channel, webhook_id: sf() }),
    events: ({ guild }) => of(guild).events.filter((e) => e.status < 3),
    myEvents: (a, q) => [...of(q.guild_ids).going].map((id) => ({ guild_scheduled_event_id: id, user_id: me.id })),
    createEvent: ({ guild }, q, body) => { const e = { id: sf(), status: 1, user_count: 1, creator_id: me.id, image: null, ...body }; of(guild).events.push(e); env.countEvents(guild, of(guild).events); return e; },
    updateEvent: ({ guild, event }, q, body) => { const e = put(of(guild).events, 'id', event, body); env.countEvents(guild, of(guild).events); return e; },
    deleteEvent: ({ guild, event }) => { of(guild).events = of(guild).events.filter((e) => e.id !== event); return null; },
    joinEvent: ({ guild, event }) => { of(guild).going.add(event); return {}; },
    leaveEvent: ({ guild, event }) => { of(guild).going.delete(event); return null; },
    onboarding: ({ guild }) => of(guild).onboarding,
    saveOnboarding: ({ guild }, q, body) => { of(guild).onboarding.responses = body.onboarding_responses; return null; },
  };

  return {
    admin_view: ({ guildId }) => {
      const s = of(guildId);
      const own = rights(s.guild);
      return {
        permissions: own, top: s.guild.owner ? 1000000 : 5, owner: s.guild.owner, owner_id: s.guild.owner ? me.id : people[1].id, features: s.raw.features, premium_tier: s.raw.premium_tier,
        roles: s.roles,
        channels: channels[guildId].filter((c) => !c.thread).map((c, i) => ({ id: c.id, name: c.name, kind: c.kind, parent_id: c.parent_id || null, position: c.position ?? i, overwrites: s.overwrites.get(c.id) || [], permissions: own })),
      };
    },
    resolve_members: ({ userIds }) => people.filter((p) => userIds.includes(p.id)).map((p) => ({ user_id: p.id, name: p.global_name || p.username, username: p.username, color: null, avatar: null })),
    request: ({ name, args }) => {
      const fn = answers[name] || (env.extra || {})[name];
      if (fn && fn.guarded && !mfaDone) return askMfa();
      if (!fn) return fail(`${t('core.error.badInput')} (${name})`);
      return later(null).then(() => fn(args.ids || {}, args.query || {}, args.body));
    },
    confirm_mfa: ({ data }) => (data.replace(/\s/g, '') === '123456' ? later((mfaDone = true) && null) : fail(t('core.error.mfaFailed'))),
    send_mfa_sms: () => '+49 *** 42',
  };
}
