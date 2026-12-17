// A `git` first on PATH for the tests of the site scripts: one line per git command a script runs, then the real git.
// Each line is "<argv> <env> <header> <arguments>": argv = ARGV when the token or the header is on the command line;
// env = TOKEN when the token itself is anywhere in the command's environment; header = AUTH when the header is in its
// environment (the git config from GIT_CONFIG_*); "-" else. Commands git runs for itself (from its own exec path) and
// the git of a hook are not seen; the script's own spawnSync('git', ...) calls are.
//
//   const spy = gitSpy({ dir, env, token, b64 });   ...run the script with spy.env...   spy.calls() -> [line, ...]
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export function gitSpy({ dir, env, token, b64 }) {
  for (const s of [token, b64]) assert.match(s, /^[A-Za-z0-9+/=]+$/, 'no quote or space in what the spy looks for');
  const bin = path.join(dir, 'spy-bin');
  fs.mkdirSync(bin, { recursive: true });
  const real = spawnSync('sh', ['-c', 'command -v git'], { env: { PATH: env.PATH }, encoding: 'utf8' }).stdout.trim();
  assert.ok(path.isAbsolute(real), 'the real git');
  const log = path.join(dir, 'git-calls.txt');
  fs.writeFileSync(path.join(bin, 'git'), [
    '#!/bin/sh',
    `a=-; case "$*" in *'${token}'*|*'${b64}'*) a=ARGV;; esac`,
    `if env | grep -qF '${token}'; then t=TOKEN; else t=-; fi`,
    `if env | grep -qF '${b64}'; then h=AUTH; else h=-; fi`,
    `printf '%s %s %s %s\\n' "$a" "$t" "$h" "$*" >> '${log}'`,
    `exec '${real}' "$@"`,
    '',
  ].join('\n'), { mode: 0o755 });
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []);
  return { env: { ...env, PATH: `${bin}:${env.PATH}` }, calls };
}
