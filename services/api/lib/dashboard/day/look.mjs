/**
 * Which look the staff dashboard has: the setting `dashboard_look`, `old` (default) or `new`, and who may open the new pages
 * (docs/superpowers/specs/2026-12-24-dashboard-daybook-design.md §2). While it is `old`, only the owner's own account may: role
 * owner and the number of BONA_OWNER_JID, because other people can hold the owner role. Anything that throws reads as closed.
 */
export const LOOK_KEY = 'dashboard_look';
export const LOOKS = Object.freeze(['old', 'new']);

export function createLook({ team, ownerTest = null }) {
  const isNew = () => { try { return team.getSetting(LOOK_KEY) === 'new'; } catch { return false; } };
  function isOwnerAccount(me) {
    if (me?.role !== 'owner' || !me.phone_e164) return false;
    try {
      const own = ownerTest?.ownerDigits?.();
      return typeof own === 'string' && own !== '' && own === String(me.phone_e164);
    } catch {
      return false;
    }
  }
  return { isNew, isOwnerAccount, mayOpen: (me) => Boolean(me) && (isNew() || isOwnerAccount(me)) };
}
