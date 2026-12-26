/**
 * Every page of the new look: its address, the old page it replaces, its place in the menu. `page` is null until a lane has built
 * it; until then every link to it opens the old page, so the menu works from the first day and no function is lost.
 *
 * - `path` / `old`: new and old address; `:id` stands for one path segment.
 * - `moves: false`: the old address does not go to this page (it belongs to another entry, or only this link needs it).
 * - `stays`: query names that keep a visit on the old page (its own controls).
 */
import { todayPage } from './pages/today.mjs';
import { inboxPage } from './pages/inbox.mjs';
import { chatPage } from './pages/chat.mjs';
import { pipelinePage } from './pages/pipeline.mjs';
import { clientPage } from './pages/client.mjs';
import { listingsPage, listingPage } from './pages/listings.mjs';
import { searchPage } from './pages/search.mjs';
import { alertsPage } from './pages/alerts.mjs';
import { viewingsPage } from './pages/viewings.mjs';
import { callsPage } from './pages/calls.mjs';
import { callPage } from './pages/call.mjs';
import { spendPage } from './pages/spend.mjs';
import { numbersPage } from './pages/numbers.mjs';

export const DAY = '/dashboard/day';
export const PAGES = Object.freeze([
  { key: 'today', path: DAY, old: '/dashboard', icon: 'house', group: 'work', page: todayPage, stays: ['days', 'tasks_page'] },
  { key: 'inbox', path: `${DAY}/inbox`, old: '/dashboard/inbox', icon: 'message-circle', group: 'work', page: inboxPage },
  { key: 'pipeline', path: `${DAY}/pipeline`, old: '/dashboard/leads', icon: 'columns-3', group: 'work', page: pipelinePage },
  { key: 'viewings', path: `${DAY}/viewings`, old: null, icon: 'calendar-days', group: 'work', page: viewingsPage },
  { key: 'listings', path: `${DAY}/listings`, old: '/dashboard/listings', icon: 'building-2', group: 'work', page: listingsPage },
  { key: 'calls', path: `${DAY}/calls`, old: '/dashboard/calls', icon: 'phone', group: 'work', page: callsPage },
  { key: 'spend', path: `${DAY}/spend`, old: '/dashboard/spend', icon: 'megaphone', group: 'business', page: spendPage },
  { key: 'numbers', path: `${DAY}/numbers`, old: '/dashboard?look=old', icon: 'chart-no-axes-column', group: 'business', page: numbersPage, moves: false },
  { key: 'team', path: `${DAY}/team`, old: '/dashboard/team', icon: 'users', group: 'business', ownerOnly: true, page: null },
  { key: 'setup', path: `${DAY}/setup`, old: '/dashboard/integrations', icon: 'settings', group: 'account', page: null },
  { key: 'devices', path: `${DAY}/devices`, old: '/dashboard/account', icon: 'key-round', group: 'account', page: null },
  { key: 'alerts', path: `${DAY}/alerts`, old: null, icon: 'bell', group: 'account', page: alertsPage },
  // Opened from other pages: no place in the menu.
  { key: 'chat', path: `${DAY}/inbox/:id`, old: '/dashboard/inbox/:id', page: chatPage, under: 'inbox' },
  { key: 'client', path: `${DAY}/clients/:id`, old: '/dashboard/leads/:id', page: clientPage, under: 'pipeline' },
  { key: 'listing', path: `${DAY}/listings/:id`, old: null, page: listingPage, under: 'listings' },
  { key: 'call', path: `${DAY}/calls/:id`, old: '/dashboard/calls/:id', page: callPage, under: 'calls' },
  { key: 'search', path: `${DAY}/search`, old: null, page: searchPage },
]);
const byKey = new Map(PAGES.map((p) => [p.key, p]));

/** A path's `:id`, or '' for a path without one, or null when `path` is another address. */
export function matchPath(pattern, path) {
  if (!pattern.includes(':id')) return pattern === path ? '' : null;
  const [head, tail] = pattern.split(':id');
  if (!path.startsWith(head) || !path.endsWith(tail)) return null;
  const id = path.slice(head.length, path.length - tail.length);
  return id && !id.includes('/') ? id : null;
}

/** The address of a page (and of one record on it): the new one when it is ready, else the old one. */
export function hrefOf(key, id = null) {
  const p = byKey.get(key);
  if (!p) throw new Error(`no such page: ${key}`);
  const to = p.page ? p.path : p.old;
  if (to === null) throw new Error(`no address yet: ${key}`);
  return id === null ? to : to.replace(':id', encodeURIComponent(String(id)));
}

/** Where an old address goes while the look is `new`, or null when it stays. */
export function newFor(path, query) {
  for (const p of PAGES) {
    if (!p.page || p.moves === false || p.old === null) continue;
    const id = matchPath(p.old, path);
    if (id === null) continue;
    return (p.stays ?? []).some((k) => query.has(k)) ? null : p.path.replace(':id', id);
  }
  return null;
}

/** The menu of this person: what they may open and what leads somewhere. */
export const menuFor = (me) => PAGES.filter((p) => p.group && (p.page || p.old !== null) && (!p.ownerOnly || me?.role === 'owner'));
