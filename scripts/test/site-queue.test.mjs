// The runner queue of our Git server, played against .forgejo/workflows/site.yml and scripts/ci/publish-guard.mjs
// (23 Dec 2026, ATO-434: "7d06407 did not go live"). That morning six merges of site files in an hour (08:31, 08:40,
// 08:51, 09:12, 09:31, 09:33 Riyadh) each started a site run, and each new run cancelled the one before it, waiting or
// already building (Forgejo 15 runs 293, 295, 296, 298, 299 cancelled; 298 had started 4 seconds before). The runners of
// lane ci, shared with the pull-request checks, take the oldest waiting job first, so the site run was always at the back
// and never got to build; the site stayed at 91edfb0 (08:09) until 09:53. This test plays that morning, and a longer day
// of merges, through a model of Forgejo 15's dispatch, with the real workflow file deciding how runs are queued and the
// real step plan and the real guard deciding what each run does: without the concurrency block nothing goes live while
// merges go on; with it (and the step plan) the site moves forward during the burst and the newest commit is live soon
// after the last merge.
//
// The model, from Forgejo 15.0 as read on 23 Dec 2026:
// - models/actions/task.go GetAvailableJobsForRunner: a runner with a free slot takes the oldest `waiting` job (by
//   `updated`, then id) whose labels it has; one job per slot. getConcurrencyCondition: a job of a run with a concurrency
//   group of type "queue behind" (cancel-in-progress false) is not picked while another run of that group is running, or
//   is pending with a smaller index (older). The held job stays `waiting`: its `updated` does not move, so it keeps its
//   place in the queue.
// - models/actions/run.go SetDefaultConcurrencyGroup: a workflow without the block gets a group of its own for the ref
//   and the event with type cancel-in-progress; services/actions/notifier_helper.go then cancels every waiting or running
//   run of that group when a new run is inserted (what the morning showed: a started run was cancelled too).
// - A run that is picked goes `running`; a cancelled or finished run frees its slot. Minutes are the unit.
// What the site run does when it runs is the real code: scripts/ci/site-plan.mjs (the step plan: which commit to build,
// the newest main; or nothing when gh-pages shows it) with a fake git over the model's history, and then, after the
// build time, publish-guard.mjs (go = the build goes live; refused = red, nothing published), with the same kind of fake
// git for the commits since. The server is a fake fetch over the model's linear history of main and its live build; as
// Forgejo 15 does for a job token, it answers 404 to compare/<a>...<b>. The build steps between them are time (12
// minutes: run 300 of 23 Dec 2026 took 12, build to verify).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { ROOT } from '../ci/validate-baseline.mjs';
import { main as guard, SITE_PATHS, matchPath } from '../ci/publish-guard.mjs';
import { main as plan, OUTPUTS } from '../ci/site-plan.mjs';

const SITE_YML = parseYaml(fs.readFileSync(path.join(ROOT, '.forgejo/workflows/site.yml'), 'utf8'));

/** How site.yml queues its runs and whether it checks before the build: read from the file, so the file is what is tested. */
export function siteConfig(doc) {
  const c = doc.concurrency;
  const steps = doc.jobs?.site?.steps ?? [];
  return {
    group: typeof c?.group === 'string' && c.group !== '' ? c.group.toLowerCase() : null,
    // Forgejo 15: cancel-in-progress defaults to true for on.push; only an explicit false queues behind.
    queueBehind: typeof c?.group === 'string' && c.group !== '' && c['cancel-in-progress'] === false,
    plan: steps.some((s) => typeof s.run === 'string' && s.run.includes('site-plan.mjs') && s.id === 'plan'),
    // actions/checkout v7.0.1: without `ref` it sets origin/main back to the run's own commit when main has moved on.
    checkoutMain: steps.some((s) => /\/actions\/checkout@/.test(s.uses ?? '') && s.with?.ref === 'refs/heads/main'),
  };
}
/** site.yml as it was before 23 Dec 2026: no block (Forgejo's default: cancel), no check before the build. */
const OLD_CONFIG = { group: null, queueBehind: false, plan: false, checkoutMain: false };
const NEW_CONFIG = siteConfig(SITE_YML);

const PLAN_MIN = 1;     // checkout + Node + the step plan
const BUILD_MIN = 12;   // npm ci to verify-live, measured on run 300 (09:41 to 09:53)
const CI_MIN = 25;      // a pull-request check (20 to 40 measured)
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const at = (h, m) => h * 60 + m;
const sha = (n) => n.toString(16).padStart(40, '0');

/**
 * The model. `slots` runners of lane ci; `config` how site runs queue (siteConfig); `history` the commits of main, each
 * { sha, files }; `live` the sha the site shows. push(commit) merges a commit (a site run starts when a file of SITE_PATHS
 * changed, as site.yml's paths filter does); ci() queues a pull-request check; tick() is one minute.
 */
class Forgejo {
  constructor({ slots, config, live }) {
    this.slots = slots;
    this.config = config;
    this.now = 0;
    this.history = [{ sha: live, files: ['src/pages/index.astro'] }];
    this.live = live;
    this.runs = [];
    this.events = [];
    this.nextIndex = 1;
    this.pending = new Set(); // runs mid-step (an async guard call) are not re-dispatched
  }
  get head() { return this.history.at(-1).sha; }
  log(text) { this.events.push(`${hhmm(this.now)} ${text}`); }
  insert(run) {
    Object.assign(run, { index: this.nextIndex++, status: 'waiting', created: this.now, updated: this.now });
    this.runs.push(run);
    return run;
  }
  /** A merge on main. A site run when a site file changed; with cancel-in-progress the earlier runs of the group go. */
  push(commit) {
    this.history.push(commit);
    if (!commit.files.some((f) => matchPath(SITE_PATHS, f))) { this.log(`push ${commit.sha.slice(-3)}: no file of the site, no run`); return null; }
    const group = this.config.group ?? 'site.yml-refs/heads/main-push';
    if (!this.config.queueBehind) {
      for (const r of this.runs) {
        if (r.workflow === 'site' && r.group === group && (r.status === 'waiting' || r.status === 'running')) {
          r.status = 'cancelled';
          r.updated = this.now;
          this.log(`run ${r.index} (${r.sha.slice(-3)}) cancelled by the push of ${commit.sha.slice(-3)} while ${r.started == null ? 'waiting' : 'building'}`);
        }
      }
    }
    const run = this.insert({ workflow: 'site', event: 'push', group, sha: commit.sha, labels: ['ci'] });
    this.log(`push ${commit.sha.slice(-3)}: site run ${run.index} queued`);
    return run;
  }
  ci(name) { return this.insert({ workflow: 'ci', event: 'pull_request', group: null, sha: null, labels: ['ci'], name }); }
  /** getConcurrencyCondition: not while another run of the group is running, or is pending and older. */
  heldByGroup(run) {
    if (!run.group || !this.config.queueBehind || run.workflow !== 'site') return false;
    return this.runs.some((o) => o !== run && o.group === run.group && o.workflow === 'site'
      && (o.status === 'running' || (o.status === 'waiting' && o.index < run.index)));
  }
  dispatch() {
    const running = this.runs.filter((r) => r.status === 'running').length;
    let free = this.slots - running;
    const waiting = this.runs.filter((r) => r.status === 'waiting').sort((a, b) => a.updated - b.updated || a.index - b.index);
    for (const r of waiting) {
      if (free <= 0) break;
      if (this.heldByGroup(r)) continue;
      r.status = 'running';
      r.started = this.now;
      r.updated = this.now;
      if (r.workflow === 'site') r.build = r.sha; // without the step plan: the run's own commit
      free -= 1;
      this.log(`run ${r.index} (${r.workflow}${r.sha ? ' ' + r.sha.slice(-3) : ' ' + r.name}) starts after ${this.now - r.created} min in the queue`);
    }
  }
  /** The fake server: branches/main and the live build.json, in Forgejo 15's shapes; 404 to anything else. */
  fetch = async (url) => {
    const u = String(url);
    const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    if (u.endsWith('/branches/main')) return json({ name: 'main', commit: { id: this.head } });
    if (u.endsWith('/raw/build.json?ref=gh-pages')) return json({ sha: this.live, build: '1-00000000' });
    return new Response('{}', { status: 404 });
  };
  /** The job env of a site run, as site.yml passes it to the step plan and the guard. */
  jobEnv(run, file) {
    return {
      FORGEJO_SERVER_URL: 'https://huawei.tail41aaa6.ts.net', FORGEJO_REPOSITORY: 'azoz778/bona', FORGEJO_TOKEN: 'job-token',
      FORGEJO_EVENT_NAME: run.event, FORGEJO_REF: 'refs/heads/main', GITHUB_OUTPUT: file,
    };
  }
  /** The real step plan, with a git that answers from the model: origin/main is what the checkout of site.yml leaves there. */
  async plan(run) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-queue-'));
    const file = path.join(dir, 'output');
    const index = (x) => this.history.findIndex((c) => c.sha === x);
    const git = (args) => {
      if (args[0] === 'rev-parse') return { status: 0, stdout: `${this.config.checkoutMain ? this.head : run.sha}\n`, stderr: '' };
      if (args[0] === 'diff') return { status: this.history.slice(index(args[2]) + 1, index(args[3]) + 1).some((c) => c.files.includes(args[5])) ? 1 : 0, stdout: '', stderr: '' };
      if (args[0] === 'merge-base') return { status: index(args[2]) >= 0 && index(args[2]) <= index(args[3]) ? 0 : 1, stdout: '', stderr: '' };
      if (args[0] === 'rev-list') return { status: 0, stdout: `${index(this.head) - index(run.sha)}\n`, stderr: '' };
      if (args[0] === 'checkout') { run.checkedOut = args[3]; return { status: 0, stdout: '', stderr: '' }; }
      return { status: 1, stdout: '', stderr: `unexpected git ${args.join(' ')}` };
    };
    try {
      const out = [];
      const code = await plan([run.sha], { env: this.jobEnv(run, file), cwd: '/checkout', fetch: this.fetch, sleep: async () => {}, git, out: (s) => out.push(s), err: (s) => out.push(s) });
      const output = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      const sha = output.match(new RegExp(`^${OUTPUTS.sha}=([0-9a-f]{40})$`, 'm'))?.[1] ?? null;
      const build = output.match(new RegExp(`^${OUTPUTS.build}=(yes|no)$`, 'm'))?.[1] ?? '';
      return { code, build, sha, text: out.join(' ') };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  /** The real guard after the build, on the commit built, with a git that answers from the model (main fetched first). */
  async guard(run) {
    const index = (x) => this.history.findIndex((c) => c.sha === x);
    let fetched = false;
    const git = (args) => {
      const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
      if (args[0] === 'ls-remote' && args[1] === '--get-url') return ok(`${args[2]}\n`);
      if (args[0] === 'fetch') { fetched = true; return ok(); }
      if (fetched && args[0] === 'merge-base') return { status: index(args[2]) >= 0 && index(args[2]) <= index(args[3]) ? 0 : 1, stdout: '', stderr: '' };
      if (fetched && args[0] === 'rev-list') {
        const [from, to] = args[1].split('..').map(index);
        return ok(this.history.slice(from + 1, to + 1).map((c) => `${c.sha}\n`).reverse().join(''));
      }
      if (fetched && args[0] === 'diff-tree') { // <id>^1 <id>, or two commits of main
        const to = index(args.at(-1));
        const from = args.at(-2).endsWith('^1') ? to - 1 : index(args.at(-2));
        return ok(this.history.slice(from + 1, to + 1).flatMap((c) => c.files).map((f) => `${f}\0`).join(''));
      }
      return { status: 1, stdout: '', stderr: `unexpected git ${args.join(' ')}` };
    };
    const out = [];
    const code = await guard([run.build], { env: this.jobEnv(run, ''), cwd: '/checkout', git, fetch: this.fetch, sleep: async () => {}, out: (s) => out.push(s), err: (s) => out.push(s) });
    return { code, text: out.join(' ') };
  }
  async step(run) {
    const t = this.now - run.started;
    if (run.workflow === 'ci') {
      if (t >= CI_MIN) { run.status = 'done'; run.updated = this.now; }
      return;
    }
    if (this.config.plan && t === PLAN_MIN && !run.planned) {
      run.planned = true;
      const r = await this.plan(run);
      if (r.code !== 0) { run.status = 'red'; run.updated = this.now; this.log(`run ${run.index} (${run.sha.slice(-3)}) RED in the step plan: ${r.text}`); return; }
      if (r.build === 'no') { run.status = 'skipped'; run.updated = this.now; this.log(`run ${run.index} (${run.sha.slice(-3)}) builds nothing: ${this.live === this.head ? `gh-pages shows ${this.live.slice(-3)}, the newest main` : 'its steps are old, the run of the newer site.yml follows'}`); return; }
      assert.equal(r.sha, this.head, 'the step plan builds the newest main');
      assert.equal(run.checkedOut ?? run.sha, r.sha, 'checked out when it is not the run\'s own commit');
      run.build = r.sha;
      this.log(`run ${run.index} (${run.sha.slice(-3)}) builds ${run.build.slice(-3)}${run.build === run.sha ? '' : ' (the newest main, not its own commit)'}`);
    }
    if (t === (this.config.plan ? PLAN_MIN : 0) + BUILD_MIN) {
      const r = await this.guard(run);
      if (r.code === 0) {
        run.status = 'published';
        this.live = run.build;
        this.log(`run ${run.index} (${run.sha.slice(-3)}) LIVE: ${run.build.slice(-3)}`);
      } else {
        run.status = 'red';
        this.log(`run ${run.index} (${run.sha.slice(-3)}) RED after the build of ${run.build.slice(-3)}: main is ${this.head.slice(-3)} (a newer site merged during the build; its run follows)`);
      }
      run.updated = this.now;
    }
  }
  async tick() {
    for (const r of this.runs.filter((x) => x.status === 'running')) await this.step(r);
    this.dispatch();
    this.now += 1;
  }
  count(status, workflow = 'site') { return this.runs.filter((r) => r.workflow === workflow && r.status === status).length; }
}

/**
 * A day on the queue: `pushes` [minute, commit], `ciAt` the minutes a pull-request check is queued, `until` the last
 * minute. Returns the model and, per push, the minute its commit (or a newer one) went live, or null.
 */
async function play(config, { slots, start, pushes, ciAt, until, backlog = 0 }) {
  const f = new Forgejo({ slots, config, live: sha(0x900) });
  f.now = start;
  for (let i = 0; i < backlog; i += 1) f.ci(`backlog-${i}`);
  const liveAt = new Map();
  const byMinute = new Map(pushes.map(([m, c]) => [m, c]));
  const ciSet = new Set(ciAt);
  while (f.now <= until) {
    if (byMinute.has(f.now)) f.push(byMinute.get(f.now));
    if (ciSet.has(f.now)) f.ci(`pr-${hhmm(f.now)}`);
    const before = f.live;
    await f.tick();
    if (f.live !== before) {
      const liveIndex = f.history.findIndex((c) => c.sha === f.live);
      for (const [m, c] of pushes) {
        if (!liveAt.has(m) && f.history.findIndex((x) => x.sha === c.sha) <= liveIndex) liveAt.set(m, f.now - 1);
      }
    }
  }
  return { f, liveAt };
}

const SITE = (n) => ({ sha: sha(n), files: ['scripts/x.mjs', 'docs/x.md'] });
const API = (n) => ({ sha: sha(n), files: ['services/api/index.mjs'] });

/** The morning of 23 Dec 2026: the six merges, and the pull-request checks around them (run list of the Git server). */
const MORNING = {
  slots: 3,
  start: at(8, 0),
  backlog: 4,
  pushes: [[at(8, 31), SITE(0xa01)], [at(8, 40), SITE(0xa02)], [at(8, 51), SITE(0xa03)], [at(9, 12), SITE(0xa04)], [at(9, 31), SITE(0xa05)], [at(9, 33), SITE(0xa06)]],
  ciAt: [at(8, 8), at(8, 10), at(8, 21), at(8, 30), at(8, 31), at(8, 39), at(8, 48), at(8, 49), at(9, 1), at(9, 12), at(9, 22), at(9, 28), at(9, 40), at(9, 55), at(10, 13)],
  until: at(11, 30),
};

test('the model keeps to Forgejo 15: oldest job first; a run held by its group keeps its place and goes before a check queued after it', async () => {
  const f = new Forgejo({ slots: 1, config: { group: 'site', queueBehind: true, plan: true, checkoutMain: true }, live: sha(0x900) });
  f.ci('first');
  await f.tick();                  // 00:00 the check starts
  f.push(SITE(0xa01));             // 00:01 site run 2 queued behind it
  f.push(API(0xa02));              // no run: API code
  f.push(SITE(0xa03));             // site run 3 queued, held by run 2
  f.ci('later');                   // a check queued after both site runs
  while (f.now < CI_MIN + 1) await f.tick();
  assert.deepEqual(f.runs.filter((r) => r.status === 'running').map((r) => r.index), [2], 'site run 2 goes first: oldest waiting');
  while (f.runs[1].status === 'running') await f.tick();
  assert.equal(f.runs[1].status, 'published', 'run 2 (a01) builds a03, the newest main, and it goes live');
  assert.equal(f.runs[1].build, sha(0xa03));
  assert.equal(f.live, sha(0xa03));
  assert.deepEqual(f.runs.filter((r) => r.status === 'running').map((r) => r.index), [3], 'run 3 next, before the later check: it kept its place');
  while (f.runs[2].status === 'running') await f.tick();
  assert.equal(f.runs[2].status, 'skipped', 'run 3 (a03): gh-pages shows a03 already, nothing to build');
  assert.equal(f.live, sha(0xa03));
  assert.equal(f.count('cancelled'), 0);
  assert.deepEqual(f.runs.filter((r) => r.status === 'running').map((r) => r.name), ['later'], 'then the later check');
  // Without the block the same pushes cancel: run 2 is cancelled by run 3's push while waiting.
  const g = new Forgejo({ slots: 1, config: OLD_CONFIG, live: sha(0x900) });
  g.ci('first');
  await g.tick();
  g.push(SITE(0xa01));
  g.push(SITE(0xa03));
  assert.equal(g.runs[1].status, 'cancelled');
  assert.equal(g.runs[2].status, 'waiting');
});

test('the morning of 23 Dec 2026 as it was (no concurrency block, no check before the build): every site run but the last is cancelled, nothing goes live during the merges', async () => {
  const { f, liveAt } = await play(OLD_CONFIG, MORNING);
  const text = f.events.join('\n');
  assert.ok(f.count('cancelled') >= 5, `at least five site runs cancelled:\n${text}`);
  for (const [m] of MORNING.pushes.slice(0, -1)) assert.equal(liveAt.get(m) == null || liveAt.get(m) > at(9, 33), true, `${hhmm(m)}: not live before the merges end:\n${text}`);
  assert.equal(f.live === sha(0x900) || f.live === sha(0xa06), true, 'the site is the old one, or the last merge once the queue let it through');
  console.log(`# old site.yml: live at the end ${f.live.slice(-3)}; cancelled ${f.count('cancelled')}; published ${f.count('published')}`);
});

test('the morning of 23 Dec 2026 with site.yml as it is now: no run cancelled, the site moves forward during the merges, the last merge is live soon after', async () => {
  assert.deepEqual(NEW_CONFIG, { group: 'site', queueBehind: true, plan: true, checkoutMain: true }, 'site.yml: concurrency group, cancel-in-progress false, step plan, checkout of main by name');
  const { f, liveAt } = await play(NEW_CONFIG, MORNING);
  const text = f.events.join('\n');
  console.log(`# new site.yml: live at the end ${f.live.slice(-3)}; published ${f.count('published')}; skipped ${f.count('skipped')}; red ${f.count('red')}; cancelled ${f.count('cancelled')}\n${text}`);
  assert.equal(f.count('cancelled'), 0, text);
  assert.equal(f.live, sha(0xa06), `the last merge is live:\n${text}`);
  const last = liveAt.get(at(9, 33));
  assert.ok(last != null && last <= at(10, 30), `the last merge (09:33) live by 10:30, was ${last == null ? 'never' : hhmm(last)}:\n${text}`);
  // Progress during the burst: a commit merged at 08:31 or later is live before the last merge of 09:33.
  const first = liveAt.get(at(8, 31));
  assert.ok(first != null && first < at(9, 33), `7d06407 (08:31) or a newer site live before 09:33, was ${first == null ? 'never' : hhmm(first)}:\n${text}`);
  // Every merge is live in the end (itself or a newer one), and every run ended as published, skipped (superseded) or,
  // when the next merge landed during its build, refused after the build: the rule "never an older site over a newer
  // one" is kept.
  for (const [m] of MORNING.pushes) assert.ok(liveAt.has(m), `${hhmm(m)} live in the end:\n${text}`);
  assert.deepEqual(f.runs.filter((r) => r.workflow === 'site' && !['published', 'skipped', 'red'].includes(r.status)), [], text);
  assert.ok(f.count('published') >= 2, `more than one publish:\n${text}`);
});

test('a merge that changes site.yml while an older run waits: the older run builds nothing, the new steps build the newest main', async () => {
  const f = new Forgejo({ slots: 1, config: NEW_CONFIG, live: sha(0x900) });
  f.ci('first');
  await f.tick();
  f.push(SITE(0xa01));
  f.push({ sha: sha(0xa02), files: ['.forgejo/workflows/site.yml'] });
  f.push(SITE(0xa03));
  while (f.runs.some((r) => ['waiting', 'running'].includes(r.status))) await f.tick();
  const text = f.events.join('\n');
  assert.deepEqual(f.runs.filter((r) => r.workflow === 'site').map((r) => [r.sha, r.status, r.build]), [
    [sha(0xa01), 'skipped', sha(0xa01)], [sha(0xa02), 'published', sha(0xa03)], [sha(0xa03), 'skipped', sha(0xa03)],
  ], text);
  assert.equal(f.live, sha(0xa03), text);
});

test('a merge lands while the site run builds: API code only (site run 318, 24 Dec 2026): the run publishes what it built; a file of the site: red, and the run of that merge publishes', async () => {
  const f = new Forgejo({ slots: 1, config: NEW_CONFIG, live: sha(0x900) });
  const building = async (n) => { for (let i = 0; i < n; i += 1) await f.tick(); };
  f.push(SITE(0xa01));
  await building(5);
  assert.equal(f.runs[0].status, 'running');
  f.push(API(0xa02));
  await building(BUILD_MIN);
  assert.equal(f.runs[0].status, 'published', f.events.join('\n'));
  assert.equal(f.live, sha(0xa01));
  f.push(SITE(0xa03));
  await building(5);
  assert.equal(f.runs[1].status, 'running');
  f.push(API(0xa04));
  f.push(SITE(0xa05));
  while (f.runs.some((r) => ['waiting', 'running'].includes(r.status))) await f.tick();
  assert.deepEqual(f.runs.map((r) => [r.build, r.status]), [[sha(0xa01), 'published'], [sha(0xa03), 'red'], [sha(0xa05), 'published']], f.events.join('\n'));
  assert.equal(f.live, sha(0xa05));
});

test('a day of merges every 30 minutes on a queue that never drains: as it was, nothing ever goes live; as it is now, the site keeps up', async () => {
  const pushes = [];
  for (let m = at(9, 0); m <= at(15, 0); m += 30) pushes.push([m, SITE(0xb00 + pushes.length)]);
  const ciAt = [];
  for (let m = at(8, 0); m <= at(16, 0); m += 7) ciAt.push(m); // 25-minute checks every 7 minutes on 3 slots: the queue grows
  const day = { slots: 3, start: at(8, 0), backlog: 8, pushes, ciAt, until: at(17, 0) };
  const old = await play(OLD_CONFIG, day);
  assert.equal(old.f.live, sha(0x900), `old: never live:\n${old.f.events.join('\n')}`);
  assert.equal(old.f.count('cancelled'), pushes.length - 1, 'old: every site run but the last cancelled');
  assert.ok(old.f.runs.filter((r) => r.workflow === 'site').every((r) => r.started == null || r.status === 'cancelled' || r.status === 'running' || r.status === 'waiting'), 'old: no site run ever finished');
  const now = await play(NEW_CONFIG, day);
  const text = now.f.events.join('\n');
  console.log(`# day: new site.yml live at the end ${now.f.live.slice(-3)} of ${sha(0xb00 + pushes.length - 1).slice(-3)}; published ${now.f.count('published')}; skipped ${now.f.count('skipped')}; red ${now.f.count('red')}`);
  assert.equal(now.f.count('cancelled'), 0);
  assert.ok(now.f.count('published') >= 4, `the site goes live again and again:\n${text}`);
  assert.equal(now.f.live, pushes.at(-1)[1].sha, `the last merge of the day is live at the end:\n${text}`);
  for (const [m] of pushes) {
    const live = now.liveAt.get(m);
    assert.ok(live != null && live - m <= 150, `${hhmm(m)}: live (itself or newer) within 2.5 hours on a queue where a check waits over an hour, was ${live == null ? 'never' : hhmm(live)}:\n${text}`);
  }
  // The rule "never an older site over a newer one" is kept: a run whose build was overtaken by a merge of the site
  // during its 12 minutes is red after the build (the guard), publishes nothing, and a newer commit is live at the end.
  const lastIndex = now.f.history.length - 1;
  for (const r of now.f.runs.filter((x) => x.workflow === 'site' && x.status === 'red')) {
    assert.ok(now.f.history.findIndex((c) => c.sha === r.build) < lastIndex, 'a red run built a commit that main had left behind');
    assert.notEqual(now.f.live, r.build);
  }
  // Each run of the group that got a runner either built the newest main of that minute or found it live already; the
  // last ones are still waiting at 17:00 (a queue that never drains), none was cancelled.
  for (const r of now.f.runs.filter((x) => x.workflow === 'site' && x.started != null)) assert.ok(['published', 'skipped', 'red'].includes(r.status), `${r.index}: ${r.status}`);
});
