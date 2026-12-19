// HyperFrames project for one cut of a listing ad: index.html plus one composition per scene.
//
// The look (colours, type sizes, safe box) comes from marketing/video/ad-style.json, so an
// accepted style rule changes the render, not just a note. Motion follows the 2026-12-10
// sample the owner saw: the photo is the whole frame, one slow move per shot, words land with a
// short blur, the price rolls like a slot machine and then stands still, an ivory flood opens
// the end card. Nothing here reads the network: GSAP and the fonts are copied into the project.

export const W = 1080, H = 1920, FPS = 30;
export const LEAD = 0.25;      // voice starts this long after its scene starts
export const TAIL = 0.35;      // and the scene holds this long after the voice ends
export const MIN_SCENE = 3.0;
export const MIN_PRICE = 4.2;  // the digit roll (1.4 s) plus time to read it
export const MIN_END = 4.8;
export const END_HOLD = 2.4;   // the end card stays this long after the call to action

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const r3 = (x) => Math.round(x * 1000) / 1000;

/** Scene start times and lengths from the voice lengths. Pure. */
export function timeline(scenes, voiceDur, ctaDur) {
  let t = 0;
  const out = scenes.map((sc) => {
    const min = sc.type === 'price' ? MIN_PRICE : MIN_SCENE;
    const dur = r3(Math.max(min, LEAD + voiceDur[sc.name] + TAIL));
    const row = { ...sc, start: r3(t), dur };
    t += dur;
    return row;
  });
  const end = { start: r3(t), dur: r3(Math.max(MIN_END, LEAD + ctaDur + END_HOLD)) };
  return { scenes: out, end, total: r3(t + end.dur) };
}

/**
 * Price digit size that fits the copy box: "11,000,000" at the look's 148 px would run past the
 * safe area into the app buttons. Montserrat SemiBold digits are at most 0.70 em wide, a comma 0.30 em.
 */
export function priceSize(digits, look) {
  const n = [...digits].filter((ch) => ch !== ',').length;
  const commas = [...digits].length - n;
  const width = look.copyBox.right - look.copyBox.left - 40 - 24; // plate padding, then a margin
  return Math.min(look.type.price, Math.floor(width / (n * 0.70 + commas * 0.30)));
}

/** translateX that puts horizontal focus f (0..1) of a cover-scaled photo at the frame centre, kept inside the photo. */
export function xFor(photo, f) {
  const cw = Math.round(photo.w * H / photo.h);
  const x = Math.round(W / 2 - f * cw);
  return Math.min(0, Math.max(W - cw, x));
}

function fontsCss() {
  return `
@font-face { font-family: 'Amiri Bona'; src: url('assets/fonts/Amiri-Bold.ttf'); font-weight: 700; }
@font-face { font-family: 'Plex Arabic Bona'; src: url('assets/fonts/IBMPlexSansArabic-Medium.ttf'); font-weight: 500; }
@font-face { font-family: 'Plex Arabic Bona'; src: url('assets/fonts/IBMPlexSansArabic-Regular.ttf'); font-weight: 400; }
@font-face { font-family: 'Montserrat Bona'; src: url('assets/fonts/Montserrat-SemiBold.ttf'); font-weight: 600; }`;
}

function words(text, pid) {
  let i = 0;
  return String(text).split('|').map((part) => part.trim().split(/\s+/).map((w) => `<span class="w" id="${pid}-w${i++}">${esc(w)}</span>`).join(' ')).join('<br>');
}
const nWords = (text) => String(text).replace(/\|/g, ' ').trim().split(/\s+/).length;

function wordIn(pid, n, at, gap = 0.07) {
  return Array.from({ length: n }, (_, i) =>
    `tl.fromTo("#${pid}-w${i}", { opacity: 0, filter: "blur(6px)" }, { opacity: 1, filter: "blur(0px)", duration: 0.13, ease: "power2.out" }, ${r3(at + i * gap)});`).join('\n    ');
}

const whipOut = (sel, at) => `tl.fromTo("${sel}", { x: 0, filter: "blur(0px)" }, { x: -260, filter: "blur(18px)", duration: 0.22, ease: "power3.in", immediateRender: false }, ${r3(at)});`;
const whipIn = (sel) => `tl.fromTo("${sel}", { x: 260, filter: "blur(18px)" }, { x: 0, filter: "blur(0px)", duration: 0.24, ease: "power3.out" }, 0);`;

function shotHtml(sid, n, shot, start, dur) {
  const pid = `${sid}-shot${n}`;
  const [f0, f1] = shot.focus;
  const [s0, s1] = shot.zoom ?? [1.03, 1.08];
  const html = `<div class="shot clip" id="${pid}" data-start="${r3(start)}" data-duration="${r3(dur)}" data-track-index="0">`
    + `<div class="kb" id="${pid}-kb" data-layout-allow-overflow><img id="${pid}-img" src="${esc(shot.file)}" alt=""></div></div>`;
  const js = `tl.fromTo("#${pid}-kb", { x: ${xFor(shot, f0)}, scale: ${s0}, transformOrigin: "50% 50%" }, `
    + `{ x: ${xFor(shot, f1)}, scale: ${s1}, duration: ${r3(dur)}, ease: "power1.inOut" }, ${r3(start)});`;
  return { html, js };
}

function sceneDoc(sid, dur, look, body, css, js) {
  const c = look.colors, ty = look.type, box = look.copyBox;
  const [sc0, sc1, sc2] = look.scrim ?? [0.86, 0.78, 0.45];
  return `<template>
  <style>
    ${fontsCss()}
    #root { position: absolute; inset: 0; overflow: hidden; background: ${c.ink}; }
    .shot { position: absolute; inset: 0; overflow: hidden; }
    .kb { position: absolute; left: 0; top: 0; height: ${H}px; }
    .kb img { height: ${H}px; width: auto; display: block; }
    .scrim { position: absolute; left: 0; right: 0; top: 0; height: ${look.scrimHeight}px;
             background: linear-gradient(180deg, rgba(15,18,20,${sc0}) 0%, rgba(15,18,20,${sc1}) 38%, rgba(15,18,20,${sc2}) 68%, rgba(15,18,20,0) 100%); }
    .copy { position: absolute; left: ${box.left}px; right: ${W - box.right}px; top: ${box.top}px; direction: rtl; text-align: right; color: ${c.ivory}; text-shadow: 0 2px 14px rgba(0,0,0,0.45); }
    .title { font-family: 'Amiri Bona'; font-weight: 700; font-size: ${ty.hook}px; line-height: 1.2; }
    .t1 { font-family: 'Amiri Bona'; font-weight: 700; font-size: ${ty.t1}px; line-height: 1.28; }
    .t2 { font-family: 'Amiri Bona'; font-weight: 700; font-size: ${ty.t2}px; line-height: 1.28; margin-top: 16px; color: ${c.accentText}; }
    .b1 { font-family: 'Plex Arabic Bona'; font-weight: 500; font-size: ${ty.body}px; line-height: 1.4; }
    .w { display: inline-block; }
    .line { display: block; }
    ${css}
  </style>
  <div id="root" data-composition-id="${sid}" data-width="${W}" data-height="${H}">
    ${body}
  </div>
  <script>
    const tl = gsap.timeline({ paused: true });
    ${js}
    window.__timelines["${sid}"] = tl;
  </script>
</template>
`;
}

function shotsOf(sid, sc) {
  const parts = sc.shots.length === 2 ? [sc.dur / 2, sc.dur / 2] : [sc.dur];
  let t = 0;
  return sc.shots.map((sh, i) => { const r = shotHtml(sid, i, sh, t, parts[i]); t += parts[i]; return r; });
}

/** One scene composition. `first` = no whip in (frame 0 is the thumbnail). */
export function sceneHtml(sid, sc, look, { first = false, price = null } = {}) {
  const shots = shotsOf(sid, sc);
  const js = shots.map((s) => s.js);
  let copy = '', css = '';
  if (sc.type === 'hook') {
    copy = `<div class="copy"><span class="line title">${words(sc.lines[0], `${sid}-a`).replace(/<span class="w" id="[^"]+">/g, '<span class="w">')}</span>`
      + `<span class="line b1" style="margin-top:18px">${words(sc.lines[1], `${sid}-b`)}</span></div>`;
    if (!first) js.push(wordInTitle(sid));
    js.push(wordIn(`${sid}-b`, nWords(sc.lines[1]), first ? 0.9 : 1.0));
  } else if (sc.type === 'two') {
    copy = `<div class="copy"><span class="line t1">${words(sc.lines[0], `${sid}-a`)}</span>`
      + `<span class="line t2">${words(sc.lines[1], `${sid}-b`)}</span></div>`;
    js.push(wordIn(`${sid}-a`, nWords(sc.lines[0]), 0.25));
    js.push(wordIn(`${sid}-b`, nWords(sc.lines[1]), r3(Math.min(1.3, sc.dur * 0.35))));
  } else if (sc.type === 'price') {
    const c = look.colors;
    const size = priceSize(price.digits, look);
    const rowH = size + 20;
    const cols = [...price.digits].map((ch, i) => (ch === ','
      ? '<span class="comma">,</span>'
      : `<span class="dcol" data-layout-ignore><span class="strip" id="${sid}-d${i}" data-layout-ignore>${Array.from({ length: 20 }, (_, k) => `<span>${k % 10}</span>`).join('')}</span></span>`)).join('');
    copy = `<div class="copy plate">`
      + `<span class="line b1" id="${sid}-from">${esc(price.label)}</span>`
      + `<span class="price" dir="ltr">${cols}</span>`
      + `<span class="line b1" id="${sid}-cur">${esc(price.currency)}</span>`
      + (sc.lines[0] ? `<span class="line b1 small" id="${sid}-extra">${esc(sc.lines[0].replace(/\|/g, ' '))}</span>` : '')
      + `</div>`;
    css = `.plate { text-align:center; background: rgba(15,18,20,0.80); border-top: 4px solid ${c.accent}; padding: 34px 20px 38px; top: ${look.copyBox.top + 40}px; }
    .price { display:block; direction:ltr; font-family:"Montserrat Bona"; font-weight:600; font-size:${size}px; line-height:${rowH}px; height:${rowH}px; color:${c.accent}; margin:10px 0 6px; white-space:nowrap; }
    .dcol { display:inline-block; height:${rowH}px; overflow:hidden; vertical-align:top; }
    .strip { display:flex; flex-direction:column; } .strip span { height:${rowH}px; line-height:${rowH}px; }
    .comma { display:inline-block; vertical-align:top; }
    .small { font-size:${look.type.small}px; opacity:0.9; margin-top:30px; }`;
    js.push(`tl.fromTo("#${sid}-from", { opacity: 0, filter: "blur(6px)" }, { opacity: 1, filter: "blur(0px)", duration: 0.18 }, 0.15);`);
    [...price.digits].forEach((ch, i) => {
      if (ch !== ',') js.push(`tl.fromTo("#${sid}-d${i}", { y: 0 }, { y: ${-(10 + Number(ch)) * rowH}, duration: ${r3(1.15 + i * 0.03)}, ease: "power3.out" }, 0.02);`);
    });
    js.push(`tl.fromTo("#${sid}-stage .strip", { filter: "blur(5px)" }, { filter: "blur(0px)", duration: 0.9, ease: "power2.in" }, 0.3);`);
    js.push(`tl.fromTo("#${sid}-cur", { opacity: 0, filter: "blur(6px)" }, { opacity: 1, filter: "blur(0px)", duration: 0.18 }, 1.6);`);
    if (sc.lines[0]) js.push(`tl.fromTo("#${sid}-extra", { opacity: 0, filter: "blur(6px)" }, { opacity: 0.9, filter: "blur(0px)", duration: 0.2 }, 2.2);`);
  }
  if (!first) js.push(whipIn(`#${sid}-stage`));
  js.push(whipOut(`#${sid}-stage`, sc.dur - 0.22));
  const body = `<div id="${sid}-stage" style="position:absolute;inset:0;">\n    ${shots.map((s) => s.html).join('\n    ')}\n    <div class="scrim"></div>\n    ${copy}\n    </div>`;
  return sceneDoc(sid, sc.dur, look, body, css, js.join('\n    '));
}

function wordInTitle(sid) {
  return `tl.fromTo("#${sid}-stage .title", { opacity: 0, filter: "blur(8px)" }, { opacity: 1, filter: "blur(0px)", duration: 0.22, ease: "power2.out" }, 0.2);`;
}

/** The end card: ivory flood, logo, WhatsApp, advertiser and disclosure lines. */
export function endHtml(sid, end, look, under) {
  const c = look.colors;
  const u = shotHtml(sid, 0, under, 0, 0.6);
  const fine = end.fine.map((t, i) => `<span class="line fine" id="${sid}-f${i}">${esc(t)}</span>`).join('');
  const body = `${u.html}<div id="${sid}-card" style="position:absolute;inset:0;background:${c.ivory};"></div>`
    + `<div class="end" id="${sid}-end">`
    + `<img id="${sid}-logo" src="assets/logo.svg" alt="Bona">`
    + `<span class="line cta" id="${sid}-cta">${esc(end.cta)}</span>`
    + `<span class="num" id="${sid}-num" dir="ltr">${esc(end.whatsapp)}</span>`
    + `<span class="rule" id="${sid}-rule"></span>${fine}</div>`;
  const box = look.copyBox;
  const css = `.end { position:absolute; left:${box.left}px; right:${W - box.right}px; top:${look.endTop}px; direction:rtl; text-align:center; color:${c.ink}; }
    #${sid}-logo { display:block; width:400px; height:auto; margin:0 auto 64px; }
    .cta { font-family:"Amiri Bona"; font-weight:700; font-size:${look.type.cta}px; line-height:1.3; }
    .num { display:block; direction:ltr; font-family:"Montserrat Bona"; font-weight:600; font-size:${look.type.number}px; margin-top:22px; }
    .rule { display:block; width:340px; height:6px; background:${c.accent}; margin:22px auto 0; transform-origin:50% 50%; }
    .fine { font-family:"Plex Arabic Bona"; font-weight:400; font-size:${look.type.fine}px; line-height:1.5; color:${c.stone}; margin:18px auto 0; max-width:${look.fineMaxWidth ?? 556}px; }`;
  const js = [
    u.js,
    `tl.fromTo("#${sid}-card", { clipPath: "inset(100% 0% 0% 0%)" }, { clipPath: "inset(0% 0% 0% 0%)", duration: 0.45, ease: "power2.inOut" }, 0);`,
    `tl.fromTo("#${sid}-logo", { opacity: 0, y: 40 }, { opacity: 1, y: 0, duration: 0.5, ease: "expo.out" }, 0.35);`,
    `tl.fromTo("#${sid}-cta", { opacity: 0, filter: "blur(8px)" }, { opacity: 1, filter: "blur(0px)", duration: 0.2 }, 0.6);`,
    `tl.fromTo("#${sid}-num", { opacity: 0, filter: "blur(8px)" }, { opacity: 1, filter: "blur(0px)", duration: 0.2 }, 0.95);`,
    `tl.fromTo("#${sid}-rule", { scaleX: 0 }, { scaleX: 1, duration: 0.5, ease: "expo.out" }, 1.1);`,
    ...end.fine.map((_, i) => `tl.fromTo("#${sid}-f${i}", { opacity: 0 }, { opacity: 1, duration: 0.25 }, ${r3(1.2 + i * 0.1)});`),
  ];
  return sceneDoc(sid, end.dur, look, body, css, js.join('\n    '));
}

/**
 * All files of the project for one cut. `tl` = timeline() result whose scenes carry
 * `shots[].file/w/h`; `voice` = [{ id, file, at, dur }]; `music` = { file, dur, volume } or null.
 */
export function projectFiles({ title, tl, end, look, price, voice, music }) {
  const files = {};
  const hosts = [];
  tl.scenes.forEach((sc, i) => {
    const sid = `s${i + 1}`;
    files[`compositions/${sid}.html`] = sceneHtml(sid, sc, look, { first: i === 0, price });
    hosts.push({ sid, start: sc.start, dur: sc.dur });
  });
  const endSid = `s${tl.scenes.length + 1}`;
  const lastScene = tl.scenes[tl.scenes.length - 1];
  files[`compositions/${endSid}.html`] = endHtml(endSid, { ...end, dur: tl.end.dur }, look, lastScene.shots[lastScene.shots.length - 1]);
  hosts.push({ sid: endSid, start: tl.end.start, dur: tl.end.dur });
  const hostHtml = hosts.map((h) => `<div id="${h.sid}" data-composition-id="${h.sid}" data-composition-src="compositions/${h.sid}.html" data-start="${h.start}" `
    + `data-duration="${h.dur}" data-track-index="1" data-track-kind="graphics" data-width="${W}" data-height="${H}"></div>`).join('\n      ');
  const audio = voice.map((v) => `<audio id="${v.id}" class="clip" src="${esc(v.file)}" data-start="${r3(v.at)}" data-duration="${r3(v.dur)}" data-track-index="3" data-volume="1"></audio>`);
  if (music) audio.push(`<audio id="music" class="clip" src="${esc(music.file)}" data-start="0" data-duration="${r3(Math.min(music.dur, tl.total))}" data-track-index="4" data-volume="${music.volume}"></audio>`);
  files['index.html'] = `<!doctype html>
<html lang="ar">
  <head>
    <meta charset="UTF-8" />
    <title>${esc(title)}</title>
    <script src="assets/gsap.min.js"></script>
    <style>
      html, body { width: ${W}px; height: ${H}px; margin: 0; overflow: hidden; background: ${look.colors.ink}; }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-duration="${tl.total}" data-width="${W}" data-height="${H}" data-fps="${FPS}">
      ${hostHtml}
      ${audio.join('\n      ')}
    </div>
    <script>
      window.__timelines = window.__timelines || {};
      window.__timelines["main"] = gsap.timeline({ paused: true });
    </script>
  </body>
</html>
`;
  return files;
}
