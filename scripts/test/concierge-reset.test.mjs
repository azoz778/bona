// "New conversation" (the concierge's reset) must leave nothing of the old conversation behind: the privacy page says
// the chat kept in session storage "is erased when you choose “New conversation”". A reply (or a session) still on its
// way when the visitor resets belongs to the old conversation, so it must not be written into the new one. client.ts
// counts conversations (`epoch`); reset() starts a new one before it clears the old, and every await that ends in a
// write to the chat checks that its conversation is still the one on screen. Source-level, like
// concierge-call-link.test.mjs: the controller needs a browser, these pins hold the wiring in place.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const src = fs.readFileSync(new URL('../../src/components/concierge/client.ts', import.meta.url), 'utf8');

/** The body of method `name` of the controller: from its signature to the next method at the same indent. */
function method(name) {
  const start = src.search(new RegExp(`\\n  (?:private |public )?(?:async )?${name}\\(`));
  assert.ok(start >= 0, `client.ts has ${name}()`);
  const rest = src.slice(start + 1);
  const end = rest.slice(1).search(/\n  (?:private |public |static |get |set )?(?:async )?\w+\(.*\)\s*(?::[^{]*)?\{\n/);
  return end < 0 ? rest : rest.slice(0, end + 1);
}

test('reset() starts a new conversation (epoch) before it clears the old one', () => {
  assert.match(src, /\n  private epoch = 0;/, 'the controller counts conversations');
  const body = method('reset');
  const bump = body.indexOf('this.epoch += 1');
  assert.ok(bump >= 0, 'reset() bumps the epoch');
  assert.ok(bump < body.indexOf('this.chat = {'), 'before the chat is replaced');
});

test('send(): a reply that arrives after a reset is dropped, and the new conversation still gets its greeting', () => {
  // send() only says at once whether it took the text (scripts/test/concierge-busy.test.mjs); deliver() is the part
  // that waits for the reply.
  assert.match(method('send'), /if \(!text \|\| !this\.cfg \|\| this\.busy\) return false;\s*void this\.deliver\(text\);\s*return true;/);
  const body = method('deliver');
  assert.match(body, /const epoch = this\.epoch;/, 'deliver() notes its conversation');
  const reply = body.indexOf("this.push({ t: 'agent'");
  const check = body.lastIndexOf('if (epoch !== this.epoch) return;', reply);
  assert.ok(reply > 0 && check > 0, 'the reply is written only after the check');
  assert.ok(check > body.lastIndexOf('await this.postMessage(text)', reply), 'the check follows the last await');
  // A 404 after a reset must not reopen a session into the new conversation.
  assert.match(body, /if \(statusOf\(err\) !== 404 \|\| epoch !== this\.epoch\) throw err;/);
  // The offline card belongs to the conversation that failed.
  assert.match(body, /catch \{\s*if \(epoch === this\.epoch\) this\.setOffline\(true\);/);
  // reset() could not greet while this send was busy: it greets once the send is over.
  assert.match(body, /finally \{[\s\S]*this\.busy = false;\s*if \(epoch !== this\.epoch\) void this\.ensureSession\(\);/);
});

test('openSession(): a session opened for an old conversation is ended, not written into the new one', () => {
  const body = method('openSession');
  assert.match(body, /const epoch = this\.epoch;/);
  const write = body.indexOf('this.chat.sessionId = ');
  const check = body.indexOf('if (epoch !== this.epoch)');
  assert.ok(check > 0 && check < write, 'the check comes before the session is written');
  assert.match(body, /if \(epoch !== this\.epoch\) \{\s*if \(res\?\.sessionId\) postBeacon\(cfg\.apiBase, '\/v1\/chat\/end', \{ sessionId: res\.sessionId \}\);\s*return;\s*\}/);
});

test('ensureSession(): a greeting for an old conversation does not count, and the new one is greeted', () => {
  const body = method('ensureSession');
  assert.match(body, /const epoch = this\.epoch;/);
  // A reset while the greeting loads: no quick replies for the new chat before its own greeting (Claude r2 P3-1).
  assert.match(body, /await this\.openSession\(true\);\s*if \(epoch !== this\.epoch\) return;/);
  assert.match(body, /finally \{[\s\S]*this\.busy = false;\s*if \(epoch !== this\.epoch\) void this\.ensureSession\(\);/);
});

// One saved chat for both languages since 22 Dec 2026 (scripts/test/concierge-language.test.mjs runs it). A tab can
// still hold the copies the build before saved per language: "New conversation" erases those too.
test('reset() erases the saved chat and the copies an older build left under the two language keys', () => {
  assert.match(src, /\nconst CHAT_KEY = 'bona\.chat';/);
  assert.match(src, /\nconst OLD_CHAT_KEYS = \['bona\.chat\.en', 'bona\.chat\.ar'\];/);
  assert.match(src, /const dropChats = \(\) => \{ for \(const key of \[CHAT_KEY, \.\.\.OLD_CHAT_KEYS\]\) drop\(key\); \};/);
  const body = method('reset');
  assert.match(body, /dropChats\(\);/, 'reset() drops all of them');
  assert.doesNotMatch(body, /drop\(CHAT_KEY\)/, 'not only the one key');
});

test('loadChat(): an expired saved chat also ends the one in memory (same-tab navigation)', () => {
  const body = method('loadChat');
  assert.match(body, /const key = CHAT_KEY;\s*const raw = savedChat\(\)/, 'the one key, whatever the page language');
  assert.match(method('persistChat'), /write\(CHAT_KEY, payload\);/);
  assert.doesNotMatch(src, /chatKey/, 'no key per language is left');
  assert.match(body, /if \(!fresh\) \{\s*(?:\/\/[^\n]*\n\s*)?if \(raw\) \{\s*drop\(key\);\s*this\.epoch \+= 1;\s*this\.chat = \{ sessionId: null, items: \[\], greeted: false, quickUsed: false \};\s*\}\s*return;\s*\}/);
});

test('postBeacon(): when the browser refuses the beacon, the fetch fallback still ends the session', () => {
  const api = fs.readFileSync(new URL('../../src/components/concierge/api.ts', import.meta.url), 'utf8');
  assert.match(api, /if \(navigator\.sendBeacon && navigator\.sendBeacon\(`\$\{base\}\$\{path\}`, new Blob\(\[payload\], \{ type: 'application\/json' \}\)\)\) return;/);
});

test('deliver(): after a 404 the visitor gets ONE restart line (en + ar) before the reply (finding bona.u26.ai.2, owner F13)', async () => {
  const body = method('deliver');
  const reopen = body.indexOf('await this.openSession(false);', body.indexOf('statusOf(err)'));
  const noteAt = body.indexOf("this.push({ t: 'note', text: this.cfg!.strings.restarted })");
  const resend = body.indexOf('res = await this.postMessage(text);', noteAt);
  assert.ok(reopen > 0 && noteAt > reopen && resend > noteAt, 'note comes after the re-open and before the single resend');
  assert.equal(body.split('strings.restarted').length - 1, 1, 'shown once');
  const { readFileSync } = await import('node:fs');
  const i18n = readFileSync(new URL('../../src/lib/i18n.ts', import.meta.url), 'utf8');
  assert.ok(i18n.includes("The assistant restarted and does not remember your earlier messages.'"));
  assert.ok(i18n.includes('أُعيد تشغيل المساعد، ولا يتذكر رسائلك السابقة.'));
  const astro = readFileSync(new URL('../../src/components/concierge/Concierge.astro', import.meta.url), 'utf8');
  assert.match(astro, /restarted: t\(ui\.conciergeRestarted, locale\)/);
});
