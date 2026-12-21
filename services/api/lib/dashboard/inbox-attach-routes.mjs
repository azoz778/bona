/**
 * The inbox's file routes (PR-2 fills this file; PR-1 only places it): the upload (`attach`) and the signed-in file download
 * (`file`). Until a handler exists the route answers 404 like any unknown path, whatever the switch says.
 * A handler is `(ctx, ...ids) => Promise|void`, called only after the route table checked the switch `inbox_attach`.
 */
/** @param {object} _deps  team, inbox, sender, chatFiles, db, log, now, helpers from routes.mjs (PR-2 decides) */
export function createAttachHandlers(_deps = {}) { // eslint-disable-line no-unused-vars
  return { attach: null, file: null };
}
