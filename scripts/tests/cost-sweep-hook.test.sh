#!/usr/bin/env bash
# scripts/tests/cost-sweep-hook.test.sh - the SessionStart/SessionEnd cost-sweep hook returns at once
# even when glab hangs, and the detached sweep it starts is killed by its hard timeout
# (#3152, ported from macrodream/blueprint#500).
#
# Hermetic: a throwaway repo whose origin is a fake project, a fake `glab` that records its pid and
# hangs, its own CLAUDE_CONFIG_DIR, no global git config. The hook is run inside $( ), which waits for
# EOF on its stdout: a background process that kept the pipe open would show as a slow return.
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d)"
# shellcheck disable=SC2329 # invoked by the EXIT trap
cleanup() {
  [[ -f "$TMP/glab.pid" ]] && kill -9 "$(cat "$TMP/glab.pid")" 2>/dev/null || true
  rm -rf "$TMP"
}
trap cleanup EXIT
fail=0
check() { # <label> <0 = pass>
  if [[ "$2" -eq 0 ]]; then echo "SELF-TEST OK: $1"
  else echo "SELF-TEST FAILED: $1" >&2; fail=1; fi
}
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 CLAUDE_CONFIG_DIR="$TMP/cfg" COST_SWEEP_TIMEOUT=4
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
mkdir -p "$TMP/bin"
cat > "$TMP/bin/glab" <<GLAB
#!/bin/sh
echo \$\$ > "$TMP/glab.pid"
exec python3 -c 'import time; time.sleep(600)'
GLAB
chmod +x "$TMP/bin/glab"
export PATH="$TMP/bin:$PATH"
git init -q "$TMP/repo"
git -C "$TMP/repo" remote add origin https://example.test/g/p.git

now() { python3 -c 'import time; print(time.time())'; }
t0="$(now)"
out="$(cd "$TMP/repo" && echo '{"hook_event_name":"SessionStart"}' | CLAUDE_PROJECT_DIR="$REPO_ROOT" bash "$REPO_ROOT/.claude/hooks/cost-sweep.sh")"
rc=$?
t1="$(now)"
check "the hook exits 0 and prints nothing" "$([[ $rc -eq 0 && -z "$out" ]] && echo 0 || echo 1)"
check "the hook returns at once while glab hangs (under 2 s, not the 4 s timeout)" \
  "$(python3 -c "import sys; sys.exit(0 if $t1 - $t0 < 2 else 1)" && echo 0 || echo 1)"

# The detached sweep reaches glab, which hangs, and the hard timeout then kills it.
started=1
for _ in $(seq 1 100); do
  if [[ -s "$TMP/glab.pid" ]]; then started=0; break; fi
  sleep 0.1
done
check "the detached sweep started (its glab call is running)" "$started"
killed=1
if [[ $started -eq 0 ]]; then
  pid="$(cat "$TMP/glab.pid")"
  for _ in $(seq 1 150); do
    if ! kill -0 "$pid" 2>/dev/null; then killed=0; break; fi
    sleep 0.1
  done
fi
check "the hard timeout kills the hanging glab with the sweep" "$killed"
stamped=1
if ls "$TMP/cfg/mr-cost-sweep/"*.stamp >/dev/null 2>&1; then stamped=0; fi
check "the rate-limit stamp is in the config dir" "$stamped"
exit "$fail"
