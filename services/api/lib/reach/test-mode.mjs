/**
 * Bona Reach (PR 2): test-numbers mode (BONA_REACH_TEST_PHONES, a comma list). While it is set, index.mjs hands the
 * planner these two in place of TK's view and the model's needs, and the send step refuses every phone not on the list
 * (lib/reach/send.mjs, and again in `vouch`): the whole path (plan, owner note, release, opener, the assistant's
 * follow-up) runs end to end with nobody but the owner's own test phones ever written to.
 *
 * Each test phone is an Arabic-speaking buyer with no name, whose last contact was 90 days ago; its need is built from
 * a real available listing (the first by id that the matcher accepts), so the list is the real code's choice, not a
 * fixture's. No stock that fits means no need, and so no list.
 */
import { kindOf } from '../inventory.mjs';
import { scoreCandidate, isEligible } from './match.mjs';

const DAY = 86_400_000;

/** TK's view, replaced: the test phones only. */
export function testSource({ phones = [], now = () => Date.now() } = {}) {
  const list = [...new Set(phones)];
  return {
    configured: () => true,
    async candidates() {
      const t = now();
      return list.map((p, i) => ({
        phone: p, tkId: `test-${i + 1}`, firstName: null, language: 'ar',
        leadCreatedTs: t - 200 * DAY, lastInboundTs: t - 90 * DAY, interest: '', budget: '', location: '', interests: [], memory: '',
      }));
    },
  };
}

/** The need of a test phone: a buyer of the first listing (by id) the matcher would write to them about. */
function testNeed(listings) {
  const sorted = [...(Array.isArray(listings) ? listings : [])].filter((l) => typeof l?.id === 'string').sort((a, b) => (a.id < b.id ? -1 : 1));
  for (const l of sorted) {
    const kind = kindOf(l);
    if (!kind || l.status !== 'available' || l.category === 'rent') continue;
    const need = {
      intent: 'buy', kinds: [kind], districts: [l.location?.district?.en].filter(Boolean), city: l.location?.city?.en ?? null,
      budgetMin: null, budgetMax: null, bedsMin: null, summary_en: 'Test buyer', summary_ar: 'مشتري تجربة',
    };
    if (isEligible(need, scoreCandidate(need, listings))) return need;
  }
  return null;
}

/** The model's needs, replaced: the same test buyer for every test phone. */
export function testNeeds({ inventory } = {}) {
  return {
    async needsFor(list) {
      const need = testNeed(inventory?.all?.() ?? []);
      return new Map((Array.isArray(list) ? list : []).map((c) => [c.phone, need ? { ...need } : null]));
    },
  };
}
