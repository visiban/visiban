#!/usr/bin/env bash
# scripts/tests/pre-push-guards.test.sh (#2864)
#
# scripts/pre-push-guards.sh must (1) run only guards whose CI trigger paths match
# the diff, (2) fail naming the guard when one fails (the !2253 rbac-coverage
# class), (3) run nothing on a docs-only diff, (4) fail when a table CI job is
# gone from .gitlab-ci.yml. Uses a fixture root with stub guard scripts, so no
# backend dependency and no real CI behavior is exercised here.
#
# Run: bash scripts/tests/pre-push-guards.test.sh
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$REPO_ROOT/scripts/pre-push-guards.sh"
TMP="$(mktemp -d -t pre-push-guards-2864.XXXXXX)"
trap 'rm -rf "$TMP"' EXIT
fail=0

ok()  { echo "  ok: $1"; }
bad() { echo "  FAIL: $1"; fail=$((fail + 1)); }
expect() { # <desc> <want-rc> <output-substring-or-empty>
  [[ "$RC" -eq "$2" ]] || { bad "$1 (rc=$RC, want $2)"; sed 's/^/      /' "$TMP/out"; return; }
  [[ -z "$3" ]] || grep -qF -- "$3" "$TMP/out" || { bad "$1 (output lacks: $3)"; sed 's/^/      /' "$TMP/out"; return; }
  ok "$1"
}
refute() { grep -qF -- "$2" "$TMP/out" && bad "$1 (output has: $2)" || ok "$1"; }

# Fixture root: every script the table invokes is a stub that exits 0 (or 1 on demand).
FX="$TMP/fx"
mkdir -p "$FX/scripts/tests"
for s in _paths.py check-rbac-coverage.py check-broadcast-deferral.py check-ws-event-reachability.py \
         check-serializer-ts-parity.py check-api-compat.py; do
  printf 'import os, sys\nsys.exit(1 if os.environ.get("STUB_FAIL") == "%s" else 0)\n' "$s" >"$FX/scripts/$s"
done
printf '#!/bin/sh\nexec "$@"\n' >"$FX/scripts/ci-hermetic-run.sh"
for t in check-rbac-coverage check-broadcast-deferral check-ws-event-reachability check-serializer-ts-parity check-api-compat; do
  printf '#!/usr/bin/env bash\nexit 0\n' >"$FX/scripts/tests/$t.test.sh"
done
printf '#!/usr/bin/env bash\nexit 0\n' >"$FX/scripts/check-script-tests-wired.sh"
# CI file fixture: the real job names, regenerated from the guard table.
bash "$SCRIPT" --list | cut -f2 | sort -u | sed 's/$/:/' >"$FX/.gitlab-ci.yml"
export STUB_FAIL=""
# Django is not available in the fixture; needs-django guards must skip, not fail.
run() { RC=0; bash "$SCRIPT" --root "$FX" "$@" >"$TMP/out" 2>&1 || RC=$?; }
files() { printf '%s\n' "$@" >"$TMP/files"; }

echo "matching"
files backend/boards/views/cards.py
run --files-from "$TMP/files"
expect "view change runs rbac-coverage" 0 "pass                 rbac-coverage"
expect "view change runs broadcast-deferral" 0 "pass                 broadcast-deferral"
refute "view change does not run api-compat guard (skipped no-django or matched)" "FAIL"

files docs/features/boards.md README.md
run --files-from "$TMP/files"
expect "docs-only diff exits 0" 0 "0 ran, 0 failed"
refute "docs-only diff runs no guard" "pass  "

files frontend/src/components/Foo.tsx
run --files-from "$TMP/files"
expect "unrelated frontend diff runs nothing" 0 "0 ran, 0 failed"

files frontend/src/types/index.ts
run --files-from "$TMP/files"
expect "types/index.ts exits 0" 0 ""
grep -Eq "^(pass|skipped-no-django) +serializer-ts-parity$|^skipped-no-django +serializer-ts-parity " "$TMP/out" && ok "types/index.ts matches serializer-ts-parity" || bad "serializer-ts-parity not matched"
grep -q "^skipped-not-matched  rbac-coverage" "$TMP/out" && ok "rbac-coverage reported not-matched" || bad "rbac-coverage not reported not-matched"

echo "failure reporting (the !2253 class)"
files backend/boards/views/cards.py
STUB_FAIL=check-rbac-coverage.py run --files-from "$TMP/files"
expect "failing rbac guard exits non-zero" 1 "FAIL                 rbac-coverage"
STUB_FAIL=check-broadcast-deferral.py run --files-from "$TMP/files"
expect "failing broadcast guard names broadcast-deferral" 1 "FAIL                 broadcast-deferral"
STUB_FAIL=""

echo "--all"
files docs/x.md
run --all
expect "--all runs guards despite docs-only diff" 0 "pass                 rbac-coverage"

echo "drift against .gitlab-ci.yml"
sed -i.bak '/^rbac-coverage:/d' "$FX/.gitlab-ci.yml"
run --files-from "$TMP/files"
expect "removed CI job fails and names it" 1 "CI job 'rbac-coverage'"
run --check-drift
expect "--check-drift fails on removed job" 1 "DRIFT"

echo "real repo"
RC=0; bash "$SCRIPT" --check-drift >"$TMP/out" 2>&1 || RC=$?
expect "real .gitlab-ci.yml has every guard job" 0 "OK:"
RC=0; bash "$SCRIPT" --bogus >"$TMP/out" 2>&1 || RC=$?
expect "unknown flag exits 2" 2 "unknown argument"

echo
[[ $fail -eq 0 ]] && { echo "All tests passed."; exit 0; } || { echo "$fail failure(s)."; exit 1; }
