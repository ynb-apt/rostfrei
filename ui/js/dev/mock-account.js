// Testdaten der Browser-Vorschau für Konto, weitere Konten, Datenschutz,
// Geräte und die Einstellungen am Computer. Ändert nur Beispieldaten.

import { t } from '../i18n.js';

const later = (value, ms = 150) => new Promise((resolve) => setTimeout(() => resolve(value), ms));

/** env: { version, L, fail, emit, snapshot(), logout(), me, account, friends, dms, user(id), mfa(fn) } aus mock.js */
export function accountHandlers(env) {
  const { L, fail, me, account } = env;
  const ago = (ms) => new Date(Date.now() - ms).toISOString();
  const HOUR = 3600_000;

  let sessions = [
    { id_hash: 'hier', approx_last_used_time: ago(60_000), client_info: { os: 'Linux', platform: 'Chrome', location: L('Köln, Deutschland', 'Cologne, Germany') } },
    { id_hash: 'handy', approx_last_used_time: ago(5 * HOUR), client_info: { os: 'Android', platform: 'Discord Android', location: L('Bonn, Deutschland', 'Bonn, Germany') } },
    { id_hash: 'alt', approx_last_used_time: ago(40 * 24 * HOUR), client_info: { os: 'Windows', platform: 'Firefox', location: L('Lyon, Frankreich', 'Lyon, France') } },
  ];
  account.session = 'hier';
  const privacy = {
    default_guilds_restricted: false, restricted_guilds: ['300000000000000004'], explicit_content_filter: 1,
    friend_source_flags: { all: false, mutual_friends: true, mutual_guilds: true }, friend_discovery_flags: 4, show_current_game: false,
  };
  const consent = { usage_statistics: { consented: false }, personalization: { consented: false } };
  let backup = Array.from({ length: 8 }, (_, i) => ({ user_id: me.id, code: `k7m2p4q${i}`, consumed: i === 2 }));
  let accounts = [{ id: '100000000000000090', username: 'vereinskonto', global_name: L('Vereinskonto', 'Club account'), avatar: null }];
  let autostart = false;

  const wrong = () => fail(L('Das Kennwort stimmt nicht.', 'The password is wrong.'));
  const known = (body) => body.password === 'geheim';
  const relation = (id, patch) => {
    const list = env.friends();
    const old = list.find((f) => f.user.id === id) || { ...env.newFriend(id), kind: 0 };
    env.setFriends(list.filter((f) => f !== old).concat({ ...old, ...patch }).filter((f) => f.kind || f.ignored));
  };

  return {
    extra: {
      sessions: () => later({ user_sessions: sessions }),
      logoutSessions: env.mfa((a, q, body) => { sessions = sessions.filter((s) => !body.session_id_hashes.includes(s.id_hash)); return later(null); }),
      privacy: () => later({ ...privacy }),
      updatePrivacy: (a, q, body) => { Object.assign(privacy, body); return later({ ...privacy }); },
      consent: () => later(consent),
      updateConsent: (a, q, body) => {
        for (const k of body.grant) consent[k].consented = true;
        for (const k of body.revoke) consent[k].consented = false;
        return later(consent);
      },
      updateLogin: (a, q, body) => {
        if (!known(body)) return wrong();
        if (body.username) me.username = body.username;
        if (body.email) Object.assign(account, { email: body.email, verified: false });
        env.snapshot();
        return later({ ...me });
      },
      startEmailChange: () => later(null),
      checkEmailCode: (a, q, body) => (body.code === '123456' ? later({ token: 'vorschau' }) : fail(L('Der Code stimmt nicht.', 'The code is wrong.'))),
      resendVerification: () => later(null),
      enableTotp: (a, q, body) => {
        if (!known(body)) return wrong();
        if (body.code !== '123456') return fail(L('Der Code stimmt nicht.', 'The code is wrong.'));
        account.mfa_enabled = true;
        return later({ backup_codes: backup });
      },
      disableTotp: env.mfa(() => { account.mfa_enabled = false; return later(null); }),
      startBackupCodes: (a, q, body) => (known(body) ? later({ nonce: 'a', regenerate_nonce: 'b' }) : wrong()),
      backupCodes: (a, q, body) => {
        if (body.regenerate) backup = backup.map((c, i) => ({ ...c, code: `n3w5x8y${i}`, consumed: false }));
        return later({ backup_codes: backup });
      },
      disableAccount: (a, q, body) => (known(body) ? later(null) : wrong()),
      deleteAccount: (a, q, body) => (known(body) ? later(null) : wrong()),
      ignoreUser: ({ user }) => { relation(user, { ignored: true }); return later(null); },
      unignoreUser: ({ user }) => { relation(user, { ignored: false }); return later(null); },
      updateGroup: ({ channel }, q, body) => {
        const dm = env.dms().find((d) => d.id === channel);
        if (dm && 'owner' in body) dm.owner = false;
        env.snapshot();
        return later({});
      },
    },
    handlers: {
      list_accounts: () => accounts.map((a) => ({ ...a })),
      park_account: () => { accounts.unshift({ id: me.id, username: me.username, global_name: me.global_name, avatar: null }); env.logout(); return null; },
      switch_account: ({ id }) => (accounts.some((a) => a.id === id) ? null : fail(t('core.accounts.gone'))),
      forget_account: ({ id }) => { accounts = accounts.filter((a) => a.id !== id); return later(null); },
      take_open_request: () => null,
      desktop_state: () => ({ tray: !new URLSearchParams(location.search).has('notray'), autostart }),
      set_autostart: ({ on }) => { autostart = on; return null; },
      // Immer eine Nummer höher als die Vorschau selbst, damit der Hinweis zu sehen ist
      latest_release: () => later({ version: env.version.replace(/\d+$/, (n) => Number(n) + 1), url: 'https://github.com/ynb-apt/rostfrei/releases' }, 400),
    },
  };
}
