#!/bin/bash
# The first wake of a freshly installed team (install.sh step 9, or `sudo epicteam wake`): the console starts its
# bootstrap run, an agent on your AI seat writes the team's root spine from your first objective, and this waits until
# that run ends. Prints each step; exit 0 when the wake ended well and the spine is in the repo.
set -euo pipefail
. /etc/epicteam/console.env
R="$REPOS_ROOT/$CONSOLE_HOME_REPO"
API="http://127.0.0.1:$PORT/api"
OBJ="${EPICTEAM_OBJECTIVE:-Get my team running: the first wake writes our root spine and its first key results}"
WAIT_S="${EPICTEAM_WAKE_WAIT:-900}"

if ls "$R"/docs/spines/*.md >/dev/null 2>&1; then
  echo "  ✓ the team already has its spine ($(ls "$R"/docs/spines/*.md | head -1)); the console wakes it on its cycle"
  exit 0
fi
body=$(python3 -c 'import json,sys;print(json.dumps({"repo":sys.argv[1],"title":"Root","goal":sys.argv[2],"kind":"spine"}))' "$CONSOLE_HOME_REPO" "$OBJ")
out=$(curl -sS -X POST "$API/milestones/bootstrap" -H 'content-type: application/json' -d "$body") || { echo "  ✗ the console did not answer" >&2; exit 1; }
run=$(printf '%s' "$out" | python3 -c 'import json,sys;d=json.load(sys.stdin);print((d.get("run") or {}).get("id",""))' 2>/dev/null || true)
[ -n "$run" ] || { echo "  ✗ the wake did not start: $(printf '%s' "$out" | head -c 400)" >&2; exit 1; }
echo "  ✓ wake started: run $run (an agent on your AI seat writes the root spine)"
t0=$(date +%s)
while :; do
  r=$(curl -fsS "$API/runs/$run" 2>/dev/null || echo '{}')
  st=$(printf '%s' "$r" | python3 -c 'import json,sys;d=json.load(sys.stdin);d=d.get("run",d);print(d.get("outcome") or "")' 2>/dev/null || true)
  if ls "$R"/docs/spines/*.md >/dev/null 2>&1 && [ -n "$st" ] && [ "$st" != running ]; then break; fi
  case "$st" in failed|blocked) break ;; esac
  [ $(( $(date +%s) - t0 )) -lt "$WAIT_S" ] || { echo "  - still running after ${WAIT_S}s; it carries on in the console (run $run)"; exit 0; }
  sleep 10
done
sum=$(printf '%s' "$r" | python3 -c 'import json,sys;d=json.load(sys.stdin);d=d.get("run",d);print((d.get("summary") or "")[:200])' 2>/dev/null || true)
if ls "$R"/docs/spines/*.md >/dev/null 2>&1; then
  echo "  ✓ first wake done ($st): $(cd "$R" && ls docs/spines/*.md | head -3 | tr '\n' ' ')"
  [ -n "$sum" ] && echo "    $sum"
  exit 0
fi
echo "  ✗ the first wake ended $st without a spine: $sum" >&2
exit 1
