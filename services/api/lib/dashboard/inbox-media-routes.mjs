/**
 * The route table of the inbox's files and property picker (2026-12-21 design-bona.md §2.4). routes.mjs asks `handler(name)`:
 * it gets a function only when the route's switch is ON and its handler exists; otherwise null, and the caller answers exactly
 * what it answered before these routes existed (404). PR-2 edits inbox-attach-routes.mjs, PR-3 inbox-picker-routes.mjs; nothing here.
 *
 *   attach  POST /v1/admin/inbox/:leadId/attach          switch inbox_attach
 *   file    GET  /dashboard/inbox/:leadId/file/:fileId   switch inbox_attach
 *   property POST /v1/admin/inbox/:leadId/property       switch inbox_picker
 *   list    GET  /v1/admin/inbox/picker                  switch inbox_picker
 *   thumb   GET  /dashboard/picker-thumb/:listingId      switch inbox_picker
 */
import { createAttachHandlers } from './inbox-attach-routes.mjs';
import { createPickerHandlers } from './inbox-picker-routes.mjs';

export const MEDIA_ROUTE_SWITCH = Object.freeze({
  attach: 'inbox_attach', file: 'inbox_attach', property: 'inbox_picker', list: 'inbox_picker', thumb: 'inbox_picker',
});

/** `^/v1/admin/inbox/<id>/(attach|property)$` (POST) */
export const ADMIN_MEDIA_POST = /^\/v1\/admin\/inbox\/([A-Za-z0-9_-]{1,64})\/(attach|property)$/;
/** `^/dashboard/inbox/<id>/file/<file id>$` (GET) */
export const FILE_PATH = /^\/dashboard\/inbox\/([A-Za-z0-9_-]{1,64})\/file\/(cf-[0-9a-f]{24})$/;
/** `^/dashboard/picker-thumb/<listing id>$` (GET) */
export const THUMB_PATH = /^\/dashboard\/picker-thumb\/(BONA-W?\d{3,5})$/;
export const PICKER_LIST_PATH = '/v1/admin/inbox/picker';

/** @param {{ team: { isOn: (key: string) => boolean }, deps?: object }} o */
export function createInboxMediaRoutes({ team, deps = {} }) {
  const handlers = { ...createAttachHandlers(deps), ...createPickerHandlers(deps) };
  /** The handler of a route, or null while its switch is off or its handler is not built. Read per request: a switch is live. */
  function handler(name) {
    const key = MEDIA_ROUTE_SWITCH[name];
    if (!key || typeof handlers[name] !== 'function') return null;
    let on = false;
    try { on = team?.isOn?.(key) === true; } catch { on = false; }
    return on ? handlers[name] : null;
  }
  return { handler };
}
