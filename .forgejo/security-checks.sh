#!/usr/bin/env bash
# Security checks of a pull request (added 22 Dec 2026; the owner picked them from the Claude Code tooling research).
#  1. gitleaks on the commits of this pull request (BASE..HEAD): a secret in any new commit fails the job. A merge
#     commit is read as git's remerge diff (--diff-merges=remerge): only what its author changed by hand, such as a
#     conflict resolution, not what the merge brought in. Old history is not scanned again here; it holds known test
#     fixtures, and new commits are what this check can stop.
#  2. osv-scanner on every tracked package-lock.json / pnpm-lock.yaml: the job fails only on a vulnerability that this
#     change ADDS (a package + advisory id that the base branch's lockfile does not have). The ones already on the base
#     branch are listed and do not fail, so a new advisory for an old dependency does not turn every pull request red.
# Both tools are pinned releases with a checked sha256 (no third-party action: the Trivy action tags were rewritten
# in March 2026). osv-scanner sends package names and versions to api.osv.dev, nothing else.
#
# CI:    bash .forgejo/security-checks.sh "origin/$GITHUB_BASE_REF"
# Local: SECURITY_CHECKS_USE_PATH=1 bash .forgejo/security-checks.sh origin/main   (gitleaks + osv-scanner on PATH)
set -euo pipefail

base="${1:?usage: security-checks.sh BASE_REF, e.g. origin/main}"
if ! git rev-parse --verify --quiet "$base^{commit}" >/dev/null; then
  echo "security-checks: base ref '$base' not found (the checkout needs fetch-depth: 0)" >&2
  exit 2
fi

GITLEAKS_VERSION=8.30.1
OSV_VERSION=2.8.0
case "$(uname -m)" in
  x86_64)
    gl_asset="gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz"
    gl_sha=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb
    osv_asset="osv-scanner_linux_amd64"
    osv_sha=8ef2f8645e489d8801cfa658c6e7baca2a51e8972170a09e80bedd4ccb768494 ;;
  aarch64 | arm64)
    gl_asset="gitleaks_${GITLEAKS_VERSION}_linux_arm64.tar.gz"
    gl_sha=e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080
    osv_asset="osv-scanner_linux_arm64"
    osv_sha=ec0fa80a543d7d932b9dbc2e8dab5ccf683a10ca236dde51070509bb04a43f63 ;;
  *)
    echo "security-checks: no pinned build for machine $(uname -m)" >&2
    exit 2 ;;
esac

work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/security-checks.XXXXXX")
trap 'rm -rf -- "$work"' EXIT

if [ "${SECURITY_CHECKS_USE_PATH:-0}" = 1 ]; then
  gl=$(command -v gitleaks)
  osv=$(command -v osv-scanner)
else
  curl -fsSL --retry 3 --connect-timeout 20 --max-time 300 -o "$work/$gl_asset" \
    "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/$gl_asset"
  (cd "$work" && echo "$gl_sha  $gl_asset" | sha256sum -c - >/dev/null)
  tar -xzf "$work/$gl_asset" -C "$work" gitleaks
  curl -fsSL --retry 3 --connect-timeout 20 --max-time 300 -o "$work/$osv_asset" \
    "https://github.com/google/osv-scanner/releases/download/v${OSV_VERSION}/$osv_asset"
  (cd "$work" && echo "$osv_sha  $osv_asset" | sha256sum -c - >/dev/null)
  chmod +x "$work/$osv_asset"
  gl="$work/gitleaks"
  osv="$work/$osv_asset"
fi

echo "== gitleaks $GITLEAKS_VERSION: the commits $base..HEAD (a finding fails the job; the secret is redacted)"
# The same git log as gitleaks runs, once here: gitleaks exits 0 ("0 commits scanned") when its own git log fails.
git log -p -U0 --diff-merges=remerge "$base..HEAD" >/dev/null
gl_args=(git --log-opts="$base..HEAD --diff-merges=remerge" --redact --no-banner --verbose)
if [ -f .gitleaks.toml ]; then gl_args+=(--config .gitleaks.toml); fi
"$gl" "${gl_args[@]}" .

echo "== osv-scanner $OSV_VERSION: vulnerabilities this change adds (the ones already on $base do not fail)"
cat > "$work/compare.js" <<'JS'
// node compare.js LOCK BASE.json HEAD.json: prints the advisories; exits 3 when HEAD adds any (1 = node failed).
const fs = require('fs');
const [lock, baseFile, headFile] = process.argv.slice(2);
const load = (file) => {
  const found = new Map();
  for (const result of JSON.parse(fs.readFileSync(file, 'utf8')).results || [])
    for (const pkg of result.packages || [])
      for (const vuln of pkg.vulnerabilities || []) {
        const key = `${pkg.package.ecosystem}:${pkg.package.name} ${vuln.id}`;
        if (!found.has(key)) found.set(key, `${pkg.package.version} ${(vuln.summary || '').slice(0, 100)}`);
      }
  return found;
};
const base = load(baseFile);
const head = load(headFile);
const added = [...head.keys()].filter((key) => !base.has(key));
const kept = [...head.keys()].filter((key) => base.has(key));
for (const key of kept) console.log(`   already on the base branch: ${key} ${head.get(key)}`);
for (const key of added) console.log(`   ADDED BY THIS CHANGE: ${key} ${head.get(key)}`);
console.log(`${lock}: ${added.length} added, ${kept.length} already on the base branch`);
process.exit(added.length ? 3 : 0);
JS

# deps.js FILE: prints how many packages a lockfile lists (package-lock.json: "packages" minus the root;
# pnpm-lock.yaml: the entries of its top-level packages: section).
cat > "$work/deps.js" <<'JS'
const fs = require('fs');
const file = process.argv[2];
const text = fs.readFileSync(file, 'utf8');
let n;
if (file.endsWith('.json')) n = Object.keys(JSON.parse(text).packages || {}).filter((k) => k !== '').length;
else n = ((/^packages:[ \t]*\r?\n((?:(?:[ \t]+.*)?\r?\n)*)/m.exec(text) || [, ''])[1].match(/^  \S/gm) || []).length;
console.log(n);
JS

# osv-scanner exit codes: 0 none found, 1 found, 128 no packages found; anything else is an error. 128 counts as
# clean only for a lockfile that really lists no package: a lockfile it cannot read must not pass as clean.
scan() {
  local rc=0 n
  "$osv" scan -L "$1" --format json >"$2" 2>"$work/osv.err" || rc=$?
  case "$rc" in
    0 | 1) ;;
    128)
      n=$(node "$work/deps.js" "$1") || n=unknown
      if [ "$n" != 0 ]; then
        cat "$work/osv.err" >&2
        echo "security-checks: osv-scanner found no packages in $1, which lists $n: not scanned" >&2
        return 2
      fi
      echo '{"results":[]}' >"$2" ;;
    *) cat "$work/osv.err" >&2; echo "security-checks: osv-scanner failed on $1 (exit $rc)" >&2; return 2 ;;
  esac
}

added_any=0
locks=0
# NUL-separated, so no path is quoted or split; a failing git ls-files stops the script (set -e).
git ls-files -z >"$work/files"
while IFS= read -r -d '' lock; do
  [[ "$lock" =~ (^|/)(package-lock\.json|pnpm-lock\.yaml)$ ]] || continue
  locks=$((locks + 1))
  scan "$lock" "$work/head.json"
  if git cat-file -e "$base:$lock" 2>/dev/null; then
    mkdir -p "$work/base/$(dirname "$lock")"
    git show "$base:$lock" >"$work/base/$lock"
    scan "$work/base/$lock" "$work/base.json"
  else
    echo '{"results":[]}' >"$work/base.json"
  fi
  rc=0
  node "$work/compare.js" "$lock" "$work/base.json" "$work/head.json" || rc=$?
  if [ "$rc" = 3 ]; then added_any=1; elif [ "$rc" != 0 ]; then echo "security-checks: compare failed ($rc)" >&2; exit 2; fi
done <"$work/files"

echo "security-checks: $locks lockfile(s) scanned"
if [ "$added_any" = 1 ]; then
  echo "security-checks: this change adds a known vulnerability (ADDED lines above): use a fixed version." >&2
  exit 1
fi
