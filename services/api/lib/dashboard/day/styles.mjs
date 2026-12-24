/**
 * The new look's tokens and shared styles ("Daybook", picked by the owner on 24 Dec 2026). They stand in the page: the CSP allows no
 * linked style sheet and no web font. "Plex Sans" and "Plex Arabic" stand first in the stack for the day their files come; until then
 * the device's own font. Logical properties only, so Arabic mirrors by itself. Contrast of every text colour here is WCAG AA.
 * A page adds its own rules in its own file; what two pages need moves here.
 */
export const BASE_CSS = `
:root {
  --bg: #fafafa; --surface: #ffffff; --raised: #f3f4f4;
  --line: #17171714; --line-2: #17171721; --text: #171717; --text-2: #525252; --muted: #6b6b6b;
  --accent: #0b6a6f; --accent-2: #085458; --sel: #e2f0f0; --sel-t: #063f42;
  --attn: #b4341c; --ok: #1f7a43; --toast: #1c1f1f; --toast-t: #f4f4f4; --scrim: #0d14146b;
  --shadow-1: 0 1px 2px #0000000f; --shadow-2: 0 12px 32px #0000001f, 0 2px 6px #0000000f;
  --r-ctl: 8px; --r-row: 10px; --r-card: 14px;
  --font: "Plex Sans", "Plex Arabic", system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans Arabic", sans-serif;
  --fs-xs: 12px; --fs-sm: 13px; --fs-base: 14px; --fs-md: 15px; --fs-lg: 17px; --fs-h1: 26px;
  --ease: cubic-bezier(.22, 1, .36, 1); --top: 60px;
}
*, *::before, *::after { box-sizing: border-box; }
html, body { overflow-x: clip; margin: 0; }
html { -webkit-text-size-adjust: 100%; color-scheme: light; }
body { background: var(--bg); color: var(--text); font: 400 var(--fs-base)/1.45 var(--font); min-height: 100dvh; }
:lang(ar) body { line-height: 1.65; font-size: var(--fs-md); }
h1, h2, h3, p, ul, ol { margin: 0; padding: 0; }
ul, ol { list-style: none; }
h1 { font-size: var(--fs-h1); font-weight: 500; line-height: 1.2; letter-spacing: -.01em; }
:lang(ar) h1 { line-height: 1.45; letter-spacing: 0; }
h2 { font-size: var(--fs-lg); font-weight: 500; line-height: 1.35; }
b { font-weight: 500; }
a { color: inherit; text-decoration: none; }
button, input, textarea, select { font: inherit; color: inherit; }
button { cursor: pointer; background: none; border: 0; padding: 0; text-align: start; }
form { margin: 0; }
hr { border: 0; border-block-start: 1px solid var(--line); margin: 8px 0; }
bdi, time { font-variant-numeric: tabular-nums; }
main:focus { outline: 0; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
[hidden] { display: none !important; }
.vh { position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.skip { position: fixed; inset-block-start: 8px; inset-inline-start: 8px; z-index: 90; padding: 8px 12px; background: var(--text); color: var(--bg); border-radius: var(--r-ctl); transform: translateY(-200%); }
.skip:focus { transform: none; }
.i { inline-size: 18px; block-size: 18px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; flex: none; }
.i.sm { inline-size: 14px; block-size: 14px; }
[dir=rtl] .i.dir { transform: scaleX(-1); }
.grow { flex: 1 1 0; min-inline-size: 0; }
.sub { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-2); font-size: var(--fs-sm); }
/* A line in the other script keeps its own reading order (and is cut at its own end), but starts where the page's lines start. */
.sub[dir=auto], b[dir=auto] { text-align: -webkit-match-parent; text-align: match-parent; }
.row1 { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.row1 b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row1 time { flex: none; }

/* controls */
.btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-block-size: 36px; padding: 0 12px; border: 1px solid var(--line-2); border-radius: var(--r-ctl); background: var(--surface); font-weight: 500; font-size: var(--fs-sm); white-space: nowrap; cursor: pointer; transition: background-color .15s var(--ease), border-color .15s var(--ease); }
.btn:hover { background: var(--raised); }
/* Not on .icon-btn: the menu's own button holds a fixed layer, and a transform would tie that layer to the button. */
.btn:active { transform: scale(.98); }
.btn.primary { background: var(--accent); border-color: var(--accent); color: #ffffff; }
.btn.primary:hover { background: var(--accent-2); border-color: var(--accent-2); }
.btn:disabled { opacity: .55; cursor: default; }
.icon-btn { position: relative; display: inline-grid; place-items: center; inline-size: 36px; block-size: 36px; border-radius: var(--r-ctl); color: var(--text-2); flex: none; cursor: pointer; transition: background-color .15s var(--ease), color .15s var(--ease); }
.icon-btn:hover { background: var(--raised); color: var(--text); }
.count { display: inline-grid; place-items: center; min-inline-size: 20px; block-size: 20px; padding: 0 6px; border-radius: 10px; background: var(--attn); color: #ffffff; font-size: var(--fs-xs); font-weight: 500; font-variant-numeric: tabular-nums; }
.field { min-block-size: 36px; padding: 0 10px; border: 1px solid var(--line-2); border-radius: var(--r-ctl); background: var(--surface); min-inline-size: 0; }
.av { display: inline-grid; place-items: center; inline-size: 36px; block-size: 36px; border-radius: 50%; background: var(--raised); color: var(--text-2); font-size: var(--fs-xs); font-weight: 500; flex: none; }
.ph { position: relative; display: grid; place-items: center; overflow: hidden; border-radius: 8px; background: var(--raised); color: var(--muted); }
.ph img { position: absolute; inset: 0; inline-size: 100%; block-size: 100%; object-fit: cover; }
.box { background: var(--surface); border: 1px solid var(--line-2); border-radius: var(--r-card); min-inline-size: 0; }
.box > header { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-block-size: 52px; padding: 0 16px; }
.box > header a { display: inline-flex; align-items: center; min-block-size: 36px; color: var(--accent); font-size: var(--fs-sm); font-weight: 500; }
.box > header a:hover { text-decoration: underline; }
.empty { display: grid; justify-items: center; gap: 4px; padding: 24px 16px 40px; text-align: center; color: var(--text-2); }
.empty b { color: var(--text); }
.empty .i { inline-size: 24px; block-size: 24px; color: var(--muted); margin-block-end: 4px; }

/* a list row's small marks, a panel that opens in place, the line under a list */
.acts { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 8px; margin-block-start: 8px; }
.when { min-inline-size: 0; } .when > summary { list-style: none; } .when > summary::-webkit-details-marker { display: none; }
.when[open] { flex-basis: 100%; } .when form { display: flex; flex-wrap: wrap; align-items: end; gap: 8px; margin-block-start: 8px; }
.when label { display: grid; gap: 4px; flex: 1 1 200px; min-inline-size: 0; color: var(--text-2); font-size: var(--fs-sm); } .when .field { inline-size: 100%; color: var(--text); }
.tag { display: inline-flex; align-items: center; gap: 4px; font-size: var(--fs-sm); font-weight: 500; }
.rest { padding: 0 16px 14px; color: var(--text-2); font-size: var(--fs-sm); } .rest a { color: var(--accent); font-weight: 500; }
.flash.bad { background: #fbeae6; color: #8a2614; }

/* the frame */
.shell { display: grid; grid-template-columns: 248px minmax(0, 1fr); min-block-size: 100dvh; }
.rail { position: sticky; inset-block-start: 0; block-size: 100dvh; padding: 20px 12px 12px; display: flex; flex-direction: column; border-inline-end: 1px solid var(--line-2); background: var(--surface); overflow-y: auto; }
.logo { display: block; }
.logo svg { display: block; inline-size: 88px; block-size: 20px; }
.rail .logo { padding: 0 10px; }
.rail h2, .sheet h2 { padding: 24px 10px 8px; font-size: var(--fs-xs); font-weight: 400; color: var(--muted); }
.rail nav, .sheet nav { display: grid; gap: 2px; }
.rail-end { margin-block-start: auto; padding-block-start: 24px; display: grid; gap: 2px; }
.nav-a { display: flex; align-items: center; gap: 10px; inline-size: 100%; min-block-size: 36px; padding: 0 10px; border-radius: var(--r-ctl); color: var(--text-2); transition: background-color .15s var(--ease), color .15s var(--ease); }
.nav-a:hover { background: var(--raised); color: var(--text); }
.nav-a[aria-current] { background: var(--sel); color: var(--sel-t); font-weight: 500; }
.nav-a .count { margin-inline-start: auto; }
.me { display: flex; align-items: center; gap: 10px; padding: 8px 10px; }
.me b { display: block; }
.top { position: sticky; inset-block-start: 0; z-index: 40; display: flex; align-items: center; gap: 8px; block-size: var(--top); padding: 0 32px; background: var(--bg); border-block-end: 1px solid var(--line); }
.search { display: flex; align-items: center; gap: 8px; inline-size: 360px; min-block-size: 36px; padding: 0 12px; border: 1px solid var(--line-2); border-radius: var(--r-ctl); background: var(--surface); color: var(--muted); }
.search:hover { border-color: var(--muted); }
.search:focus-within { outline: 2px solid var(--accent); outline-offset: 1px; }
.search input { flex: 1; min-inline-size: 0; border: 0; padding: 0; background: none; outline: 0; color: var(--text); }
.search input::placeholder { color: var(--muted); opacity: 1; }
.top .logo, .top .find, .sheet-d { display: none; }
.page { padding: 24px 32px 40px; max-inline-size: 1600px; margin-inline: auto; }
.page-h { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-block-end: 20px; flex-wrap: wrap; }
.tabbar { display: none; }
/* app.js puts its "New Bona message" note at the top of .content when a tapped alert finds the page busy */
.flash { padding: 12px 16px; margin-block-end: 16px; border-radius: var(--r-row); background: var(--sel); color: var(--sel-t); }
.flash a { font-weight: 500; text-decoration: underline; }
.flash[data-pulse-note] { position: fixed; z-index: 96; inset-block-start: 8px; inset-inline: 16px; margin: 0 auto; inline-size: fit-content; box-shadow: var(--shadow-2); }
.toast { position: fixed; z-index: 95; inset-block-end: 24px; inset-inline: 0; margin-inline: auto; inline-size: fit-content; max-inline-size: calc(100vw - 32px); display: flex; align-items: center; gap: 12px; min-block-size: 48px; padding: 6px 8px 6px 18px; border-radius: var(--r-card); background: var(--toast); color: var(--toast-t); box-shadow: var(--shadow-2); animation: rise .2s var(--ease); }
[dir=rtl] .toast { padding: 6px 18px 6px 8px; }
.toast > span { padding-inline-end: 10px; }
.toast .btn { background: transparent; border-color: #f4f4f44d; color: inherit; }
.toast .btn:hover { background: #ffffff1a; }
@keyframes rise { from { opacity: 0; transform: translateY(6px); } }
@keyframes up { from { transform: translateY(40px); opacity: 0; } }

@media (max-width: 980px) {
  .shell { grid-template-columns: minmax(0, 1fr); }
  .rail, .search { display: none; }
  .top { padding: 0 8px 0 16px; }
  [dir=rtl] .top { padding: 0 16px 0 8px; }
  .top .logo { display: block; margin-inline-end: auto; padding-block: 12px; }
  .top .find { display: inline-grid; }
  .top .icon-btn { inline-size: 44px; block-size: 44px; }
  .sheet-d { display: block; }
  .sheet-d > summary { list-style: none; }
  .sheet-d > summary::-webkit-details-marker { display: none; }
  .sheet-d[open] > summary::before { content: ''; position: fixed; inset: 0; z-index: 44; block-size: 100dvh; background: var(--scrim); cursor: default; }
  .sheet { position: fixed; z-index: 45; inset: auto 0 0 0; max-block-size: 88dvh; overflow-y: auto; overscroll-behavior: contain; padding: 12px 12px calc(20px + env(safe-area-inset-bottom)); border-radius: 20px 20px 0 0; background: var(--surface); box-shadow: var(--shadow-2); animation: up .26s var(--ease); }
  .sheet h2 { padding-block-start: 16px; }
  .sheet .nav-a { min-block-size: 48px; }
}
@media (max-width: 760px) {
  :root { --fs-sm: 14px; --fs-base: 15px; --fs-md: 16px; --top: 56px; }
  body { padding-block-end: calc(64px + env(safe-area-inset-bottom)); }
  .page { padding: 16px 16px 24px; }
  .btn { min-block-size: 44px; }
  .field { min-block-size: 44px; font-size: 16px; }
  .box > header a { min-block-size: 44px; }
  .rest a { display: inline-block; padding-block: 12px; } .rest { padding-block-end: 4px; }
  .tabbar { position: fixed; z-index: 30; inset-block-end: 0; inset-inline: 0; display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); padding: 4px 4px calc(4px + env(safe-area-inset-bottom)); background: var(--surface); border-block-start: 1px solid var(--line-2); }
  .tabbar .nav-a { position: relative; flex-direction: column; justify-content: center; gap: 2px; min-block-size: 56px; padding: 4px 2px; font-size: 12px; background: none; }
  .tabbar .nav-a[aria-current] { color: var(--accent); }
  .tabbar .i { inline-size: 22px; block-size: 22px; }
  .tabbar .count { position: absolute; inset-block-start: 4px; inset-inline-start: calc(50% + 4px); margin: 0; min-inline-size: 18px; block-size: 18px; padding: 0 5px; }
  .toast { inset-block-end: calc(76px + env(safe-area-inset-bottom)); inline-size: calc(100vw - 32px); justify-content: space-between; }
}
@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: .01ms !important; transition-duration: .01ms !important; } }
`;
