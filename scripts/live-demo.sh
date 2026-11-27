#!/usr/bin/env bash
# Live end-to-end check with real, headless Claude Code sessions.
#   C  baseline: trivial prompt (fixed per-session overhead)
#   H  handoff-only: a fresh session writes a handoff (cost of /handoff)
#   A  work + handoff: session A edits code, runs tests, writes a handoff
#   B  resume: a fresh session resumes from A's handoff (cost of /resume)
# Isolation: plugin loaded with --plugin-dir only; user settings, user plugins
# and MCP servers are not loaded; sessions are not persisted; budget-capped.
# Uses your Claude Code login, so it spends a small amount of real usage.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PLUGIN="$ROOT/plugins/session-handoff"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/handoff-live.XXXXXX")"
export SESSION_HANDOFF_DIR="$WORK/handoffs"
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
export GIT_AUTHOR_NAME=Demo GIT_AUTHOR_EMAIL=demo@example.invalid GIT_COMMITTER_NAME=Demo GIT_COMMITTER_EMAIL=demo@example.invalid
REPO="$WORK/sample-app"
BUDGET="${BUDGET:-1}"
COMMON=(-p --output-format json --plugin-dir "$PLUGIN" --setting-sources project --strict-mcp-config
        --no-session-persistence --max-budget-usd "$BUDGET")

mkdir -p "$REPO/src" "$REPO/test" && cd "$REPO" && git init -q -b main
cat > package.json <<'EOF'
{"name":"sample-app","type":"module","scripts":{"test":"node --test"}}
EOF
printf 'export const add = (a, b) => a + b;\n' > src/math.js
cat > test/math.test.js <<'EOF'
import { test } from 'node:test'; import assert from 'node:assert/strict';
import { add } from '../src/math.js';
test('add', () => assert.equal(add(2, 3), 5));
EOF
git add . && git commit -qm "initial commit"
printf 'DATABASE_PASSWORD=hunter2-super-secret\n' > .env

digest() { (git --no-optional-locks status --porcelain=v1 -uall; find . -type f -not -path './.git/*' -print0 | sort -z | xargs -0 shasum; shasum .git/index) | shasum | cut -c1-16; }
summary() { jq -c '{turns: .num_turns, ms: .duration_ms, cost_usd: .total_cost_usd, input: .usage.input_tokens, cache_write: .usage.cache_creation_input_tokens, cache_read: .usage.cache_read_input_tokens, output: .usage.output_tokens, error: .is_error}' "$1"; }

echo "== C: baseline =="
echo "Reply with exactly: OK" | claude "${COMMON[@]}" > "$WORK/C.json"; summary "$WORK/C.json"

echo "== H: handoff-only (fresh session) =="
echo "/session-handoff:handoff We were about to add a sub() helper to src/math.js; nothing implemented yet. Next step: implement sub() with a test." \
  | claude "${COMMON[@]}" --allowedTools "Bash(node:*)" > "$WORK/H.json"
summary "$WORK/H.json"; rm -rf "$SESSION_HANDOFF_DIR"

echo "== A: work, then handoff =="
echo "In this repo: add a sub(a, b) export to src/math.js and a test for it in test/math.test.js, run the tests with 'node --test', and stage only src/math.js with no commit (do NOT commit, do NOT touch .env). Then also start a mul() helper in src/math.js but do not test it. Decide that helpers stay pure arrow functions. Leave open the question whether mul() should support BigInt. Finally create a session handoff with the session-handoff:handoff skill." \
  | claude "${COMMON[@]}" --allowedTools "Read" "Edit" "Write" "Bash(node:*)" "Bash(npm test:*)" "Bash(git status:*)" "Bash(git diff:*)" "Bash(git add:*)" "Skill" > "$WORK/A.json"
summary "$WORK/A.json"
echo "--- A said:"; jq -r .result "$WORK/A.json" | head -20
git --no-optional-locks status --short
BEFORE="$(digest)"

echo "== B: fresh session resumes =="
echo "/session-handoff:resume" | claude "${COMMON[@]}" --allowedTools "Bash(node:*)" > "$WORK/B.json"
summary "$WORK/B.json"
echo "--- B said:"; jq -r .result "$WORK/B.json"
AFTER="$(digest)"

echo "== checks =="
[[ "$BEFORE" == "$AFTER" ]] && echo "PASS resume left the repository unchanged" || echo "FAIL repository changed during resume"
git --no-optional-locks diff --cached --quiet && echo "FAIL nothing staged" || echo "PASS staged work preserved"
if grep -rq 'hunter2-super-secret' "$SESSION_HANDOFF_DIR" "$WORK"/{A,B,H}.json; then echo "FAIL secret leaked"; else echo "PASS secret absent from handoffs and session outputs"; fi
echo "handoff file(s):"; ls -l "$SESSION_HANDOFF_DIR"
echo "work dir kept for inspection: $WORK"
