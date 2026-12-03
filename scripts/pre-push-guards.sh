#!/usr/bin/env bash
# scripts/pre-push-guards.sh — run the CI guard scripts locally before push (#2864).
#
# Several CI jobs are repo guard scripts (rbac-coverage, broadcast-deferral,
# serializer-ts-parity, ...) that implementers never ran locally, so each
# violation cost a full pipeline although the scripts take seconds. This runs
# every guard whose CI trigger paths match `git diff --name-only origin/main...HEAD`,
# with the same commands CI runs, and prints one line per guard.
#
# Usage: scripts/pre-push-guards.sh [--all] [--base REF] [--files-from FILE]
#                                   [--root DIR] [--list] [--check-drift] [--strict]
#   --all          run every guard regardless of the diff
#   --base REF     diff base (default origin/main)
#   --files-from F read changed paths from F (one per line) instead of git
#   --root DIR     repo root to run in (default: this script's repo; used by tests)
#   --list         print the guard table (name, CI job, trigger regex) and exit
#   --check-drift  fail if a table CI job is missing from .gitlab-ci.yml, or a
#                  rules:changes glob of a non-subset job is not matched by its row
#                  (needs python3 yaml; skipped with a warning if absent)
#   --strict       exit non-zero when a guard was skipped for lack of Django
# Exit: 0 all matched guards pass, 1 a guard failed or drift found, 2 usage error.
#
# gate-selftest-exempt: a local runner, not a gate; covered by scripts/tests/pre-push-guards.test.sh
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SELF_ROOT="$ROOT"

# ── The guard table — the ONE place the guard→paths→commands mapping lives. ───
# Fields (TAB-separated): name, CI job (must exist as a top-level key in
# .gitlab-ci.yml; --check-drift and the test enforce it), trigger ERE matched
# against changed paths (mirrors the job's rules:changes), commands joined by ' ;; '.
# A job suffixed `:subset` is a bundle job (script-tests runs many tests); its row is that
# one test's read-set, so --check-drift checks the job exists but not every glob.
# `needs-django` marks guards that import the backend; they are skipped (not
# failed) when Django is not installed locally.
# Keep trigger regexes in step with the job's rules:changes in .gitlab-ci.yml.
TAB=$'\t'
GUARDS=(
"rbac-coverage${TAB}rbac-coverage${TAB}^(backend/boards/views/|backend/boards/(models|permissions|serializers)\\.py$|backend/groups/views\\.py$|backend/git_lens/views\\.py$|backend/webhooks/views\\.py$|scripts/(check-rbac-coverage\\.py|_paths\\.py|tests/check-rbac-coverage\\.test\\.sh)$)${TAB}python3 scripts/_paths.py --self-test ;; python3 scripts/check-rbac-coverage.py --self-test ;; python3 scripts/check-rbac-coverage.py ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/check-rbac-coverage.test.sh"
"broadcast-deferral${TAB}broadcast-deferral${TAB}^(backend/(boards|groups|git_lens|webhooks)/|scripts/(check-broadcast-deferral\\.py|check-rbac-coverage\\.py|_paths\\.py)$)${TAB}python3 scripts/check-broadcast-deferral.py --self-test ;; python3 scripts/check-broadcast-deferral.py"
"broadcast-deferral-test${TAB}script-tests:subset${TAB}^(backend/(boards|groups|git_lens|webhooks)/|scripts/(check-broadcast-deferral\\.py|check-rbac-coverage\\.py|_paths\\.py|tests/check-broadcast-deferral\\.test\\.sh)$)${TAB}sh scripts/ci-hermetic-run.sh bash scripts/tests/check-broadcast-deferral.test.sh"
"ws-event-reachability${TAB}ws-event-reachability${TAB}^(backend/(boards|groups|git_lens)/|frontend/src/hooks/|frontend/src/components/Board/BoardView\\.tsx$|frontend/src/pages/GroupDetail\\.tsx$|docs/api/websockets\\.md$|scripts/(check-ws-event-reachability\\.py|_paths\\.py)$)${TAB}python3 scripts/check-ws-event-reachability.py --self-test ;; python3 scripts/check-ws-event-reachability.py"
"ws-event-reachability-test${TAB}script-tests:subset${TAB}^(backend/(boards|groups|git_lens)/|frontend/src/hooks/|frontend/src/components/Board/BoardView\\.tsx$|frontend/src/pages/GroupDetail\\.tsx$|docs/api/websockets\\.md$|scripts/(check-ws-event-reachability\\.py|_paths\\.py|tests/check-ws-event-reachability\\.test\\.sh)$)${TAB}sh scripts/ci-hermetic-run.sh bash scripts/tests/check-ws-event-reachability.test.sh"
"serializer-ts-parity${TAB}serializer-ts-parity${TAB}^(backend/|frontend/src/types/index\\.ts$|scripts/(check-serializer-ts-parity\\.py|_paths\\.py)$)${TAB}needs-django python3 scripts/check-serializer-ts-parity.py --self-test ;; python3 scripts/check-serializer-ts-parity.py"
"serializer-ts-parity-test${TAB}script-tests:subset${TAB}^(backend/|frontend/src/types/index\\.ts$|scripts/(check-serializer-ts-parity\\.py|_paths\\.py|tests/check-serializer-ts-parity\\.test\\.sh)$)${TAB}sh scripts/ci-hermetic-run.sh bash scripts/tests/check-serializer-ts-parity.test.sh"
"api-compat${TAB}api-compat-check${TAB}^(backend/|scripts/compat-baseline/|scripts/(check-api-compat\\.py|_paths\\.py|tests/check-api-compat\\.test\\.sh)$)${TAB}needs-django python3 scripts/check-api-compat.py --self-test ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/check-api-compat.test.sh ;; python3 scripts/check-api-compat.py"
"script-tests-wired${TAB}script-tests:subset${TAB}^(\\.gitlab-ci\\.yml$|scripts/)${TAB}bash scripts/check-script-tests-wired.sh"
)

strict=0 all=0 base="origin/main" files_from="" list=0 drift=0
while [ $# -gt 0 ]; do
  case "$1" in
    --all) all=1 ;;
    --base) base="${2:-}"; shift ;;
    --files-from) files_from="${2:-}"; shift ;;
    --root) ROOT="${2:-}"; shift ;;
    --list) list=1 ;;
    --strict) strict=1 ;;
    --check-drift) drift=1 ;;
    -h|--help) sed -n '2,20p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "ERROR: unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

if [ "$list" -eq 1 ]; then
  for g in "${GUARDS[@]}"; do IFS=$'\t' read -r n j r _ <<<"$g"; printf '%s\t%s\t%s\n' "$n" "$j" "$r"; done
  exit 0
fi

# CI jobs are top-level keys; a renamed/removed job must fail here, not drift silently.
check_drift() {
  local ci="$ROOT/.gitlab-ci.yml" rc=0 g n j
  [ -f "$ci" ] || { echo "ERROR: $ci not found" >&2; return 1; }
  for g in "${GUARDS[@]}"; do
    IFS=$'\t' read -r n j _ <<<"$g"
    j="${j%:subset}"
    if ! grep -qE "^${j}:[[:space:]]*(#.*)?$" "$ci"; then
      echo "DRIFT: guard '$n' maps to CI job '$j', which is not a top-level job in .gitlab-ci.yml" >&2
      rc=1
    fi
  done
  check_globs || rc=1
  return $rc
}
# Every rules:changes glob of a non-subset job must be matched by the row's regex, so the
# local trigger stays a superset of CI's. Representative path: `**/*` -> a/b.txt, `*` -> a.
check_globs() {
  local ci="$ROOT/.gitlab-ci.yml" g n j r rc=0
  local py=python3
  "$py" -c 'import yaml' >/dev/null 2>&1 || { for v in "$ROOT" "$SELF_ROOT"; do [ -x "$v/backend/.venv/bin/python" ] && py="$v/backend/.venv/bin/python" && break; done; }
  "$py" -c 'import yaml' >/dev/null 2>&1 || { echo "WARNING: python3 yaml unavailable; skipping rules:changes glob drift check" >&2; return 0; }
  for g in "${GUARDS[@]}"; do
    IFS=$'\t' read -r n j r _ <<<"$g"
    [[ "$j" == *:subset ]] && continue
    "$py" - "$ci" "$n" "$j" "$r" <<'PY' || rc=1
import re, sys, yaml
ci, name, job, rx = sys.argv[1:5]
class L(yaml.SafeLoader): pass
L.add_multi_constructor("!", lambda loader, suffix, node: None)  # !reference etc.
rules = (yaml.load(open(ci), Loader=L).get(job) or {}).get("rules") or []
bad = 0
for rule in rules:
    for g in (rule.get("changes") or []) if isinstance(rule, dict) else []:
        if not isinstance(g, str):
            continue
        rep = g.replace("**/*", "a/b.txt").replace("*", "a")
        if not re.search(rx, rep):
            print(f"DRIFT: guard '{name}' trigger does not match CI glob '{g}' of job '{job}'", file=sys.stderr)
            bad = 1
sys.exit(bad)
PY
  done
  return $rc
}
if [ "$drift" -eq 1 ]; then
  check_drift && echo "OK: every guard's CI job exists in .gitlab-ci.yml."
  exit $?
fi
check_drift >&2 || { echo "ERROR: guard table drifted from .gitlab-ci.yml; update GUARDS in scripts/pre-push-guards.sh" >&2; exit 1; }

if [ -n "$files_from" ]; then
  changed="$(cat "$files_from")" || exit 2
elif [ "$all" -eq 0 ]; then
  changed="$(cd "$ROOT" && git diff --name-only "$base"...HEAD 2>/dev/null)" \
    || { echo "ERROR: git diff $base...HEAD failed (run 'git fetch origin' first, or pass --base/--all)" >&2; exit 2; }
else
  changed=""
fi

# macOS with TMPDIR unset: `mktemp` uses /var/folders/... but Python's tempfile uses /tmp, so
# scripts/_paths.py rejects the tests' fixture paths (8 of 15 serializer-ts-parity cases).
# Pin both to the same dir; the check itself is untouched.
[ -n "${TMPDIR:-}" ] || export TMPDIR="$(dirname "$(mktemp -u)")"
# Backend defaults mirror the CI job variables; the schema generators never open a connection.
export DATABASE_URL="${DATABASE_URL:-postgres://u:p@localhost:5432/d}" REDIS_URL="${REDIS_URL:-redis://localhost:6379/0}"
export DJANGO_SECRET_KEY="${DJANGO_SECRET_KEY:-local-guard-key}" DEBUG="${DEBUG:-True}" ALLOWED_HOSTS="${ALLOWED_HOSTS:-localhost}" GIT_LENS_ENABLED="${GIT_LENS_ENABLED:-True}"
PY="python3"; [ -x "$ROOT/backend/.venv/bin/python" ] && PY="$ROOT/backend/.venv/bin/python"
have_django() { "$PY" -c 'import django, rest_framework' >/dev/null 2>&1; }

fails=0 ran=0 nodj=0
for g in "${GUARDS[@]}"; do
  IFS=$'\t' read -r name job regex cmds <<<"$g"
  if [ "$all" -eq 0 ] && ! grep -Eq "$regex" <<<"$changed"; then
    printf 'skipped-not-matched  %s\n' "$name"; continue
  fi
  if [[ "$cmds" == needs-django* ]]; then
    cmds="${cmds#needs-django }"
    if ! have_django; then printf 'skipped-no-django    %s (install backend deps or use backend/.venv)\n' "$name"; nodj=$((nodj + 1)); continue; fi
    cmds="${cmds//python3 /$PY }"
  fi
  out="$(mktemp "${TMPDIR:-/tmp}/ppg.XXXXXX")"
  rc=0
  while IFS= read -r c; do
    c="${c# }"; [ -n "$c" ] || continue
    (cd "$ROOT" && bash -c "$c") >>"$out" 2>&1 || { rc=$?; echo "--- failed: $c" >>"$out"; break; }
  done <<<"${cmds// ;; /$'\n'}"
  ran=$((ran + 1))
  if [ "$rc" -eq 0 ]; then
    printf 'pass                 %s\n' "$name"
  else
    printf 'FAIL                 %s (CI job: %s)\n' "$name" "$job"; sed 's/^/    | /' "$out" | tail -40
    fails=$((fails + 1))
  fi
  rm -f "$out"
done
echo "pre-push-guards: $ran ran, $fails failed, $nodj skipped-no-django."
if [ "$nodj" -gt 0 ]; then
  echo "WARNING: $nodj guard(s) skipped because Django is not installed; CI will still run them. Use backend/.venv or pass --strict to fail." >&2
  [ "$strict" -eq 1 ] && [ "$fails" -eq 0 ] && exit 1
fi
[ "$fails" -eq 0 ]
