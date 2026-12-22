/**
 * Daily spend ceilings.
 *
 * Retell bills per chat message and per voice minute against the owner's balance, and
 * the rate limiter alone cannot stop that: it is per IP, so a hundred visitors — or a
 * hundred addresses — still add up. These are the absolute stops for one day, counted
 * across everybody, and they reset at midnight in Jeddah rather than at midnight UTC
 * so "today" means what the owner means by it.
 *
 * Asia/Riyadh is UTC+3 all year (Saudi Arabia keeps no DST), so the day boundary is
 * plain arithmetic — no timezone database, no dependency.
 *
 * The day is shared, so one address must not be able to spend it all: a script on one
 * host, inside the per-minute limiter, used to empty the 300 chats or the 60 calls in ten
 * minutes and close the concierge for every visitor until midnight (audit bona.u01.sec.1).
 * So each address also has its own share of the day (`takeFor`): enough for a real visitor
 * to chat, start again and call, far below the day. Past it the address is refused and the
 * day's counter is not touched; the day's ceiling still stops everybody together.
 */

export const RIYADH_OFFSET_MS = 3 * 60 * 60 * 1000;
export const MAX_CHATS_PER_DAY = 300;
export const MAX_CALLS_PER_DAY = 60;
export const MAX_TURNS_PER_SESSION = 40;
/** One address's share of the day: a chat, a few new conversations or a reload, a call and its retries. */
export const MAX_CHATS_PER_IP_PER_DAY = 20;
export const MAX_CALLS_PER_IP_PER_DAY = 4;

/** The Riyadh calendar day (`YYYY-MM-DD`) a UTC timestamp falls in. */
export function riyadhDay(ts) {
  return new Date(ts + RIYADH_OFFSET_MS).toISOString().slice(0, 10);
}

/** Whole seconds from a UTC timestamp to the next midnight in Jeddah (at least 1): the `Retry-After` of a used share. */
export function secondsToRiyadhMidnight(ts) {
  const DAY_MS = 24 * 60 * 60 * 1000;
  return Math.max(1, Math.ceil((DAY_MS - ((ts + RIYADH_OFFSET_MS) % DAY_MS)) / 1000));
}

/**
 * The key one address's share is counted under (`ip` = lib/ratelimit.mjs clientIp, the
 * trusted CF-Connecting-IP or the socket). IPv4 is the address itself, an IPv4-mapped
 * IPv6 address too. Other IPv6 is its /64, the block one line, phone or server is given:
 * a host can pick any address inside its own /64, so per address it would have a fresh
 * share on every request. Anything that does not parse is itself.
 */
export function ipShareKey(ip) {
  const s = String(ip ?? '').trim().toLowerCase().replace(/%.*$/, '');
  if (!s.includes(':')) return s;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (mapped) return mapped[1];
  const halves = s.split('::');
  if (halves.length > 2) return s;
  const groups = (x) => (x ? x.split(':') : []);
  const width = (g) => g.reduce((n, x) => n + (x.includes('.') ? 2 : 1), 0);
  const head = groups(halves[0]);
  const tail = halves.length === 2 ? groups(halves[1]) : [];
  const fill = 8 - width(head) - width(tail);
  if (halves.length === 2 ? fill < 1 : fill !== 0) return s;
  const top = [...head, ...Array(Math.max(0, fill)).fill('0'), ...tail].slice(0, 4);
  if (!top.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return s;
  return `${top.map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/** A share must be a positive number: 0, null or junk would refuse every visitor, so it is the default instead. */
const shareOf = (v, fallback) => (typeof v === 'number' && v > 0 ? v : fallback);

/**
 * @param {{ maxChats?: number, maxCalls?: number, maxChatsPerIp?: number, maxCallsPerIp?: number, now?: () => number, log?: Function }} opts
 * @returns {{ take(kind: string): boolean, takeFor(kind: string, ip: string): 'ok'|'ip'|'day', takeChat(): boolean, takeCall(): boolean, refund(kind: string): void, refundFor(kind: string, ip: string): void, counters(): object }}
 */
export function createBudget({
  maxChats = MAX_CHATS_PER_DAY, maxCalls = MAX_CALLS_PER_DAY,
  maxChatsPerIp = MAX_CHATS_PER_IP_PER_DAY, maxCallsPerIp = MAX_CALLS_PER_IP_PER_DAY,
  now = () => Date.now(), log = () => {},
} = {}) {
  let day = riyadhDay(now());
  const used = { chats: 0, calls: 0 };
  const tripped = { chats: false, calls: false };
  // Today's units per address (ipShareKey). A key is here only while it holds a unit of the day, so there are never
  // more keys than maxChats + maxCalls, however many addresses ask.
  const shares = new Map();
  const SHARE = { chats: shareOf(maxChatsPerIp, MAX_CHATS_PER_IP_PER_DAY), calls: shareOf(maxCallsPerIp, MAX_CALLS_PER_IP_PER_DAY) };

  function roll() {
    const today = riyadhDay(now());
    if (today === day) return;
    day = today;
    used.chats = 0;
    used.calls = 0;
    tripped.chats = false;
    tripped.calls = false;
    shares.clear();
  }

  /** Spend one unit. False once the ceiling is reached; logged once per day, not per request. */
  function take(kind, max) {
    roll();
    if (used[kind] >= max) {
      if (!tripped[kind]) {
        tripped[kind] = true;
        log({ level: 'warn', evt: 'budget.exhausted', kind, max, day });
      }
      return false;
    }
    used[kind] += 1;
    return true;
  }

  /**
   * Give a unit back. A charged request that never reached Retell — or reached it and was
   * refused — cost the owner nothing, so it must not shorten the day for the next visitor.
   * Clamped at zero, and it clears the "exhausted" latch so the ceiling can be announced
   * again if the day really does run out later.
   *
   * A refund that arrives after midnight in Jeddah finds a fresh counter and is dropped
   * rather than pushed negative: yesterday's unit cannot be spent today either.
   */
  function refund(kind, max) {
    roll();
    if (used[kind] > 0) used[kind] -= 1;
    if (used[kind] < max) tripped[kind] = false;
  }

  const MAX = { chats: maxChats, calls: maxCalls };

  /**
   * Spend one unit for one address. 'ip': the address has used its share of today, and the
   * day's counter is not touched. 'day': the day itself is used up, and the address's share
   * is not touched. 'ok': both were charged. Each is logged once a day, not per request.
   */
  function takeFor(kind, ip) {
    roll();
    const key = ipShareKey(ip);
    const share = shares.get(key);
    if ((share?.[kind] ?? 0) >= SHARE[kind]) {
      if (!share.tripped[kind]) {
        share.tripped[kind] = true;
        log({ level: 'warn', evt: 'budget.ip_share_used', kind, max: SHARE[kind], day, ip: key });
      }
      return 'ip';
    }
    if (!take(kind, MAX[kind])) return 'day';
    const held = share ?? { chats: 0, calls: 0, tripped: { chats: false, calls: false } };
    held[kind] += 1;
    shares.set(key, held);
    return 'ok';
  }

  /** Give back a unit takeFor charged: to the day and to the address. An address left holding nothing is forgotten. */
  function refundFor(kind, ip) {
    refund(kind, MAX[kind]);
    const key = ipShareKey(ip);
    const share = shares.get(key);
    if (!share) return;
    if (share[kind] > 0) share[kind] -= 1;
    if (share[kind] < SHARE[kind]) share.tripped[kind] = false;
    if (share.chats === 0 && share.calls === 0) shares.delete(key);
  }

  return {
    /** @param {'chats'|'calls'} kind */
    take: (kind) => take(kind, MAX[kind]),
    /** @param {'chats'|'calls'} kind @param {string} ip */
    takeFor,
    /** @param {'chats'|'calls'} kind */
    refund: (kind) => refund(kind, MAX[kind]),
    /** @param {'chats'|'calls'} kind @param {string} ip */
    refundFor,
    takeChat: () => take('chats', maxChats),
    takeCall: () => take('calls', maxCalls),
    counters() {
      roll();
      return { day, chats: used.chats, calls: used.calls, maxChats, maxCalls };
    },
  };
}
