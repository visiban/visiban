#!/usr/bin/env bash
# scripts/tests/check-stale-mrs.test.sh — unit test for scripts/check-stale-mrs.sh (#2867).
# A stubbed `glab` is first on PATH; nothing touches the network.
# Run: bash scripts/tests/check-stale-mrs.test.sh
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$REPO_ROOT/scripts/check-stale-mrs.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/bin"
fail=0
ok() { echo "ok   - $1"; }
bad() { echo "FAIL - $1" >&2; fail=1; }

NOW=1796300000   # 2026-12-03T12:53:20Z
# Stub glab: `glab api projects/:id/<path>`. List page 1 returns two MRs, page 2 is empty.
cat >"$TMP/bin/glab" <<'STUB'
#!/usr/bin/env bash
path="$2"
case "$path" in
  *"merge_requests?state=opened"*"page=1") echo '[{"iid":2140},{"iid":2150},{"iid":2160}]' ;;
  *"merge_requests?state=opened"*) echo '[]' ;;
  # Like the real API, the count is only returned when asked for; otherwise it is null.
  *"merge_requests/2140?"*include_diverged_commits_count=true*) echo '{"iid":2140,"draft":false,"source_branch":"feat/old","diverged_commits_count":786,"head_pipeline":{"updated_at":"2026-11-29T10:00:00.123Z"}}' ;;
  *"merge_requests/2140?"*) echo '{"iid":2140,"draft":false,"source_branch":"feat/old","diverged_commits_count":null,"head_pipeline":{"updated_at":"2026-11-29T10:00:00.123Z"}}' ;;
  *"merge_requests/2150?"*) echo '{"iid":2150,"draft":true,"source_branch":"feat/fresh","diverged_commits_count":5,"head_pipeline":{"updated_at":"2026-12-03T09:00:00.000Z"}}' ;;
  *"merge_requests/2160?"*) echo '{"iid":2160,"draft":false,"source_branch":"feat/old-pipe","diverged_commits_count":7,"head_pipeline":{"updated_at":"2026-11-01T09:00:00.000Z"}}' ;;
  *) exit 1 ;;
esac
STUB
chmod +x "$TMP/bin/glab"

out="$(PATH="$TMP/bin:$PATH" STALE_MR_NOW=$NOW bash "$SCRIPT" 2>&1)"; rc=$?
[ $rc -eq 0 ] && ok "exit 0 (report-only)" || bad "exit code $rc"
grep -q '^STALE  !2140 .*786 commits behind' <<<"$out" && ok "!2140 (786 behind) flagged" || bad "!2140 not flagged: $out"
grep -q '!2150' <<<"$out" && bad "!2150 (5 behind, fresh pipeline) wrongly flagged" || ok "5-behind MR not flagged"
grep -q '^STALE  !2160 .*pipeline 32d old' <<<"$out" && ok "old pipeline flagged" || bad "!2160 not flagged: $out"
grep -q '2 of 3 open MRs' <<<"$out" && ok "summary count" || bad "summary: $out"

# The !2140 flag exists only because the script sends include_diverged_commits_count=true.
# Without it the API returns null, the script maps that to -1, and the MR silently passes
# the commit-count check. Prove the hazard on a copy of the script with the param stripped.
sed 's/?include_diverged_commits_count=true//' "$SCRIPT" >"$TMP/check-stale-mrs-2867-noparam.sh"
out="$(PATH="$TMP/bin:$PATH" STALE_MR_NOW=$NOW bash "$TMP/check-stale-mrs-2867-noparam.sh" 2>&1)"
grep -q '!2140' <<<"$out" && bad "stub did not withhold the count without the param (hazard not modeled)" || ok "without include_diverged_commits_count=true, !2140 silently passes (hazard)"
grep -q 'include_diverged_commits_count=true' "$SCRIPT" && ok "script sends include_diverged_commits_count=true" || bad "script no longer sends include_diverged_commits_count=true"

out="$(PATH="$TMP/bin:$PATH" STALE_MR_NOW=$NOW bash "$SCRIPT" --threshold 1000 --max-age-days 60 2>&1)"
grep -q '0 of 3 open MRs' <<<"$out" && ok "--threshold/--max-age-days override" || bad "override: $out"

# Failing glab -> fail open, exit 0, warning.
printf '#!/usr/bin/env bash\nexit 1\n' >"$TMP/bin/glab"
out="$(PATH="$TMP/bin:$PATH" bash "$SCRIPT" 2>&1)"; rc=$?
{ [ $rc -eq 0 ] && grep -q 'WARNING' <<<"$out"; } && ok "API failure fails open" || bad "no fail-open: rc=$rc $out"

# Hung glab -> bounded by STALE_MR_TIMEOUT.
printf '#!/usr/bin/env bash\nexec sleep 30\n' >"$TMP/bin/glab"
start=$SECONDS
out="$(PATH="$TMP/bin:$PATH" STALE_MR_TIMEOUT=1 bash "$SCRIPT" 2>&1)"; rc=$?
{ [ $rc -eq 0 ] && [ $((SECONDS - start)) -lt 10 ] && grep -q 'WARNING' <<<"$out"; } && ok "hung glab is bounded" || bad "timeout not enforced: rc=$rc $out"

bash "$SCRIPT" --bogus >/dev/null 2>&1; [ $? -eq 2 ] && ok "unknown arg rejected" || bad "unknown arg accepted"
exit $fail
