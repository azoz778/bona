// Bona dashboard sign-in helper (2026-12-13 spec §2.4, §3.3). The login pages carry no inline
// script: their CSP allows only our own files, and this is the one a signed-out page loads.
//
// 1. The code step draws a wait box (`data-wait`) while this browser's challenge is live. This
//    asks POST /dashboard/login/wait every 2 s, for at most the code's ten minutes, whether the
//    phone has approved the sign-in by the link: the server sets the session cookie itself and
//    answers where to go.
// 2. Face ID or a fingerprint: the `#pk-signin` button, shown only where the browser can use a
//    passkey. A tap asks /dashboard/login/passkey/options for a challenge, lets the device sign it
//    (navigator.credentials.get), and posts the result to /dashboard/login/passkey/verify, which
//    sets the session cookie itself and answers where to go. The page's hidden return-to
//    (`input[name="next"]`, a lead's link) goes with it; the server checks it like the forms' field.
//
// 3. The PC's QR (2026-12-13 easy-staff-sign-in design §5): on a wide screen only (860 px and more), the panel
//    (`data-qr`) asks /dashboard/login/qr/new for a QR (a data: URL of an SVG the server drew) and shows it, asks
//    /dashboard/login/qr/wait every 2 s whether a phone approved it, and takes a new QR every 2 minutes, for an hour.
//
// Every request is one same-origin JSON POST with the write marker. Only a dashboard path is ever
// followed. Nothing here writes markup; the one text it changes is set as text, and the QR is set
// as an image's address only when it is a data: URL of an SVG.
(() => {
  'use strict';
  const WAIT = '/dashboard/login/wait';
  const PK_OPTIONS = '/dashboard/login/passkey/options';
  const PK_VERIFY = '/dashboard/login/passkey/verify';
  const post = (url, body) => fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'X-Bona-Dash': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  // Only a dashboard path is followed: the server sends one, and anything else is /dashboard.
  const target = (next) => (typeof next === 'string' && /^\/dashboard(?:\/[A-Za-z0-9/_-]*)?$/.test(next) ? next : '/dashboard');

  /* ---------------- 1. the wait for a phone's approval ---------------- */

  const box = document.querySelector('[data-wait]');
  if (box) {
    const until = Date.now() + 10 * 60_000;
    const say = (text) => {
      const p = box.querySelector('p');
      if (p) p.textContent = text;
    };
    const tick = async () => {
      if (Date.now() > until) return;
      try {
        const r = await post(WAIT, {});
        if (r.ok) {
          const j = await r.json();
          if (j && j.state === 'in') {
            location.assign(target(j.next));
            return;
          }
          if (j && j.state === 'expired') {
            say('This sign-in has expired. Ask for a new code.');
            return;
          }
        }
      } catch {
        // The network blinked, or the answer was not JSON: ask again.
      }
      setTimeout(tick, 2000);
    };
    setTimeout(tick, 2000);
  }

  /* ---------------- 3. the PC's QR (wide screens only; before 2, which ends early without passkeys) ---------------- */

  const panel = document.querySelector('[data-qr]');
  const wide = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && Boolean(window.matchMedia('(min-width: 860px)').matches);
  if (panel && wide) {
    const img = panel.querySelector('img');
    const SVG_URL = 'data:image/svg+xml;base64,';
    const stopAt = Date.now() + 60 * 60_000;
    // The page's hidden return-to (a lead's link), as the passkey sends it; the server checks it.
    const field = document.querySelector('input[name="next"]');
    const body = field && typeof field.value === 'string' && field.value ? { next: field.value } : {};
    let due = 0;
    const fresh = async () => {
      const r = await post('/dashboard/login/qr/new', {});
      const j = r.ok ? await r.json() : null;
      if (!j || typeof j.img !== 'string' || j.img.indexOf(SVG_URL) !== 0) throw new Error('qr');
      if (img) {
        img.src = j.img;
        img.hidden = false;
      }
      panel.hidden = false;
      // 7 s before the server's two minutes. The server takes an approval until 10 s before the end (qr-login.mjs
      // QR_LAST_MS); this page polls every 2 s, so it still collects one made just before that, and only the last 3 s of
      // a code show the phone the expired page. Renewing earlier would leave a late approval with nobody to collect it.
      due = Date.now() + (typeof j.ttl === 'number' && j.ttl > 30000 ? j.ttl : 120000) - 7000;
    };
    const loop = async () => {
      if (Date.now() > stopAt) {
        panel.hidden = true;
        return;
      }
      try {
        if (Date.now() >= due) {
          await fresh();
        } else {
          const r = await post('/dashboard/login/qr/wait', body);
          const j = r.ok ? await r.json() : null;
          if (j && j.state === 'in') {
            location.assign(target(j.next));
            return;
          }
          if (j && j.state === 'expired') due = 0;
        }
      } catch {
        // Offline, refused or not JSON: try again in 2 s.
      }
      setTimeout(loop, 2000);
    };
    loop();
  }

  /* ---------------- 2. Face ID / fingerprint ---------------- */

  const btn = document.querySelector('#pk-signin');
  const can = typeof window !== 'undefined' && typeof window.PublicKeyCredential === 'function'
    && typeof navigator !== 'undefined' && Boolean(navigator.credentials) && typeof navigator.credentials.get === 'function';
  if (!btn || !can) return;
  const msg = document.querySelector('#pk-msg');
  const FAILED = 'That did not work. Use the WhatsApp code.';
  /** base64url text → bytes. */
  const bytes = (s) => {
    const raw = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
    return out;
  };
  /** bytes (an ArrayBuffer or a view) → base64url text. */
  const text = (buf) => {
    const u = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < u.length; i += 1) s += String.fromCharCode(u[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };
  let busy = false;
  const signIn = async () => {
    if (busy) return;
    busy = true;
    btn.disabled = true;
    if (msg) msg.hidden = true;
    try {
      const r = await post(PK_OPTIONS, {});
      const o = r.ok ? await r.json() : null;
      const pk = o && o.publicKey;
      if (!pk || typeof pk.challenge !== 'string' || typeof pk.rpId !== 'string') throw new Error('options');
      // Discoverable credentials: the device offers its own passkeys for this site; no list is sent either way.
      const cred = await navigator.credentials.get({ publicKey: {
        challenge: bytes(pk.challenge), rpId: pk.rpId, userVerification: 'required', allowCredentials: [],
        timeout: typeof pk.timeout === 'number' ? pk.timeout : 120000,
      } });
      const res = cred && cred.response;
      if (!res) throw new Error('none');
      const body = {
        credId: text(cred.rawId), clientDataJSON: text(res.clientDataJSON), authenticatorData: text(res.authenticatorData),
        signature: text(res.signature), userHandle: res.userHandle ? text(res.userHandle) : null,
      };
      // Where the login was going: the page's hidden return-to, when it has one.
      const next = document.querySelector('input[name="next"]');
      if (next && typeof next.value === 'string' && next.value) body.next = next.value;
      const v = await post(PK_VERIFY, body);
      const j = v.ok ? await v.json() : null;
      if (j && j.ok === true) {
        location.assign(target(j.next));
        return;
      }
      throw new Error('refused');
    } catch {
      // Cancelled, no passkey here, refused or offline: one message, and the code still works.
      if (msg) {
        msg.textContent = FAILED;
        msg.hidden = false;
      }
    }
    busy = false;
    btn.disabled = false;
  };
  btn.hidden = false;
  btn.addEventListener('click', signIn);
})();
