import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createEnquirySubmitter, enquiryPhone, PHONE_INVISIBLE_RE, whatsappPhone } from '../../src/lib/enquiry-client.mjs';
import { parseRef } from '../../services/api/lib/attribution.mjs';
import { inboundSignal } from '../../services/api/lib/inbox/eligibility.mjs';
import { minimise } from '../../services/api/lib/brain/minimise.mjs';

const fields = { name: 'Local Test', phone: '0500000000', message: 'Viewing request', form: 'listing', listing_id: 'BONA-001' };
const accepted = () => ({ ok: true, json: async () => ({ lead_id: 'LEAD-20261010-1234abcd' }) });
function setup(fetchImpl, timeoutMs) {
  let ids=0;
  return createEnquirySubmitter({ api: 'https://api.example.test', fetchImpl, timeoutMs, eventId: () => `test-request-${++ids}` });
}
test('only an acknowledged lead is accepted and repeat clicks are not posted twice', async () => {
  const calls=[]; const submit=setup(async (url,init)=>{ calls.push({url,init}); return accepted(); });
  const first=await submit(fields); const second=await submit(fields);
  assert.equal(first.ok,true); assert.equal(second.duplicate,true); assert.equal(calls.length,1);
  assert.equal(calls[0].init.credentials,'omit'); assert.equal(calls[0].init.headers['content-type'],'text/plain');
  await submit({...fields,message:'A different question'}); assert.equal(calls.length,2);
  assert.notEqual(JSON.parse(calls[0].init.body).event_id,JSON.parse(calls[1].init.body).event_id);
});
test('a failed or timed-out attempt retries the SAME id, even if attribution changes', async () => {
  const bodies=[]; const submit=setup(async (_url,init)=>{ bodies.push(JSON.parse(init.body)); if(bodies.length===1)throw Error('network');return accepted(); });
  assert.equal((await submit(fields,{attr:{ref:'ABCDEF'}})).ok,false);
  assert.equal((await submit(fields,{attr:{ref:'UVWXYZ'}})).ok,true);
  assert.equal(bodies[0].event_id,bodies[1].event_id);
});
test('a 2xx without a valid receipt, malformed JSON and HTTP failures are never success', async () => {
  for(const response of [{ok:true,json:async()=>({})},{ok:true,json:async()=>{throw Error('JSON');}},{ok:false,status:503},{ok:false,status:429}]) {
    const result=await setup(async()=>response)(fields);assert.equal(result.ok,false);
  }
});
test('a second submit is blocked while the first request is outstanding',async()=>{
  let resolve;const submit=setup(()=>new Promise(r=>{resolve=r;}));const first=submit(fields);
  assert.equal((await submit(fields)).reason,'busy');resolve(accepted());assert.equal((await first).ok,true);
});
test('timeouts return recoverable failure and an absent API makes no request',async()=>{
  const submit=setup((_url,{signal})=>new Promise((_r,reject)=>signal.addEventListener('abort',()=>reject(Error('abort')))),5);
  assert.equal((await submit(fields)).reason,'timeout');
  const disabled=createEnquirySubmitter({api:'',eventId:()=> 'test-no-api',fetchImpl:()=>{throw Error('must not call');}});
  assert.equal((await disabled(fields)).reason,'unavailable');
});

// Audit bona.u26.ar.2: a number copied from WhatsApp or an Arabic contact card carries direction marks. They are not
// white space, so the form's phone check refused a number that looks right. The escapes are written out: the marks are
// invisible. FORM_PHONE_RE is the check in EnquiryForm.astro (the submit and the WhatsApp button).
const FORM_PHONE_RE = /^\+?\d{7,15}$/;
test('the form reads a phone pasted with invisible marks as the same number', () => {
  for (const [label, value, text] of [
    ['LRE … PDF around the number (WhatsApp)', '\u202A+966 50 000 0000\u202C', '+966 50 000 0000'],
    ['RLM before, LRM after', '\u200F+966 50 000 0000\u200E', '+966 50 000 0000'],
    ['RLE and RLO', '\u202B\u202E+966500000000\u202C', '+966500000000'],
    ['LRO', '\u202D+966500000000\u202C', '+966500000000'],
    ['the isolates LRI, RLI, FSI … PDI', '\u2066\u2067\u2068+966 50 000 0000\u2069', '+966 50 000 0000'],
    ['the Arabic letter mark', '\u061C+966500000000', '+966500000000'],
    ['zero-width space, non-joiner and joiner inside', '+966\u200B50\u200C000\u200D0000', '+966500000000'],
    ['a byte-order mark', '\uFEFF+966500000000', '+966500000000'],
    ['a mark outside the spaces at each end', '\u200E +966 50 000 0000 \u200F', '+966 50 000 0000'],
    ['no-break spaces', '+966\u00A050\u00A0000\u00A00000', '+966\u00A050\u00A0000\u00A00000'],
    ['Arabic-Indic digits inside marks', '\u202A٠٥٠٠٠٠٠٠٠٠\u202C', '0500000000'],
    ['Persian digits after a mark', '\u200F۰۵۰۰۰۰۰۰۰۰', '0500000000'],
    ['a typed number, as before', ' (050) 000-0000 ', '(050) 000-0000'],
  ]) {
    const phone = enquiryPhone(value);
    assert.equal(phone.text, text, label); // posted to the API
    assert.match(phone.digits, FORM_PHONE_RE, label); // the form's check
    assert.equal(phone.digits.replace(/^\+966|^0/, ''), '500000000', label);
  }
  // a mark makes nothing else a phone: the form still refuses these
  for (const value of ['\u202Acall me\u202C', '\u200F12\u200E', '\u202A+966 50 000 0000 ext 5\u202C', '\u200E' + '1'.repeat(16), '\u200F\u200E', '', undefined, null]) {
    assert.doesNotMatch(enquiryPhone(value).digits, FORM_PHONE_RE, JSON.stringify(value));
  }
});
test('the form and the API strip the same marks, and the form reads its phone field in one place', () => {
  const read = (rel) => fs.readFileSync(new URL('../../' + rel, import.meta.url), 'utf8');
  const api = read('services/api/lib/enquiry.mjs').match(/^export const PHONE_INVISIBLE_RE = (\/.+\/g);$/m)?.[1];
  assert.equal(api, String(PHONE_INVISIBLE_RE), 'services/api/lib/enquiry.mjs and src/lib/enquiry-client.mjs name one set');
  // Both checks of the form (the submit and the WhatsApp button) read the field through enquiryPhone, and nowhere else
  // by hand: a second copy of the digit mapping would miss the strip.
  const form = read('src/components/EnquiryForm.astro');
  assert.equal(form.match(/enquiryPhone\(field\('phone'\)\?\.value\)/g)?.length, 2);
  assert.doesNotMatch(form, /0x660|0x6F0/i);
});

// Audit bona.u26.ar.4: in the Arabic WhatsApp text «الجوال: +966 55 123 4567» the spaces take the direction of the Arabic
// line, and WhatsApp showed the groups in reverse order: a colleague who read the number and typed it got a wrong one.
test('the Arabic WhatsApp text writes the phone as one left-to-right piece', () => {
  for (const value of ['+966 50 000 0000', ' +966-50-000-0000 ', '\u202A+966 50 000 0000\u202C', '+٩٦٦ ٥٠ ٠٠٠ ٠٠٠٠']) {
    assert.equal(whatsappPhone(value, true), '\u2066+966500000000\u2069', JSON.stringify(value));
  }
  assert.equal(whatsappPhone('+966 50 000 0000', false), '+966 50 000 0000', 'English: as typed');
});
test('both WhatsApp texts of the form write the phone that way, and its Arabic example has one kind of digits', () => {
  const form = fs.readFileSync(new URL('../../src/components/EnquiryForm.astro', import.meta.url), 'utf8');
  assert.equal(form.match(/whatsappPhone\(/g)?.length, 2, 'the submit and the WhatsApp button');
  const example = form.match(/placeholder=\{locale === 'ar' \? '([^']+)'/)?.[1];
  assert.ok(example, 'the phone field has an Arabic example');
  assert.ok(!(/[0-9]/.test(example) && /[٠-٩]/.test(example)), `two kinds of digits: ${example}`);
});
test('the API reads that text as before: the Ref line, the website signal, and the phone it hides from the AI', () => {
  const text = (phone) => ['مرحباً بونا', '', 'الاسم: تجربة', `الجوال: ${phone}`, '', 'أُرسلت من https://bona-real-estate.com/ar/contact/', 'Ref BONA-W003 · K7Q2XR'].join('\n');
  const marked = text(whatsappPhone('+966 50 000 0000', true));
  assert.ok(marked.includes('\u2066') && marked.includes('\u2069'), 'the marks are in the text');
  assert.deepEqual(parseRef(marked), { listingId: 'BONA-W003', code: 'K7Q2XR' });
  assert.equal(inboundSignal({ text: marked }), 'certain');
  const hidden = JSON.stringify(minimise(marked));
  assert.ok(!/0000000|\+966/.test(hidden), `the phone is hidden: ${hidden}`);
  assert.equal(hidden.replace(/\\u206[69]|[\u2066\u2069]/g, ''), JSON.stringify(minimise(text('+966500000000'))), 'as without the marks');
});
