#!/usr/bin/env bash
# scripts/check-stale-mrs.sh — report open MRs whose branch has fallen far behind main (#2867).
# gate-selftest-exempt: report-only (exits 0 on every finding), so there is no known-bad to fail on;
# scripts/tests/check-stale-mrs.test.sh covers it with a stubbed glab and runs in suppressions-check.
#
# 2026-12-03: !2140 was 786 commits behind main and its last pipeline (2026-11-29)
# said nothing about the current tree, while other open MRs were 4-10 behind. A red
# on a stale base looks like a code failure, and nothing surfaced branch age.
# This lists every open MR over a threshold so someone rebases it (or closes it)
# before anybody diagnoses code against its pipeline. Report-only: always exits 0
# on a successful lookup, and fails open (warning, exit 0) when the API is unreachable.
#
# An MR is flagged when EITHER
#   - it is more than --threshold commits behind its target branch
#     (GitLab's `diverged_commits_count`), or
#   - its head pipeline is older than --max-age-days (default 14), or it has none.
#
# Usage: scripts/check-stale-mrs.sh [--threshold N] [--max-age-days D]
#
# Env:
#   STALE_MR_TIMEOUT   seconds bound on every API call (default 20; positive integer)
#   STALE_MR_MAX_PAGES page cap for the open-MR listing (default 20, 100 MRs a page)
#   STALE_MR_NOW       epoch seconds to treat as "now" (tests only)
#   GITLAB_API_TOKEN   used with curl when `glab` is not installed (CI images have none)
#   CI_API_V4_URL / CI_PROJECT_ID  the curl fallback's endpoint and project
#
# Every call is bounded the way scripts/wt bounds glab (#1803): macOS has no
# `timeout`, so a perl parent forks the CLI into its own process group and kills the
# group on expiry (Go binaries ignore SIGALRM, so a plain alarm does not work).
set -uo pipefail

THRESHOLD=100
MAX_AGE_DAYS=14
TIMEOUT="${STALE_MR_TIMEOUT:-20}"
MAX_PAGES="${STALE_MR_MAX_PAGES:-20}"

while [ $# -gt 0 ]; do
  case "$1" in
    --threshold) THRESHOLD="${2:-}"; shift 2 ;;
    --max-age-days) MAX_AGE_DAYS="${2:-}"; shift 2 ;;
    -h|--help) grep '^#' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done
for v in "$THRESHOLD" "$MAX_AGE_DAYS" "$MAX_PAGES"; do
  [[ "$v" =~ ^[0-9]+$ ]] || { echo "check-stale-mrs: numeric option expected, got '$v'" >&2; exit 2; }
done
[[ "$TIMEOUT" =~ ^[1-9][0-9]*$ ]] || { echo "check-stale-mrs: STALE_MR_TIMEOUT='$TIMEOUT' invalid; using 20" >&2; TIMEOUT=20; }

# shellcheck disable=SC2016  # perl source, deliberately single-quoted
BOUND_PERL='
use POSIX ":sys_wait_h";
my $t = shift;
my $pid = fork();
exit 127 unless defined $pid;
if (!$pid) { setpgrp(0, 0); exec @ARGV or exit 127 }
setpgrp($pid, $pid);
my $start = time;
while (1) {
  my $r = waitpid($pid, WNOHANG);
  if ($r == $pid) { exit($? >> 8) }
  if (time - $start >= $t) {
    kill "TERM", -$pid; select(undef, undef, undef, 1); kill "KILL", -$pid;
    waitpid($pid, 0); exit 142;
  }
  select(undef, undef, undef, 0.1);
}'

# bounded <cmd...> — run with the hard time bound and no stdin.
bounded() { perl -e "$BOUND_PERL" "$TIMEOUT" "$@" </dev/null; }

# api_get <path-after-projects/:id/> — body to stdout, non-zero on failure or timeout.
api_get() {
  local path="$1"
  if command -v glab >/dev/null 2>&1; then
    bounded glab api "projects/:id/$path"
  elif [ -n "${GITLAB_API_TOKEN:-}" ] && [ -n "${CI_PROJECT_ID:-}" ]; then
    bounded curl -sf -H "PRIVATE-TOKEN: ${GITLAB_API_TOKEN}" \
      "${CI_API_V4_URL:-https://gitlab.com/api/v4}/projects/${CI_PROJECT_ID}/$path"
  else
    return 127
  fi
}

inconclusive() {
  echo "check-stale-mrs: WARNING — $1; not reporting (inconclusive lookup)." >&2
  exit 0
}

# Page through open MRs ourselves rather than `--paginate`, which concatenates one
# JSON array per page (not one array) and would break a single jq decode.
iids=""
page=1
while [ "$page" -le "$MAX_PAGES" ]; do
  body="$(api_get "merge_requests?state=opened&per_page=100&page=$page")" \
    || inconclusive "could not list open MRs (page $page; no glab/token, network error, or timeout)"
  ids="$(printf '%s' "$body" | jq -r '.[].iid' 2>/dev/null)" \
    || inconclusive "open-MR listing was not valid JSON"
  [ -n "$ids" ] || break
  iids="$iids"$'\n'"$ids"
  page=$((page + 1))
done
iids="$(printf '%s\n' "$iids" | sed '/^$/d' | sort -n -u)"

NOW="${STALE_MR_NOW:-$(date +%s)}"
total=0; flagged=0; failed=0; lines=""
while IFS= read -r iid; do
  [ -n "$iid" ] || continue
  total=$((total + 1))
  mr="$(api_get "merge_requests/$iid?include_diverged_commits_count=true")" || { failed=$((failed + 1)); continue; }
  row="$(printf '%s' "$mr" | jq -r --argjson now "$NOW" --argjson th "$THRESHOLD" --argjson maxd "$MAX_AGE_DAYS" '
    (.diverged_commits_count // -1) as $behind
    | (.head_pipeline.updated_at // .head_pipeline.created_at // null) as $pu
    | (if $pu then (($now - ($pu | sub("\\.[0-9]+"; "") | fromdateiso8601)) / 86400 | floor) else -1 end) as $age
    | [ (if $behind > $th then "\($behind) commits behind" else empty end),
        (if $pu == null then "no pipeline" elif $age > $maxd then "pipeline \($age)d old" else empty end) ] as $why
    | select(($why | length) > 0)
    | "!\(.iid)\t\(.draft // false | if . then "draft" else "ready" end)\t\($why | join(", "))\t\(.source_branch)"
  ' 2>/dev/null)" || { failed=$((failed + 1)); continue; }
  if [ -n "$row" ]; then
    flagged=$((flagged + 1))
    lines="$lines$row"$'\n'
  fi
done <<<"$iids"

if [ "$total" -gt 0 ] && [ "$failed" -eq "$total" ]; then
  inconclusive "every per-MR lookup failed"
fi

echo "check-stale-mrs: $flagged of $total open MRs over threshold (>$THRESHOLD commits behind, or head pipeline >${MAX_AGE_DAYS}d old / absent)."
if [ -n "$lines" ]; then
  printf '%s' "$lines" | while IFS=$'\t' read -r mr state why branch; do
    printf 'STALE  %-7s %-6s %s  [%s]\n' "$mr" "$state" "$why" "$branch"
  done
  echo "Rebase these onto main (or close them) before reading their pipeline as a code result."
fi
[ "$failed" -eq 0 ] || echo "check-stale-mrs: WARNING — $failed MR lookup(s) failed and were skipped." >&2
exit 0
