import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, ksaNow } from './lib/daily-pack.mjs';
import { ACCOUNT, SITE, sha256, fingerprint, eligibility, chooseProperty, dayState, entryFor, policyRules, unsettled, pickFrames, recentDuplicate, DEDUPE_DAYS, PAD_FIT, isPostingDay, riyadhDayName } from './lib/property-daily.mjs';
import { withLock, whoami, pageToken, publishEntry, appendLedger, refusal, captionFromEntry } from './lib/facebook.mjs';
import { createGraph, checkCaption } from './lib/graph.mjs';
import { run as publishInstagram, indexLedger, composeCaption, hasLicencePlaceholder, decide, normaliseEntry } from './publish.mjs';
import { dataDir, resolveLedgerPath, contentHash } from './lib/ledger.mjs';

const read = file => JSON.parse(fs.readFileSync(file,'utf8'));
const rows = (file,missing=[]) => fs.existsSync(file) ? fs.readFileSync(file,'utf8').split('\n').filter(Boolean).map(JSON.parse) : missing;
function record(file,row) {
  const fd=fs.openSync(file,'a',0o600);
  try { fs.writeSync(fd,JSON.stringify({...row,at:new Date().toISOString()})+'\n'); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
}
export function legacyDayState(events,date) {
  const matching=events.filter(e=>e.date===date || e.id?.endsWith('-'+date) ||
    (e.status==='published' && Number.isFinite(Date.parse(e.ts ?? e.at)) && ksaNow(new Date(e.ts ?? e.at)).date===date));
  if(matching.some(e=>e.status==='published' || (!e.status && (e.postId || e.mediaId)))) return 'published';
  if(matching.some(e=>['publishing','intent','uncertain'].includes(e.status))) return 'uncertain';
  return 'ready';
}
/**
 * A `publishing` line in the Instagram ledger is settled only by a line in that ledger. A
 * confirmed-not-published record in the property journal does not settle it on purpose: the
 * Instagram publisher reconciles an in-flight container by re-sending media_publish while the
 * container is still FINISHED (up to 24 h), which would post the earlier attempt's copy without
 * the live-catalogue re-check.
 */
export function assertNoPendingInstagram(events) {
  const pending=[...indexLedger(events)].filter(([,r])=>r.inFlight&&!r.published).map(([id])=>id);
  if(pending.length)throw new Error(`Earlier Instagram container is unsettled (${pending.slice(0,3).join(', ')}): check the account, then append a published or error line for it to ig/published.jsonl; no backfill`);
  return events;
}
const IG_GRACE_HOURS=2.5;
/** How many candidates a run tries when the picked listing's reviewed media is unavailable or changed (before intent only). */
export const MEDIA_FALLBACK_CANDIDATES=3;
/** Network errors and timeouts on one reviewed image are retried this many times (short backoff) before it counts as unavailable. */
export const NETWORK_RETRIES=2;
/** A failure's message for logs and alerts, anything shaped like a Meta token redacted. */
const reasonOf=e=>String(e?.message??e).replace(/EAA[A-Za-z0-9]+/g,'[redacted]');
/**
 * Proof that a failed attempt made nothing visible, as {evidence, message}, or null when the
 * outcome is unknown. Instagram: publish.mjs run() appends a `publishing` line for the entry
 * before media_publish, the only call that makes a post visible; with neither that line nor a
 * `published` one for the id in the ledger, media_publish was never sent. `readIgLedger` returns the
 * ledger's rows, or null when the file does not exist: only an existing, readable and parseable
 * ledger proves anything; a missing one is unknown. Facebook: lib/facebook.mjs postPhotos() marks
 * `notPublished` a failure among the unpublished photo uploads, which all come before the one Page
 * feed request.
 */
export function provenNotSent(channel,id,error,readIgLedger) {
  if(channel==='facebook'){
    if(error?.notPublished!==true)return null;
    const why=reasonOf(error).replace(/\s+/g,' ').trim().slice(0,200);
    return {evidence:'failed before the Page feed request; only unpublished photo uploads were made',
      message:`Facebook post not sent: a photo upload failed before the Page feed request${why?` (${why})`:''}`};
  }
  if(channel!=='instagram')return null;
  let mine;
  try{const all=readIgLedger();if(!Array.isArray(all))return null;mine=all.filter(x=>x.id===id);}catch{return null;}
  if(mine.some(x=>x.status==='publishing'||x.status==='published'))return null;
  const last=mine.at(-1)?.status;
  const notes=[error?.lockReason&&`publisher lock held: ${error.lockReason}`,last&&`last ledger status for ${id}: ${last}`].filter(Boolean);
  return {evidence:`no publishing line for ${id} in ig/published.jsonl; media_publish was never sent`,
    message:`Instagram post not sent${notes.length?` (${notes.join('; ')})`:''}`};
}
/**
 * Why this channel's own publisher would turn the entry down before any network call, or null.
 * Checked before the intent record: a refusal that is certain in advance stops the run cleanly
 * instead of being journalled as an uncertain attempt that blocks the channel until reconciled.
 */
export function publisherRefusal(entry,channel,{igLedger=[],now=new Date()}={}) {
  if(hasLicencePlaceholder(composeCaption(entry)))return 'caption carries a licence placeholder';
  if(channel==='facebook')return refusal(entry);
  const d=decide(normaliseEntry(entry),{now:+now,graceMs:IG_GRACE_HOURS*3600000,ledger:indexLedger(igLedger)});
  return d.status==='candidate'?null:d.status?`${d.status}: ${d.detail}`:'not due, or already settled in the Instagram ledger';
}
export async function catalogue(fetchImpl=fetch,now=new Date()) {
  const res=await fetchImpl(`${SITE}/social-catalogue.json`,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(20000)});
  if(!res.ok || !res.headers.get('content-type')?.includes('application/json')) throw new Error('Live catalogue unavailable');
  const text=await res.text(); if(Buffer.byteLength(text)>3000000)throw new Error('Live catalogue oversized');
  const d=JSON.parse(text);
  if(d.version!==1 || !Array.isArray(d.listings) || !d.advertiser || new Set(d.listings.map(x=>x.id)).size!==d.listings.length)throw new Error('Invalid live catalogue');
  const generated=Date.parse(d.generatedAt);
  if(!Number.isFinite(generated)||generated>+now||+now-generated>48*3600000)throw new Error('Live catalogue is stale; daily website refresh needs attention');
  return d;
}
/**
 * Downloads each reviewed frame and checks its SHA-256 against the review. A padded frame
 * (fit 'pad-4x5') is checked as its source photo AND as its hosted padded variant, and the padded
 * bytes are what is written and posted; a plot card is checked as the card and, for a satellite or
 * location card, as the listing still it was made from. Returns the local files to post, or with
 * `{sources: true}` one {media, source, fit, kind} per frame (source: the photo a padded frame was
 * made from, for the TikTok reel's own 9:16 padding).
 */
export async function photos(review,dir,dry,fetchImpl=fetch,{sources=false,retries=NETWORK_RETRIES,backoffMs=400}={}) {
  // Every failure here is marked `media`: the publishers may then try another candidate (before any intent record).
  // A network error or timeout is retried first (the media host resets some connections from this box); an HTTP
  // error or a hash mismatch is final at once.
  const media=(msg,url)=>Object.assign(new Error(`${msg}: ${url}`),{media:true});
  const once=async url=>{
    const res=await fetchImpl(url,{redirect:'error',headers:{'User-Agent':'BonaPropertyPublisher/1.0'},signal:AbortSignal.timeout(20000)});
    if(!res.ok || !res.headers.get('content-type')?.startsWith('image/jpeg'))return {res};
    return {res,bytes:Buffer.from(await res.arrayBuffer())};
  };
  const get=async(url,digest)=>{
    let got;
    for(let attempt=0;;attempt++){
      try{got=await once(url);break;}
      catch{if(attempt>=retries)throw media('Reviewed source photo unavailable (network or timeout)',url);await new Promise(r=>setTimeout(r,backoffMs*(attempt+1)));}
    }
    if(!got.bytes) throw media(`Reviewed source photo unavailable (http ${got.res.status})`,url);
    if(got.bytes.length>8000000 || sha256(got.bytes)!==digest)throw media('Source photo changed since visual review',url);
    return got.bytes;
  };
  const out=[];
  for(const [i,p] of review.photos.entries()) {
    const bytes=await get(p.url,p.sha256);
    if(p.kind==='card'&&p.source)await get(p.source.url,p.source.sha256);
    const padded=p.fit===PAD_FIT&&p.media;
    const media=padded?await get(p.media.url,p.media.sha256):bytes;
    const file=path.join(dir,`${i+1}.jpg`),source=padded?path.join(dir,`${i+1}-source.jpg`):null;
    if(!dry){fs.writeFileSync(file,media,{mode:0o600});if(source)fs.writeFileSync(source,bytes,{mode:0o600});}
    out.push(sources?{media:file,source,fit:p.fit??null,kind:p.kind}:file);
  }
  return out;
}
/** The account check every Meta run makes first (read-only): the token's Instagram account or Facebook Page must be Bona's own. */
export async function identity(channel,env,fetchImpl=fetch) {
  if(!env.META_ACCESS_TOKEN)throw new Error('Existing Meta credential unavailable');
  if(channel==='instagram') {
    if(env.IG_BUSINESS_ID!==ACCOUNT.instagram)throw new Error('Instagram account mismatch');
    const graph=createGraph({token:env.META_ACCESS_TOKEN,igId:env.IG_BUSINESS_ID,fetch:fetchImpl});
    const me=await graph.me();
    if(me.id!==ACCOUNT.instagram || me.username!=='bonarealestatesa')throw new Error('Instagram identity changed');
    await graph.publishingLimit();
  } else {
    if(env.FB_PAGE_ID!==ACCOUNT.facebook)throw new Error('Facebook account mismatch');
    const info=await whoami({fetch:fetchImpl,token:env.META_ACCESS_TOKEN,pageId:env.FB_PAGE_ID});
    if(info.page.id!==ACCOUNT.facebook || info.page.name!=='Bona Real Estate' || !info.page.published)throw new Error('Facebook identity changed');
  }
}
/** True when both legacy publisher timers are disabled, masked or absent, and not running. A failed systemctl call counts as not disabled. */
export function legacyTimersOff() {
  return ['bona-ig-publish.timer','bona-fb-publish.timer'].every(name=>{
    const enabled=String(spawnSync('systemctl',['--user','is-enabled',name],{encoding:'utf8'}).stdout??'').trim();
    const active=String(spawnSync('systemctl',['--user','is-active',name],{encoding:'utf8'}).stdout??'').trim();
    return ['disabled','masked','not-found'].includes(enabled)&&['inactive','unknown'].includes(active);
  });
}
/**
 * `legacyTimersDisabled` replaces the systemctl check in tests; anything but `true` refuses the send.
 * `now` (read when the run starts) picks the slot; `clock` is read again just before the intent record.
 */
export async function propertyDaily(channel,{dry=false,now=new Date(),root=ROOT,env=process.env,fetchImpl=fetch,legacyTimersDisabled=legacyTimersOff,clock=()=>new Date()}={}) {
  const policy=read(path.join(root,'marketing/daily/property-policy.json'));
  if(policy.version!==1 || policy.mode!=='property-photography' || policy.time!=='20:30' || policy.timezone!=='Asia/Riyadh' ||
     policy.catalogueUrl!==`${SITE}/social-catalogue.json` ||
     policy.channels?.join(',')!=='instagram,facebook' || !policy.channels.includes(channel))throw new Error('Invalid property publishing policy');
  // policyRules() also bounds repeatDays (14–90): the one repeat interval of every daily channel.
  const rules=policyRules(policy,now);
  const {date,time}=ksaNow(now);
  if(time<'20:30'||time>='23:00'){console.log('Outside daily slot; no catch-up or off-schedule post');return {status:'not-due'};}
  // One absolute data directory (~ expanded) for the journal, both Facebook ledgers, the assets and the locks.
  const data=dataDir(env),dir=path.join(data,'daily'),journal=path.join(dir,'property.jsonl');
  // The Instagram ledger exactly as publish.mjs run() resolves it (~ expanded, absolute), so every
  // read here, the not-sent proof included, sees the file run() appends to.
  const igLedger=resolveLedgerPath(path.join(data,'ig/published.jsonl'));
  // Property days (policy `days`; owner 2026-12-08: Sun, Tue, Thu). An off day stops here, before the lock, the
  // catalogue or any network call, and writes nothing; the heartbeat reports it up (lib/heartbeat.mjs). It still
  // READS the journal and the Instagram ledger: an unsettled earlier post keeps failing (alert, 22:30 down) on an
  // off day too, instead of an `off-day` up that would clear the incident before anyone reconciled it.
  if(!isPostingDay(rules,now)){
    const history=rows(journal);
    if(unsettled(history,channel))throw new Error('Earlier property publication remains uncertain; reconcile it before retrying (not a property day; nothing was posted)');
    if(channel==='instagram')assertNoPendingInstagram(rows(igLedger));
    console.log(`Not a property day (Riyadh ${riyadhDayName(now)}); no post`);return {status:'off-day'};
  }
  const operation=async()=>{
    const history=rows(journal),state=dayState(history,channel,date);
    const legacy=legacyDayState(channel==='instagram'?rows(igLedger):[...rows(path.join(dir,'facebook.jsonl')),...rows(path.join(data,'fb/published.jsonl'))],date);
    if(state==='published'||legacy==='published'){console.log('Daily slot already published');return {status:'already-published'};}
    if(state==='uncertain'||legacy==='uncertain')throw new Error('Uncertain daily publication; reconcile before retry');
    if(channel==='instagram')assertNoPendingInstagram(rows(igLedger));
    if(unsettled(history,channel))throw new Error('Earlier property publication remains uncertain; reconcile it before retrying');
    const live=await catalogue(fetchImpl,now),reviews=read(path.join(root,'marketing/daily/property-reviews.json'));
    const selected=chooseProperty(live.listings,reviews,live.advertiser,history,channel,now,rules.repeatDays,rules);
    if(!selected.listing){
      const reasons={};for(const r of selected.rejected)for(const why of r.reasons)reasons[why]=(reasons[why]||0)+1;
      const row={channel,date,status:'skipped-no-eligible-property',catalogueCount:live.listings.length,reasons};
      if(!dry && !history.some(e=>e.channel===channel&&e.date===date&&e.status===row.status&&JSON.stringify(e.reasons)===JSON.stringify(reasons)))record(journal,row);
      console.log(JSON.stringify(row));return row;
    }
    await identity(channel,env,fetchImpl);
    const assetDir=path.join(dir,'property-assets',date,channel);
    // Media fallback (before any intent record only): a picked listing whose reviewed media is unavailable or changed
    // (a site deploy still pending, a re-cropped photo) is logged and alerted, and the next candidate is tried, up to
    // MEDIA_FALLBACK_CANDIDATES. Nothing after the intent record ever falls back.
    let p,review,framed,frameOrder,images,assets;
    const tried=[];
    for(const candidate of selected.candidates.slice(0,MEDIA_FALLBACK_CANDIDATES)){
      const r=reviews[candidate.id];
      // A repeat of this listing on this channel gets another cover and frame order, from its approved frames only,
      // never the image sequence it was last posted with on this channel.
      const pick=pickFrames(r,history,channel,candidate.id);
      console.log(`Frames for ${candidate.id} on ${channel}: ${pick.frameOrder.join(',')} (reviewed order 1..${r.photos.length})`);
      if(!dry){fs.rmSync(assetDir,{recursive:true,force:true});fs.mkdirSync(assetDir,{recursive:true});}
      try{assets=await photos(pick.review,assetDir,dry,fetchImpl);}
      catch(e){
        if(e?.media!==true)throw e;
        const reason=reasonOf(e);
        tried.push({listingId:candidate.id,reason});
        console.error(`Media for ${candidate.id} on ${channel} unusable (${reason}); trying the next candidate`);
        if(!dry)record(path.join(dir,'alerts.jsonl'),{channel,date,status:'media-fallback',listingId:candidate.id,reason});
        continue;
      }
      p=candidate;review=r;({review:framed,frameOrder,images}=pick);break;
    }
    if(!p)throw new Error(`No candidate's reviewed media is usable on ${channel} (${tried.map(t=>`${t.listingId}: ${t.reason}`).join('; ')}); nothing recorded or sent`);
    const entry=entryFor(p,framed,live.advertiser,channel,date,assets);
    if(checkCaption(composeCaption(entry)).problems.length)throw new Error('Reviewed caption does not fit platform limits');
    const refused=publisherRefusal(entry,channel,{igLedger:channel==='instagram'?rows(igLedger):[],now});
    if(refused)throw new Error(`The ${channel} publisher would refuse this post (${refused}); stopped before any record`);
    // The duplicate guard: the same images in the same order with the same caption as a post published in the last
    // DEDUPE_DAYS×24 h. Instagram's is publish.mjs run()'s own (same hash, same ledger); Facebook's is this one.
    const fbLedger=path.join(data,'fb/published.jsonl');
    const hash=channel==='instagram'?contentHash(entry.images,checkCaption(composeCaption(entry)).text):contentHash(entry.images,captionFromEntry(entry));
    const dup=recentDuplicate(channel==='instagram'?rows(igLedger):rows(fbLedger),hash,now);
    if(dup&&dry)throw new Error(`The ${channel} post would repeat ${dup.id} (same images and caption within ${DEDUPE_DAYS} days); no post`);
    // Re-read the live source immediately before intent/upload: changed facts, withdrawn
    // stock, expired licence and changed advertiser all stop this run.
    const current=await catalogue(fetchImpl,now),updated=current.listings.find(x=>x.id===p.id);
    if(!updated || fingerprint(updated)!==fingerprint(p) || eligibility(updated,review,current.advertiser,now,rules).length)throw new Error('Property changed during preflight');
    if(dry){console.log(`Ready after read-only preflight: ${entry.id}, ${p.id}; no post`);return {status:'ready',entry,frameOrder};}
    if(legacyTimersDisabled()!==true)throw new Error('Legacy publisher must remain disabled');
    // Before the intent record: failing to get the Page token sends nothing and leaves nothing to reconcile.
    const page=channel==='facebook'?await pageToken({fetch:fetchImpl,token:env.META_ACCESS_TOKEN,pageId:ACCOUNT.facebook}):null;
    // A slow preflight must not record intent or send after the slot: check it again on the real clock.
    const sendAt=ksaNow(clock());
    if(sendAt.date!==date||sendAt.time<'20:30'||sendAt.time>='23:00'){console.log('Outside daily slot at send time; no post');return {status:'not-due'};}
    record(journal,{channel,date,id:entry.id,listingId:p.id,status:'intent',frameOrder,images});
    if(dup&&channel==='facebook'){
      record(journal,{channel,date,id:entry.id,listingId:p.id,status:'confirmed-not-published',evidence:`duplicate of ${dup.id}: same images and caption within ${DEDUPE_DAYS} days; nothing was sent`});
      throw new Error(`Facebook post not sent: same images and caption as ${dup.id}, published ${dup.ts??dup.at}; recorded confirmed-not-published, the next run retries`);
    }
    try {
      let receipt;
      if(channel==='instagram') {
        const result=await publishInstagram({dryRun:false,limit:1,graceHours:IG_GRACE_HOURS,ledger:igLedger},
          {now:+now,token:env.META_ACCESS_TOKEN,igId:ACCOUNT.instagram,loadEntries:()=>[entry],
           readLedger:()=>assertNoPendingInstagram(rows(igLedger)),fetch:fetchImpl});
        receipt=rows(igLedger).find(x=>x.id===entry.id&&x.status==='published');
        if(result.code!==0||!receipt)throw Object.assign(new Error('Instagram did not confirm publication'),result.skippedForLock?{lockReason:result.lockReason}:{});
      } else {
        receipt=await publishEntry(entry,{fetch:fetchImpl,pageToken:page.token,pageId:ACCOUNT.facebook,root});
        appendLedger(fbLedger,{id:entry.id,date,listingId:p.id,status:'published',...receipt,contentHash:hash,images,at:new Date().toISOString()});
        record(path.join(dir,'facebook.jsonl'),{id:entry.id,date,status:'published',...receipt});
      }
      record(journal,{channel,date,id:entry.id,listingId:p.id,status:'published',frameOrder,images,mediaId:receipt.mediaId,postId:receipt.postId,permalink:receipt.permalink});
      console.log(JSON.stringify({status:'published',channel,id:entry.id,listingId:p.id,mediaId:receipt.mediaId,postId:receipt.postId,permalink:receipt.permalink}));
      return {status:'published',receipt};
    } catch(e) {
      // Only a failure that provably made nothing visible settles itself; anything else stays uncertain.
      if(channel==='facebook')console.error(`Facebook send failed: ${reasonOf(e)}`);
      const notSent=provenNotSent(channel,entry.id,e,()=>rows(igLedger,null));
      if(notSent){
        record(journal,{channel,date,id:entry.id,listingId:p.id,status:'confirmed-not-published',evidence:notSent.evidence});
        throw new Error(`${notSent.message}; recorded confirmed-not-published, the next run retries`);
      }
      record(journal,{channel,date,id:entry.id,listingId:p.id,status:'uncertain'});throw new Error('Property publication unconfirmed; automatic retry stopped');
    }
  };
  if(dry)return operation();
  fs.mkdirSync(dir,{recursive:true});
  return withLock(path.join(dir,`.property-${channel}.lock`),operation);
}
