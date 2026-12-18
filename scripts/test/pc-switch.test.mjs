import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SWITCH_KEYS, switchesDir, isOn, readSwitchFile } from '../lib/pc-switch.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scratch = path.join(here, '..', '..', '.scratch');
const tmp = () => { fs.mkdirSync(scratch, { recursive: true }); return fs.mkdtempSync(path.join(scratch, 'pcsw-')); };

test('the eleven known keys', () => {
  assert.equal(SWITCH_KEYS.length, 11);
  for (const k of ['phone_ai_enabled', 'post_instagram', 'post_facebook', 'post_tiktok', 'post_linkedin', 'cold_email_enabled', 'intake_enabled', 'call_alert', 'phone_voice_eleven', 'phone_ai_minutes_day', 'phone_dial']) assert.ok(SWITCH_KEYS.includes(k));
});
test('the Call button (phone_dial): a missing file is OFF, unlike the other jobs; only "1" is on', () => {
  const dir = tmp();
  try {
    const env = { BONA_SWITCHES_DIR: dir };
    assert.equal(readSwitchFile(dir, 'phone_dial').state, 'missing');
    assert.equal(isOn('phone_dial', { env }), false, 'missing = off');
    const put = (v) => fs.writeFileSync(path.join(dir, 'phone_dial'), v);
    put('1\n'); assert.equal(isOn('phone_dial', { env }), true);
    for (const v of ['0\n', '', 'yes', '01', '\n']) { put(v); assert.equal(isOn('phone_dial', { env }), false, JSON.stringify(v)); }
    put('1\n');
    const off = path.join(dir, 'OFF.bonadial');
    fs.writeFileSync(off, '');
    assert.equal(isOn('phone_dial', { env, localOff: [off] }), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('the folder: BONA_SWITCHES_DIR, else BONA_DATA/switches, else ~/bona-data/switches', () => {
  assert.equal(switchesDir({ BONA_SWITCHES_DIR: '/x/s' }), '/x/s');
  assert.equal(switchesDir({ BONA_DATA: '/x/d' }), '/x/d/switches');
  assert.match(switchesDir({}), /bona-data\/switches$/);
});
test('reading rule: missing = on, "1" = on, anything else = off', () => {
  const dir = tmp();
  try {
    const env = { BONA_SWITCHES_DIR: dir };
    assert.equal(isOn('post_instagram', { env }), true); // missing
    const put = (k, v) => fs.writeFileSync(path.join(dir, k), v);
    put('post_instagram', '1\n'); assert.equal(isOn('post_instagram', { env }), true);
    put('post_instagram', '  1  \n'); assert.equal(isOn('post_instagram', { env }), true);
    for (const v of ['0\n', '', 'yes', '01', 'true', '1 1', '\n']) { put('post_instagram', v); assert.equal(isOn('post_instagram', { env }), false, JSON.stringify(v)); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('a read error other than not-found is off (a directory where the file should be)', () => {
  const dir = tmp();
  try {
    fs.mkdirSync(path.join(dir, 'post_tiktok'));
    assert.equal(isOn('post_tiktok', { env: { BONA_SWITCHES_DIR: dir } }), false);
    assert.equal(readSwitchFile(dir, 'post_tiktok').state, 'error');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('a local off-file switches the job off even when the switch file says on', () => {
  const dir = tmp();
  try {
    const env = { BONA_SWITCHES_DIR: dir };
    const off = path.join(dir, 'LOCAL-OFF');
    fs.writeFileSync(path.join(dir, 'call_alert'), '1\n');
    assert.equal(isOn('call_alert', { env, localOff: [off] }), true);
    fs.writeFileSync(off, '');
    assert.equal(isOn('call_alert', { env, localOff: [off] }), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('an unknown or unsafe key is off and never touches a path outside the folder', () => {
  const dir = tmp();
  try {
    const env = { BONA_SWITCHES_DIR: dir };
    for (const k of ['../x', 'nope', '', 'post_instagram/..', undefined]) assert.equal(isOn(k, { env }), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
