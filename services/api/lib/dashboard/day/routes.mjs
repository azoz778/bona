/**
 * `/dashboard/day...`: the new look's addresses (docs/superpowers/specs/2026-12-24-dashboard-daybook-design.md). routes.mjs asks here
 * once the person is known. It only reads: every write stays on `/v1/admin/...`. Who may see what comes from the old routes' own
 * helpers (`leadFor`, `inboxRowsFor`, `staffRows`, `leadOfCall`), handed in, so there is one rule for both looks.
 */
import { DAY, PAGES, hrefOf, matchPath, menuFor, newFor } from './pages.mjs';
import { LANGS, translator } from './texts.mjs';
import { frame } from './frame.mjs';
import { createDayPhoto } from './photo.mjs';
import { needsReader } from './pages/today.mjs';

const LANG_COOKIE = 'bona_lang';
const isDay = (p) => p === DAY || p.startsWith(`${DAY}/`);

export function createDayRoutes({
  look, db, inbox, calls, inventory, siteUrl, photoProxy, photoHeaders, now, log,
  sendHtml, sendJson, redirect, addSetCookie, cookiesOf, notFound,
  withUnread, leadFor, chatsFor, waitingFor, leadOfCall, offerFaceId, leadList, boardFor, desk, leadsWith, homeNumbers, findClients,
}) {
  const photo = createDayPhoto({ inventory, siteUrl, now, proxy: photoProxy, headers: photoHeaders, sendJson });

  /** Where this visit to an old page goes, or null when it stays: the look is new, the page is ready, nobody asked for the old one. */
  const movedTo = (p, url) => {
    if (isDay(p) || !look.isNew() || url.searchParams.get('look') === 'old') return null;
    const to = newFor(p, url.searchParams);
    return to === null ? null : `${to}${url.search}`;
  };

  function context({ req, url, me, lang }) {
    const t = now();
    let chats = null;
    const c = {
      db, inbox, calls, inventory, siteUrl, me, url, now: t, lang, href: hrefOf,
      /** Only an owner may write a task (the old route refuses everyone else), so only an owner gets the buttons. */
      canWrite: me.role === 'owner',
      mayRead: (task) => me.role === 'owner' || Boolean(leadFor(me, task.lead_id)),
      /** A lead as this person may see it, else null. */
      lead: (id) => (id ? leadFor(me, id) : null),
      leadList: () => leadList({ url, me }),
      board: (limit) => boardFor(me, limit),
      chats: () => (chats ??= chatsFor(me)),
      pushKey: desk.pushKey(),
      waitingLeads: () => waitingFor(me),
      /** The clients this person may see that ask about one home (`listingId`) or about any (`withHome`). */
      leadsWith: (filter) => leadsWith(me, filter),
      /** The clients this person may see that a search finds: `{ total, rows }`, who moved or wrote last first. */
      findClients: (q, limit) => findClients(me, q, limit),
      /** On how many of this person's devices phone alerts are on. */
      alertDevices: () => desk.alertDevices(me),
      /** What the website counted per home, and what is wrong with its ad licence: the rows of the old Listings table. */
      homeNumbers: () => homeNumbers(),
      leadOfCall: (call) => leadOfCall(me, call),
      /** One chat for its page: the old thread's own data, and it marks it read; null when this person may not open it. */
      openThread: (id) => desk.openThread(me, id),
      /** One client's record as the old lead page reads it; null when this person may not see it. */
      openClient: (id) => desk.leadRecord(me, id),
      /** One page of the calls, and one call, as the old pages read them; null when there is none. */
      callList: () => desk.callList(me, url),
      openCall: (id) => desk.callRecord(me, id),
      /** The spend, the campaigns and their clients for the dates of the address, as the old page reads them. */
      spendView: () => desk.spendView(url),
      /** The figures of the old Desk (stats.mjs). */
      stats: desk.statistics,
      listToken: () => desk.listToken(me),
      mayDial: (digits) => desk.mayDial(me, digits),
      // An owner's alone, as on the old Inbox: the chats to decide on, and Retell's credit.
      unsure: () => (me.role === 'owner' ? desk.unsureLists(url.searchParams.get('focus')) : null),
      unsureCount: () => (me.role === 'owner' ? desk.unsureCount() : 0),
      fundsOut: () => (me.role === 'owner' ? desk.fundsOut() : null),
      offerFaceId: () => c.section('day.face_id', () => offerFaceId(req, me), false),
      homeOf: (id) => (id ? inventory?.exact?.(id) ?? null : null),
      /** One part of a page: when it fails, it is logged by name and the rest of the page still opens. */
      section(name, fn, fallback) {
        try { return fn(); } catch (err) {
          log({ level: 'warn', evt: 'dash.section_failed', section: name, error: String(err?.message ?? err).slice(0, 200) });
          return fallback;
        }
      },
    };
    c.needs = needsReader(c);
    return c;
  }

  /**
   * `/dashboard/day...` for a signed-in person. Always answers. The unread chats are counted after the page is made: not for a
   * photo, and a chat that marks itself read is no longer in the number.
   */
  async function handle({ req, res, url, p, me }) {
    if (!look.mayOpen(me)) return notFound(res, withUnread(me));
    if (await photo({ req, res, p })) return undefined;
    const entry = PAGES.find((x) => x.page && matchPath(x.path, p) !== null);
    if (!entry) return notFound(res, withUnread(me));

    const asked = url.searchParams.get('lang');
    if (LANGS.includes(asked)) {
      addSetCookie(res, `${LANG_COOKIE}=${asked}; HttpOnly; Secure; SameSite=Lax; Path=/dashboard; Max-Age=${365 * 86_400}`);
      const rest = new URLSearchParams(url.searchParams);
      rest.delete('lang');
      return redirect(res, `${p}${rest.size ? `?${rest}` : ''}`, 302);
    }
    const jar = cookiesOf(req);
    const lang = Object.hasOwn(jar, LANG_COOKIE) && jar[LANG_COOKIE] === 'ar' ? 'ar' : 'en';
    const t = translator(lang, entry.page.texts ?? {});
    const c = context({ req, url, me, lang });
    c.t = t;
    c.id = matchPath(entry.path, p) || null;
    const view = await entry.page.render(c);
    const other = new URLSearchParams(url.searchParams);
    other.set('lang', lang === 'ar' ? 'en' : 'ar');
    return sendHtml(res, view.status ?? 200, frame({
      me: withUnread(me), t, menu: menuFor(me), href: hrefOf, active: entry.under ?? entry.key, title: view.title, langHref: `?${other}`,
      top: view.top ?? '', body: view.body, after: view.after ?? '', pageClass: view.pageClass ?? '',
      styles: `${entry.page.styles ?? ''}${view.styles ?? ''}`, script: entry.page.script ?? null, errors: entry.page.errors ?? {},
    }), entry.key === 'chat' ? desk.threadHeaders() : {});
  }

  return { owns: isDay, handle, movedTo };
}
