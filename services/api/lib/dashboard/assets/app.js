/*
 * The Bona dashboard's one script (design §5, Phase 3). Everything works without it; it adds:
 *
 *   1. Phone alerts. Registers the service worker (/dashboard/sw.js, scope /dashboard/) when
 *      the page carries the server's push key. The Inbox page's "Phone alerts" panel turns
 *      alerts on (pushManager.subscribe, called straight from the click: iOS needs the tap)
 *      or off for THIS device. A device that already has alerts posts its subscription again
 *      on every page, which binds it to the current login (a new login after the old one
 *      expired brings its alerts back). On an iPhone outside the Home-Screen app it explains
 *      how to add it first (iOS 16.4 or later).
 *   2. Live refresh. The Inbox list and a thread carry a pulse URL and the token they were
 *      drawn from; every 15 s while visible (and at once on coming back) the token is asked
 *      again. A changed page is fetched again — by its own link, never by re-posting a form
 *      — only when no text box or field on it holds words or focus (a half-typed reply, a
 *      number being typed into "Add chat"); otherwise a note says there is something new,
 *      and the draft is never touched. A page the person is already leaving is left alone.
 *   3. A tapped alert. The service worker asks this page before anything moves, in two
 *      steps: `bona:open` (may you go?) — with nothing being typed the page says yes; else
 *      it says no and shows its "new activity" note with the chat's link, and the worker
 *      leaves it be — then `bona:go`, and only on that does the page navigate (checking
 *      again first). A draft is never navigated over, and only our own /dashboard/push/open
 *      is ever followed.
 *   4. Face ID / fingerprint. Where the browser can make a passkey, it shows the Desk's offer
 *      and the Setup page's add button; a tap registers a passkey for the signed-in person
 *      (/v1/admin/passkeys/options, then /v1/admin/passkeys) and opens Setup.
 *   5. The Call button (owner only, while "Call from the dashboard" is on). A tap posts the
 *      lead's or call's id (never a number) to /v1/admin/dial and opens Bona's phone page with
 *      the 2-minute ticket the server returns in its fragment; the button is locked 5 s after
 *      each tap, and a refusal is said in words under it.
 *
 * No inline code anywhere (the CSP allows only this file), no HTML built from strings,
 * nothing stored in the browser. Every write carries X-Bona-Dash: 1, like every dashboard write.
 */
(function () {
  'use strict';

  var PULSE_MS = 15000;
  var headers = { 'Content-Type': 'application/json', 'X-Bona-Dash': '1' };
  function post(path, body) {
    return fetch(path, { method: 'POST', headers: headers, body: JSON.stringify(body), credentials: 'same-origin' });
  }

  /* ---------------- the phone menu ---------------- */

  // On a phone the menu is one line that scrolls sideways: bring the current page's item into
  // view, so the person sees where they are. A desktop rail does not scroll and is left alone.
  var railnav = document.querySelector('.railnav');
  if (railnav && railnav.scrollWidth > railnav.clientWidth) {
    var current = document.querySelector('.railnav a.on');
    if (current && typeof current.scrollIntoView === 'function') current.scrollIntoView({ block: 'nearest', inline: 'center' });
  }

  /* ---------------- live refresh ---------------- */

  // A navigation the person started (a tap on Send, a link) must never be raced by a reload.
  // iOS Safari never fires beforeunload, so pagehide, a submitted form and a tap on one of
  // our own links count too (capture: before any handler could stop them; a tap that opens
  // a new tab — a modifier key, a middle button, target=_blank — leaves this page where it
  // is). A page brought back from the back-forward cache is not leaving any more: pageshow
  // fires on every restore and clears the flag.
  var leaving = false;
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('beforeunload', function () { leaving = true; });
    window.addEventListener('pagehide', function () { leaving = true; });
    window.addEventListener('pageshow', function () { leaving = false; });
    document.addEventListener('submit', function () { leaving = true; }, true);
    document.addEventListener('click', function (e) {
      if (e.defaultPrevented || e.button > 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      var link = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (link && link.origin === location.origin && link.target !== '_blank') leaving = true;
    }, true);
  }

  /**
   * Any field with words in it, or the one being typed in — or a select being picked from
   * (it holds no words, but a reload would drop the pick): the page holds a draft.
   */
  function drafting() {
    /* `data-bona-busy`: the inbox's Attach / Voice tools hold a file, a send or a recording; a reload would drop it. */
    if (document.querySelector('[data-bona-busy]')) return true;
    var active = document.activeElement;
    var fields = document.querySelectorAll('textarea, input:not([type]), input[type=text], input[type=tel], input[type=search]');
    if (Array.prototype.some.call(fields, function (f) { return f.value.trim() !== '' || active === f; })) return true;
    return Boolean(active && typeof active.tagName === 'string' && active.tagName.toUpperCase() === 'SELECT');
  }

  /** The page must not be moved: it is already going somewhere, or something is being typed. */
  function busy() { return leaving || drafting(); }

  /**
   * Point the "new activity" note at `href` and show it. A page that has no note of its own
   * (Leads with a search typed, a lead record with an unfinished note) gets one, built from
   * DOM nodes — never from an HTML string — at the top of its content, so a tap that finds
   * the page busy is never lost.
   */
  function noteWithLink(href) {
    var note = document.querySelector('[data-pulse-note]');
    if (note) {
      var link = note.querySelector ? note.querySelector('a') : null;
      if (link) { link.href = href; link.textContent = (link.dataset && link.dataset.open) || 'open it'; }
      note.hidden = false;
      return;
    }
    var p = document.createElement('p');
    p.className = 'flash';
    p.setAttribute('data-pulse-note', '');
    p.appendChild(document.createTextNode('New Bona message — '));
    var a = document.createElement('a');
    a.href = href;
    a.textContent = 'open it';
    p.appendChild(a);
    p.appendChild(document.createTextNode('.'));
    var host = document.querySelector('.content') || document.body;
    if (!host) return;
    host.insertBefore(p, host.firstChild || null);
    p.hidden = false;
  }

  // A tapped alert (sw.js `notificationclick`): two steps over the worker's port. `bona:open`
  // asks; the page navigates only on the `bona:go` that follows a yes, and looks again then.
  // The one address ever followed is our own /dashboard/push/open on this origin: an exact
  // allowlist, so no message can send the page anywhere else.
  if (typeof navigator !== 'undefined' && navigator.serviceWorker && navigator.serviceWorker.addEventListener) {
    navigator.serviceWorker.addEventListener('message', function (e) {
      var d = e.data;
      var port = e.ports && e.ports[0];
      if (!d || d.type !== 'bona:open' || typeof d.url !== 'string' || !port) return;
      var u;
      try { u = new URL(d.url, location.origin); } catch (err) { return; }
      if (u.origin !== location.origin || u.pathname !== '/dashboard/push/open') return;
      if (busy()) {
        noteWithLink(u.href);
        port.postMessage({ ok: false });
        return;
      }
      port.onmessage = function (ev) {
        if (!ev.data || ev.data.type !== 'bona:go') return;
        if (busy()) { noteWithLink(u.href); return; }
        leaving = true;
        location.assign(u.href);
      };
      port.postMessage({ ok: true });
    });
  }

  // The page's own address, read once from its note before anything can repoint the note
  // at a tapped alert's chat (`noteWithLink`): what a refresh goes to, never that chat.
  var noteEl = document.querySelector('[data-pulse-note]');
  var refreshHref = noteEl ? ((noteEl.querySelector && noteEl.querySelector('a')) || {}).href || null : null;

  var pulse = document.querySelector('[data-pulse]');
  if (pulse && pulse.dataset && pulse.dataset.pulse) {
    var asking = false;
    var check = async function () {
      if (asking || document.visibilityState !== 'visible') return;
      asking = true;
      try {
        var res = await fetch(pulse.dataset.pulse, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
        if (!res.ok) return;
        var body = await res.json();
        if (!body || typeof body.token !== 'string' || body.token === pulse.dataset.pulseToken) return;
        var note = document.querySelector('[data-pulse-note]');
        if (drafting()) {
          if (note) note.hidden = false;
          return;
        }
        if (leaving) return;
        // The page's own GET address (its note's link as drawn): a thread drawn by a refused
        // reply (a POST) is fetched again, not re-posted with a "confirm resubmission" prompt.
        if (refreshHref) location.replace(refreshHref);
        else location.reload();
      } catch (e) {
        /* offline for a moment: the next pulse asks again */
      } finally {
        asking = false;
      }
    };
    setInterval(check, PULSE_MS);
    document.addEventListener('visibilitychange', check);
  }

  /* ---------------- phone alerts ---------------- */

  var keyMeta = document.querySelector('meta[name="bona-push-key"]');
  var pushKey = keyMeta ? keyMeta.content : '';
  var panel = document.querySelector('[data-alerts]');
  var text = document.querySelector('[data-alerts-text]');
  var onBtn = document.querySelector('[data-alerts-on]');
  var offBtn = document.querySelector('[data-alerts-off]');
  var supported = typeof navigator !== 'undefined' && 'serviceWorker' in navigator
    && typeof window !== 'undefined' && 'PushManager' in window && 'Notification' in window;
  var ios = typeof navigator !== 'undefined' && (/iPad|iPhone|iPod/.test(navigator.userAgent || '')
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
  var standalone = typeof window !== 'undefined' && ((window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
    || navigator.standalone === true);
  var registration = null;

  var WORDS = {
    on: 'Alerts are on for this device.',
    off: 'Get a notification on this device when a client writes in the Bona inbox.',
    denied: 'Notifications are blocked for this site. Allow them in the browser settings, then reload this page.',
    ios: 'On iPhone: tap Share, then "Add to Home Screen". Open Bona from the Home Screen, sign in there, and turn alerts on (iOS 16.4 or later).',
    iosOld: 'Alerts need iOS 16.4 or later.',
    unsupported: 'This browser cannot show alerts.',
    error: 'Alerts could not be turned on. Try again, or reload the page.',
    offFailed: 'Alerts could not be turned off on this device — try again.',
  };
  function show(state) {
    if (!panel) return;
    panel.hidden = false;
    // A page of the new look brings its own words (`data-w-…`), in its language.
    if (text) text.textContent = (panel.getAttribute && panel.getAttribute('data-w-' + state.toLowerCase())) || WORDS[state] || '';
    if (onBtn) onBtn.hidden = !(state === 'off' || state === 'error');
    if (offBtn) offBtn.hidden = !(state === 'on' || state === 'offFailed');
  }

  function keyBytes(b64u) {
    var pad = '='.repeat((4 - (b64u.length % 4)) % 4);
    var raw = atob((b64u + pad).replace(/-/g, '+').replace(/_/g, '/'));
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
    return out;
  }
  function plain(sub) {
    var j = sub.toJSON();
    return { endpoint: j.endpoint, keys: { p256dh: j.keys && j.keys.p256dh, auth: j.keys && j.keys.auth } };
  }

  async function turnOn() {
    if (!registration) return show('error');
    try {
      // Called first thing in the click: Safari asks for permission only inside the tap.
      var sub = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(pushKey) });
      var res = await post('/v1/admin/push/subscribe', plain(sub));
      if (res.ok) return show('on');
      // The server will never push to what it refused (an endpoint or keys it does not
      // take): drop it, so the next tap subscribes afresh instead of re-posting the same.
      if (res.status === 400) { try { await sub.unsubscribe(); } catch (e) { /* nothing worth keeping */ } }
      show('error');
    } catch (e) {
      show(Notification.permission === 'denied' ? 'denied' : 'error');
    }
  }
  /** The browser's subscription, or null when it truly has none; throws when it cannot say. */
  function subscription() {
    if (!registration) throw new Error('no registration');
    return registration.pushManager.getSubscription();
  }
  async function turnOff() {
    // Only a lookup that answers — null included — proves anything; one that fails proves
    // nothing, and "off" is not said on nothing.
    var sub;
    try { sub = await subscription(); } catch (e) { return show('offFailed'); }
    var gone = true; // nothing subscribed: nothing to turn off
    if (sub) {
      // The server first, whatever the browser then says: it must forget the row even if the
      // browser will not let go (it forgets anyway at logout, or when the push service says
      // the device is gone). Then the browser — and only its own word counts: the endpoint
      // stays live at the push service until it is unsubscribed, so "off" is not said until
      // it says so. `unsubscribe()` answers false for a subscription that was already
      // inactive; alerts are off then too, and a fresh lookup finding nothing proves it.
      try { await post('/v1/admin/push/unsubscribe', { endpoint: sub.endpoint }); } catch (e) { /* told next time */ }
      var r = false;
      try { r = await sub.unsubscribe(); } catch (e) { r = false; }
      gone = r === true;
      if (!gone) { try { gone = !(await subscription()); } catch (e) { gone = false; } }
    }
    show(gone ? 'off' : 'offFailed');
  }
  if (onBtn) onBtn.addEventListener('click', turnOn);
  if (offBtn) offBtn.addEventListener('click', turnOff);

  /** The worker is registered: say what this device has, and bind an existing subscription to this login (P3-5). */
  async function sync(reg) {
    registration = reg;
    if (Notification.permission === 'denied') return show('denied');
    var sub = null;
    try { sub = await reg.pushManager.getSubscription(); } catch (e) { sub = null; }
    if (!sub || Notification.permission !== 'granted') return show('off');
    try {
      var res = await post('/v1/admin/push/subscribe', plain(sub));
      return show(res.ok ? 'on' : 'off');
    } catch (e) {
      // The browser holds a granted subscription; the server hears of it on the next load.
      return show('on');
    }
  }

  if (pushKey) {
    if (!supported) {
      show(ios ? (standalone ? 'iosOld' : 'ios') : 'unsupported');
    } else {
      // Only the registration itself failing means this browser cannot do alerts; what
      // follows it (`sync`) answers for its own errors, and anything it did not foresee
      // leaves the panel offering to turn alerts on rather than blank.
      navigator.serviceWorker.register('/dashboard/sw.js', { scope: '/dashboard/' })
        .then(sync, function () { show('unsupported'); })
        .catch(function () { show('off'); });
    }
  }

  /* ---------------- Face ID / fingerprint (2026-12-13 spec §3.2, §3.4) ---------------- */

  // The Desk's offer and the Setup page's "Add Face ID on this device" stay hidden unless this
  // browser can make a passkey. A tap asks the server for creation options, lets the device make
  // the passkey (navigator.credentials.create, straight from the tap: Safari needs it), and posts
  // the result; the Setup page then lists it. Nothing is navigated to on a failure.
  var pkSupported = typeof window !== 'undefined' && typeof window.PublicKeyCredential === 'function'
    && typeof navigator !== 'undefined' && Boolean(navigator.credentials) && typeof navigator.credentials.create === 'function';
  if (pkSupported) {
    var pkButtons = Array.prototype.filter.call(document.querySelectorAll('[data-pk-add]') || [], function (b) {
      return b && typeof b.addEventListener === 'function';
    });
    var pkOffer = document.querySelector('[data-pk-offer]');
    var pkMsg = document.querySelector('[data-pk-msg]');
    var pkBusy = false;
    /** bytes (an ArrayBuffer or a view) → base64url text. */
    var pkText = function (buf) {
      var u = new Uint8Array(buf);
      var s = '';
      for (var i = 0; i < u.length; i += 1) s += String.fromCharCode(u[i]);
      return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    };
    var pkFailed = function () {
      if (pkMsg) {
        pkMsg.textContent = 'Face ID was not set up. Try again.';
        pkMsg.hidden = false;
      }
    };
    var addPasskey = async function (e) {
      var btn = e && e.currentTarget;
      if (pkBusy) return;
      pkBusy = true;
      if (btn) btn.disabled = true;
      if (pkMsg) pkMsg.hidden = true;
      try {
        var r = await post('/v1/admin/passkeys/options', {});
        var o = r.ok ? await r.json() : null;
        var pk = o && o.publicKey;
        if (!pk || typeof pk.challenge !== 'string' || !pk.user || typeof pk.user.id !== 'string' || !pk.rp) throw new Error('options');
        var exclude = Array.isArray(pk.excludeCredentials) ? pk.excludeCredentials : [];
        var cred = await navigator.credentials.create({ publicKey: {
          challenge: keyBytes(pk.challenge),
          rp: { id: pk.rp.id, name: pk.rp.name },
          user: { id: keyBytes(pk.user.id), name: pk.user.name, displayName: pk.user.displayName },
          pubKeyCredParams: Array.isArray(pk.pubKeyCredParams) ? pk.pubKeyCredParams : [],
          authenticatorSelection: pk.authenticatorSelection,
          attestation: 'none',
          excludeCredentials: exclude.map(function (c) { return { type: 'public-key', id: keyBytes(c.id) }; }),
          timeout: typeof pk.timeout === 'number' ? pk.timeout : 120000,
        } });
        var res = cred && cred.response;
        if (!res) throw new Error('none');
        var saved = await post('/v1/admin/passkeys', {
          clientDataJSON: pkText(res.clientDataJSON), attestationObject: pkText(res.attestationObject),
        });
        var j = saved.ok ? await saved.json() : null;
        if (j && j.ok === true) {
          // Back to the page the button is on: My devices (data-pk-back="account"), else Setup.
          var back = btn && typeof btn.getAttribute === 'function' && btn.getAttribute('data-pk-back') === 'account'
            ? '/dashboard/account' : '/dashboard/integrations';
          location.assign(back + '?ok=passkey_added');
          return;
        }
        throw new Error('refused');
      } catch (err) {
        // Cancelled, already on this device, refused or offline: one message, try again.
        pkFailed();
      }
      pkBusy = false;
      if (btn) btn.disabled = false;
    };
    if (pkOffer) pkOffer.hidden = false;
    pkButtons.forEach(function (b) {
      b.hidden = false;
      b.addEventListener('click', addPasskey);
    });
  }

  /* ---------------- the Call button (2026-12-18 design §4.2) ---------------- */

  // The server draws the buttons hidden, only for the owner while calling is on; each carries `data-dial` ("lead" or
  // "call") and the id. The server looks the number up itself. Only an https address whose fragment is `#call=dial1.`
  // is ever followed: Bona's phone page, which needs its own sign-in on this device and checks the ticket again.
  var DIAL_LOCK_MS = 5000;
  var DIAL_URL = /^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?\/#call=dial1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
  var DIAL_WORDS = {
    off: 'Calling from the dashboard is off.',
    too_many: 'Too many calls. Wait a few minutes.',
    no_number: 'No number that Bona\u2019s line can call.',
  };
  var DIAL_FAILED = 'Could not start the call.';
  var dialKind = function (b) { return b && typeof b.getAttribute === 'function' ? b.getAttribute('data-dial') : null; };
  // The new look draws parts of its page again (day.js): a new button comes hidden, one that is bound is shown.
  var bindDials = function () {
    var all = document.querySelectorAll ? document.querySelectorAll('[data-dial]') : [];
    Array.prototype.filter.call(all || [], function (b) {
      var k = dialKind(b);
      return (k === 'lead' || k === 'call') && b.hidden && typeof b.addEventListener === 'function';
    }).forEach(bindDial);
  };
  var bindDial = function (btn) {
    var busy = false;
    var msg = btn.parentNode && typeof btn.parentNode.querySelector === 'function' ? btn.parentNode.querySelector('[data-dial-msg]') : null;
    var say = function (text) {
      if (!msg) return;
      msg.textContent = text;
      msg.hidden = !text;
    };
    btn.hidden = false;
    btn.addEventListener('click', async function () {
      if (busy) return;
      busy = true;
      btn.disabled = true;
      setTimeout(function () { busy = false; btn.disabled = false; }, DIAL_LOCK_MS);
      say('');
      var id = String(btn.getAttribute('data-dial-id') || '');
      var body = dialKind(btn) === 'lead' ? { lead_id: id } : { call_id: id };
      // The page's own words (`data-w-…`, the new look) before ours.
      var words = btn.getAttribute('data-w-failed') || DIAL_FAILED;
      try {
        var res = await post('/v1/admin/dial', body);
        var j = null;
        try { j = await res.json(); } catch (e) { j = null; }
        if (res.ok && j && j.ok === true && typeof j.url === 'string' && DIAL_URL.test(j.url)) {
          location.assign(j.url);
          return;
        }
        if (j && typeof j.error === 'string' && Object.prototype.hasOwnProperty.call(DIAL_WORDS, j.error)) words = btn.getAttribute('data-w-' + j.error) || DIAL_WORDS[j.error];
      } catch (err) {
        // Offline or refused: the same words.
      }
      say(words);
    });
  };
  bindDials();
  if (document.addEventListener) document.addEventListener('bona:drawn', bindDials);
}());
