import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createEnquirySubmitter, enquiryPhone, PHONE_INVISIBLE_RE } from '../../src/lib/enquiry-client.mjs';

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
