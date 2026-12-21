/**
 * The inbox's property picker routes (PR-3 fills this file; PR-1 only places it): `property` (send a PDF or a link), `list` (the
 * catalogue as JSON) and `thumb` (the same-origin thumbnail proxy). Until a handler exists the route answers 404 like any unknown
 * path, whatever the switch says. A handler is `(ctx, ...ids) => Promise|void`, called only after the route table checked the
 * switch `inbox_picker`.
 */
/** @param {object} _deps  team, inbox, sender, inventory, propertyLedger, db, log, now, helpers from routes.mjs (PR-3 decides) */
export function createPickerHandlers(_deps = {}) { // eslint-disable-line no-unused-vars
  return { property: null, list: null, thumb: null };
}
