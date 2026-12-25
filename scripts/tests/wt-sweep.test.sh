#!/usr/bin/env bash
# scripts/tests/wt-sweep.test.sh — `wt prune` sweeps the status::wip label off closed issues (#3457).
#
# The bug: prune cleared the lock only for worktrees it removed itself, so a closed issue
# claimed with a bare `wt claim` (or closed by a branch that closed several issues) kept
# the label forever (55 of them by 2026-12-22). prune now ends with a tracker sweep.
#
# The listing must be the REST API: on glab 1.124 `glab issue list --closed --all` returns
# OPEN issues, first page only. The stub paginates two rows per page and emits one JSON
# array per page, concatenated, as `glab api --paginate` does.
#
# Each positive case has a negative twin: an open issue keeps the label, a closed issue
# without the label is untouched, a failed listing or unlabel is reported and not counted.
#
# Run: bash scripts/tests/wt-sweep.test.sh   (WT_UNDER_TEST=<path> points it at a mutated copy)

set -euo pipefail

# A git hook exports GIT_DIR and friends, which would point every scratch-repo git command
# below at the outer repository. Clear them before the first git command.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_PREFIX GIT_OBJECT_DIRECTORY \
  GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_NAMESPACE

WT="${WT_UNDER_TEST:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/wt}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

fail=0
check() { # <label> <0 = pass>
  if [[ "$2" -eq 0 ]]; then echo "SELF-TEST OK: $1"
  else echo "SELF-TEST FAILED: $1" >&2; fail=1; fi
}

# Stateful glab stub. State lives in $STUB_DIR/<issue>.{labels,state,notes}.
mkdir -p "$TMP/bin" "$TMP/state"
export STUB_DIR="$TMP/state"
cat > "$TMP/bin/glab" <<'STUB'
#!/usr/bin/env bash
d="$STUB_DIR"
[[ -z "${WT_STUB_DOWN:-}" ]] || exit 1   # an unreachable forge
[[ -z "${WT_STUB_UNLABEL_FAIL:-}" || "$*" != *"--unlabel"* ]] || exit 1   # 403, not a timeout
case "${1:-} ${2:-}" in
  "api projects/:id/issues"*)
    # Honors state= and labels=, two rows per page, one JSON array per page (--paginate).
    # WT_STUB_LIST_ALL=1 ignores both filters: the sweep must re-check each row itself.
    # WT_STUB_BAD=1 emits garbage. WT_STUB_LABEL_OBJECTS=1 emits {"name": ...} labels.
    echo "$*" >> "$d/api.log"
    [[ -z "${WT_STUB_BAD:-}" ]] || { echo 'not json'; exit 0; }
    for f in "$d"/*.labels; do
      [[ -e "$f" ]] || continue
      n="$(basename "$f" .labels)"
      echo "$n $(cat "$d/$n.state" 2>/dev/null || echo opened) $(paste -sd, "$f")"
    done | python3 -c '
import json, os, sys
rows = []
for l in sys.stdin.read().splitlines():
    p = l.split()
    labels = p[2].split(",") if len(p) > 2 else []
    state = "closed" if p[1] == "closed" else "opened"
    if not os.environ.get("WT_STUB_LIST_ALL") and (state != "closed" or "status::wip" not in labels):
        continue
    if os.environ.get("WT_STUB_LABEL_OBJECTS"):
        labels = [{"name": x} for x in labels]
    rows.append({"iid": int(p[0]), "state": state, "labels": labels})
rows.sort(key=lambda r: r["iid"])
for i in range(0, len(rows), 2):
    print(json.dumps(rows[i:i + 2]))
'
    ;;
  "api "*) echo '[]' ;;
  "issue view")
    n="$3"
    python3 - "$d" "$n" <<'PY'
import json, os, sys
d, n = sys.argv[1], sys.argv[2]
def rd(ext):
    p = f"{d}/{n}.{ext}"
    return open(p).read().splitlines() if os.path.exists(p) else []
print(json.dumps({"labels": rd("labels"), "state": (rd("state") or ["opened"])[0],
                  "Notes": [{"body": b} for b in rd("notes")]}))
PY
    ;;
  "issue update")
    n="$3"; shift 3
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --label)   echo "$2" >> "$d/$n.labels"; shift 2 ;;
        --unlabel) { grep -vxF "$2" "$d/$n.labels" 2>/dev/null || true; } > "$d/$n.labels.tmp"
                   mv "$d/$n.labels.tmp" "$d/$n.labels"; shift 2 ;;
        *) shift ;;
      esac
    done ;;
  "issue note") echo "$5" >> "$d/$3.notes" ;;
  "label list") echo "status::wip" ;;
  *) ;;
esac
exit 0
STUB
chmod +x "$TMP/bin/glab"
export PATH="$TMP/bin:$PATH"
export WT_FORGE=glab WT_GRACE_MIN=0
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1

# The origin URL must contain "gitlab" for lock_available.
REPO="$TMP/gitlab-repo"
mkdir -p "$REPO"
( cd "$REPO"
  git init -q -b main
  git config user.email t@example.com; git config user.name t
  echo base > README.md; git add -A; git commit -qm init
  git init -q --bare "$REPO.origin.git"
  git remote add origin "$REPO.origin.git"
  git push -q origin main; git fetch -q origin )
export WT_BASE="$TMP/wts"
wt() { ( cd "$REPO" && "$WT" "$@" ) 2>&1; }

# shellcheck disable=SC2317,SC2329  # invoked indirectly, through expect/expect_not
labels() { cat "$STUB_DIR/$1.labels" 2>/dev/null || true; }
# shellcheck disable=SC2317,SC2329
contains() { [[ "$1" == *"$2"* ]]; }
# shellcheck disable=SC2317,SC2329
has_label() { grep -qxF 'status::wip' <<<"$(labels "$1")"; }
# shellcheck disable=SC2317,SC2329
no_notes() { [[ ! -s "$STUB_DIR/$1.notes" ]]; }

expect()     { local l="$1"; shift; if "$@"; then check "$l" 0; else check "$l" 1; fi; }
expect_not() { local l="$1"; shift; if "$@"; then check "$l" 1; else check "$l" 0; fi; }
# <label> <want-exit> <want-substring> <got-exit> <got-output>
expect_run() {
  if [[ "$4" -eq "$2" && "$5" == *"$3"* ]]; then check "$1" 0; else check "$1" 1; fi
}
# seed <n> <state> [label]
seed() { echo "${3:-status::wip}" > "$STUB_DIR/$1.labels"; echo "$2" > "$STUB_DIR/$1.state"; : > "$STUB_DIR/$1.notes"; }

# 1. Five closed locked issues (three pages of two rows), one open locked, one closed
#    without the label.
for n in 101 102 103 104 105; do seed "$n" closed; done
seed 106 opened
seed 107 closed bug
rc=0; out="$(wt prune)" || rc=$?
for n in 101 102 103 104 105; do
  expect_not "sweep releases closed #$n (spanning several pages)" has_label "$n"
done
expect "sweep leaves the label on an OPEN issue" has_label 106
expect "sweep leaves a closed issue without the label alone" test "$(labels 107)" = "bug"
expect_run "summary counts the released locks" 0 "Locks released on closed issues: 5" "$rc" "$out"
for n in 101 105 106 107; do
  expect "sweep posts no comment on #$n" no_notes "$n"
done
expect "listing asks the API for closed issues of the lock label" \
  grep -q 'state=closed&labels=status%3A%3Awip&per_page=100.*--paginate' "$STUB_DIR/api.log"

# 2. A forge ignoring both filters lists an open locked issue and a closed unlabeled one.
seed 108 closed
rc=0; out="$(WT_STUB_LIST_ALL=1 wt prune)" || rc=$?
expect_not "re-check releases a closed issue even when the filter is ignored" has_label 108
expect "re-check never touches an open issue the forge listed anyway" has_label 106
expect "re-check never touches a closed issue lacking the label" test "$(labels 107)" = "bug"
expect_run "summary counts only the closed locked issue" 0 "Locks released on closed issues: 1" "$rc" "$out"

# 3. Label objects instead of strings.
seed 109 closed
rc=0; out="$(WT_STUB_LABEL_OBJECTS=1 wt prune)" || rc=$?
expect_not "sweep handles label objects" has_label 109

# 4. Listing failure and unparseable output: warn, exit 0, release nothing.
seed 110 closed
rc=0; out="$(WT_STUB_DOWN=1 wt prune)" || rc=$?
expect_run "unreachable forge: sweep skipped warning, exit 0" 0 "sweep skipped" "$rc" "$out"
expect "unreachable forge leaves the closed label alone" has_label 110
rc=0; out="$(WT_STUB_BAD=1 wt prune)" || rc=$?
expect_run "unparseable listing: sweep skipped warning, exit 0" 0 "sweep skipped" "$rc" "$out"
expect "unparseable listing leaves the closed label alone" has_label 110
expect_not "a failed listing reports no release" contains "$out" "closed — released"

# 5. A failed unlabel: reported with the retry command, not counted, no comment.
rc=0; out="$(WT_STUB_UNLABEL_FAIL=1 wt prune)" || rc=$?
expect "failed unlabel leaves the label on" has_label 110
expect_run "failed unlabel names the issue and the retry command" 0 "#110: closed but could not release 'status::wip'; run: scripts/wt release 110" "$rc" "$out"
expect_run "failed unlabel is not counted" 0 "Locks released on closed issues: 0" "$rc" "$out"
expect_not "failed unlabel is not reported as released" contains "$out" "#110: closed — released"
expect "failed unlabel posts no comment" no_notes 110

# 6. wt release and wt remove report a failed unlabel honestly.
rc=0; out="$(WT_STUB_UNLABEL_FAIL=1 wt release 110)" || rc=$?
expect_run "wt release exits non-zero on a failed unlabel" 1 "could not release" "$rc" "$out"
expect_not "wt release prints no success line on a failed unlabel" contains "$out" "released check-out"
expect "wt release posts no comment on a failed unlabel" no_notes 110
rc=0; out="$(wt release 110)" || rc=$?
expect_run "wt release succeeds when the unlabel works" 0 "released check-out of #110" "$rc" "$out"
expect_not "wt release cleared the label" has_label 110

seed 111 closed
rc=0; out="$(wt new feat/111-rm --force)" || rc=$?; [[ "$rc" -eq 0 ]] || echo "$out" >&2
: > "$STUB_DIR/111.notes"
rc=0; out="$(WT_STUB_UNLABEL_FAIL=1 wt remove 111)" || rc=$?
expect "wt remove leaves the label when the unlabel failed" has_label 111
expect_run "wt remove warns the label is still on" 0 "could not release" "$rc" "$out"
expect_not "wt remove prints no success line on a failed unlabel" contains "$out" "released check-out"
expect "wt remove posts no released comment on a failed unlabel" no_notes 111

# 7. The per-worktree release inside prune.
git -C "$REPO" branch feat/112-reap main
git -C "$REPO" worktree add -q "$TMP/reap112" feat/112-reap
git -C "$REPO" config branch.feat/112-reap.remote origin
# A commit made in the worktree and merged: prune keeps one that has none.
echo reap > "$TMP/reap112/reap.txt"
git -C "$TMP/reap112" add reap.txt; git -C "$TMP/reap112" commit -qm reap
git -C "$REPO" merge -q --no-ff feat/112-reap -m "Merge feat/112-reap"
git -C "$REPO" push -q origin main
seed 112 opened
rc=0; out="$(WT_STUB_UNLABEL_FAIL=1 wt prune)" || rc=$?
expect "the reap removed the merged worktree" test ! -d "$TMP/reap112"
expect "the reap's failed release leaves the label on" has_label 112
expect_run "the reap warns, naming the issue and the command" 0 "#112: could not release 'status::wip'; run: scripts/wt release 112" "$rc" "$out"
expect "the reap's failed release posts no comment" no_notes 112

echo
if [[ "$fail" -eq 0 ]]; then echo "wt-sweep: all checks passed"; else echo "wt-sweep: FAILURES" >&2; fi
exit "$fail"
