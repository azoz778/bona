/**
 * Pages of the easy staff sign-in (2026-12-13 easy-staff-sign-in design §4-§9): the new-device alert link's pages,
 * the Google / Zoho / Microsoft result pages, the phone's QR approve pages, My devices, and the owner's People extras
 * and Sign-ins tab. Everything is server-rendered and escaped; no page here carries a script of its own.
 *
 * The signed-out pages use the login page's own frame (no menu, the "Bona" heading, "Private dashboard" footer).
 */
import { esc, layout, passkeyList, postButton, agoSince, scrollTable } from './render.mjs';
import { riyadhShort } from './devices.mjs';

const shell = (title, inner) => layout({
  title,
  chrome: false,
  body: `<div class="login"><h1>Bona</h1>${inner}<footer>Private dashboard</footer></div>`,
});
const BACK_TO_LOGIN = '<p class="muted" style="margin-top:1rem"><a href="/dashboard/login">Back to sign in</a></p>';
const form = (action, label, { alt = false, fields = {} } = {}) => `<form method="post" action="${esc(action)}">
  <input type="hidden" name="_dash" value="1">${Object.entries(fields).map(([k, v]) => `
  <input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('')}
  <button type="submit"${alt ? ' class="alt"' : ''}>${esc(label)}</button>
</form>`;
/** "13 Dec 21:40 Riyadh time", or nothing for a missing time. */
export const riyadhAt = (ms) => (Number.isFinite(Number(ms)) && Number(ms) > 0 ? `${riyadhShort(ms)} Riyadh time` : '');

/* ------------------------------------------------------------------ */
/* The new-device alert link (§7)                                     */
/* ------------------------------------------------------------------ */

/** A GET of a live alert link: what happened, and one button. A link preview stops here. */
export function alertPage({ action, label, at }) {
  return shell('New sign-in', `<p><b>New sign-in to your Bona dashboard</b></p>
<p>${esc(label || 'A browser')}${at ? `, ${esc(riyadhAt(at))}` : ''}.</p>
<p class="muted">If this was not you, sign that device out now.</p>
${form(action, 'Sign out that device')}`);
}

/** After the one session was signed out: offer every device, for ten minutes. */
export function alertDonePage({ allAction }) {
  return shell('Signed out', `<div class="ok">Signed out. That device can no longer open the dashboard.</div>
<p class="muted">Was it not you at all? Sign out every device, this one too. You then sign in again with a new code.</p>
${form(allAction, 'Sign out all my devices', { alt: true })}`);
}

/** The link again within its ten minutes, after the first sign-out. */
export function alertAllPage({ allAction }) {
  return shell('Sign out everywhere', `<p>That sign-in is no longer active.</p>
<p class="muted">To be safe, you can sign out every device, this one too. You then sign in again with a new code.</p>
${form(allAction, 'Sign out all my devices', { alt: true })}`);
}

export const alertAllDonePage = () => shell('Signed out everywhere',
  `<div class="ok">All your devices are signed out.</div><p class="muted">Sign in again with a new code.</p>${BACK_TO_LOGIN}`);
export const alertGonePage = () => shell('Link expired', `<div class="err">This link no longer works.</div>${BACK_TO_LOGIN}`);
export const limitedPage = () => shell('Too many tries', '<div class="err">Too many tries from this network. Wait a few minutes, then try again.</div>');

/* ------------------------------------------------------------------ */
/* Google / Zoho / Microsoft results (§4)                              */
/* ------------------------------------------------------------------ */

const OAUTH_TEXT = {
  cancelled: ['Sign-in cancelled', 'muted', 'Sign-in was cancelled. Nothing changed.'],
  expired: ['Sign-in expired', 'err', 'This sign-in has expired. Try again.'],
  failed: ['Sign-in failed', 'err', 'That did not work. Try again, or use the WhatsApp code.'],
  not_on_team: ['Not on the team', 'err', 'This account is not on the team. Ask your manager to add it.'],
  refused: ['Sign-in refused', 'err', 'This account cannot sign in here. Ask your manager.'],
  zoho_region: ['Sign-in refused', 'err', 'Only Zoho accounts at zoho.com can sign in here.'],
  link_session: ['Sign in first', 'err', 'Your session has ended. Sign in, then connect the account again.'],
};

/** The one page a Google / Zoho / Microsoft round ends on when it does not sign anyone in. */
export function oauthPage(kind) {
  const [title, tone, text] = Object.hasOwn(OAUTH_TEXT, kind) ? OAUTH_TEXT[kind] : OAUTH_TEXT.failed;
  return shell(title, `<${tone === 'muted' ? 'p class="muted"' : `div class="${tone}"`}>${esc(text)}</${tone === 'muted' ? 'p' : 'div'}>${BACK_TO_LOGIN}`);
}

/* ------------------------------------------------------------------ */
/* QR sign-in: the phone's pages (§5)                                 */
/* ------------------------------------------------------------------ */

/** Signed out on the phone: sign in here first. The QR lives two minutes, so the computer shows a new one. */
export const qrSignInFirstPage = () => shell('Sign in first',
  `<p><b>Sign in on this phone first, then scan again.</b></p>
<p class="muted">The computer shows a new code every two minutes.</p>
<p style="margin-top:1rem"><a href="/dashboard/login">Sign in on this phone</a></p>`);

/** Signed in on the phone: approve the computer that asked, or cancel. */
export function qrApprovePage({ action, label, at }) {
  return shell('Sign in on the computer?', `<p><b>Sign in on the computer?</b></p>
<p>${esc(label || 'A browser')}${at ? `, asked at ${esc(riyadhAt(at))}` : ''}.</p>
<p class="muted">Approve only if you are looking at that screen yourself right now.</p>
${form(`${action}/approve`, 'Approve')}
<div style="height:10px"></div>
${form(`${action}/cancel`, 'Cancel', { alt: true })}`);
}

export const qrDonePage = () => shell('Approved', '<div class="ok">Approved. The computer is signing in.</div>');
export const qrCancelledPage = () => shell('Cancelled', `<p class="muted">Cancelled. The computer was not signed in.</p>`);
export const qrGonePage = () => shell('Code expired', `<div class="err">This code has expired. Scan the new one on the computer.</div>`);

/* ------------------------------------------------------------------ */
/* My devices (§8)                                                     */
/* ------------------------------------------------------------------ */

const METHOD_WORDS = {
  code: 'WhatsApp code', link: 'WhatsApp link', qr: 'QR code', passkey: 'Face ID',
  google: 'Google', zoho: 'Zoho', microsoft: 'Microsoft', alert: 'Alert link',
};
/** How a session started, in plain words; a session from before this list has no method. */
export const methodWords = (m) => (typeof m === 'string' && Object.hasOwn(METHOD_WORDS, m) ? METHOD_WORDS[m] : 'Not recorded');
const PROVIDER_LABEL = { google: 'Google', zoho: 'Zoho', microsoft: 'Microsoft' };
const providerWord = (p) => (Object.hasOwn(PROVIDER_LABEL, p) ? PROVIDER_LABEL[p] : 'Account');
const lastUsed = (now, ts) => {
  const a = agoSince(now, ts);
  return a === '—' ? 'not used since' : a === 'just now' ? 'used just now' : `last used ${a} ago`;
};

export const ACCOUNT_OK = Object.freeze({
  connected_google: 'Google connected. You can now sign in with it.',
  connected_zoho: 'Zoho connected. You can now sign in with it.',
  connected_microsoft: 'Microsoft connected. You can now sign in with it.',
  signed_out: 'That device is signed out.',
  signed_out_others: 'Every other device is signed out.',
  identity_removed: 'Removed.',
  passkey_added: 'Face ID is set up on this device.',
  passkey_removed: 'Removed.',
});
export const ACCOUNT_ERRORS = Object.freeze({
  identity_taken: 'That account is already connected to someone else on the team.',
  identity_limit: 'You already have three accounts of that kind. Remove one first.',
  identity_no_user: 'That did not work. Sign in again, then try once more.',
  identity_bad_input: 'That did not work. Sign in again, then try once more.',
  identity_not_found: 'That account is no longer connected.',
  session_not_found: 'That device is no longer signed in.',
  passkey_not_found: 'That Face ID is no longer set up.',
});

/** A person's own linked accounts, each with Remove; `from` is where Remove comes back to (account or people). */
export function identityList(identities, { from = 'account', user = null } = {}) {
  const list = Array.isArray(identities) ? identities : [];
  if (!list.length) return '<p class="muted">No Google, Zoho or Microsoft account connected.</p>';
  // From People, the member's id rides along: Remove only deletes the row while it is still that member's.
  const extra = from === 'people' && typeof user === 'string' && user ? { user } : {};
  return `<ul class="pkl">${list.map((r) => `<li><b>${esc(providerWord(r.provider))}</b><span class="muted">${esc(
    [r.email, r.created ? `added ${riyadhAt(r.created)}` : null].filter(Boolean).join(' · '))}</span>${
    postButton('/v1/admin/account/identity/remove', 'Remove', { id: r.id, from, ...extra })}</li>`).join('')}</ul>`;
}

/**
 * `/dashboard/account`: the signed-in person's own sessions, Face IDs and linked accounts, with sign-out, remove and
 * connect. `providers`: the configured ones ({ name, label }) for the Connect links.
 */
export function accountPage({ me, sessions = [], passkeys = [], identities = [], providers = [], ok = null, error = null, now = Date.now() }) {
  const okText = typeof ok === 'string' && Object.hasOwn(ACCOUNT_OK, ok) ? ACCOUNT_OK[ok] : null;
  const errText = typeof error === 'string' && Object.hasOwn(ACCOUNT_ERRORS, error) ? ACCOUNT_ERRORS[error] : null;
  const rows = (Array.isArray(sessions) ? sessions : []).map((r) => `<li><b>${esc(r.label || 'Browser on a device')}</b>${
    r.current ? ' <span class="sgntag">This device</span>' : ''}<span class="muted">${esc(
    `${methodWords(r.method)} · signed in ${riyadhAt(r.created) || '—'} · ${lastUsed(now, r.last_used)}`)}</span>${
    r.current ? '' : postButton('/v1/admin/account/signout', 'Sign out', { sid: r.sid })}</li>`);
  const others = (Array.isArray(sessions) ? sessions : []).some((r) => !r.current);
  const connect = (Array.isArray(providers) ? providers : []).map((p) =>
    `<a class="btn" href="/dashboard/login/oauth/${esc(p.name)}/start?mode=link">Connect ${esc(p.label)}</a>`).join(' ');
  const body = `${okText ? `<div class="ok">${esc(okText)}</div>` : ''}${errText ? `<div class="err">${esc(errText)}</div>` : ''}
<section class="card cp">
  <div class="hd"><div><h2>Signed in on</h2><div class="s">Every browser where you are signed in. Sign out any you do not know.</div></div></div>
  <ul class="pkl">${rows.join('')}</ul>
  ${others ? postButton('/v1/admin/account/signout-others', 'Sign out all other devices') : ''}
</section>
<section class="card cp">
  <div class="hd"><div><h2>Face ID and fingerprint</h2><div class="s">Sign in on this device without a code.</div></div></div>
  ${passkeyList(passkeys, { from: 'account' })}
  <p><button type="button" data-pk-add data-pk-back="account" hidden>Add Face ID on this device</button></p>
  <p class="muted" data-pk-msg role="status" hidden></p>
</section>
<section class="card cp">
  <div class="hd"><div><h2>Google, Zoho and Microsoft</h2><div class="s">Sign in with one of these accounts instead of a code.</div></div></div>
  ${identityList(identities, { from: 'account' })}
  ${connect ? `<p class="sgnacts">${connect}</p>` : ''}
</section>`;
  return layout({ title: 'My devices', active: '/dashboard/account', me, subtitle: 'Where you are signed in, and how you sign in', body });
}

/* ------------------------------------------------------------------ */
/* The owner's People tab and Sign-ins tab (§8, §9)                    */
/* ------------------------------------------------------------------ */

/**
 * The sign-in part of a member's row on the People tab: last sign-in and how, how many devices are signed in with
 * "Sign out everywhere" (a confirm page; not for the owner's own row, which has My devices), the linked accounts
 * with Remove, and the sign-in emails form (up to 3). `x`: { emails, identities, sessions, last: {ts, method}|null }.
 */
export function peopleSignin(u, x = {}, { self = false } = {}) {
  const uid = encodeURIComponent(u.user_id);
  const emails = Array.isArray(x.emails) ? x.emails : [];
  const n = Number.isInteger(x.sessions) && x.sessions > 0 ? x.sessions : 0;
  const last = x.last && Number.isFinite(Number(x.last.ts))
    ? `Last sign-in ${riyadhAt(x.last.ts)}, ${methodWords(x.last.method)}` : 'No sign-in recorded yet';
  const devices = n ? `signed in on ${n} device${n === 1 ? '' : 's'}` : 'signed in nowhere';
  const everywhere = n && !self ? ` <a href="/dashboard/team/people/${uid}/signout">Sign out everywhere</a>` : '';
  const fields = [0, 1, 2].map((i) => `<input name="email${i + 1}" type="email" maxlength="254" dir="ltr" autocomplete="off" aria-label="Sign-in email ${i + 1}" value="${esc(emails[i] ?? '')}" placeholder="name@example.com">`).join('');
  return `<div class="sgn"><p class="muted">${esc(`${last} · ${devices}`)}${everywhere}</p>
<span class="muted">Google, Zoho, Microsoft</span>${identityList(x.identities, { from: 'people', user: u.user_id })}
<form method="post" action="/v1/admin/team/${esc(uid)}/emails" class="sgnmail"><input type="hidden" name="_dash" value="1"><span class="muted">Sign-in emails (a Google, Zoho or Microsoft account with one of these signs in as this person)</span>${fields}<button type="submit">Save emails</button></form></div>`;
}

/** The confirm page before signing a member out of every device. */
export function signoutEverywherePage({ me, user, sessions = 0 }) {
  const uid = encodeURIComponent(user.user_id);
  const n = Number.isInteger(sessions) && sessions > 0 ? sessions : 0;
  const body = `<p><bdi>${esc(user.name)}</bdi> is signed in on ${n} device${n === 1 ? '' : 's'}. This signs them out on all of them now. They can sign in again at once with any of their ways.</p>
${postButton(`/v1/admin/team/${uid}/signout-all`, 'Yes, sign out everywhere')} <a href="/dashboard/team/people">Cancel</a>`;
  return layout({ title: 'Sign out everywhere?', active: '/dashboard/team', me, body });
}

const RESULT_WORDS = {
  ok: 'Signed in', wrong_code: 'Wrong code', not_on_team: 'Not on the team', expired: 'Code or link expired',
  refused: 'Refused', alert_signout: 'Signed out by alert',
};
const resultWords = (r) => (Object.hasOwn(RESULT_WORDS, r) ? RESULT_WORDS[r] : 'Other');

/**
 * The Sign-ins tab (§9): newest first, 100 a page, filters person and failed only. `history`: { rows, more, page,
 * person, failedOnly }; `users`: everyone (deactivated too) for the names and the filter.
 */
export function signinsTab({ history = {}, users = [] }) {
  const rows = Array.isArray(history.rows) ? history.rows : [];
  const page = Number.isInteger(history.page) && history.page > 0 ? history.page : 0;
  const person = typeof history.person === 'string' ? history.person : '';
  const failed = history.failedOnly === true;
  const names = new Map((Array.isArray(users) ? users : []).map((u) => [u.user_id, u.name]));
  const options = [`<option value="">Everyone</option>`, ...[...names].map(([id, name]) =>
    `<option value="${esc(id)}"${id === person ? ' selected' : ''}>${esc(name)}</option>`)].join('');
  const q = (p) => {
    const s = new URLSearchParams();
    if (person) s.set('person', person);
    if (failed) s.set('failed', '1');
    if (p > 0) s.set('page', String(p));
    const t = s.toString();
    return `/dashboard/team/signins${t ? `?${t}` : ''}`;
  };
  const body = rows.map((r) => {
    const name = r.user_id && names.has(r.user_id) ? `<bdi>${esc(names.get(r.user_id))}</bdi>` : '<span class="muted">unknown</span>';
    return `<tr><td class="sgnt">${esc(riyadhShort(r.ts))}</td><td dir="auto">${name}</td><td>${esc(methodWords(r.method))}</td>` +
      `<td>${r.result === 'ok' ? '<span class="sgnok">Signed in</span>' : esc(resultWords(r.result))}</td><td>${esc(r.device_label || '—')}</td></tr>`;
  });
  const pager = [page > 0 ? `<a href="${esc(q(page - 1))}">Newer</a>` : '', history.more === true ? `<a href="${esc(q(page + 1))}">Older</a>` : '']
    .filter(Boolean).join(' · ');
  return `<h2>Sign-ins</h2>
<p class="sub">Every sign-in to this dashboard and every failed try, newest first, Riyadh time. Kept 90 days.</p>
<form method="get" action="/dashboard/team/signins" class="sgnfilter">
  <label for="h-person">Person</label><select id="h-person" name="person">${options}</select>
  <label class="sgnchk"><input type="checkbox" name="failed" value="1"${failed ? ' checked' : ''}> Failed only</label>
  <button type="submit">Show</button>
</form>
${scrollTable('<th>Time</th><th>Person</th><th>How</th><th>Result</th><th>Device</th>', body, failed ? 'No failed sign-in.' : 'No sign-in yet.')}
${pager ? `<p class="sgnacts">${pager}</p>` : ''}`;
}
