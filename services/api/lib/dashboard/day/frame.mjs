/**
 * The frame of the new look: the menu (a rail on a wide screen; a bar at the bottom and a sheet on a phone), the top bar, and the
 * part of the page day.js draws again after a change (`#live`). No inline script and nothing from another host: the page CSP is the
 * old pages' own. The menu sheet is a <details>, so it works without a script.
 */
import { esc, icon, avatar } from './parts.mjs';
import { BASE_CSS } from './styles.mjs';
import { ERROR_TEXTS } from './texts.mjs';
import { LOGO } from './logo.mjs';

/** What the bar at the bottom of a phone holds: the first five of these that lead somewhere. */
const TABS = ['today', 'inbox', 'pipeline', 'viewings', 'listings', 'calls'];
const GROUPS = ['work', 'business', 'account'];

/** What day.js says: the shared words and one line per server code, as JSON in a meta tag. */
const scriptTexts = (t, errors) => JSON.stringify({
  undo: t('undo'), undone: t('undone'), saved: t('saved'), close: t('close'), generic: t('err_generic'), kept: t('kept'), signedOut: t('signed_out'), signIn: t('sign_in'),
  errors: Object.fromEntries(Object.entries({ ...ERROR_TEXTS, ...errors }).map(([code, key]) => [code, t(key)])),
});

/**
 * @param {object} o
 * @param {object} o.me  the signed-in person (`unread`, `pushKey` as on the old pages)
 * @param {Function} o.t  translator(lang, …)
 * @param {object[]} o.menu  menuFor(me); `href(key)` gives each address
 * @param {string} o.active  the menu entry this page belongs to
 * @param {string} o.langHref  this page's address with the other language
 * @param {string} [o.top]  drawn once, above the part that is drawn again; `after`: the same, below it
 * @param {string} [o.pageClass]  a class on <body>, for a page that is not one column that scrolls
 * @param {object} [o.errors]  the page's own server codes and their text keys, over the shared ones
 */
export function frame({ me, t, menu, href, active, title, langHref, body, top = '', after = '', pageClass = '', styles = '', script = null, errors = {} }) {
  const unread = Number(me?.unread) > 0 ? Number(me.unread) : 0;
  const link = (p) => {
    const n = p.key === 'inbox' && unread ? `<span class="count">${esc(unread)}<span class="vh"> ${esc(t('unread'))}</span></span>` : '';
    return `<a class="nav-a" href="${esc(href(p.key))}"${p.key === active ? ' aria-current="page"' : ''}>${icon(p.icon)}<span>${esc(t(p.key))}</span>${n}</a>`;
  };
  const groups = GROUPS.map((g) => [g, menu.filter((p) => p.group === g)]).filter(([, list]) => list.length)
    .map(([g, list]) => `<h2>${esc(t(g))}</h2><nav aria-label="${esc(t(g))}">${list.map(link).join('')}</nav>`).join('');
  const tabs = TABS.map((key) => menu.find((p) => p.key === key)).filter(Boolean).slice(0, 5);
  const other = t.lang === 'ar' ? 'en' : 'ar';
  const foot = `<a class="nav-a" href="${esc(langHref)}" lang="${other}" hreflang="${other}">${icon('languages')}<span>${esc(t('other_lang'))}</span></a>
<a class="nav-a" href="/dashboard?look=old">${icon('undo-2', 'dir')}<span>${esc(t('old_look'))}</span></a>
<form method="post" action="/dashboard/logout"><input type="hidden" name="_dash" value="1"><button class="nav-a" type="submit">${icon('log-out', 'dir')}<span>${esc(t('log_out'))}</span></button></form>`;
  const person = `<div class="me">${avatar(me?.name)}<span class="grow"><b><bdi>${esc(me?.name ?? '')}</bdi></b><span class="sub">${esc(t(me?.role === 'owner' ? 'role_owner' : 'role_staff'))}</span></span></div>`;
  const logo = `<a class="logo" href="${esc(href('today'))}">${LOGO}<span class="vh">${esc(t('today'))}</span></a>`;
  const search = `<form class="search" role="search" method="get" action="${esc(href('search'))}">${icon('search')}<input type="search" name="q" maxlength="100" dir="auto" autocomplete="off" aria-label="${esc(t('search'))}" placeholder="${esc(t('search'))}"></form>`;

  return `<!doctype html>
<html lang="${t.lang}" dir="${t.lang === 'ar' ? 'rtl' : 'ltr'}" translate="no">
<head>
${[
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
    '<meta name="robots" content="noindex, nofollow, notranslate">',
    '<meta name="google" content="notranslate">',
    '<meta name="theme-color" content="#fafafa">',
    '<link rel="manifest" href="/dashboard/manifest.webmanifest">',
    '<link rel="icon" href="/dashboard/icon-192.png">',
    '<link rel="apple-touch-icon" href="/dashboard/apple-touch-icon.png">',
    '<meta name="apple-mobile-web-app-capable" content="yes">',
    '<meta name="mobile-web-app-capable" content="yes">',
    '<meta name="apple-mobile-web-app-title" content="Bona">',
    `<meta name="bona-push-key" content="${esc(me?.pushKey ?? '')}">`,
    `<meta name="bona-day-texts" content="${esc(scriptTexts(t, errors))}">`,
    '<script src="/dashboard/app.js" defer></script>',
    '<script src="/dashboard/day.js" defer></script>',
    ...(script ? [`<script src="${esc(script)}" defer></script>`] : []),
  ].join('\n')}
<title>${esc(title)} · Bona</title>
<style>${BASE_CSS}${styles}</style>
</head>
<body${pageClass ? ` class="${esc(pageClass)}"` : ''}>
<a class="skip" href="#main">${esc(t('skip'))}</a>
<div class="shell">
<aside class="rail">${logo}<div id="rail-menu" data-again>${groups}</div><div class="rail-end">${foot}${person}</div></aside>
<div class="col-main">
<header class="top">${logo}${search}<a class="icon-btn find" href="${esc(href('search'))}" aria-label="${esc(t('search'))}">${icon('search')}</a><details class="sheet-d"><summary class="icon-btn" aria-label="${esc(t('menu'))}">${icon('menu')}</summary><div class="sheet">${person}${groups}<hr>${foot}</div></details></header>
<main id="main" class="page content" tabindex="-1">${top}<div id="live">${body}</div>${after}</main>
</div>
</div>
<nav class="tabbar" id="tabbar" data-again aria-label="${esc(t('menu'))}">${tabs.map(link).join('')}</nav>
<p class="flash" data-pulse-note hidden>${esc(t('new_message'))} <a href="${esc(href('inbox'))}" data-open="${esc(t('open_it'))}">${esc(t('open_it'))}</a></p>
<div class="toast" role="status" aria-live="polite" data-toast hidden></div>
</body>
</html>`;
}
