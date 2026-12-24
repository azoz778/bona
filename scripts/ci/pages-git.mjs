/**
 * The git side of the site branch (DESIGN-v5 D5-1, D5-2, D5-5): where gh-pages lives, and the environment of every git
 * command of publish-pages-branch.mjs, verify-live.mjs, site-plan.mjs and publish-guard.mjs (which reads main there).
 *
 * The site job pushes the branch gh-pages of azoz778/bona to OUR Git server, with the job's own token
 * (forgejo.token). The copy job on the main PC (HomeLab-Plan git-server/github-copy, copy.conf line `bona gh-pages`)
 * copies it to GitHub with the owner's sign-in, as it copies main. No credential for GitHub exists in the job.
 *
 * The token goes to git only in the environment, as git config from GIT_CONFIG_COUNT / GIT_CONFIG_KEY_n /
 * GIT_CONFIG_VALUE_n (git's "command line" scope, read after every config file and never written to one):
 *   http.<our address>.extraHeader = ""                                   (drops any extra header a config file adds)
 *   http.<our address>.extraHeader = "Authorization: Basic <base64 of x-access-token:<token>>"
 *   http.<our address>.followRedirects = false                            (a redirect is an error, never followed)
 *   http.<our address>.sslVerify = true                                   (a config file cannot turn the check off)
 *   credential.helper = ""                                                (no stored credential, no helper asked)
 * Forgejo takes a job token as the password of Basic auth for git over https; actions/checkout sends this same header
 * in every job of this repo. The header is scoped to that one address. git sends it on every request of that one
 * command, also after a redirect to another host (both reviewers proved it, round 1 of v5), so these commands follow no
 * redirect: an answer 3xx from our address ends the command, and no other host gets a request. A key scoped to the
 * exact address wins over any config file (no file can name that address more closely; at the same address, this
 * scope is read last). Never on a command line (the arguments of a process are readable by every user of the machine),
 * never in a file, never printed. Every other git command gets no token at all: cleanGitEnv drops each variable whose
 * value holds the token (FORGEJO_TOKEN, GITHUB_TOKEN, and any other name), git's trace variables (they can print
 * headers), GIT_SSL_NO_VERIFY (it turns off the certificate check, whatever the config says), and the variables that
 * send git elsewhere (GIT_DIR, GIT_SSH_COMMAND, SSH_ASKPASS, inherited GIT_CONFIG_*). It sets GIT_ASKPASS to "": an
 * empty GIT_ASKPASS makes git skip core.askPass and SSH_ASKPASS (prompt.c), so no askpass program runs after a 401
 * (it would get the header in its environment); with GIT_TERMINAL_PROMPT=0 the command then fails.
 * Node prints the environment of every child process when NODE_DEBUG names child_process, and reads NODE_DEBUG only
 * at start-up: jobProblem refuses such a job, before any git command (nodeDebugProblem).
 */

export const OUR_SERVER = 'https://huawei.tail41aaa6.ts.net';
export const OUR_REPOSITORY = 'azoz778/bona';
/** The only address the site job pushes to: gh-pages of azoz778/bona on our Git server. */
export const OUR_REMOTE = `${OUR_SERVER}/${OUR_REPOSITORY}.git`;
/** GitHub's copy of the repo, read without a sign-in (verify-live, shadow mode). Nothing here writes to it. */
export const GITHUB_REMOTE = 'https://github.com/azoz778/bona.git';
export const BRANCH = 'gh-pages';
/** The user name of the Basic auth header; Forgejo reads the token from the password (actions/checkout sends the same). */
export const TOKEN_USER = 'x-access-token';

/** Names that never reach a git command of these scripts (besides any variable whose value holds the token). */
const DROP = new Set([
  'FORGEJO_TOKEN', 'GITHUB_TOKEN', 'GITEA_TOKEN',
  'GIT_ASKPASS', 'SSH_ASKPASS', 'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_CURL_VERBOSE', 'GIT_REDACT_COOKIES', 'GIT_SSL_NO_VERIFY',
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT',
]);
const DROP_RE = /^(GIT_TRACE|GIT_CONFIG_KEY_|GIT_CONFIG_VALUE_)/;

/**
 * Why not, when NODE_DEBUG turns on Node's child_process debug output: Node then prints the environment of every child
 * process to stderr, the header of tokenGitEnv with it (Codex C4, round 1 of v5). Node reads NODE_DEBUG once, at
 * start-up, so deleting it inside the script does not help; the script refuses instead. Node's own matching
 * (lib/internal/util/debuglog.js): a list of names split by commas, `*` matches any text, case ignored. Any value that
 * holds the word child_process is refused as well. Null else.
 */
export function nodeDebugProblem(env) {
  const v = String(env.NODE_DEBUG ?? '');
  if (!v) return null;
  const node = new RegExp(`^${v.replace(/[|\\{}()[\]^$+?.]/g, '\\$&').replaceAll('*', '.*').replaceAll(',', '$|^')}$`, 'i');
  if (!node.test('child_process') && !/child_process/i.test(v)) return null;
  return `NODE_DEBUG=${JSON.stringify(v)} makes Node print the environment of every child process, the job token's header with it; this step must run without it`;
}

/**
 * Null when the job runs for azoz778/bona on our Git server (FORGEJO_SERVER_URL, trailing slashes aside, is exactly
 * OUR_SERVER over https, FORGEJO_REPOSITORY is exactly OUR_REPOSITORY), FORGEJO_TOKEN is set, and NODE_DEBUG does not
 * name child_process (nodeDebugProblem); else why not. The job token is good only for its own repo, so a run anywhere
 * else must not send it, and goes red here. Every script that sends it to git asks this before any git command.
 */
export function jobProblem(env) {
  const debug = nodeDebugProblem(env);
  if (debug) return debug;
  const server = String(env.FORGEJO_SERVER_URL ?? '').replace(/\/+$/, '');
  const repo = String(env.FORGEJO_REPOSITORY ?? '');
  if (!server.startsWith('https://')) return `FORGEJO_SERVER_URL must be ${OUR_SERVER} over https, not ${JSON.stringify(server)}`;
  if (server !== OUR_SERVER || repo !== OUR_REPOSITORY) {
    return `this job runs for ${JSON.stringify(repo)} on ${JSON.stringify(server)}; the site branch is ${OUR_REMOTE} only`;
  }
  if (!String(env.FORGEJO_TOKEN ?? '')) return 'FORGEJO_TOKEN is not set (the job\'s own token, forgejo.token)';
  return null;
}

/** The environment of a git command with no sign-in: see the header. */
export function cleanGitEnv(env, token = '') {
  const g = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || DROP.has(k) || DROP_RE.test(k)) continue;
    if (token && String(v).includes(token)) continue;
    g[k] = String(v);
  }
  g.GIT_TERMINAL_PROMPT = '0';
  g.GIT_ASKPASS = '';
  return g;
}

function withConfig(env, pairs) {
  const g = { ...env, GIT_CONFIG_COUNT: String(pairs.length) };
  pairs.forEach(([key, value], i) => {
    g[`GIT_CONFIG_KEY_${i}`] = key;
    g[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  return g;
}

/** The header value; exported for the tests (they look for it where it must not be). */
export function authHeader(token) {
  return `Authorization: Basic ${Buffer.from(`${TOKEN_USER}:${token}`, 'utf8').toString('base64')}`;
}

/** The environment of a git command that talks to `remote` with the job token: see the header. */
export function tokenGitEnv(env, token, remote) {
  if (!token) throw new Error('tokenGitEnv: no token');
  return withConfig(cleanGitEnv(env, token), [
    [`http.${remote}.extraHeader`, ''],
    [`http.${remote}.extraHeader`, authHeader(token)],
    [`http.${remote}.followRedirects`, 'false'],
    [`http.${remote}.sslVerify`, 'true'],
    ['credential.helper', ''],
  ]);
}

/** The environment of a git command that reads `remote` without a sign-in: no header (any configured one dropped), no helper. */
export function anonGitEnv(env, token, remote) {
  return withConfig(cleanGitEnv(env, token), [
    [`http.${remote}.extraHeader`, ''],
    ['credential.helper', ''],
  ]);
}
