import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ACCOUNT,publicListing,sha256,fingerprint,advertiserFingerprint,eligibility,propertyCaption,chooseProperty,dayState,realDate,policyRules,STRICT_RULES,renderShare,captionFor,propertyHashtags,entryFor,unsettled,reviewedCopy } from '../social/lib/property-daily.mjs';
import { propertyDaily,legacyDayState,assertNoPendingInstagram,publisherRefusal,provenNotSent } from '../social/property-publish.mjs';
const now=new Date('2026-10-02T17:30:00Z');
function fixture() {
  const advertiser={name:{ar:'المعلن التجريبي',en:'Fixture advertiser'},fal:'1100000000',phone:'+966500000000'};
  const listing={id:'BONA-TEST',slug:'fixture',status:'available',category:'buy',location:{countryCode:'SA',city:{ar:'جدة',en:'Jeddah'}},title:{ar:'فيلا تجريبية',en:'Fixture villa'},price:{amount:1000000,currency:'SAR'},specs:{beds:3,plotSqm:400},images:[1,2,3].map(i=>({src:`/listings/fixture/${i}.jpg`})),licence:{adNumber:'7200000000',adExpiry:'2026-12-31'}};
  const review={status:'approved',factsSha256:fingerprint(listing),advertiserSha256:advertiserFingerprint(advertiser),reviewedAt:'2026-10-02T12:00:00Z',captionSha256:null,licenceEvidence:{adNumber:listing.licence.adNumber,adExpiry:listing.licence.adExpiry,sourceReference:'fixture only',marketingAuthorizationReference:'fixture only',socialMediaAllowed:true,contactMatches:true,verifiedAt:'2026-10-02T12:00:00Z'},photos:listing.images.map((x,i)=>({url:'https://bona-real-estate.com'+x.src,kind:'photograph',visuallyApproved:true,sha256:sha256('fixture '+i),width:1920,height:1280,alt:{ar:'صورة اختبار',en:'Fixture photo'}}))};
  review.legalDisclosuresVerified=true;
  review.legalDisclosures={ar:'بيانات اختبار فقط: حالة العقار والخدمات والحقوق.',en:'Test fixture only: property condition, services and rights.'};
  review.captionSha256=sha256(JSON.stringify(reviewedCopy(listing,advertiser,review)));
  return {listing,advertiser,review};
}
function offPlanFixture() {
  const { advertiser } = fixture();
  const listing = { id: 'BONA-OP', slug: 'tower', status: 'available', category: 'off-plan', type: 'apartment',
    location: { countryCode: 'SA', district: { ar: 'الشاطئ، الكورنيش', en: 'Al Shati, Corniche' }, city: { ar: 'جدة', en: 'Jeddah' } },
    title: { ar: 'برج تجريبي', en: 'Fixture Tower' }, price: { amount: 3200000, currency: 'SAR', from: true }, specs: {},
    images: [1,2,3].map(i => ({ src: `/listings/tower/${i}.jpg` })), licence: null };
  return { listing, advertiser };
}
const WAIVED = policyRules({ adLicence: { requirement: 'waived', by: 'owner', on: '2026-10-02' }, countries: ['SA'], categories: ['buy','rent','off-plan'], renders: 'off-plan-only', reviewValidDays: 90 }, now);
function waivedReview(p, a, kind = 'photograph') {
  const { review: base } = fixture();
  const review = { ...base, factsSha256: fingerprint(p), advertiserSha256: advertiserFingerprint(a), licenceEvidence: null,
    photos: p.images.map((x, i) => ({ ...base.photos[0], url: 'https://bona-real-estate.com' + x.src, sha256: sha256('fixture ' + i), kind })) };
  review.captionSha256 = sha256(JSON.stringify(reviewedCopy(p, a, review)));
  return review;
}
test('publication eligibility needs a current licence, matching evidence, reviewed facts and photographs',()=>{
  const {listing:p,advertiser:a,review:r}=fixture();assert.deepEqual(eligibility(p,r,a,now),[]);
  assert.ok(eligibility({...p,licence:null},r,a,now).includes('missing_ad_licence'));
  assert.ok(eligibility({...p,status:'sold'},r,a,now).includes('not_available'));
  assert.ok(eligibility({...p,category:'off-plan'},r,a,now).includes('outside_policy_scope'));
  assert.ok(eligibility(p,{...r,licenceEvidence:{...r.licenceEvidence,socialMediaAllowed:false}},a,now).includes('licence_and_marketing_authority_unverified'));
  assert.ok(eligibility(p,{...r,photos:r.photos.map(x=>({...x,kind:'render'}))},a,now).includes('render_not_allowed'));
  assert.ok(eligibility(p,{...r,photos:r.photos.map(x=>({...x,width:600}))},a,now).includes('photo_quality_or_provenance_unverified'));
});
test('changed prices, captions, photos or advertiser invalidate approval',()=>{
  const {listing:p,advertiser:a,review:r}=fixture();
  assert.ok(eligibility({...p,price:{...p.price,amount:2}},r,a,now).includes('listing_changed_since_review'));
  assert.ok(eligibility(p,{...r,captionSha256:'bad'},a,now).includes('caption_changed_since_review'));
  assert.ok(eligibility(p,r,{...a,phone:'+966500000001'},now).includes('advertiser_changed_since_review'));
  assert.ok(eligibility(p,{...r,photos:r.photos.map(x=>({...x,url:'https://example.com/photo.jpg'}))},a,now).includes('unapproved_photo_source'));
});
test('licence dates are real and expiry/review age fail closed',()=>{
  assert.equal(realDate('2026-02-31'),false);assert.equal(realDate('2026-99-99'),false);assert.equal(realDate('2026-10-02'),true);
  const {listing:p,advertiser:a,review:r}=fixture();
  assert.ok(eligibility({...p,licence:{...p.licence,adExpiry:'2026-10-01'}},r,a,now).includes('missing_or_expired_ad_licence'));
  assert.ok(eligibility(p,{...r,reviewedAt:'2026-08-01'},a,now).includes('review_expired'));
});
test('rotation skips recently published property and does not recycle when exhausted',()=>{
  const {listing:p,advertiser:a,review:r}=fixture();const reviews={[p.id]:r};
  assert.equal(chooseProperty([p],reviews,a,[],'instagram',now).listing.id,p.id);
  const events=[{channel:'instagram',listingId:p.id,status:'published',at:'2026-10-01T17:30:00Z'}];
  assert.equal(chooseProperty([p],reviews,a,events,'instagram',now).listing,null);
  assert.equal(chooseProperty([p],reviews,a,events,'facebook',now).listing.id,p.id);
});
test('existing editorial publication occupies the same daily slot; uncertain attempts never retry',()=>{
  assert.equal(legacyDayState([{id:'bona-daily-fb-2026-10-02',postId:'fixture'}],'2026-10-02'),'published');
  assert.equal(legacyDayState([{date:'2026-10-02',status:'publishing'}],'2026-10-02'),'uncertain');
  assert.equal(dayState([{channel:'instagram',date:'2026-10-02',status:'intent'}],'instagram','2026-10-02'),'uncertain');
  assert.equal(dayState([{channel:'instagram',date:'2026-10-02',status:'published'},{channel:'instagram',date:'2026-10-02',status:'intent'}],'instagram','2026-10-02'),'published');
});
test('an older unsettled Instagram container cannot enter the legacy automatic reconciliation path',()=>{
  const pending={id:'old-editorial',date:'2026-09-30',status:'publishing',containerId:'test-container',ts:'2026-09-30T17:30:00Z'};
  assert.throws(()=>assertNoPendingInstagram([pending]),/no backfill/);
  assert.doesNotThrow(()=>assertNoPendingInstagram([pending,{...pending,status:'published'}]));
});
test('public catalogue deliberately excludes internal notes and client/source references',()=>{
  const {listing:p}=fixture();const out=publicListing({...p,notes:'private',sourceRef:'private',client:'private'});
  assert.equal(out.notes,undefined);assert.equal(out.sourceRef,undefined);assert.equal(out.client,undefined);
});
test('an unlicensed live catalogue results in no provider calls or fallback publication',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'bona-property-test-'));
  try {
    fs.mkdirSync(path.join(root,'marketing/daily'),{recursive:true});
    fs.writeFileSync(path.join(root,'marketing/daily/property-policy.json'),JSON.stringify({version:1,mode:'property-photography',time:'20:30',timezone:'Asia/Riyadh',repeatDays:30,catalogueUrl:'https://bona-real-estate.com/social-catalogue.json',channels:['instagram','facebook']}));
    fs.writeFileSync(path.join(root,'marketing/daily/property-reviews.json'),'{}');
    const {listing:p,advertiser:a}=fixture();let calls=0;
    const fetchImpl=async(url,opts)=>{calls++;assert.equal(url,'https://bona-real-estate.com/social-catalogue.json');assert.equal(opts?.method,undefined);return new Response(JSON.stringify({version:1,generatedAt:now.toISOString(),advertiser:a,listings:[{...p,licence:null}]}),{headers:{'content-type':'application/json'}})};
    const env={BONA_DATA:path.join(root,'data')};
    const result=await propertyDaily('instagram',{dry:true,now,root,env,fetchImpl});
    assert.equal(result.status,'skipped-no-eligible-property');assert.equal(calls,1);assert.equal(fs.existsSync(env.BONA_DATA),false);
    const early=await propertyDaily('instagram',{dry:true,now:new Date('2026-10-02T17:29:59Z'),root,env,fetchImpl});
    assert.equal(early.status,'not-due');assert.equal(calls,1);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});
test('approved dry preflight reads account and exact photo bytes, then rechecks availability without writes',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'bona-property-preflight-'));
  try {
    fs.mkdirSync(path.join(root,'marketing/daily'),{recursive:true});
    fs.writeFileSync(path.join(root,'marketing/daily/property-policy.json'),JSON.stringify({version:1,mode:'property-photography',time:'20:30',timezone:'Asia/Riyadh',repeatDays:30,catalogueUrl:'https://bona-real-estate.com/social-catalogue.json',channels:['instagram','facebook']}));
    const {listing:p,advertiser:a,review:r}=fixture();
    fs.writeFileSync(path.join(root,'marketing/daily/property-reviews.json'),JSON.stringify({[p.id]:r}));
    const env={BONA_DATA:path.join(root,'data'),META_ACCESS_TOKEN:'not-a-real-token',IG_BUSINESS_ID:'17841427688957180'};
    let catalogueReads=0,withdraw=false,photoChanged=false;
    const fetchImpl=async(url,opts)=>{
      assert.ok(!opts?.method||opts.method==='GET','preflight must never mutate');
      const u=new URL(url);
      if(u.pathname==='/social-catalogue.json'){
        catalogueReads++;const row=withdraw&&catalogueReads>1?{...p,status:'sold'}:p;
        return Response.json({version:1,generatedAt:now.toISOString(),advertiser:a,listings:[row]});
      }
      if(u.hostname==='graph.facebook.com')return Response.json(u.pathname.endsWith('content_publishing_limit')?{data:[{quota_usage:0,config:{quota_total:100}}]}:{id:env.IG_BUSINESS_ID,username:'bonarealestatesa'});
      const i=r.photos.findIndex(x=>x.url===url);assert.ok(i>=0);
      return new Response(photoChanged?'changed':'fixture '+i,{headers:{'content-type':'image/jpeg'}});
    };
    const ready=await propertyDaily('instagram',{dry:true,now,root,env,fetchImpl});
    assert.equal(ready.status,'ready');assert.equal(catalogueReads,2);assert.equal(fs.existsSync(env.BONA_DATA),false);
    catalogueReads=0;withdraw=true;
    await assert.rejects(propertyDaily('instagram',{dry:true,now,root,env,fetchImpl}),/changed during preflight/);
    catalogueReads=0;withdraw=false;photoChanged=true;
    await assert.rejects(propertyDaily('instagram',{dry:true,now,root,env,fetchImpl}),/changed since visual review/);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});
test('policy rules: no new fields means the strict 2 October behaviour', () => {
  assert.deepEqual({ ...policyRules({}, now) }, { ...STRICT_RULES });
  assert.equal(policyRules({}, now).licenceRequired, true);
});
test('policy rules: an owner waiver with a past or current date lifts the licence requirement', () => {
  const r = policyRules({ adLicence: { requirement: 'waived', by: 'owner', on: '2026-10-02' }, countries: ['SA'], categories: ['buy','rent','off-plan'], renders: 'off-plan-only', reviewValidDays: 90 }, now);
  assert.equal(r.licenceRequired, false);
  assert.deepEqual([...r.categories], ['buy','rent','off-plan']);
  assert.equal(r.renders, 'off-plan-only');
  assert.equal(r.reviewValidDays, 90);
});
test('policy rules: a malformed waiver or scope stops the run', () => {
  const bad = [
    { adLicence: { requirement: 'waived', on: '2026-10-02' } },
    { adLicence: { requirement: 'waived', by: ' ', on: '2026-10-02' } },
    { adLicence: { requirement: 'waived', by: 'owner', on: '2026-10-03' } },
    { adLicence: { requirement: 'waived', by: 'owner', on: '2026-02-31' } },
    { adLicence: { requirement: 'sometimes' } },
    { countries: ['sa'] }, { countries: [] },
    { categories: ['buy','auction'] }, { categories: [] },
    { renders: 'all' },
    { reviewValidDays: 0 }, { reviewValidDays: 181 }, { reviewValidDays: 1.5 },
  ];
  for (const policy of bad) assert.throws(() => policyRules(policy, now), /property policy|waiver/, JSON.stringify(policy));
});
test('caption: advertiser line always, licence line only with a number, renders disclosed', () => {
  const { listing: p, advertiser: a } = fixture();
  const d = { ar: 'إفصاح.', en: 'Disclosure.' };
  const licensed = propertyCaption(p, a, d);
  assert.match(licensed.ar, /المعلن: المعلن التجريبي · فال 1100000000 · \+966500000000/);
  assert.match(licensed.en, /Advertiser: Fixture advertiser · FAL 1100000000 · \+966500000000/);
  assert.match(licensed.ar, /ترخيص الإعلان: 7200000000 · ينتهي 2026-12-31/);
  assert.match(licensed.en, /Ad licence 7200000000 · Expires 2026-12-31/);
  const bare = propertyCaption({ ...p, licence: null }, a, d);
  assert.doesNotMatch(bare.ar, /ترخيص الإعلان/);
  assert.doesNotMatch(bare.en, /Ad licence/);
  assert.match(bare.ar, /المعلن: /);
  assert.match(bare.en, /Advertiser: /);
  assert.doesNotMatch(bare.en, /artist's impressions/);
  assert.match(propertyCaption(p, a, d, { renders: 'all' }).en, /^Images are the developer's artist's impressions\.$/m);
  assert.match(propertyCaption(p, a, d, { renders: 'all' }).ar, /^الصور تصاميم تصوّرية من المطوّر\.$/m);
  assert.match(propertyCaption(p, a, d, { renders: 'some' }).en, /^Some images are the developer's artist's impressions\.$/m);
  assert.match(propertyCaption(p, a, d, { renders: 'some' }).ar, /^بعض الصور تصاميم تصوّرية من المطوّر\.$/m);
});
test('caption: place and deal line, off-plan wording and the from-price exactly as the site shows it', () => {
  const { listing: p, advertiser: a } = offPlanFixture();
  const c = propertyCaption(p, a, {});
  assert.equal(c.ar.split('\n')[0], 'برج تجريبي');
  assert.equal(c.ar.split('\n')[1], 'الشاطئ، الكورنيش، جدة · على الخارطة');
  assert.equal(c.en.split('\n')[0], 'Fixture Tower');
  assert.equal(c.en.split('\n')[1], 'Al Shati, Corniche, Jeddah · Off-plan');
  assert.match(c.ar, /تبدأ الأسعار من 3,200,000 ريال/);
  assert.match(c.en, /From SAR 3,200,000/);
  assert.match(c.ar, /راسل بونا بالرقم BONA-OP/);
  assert.match(c.ar, /https:\/\/bona-real-estate\.com\/properties\/tower\//);
  const ready = propertyCaption(fixture().listing, a, {});
  assert.match(ready.ar.split('\n')[1], /· للبيع$/);
  assert.match(ready.en.split('\n')[1], /· For sale$/);
});
test('caption: bedroom counts read correctly in Arabic and English', () => {
  const { listing, advertiser: a } = fixture();
  const beds = n => { const c = propertyCaption({ ...listing, specs: { beds: n } }, a, {}); return [c.ar.split('\n\n')[1].split(' · ')[0], c.en.split('\n\n')[1].split(' · ')[0]]; };
  assert.deepEqual(beds(1), ['غرفة نوم واحدة', '1 bedroom']);
  assert.deepEqual(beds(2), ['غرفتا نوم', '2 bedrooms']);
  assert.deepEqual(beds(3), ['3 غرف نوم', '3 bedrooms']);
  assert.deepEqual(beds(10), ['10 غرف نوم', '10 bedrooms']);
  assert.deepEqual(beds(11), ['11 غرفة نوم', '11 bedrooms']);
  assert.deepEqual(beds(24), ['24 غرفة نوم', '24 bedrooms']);
});
test('caption: a rent price line names the period in Arabic in the Arabic line and in English in the English line (u32.cor.1)', () => {
  const { listing, advertiser: a } = fixture();
  // The specs + price block (second block); the price is its last item.
  const price = period => { const c = propertyCaption({ ...listing, category: 'rent', price: { amount: 90000, currency: 'SAR', from: false, period, onRequest: false } }, a, {});
    return { c, ar: c.ar.split('\n\n')[1].split(' · ').at(-1), en: c.en.split('\n\n')[1].split(' · ').at(-1) }; };
  for (const [period, ar] of [['year', 'سنوياً'], ['month', 'شهرياً']]) {
    const x = price(period);
    assert.equal(x.ar, `90,000 ريال — ${ar}`, period);
    assert.ok(x.c.ar.split('\n\n')[1].endsWith(ar), `${period}: the Arabic line ends with ${ar}`);
    assert.doesNotMatch(x.c.ar, /\b(year|month)\b/i, `${period}: no English period word in the Arabic caption`);
    assert.equal(x.en, `SAR 90,000 / ${period}`, period);
  }
  // No period, or one the schema does not allow: the existing fallback of the Arabic line.
  for (const period of [null, undefined, 'weekly', 'constructor']) assert.equal(price(period).ar, '90,000 ريال — مدة الإيجار عند الاستفسار', String(period));
  assert.equal(price(null).en, 'SAR 90,000 / enquire for rental period');
});
test('caption: off-plan asks about the project without promising a viewing; both languages give the page after the call to action', () => {
  const { listing: op, advertiser: a } = offPlanFixture();
  const after = (text, line) => { const xs = text.split('\n'), i = xs.indexOf(line); assert.ok(i >= 0, `has the line ${line}`); return xs[i + 1]; };
  const c = propertyCaption(op, a, {});
  assert.equal(after(c.ar, 'تبحث عن وحدة في هذا المشروع؟ راسل بونا بالرقم BONA-OP لمعرفة التوفر والتفاصيل.'), 'https://bona-real-estate.com/properties/tower/');
  assert.equal(after(c.en, 'Interested? Message Bona with BONA-OP for availability and details.'), 'https://bona-real-estate.com/properties/tower/');
  assert.doesNotMatch(c.ar, /معاينة/);
  assert.doesNotMatch(c.en, /viewing/i);
  const { listing: ready } = fixture();
  const r = propertyCaption(ready, a, {});
  assert.equal(after(r.ar, 'تبحث عن منزل بهذه المواصفات؟ راسل بونا بالرقم BONA-TEST لمعرفة التوفر وترتيب معاينة.'), 'https://bona-real-estate.com/properties/fixture/');
  assert.equal(after(r.en, 'Interested? Message Bona with BONA-TEST for current availability and a viewing.'), 'https://bona-real-estate.com/properties/fixture/');
});
test('renderShare and captionFor follow the reviewed photo kinds', () => {
  const { listing: p, advertiser: a, review: r } = fixture();
  assert.equal(renderShare(r), 'none');
  assert.equal(renderShare({ photos: r.photos.map(x => ({ ...x, kind: 'render' })) }), 'all');
  assert.equal(renderShare({ photos: r.photos.map((x, i) => ({ ...x, kind: i ? 'render' : 'photograph' })) }), 'some');
  assert.equal(renderShare(undefined), 'none');
  assert.deepEqual(captionFor(p, a, r), propertyCaption(p, a, r.legalDisclosures, { renders: 'none' }));
});
test('hashtags: brand, city, type, off-plan, district and luxury, at most twelve, valid characters only', () => {
  const { listing: p } = offPlanFixture();
  assert.deepEqual(propertyHashtags(p), ['#بونا','#BonaRealEstate','#عقارات_جدة','#JeddahRealEstate','#شقق_جدة','#شقق_للبيع','#JeddahApartments','#مشاريع_على_الخارطة','#OffPlan','#الشاطئ','#AlShati','#عقارات_فاخرة']);
  const villa = { ...p, category: 'buy', type: 'villa', location: { ...p.location, district: { ar: 'درة العروس', en: 'Durrat Al Arous' } } };
  assert.deepEqual(propertyHashtags(villa), ['#بونا','#BonaRealEstate','#عقارات_جدة','#JeddahRealEstate','#فلل_جدة','#فلل_للبيع','#JeddahVillas','#درة_العروس','#DurratAlArous','#عقارات_فاخرة']);
  const riyadh = { ...villa, location: { countryCode: 'SA', city: { ar: 'الرياض', en: 'Riyadh' }, district: { ar: 'شمال الرياض الجديد الكبير', en: 'North Riyadh New Big Area' } } };
  const tags = propertyHashtags(riyadh);
  assert.ok(tags.includes('#عقارات_الرياض') && tags.includes('#RiyadhVillas'));
  assert.ok(!tags.some(t => /جدة|Jeddah/.test(t)));
  assert.ok(!tags.includes('#شمال_الرياض_الجديد_الكبير'), 'districts longer than three words are left out');
  for (const t of [...propertyHashtags(p), ...tags]) assert.match(t, /^#[\p{L}\p{N}_]+$/u);
  assert.ok(propertyHashtags(p).length <= 12);
});
test('entryFor carries the reviewed caption and the generated hashtags', () => {
  const { listing: p, advertiser: a, review: r } = fixture();
  const e = entryFor(p, r, a, 'instagram', '2026-10-05', []);
  assert.equal(e.id, 'bona-daily-ig-2026-10-05');
  assert.deepEqual(e.caption, captionFor(p, a, r));
  assert.deepEqual(e.hashtags, propertyHashtags(p));
  assert.deepEqual(e.images, r.photos.map(x => x.url));
});
test('waived policy: an unlicensed Saudi listing with a current review is eligible; the strict policy still refuses it', () => {
  const { listing, advertiser: a } = fixture(); const p = { ...listing, licence: null };
  const r = waivedReview(p, a);
  assert.deepEqual(eligibility(p, r, a, now, WAIVED), []);
  const strict = eligibility(p, r, a, now);
  for (const why of ['missing_ad_licence','missing_or_expired_ad_licence','licence_and_marketing_authority_unverified']) assert.ok(strict.includes(why), why);
});
test('waived policy: off-plan may use renders; ready stock may not; foreign stock is out of scope', () => {
  const { listing: p, advertiser: a } = offPlanFixture();
  assert.deepEqual(eligibility(p, waivedReview(p, a, 'render'), a, now, WAIVED), []);
  const { listing: ready } = fixture(); const bare = { ...ready, licence: null };
  assert.ok(eligibility(bare, waivedReview(bare, a, 'render'), a, now, WAIVED).includes('render_not_allowed'));
  const oman = { ...p, location: { ...p.location, countryCode: 'OM' } };
  assert.ok(eligibility(oman, waivedReview(oman, a, 'render'), a, now, WAIVED).includes('outside_policy_scope'));
  assert.ok(eligibility(p, waivedReview(p, a, 'sketch'), a, now, WAIVED).includes('photo_quality_or_provenance_unverified'));
});
test('waived policy: reviews last reviewValidDays and changed facts or captions still invalidate them', () => {
  const { listing, advertiser: a } = fixture(); const p = { ...listing, licence: null };
  const r = { ...waivedReview(p, a), reviewedAt: '2026-08-10T12:00:00Z' };
  assert.deepEqual(eligibility(p, r, a, now, WAIVED), []);
  assert.ok(eligibility(p, r, a, now).includes('review_expired'));
  assert.ok(eligibility(p, { ...r, reviewedAt: '2026-06-30T12:00:00Z' }, a, now, WAIVED).includes('review_expired'));
  assert.ok(eligibility({ ...p, price: { ...p.price, amount: 2 } }, r, a, now, WAIVED).includes('listing_changed_since_review'));
  assert.ok(eligibility(p, { ...r, captionSha256: 'bad' }, a, now, WAIVED).includes('caption_changed_since_review'));
});
test('a review binds the generated hashtags as well as the caption', () => {
  const { listing, advertiser: a } = fixture(); const p = { ...listing, licence: null };
  const r = waivedReview(p, a);
  assert.deepEqual(reviewedCopy(p, a, r), { ...captionFor(p, a, r), hashtags: propertyHashtags(p) });
  assert.deepEqual(eligibility(p, r, a, now, WAIVED), []);
  const captionOnly = { ...r, captionSha256: sha256(JSON.stringify(captionFor(p, a, r))) };
  assert.ok(eligibility(p, captionOnly, a, now, WAIVED).includes('caption_changed_since_review'), 'hashtags that differ from the reviewed ones invalidate the review');
});
test('a listing is eligible only when its reviewed copy fits Instagram: 2,200 characters and 30 hashtags', () => {
  const { listing, advertiser: a } = fixture(); const p = { ...listing, licence: null };
  assert.deepEqual(eligibility(p, waivedReview(p, a), a, now, WAIVED), []);
  const { listing: op } = offPlanFixture();
  assert.deepEqual(eligibility(op, waivedReview(op, a, 'render'), a, now, WAIVED), []);
  const long = { ...p, title: { ...p.title, en: 'x'.repeat(2500) } };
  assert.deepEqual(eligibility(long, waivedReview(long, a), a, now, WAIVED), ['caption_exceeds_platform_limits']);
  assert.equal(propertyHashtags(p).length, 5);
  const tagged = n => ({ ...p, title: { ...p.title, en: Array.from({ length: n }, (_, i) => `#tag${i}`).join(' ') } });
  assert.deepEqual(eligibility(tagged(25), waivedReview(tagged(25), a), a, now, WAIVED), [], '25 in the title + 5 generated = 30');
  assert.deepEqual(eligibility(tagged(26), waivedReview(tagged(26), a), a, now, WAIVED), ['caption_exceeds_platform_limits'], '31 hashtags');
});
test('reviewed photo sizes must be finite positive numbers, and the carousel must keep one aspect ratio', () => {
  const { listing, advertiser: a } = fixture(); const p = { ...listing, licence: null };
  const r = waivedReview(p, a);
  const withPhoto = (i, dims) => ({ ...r, photos: r.photos.map((x, j) => j === i ? { ...x, ...dims } : x) });
  for (const dims of [{ width: undefined }, { height: undefined }, { width: '1920' }, { height: '1280' }, { width: NaN }, { width: Infinity, height: Infinity }, { height: null }, { width: 0, height: 0 }])
    assert.ok(eligibility(p, withPhoto(1, dims), a, now, WAIVED).includes('photo_quality_or_provenance_unverified'), JSON.stringify(dims));
  assert.deepEqual(eligibility(p, withPhoto(1, { width: 1080, height: 1350 }), a, now, WAIVED), ['carousel_aspect_mismatch'], 'portrait frame in a landscape carousel');
  assert.deepEqual(eligibility(p, withPhoto(1, { width: 1800, height: 1200 }), a, now, WAIVED), []);
  assert.deepEqual(eligibility(p, withPhoto(2, { width: 1920, height: 1200 }), a, now, WAIVED), [], '16:10 is within 15% of 3:2');
  assert.deepEqual(eligibility(p, withPhoto(2, { width: 1920, height: 1080 }), a, now, WAIVED), ['carousel_aspect_mismatch'], '16:9 is not');
});
test('rotation applies the policy rules it is given', () => {
  const { listing, advertiser: a } = fixture(); const p = { ...listing, licence: null };
  const reviews = { [p.id]: waivedReview(p, a) };
  assert.equal(chooseProperty([p], reviews, a, [], 'instagram', now).listing, null);
  assert.equal(chooseProperty([p], reviews, a, [], 'instagram', now, 30, WAIVED).listing.id, p.id);
});
test('a later confirmed-not-published record settles an attempt; an earlier one does not', () => {
  const intent = { channel: 'instagram', date: '2026-10-05', id: 'bona-daily-ig-2026-10-05', status: 'intent' };
  const uncertain = { ...intent, status: 'uncertain' };
  const cleared = { ...intent, status: 'confirmed-not-published', evidence: 'fixture' };
  assert.equal(dayState([intent, uncertain, cleared], 'instagram', '2026-10-05'), 'ready');
  assert.equal(dayState([cleared, intent], 'instagram', '2026-10-05'), 'uncertain');
  assert.equal(unsettled([intent, uncertain], 'instagram'), true);
  assert.equal(unsettled([intent, uncertain, cleared], 'instagram'), false);
  assert.equal(unsettled([cleared, intent], 'instagram'), true);
  assert.equal(unsettled([intent, { ...intent, status: 'published' }], 'instagram'), false);
  assert.equal(unsettled([intent], 'facebook'), false);
});
function writePolicy(root, extra = {}) {
  fs.mkdirSync(path.join(root, 'marketing/daily'), { recursive: true });
  fs.writeFileSync(path.join(root, 'marketing/daily/property-policy.json'), JSON.stringify({ version: 1, mode: 'property-photography', time: '20:30', timezone: 'Asia/Riyadh', repeatDays: 30, catalogueUrl: 'https://bona-real-estate.com/social-catalogue.json', channels: ['instagram', 'facebook'], ...extra }));
}
const WAIVER_POLICY = { adLicence: { requirement: 'waived', by: 'owner', on: '2026-10-02' }, countries: ['SA'], categories: ['buy', 'rent', 'off-plan'], renders: 'off-plan-only', reviewValidDays: 90 };
test('waived policy: an unlicensed off-plan listing with reviewed renders passes the dry preflight without writes', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-property-waiver-'));
  try {
    writePolicy(root, WAIVER_POLICY);
    const { listing: p, advertiser: a } = offPlanFixture(); const r = waivedReview(p, a, 'render');
    fs.writeFileSync(path.join(root, 'marketing/daily/property-reviews.json'), JSON.stringify({ [p.id]: r }));
    const env = { BONA_DATA: path.join(root, 'data'), META_ACCESS_TOKEN: 'not-a-real-token', IG_BUSINESS_ID: '17841427688957180' };
    const fetchImpl = async (url, opts) => {
      assert.ok(!opts?.method || opts.method === 'GET', 'preflight must never mutate');
      const u = new URL(url);
      if (u.pathname === '/social-catalogue.json') return Response.json({ version: 1, generatedAt: now.toISOString(), advertiser: a, listings: [p] });
      if (u.hostname === 'graph.facebook.com') return Response.json(u.pathname.endsWith('content_publishing_limit') ? { data: [{ quota_usage: 0, config: { quota_total: 100 } }] } : { id: env.IG_BUSINESS_ID, username: 'bonarealestatesa' });
      const i = r.photos.findIndex(x => x.url === url); assert.ok(i >= 0);
      return new Response('fixture ' + i, { headers: { 'content-type': 'image/jpeg' } });
    };
    const ready = await propertyDaily('instagram', { dry: true, now, root, env, fetchImpl });
    assert.equal(ready.status, 'ready');
    assert.equal(ready.entry.listingId, p.id);
    assert.match(ready.entry.caption.en, /artist's impressions/);
    assert.ok(ready.entry.hashtags.includes('#OffPlan'));
    assert.equal(fs.existsSync(env.BONA_DATA), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
test('a waiver without a name or date stops the run before any network call', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-property-badwaiver-'));
  try {
    writePolicy(root, { adLicence: { requirement: 'waived' } });
    fs.writeFileSync(path.join(root, 'marketing/daily/property-reviews.json'), '{}');
    let calls = 0; const fetchImpl = async () => { calls++; throw new Error('no network expected'); };
    await assert.rejects(propertyDaily('instagram', { dry: true, now, root, env: { BONA_DATA: path.join(root, 'data') }, fetchImpl }), /waiver/);
    assert.equal(calls, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
test('the repository policy is the owner waiver for Saudi ready and off-plan stock', () => {
  const policy = JSON.parse(fs.readFileSync(new URL('../../marketing/daily/property-policy.json', import.meta.url), 'utf8'));
  const r = policyRules(policy, new Date('2026-10-05T17:30:00Z'));
  assert.equal(r.licenceRequired, false);
  assert.deepEqual([...r.countries], ['SA']);
  assert.deepEqual([...r.categories], ['buy', 'rent', 'off-plan']);
  assert.equal(r.renders, 'off-plan-only');
  assert.equal(r.reviewValidDays, 90);
  assert.equal(policy.adLicence.by, 'owner');
  assert.equal(policy.adLicence.on, '2026-10-05');
});
const LIVE_ENV = { META_ACCESS_TOKEN: 'not-a-real-token', IG_BUSINESS_ID: ACCOUNT.instagram, FB_PAGE_ID: ACCOUNT.facebook };
/** Read-only stand-in for the live site and Graph API: catalogue, both identities, the reviewed photo bytes. */
function liveStub(p, a, r, clock = () => now) {
  return async (url, opts) => {
    assert.ok(!opts?.method || opts.method === 'GET', 'preflight must never mutate');
    const u = new URL(url);
    if (u.pathname === '/social-catalogue.json') return Response.json({ version: 1, generatedAt: clock().toISOString(), advertiser: a, listings: [p] });
    if (u.hostname === 'graph.facebook.com') {
      if (u.pathname.endsWith('/content_publishing_limit')) return Response.json({ data: [{ quota_usage: 0, config: { quota_total: 100 } }] });
      if (u.pathname.endsWith('/me')) return Response.json({ id: 'fixture-user', name: 'Fixture user' });
      if (u.pathname.endsWith(`/${ACCOUNT.facebook}`)) return Response.json({ id: ACCOUNT.facebook, name: 'Bona Real Estate', access_token: 'not-a-real-page-token', is_published: true });
      return Response.json({ id: ACCOUNT.instagram, username: 'bonarealestatesa' });
    }
    const i = r.photos.findIndex(x => x.url === url); assert.ok(i >= 0, url);
    return new Response('fixture ' + i, { headers: { 'content-type': 'image/jpeg' } });
  };
}
test('waived policy: a licence that is present must be valid and current; the caption never prints a broken one', () => {
  const { listing, advertiser: a } = fixture();
  const valid = { ...listing, licence: { adNumber: '7200012345', adExpiry: '2026-12-31' } };
  assert.deepEqual(eligibility(valid, waivedReview(valid, a), a, now, WAIVED), []);
  assert.match(captionFor(valid, a, waivedReview(valid, a)).en, /^Ad licence 7200012345 · Expires 2026-12-31$/m);
  assert.match(captionFor(valid, a, waivedReview(valid, a)).ar, /^ترخيص الإعلان: 7200012345 · ينتهي 2026-12-31$/m);
  const today = { ...listing, licence: { adNumber: '7200012345', adExpiry: '2026-10-02' } };
  assert.deepEqual(eligibility(today, waivedReview(today, a), a, now, WAIVED), [], 'a licence expiring today is still current');
  const wafiOnly = { ...listing, licence: { adNumber: null, adExpiry: null, wafiNumber: 'W-1234' } };
  assert.deepEqual(eligibility(wafiOnly, waivedReview(wafiOnly, a), a, now, WAIVED), []);
  assert.doesNotMatch(captionFor(wafiOnly, a, waivedReview(wafiOnly, a)).en, /Ad licence/);
  const broken = [{ adNumber: '7200012345', adExpiry: null }, { adNumber: '7200012345' }, { adNumber: '7200012345', adExpiry: '2026-02-31' },
    { adNumber: 'pending' }, { adNumber: '{{AD_LICENCE}}', adExpiry: '2026-12-31' }, { adNumber: '72000', adExpiry: '2026-12-31' }];
  for (const licence of broken) {
    const p = { ...listing, licence }, r = waivedReview(p, a), c = captionFor(p, a, r);
    assert.ok(eligibility(p, r, a, now, WAIVED).includes('ad_licence_invalid_or_expired'), JSON.stringify(licence));
    assert.doesNotMatch(c.en, /Ad licence|Expires|\bnull\b|\bundefined\b|\{\{/, JSON.stringify(licence));
    assert.doesNotMatch(c.ar, /ترخيص الإعلان|ينتهي|\{\{/, JSON.stringify(licence));
  }
  const expired = { ...listing, licence: { adNumber: '7200012345', adExpiry: '2026-10-01' } };
  assert.ok(eligibility(expired, waivedReview(expired, a), a, now, WAIVED).includes('ad_licence_invalid_or_expired'));
  const strict = eligibility({ ...listing, licence: broken[0] }, fixture().review, a, now);
  assert.ok(strict.includes('missing_or_expired_ad_licence') && !strict.includes('ad_licence_invalid_or_expired'), 'the strict gate keeps its own reasons');
});
test("publisherRefusal applies each channel publisher's own pre-network gate", () => {
  const { listing, advertiser: a } = fixture(); const p = { ...listing, licence: null }; const r = waivedReview(p, a);
  const files = ['1.jpg', '2.jpg', '3.jpg'];
  const ig = entryFor(p, r, a, 'instagram', '2026-10-02', files), fb = entryFor(p, r, a, 'facebook', '2026-10-02', files);
  const say = (e, text) => ({ ...e, caption: { ...e.caption, en: `${e.caption.en}\n${text}` } });
  assert.equal(publisherRefusal(ig, 'instagram', { now }), null);
  assert.equal(publisherRefusal(fb, 'facebook', { now }), null);
  for (const [e, channel] of [[ig, 'instagram'], [fb, 'facebook']])
    for (const placeholder of ['{{AD_LICENCE}}', '[add number before publishing]', '[يُضاف قبل النشر]'])
      assert.match(publisherRefusal(say(e, placeholder), channel, { now }) ?? '', /placeholder/, `${channel} ${placeholder}`);
  assert.match(publisherRefusal(say(fb, 'Free valuation on request'), 'facebook', { now }) ?? '', /forbidden phrase/);
  assert.match(publisherRefusal(ig, 'instagram', { now, igLedger: [{ id: ig.id, date: ig.date, status: 'skipped:manual' }] }) ?? '', /already settled/);
});
test('a post its own publisher would refuse stops in the preflight, before any intent record', async () => {
  const cases = [['instagram', 'Fixture villa [add number before publishing]', 'placeholder'], ['facebook', 'Fixture villa [add number before publishing]', 'placeholder'],
    ['facebook', 'Fixture villa, free valuation included', 'forbidden phrase']];
  for (const [channel, title, why] of cases) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-property-refusal-'));
    try {
      writePolicy(root, WAIVER_POLICY);
      const { listing, advertiser: a } = fixture(); const p = { ...listing, licence: null, title: { ...listing.title, en: title } }; const r = waivedReview(p, a);
      assert.deepEqual(eligibility(p, r, a, now, WAIVED), [], 'eligible, so the rotation offers it');
      fs.writeFileSync(path.join(root, 'marketing/daily/property-reviews.json'), JSON.stringify({ [p.id]: r }));
      const env = { ...LIVE_ENV, BONA_DATA: path.join(root, 'data') }, fetchImpl = liveStub(p, a, r);
      const refused = new RegExp(`${channel} publisher would refuse.*${why}`);
      await assert.rejects(propertyDaily(channel, { dry: true, now, root, env, fetchImpl }), refused, `${channel} dry run`);
      await assert.rejects(propertyDaily(channel, { now, root, env, fetchImpl }), refused, `${channel} live run`);
      assert.equal(fs.existsSync(path.join(env.BONA_DATA, 'daily/property.jsonl')), false, `${channel}: no intent, so nothing to reconcile`);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }
});
test('reconciling an Instagram attempt: the journal line settles the journal; the Instagram ledger needs its own line, and that date stays closed', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-property-reconcile-'));
  try {
    writePolicy(root, WAIVER_POLICY);
    const { listing, advertiser: a } = fixture(); const p = { ...listing, licence: null }; const r = waivedReview(p, a);
    fs.writeFileSync(path.join(root, 'marketing/daily/property-reviews.json'), JSON.stringify({ [p.id]: r }));
    const data = path.join(root, 'data'), env = { ...LIVE_ENV, BONA_DATA: data };
    let clock = now; const fetchImpl = liveStub(p, a, r, () => clock);
    const run = at => { clock = at; return propertyDaily('instagram', { dry: true, now: at, root, env, fetchImpl }); };
    const lines = (file, xs) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, xs.map(x => JSON.stringify(x) + '\n').join('')); };
    const D = '2026-10-02', id = `bona-daily-ig-${D}`, nextDay = new Date('2026-10-03T17:30:00Z');
    const intent = { channel: 'instagram', date: D, id, listingId: p.id, status: 'intent', at: '2026-10-02T17:30:05Z' };
    lines(path.join(data, 'daily/property.jsonl'), [intent, { ...intent, status: 'uncertain', at: '2026-10-02T17:31:30Z' },
      { ...intent, status: 'confirmed-not-published', evidence: 'fixture', at: '2026-10-02T18:10:00Z' }]);
    // No container was created: the journal line alone settles the attempt, the same evening included.
    assert.equal((await run(now)).status, 'ready');
    assert.equal((await run(nextDay)).status, 'ready');
    // A container was in flight: the journal line is not enough, and the error says where to settle it.
    const publishing = { id, date: D, slot: '20:30', kind: 'carousel', status: 'publishing', containerId: 'fixture-container', ts: '2026-10-02T17:30:40Z' };
    lines(path.join(data, 'ig/published.jsonl'), [publishing]);
    await assert.rejects(run(nextDay), e => /Earlier Instagram container is unsettled/.test(e.message) && e.message.includes(id) && e.message.includes('ig/published.jsonl'));
    // An error line after it settles the ledger, so the next day's slot is ready ...
    lines(path.join(data, 'ig/published.jsonl'), [publishing, { id, date: D, status: 'error', detail: 'fixture: absent from the account media', ts: '2026-10-02T18:10:00Z' }]);
    assert.equal((await run(nextDay)).status, 'ready');
    // ... and the attempted date stays closed: no same-day retry once a container existed.
    await assert.rejects(run(now), /Uncertain daily publication/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
// ---- the send path: a temp BONA_DATA, a fake fetch, and stand-ins for systemctl and the clock ----
/** A temp repo root with the waiver policy and one reviewed unlicensed listing; data goes to a temp BONA_DATA. */
function sendFixture(prefix) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  writePolicy(root, WAIVER_POLICY);
  const { listing, advertiser: a } = fixture(); const p = { ...listing, licence: null }; const r = waivedReview(p, a);
  fs.writeFileSync(path.join(root, 'marketing/daily/property-reviews.json'), JSON.stringify({ [p.id]: r }));
  const data = path.join(root, 'data');
  return { root, p, a, r, data, env: { ...LIVE_ENV, BONA_DATA: data }, journal: path.join(data, 'daily/property.jsonl'), igLedger: path.join(data, 'ig/published.jsonl') };
}
const jsonl = file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(JSON.parse) : [];
/**
 * liveStub for the preflight reads; `provider(url, init)` answers first (a Response, a throw, or
 * undefined to pass). Every request is logged as "METHOD host/path"; an unanswered write throws,
 * which the publishers swallow as a network error, so tests assert on `calls` instead.
 */
function sendStub(f, provider = () => undefined) {
  const read = liveStub(f.p, f.a, f.r), calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url), method = init.method ?? 'GET';
    calls.push(`${method} ${u.hostname}${u.pathname}`);
    const answer = await provider(u, init);
    if (answer !== undefined) return answer;
    if (method !== 'GET') throw new Error(`unexpected ${method} ${u.pathname}`);
    return read(url, init);
  };
  return { fetchImpl, calls, writes: () => calls.filter(c => !c.startsWith('GET ')) };
}
const send = (channel, f, fetchImpl, over = {}) => propertyDaily(channel, { now, clock: () => now, root: f.root, env: f.env, fetchImpl, legacyTimersDisabled: () => true, ...over });
test('a live run refuses while a legacy publisher timer is on, before any intent record', async () => {
  const f = sendFixture('bona-property-legacy-');
  try {
    const s = sendStub(f);
    await assert.rejects(send('instagram', f, s.fetchImpl, { legacyTimersDisabled: () => false }), /Legacy publisher must remain disabled/);
    assert.deepEqual(jsonl(f.journal), []);
    assert.deepEqual(s.writes(), []);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});
const IG_ID = 'bona-daily-ig-2026-10-02';
const without = (row, ...keys) => Object.fromEntries(Object.entries(row).filter(([k]) => !keys.includes(k)));
test('Instagram: a send stopped before any publishing line is confirmed not published and the channel stays open', async () => {
  const f = sendFixture('bona-property-ig-unsent-');
  try {
    const s = sendStub(f, (u, init) => { if (init.method === 'HEAD') throw new TypeError('fetch failed'); });
    await assert.rejects(send('instagram', f, s.fetchImpl), e => e.message.startsWith(`Instagram post not sent (last ledger status for ${IG_ID}: error)`));
    const rows = jsonl(f.journal);
    assert.deepEqual(rows.map(x => x.status), ['intent', 'confirmed-not-published']);
    assert.deepEqual(without(rows[1], 'at'), { channel: 'instagram', date: '2026-10-02', id: IG_ID, listingId: f.p.id, status: 'confirmed-not-published',
      evidence: `no publishing line for ${IG_ID} in ig/published.jsonl; media_publish was never sent` });
    assert.equal(unsettled(rows, 'instagram'), false);
    assert.equal(dayState(rows, 'instagram', '2026-10-02'), 'ready');
    assert.deepEqual(jsonl(f.igLedger).map(x => `${x.id} ${x.status}`), [`${IG_ID} error`]);
    assert.deepEqual(s.writes(), ['HEAD bona-real-estate.com/listings/fixture/1.jpg', 'HEAD bona-real-estate.com/listings/fixture/1.jpg'], 'the first image asked twice; nothing sent to Instagram');
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});
/** A live process (this one) holds the Instagram publisher's lock, so run() returns before any request. */
function holdPublisherLock(f) {
  fs.mkdirSync(path.dirname(f.igLedger), { recursive: true });
  fs.writeFileSync(path.join(path.dirname(f.igLedger), '.publish.lock'), JSON.stringify({ pid: process.pid, ts: now.toISOString() }));
}
test('Instagram: a run that never got the publisher lock sent nothing either, and the alert names the lock holder', async () => {
  const f = sendFixture('bona-property-ig-locked-');
  try {
    holdPublisherLock(f);
    fs.writeFileSync(f.igLedger, JSON.stringify({ id: 'bona-daily-ig-2026-10-01', date: '2026-10-01', status: 'published', ts: '2026-10-01T17:31:00Z' }) + '\n');
    const s = sendStub(f);
    const alert = new RegExp(`^Instagram post not sent \\(publisher lock held: another run holds the lock \\(pid ${process.pid}, -?\\d+ s old\\)\\); recorded confirmed-not-published, the next run retries$`);
    await assert.rejects(send('instagram', f, s.fetchImpl), e => alert.test(e.message));
    assert.deepEqual(jsonl(f.journal).map(x => x.status), ['intent', 'confirmed-not-published']);
    assert.deepEqual(s.writes(), []);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});
test('Instagram: a missing ledger file proves nothing, so the attempt stays uncertain', async () => {
  const f = sendFixture('bona-property-ig-noledger-');
  try {
    holdPublisherLock(f);
    const s = sendStub(f);
    await assert.rejects(send('instagram', f, s.fetchImpl), e => e.message === 'Property publication unconfirmed; automatic retry stopped');
    assert.deepEqual(jsonl(f.journal).map(x => x.status), ['intent', 'uncertain']);
    assert.equal(fs.existsSync(f.igLedger), false);
    assert.deepEqual(s.writes(), []);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});
/** Images verify and every container finishes, then media_publish gets no answer: the publishing line is written, the outcome unknown. */
function mediaPublishFails() {
  let n = 0;
  return (u, init) => {
    if (init.method === 'HEAD') return new Response(null, { headers: { 'content-type': 'image/jpeg' } });
    if (u.hostname !== 'graph.facebook.com') return undefined;
    if (u.pathname.endsWith('/media_publish')) throw new TypeError('fetch failed');
    if (u.pathname.endsWith('/media')) return Response.json({ id: `container-${++n}` });
    if (/\/container-\d+$/.test(u.pathname)) return Response.json({ status_code: 'FINISHED' });
    return undefined;
  };
}
test('Instagram: once a publishing line exists the outcome is unknown, so the attempt stays uncertain and blocks the channel', async () => {
  const f = sendFixture('bona-property-ig-unknown-');
  try {
    const s = sendStub(f, mediaPublishFails());
    await assert.rejects(send('instagram', f, s.fetchImpl), e => e.message === 'Property publication unconfirmed; automatic retry stopped');
    const rows = jsonl(f.journal);
    assert.deepEqual(rows.map(x => x.status), ['intent', 'uncertain']);
    assert.equal(unsettled(rows, 'instagram'), true);
    assert.equal(dayState(rows, 'instagram', '2026-10-02'), 'uncertain');
    assert.deepEqual(jsonl(f.igLedger).map(x => `${x.id} ${x.status}`), [`${IG_ID} publishing`]);
    assert.equal(s.writes().filter(c => c.endsWith('/media_publish')).length, 1);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});
test('provenNotSent: only an Instagram ledger with no publishing or published line for the id proves nothing went out', () => {
  const ledger = (...xs) => () => xs;
  assert.equal(provenNotSent('instagram', IG_ID, null, ledger()).message, 'Instagram post not sent');
  assert.equal(provenNotSent('instagram', IG_ID, null, ledger({ id: IG_ID, status: 'error' }, { id: IG_ID, status: 'skipped:no-jpeg' })).message, `Instagram post not sent (last ledger status for ${IG_ID}: skipped:no-jpeg)`);
  assert.ok(provenNotSent('instagram', IG_ID, null, ledger({ id: 'bona-daily-ig-2026-10-01', status: 'publishing' })), "another id's line says nothing about this attempt");
  assert.equal(provenNotSent('instagram', IG_ID, null, ledger({ id: IG_ID, status: 'publishing' }, { id: IG_ID, status: 'error' })), null, 'a publishing line keeps it unknown, whatever follows');
  assert.equal(provenNotSent('instagram', IG_ID, null, ledger({ id: IG_ID, status: 'published' })), null);
  assert.equal(provenNotSent('instagram', IG_ID, null, () => { throw new SyntaxError('Unexpected end of JSON input'); }), null, 'an unreadable ledger proves nothing');
  assert.equal(provenNotSent('instagram', IG_ID, null, () => null), null, 'a missing ledger file proves nothing');
  assert.equal(provenNotSent('instagram', IG_ID, { lockReason: 'another run holds the lock (pid 7, 5 s old)' }, ledger({ id: IG_ID, status: 'error' })).message,
    `Instagram post not sent (publisher lock held: another run holds the lock (pid 7, 5 s old); last ledger status for ${IG_ID}: error)`);
  assert.equal(provenNotSent('instagram', IG_ID, { notPublished: true }, ledger({ id: IG_ID, status: 'publishing' })), null, 'the Facebook marker means nothing on Instagram');
});
test('provenNotSent: on Facebook only an error marked notPublished by postPhotos() proves nothing went out', () => {
  const unread = () => { throw new Error('the Instagram ledger is not consulted for Facebook'); };
  assert.deepEqual(provenNotSent('facebook', 'bona-daily-fb-2026-10-02', Object.assign(new Error('POST /x/photos: fetch failed'), { notPublished: true }), unread),
    { evidence: 'failed before the Page feed request; only unpublished photo uploads were made', message: 'Facebook post not sent: a photo upload failed before the Page feed request (POST /x/photos: fetch failed)' });
  const long = Object.assign(new Error(`POST /x/photos → HTTP 500 code=1: token EAAshort1 rejected\nhint: ${'x'.repeat(300)}`), { notPublished: true });
  assert.equal(provenNotSent('facebook', 'bona-daily-fb-2026-10-02', long, unread).message,
    `Facebook post not sent: a photo upload failed before the Page feed request (${`POST /x/photos → HTTP 500 code=1: token [redacted] rejected hint: ${'x'.repeat(300)}`.slice(0, 200)})`, 'redacted, one line, at most 200 characters');
  for (const e of [new Error('POST /x/feed: fetch failed'), Object.assign(new Error('x'), { notPublished: 'yes' }), null, undefined])
    assert.equal(provenNotSent('facebook', 'bona-daily-fb-2026-10-02', e, unread), null, String(e?.notPublished ?? e));
});
const FB_ID = 'bona-daily-fb-2026-10-02', FB_EDGE = `graph.facebook.com/v23.0/${ACCOUNT.facebook}`;
/** The console.error lines written while `fn` runs. */
async function errorLines(fn) {
  const lines = [], orig = console.error;
  console.error = (...a) => lines.push(a.join(' '));
  try { await fn(); } finally { console.error = orig; }
  return lines;
}
test('Facebook: a failed unpublished photo upload is confirmed not published and the channel stays open', async () => {
  const f = sendFixture('bona-property-fb-unsent-');
  try {
    let uploads = 0;
    const s = sendStub(f, (u, init) => {
      if (init.method === 'POST' && u.pathname.endsWith(`/${ACCOUNT.facebook}/photos`)) { if (++uploads === 2) throw new TypeError('fetch failed near EAAleak123'); return Response.json({ id: `photo-${uploads}` }); }
      return undefined;
    });
    const why = `POST /${ACCOUNT.facebook}/photos: fetch failed near [redacted]`;
    const logged = await errorLines(() => assert.rejects(send('facebook', f, s.fetchImpl),
      e => e.message === `Facebook post not sent: a photo upload failed before the Page feed request (${why}); recorded confirmed-not-published, the next run retries`));
    assert.deepEqual(logged, [`Facebook send failed: ${why}`], 'the original reason is logged, token-shaped text redacted');
    const rows = jsonl(f.journal);
    assert.deepEqual(rows.map(x => x.status), ['intent', 'confirmed-not-published']);
    assert.deepEqual(without(rows[1], 'at'), { channel: 'facebook', date: '2026-10-02', id: FB_ID, listingId: f.p.id, status: 'confirmed-not-published',
      evidence: 'failed before the Page feed request; only unpublished photo uploads were made' });
    assert.equal(unsettled(rows, 'facebook'), false);
    assert.equal(dayState(rows, 'facebook', '2026-10-02'), 'ready');
    assert.deepEqual(s.writes(), [`POST ${FB_EDGE}/photos`, `POST ${FB_EDGE}/photos`], 'the second upload failed; no feed request');
    assert.deepEqual(jsonl(path.join(f.data, 'fb/published.jsonl')), []);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});
test('Facebook: a failed Page feed request may have posted, so the attempt stays uncertain and blocks the channel', async () => {
  const f = sendFixture('bona-property-fb-unknown-');
  try {
    const auth = [];
    const s = sendStub(f, (u, init) => {
      if (init.method !== 'POST') return undefined;
      if (u.pathname.endsWith(`/${ACCOUNT.facebook}/photos`)) { auth.push(init.headers?.Authorization); return Response.json({ id: `photo-${auth.length}` }); }
      if (u.pathname.endsWith(`/${ACCOUNT.facebook}/feed`)) throw new TypeError('fetch failed');
      return undefined;
    });
    const logged = await errorLines(() => assert.rejects(send('facebook', f, s.fetchImpl), e => e.message === 'Property publication unconfirmed; automatic retry stopped'));
    assert.deepEqual(logged, [`Facebook send failed: POST /${ACCOUNT.facebook}/feed: fetch failed`]);
    const rows = jsonl(f.journal);
    assert.deepEqual(rows.map(x => x.status), ['intent', 'uncertain']);
    assert.equal(unsettled(rows, 'facebook'), true);
    assert.equal(dayState(rows, 'facebook', '2026-10-02'), 'uncertain');
    assert.deepEqual(auth, Array(3).fill('Bearer not-a-real-page-token'), 'every upload carried the Page token');
    assert.deepEqual(s.writes(), [...Array(3).fill(`POST ${FB_EDGE}/photos`), `POST ${FB_EDGE}/feed`]);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});
test('Facebook: the Page token is fetched before the intent record, so failing to get it leaves nothing to reconcile', async () => {
  const f = sendFixture('bona-property-fb-token-');
  try {
    let tokenReads = 0;
    const s = sendStub(f, u => { if (u.searchParams.get('fields') === 'id,name,access_token' && ++tokenReads === 2) throw new TypeError('fetch failed'); return undefined; });
    await assert.rejects(send('facebook', f, s.fetchImpl), e => !/unconfirmed|not sent/.test(e.message));
    assert.equal(tokenReads, 2, 'read once by the identity check, once more for the send');
    assert.deepEqual(jsonl(f.journal), []);
    assert.deepEqual(s.writes(), []);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});
test('the slot is checked again on the real clock just before intent: a preflight that ends at 23:00 records nothing and posts nothing', async () => {
  const at2259 = new Date('2026-10-02T19:59:00Z'); // 22:59 Riyadh
  for (const channel of ['instagram', 'facebook']) {
    const f = sendFixture(`bona-property-clock-${channel}-`);
    try {
      const s = sendStub(f);
      assert.deepEqual(await send(channel, f, s.fetchImpl, { now: at2259, clock: () => new Date('2026-10-02T20:00:05Z') }), { status: 'not-due' }, `${channel}: 23:00:05 Riyadh`);
      assert.deepEqual(await send(channel, f, s.fetchImpl, { now: at2259, clock: () => new Date('2026-10-03T17:31:00Z') }), { status: 'not-due' }, `${channel}: inside the hours, but the next day`);
      assert.deepEqual(jsonl(f.journal), [], `${channel}: no intent`);
      assert.deepEqual(s.writes(), [], `${channel}: nothing sent`);
    } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
  }
});
test('Instagram: the not-sent proof reads the ledger file the publisher writes, even when BONA_DATA starts with ~', async () => {
  const f = sendFixture('bona-property-ig-tilde-');
  const home = process.env.HOME, cwd = process.cwd();
  try {
    process.env.HOME = f.root; process.chdir(f.root); // '~' expands to the temp root; a literal '~' directory lands in it too
    const s = sendStub(f, mediaPublishFails());
    await assert.rejects(send('instagram', f, s.fetchImpl, { env: { ...f.env, BONA_DATA: '~/data' } }), e => e.message === 'Property publication unconfirmed; automatic retry stopped');
    assert.deepEqual(jsonl(path.join(f.root, 'data/ig/published.jsonl')).map(x => x.status), ['publishing'], 'the publisher expanded ~');
    assert.equal(s.writes().filter(c => c.endsWith('/media_publish')).length, 1);
  } finally { process.chdir(cwd); process.env.HOME = home; fs.rmSync(f.root, { recursive: true, force: true }); }
});
test('BONA_DATA starting with ~ is resolved once: the journal and both Facebook ledgers land under the home directory, nothing under the working directory', async () => {
  const f = sendFixture('bona-property-fb-tilde-'), elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-property-cwd-'));
  const home = process.env.HOME, cwd = process.cwd();
  try {
    process.env.HOME = f.root; process.chdir(elsewhere);
    let uploads = 0;
    const s = sendStub(f, (u, init) => {
      if (init.method !== 'POST') return undefined;
      if (u.pathname.endsWith(`/${ACCOUNT.facebook}/photos`)) return Response.json({ id: `photo-${++uploads}` });
      if (u.pathname.endsWith(`/${ACCOUNT.facebook}/feed`)) return Response.json({ id: 'fixture-post' });
      return undefined;
    });
    assert.equal((await send('facebook', f, s.fetchImpl, { env: { ...f.env, BONA_DATA: '~/x' } })).status, 'published');
    const x = path.join(f.root, 'x');
    assert.deepEqual(jsonl(path.join(x, 'daily/property.jsonl')).map(r => r.status), ['intent', 'published']);
    for (const ledger of ['daily/facebook.jsonl', 'fb/published.jsonl'])
      assert.deepEqual(jsonl(path.join(x, ledger)).map(r => `${r.id} ${r.status} ${r.postId}`), [`${FB_ID} published fixture-post`], ledger);
    assert.deepEqual(fs.readdirSync(elsewhere), [], 'nothing relative to the working directory');
  } finally { process.chdir(cwd); process.env.HOME = home; fs.rmSync(f.root, { recursive: true, force: true }); fs.rmSync(elsewhere, { recursive: true, force: true }); }
});

test('a photo note joins the public facts only when set, so every existing review keeps its factsSha256',()=>{
  const pinned={id:'BONA-PIN',slug:'pin',status:'available',category:'off-plan',type:'apartment',
    title:{en:'Pin Tower',ar:'برج التثبيت'},location:{countryCode:'SA',district:{en:'Al Salamah',ar:'السلامة'},city:{en:'Jeddah',ar:'جدة'}},
    price:{amount:1600000,currency:'SAR',from:true},specs:{beds:null},highlights:{en:['Pool'],ar:['مسبح']},
    images:[{src:'/listings/pin/1.jpg',thumb:null,alt:{en:'Aerial view — Pin Tower',ar:'منظر جوي — برج التثبيت'}}],licence:null};
  // Pinned before photoNote existed: a change here re-keys every review in marketing/daily/property-reviews.json.
  assert.equal(fingerprint(pinned),'ff46ffde3e6a4a47f0f4c3763ae2410d84552f56ecf57a9f4a097a6ceb3a0fed');
  assert.equal('photoNote' in publicListing(pinned),false);
  assert.equal('photoNote' in publicListing({...pinned,photoNote:null}),false);
  assert.deepEqual(publicListing({...pinned,photoNote:''}).photoNote,{en:null,ar:null},'a malformed note still reaches the catalogue, where eligibility refuses it');
  const note={en:'Photos show a completed sister project by the same developer, not Pin Tower.',ar:'الصور لمشروع مكتمل آخر للمطوّر نفسه، وليست لبرج التثبيت.'};
  assert.deepEqual(publicListing({...pinned,photoNote:{...note,internal:'x'}}).photoNote,note,'only en and ar are published');
  assert.notEqual(fingerprint({...pinned,photoNote:note}),fingerprint(pinned),'adding, changing or removing the note invalidates the review');
});

test('captions of listings without a photo note are unchanged, so every existing review keeps its captionSha256',()=>{
  const advertiser={name:{ar:'المعلن التجريبي',en:'Fixture advertiser'},fal:'1100000000',phone:'+966500000000'};
  const pinned={id:'BONA-PIN',slug:'pin',status:'available',category:'off-plan',type:'apartment',
    title:{en:'Pin Tower',ar:'برج التثبيت'},location:{countryCode:'SA',district:{en:'Al Salamah',ar:'السلامة'},city:{en:'Jeddah',ar:'جدة'}},
    price:{amount:1600000,currency:'SAR',from:true},specs:{beds:3,areaSqm:164},highlights:{en:['Pool'],ar:['مسبح']},
    images:[{src:'/listings/pin/1.jpg',thumb:null,alt:{en:'Aerial view — Pin Tower',ar:'منظر جوي — برج التثبيت'}}],licence:null};
  const review={legalDisclosures:{ar:'إفصاح.',en:'Disclosure.'},photos:[{kind:'render'},{kind:'photograph'}]};
  // Pinned with origin/main's caption code before photoNote existed.
  assert.equal(sha256(JSON.stringify(reviewedCopy(pinned,advertiser,review))),'bf8803668e4ba84c1cdeba8eeaf9af36507055a7ca01fff47cca943488cd54e9');
});

// ------------------------------------------------ 2026-10-21: 14-day repeats, varied frames, newest approvals first
test('the repository policy repeats a property after 14 days, and policyRules() is the one bound for every channel', () => {
  const policy = JSON.parse(fs.readFileSync(new URL('../../marketing/daily/property-policy.json', import.meta.url), 'utf8'));
  assert.equal(policyRules(policy, new Date('2026-10-21T17:30:00Z')).repeatDays, 14);
  assert.equal(policyRules({}, now).repeatDays, 30, 'a policy without the field keeps the strict 30 days');
  for (const bad of [0, 7, 13, 91, 14.5, '14'])
    assert.throws(() => policyRules({ ...WAIVER_POLICY, repeatDays: bad }, now), /repeatDays/, String(bad));
});
test('repeat interval counts Riyadh calendar days: posted on day D, eligible again on day D+14 at the slot', () => {
  const { listing, advertiser: a } = fixture(); const p = { ...listing, licence: null };
  const reviews = { [p.id]: { ...waivedReview(p, a), reviewedAt: '2026-10-05T12:00:00Z' } };
  const rules = policyRules({ ...WAIVER_POLICY, repeatDays: 14 }, now);
  const events = [{ channel: 'instagram', id: 'bona-daily-ig-2026-10-06', listingId: p.id, status: 'published', at: '2026-10-06T17:36:06Z' }];
  // 14 days later at 20:30 Riyadh: six minutes short of 14×24 h, but the 14th calendar day.
  assert.equal(chooseProperty([p], reviews, a, events, 'instagram', new Date('2026-10-20T17:30:00Z'), undefined, rules).listing?.id, p.id);
  const day13 = chooseProperty([p], reviews, a, events, 'instagram', new Date('2026-10-19T20:59:00Z'), undefined, rules);
  assert.equal(day13.listing, null);
  assert.ok(day13.rejected[0].reasons.includes('recently_published'));
  assert.equal(chooseProperty([p], reviews, a, events, 'instagram', new Date('2026-10-20T17:30:00Z'), undefined, { ...rules, repeatDays: 30 }).listing, null, 'the rules carry the interval');
});
test('pool order: never-posted listings first, then the least recently posted on that channel', () => {
  const { advertiser: a } = fixture();
  const mk = id => { const { listing } = fixture(); return { ...listing, id, slug: id.toLowerCase(), licence: null, images: [1, 2, 3].map(i => ({ src: `/listings/${id.toLowerCase()}/${i}.jpg` })) }; };
  const ps = ['BONA-001', 'BONA-002', 'BONA-099'].map(mk);
  const reviews = Object.fromEntries(ps.map(p => [p.id, { ...waivedReview(p, a), reviewedAt: '2026-10-05T12:00:00Z' }]));
  const rules = policyRules({ ...WAIVER_POLICY, repeatDays: 14 }, now), at = new Date('2026-10-23T17:30:00Z');
  const pub = (id, d, channel = 'instagram') => ({ channel, id: `x-${channel}-${d}`, listingId: id, status: 'published', at: `${d}T17:30:30Z` });
  const events = [pub('BONA-002', '2026-10-06'), pub('BONA-001', '2026-10-07')];
  assert.equal(chooseProperty(ps, reviews, a, events, 'instagram', at, undefined, rules).listing.id, 'BONA-099', 'a new approval goes out before any repeat');
  assert.equal(chooseProperty(ps.slice(0, 2), reviews, a, events, 'instagram', at, undefined, rules).listing.id, 'BONA-002', 'then the least recently posted');
  assert.equal(chooseProperty(ps.slice(0, 2), reviews, a, events, 'facebook', at, undefined, rules).listing.id, 'BONA-001', 'per channel');
});
function mixedAspectFixture() {
  const { listing, advertiser: a } = fixture();
  const p = { ...listing, licence: null, images: [1, 2, 3, 4].map(i => ({ src: `/listings/fixture/${i}.jpg` })) };
  const r = waivedReview(p, a);
  // 1.5, 1.5, 1.6 and 1.3: within 15% of the first frame, but 1.6 and 1.3 are not within 15% of each other.
  const dims = [[1920, 1280], [1920, 1280], [1920, 1200], [1820, 1400]];
  r.photos = r.photos.map((x, i) => ({ ...x, width: dims[i][0], height: dims[i][1], alt: { ar: `صورة ${i + 1}`, en: `Photo ${i + 1}` } }));
  r.reviewedAt = '2026-10-05T12:00:00Z';
  r.captionSha256 = sha256(JSON.stringify(reviewedCopy(p, a, r)));
  return { p, a, r };
}
test('repeats vary the cover and frame order, from the approved frames only, keeping the carousel aspect rule and the caption hash', async () => {
  const { frameOrders, variedReview, repeatIndex, aspectConsistent } = await import('../social/lib/property-daily.mjs');
  const { p, a, r } = mixedAspectFixture(), at = new Date('2026-10-20T17:30:00Z');
  assert.deepEqual(eligibility(p, r, a, at, WAIVED), []);
  const orders = frameOrders(r.photos);
  assert.deepEqual(orders[0], [0, 1, 2, 3], 'the first post keeps the reviewed order');
  assert.ok(orders.length >= 2);
  for (const o of orders) {
    assert.deepEqual([...o].sort(), [0, 1, 2, 3], 'every order is a permutation of the approved frames');
    assert.ok(aspectConsistent(o.map(i => r.photos[i])), `order ${o} crops within 15% of its cover`);
  }
  assert.ok(!orders.some(o => o[0] === 2) && !orders.some(o => o[0] === 3), 'covers that would crop another frame by more than 15% are never used');
  const first = variedReview(r, 0), second = variedReview(r, 1), third = variedReview(r, 2);
  assert.deepEqual(first.review.photos, r.photos);
  assert.notDeepEqual(second.review.photos.map(x => x.url), r.photos.map(x => x.url));
  assert.notEqual(second.review.photos[0].url, r.photos[0].url, 'the first repeat has another cover');
  assert.notDeepEqual(third.review.photos.map(x => x.url), second.review.photos.map(x => x.url));
  assert.deepEqual(variedReview(r, 1), second, 'deterministic');
  for (const v of [first, second, third]) {
    assert.deepEqual(eligibility(p, v.review, a, at, WAIVED), [], 'same frames, same caption hash, same aspect rule');
    assert.deepEqual(new Set(v.review.photos.map(x => x.sha256)), new Set(r.photos.map(x => x.sha256)));
  }
  const events = [{ channel: 'instagram', id: 'bona-daily-ig-2026-10-06', listingId: p.id, status: 'published', at: '2026-10-06T17:30:00Z' },
    { channel: 'instagram', id: 'bona-daily-ig-2026-10-06', listingId: p.id, status: 'published', at: '2026-10-06T18:00:00Z', manual: true },
    { channel: 'facebook', id: 'bona-daily-fb-2026-10-06', listingId: p.id, status: 'published', at: '2026-10-06T17:30:00Z' },
    { channel: 'instagram', id: 'bona-daily-ig-2026-10-07', listingId: p.id, status: 'intent', at: '2026-10-07T17:30:00Z' }];
  assert.equal(repeatIndex(events, 'instagram', p.id), 1, 'distinct published posts on that channel only');
  assert.equal(repeatIndex([], 'instagram', p.id), 0);
});
test('Instagram dry preflight: a repeat posts the approved frames under another cover, the caption unchanged', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-property-repeat-'));
  try {
    const { p, a, r } = mixedAspectFixture();
    writePolicy(root, { ...WAIVER_POLICY, repeatDays: 14 });
    fs.writeFileSync(path.join(root, 'marketing/daily/property-reviews.json'), JSON.stringify({ [p.id]: r }));
    const data = path.join(root, 'data'); fs.mkdirSync(path.join(data, 'daily'), { recursive: true });
    fs.writeFileSync(path.join(data, 'daily/property.jsonl'), JSON.stringify({ channel: 'instagram', date: '2026-10-06', id: 'bona-daily-ig-2026-10-06', listingId: p.id, status: 'published', at: '2026-10-06T17:30:40Z' }) + '\n');
    const at = new Date('2026-10-20T17:30:00Z');
    const env = { BONA_DATA: data, META_ACCESS_TOKEN: 'not-a-real-token', IG_BUSINESS_ID: ACCOUNT.instagram };
    const fetchImpl = async (url, opts) => {
      assert.ok(!opts?.method || opts.method === 'GET', 'preflight must never mutate');
      const u = new URL(url);
      if (u.pathname === '/social-catalogue.json') return Response.json({ version: 1, generatedAt: at.toISOString(), advertiser: a, listings: [p] });
      if (u.hostname === 'graph.facebook.com') return Response.json(u.pathname.endsWith('content_publishing_limit') ? { data: [{ quota_usage: 0, config: { quota_total: 100 } }] } : { id: ACCOUNT.instagram, username: 'bonarealestatesa' });
      const i = r.photos.findIndex(x => x.url === url); assert.ok(i >= 0, 'only approved frames are fetched');
      return new Response('fixture ' + i, { headers: { 'content-type': 'image/jpeg' } });
    };
    const ready = await propertyDaily('instagram', { dry: true, now: at, root, env, fetchImpl });
    assert.equal(ready.status, 'ready');
    assert.equal(ready.entry.listingId, p.id);
    assert.deepEqual(ready.frameOrder, [2, 3, 4, 1]);
    assert.deepEqual(ready.entry.images, [1, 2, 3, 0].map(i => r.photos[i].url));
    assert.equal(ready.entry.alt.en, 'Photo 2', 'the alt text is the new cover\'s');
    assert.deepEqual(ready.entry.caption, captionFor(p, a, r), 'the reviewed caption');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ------------------------------------------------ review of 8cc95c9: the duplicate boundary, end to end
/** A 3-frame unlicensed listing approved 2026-10-05, policy repeatDays 14, posted on IG/FB on 2026-10-06 at 17:31Z. */
const FIRST_POST_AT = '2026-10-06T17:31:00.000Z', REPEAT_AT = new Date('2026-10-20T17:30:00Z'); // D+14 at 20:30, 23 h 59 min short of 14×24 h
function repeatFixture(prefix) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  writePolicy(root, { ...WAIVER_POLICY, repeatDays: 14 });
  const { listing, advertiser: a } = fixture(); const p = { ...listing, licence: null };
  const r = { ...waivedReview(p, a), reviewedAt: '2026-10-05T12:00:00Z' };
  r.photos = r.photos.map((x, i) => ({ ...x, alt: { ar: `صورة ${i + 1}`, en: `Photo ${i + 1}` } }));
  r.captionSha256 = sha256(JSON.stringify(reviewedCopy(p, a, r)));
  fs.writeFileSync(path.join(root, 'marketing/daily/property-reviews.json'), JSON.stringify({ [p.id]: r }));
  const data = path.join(root, 'data');
  return { root, p, a, r, data, env: { ...LIVE_ENV, BONA_DATA: data }, journal: path.join(data, 'daily/property.jsonl'),
    igLedger: path.join(data, 'ig/published.jsonl'), fbLedger: path.join(data, 'fb/published.jsonl') };
}
const writeRows = (file, xs) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, xs.map(x => JSON.stringify(x) + '\n').join('')); };
/** The hash each publisher puts on its published lines, for `entry` with its photos in `order` (0-based). */
async function hashes(f, order) {
  const { contentHash } = await import('../social/lib/ledger.mjs');
  const { composeCaption } = await import('../social/publish.mjs');
  const { checkCaption } = await import('../social/lib/graph.mjs');
  const { captionFromEntry } = await import('../social/lib/facebook.mjs');
  const framed = { ...f.r, photos: order.map(i => f.r.photos[i]) }, urls = framed.photos.map(x => x.url);
  return { urls,
    instagram: contentHash(urls, checkCaption(composeCaption(entryFor(f.p, framed, f.a, 'instagram', '2026-10-20', ['a', 'b', 'c']))).text),
    facebook: contentHash(urls, captionFromEntry(entryFor(f.p, framed, f.a, 'facebook', '2026-10-20', ['a', 'b', 'c']))) };
}
/** Seed the first post: journal (frameOrder 1,2,3) and the channel's own ledger with `hash` on it. */
function seedFirstPost(f, channel, hash, urls) {
  const id = `bona-daily-${channel === 'instagram' ? 'ig' : 'fb'}-2026-10-06`;
  writeRows(f.journal, [{ channel, date: '2026-10-06', id, listingId: f.p.id, status: 'intent', at: '2026-10-06T17:30:05.000Z' },
    { channel, date: '2026-10-06', id, listingId: f.p.id, status: 'published', frameOrder: [1, 2, 3], at: FIRST_POST_AT }]);
  if (channel === 'instagram') writeRows(f.igLedger, [{ id, date: '2026-10-06', slot: '20:30', kind: 'carousel', status: 'published', mediaId: 'm-1', permalink: 'p-1', ts: FIRST_POST_AT, contentHash: hash, imageUrls: urls }]);
  else writeRows(f.fbLedger, [{ id, date: '2026-10-06', listingId: f.p.id, status: 'published', postId: 'post-1', contentHash: hash, at: FIRST_POST_AT }]);
  return id;
}
/** Graph stand-in that lets an Instagram carousel or a Facebook multi-photo post succeed, recording what was sent. */
function graphOk(sent) {
  let n = 0;
  return async (u, init) => {
    const method = init.method ?? 'GET';
    if (method === 'HEAD') return new Response(null, { headers: { 'content-type': 'image/jpeg' } });
    if (u.hostname !== 'graph.facebook.com') return undefined;
    const params = new URLSearchParams(typeof init.body === 'string' ? init.body : init.body instanceof URLSearchParams ? init.body : '');
    if (method === 'POST' && u.pathname.endsWith(`/${ACCOUNT.instagram}/media`)) { if (params.get('image_url') || u.searchParams.get('image_url')) sent.push(params.get('image_url') ?? u.searchParams.get('image_url')); return Response.json({ id: `container-${++n}` }); }
    if (method === 'GET' && /\/container-\d+$/.test(u.pathname)) return Response.json({ status_code: 'FINISHED' });
    if (method === 'POST' && u.pathname.endsWith('/media_publish')) return Response.json({ id: 'media-777' });
    if (method === 'GET' && u.pathname.endsWith('/media-777')) return Response.json({ permalink: 'https://www.instagram.com/p/fixture/' });
    if (method === 'POST' && u.pathname.endsWith(`/${ACCOUNT.facebook}/photos`)) { sent.push(await init.body.get('source').text()); return Response.json({ id: `photo-${++n}` }); }
    if (method === 'POST' && u.pathname.endsWith(`/${ACCOUNT.facebook}/feed`)) return Response.json({ id: `${ACCOUNT.facebook}_999` });
    return undefined;
  };
}
const repeatSend = (channel, f, fetchImpl, over = {}) => propertyDaily(channel, { now: REPEAT_AT, clock: () => REPEAT_AT, root: f.root, env: f.env, fetchImpl, legacyTimersDisabled: () => true, ...over });
function repeatStub(f, provider) {
  const read = liveStub(f.p, f.a, f.r, () => REPEAT_AT), calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url), method = init.method ?? 'GET';
    calls.push(`${method} ${u.hostname}${u.pathname}`);
    const answer = await provider(u, init);
    if (answer !== undefined) return answer;
    if (method !== 'GET') throw new Error(`unexpected ${method} ${u.pathname}`);
    return read(url, init);
  };
  return { fetchImpl, writes: () => calls.filter(c => !c.startsWith('GET ') && !c.startsWith('HEAD ')) };
}
test('Instagram repeat on D+14 at 20:30, under 14×24 h after the first post: the reordered carousel has another content hash, so publish.mjs run() posts it', async () => {
  const f = repeatFixture('bona-ig-repeat-ok-');
  try {
    const first = await hashes(f, [0, 1, 2]), repeat = await hashes(f, [1, 2, 0]);
    assert.ok(REPEAT_AT - Date.parse(FIRST_POST_AT) < 14 * 86400000, 'inside publish.mjs\'s duplicate window');
    assert.notEqual(repeat.instagram, first.instagram);
    seedFirstPost(f, 'instagram', first.instagram, first.urls);
    const sent = [], s = repeatStub(f, graphOk(sent));
    const out = await repeatSend('instagram', f, s.fetchImpl);
    assert.equal(out.status, 'published');
    assert.deepEqual(sent, repeat.urls, 'the carousel children went out in the new order');
    const rows = jsonl(f.igLedger), mine = rows.filter(x => x.id === 'bona-daily-ig-2026-10-20');
    assert.deepEqual(mine.map(x => x.status), ['publishing', 'published']);
    assert.equal(mine[1].contentHash, repeat.instagram, 'the preflight hash is exactly the one publish.mjs computes');
    const journal = jsonl(f.journal).filter(x => x.date === '2026-10-20');
    assert.deepEqual(journal.map(x => x.status), ['intent', 'published']);
    assert.deepEqual(journal[1].frameOrder, [2, 3, 1]);
    assert.deepEqual(journal[1].images, repeat.urls);
    assert.equal(s.writes().filter(c => c.endsWith('/media_publish')).length, 1);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});
test('Instagram: the SAME image order within 14×24 h is skipped as a duplicate by publish.mjs, nothing is sent, the attempt ends confirmed-not-published with an alert; a dry run says so first', async () => {
  const f = repeatFixture('bona-ig-repeat-dup-');
  try {
    // The Instagram ledger knows a post with exactly the order the rotation will pick (2,3,1), e.g. one posted by hand.
    const repeat = await hashes(f, [1, 2, 0]);
    seedFirstPost(f, 'instagram', repeat.instagram, repeat.urls);
    const dry = repeatStub(f, graphOk([]));
    await assert.rejects(repeatSend('instagram', f, dry.fetchImpl, { dry: true }), /instagram post would repeat bona-daily-ig-2026-10-06/);
    const sent = [], s = repeatStub(f, graphOk(sent));
    const id = 'bona-daily-ig-2026-10-20';
    await assert.rejects(repeatSend('instagram', f, s.fetchImpl), e => e.message === `Instagram post not sent (last ledger status for ${id}: skipped:duplicate); recorded confirmed-not-published, the next run retries`);
    assert.deepEqual(sent, [], 'no container was created');
    assert.deepEqual(s.writes(), [], 'nothing was sent to Instagram');
    assert.deepEqual(jsonl(f.igLedger).filter(x => x.id === id).map(x => x.status), ['skipped:duplicate']);
    const journal = jsonl(f.journal).filter(x => x.date === '2026-10-20');
    assert.deepEqual(journal.map(x => x.status), ['intent', 'confirmed-not-published']);
    assert.equal(unsettled(jsonl(f.journal), 'instagram'), false, 'the channel stays open');
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});
test('Facebook repeat on D+14 at 20:30, under 14×24 h after the first post: the photos go up in the new order and the post is published, its hash kept for the next guard', async () => {
  const f = repeatFixture('bona-fb-repeat-ok-');
  try {
    const first = await hashes(f, [0, 1, 2]), repeat = await hashes(f, [1, 2, 0]);
    assert.notEqual(repeat.facebook, first.facebook);
    seedFirstPost(f, 'facebook', first.facebook, first.urls);
    assert.equal((await repeatSend('facebook', f, repeatStub(f, graphOk([])).fetchImpl, { dry: true })).status, 'ready');
    const sent = [], s = repeatStub(f, graphOk(sent));
    assert.equal((await repeatSend('facebook', f, s.fetchImpl)).status, 'published');
    assert.deepEqual(sent, ['fixture 1', 'fixture 2', 'fixture 0'], 'the approved photo bytes, in the new order');
    const row = jsonl(f.fbLedger).at(-1);
    assert.equal(row.status, 'published');
    assert.equal(row.contentHash, repeat.facebook);
    assert.deepEqual(row.images, repeat.urls);
    assert.deepEqual(jsonl(f.journal).at(-1).frameOrder, [2, 3, 1]);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});
test('Facebook: the SAME images and caption within 14×24 h are refused: nothing sent, confirmed-not-published, an alert; a dry run says so first', async () => {
  const f = repeatFixture('bona-fb-repeat-dup-');
  try {
    const repeat = await hashes(f, [1, 2, 0]);
    seedFirstPost(f, 'facebook', repeat.facebook, repeat.urls);
    await assert.rejects(repeatSend('facebook', f, repeatStub(f, graphOk([])).fetchImpl, { dry: true }), /facebook post would repeat bona-daily-fb-2026-10-06/);
    const sent = [], s = repeatStub(f, graphOk(sent));
    await assert.rejects(repeatSend('facebook', f, s.fetchImpl), e => e.message.startsWith('Facebook post not sent: same images and caption as bona-daily-fb-2026-10-06') && /recorded confirmed-not-published/.test(e.message));
    assert.deepEqual(sent, []);
    assert.deepEqual(s.writes(), [], 'no upload, no feed request');
    const journal = jsonl(f.journal).filter(x => x.date === '2026-10-20');
    assert.deepEqual(journal.map(x => x.status), ['intent', 'confirmed-not-published']);
    assert.match(journal[1].evidence, /duplicate of bona-daily-fb-2026-10-06/);
    assert.equal(unsettled(jsonl(f.journal), 'facebook'), false);
    // Outside the window (15×24 h later) the same post is allowed again.
    const later = new Date('2026-10-21T17:30:00Z');
    assert.equal((await repeatSend('facebook', f, repeatStub(f, graphOk([])).fetchImpl, { dry: true, now: later, clock: () => later })).status, 'ready');
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});
test('frames are picked from history: never the image sequence last posted on the channel, even after a re-review adds or removes frames', async () => {
  const { pickFrames, lastPostedSequence } = await import('../social/lib/property-daily.mjs');
  const u = n => `https://bona-real-estate.com/listings/fixture/${n}.jpg`;
  const photo = n => ({ url: u(n), sha256: sha256(`f${n}`), width: 1920, height: 1280, kind: 'photograph', visuallyApproved: true, alt: { ar: 'ص', en: 'p' } });
  const review = ns => ({ photos: ns.map(photo) });
  const pub = (extra, at = '2026-10-06T17:31:00Z') => ({ channel: 'instagram', id: `x-${at}`, listingId: 'L', status: 'published', at, ...extra });
  // Count-based alone would give the 1st repeat order [2,3,1]: here that is exactly what was last posted (by hand).
  const r3 = review([1, 2, 3]);
  const hand = [pub({ images: [u(2), u(3), u(1)] })];
  const pick = pickFrames(r3, hand, 'instagram', 'L');
  assert.notDeepEqual(pick.images, [u(2), u(3), u(1)]);
  assert.deepEqual(pick.frameOrder, [3, 1, 2], 'the next order in the sequence');
  // The review gained a frame (4) since the last post; the previous sequence is still avoided.
  const grown = review([2, 3, 1, 4]);
  for (const last of [[u(1), u(2), u(3)], [u(2), u(3), u(1)], [u(3), u(1), u(4), u(2)]]) {
    for (const k of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const events = Array.from({ length: k }, (_, i) => pub(i === k - 1 ? { images: last } : {}, `2026-0${1 + Math.min(i, 8)}-0${1 + (i % 8)}T17:31:00Z`));
      const got = pickFrames(grown, events, 'instagram', 'L').images;
      assert.notDeepEqual(got, last, `repeat ${k}, last ${last.map(x => x.slice(-5)).join(' ')}`);
    }
  }
  // A frame was removed: the last post's frameOrder (positions in the OLD review) is not reused blindly.
  const shrunk = review([1, 2, 3]);
  const olderRow = [pub({ frameOrder: [1, 2, 3] })];
  assert.deepEqual(lastPostedSequence(olderRow, 'instagram', 'L', shrunk), [u(1), u(2), u(3)]);
  assert.notDeepEqual(pickFrames(shrunk, olderRow, 'instagram', 'L').images, [u(1), u(2), u(3)]);
  // Pre-change rows (no images, no frameOrder) were the reviewed order.
  assert.deepEqual(lastPostedSequence([pub({})], 'instagram', 'L', r3), [u(1), u(2), u(3)]);
  assert.deepEqual(pickFrames(r3, [pub({})], 'instagram', 'L').frameOrder, [2, 3, 1]);
  assert.equal(lastPostedSequence([], 'instagram', 'L', r3), null);
  assert.deepEqual(pickFrames(r3, [], 'instagram', 'L').frameOrder, [1, 2, 3], 'first post: the reviewed order');
});
