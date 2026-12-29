#!/usr/bin/env bash
# scripts/tests/pre-push-guards.test.sh (#2864)
#
# scripts/pre-push-guards.sh must (1) run only guards whose CI trigger paths match
# the changed files, (2) fail naming the guard when one fails (the !2253 rbac-coverage
# class), (3) run only the docs guards on a docs-only diff, (4) fail when a table CI
# job is gone from .gitlab-ci.yml, (5) see staged, unstaged and untracked files, not
# only commits, and warn loudly when the changed set is empty, (6) reject empty option
# values. Uses fixture roots with stub guard scripts (plus one real-copy case), so no
# backend dependency.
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
         check-serializer-ts-parity.py check-api-compat.py check-help-link-anchors.py check-frontend-claude-md.py \
         check-new-resource-checklist.py; do
  printf 'import os, sys\nsys.exit(1 if os.environ.get("STUB_FAIL") == "%s" else 0)\n' "$s" >"$FX/scripts/$s"
done
printf '#!/bin/sh\nexec "$@"\n' >"$FX/scripts/ci-hermetic-run.sh"
for t in check-rbac-coverage check-broadcast-deferral check-ws-event-reachability check-serializer-ts-parity check-api-compat pre-push-guards new-resource-checklist; do
  printf '#!/usr/bin/env bash\nexit 0\n' >"$FX/scripts/tests/$t.test.sh"
done
for s in check-script-tests-wired.sh check-migration-numbering.sh check-docs-version-accuracy.sh \
         check-gate-selftest-parity.sh check-pipefail-grep-q.sh check-skill-positionals.sh \
         check-changelog-markup.sh check-db-pooling-mode.sh; do
  # shellcheck disable=SC2016 # the stub body is literal; STUB_FAIL expands when the stub runs
  printf '#!/usr/bin/env bash\n[ "${STUB_FAIL:-}" = "%s" ] && exit 1\nexit 0\n' "$s" >"$FX/scripts/$s"
  chmod +x "$FX/scripts/$s"
done
# The bundle rows (#2869) name many scripts: stub each one not stubbed above.
for f in $(grep -oE '(scripts|backend)/[A-Za-z0-9_./-]*(\.py|\.sh|cost-ledger)' "$SCRIPT" | sort -u); do
  [[ -e "$FX/$f" ]] && continue
  mkdir -p "$FX/$(dirname "$f")"
  case "$f" in *.sh) printf '#!/usr/bin/env bash\nexit 0\n' >"$FX/$f" ;; *) : >"$FX/$f" ;; esac
done
# CI file fixture: the real job names, regenerated from the guard table.
bash "$SCRIPT" --list | cut -f2 | sed "s/:subset//" | sort -u | sed 's/$/:/' >"$FX/.gitlab-ci.yml"
export STUB_FAIL=""
# Django is not available in the fixture; needs-django guards must skip, not fail.
run() { RC=0; bash "$SCRIPT" --root "$FX" "$@" >"$TMP/out" 2>&1 || RC=$?; }
files() { printf '%s\n' "$@" >"$TMP/files"; }
# The exact set of guards that ran (pass or FAIL), space-separated and sorted.
expect_ran() { # <desc> <names>
  local got
  got="$(awk '$1 == "pass" || $1 == "FAIL" { print $2 }' "$TMP/out" | sort | tr '\n' ' ')"
  if [[ "$got" == "${2:+$2 }" ]]; then ok "$1"; else bad "$1 (ran: '$got', want: '$2')"; sed 's/^/      /' "$TMP/out"; fi
}

echo "matching"
files backend/boards/views/cards.py
run --files-from "$TMP/files"
expect "view change runs rbac-coverage" 0 "pass                 rbac-coverage"
expect "view change runs broadcast-deferral" 0 "pass                 broadcast-deferral"
refute "view change does not run api-compat guard (skipped no-django or matched)" "FAIL"

files docs/features/boards.md README.md
run --files-from "$TMP/files"
expect "docs-only diff exits 0" 0 "3 ran, 0 failed"
expect_ran "docs-only diff runs only the docs guards" "db-pooling-mode docs-version-accuracy help-link-anchors"

files docs/api/websockets.md
run --files-from "$TMP/files"
expect_ran "docs/api/websockets.md also runs ws-event-reachability (as in CI)" \
  "db-pooling-mode docs-version-accuracy help-link-anchors ws-event-reachability ws-event-reachability-test"

files docs/api/websocket-events-cards.md
run --files-from "$TMP/files"
expect_ran "an event page also runs ws-event-reachability (#3414)" \
  "db-pooling-mode docs-version-accuracy help-link-anchors ws-event-reachability ws-event-reachability-test"

files frontend/src/components/Foo.tsx
run --files-from "$TMP/files"
expect_ran "unrelated frontend diff runs only the every-MR guard" "docs-version-accuracy"

echo "newly mirrored guards (#2864 round 3)"
files docs/development/new-resource-checklist.md
run --files-from "$TMP/files"
expect_ran "a checklist edit runs new-resource-checklist (#3409)" "db-pooling-mode docs-version-accuracy help-link-anchors new-resource-checklist"
files backend/boards/views/cards.py
STUB_FAIL=check-new-resource-checklist.py run --files-from "$TMP/files"
expect "a failing checklist guard is named (#3409)" 1 "FAIL                 new-resource-checklist"
files frontend/ui-conventions/modals.md
run --files-from "$TMP/files"
expect_ran "ui-conventions change runs frontend-claude-md-size" "docs-version-accuracy frontend-claude-md-size"
files backend/boards/migrations/0099_x.py
STUB_FAIL=check-migration-numbering.sh run --files-from "$TMP/files"
expect "a migration collision fails naming migration-numbering" 1 "FAIL                 migration-numbering (CI job: migration-numbering-check)"
files .claude/skills/wave/SKILL.md
run --files-from "$TMP/files"
expect_ran "a SKILL.md change runs skill-positionals" "cost-ledger docs-version-accuracy hook-tests skill-positionals"
files .claude/hooks/x.sh
run --files-from "$TMP/files"
expect_ran "a hook script change runs pipefail-grep-q" "docs-version-accuracy hook-tests pipefail-grep-q"
files changelog.d/2991.fixed.md
run --files-from "$TMP/files"
expect_ran "a changelog fragment runs changelog-markup (#2991)" "changelog-markup docs-version-accuracy"
files CHANGELOG.md
run --files-from "$TMP/files"
expect_ran "a CHANGELOG.md edit runs changelog-markup (#2991)" "changelog-markup docs-version-accuracy"

echo "wrapper files re-run every wrapped test (script-tests runs on scripts/**/*)"
for w in scripts/ci-hermetic-run.sh scripts/ci-poison-env.sh scripts/ci-api-canary.py; do
  files "$w"
  run --files-from "$TMP/files"
  for g in rbac-coverage broadcast-deferral-test ws-event-reachability-test serializer-ts-parity-test pre-push-guards-test new-resource-checklist; do
    if grep -q "^pass  *$g\$" "$TMP/out"; then ok "$w runs $g"; else bad "$w did not run $g"; fi
  done
  if grep -Eq "^(pass|skipped-no-django) +api-compat" "$TMP/out"; then ok "$w matches api-compat"; else bad "$w did not match api-compat"; fi
done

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

echo "--only"
files backend/boards/views/cards.py
run --only rbac-coverage --files-from "$TMP/files"
expect_ran "--only limits the run to the named guard" "rbac-coverage"
run --only rbac-coverage --only broadcast-deferral --files-from "$TMP/files"
expect_ran "--only is repeatable" "broadcast-deferral rbac-coverage"
files docs/x.md
run --only rbac-coverage --files-from "$TMP/files"
expect_ran "--only still needs a trigger match" ""
run --only no-such-guard --files-from "$TMP/files"
expect "--only with an unknown name exits 2" 2 "no guard named 'no-such-guard'"

echo "empty option values are rejected (no silent empty-base pass)"
for args in "--base ''" "--base" "--files-from ''" "--root ''" "--only"; do
  eval "set -- $args"
  run "$@"
  expect "$args exits 2" 2 "needs a non-empty value"
done

echo "changed set = committed + staged + unstaged + untracked (the /wave Step 5 state)"
GX="$TMP/gx"
cp -R "$FX" "$GX"
mkdir -p "$GX/backend/boards/views" && echo "x = 1" >"$GX/backend/boards/views/cards.py"
g() { git -C "$GX" -c user.email=t@example.invalid -c user.name=t "$@" >/dev/null 2>&1; }
g init -q && g add -A && g commit -qm base
grun() { RC=0; bash "$SCRIPT" --root "$GX" --base HEAD "$@" >"$TMP/out" 2>&1 || RC=$?; }
grun
expect "a clean tree warns that nothing was checked" 0 "WARNING: no changed files found"
expect "a clean tree reports 0 changed files" 0 "0 changed file(s)"
grun --strict
expect "--strict exits non-zero when nothing was checked" 1 "no changed files found"
RC=0; bash "$SCRIPT" --root "$GX" --base '' >"$TMP/out" 2>&1 || RC=$?
expect "--base '' in a git repo exits 2 (was a silent empty-diff pass)" 2 "needs a non-empty value"
echo "x = 2" >"$GX/backend/boards/views/cards.py"
grun
expect "an unstaged change runs rbac-coverage" 0 "pass                 rbac-coverage"
expect "the changed-file count is printed" 0 "1 changed file(s)"
refute "an unstaged change does not warn" "WARNING: no changed files"
g add -A
grun
expect "a staged change runs rbac-coverage" 0 "pass                 rbac-coverage"
g commit -qm two
mkdir -p "$GX/backend/groups" && echo "y = 1" >"$GX/backend/groups/views.py"
grun --only rbac-coverage
expect "an untracked new file runs rbac-coverage" 0 "pass                 rbac-coverage"
rm -f "$GX/backend/groups/views.py"
RC=0; bash "$SCRIPT" --root "$GX" --base HEAD~1 >"$TMP/out" 2>&1 || RC=$?
expect "a committed change vs --base still runs rbac-coverage" 0 "pass                 rbac-coverage"

echo "bundle-job rows are written as CI writes them (#2869)"
missing="" TAB=$'\t'
eval "$(awk '/^GUARDS=\(/,/^\)/' "$SCRIPT")"
for g in "${GUARDS[@]}"; do
  IFS=$'\t' read -r n _ _ c <<<"$g"
  # `$${TAB}` in a row is the shell's PID, not a tab: the row then has no command and never matches.
  [ -n "$c" ] || missing="$missing [$n: no command]"
  case "$n" in *-tests|wt-forge-timeout|nginx-security-headers-static|compose-scripts|cost-ledger|sonar-scripts|release-scripts|image-and-chart-selftests|python-selftests*) ;; *) continue ;; esac
  # compose-scripts loops nothing: each command must be a line of the CI file.
  while IFS= read -r one; do
    one="${one# }"; one="${one#needs-django }"; [ -n "$one" ] || continue
    grep -qF -- "$one" "$REPO_ROOT/.gitlab-ci.yml" || missing="$missing [$n: $one]"
  done <<<"${c// ;; /$'\n'}"
done
if [ -z "$missing" ]; then ok "every bundle-row command appears in .gitlab-ci.yml"; else bad "not in .gitlab-ci.yml:$missing"; fi

echo "drift against .gitlab-ci.yml"
sed -i.bak '/^rbac-coverage:/d' "$FX/.gitlab-ci.yml"
run --files-from "$TMP/files"
expect "removed CI job fails and names it" 1 "CI job 'rbac-coverage'"
run --check-drift
expect "--check-drift fails on removed job" 1 "DRIFT"

bash "$SCRIPT" --list | cut -f2 | sed "s/:subset//" | sort -u | sed 's/$/:/' >"$FX/.gitlab-ci.yml"  # restore after the drift case
echo "trigger paths (supersets of CI rules:changes)"
files scripts/compat-baseline/x.json
run --files-from "$TMP/files"
grep -Eq "^(pass|skipped-no-django) +api-compat" "$TMP/out" && ok "baseline-only diff runs api-compat" || bad "baseline-only diff did not run api-compat"
files docs/api/websockets.md
run --files-from "$TMP/files"
expect "websockets.md runs ws-event-reachability-test" 0 "pass                 ws-event-reachability-test"

echo "skipped-no-django is loud; --strict fails on it"
mkdir -p "$FX/backend/.venv/bin"
printf '#!/bin/sh\nexit 1\n' >"$FX/backend/.venv/bin/python"; chmod +x "$FX/backend/.venv/bin/python"
files backend/boards/views/cards.py
run --files-from "$TMP/files"
expect "no-django skip keeps exit 0 and the summary counts both skips" 0 "2 skipped-no-django"
expect "no-django skip prints a WARNING" 0 "WARNING"
run --strict --files-from "$TMP/files"
expect "--strict exits non-zero on a no-django skip" 1 "WARNING"
rm -rf "$FX/backend"

echo "drift: rules:changes globs"
if python3 -c 'import yaml' >/dev/null 2>&1 || "$REPO_ROOT/backend/.venv/bin/python" -c 'import yaml' >/dev/null 2>&1; then
  cp "$FX/.gitlab-ci.yml" "$TMP/ci.bak"
  printf 'rbac-coverage:\n  rules:\n    - changes:\n        - nowhere/**/*\n' >>"$FX/.gitlab-ci.yml"
  run --check-drift
  expect "a CI glob the row does not match fails drift" 1 "glob 'nowhere/**/*'"
  cp "$TMP/ci.bak" "$FX/.gitlab-ci.yml"
else
  echo "  skip: python3 yaml unavailable"
fi

echo "real guard scripts (the !2253 shape)"
REAL="$TMP/real"
mkdir -p "$REAL"
( cd "$REPO_ROOT" && tar cf - scripts .gitlab-ci.yml backend/boards backend/groups backend/git_lens backend/webhooks ) | ( cd "$REAL" && tar xf - )
sed -i.bak '/^    "announce_column_rollup_changed",$/d' "$REAL/scripts/check-rbac-coverage.py"
cmp -s "$REAL/scripts/check-rbac-coverage.py" "$REPO_ROOT/scripts/check-rbac-coverage.py" && bad "fixture edit did not change NOT_A_GATE_NAMES"
files backend/boards/views/cards.py
# --only: frontend/ and docs/ are not copied, so other guards would fail here as noise.
RC=0; bash "$SCRIPT" --root "$REAL" --only rbac-coverage --files-from "$TMP/files" >"$TMP/out" 2>&1 || RC=$?
expect "a helper missing from NOT_A_GATE_NAMES fails locally naming rbac-coverage" 1 "FAIL                 rbac-coverage"

echo "real repo"
RC=0; bash "$SCRIPT" --check-drift >"$TMP/out" 2>&1 || RC=$?
expect "real .gitlab-ci.yml has every guard job" 0 "OK:"
RC=0; bash "$SCRIPT" --bogus >"$TMP/out" 2>&1 || RC=$?
expect "unknown flag exits 2" 2 "unknown argument"

echo
[[ $fail -eq 0 ]] && { echo "All tests passed."; exit 0; } || { echo "$fail failure(s)."; exit 1; }
