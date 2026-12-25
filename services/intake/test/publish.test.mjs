// The git side. These tests drive REAL git repositories in a temp dir — the bug they exist
// for (finding 1) was invisible to a mock: `git rebase` refuses to run when the working
// tree is dirty, and build.mjs dirties it by rewriting the tracked src/data/listings.json.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  ALLOWED_PATHS, assertCleanTree, deletedSince, gitCommitPush, gitPull, gitStatus, pushLeftover, resetTree, run,
} from '../lib/publish.mjs';

const git = (cwd, ...args) => execFileSync('git', args, {
  cwd,
  encoding: 'utf8',
  env: {
    ...process.env,
    GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@e', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@e',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
  },
}).trim();

let root;
let origin;
let clone;

const write = (repo, rel, body) => {
  const file = path.join(repo, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  return file;
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-publish-'));
  origin = path.join(root, 'origin.git');
  clone = path.join(root, 'clone');
  git(root, 'init', '--bare', '-b', 'main', origin);
  git(root, 'clone', origin, clone);
  git(clone, 'config', 'user.email', 't@e');
  git(clone, 'config', 'user.name', 'T');
  write(clone, 'src/data/listings.json', '[]\n');
  write(clone, 'scripts/curate/inbox/_index.json', '{"nextSeq":1,"listings":{}}\n');
  write(clone, 'README.md', 'site\n');
  git(clone, 'add', '-A');
  git(clone, 'commit', '-m', 'init');
  git(clone, 'push', 'origin', 'main');
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('assertCleanTree — the clone must be pristine before a job starts', () => {
  it('passes straight through on a clean tree', async () => {
    assert.deepEqual(await assertCleanTree(clone), { clean: true, recovered: false });
  });

  it('recovers a tree a crashed job left dirty', async () => {
    write(clone, 'src/data/listings.json', '[{"dirty":true}]\n');            // tracked, modified
    write(clone, 'public/listings/villa/01.jpg', 'x');                        // untracked leftover
    write(clone, 'scripts/curate/inbox/villa.json', '{}');                    // untracked leftover
    const res = await assertCleanTree(clone);
    assert.equal(res.recovered, true);
    assert.equal(await gitStatus(clone), '');
    assert.equal(fs.existsSync(path.join(clone, 'public/listings/villa')), false);
    assert.equal(fs.readFileSync(path.join(clone, 'src/data/listings.json'), 'utf8'), '[]\n');
  });

  it('refuses to continue when the dirt is not the intake\'s to clean', async () => {
    write(clone, 'somebody-elses-work.txt', 'do not delete me');
    await assert.rejects(() => assertCleanTree(clone), /uncommitted path/);
    assert.equal(fs.existsSync(path.join(clone, 'somebody-elses-work.txt')), true);
  });

  it('never discards a TRACKED file outside its own paths', async () => {
    write(clone, 'README.md', 'someone was editing this');
    await assert.rejects(() => assertCleanTree(clone), /uncommitted path/);
    assert.equal(fs.readFileSync(path.join(clone, 'README.md'), 'utf8'), 'someone was editing this');
  });
});

describe('publish ordering — pull BEFORE anything is written', () => {
  it('git rebase fails once build.mjs has rewritten listings.json (the bug)', async () => {
    write(clone, 'src/data/listings.json', '[{"rebuilt":true}]\n');
    await assert.rejects(() => gitPull(clone, { remote: 'origin', branch: 'main' }), /git rebase failed/);
  });

  it('succeeds in the fixed order: clean, pull, then write', async () => {
    // someone else pushed in the meantime
    const other = path.join(root, 'other');
    git(root, 'clone', origin, other);
    git(other, 'config', 'user.email', 'o@e');
    git(other, 'config', 'user.name', 'O');
    write(other, 'src/data/listings.json', '[{"theirs":true}]\n');
    git(other, 'add', '-A');
    git(other, 'commit', '-m', 'theirs');
    git(other, 'push', 'origin', 'main');

    await assertCleanTree(clone);
    await gitPull(clone, { remote: 'origin', branch: 'main' });
    assert.match(fs.readFileSync(path.join(clone, 'src/data/listings.json'), 'utf8'), /theirs/);
    write(clone, 'public/listings/villa/01.jpg', 'x');
    write(clone, 'scripts/curate/inbox/villa.json', '{"id":"BONA-W001"}');
    const res = await gitCommitPush(clone, 'intake: villa (BONA-W001)', { remote: 'origin', branch: 'main', paths: ['public/listings/villa', 'scripts/curate/inbox', 'src/data/listings.json'] });
    assert.equal(res.pushed, true);
    assert.equal(await gitStatus(clone), '');
  });
});

describe('gitCommitPush — an explicit allowlist, never `git add -A`', () => {
  it('stages only the allowlisted paths and leaves everything else alone', async () => {
    write(clone, 'public/listings/villa/01.jpg', 'x');
    write(clone, 'scripts/curate/inbox/villa.json', '{"id":"BONA-W001"}');
    write(clone, 'src/data/listings.json', '[{"villa":true}]\n');
    write(clone, 'notes-from-another-agent.md', 'work in progress');   // must NOT be committed
    write(clone, 'services/api/index.mjs', 'another agent\'s file');   // must NOT be committed

    const res = await gitCommitPush(clone, 'intake: villa (BONA-W001)', {
      remote: 'origin', branch: 'main',
      paths: ['public/listings/villa', 'scripts/curate/inbox', 'src/data/listings.json'],
    });
    assert.equal(res.committed, true);
    assert.deepEqual(res.staged.sort(), ['public/listings/villa/01.jpg', 'scripts/curate/inbox/villa.json', 'src/data/listings.json']);
    const committed = git(clone, 'show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean);
    assert.ok(!committed.some((f) => /another-agent|services\/api/.test(f)), `stray files were committed: ${committed}`);
    assert.match(await gitStatus(clone), /notes-from-another-agent\.md/, 'the other agent\'s file is still there, untracked');
  });

  it('is a no-op when nothing in the allowlist changed', async () => {
    write(clone, 'untouched-by-intake.txt', 'hello');
    const res = await gitCommitPush(clone, 'intake: nothing', { remote: 'origin', branch: 'main' });
    assert.deepEqual(res, { committed: false, pushed: false, sha: null, staged: [] });
  });

  it('refuses a path outside the allowlist', async () => {
    await assert.rejects(
      () => gitCommitPush(clone, 'intake: sneaky', { remote: 'origin', branch: 'main', paths: ['.github/workflows'] }),
      /outside the intake allowlist/,
    );
  });

  it('the allowlist is exactly the four places the intake writes', () => {
    assert.deepEqual(ALLOWED_PATHS, ['public/listings', 'scripts/curate/inbox', 'scripts/curate/licences.json', 'src/data/listings.json']);
  });

  // A curated listing (BONA-###) has no inbox JSON, so `licence BONA-015 …` writes the one
  // tracked file outside scripts/curate/inbox that the intake is allowed to touch. If it were
  // not on the allowlist gitCommitPush would refuse the commit and the edit would roll back.
  it('commits a curated listing\'s REGA numbers from scripts/curate/licences.json', async () => {
    write(clone, 'scripts/curate/licences.json', '{"BONA-015":{"adNumber":"7200012345","adExpiry":"2027-03-01","wafiNumber":null,"escrowAccount":null}}\n');
    const res = await gitCommitPush(clone, 'intake: licence (BONA-015)', {
      remote: 'origin', branch: 'main', paths: ['scripts/curate/licences.json', 'src/data/listings.json'],
    });
    assert.equal(res.committed, true);
    assert.deepEqual(res.staged, ['scripts/curate/licences.json']);
  });
});

describe('gitCommitPush — a push that fails leaves no unpublished commit behind (Codex r1 #7)', () => {
  /** The remote refuses every push (a pre-receive hook) until `open()`. */
  const reject = () => {
    const hooks = path.join(origin, 'hooks');
    fs.mkdirSync(hooks, { recursive: true });
    git(origin, 'config', 'core.hooksPath', hooks);
    const hook = path.join(hooks, 'pre-receive');
    fs.writeFileSync(hook, '#!/bin/sh\necho "refused by the test hook" >&2\nexit 1\n');
    fs.chmodSync(hook, 0o755);
    return { open: () => fs.rmSync(hook) };
  };
  const inProgress = () => ['rebase-merge', 'rebase-apply'].some((d) => fs.existsSync(path.join(clone, '.git', d)));

  it('a push the remote still refuses after the retry undoes the job\'s own commit; the next job does not push it', async () => {
    const base = git(clone, 'rev-parse', 'HEAD');
    const remote = reject();
    write(clone, 'public/listings/first/01.jpg', 'first');
    await assert.rejects(
      () => gitCommitPush(clone, 'intake: first (BONA-W001)', { remote: 'origin', branch: 'main', paths: ['public/listings/first'] }),
      /git push failed/,
    );
    assert.equal(git(clone, 'rev-parse', 'HEAD'), base, 'the unpublished commit is gone from HEAD');
    assert.equal(await resetTree(clone, { dirs: ['public/listings/first'] }), true, 'the caller\'s rollback leaves the clone clean');
    assert.equal(fs.existsSync(path.join(clone, 'public/listings/first')), false);

    // The next job, the remote open again: only ITS change reaches the remote.
    remote.open();
    write(clone, 'public/listings/second/01.jpg', 'second');
    const res = await gitCommitPush(clone, 'intake: second (BONA-W002)', { remote: 'origin', branch: 'main', paths: ['public/listings/second'] });
    assert.equal(res.pushed, true);
    assert.doesNotMatch(git(origin, 'log', '--format=%s', 'main'), /first/);
    const files = git(origin, 'ls-tree', '-r', '--name-only', 'main');
    assert.match(files, /public\/listings\/second\/01\.jpg/);
    assert.doesNotMatch(files, /public\/listings\/first/);
  });

  it('a retry whose rebase conflicts aborts the rebase and undoes the commit — the clone can pull again', async () => {
    const base = git(clone, 'rev-parse', 'HEAD');
    // Someone else pushed a different listings.json in the meantime.
    const other = path.join(root, 'other');
    git(root, 'clone', origin, other);
    write(other, 'src/data/listings.json', '[{"theirs":true}]\n');
    git(other, 'add', '-A');
    git(other, 'commit', '-m', 'theirs');
    git(other, 'push', 'origin', 'main');

    write(clone, 'src/data/listings.json', '[{"ours":true}]\n');
    write(clone, 'public/listings/villa/01.jpg', 'x');
    await assert.rejects(
      () => gitCommitPush(clone, 'intake: villa (BONA-W001)', { remote: 'origin', branch: 'main', paths: ['public/listings/villa', 'src/data/listings.json'] }),
      /git rebase failed/,
    );
    assert.equal(inProgress(), false, 'no rebase left in progress');
    assert.equal(git(clone, 'rev-parse', 'HEAD'), base, 'the job\'s own commit is undone');
    assert.equal(await resetTree(clone, { dirs: ['public/listings/villa'] }), true);
    await gitPull(clone, { remote: 'origin', branch: 'main' });
    assert.equal(git(clone, 'rev-parse', 'HEAD'), git(origin, 'rev-parse', 'main'));
  });
});

describe('pushLeftover — a process killed in `git push` leaves its commit in the clone (bona.u14.cor.1)', () => {
  const at = { remote: 'origin', branch: 'main' };
  const remoteFiles = () => git(origin, 'ls-tree', '-r', '--name-only', 'main').split('\n');

  const BY_INTAKE = ['--author', 'Bona intake <intake@bona.azoz.uk>'];

  it('nothing left over: nothing is pushed', async () => {
    await gitPull(clone, at);
    assert.deepEqual(await pushLeftover(clone, at), { pushed: 0, held: 0 });
  });

  it('the commit goes out, also after the remote moved on', async () => {
    git(clone, 'rm', '-q', 'scripts/curate/inbox/_index.json');
    git(clone, 'commit', ...BY_INTAKE, '-m', 'intake: remove (BONA-W001)'); // and the process dies before the push
    const other = path.join(root, 'other');
    git(root, 'clone', origin, other);
    write(other, 'README.md', 'site, edited\n');
    git(other, 'commit', '-am', 'someone else');
    git(other, 'push', 'origin', 'main');

    await gitPull(clone, at);
    assert.ok(remoteFiles().includes('scripts/curate/inbox/_index.json'), 'gone in the clone only');
    assert.deepEqual(await pushLeftover(clone, at), { pushed: 1, held: 0 });
    assert.ok(!remoteFiles().includes('scripts/curate/inbox/_index.json'));
    assert.equal(git(clone, 'rev-parse', 'HEAD'), git(origin, 'rev-parse', 'main'));
    await gitPull(clone, at);
    assert.deepEqual(await pushLeftover(clone, at), { pushed: 0, held: 0 }, 'once');
  });

  it('the remote does not take it: an error, so no job starts on a clone that differs from the site', async () => {
    git(clone, 'commit', ...BY_INTAKE, '--allow-empty', '-m', 'intake: x');
    git(clone, 'remote', 'set-url', '--push', 'origin', path.join(root, 'nowhere.git'));
    await assert.rejects(() => pushLeftover(clone, at), /git push failed/);
  });

  it('a commit made by hand in the clone is not sent out: neither alone, nor under one of the intake', async () => {
    const before = git(origin, 'rev-parse', 'main');
    write(clone, 'src/data/listings.json', '[{"byHand":true}]\n');
    git(clone, 'commit', '-am', 'tried something');
    assert.deepEqual(await pushLeftover(clone, at), { pushed: 0, held: 1 });
    git(clone, 'rm', '-q', 'scripts/curate/inbox/_index.json');
    git(clone, 'commit', ...BY_INTAKE, '-m', 'intake: remove (BONA-W001)');
    assert.deepEqual(await pushLeftover(clone, at), { pushed: 0, held: 2 });
    assert.equal(git(origin, 'rev-parse', 'main'), before, 'the remote is as it was');
  });

  it('a commit in the intake\'s name on a path outside its allowlist is not sent out', async () => {
    const before = git(origin, 'rev-parse', 'main');
    write(clone, 'README.md', 'changed\n');
    git(clone, 'commit', ...BY_INTAKE, '-am', 'intake: readme');
    assert.deepEqual(await pushLeftover(clone, at), { pushed: 0, held: 1 });
    assert.equal(git(origin, 'rev-parse', 'main'), before);
  });
});

describe('deletedSince — was a cut `remove` done, and then undone by hand? (CL6)', () => {
  const T = 1766600000;
  /** git with the commit made at T + s. */
  const at = (s, ...args) => {
    process.env.GIT_COMMITTER_DATE = `${T + s} +0000`;
    try { return git(clone, ...args); } finally { delete process.env.GIT_COMMITTER_DATE; }
  };

  it('finds the removal under a revert that came in by a merge, and not one from before', async () => {
    const file = write(clone, 'scripts/curate/inbox/a.json', '{"id":"BONA-W990"}\n');
    git(clone, 'add', '-A');
    at(0, 'commit', '-m', 'intake: A (BONA-W990)');
    assert.equal(await deletedSince(clone, file, (T - 100) * 1000), false, 'never removed');
    git(clone, 'rm', '-q', file);
    at(100, 'commit', '-m', 'intake: remove A (BONA-W990)');
    git(clone, 'checkout', '-q', '-b', 'by-hand');
    at(200, 'revert', '--no-edit', 'HEAD');
    git(clone, 'checkout', '-q', 'main');
    write(clone, 'other.txt', 'x');
    git(clone, 'add', '-A');
    at(250, 'commit', '-m', 'something else');
    at(300, 'merge', '--no-edit', 'by-hand');
    assert.ok(fs.existsSync(file), 'it is back');
    assert.equal(await deletedSince(clone, file, (T + 100) * 1000 + 700), true, 'a commit has whole seconds only');
    assert.equal(await deletedSince(clone, file, (T + 101) * 1000), false, 'an older removal is not the cut one');
  });

  it('a git that does not answer is an error, not "no"', async () => {
    await assert.rejects(() => deletedSince(root, path.join(root, 'a.json'), 0), /git log failed/);
  });
});

describe('gitCommitPush — a retry whose rebase drops the job\'s commit (r2 #7)', () => {
  it('the remote already has the same patch and every push fails: the change is on the remote — nothing is reset', async () => {
    // Someone else already pushed exactly this change.
    const other = path.join(root, 'other');
    git(root, 'clone', origin, other);
    write(other, 'public/listings/first/01.jpg', 'first');
    git(other, 'add', '-A');
    git(other, 'commit', '-m', 'the same change, pushed first');
    git(other, 'push', 'origin', 'main');
    const upstream = git(origin, 'rev-parse', 'main');
    // Fetching works, pushing does not (a transport error on every push).
    git(clone, 'remote', 'set-url', '--push', 'origin', path.join(root, 'nowhere.git'));
    write(clone, 'public/listings/first/01.jpg', 'first');
    const res = await gitCommitPush(clone, 'intake: first (BONA-W001)', { remote: 'origin', branch: 'main', paths: ['public/listings/first'] });
    assert.equal(res.pushed, true, 'the change is on the remote');
    assert.equal(res.upstream, true);
    assert.equal(git(clone, 'rev-parse', 'HEAD'), upstream, 'HEAD is the upstream commit — not reset off it');
    assert.equal(git(clone, 'rev-parse', 'origin/main'), upstream);
    assert.equal(await gitStatus(clone), '');
  });
});

describe('gitCommitPush — the remote applied the same change and reverted it (r3 #8)', () => {
  it('the retry rebase drops the job\'s commit, but the remote no longer has its content: not published, nothing reset', async () => {
    const other = path.join(root, 'other');
    git(root, 'clone', origin, other);
    write(other, 'public/listings/first/01.jpg', 'first');
    git(other, 'add', '-A');
    git(other, 'commit', '-m', 'the same change');
    git(other, 'revert', '--no-edit', 'HEAD');
    git(other, 'push', 'origin', 'main');
    const upstream = git(origin, 'rev-parse', 'main');
    write(clone, 'public/listings/first/01.jpg', 'first');
    await assert.rejects(
      () => gitCommitPush(clone, 'intake: first (BONA-W001)', { remote: 'origin', branch: 'main', paths: ['public/listings/first'] }),
      /not published/,
    );
    assert.equal(git(origin, 'rev-parse', 'main'), upstream, 'the remote is untouched');
    assert.equal(git(clone, 'rev-parse', 'HEAD'), upstream, 'the local branch keeps the upstream commits — nothing reset off them');
    assert.equal(await resetTree(clone, { dirs: ['public/listings/first'] }), true);
  });
});

describe('resetTree — a failed job leaves the clone clean for the next one', () => {
  it('deletes the new listing and restores every tracked file', async () => {
    write(clone, 'public/listings/villa/01.jpg', 'x');
    write(clone, 'public/listings/villa/01-thumb.webp', 'x');
    write(clone, 'scripts/curate/inbox/villa.json', '{"id":"BONA-W001"}');
    write(clone, 'src/data/listings.json', '[{"half-written":true}]\n');

    const clean = await resetTree(clone, { dirs: ['public/listings/villa'] });
    assert.equal(clean, true);
    assert.equal(await gitStatus(clone), '');
    assert.equal(fs.existsSync(path.join(clone, 'public/listings/villa')), false);
    assert.equal(fs.existsSync(path.join(clone, 'scripts/curate/inbox/villa.json')), false);
    assert.equal(fs.readFileSync(path.join(clone, 'src/data/listings.json'), 'utf8'), '[]\n');
  });

  it('leaves another agent\'s edits alone', async () => {
    write(clone, 'README.md', 'someone else was here');
    write(clone, 'src/data/listings.json', '[{"half-written":true}]\n');
    await resetTree(clone);
    assert.equal(fs.readFileSync(path.join(clone, 'README.md'), 'utf8'), 'someone else was here');
    assert.equal(fs.readFileSync(path.join(clone, 'src/data/listings.json'), 'utf8'), '[]\n');
    git(clone, 'checkout', '--', 'README.md');
  });

  it('will not delete outside the repo', async () => {
    const outside = path.join(root, 'keepme');
    fs.mkdirSync(outside);
    await resetTree(clone, { dirs: ['../keepme'] });
    assert.equal(fs.existsSync(outside), true);
  });

  it('leaves the clone able to pull again', async () => {
    write(clone, 'src/data/listings.json', '[{"dirty":true}]\n');
    await resetTree(clone);
    await gitPull(clone, { remote: 'origin', branch: 'main' });   // would throw if still dirty
  });
});

// Call-site guard for finding 1: the modules can be correct and the daemon still wrong if
// it pulls in the middle. These assert the ORDER the two entry points actually use.
describe('the entry points pull before they write, and never after', () => {
  const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

  for (const file of ['index.mjs', 'run-once.mjs']) {
    it(`${file} pulls before processPdf and not again afterwards`, () => {
      const src = read(file);
      const pull = src.indexOf(file === 'index.mjs' ? 'await prepareRepo()' : 'await gitPull(cfg.repo');
      const process_ = src.indexOf('processPdf({');
      const push = src.indexOf('gitCommitPush(cfg.repo');
      assert.ok(pull > 0 && process_ > 0 && push > 0, 'all three steps must be present');
      assert.ok(pull < process_, 'the pull must come BEFORE the pipeline writes anything');
      assert.ok(process_ < push, 'the push must come after');
      const between = src.slice(process_, push);
      assert.ok(!/gitPull\(/.test(between), 'nothing may pull between writing and committing');
      assert.ok(!/\brebuild\(cfg\.repo\)/.test(between), 'the rebuild belongs inside processPdf, before the commit');
    });

    it(`${file} stages an explicit path list, never the default`, () => {
      const src = read(file);
      for (const m of src.matchAll(/gitCommitPush\([\s\S]{0,400?}?\)/g)) {
        assert.match(m[0], /paths:/, `gitCommitPush without an explicit allowlist: ${m[0].slice(0, 80)}`);
      }
    });
  }

  it('index.mjs holds the lock across the whole repo phase', () => {
    const src = read('index.mjs');
    const lock = src.indexOf('withLock(cfg.lockPath, async () => {');
    assert.ok(lock > 0);
    const body = src.slice(lock, src.indexOf('label: `pdf ', lock));
    assert.match(body, /prepareRepo\(\)/);
    assert.match(body, /processPdf\(/);
    assert.match(body, /gitCommitPush\(/);
  });

  // A crash between the push and the job being closed used to publish the brochure twice:
  // the job replayed, `replayPendingJobs()` set `retryPath` because the PDF was still on
  // disk, and `retryPath` turned the sha256 guard off. state.mjs can be right and the daemon
  // still wrong, so these assert the call sites.
  it('index.mjs asks the duplicate guard on every pass, replay included', () => {
    const src = read('index.mjs');
    const guard = src.indexOf('state.duplicateGuard(');
    const process_ = src.indexOf('processPdf({');
    assert.ok(guard > 0, 'the sha256 guard must be called');
    assert.ok(guard < process_, 'and before the pipeline writes anything');
    assert.match(
      src.slice(guard, process_),
      /state\.duplicateGuard\(\{ sha, messageId, dryRun: caption\.dryRun \}\);\s*\n\s*if \(duplicate\) \{/,
      'the answer must be acted on unconditionally — no replay may switch it off',
    );
    assert.ok(!/!retryPath\s*\)/.test(src.slice(guard, process_)), 'retryPath must not gate the guard');
  });

  it('index.mjs records the publish inside the lock, after the push and before any reply', () => {
    const src = read('index.mjs');
    const lock = src.indexOf('withLock(cfg.lockPath, async () => {');
    const endOfLock = src.indexOf('label: `pdf ', lock);
    const body = src.slice(lock, endOfLock);
    const push = body.indexOf('gitCommitPush(');
    const record = body.indexOf('state.completePublish(');
    assert.ok(record > 0, 'the sha and the job must be written together');
    assert.ok(push > 0 && push < record, 'only once the commit is on the remote');
    assert.ok(!/reply\(/.test(body), 'nothing may be said to the group before the state is durable');
    assert.ok(!/state\.recordPublished\(/.test(src), 'the two-write version left a replayable window');
    assert.ok(!/state\.finishJob\(messageId, 'done'\)/.test(src), 'the close happens in that same write');
  });

  it('pipeline.mjs asks the pulled repo before it allocates a listing id', () => {
    const src = fs.readFileSync(new URL('../lib/pipeline.mjs', import.meta.url), 'utf8');
    const twin = src.indexOf('findByPdfSha(cfg.repo');
    const allocate = src.indexOf('nextListingId(');
    assert.ok(twin > 0, 'the repo is the durable record of what has already been published');
    assert.ok(twin < allocate, 'a brochure already in the repo must never get a second id');
  });

  it('index.mjs never blocks the worker on the live check', () => {
    const src = read('index.mjs');
    assert.ok(!/await waitForLive\(/.test(src), 'the live check must be detached');
    assert.match(src, /function watchLive\(/);
  });

  it('index.mjs waits for the job in flight instead of exiting on SIGTERM', () => {
    const src = read('index.mjs');
    assert.match(src, /await waitForIdle\(\(\) => working/);
    const shutdown = src.slice(src.indexOf('async function shutdown'), src.indexOf('async function main'));
    const exitAt = shutdown.indexOf('process.exit(0)');
    const waitAt = shutdown.indexOf('waitForIdle');
    assert.ok(waitAt > 0 && exitAt > waitAt, 'the exit must come after the wait');
    assert.ok(!/setTimeout\([^)]*process\.exit/.test(src), 'no timer-based exit');
  });
});

describe('run reads a child\'s output as one UTF-8 stream (r9 #8)', () => {
  // Two writes with a pause between: the pipe hands them over as two chunks, the first ending inside "إ".
  it('an Arabic letter cut between two chunks arrives whole, on stdout and on stderr', async () => {
    const script = `const b = Buffer.from('للإيجار'); const cut = b.indexOf(Buffer.from('إ')) + 1;
      for (const s of [process.stdout, process.stderr]) s.write(b.subarray(0, cut));
      setTimeout(() => { for (const s of [process.stdout, process.stderr]) s.write(b.subarray(cut)); }, 150);`;
    const { code, out, err } = await run(process.execPath, ['-e', script]);
    assert.equal(code, 0);
    assert.equal(out, 'للإيجار');
    assert.equal(err, 'للإيجار');
  });
});
