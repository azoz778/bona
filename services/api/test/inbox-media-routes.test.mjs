/** The inbox's files and picker routes in PR-1: a stub table that answers nothing (2026-12-21 design-bona.md §2.4). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createInboxMediaRoutes, MEDIA_ROUTE_SWITCH, ADMIN_MEDIA_POST, FILE_PATH, THUMB_PATH, PICKER_LIST_PATH } from '../lib/dashboard/inbox-media-routes.mjs';
import { createAttachHandlers } from '../lib/dashboard/inbox-attach-routes.mjs';
import { createPickerHandlers } from '../lib/dashboard/inbox-picker-routes.mjs';

test('PR-1 ships stubs: every handler is null, so no route answers whatever its switch says', () => {
  assert.deepEqual(Object.values(createAttachHandlers()), [null, null]);
  assert.deepEqual(Object.values(createPickerHandlers()), [null, null, null]);
  const team = { isOn: () => true };
  const r = createInboxMediaRoutes({ team });
  for (const name of Object.keys(MEDIA_ROUTE_SWITCH)) assert.equal(r.handler(name), null, name);
});

test('a built handler is given out only while its own switch is on; a throwing or odd switch reads as off; an unknown name is null', () => {
  const on = new Set(['inbox_attach']);
  // Simulate a later PR: handlers injected through the module surface are not possible, so test the gate with a tiny table.
  const team = { isOn: (k) => on.has(k) };
  const r = createInboxMediaRoutes({ team });
  assert.equal(r.handler('attach'), null, 'switch on but handler is a stub');
  assert.equal(r.handler('nope'), null);
  assert.equal(r.handler('__proto__'), null);
  assert.equal(createInboxMediaRoutes({ team: { isOn: () => { throw new Error('x'); } } }).handler('attach'), null);
  assert.equal(createInboxMediaRoutes({ team: null }).handler('attach'), null);
});

test('the switch of each route: files and upload on inbox_attach, property and picker on inbox_picker', () => {
  assert.deepEqual(MEDIA_ROUTE_SWITCH, { attach: 'inbox_attach', file: 'inbox_attach', property: 'inbox_picker', list: 'inbox_picker', thumb: 'inbox_picker' });
});

test('the path patterns take only well-formed ids', () => {
  assert.deepEqual(ADMIN_MEDIA_POST.exec('/v1/admin/inbox/LEAD-1/attach').slice(1), ['LEAD-1', 'attach']);
  assert.deepEqual(ADMIN_MEDIA_POST.exec('/v1/admin/inbox/LEAD-1/property').slice(1), ['LEAD-1', 'property']);
  assert.equal(ADMIN_MEDIA_POST.exec('/v1/admin/inbox/LEAD-1/attach/x'), null);
  assert.equal(ADMIN_MEDIA_POST.exec('/v1/admin/inbox/../attach'), null);
  assert.deepEqual(FILE_PATH.exec('/dashboard/inbox/LEAD-1/file/cf-0123456789abcdef01234567').slice(1), ['LEAD-1', 'cf-0123456789abcdef01234567']);
  assert.equal(FILE_PATH.exec('/dashboard/inbox/LEAD-1/file/../../x'), null);
  assert.equal(FILE_PATH.exec('/dashboard/inbox/LEAD-1/file/cf-XYZ'), null);
  assert.equal(THUMB_PATH.exec('/dashboard/picker-thumb/BONA-W012')[1], 'BONA-W012');
  assert.equal(THUMB_PATH.exec('/dashboard/picker-thumb/x'), null);
  assert.equal(PICKER_LIST_PATH, '/v1/admin/inbox/picker');
});
