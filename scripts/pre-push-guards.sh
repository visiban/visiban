#!/usr/bin/env bash
# scripts/pre-push-guards.sh — run the CI guard scripts locally before push (#2864).
#
# Several CI jobs are repo guard scripts (rbac-coverage, broadcast-deferral,
# serializer-ts-parity, ...) that implementers never ran locally, so each
# violation cost a full pipeline although the scripts take seconds. This runs
# every guard whose CI trigger paths match the changed files, with the same
# commands CI runs, and prints one line per guard. The changed files are the union of
# `git diff --name-only BASE...HEAD` (committed), `git diff --name-only HEAD` (staged
# and unstaged) and `git ls-files --others --exclude-standard` (untracked), so it
# checks a tree before its first commit too.
#
# Usage: scripts/pre-push-guards.sh [--all] [--base REF] [--files-from FILE] [--only NAME]...
#                                   [--root DIR] [--list] [--check-drift] [--strict]
#   --all          run every guard regardless of the changed files
#   --base REF     diff base for the committed part (default origin/main)
#   --files-from F read changed paths from F (one per line) instead of git
#   --only NAME    consider only guard NAME (repeatable; still needs a match unless --all)
#   --root DIR     repo root to run in (default: this script's repo; used by tests)
#   --list         print the guard table (name, CI job, effective trigger regex) and exit
#   --check-drift  fail if a table CI job is missing from .gitlab-ci.yml, or a
#                  rules:changes glob of a non-subset job is not matched by its row
#                  (needs python3 yaml; skipped with a warning if absent)
#   --strict       exit non-zero when a guard was skipped for lack of Django, or when
#                  no changed files were found (nothing was checked)
# Exit: 0 all matched guards pass, 1 a guard failed, drift found or a --strict
# condition, 2 usage error.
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
"ws-event-reachability${TAB}ws-event-reachability${TAB}^(backend/(boards|groups|git_lens)/|frontend/src/hooks/|frontend/src/components/Board/BoardView\\.tsx$|frontend/src/pages/GroupDetail\\.tsx$|docs/api/websocket[^/]*\\.md$|scripts/(check-ws-event-reachability\\.py|_paths\\.py)$)${TAB}python3 scripts/check-ws-event-reachability.py --self-test ;; python3 scripts/check-ws-event-reachability.py"
"ws-event-reachability-test${TAB}script-tests:subset${TAB}^(backend/(boards|groups|git_lens)/|frontend/src/hooks/|frontend/src/components/Board/BoardView\\.tsx$|frontend/src/pages/GroupDetail\\.tsx$|docs/api/websocket[^/]*\\.md$|scripts/(check-ws-event-reachability\\.py|_paths\\.py|tests/check-ws-event-reachability\\.test\\.sh)$)${TAB}sh scripts/ci-hermetic-run.sh bash scripts/tests/check-ws-event-reachability.test.sh"
"serializer-ts-parity${TAB}serializer-ts-parity${TAB}^(backend/|frontend/src/types/index\\.ts$|scripts/(check-serializer-ts-parity\\.py|_paths\\.py)$)${TAB}needs-django python3 scripts/check-serializer-ts-parity.py --self-test ;; python3 scripts/check-serializer-ts-parity.py"
"serializer-ts-parity-test${TAB}script-tests:subset${TAB}^(backend/|frontend/src/types/index\\.ts$|scripts/(check-serializer-ts-parity\\.py|_paths\\.py|tests/check-serializer-ts-parity\\.test\\.sh)$)${TAB}sh scripts/ci-hermetic-run.sh bash scripts/tests/check-serializer-ts-parity.test.sh"
"api-compat${TAB}api-compat-check${TAB}^(backend/|scripts/compat-baseline/|scripts/(check-api-compat\\.py|_paths\\.py|tests/check-api-compat\\.test\\.sh)$)${TAB}needs-django python3 scripts/check-api-compat.py --self-test ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/check-api-compat.test.sh ;; python3 scripts/check-api-compat.py"
# backend-test runs the whole pytest suite; this row is the export/import parity guard's
# read-set (#2973), so a model field added without a backup decision fails before the push.
# It needs a real database: drop the placeholder DATABASE_URL exported below so the test
# uses backend/.env (each worktree's own SQLite file).
"export-import-parity${TAB}backend-test:subset${TAB}^(backend/boards/(models\\.py|views/import_export\\.py|sample_boards/product_roadmap\\.json|tests/(export_parity_registry\\.py|test_export_import_parity_2973\\.py|fixtures/board_export_[^/]*\\.json))$|scripts/check-suppression-issues\\.sh$)${TAB}needs-django cd backend && env -u DATABASE_URL python3 -m pytest boards/tests/test_export_import_parity_2973.py -q -p no:cacheprovider"
"script-tests-wired${TAB}script-tests:subset${TAB}^(\\.gitlab-ci\\.yml$|scripts/)${TAB}sh scripts/ci-hermetic-run.sh bash scripts/check-script-tests-wired.sh --self-test ;; sh scripts/ci-hermetic-run.sh bash scripts/check-script-tests-wired.sh"
# The checker reads scripts/check-*.py, its doc, and the backend files its "Where" cells name.
"new-resource-checklist${TAB}script-tests:subset${TAB}^(backend/|docs/development/new-resource-checklist\\.md$|scripts/(check-[^/]*\\.py|_paths\\.py|tests/new-resource-checklist\\.test\\.sh)$)${TAB}python3 scripts/check-new-resource-checklist.py ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/new-resource-checklist.test.sh"
"pre-push-guards-test${TAB}script-tests:subset${TAB}^(\\.gitlab-ci\\.yml$|scripts/(pre-push-guards\\.sh|tests/pre-push-guards\\.test\\.sh)$)${TAB}sh scripts/ci-hermetic-run.sh bash scripts/tests/pre-push-guards.test.sh"
# Local runs pass --no-fetch: CI's bare call runs `git fetch origin main --depth=100`, which
# would make a full local clone shallow. Run `git fetch origin` first; the comparison is the same.
# It compares COMMITTED migrations (git diff --diff-filter=A merge-base HEAD), so commit them first.
"migration-numbering${TAB}migration-numbering-check${TAB}^(backend/|scripts/check-migration-numbering\\.sh$)${TAB}bash scripts/check-migration-numbering.sh --self-test ;; scripts/check-migration-numbering.sh --no-fetch"
# docs-version-accuracy has no rules:changes: it runs on every MR, so it matches any changed path.
"docs-version-accuracy${TAB}docs-version-accuracy${TAB}.${TAB}bash scripts/check-docs-version-accuracy.sh --self-test ;; bash scripts/check-docs-version-accuracy.sh"
"db-pooling-mode${TAB}docs-version-accuracy${TAB}^(docs/|docs-site/src/content/docs/|helm/|docker-compose[^/]*\\.yml$|README\\.md$|\\.env\\.example$|scripts/check-db-pooling-mode\\.sh$)${TAB}bash scripts/check-db-pooling-mode.sh --self-test ;; bash scripts/check-db-pooling-mode.sh"
"help-link-anchors${TAB}help-link-anchors${TAB}^(docs/|frontend/src/help/|scripts/check-help-link-anchors\\.py$)${TAB}python3 scripts/check-help-link-anchors.py --self-test ;; python3 scripts/check-help-link-anchors.py"
"frontend-claude-md-size${TAB}frontend-claude-md-size${TAB}^(frontend/CLAUDE\\.md$|frontend/ui-conventions/|scripts/(check-frontend-claude-md\\.py|_paths\\.py)$|\\.gitlab-ci\\.yml$)${TAB}python3 scripts/check-frontend-claude-md.py --self-test ;; python3 scripts/check-frontend-claude-md.py"
# The offline half of cve-scan's merge-request run (#3639); the pinned-scanner cases are CI's.
"cve-scan${TAB}cve-scan:subset${TAB}^(\\.gitlab-ci\\.yml$|SECURITY\\.md$|scripts/(check-release-cves\\.py|check-cve-scan-lines\\.py|osv-severity-gate\\.sh|lib/(cve_scan_selftest\\.py|forge_http\\.py|clear_git_env\\.py|repo-git-env\\.txt|supply-chain-pins\\.sh))$)${TAB}sh scripts/osv-severity-gate.sh --self-test ;; python3 scripts/check-release-cves.py --self-test ;; python3 scripts/check-cve-scan-lines.py --self-test ;; python3 scripts/check-cve-scan-lines.py"
# Members of the folded lint-selftests-alpine job (#2523); each row is that member's read-set.
"gate-selftest-parity${TAB}lint-selftests-alpine:subset${TAB}^(\\.gitlab-ci\\.yml$|scripts/)${TAB}bash scripts/check-gate-selftest-parity.sh --self-test ;; bash scripts/check-gate-selftest-parity.sh"
"pipefail-grep-q${TAB}lint-selftests-alpine:subset${TAB}(\\.sh$|^scripts/wt$|^\\.gitlab-ci\\.yml$|^\\.gitlab/.*\\.yml$)${TAB}bash scripts/check-pipefail-grep-q.sh --self-test ;; bash scripts/check-pipefail-grep-q.sh"
# changelog-check runs on every MR; the markup check reads only the release-note files.
"changelog-markup${TAB}changelog-check${TAB}^(CHANGELOG\\.md$|changelog\\.d/|scripts/check-changelog-markup\\.sh$)${TAB}bash scripts/check-changelog-markup.sh --self-test ;; bash scripts/check-changelog-markup.sh"
"skill-positionals${TAB}lint-selftests-alpine:subset${TAB}^(\\.claude/skills/.*SKILL\\.md$|\\.claude/commands/.*\\.md$|scripts/check-skill-positionals\\.sh$)${TAB}bash scripts/check-skill-positionals.sh --self-test ;; bash scripts/check-skill-positionals.sh"
# Fast members of the bundle jobs (#2869), each command as CI writes it. Left out: see the doc.
"ci-harness-tests${TAB}script-tests:subset${TAB}^(scripts/|\\.gitlab-ci\\.yml$)${TAB}python3 scripts/ci-api-canary.py --self-test ;; bash scripts/tests/ci-hermetic-run.test.sh ;; sh scripts/ci-hermetic-run.sh bash scripts/check-ci-poison-list.sh --self-test ;; sh scripts/ci-hermetic-run.sh bash scripts/check-ci-poison-list.sh ;; sh scripts/ci-hermetic-run.sh bash scripts/check-ci-retry.sh --self-test ;; sh scripts/ci-hermetic-run.sh bash scripts/check-ci-retry.sh ;; sh scripts/ci-hermetic-run.sh python3 scripts/main-red-guard.py --self-test ;; sh scripts/ci-hermetic-run.sh python3 scripts/main-red-tripwire.py --self-test ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/ci-poison-env.test.sh ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/ci-interruptible.test.sh ;; bash scripts/tests/ci-api-canary.test.sh"
"tooling-tests${TAB}script-tests:subset${TAB}^(scripts/|\\.gitlab-ci\\.yml$|\\.trivyignore\\.yaml$|\\.claude/kaizen-yield-state\\.json$)${TAB}sh scripts/ci-hermetic-run.sh bash scripts/tests/check-docs-version-accuracy.test.sh ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/check-gate-selftest-parity.test.sh ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/check-trivyignore-expiry.test.sh ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/drill-image.test.sh ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/close-milestone-issues.test.sh ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/kaizen_fastpath_proposal.test.sh ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/kaizen_yield_watch.test.sh ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/npm-audit-gate.test.sh ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/osv-severity-gate.test.sh ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/cve-scan-module.test.sh ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/refresh_test_durations.test.sh ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/resolve-docs-version.test.sh ;; sh scripts/ci-hermetic-run.sh bash scripts/resolve-docs-version.sh --self-test ;; sh scripts/ci-hermetic-run.sh bash scripts/resolve-last-ga-tag.sh --self-test ;; sh scripts/ci-hermetic-run.sh bash scripts/pg-matrix-check.sh --self-test"
"hook-tests${TAB}script-tests:subset${TAB}^(scripts/|\\.claude/(hooks/|settings\\.json$|skills/wave/SKILL\\.md$|agents/wave-harness-worker\\.md$))${TAB}sh scripts/ci-hermetic-run.sh bash scripts/tests/pre-tool-safety.test.sh ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/post-edit-checks.test.sh ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/setup-hooks-check.test.sh ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/prepare-commit-msg.test.sh ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/prepare-commit-msg.test.sh --mutate ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/cost-sweep-hook.test.sh ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/pre-tool-agent-budget.test.sh"
"wt-tests${TAB}script-tests:subset${TAB}^scripts/${TAB}sh scripts/ci-hermetic-run.sh bash scripts/tests/wt-doctor-drift.test.sh ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/wt-hooks-check.test.sh ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/wt-list.test.sh ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/wt-path.test.sh ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/wt-sweep.test.sh"
"wt-forge-timeout${TAB}script-tests-glibc${TAB}^(\\.gitlab-ci\\.yml$|scripts/wt$|scripts/tests/wt-forge-timeout\\.test\\.sh$)${TAB}sh scripts/ci-hermetic-run.sh bash scripts/tests/wt-forge-timeout.test.sh"
"nginx-security-headers-static${TAB}nginx-security-headers:subset${TAB}^(nginx/|helm/|frontend/(nginx\\.default\\.conf$|Dockerfile(\\.prod)?$)|docker-compose\\.prod\\.yml$|scripts/(check-nginx-security-headers|render-nginx-hsts)\\.sh$|\\.gitlab-ci\\.yml$)${TAB}bash scripts/check-nginx-security-headers.sh --self-test ;; bash scripts/check-nginx-security-headers.sh"
"compose-scripts${TAB}lint-selftests-alpine:subset${TAB}^(docker-compose[^/]*\\.yml$|nginx/|init-prod\\.sh$|\\.env\\.example$|scripts/(check-compose-[^/]*|backup|restore|render-nginx-hsts)\\.sh$|scripts/tests/(backup-restore|init-prod)\\.test\\.sh$)${TAB}bash scripts/check-compose-image-pins.sh --self-test ;; bash scripts/check-compose-image-pins.sh ;; bash scripts/check-compose-project-names.sh --self-test ;; bash scripts/check-compose-project-names.sh ;; bash scripts/check-compose-dev-bind.sh --self-test ;; bash scripts/check-compose-dev-bind.sh ;; bash scripts/tests/backup-restore.test.sh ;; bash scripts/tests/init-prod.test.sh ;; bash scripts/render-nginx-hsts.sh --self-test ;; bash scripts/render-nginx-hsts.sh --check nginx/app.conf.template"
"cost-ledger${TAB}lint-selftests-alpine:subset${TAB}^(scripts/(cost[-_]|subagent-tokens|orchestrator-tokens|est-cost|post-mr-cost|kaizen_gate_ledger|lib/|_paths\\.py|tests/(cost-ledger-golden/|kaizen_gate_ledger|fixtures/kaizen/))|\\.claude/(cost-ledger\\.json|model-prices\\.json|settings\\.json|hooks/(post-mr-cost|cost-sweep)\\.sh|skills/wave/SKILL\\.md)$)${TAB}python3 scripts/cost-ledger --self-test ;; python3 scripts/cost-ledger status ;; python3 scripts/cost_ledger_lines.py --self-test ;; python3 scripts/subagent-tokens.py --self-test ;; python3 scripts/orchestrator-tokens.py --self-test ;; python3 scripts/est-cost.py --self-test ;; python3 scripts/cost-table.py --self-test ;; python3 scripts/post-mr-cost.py --self-test ;; python3 scripts/kaizen_gate_ledger.py --self-test ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/kaizen_gate_ledger.test.sh"
"sonar-scripts${TAB}lint-selftests-alpine:subset${TAB}^scripts/sonar-[^/]*\\.sh\$${TAB}sh scripts/sonar-scan.sh --self-test ;; sh scripts/sonar-open-issues.sh --self-test"
"release-scripts${TAB}lint-selftests-alpine:subset${TAB}^scripts/(patch-(line\\.py|image-scan\\.py|records\\.json)$|(security-deferred-verdict|check-security-deferred|extract-release-notes|cap-release-notes|release|release-line|assemble-changelog|classify-release-tag|check-latest-tag-stability)\\.sh\$)${TAB}sh scripts/security-deferred-verdict.sh --self-test ;; sh scripts/extract-release-notes.sh --self-test ;; sh scripts/cap-release-notes.sh --self-test ;; bash scripts/check-security-deferred.sh --self-test ;; bash scripts/release.sh --self-test ;; bash scripts/classify-release-tag.sh --self-test ;; bash scripts/check-latest-tag-stability.sh --self-test ;; bash scripts/assemble-changelog.sh --self-test ;; python3 scripts/patch-line.py --self-test ;; python3 scripts/patch-image-scan.py --self-test"
"image-and-chart-selftests${TAB}lint-selftests-alpine:subset${TAB}^(scripts/(attest-image-sbom|check-chart-registry|ci-fold)\\.sh$|scripts/tests/registry-keep-regex\\.test\\.sh$|\\.gitlab-ci\\.yml$)${TAB}bash scripts/attest-image-sbom.sh --self-test ;; sh scripts/ci-hermetic-run.sh bash scripts/tests/registry-keep-regex.test.sh ;; bash scripts/check-chart-registry.sh --self-test ;; sh scripts/ci-fold.sh --self-test"
"python-selftests${TAB}lint-selftests-python:subset${TAB}^(scripts/|backend/mutmut_config\\.py$|\\.gitlab-ci\\.yml$)${TAB}python3 scripts/check_mutation_score.py --self-test ;; python3 scripts/check_mutation_score.py --check-pragmas backend ;; python3 backend/mutmut_config.py self-test --ci-file .gitlab-ci.yml ;; python3 scripts/fuzz_baseline_unobserved.py --self-test ;; python3 scripts/wait-for-main-pipeline.py --self-test ;; python3 scripts/wait-for-main-pipeline.py --check-ci-file .gitlab-ci.yml"
"python-selftests-deps${TAB}lint-selftests-python:subset${TAB}^(scripts/(fuzz_partitions|nightly_load_test|check_email_login_plan)\\.py$|\\.gitlab-ci\\.yml$)${TAB}needs-django python3 scripts/fuzz_partitions.py --self-test ;; python3 scripts/fuzz_partitions.py check-matrix --ci-file .gitlab-ci.yml ;; python3 scripts/nightly_load_test.py --self-test ;; python3 scripts/check_email_login_plan.py --self-test"
)

# script-tests re-runs every test when a file under scripts/ changes, so a change to the
# hermetic wrapper (or what it sources/starts) re-runs every wrapped test in CI. Any row whose
# commands go through the wrapper therefore also triggers on these paths.
WRAPPER_RX='^scripts/(ci-hermetic-run\.sh|ci-poison-env\.sh|ci-api-canary\.py)$'
eff_regex() { # <row regex> <row commands>
  if [[ "$2" == *scripts/ci-hermetic-run.sh* ]]; then printf '(%s)|%s' "$1" "$WRAPPER_RX"; else printf '%s' "$1"; fi
}

strict=0 all=0 base="origin/main" files_from="" list=0 drift=0 only=" "
# An option that takes a value must get a non-empty one: `--base ''` or a trailing `--base`
# used to give an empty `...HEAD` diff, so nothing ran and the exit was 0.
need_val() { [ $# -ge 2 ] && [ -n "$2" ] || { echo "ERROR: $1 needs a non-empty value" >&2; exit 2; }; }
while [ $# -gt 0 ]; do
  case "$1" in
    --all) all=1 ;;
    --base) need_val "$@"; base="$2"; shift ;;
    --files-from) need_val "$@"; files_from="$2"; shift ;;
    --root) need_val "$@"; ROOT="$2"; shift ;;
    --only) need_val "$@"; only="$only$2 "; shift ;;
    --list) list=1 ;;
    --strict) strict=1 ;;
    --check-drift) drift=1 ;;
    -h|--help) awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "ERROR: unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done
if [ "$only" != " " ]; then
  names=" "; for g in "${GUARDS[@]}"; do names="$names${g%%$'\t'*} "; done
  for o in $only; do
    [[ "$names" == *" $o "* ]] || { echo "ERROR: --only: no guard named '$o' (see --list)" >&2; exit 2; }
  done
fi

if [ "$list" -eq 1 ]; then
  for g in "${GUARDS[@]}"; do IFS=$'\t' read -r n j r c <<<"$g"; printf '%s\t%s\t%s\n' "$n" "$j" "$(eff_regex "$r" "$c")"; done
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
  # One python process parses .gitlab-ci.yml once for every row (it is large).
  for g in "${GUARDS[@]}"; do
    IFS=$'\t' read -r n j r c <<<"$g"
    [[ "$j" == *:subset ]] && continue
    printf '%s\t%s\t%s\n' "$n" "$j" "$(eff_regex "$r" "$c")"
  done | "$py" -c '
import re, sys, yaml
class L(yaml.SafeLoader): pass
L.add_multi_constructor("!", lambda loader, suffix, node: None)  # !reference etc.
doc = yaml.load(open(sys.argv[1]), Loader=L) or {}
bad = 0
for line in sys.stdin:
    name, job, rx = line.rstrip("\n").split("\t", 2)
    for rule in (doc.get(job) or {}).get("rules") or []:
        for g in (rule.get("changes") or []) if isinstance(rule, dict) else []:
            if not isinstance(g, str):
                continue
            rep = g.replace("**/*", "a/b.txt").replace("*", "a")
            if not re.search(rx, rep):
                print(f"DRIFT: guard {name!r} trigger does not match CI glob {g!r} of job {job!r}", file=sys.stderr)
                bad = 1
sys.exit(bad)
' "$ci" || rc=1
  return $rc
}
if [ "$drift" -eq 1 ]; then
  check_drift && echo "OK: every guard's CI job exists in .gitlab-ci.yml."
  exit $?
fi
check_drift >&2 || { echo "ERROR: guard table drifted from .gitlab-ci.yml; update GUARDS in scripts/pre-push-guards.sh" >&2; exit 1; }

# The changed set. Committed-only (`BASE...HEAD`) reported "0 ran" over an uncommitted tree,
# which is exactly the state /wave Step 5 runs this in, so staged, unstaged and untracked
# files are part of it.
changed="" nchanged=0
if [ -n "$files_from" ]; then
  [ -r "$files_from" ] || { echo "ERROR: --files-from: cannot read $files_from" >&2; exit 2; }
  changed="$(sed '/^[[:space:]]*$/d' "$files_from" | sort -u)"
  src="from $files_from"
elif [ "$all" -eq 0 ]; then
  committed="$(cd "$ROOT" && git diff --name-only "$base"...HEAD 2>/dev/null)" \
    || { echo "ERROR: git diff $base...HEAD failed (run 'git fetch origin' first, or pass --base/--all)" >&2; exit 2; }
  uncommitted="$(cd "$ROOT" && git diff --name-only HEAD 2>/dev/null)" \
    || { echo "ERROR: git diff HEAD failed in $ROOT" >&2; exit 2; }
  untracked="$(cd "$ROOT" && git ls-files --others --exclude-standard 2>/dev/null)" \
    || { echo "ERROR: git ls-files failed in $ROOT" >&2; exit 2; }
  changed="$(printf '%s\n%s\n%s\n' "$committed" "$uncommitted" "$untracked" | sed '/^$/d' | sort -u)"
  src="committed vs $base, staged, unstaged and untracked"
fi
if [ "$all" -eq 1 ]; then
  echo "pre-push-guards: --all, ignoring the changed files"
else
  [ -z "$changed" ] || nchanged="$(printf '%s\n' "$changed" | wc -l | tr -d ' ')"
  echo "pre-push-guards: $nchanged changed file(s) ($src)"
  if [ "$nchanged" -eq 0 ]; then
    echo "WARNING: no changed files found — nothing was checked. Pass --all to run every guard, or check --base." >&2
  fi
fi
# Backend defaults mirror the CI job variables; the schema generators never open a connection.
export DATABASE_URL="${DATABASE_URL:-postgres://u:p@localhost:5432/d}" REDIS_URL="${REDIS_URL:-redis://localhost:6379/0}"
export DJANGO_SECRET_KEY="${DJANGO_SECRET_KEY:-local-guard-key}" DEBUG="${DEBUG:-True}" ALLOWED_HOSTS="${ALLOWED_HOSTS:-localhost}" GIT_LENS_ENABLED="${GIT_LENS_ENABLED:-True}"
PY="python3"; [ -x "$ROOT/backend/.venv/bin/python" ] && PY="$ROOT/backend/.venv/bin/python"
have_django() { "$PY" -c 'import django, rest_framework' >/dev/null 2>&1; }

fails=0 ran=0 nodj=0
for g in "${GUARDS[@]}"; do
  IFS=$'\t' read -r name job regex cmds <<<"$g"
  [ "$only" = " " ] || [[ "$only" == *" $name "* ]] || continue
  regex="$(eff_regex "$regex" "$cmds")"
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
rc=0
[ "$fails" -eq 0 ] || rc=1
if [ "$nodj" -gt 0 ]; then
  echo "WARNING: $nodj guard(s) skipped because Django is not installed; CI will still run them. Use backend/.venv or pass --strict to fail." >&2
  [ "$strict" -eq 0 ] || rc=1
fi
if [ "$all" -eq 0 ] && [ "$nchanged" -eq 0 ]; then
  echo "WARNING: no changed files found — nothing was checked." >&2
  [ "$strict" -eq 0 ] || rc=1
fi
exit $rc
