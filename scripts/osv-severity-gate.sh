#!/usr/bin/env sh
# scripts/osv-severity-gate.sh — severity gate for the dep-scan-osv CI job.
#
# OSV-Scanner has no native severity threshold (confirmed on v2.3.8: no
# --severity / --fail-on / --audit-level flag), so it exits non-zero on *any*
# non-ignored advisory. That meant a single fixable LOW could red-wall the
# whole pipeline just as easily as a HIGH — no way to distinguish "block" from
# "worth knowing about" without this gate.
#
# This gate reads OSV-Scanner's `--format json` output and classifies each
# advisory group:
#   - FAIL (exit 1)  → HIGH / CRITICAL: CVSS base score >= 7.0, or — when no
#                      CVSS score is published — the GitHub advisory label
#                      (database_specific.severity) is HIGH or CRITICAL.
#   - WARN (exit 2)  → MEDIUM / LOW / unscored: printed, non-blocking. The CI
#                      job maps exit 2 to `allow_failure`, so the pipeline
#                      shows a yellow warning (surfacing dependency debt)
#                      instead of a silent green pass.
#
# Exit-code contract (the whole pipeline's OSV verdict):
#   0 → clean, no advisories survived suppression (green).
#   1 → HIGH/CRITICAL present, OR fail-safe (missing/empty/unparseable
#       results): the scan verdict is bad or the scan itself did not
#       complete — block.
#   2 → only MEDIUM/LOW/unscored advisories — non-blocking warning
#       (allow_failure).
#   3 → usage error (bad invocation). A hard block, kept distinct from 2 so a
#       misconfigured gate can never be mistaken for a benign warning.
#
# Accepted risks are suppressed via an osv-scanner.toml next to the relevant
# lockfile (auto-discovered by osv-scanner — do not pass --config, which would
# force a single global file), with a documented, expiring `IgnoredVulns`
# entry — same escape-hatch shape as migration-check's
# `# concurrency-exempt:` comment. OSV-Scanner drops a suppressed advisory
# before writing the JSON, so it never reaches this gate. This gate only
# decides *severity banding* for advisories that survive suppression.
#
# Fail-safe: a missing or unparseable results file means the scan itself did
# not complete — that must block, not silently pass.
#
# --self-test (#1093): builds synthetic OSV-Scanner JSON fixtures in a temp
# directory and asserts the classification logic still fires correctly —
# HIGH blocks, LOW/MEDIUM warns non-blocking, a missing file fails safe. Run
# by the dep-scan-osv job on the same image immediately before the real
# invocation, so a change that broke detection (e.g. a jq filter typo, or
# BusyBox jq behaving differently than expected) is caught before it can ever
# go quietly green. Unit-tested more exhaustively (11 cases) in
# scripts/tests/osv-severity-gate.test.sh — this in-script mode is the
# smaller, CI-wired proof, not a replacement for that suite.
#
# --findings <results.json> (#3639): print the classification as one JSON array
# (every advisory group, with its FAIL or WARN bucket) instead of a report, and
# exit 0 whether or not there are findings. For scripts/check-release-cves.py,
# which acts on each finding and must not carry a second copy of the severity
# rules. Only this mode reads OSV_SEVERITY_THRESHOLD (LOW, MEDIUM, HIGH or
# CRITICAL; default HIGH); the report mode above always blocks at HIGH. A file
# that is missing, empty, unparseable or has no `results` key is exit 1.
#
# Usage: sh scripts/osv-severity-gate.sh <osv-results.json>
#        sh scripts/osv-severity-gate.sh --findings <osv-results.json>
#        sh scripts/osv-severity-gate.sh --self-test
set -eu

# jq filter: flatten OSV JSON to one record per advisory group. The numeric
# severity is group.max_severity (a CVSS base score string, "" when unscored).
# The fallback label is the max database_specific.severity across the group's
# member vulnerabilities (matched by id OR alias). A group FAILs when the CVSS
# score is at or above $threshold_cvss, or the label ranks at or above
# $threshold_rank (7.0 and HIGH in the report mode).
# Defined before run_gate/self_test below so it is set before either can be
# called, including on the --self-test path which returns before the normal
# argument-parsing section that used to define it.
# shellcheck disable=SC2016  # $-vars below are jq variables, not shell — single-quote intentionally.
FILTER='
[ (.results // [])[]
  | .source.path as $src
  | .packages[]
  | .package as $pkg
  | (.vulnerabilities // []) as $vulns
  | (.groups // [])[]
  | . as $g
  | ((.max_severity // "") | if . == "" then null else tonumber end) as $cvss
  | ([ $vulns[]
       | select(([.id] + (.aliases // [])) as $names
                | ($g.ids // []) | any(. as $id | $names | index($id)))
       | (.database_specific.severity // "" | ascii_upcase) ]) as $labels
  | ($labels | map({"LOW":1,"MEDIUM":2,"MODERATE":2,"HIGH":3,"CRITICAL":4}[.] // 0) | (max // 0)) as $label_rank
  | (($cvss != null and $cvss >= $threshold_cvss) or ($label_rank >= $threshold_rank)) as $fail
  | { src: $src, pkg: $pkg.name, version: $pkg.version,
      ids: ($g.ids | join(",")), names: (($g.ids // []) + ($g.aliases // []) | unique),
      cvss: ($cvss // "n/a"),
      label: ($labels | map(select(. != "")) | (first // "UNSCORED")),
      bucket: (if $fail then "FAIL" else "WARN" end) }
]'

# run_gate <results-file>
#
# Core classification logic, extracted into a function so --self-test can
# call it in-process against synthetic fixtures without a second process.
# Prints the report to stdout/stderr; returns 0 (clean), 1 (block: HIGH/
# CRITICAL, or fail-safe), or 2 (non-blocking warn: MEDIUM/LOW/unscored) per
# the exit-code contract above.
run_gate() {
  RESULTS="$1"

  if [ ! -s "$RESULTS" ]; then
    echo "osv-severity-gate: results file '$RESULTS' is missing or empty — treating as scan failure." >&2
    return 1
  fi

  # The shared filter tolerates `results: null`; this mode never has, so keep
  # refusing a file with no results array.
  FINDINGS="$(jq -e '.results | type == "array"' "$RESULTS" >/dev/null &&
    jq -c --argjson threshold_cvss 7.0 --argjson threshold_rank 3 "$FILTER" "$RESULTS")" || {
    echo "osv-severity-gate: could not parse '$RESULTS' as OSV-Scanner JSON." >&2
    return 1
  }

  TOTAL="$(printf '%s' "$FINDINGS" | jq 'length')"
  FAILS="$(printf '%s' "$FINDINGS" | jq '[.[] | select(.bucket == "FAIL")] | length')"
  WARNS="$(printf '%s' "$FINDINGS" | jq '[.[] | select(.bucket == "WARN")] | length')"

  if [ "$TOTAL" -eq 0 ]; then
    echo "osv-severity-gate: no advisories — clean."
    return 0
  fi

  echo "osv-severity-gate: $TOTAL advisory group(s) — $FAILS blocking (HIGH/CRITICAL), $WARNS warning (MEDIUM/LOW)."
  echo ""
  printf '%-6s  %-9s  %-24s  %-6s  %-9s  %s\n' "BUCKET" "SEVERITY" "PACKAGE@VERSION" "CVSS" "SOURCE" "ADVISORY"
  printf '%s' "$FINDINGS" | jq -r '
    sort_by(.bucket == "WARN", .cvss)
    | .[]
    | [ .bucket, .label, (.pkg + "@" + .version),
        (.cvss | tostring), (.src | sub(".*/"; "")), .ids ]
    | @tsv' \
    | while IFS="$(printf '\t')" read -r bucket label pv cvss src ids; do
        printf '%-6s  %-9s  %-24s  %-6s  %-9s  %s\n' "$bucket" "$label" "$pv" "$cvss" "$src" "$ids"
      done
  echo ""

  if [ "$FAILS" -gt 0 ]; then
    echo "osv-severity-gate: FAIL — $FAILS HIGH/CRITICAL advisory group(s) block the pipeline." >&2
    echo "Fix the dependency, or (only for an accepted risk) add a documented, expiring" >&2
    echo "IgnoredVulns entry to an osv-scanner.toml next to the affected lockfile." >&2
    return 1
  fi

  echo "osv-severity-gate: WARN — only MEDIUM/LOW advisories present (non-blocking)." >&2
  return 2
}

# print_findings <results-file>: the --findings mode (see the header).
print_findings() {
  case "${OSV_SEVERITY_THRESHOLD:-HIGH}" in
    LOW) THRESHOLD_CVSS=0.1; THRESHOLD_RANK=1 ;;
    MEDIUM) THRESHOLD_CVSS=4.0; THRESHOLD_RANK=2 ;;
    HIGH) THRESHOLD_CVSS=7.0; THRESHOLD_RANK=3 ;;
    CRITICAL) THRESHOLD_CVSS=9.0; THRESHOLD_RANK=4 ;;
    *)
      echo "osv-severity-gate: OSV_SEVERITY_THRESHOLD must be one of LOW, MEDIUM, HIGH, CRITICAL (got '$OSV_SEVERITY_THRESHOLD')." >&2
      return 3
      ;;
  esac
  if [ ! -s "$1" ] || ! jq -e 'type == "object" and has("results")' "$1" >/dev/null 2>&1; then
    echo "osv-severity-gate: no OSV-Scanner results to classify (missing, empty or not a results file)." >&2
    return 1
  fi
  jq -c --argjson threshold_cvss "$THRESHOLD_CVSS" --argjson threshold_rank "$THRESHOLD_RANK" "$FILTER" "$1" 2>/dev/null || {
    echo "osv-severity-gate: could not parse the results file as OSV-Scanner JSON." >&2
    return 1
  }
}

# self_test — synthetic OSV JSON fixtures covering the classification
# boundaries a silent regression would most plausibly erase: HIGH blocks,
# clean passes, a missing file fails safe (rather than silently passing —
# the exact failure class #1093 exists to catch), and LOW-only warns without
# blocking.
self_test() {
  ST_TMP=$(mktemp -d)
  trap 'rm -rf "$ST_TMP"' EXIT

  command -v jq >/dev/null 2>&1 || {
    echo "osv-severity-gate --self-test: jq not installed — cannot self-test (same dependency the real gate needs)." >&2
    exit 1
  }

  echo "=== osv-severity-gate.sh --self-test ==="

  cat > "$ST_TMP/high.json" <<'JSON'
{"results":[{"source":{"path":"backend/requirements.txt"},"packages":[
 {"package":{"name":"bad-pkg","version":"1.0.0","ecosystem":"PyPI"},
  "vulnerabilities":[{"id":"GHSA-x","database_specific":{"severity":"HIGH"}}],
  "groups":[{"ids":["GHSA-x"],"max_severity":"7.5"}]}
]}]}
JSON
  ST_RC=0
  run_gate "$ST_TMP/high.json" >/dev/null 2>&1 || ST_RC=$?
  if [ "$ST_RC" -ne 1 ]; then
    echo "SELF-TEST FAILED: HIGH advisory did not block (got exit $ST_RC, expected 1)." >&2
    exit 1
  fi
  echo "Case 1 OK: HIGH/CRITICAL advisory blocks (exit 1)."

  echo '{"results":[]}' > "$ST_TMP/clean.json"
  ST_RC=0
  run_gate "$ST_TMP/clean.json" >/dev/null 2>&1 || ST_RC=$?
  if [ "$ST_RC" -ne 0 ]; then
    echo "SELF-TEST FAILED: clean scan did not pass (got exit $ST_RC, expected 0)." >&2
    exit 1
  fi
  echo "Case 2 OK: clean scan passes (exit 0)."

  ST_RC=0
  run_gate "$ST_TMP/does-not-exist.json" >/dev/null 2>&1 || ST_RC=$?
  if [ "$ST_RC" -ne 1 ]; then
    echo "SELF-TEST FAILED: missing results file did not fail safe (got exit $ST_RC, expected 1)." >&2
    exit 1
  fi
  echo "Case 3 OK: missing results file fails safe (exit 1), not a silent pass."

  cat > "$ST_TMP/low.json" <<'JSON'
{"results":[{"source":{"path":"frontend/package-lock.json"},"packages":[
 {"package":{"name":"low-pkg","version":"1.0.0","ecosystem":"npm"},
  "vulnerabilities":[{"id":"GHSA-y","database_specific":{"severity":"LOW"}}],
  "groups":[{"ids":["GHSA-y"],"max_severity":"2.1"}]}
]}]}
JSON
  ST_RC=0
  run_gate "$ST_TMP/low.json" >/dev/null 2>&1 || ST_RC=$?
  if [ "$ST_RC" -ne 2 ]; then
    echo "SELF-TEST FAILED: LOW-only advisory did not warn non-blocking (got exit $ST_RC, expected 2)." >&2
    exit 1
  fi
  echo "Case 4 OK: MEDIUM/LOW-only advisory warns non-blocking (exit 2)."

  # --findings: same classification, as data.
  echo '{}' > "$ST_TMP/no-results-key.json"
  echo '{"results":null}' > "$ST_TMP/null-results.json"
  assert_findings() { # <name> <fixture> <expect-rc> <expect-text> [threshold]
    ST_RC=0
    ( OSV_SEVERITY_THRESHOLD="${5:-HIGH}"; print_findings "$2" ) >"$ST_TMP/findings-out" 2>&1 || ST_RC=$?
    if [ "$ST_RC" -ne "$3" ] || ! grep -qF "$4" "$ST_TMP/findings-out"; then
      echo "SELF-TEST FAILED: --findings: $1 (exit $ST_RC, expected $3 with '$4')." >&2
      exit 1
    fi
    echo "Case OK: --findings: $1."
  }
  assert_findings "HIGH is bucket FAIL" "$ST_TMP/high.json" 0 '"bucket":"FAIL"'
  assert_findings "LOW is bucket WARN" "$ST_TMP/low.json" 0 '"bucket":"WARN"'
  assert_findings "the threshold applies" "$ST_TMP/low.json" 0 '"bucket":"FAIL"' LOW
  assert_findings "a clean scan is an empty list" "$ST_TMP/null-results.json" 0 "[]"
  assert_findings "a missing file fails" "$ST_TMP/does-not-exist.json" 1 "no OSV-Scanner results"
  assert_findings "a file with no results key fails" "$ST_TMP/no-results-key.json" 1 "no OSV-Scanner results"
  assert_findings "a bad threshold is refused" "$ST_TMP/clean.json" 3 "must be one of" BOGUS

  echo "=== osv-severity-gate.sh --self-test: PASSED ==="
}

if [ "${1:-}" = "--self-test" ]; then
  self_test
  exit 0
fi

if [ "${1:-}" = "--findings" ]; then
  [ -n "${2:-}" ] || { echo "osv-severity-gate: --findings needs a results file." >&2; exit 3; }
  print_findings "$2"
  exit $?
fi

RESULTS="${1:-}"
if [ -z "$RESULTS" ]; then
  echo "osv-severity-gate: usage: sh scripts/osv-severity-gate.sh <osv-results.json>" >&2
  echo "                          sh scripts/osv-severity-gate.sh --self-test" >&2
  # exit 3 (not 2): a usage error must hard-block. Exit 2 is reserved for the
  # non-blocking MEDIUM/LOW warning the CI job allows to fail.
  exit 3
fi

run_gate "$RESULTS"
exit $?
