#!/usr/bin/env bash
# Record and render both README demos. Makes real model requests (Haiku, about two minutes in all).
# Output: scripts/media/out/ (review it, then copy the files you want to docs/assets/).
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
OUT=${OUT_DIR:-$HERE/out}
DEMO=${DEMO_DIR:-$(mktemp -d)/toolkit-demo}
[ -d "$HERE/node_modules" ] || (cd "$HERE" && npm ci --silent)
bash "$HERE/make-demo-repo.sh" "$DEMO" >/dev/null
python3 "$HERE/record.py" handoff "$DEMO" "$OUT/handoff"
node "$HERE/render.mjs" "$OUT/handoff/handoff.cast" "$OUT/handoff/handoff.marks.json" "$OUT/handoff" demo-handoff-resume.gif
git -C "$DEMO" checkout -q .
python3 "$HERE/record.py" guardian "$DEMO" "$OUT/guardian"
node "$HERE/render.mjs" "$OUT/guardian/guardian.cast" "$OUT/guardian/guardian.marks.json" "$OUT/guardian" context-guardian-dashboard.gif
echo "Done. Review $OUT. The demo repository is $DEMO (delete it when finished)."
