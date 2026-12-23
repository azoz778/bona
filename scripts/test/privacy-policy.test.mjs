// src/data/privacy.json — the policy the site renders at /privacy/ and /ar/privacy/.
// PrivacyPage.astro quietly drops a section with no id or heading and falls back to English
// for a missing Arabic body, so a broken entry would ship as a hole nobody sees in review.
// The WhatsApp conversations section is what Phase 2 of the team inbox (2026-09-27 design
// §4.6) has to say before a single transcript is stored: what is kept, who reads it, for
// how long, where other copies stay, and how to have it deleted. Since D1 (the go-live of
// Bona's AI assistant on Bona's own number, design 2026-11-26 §10) it also says what that
// assistant does, with no personal name, and which AI provider produces its replies — a
// policy that promises what the service does not do is as wrong as one that hides what it
// does. A dated line in *Changes* flags a material change for the 30 days the page promises
// and is then removed: a test that asks for one asks only until its 30 days are up, and the
// pointer test checks the page without them too.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const read = (rel) => JSON.parse(fs.readFileSync(new URL(rel, import.meta.url), 'utf8'));
const policy = read('../../src/data/privacy.json');
const site = read('../../src/data/site.json');
const faq = read('../../src/data/faq.json');
// The text a rollback to the shared number (the owner's personal number) puts back in the WhatsApp
// conversations section: the old first two paragraphs, word for word (DESIGN §13.2, PR-D1r).
const rollback = read('../../services/deploy/vps/rollback/privacy-shared-number.json');
/**
 * The calendar day at `ms` in Riyadh (+03:00 all year, no DST): the day the page's readers count a dated
 * line's 30 days in. Every live check of a dated Changes line asks for it by this day, not by the UTC one.
 */
const riyadhDay = (ms = Date.now()) => new Date(ms + 3 * 3_600_000).toISOString().slice(0, 10);
const today = () => riyadhDay();
const plusDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
// The day D1 merged, written once. Its Changes line (EN and AR) carries this date, the version dates at
// the top of privacy.json and faq.json are on or after it, and the line stays for 30 days from it. If
// the go-live slips to another day, this constant, both `updated` fields and both Changes lines move to
// that day in one commit (PLAN §3 step 9b).
const D1_RELEASED = '2026-12-11';
const section = (id) => policy.sections.find((s) => s.id === id);
const body = (s, locale) => s.body[locale].join(' ');

test('every section has an id, both headings and the same number of EN and AR paragraphs', () => {
  assert.match(policy.updated, /^\d{4}-\d{2}-\d{2}$/);
  const ids = policy.sections.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length, 'section ids are the page anchors, so they must be unique');
  for (const s of policy.sections) {
    assert.match(s.id, /^[a-z0-9-]+$/, `${s.id}: the page rewrites anything else in an id`);
    for (const locale of ['en', 'ar']) {
      assert.equal(typeof s.heading?.[locale], 'string', `${s.id} heading.${locale}`);
      assert.ok(s.heading[locale].trim(), `${s.id} heading.${locale} is empty`);
      assert.ok(Array.isArray(s.body?.[locale]) && s.body[locale].length > 0, `${s.id} body.${locale}`);
      for (const p of s.body[locale]) assert.ok(typeof p === 'string' && p.trim(), `${s.id} body.${locale} has an empty paragraph`);
    }
    assert.equal(s.body.en.length, s.body.ar.length, `${s.id}: the Arabic text is the authoritative one, so it says everything the English does`);
  }
});

test('the WhatsApp conversations section says what is stored, who reads it, for how long and how to have it deleted', () => {
  const s = section('whatsapp-conversations');
  assert.ok(s, 'Phase 2 stores WhatsApp transcripts; the policy has to say so before it does');
  const ids = policy.sections.map((x) => x.id);
  assert.equal(ids.indexOf('whatsapp-conversations'), ids.indexOf('whatsapp-enquiries') + 1, 'it follows the WhatsApp enquiries section it extends');
  assert.ok(policy.updated >= '2026-09-28', 'the date at the top is the version date and must move with a material change');

  const en = body(s, 'en');
  assert.match(en, /stores that conversation/);
  assert.match(en, /up to 30 days before it became an enquiry/, 'a join also stores the chat before it (24 h, or 30 days when the owner adds it)');
  assert.match(en, /authorised members of the Bona team/);
  assert.match(en, /private dashboard/);
  assert.match(en, /five years after its last message/);
  assert.match(en, /deleted automatically/);
  // The copies bona.db retention does not govern are named, not hidden, and the one Bona
  // runs itself (Evolution, on its own server) is not passed off as WhatsApp's. Since D1 the
  // pre-update backups are the third (review of PR #87, round 4): time-limited, and the
  // paragraph sends the reader to the retention sentence that gives their limit.
  assert.match(en, /does not reach three other copies/);
  assert.doesNotMatch(en, /two other copies/);
  assert.match(en, /and a backup copy of our records can still hold the conversation for up to 30 days after it is deleted \(see “How long we keep it” below\)\./);
  assert.match(en, /the WhatsApp gateway server that Bona runs for this number keeps its own copy/);
  assert.doesNotMatch(en, /WhatsApp service our number runs on/);
  assert.match(en, /on our phones, in WhatsApp, under WhatsApp’s own terms/);
  assert.match(en, /from the dashboard, from our gateway server or from our phones/);
  // Not a client purges the transcript, not the lead's first-message snippet (leads.mjs).
  assert.match(en, /any short excerpt of its first message kept with the enquiry record stays there/);

  const ar = body(s, 'ar');
  assert.match(ar, /تحتفظ بونا بتلك المحادثة/);
  assert.match(ar, /ثلاثون يوماً قبل أن تصبح استفساراً/);
  assert.match(ar, /فريق بونا/);
  assert.match(ar, /لوحة خاصة/);
  assert.match(ar, /خمس سنوات/);
  assert.match(ar, /تلقائي/);
  assert.match(ar, /ولا يشمل هذا الحذف التلقائي ثلاث نسخ أخرى/);
  assert.doesNotMatch(ar, /نسختين أخريين/);
  assert.match(ar, /وقد تبقى أيضاً في نسخة احتياطية من سجلاتنا مدةً تصل إلى ثلاثين يوماً بعد حذفها \(انظر «مدة الاحتفاظ بالبيانات» أدناه\)\./);
  assert.match(ar, /فخادم بوابة واتساب الذي تشغّله بونا لهذا الرقم يحتفظ بنسخته الخاصة/);
  assert.doesNotMatch(ar, /خدمة واتساب التي يعمل عليها رقمنا/);
  assert.match(ar, /على هواتفنا داخل واتساب، وفق شروط واتساب/);
  assert.match(ar, /من اللوحة أو من خادم البوابة أو من هواتفنا/);
  assert.match(ar, /مقتطف قصير من رسالتها الأولى/);

  // The deletion route is the one the page's contact block and buttons offer (site.json).
  for (const text of [en, ar, policy.contact.en, policy.contact.ar]) {
    assert.ok(text.includes(site.whatsapp.display), 'WhatsApp number');
  }
  assert.ok(en.includes(site.phone.display) && ar.includes(site.phone.display), 'phone number');
});

// “…” below / «…» أدناه is how the WhatsApp conversations section sends the reader on; a
// dated Changes line names the section it added. Renaming a heading must not leave a
// pointer to nothing behind.
const POINTERS = {
  'whatsapp-conversations': { en: /“([^”]+)”\)?\s+below/g, ar: /«([^»]+)»\)?\s+أدناه/g },
  changes: { en: /“([^”]+)”/g, ar: /«([^»]+)»/g },
};
/** A dated Changes line: “28 September 2026: …” / “28 سبتمبر 2026: …”. */
const DATED_LINE = /^\d{1,2} \S+ \d{4}:/u;

function checkPointers(p) {
  const idOf = (locale) => new Map(p.sections.map((x) => [x.heading[locale], x.id]));
  for (const [id, re] of Object.entries(POINTERS)) {
    const s = p.sections.find((x) => x.id === id);
    assert.ok(s, `${id} is missing`);
    const targets = {};
    for (const locale of ['en', 'ar']) {
      const headings = idOf(locale);
      const quoted = [...body(s, locale).matchAll(re[locale])].map((m) => m[1]);
      // The conversations section always sends the reader on. Changes may point nowhere:
      // its dated lines come out once their 30 days are up.
      if (id === 'whatsapp-conversations') assert.ok(quoted.length > 0, `${id}.${locale}: expected at least one pointer to a section`);
      for (const q of quoted) assert.ok(headings.has(q), `${id}.${locale} points to “${q}”, which is no ${locale} heading`);
      targets[locale] = [...new Set(quoted.map((q) => headings.get(q)))].sort();
    }
    assert.deepEqual(targets.ar, targets.en, `${id}: the Arabic text points to the same sections as the English`);
  }
}

test('what the WhatsApp conversations section and a dated change line point to is a real heading, the same in both languages', () => {
  checkPointers(policy);
  // The page flags a material change for 30 days, so the dated Changes line comes out
  // again (these on or after 2026-10-30). Doing that must not turn this test red.
  const later = structuredClone(policy);
  const changes = later.sections.find((x) => x.id === 'changes');
  for (const locale of ['en', 'ar']) changes.body[locale] = changes.body[locale].filter((para) => !DATED_LINE.test(para));
  assert.ok(changes.body.en.length > 0 && changes.body.en.length === changes.body.ar.length, 'Changes keeps its standing paragraph in both languages');
  checkPointers(later);
});

// ---- D1: Bona's AI assistant on Bona's own number (design 2026-11-26 §10; brain/DESIGN-brain §6.3, §11.3) ----
// What the code does (lib/dana-wa.mjs, lib/brain.mjs): it answers every enquiry chat on Bona's own
// number, with no personal name; its first message says it is an AI; the chat and the enquiry facts
// (never the number) go to OpenAI; it hands over on request, on an offer or on what it cannot do,
// and keeps answering about published homes until a person writes; a team member writing quiets it
// for 24 hours; a stop, data or deletion request stops it in that chat and a person takes over.

// Whole words only ("Sadana" is a listing). Arabic writes و ف ب ل ك and ال onto the word itself.
const NAME = {
  en: /\bDana\b/i,
  ar: /(?<![\p{L}\p{M}])(?:[وفبلك]?(?:ال)?)دان[ةا](?![\p{L}\p{M}])/u,
};
const named = (text) => NAME.en.test(text) || NAME.ar.test(text);
/** The paragraph of the WhatsApp conversations section that says what the AI assistant does. */
const aiParagraph = (locale) => section('whatsapp-conversations').body[locale].find((p) => p.includes(
  locale === 'en' ? 'answers messages to our WhatsApp number at any hour' : 'على الرسائل الواردة إلى رقم واتساب بونا في أي وقت'));
/** The sharing paragraph that lists the service providers. */
const providersParagraph = (locale) => section('sharing').body[locale].find((p) => p.startsWith(
  locale === 'en' ? 'Service providers include' : 'تشمل الجهات المقدّمة للخدمة'));

test('the AI assistant paragraph (D1): no name, OpenAI, the hand-over, the 24 hours and the stop rules', () => {
  const s = section('whatsapp-conversations');
  assert.ok(s, 'the section is missing');
  const en = body(s, 'en');
  const ar = body(s, 'ar');
  assert.ok(aiParagraph('en') && aiParagraph('ar'), 'the AI assistant paragraph in both languages');
  assert.equal(s.body.en.indexOf(aiParagraph('en')), s.body.en.length - 1, 'it closes the section');
  assert.match(en, /answers messages to our WhatsApp number at any hour/);
  assert.match(en, /It is an AI system, not a person\. Its first message identifies it as an AI assistant/);
  assert.match(en, /our earlier replies in it and what we hold about your enquiry \(such as your name, interest, budget and district\) are sent to OpenAI, the AI provider that produces the assistant’s replies, which processes them outside Saudi Arabia/);
  assert.match(en, /only prices published on this site/);
  assert.match(en, /when you ask to speak to a person, make an offer or ask for something it cannot do; until a team member writes, it can still answer questions about our published homes/);
  assert.match(en, /It does not answer in a chat for 24 hours after a member of our team last wrote in it/);
  assert.match(en, /If you ask it to stop, or ask about your data or for it to be deleted, a person takes over and it stops answering in your chat/);
  assert.match(en, /deleted from our records/);
  assert.doesNotMatch(en, /ask to view a home/, 'a viewing is booked now, not handed over');
  assert.match(ar, /على الرسائل الواردة إلى رقم واتساب بونا في أي وقت/);
  assert.match(ar, /في أول رسالة منها أنها مساعدة تعمل بالذكاء الاصطناعي/);
  assert.match(ar, /وردودنا السابقة فيها وما لدينا عن استفسارك \(كاسمك واهتمامك وميزانيتك والحي\) إلى OpenAI، مزوّد الذكاء الاصطناعي الذي يُعدّ ردود المساعدة، ويعالجها خارج المملكة/);
  assert.match(ar, /الأسعار المنشورة في هذا الموقع/);
  assert.match(ar, /أو طلبت ما لا يمكنها القيام به؛ وإلى أن يكتب أحد أعضاء الفريق، يمكنها أن تواصل الإجابة عن أسئلتك حول منازلنا المنشورة/);
  assert.match(ar, /ولا تردّ في محادثةٍ خلال الساعات الأربع والعشرين التي تلي آخر رسالة كتبها فيها أحد أعضاء فريقنا/);
  assert.match(ar, /تولّى أمرك أحد أعضاء فريقنا وتوقفت المساعدة الذكية عن الرد في محادثتك/);
  assert.match(ar, /لحذف تلك الرسائل من سجلاتنا/);
  assert.doesNotMatch(ar, /أو طلبت معاينة/);
  assert.doesNotMatch(en + ar, /Retell/, 'the WhatsApp replies are produced with OpenAI (D1)');
  assert.doesNotMatch(body(s, 'ar') + body(section('ai-concierge'), 'ar'), /دانا/, 'no other spelling of the old name either');
  const sharing = section('sharing');
  // D3 (PLAN T28): the website chat runs on the same AI, so sharing names no Retell any more.
  // The website voice call (2026-12-12) runs on OpenAI too.
  assert.match(body(sharing, 'en'), /Google for analytics and for Bona’s viewing calendar; OpenAI for the AI phone assistant, for the website voice call and for our AI assistant’s replies on WhatsApp and in the website chat; and ElevenLabs for the AI phone assistant’s voice\./);
  assert.match(body(sharing, 'en'), /OpenAI for the AI phone assistant/);
  assert.match(body(sharing, 'ar'), /وGoogle للتحليلات ولتقويم معاينات بونا/);
  assert.match(body(sharing, 'ar'), /وOpenAI للمساعدة الهاتفية بالذكاء الاصطناعي وللمكالمة الصوتية على الموقع ولردود مساعدتنا الذكية عبر واتساب وفي محادثة الموقع، وElevenLabs لصوت المساعدة الهاتفية بالذكاء الاصطناعي\./);
  assert.doesNotMatch(body(sharing, 'en') + body(sharing, 'ar'), /Retell/, 'D3: sharing names no Retell');
  // D3 (PLAN T28): the website chat is the same nameless AI assistant on OpenAI; WhatsApp is no AI-free route.
  const concierge = section('ai-concierge');
  assert.match(body(concierge, 'en'), /^Our website chat is answered by the same AI assistant that answers on WhatsApp\. Your messages and the assistant’s recent replies in the chat, with the page you are on and your language, are sent through Bona’s service to OpenAI, the AI provider that produces the assistant’s replies, which processes this information outside Saudi Arabia\./);
  assert.match(body(concierge, 'ar'), /^في محادثة الموقع تردّ عليك مساعدة بونا الذكية نفسها التي تردّ عبر واتساب\. وتُرسل رسائلك وآخر ردود المساعدة في المحادثة، مع الصفحة التي تتصفّحها ولغتك، عبر خدمة بونا إلى OpenAI، مزوّد الذكاء الاصطناعي الذي يُعدّ ردود المساعدة، والذي يعالج هذه البيانات خارج المملكة\./);
  // What the model never sees in clear (lib/minimise: phone, email, IBAN), and the typed phone Bona keeps for the enquiry.
  // "that the service recognises": the masks are patterns (an email in Arabic letters is not one of them; Codex r2).
  assert.match(body(concierge, 'en'), /Phone numbers, email addresses and bank account numbers \(IBAN\) that the service recognises in what you type are masked before it is sent\. Bona keeps a transcript of each website chat, which can include a phone number you type; if you leave your details, they are also saved as an enquiry so that we can reach you\./);
  assert.match(body(concierge, 'ar'), /وتُخفى أرقام الهواتف وعناوين البريد الإلكتروني وأرقام الحسابات البنكية \(آيبان\) التي تتعرّف عليها الخدمة فيما تكتبه قبل إرساله\. وتحتفظ بونا بنصّ كل محادثة على الموقع، وقد يتضمّن رقم الهاتف الذي تكتبه؛ وإن تركت بياناتك حُفظت أيضاً بوصفها استفساراً/);
  // Session storage: the two hours are checked when the chat is restored (client.ts loadChat), and "New conversation"
  // drops a reply still on its way (scripts/test/concierge-reset.test.mjs).
  assert.match(body(concierge, 'en'), /It is not used again once two hours have passed since it was last saved, it stays on your device, and it is erased when you choose “New conversation” or close the tab\./);
  assert.match(body(concierge, 'ar'), /ولا تُستعاد بعد مرور ساعتين على آخر حفظ لها/);
  // The price rule is the assistant's instruction (the reply guard backs it, but cannot read every unmarked number).
  assert.match(body(concierge, 'en'), /is instructed to quote only prices published on this site/);
  assert.match(body(concierge, 'ar'), /وهي موجَّهة إلى ألّا تذكر إلا الأسعار المنشورة على هذا الموقع/);
  assert.match(body(concierge, 'en'), /call Bona’s phone line, described in “The AI phone assistant” below\./);
  assert.match(body(concierge, 'ar'), /اتصل بخط بونا الهاتفي الموضّح في قسم «المساعدة الهاتفية بالذكاء الاصطناعي» أدناه\./);
  // The phone-line section the paragraph points to comes after it, under that heading.
  const order = policy.sections.map((x) => x.id);
  assert.ok(order.indexOf('ai-phone-line') > order.indexOf('ai-concierge'), 'the phone-line section is below the concierge one');
  assert.equal(section('ai-phone-line').heading.en, 'The AI phone assistant');
  assert.equal(section('ai-phone-line').heading.ar, 'المساعدة الهاتفية بالذكاء الاصطناعي');
  assert.match(body(concierge, 'en'), /our AI assistant answers there too, at any hour/);
  assert.match(body(concierge, 'ar'), /وهناك تردّ مساعدة بونا الذكية أيضاً في أي وقت/);
  assert.match(body(concierge, 'en'), /The website chat assistant is not a person/);
  assert.match(body(concierge, 'ar'), /ومساعدة الموقع الذكية ليست شخصاً/);
  assert.doesNotMatch(body(concierge, 'en'), /Use WhatsApp instead if you do not want to use the AI concierge\./);
  assert.ok(policy.updated >= D1_RELEASED, 'the page date moves with D1');
});

test('Bona’s own number (D1): every one-to-one chat is an enquiry except the team’s and not-a-client chats; a chat with a hidden number is not stored', () => {
  const s = section('whatsapp-conversations');
  assert.equal(s.body.en.length, 4, 'own-number paragraph, the dashboard, how long, the AI assistant');
  const [en, ar] = [s.body.en[0], s.body.ar[0]];
  assert.ok(en.startsWith(`Bona’s WhatsApp number, ${site.whatsapp.display}, is Bona’s own and is used only for Bona.`), en);
  assert.ok(ar.startsWith(`رقم واتساب بونا ${site.whatsapp.display} رقمٌ خاص ببونا ولا يُستخدم إلا لأعمالها.`), ar);
  assert.match(en, /Every one-to-one chat with it is treated as an enquiry, except our team’s own chats and chats the owner of Bona has marked as not a Bona client, and Bona stores that conversation/);
  assert.match(ar, /وتُعامَل كل محادثة فردية معه بوصفها استفساراً، عدا محادثات أعضاء فريقنا والمحادثات التي حدّد مالك بونا أنها لا تخص عميلاً لبونا/);
  assert.match(en, /Group chats, broadcast lists, channels and status updates are not stored\./);
  assert.match(ar, /ولا نحتفظ بمحادثات المجموعات ولا بقوائم البث ولا بالقنوات ولا بالحالات\./);
  assert.match(en, /If WhatsApp does not show us the phone number a chat comes from, that conversation is not stored and our AI assistant does not answer it/);
  assert.match(en, /until 30 days after the last one, so that the owner of Bona can answer it himself; if he marks it as not a Bona client, only those ids are kept, for up to a year/);
  assert.match(ar, /وإذا لم يُظهر لنا واتساب رقم الهاتف الذي تصدر منه محادثةٌ ما، فلا نحتفظ بتلك المحادثة ولا تردّ عليها مساعدة بونا الذكية/);
  assert.match(ar, /حتى ثلاثين يوماً من آخر رسالة فيها، ليردّ عليها مالك بونا بنفسه؛ وإذا حدّد أنها لا تخص عميلاً لبونا، لا نحتفظ إلا بتلك المعرّفات، مدةً أقصاها سنة/);
  // A "Not a client" on a chat that never became an enquiry, with its number shown (review of PR #87, rounds 3
  // and 4): the dismissed inbox_candidates row keeps that number and the chat's ids for a year
  // (DISMISSED_KEEP_MS), and a later message is not stored. Only a row dismissed before the move to Bona's own
  // number (BONA_WA_LINKED_AT, 26 Nov 2026 05:25 +03:00) gets the owner's old_out_wrote alert when the chat
  // writes again; that owner_notes row keeps the candidate's id, the code and the time, never the text
  // (DESIGN §3.1, §7.2; PLAN T06 test 16). A row dismissed after the move stays silent, with no alert row, and
  // a hidden-number chat's row keeps its ids only (the sentence before this one): lid-only rows exist only
  // under Bona's own number, so every one of them is dismissed after the move.
  assert.ok(en.endsWith(' If the owner of Bona marks a chat as not a Bona client before it becomes an enquiry, and WhatsApp shows us its number, we keep only that number and the ids WhatsApp gives the chat, for up to a year, so that it is not treated as an enquiry; if it writes to us again, its messages are not stored. If he marked it before Bona’s WhatsApp moved to this number on 26 November 2026, we also keep a record that it wrote and when, linked to that number and those ids, so that he is told.'), en);
  assert.ok(ar.endsWith(' وإذا حدّد مالك بونا أن محادثةً لا تخص عميلاً لبونا قبل أن تصبح استفساراً، وكان واتساب يُظهر لنا رقمها، لا نحتفظ إلا بذلك الرقم ومعرّفات واتساب للمحادثة، مدةً أقصاها سنة، حتى لا تُعامَل بوصفها استفساراً؛ وإذا وردت منها رسائل بعد ذلك، فلا نحتفظ بها. وإن كان قد حدّد ذلك قبل انتقال واتساب بونا إلى هذا الرقم في 26 نوفمبر 2026، احتفظنا كذلك بسجلّ مرتبط بذلك الرقم وتلك المعرّفات يبيّن أنها راسلتنا ومتى، ليعلم مالك بونا بذلك.'), ar);
  // The return-contact record is promised once, only for a mark made before the move, and as what that row
  // keeps (that it wrote, and when), not as "only the day".
  for (const [locale, text, alert, moved] of [
    ['en', en, /we also keep a record that it wrote and when/g, 'If he marked it before Bona’s WhatsApp moved to this number on 26 November 2026, we also keep a record'],
    ['ar', ar, /احتفظنا كذلك بسجلّ/g, 'وإن كان قد حدّد ذلك قبل انتقال واتساب بونا إلى هذا الرقم في 26 نوفمبر 2026، احتفظنا كذلك بسجلّ'],
  ]) {
    assert.equal(text.match(alert)?.length, 1, `${locale}: one return-contact record`);
    assert.ok(text.includes(moved), `${locale}: the record is only for a mark made before the move`);
    assert.doesNotMatch(text, locale === 'en' ? /only the day it wrote/ : /إلا يوم ورودها/, `${locale}: the record keeps the time, not only the day`);
  }
  // The property-word exception belongs to the shared rule: it left the page and waits in the rollback text.
  // Decision (review of PR #87, rounds 1 and 2): Bona's own number keeps no property-word record at all, not
  // even while `#dana live off` (own_inbox '0') brings the shared rule's joins back, or while the identity
  // check has not passed yet. While the configured number is Bona's own (ownNumberFrom 'instance'), the poller
  // stores no inbox_candidates row for a chat with a phone and deletes the open ones already there; a "Not a
  // client" on Chats to check keeps only its ids, and that chat is not stored or answered (PLAN T06 tests
  // 15-16, T07 tests 15-16; DESIGN §3.1). Property-word rows exist only on the personal number, whose page is
  // the rollback text (PR-D1r), so this paragraph needs no copy here.
  assert.ok(!s.body.en.some((p) => p.startsWith('There is one narrow exception')), 'en: the exception is gone');
  assert.ok(!s.body.ar.some((p) => p.startsWith('وهناك استثناء محدود')), 'ar: the exception is gone');
  assert.doesNotMatch(body(s, 'en'), /the next paragraph describes the one narrow exception/);
  assert.doesNotMatch(body(s, 'ar'), /باستثناء محدود نبيّنه في الفقرة التالية/);
});

test('viewing-bookings comes right after the AI phone assistant: what is booked, from which calendar, and no reminders (D1)', () => {
  const ids = policy.sections.map((x) => x.id);
  assert.equal(ids.indexOf('viewing-bookings'), ids.indexOf('ai-phone-line') + 1);
  const s = section('viewing-bookings');
  assert.equal(s.heading.en, 'Viewings booked by our AI assistant');
  assert.equal(s.heading.ar, 'المعاينات التي تحجزها مساعدتنا الذكية');
  const en = body(s, 'en');
  const ar = body(s, 'ar');
  assert.match(en, /our AI assistant can book a viewing of one of our homes in Jeddah for you/);
  assert.match(en, /Sunday to Thursday between 10:00 and 19:00 Saudi time, from the next day onwards, books a one-hour viewing/);
  assert.match(en, /or a member of our team sends you the meeting point before the viewing/);
  assert.match(en, /It does not send reminders\./);
  assert.doesNotMatch(en, /date, time and place/, 'most homes have no exact meeting point on file');
  assert.match(ar, /موعد معاينة لأحد منازلنا في جدة/);
  assert.match(ar, /أو يرسل إليك أحد أعضاء فريقنا نقطة اللقاء قبل الموعد/);
  assert.match(ar, /ولا ترسل تذكيرات\./);
  // The calendar sentence: whose calendar, who provides it, what an entry holds, no invitation, deletion.
  assert.match(en, /Bona’s viewing calendar is a Google Calendar of the owner of Bona, provided by Google, which may process it outside Saudi Arabia under its own terms\. A booking puts in it the time of the viewing, the home, your name and phone number, and a link to your enquiry in our private dashboard; it sends no invitation to you or to anyone else\./);
  assert.match(en, /A request to delete your enquiry covers its calendar entries too\./);
  assert.match(ar, /وتقويم معاينات بونا تقويمٌ في Google لمالك بونا، تقدّمه Google وقد تعالجه خارج المملكة وفق شروطها\./);
  // The Arabic is the authoritative text, so it lists the same entry contents as the English, word for word.
  assert.match(ar, /ويُدرج الحجز فيه وقت المعاينة والعقار واسمك ورقم هاتفك ورابطاً لاستفسارك في لوحتنا الخاصة، ولا يُرسل أي دعوة إليك أو إلى غيرك\./);
  assert.match(ar, /ويشمل طلب حذف استفسارك حذف مواعيده من التقويم أيضاً\./);
});

test('the owner notes (D1): what a note carries, the quote only with a hand-over, and where the notes stay', () => {
  const s = section('data-we-hold');
  assert.equal(s.body.en.length, 4);
  const [en, ar] = [s.body.en[3], s.body.ar[3]];
  assert.match(en, /a short WhatsApp note with the client’s name and phone number, what they are looking for, their first message on WhatsApp or the message written in a form, and a link to the enquiry in our private dashboard/);
  assert.match(en, /whenever our AI assistant passes a conversation to the team \(with a short quote of your latest message\), books a viewing or stops answering in a chat, and one summary a day of new enquiries, viewings and conversations waiting for a reply/);
  assert.equal(en.match(/quote/g)?.length, 1, 'only the hand-over note quotes the client (DESIGN §7.2)');
  assert.match(en, /These notes stay in WhatsApp on his phone and on the WhatsApp gateway server Bona runs; a request to delete your enquiry covers them too\./);
  assert.match(ar, /كلما أحالت مساعدتنا الذكية محادثةً إلى الفريق \(وفيها مقتطف قصير من آخر رسالة منك\)، أو حجزت موعد معاينة، أو توقفت عن الرد في محادثة/);
  assert.equal(ar.match(/مقتطف/g)?.length, 1);
  assert.match(ar, /ويشمل طلب حذف استفسارك حذفها أيضاً\./);
});

test('the rest of D1: who we are, legal basis, retention, transfers, your rights and the contact block', () => {
  assert.ok(section('who-we-are').body.en[1].includes(`Reach us on WhatsApp at ${site.whatsapp.display}, where Bona’s AI assistant answers at any hour and our team replies Sunday to Thursday, 10:00 to 19:00.`));
  assert.ok(section('who-we-are').body.ar[1].includes(`على الرقم ${site.whatsapp.display}، حيث تردّ مساعدة بونا الذكية، التي تعمل بالذكاء الاصطناعي، في أي وقت`));
  const legal = section('legal-basis');
  assert.match(legal.body.en[2], /they make no decision about you with legal or similarly significant effects: a member of our team decides anything that matters, and you can ask for a person at any time\./);
  assert.match(legal.body.ar[2], /لكنها لا تتخذ بشأنك أي قرار تترتب عليه آثار نظامية أو آثار مماثلة في أهميتها/);
  const retention = section('retention');
  assert.match(retention.body.en[2], /A viewing booked by our AI assistant stays in Bona’s viewing calendar as the record of that viewing, and is deleted with your enquiry if you ask us to delete it\./);
  assert.match(retention.body.ar[2], /يبقى موعد المعاينة الذي تحجزه مساعدتنا الذكية في تقويم معاينات بونا بوصفه سجلاً لتلك المعاينة/);
  // deploy.sh snapshots the database before every restart and, when it runs, deletes snapshots older than 30 days
  // (PR-INFRA); bona-api's daily upkeep deletes them at 29 days, so a once-a-day run never lets one pass 30 (PLAN
  // T14, deployed before D1). The sentence promises only that limit, no schedule (review of PR #87, round 4).
  assert.ok(retention.body.en[2].endsWith(' Before each update of our systems we keep a backup copy of our records for up to 30 days, after which it is deleted; a conversation you ask us to delete can therefore remain in a backup for up to 30 days.'), retention.body.en[2]);
  assert.ok(retention.body.ar[2].endsWith(' ونحتفظ قبل كل تحديث لأنظمتنا بنسخة احتياطية من سجلاتنا مدةً أقصاها ثلاثون يوماً، ثم تُحذف؛ لذا قد تبقى المحادثة التي تطلب حذفها في نسخة احتياطية مدةً تصل إلى ثلاثين يوماً.'), retention.body.ar[2]);
  assert.match(body(section('international-transfers'), 'en'), /Bona’s hosting, messaging, calendar, analytics, advertising-measurement, tour and AI providers may process data outside Saudi Arabia\./);
  assert.match(body(section('international-transfers'), 'ar'), /قد يعالج مزوّدو الاستضافة والمراسلة والتقويم والتحليلات/);
  const rights = section('your-rights');
  assert.equal(rights.body.en.length, 4);
  assert.match(rights.body.en[1], /A request about your data is always handled by a person, not by our AI assistant\./);
  assert.match(rights.body.ar[1], /ويتولى أي طلب يتعلق ببياناتك شخصٌ من فريقنا دائماً، لا المساعدة الذكية\./);
  // The opt-out is WhatsApp's (the website chat answers only when written to: D3 review, Codex r1).
  assert.match(rights.body.en[2], /If you would rather receive no automatic replies on WhatsApp, say so in the chat and we will switch the automatic replies off for your chat\. The website chat answers only when you write to it; you can close it at any time and write to us on WhatsApp instead\./);
  assert.match(rights.body.ar[2], /وإن كنت تفضّل ألّا تصلك ردود آلية عبر واتساب، فأخبرنا بذلك في المحادثة وسنوقف الردود الآلية في محادثتك\. أما محادثة الموقع فلا تردّ إلا حين تكتب إليها/);
  assert.match(rights.body.en[3], /Saudi Data & AI Authority \(SDAIA\)/);
  assert.match(rights.body.ar[3], /\(سدايا\)/);
  assert.ok(policy.contact.en.includes(`WhatsApp ${site.whatsapp.display} — Bona’s AI assistant answers at any hour, and our team replies Sunday to Thursday, 10:00–19:00; a request about your data is always handled by a person.`), policy.contact.en);
  assert.ok(policy.contact.ar.includes(`واتساب ${site.whatsapp.display} — تردّ مساعدة بونا الذكية، التي تعمل بالذكاء الاصطناعي، في أي وقت`), policy.contact.ar);
  assert.match(policy.contact.ar, /ويتولى أي طلب يتعلق ببياناتك شخصٌ من فريقنا دائماً/);
});

// The 26 November line stays word for word until its 30 days are up (2026-12-26); it is pinned by its
// SHA-256, because it names the number it replaced and no new copy of that number is written here.
// The D1 line is dated D1_RELEASED, the day D1 merges, so its 30 days run from that date.
const NOV26_SHA256 = {
  en: '6c826d4ba29bc06bb8f2bacf18fe31b4182cf6e1f321bb545ad4a9108b9f67c0',
  ar: '3f82c03dc52eebb3405005a319892310da090f1e77a6f451a0456b38ee726faa',
};
const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
const isNov26 = (locale, text) => sha256(text) === NOV26_SHA256[locale];
/** How the D1 line opens, after its date. */
const D1_OPENING = {
  en: 'Bona’s AI assistant now answers every enquiry chat on Bona’s WhatsApp number at any hour;',
  ar: 'أصبحت مساعدة بونا الذكية، التي تعمل بالذكاء الاصطناعي، تردّ على كل محادثة استفسار على رقم واتساب بونا في أي وقت،',
};
const reEscape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const D1_LINE = {
  en: new RegExp(`^(\\d{1,2}) (\\S+) (\\d{4}): ${reEscape(D1_OPENING.en)}`),
  ar: new RegExp(`^(\\d{1,2}) (\\S+) (\\d{4}): ${reEscape(D1_OPENING.ar)}`),
};
const MONTHS = {
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  ar: ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'],
};
const isoOf = (m, locale) => {
  const month = MONTHS[locale].indexOf(m[2]) + 1;
  assert.ok(month > 0, `${locale}: ${m[2]} is no month name`);
  return `${m[3]}-${String(month).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
};
/** “4 December 2026” / “4 ديسمبر 2026” for 2026-12-04: how a Changes line writes its date. */
const writtenDate = (iso, locale) => `${Number(iso.slice(8, 10))} ${MONTHS[locale][Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

/**
 * The D1 Changes line of policy `p`, checked as of the day `on`. Its 30 days run from D1_RELEASED, not
 * from whatever the text says: until they are up the line must be there in both languages, dated
 * D1_RELEASED, and a rewrite its pattern no longer finds counts as a missing line. Once they are up it
 * may come out (`undefined`). It is one line per language: a second copy fails, at any date.
 */
function checkD1Line(p, on) {
  const changes = p.sections.find((x) => x.id === 'changes');
  const lines = (locale) => changes.body[locale].filter((x) => D1_LINE[locale].test(x));
  const [ens, ars] = [lines('en'), lines('ar')];
  const until = plusDays(D1_RELEASED, 30);
  if (on >= until && !ens.length && !ars.length) return undefined;
  assert.ok(ens.length === 1 && ars.length === 1, `the D1 line in each language, once (due until ${until}; en ${ens.length}, ar ${ars.length})`);
  const [[en], [ar]] = [ens, ars];
  assert.equal(isoOf(en.match(D1_LINE.en), 'en'), D1_RELEASED, 'en: the D1 line carries the D1 date (D1_RELEASED)');
  assert.equal(isoOf(ar.match(D1_LINE.ar), 'ar'), D1_RELEASED, 'ar: the D1 line carries the D1 date (D1_RELEASED)');
  assert.ok(p.updated >= D1_RELEASED, 'the version date at the top moved with it');
  return { en, ar };
}

/**
 * A copy of policy `p` whose Changes carries one D1 line in each language, dated D1_RELEASED, in place of
 * whatever D1 lines `p` has. The check's own test runs on it, so it does not lean on the live line, which
 * comes out once its 30 days are up (and on the PR that takes it out, this test stays green).
 */
function withD1Line(p) {
  const copy = structuredClone(p);
  const changes = copy.sections.find((x) => x.id === 'changes');
  for (const locale of ['en', 'ar']) {
    changes.body[locale] = [...changes.body[locale].filter((x) => !D1_LINE[locale].test(x)),
      `${writtenDate(D1_RELEASED, locale)}: ${D1_OPENING[locale]} (fixture)`];
  }
  if (copy.updated < D1_RELEASED) copy.updated = D1_RELEASED;
  return copy;
}

test('the D1 Changes line stays its 30 days from D1_RELEASED, whatever day D1 merges (the check itself)', () => {
  const fixture = withD1Line(policy);
  const edit = (fn) => {
    const p = structuredClone(fixture);
    const changes = p.sections.find((x) => x.id === 'changes');
    for (const locale of ['en', 'ar']) changes.body[locale] = fn(changes.body[locale], locale);
    return p;
  };
  const lastDay = plusDays(D1_RELEASED, 29);
  assert.equal(plusDays('2026-12-04', 30), '2027-01-03');
  assert.equal(writtenDate('2026-12-04', 'en'), '4 December 2026');
  assert.equal(writtenDate('2026-12-04', 'ar'), '4 ديسمبر 2026');
  // The live checks count days in Riyadh: at 00:30 there on 3 January it is still 2 January in UTC.
  assert.equal(riyadhDay(Date.parse('2027-01-02T21:30:00Z')), '2027-01-03');
  assert.equal(riyadhDay(Date.parse('2027-01-02T20:59:59Z')), '2027-01-02');
  assert.ok(checkD1Line(fixture, lastDay), 'a page with the D1 line passes on its last day');
  // The fixture does not depend on the live page still having the line.
  const live = structuredClone(policy);
  const liveChanges = live.sections.find((x) => x.id === 'changes');
  for (const locale of ['en', 'ar']) liveChanges.body[locale] = liveChanges.body[locale].filter((x) => !D1_LINE[locale].test(x));
  assert.ok(checkD1Line(withD1Line(live), lastDay), 'the fixture also comes from a page whose D1 line is gone');
  // Both lines removed a day early: red, even past the old fixed cutoff of 27 December.
  const removed = edit((paras, locale) => paras.filter((x) => !D1_LINE[locale].test(x)));
  assert.throws(() => checkD1Line(removed, lastDay), /the D1 line in each language/);
  assert.equal(checkD1Line(removed, plusDays(D1_RELEASED, 30)), undefined, 'gone once its 30 days are up');
  // A rewrite of both opening sentences is a missing line, not a pass.
  const rewritten = edit((paras, locale) => paras.map((x) => (D1_LINE[locale].test(x)
    ? x.replace(locale === 'en' ? 'now answers every enquiry chat' : 'تردّ على كل محادثة استفسار', locale === 'en' ? 'answers' : 'تردّ')
    : x)));
  assert.throws(() => checkD1Line(rewritten, lastDay), /the D1 line in each language/);
  // A line dated another day than D1_RELEASED (the date moved without the constant, or the reverse).
  const later = plusDays(D1_RELEASED, 7);
  const moved = edit((paras, locale) => paras.map((x) => (D1_LINE[locale].test(x)
    ? x.replace(writtenDate(D1_RELEASED, locale), writtenDate(later, locale))
    : x)));
  assert.throws(() => checkD1Line(moved, lastDay), /carries the D1 date/);
  // The D1 line twice in one language is one line too many, not a pass (review of PR #87, round 3).
  for (const locale of ['en', 'ar']) {
    const twice = edit((paras, l) => (l === locale ? [...paras, paras.find((x) => D1_LINE[l].test(x))] : paras));
    assert.throws(() => checkD1Line(twice, lastDay), /the D1 line in each language, once/, `${locale}: the D1 line twice`);
  }
});

test('Changes (D1): the September and October lines are gone, the 26 November line stays word for word, and the D1 line says what changed, in both languages (30 days)', () => {
  const changes = section('changes');
  for (const start of ['30 September 2026:', '1 October 2026:']) assert.ok(!changes.body.en.some((p) => p.startsWith(start)), `en still has a ${start} line`);
  for (const start of ['30 سبتمبر 2026:', '1 أكتوبر 2026:']) assert.ok(!changes.body.ar.some((p) => p.startsWith(start)), `ar still has a ${start} line`);
  const nov26 = today() < '2026-12-26';
  if (nov26) for (const locale of ['en', 'ar']) assert.equal(changes.body[locale].filter((p) => isNov26(locale, p)).length, 1, `${locale}: the 26 November line, word for word`);
  const d1 = checkD1Line(policy, today());
  if (!d1) return;
  const { en, ar } = d1;
  // Dated lines run oldest first, so the D1 line comes after the 26 November line, and after the 8 December
  // one (the controller's name, PR #116), which D1 keeps.
  for (const locale of ['en', 'ar']) {
    const days = changes.body[locale].filter((p) => DATED_LINE.test(p)).map((p) => isoOf(p.match(/^(\d{1,2}) (\S+) (\d{4}):/u), locale));
    assert.deepEqual(days, [...days].sort(), `${locale}: the Changes lines in date order`);
    if (today() < '2027-01-07') assert.ok(days.includes('2026-12-08'), `${locale}: the 8 December line`);
  }
  assert.match(en, /its replies are now produced with OpenAI instead of Retell, and it no longer uses a personal name\./);
  assert.match(en, /We rewrote “WhatsApp conversations with our team” for Bona’s own number, added “Viewings booked by our AI assistant” \(it can book a viewing into Bona’s viewing calendar, a Google Calendar\), and added to “The data we hold, and why” the WhatsApp notes the owner of Bona receives about new enquiries, hand-overs and bookings\./);
  assert.match(ar, /وصارت ردودها تُعدّ باستخدام OpenAI بدلاً من Retell، ولم تعد تحمل اسماً شخصياً\./);
  assert.match(ar, /وأعدنا كتابة قسم «محادثات واتساب مع فريق بونا» ليناسب رقم بونا الخاص، وأضفنا قسم «المعاينات التي تحجزها مساعدتنا الذكية»/);
  assert.match(ar, /ملاحظات واتساب التي تصل مالكَ بونا عن الاستفسارات الجديدة والإحالات والحجوزات\./);
});

// The AI providers the brain may call (services/api/lib/brain/providers.mjs, PR-BR) are pinned, and
// each one is named on the page before the code may call it: adding a provider is a privacy release
// first (brain/DESIGN-brain §2.1, §11.3). Until PR-BR creates lib/brain/, the list is the pinned one of
// the design. Once that directory exists, providers.mjs must be in it and export PROVIDERS as the
// design pins it, an array of provider ids such as ['openai']: a moved or renamed module, or another
// shape, fails here rather than letting the check fall back to the pinned list for good.
const PROVIDER_NAMES = Object.freeze({ openai: 'OpenAI' });
const BRAIN_DIR = new URL('../../services/api/lib/brain/', import.meta.url);
/** PROVIDERS as DESIGN-brain §2.1 pins it: a non-empty array of lower-case provider ids. */
function providerIds(list) {
  assert.ok(Array.isArray(list) && list.length > 0, `PROVIDERS is a non-empty array of provider ids, not ${JSON.stringify(list)}`);
  for (const id of list) assert.ok(typeof id === 'string' && /^[a-z][a-z0-9-]*$/.test(id), `PROVIDERS entry ${JSON.stringify(id)} is no provider id`);
  return [...list];
}
async function brainProviders(dir = BRAIN_DIR) {
  if (!fs.existsSync(dir)) return ['openai'];
  const file = new URL('providers.mjs', dir);
  assert.ok(fs.existsSync(file), `providers.mjs not found in ${fileURLToPath(dir)}: the provider cross-check reads PROVIDERS from it`);
  const { PROVIDERS } = await import(file.href);
  return providerIds(PROVIDERS);
}

test('the provider cross-check reads PROVIDERS as the design pins it, and fails closed once lib/brain/ exists (the check itself)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-providers-'));
  try {
    let n = 0;
    /** A lib/brain/ of its own for each case: an imported module is cached by its URL. */
    const brainWith = (source) => {
      const dir = path.join(tmp, `brain-${n += 1}`);
      fs.mkdirSync(dir);
      if (source !== null) fs.writeFileSync(path.join(dir, 'providers.mjs'), source);
      return pathToFileURL(`${dir}/`);
    };
    assert.deepEqual(await brainProviders(pathToFileURL(`${tmp}/absent/`)), ['openai'], 'no lib/brain/ yet: the pinned list');
    await assert.rejects(brainProviders(brainWith(null)), /providers\.mjs not found/, 'lib/brain/ without providers.mjs');
    assert.deepEqual(await brainProviders(brainWith("export const PROVIDERS = Object.freeze(['openai']);\n")), ['openai']);
    for (const bad of ["{ openai: 'anthropic' }", "[{ id: 'openai' }]", "['OpenAI']", '[]', "'openai'"]) {
      await assert.rejects(brainProviders(brainWith(`export const PROVIDERS = ${bad};\n`)), /PROVIDERS/, bad);
    }
    await assert.rejects(brainProviders(brainWith('export const OTHER = 1;\n')), /PROVIDERS is a non-empty array/, 'no PROVIDERS export');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

/** AI vendors the page must never name: none of them gets a Bona chat (brain/DESIGN-brain §2.1). */
const EXCLUDED_VENDORS = [/deepseek/i, /\bxAI\b/i, /\bgrok\b/i, /\banthropic\b/i];

/** The concierge section's history sentence (D3): the one place in it that names Retell, as what the chat ran on before. */
const CONCIERGE_RETELL = {
  en: 'Until 6 December 2026 this website chat and its voice calls ran on Retell; the transcripts and call information we kept from them are handled as described here, and copies that service made before then stay with it under its own terms until we have them deleted.',
  ar: 'وحتى 6 ديسمبر 2026 كانت محادثة الموقع ومكالماتها الصوتية تعمل عبر Retell؛ ونتعامل مع ما احتفظنا به منها من نصوص وبيانات مكالمات كما هو موضّح هنا، وتبقى النسخ التي احتفظت بها تلك الخدمة قبل ذلك لديها وفق شروطها إلى أن تُحذف بطلب منّا.',
};
/** The D3 Changes line (PLAN T28): the website chat moved off Retell. */
const D3_TEXT = {
  en: '11 December 2026: our website chat now uses the same AI assistant and AI provider (OpenAI) as WhatsApp, instead of Retell, and the website’s voice-call button was replaced by a link to call Bona’s phone line.',
  ar: '11 ديسمبر 2026: أصبحت مساعدة بونا الذكية نفسها، بمزوّد الذكاء الاصطناعي نفسه (OpenAI) كما في واتساب، هي التي تردّ في محادثة الموقع بدلاً من Retell، وأصبح في الموقع رابطٌ للاتصال بخط بونا الهاتفي مكان زرّ المكالمة الصوتية.',
};
const D3_LINE = { en: new RegExp(`^${reEscape(D3_TEXT.en)}$`), ar: new RegExp(`^${reEscape(D3_TEXT.ar)}$`) };
/** Policy `p` with exactly one D3 line per language (a fixture: the self-tests must not depend on the live page's date). */
const withD3Line = (p) => {
  const q = structuredClone(p);
  const changes = q.sections.find((x) => x.id === 'changes');
  for (const l of ['en', 'ar']) changes.body[l] = [...changes.body[l].filter((x) => !D3_LINE[l].test(x)), D3_TEXT[l]];
  return q;
};
/** D3's Changes line stays 30 days from its release (the page flags material changes for 30 days). */
const D3_RELEASED = '2026-12-11';
const D3_FLAG_UNTIL = plusDays(D3_RELEASED, 30);
/** The D1 line's clause that names Retell, as history. */
const D1_RETELL = { en: 'its replies are now produced with OpenAI instead of Retell', ar: 'وصارت ردودها تُعدّ باستخدام OpenAI بدلاً من Retell' };

/**
 * Where privacy.json `p` may name Retell, which no longer runs anything on the site since D3 (PLAN T28): only as
 * history. The concierge section's last sentence of its first paragraph ("Until 11 December 2026 … ran on
 * Retell"), once; in Changes the D1 line's "instead of Retell" and the D3 line, each once. Sharing names it
 * nowhere. A Retell claim added anywhere else, or a second one in those sections (such as "Retell also produces
 * the WhatsApp replies"), fails.
 */
function checkRetell(p, on = today()) {
  const sec = (id) => p.sections.find((x) => x.id === id);
  // Every string of the page, any case: Retell may sit only in the concierge section's first paragraph or in a
  // Changes paragraph (the checks below then pin which sentence and which lines). An intro, a heading, the contact
  // block or a lowercase "retell" anywhere else fails here.
  const conciergeAt = p.sections.findIndex((x) => x.id === 'ai-concierge');
  const changesAt = p.sections.findIndex((x) => x.id === 'changes');
  // Arabic diacritics are stripped first (ريتِل is ريتل); the English name is a whole word (not "retelling").
  const plain = (x) => x.replace(/[\u064B-\u065F\u0670]/g, '');
  for (const [where, text] of stringsOf(p).filter(([, x]) => /\bretell\b|ريت[يا]?ل/i.test(plain(x)))) {
    const at = /^sections\[(\d+)\]\.body\.(en|ar)\[(\d+)\]$/.exec(where);
    const ok = at !== null && ((Number(at[1]) === conciergeAt && at[3] === '0') || Number(at[1]) === changesAt);
    assert.ok(ok, `privacy.json ${where} names Retell: ${text.slice(0, 80)}`);
    assert.doesNotMatch(plain(text), /\b(?!Retell\b)[Rr][Ee][Tt][Ee][Ll][Ll]\b|ريت[يا]?ل/, `privacy.json ${where} names Retell in another case or spelling`);
  }
  for (const s of p.sections) {
    if (!['ai-concierge', 'sharing', 'changes'].includes(s.id)) assert.doesNotMatch(JSON.stringify(s), /Retell/, `${s.id} names Retell`);
  }
  for (const locale of ['en', 'ar']) {
    const concierge = sec('ai-concierge');
    assert.equal(body(concierge, locale).match(/Retell/g)?.length, 1, `${locale}: ai-concierge names Retell once`);
    assert.ok(concierge.body[locale][0].endsWith(CONCIERGE_RETELL[locale]), `${locale}: ai-concierge names Retell only in its history sentence about the website chat`);
    // At most twice in all of Changes, the D1 line and the D3 line once each: two copies of one line would each
    // pass the per-line checks below.
    const retellLines = sec('changes').body[locale].filter((x) => x.includes('Retell'));
    assert.ok((body(sec('changes'), locale).match(/Retell/g)?.length ?? 0) <= 2, `${locale}: Changes names Retell more than twice`);
    assert.ok(retellLines.filter((x) => D1_LINE[locale].test(x)).length <= 1, `${locale}: Changes names Retell in two D1 lines`);
    assert.ok(retellLines.filter((x) => D3_LINE[locale].test(x)).length <= 1, `${locale}: Changes names Retell in two D3 lines`);
    // The D3 line itself must be there for its 30 days (it is the one dated flag of the move off Retell).
    if (on < D3_FLAG_UNTIL) assert.equal(sec('changes').body[locale].filter((x) => D3_LINE[locale].test(x)).length, 1, `${locale}: the D3 Changes line (Retell) is missing`);
    for (const para of retellLines) {
      assert.equal(para.match(/Retell/g).length, 1, `${locale}: a Changes line names Retell once`);
      if (D3_LINE[locale].test(para)) continue;
      assert.ok(D1_LINE[locale].test(para), `${locale}: Changes names Retell outside the D1 and D3 lines: ${para.slice(0, 80)}`);
      assert.ok(para.includes(D1_RETELL[locale]), `${locale}: the D1 line names Retell only as what OpenAI replaced`);
    }
  }
  for (const locale of ['en', 'ar']) {
    assert.doesNotMatch(body(sec('sharing'), locale), /Retell/, `${locale}: sharing names Retell (the website chat left it on 11 December 2026, D3)`);
  }
  assert.doesNotMatch(p.contact.en + p.contact.ar, /Retell/);
}

/** Every string in a JSON value, with where it sits: [['sections[3].body.en[0]', '…'], …]. */
const stringsOf = (x, where = '') => typeof x === 'string' ? [[where, x]]
  : Array.isArray(x) ? x.flatMap((v, i) => stringsOf(v, `${where}[${i}]`))
  : x && typeof x === 'object' ? Object.entries(x).flatMap(([k, v]) => stringsOf(v, where ? `${where}.${k}` : k))
  : [];

/**
 * privacy.json `p` names the assistant nowhere but in the 26 November line, which is history: matched by its
 * hash AND by where it sits, a paragraph of Changes in its own language. Moved into another section, into the
 * other language or into the contact block, the same words fail.
 */
function checkNoName(p) {
  const changesAt = p.sections.findIndex((x) => x.id === 'changes');
  for (const [where, text] of stringsOf(p).filter(([, x]) => named(x))) {
    const at = /^sections\[(\d+)\]\.body\.(en|ar)\[\d+\]$/.exec(where);
    const history = at !== null && Number(at[1]) === changesAt && isNov26(at[2], text);
    assert.ok(history, `privacy.json ${where} names the assistant: ${text.slice(0, 120)}`);
  }
}

test('every AI provider the assistant may call is named where the page says who gets the chat; no other AI vendor is named; Retell only as history (D3)', async () => {
  const providers = await brainProviders();
  assert.ok(providers.length > 0, 'the brain names at least one provider');
  for (const id of providers) {
    const name = Object.hasOwn(PROVIDER_NAMES, id) ? PROVIDER_NAMES[id] : undefined;
    assert.ok(name, `${id}: name this provider on the privacy page (WhatsApp paragraph and sharing, EN and AR) before the code may call it`);
    for (const locale of ['en', 'ar']) {
      assert.ok(aiParagraph(locale)?.includes(name), `${locale}: the WhatsApp paragraph names ${name}`);
      // D3: the website chat runs on the same brain, so its paragraph names the provider too.
      assert.ok(section('ai-concierge').body[locale][0].includes(name), `${locale}: the website chat paragraph names ${name}`);
      assert.ok(providersParagraph(locale)?.includes(name), `${locale}: sharing names ${name}`);
    }
  }
  for (const re of EXCLUDED_VENDORS) assert.doesNotMatch(JSON.stringify(policy) + JSON.stringify(faq), re);
  checkRetell(policy);
  assert.doesNotMatch(JSON.stringify(faq), /Retell/);
});

test('the Retell and no-name checks catch a Retell claim added to the concierge text or Changes, and the old name moved out of Changes (the checks themselves)', () => {
  checkRetell(policy);
  checkNoName(policy);
  const edited = (id, locale, fn) => {
    const p = structuredClone(policy);
    const s = p.sections.find((x) => x.id === id);
    s.body[locale] = fn(s.body[locale]);
    return p;
  };
  const claim = { en: ' Retell also produces our AI assistant’s WhatsApp replies.', ar: ' وتُعدّ Retell أيضاً ردود مساعدتنا الذكية عبر واتساب.' };
  for (const locale of ['en', 'ar']) {
    for (const id of ['ai-concierge', 'changes']) {
      const p = edited(id, locale, (paras) => paras.map((x, i) => (i === paras.length - 1 ? x + claim[locale] : x)));
      assert.throws(() => checkRetell(p), /names Retell/, `${locale}: a Retell claim added to ${id}`);
    }
  }
  // The D1 line twice in one language names Retell twice in Changes: each copy alone looks right, the two do
  // not (review of PR #87, round 3). On a fixture line, so the case still runs once the live line is out.
  // Each duplicate rule is shown on its own: the other dated line is taken out first (a date after D3's 30 days, so
  // its absence is allowed), so the total count alone cannot be what trips it (D3 review, Codex r1).
  const after = '2027-02-01';
  for (const locale of ['en', 'ar']) {
    const p = withD1Line(withD3Line(policy));
    const changes = p.sections.find((x) => x.id === 'changes');
    changes.body[locale] = changes.body[locale].filter((x) => !D3_LINE[locale].test(x));
    const at = changes.body[locale].findIndex((x) => D1_LINE[locale].test(x));
    changes.body[locale][at] = `${writtenDate(D1_RELEASED, locale)}: ${D1_OPENING[locale]} ${D1_RETELL[locale]}.`;
    checkRetell(p, after);
    changes.body[locale].push(changes.body[locale][at]);
    assert.throws(() => checkRetell(p, after), /in two D1 lines/, `${locale}: the D1 line twice`);
  }
  for (const locale of ['en', 'ar']) {
    const p = withD3Line(policy);
    const changes = p.sections.find((x) => x.id === 'changes');
    const d3 = D3_TEXT[locale];
    changes.body[locale] = changes.body[locale].filter((x) => !D1_LINE[locale].test(x));
    checkRetell(p, after);
    changes.body[locale].push(d3);
    assert.throws(() => checkRetell(p, after), /in two D3 lines/, `${locale}: the D3 line twice`);
    // And within its 30 days the D3 line cannot simply go.
    const gone = withD3Line(policy);
    const gc = gone.sections.find((x) => x.id === 'changes');
    gc.body[locale] = gc.body[locale].filter((x) => !D3_LINE[locale].test(x));
    assert.throws(() => checkRetell(gone, D3_RELEASED), /the D3 Changes line \(Retell\) is missing/, `${locale}: the D3 line removed early`);
  }
  // Retell in the intro, a heading, the contact block or in lower case anywhere: all fail.
  for (const locale of ['en', 'ar']) {
    const intro = structuredClone(policy);
    intro.intro[locale] = `${intro.intro[locale]} Retell.`;
    assert.throws(() => checkRetell(intro), /names Retell/, `${locale}: Retell in the intro`);
    const heading = structuredClone(policy);
    heading.sections.find((x) => x.id === 'sharing').heading[locale] += ' (Retell)';
    assert.throws(() => checkRetell(heading), /names Retell/, `${locale}: Retell in the sharing heading`);
    const lower = structuredClone(policy);
    const providers = lower.sections.find((x) => x.id === 'sharing').body[locale];
    providers[1] = `${providers[1]} retell`;
    assert.throws(() => checkRetell(lower), /names Retell/, `${locale}: a lowercase retell in sharing`);
    const back = structuredClone(policy);
    const sharingBack = back.sections.find((x) => x.id === 'sharing').body[locale];
    sharingBack[1] = `${sharingBack[1]} Retell`;
    assert.throws(() => checkRetell(back), /names Retell/, `${locale}: Retell put back into sharing`);
    const arabic = structuredClone(policy);
    arabic.sections.find((x) => x.id === 'whatsapp-conversations').body[locale].push('ريتيل');
    assert.throws(() => checkRetell(arabic), /names Retell/, `${locale}: Retell in Arabic letters`);
    const marked = structuredClone(policy);
    marked.sections.find((x) => x.id === 'sharing').body[locale][1] += ' ريتِل';
    assert.throws(() => checkRetell(marked), /names Retell/, `${locale}: Retell in Arabic letters with a diacritic`);
    const word = structuredClone(policy);
    word.sections.find((x) => x.id === 'whatsapp-conversations').body[locale].push('retelling the story');
    checkRetell(word);
    // A claim on the standing Changes paragraph (no dated line), with the D1 and D3 lines both taken out.
    const standing = structuredClone(policy);
    const sc = standing.sections.find((x) => x.id === 'changes');
    sc.body[locale] = sc.body[locale].filter((x) => !D1_LINE[locale].test(x) && !D3_LINE[locale].test(x));
    sc.body[locale][0] += claim[locale];
    assert.throws(() => checkRetell(standing, '2027-02-01'), /outside the D1 and D3 lines/, `${locale}: a claim on the standing Changes paragraph`);
    const cased = structuredClone(policy);
    const c0 = cased.sections.find((x) => x.id === 'ai-concierge').body[locale];
    c0[0] = `${c0[0]} RETELL`;
    assert.throws(() => checkRetell(cased), /names Retell/, `${locale}: another case of Retell in the concierge paragraph`);
  }
  // The 26 November line names the old assistant; it is allowed in Changes, in its own language, and nowhere else.
  for (const locale of ['en', 'ar']) {
    const line = section('changes').body[locale].find((x) => isNov26(locale, x));
    if (!line) continue; // taken out after its 30 days: nothing left to move
    const other = locale === 'en' ? 'ar' : 'en';
    const moved = structuredClone(policy);
    const changes = moved.sections.find((x) => x.id === 'changes');
    changes.body[locale] = changes.body[locale].filter((x) => x !== line);
    moved.sections.find((x) => x.id === 'whatsapp-conversations').body[locale].push(line);
    assert.throws(() => checkNoName(moved), /names the assistant/, `${locale}: the 26 November line moved into another section`);
    const swapped = structuredClone(policy);
    swapped.sections.find((x) => x.id === 'changes').body[other].push(line);
    assert.throws(() => checkNoName(swapped), /names the assistant/, `${locale}: the 26 November line in the ${other} text`);
    const contact = structuredClone(policy);
    contact.contact[locale] += ` ${line}`;
    assert.throws(() => checkNoName(contact), /names the assistant/, `${locale}: the 26 November line appended to the contact block`);
  }
});

test('no personal name (D1): Bona’s AI assistant is nameless on the privacy page, in the FAQ, in the concierge strings and in site.json', async () => {
  // The one exception is history: the 26 November Changes line, verbatim until 2026-12-26.
  checkNoName(policy);
  for (const [file, data] of [['faq.json', faq], ['site.json', site]]) {
    assert.deepEqual(stringsOf(data).filter(([, x]) => named(x)).map(([where]) => where), [], `${file} names the assistant`);
  }
  assert.deepEqual(site.concierge.name, { en: 'Bona’s AI assistant', ar: 'مساعدة بونا الذكية' }, 'the panel label (Concierge.astro falls back to the old name without it)');
  const { ui } = await import('../../src/lib/i18n.ts');
  const concierge = Object.entries(ui).filter(([k]) => k.startsWith('concierge'));
  assert.ok(concierge.length >= 25, 'the concierge strings'); // the voice call's strings went with T28
  for (const [k, v] of concierge) assert.ok(!named(v.en) && !named(v.ar), `ui.${k} names the assistant: ${v.en} / ${v.ar}`);
  // The matcher itself: whole words, with the Arabic prefixes, and not a listing that contains the letters.
  for (const yes of ['Dana', 'dana.', 'دانة', 'ودانة', 'مع دانة', 'دانا']) assert.ok(named(yes), yes);
  for (const no of ['Sadana Townhouse', 'سدانة', 'ميدانا']) assert.ok(!named(no), no);
});

test('the personal-number rollback page (PR-D1r) needs no D1 revert: the old shared-rule paragraphs plus D1’s others name OpenAI, and neither Retell nor a name', async () => {
  assert.equal(rollback.section, 'whatsapp-conversations');
  const page = structuredClone(policy);
  const s = page.sections.find((x) => x.id === rollback.section);
  for (const locale of ['en', 'ar']) {
    assert.equal(rollback.body[locale].length, 2, `${locale}: the old first paragraph and the property-word exception`);
    s.body[locale] = [...rollback.body[locale], ...s.body[locale].slice(1)];
  }
  const providers = await brainProviders();
  for (const locale of ['en', 'ar']) {
    const text = body(s, locale);
    for (const id of providers) assert.ok(text.includes(PROVIDER_NAMES[id]), `${locale}: the rollback page names ${PROVIDER_NAMES[id]}`);
    assert.doesNotMatch(text, /Retell/, `${locale}: the rollback page names Retell`);
    assert.ok(!named(text), `${locale}: the rollback page names the assistant`);
  }
  // Its pointers still lead to real headings, the same ones in both languages.
  checkPointers(page);
});

test('the FAQ (D1): 14 questions or more; a viewing is booked on WhatsApp for homes in Jeddah; who answers there; how to reach a person', () => {
  assert.ok(faq.items.length >= 14, `${faq.items.length} questions`);
  assert.ok(faq.updated >= D1_RELEASED, 'the FAQ date moves with D1');
  const item = (id) => faq.items.find((x) => x.id === id);
  for (const id of ['contact', 'viewing', 'whatsapp-assistant', 'speak-to-a-person']) {
    assert.ok(item(id), id);
    assert.equal(item(id).a.en.length, item(id).a.ar.length, `${id}: the Arabic says what the English does`);
  }
  const contact = item('contact');
  assert.match(contact.a.en[0], /Bona’s AI assistant answers there at any hour, in Arabic or English, and says that it is an AI; our team replies Sunday to Thursday, 10:00 to 19:00 Saudi time/);
  assert.match(contact.a.ar[0], /تردّ عليك هناك مساعدة بونا الذكية، التي تعمل بالذكاء الاصطناعي، في أي وقت/);
  assert.equal(contact.a.en[2], 'Send the listing reference with your message and you will get a straight answer about that home.');
  assert.equal(contact.a.ar[2], 'أرسل رقم العقار مع رسالتك لتحصل على إجابة مباشرة عن ذلك المنزل.');
  const viewing = item('viewing');
  assert.deepEqual(viewing.q, { en: 'How do I book a viewing with Bona?', ar: 'كيف أحجز معاينة مع بونا؟' });
  assert.match(viewing.a.en[0], /For our homes in Jeddah, our AI assistant offers you the free times — Sunday to Thursday, 10:00 to 19:00, from the next day onwards — books the one you choose as a one-hour viewing and confirms it in the chat; for our homes elsewhere, a member of our team arranges it with you\./);
  assert.match(viewing.a.ar[0], /ولمنازلنا في جدة تعرض عليك مساعدتنا الذكية/);
  assert.match(viewing.a.en[1], /If the home’s owner needs another time, or the home is no longer available, we tell you in the same chat/);
  const assistant = item('whatsapp-assistant');
  assert.deepEqual(assistant.q, { en: 'Who answers when I write to Bona on WhatsApp?', ar: 'من يردّ عليّ عندما أراسل بونا عبر واتساب؟' });
  assert.match(assistant.a.en[0], /Usually Bona’s AI assistant, at any hour\. It is not a person, and its first message says so\./);
  assert.match(assistant.a.en[1], /when one of us writes in it, the assistant steps back for 24 hours/);
  assert.match(assistant.a.ar[1], /توقفت المساعدة الذكية عن الرد مدة أربع وعشرين ساعة/);
  const person = item('speak-to-a-person');
  assert.deepEqual(person.q, { en: 'Can I speak to a person instead of the AI assistant?', ar: 'هل يمكنني التحدث إلى شخص بدلاً من المساعدة الذكية؟' });
  assert.match(person.a.en[0], /the assistant passes the conversation to our team, who reply Sunday to Thursday, 10:00 to 19:00; until then it can still answer questions about our published homes/);
  assert.match(person.a.en[0], /If you would rather receive no automatic replies at all, say so and we will switch them off for your chat\./);
  assert.match(person.a.ar[0], /وإن كنت تفضّل ألّا تصلك ردود آلية أصلاً، فأخبرنا بذلك وسنوقفها لمحادثتك\./);
  // The Arabic FAQ keeps the left-to-right mark in front of every +966 number.
  for (const it of faq.items) for (const p of it.a.ar) for (const m of p.matchAll(/(.)\+966/gu)) assert.equal(m[1], '‎', `${it.id}: +966 without U+200E`);
});

test('the site copy around the assistant (D1): nameless, it answers at any hour, the cookie link lands on a real section', async () => {
  const { ui } = await import('../../src/lib/i18n.ts');
  const EXPECT = {
    contactBandText: ['WhatsApp is the fastest way to reach us. Bona’s AI assistant answers at any hour, and a principal follows up personally.', 'واتساب أسرع طريقة للوصول إلينا. تردّ مساعدة بونا الذكية، التي تعمل بالذكاء الاصطناعي، في أي وقت، ويتابع معك أحد شركاء الدار بنفسه.'],
    enquiryPanelText: ['One message: Bona’s AI assistant answers straight away, and a principal follows up personally.', 'رسالة واحدة: تردّ مساعدة بونا الذكية، التي تعمل بالذكاء الاصطناعي، فوراً، ويتابع معك أحد شركاء الدار بنفسه.'],
    privacyMetaDesc: ['How Bona handles the personal information you share with us, on this site, on WhatsApp and by phone.', 'كيف تتعامل بونا مع المعلومات الشخصية التي تشاركها معنا، على هذا الموقع وعبر واتساب والهاتف.'],
    conciergeOfflineText: ['The concierge is not reachable at the moment. Write to us on WhatsApp; ask for a person there and one of us will reply.', 'الكونسيرج غير متاح في هذه اللحظة. راسلنا عبر واتساب، واطلب التحدث إلى شخص ليردّ عليك أحدنا.'],
    conciergeConversation: ['Conversation with Bona’s AI assistant', 'المحادثة مع مساعدة بونا الذكية'],
    conciergeTyping: ['Bona’s assistant is typing', 'مساعدة بونا تكتب'],
    conciergeInputLabel: ['Write to Bona’s assistant', 'اكتب إلى مساعدة بونا'],
    conciergeOfflineTitle: ['Bona’s assistant is resting', 'مساعدة بونا في استراحة'],
    conciergeAskDana: ['Ask the AI assistant', 'اسأل المساعدة الذكية'],
    conciergeAskAboutHome: ['Ask the AI assistant about this home', 'اسأل المساعدة الذكية عن هذا المنزل'],
  };
  for (const [k, [en, ar]] of Object.entries(EXPECT)) assert.deepEqual(ui[k], { en, ar }, `ui.${k}`);
  // T28 (PR #111) took the voice call off the panel: the two call-state strings are gone, and the AI note is
  // T28's, with no recording in it (concierge-call-link.test.mjs pins its words).
  // The consent banner's privacy link opens the section that describes the site's own records.
  const consent = fs.readFileSync(new URL('../../src/components/Consent.astro', import.meta.url), 'utf8');
  const anchor = consent.match(/localePath\(locale, '\/privacy\/'\)\}#([\w-]+)`/)?.[1];
  assert.equal(anchor, 'what-this-site-collects');
  assert.ok(section(anchor), `#${anchor} is a section of the policy`);
  const meta = read('../../marketing/page-meta.json')['/privacy/'].description;
  assert.equal(meta.en, 'How Bona handles your personal data under the Saudi PDPL: what this site collects, WhatsApp enquiries and AI replies, viewing bookings, retention, sharing and your rights.');
  assert.equal(meta.ar, 'كيف تتعامل بونا مع بياناتك الشخصية وفق نظام حماية البيانات الشخصية السعودي: ما يجمعه الموقع، واستفسارات واتساب والردود الآلية، وحجز المعاينات، والاحتفاظ، والمشاركة، وحقوقك.');
  // The /contact/ entry of llms.txt and llms-full.txt (gen-llms.mjs reads it): WhatsApp is answered at any
  // hour, and the office hours are the team's (review of PR #87, round 2; test/llms-knowledge.test.mjs checks the built files).
  const contact = read('../../marketing/page-meta.json')['/contact/'].description;
  assert.ok(contact.en.includes(`Bona’s AI assistant answers WhatsApp at any hour; our team replies ${site.hours.en}.`), contact.en);
  assert.ok(contact.ar.includes('تردّ مساعدة بونا الذكية، التي تعمل بالذكاء الاصطناعي، على واتساب في أي وقت، ويردّ فريقنا من الأحد إلى الخميس'), contact.ar);
  // The Arabic hours are site.json's too, not only the weekdays (review of PR #87, round 3).
  const [, opens, closes] = /(\d{2}:\d{2}) – (\d{2}:\d{2})/.exec(site.hours.en) ?? [];
  assert.ok(opens && site.hours.ar.includes(`${opens} – ${closes}`), 'site.json: the same hours in both languages');
  assert.ok(contact.ar.includes(`ويردّ فريقنا من الأحد إلى الخميس، ${opens}–${closes}.`), contact.ar);
  assert.doesNotMatch(contact.en, /WhatsApp or by phone, Sunday to Thursday/);
});

// The shared rule (the owner's personal number) keeps a short record of chats that use a property
// word. Bona's own number does not (D1; and, by the review decision above, not while own_inbox is off
// either), so that text left the page; it waits, word for word, in the rollback json (DESIGN §13.2,
// PR-D1r), and these asserts pin it there.
// The rollback paragraphs are the section's first two as published before D1 (13e4954), byte for byte:
// any edit, such as another lookback than 30 days, is a new privacy text and fails here first. Pinned by
// SHA-256 like the 26 November line, so this file holds no second copy of them.
const SHARED_NUMBER_SHA256 = {
  en: ['0b2f4130a36840b08af4c3c01b09a39ca308f37812aad7dd54bbdee1cbfe97f5', 'ed761efe51b8c1f0a28c72a8b008348f17b42251e984ac5634563dfbf4a21d15'],
  ar: ['1ccfe08448445ba4e01c945217e4ae9eeeaa52adc1379c816c3677d382cb49a1', '29d857e9a58e5ef02b5f4fcca7b0a4de6d513fc120746d0d4803c94b3b657411'],
};
test('the shared-number text (rollback) is the text published before D1, word for word, in both languages', () => {
  for (const locale of ['en', 'ar']) {
    assert.deepEqual(rollback.body[locale].map(sha256), SHARED_NUMBER_SHA256[locale], `${locale}: whatsapp-conversations [0] and [1] as of 13e4954`);
  }
  assert.match(rollback.body.en[0], /up to 30 days before it became an enquiry/);
  assert.match(rollback.body.ar[0], /خلال مدة أقصاها ثلاثون يوماً قبل أن تصبح استفساراً/);
});

test('the shared-number text (rollback) names the chats kept only to be checked: what is kept, for how long, and that the conversation is not (D17)', () => {
  const s = rollback;
  assert.ok(s?.body, 'the rollback text is missing');
  const en = body(s, 'en');
  // What keeps a chat, exactly as the code decides it (lib/inbox/eligibility.mjs
  // PROPERTY_WORDS, lib/wa-poller.mjs candidateWordsOf): one of the listed property words,
  // in a message sent or received; a property document named in a message or a file name
  // (a brochure, or another kind next to a property word: eligibility.mjs
  // mentionsPropertyDocument); a document the owner sends that calls itself one of the kinds,
  // or names TK. Not "looks like a property enquiry": that promised a judgement the code does
  // not make, nor "such as a brochure, a floor plan or a price list": a floor plan or a price
  // list alone keeps nothing (final review, 2026-09-29).
  assert.doesNotMatch(en, /looks like a property enquiry/);
  assert.match(en, /When a message sent or received on our number uses one of these property words — villa, apartment, rent \(rental, for rent\), for sale, real estate, property, duplex, penthouse, townhouse, or in Arabic فيلا, شقة, إيجار \(للإيجار\), للبيع, عقار, دوبلكس, بنتهاوس, تاون هاوس —/);
  assert.doesNotMatch(en, /such as a brochure, a floor plan or a price list/);
  assert.match(en, /or mentions a property document, meaning a brochure, or a floor plan, plan, price list, payment plan, master plan, fact sheet or booklet mentioned together with a property such as a unit, a project or a tower/);
  assert.match(en, /or when the owner of Bona sends a document whose name or caption calls it a brochure, floor plan, plan, price list, payment plan, master plan, fact sheet or booklet, or names TK Estate & Design, his other company/);
  assert.match(en, /A plan, a price list or a booklet mentioned on its own does not count/);
  assert.match(en, /and the chat is not already a Bona enquiry/);
  assert.match(en, /until 30 days after the last such message/);
  assert.doesNotMatch(en, /for up to 30 days/, 'a chat that keeps writing is kept as long as it does');
  assert.match(en, /The conversation itself is not stored unless/);
  assert.match(en, /for up to a year/);
  // "Only" lists every field the row keeps (lib/inbox/store.mjs `inbox_candidates`): the
  // ids, the name, the words, the times, the count and who wrote last.
  assert.match(en, /we keep only the number \(and the ids WhatsApp gives the chat\), the name WhatsApp shows for it, those words \(or that it was a property or TK document\)/);
  assert.match(en, /when such messages were sent, how many there were and who sent the last one/);
  assert.doesNotMatch(en, /we keep only the number, the name WhatsApp shows for it and the property words/);
  // A later sure sign joins the chat on its own, and the join copies its earlier messages.
  assert.match(en, /unless he adds it to the Bona inbox or it later becomes a Bona enquiry/);
  assert.match(en, /only the number and the ids WhatsApp gives the chat are kept, for up to a year/);
  // The first paragraph's "not stored" no longer stands alone: it points to the exception.
  assert.match(en, /are not stored; the next paragraph describes the one narrow exception/);
  assert.ok(policy.updated >= '2026-09-29', 'the version date moves with this change');
  const ar = body(s, 'ar');
  assert.doesNotMatch(ar, /استفساراً عقارياً/);
  assert.match(ar, /إذا استُخدمت في رسالة مُرسلة أو واردة على رقمنا إحدى هذه الكلمات العقارية — فيلا، شقة، إيجار \(للإيجار\)، للبيع، عقار، دوبلكس، بنتهاوس، تاون هاوس، أو بالإنجليزية villa وapartment وrent \(rental وfor rent\) وfor sale وreal estate وproperty وduplex وpenthouse وtownhouse —/);
  assert.doesNotMatch(ar, /مستند عقاري مثل بروشور أو مخطط أو قائمة أسعار/);
  assert.match(ar, /أو ذُكر فيها مستند عقاري، أي بروشور، أو مخطط أو قائمة أسعار أو خطة دفع أو نشرة معلومات أو كتيب مذكوراً مع عقار مثل وحدة أو مشروع أو برج/);
  assert.match(ar, /أو أرسل مالك بونا مستنداً يصفه اسمه أو النص المرفق به بأنه بروشور أو مخطط أو قائمة أسعار أو خطة دفع أو نشرة معلومات أو كتيب، أو يذكر شركته الأخرى TK Estate & Design/);
  assert.match(ar, /ولا يكفي ذكر مخطط أو قائمة أسعار أو كتيب وحده/);
  assert.match(ar, /ولم تكن المحادثة استفساراً لدى بونا أصلاً/);
  assert.match(ar, /حتى ثلاثين يوماً من آخر رسالة من هذا النوع/);
  assert.match(ar, /ولا تُحفظ المحادثة نفسها/);
  assert.match(ar, /مدةً أقصاها سنة/);
  assert.match(ar, /باستثناء محدود نبيّنه في الفقرة التالية/);
  assert.match(ar, /إلا بالرقم \(ومعرّفات واتساب للمحادثة\)، والاسم الذي يُظهره واتساب له، وهذه الكلمات \(أو أنها كانت مستنداً عقارياً أو مستنداً لـ TK\)/);
  assert.match(ar, /ووقت هذه الرسائل وعددها ومَن أرسل آخرها/);
  assert.match(ar, /ما لم يُضفها إلى صندوق محادثات بونا أو تصبح لاحقاً استفساراً لدى بونا/);
  assert.match(ar, /لا نحتفظ إلا بالرقم ومعرّفات واتساب للمحادثة، مدةً أقصاها سنة/);
});

// ---- Bona's own WhatsApp number and the AI phone line (2026-11-19, design 2026-11-16 §8/§11) ----
// CANDIDATE text: the owner OKs the EN and AR wording before the branch is merged.

test('the AI phone assistant section: who answers, the recording, where the voice goes, how long audio is kept, how to have it deleted', () => {
  const s = section('ai-phone-line');
  assert.ok(s, 'the WhatsApp number is public and callable, and calls to it reach the AI line (design §8)');
  const ids = policy.sections.map((x) => x.id);
  assert.equal(ids.indexOf('ai-phone-line'), ids.indexOf('ai-concierge') + 1);
  const en = body(s, 'en');
  const ar = body(s, 'ar');
  for (const text of [en, ar]) assert.ok(text.includes(site.whatsapp.display), 'the number it answers');
  assert.match(en, /an AI system, not a person/);
  assert.match(en, /the call is recorded/);
  assert.match(en, /sent to OpenAI/);
  assert.match(en, /outside Saudi Arabia/);
  // Owner, 22 Dec 2026: every recording is kept two years from the call, calls before 14 Dec 2026 too.
  assert.match(en, /We keep the audio recording for up to two years from the date of the call and then delete it; this also applies to calls made before 22 December 2026\./);
  for (const gone of ['up to one year', 'still deleted after 90 days']) assert.ok(!en.includes(gone), `en still says: ${gone}`);
  assert.match(en, /no audio recording is kept/);
  assert.match(en, /never asks for ID numbers, bank or payment details/);
  // Phone calls only: a WhatsApp call to the same number never reaches the AI line.
  assert.ok(en.includes(`Phone calls to Bona’s number, ${site.whatsapp.display} (not WhatsApp calls), are answered at any hour`), en);
  assert.match(en, /WhatsApp calls to that number do not reach the assistant; please write to us on WhatsApp instead\./);
  assert.ok(ar.includes(`المكالمات الهاتفية الواردة إلى رقم بونا ${site.whatsapp.display} (لا مكالمات واتساب)`), ar);
  assert.match(ar, /ولا تصل مكالمات واتساب إلى هذا الرقم إلى المساعدة، فراسلنا كتابةً عبر واتساب بدلاً من ذلك\./);
  assert.match(ar, /الذكاء الاصطناعي/);
  assert.match(ar, /مسجّلة/);
  assert.match(ar, /OpenAI/);
  assert.match(ar, /خارج المملكة/);
  assert.match(ar, /نحتفظ بالتسجيل الصوتي مدةً أقصاها سنتان من تاريخ المكالمة ثم نحذفه، ويشمل ذلك المكالمات التي جرت قبل 22 ديسمبر 2026\./);
  for (const gone of ['سنة واحدة', 'بعد تسعين يوماً']) assert.ok(!ar.includes(gone), `ar still says: ${gone}`);
  // Phase 1 makes no enquiry from a call (~/bona-line catalogue.py refuses create_lead; POST /v1/calls
  // does not exist yet): the transcript and details stay with the local call record, and the text
  // says where they are rather than pointing at the enquiry store.
  assert.ok(en.includes('The transcript and your details are kept with the call record on Bona’s own systems for up to five years, or until you ask us to delete them sooner.'), en);
  assert.ok(ar.includes('أما النص المكتوب وبياناتك فتُحفظ مع سجل المكالمة على أنظمة بونا الخاصة مدةً أقصاها خمس سنوات، أو إلى أن تطلب منا حذفها قبل ذلك.'), ar);
  // The call alert (~/bona-line call_alert.py, 2026-11-26): every call's number and details also go to the
  // owner's WhatsApp from the Bona number, and a deletion request for a call covers that note too.
  assert.ok(en.includes('until you ask us to delete them sooner. After each call, Bona’s WhatsApp number also sends the owner of Bona a short WhatsApp note about it, with the number you called from and the details you gave'), en);
  assert.match(en, /so that a principal can get back to you; a request to delete a call covers that note too\./);
  assert.ok(ar.includes('إلى أن تطلب منا حذفها قبل ذلك. وبعد كل مكالمة، يُرسل رقم واتساب بونا إلى مالك بونا ملاحظة قصيرة عنها عبر واتساب، فيها الرقم الذي اتصلت منه والبيانات التي ذكرتها'), ar);
  assert.match(ar, /ليتواصل معك أحد شركاء الدار؛ وطلب حذف مكالمة يشمل حذف هذه الملاحظة أيضاً\./);
  for (const gone of ['kept as an enquiry, like any other', 'the enquiry it produced']) assert.ok(!en.includes(gone), `en still says: ${gone}`);
  for (const gone of ['بوصفها استفساراً كأي استفسار آخر', 'الاستفسار الناتج عنها']) assert.ok(!ar.includes(gone), `ar still says: ${gone}`);
  assert.match(en, /To have a call recording, its transcript or your details deleted, message us on WhatsApp/);
  assert.match(ar, /ولطلب حذف تسجيل مكالمة أو نصها أو بياناتك، راسلنا على واتساب/);
  assert.match(ar, /فلا يُحتفظ بأي تسجيل صوتي/);
  // Declining keeps no audio, but the transcript and the details stay (~/bona-line call_record.py
  // finish_audio deletes only the raw tracks and the WAV): the same paragraph says so.
  const declineEn = s.body.en.find((p) => p.includes('do not want to be recorded'));
  const declineAr = s.body.ar.find((p) => p.includes('لا ترغب في تسجيل المكالمة'));
  assert.ok(declineEn && declineAr, 'the decline sentence in both languages');
  assert.match(declineEn, /no audio recording is kept; it notes your details for a callback and ends the call\. The written transcript of that call and the details you give are still kept, as described below\./);
  assert.match(declineAr, /فلا يُحتفظ بأي تسجيل صوتي لها، وتدوّن المساعدة بياناتك ليُعاوَد الاتصال بك ثم تُنهي المكالمة\. لكن النص المكتوب لتلك المكالمة والبيانات التي تذكرها يظلّان محفوظَين كما هو موضّح أدناه\./);
  assert.match(body(section('sharing'), 'en'), /OpenAI for the AI phone assistant/);
  assert.match(body(section('sharing'), 'ar'), /OpenAI للمساعدة الهاتفية/);
  // Its pointers lead to real headings, the same ones in both languages.
  const heads = (locale) => new Map(policy.sections.map((x) => [x.heading[locale], x.id]));
  const to = (text, re, locale) => [...text.matchAll(re)].map((m) => heads(locale).get(m[1]));
  const enTo = to(en, /“([^”]+)”\)?\s+below/g, 'en');
  const arTo = to(ar, /«([^»]+)»\)?\s+أدناه/g, 'ar');
  assert.ok(enTo.length > 0 && enTo.every(Boolean), `en pointers: ${enTo}`);
  assert.deepEqual([...new Set(arTo)].sort(), [...new Set(enTo)].sort());
});

test('the business-partner sentence (owner OK 2026-11-26) sits with the WhatsApp conversations and the call records', () => {
  const en = 'A business partner of the owner of Bona who also uses his AI tools can access them as well.';
  const ar = 'ويمكن كذلك لشريك أعمال لمالك بونا يستخدم أدوات الذكاء الاصطناعي نفسها الوصول';
  for (const id of ['whatsapp-conversations', 'ai-phone-line']) assert.ok(body(section(id), 'en').includes(en), `${id} en`);
  // Arabic: "them" is the conversations (plural, إليها) in one section, the recording and the transcript (dual, إليهما) in the other.
  assert.ok(body(section('whatsapp-conversations'), 'ar').includes(`تسجيل الدخول. ${ar} إليها.`));
  assert.ok(body(section('ai-phone-line'), 'ar').includes(`وقراءة النص. ${ar} إليهما.`));
  // The dated change line says so too, until its 30 days are up (on or after 2026-12-26).
  if (today() >= '2026-12-26') return;
  const changes = section('changes');
  assert.ok(changes.body.en.some((p) => /^26 November 2026:.*business partner of the owner of Bona/.test(p)));
  assert.ok(changes.body.ar.some((p) => /^26 نوفمبر 2026:.*شريك أعمال لمالك بونا/.test(p)));
});

test('the 26 Nov change line mentions the call alert note (until its 30 days are up, 2026-12-26)', () => {
  if (today() >= '2026-12-26') return;
  const changes = section('changes');
  assert.ok(changes.body.en.some((p) => /^26 November 2026:.*after each call, the owner of Bona gets a short WhatsApp note about it\./.test(p)));
  assert.ok(changes.body.ar.some((p) => /^26 نوفمبر 2026:.*وتصل مالكَ بونا بعد كل مكالمة ملاحظةٌ قصيرة عنها عبر واتساب\./.test(p)));
});

test('a deletion or data request is sent on WhatsApp, never by phone (a call reaches the AI line, 2026-11-26)', () => {
  const en = policy.sections.flatMap((x) => x.body.en).join(' ') + ' ' + policy.contact.en;
  const ar = policy.sections.flatMap((x) => x.body.ar).join(' ') + ' ' + policy.contact.ar;
  assert.doesNotMatch(en, /call us/i);
  assert.doesNotMatch(ar, /اتصل بنا/);
  assert.ok(body(section('whatsapp-conversations'), 'en').includes(`from our phones, message us on WhatsApp at ${site.whatsapp.display}`));
  assert.ok(body(section('whatsapp-conversations'), 'ar').includes(`من هواتفنا، راسلنا على واتساب على الرقم ${site.whatsapp.display}`));
  const page = fs.readFileSync(new URL('../../src/components/pages/PrivacyPage.astro', import.meta.url), 'utf8');
  assert.doesNotMatch(page, /tel:/, 'the privacy page offers WhatsApp for questions about your data, not a call');
});

test("dashboard replies are said to come from the site's WhatsApp number", () => {
  const s = section('whatsapp-conversations');
  assert.ok(body(s, 'en').includes(`come from Bona’s WhatsApp number, ${site.whatsapp.display}`));
  assert.ok(body(s, 'ar').includes(`من رقم واتساب بونا ${site.whatsapp.display}`));
});

test('every number the policy writes out is site.whatsapp or site.phone, and the version date moved with the new number', () => {
  // The dated "Changes" lines may name the number that was replaced; nothing else may.
  const all = JSON.stringify({ ...policy, sections: policy.sections.filter((x) => x.id !== 'changes') });
  const digits = (x) => String(x).replace(/\D/g, '');
  for (const m of all.matchAll(/\+966 5\d \d{3} \d{4}/g)) assert.ok([site.whatsapp.display, site.phone.display].includes(m[0]), m[0]);
  for (const m of JSON.stringify(section('changes')).matchAll(/\+966 5\d \d{3} \d{4}/g)) assert.ok([site.whatsapp.display, '+966 59 329 6933'].includes(m[0]), m[0]);
  assert.ok(policy.updated >= '2026-11-26', 'the version date moves with the new number');
  assert.equal(digits(site.whatsapp.e164), digits(site.phone.e164), 'calls moved to Bona\'s own number too (owner 2026-11-26)');
});

// The dated line comes out once its 30 days are up (on or after 2026-12-26), and this test with it.
test('the Changes section flags the new WhatsApp number and the AI phone assistant, in both languages (30 days)', () => {
  if (today() >= '2026-12-26') return;
  const changes = section('changes');
  const en = changes.body.en.find((p) => /^26 November 2026:/.test(p));
  const ar = changes.body.ar.find((p) => /^26 نوفمبر 2026:/.test(p));
  assert.ok(en && ar, 'a dated line in each language');
  for (const text of [en, ar]) {
    assert.ok(text.includes(site.whatsapp.display), 'the new number');
    assert.ok(text.includes('+966 59 329 6933'), 'the number it replaces');
  }
  assert.match(en, /“The AI phone assistant”/);
  assert.match(ar, /«المساعدة الهاتفية بالذكاء الاصطناعي»/);
  assert.ok(en.includes(`phone calls to ${site.whatsapp.display} (not WhatsApp calls) are answered by an AI assistant`), en);
  assert.ok(ar.includes(`المكالمات الهاتفية إلى الرقم ${site.whatsapp.display} (لا مكالمات واتساب)`), ar);
});

test('no English line says "calls to" the WhatsApp number without saying phone calls or WhatsApp calls', () => {
  const faq = read('../../src/data/faq.json');
  const texts = [...policy.sections.flatMap((x) => x.body.en), ...faq.items.flatMap((x) => x.a.en)];
  const target = `(?:that number|this number|Bona’s number|${site.whatsapp.display.replace(/[+]/g, '\\+')})`;
  for (const text of texts) {
    // Every "calls to" says which kind: phone calls reach the AI line, WhatsApp calls do not. A
    // sentence that opens with "Calls to …" has no word before it: that fails too.
    for (const m of text.matchAll(new RegExp(`(?:(\\S+)\\s+)?calls to ${target}`, 'gi'))) {
      assert.match(m[1] ?? '', /^(phone|WhatsApp)$/i, `"${m[0]}" must say phone calls or WhatsApp calls: ${text}`);
    }
  }
});

// The phone line's voice (bona-line BONA_VOICE=eleven): the text of the assistant's replies goes to ElevenLabs, which
// makes the voice; the caller's own voice still goes only to OpenAI. Named in the phone section and in sharing, with a
// dated Changes line for the 30 days the page promises.
const VOICE_TEXT = {
  en: '11 December 2026: the AI phone assistant’s voice can now be produced by ElevenLabs, through an account held by another business that the owner of Bona works with; while Bona uses ElevenLabs for the assistant’s voice, the text of the assistant’s replies is sent to ElevenLabs to generate that voice, and your own voice is not.',
  ar: '11 ديسمبر 2026: أصبح بالإمكان أن تُنتج ElevenLabs صوت المساعدة الهاتفية بالذكاء الاصطناعي، عبر حساب تملكه جهة تجارية أخرى يتعامل معها مالك بونا؛ وما دامت بونا تستخدم ElevenLabs لصوت المساعدة، يُرسل إليها نصّ ردود المساعدة لإنتاج هذا الصوت، ولا يُرسل إليها صوتك أنت.',
};
const VOICE_FLAG_UNTIL = plusDays('2026-12-11', 30);

test('the phone voice: when it is on, ElevenLabs gets the text of the replies (kept in the history of an account another business holds), never the caller’s voice; named in sharing and in Changes', () => {
  const phone = section('ai-phone-line');
  assert.match(body(phone, 'en'), /While Bona uses ElevenLabs for the assistant’s voice, the text of its replies, which can include details you gave that it repeats back to you, is sent to ElevenLabs, which turns it into the voice you hear and processes it outside Saudi Arabia; your own voice is not sent to ElevenLabs\./);
  // The account is held by another business the owner works with (owner's choice 11 Dec), not Bona and not the
  // partner named below: its history can keep the text and the voice, and that business can see it (Claude r2 P1).
  assert.match(body(phone, 'en'), /ElevenLabs can keep that text and the voice it made in the history of the account used for it; that account is held by another business that the owner of Bona works with, which can see that history\. A request to delete a call covers that copy too\./);
  assert.match(body(phone, 'en'), /A business partner of the owner of Bona who also uses his AI tools can access them as well\./);
  assert.doesNotMatch(body(phone, 'en') + body(phone, 'ar'), /business partner of the owner of Bona mentioned below|شريك أعمال مالك بونا المذكور أدناه/, 'the ElevenLabs account is not the partner’s');
  assert.match(body(phone, 'ar'), /وما دامت بونا تستخدم ElevenLabs لصوت المساعدة، يُرسل نصّ ردودها، وقد يتضمّن بيانات ذكرتها فتعيدها المساعدة عليك، إلى ElevenLabs لتحوّله إلى الصوت الذي تسمعه، وتعالج ElevenLabs هذا النص خارج المملكة؛ ولا يُرسل صوتك أنت إلى ElevenLabs\./);
  assert.match(body(phone, 'ar'), /وقد تحتفظ ElevenLabs بهذا النص وبالصوت الذي أنتجته في سجلّ الحساب المستخدم لذلك؛ وهذا الحساب تملكه جهة تجارية أخرى يتعامل معها مالك بونا، ويمكنها الاطلاع على هذا السجل\. وطلب حذف مكالمة يشمل حذف هذه النسخة أيضاً\./);
  assert.match(body(phone, 'ar'), /ويمكن كذلك لشريك أعمال لمالك بونا يستخدم أدوات الذكاء الاصطناعي نفسها الوصول إليهما\./);
  // The caller's voice still goes to OpenAI (the sentence before), unchanged.
  assert.match(body(phone, 'en'), /During the call your voice and what you say are sent to OpenAI/);
  assert.match(body(phone, 'ar'), /أثناء المكالمة يُرسل صوتك وما تقوله إلى OpenAI/);
  for (const locale of ['en', 'ar']) {
    assert.ok(providersParagraph(locale)?.includes('ElevenLabs'), `${locale}: sharing names ElevenLabs`);
    // Nowhere else: the website chat has no voice, and WhatsApp replies are text.
    for (const s of policy.sections.filter((x) => !['ai-phone-line', 'sharing', 'changes'].includes(x.id))) {
      assert.doesNotMatch(JSON.stringify(s), /ElevenLabs/i, `${s.id} names ElevenLabs`);
    }
    const lines = section('changes').body[locale].filter((x) => x === VOICE_TEXT[locale]);
    assert.ok(lines.length <= 1, `${locale}: the phone-voice Changes line once`);
    if (today() < VOICE_FLAG_UNTIL) assert.equal(lines.length, 1, `${locale}: the phone-voice Changes line stays until ${VOICE_FLAG_UNTIL}`);
  }
  assert.ok(policy.updated >= '2026-12-11', 'the page date moves with the voice line');
});

// ---- The website voice call (design 2026-12-12): talking to the AI assistant by voice in the website chat ----
// What the code does (services/api lib/webcall.mjs, src/components/concierge/call.ts): the browser's audio goes over
// WebRTC straight to OpenAI (so OpenAI also sees the visitor's IP address); Bona's API only sets the call up and runs it
// on a text connection (transcripts, tool calls). No audio is recorded; the transcript is kept with the numbers the
// service recognises masked (phone shapes, and every run of 3+ digits the visitor says); the details given for a
// call-back are saved as an enquiry; a call lasts at most five minutes.
const WEBCALL_RELEASED = '2026-12-12';
const webCallParagraph = (locale) => section('ai-concierge').body[locale].find((p) => p.startsWith(
  locale === 'en' ? 'You can also talk to the same AI assistant by voice in the website chat' : 'ويمكنك أيضاً أن تتحدث صوتياً إلى مساعدة بونا الذكية نفسها من محادثة الموقع'));

test('the website voice call: an AI that says so, the voice straight to OpenAI, no audio kept, a masked transcript, the enquiry, five minutes, deletion on WhatsApp (EN and AR)', () => {
  const [en, ar] = [webCallParagraph('en'), webCallParagraph('ar')];
  assert.ok(en && ar, 'the website voice call paragraph in both languages');
  const concierge = section('ai-concierge');
  assert.equal(concierge.body.en.indexOf(en), concierge.body.ar.indexOf(ar), 'at the same place in both languages');
  assert.equal(concierge.body.en.indexOf(en), concierge.body.en.length - 1, 'after the website chat paragraphs');

  assert.match(en, /^You can also talk to the same AI assistant by voice in the website chat \(“Talk to our AI now”\)\. It is an AI, not a person, and says so when the call starts\./);
  assert.match(en, /During the call your browser sends your voice directly to OpenAI, the AI provider that runs the assistant, which processes it outside Saudi Arabia; OpenAI also receives your device’s internet \(IP\) address, which the connection needs\./);
  assert.match(en, /Bona’s service sets up the call, and what you say and the assistant’s replies reach it as text\. Bona does not record the audio of these calls\./);
  // "that the service recognises" (review r1 #6): the masks are patterns, as in the website chat paragraph.
  assert.match(en, /It keeps a written transcript of each call, in which phone numbers and other numbers that the service recognises are masked, and the details you give, such as a name and a number to call you back, are saved as an enquiry so that a principal can follow up\./);
  assert.doesNotMatch(en, /with phone numbers masked/);
  assert.match(en, /A call lasts at most five minutes\./);
  assert.ok(en.endsWith(`To have a call transcript or the enquiry deleted, write to us on WhatsApp at ${site.whatsapp.display}.`), 'deletion on WhatsApp');

  assert.match(ar, /^ويمكنك أيضاً أن تتحدث صوتياً إلى مساعدة بونا الذكية نفسها من محادثة الموقع \(«تحدّث مع مساعدتنا الآن»\)\. وهي تعمل بالذكاء الاصطناعي وليست شخصاً، وتوضّح ذلك عند بدء المكالمة\./);
  assert.match(ar, /وأثناء المكالمة يُرسل متصفّحك صوتك مباشرةً إلى OpenAI، مزوّد الذكاء الاصطناعي الذي يشغّل المساعدة، والذي يعالجه خارج المملكة؛ ويصل إلى OpenAI كذلك عنوان الإنترنت \(IP\) الخاص بجهازك، لأن الاتصال يتطلّبه\./);
  assert.match(ar, /وتتولّى خدمة بونا إعداد المكالمة، ويصلها ما تقوله وردود المساعدة نصّاً مكتوباً\. ولا تسجّل بونا صوت هذه المكالمات/);
  assert.match(ar, /لكنها تحتفظ بنصّ مكتوب لكل مكالمة تُخفى فيه أرقام الهواتف وغيرها من الأرقام التي تتعرّف عليها الخدمة، وتُحفظ البيانات التي تذكرها، كاسمك ورقمٍ نعاود الاتصال بك عليه، بوصفها استفساراً كي يتابعه أحد شركاء الدار\./);
  assert.match(ar, /ولا تتجاوز المكالمة خمس دقائق\./);
  assert.ok(ar.endsWith(`ولطلب حذف نصّ مكالمة أو الاستفسار الناتج عنها، راسلنا على واتساب: ${site.whatsapp.display}.`), 'deletion on WhatsApp (ar)');

  // OpenAI gets the call: sharing says so, and no other AI vendor or old name appears (the page-wide checks above).
  assert.match(providersParagraph('en'), /OpenAI for the AI phone assistant, for the website voice call and for our AI assistant’s replies/);
  assert.match(providersParagraph('ar'), /وOpenAI للمساعدة الهاتفية بالذكاء الاصطناعي وللمكالمة الصوتية على الموقع ولردود مساعدتنا الذكية/);
  assert.ok(policy.updated >= WEBCALL_RELEASED, 'the version date moves with the website voice call');
});

test('Changes: the website voice call is flagged for 30 days, after the 11 December lines, and points to “The AI concierge”', () => {
  if (today() >= plusDays(WEBCALL_RELEASED, 30)) return;
  const changes = section('changes');
  const TEXT = {
    en: `${writtenDate(WEBCALL_RELEASED, 'en')}: you can now talk to our AI assistant by voice in the website chat; see “The AI concierge”.`,
    ar: `${writtenDate(WEBCALL_RELEASED, 'ar')}: أصبح بإمكانك أن تتحدث صوتياً إلى مساعدتنا الذكية في محادثة الموقع؛ انظر قسم «الكونسيرج الذكي».`,
  };
  for (const locale of ['en', 'ar']) {
    const lines = changes.body[locale].filter((p) => p.startsWith(`${writtenDate(WEBCALL_RELEASED, locale)}:`));
    assert.deepEqual(lines, [TEXT[locale]], `${locale}: one 12 December line`);
    // The 13 Dec 2026 recordings line (the Calls page) came after it; it stays just before that one.
    const i = changes.body[locale].indexOf(TEXT[locale]);
    assert.ok(changes.body[locale][i + 1]?.startsWith(locale === 'en' ? '13 December 2026:' : '13 ديسمبر 2026:'), `${locale}: the 12 December line comes before the 13 December one`);
  }
  assert.equal(section('ai-concierge').heading.en, 'The AI concierge');
  assert.equal(section('ai-concierge').heading.ar, 'الكونسيرج الذكي');
});

test('Changes: the 13 December 2026 line says recordings are kept a year (90 days for earlier calls); only later lines follow it', () => {
  const changes = section('changes');
  // The 19 December 2026 line (the old planning page) and the two 22 December 2026 lines (service area, no office
  // address; recordings kept two years) are the only ones after it (the tests below).
  const at = (locale, prefix) => changes.body[locale].findIndex((p) => p.startsWith(prefix));
  const en = at('en', '13 December 2026:'), ar = at('ar', '13 ديسمبر 2026:');
  assert.match(changes.body.en[en], /^13 December 2026: recordings of calls to Bona’s phone line are now kept for up to one year instead of 90 days/);
  assert.match(changes.body.ar[ar], /^13 ديسمبر 2026: أصبحت تسجيلات المكالمات إلى خط بونا الهاتفي تُحفظ مدةً أقصاها سنة واحدة/);
  assert.equal(en, ar, 'at the same place in both languages');
  assert.deepEqual(changes.body.en.slice(en + 1).map((p) => p.slice(0, 17)), ['19 December 2026:', '22 December 2026:', '22 December 2026:']);
});

// The old static planning page (/dashboard/ on the public website): the owner decided on 11 Dec 2026 ("Delete it"); it
// goes with the merge of this change on 19 Dec 2026, so the Changes line carries that date and comes last. The policy
// no longer says that planning notes sit in a staff member's browser. The staff dashboard (the API's,
// behind sign-in) is unchanged. A dated Changes line says so for the 30 days the page promises.
const PLANNING_PAGE_TEXT = {
  en: '19 December 2026: we removed an old planning page from the website; the staff dashboard is unchanged.',
  ar: '19 ديسمبر 2026: أزلنا من الموقع صفحة تخطيط قديمة؛ أما لوحة الموظفين فلم تتغيّر.',
};
const PLANNING_PAGE_REMOVED = '2026-12-19';
// Owner, 22 Dec 2026 (words approved 15:26): every call recording is kept two years, earlier calls too; it comes last.
const CALLS_2Y_TEXT = {
  en: '22 December 2026: recordings of calls to Bona’s phone line are now kept for up to two years from the date of the call instead of one year, and recordings of calls made before 14 December 2026 are no longer deleted after 90 days: they are kept for the same two years.',
  ar: '22 ديسمبر 2026: أصبحت تسجيلات المكالمات إلى خط بونا الهاتفي تُحفظ مدةً أقصاها سنتان من تاريخ المكالمة بدلاً من سنة واحدة، ولم تعد تسجيلات المكالمات التي جرت قبل 14 ديسمبر 2026 تُحذف بعد تسعين يوماً، بل تُحفظ المدة نفسها.',
};

test('Changes: the 22 December 2026 line (recordings kept two years) is the latest, in both languages', () => {
  for (const locale of ['en', 'ar']) assert.equal(section('changes').body[locale].at(-1), CALLS_2Y_TEXT[locale], locale);
  assert.ok(policy.updated >= '2026-12-22', 'the page date moves with the line');
});
const PLANNING_PAGE_FLAG_UNTIL = plusDays(PLANNING_PAGE_REMOVED, 30);

test('the internal-dashboard section no longer mentions the old static planning page', () => {
  const s = section('internal-dashboard');
  assert.ok(!body(s, 'en').includes('static planning'), body(s, 'en'));
  assert.doesNotMatch(body(s, 'en'), /planning|browser/i);
  assert.doesNotMatch(body(s, 'ar'), /التخطيط|المتصفح/);
  assert.ok(s.body.ar.length === s.body.en.length);
  // The staff dashboard itself is still described, in both languages.
  assert.equal(body(s, 'en'), 'Bona uses a staff dashboard backed by the enquiry database. Authorised staff can view and update lead and campaign records stored on our service.');
  assert.equal(body(s, 'ar'), 'تستخدم بونا لوحة للموظفين مرتبطة بقاعدة بيانات الاستفسارات. ويمكن للموظفين المخوّلين عرض سجلات العملاء والحملات المحفوظة في خدمتنا وتحديثها.');
  for (const locale of ['en', 'ar']) {
    const lines = section('changes').body[locale].filter((x) => x === PLANNING_PAGE_TEXT[locale]);
    assert.ok(lines.length <= 1, `${locale}: the planning-page Changes line once`);
    if (today() < PLANNING_PAGE_FLAG_UNTIL) {
      assert.equal(lines.length, 1, `${locale}: the planning-page Changes line stays until ${PLANNING_PAGE_FLAG_UNTIL}`);
      // Only the two 22 December 2026 lines follow it: the service area, then the recordings (two years).
      const all = section('changes').body[locale];
      const after = all.slice(all.indexOf(PLANNING_PAGE_TEXT[locale]) + 1);
      assert.equal(after.length, 2, `${locale}: two lines come after the planning-page line`);
      assert.ok(after[0].startsWith(SERVICE_AREA_PREFIX[locale]), `${locale}: first the 22 December service-area line`);
      assert.equal(after[1], CALLS_2Y_TEXT[locale], `${locale}: then the 22 December recordings line`);
    }
  }
  assert.ok(policy.updated >= PLANNING_PAGE_REMOVED, 'the page date moves with the planning-page line');
});

// Service area, no office address (owner, 22 Dec 2026: "Service area, no pin"). "Who we are" and the contact line no
// longer give the office in Al Rawdah District, Jeddah 23432; a dated Changes line says so for the 30 days the page
// promises; only the recordings line of the same day (CALLS_2Y_TEXT) comes after it.
const SERVICE_AREA_PREFIX = { en: '22 December 2026: Bona serves clients across Jeddah', ar: '22 ديسمبر 2026: تخدم بونا عملاءها في جدة' };
const SERVICE_AREA_DATE = '2026-12-22';

test('the policy gives no office address (service area, 22 Dec 2026) and says so in a dated Changes line', () => {
  const all = JSON.stringify(policy);
  assert.doesNotMatch(all, /23432|Al Rawdah|الروضة/, 'no office district or postcode anywhere in the policy');
  assert.match(section('who-we-are').body.en[0], /^Bona \(بونا\) is a private real estate boutique in Jeddah, Saudi Arabia, operated by Abdulaziz Zaidan/);
  assert.match(policy.contact.en, /Bona, Jeddah, Saudi Arabia\. Email: info@bona-real-estate\.com\.$/);
  assert.match(policy.contact.ar, /بونا، جدة، المملكة العربية السعودية\. البريد الإلكتروني: info@bona-real-estate\.com\.$/);
  for (const locale of ['en', 'ar']) {
    const lines = section('changes').body[locale].filter((x) => x.startsWith(SERVICE_AREA_PREFIX[locale]));
    if (today() >= plusDays(SERVICE_AREA_DATE, 30) && !lines.length) continue;
    assert.equal(lines.length, 1, `${locale}: the service-area Changes line, once`);
    assert.equal(section('changes').body[locale].at(-2), lines[0], `${locale}: only the recordings line comes after it`);
    if (locale === 'en') assert.match(lines[0], /“Who we are” and the contact line at the end of this page no longer give a street address or postcode/);
  }
  assert.ok(policy.updated >= SERVICE_AREA_DATE, 'the page date moves with the service-area line');
});
