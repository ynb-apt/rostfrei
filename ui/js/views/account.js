// Konto bei Discord: Anmeldedaten, Zwei-Faktor-Anmeldung, angemeldete Geräte,
// weitere Konten, Datenschutz-Einstellungen und Konto schließen. Kennwörter und
// Codes gehen über den Rust-Kern nur an Discord und werden nirgends gespeichert.

import { api, errorText } from '../api.js';
import { copyText, formatFull, formatRelative, h, avatarEl, userAvatarUrl } from '../util.js';
import { icon } from '../icons.js';
import { qrSvg } from '../qr.js';
import { store } from '../store.js';
import { forgetDrafts } from '../drafts.js';
import { t } from '../i18n.js';
import { confirmDialog, modal, toast } from './overlay.js';
import { checkRow, field, formDialog, guard, selectInput, textInput } from './form.js';
import { group, switchRow } from './pages.js';

const row = (title, desc, ...controls) => h('div.setting', null,
  h('div.label', null, h('b', { text: title }), desc ? h('small', null, desc) : null), controls.length > 1 ? h('div.inline', null, controls) : controls);
const small = (text, onClick, cls = '') => h(`button.btn.small${cls}`, { type: 'button', text, onClick });
const secret = (kind = 'current-password', { min = 1, max = 128 } = {}) => h('input.field', {
  type: 'password', autocomplete: kind, minlength: String(min), maxlength: String(max), required: true,
});
const codeInput = (max = 8) => h('input.field', { type: 'text', autocomplete: 'one-time-code', maxlength: String(max), required: true });
const hidden = (mail) => mail.replace(/^(.)[^@]*(@.*)$/, '$1•••$2');
const login = (body) => api.request('updateLogin', { body });

// ----------------------------------------------------------- Anmeldedaten

function usernameDialog(done) {
  const name = textInput(store.me.username, { max: 32 });
  name.autocapitalize = 'off';
  name.spellcheck = false;
  const password = secret();
  formDialog({
    title: t('account.changeUsername'),
    fields: [field(t('account.username'), name, t('account.usernameHint')), field(t('account.password'), password)],
    onSubmit: async () => {
      const username = name.value.trim().toLowerCase();
      if (!/^(?!.*\.\.)[a-z0-9_.]{2,32}$/.test(username)) throw new Error(t('account.badUsername'));
      const me = await login({ username, password: password.value });
      if (me && me.username) store.me = { ...store.me, username: me.username };
      toast(t('account.saved'));
      done();
    },
  });
}

function passwordDialog(done) {
  const old = secret();
  const next = secret('new-password', { min: 8, max: 72 });
  const again = secret('new-password', { min: 8, max: 72 });
  formDialog({
    title: t('account.changePassword'),
    intro: t('account.passwordIntro'),
    fields: [field(t('account.currentPassword'), old), field(t('account.newPassword'), next, t('account.newPasswordHint')), field(t('account.repeatPassword'), again)],
    onSubmit: async () => {
      if (next.value !== again.value) throw new Error(t('account.passwordMismatch'));
      await login({ password: old.value, new_password: next.value });
      toast(t('account.passwordChanged'));
      done();
    },
  });
}

/** Erst ein Code an die bisherige Adresse (wenn sie bestätigt ist), dann die neue. */
async function emailDialog(done) {
  let token = null;
  if (store.account.email && store.account.verified) {
    const ok = await confirmDialog({
      title: t('account.changeEmail'), text: t('account.emailIntro', { email: hidden(store.account.email) }), confirmLabel: t('mfa.sendCode'),
    });
    if (!ok || !(await guard(() => api.request('startEmailChange').then(() => true)))) return;
    token = await new Promise((resolve) => {
      const code = codeInput(20);
      let result = null;
      formDialog({
        title: t('account.changeEmail'),
        intro: t('account.emailCodeIntro', { email: hidden(store.account.email) }),
        fields: [field(t('account.code'), code)],
        submitLabel: t('report.next'),
        onSubmit: async () => { result = (await api.request('checkEmailCode', { body: { code: code.value.trim() } })).token; },
        onClose: () => resolve(result),
      });
    });
    if (!token) return;
  }
  const mail = h('input.field', { type: 'email', autocomplete: 'email', maxlength: '254', required: true });
  const password = secret();
  formDialog({
    title: t('account.changeEmail'),
    fields: [field(t('account.newEmail'), mail), field(t('account.password'), password)],
    onSubmit: async () => {
      const email = mail.value.trim();
      await login({ email, password: password.value, ...(token ? { email_token: token } : {}) });
      store.account = { ...store.account, email, verified: false };
      toast(t('account.emailChanged', { email }), 'info', 7000);
      done();
    },
  });
}

function loginGroup(done) {
  const a = store.account;
  const mailRow = row(t('account.email'), a.email ? hidden(a.email) : t('account.none'),
    a.email ? h('button.icon-btn', { type: 'button', title: t('account.show'), 'aria-label': t('account.show'), 'aria-pressed': 'false', onClick: (e) => {
      const on = e.currentTarget.getAttribute('aria-pressed') !== 'true';
      e.currentTarget.setAttribute('aria-pressed', String(on));
      mailRow.querySelector('small').textContent = on ? a.email : hidden(a.email);
    } }, icon('eye')) : null,
    small(t('common.change'), () => emailDialog(done)));
  return group(t('account.login'),
    row(t('account.username'), store.me.username, small(t('common.change'), () => usernameDialog(done))),
    mailRow,
    a.email && !a.verified ? row(t('account.unverified'), t('account.unverifiedHint'),
      small(t('account.resend'), () => guard(() => api.request('resendVerification'), t('account.resent')))) : null,
    a.phone ? row(t('account.phone'), `••• ${a.phone.slice(-3)}`) : null,
    row(t('account.password'), null, small(t('common.change'), () => passwordDialog(done))));
}

// ------------------------------------------------- Zwei-Faktor-Anmeldung

const pretty = (code) => (code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code);

function showCodes(codes) {
  const fresh = codes.filter((c) => !c.consumed).map((c) => pretty(c.code));
  modal({
    title: t('account.backupCodes'),
    body: h('div', null, h('p', { text: t('account.backupText') }),
      h('ul.backup-codes', null, codes.map((c) => h(`li${c.consumed ? '.used' : ''}`, { text: pretty(c.code) })))),
    footer: ({ close }) => [
      h('button.btn', { type: 'button', onClick: async () => { if (await copyText(fresh.join('\n'))) toast(t('account.codesCopied')); } }, icon('copy'), t('account.copyCodes')),
      h('button.btn.primary', { type: 'button', text: t('common.close'), onClick: () => close() }),
    ],
  });
}

function totpDialog(done) {
  const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const key = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => ABC[b & 31]).join('');
  const url = `otpauth://totp/Discord:${encodeURIComponent(store.me.username)}?secret=${key}&issuer=Discord`;
  const code = codeInput(8);
  code.inputMode = 'numeric';
  const password = secret();
  formDialog({
    title: t('account.mfaEnable'),
    intro: t('account.mfaIntro'),
    fields: [
      h('div.totp-setup', null, qrSvg(url, t('account.qrLabel')),
        h('div', null, h('small.hint', { text: t('account.mfaKey') }), h('code.totp-key', { text: key.match(/.{4}/g).join(' ') }),
          h('div.inline', null,
            h('button.btn.small', { type: 'button', onClick: async () => { if (await copyText(key)) toast(t('account.keyCopied')); } }, icon('copy'), t('account.copyKey'))))),
      field(t('account.appCode'), code), field(t('account.password'), password),
    ],
    submitLabel: t('account.enable'),
    onSubmit: async () => {
      const res = await api.request('enableTotp', { body: { password: password.value, secret: key, code: code.value.replace(/\s/g, '') } });
      store.account = { ...store.account, mfa_enabled: true };
      toast(t('account.mfaOn'));
      done();
      if (res && Array.isArray(res.backup_codes)) setTimeout(() => showCodes(res.backup_codes), 50);
    },
  });
}

function backupDialog() {
  const password = secret();
  formDialog({
    title: t('account.backupCodes'),
    intro: t('account.backupIntro'),
    fields: [field(t('account.password'), password)],
    submitLabel: t('report.next'),
    onSubmit: async () => {
      const { nonce, regenerate_nonce: fresh } = await api.request('startBackupCodes', { body: { password: password.value } });
      const key = codeInput(64);
      const renew = checkRow(t('account.backupRenew'), false, t('account.backupRenewHint'));
      setTimeout(() => formDialog({
        title: t('account.backupCodes'),
        intro: t('account.backupMail'),
        fields: [field(t('account.code'), key), renew.row],
        submitLabel: t('account.show'),
        onSubmit: async () => {
          const again = renew.input.checked;
          const res = await api.request('backupCodes', { body: { key: key.value.trim(), nonce: again ? fresh : nonce, regenerate: again } });
          setTimeout(() => showCodes(res.backup_codes || []), 50);
        },
      }), 50);
    },
  });
}

function mfaGroup(done) {
  const on = store.account.mfa_enabled;
  const off = async () => {
    const ok = await confirmDialog({ title: t('account.mfaDisable'), text: t('account.mfaDisableText'), confirmLabel: t('account.disable'), danger: true });
    if (!ok || !(await guard(() => api.request('disableTotp').then(() => true), t('account.mfaOff')))) return;
    store.account = { ...store.account, mfa_enabled: false };
    done();
  };
  return group(t('account.mfa'),
    row(t(on ? 'account.mfaActive' : 'account.mfaInactive'), t(on ? 'account.mfaActiveHint' : 'account.mfaHint'),
      on ? small(t('account.disable'), off, '.ghost') : small(t('account.enable'), () => totpDialog(done), '.primary')),
    on ? row(t('account.backupCodes'), t('account.backupHint'), small(t('account.show'), backupDialog)) : null);
}

// ------------------------------------------------------------- Geräte

function sessionsGroup() {
  const list = h('div.admin-list', null, h('div.panel-empty', null, h('span.spinner')));
  const others = small(t('account.logoutOthers'), null, '.ghost.danger-text');
  others.hidden = true;
  async function load() {
    let found;
    try {
      found = (await api.request('sessions')).user_sessions || [];
    } catch (err) {
      list.replaceChildren(h('div.panel-empty', null, h('p', { text: errorText(err) }), small(t('common.retry'), load)));
      return;
    }
    const own = (s) => s.id_hash === store.account.session;
    const end = async (hashes, name) => {
      const ok = await confirmDialog({ title: t('account.logoutTitle'), text: name ? t('account.logoutText', { name }) : t('account.logoutOthersText'), confirmLabel: t('account.logout'), danger: true });
      if (ok && await guard(() => api.request('logoutSessions', { body: { session_id_hashes: hashes } }).then(() => true), t('account.loggedOut'))) load();
    };
    found.sort((a, b) => own(b) - own(a) || new Date(b.approx_last_used_time) - new Date(a.approx_last_used_time));
    list.replaceChildren(...found.map((s) => {
      const c = s.client_info || {};
      const name = [c.os, c.platform].filter(Boolean).join(' · ') || t('common.unknown');
      const seen = new Date(s.approx_last_used_time);
      return h('div.admin-row', null,
        h('div.row-main', null, icon(/android|ios|mobile/i.test(`${c.os} ${c.platform}`) ? 'device' : 'screen'),
          h('span.row-name', null, h('span', null, name, own(s) ? h('span.tag', { text: t('account.thisDevice') }) : null),
            h('small', { title: formatFull(seen), text: [c.location, own(s) ? null : formatRelative(seen)].filter(Boolean).join(' · ') }))),
        own(s) ? null : h('button.icon-btn.danger', { type: 'button', title: t('account.logout'), 'aria-label': `${t('account.logout')}: ${name}`, onClick: () => end([s.id_hash], name) }, icon('logout')));
    }));
    const rest = found.filter((s) => !own(s)).map((s) => s.id_hash);
    others.hidden = !rest.length || !store.account.session;
    others.onclick = () => end(rest, null);
  }
  load();
  return group(t('account.devices'), h('p.hint', { text: t('account.devicesHint') }), list, h('div.inline.pad', null, others));
}

// ------------------------------------------------------- Konto schließen

function closeDialog(kind) {
  const password = secret();
  formDialog({
    title: t(`account.${kind}Title`),
    intro: t(`account.${kind}Text`),
    fields: [field(t('account.password'), password)],
    submitLabel: t(`account.${kind}`),
    danger: true,
    onSubmit: async () => {
      await api.request(kind === 'delete' ? 'deleteAccount' : 'disableAccount', { body: { password: password.value } });
      await api.logout().catch(() => {});
    },
  });
}

/** Teile der Seite „Konto“; done() zeichnet sie nach einer Änderung neu. */
export function accountGroups(done) {
  return [
    loginGroup(done), mfaGroup(done), sessionsGroup(),
    group(t('account.close'), h('p.hint', { text: t('account.closeHint') }),
      h('div.inline.pad', null, small(t('account.pause'), () => closeDialog('pause'), '.ghost.danger-text'), small(t('account.delete'), () => closeDialog('delete'), '.ghost.danger-text'))),
  ];
}

// ------------------------------------------------------- Weitere Konten

/** Beiseitegelegte Konten als Liste; own: Zeile des aktiven Kontos davor */
export function storedAccounts(onSwitch, own = null, onCount = () => {}) {
  const list = h('div.admin-list');
  const person = (a) => personRow(a, small(t('accounts.switch'), () => onSwitch(a.id)), h('button.icon-btn.danger', {
    type: 'button', title: t('common.remove'), 'aria-label': `${t('common.remove')}: ${a.username}`,
    onClick: async () => {
      const ok = await confirmDialog({ title: t('accounts.removeTitle', { name: a.username }), text: t('accounts.removeText'), confirmLabel: t('common.remove'), danger: true });
      if (ok && await guard(() => api.forgetAccount(a.id).then(() => true))) {
        forgetDrafts(a.id);
        load();
      }
    },
  }, icon('x')));
  const show = (accounts) => {
    list.replaceChildren(...[own, ...accounts.map(person)].filter(Boolean));
    onCount(accounts.length);
  };
  async function load() {
    store.accounts = await api.listAccounts().catch(() => []);
    show(store.accounts);
  }
  show(store.accounts);
  load();
  return list;
}

const personRow = (a, ...controls) => h('div.admin-row', null,
  h('div.row-main', null, avatarEl(userAvatarUrl(a, 64), a.global_name || a.username, a.id),
    h('span.row-name', null, a.global_name || a.username, h('small', { text: `@${a.username}` }))), controls);

/** Konten auf diesem Gerät: wechseln, hinzufügen, entfernen. */
export function accountsGroup({ onLogout, onAdd, onSwitch }) {
  const own = store.me ? personRow(store.me, h('button.btn.small.danger', { type: 'button', onClick: () => onLogout() }, icon('logout'), t('account.logout'))) : null;
  return group(t('accounts.title'), storedAccounts(onSwitch, own),
    h('div.inline.pad', null, h('button.btn.small', { type: 'button', onClick: () => onAdd() }, icon('plus'), t('accounts.add'))));
}

// ------------------------------------------- Datenschutz (bei Discord)

const FIND = { phone: 2, email: 4 };

/** Einstellungen, die Discord für das Konto speichert (gelten auf allen Geräten). */
export function discordPrivacy() {
  const el = h('div', null, group(t('privacy.title'), h('div.panel-empty', null, h('span.spinner'))));
  const save = (body) => api.request('updatePrivacy', { body });
  const select = (options, value, onPick) => {
    const s = selectInput(options, value);
    s.classList.add('narrow');
    s.addEventListener('change', async () => {
      s.disabled = true;
      if (!(await guard(() => onPick(s.value).then(() => true)))) s.value = String(value);
      else value = s.value;
      s.disabled = false;
    });
    return s;
  };

  async function load() {
    let p;
    let c;
    try {
      [p, c] = await Promise.all([api.request('privacy'), api.request('consent').catch(() => null)]);
    } catch (err) {
      el.replaceChildren(group(t('privacy.title'), h('div.panel-empty', null, h('p', { text: errorText(err) }), small(t('common.retry'), load))));
      return;
    }
    const closed = new Set(p.restricted_guilds || []);
    const source = p.friend_source_flags || {};
    let find = p.friend_discovery_flags || 0;
    const findRow = (key) => switchRow(t(`privacy.find.${key}`), null, !!(find & FIND[key]), async (on) => {
      const next = on ? find | FIND[key] : find & ~FIND[key];
      await save({ friend_discovery_flags: next });
      find = next;
    }).row;
    const consentRow = (key) => (c && c[key] ? switchRow(t(`privacy.consent.${key}`), t(`privacy.consent.${key}Hint`), c[key].consented,
      (on) => api.request('updateConsent', { body: { grant: on ? [key] : [], revoke: on ? [] : [key] } }).then(() => true)).row : null);
    const servers = h('details.fold', null, h('summary', { text: t('privacy.dmServers') }),
      h('div.admin-list', null, store.guilds.map((g) => {
        const { row: r } = switchRow(g.name, null, !closed.has(g.id), async (on) => {
          const next = new Set(closed);
          if (on) next.delete(g.id);
          else next.add(g.id);
          await save({ restricted_guilds: [...next] });
          if (on) closed.delete(g.id);
          else closed.add(g.id);
        });
        return h('div.plain-row', null, r);
      })));

    el.replaceChildren(...[
      group(t('privacy.title'), h('p.hint', { text: t('privacy.hint') }),
        switchRow(t('privacy.dms'), t('privacy.dmsHint'), !p.default_guilds_restricted, (on) => save({ default_guilds_restricted: !on }).then(() => true)).row,
        store.guilds.length ? servers : null,
        row(t('privacy.filter'), t('privacy.filterHint'), select([0, 1, 2].map((v) => [v, t(`privacy.filter.${v}`)]), p.explicit_content_filter ?? 1, (v) => save({ explicit_content_filter: Number(v) }))),
        switchRow(t('privacy.activity'), t('privacy.activityHint'), p.show_current_game, (on) => save({ show_current_game: on }).then(() => true)).row),
      group(t('privacy.friends'),
        row(t('privacy.whoAdds'), null, select(['all', 'mutual', 'friends', 'guilds', 'none'].map((v) => [v, t(`privacy.who.${v}`)]),
          source.all ? 'all' : source.mutual_friends ? (source.mutual_guilds ? 'mutual' : 'friends') : source.mutual_guilds ? 'guilds' : 'none',
          (v) => save({ friend_source_flags: { all: v === 'all', mutual_friends: ['all', 'mutual', 'friends'].includes(v), mutual_guilds: ['all', 'mutual', 'guilds'].includes(v) } }))),
        findRow('email'), findRow('phone')),
      c ? group(t('privacy.data'), h('p.hint', { text: t('privacy.dataHint') }), consentRow('usage_statistics'), consentRow('personalization')) : null,
    ].filter(Boolean));
  }
  load();
  return el;
}
