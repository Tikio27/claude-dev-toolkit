#!/usr/bin/env bash
# Reproducible end-to-end demo of session-handoff on a disposable sample repo.
# Touches nothing outside a fresh temporary directory (removed on exit unless
# KEEP=1). Does not use or modify ~/.claude.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CLI="$ROOT/plugins/session-handoff/scripts/handoff.mjs"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/handoff-demo.XXXXXX")"
[[ "${KEEP:-0}" == 1 ]] || trap 'rm -rf "$WORK"' EXIT

export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
export GIT_AUTHOR_NAME=Demo GIT_AUTHOR_EMAIL=demo@example.invalid GIT_COMMITTER_NAME=Demo GIT_COMMITTER_EMAIL=demo@example.invalid
export SESSION_HANDOFF_DIR="$WORK/handoffs"
REPO="$WORK/sample-app"
step() { printf '\n\033[1m== %s ==\033[0m\n' "$*"; }
digest() { (cd "$REPO" && git --no-optional-locks status --porcelain=v1 -uall; find . -type f -not -path './.git/*' -print0 | sort -z | xargs -0 shasum; shasum .git/index) | shasum | cut -c1-16; }

step "1. Sample project with staged, unstaged, untracked and secret-bearing changes"
mkdir -p "$REPO/src" && cd "$REPO"
git init -q -b main
printf '{"name":"sample-app","scripts":{"test":"node --test"}}\n' > package.json
printf 'export const add = (a, b) => a + b;\n' > src/math.js
git add . && git commit -qm "initial commit"
printf 'export const add = (a, b) => a + b;\nexport const sub = (a, b) => a - b;\n' > src/math.js && git add src/math.js
printf 'export const mul = (a, b) => a * b;\n' >> src/math.js
printf 'export const feature = true;\n' > src/feature.js
printf 'DATABASE_PASSWORD=hunter2-super-secret\n' > .env
git --no-optional-locks status --short
BEFORE="$(digest)"; echo "repo digest: $BEFORE"

step "2. Session A writes a handoff (notes contain a secret on purpose)"
time node "$CLI" create --notes - <<'JSON'
{
  "task": "Add sub() and mul() helpers to src/math.js and a feature flag module.",
  "status": "sub() staged; mul() written but untested.",
  "progress": ["Implemented sub()", "Drafted mul()"],
  "decisions": [{"decision": "Pure arrow functions", "rationale": "Matches add()"}],
  "open_questions": ["Should mul() support BigInt?"],
  "pending_approvals": ["Expose the feature flag publicly"],
  "next_steps": ["Write tests for mul()", "Wire the feature flag into the entry point"],
  "validation": [
    {"command": "node --test", "result": "1 passed", "evidence": "exit 0 observed"},
    {"command": "npm run lint", "result": "clean"}
  ],
  "notes": "Connection uses DATABASE_PASSWORD=hunter2-super-secret from .env"
}
JSON

step "3. Session B (fresh process) resumes"
node "$CLI" resume

step "4. Checks"
AFTER="$(digest)"
[[ "$BEFORE" == "$AFTER" ]] && echo "PASS repository unchanged ($AFTER)" || { echo "FAIL repository changed"; exit 1; }
if grep -rq 'hunter2-super-secret' "$SESSION_HANDOFF_DIR"; then echo "FAIL secret leaked"; exit 1; else echo "PASS no secret in handoff store"; fi
ls -l "$SESSION_HANDOFF_DIR"

step "5. Drift: a new commit lands before resuming"
git add src/feature.js && git commit -qm "add feature flag"
node "$CLI" resume | sed -n '1,8p'

step "6. Stale: someone switches branch"
git checkout -q -b experiment
node "$CLI" resume | sed -n '1,8p'
echo; echo "Demo complete. Work dir: $WORK $([[ "${KEEP:-0}" == 1 ]] && echo '(kept)' || echo '(removed on exit)')"
